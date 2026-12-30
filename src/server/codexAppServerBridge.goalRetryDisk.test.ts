import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { chmod, copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

type Row = Record<string, unknown>
type Turn = Row & { id: string; status: string; items: Row[] }
type TurnPage = { thread: { id: string; turns: Turn[] }; codesGoalRetryLinks: Row[] }
type ProcessReport = { pid: number; page: TurnPage; olderPage: TurnPage; notifications: Row[]; durableAtPublish: Row[] }
type NativeCall = { run: string; pid: number; method: string; params: Row }
type Variant = 'goal' | 'missing-provenance' | 'native-mail' | 'inherited-root' | 'parent-turn' | 'initiating-agent' | 'ordinary-input'

const bridgeUrl = new URL('./codexAppServerBridge.ts', import.meta.url).href
const nativeFixture = fileURLToPath(new URL('./fixtures/goalRetryDiskAppServer.mjs', import.meta.url))
const children = new Set<ChildProcessWithoutNullStreams>()
const temporaryHomes: string[] = []

// Each invocation imports the actual bridge in a new OS process. Its only
// native peer is the local fixture; the Goal retry store uses real temp files.
const runBridge = `
  import { readFileSync } from 'node:fs'
  import { join } from 'node:path'
  const { createCodexBridgeMiddleware } = await import(${JSON.stringify(bridgeUrl)})
  const threadId = 'retry-disk-thread'
  const run = process.env.CODES_GOAL_RETRY_FIXTURE_RUN
  const bridge = createCodexBridgeMiddleware()
  const notifications = []
  const durableAtPublish = []
  bridge.subscribeNotifications(value => {
    if (value.method !== 'codes/thread/goalRetryLink') return
    notifications.push(value)
    const directory = join(process.env.CODEX_HOME, 'codes-goal-retry-links-v1',
      't-' + Buffer.from(threadId).toString('base64url'))
    const file = join(directory, 'f-' + Buffer.from(value.params.failedTurnId).toString('base64url') + '.json')
    durableAtPublish.push(JSON.parse(readFileSync(file, 'utf8')))
  })
  async function rpc(method, params = {}) {
    const response = await bridge.dispatchRpc({ method, params })
    if (response.status !== 200) throw new Error(JSON.stringify({ method, response }))
    return response.body.result
  }
  try {
    if (run === 'produce-owned' || run === 'produce-unowned') {
      if (run === 'produce-owned') await rpc('thread/resume', { threadId })
      await rpc('fixture/seedFailure')
      await rpc('thread/goal/set', { threadId, status: 'active', origin: 'automatic' })
    }
    const page = await rpc('thread/turn-page', { threadId })
    const olderPage = await rpc('thread/turn-page', { threadId, beforeTurnId: 'B' })
    console.log(JSON.stringify({ pid: process.pid, page, olderPage, notifications, durableAtPublish }))
  } finally {
    bridge.dispose()
  }
`

async function fixture(): Promise<{ codexHome: string; command: string; log: string }> {
  const codexHome = await mkdtemp(join(tmpdir(), 'codes-retry-bridge-disk-'))
  temporaryHomes.push(codexHome)
  const command = join(codexHome, 'fake-codex.mjs')
  await copyFile(nativeFixture, command)
  await chmod(command, 0o700)
  return { codexHome, command, log: join(codexHome, 'native-calls.jsonl') }
}

async function run(
  setup: Awaited<ReturnType<typeof fixture>>,
  mode: 'produce-owned' | 'produce-unowned' | 'read',
  variant: Variant = 'goal',
): Promise<ProcessReport> {
  return new Promise((resolveReport, reject) => {
    const child = spawn('bun', ['--eval', runBridge], {
      cwd: setup.codexHome,
      env: {
        PATH: process.env.PATH,
        CODEX_HOME: setup.codexHome,
        CODES_CODEX_COMMAND: setup.command,
        CODES_DISABLE_APP_SERVER_KEEPER: '1',
        CODES_GOAL_RETRY_FIXTURE_LOG: setup.log,
        CODES_GOAL_RETRY_FIXTURE_RUN: mode,
        CODES_GOAL_RETRY_FIXTURE_VARIANT: variant,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    children.add(child)
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8').on('data', value => { stdout += value })
    child.stderr.setEncoding('utf8').on('data', value => { stderr += value })
    const timeout = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error('Isolated bridge process timed out: ' + stderr))
    }, 12_000)
    child.once('error', error => { clearTimeout(timeout); reject(error) })
    child.once('close', code => {
      clearTimeout(timeout)
      children.delete(child)
      if (code !== 0) { reject(new Error('Isolated bridge exit ' + code + ': ' + stderr)); return }
      try { resolveReport(JSON.parse(stdout.trim()) as ProcessReport) } catch {
        reject(new Error('Invalid isolated bridge report: ' + stdout + '\n' + stderr))
      }
    })
  })
}

async function calls(log: string): Promise<NativeCall[]> {
  return (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as NativeCall)
}

function expectNativeFailuresPreserved(page: TurnPage): void {
  expect(page.thread.turns.map(turn => turn.id)).toEqual(['A', 'B', 'independent'])
  expect(page.thread.turns[0]).toMatchObject({
    status: 'failed', error: { message: 'Model capacity unavailable' },
    items: [{ id: 'A-commentary', text: 'Checking the fixture.' }, { id: 'A-tool', command: 'fixture check' }],
  })
  expect(page.thread.turns[1]).toMatchObject({ status: 'completed', items: [{ text: 'The retry succeeded.' }] })
  expect(page.thread.turns[2]).toMatchObject({ status: 'failed', error: { message: 'A separate task failed' } })
}

afterEach(async () => {
  await Promise.all([...children].map(child => new Promise<void>(resolveExit => {
    if (child.exitCode !== null || child.signalCode !== null) { resolveExit(); return }
    child.once('close', () => resolveExit())
    child.kill('SIGKILL')
  })))
  children.clear()
  await Promise.all(temporaryHomes.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe.skipIf(process.platform === 'win32')('Goal retry metadata across real bridge processes', { timeout: 30_000 }, () => {
  it('confirms a native Goal continuation and restores its link in a fresh read-only bridge process', async () => {
    const f = await fixture()
    const first = await run(f, 'produce-owned')
    const links = [{ failedTurnId: 'A', resumedTurnId: 'B' }]
    expect(first.page.codesGoalRetryLinks).toEqual(links)
    expect(first.olderPage.codesGoalRetryLinks).toEqual(links)
    expect(first.olderPage.thread.turns.map(turn => turn.id)).toEqual(['A'])
    expectNativeFailuresPreserved(first.page)
    expect(first.notifications).toMatchObject([{
      method: 'codes/thread/goalRetryLink', params: { threadId: 'retry-disk-thread', ...links[0] },
    }])
    expect(first.durableAtPublish).toEqual(links)

    const fresh = await run(f, 'read')
    expect(fresh.pid).not.toBe(first.pid)
    expect(fresh.page.codesGoalRetryLinks).toEqual(links)
    expect(fresh.olderPage.codesGoalRetryLinks).toEqual(links)
    expectNativeFailuresPreserved(fresh.page)
    expect(fresh.notifications).toEqual([])
    expect(fresh.durableAtPublish).toEqual([])

    const nativeCalls = await calls(f.log)
    expect(nativeCalls.filter(call => call.method === 'thread/items/list').length).toBeGreaterThan(0)
    expect(nativeCalls.filter(call => call.method === 'thread/read')).toHaveLength(4)
    expect(nativeCalls.filter(call => call.method === 'thread/read').every(call => call.params.includeTurns === false)).toBe(true)
    const reading = nativeCalls.filter(call => call.run === 'read')
    expect(reading.length).toBeGreaterThan(0)
    expect(reading.every(call => ['initialize', 'initialized', 'thread/read', 'thread/turns/list', 'thread/items/list'].includes(call.method))).toBe(true)
    expect(reading.filter(call => call.method === 'thread/read')).toHaveLength(2)
    expect(reading.filter(call => call.method === 'thread/read').every(call => call.params.includeTurns === false)).toBe(true)
    expect(nativeCalls.filter(call => call.method === 'thread/goal/set')).toHaveLength(1)
    expect(nativeCalls.filter(call => call.method === 'thread/resume')).toHaveLength(1)
    const records = join(f.codexHome, 'codes-goal-retry-links-v1', 't-' + Buffer.from('retry-disk-thread').toString('base64url'))
    expect(await readdir(records)).toEqual(['f-' + Buffer.from('A').toString('base64url') + '.json'])
  })

  it.each([
    ['produce-unowned', 'goal'],
    ['produce-owned', 'missing-provenance'],
    ['produce-owned', 'native-mail'],
    ['produce-owned', 'inherited-root'],
    ['produce-owned', 'parent-turn'],
    ['produce-owned', 'initiating-agent'],
    ['produce-owned', 'ordinary-input'],
  ] as const)('preserves failures when native provenance is unconfirmed (%s, %s)', async (mode, variant) => {
    const f = await fixture()
    const first = await run(f, mode, variant)
    expect(first.page.codesGoalRetryLinks).toEqual([])
    expect(first.notifications).toEqual([])
    expectNativeFailuresPreserved(first.page)
    const requests = await calls(f.log)
    expect(requests.filter(call => call.method === 'thread/goal/set')).toHaveLength(1)
    expect(requests.filter(call => call.method === 'thread/resume')).toHaveLength(mode === 'produce-owned' ? 1 : 0)
    const fresh = await run(f, 'read', variant)
    expect(fresh.page.codesGoalRetryLinks).toEqual([])
    expectNativeFailuresPreserved(fresh.page)
    expect((await readdir(f.codexHome)).some(name => name === 'codes-goal-retry-links-v1')).toBe(false)
  })
})
