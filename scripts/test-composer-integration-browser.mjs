// Use the compiled app with a new browser profile and a loopback-only Codex fixture.
import { chromium, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { text as readText } from 'node:stream/consumers'

const dist = resolve(process.argv[2] ?? 'dist')
if (!existsSync(dist + '/index.html')) throw new Error(`No compiled app at ${dist}; pass a Bun/Vite build directory`)
const stageName = basename(dist)
const inferredManifest = stageName.endsWith('-candidate')
  ? join(dirname(dist), stageName.slice(0, -'-candidate'.length) + '-ready.json') : null
const manifestPath = resolve(process.env.CODES_COMPOSER_TEST_MANIFEST ?? inferredManifest ?? '')
if ((process.env.CODES_COMPOSER_TEST_MANIFEST || inferredManifest) && !existsSync(manifestPath)) {
  throw new Error(`Frozen candidate manifest is missing: ${manifestPath}`)
}
const requireManifest = Boolean(process.env.CODES_COMPOSER_TEST_MANIFEST || inferredManifest)
const artifacts = process.env.CODES_COMPOSER_TEST_ARTIFACTS
const now = () => Math.floor(Date.now() / 1000)
const threadId = '11111111-1111-4111-8111-111111111111'
const backgroundId = '22222222-2222-4222-8222-222222222222'
const objective = '检查完整 Composer 链路'

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function hashFile(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(path)
    stream.on('data', chunk => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolveHash(hash.digest('hex')))
  })
}

async function candidateFiles(root) {
  const rootStat = lstatSync(root)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error(`Candidate must be a real directory: ${root}`)
  const files = []
  async function walk(directory) {
    const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) throw new Error(`Candidate contains a symlink: ${path}`)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile()) files.push([relative(root, path).split(sep).join('/'), await hashFile(path)])
      else throw new Error(`Candidate contains a non-regular file: ${path}`)
    }
  }
  await walk(root)
  return Object.fromEntries(files)
}

function canonicalAssetMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Manifest candidateFiles must be an object')
  return Object.fromEntries(Object.entries(value).sort(([first], [second]) => comparePaths(first, second)))
}

function comparePaths(first, second) {
  return first < second ? -1 : first > second ? 1 : 0
}

function assetTreeSha256(files) {
  const hash = createHash('sha256')
  for (const [path, digest] of Object.entries(files).sort(([first], [second]) => comparePaths(first, second))) {
    hash.update(path).update('\0').update(digest).update('\n')
  }
  return hash.digest('hex')
}

async function inspectCandidate() {
  const files = canonicalAssetMap(await candidateFiles(dist))
  if (!files['index.html']) throw new Error(`Candidate is missing index.html: ${dist}`)
  const common = {
    stage: dist,
    htmlSha256: files['index.html'],
    candidateTreeSha256: assetTreeSha256(files),
    candidateFileCount: Object.keys(files).length,
    candidateFiles: files,
  }
  if (!requireManifest) return { ...common, manifestPath: null, manifestSha256: null }

  const stat = lstatSync(manifestPath)
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Candidate manifest must be a regular file: ${manifestPath}`)
  const rawManifest = readFileSync(manifestPath)
  const manifestSha256 = sha256(rawManifest)
  const manifest = JSON.parse(rawManifest.toString('utf8'))
  if (resolve(manifest.stage) !== dist) throw new Error(`Manifest stage ${manifest.stage} does not match ${dist}`)
  if (typeof manifest.htmlSha256 !== 'string' || common.htmlSha256 !== manifest.htmlSha256) {
    throw new Error('Candidate HTML SHA-256 does not match the ready manifest')
  }
  const expectedFiles = canonicalAssetMap(manifest.candidateFiles)
  if (JSON.stringify(files) !== JSON.stringify(expectedFiles)) {
    throw new Error('Candidate file map does not exactly match the ready manifest')
  }
  if (expectedFiles['index.html'] !== manifest.htmlSha256) throw new Error('Manifest HTML identity disagrees with candidateFiles.index.html')
  return { ...common, manifestPath, manifestSha256 }
}

const candidateIdentityBefore = await inspectCandidate()
const verifiedAssetCountBefore = candidateIdentityBefore.candidateFileCount

function createFixture({ withReadStates = false, withInspectorThread = false } = {}) {
  const thread = {
    id: threadId, name: 'Fixture', preview: 'Fixture', cwd: '/fixture', createdAt: now(), updatedAt: now(),
    model: 'old-model', reasoningEffort: 'medium', turns: [], status: { type: 'idle' },
  }
  const background = { ...thread, id: backgroundId, name: 'Background chat', preview: 'Background chat',
    createdAt: now() - 86400, updatedAt: now() - 86400, turns: [] }
  const readStates = withReadStates ? {
    [threadId]: { firstUnread: null, revision: 'selected/02==' },
    [backgroundId]: { firstUnread: { type: 'threadStart' }, revision: 'initial/95==' },
  } : undefined
  const rpcCalls = []
  const eventStreams = new Set()
  const loaded = new Set()
  const responses = []
  let goal = null
  let eventClock = Date.now()
  let failStart = null
  let failGoal = null
  let failInterrupt = null
  let holdStart = false
  let holdInterrupt = false
  let holdCompact = false
  let pendingStart
  let pendingInterrupt
  let pendingCompact
  let backgroundPageGate
  let activeTurn
  let compaction
  let tokenUsage

  function emit(method, params, atIso = new Date(eventClock++).toISOString()) {
    const event = { method, params: { threadId, ...params }, atIso }
    if (!eventStreams.size) throw new Error('Fixture event stream is not ready for ' + method)
    const bytes = Buffer.from('data: ' + JSON.stringify(event) + '\n\n')
    for (const stream of eventStreams) stream.controller.enqueue(bytes)
    return atIso
  }

  function checkpoint(name) {
    thread.name = name
    emit('thread/name/updated', { threadName: name })
  }

  function setStatus(status) {
    thread.status = status
    emit('thread/status/changed', { status })
  }

  function makeTurn(prompt) {
    const turn = { id: crypto.randomUUID(), startedAt: now(), items: [], status: 'inProgress', error: null }
    if (prompt) turn.items.push({ id: crypto.randomUUID(), type: 'userMessage', content: [{ type: 'text', text: prompt, text_elements: [] }] })
    return turn
  }

  function emitItem(method, turn, item) {
    const index = turn.items.findIndex(row => row.id === item.id)
    if (index < 0) turn.items.push({ ...item })
    else turn.items[index] = { ...item }
    emit('item/' + method, { turnId: turn.id, item })
  }

  function beginTurn(turn = makeTurn()) {
    if (!thread.turns.includes(turn)) thread.turns.push(turn)
    activeTurn = turn
    loaded.add(threadId)
    setStatus({ type: 'active', activeFlags: [] })
    emit('turn/started', { turn: { ...turn, items: [] } })
    for (const item of turn.items) emit('item/completed', { turnId: turn.id, item })
    return turn
  }

  function completeTurn(turn, status = 'completed') {
    Object.assign(turn, { status, completedAt: now(), error: null })
    if (activeTurn?.id === turn.id) activeTurn = undefined
    emit('turn/completed', { turn })
    setStatus({ type: 'idle' })
    return turn
  }

  function setGoalBudget(tokenBudget) {
    if (!goal) throw new Error('No Goal to update')
    goal = { ...goal, tokenBudget, updatedAt: now() }
    emit('thread/goal/updated', { goal, turnId: null })
  }

  function setGoalStatus(status) {
    if (!goal) throw new Error('No Goal to update')
    goal = { ...goal, status, updatedAt: now() }
    emit('thread/goal/updated', { goal, turnId: null })
  }

  function seedHistory(prompts, target = thread) {
    if (eventStreams.size) throw new Error('Seed history before opening the App')
    for (const prompt of prompts) {
      const turn = makeTurn(prompt)
      turn.items.push({ id: crypto.randomUUID(), type: 'agentMessage', phase: 'final_answer', text: 'Answer for ' + prompt })
      Object.assign(turn, { status: 'completed', completedAt: now() })
      target.turns.push(turn)
    }
  }

  function seedDiff() {
    const turn = thread.turns.at(-1)
    if (!turn) throw new Error('Seed a completed turn before its diff')
    turn.diff = 'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new\n'
  }

  function planText(steps) {
    return steps.map(({ step, status }) => '- [' + (status === 'completed' ? 'x' : status === 'inProgress' ? '~' : ' ') + '] ' + step).join('\n')
  }

  function seedInspectorPlan(planId, steps) {
    if (!withInspectorThread || eventStreams.size) throw new Error('Seed the inspector background plan before opening the App')
    const turn = makeTurn('Background plan prompt')
    turn.items.push({ id: planId, type: 'plan', text: planText(steps) })
    Object.assign(turn, { status: 'completed', completedAt: now() })
    background.turns.push(turn)
  }

  function updatePlan(turn, steps) {
    const item = { id: turn.id + ':plan', type: 'plan', text: planText(steps) }
    const index = turn.items.findIndex(row => row.id === item.id)
    if (index < 0) turn.items.push(item)
    else turn.items[index] = item
    emit('turn/plan/updated', { turnId: turn.id, plan: steps })
  }

  function acceptStart(params) {
    const prompt = (params.input ?? []).filter(item => item.type === 'text').map(item => item.text).join('\n')
    const turn = makeTurn(prompt)
    thread.turns.push(turn)
    loaded.add(threadId)
    activeTurn = turn
    thread.status = { type: 'active', activeFlags: [] }
    return { result: { turn: { id: turn.id } }, turn }
  }

  function resumePayload(target = thread) {
    return { thread: { ...target, turns: [], activeTurnId: target === thread ? activeTurn?.id ?? '' : '' }, model: target.model,
      reasoningEffort: target.reasoningEffort }
  }

  async function rpc(method, params, contextId) {
    rpcCalls.push({ method, params, contextId })
    switch (method) {
      case 'config/read': return { config: { model: 'old-model', model_reasoning_effort: 'medium',
        sandbox_mode: 'workspace-write', approval_policy: 'on-request' } }
      case 'configRequirements/read': return { requirements: null }
      case 'thread/list': {
        const data = [{ ...thread, turns: [], ...(thread.turns.length ? { turnStatus: thread.turns.at(-1).status } : {}) }]
        if (readStates || withInspectorThread) data.push({ ...background, turns: [] })
        return { data, nextCursor: null, readStates }
      }
      case 'thread/loaded/list': return { data: [...loaded], nextCursor: null }
      case 'thread/turn-page': {
        if (params.threadId === backgroundId && readStates) {
          if (backgroundPageGate) await backgroundPageGate.promise
          const latest = background.turns.at(-1)
          const older = params.beforeTurnId === latest.id
          if (params.beforeTurnId && !older) throw new Error('Unexpected export cursor')
          return { thread: { ...background, turns: older ? background.turns.slice(0, -1) : [latest] },
            threadTurnStartIndex: older ? 0 : background.turns.length - 1, hasMoreOlder: !older,
            codesGoalRetryLinks: [{ failedTurnId: background.turns.at(-2).id, resumedTurnId: latest.id }] }
        }
        if (withInspectorThread && params.threadId === backgroundId) {
          return { thread: background, threadTurnStartIndex: 0, hasMoreOlder: false }
        }
        return { thread, threadTurnStartIndex: 0, hasMoreOlder: false, ...(tokenUsage ? { tokenUsage } : {}) }
      }
      case 'thread/read': {
        const target = (readStates || withInspectorThread) && params.threadId === backgroundId ? background : thread
        return { thread: params.includeTurns ? target : { ...target, turns: [] }, readState: readStates?.[target.id] }
      }
      case 'thread/readState/update': {
        const current = readStates?.[params.threadId]
        if (!current || current.revision !== params.expectedRevision) throw new Error('Read state conflict')
        const readState = { revision: crypto.randomUUID(), firstUnread: params.operation.type === 'read' ? null : { type: 'threadStart' } }
        readStates[params.threadId] = readState
        emit('thread/readState/changed', { threadId: params.threadId, readState })
        return { readState }
      }
      case 'thread/resume': {
        const target = withInspectorThread && params.threadId === backgroundId ? background : thread
        loaded.add(target.id)
        return resumePayload(target)
      }
      case 'thread/settings/update':
        if (params.model) thread.model = params.model
        if (params.effort) thread.reasoningEffort = params.effort
        return {}
      case 'thread/goal/get': return { goal }
      case 'thread/goal/set':
        if (failGoal) { const message = failGoal; failGoal = null; throw new Error(message) }
        goal = { threadId, createdAt: now(), tokensUsed: 0, timeUsedSeconds: 0, tokenBudget: null,
          ...goal, ...(Object.hasOwn(params, 'tokenBudget') ? { tokenBudget: params.tokenBudget } : {}),
          objective: params.objective ?? goal?.objective, status: params.status, updatedAt: now() }
        return { goal }
      case 'thread/goal/clear': goal = null; return {}
      case 'permissionProfile/list': return { data: [], nextCursor: null }
      case 'collaborationMode/list': return { data: [{ name: 'Default', mode: 'default', model: 'old-model', reasoning_effort: 'medium' }] }
      case 'experimentalFeature/list': return { data: [{ name: 'step_model_switching', enabled: true }], nextCursor: null }
      case 'turn/start': {
        if (failStart) { const message = failStart; failStart = null; throw new Error(message) }
        if (holdStart) return new Promise(resolveStart => { pendingStart = { params, resolveStart } })
        const accepted = acceptStart(params)
        return accepted.result
      }
      case 'turn/interrupt':
        if (failInterrupt) { const message = failInterrupt; failInterrupt = null; throw new Error(message) }
        if (holdInterrupt) return new Promise(resolveInterrupt => { pendingInterrupt = { params, resolveInterrupt } })
        return {}
      case 'thread/compact/start':
        if (holdCompact) return new Promise(resolveCompact => { pendingCompact = { params, resolveCompact } })
        return {}
    }
    return { data: [], nextCursor: null }
  }

  const api = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 0,
    fetch(request, server) {
      const path = new URL(request.url).pathname
      if (path === '/codex-api/rpc' && server.upgrade(request, { data: { contextId: request.headers.get('x-codes-fixture-context') } })) return
      if (path === '/codex-api/events') {
        let stream
        const body = new ReadableStream({
          start(controller) {
            stream = { controller, contextId: request.headers.get('x-codes-fixture-context') }
            eventStreams.add(stream)
            controller.enqueue(Buffer.from('event: ready\ndata: {"ok":true,"runtimeId":"fixture"}\n\n'))
          },
          cancel() { eventStreams.delete(stream) },
        })
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
      }
      if (path === '/codex-api/model-catalog') return Response.json({ data: [
        { id: 'old-model', label: 'Old model', reasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'medium' },
        { id: 'new-model', label: 'New model', reasoningEfforts: ['low', 'medium', 'high'], defaultReasoningEffort: 'medium' },
      ], defaultModel: 'old-model', defaultReasoningEffort: 'medium' })
      if (path === '/codex-api/thread-permissions') return Response.json({
        settings: { approvalPolicy: 'on-request', approvalsReviewer: 'user', permissions: ':workspace',
          sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/fixture'], networkAccess: false,
            excludeTmpdirEnvVar: false, excludeSlashTmp: false } }, unloaded: !loaded.has(threadId),
      })
      if (path === '/codex-api/thread-titles') return Response.json({ data: { titles: {}, order: [] } })
      if (path === '/codex-api/thread-pinned-state') return Response.json({ data: { threadIds: [] } })
      if (path.startsWith('/codex-api/')) return Response.json({ data: [] })
      const file = resolve(dist, path === '/' ? 'index.html' : path.slice(1))
      return file.startsWith(dist + '/') ? new Response(Bun.file(file)) : new Response(null, { status: 404 })
    },
    websocket: { async message(socket, data) {
      const { id, method, params } = JSON.parse(data)
      try {
        const result = await rpc(method, params ?? {}, socket.data.contextId)
        const payload = { jsonrpc: '2.0', id, result }
        responses.push({ method, contextId: socket.data.contextId, success: true })
        socket.send(JSON.stringify(payload))
      } catch (cause) {
        responses.push({ method, contextId: socket.data.contextId, success: false })
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: String(cause.message ?? cause) } }))
      }
    } },
  })

  if (withReadStates) {
    const failure = message => ({ ...makeTurn(), completedAt: now(), status: 'failed', error: { message } })
    background.turns.push(failure('Unrelated terminal failure'))
    seedHistory(['Earlier background prompt'], background)
    background.turns.push(failure('Recovered rate limit'))
    seedHistory(['Latest background prompt'], background)
  }
  return {
    api, rpcCalls, responses, checkpoint, emit, emitItem, beginTurn, completeTurn, setGoalBudget, setGoalStatus, seedHistory, seedDiff,
    seedInspectorPlan, updatePlan, readStates,
    calls: method => rpcCalls.filter(call => call.method === method),
    streamReady: (contextId = 'primary') => [...eventStreams].some(stream => stream.contextId === contextId),
    failNextStart(message) { failStart = message },
    failNextGoal(message) { failGoal = message },
    failNextInterrupt(message) { failInterrupt = message },
    holdNextStart() { holdStart = true },
    holdNextInterrupt() { holdInterrupt = true },
    holdNextCompact() { holdCompact = true },
    holdNextBackgroundPage() { backgroundPageGate = Promise.withResolvers() },
    releaseBackgroundPage() {
      backgroundPageGate.resolve()
      backgroundPageGate = undefined
    },
    releaseStart() {
      if (!pendingStart) throw new Error('No delayed turn/start')
      const accepted = acceptStart(pendingStart.params)
      holdStart = false
      pendingStart.resolveStart(accepted.result)
      pendingStart = undefined
      return accepted.turn
    },
    lastTurn: () => activeTurn ?? thread.turns.at(-1),
    releaseInterrupt() {
      if (!pendingInterrupt) throw new Error('No delayed turn/interrupt')
      holdInterrupt = false
      pendingInterrupt.resolveInterrupt({})
      pendingInterrupt = undefined
    },
    releaseCompact() {
      if (!pendingCompact) throw new Error('No delayed compact start')
      holdCompact = false
      pendingCompact.resolveCompact({})
      pendingCompact = undefined
    },
    startCompaction() {
      const turn = beginTurn()
      const item = { id: crypto.randomUUID(), type: 'contextCompaction', startedAtMs: Date.now(), completedAtMs: null }
      compaction = { turn, item }
      emitItem('started', turn, item)
      return compaction
    },
    finishCompaction({ omitLiveUsage = false } = {}) {
      if (!compaction) throw new Error('No compaction to finish')
      const { turn, item } = compaction
      const usage = { totalTokens: 5678, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }
      tokenUsage = { last: usage, total: usage, modelContextWindow: 258400 }
      if (!omitLiveUsage) emit('thread/tokenUsage/updated', { turnId: turn.id, tokenUsage })
      emitItem('completed', turn, { ...item, completedAtMs: Date.now() })
      completeTurn(turn)
      compaction = undefined
    },
  }
}

const editor = page => page.locator('textarea.thread-composer-input')
const transcript = page => page.locator('.content-thread > .conversation-root')
const title = page => page.locator('.thread-row[data-active=true]:visible .thread-row-title').first()

async function barrier(page, fixture, label) {
  fixture.checkpoint(label)
  await expect(title(page)).toHaveText(label)
  await page.evaluate(() => new Promise(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))))
}

async function dispatchKey(target, key, state = {}) {
  return target.evaluate(async (element, { key, state }) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...state })
    element.dispatchEvent(event)
    await new Promise(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)))
    return event.defaultPrevented
  }, { key, state })
}

async function composerGoalDraft(page, fixture, capture) {
  const input = editor(page)
  const shell = page.locator('.thread-composer-shell')
  await input.fill('/goal')
  await input.press('Enter')
  await expect(shell).toHaveClass(/thread-composer-shell--goal-mode/)
  await expect(input).toHaveValue('')
  await expect(page.locator('.thread-composer-goal-toggle')).toBeVisible()
  await barrier(page, fixture, 'Bare Goal mode has no RPC')
  expect(fixture.calls('thread/goal/set')).toEqual([])
  expect(fixture.calls('turn/start')).toEqual([])
  await page.locator('.thread-composer-goal-toggle').click()
  await expect(shell).not.toHaveClass(/thread-composer-shell--goal-mode/)
  await input.fill('/goal')
  await input.press('Enter')
  await input.fill(objective)
  fixture.failNextGoal('Fixture Goal write rejected')
  await input.press('Enter')
  await expect.poll(() => fixture.responses.filter(row => row.method === 'thread/goal/set' && !row.success).length).toBe(1)
  await barrier(page, fixture, 'Failed Goal retains draft')
  await expect(input).toHaveValue(objective)
  await expect(shell).toHaveClass(/thread-composer-shell--goal-mode/)
  await input.press('Enter')
  await expect.poll(() => fixture.calls('thread/goal/set').length).toBe(2)
  await expect(input).toHaveValue('')
  await expect(shell).not.toHaveClass(/thread-composer-shell--goal-mode/)
  await expect(page.locator('.thread-composer-goal-toggle')).toHaveCount(0)
  expect(fixture.calls('thread/goal/set').map(row => row.params)).toEqual([
    { threadId, origin: 'user', objective, status: 'active', tokenBudget: null },
    { threadId, origin: 'user', objective, status: 'active', tokenBudget: null },
  ])
  expect(fixture.calls('turn/start')).toEqual([])
  await expect(transcript(page).locator('.message-stack[data-role=user]').filter({ hasText: objective })).toHaveCount(1)
  fixture.setGoalBudget(42)
  fixture.setGoalStatus('complete')
  await barrier(page, fixture, 'Completed Goal can be replaced directly')
  const secondObjective = '完成后创建另一个目标'
  await input.fill('/goal ' + secondObjective)
  await input.press('Enter')
  await expect.poll(() => fixture.calls('thread/goal/set').length).toBe(3)
  await expect(input).toHaveValue('')
  await expect(page.locator('.thread-goal-dialog')).toHaveCount(0)
  expect(fixture.calls('thread/goal/set').at(-1).params).toEqual({ threadId, origin: 'user', objective: secondObjective,
    status: 'active', tokenBudget: null })
  await capture('goal-created-without-replacement-dialog')
}

async function composerHistoryAndFailedSend(page, fixture, capture) {
  const input = editor(page)
  const originalDraft = 'A current draft'
  await input.fill(originalDraft)
  await input.press('ArrowUp')
  await expect(input).toHaveValue('Second sent prompt')
  await input.press('ArrowUp')
  await expect(input).toHaveValue('First sent prompt')
  await input.press('ArrowDown')
  await expect(input).toHaveValue('Second sent prompt')
  await input.press('ArrowDown')
  await expect(input).toHaveValue(originalDraft)

  const wrapped = 'Draft that wraps without explicit line breaks. '.repeat(9)
  const height = () => input.evaluate(element => element.clientHeight)
  const cap = Math.floor(page.viewportSize().height / 4)
  await expect.poll(height).toBe(52)
  await input.fill(wrapped)
  await expect.poll(height).toBeGreaterThan(52)
  expect(await height()).toBeLessThan(cap)
  await expect(input).toHaveCSS('overflow-y', 'hidden')
  await input.fill(wrapped.repeat(10))
  await expect.poll(height).toBe(cap)
  await expect(input).toHaveCSS('overflow-y', 'auto')
  await expect(page.locator('.thread-composer-expand')).toBeVisible()
  await input.evaluate(element => { element.scrollTop = 0 })
  await input.hover()
  await page.mouse.wheel(0, 120)
  await expect.poll(() => input.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
  await input.fill(originalDraft)
  await expect.poll(height).toBe(52)
  await expect(input).toHaveCSS('overflow-y', 'hidden')
  await expect(page.locator('.thread-composer-expand')).toHaveCount(0)

  await input.fill('first line\nsecond line')
  await input.evaluate(element => element.setSelectionRange(5, 5))
  await input.press('ArrowUp')
  await expect(input).toHaveValue('first line\nsecond line')
  await input.evaluate(element => element.setSelectionRange(0, 5))
  expect(await dispatchKey(input, 'ArrowUp')).toBe(false)
  await expect(input).toHaveValue('first line\nsecond line')
  for (const options of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) {
    await input.fill(originalDraft)
    await input.evaluate(element => element.setSelectionRange(0, 0))
    expect(await dispatchKey(input, 'ArrowUp', options)).toBe(false)
    await expect(input).toHaveValue(originalDraft)
  }

  const failedDraft = 'Do not delete my failed draft'
  await input.fill(failedDraft)
  fixture.failNextStart('Fixture send rejected')
  await input.press('Enter')
  await expect.poll(() => fixture.responses.filter(row => row.method === 'turn/start' && !row.success).length).toBe(1)
  await barrier(page, fixture, 'Failed ordinary send keeps draft')
  await expect(input).toHaveValue(failedDraft)
  await expect(page.locator('.thread-composer-submit')).toBeEnabled()
  await capture('failed-send-retains-draft')

  fixture.holdNextStart()
  await input.press('Enter')
  await expect.poll(() => fixture.calls('turn/start').length).toBe(2)
  await expect(input).toHaveValue(failedDraft)
  const newerDraft = 'New text while the accepted send is pending'
  await input.fill(newerDraft)
  const accepted = fixture.releaseStart()
  await barrier(page, fixture, 'Accepted delayed send preserves new typing')
  await expect(page.locator('.thread-composer-submit')).toBeEnabled()
  await expect(input).toHaveValue(newerDraft)
  fixture.beginTurn(accepted)
  fixture.completeTurn(accepted)
  await barrier(page, fixture, 'Delayed send completed')
  await expect(input).toHaveValue(newerDraft)
  expect(fixture.calls('turn/start').map(row => row.params.input[0].text)).toEqual([failedDraft, failedDraft])
  await capture('late-ack-keeps-new-draft')

  const ordinaryDraft = 'Accepted unchanged draft clears only after acknowledgement'
  await input.fill(ordinaryDraft)
  await input.press('Enter')
  await expect.poll(() => fixture.calls('turn/start').length).toBe(3)
  await expect(input).toHaveValue('')
  const ordinary = fixture.lastTurn()
  fixture.beginTurn(ordinary)
  fixture.completeTurn(ordinary)
  await barrier(page, fixture, 'Accepted unchanged draft is cleared')
  await expect(input).toHaveValue('')
  await capture('accepted-unchanged-draft-clears')
}

async function composerStopResume(page, fixture, capture) {
  const root = transcript(page)
  const turn = fixture.beginTurn()
  const partial = 'Assistant output must survive a manual interruption.'
  fixture.emitItem('completed', turn, { id: 'stop-partial', type: 'agentMessage', phase: 'commentary', text: partial })
  await expect(root.getByText(partial, { exact: true })).toBeVisible()
  const stop = page.locator('.thread-composer-stop')
  const resume = page.locator('.thread-composer-resume')
  await expect(stop).toBeEnabled()
  fixture.holdNextInterrupt()
  await stop.click()
  await expect.poll(() => fixture.calls('turn/interrupt').length).toBe(1)
  expect(fixture.calls('turn/interrupt')[0].params).toEqual({ threadId, turnId: turn.id })
  await expect(stop).toBeDisabled()
  await expect(resume).toHaveCount(0)
  await capture('stop-rpc-pending')
  fixture.releaseInterrupt()
  await expect.poll(() => page.evaluate(() => window.__codesComposerRpcReplies.some(reply => reply.method === 'turn/interrupt'))).toBe(true)
  await barrier(page, fixture, 'Interrupt ACK does not invent interrupted outcome')
  await expect(stop).toHaveCount(0)
  await expect(page.locator('.thread-composer-submit')).toBeDisabled()
  await expect(resume).toHaveCount(0)
  fixture.completeTurn(turn, 'interrupted')
  await expect(resume).toBeVisible()
  await expect(resume).toBeEnabled()
  await expect(page.locator('.thread-composer-submit')).toHaveCount(0)
  await expect(resume.locator('svg')).toBeVisible()
  await expect(root.getByText(partial, { exact: true })).toBeVisible()
  await capture('confirmed-interruption-has-resume')
  await resume.click()
  await expect.poll(() => fixture.calls('turn/start').length).toBe(1)
  const continued = fixture.calls('turn/start')[0].params
  expect(continued).toMatchObject({ threadId, model: 'old-model', effort: 'medium', collaborationMode: {
    mode: 'default', settings: { model: 'old-model', reasoning_effort: 'medium', developer_instructions: null },
  } })
  expect(continued.input[0].text).toContain('Continue the interrupted task from where you left off.')
  const resumedTurn = fixture.lastTurn()
  fixture.beginTurn(resumedTurn)
  await expect(stop).toBeEnabled()
  await expect(resume).toHaveCount(0)
  fixture.completeTurn(resumedTurn)
  await barrier(page, fixture, 'Ordinary completion does not offer Resume')
  await expect(resume).toHaveCount(0)
  await expect(page.locator('.thread-composer-submit')).toBeDisabled()

  const rejectedTurn = fixture.beginTurn()
  await expect(stop).toBeEnabled()
  fixture.failNextInterrupt('Fixture stop rejected')
  await stop.click()
  await expect.poll(() => fixture.responses.filter(row => row.method === 'turn/interrupt' && !row.success).length).toBe(1)
  await barrier(page, fixture, 'Rejected stop remains working')
  await expect(stop).toBeEnabled()
  await expect(resume).toHaveCount(0)
  fixture.completeTurn(rejectedTurn)
  await capture('rejected-stop-never-creates-resume')
}

async function composerModelAndCompact(page, fixture, capture) {
  await page.locator('.thread-composer-model-summary .model-trigger').click()
  const search = page.getByRole('searchbox')
  await search.fill('new-model')
  await page.locator('[data-model-id="new-model"]').click()
  await expect(page.locator('.thread-composer-model-summary .model-trigger')).toContainText('New model')
  fixture.holdNextCompact()
  const input = editor(page)
  await input.fill('/compact')
  await input.press('Enter')
  await expect.poll(() => fixture.calls('thread/compact/start').length).toBe(1)
  const mutating = fixture.rpcCalls.filter(row => ['thread/resume', 'thread/settings/update', 'thread/compact/start'].includes(row.method))
  expect(mutating.map(row => row.method)).toEqual(['thread/resume', 'thread/settings/update', 'thread/compact/start'])
  expect(mutating[0].params).toEqual({ threadId, excludeTurns: true, persistExtendedHistory: true })
  expect(mutating[1].params).toMatchObject({ threadId, model: 'new-model', effort: 'medium', collaborationMode: {
    mode: 'default', settings: { model: 'new-model', reasoning_effort: 'medium', developer_instructions: null },
  } })
  expect(mutating[2].params).toEqual({ threadId })
  const compacting = transcript(page).locator('.live-overlay-label')
  await expect(compacting).toContainText('Compacting context')
  await expect(page.locator('.thread-composer-stop')).toBeDisabled()
  await expect(transcript(page).getByText('Context compacted', { exact: true })).toHaveCount(0)
  await capture('compacting-before-ack')
  fixture.releaseCompact()
  await expect.poll(() => page.evaluate(() => window.__codesComposerRpcReplies.some(reply => reply.method === 'thread/compact/start'))).toBe(true)
  await barrier(page, fixture, 'Compact ACK is not completion')
  await expect(compacting).toContainText('Compacting context')
  await expect(transcript(page).getByText('Context compacted', { exact: true })).toHaveCount(0)
  fixture.startCompaction()
  await barrier(page, fixture, 'Compaction running via SSE')
  await expect(compacting).toContainText('Compacting context')
  const readsWhileRunning = fixture.calls('thread/turn-page').length
  await page.waitForTimeout(650)
  expect(fixture.calls('thread/turn-page').length, 'compaction does not poll transcript history').toBe(readsWhileRunning)
  fixture.finishCompaction()
  await expect(transcript(page).getByText('Context compacted', { exact: true })).toHaveCount(1)
  await expect(compacting).toHaveCount(0)
  await expect(page.locator('.thread-composer-submit')).toBeDisabled()
  await capture('confirmed-compaction-once')

  const readsBeforeCorrection = fixture.calls('thread/turn-page').length
  await input.fill('/compact')
  await input.press('Enter')
  await expect.poll(() => fixture.calls('thread/compact/start').length).toBe(2)
  expect(fixture.calls('thread/settings/update')).toHaveLength(1)
  fixture.startCompaction()
  await expect(compacting).toContainText('Compacting context')
  fixture.finishCompaction({ omitLiveUsage: true })
  await expect.poll(() => fixture.calls('thread/turn-page').length).toBe(readsBeforeCorrection + 1)
  await expect(transcript(page).getByText('Context compacted', { exact: true })).toHaveCount(2)
  await expect(compacting).toHaveCount(0)
  await capture('missing-usage-recovers-from-one-history-page')
  const methods = fixture.rpcCalls.map(row => row.method)
  expect(methods.filter(method => method === 'thread/read')).toEqual([])
}

async function composerPendingApprovals(page, fixture, capture) {
  const input = editor(page)
  const turn = fixture.beginTurn()
  const command = page.locator('.thread-pending-request-command-line')
  const request = async id => {
    const preview = 'echo approval-' + id
    fixture.emit('server/request', { id, runtimeId: 'fixture', method: 'item/commandExecution/requestApproval',
      params: { threadId, turnId: turn.id, itemId: 'command-' + id, command: preview, cwd: '/fixture' } })
    await expect(command).toHaveText(preview)
    await expect(input).toHaveCount(0)
  }
  const resolveRequest = requestId => fixture.emit('serverRequest/resolved', { requestId })
  const prompt = transcript(page).getByText('Original prompt', { exact: true })
  const quote = page.locator('[data-action="quote-message"]')
  const changes = page.locator('[data-action="request-changes"]')
  const diff = page.locator('dialog.diff-viewer-shell[open]')
  const header = diff.locator('.diff-viewer-file-button')
  await input.fill('Keep the existing draft')
  await prompt.click({ button: 'right' })
  await expect(quote).toBeVisible()
  await request(4)
  await expect(quote).toHaveCount(0)
  await prompt.click({ button: 'right' })
  await expect(page.locator('[data-action="copy-message"]')).toBeEnabled()
  await expect(quote).toHaveCount(0)
  await page.keyboard.press('Escape')
  resolveRequest(4)
  await expect(input).toHaveValue('Keep the existing draft')
  await prompt.click({ button: 'right' })
  await quote.click()
  const quotedDraft = 'Keep the existing draft\n> Original prompt\n\n'
  await expect(input).toHaveValue(quotedDraft)
  await transcript(page).locator('.file-change-summary-row--completed').click()
  await header.click({ button: 'right' })
  await expect(changes).toBeEnabled()
  await request(5)
  await expect(changes).toHaveCount(0)
  await header.click({ button: 'right' })
  await expect(diff.locator('[data-action="copy-absolute-path"]')).toBeEnabled()
  await expect(diff.locator('[data-action="edit-file"]')).toBeEnabled()
  await expect(changes).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(diff).toBeVisible()
  resolveRequest(5)
  await expect(input).toHaveValue(quotedDraft)
  await header.click({ button: 'right' })
  await changes.click()
  await expect(diff).toHaveCount(0)
  await expect(input).toHaveValue(quotedDraft.trimEnd() + '\n> Please update README.md.\n\n')
  await expect(input).toBeFocused()
  expect(fixture.calls('turn/start')).toEqual([])
  expect(fixture.calls('turn/steer')).toEqual([])

  const position = () => input.evaluate(field => ({ start: field.selectionStart, end: field.selectionEnd, top: field.scrollTop }))
  const draft = Array.from({ length: 36 }, (_, line) => 'Draft line ' + line + ' for the next reply').join('\n')
  const caret = draft.indexOf('line 14')
  await input.fill(draft)
  await expect(input).toHaveCSS('overflow-y', 'auto')
  await input.evaluate((field, offset) => {
    field.setSelectionRange(offset, offset)
    field.scrollTop = 200
  }, caret)
  await barrier(page, fixture, 'Editing a scrolled draft')
  const before = await position()
  expect(before).toEqual({ start: caret, end: caret, top: 200 })

  await request(1)
  await page.locator('.sidebar-primary-nav:visible').getByRole('button', { name: 'Search', exact: true }).click()
  const search = page.locator('.sidebar-search-input:visible')
  await expect(search).toBeFocused()
  await request(2)
  resolveRequest(2)
  await expect(command).toHaveText('echo approval-1')
  await expect(input).toHaveCount(0)
  await expect(search).toBeFocused()
  resolveRequest(1)
  await expect(input).toHaveValue(draft)
  await barrier(page, fixture, 'Both approvals resolved')
  expect(await position()).toEqual(before)
  await expect(search).toBeFocused()
  await capture('caret-scroll-and-sidebar-focus-restored')

  await request(3)
  const replacement = draft.replace('Draft', 'Other')
  const writer = await page.context().newPage()
  await writer.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await writer.goto(fixture.api.url.href)
  const previous = await writer.evaluate(({ key, text }) => {
    const stored = JSON.parse(localStorage.getItem(key))
    localStorage.setItem(key, JSON.stringify({ ...stored, text }))
    return stored.text
  }, { key: 'codex-web-local.thread-draft.v1.' + threadId, text: replacement })
  await writer.close()
  expect(previous).toBe(draft)
  resolveRequest(3)
  await expect(input).toHaveValue(replacement)
  fixture.completeTurn(turn)
  await barrier(page, fixture, 'Another tab changed the draft')
  expect((await position()).start).not.toBe(caret)
}

async function composerSidebarReadState(page, fixture, capture) {
  const background = page.locator('.thread-row:visible').filter({ has: page.getByText('Background chat', { exact: true }) })
  const unread = background.locator('.thread-status-indicator[data-unread]')
  const markRead = page.locator('[data-action="mark-read"]')
  const markUnread = page.locator('[data-action="mark-unread"]')
  const writes = () => fixture.calls('thread/readState/update').map(call => call.params)
  const transcriptReads = () => fixture.rpcCalls.filter(call => ['thread/turn-page', 'thread/turns/list', 'thread/items/read'].includes(call.method)
    || (call.method === 'thread/read' && call.params.includeTurns !== false))
  const draft = 'Keep this draft while triaging other conversations'
  await expect(transcript(page).getByText('Current prompt', { exact: true })).toBeVisible()
  await expect(unread).toBeVisible()
  await editor(page).fill(draft)
  const route = page.url()
  const reads = transcriptReads()

  await background.click({ button: 'right' })
  await expect(markRead).toBeVisible()
  await expect(markRead).toContainText('Mark as read')
  const newer = { firstUnread: { type: 'threadStart' }, revision: ' opaque/01+= ' }
  fixture.readStates[backgroundId] = newer
  fixture.emit('thread/readState/changed', { threadId: backgroundId, readState: newer })
  await expect(markRead).toHaveCount(0)
  expect(writes()).toEqual([])

  await background.click({ button: 'right' })
  await markRead.click()
  await expect(unread).toHaveCount(0)
  const read = { threadId: backgroundId, operation: { type: 'read' }, expectedRevision: newer.revision }
  expect(writes()).toEqual([read])
  await background.click({ button: 'right' })
  await expect(markUnread).toBeEnabled()
  const previous = fixture.readStates[backgroundId].revision
  fixture.readStates[backgroundId] = { firstUnread: null, revision: 'another-client' }
  await markUnread.click()
  const failure = page.locator('.conversation-action-toast[role="alert"]')
  await expect(failure).toContainText('Could not update read status')
  await failure.getByRole('button', { name: 'Close' }).click()

  await title(page).click({ button: 'right' })
  await expect(markUnread).toContainText('Mark as unread')
  await expect(page.locator('.context-action-menu [role=menuitem]:focus')).toHaveCount(1)
  await page.keyboard.press('u')
  await expect.poll(() => fixture.readStates[threadId].firstUnread).toEqual({ type: 'threadStart' })
  await barrier(page, fixture, 'Still editing the same conversation')
  await title(page).click({ button: 'right' })
  await expect(markRead).toBeEnabled()
  expect(writes()).toEqual([read,
    { threadId: backgroundId, operation: { type: 'unread' }, expectedRevision: previous },
    { threadId, operation: { type: 'unread' }, expectedRevision: 'selected/02==' },
  ])
  expect(transcriptReads()).toEqual(reads)
  expect(page.url()).toBe(route)
  await expect(editor(page)).toHaveValue(draft)
  await capture('marked-unread-with-draft')
}

async function composerSidebarSearch(page, fixture, capture) {
  const rows = page.locator('.sidebar-scrollable:visible .thread-list-global .thread-row-title')
  const endpoint = '**/codex-api/thread-search'
  const delayed = Promise.withResolvers()
  let requested = false
  const draft = 'Keep this draft while filtering'
  await editor(page).fill(draft)
  await page.route(endpoint, async route => {
    const { query } = route.request().postDataJSON()
    if (query === 'Background chat') {
      requested = true
      await delayed.promise
    }
    // The body search has a limited result set. Its old summary may neither
    // replace the selected thread nor erase a local title match it omitted.
    const stale = { id: threadId, name: 'Outdated title', preview: 'Outdated', cwd: '/fixture',
      updatedAt: now() - 3600, createdAt: now() - 7200, status: { type: 'idle' }, turns: [] }
    await route.fulfill({ json: { data: { threadIds: [threadId], threads: [stale], indexedThreadCount: 2 } } })
  })
  try {
    await page.locator('.sidebar-primary-nav:visible').getByRole('button', { name: 'Search', exact: true }).click()
    const search = page.locator('.sidebar-search-input:visible')
    await search.fill('Exact transcript match')
    await expect(rows).toHaveText(['Fixture'])
    await search.fill('Background chat')
    await expect(rows).toHaveText(['Background chat'])
    await expect.poll(() => requested).toBe(true)
    delayed.resolve()
    await expect(rows).toHaveText(['Fixture', 'Background chat'])
    await capture('remote-results-complement-local-titles')
    await search.press('Escape')
    await expect(editor(page)).toHaveValue(draft)
    expect(fixture.calls('thread/readState/update')).toEqual([])
  } finally {
    delayed.resolve()
    await page.unroute(endpoint)
  }
}

async function composerSidebarExport(page, fixture, capture) {
  const background = page.locator('.thread-row:visible').filter({ has: page.getByText('Background chat', { exact: true }) })
  const draft = 'Keep this draft while a different chat is exported'
  await expect(transcript(page).getByText('Current prompt', { exact: true })).toBeVisible()
  await editor(page).fill(draft)
  const route = page.url()
  const backgroundPages = () => fixture.calls('thread/turn-page').filter(call => call.params.threadId === backgroundId)
  const exportAction = page.locator('[data-action="export"]')
  await background.click({ button: 'right' })
  const [download] = await Promise.all([page.waitForEvent('download'), exportAction.click()])
  expect(download.suggestedFilename()).toMatch(/^background-chat-/u)
  const markdown = await readText(await download.createReadStream())
  expect(markdown).toContain('Thread ID: ' + backgroundId)
  expect(markdown).toContain('Unrelated terminal failure')
  expect(markdown).not.toContain('Recovered rate limit')
  expect(markdown).toMatch(/Earlier background prompt[\s\S]*Answer for Earlier background prompt[\s\S]*Latest background prompt[\s\S]*Answer for Latest background prompt/u)
  expect(markdown).not.toContain('Current prompt')
  expect(backgroundPages()).toHaveLength(2)
  expect(page.url()).toBe(route)
  await expect(editor(page)).toHaveValue(draft)
  await expect(background.locator('.thread-status-indicator[data-unread]')).toBeVisible()
  expect(fixture.calls('thread/readState/update')).toEqual([])
  expect(fixture.calls('thread/resume').filter(call => call.params.threadId === backgroundId)).toEqual([])

  const downloads = []
  page.on('download', download => downloads.push(download))
  fixture.holdNextBackgroundPage()
  await background.click({ button: 'right' })
  await exportAction.click()
  await expect.poll(() => backgroundPages().length).toBe(3)
  await page.locator('.sidebar-primary-nav:visible').getByRole('button', { name: 'New chat', exact: true }).click()
  await expect(page.locator('.new-thread-hero')).toBeVisible()
  const homeUrl = page.url()
  fixture.releaseBackgroundPage()
  await expect.poll(() => page.evaluate(id => window.__codesComposerRpcReplies.filter(reply =>
    reply.method === 'thread/turn-page' && reply.threadId === id).length, backgroundId)).toBe(3)
  await expect(page.locator('.conversation-action-toast[role="alert"]')).toHaveCount(0)
  expect(downloads).toEqual([])
  expect(page.url()).toBe(homeUrl)
  expect(fixture.readStates[backgroundId].firstUnread).toEqual({ type: 'threadStart' })
  expect(fixture.calls('thread/readState/update')).toEqual([])
  expect(backgroundPages()).toHaveLength(3)
  await page.locator('.thread-row:visible').filter({ has: page.getByText('Fixture', { exact: true }) }).first().click()
  await expect(transcript(page).getByText('Current prompt', { exact: true })).toBeVisible()
  await expect(editor(page)).toHaveValue(draft)
  expect(downloads).toEqual([])
  await capture('canceled-background-export-does-not-select-or-mark-read')
}

async function composerInspectorProgress(page, fixture, capture) {
  // The composer can mount before its first history read finishes. Start
  // live plan events only after that read is handled, so the fixture does
  // not accidentally persist the first live plan as an authoritative item.
  await expect.poll(() => page.evaluate(id => window.__codesComposerRpcReplies.filter(reply =>
    reply.method === 'thread/turn-page' && reply.threadId === id).length, threadId)).toBe(1)
  const panel = page.getByRole('dialog', { name: 'Inspector', exact: true })
  const toggle = panel.locator('.content-inspector-progress-heading-button')
  const labels = panel.locator('.content-inspector-progress-rows .content-inspector-row-label')
  const open = async () => {
    await page.locator('.content-header-inspector-toggle').click()
    await expect(panel).toBeVisible()
  }
  const close = async () => {
    await panel.getByRole('button', { name: 'Hide inspector', exact: true }).click()
    await expect(panel).toHaveCount(0)
  }
  const incomplete = [
    { step: 'Read the inspector fixture', status: 'completed' },
    { step: 'Keep the manual expansion choice', status: 'inProgress' },
  ]
  const turn = fixture.beginTurn({ id: 'inspector-initial-turn', startedAt: now(), status: 'inProgress', error: null, items: [] })
  fixture.updatePlan(turn, incomplete)
  await barrier(page, fixture, 'Inspector plan is ready')
  const reads = fixture.calls('thread/turn-page').length

  await open()
  await expect(toggle).toHaveAccessibleName('Collapse progress')
  await expect(labels).toHaveText(incomplete.map(step => step.step))
  await toggle.click()
  await expect(toggle).toHaveAccessibleName('Expand progress')
  await expect(labels).toHaveCount(0)
  await close()
  await open()
  await expect(toggle).toHaveAccessibleName('Expand progress')
  await expect(labels).toHaveCount(0)
  await capture('unchanged-plan-retains-manual-collapse')

  // Start from expanded so hidden completion must actively apply the
  // automatic collapse rule when the inspector opens again.
  await toggle.click()
  await expect(labels).toHaveText(incomplete.map(step => step.step))
  await close()
  fixture.updatePlan(turn, incomplete.map(step => ({ ...step, status: 'completed' })))
  await barrier(page, fixture, 'Inspector plan completed while hidden')
  await open()
  await expect(toggle).toHaveAccessibleName('Expand progress')
  await expect(labels).toHaveCount(0)
  await toggle.click()
  await expect(panel.locator('.content-inspector-progress-rows [data-state="done"]')).toHaveCount(2)
  await expect(panel.locator('.content-inspector-progress-rows [data-state="active"]')).toHaveCount(0)
  await toggle.click()
  await expect(toggle).toHaveAccessibleName('Expand progress')
  await close()
  fixture.emitItem('completed', turn, { id: 'inspector-first-answer', type: 'agentMessage', phase: 'final_answer', text: 'First plan response' })
  fixture.completeTurn(turn)
  await barrier(page, fixture, 'First inspector plan turn completed')

  const nextSteps = [{ step: 'A new plan received while hidden', status: 'pending' }]
  const nextTurn = fixture.beginTurn({ id: 'inspector-shared-turn', startedAt: now(), status: 'inProgress', error: null, items: [] })
  fixture.updatePlan(nextTurn, nextSteps)
  await barrier(page, fixture, 'New inspector plan arrived while hidden')
  await open()
  await expect(toggle).toHaveAccessibleName('Collapse progress')
  await expect(labels).toHaveText(nextSteps.map(step => step.step))
  await expect(panel.locator('.content-inspector-progress-rows [data-state="idle"]')).toHaveCount(1)
  await toggle.click()
  await expect(toggle).toHaveAccessibleName('Expand progress')
  await capture('new-hidden-plan-reconciles-before-thread-switch')
  await close()
  fixture.emitItem('completed', nextTurn, { id: 'inspector-second-answer', type: 'agentMessage', phase: 'final_answer', text: 'Second plan response' })
  fixture.completeTurn(nextTurn)
  await barrier(page, fixture, 'Second inspector plan turn completed')
  expect(fixture.calls('thread/turn-page')).toHaveLength(reads)

  const primaryDraft = 'Keep the primary draft across inspector navigation'
  await editor(page).fill(primaryDraft)
  // The saved plan in this different conversation intentionally has the
  // same actual UI message ID and completion state as the collapsed plan.
  await page.locator('.thread-row:visible').filter({ has: page.getByText('Background chat', { exact: true }) }).first().click()
  await expect(page).toHaveURL(new RegExp('#/thread/' + backgroundId + '$'))
  await expect(title(page)).toHaveText('Background chat')
  await expect(editor(page)).toHaveValue('')
  await expect(panel).toHaveCount(0)
  await open()
  await expect(toggle).toHaveAccessibleName('Collapse progress')
  await expect(labels).toHaveText(['Background plan with the same item ID'])
  await expect(panel.locator('.content-inspector-progress-rows [data-state="idle"]')).toHaveCount(1)
  await capture('same-plan-id-does-not-share-another-thread-collapse')
  await close()
  await page.locator('.thread-row:visible').filter({ has: page.getByText('Second inspector plan turn completed', { exact: true }) }).first().click()
  await expect(page).toHaveURL(new RegExp('#/thread/' + threadId + '$'))
  await expect(editor(page)).toHaveValue(primaryDraft)
  expect(fixture.calls('turn/start')).toEqual([])
  expect(fixture.calls('turn/steer')).toEqual([])
}

let browser
const report = []
let candidateIdentityAfter
let candidateIdentityError
if (artifacts) mkdirSync(artifacts, { recursive: true })
try {
  browser = await chromium.launch({ executablePath: existsSync(chromium.executablePath()) ? undefined : Bun.which('chromium') })
  for (const [name, exercise] of Object.entries({ composerGoalDraft, composerHistoryAndFailedSend, composerStopResume, composerModelAndCompact,
    composerSidebarReadState, composerSidebarSearch, composerSidebarExport, composerPendingApprovals, composerInspectorProgress })) {
    const withReadStates = [composerSidebarReadState, composerSidebarSearch, composerSidebarExport].includes(exercise)
    const withInspectorThread = exercise === composerInspectorProgress
    const fixture = createFixture({ withReadStates, withInspectorThread })
    if (withReadStates) fixture.seedHistory(['Current prompt'])
    if (withInspectorThread) fixture.seedInspectorPlan('inspector-shared-turn:plan', [
      { step: 'Background plan with the same item ID', status: 'pending' },
    ])
    if (name === 'composerHistoryAndFailedSend') fixture.seedHistory(['First sent prompt', 'Second sent prompt'])
    if (name === 'composerPendingApprovals') {
      fixture.seedHistory(['Original prompt'])
      fixture.seedDiff()
    }
    const { api } = fixture
    const result = { name, passed: false, screenshots: [], browserErrors: [] }
    report.push(result)
    const errors = []
    let context
    let page
    const capture = async phase => {
      if (!artifacts || !page) return
      const file = resolve(artifacts, name + '-' + phase + '.png')
      await page.screenshot({ path: file, timeout: 5000 })
      result.screenshots.push(file)
    }
    try {
      context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block', viewport: { width: 1280, height: 900 },
        extraHTTPHeaders: { 'X-CodeS-Fixture-Context': 'primary' } })
      await context.addInitScript(() => {
        Object.defineProperty(window, '__codesComposerInitialStorage', { value: {
          local: Object.keys(window.localStorage), session: Object.keys(window.sessionStorage),
        } })
      })
      page = await context.newPage()
      page.setDefaultTimeout(8000)
      await page.addInitScript(() => {
        const sent = new Map()
        Object.defineProperty(window, '__codesComposerRpcReplies', { value: [] })
        const send = WebSocket.prototype.send
        WebSocket.prototype.send = function (data) {
          try {
            const request = JSON.parse(String(data))
            if (typeof request.id === 'number' && typeof request.method === 'string') {
              sent.set(request.id, { method: request.method, threadId: request.params?.threadId })
            }
          } catch { /* leave non-JSON application frames alone */ }
          return send.call(this, data)
        }
        const message = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onmessage')
        if (!message?.set || !message.get) throw new Error('Could not observe the app RPC WebSocket ACKs')
        Object.defineProperty(WebSocket.prototype, 'onmessage', {
          configurable: message.configurable,
          enumerable: message.enumerable,
          get() { return message.get.call(this) },
          set(listener) {
            if (typeof listener !== 'function' || this.url !== location.protocol.replace('http', 'ws') + '//' + location.host + '/codex-api/rpc') {
              message.set.call(this, listener)
              return
            }
            message.set.call(this, function (event) {
              let request
              try {
                const reply = JSON.parse(event.data)
                request = sent.get(reply.id)
                sent.delete(reply.id)
              } catch { /* malformed response is still handled by the app */ }
              listener.call(this, event)
              if (request) setTimeout(() => window.__codesComposerRpcReplies.push(request), 0)
            })
          },
        })
      })
      page.on('pageerror', error => errors.push(error.message))
      page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
      await page.route('**/*', route => {
        if (route.request().url().startsWith(api.url.href)) return route.continue()
        errors.push('Unexpected external request: ' + new URL(route.request().url()).origin)
        return route.abort()
      })
      await page.routeWebSocket(/.*/, socket => {
        if (socket.url() === 'ws://' + api.url.host + '/codex-api/rpc') return void socket.connectToServer()
        errors.push('Unexpected WebSocket: ' + new URL(socket.url()).origin)
        return socket.close()
      })
      await page.goto(api.url.href + '#/thread/' + threadId)
      expect(await page.evaluate(() => window.__codesComposerInitialStorage)).toEqual({ local: [], session: [] })
      await editor(page).waitFor()
      await expect.poll(() => fixture.streamReady()).toBe(true)
      await exercise(page, fixture, capture)
      expect(errors).toEqual([])
      result.passed = true
      console.log(name + ': pass')
    } catch (error) {
      result.error = String(error)
      result.browserErrors = errors
      await capture('failure').catch(() => {})
      console.error(name + ': failed', error)
      process.exitCode = 1
    } finally {
      result.browserErrors = [...errors]
      result.rpcCalls = fixture.rpcCalls
      result.rpcResponses = fixture.responses
      await page?.close().catch(() => {})
      await context?.close().catch(() => {})
      api.stop(true)
    }
  }
} finally {
  await browser?.close()
  try {
    candidateIdentityAfter = await inspectCandidate()
    if (JSON.stringify(candidateIdentityAfter) !== JSON.stringify(candidateIdentityBefore)) throw new Error('Candidate or ready manifest changed during the browser run')
  } catch (error) {
    candidateIdentityError = String(error)
    process.exitCode = 1
    console.error('Candidate identity recheck failed:', candidateIdentityError)
  }
  const payload = {
    dist,
    candidateIdentity: { before: candidateIdentityBefore, after: candidateIdentityAfter ?? null },
    verifiedAssetCountBefore,
    verifiedAssetCountAfter: candidateIdentityAfter?.candidateFileCount ?? null,
    identityStable: !candidateIdentityError && JSON.stringify(candidateIdentityAfter) === JSON.stringify(candidateIdentityBefore),
    identityError: candidateIdentityError,
    scenarios: report,
    limitations: ['loopback synthetic WebSocket RPC and incremental SSE', 'no live provider, native OS IME, deployment or restart acceptance'],
  }
  if (artifacts) writeFileSync(resolve(artifacts, 'report.json'), JSON.stringify(payload, null, 2) + '\n')
  console.log(JSON.stringify({ passed: report.filter(row => row.passed).length, total: report.length, identityStable: payload.identityStable }))
}
