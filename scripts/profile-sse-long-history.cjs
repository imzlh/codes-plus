// Controlled long-history SSE A/B profile against the built CodeS UI.
// Every request stays on an isolated 127.0.0.1 Bun fixture; no Codex process,
// credentials, model calls, saved conversations, or production service is used.
const { chromium } = require('playwright')
const { createHash } = require('node:crypto')
const { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } = require('node:fs')
const { cpus, loadavg } = require('node:os')
const { join, relative, resolve } = require('node:path')
const { createSseNotificationBatch } = require('../src/server/sseNotificationBatch.ts')
const { createSseNotificationProjection } = require('../src/server/sseNotificationProjection.ts')
const { ToolNotificationPreview } = require('../src/server/toolOutputProjection.ts')

const dist = resolve(process.env.CODES_SSE_LONG_HISTORY_DIST ?? join(__dirname, '../dist'))
const threadId = '11111111-1111-4111-8111-111111111111'
const historyTurnCount = 100
const historyMessageCount = historyTurnCount * 2
const warmupMs = Number(process.env.CODES_SSE_LONG_HISTORY_WARMUP_MS ?? 30_000)
const durationMs = Number(process.env.CODES_SSE_LONG_HISTORY_DURATION_MS ?? 60_000)
const blocks = Number(process.env.CODES_SSE_LONG_HISTORY_BLOCKS ?? 3)
const heartbeatMs = 20_000
// Stay below the production preview budget for one tool while keeping tool
// output active throughout warmup and measurement. Do not bypass projection.
const toolTicksPerItem = 20
const throttle = { offline: false, latency: 40, downloadThroughput: 125_000, uploadThroughput: 125_000 }
const viewport = { width: 1440, height: 980 }
const scenario = 'expanded-history-detached-reading-folded-tool-output'
const liveTurnId = 'live-turn'

function listFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? listFiles(path) : [path]
  })
}

function hashDist() {
  const hash = createHash('sha256')
  for (const file of listFiles(dist).sort()) {
    hash.update(relative(dist, file).replaceAll('\\', '/'))
    hash.update('\0')
    hash.update(readFileSync(file))
    hash.update('\0')
  }
  return hash.digest('hex')
}

function buildIdentity() {
  const html = readFileSync(join(dist, 'index.html'))
  const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
  const assets = [...html.toString().matchAll(/(?:src|href)="(\/assets\/[^"]+)"/gu)].map(match => match[1])
  if (!assets.some(asset => asset.endsWith('.js'))) throw new Error('Built HTML has no frontend entry asset')
  return {
    directorySha256: hashDist(),
    htmlSha256: sha256(html),
    entryAssets: assets.map(asset => ({ path: asset, sha256: sha256(readFileSync(join(dist, asset.slice(1)))) })),
  }
}

function verifyBuildIdentity(expected) {
  const observed = buildIdentity()
  if (JSON.stringify(observed) !== JSON.stringify(expected)) throw new Error('Built frontend changed during benchmark')
  return observed
}

function cadenceSummary(samples) {
  const intervals = samples.slice(1).map((sample, index) => sample.observedMs - samples[index].observedMs)
  const lateness = samples.flatMap(sample => typeof sample.latenessMs === 'number' ? [sample.latenessMs] : [])
  return {
    count: samples.length,
    firstMs: samples.at(0)?.observedMs ?? null,
    lastMs: samples.at(-1)?.observedMs ?? null,
    intervalMs: describe(intervals),
    sourceLatenessMs: describe(lateness),
    intervalsOver150Ms: intervals.filter(value => value > 150).length,
    intervalsUnder50Ms: intervals.filter(value => value < 50).length,
  }
}

function makeHistory() {
  const turns = []
  for (let index = 0; index < historyTurnCount; index++) {
    const number = String(index + 1).padStart(3, '0')
    turns.push({
      id: `fixture-turn-${number}`,
      status: 'completed',
      error: null,
      items: [
        {
          id: `fixture-user-${number}`,
          type: 'userMessage',
          content: [{ type: 'text', text: `Archive request ${number}: inspect the stable test fixture.`, text_elements: [] }],
        },
        {
          id: `fixture-answer-${number}`,
          type: 'agentMessage',
          text: `Archive reply ${number}: the fixture record is complete.`,
        },
      ],
    })
  }
  return turns
}

function percentile(values, percentage) {
  if (!values.length) return null
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.max(0, Math.ceil(sorted.length * percentage) - 1)]
}

function describe(samples) {
  const values = samples.filter(value => typeof value === 'number' && Number.isFinite(value))
  return {
    count: values.length,
    min: values.length ? Math.min(...values) : null,
    p50: percentile(values, 0.50),
    p95: percentile(values, 0.95),
    max: values.length ? Math.max(...values) : null,
  }
}

function fixture(condition) {
  const history = makeHistory()
  const baseThread = {
    id: threadId,
    cwd: '/fixture',
    name: 'Long-history SSE fixture',
    preview: 'Long-history SSE fixture',
    createdAt: 1_700_000_000,
    updatedAt: 1_700_000_100,
    status: { type: 'idle' },
  }
  const counters = {
    requests: 0,
    frames: 0,
    sentBytes: 0,
    byPhase: {},
    notificationFrames: {},
    sourceTicks: [],
    sentAssistantTicks: [],
    workload: { assistantDeltas: 0, toolOutputDeltas: 0, suppressedToolOutputDeltas: 0, deferredToolOutputDeltas: 0, deferredToolCompletions: 0, toolsStarted: 0, toolsCompleted: 0, byPhase: {} },
    rpc: {},
    errors: [],
    streamLifecycle: [],
  }
  let stream
  let phase = 'setup'
  let heartbeatTimer
  let workTimer
  let workloadStartedAt
  let workTick = 0
  let assistantBody = ''
  let toolBody = ''
  let closed = false
  let cleanupStarted = false
  let failure
  let resolveFailure
  const failed = new Promise(resolve => { resolveFailure = resolve })
  let workloadBegan = false
  const completedTools = []
  const makeTool = index => ({ id: `live-tool-${index}`, type: 'commandExecution', command: 'bun run test:unit', cwd: '/fixture', status: 'inProgress' })
  let tool = makeTool(0)
  const answer = { id: 'live-answer', type: 'agentMessage', phase: 'final_answer', text: '' }
  const liveTurn = { id: liveTurnId, status: 'inProgress', items: [] }
  const preview = new ToolNotificationPreview()
  const encode = createSseNotificationProjection({ reuseText: true, reuseChangedText: true })
  const warmupTicks = Math.ceil(warmupMs / 100)
  const measuredTicks = Math.ceil(durationMs / 100)
  const totalTicks = warmupTicks + measuredTicks

  function recordLifecycle(event, reason) {
    counters.streamLifecycle.push({ event, atIso: new Date().toISOString(), phase, workTick,
      ...(reason === undefined ? {} : { reason: String(reason) }) })
  }

  function stopTimers() {
    endWorkload()
    if (heartbeatTimer) clearInterval(heartbeatTimer)
    heartbeatTimer = undefined
    batch.close()
  }

  function fail(error, stage) {
    if (cleanupStarted || failure) return
    const cause = error instanceof Error ? error : new Error(String(error))
    failure = { stage, message: cause.message, stack: cause.stack ?? null, phase, workTick, atIso: new Date().toISOString() }
    counters.errors.push('Fixture ' + stage + ' failed: ' + String(cause))
    recordLifecycle('failure:' + stage, cause)
    closed = true
    stopTimers()
    resolveFailure(cause)
  }

  function noteFrame(frame, method) {
    if (closed) return
    const bytes = Buffer.from(frame)
    try {
      if (!stream) throw new Error('SSE stream is unavailable')
      stream.enqueue(bytes)
    } catch (error) {
      fail(error, 'stream.enqueue')
      return
    }
    counters.frames++
    counters.sentBytes += bytes.length
    const entry = counters.byPhase[phase] ??= { frames: 0, bytes: 0 }
    entry.frames++
    entry.bytes += bytes.length
    if (method) counters.notificationFrames[method] = (counters.notificationFrames[method] ?? 0) + 1
  }

  const batch = createSseNotificationBatch(event => {
    try {
      if (event.method === 'item/agentMessage/delta') counters.sentAssistantTicks.push({
        observedMs: performance.now() - workloadStartedAt, atIso: event.atIso,
      })
      noteFrame(`data: ${JSON.stringify(event)}\n\n`, event.method)
    } catch (error) {
      fail(error, 'batch.send')
    }
  })

  function emit(method, data) {
    if (closed) return
    const projected = preview.project({ method, params: { threadId, turnId: liveTurn.id, ...data } }, threadId)
    if (method === 'item/agentMessage/delta' || method === 'item/commandExecution/outputDelta') {
      const counts = counters.workload.byPhase[phase] ??= { assistantDeltas: 0, toolOutputDeltas: 0 }
      const key = method === 'item/agentMessage/delta' ? 'assistantDeltas' : 'toolOutputDeltas'
      counters.workload[key]++
      counts[key]++
      if (key === 'toolOutputDeltas') {
        if (!projected) counters.workload.suppressedToolOutputDeltas++
        else if (projected.params.delta !== data.delta || projected.params.outputDeferred === true) counters.workload.deferredToolOutputDeltas++
      }
    }
    if (method === 'item/started' && data.item?.type === 'commandExecution') counters.workload.toolsStarted++
    if (method === 'item/completed' && data.item?.type === 'commandExecution') {
      counters.workload.toolsCompleted++
      if (!projected || projected.params.item.aggregatedOutput !== data.item.aggregatedOutput
        || projected.params.item.outputDeferred === true) counters.workload.deferredToolCompletions++
    }
    const event = projected && encode({ ...projected, atIso: new Date().toISOString() })
    if (event) batch.enqueue(event)
  }

  function completeTool() {
    const completed = { ...tool, status: 'completed', aggregatedOutput: toolBody, exitCode: 0 }
    completedTools.push(completed)
    emit('item/completed', { item: completed })
  }

  function beginWorkload() {
    if (workloadBegan || closed) return
    workloadBegan = true
    workloadStartedAt = performance.now()
    heartbeatTimer = setInterval(() => {
      try {
        const elapsed = performance.now() - workloadStartedAt
        phase = elapsed < warmupMs ? 'warmup' : elapsed < warmupMs + durationMs ? 'measure' : 'finalize'
        noteFrame('event: heartbeat\ndata: {}\n\n', 'heartbeat')
      } catch (error) {
        fail(error, 'heartbeat')
      }
    }, heartbeatMs)
    if (condition !== 'B') return
    emit('turn/started', { turn: { ...liveTurn, startedAt: Date.now() } })
    emit('item/started', { item: tool })
    emit('item/started', { item: answer })
    function tickWorkload() {
      if (closed) return
      try {
        emitWorkloadTick()
      } catch (error) {
        fail(error, 'tickWorkload')
      }
    }
    function emitWorkloadTick() {
      const tick = workTick++
      phase = tick < warmupTicks ? 'warmup' : 'measure'
      const observedMs = performance.now() - workloadStartedAt
      counters.sourceTicks.push({ tick, phase, observedMs, latenessMs: observedMs - tick * 100 })
      if (tick > 0 && tick % toolTicksPerItem === 0) {
        completeTool()
        tool = makeTool(tick / toolTicksPerItem)
        toolBody = ''
        emit('item/started', { item: tool })
      }
      const delta = `${tick === 0 ? '' : ' '}${String(tick).padStart(4, '0')} live assistant delta: revise the local benchmark fixture safely.`
      assistantBody += delta
      const output = `tool tick ${String(tick).padStart(4, '0')}: ${'working fixture output '.repeat(3)}\n`
      toolBody += output
      emit('item/agentMessage/delta', { itemId: answer.id, delta })
      emit('item/commandExecution/outputDelta', {
        itemId: tool.id,
        delta: output,
      })
      if (tick % 10 === 0) {
        emit('turn/diff/updated', {
          diff: `--- a/fixture.ts\n+++ b/fixture.ts\n@@ -1 +1 @@\n-old fixture\n+fixture revision ${tick}\n`,
        })
      }
      if (closed) return
      if (workTick < totalTicks) {
        workTimer = setTimeout(tickWorkload, Math.max(0, workloadStartedAt + workTick * 100 - performance.now()))
      } else {
        workTimer = undefined
        batch.flush()
      }
    }
    if (!closed) workTimer = setTimeout(tickWorkload, 0)
  }

  function endWorkload() {
    if (workTimer) clearTimeout(workTimer)
    workTimer = undefined
  }

  function rpc(method, params = {}) {
    counters.rpc[method] = (counters.rpc[method] ?? 0) + 1
    switch (method) {
      case 'threadSection/list': return { data: [], nextCursor: null }
      case 'thread/list': return { data: [{ ...baseThread, turns: [] }], nextCursor: null }
      case 'thread/loaded/list': return { data: [threadId] }
      case 'thread/turn-page': {
        const end = typeof params.beforeTurnId === 'string'
          ? history.findIndex(turn => turn.id === params.beforeTurnId) : history.length
        if (end < 0) throw new Error('Unknown fixture history cursor')
        const limit = Math.max(1, Math.min(50, params.limit ?? 10))
        const start = Math.max(0, end - limit)
        return {
          thread: { ...baseThread, turns: history.slice(start, end) },
          threadTurnStartIndex: start,
          hasMoreOlder: start > 0,
        }
      }
      case 'thread/resume': case 'thread/read': return { thread: { ...baseThread, turns: [] } }
      case 'thread/goal/get': return { goal: null }
      case 'config/read': return { config: { model: 'fixture' } }
      case 'configRequirements/read': return { requirements: null }
      case 'permissionProfile/list': return { data: [], nextCursor: null }
      case 'model/list': return { data: [{ id: 'fixture', model: 'fixture' }] }
      default: return { data: [] }
    }
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, serverInstance) {
      const { pathname } = new URL(request.url)
      if (pathname === '/codex-api/rpc') {
        if (serverInstance.upgrade(request)) return
        return new Response(null, { status: 400 })
      }
      if (pathname === '/codex-api/events') {
        counters.requests++
        if (counters.requests !== 1 || closed) {
          fail(new Error('Unexpected additional SSE stream request'), 'stream.reconnect')
          return new Response('Fixture SSE stream is unavailable', { status: 409 })
        }
        serverInstance.timeout(request, 0)
        request.signal.addEventListener('abort', () => {
          recordLifecycle('request.abort', request.signal.reason)
          fail(new Error('Active SSE request aborted: ' + String(request.signal.reason)), 'request.abort')
        }, { once: true })
        const body = new ReadableStream({
          start(controller) {
            stream = controller
            recordLifecycle('stream.start')
            noteFrame('event: ready\ndata: {"ok":true,"runtimeId":"long-history-fixture"}\n\n', 'ready')
          },
          cancel(reason) {
            recordLifecycle('stream.cancel', reason)
            fail(new Error('Active SSE stream cancelled: ' + String(reason)), 'stream.cancel')
          },
        })
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } })
      }
      if (pathname === '/codex-api/thread-permissions') {
        return Response.json({ settings: {
          approvalPolicy: 'on-request',
          sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/fixture'], networkAccess: false,
            excludeTmpdirEnvVar: false, excludeSlashTmp: false },
          activePermissionProfile: null,
        }, source: 'config' })
      }
      if (pathname.startsWith('/codex-api/')) return Response.json({ data: [] })
      const file = resolve(dist, `.${pathname === '/' ? '/index.html' : pathname}`)
      if (!file.startsWith(dist + '/') && file !== join(dist, 'index.html')) return new Response('Not found', { status: 404 })
      return new Response(Bun.file(file))
    },
    websocket: {
      message(socket, data) {
        try {
          const { id, method, params } = JSON.parse(data)
          socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: rpc(method, params) }))
        } catch (error) {
          counters.errors.push(`RPC fixture error: ${String(error)}`)
        }
      },
    },
  })

  return {
    url: `${server.url.href}#/thread/${threadId}`,
    counters,
    failed,
    failure() { return failure ?? null },
    throwIfFailed() { if (failure) throw new Error('Fixture ' + failure.stage + ' failed: ' + failure.message) },
    async wait(ms) {
      this.throwIfFailed()
      let timer
      try {
        await Promise.race([new Promise(resolve => { timer = setTimeout(resolve, ms) }), failed.then(error => { throw error })])
      } finally {
        clearTimeout(timer)
      }
      this.throwIfFailed()
    },
    setPhase(value) { phase = value },
    ticks() { return { actual: workTick, warmup: warmupTicks, measured: measuredTicks, total: totalTicks } },
    beginWorkload,
    endWorkload,
    finish() {
      endWorkload()
      if (condition !== 'B') return
      completeTool()
      const finalAnswer = { ...answer, text: assistantBody }
      liveTurn.items = [...completedTools, finalAnswer]
      liveTurn.status = 'completed'
      emit('item/completed', { item: finalAnswer })
      emit('turn/completed', { turn: liveTurn })
    },
    body() { return assistantBody },
    close() {
      if (cleanupStarted) return
      cleanupStarted = true
      closed = true
      recordLifecycle('fixture.close')
      stopTimers()
      server.stop(true)
    },
  }
}

async function exposeFullHistory(page, counters) {
  const composer = page.locator('textarea.thread-composer-input')
  await composer.waitFor({ timeout: 30_000 })
  await page.locator('.conversation-root .message-row[data-role="user"]').first().waitFor({ timeout: 30_000 })
  const expectedUsers = historyTurnCount
  const expectedAssistant = historyTurnCount
  const started = Date.now()
  while (Date.now() - started < 30_000) {
    const counts = await page.evaluate(() => ({
      users: document.querySelectorAll('.conversation-root .message-row[data-role="user"]').length,
      assistants: document.querySelectorAll('.conversation-root .message-row[data-role="assistant"]').length,
    }))
    if (counts.users === expectedUsers && counts.assistants === expectedAssistant) {
      if (counters.rpc['thread/turn-page'] !== Math.ceil(historyTurnCount / 10)) throw new Error('Fixture unexpectedly reread the seeded transcript')
      return counts
    }
    const loadButton = page.locator('.conversation-load-more .load-more-button')
    if (!await loadButton.count()) {
      await Bun.sleep(100)
      const settledCounts = await page.evaluate(() => ({
        users: document.querySelectorAll('.conversation-root .message-row[data-role="user"]').length,
        assistants: document.querySelectorAll('.conversation-root .message-row[data-role="assistant"]').length,
      }))
      if (settledCounts.users === expectedUsers && settledCounts.assistants === expectedAssistant) {
        if (counters.rpc['thread/turn-page'] !== Math.ceil(historyTurnCount / 10)) throw new Error('Fixture unexpectedly reread the seeded transcript')
        return settledCounts
      }
      const visibleText = (await page.locator('body').innerText()).slice(-2500)
      throw new Error(`Could not reveal all seeded history rows; got ${JSON.stringify(settledCounts)}; rpc=${JSON.stringify(counters.rpc)}; body=${visibleText}`)
    }
    await loadButton.click({ timeout: 5000 })
    await page.waitForTimeout(50)
  }
  throw new Error('Timed out revealing the seeded 100-turn history')
}

async function startBrowserMetrics(page) {
  await page.evaluate(() => {
    const profile = {
      measured: false,
      longTaskDurations: [],
      frameStallsOver50: 0,
      frameStallsOver100: 0,
      maxFrameMs: 0,
      measurementStart: Infinity,
      measurementEnd: 0,
      lastFrame: performance.now(),
    }
    window.__codesLongHistoryProfile = profile
    if (PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) {
          const overlap = Math.min(entry.startTime + entry.duration, profile.measurementEnd)
            - Math.max(entry.startTime, profile.measurementStart)
          if (overlap > 0) {
            profile.longTaskDurations.push(overlap)
          }
        }
      }).observe({ type: 'longtask' })
    }
    function frame(now) {
      if (now > profile.measurementStart && profile.lastFrame < profile.measurementEnd) {
        const elapsed = Math.min(now, profile.measurementEnd) - Math.max(profile.lastFrame, profile.measurementStart)
        if (elapsed > 50) profile.frameStallsOver50++
        if (elapsed > 100) profile.frameStallsOver100++
        profile.maxFrameMs = Math.max(profile.maxFrameMs, elapsed)
      }
      profile.lastFrame = now
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
}

async function readHistoryCompleteness(page) {
  return page.evaluate(expected => {
    const users = [...document.querySelectorAll('.conversation-root .message-row[data-role="user"] .message-text-plain')]
      .map(element => element.textContent)
    const assistants = [...document.querySelectorAll('.conversation-root .message-row[data-role="assistant"] .message-text-flow')]
      .map(element => element.textContent).filter(value => value?.startsWith('Archive reply '))
    const expectedUsers = Array.from({ length: expected }, (_, index) =>
      `Archive request ${String(index + 1).padStart(3, '0')}: inspect the stable test fixture.`)
    const expectedAssistants = Array.from({ length: expected }, (_, index) =>
      `Archive reply ${String(index + 1).padStart(3, '0')}: the fixture record is complete.`)
    return {
      userCount: users.length,
      assistantCount: assistants.length,
      firstUser: users.at(0),
      lastUser: users.at(-1),
      firstAssistant: assistants.at(0),
      lastAssistant: assistants.at(-1),
      complete: JSON.stringify(users) === JSON.stringify(expectedUsers)
        && JSON.stringify(assistants) === JSON.stringify(expectedAssistants),
    }
  }, historyTurnCount)
}

async function recordScenarioState(page, label, condition, { requireLive = false, requireEmptyStop = false } = {}) {
  const state = await page.evaluate(({ thread, turn }) => {
    const list = document.querySelector('.conversation-list')
    if (!(list instanceof HTMLElement)) throw new Error('Conversation list is missing')
    const bounds = list.getBoundingClientRect()
    const liveRows = [...list.querySelectorAll('.conversation-item')].filter(row => row.dataset.turnKey === 'id:' + turn)
    const worked = liveRows.find(row => row.dataset.messageType === 'worked')
    const workedButton = worked?.querySelector('[data-turn-disclosure-button]')
    const controlled = (workedButton?.getAttribute('aria-controls') ?? '').split(/\s+/u).filter(Boolean)
      .map(id => document.getElementById(id))
    const commands = liveRows.flatMap(row => [...row.querySelectorAll('.command-execution-row')])
    const groups = liveRows.flatMap(row => [...row.querySelectorAll('.activity-group-toggle')])
    const outputWraps = liveRows.flatMap(row => [...row.querySelectorAll('.command-execution-output-wrap')])
    let workedEntryIdentity = false
    try {
      const key = JSON.parse(worked?.getAttribute('data-entry-key') ?? 'null')
      workedEntryIdentity = Array.isArray(key) && key[0] === thread && key[1] === 'id:' + turn
        && key[2] === 'turn-summary:' + turn
    } catch {}
    return {
      following: list.dataset.following,
      scrollTop: list.scrollTop, scrollHeight: list.scrollHeight, clientHeight: list.clientHeight,
      bottomGap: list.scrollHeight - list.clientHeight - list.scrollTop,
      mountedConversationRows: list.querySelectorAll('.conversation-item').length,
      visibleEntryKeys: [...list.children].filter(row => {
        const rect = row.getBoundingClientRect()
        return rect.bottom > bounds.top && rect.top < bounds.bottom
      }).map(row => row.getAttribute('data-entry-key')).filter(Boolean),
      status: document.querySelector('.thread-row-item[data-active="true"] .thread-status-indicator')?.getAttribute('data-state'),
      emptyComposerStop: !!document.querySelector('.thread-composer-stop'),
      live: {
        rows: liveRows.length, worked: !!worked, workedEntryIdentity,
        workedExpanded: workedButton?.getAttribute('aria-expanded') === 'true',
        firstWorkedGroup: workedButton?.getAttribute('data-turn-disclosure-button'),
        workedControlsExpanded: controlled.length > 0 && controlled.every(element => element?.getAttribute('aria-hidden') === 'false'),
        mountedCommands: commands.length, mountedActivityGroups: groups.length,
        commandOutputsFolded: commands.every(button => button.getAttribute('aria-expanded') === 'false')
          && outputWraps.every(wrap => wrap.getAttribute('aria-hidden') === 'true'),
        outerActivityGroupsFolded: groups.every(button => button.getAttribute('aria-expanded') === 'false'),
        mountedOutputBodies: liveRows.reduce((count, row) => count + row.querySelectorAll('.thread-tool-output, .thread-tool-output-text, .command-execution-output-inner').length, 0),
      },
    }
  }, { thread: threadId, turn: liveTurnId })
  state.label = label
  state.history = await readHistoryCompleteness(page)
  if (state.following !== 'false' || state.bottomGap <= 96 || !state.history.complete) {
    throw new Error('Expanded detached-history scenario changed: ' + JSON.stringify(state))
  }
  if (!state.live.commandOutputsFolded || !state.live.outerActivityGroupsFolded || state.live.mountedOutputBodies) {
    throw new Error('Folded-tool-output scenario unexpectedly expanded output: ' + JSON.stringify(state))
  }
  if (requireLive && (condition !== 'B' || state.status !== 'working' || !state.live.worked
    || !state.live.workedEntryIdentity || !state.live.workedExpanded || !state.live.workedControlsExpanded
    || state.live.firstWorkedGroup !== 'activity:live-tool-0')) {
    throw new Error('Running turn did not enter its matching streaming Worked path: ' + JSON.stringify(state))
  }
  const expectedStatus = requireLive ? 'working'
    : condition === 'A' || label === 'setup' || label === 'completed' ? 'ready' : null
  if (expectedStatus && state.status !== expectedStatus) {
    throw new Error('Unexpected thread runtime state: ' + JSON.stringify({ label, expectedStatus, observed: state.status }))
  }
  if (expectedStatus === 'ready' && state.emptyComposerStop) throw new Error('Settled composer unexpectedly shows Stop')
  if (requireEmptyStop && !state.emptyComposerStop) throw new Error('Started empty composer did not show Stop')
  return state
}

async function runTrial(browser, condition, blockIndex, position, identity) {
  const buildHash = identity.directorySha256
  const result = {
    block: blockIndex + 1,
    position,
    condition,
    scenario,
    historyTurns: historyTurnCount,
    historyMessages: historyMessageCount,
    viewport,
    throttle,
    buildHash,
    buildIdentity: identity,
    startedAt: new Date().toISOString(),
    loadAverageBefore: loadavg(),
    errors: [],
    checkpoints: [],
  }
  let api
  let context
  let trialWork
  let stopBrowserObservation
  function checkpoint(stage) {
    result.lastCheckpoint = stage
    result.checkpoints.push({ stage, atIso: new Date().toISOString() })
  }

  try {
    checkpoint('fixture-setup')
    verifyBuildIdentity(identity)
    api = fixture(condition)
    context = await browser.newContext({ viewport, serviceWorkers: 'block' })
    trialWork = (async () => {
    const page = await context.newPage()
    const cdp = await context.newCDPSession(page)
    const eventSourceRequests = new Set()
    let receivedSseBytes = 0
    let terminalSseReceived = false
    let startedSseReceived = false
    let firstCdpTimestamp
    const receivedAssistantTicks = []
    const receivedLifecycle = []
    await cdp.send('Network.enable')
    cdp.on('Network.responseReceived', event => {
      if (event.response.mimeType === 'text/event-stream') eventSourceRequests.add(event.requestId)
    })
    cdp.on('Network.dataReceived', event => {
      if (eventSourceRequests.has(event.requestId)) receivedSseBytes += event.dataLength
    })
    cdp.on('Network.eventSourceMessageReceived', event => {
      if (!eventSourceRequests.has(event.requestId)) return
      try {
        const notification = JSON.parse(event.data)
        if (notification.method === 'turn/completed') terminalSseReceived = true
        if (notification.method === 'turn/started') startedSseReceived = true
        if (notification.method === 'turn/started' || notification.method === 'turn/completed') {
          receivedLifecycle.push({ method: notification.method, turnId: notification.params?.turn?.id, cdpTimestamp: event.timestamp })
        }
        if (notification.method === 'item/agentMessage/delta') {
          firstCdpTimestamp ??= event.timestamp
          receivedAssistantTicks.push({ observedMs: (event.timestamp - firstCdpTimestamp) * 1000, atIso: notification.atIso })
        }
      } catch {}
    })
    let observingBrowser = true
    const browserListeners = {
      pageerror(error) { if (observingBrowser) result.errors.push(error.message) },
      console(message) {
        if (!observingBrowser || message.type() !== 'error') return
        const text = message.text()
        // Stopping the fixture intentionally terminates its still-open SSE.
        // Keep every other console error, including all errors before teardown.
        if (result.cleanupStartedAt && text === 'Failed to load resource: net::ERR_INCOMPLETE_CHUNKED_ENCODING') return
        result.errors.push(text)
      },
      crash() { if (observingBrowser && !result.cleanupStartedAt) result.errors.push('Browser page crashed during ' + result.lastCheckpoint) },
      close() { if (observingBrowser && !result.cleanupStartedAt) result.errors.push('Browser page closed during ' + result.lastCheckpoint) },
    }
    for (const [event, listener] of Object.entries(browserListeners)) page.on(event, listener)
    stopBrowserObservation = () => {
      observingBrowser = false
      for (const [event, listener] of Object.entries(browserListeners)) page.off(event, listener)
    }
    await cdp.send('Network.emulateNetworkConditions', throttle)
    const navigationStarted = Date.now()
    checkpoint('navigation')
    await page.goto(api.url, { waitUntil: 'domcontentloaded', timeout: 90_000 })
    result.coldLoadMs = Date.now() - navigationStarted
    result.seededRows = await exposeFullHistory(page, api.counters)
    result.historyBefore = await readHistoryCompleteness(page)
    if (!result.historyBefore.complete) throw new Error('Seeded history did not render completely in order')
    result.scenarioStates = [await recordScenarioState(page, 'setup', condition)]
    checkpoint('history-ready')
    const historyRpcCount = api.counters.rpc['thread/turn-page']
    const threadReadCount = api.counters.rpc['thread/read'] ?? 0
    await startBrowserMetrics(page)
    await page.evaluate(({ warmup, measurementDuration }) => {
      const profile = window.__codesLongHistoryProfile
      profile.measurementStart = performance.now() + warmup
      profile.measurementEnd = profile.measurementStart + measurementDuration
      profile.longTaskDurations = []
      profile.lastFrame = profile.measurementStart
      profile.measured = true
    }, { warmup: warmupMs, measurementDuration: durationMs })
    const workloadStarted = Date.now()
    checkpoint('warmup')
    api.setPhase('warmup')
    api.beginWorkload()
    if (condition === 'B') {
      await page.waitForFunction(turn => {
        const worked = [...document.querySelectorAll('.conversation-item')].find(row =>
          row.getAttribute('data-turn-key') === 'id:' + turn && row.getAttribute('data-message-type') === 'worked')
        return !!worked && document.querySelector('.thread-row-item[data-active="true"] .thread-status-indicator')
          ?.getAttribute('data-state') === 'working'
      }, liveTurnId, { timeout: 10_000 })
      result.scenarioStates.push(await recordScenarioState(page, 'started-live-turn', condition, { requireLive: true, requireEmptyStop: true }))
    }
    await api.wait(Math.max(0, workloadStarted + warmupMs - Date.now()))
    api.setPhase('measure')
    result.scenarioStates.push(await recordScenarioState(page, 'warmup-complete', condition, { requireLive: condition === 'B' }))
    checkpoint('measurement')

    const composer = page.locator('textarea.thread-composer-input')
    const inputDurations = []
    const inputProbeErrors = []
    const inputProbes = []
    let draft = ''
    const measurementStarted = workloadStarted + warmupMs
    const deadline = measurementStarted + durationMs
    let nextProbe = measurementStarted
    while (true) {
      api.throwIfFailed()
      const probeStarted = Date.now()
      if (probeStarted >= deadline) break
      if (probeStarted >= nextProbe) {
        nextProbe = measurementStarted + (Math.floor((probeStarted - measurementStarted) / 1000) + 1) * 1000
        const probe = { dispatchedAtMs: probeStarted - measurementStarted }
        draft += 'x'
        try {
          await composer.fill(draft, { timeout: 15_000 })
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        } catch (error) {
          api.throwIfFailed()
          inputProbeErrors.push(String(error))
          probe.error = String(error)
        }
        const finished = Date.now()
        probe.finishedAtMs = finished - measurementStarted
        probe.durationMs = finished - probeStarted
        probe.crossedMeasurementEnd = finished > deadline
        inputProbes.push(probe)
        inputDurations.push(probe.durationMs)
      }
      await api.wait(Math.min(200, Math.max(0, deadline - Date.now())))
    }
    result.measuredMs = durationMs
    result.measurementDrainMs = Date.now() - measurementStarted - durationMs
    result.scenarioStates.push(await recordScenarioState(page, 'before-turn-completed', condition, { requireLive: condition === 'B' }))
    checkpoint('finalize')
    api.setPhase('finalize')
    api.finish()
    if (condition === 'B') {
      await page.waitForFunction(() => {
        const rows = [...document.querySelectorAll('.conversation-root .message-row[data-role="assistant"] .message-text-flow')]
        return rows.some(row => row.textContent?.startsWith('0000 live assistant delta:'))
      }, null, { timeout: 10_000 })
      await page.waitForFunction(expected => {
        const rows = [...document.querySelectorAll('.conversation-root .message-row[data-role="assistant"] .message-text-flow')]
        return rows.some(row => row.textContent === expected)
      }, api.body(), { timeout: 10_000 })
      await page.waitForFunction(() => document.querySelector('.thread-row-item[data-active="true"] .thread-status-indicator')
        ?.getAttribute('data-state') === 'ready', null, { timeout: 10_000 })
      if (!startedSseReceived || !terminalSseReceived || receivedLifecycle.length !== 2
        || receivedLifecycle[0].method !== 'turn/started' || receivedLifecycle[1].method !== 'turn/completed'
        || receivedLifecycle.some(event => event.turnId !== liveTurnId)) {
        throw new Error('Missing, duplicated or misowned running-turn SSE lifecycle')
      }
    }
    result.scenarioStates.push(await recordScenarioState(page, 'completed', condition))
    result.historyAfter = await readHistoryCompleteness(page)
    result.bodyComplete = result.historyAfter.complete
    result.liveBodyComplete = condition === 'B' ? true : null
    result.draftComplete = (await composer.inputValue()) === draft
    result.wholeFieldFillAndTwoFramesMs = describe(inputDurations)
    // Keep the legacy field only as an explicitly documented report alias.
    result.inputLatencyMs = result.wholeFieldFillAndTwoFramesMs
    result.wholeFieldInputProbes = inputProbes
    result.successfulInputProbes = inputProbes.filter(probe => !probe.error).length
    result.probesCrossingMeasurementEnd = inputProbes.filter(probe => probe.crossedMeasurementEnd).length
    result.scheduledInputProbes = Math.ceil(durationMs / 1000)
    result.skippedInputProbes = Math.max(0, result.scheduledInputProbes - inputDurations.length)
    result.inputProbeErrors = inputProbeErrors
    result.browser = await page.evaluate(() => {
      const profile = window.__codesLongHistoryProfile
      const tasks = profile.longTaskDurations
      return {
        longTaskCount: tasks.length,
        longTaskDurationMs: tasks.reduce((sum, duration) => sum + duration, 0),
        longTaskP50Ms: tasks.length ? [...tasks].sort((a, b) => a - b)[Math.ceil(tasks.length * 0.5) - 1] : 0,
        longTaskP95Ms: tasks.length ? [...tasks].sort((a, b) => a - b)[Math.ceil(tasks.length * 0.95) - 1] : 0,
        frameStallsOver50: profile.frameStallsOver50,
        frameStallsOver100: profile.frameStallsOver100,
        maxFrameMs: profile.maxFrameMs,
      }
    })
    result.browser.longTaskWindowOverlapMs = result.browser.longTaskDurationMs
    result.browser.longTaskWindowOverlapP50Ms = result.browser.longTaskP50Ms
    result.browser.longTaskWindowOverlapP95Ms = result.browser.longTaskP95Ms
    result.sse = {
      measuredSentBytes: api.counters.byPhase.measure?.bytes ?? 0,
      measuredFrames: api.counters.byPhase.measure?.frames ?? 0,
      receivedBytes: receivedSseBytes,
      requestCount: api.counters.requests,
      methods: api.counters.notificationFrames,
      byPhase: api.counters.byPhase,
      lifecycle: receivedLifecycle,
      sourceTickCadence: cadenceSummary(api.counters.sourceTicks),
      sentAssistantCadence: cadenceSummary(api.counters.sentAssistantTicks),
      receivedAssistantCadence: cadenceSummary(receivedAssistantTicks),
    }
    result.sourceTicks = api.counters.sourceTicks
    result.sentAssistantTicks = api.counters.sentAssistantTicks
    result.receivedAssistantTicks = receivedAssistantTicks
    result.workloadTicks = api.ticks()
    result.workload = api.counters.workload
    if (condition === 'B' && result.workloadTicks.actual !== result.workloadTicks.total) {
      throw new Error('Deterministic 10 Hz workload did not emit its complete fixed event count')
    }
    if (condition === 'B' && (result.workload.assistantDeltas !== result.workloadTicks.total
      || result.workload.toolOutputDeltas !== result.workloadTicks.total
      || result.workload.byPhase.measure?.assistantDeltas !== result.workloadTicks.measured
      || result.workload.byPhase.measure?.toolOutputDeltas !== result.workloadTicks.measured
      || result.workload.suppressedToolOutputDeltas || result.workload.deferredToolOutputDeltas || result.workload.deferredToolCompletions
      || result.workload.toolsStarted !== Math.ceil(result.workloadTicks.total / toolTicksPerItem)
      || result.workload.toolsCompleted !== result.workload.toolsStarted
      || api.counters.notificationFrames['turn/started'] !== 1 || api.counters.notificationFrames['turn/completed'] !== 1)) {
      throw new Error('Production projection clipped the tool workload or tool rotation was incomplete')
    }
    result.rpc = api.counters.rpc
    result.errors.push(...api.counters.errors)
    if (api.counters.rpc['thread/turn-page'] !== historyRpcCount || (api.counters.rpc['thread/read'] ?? 0) !== threadReadCount) {
      throw new Error('Unexpected history read during warmup or measurement')
    }
    if (!result.bodyComplete || !result.draftComplete || result.errors.length || inputProbeErrors.length || result.sse.requestCount !== 1
      || result.sse.receivedBytes !== api.counters.sentBytes) {
      throw new Error('Incomplete fixture history, composer draft, SSE body, stream count, or browser output')
    }
    checkpoint('verified')
    })()
    await Promise.race([trialWork, api.failed.then(error => { throw error })])
  } catch (error) {
    result.errors.push(String(error))
    result.failed = true
  } finally {
    result.cleanupStartedAt = new Date().toISOString()
    try { result.buildIdentityAfter = verifyBuildIdentity(identity) } catch (error) {
      result.failed = true
      result.errors.push(String(error))
    }
    try { api?.close() } catch (error) {
      result.failed = true
      result.errors.push('Fixture cleanup failed: ' + String(error))
    }
    try { await context?.close() } catch (error) {
      result.failed = true
      result.errors.push('Browser context cleanup failed: ' + String(error))
    }
    await trialWork?.catch(() => {})
    stopBrowserObservation?.()
    if (api) {
      result.fixtureFailure = api.failure()
      result.fixtureDiagnostics = { streamLifecycle: [...api.counters.streamLifecycle], errors: [...api.counters.errors],
        requests: api.counters.requests, frames: api.counters.frames, sentBytes: api.counters.sentBytes,
        byPhase: api.counters.byPhase, rpc: api.counters.rpc, workloadTicks: api.ticks(), workload: api.counters.workload }
      if (result.fixtureFailure) result.failed = true
      for (const error of api.counters.errors) if (!result.errors.includes(error)) result.errors.push(error)
    }
    if (result.errors.length) result.failed = true
    result.finishedAt = new Date().toISOString()
    result.loadAverageAfter = loadavg()
  }
  // Delayed transport callbacks must not mutate a completed trial receipt.
  return structuredClone(result)
}

function conditionSummary(trials) {
  const values = accessor => trials.map(accessor)
  return {
    trials: trials.length,
    wholeFieldFillAndTwoFramesP50Ms: describe(values(trial => trial.wholeFieldFillAndTwoFramesMs.p50)),
    wholeFieldFillAndTwoFramesP95Ms: describe(values(trial => trial.wholeFieldFillAndTwoFramesMs.p95)),
    completedInputProbes: describe(values(trial => trial.wholeFieldFillAndTwoFramesMs.count)),
    successfulInputProbes: describe(values(trial => trial.successfulInputProbes)),
    skippedInputProbes: describe(values(trial => trial.skippedInputProbes)),
    probesCrossingMeasurementEnd: describe(values(trial => trial.probesCrossingMeasurementEnd)),
    longTaskCount: describe(values(trial => trial.browser.longTaskCount)),
    longTaskDurationMs: describe(values(trial => trial.browser.longTaskDurationMs)),
    frameStallsOver50: describe(values(trial => trial.browser.frameStallsOver50)),
    frameStallsOver100: describe(values(trial => trial.browser.frameStallsOver100)),
    sseMeasuredBytes: describe(values(trial => trial.sse.measuredSentBytes)),
    sseReceivedBytes: describe(values(trial => trial.sse.receivedBytes)),
  }
}

function writeTrialCheckpoint(path, { identity, trials, runErrors, activeTrial = null, finished = false }) {
  const value = {
    kind: 'codes-sse-long-history-checkpoint', updatedAt: new Date().toISOString(), finished,
    dist, buildIdentity: identity, procedureSha256: createHash('sha256').update(readFileSync(__filename)).digest('hex'),
    warmupMs, durationMs, blocks, requestedSequence: 'ABBA'.repeat(blocks),
    sequence: trials.map(trial => trial.condition).join(''),
    activeTrial, trials, runErrors, correctnessPassed: false, performanceBaselineValid: false,
    performanceBaselineInvalidReasons: ['Incremental checkpoint is not a completed formal baseline; inspect the final report.'],
  }
  writeFileSync(path + '.tmp', JSON.stringify(value, null, 2) + '\n')
  renameSync(path + '.tmp', path)
}

async function main() {
  if (![warmupMs, durationMs, blocks].every(Number.isSafeInteger) || warmupMs < 0 || durationMs < 1000 || blocks < 1) {
    throw new Error('Warmup must be an integer >= 0; duration must be an integer >= 1000; blocks must be an integer >= 1')
  }
  if (!existsSync(join(dist, 'index.html'))) throw new Error('Build the frontend first with bun run build')
  const identity = buildIdentity()
  const buildHash = identity.directorySha256
  const trials = []
  const runErrors = []
  const outputDirectory = resolve(__dirname, '../output/playwright')
  mkdirSync(outputDirectory, { recursive: true })
  const outputPath = resolve(outputDirectory, `sse-long-history-${Date.now()}.json`)
  const checkpointPath = outputPath.replace(/\.json$/u, '.checkpoint.json')
  writeTrialCheckpoint(checkpointPath, { identity, trials, runErrors })
  console.log(JSON.stringify({ checkpoint: checkpointPath }))
  let browser
  let browserVersion = null
  try {
    browser = await chromium.launch({ headless: true, executablePath:
      existsSync(chromium.executablePath()) ? chromium.executablePath() : Bun.which('chromium') ?? undefined,
    })
    browserVersion = browser.version()
    for (let block = 0; block < blocks; block++) {
      for (const [index, condition] of [...'ABBA'].entries()) {
        writeTrialCheckpoint(checkpointPath, { identity, trials, runErrors, activeTrial: { block: block + 1, position: index + 1, condition } })
        const trial = await runTrial(browser, condition, block, index + 1, identity)
        trials.push(trial)
        writeTrialCheckpoint(checkpointPath, { identity, trials, runErrors })
        console.log(JSON.stringify({ trial: trial.block + ':' + trial.position + condition, wholeFieldFillAndTwoFramesP95Ms: trial.wholeFieldFillAndTwoFramesMs?.p95,
          completedInputProbes: trial.wholeFieldFillAndTwoFramesMs?.count, skippedInputProbes: trial.skippedInputProbes,
          longTasks: trial.browser?.longTaskCount, frameStallsOver50: trial.browser?.frameStallsOver50,
          frameStallsOver100: trial.browser?.frameStallsOver100, measuredSseBytes: trial.sse?.measuredSentBytes, errors: trial.errors }))
        if (trial.failed) break
      }
      if (trials.at(-1)?.failed) break
    }
  } catch (error) {
    runErrors.push('Benchmark run failed: ' + String(error))
  } finally {
    try { await browser?.close() } catch (error) {
      runErrors.push('Browser cleanup failed: ' + String(error))
    }
    writeTrialCheckpoint(checkpointPath, { identity, trials, runErrors, finished: true })
  }

  let finalBuildIdentity
  let finalBuildIdentityError
  try { finalBuildIdentity = verifyBuildIdentity(identity) } catch (error) { finalBuildIdentityError = String(error) }
  const report = {
    kind: 'codes-sse-long-history-abba',
    checkpointPath,
    seed: 'fixture-v3-live-turn-rotating-tools',
    scenario,
    dist,
    toolTicksPerItem,
    buildHash,
    buildIdentity: identity,
    buildIdentityAfter: finalBuildIdentity ?? null,
    buildIdentityError: finalBuildIdentityError ?? null,
    chromium: browserVersion,
    cpuCount: cpus().length,
    viewport,
    throttle,
    historyTurns: historyTurnCount,
    historyMessages: historyMessageCount,
    warmupMs,
    durationMs,
    blocks,
    requestedSequence: 'ABBA'.repeat(blocks),
    sequence: trials.map(trial => trial.condition).join(''),
    trials,
    runErrors,
    summary: {
      A: conditionSummary(trials.filter(trial => trial.condition === 'A' && !trial.failed)),
      B: conditionSummary(trials.filter(trial => trial.condition === 'B' && !trial.failed)),
    },
    notes: [
      'Synthetic 100-turn history: all200 public history rows stay mounted while detached from live-tail following; inner command output and outer tool groups remain folded.',
      'B starts/completes a canonical live turn and checks working status plus its matching synthetic streaming Worked disclosure before completion.',
      'wholeFieldFillAndTwoFramesMs includes Playwright dispatch/readiness, replacing the entire draft and waiting two animation frames; it is not single-key latency or INP. inputLatencyMs is a legacy alias for that same metric.',
      'Each probe records dispatch/end relative to the measurement window and marks deadline crossings. Completed/successful/scheduled/skipped probe counts must accompany its percentiles; zero successful probes invalidates the input-performance baseline.',
      'Public-DOM scenario checkpoints and their Playwright IPC run during the fixed workload and contribute observer overhead; these are instrumented end-to-end probes, not sample-free application input timing.',
      'A blocked input probe reduces completed probe count; the fixed 10 Hz B workload still stops at its scheduled event count.',
      'Source/send clocks are relative to fixture workload start; the CDP receive clock is relative to first received assistant delta. Do not subtract these independent origins for latency. No processing/paint cadence or actual10Hz delivery is inferred from counts alone.',
      'Cold loading serves uncompressed fixture resources. Network events count application SSE bytes without HTTP/TLS/TCP overhead; emulation constrains browser throughput, not operating-system link traffic or production server capacity.',
      'Long-task timing is overlap with the measurement window, which can be less than50ms; frame stalls are rAF scheduling gaps, not verified dropped frames.',
      'No CDP trace is collected. Run traces separately and compare repeated paired trials only when host load is controlled.',
    ],
  }
  report.hostLoadExceededCpuCount = trials.some(trial =>
    trial.loadAverageBefore?.[0] > report.cpuCount || trial.loadAverageAfter?.[0] > report.cpuCount)
  report.correctnessPassed = !runErrors.length && !finalBuildIdentityError
    && report.sequence === report.requestedSequence && trials.every(trial => !trial.failed)
  report.inputProbeAvailabilityValid = trials.length > 0 && trials.every(trial => trial.successfulInputProbes > 0)
  report.performanceBaselineValid = report.correctnessPassed && report.inputProbeAvailabilityValid && !report.hostLoadExceededCpuCount
    && warmupMs >= 30_000 && durationMs >= 60_000 && blocks >= 3
  report.performanceBaselineInvalidReasons = [
    ...(report.correctnessPassed ? [] : ['Fixture correctness checks failed, build identity changed or requested trial sequence was incomplete.']),
    ...(runErrors.length ? ['Benchmark setup, execution or cleanup failed; see runErrors.'] : []),
    ...(report.inputProbeAvailabilityValid ? [] : ['At least one trial had no successful whole-field input probes.']),
    ...(report.hostLoadExceededCpuCount ? ['Host one-minute load average exceeded the logical CPU count.'] : []),
    ...(warmupMs < 30_000 || durationMs < 60_000 || blocks < 3 ? ['Short smoke configuration; fewer or shorter trials than the default baseline.'] : []),
  ]
  await Bun.write(outputPath, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ report: outputPath, buildHash, chromium: report.chromium, historyMessages: historyMessageCount,
    sequence: report.sequence, correctnessPassed: report.correctnessPassed, performanceBaselineValid: report.performanceBaselineValid,
    performanceBaselineInvalidReasons: report.performanceBaselineInvalidReasons, summary: report.summary }, null, 2))
  if (!report.correctnessPassed) process.exitCode = 1
}

module.exports = { fixture, runTrial, buildIdentity, writeTrialCheckpoint }

if (require.main === module) main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
