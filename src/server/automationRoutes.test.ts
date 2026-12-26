import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AutomationScheduler, handleAutomationRoutes, matchesAutomationSchedule, validateAutomationSchedule } from './automationRoutes'

const tempDirs: string[] = []
let oldHome: string | undefined
let queued: Array<{ threadId: string; text: string }> = []
let scheduled: Array<{ threadId: string; delay: number | undefined }> = []
let startedProjectCwds: string[] = []
let failingProjectCwds = new Set<string>()

beforeEach(async () => {
  oldHome = process.env.CODEX_HOME
  const home = await mkdtemp(join(tmpdir(), 'codes-automation-test-'))
  tempDirs.push(home)
  process.env.CODEX_HOME = home
  queued = []
  scheduled = []
  startedProjectCwds = []
  failingProjectCwds = new Set()
})

afterEach(async () => {
  if (oldHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = oldHome
  await Promise.all(tempDirs.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function callRoute(path: string, method: string, body?: unknown): Promise<{ status: number; payload: any }> {
  const request = Readable.from(body === undefined ? [] : [JSON.stringify(body)]) as unknown as IncomingMessage
  request.method = method
  const response: {
    statusCode: number
    headers: Record<string, string>
    body: string
    setHeader: (name: string, value: string) => void
    end: (value?: string) => void
  } = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: '',
    setHeader(name: string, value: string): void { this.headers[name] = value },
    end(value?: string): void { this.body = value ?? '' },
  }
  const handled = await handleAutomationRoutes(request, response as unknown as ServerResponse, new URL(path, 'http://localhost'), {
    readJsonBody: async (input) => {
      const chunks: Buffer[] = []
      for await (const chunk of input) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null
    },
    enqueueThreadMessage: async (threadId, message) => { queued.push({ threadId, text: message.text }) },
    scheduleThreadQueueDrain: (threadId, delay) => { scheduled.push({ threadId, delay }) },
    startProjectAutomationThread: async (cwd) => {
      if (failingProjectCwds.has(cwd)) throw new Error('project cwd failed: ' + cwd)
      startedProjectCwds.push(cwd)
      return 'project-thread-' + startedProjectCwds.length
    },
    emitNotification: () => {},
  })
  expect(handled).toBe(true)
  return { status: response.statusCode, payload: response.body ? JSON.parse(response.body) : null }
}

describe('automation routes', () => {
  it('stores multiple thread automations and queues a heartbeat run', async () => {
    const firstResponse = await callRoute('/codex-api/thread-automation', 'POST', { threadId: 'thread-1', name: 'Morning review', instructions: 'Check open changes' })
    expect(firstResponse.status).toBe(200)
    const first = firstResponse.payload as { data: { id: string } }
    expect(first.data.id).toMatch(/^[0-9a-f-]{36}$/u)

    const secondResponse = await callRoute('/codex-api/thread-automation', 'POST', { threadId: 'thread-1', name: 'Second review', prompt: 'Look for risks' })
    expect(secondResponse.status).toBe(200)
    const list = (await callRoute('/codex-api/thread-automations', 'GET')).payload as { data: Record<string, Array<{ id: string }>> }
    expect(list.data['thread-1']).toHaveLength(2)
    const path = join(process.env.CODEX_HOME!, 'automations', first.data.id, 'automation.toml')
    expect(await readFile(path, 'utf8')).toContain('target_thread_id = "thread-1"')

    const run = await callRoute('/codex-api/thread-automation/run', 'POST', { automationId: first.data.id, threadId: 'thread-1' })
    expect(run.status).toBe(200)
    expect(queued[0]?.threadId).toBe('thread-1')
    expect(queued[0]?.text).toContain('<automation_id>' + first.data.id + '</automation_id>')
    expect(scheduled).toEqual([{ threadId: 'thread-1', delay: 0 }])
  })

  it('keeps the remaining cwd when removing a project automation association', async () => {
    const cwdA = resolve('/tmp/project-a')
    const cwdB = resolve('/tmp/project-b')
    const created = await callRoute('/codex-api/project-automation', 'POST', { automationId: 'project-review', name: 'Review project', prompt: 'Review repo', cwds: [cwdA, cwdB] })
    expect(created.status).toBe(200)
    const removed = await callRoute('/codex-api/project-automation', 'DELETE', { automationId: 'project-review', cwd: cwdA })
    expect(removed.status).toBe(200)
    const list = (await callRoute('/codex-api/project-automations', 'GET')).payload as { data: Record<string, Array<{ id: string }>> }
    expect(list.data[cwdA]).toBeUndefined()
    expect(list.data[cwdB]?.[0]?.id).toBe('project-review')
  })

  it('runs a project automation in a new conversation for the selected cwd', async () => {
    const cwdA = resolve('/tmp/project-a')
    const cwdB = resolve('/tmp/project-b')
    await callRoute('/codex-api/project-automation', 'POST', { automationId: 'project-review', name: 'Review project', prompt: 'Review repo', cwds: [cwdA, cwdB] })
    const response = await callRoute('/codex-api/project-automation/run', 'POST', { automationId: 'project-review', cwd: cwdB })
    expect(response.status).toBe(200)
    expect(response.payload.queuedThreadIds).toEqual(['project-thread-1'])
    expect(startedProjectCwds).toEqual([cwdB])
    expect(queued[0]?.threadId).toBe('project-thread-1')
    expect(queued[0]?.text).toContain('<instructions>Review repo</instructions>')
    expect(scheduled).toEqual([{ threadId: 'project-thread-1', delay: 0 }])
    const saved = await readFile(join(process.env.CODEX_HOME!, 'automations', 'project-review', 'automation.toml'), 'utf8')
    expect(saved).toMatch(/last_run_at = "\d{4}-/u)
  })

  it('rejects a project run for an unassociated cwd and skips paused automations', async () => {
    const cwd = resolve('/tmp/project-a')
    await callRoute('/codex-api/project-automation', 'POST', { automationId: 'paused-review', name: 'Paused review', prompt: 'Review repo', cwd, status: 'paused' })
    expect((await callRoute('/codex-api/project-automation/run', 'POST', { automationId: 'paused-review', cwd: '/tmp/other' })).status).toBe(400)
    expect((await callRoute('/codex-api/project-automation/run', 'POST', { automationId: 'paused-review', cwd })).payload.error).toBe('Automation is paused')
    expect(startedProjectCwds).toEqual([])
    expect(queued).toEqual([])
  })
})

describe('automation scheduler', () => {
  function scheduler(): AutomationScheduler {
    return new AutomationScheduler({
      readJsonBody: async () => null,
      enqueueThreadMessage: async (threadId, message) => { queued.push({ threadId, text: message.text }) },
      scheduleThreadQueueDrain: (threadId, delay) => { scheduled.push({ threadId, delay }) },
      startProjectAutomationThread: async (cwd) => {
        if (failingProjectCwds.has(cwd)) throw new Error('project cwd failed: ' + cwd)
        startedProjectCwds.push(cwd)
        return 'project-thread-' + startedProjectCwds.length
      },
      emitNotification: () => {},
    }, 15_000, false)
  }

  it('matches cron fields, steps and aliases once per scheduled minute', () => {
    const now = new Date(2026, 11, 17, 9, 30, 45)
    expect(matchesAutomationSchedule('*/15 9-17 * * 1-5', now)).toBe(true)
    expect(matchesAutomationSchedule('0 9 * * *', now)).toBe(false)
    expect(matchesAutomationSchedule('*/15 9-17 * * 1-5', now, new Date(2026, 11, 17, 9, 30).getTime())).toBe(false)
    expect(matchesAutomationSchedule('@hourly', new Date(2026, 11, 17, 10, 0, 12))).toBe(true)
    expect(matchesAutomationSchedule('manual', now)).toBe(false)
    expect(matchesAutomationSchedule('', now)).toBe(false)
  })

  it('matches every durations only after the cadence has elapsed', () => {
    const now = new Date(2026, 11, 17, 10, 0)
    expect(matchesAutomationSchedule('@every 15m', now)).toBe(true)
    expect(matchesAutomationSchedule('@every 15m', now, now.getTime() - 899_999)).toBe(false)
    expect(matchesAutomationSchedule('@every 15m', now, now.getTime() - 900_000)).toBe(true)
    expect(matchesAutomationSchedule('@every 0m', now)).toBe(false)
  })

  it('accepts and evaluates common RRULE schedules', () => {
    const now = new Date(2026, 11, 17, 9, 30)
    expect(validateAutomationSchedule('FREQ=DAILY;BYHOUR=9;BYMINUTE=30')).toBeNull()
    expect(matchesAutomationSchedule('FREQ=DAILY;BYHOUR=9;BYMINUTE=30', now)).toBe(true)
    expect(matchesAutomationSchedule('FREQ=DAILY;BYHOUR=9;BYMINUTE=0', now)).toBe(false)
    expect(validateAutomationSchedule('FREQ=NOPE')).toContain('valid RRULE')
  })

  it('schedules one new project conversation per cwd and persists the last run across restarts', async () => {
    const cwdA = resolve('/tmp/project-a')
    const cwdB = resolve('/tmp/project-b')
    await callRoute('/codex-api/project-automation', 'POST', { automationId: 'scheduled-review', name: 'Review project', instructions: 'Check changes', cwds: [cwdA, cwdB], schedule: '* * * * *' })
    const first = scheduler()
    await first.tick(new Date(2026, 11, 17, 10, 0))
    await first.tick(new Date(2026, 11, 17, 10, 0, 30))
    expect(startedProjectCwds).toEqual([cwdA, cwdB])
    expect(queued.map((value) => value.threadId)).toEqual(['project-thread-1', 'project-thread-2'])
    first.dispose()
    const restarted = scheduler()
    await restarted.tick(new Date(2026, 11, 17, 10, 0, 45))
    expect(queued).toHaveLength(2)
    await restarted.tick(new Date(2026, 11, 17, 10, 1))
    expect(queued).toHaveLength(4)
    restarted.dispose()
  })

  it('schedules thread heartbeats and leaves paused or manual automations idle', async () => {
    await callRoute('/codex-api/thread-automation', 'POST', { automationId: 'active-heartbeat', threadId: 'thread-active', name: 'Active', instructions: 'Check activity', schedule: '@every 1h' })
    await callRoute('/codex-api/thread-automation', 'POST', { automationId: 'paused-heartbeat', threadId: 'thread-paused', name: 'Paused', instructions: 'Check activity', schedule: '* * * * *', status: 'paused' })
    await callRoute('/codex-api/thread-automation', 'POST', { automationId: 'manual-heartbeat', threadId: 'thread-manual', name: 'Manual', instructions: 'Check activity' })
    const active = scheduler()
    await active.tick(new Date(2026, 11, 17, 10, 0))
    await active.tick(new Date(2026, 11, 17, 10, 30))
    expect(queued.map((value) => value.threadId)).toEqual(['thread-active'])
    active.dispose()
    const restarted = scheduler()
    await restarted.tick(new Date(2026, 11, 17, 10, 59))
    expect(queued).toHaveLength(1)
    await restarted.tick(new Date(2026, 11, 17, 11, 0))
    expect(queued.map((value) => value.threadId)).toEqual(['thread-active', 'thread-active'])
    restarted.dispose()
  })

  it('resumes a partially completed project run without rerunning successful cwds', async () => {
    const cwdA = resolve('/tmp/project-a')
    const cwdB = resolve('/tmp/project-b')
    await callRoute('/codex-api/project-automation', 'POST', {
      automationId: 'partial-review',
      name: 'Partial review',
      instructions: 'Check changes',
      cwds: [cwdA, cwdB],
      schedule: '* * * * *',
    })
    failingProjectCwds.add(cwdB)
    const first = scheduler()
    await first.tick(new Date(2026, 11, 17, 10, 0))
    expect(startedProjectCwds).toEqual([cwdA])
    expect(queued.map((value) => value.threadId)).toEqual(['project-thread-1'])
    const partialToml = await readFile(join(process.env.CODEX_HOME!, 'automations', 'partial-review', 'automation.toml'), 'utf8')
    expect(partialToml).toContain('last_run_cwds = ["/tmp/project-a"]')
    expect(partialToml).toContain('last_run_at = ""')

    failingProjectCwds.clear()
    await first.tick(new Date(2026, 11, 17, 10, 0, 30))
    expect(startedProjectCwds).toEqual([cwdA, cwdB])
    expect(queued.map((value) => value.threadId)).toEqual(['project-thread-1', 'project-thread-2'])
    const completedToml = await readFile(join(process.env.CODEX_HOME!, 'automations', 'partial-review', 'automation.toml'), 'utf8')
    expect(completedToml).toContain('last_run_cwds = []')
    expect(completedToml).toMatch(/last_run_at = "\d{4}-/u)
    first.dispose()
  })
})
