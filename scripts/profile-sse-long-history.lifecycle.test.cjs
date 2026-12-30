// Lifecycle tests use the real fixture and runTrial with a synthetic page.
// The short A trial is not a browser or performance acceptance run.
const { after, test } = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { spawnSync } = require('node:child_process')
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const root = mkdtempSync(join(tmpdir(), 'codes-long-history-lifecycle-'))
mkdirSync(join(root, 'assets'))
writeFileSync(join(root, 'index.html'), '<script src="/assets/app.js"></script>')
writeFileSync(join(root, 'assets/app.js'), '// synthetic lifecycle build')
const overrides = {
  CODES_SSE_LONG_HISTORY_DIST: root,
  CODES_SSE_LONG_HISTORY_WARMUP_MS: '0',
  CODES_SSE_LONG_HISTORY_DURATION_MS: '1000',
  CODES_SSE_LONG_HISTORY_BLOCKS: '1',
}
const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]))
Object.assign(process.env, overrides)
const harnessPath = join(__dirname, 'profile-sse-long-history.cjs')
const { fixture, runTrial, buildIdentity, writeTrialCheckpoint } = require(harnessPath)
for (const [key, value] of Object.entries(previous)) {
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
}
after(() => rmSync(root, { recursive: true, force: true }))

const truncatedStream = 'Failed to load resource: net::ERR_INCOMPLETE_CHUNKED_ENCODING'
const consoleError = text => ({ type: () => 'error', text: () => text })
async function within(promise, ms = 3000) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Lifecycle test deadline exceeded')), ms) })])
  } finally { clearTimeout(timer) }
}

function syntheticBrowser({ beforeCleanup, duringCleanup, closeError, abortDuringNavigation = false } = {}) {
  const page = new EventEmitter()
  const cdp = new EventEmitter()
  const savedPageListeners = new Map()
  const on = page.on.bind(page)
  page.on = (event, listener) => { savedPageListeners.set(event, listener); return on(event, listener) }
  const state = { draft: '', reader: null, socket: null, contextClosed: false, cdpCommands: [] }
  cdp.send = async (method, params) => { state.cdpCommands.push({ method, params }) }
  const history = { userCount: 100, assistantCount: 100, complete: true }
  const scenario = { following: 'false', bottomGap: 200, status: 'ready', emptyComposerStop: false,
    live: { commandOutputsFolded: true, outerActivityGroupsFolded: true, mountedOutputBodies: 0 } }
  page.locator = () => ({ first() { return this }, async waitFor() {}, async fill(value) { state.draft = value }, async inputValue() { return state.draft } })
  page.goto = async url => {
    const response = await fetch(new URL('/codex-api/events', url))
    state.reader = response.body.getReader()
    cdp.emit('Network.responseReceived', { requestId: 'fixture-events', response: { mimeType: 'text/event-stream' } })
    const ready = await state.reader.read()
    assert.match(new TextDecoder().decode(ready.value), /event: ready/u)
    cdp.emit('Network.dataReceived', { requestId: 'fixture-events', dataLength: ready.value.length })
    if (abortDuringNavigation) {
      await state.reader.cancel('active cancellation during navigation')
      await Bun.sleep(30)
      return
    }
    const rpcUrl = new URL('/codex-api/rpc', url)
    rpcUrl.protocol = 'ws:'
    state.socket = new WebSocket(rpcUrl)
    await within(new Promise((resolve, reject) => {
      state.socket.addEventListener('open', resolve, { once: true })
      state.socket.addEventListener('error', reject, { once: true })
    }))
    let request = 0
    async function rpc(method, params) {
      const id = ++request
      const answer = within(new Promise((resolve, reject) => {
        const listener = event => {
          const message = JSON.parse(event.data)
          if (message.id !== id) return
          state.socket.removeEventListener('message', listener)
          if (message.error) reject(new Error(JSON.stringify(message.error)))
          else resolve(message.result)
        }
        state.socket.addEventListener('message', listener)
      }))
      state.socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
      return answer
    }
    let beforeTurnId
    for (let index = 0; index < 10; index++) {
      const result = await rpc('thread/turn-page', { limit: 10, beforeTurnId })
      assert.equal(result.thread.turns.length, 10)
      beforeTurnId = result.thread.turns[0].id
    }
  }
  page.evaluate = async (callback, argument) => {
    const source = String(callback)
    if (typeof argument === 'number') return { ...history }
    if (argument && 'thread' in argument) return structuredClone(scenario)
    if (source.includes('users: document.querySelectorAll')) return { users: 100, assistants: 100 }
    if (source.includes('longTaskCount: tasks.length')) {
      let dispatched = false
      return { longTaskCount: 0,
        get longTaskDurationMs() {
          if (!dispatched && beforeCleanup) {
            dispatched = true
            // The owning trial reads this after the final awaited metric.
            // Its synchronous checks finish before this microtask runs, but
            // the outer runTrial finally block has not started cleanup yet.
            queueMicrotask(() => beforeCleanup(page))
          }
          return 0
        },
        longTaskP50Ms: 0, longTaskP95Ms: 0, frameStallsOver50: 0, frameStallsOver100: 0, maxFrameMs: 0 }
    }
    if (source.includes('PerformanceObserver') || source.includes('measurementStart = performance.now()') || source.includes('requestAnimationFrame')) return undefined
    throw new Error('Unhandled synthetic page evaluation: ' + source.slice(0, 120))
  }
  const context = {
    async newPage() { return page },
    async newCDPSession() { return cdp },
    async close() {
      state.contextClosed = true
      duringCleanup?.(page)
      state.socket?.close()
      await state.reader?.cancel('intentional synthetic context cleanup').catch(() => {})
      page.emit('close')
      if (closeError) throw closeError
    },
  }
  return { browser: { async newContext() { return context } }, page, cdp, state, savedPageListeners }
}

async function trial(options) {
  const value = syntheticBrowser(options)
  const result = await runTrial(value.browser, 'A', 0, 1, buildIdentity())
  assert.equal(value.state.contextClosed, true)
  assert.ok(result.finishedAt >= result.cleanupStartedAt)
  return { ...value, result }
}

test('actual runTrial keeps the intentional SSE shutdown clean and returns stable snapshots', async () => {
  const value = await trial({ duringCleanup: page => { page.emit('console', consoleError(truncatedStream)); page.emit('crash') } })
  assert.equal(value.result.lastCheckpoint, 'verified')
  assert.notEqual(value.result.failed, true)
  assert.deepEqual(value.result.errors, [])
  assert.equal(value.result.fixtureFailure, null)
  assert.equal(value.result.bodyComplete, true)
  assert.equal(value.result.draftComplete, true)
  assert.equal(value.result.successfulInputProbes, 1)
  assert.equal(value.result.rpc['thread/turn-page'], 10)
  assert.equal(value.result.sse.requestCount, 1)
  assert.deepEqual(value.state.cdpCommands.at(-1), { method: 'Network.emulateNetworkConditions', params: { offline: false, latency: 40, downloadThroughput: 125000, uploadThroughput: 125000 } })
  const snapshot = JSON.stringify(value.result)
  for (const [event, callback] of value.savedPageListeners) {
    if (event === 'console') callback(consoleError('late retained callback'))
    else if (event === 'pageerror') callback(new Error('late retained pageerror'))
    else callback()
    assert.equal(value.page.listenerCount(event), 0)
  }
  value.cdp.emit('Network.eventSourceMessageReceived', { requestId: 'fixture-events', timestamp: 1, data: JSON.stringify({ method: 'turn/started', params: { turn: { id: 'late' } } }) })
  value.cdp.emit('Network.eventSourceMessageReceived', { requestId: 'fixture-events', timestamp: 2, data: JSON.stringify({ method: 'item/agentMessage/delta', atIso: 'late' }) })
  value.cdp.emit('Network.dataReceived', { requestId: 'fixture-events', dataLength: 999 })
  await value.state.reader.cancel('late stream cancellation').catch(() => {})
  await Bun.sleep(50)
  assert.equal(JSON.stringify(value.result), snapshot)
})

for (const [name, emit, expected] of [
  ['console error', page => page.emit('console', consoleError(truncatedStream)), truncatedStream],
  ['page error', page => page.emit('pageerror', new Error('late precleanup pageerror')), 'late precleanup pageerror'],
  ['page crash', page => page.emit('crash'), 'Browser page crashed during verified'],
  ['page close', page => page.emit('close'), 'Browser page closed during verified'],
]) {
  test('actual runTrial fails a ' + name + ' after its verified checkpoint and before cleanup', async () => {
    const { result } = await trial({ beforeCleanup: emit })
    assert.equal(result.lastCheckpoint, 'verified')
    assert.equal(result.failed, true)
    assert.deepEqual(result.errors, [expected])
    assert.equal(result.fixtureFailure, null)
  })
}

for (const [name, emit, expected] of [
  ['other console failure', page => page.emit('console', consoleError(truncatedStream + ' (other resource)')), truncatedStream + ' (other resource)'],
  ['page exception', page => page.emit('pageerror', new Error('unexpected cleanup pageerror')), 'unexpected cleanup pageerror'],
]) {
  test('actual runTrial retains a cleanup ' + name, async () => {
    const { result } = await trial({ duringCleanup: emit })
    assert.equal(result.failed, true)
    assert.deepEqual(result.errors, [expected])
    assert.equal(result.lastCheckpoint, 'verified')
  })
}

test('actual runTrial retains context cleanup failure', async () => {
  const { result } = await trial({ closeError: new Error('synthetic context close failed') })
  assert.equal(result.failed, true)
  assert.deepEqual(result.errors, ['Browser context cleanup failed: Error: synthetic context close failed'])
  assert.equal(result.lastCheckpoint, 'verified')
})

test('active reader cancellation keeps the first fixture cause and stops all emission', async () => {
  const api = fixture('B')
  try {
    const response = await fetch(new URL('/codex-api/events', api.url))
    const reader = response.body.getReader()
    await reader.read()
    api.beginWorkload()
    await Bun.sleep(150)
    await reader.cancel('unexpected active reader loss')
    await within(api.failed)
    const first = structuredClone(api.failure())
    assert.match(first.stage, /^(stream.cancel|request.abort|stream.enqueue)$/u)
    const counts = { ticks: api.ticks().actual, frames: api.counters.frames, bytes: api.counters.sentBytes }
    await Bun.sleep(150)
    assert.deepEqual(api.failure(), first)
    assert.deepEqual({ ticks: api.ticks().actual, frames: api.counters.frames, bytes: api.counters.sentBytes }, counts)
    assert.equal(api.counters.errors.length, 1)
    assert.throws(() => api.throwIfFailed(), /Fixture .* failed/u)
  } finally { api.close() }
})

test('actual runTrial fails active cancellation and checkpoints retain completed evidence', async () => {
  const value = syntheticBrowser({ abortDuringNavigation: true })
  const result = await runTrial(value.browser, 'B', 0, 2, buildIdentity())
  assert.equal(result.failed, true)
  assert.equal(result.lastCheckpoint, 'navigation')
  assert.ok(result.fixtureFailure)
  assert.equal(value.state.contextClosed, true)
  const checkpointPath = join(root, 'cancel.checkpoint.json')
  const prior = { block: 1, position: 1, condition: 'A', errors: [], priorEvidence: true }
  writeTrialCheckpoint(checkpointPath, { identity: buildIdentity(), trials: [prior, result], runErrors: [], finished: true })
  const checkpoint = JSON.parse(readFileSync(checkpointPath, 'utf8'))
  assert.equal(checkpoint.sequence, 'AB')
  assert.equal(checkpoint.trials[0].priorEvidence, true)
  assert.equal(checkpoint.trials[1].fixtureFailure.message, result.fixtureFailure.message)
  assert.equal(checkpoint.correctnessPassed, false)
  assert.equal(checkpoint.performanceBaselineValid, false)
  assert.equal(checkpoint.finished, true)
})

test('fresh default module keeps the 900-tick workload and formal checkpoint defaults', () => {
  const output = join(root, 'defaults.checkpoint.json')
  const env = { ...process.env, CODES_SSE_LONG_HISTORY_DIST: root }
  for (const key of ['CODES_SSE_LONG_HISTORY_WARMUP_MS', 'CODES_SSE_LONG_HISTORY_DURATION_MS', 'CODES_SSE_LONG_HISTORY_BLOCKS']) delete env[key]
  const program = [
    'const assert = require("node:assert/strict")',
    'const { fixture, writeTrialCheckpoint } = require(' + JSON.stringify(harnessPath) + ')',
    'const api = fixture("B")',
    'try { assert.deepEqual(api.ticks(), { actual: 0, warmup: 300, measured: 600, total: 900 }) } finally { api.close() }',
    'writeTrialCheckpoint(' + JSON.stringify(output) + ', { identity: {}, trials: [], runErrors: [], finished: true })',
  ].join(';')
  const child = spawnSync(process.execPath, ['-e', program], { env, encoding: 'utf8', timeout: 5000 })
  assert.equal(child.status, 0, child.stderr || child.error?.message)
  assert.equal(child.signal, null)
  const checkpoint = JSON.parse(readFileSync(output, 'utf8'))
  assert.deepEqual([checkpoint.warmupMs, checkpoint.durationMs, checkpoint.blocks], [30000, 60000, 3])
  assert.equal(checkpoint.requestedSequence, 'ABBAABBAABBA')
  assert.equal(checkpoint.correctnessPassed, false)
  assert.equal(checkpoint.performanceBaselineValid, false)
})
