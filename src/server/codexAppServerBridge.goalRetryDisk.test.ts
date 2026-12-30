import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { chmod, copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

type Row = Record<string, unknown>
type Turn = Row & { id: string; status: string; items: Row[] }
type TurnPage = { thread: { id: string; turns: Turn[] }; codesGoalRetryLinks: Row[]; codesGoalRetryActivity?: Row | null }
type ProcessReport = {
  pid: number
  page: TurnPage
  olderPage: TurnPage
  preInputPage?: TurnPage
  activePage?: TurnPage
  afterMailPage?: TurnPage
  rawNotifications: number
  nativeMethodsDuringMail: string[]
  notifications: Row[]
  transitions: Array<{ method: string; params: Row }>
  browserTransitions: Array<{ method: string; params: Row }>
  browserHasPrivateInput: boolean
  durableBeforeComplete?: string[]
  durableAtPublish: Row[]
}
type NativeCall = { run: string; pid: number; method: string; params: Row }
type Variant = 'goal' | 'postproof-mail' | 'missing-provenance' | 'native-mail' | 'inherited-root' | 'parent-turn' | 'initiating-agent' | 'ordinary-input' | 'malformed-input'

const bridgeUrl = new URL('./codexAppServerBridge.ts', import.meta.url).href
const sseDecoderUrl = new URL('../api/sseNotificationProjection.ts', import.meta.url).href
const nativeFixture = fileURLToPath(new URL('./fixtures/goalRetryDiskAppServer.mjs', import.meta.url))
const children = new Set<ChildProcessWithoutNullStreams>()
const temporaryHomes: string[] = []

// Each invocation imports the actual bridge in a new OS process. Its only
// native peer is the local fixture; the Goal retry store uses real temp files.
const runBridge = `
  import assert from 'node:assert/strict'
  import { EventEmitter } from 'node:events'
  import { readFileSync, readdirSync } from 'node:fs'
  import { join } from 'node:path'
  import { Readable } from 'node:stream'
  const { createCodexBridgeMiddleware } = await import(${JSON.stringify(bridgeUrl)})
  const { createSseNotificationDecoder } = await import(${JSON.stringify(sseDecoderUrl)})
  const threadId = 'retry-disk-thread'
  const run = process.env.CODES_GOAL_RETRY_FIXTURE_RUN
  const bridge = createCodexBridgeMiddleware()
  const notifications = []
  const transitions = []
  const durableAtPublish = []
  const waiters = new Set()
  let rawNotifications = 0
  const directory = join(process.env.CODEX_HOME, 'codes-goal-retry-links-v1',
    't-' + Buffer.from(threadId).toString('base64url'))
  bridge.subscribeNotifications(value => {
    if (value.method === 'rawResponseItem/completed') rawNotifications += 1
    if (['codes/thread/goalRetryActivity', 'codes/thread/goalRetryLink'].includes(value.method)) transitions.push(value)
    for (const wake of waiters) wake()
    if (value.method !== 'codes/thread/goalRetryLink') return
    notifications.push(value)
    const file = join(directory, 'f-' + Buffer.from(value.params.failedTurnId).toString('base64url') + '.json')
    durableAtPublish.push(JSON.parse(readFileSync(file, 'utf8')))
  })
  function waitFor(predicate, label = 'Expected early verified activity before fixture completion') {
    if (transitions.some(predicate)) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const check = () => {
        if (!transitions.some(predicate)) return
        clearTimeout(timeout)
        waiters.delete(check)
        resolve()
      }
      const timeout = setTimeout(() => { waiters.delete(check); reject(new Error(label)) }, 5000)
      waiters.add(check)
    })
  }
  const browserChunks = []
  const browserResponse = Object.assign(new EventEmitter(), {
    statusCode: 0, writableEnded: false, destroyed: false, setHeader() {},
    write(chunk) { browserChunks.push(String(chunk)); return true },
    end(chunk) { if (chunk) browserChunks.push(String(chunk)); this.writableEnded = true; this.emit('finish') },
    destroy() { this.destroyed = true; this.emit('close') },
  })
  async function connectBrowser() {
    const request = Object.assign(Readable.from([]), { method: 'GET', url: '/codex-api/events?projection=1', headers: {} })
    await bridge(request, browserResponse, () => { throw new Error('SSE route was not handled') })
    assert.equal(browserResponse.statusCode, 200)
  }
  async function rpc(method, params = {}) {
    const response = await bridge.dispatchRpc({ method, params })
    if (response.status !== 200) throw new Error(JSON.stringify({ method, response }))
    return response.body.result
  }
  try {
    let preInputPage, activePage, afterMailPage, durableBeforeComplete
    let nativeMethodsDuringMail = []
    await connectBrowser()
    if (run === 'produce-owned' || run === 'produce-unowned') {
      if (run === 'produce-owned') await rpc('thread/resume', { threadId })
      await rpc('fixture/seedFailure')
      await rpc('thread/goal/set', { threadId, status: 'active', origin: 'automatic' })
      preInputPage = await rpc('thread/turn-page', { threadId })
      await rpc('fixture/recordRetryInput')
      if (run === 'produce-owned' && ['goal', 'postproof-mail'].includes(process.env.CODES_GOAL_RETRY_FIXTURE_VARIANT)) {
        await waitFor(value => value.method === 'codes/thread/goalRetryActivity' && value.params.active === true)
      }
      activePage = await rpc('thread/turn-page', { threadId })
      try { durableBeforeComplete = readdirSync(directory) } catch (error) { if (error.code === 'ENOENT') durableBeforeComplete = []; else throw error }
      assert.equal(activePage.thread.turns.find(turn => turn.id === 'B')?.status, 'inProgress')
      assert.equal(transitions.some(value => value.method === 'codes/thread/goalRetryLink'), false)
      if (process.env.CODES_GOAL_RETRY_FIXTURE_VARIANT === 'postproof-mail') {
        const readCalls = () => readFileSync(process.env.CODES_GOAL_RETRY_FIXTURE_LOG, 'utf8').trim().split('\\n').map(line => JSON.parse(line))
        const beforeMailCalls = readCalls().length
        await rpc('fixture/recordAgentMail')
        await waitFor(value => value.method === 'codes/thread/goalRetryActivity' && value.params.active === false,
          'Raw-disabled same-turn native mail did not revoke active coverage before completion')
        nativeMethodsDuringMail = readCalls().slice(beforeMailCalls).map(call => call.method)
        afterMailPage = await rpc('thread/turn-page', { threadId })
        assert.equal(afterMailPage.thread.turns.find(turn => turn.id === 'B')?.status, 'inProgress')
        assert.equal(afterMailPage.codesGoalRetryActivity, null)
        assert.deepEqual(afterMailPage.codesGoalRetryLinks, [])
      }
      await rpc('fixture/finishRetry')
    }
    const page = await rpc('thread/turn-page', { threadId })
    const olderPage = await rpc('thread/turn-page', { threadId, beforeTurnId: 'B' })
    const decode = createSseNotificationDecoder()
    const browserTransitions = browserChunks.flatMap(chunk => {
      if (!chunk.startsWith('data: ')) return []
      const event = decode(JSON.parse(chunk.slice(6)))
      return event && ['codes/thread/goalRetryActivity', 'codes/thread/goalRetryLink'].includes(event.method) ? [event] : []
    })
    const browserHasPrivateInput = browserChunks.join('').includes('INTERNAL_GOAL_CONTEXT_MUST_NOT_REACH_BROWSER')
      || browserChunks.join('').includes('INTERNAL_AGENT_MAIL_MUST_NOT_REACH_BROWSER')
      || browserChunks.join('').includes('rawResponseItem/completed') || browserChunks.join('').includes('goal.internal_context')
      || browserChunks.join('').includes('inter_agent_communication')
    console.log(JSON.stringify({ pid: process.pid, page, olderPage, preInputPage, activePage, afterMailPage, rawNotifications,
      nativeMethodsDuringMail, durableBeforeComplete,
      notifications, transitions, browserTransitions, browserHasPrivateInput, durableAtPublish }))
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
        HOME: setup.codexHome,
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
    expect(first.preInputPage).toMatchObject({ codesGoalRetryActivity: null, codesGoalRetryLinks: [] })
    expect(first.activePage).toMatchObject({ codesGoalRetryActivity: links[0], codesGoalRetryLinks: [],
      thread: { turns: [{ id: 'A', status: 'failed', error: { message: 'Model capacity unavailable' } }, { id: 'B', status: 'inProgress' }] } })
    expect(first.durableBeforeComplete).toEqual([])
    expect(first.transitions.map(value => [value.method, value.params.active])).toEqual([
      ['codes/thread/goalRetryActivity', true], ['codes/thread/goalRetryLink', undefined], ['codes/thread/goalRetryActivity', false],
    ])
    expect(first.browserTransitions.map(value => [value.method, value.params.active])).toEqual(
      first.transitions.map(value => [value.method, value.params.active]))
    for (const transition of first.browserTransitions) {
      expect(transition.params).toEqual({ threadId: 'retry-disk-thread', ...links[0],
        ...(transition.method === 'codes/thread/goalRetryActivity' ? { active: transition.params.active } : {}) })
      expect(Buffer.byteLength(JSON.stringify(transition))).toBeLessThan(300)
    }
    expect(first.browserHasPrivateInput).toBe(false)
    expect(first.rawNotifications).toBe(0)
    expect(first.page.codesGoalRetryLinks).toEqual(links)
    expect(first.page.codesGoalRetryActivity).toBeNull()
    expect(first.olderPage.codesGoalRetryLinks).toEqual(links)
    expect(first.olderPage).not.toHaveProperty('codesGoalRetryActivity')
    expect(first.olderPage.thread.turns.map(turn => turn.id)).toEqual(['A'])
    expectNativeFailuresPreserved(first.page)
    expect(first.notifications).toMatchObject([{
      method: 'codes/thread/goalRetryLink', params: { threadId: 'retry-disk-thread', ...links[0] },
    }])
    expect(first.durableAtPublish).toEqual(links)

    const fresh = await run(f, 'read')
    expect(fresh.pid).not.toBe(first.pid)
    expect(fresh.page.codesGoalRetryLinks).toEqual(links)
    expect(fresh.page.codesGoalRetryActivity).toBeNull()
    expect(fresh.olderPage.codesGoalRetryLinks).toEqual(links)
    expect(fresh.olderPage).not.toHaveProperty('codesGoalRetryActivity')
    expectNativeFailuresPreserved(fresh.page)
    expect(fresh.notifications).toEqual([])
    expect(fresh.transitions).toEqual([])
    expect(fresh.browserTransitions).toEqual([])
    expect(fresh.browserHasPrivateInput).toBe(false)
    expect(fresh.rawNotifications).toBe(0)
    expect(fresh.durableAtPublish).toEqual([])

    const nativeCalls = await calls(f.log)
    expect(nativeCalls.some(call => call.params.experimentalRawEvents === true)).toBe(false)
    expect(nativeCalls.filter(call => call.method === 'thread/items/list').length).toBeGreaterThan(0)
    expect(nativeCalls.filter(call => call.method === 'thread/read')).toHaveLength(6)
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

  it('revokes already-proven local coverage on same-turn native mail with raw events disabled', async () => {
    const f = await fixture()
    const first = await run(f, 'produce-owned', 'postproof-mail')
    const pair = { failedTurnId: 'A', resumedTurnId: 'B' }
    expect(first.rawNotifications).toBe(0)
    expect(first.preInputPage).toMatchObject({ codesGoalRetryActivity: null, codesGoalRetryLinks: [] })
    expect(first.activePage).toMatchObject({ codesGoalRetryActivity: pair, codesGoalRetryLinks: [],
      thread: { turns: [{ id: 'A', status: 'failed' }, { id: 'B', status: 'inProgress' }] } })
    expect(first.durableBeforeComplete).toEqual([])
    // This page is read only after the input-only append produces active:false,
    // and before any B completion. A final verifier alone cannot satisfy it.
    expect(first.afterMailPage).toMatchObject({ codesGoalRetryActivity: null, codesGoalRetryLinks: [],
      thread: { turns: [{ id: 'A', status: 'failed', error: { message: 'Model capacity unavailable' } },
        { id: 'B', status: 'inProgress' }] } })
    expect(first.nativeMethodsDuringMail).toEqual(['fixture/recordAgentMail'])
    expect(first.transitions.map(({ method, params }) => ({ method, params }))).toEqual([
      { method: 'codes/thread/goalRetryActivity', params: { threadId: 'retry-disk-thread', ...pair, active: true } },
      { method: 'codes/thread/goalRetryActivity', params: { threadId: 'retry-disk-thread', ...pair, active: false } },
    ])
    expect(first.browserTransitions.map(({ method, params }) => ({ method, params }))).toEqual(
      first.transitions.map(({ method, params }) => ({ method, params })))
    expect(first.browserTransitions.every(value => Buffer.byteLength(JSON.stringify(value)) < 300)).toBe(true)
    expect(first.browserHasPrivateInput).toBe(false)
    expect(first.page.codesGoalRetryLinks).toEqual([])
    expect(first.page.codesGoalRetryActivity).toBeNull()
    expect(first.olderPage.codesGoalRetryLinks).toEqual([])
    expect(first.notifications).toEqual([])
    expect(first.durableAtPublish).toEqual([])
    const resumed = first.page.thread.turns.find(turn => turn.id === 'B')
    expect(resumed).toMatchObject({ status: 'completed', items: [
      { id: 'B-commentary', text: 'Continuing public work after incoming Agent mail.' },
      { id: 'B-tool', command: 'fixture continue-after-mail', aggregatedOutput: 'Public tool output after incoming Agent mail.' },
      { id: 'B-answer', text: 'The retry succeeded.' },
    ] })
    expect(first.page.thread.turns.find(turn => turn.id === 'A')).toMatchObject({ status: 'failed', error: { message: 'Model capacity unavailable' } })
    expect(first.page.thread.turns.find(turn => turn.id === 'independent')).toMatchObject({ status: 'failed', error: { message: 'A separate task failed' } })

    const fresh = await run(f, 'read', 'postproof-mail')
    expect(fresh.pid).not.toBe(first.pid)
    expect(fresh.page.codesGoalRetryLinks).toEqual([])
    expect(fresh.page.codesGoalRetryActivity).toBeNull()
    expect(fresh.transitions).toEqual([])
    expect(fresh.rawNotifications).toBe(0)
    expect(fresh.browserHasPrivateInput).toBe(false)
    expect(fresh.page.thread.turns).toEqual(first.page.thread.turns)
    const nativeCalls = await calls(f.log)
    expect(nativeCalls.some(call => call.params.experimentalRawEvents === true)).toBe(false)
    const reading = nativeCalls.filter(call => call.run === 'read')
    expect(reading.length).toBeGreaterThan(0)
    expect(reading.every(call => ['initialize', 'initialized', 'thread/read', 'thread/turns/list', 'thread/items/list'].includes(call.method))).toBe(true)
    expect(nativeCalls.filter(call => call.method === 'thread/read').every(call => call.params.includeTurns === false)).toBe(true)
    expect(nativeCalls.filter(call => call.method === 'thread/goal/set')).toHaveLength(1)
    expect(nativeCalls.filter(call => call.method === 'thread/resume')).toHaveLength(1)
    expect((await readdir(f.codexHome)).some(name => name === 'codes-goal-retry-links-v1')).toBe(false)
  })

  it.each([
    ['produce-unowned', 'goal'],
    ['produce-owned', 'missing-provenance'],
    ['produce-owned', 'native-mail'],
    ['produce-owned', 'inherited-root'],
    ['produce-owned', 'parent-turn'],
    ['produce-owned', 'initiating-agent'],
    ['produce-owned', 'ordinary-input'],
    ['produce-owned', 'malformed-input'],
  ] as const)('preserves failures when native provenance is unconfirmed (%s, %s)', async (mode, variant) => {
    const f = await fixture()
    const first = await run(f, mode, variant)
    expect(first.preInputPage).toMatchObject({ codesGoalRetryActivity: null, codesGoalRetryLinks: [] })
    expect(first.activePage).toMatchObject({ codesGoalRetryActivity: null, codesGoalRetryLinks: [] })
    expect(first.durableBeforeComplete).toEqual([])
    expect(first.page.codesGoalRetryLinks).toEqual([])
    expect(first.page.codesGoalRetryActivity).toBeNull()
    expect(first.notifications).toEqual([])
    expect(first.transitions).toEqual([])
    expect(first.browserTransitions).toEqual([])
    expect(first.browserHasPrivateInput).toBe(false)
    expect(first.rawNotifications).toBe(0)
    expectNativeFailuresPreserved(first.page)
    const requests = await calls(f.log)
    expect(requests.filter(call => call.method === 'thread/goal/set')).toHaveLength(1)
    expect(requests.filter(call => call.method === 'thread/resume')).toHaveLength(mode === 'produce-owned' ? 1 : 0)
    const fresh = await run(f, 'read', variant)
    expect(fresh.page.codesGoalRetryLinks).toEqual([])
    expect(fresh.page.codesGoalRetryActivity).toBeNull()
    expect(fresh.transitions).toEqual([])
    expectNativeFailuresPreserved(fresh.page)
    expect((await readdir(f.codexHome)).some(name => name === 'codes-goal-retry-links-v1')).toBe(false)
  })
})
