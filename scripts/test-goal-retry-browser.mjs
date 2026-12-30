// Use the compiled app with a new browser profile and a loopback-only Codex fixture.
import { chromium, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

const dist = resolve(process.argv[2] ?? 'dist')
if (!existsSync(dist + '/index.html')) throw new Error(`No compiled app at ${dist}; pass a Bun/Vite build directory`)
const stageName = basename(dist)
const inferredManifest = stageName.endsWith('-candidate')
  ? join(dirname(dist), stageName.slice(0, -'-candidate'.length) + '-ready.json') : null
const manifestPath = resolve(process.env.CODES_RETRY_TEST_MANIFEST ?? inferredManifest ?? '')
if ((process.env.CODES_RETRY_TEST_MANIFEST || inferredManifest) && !existsSync(manifestPath)) {
  throw new Error(`Frozen candidate manifest is missing: ${manifestPath}`)
}
const requireManifest = Boolean(process.env.CODES_RETRY_TEST_MANIFEST || inferredManifest)
const artifacts = process.env.CODES_RETRY_TEST_ARTIFACTS
const now = () => Math.floor(Date.now() / 1000)
const threadId = '11111111-1111-4111-8111-111111111111'
const objective = '检查重试次数'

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

function createFixture() {
  const thread = {
    id: threadId, name: 'Fixture', preview: 'Fixture', cwd: '/fixture', createdAt: now(), updatedAt: now(),
    turns: [], status: { type: 'idle' },
  }
  const requests = []
  const rpcCalls = []
  const goalRetryLinks = []
  const deferredGoalRetryLinks = new Map()
  const confirmGoalRetryOnCompletion = new Set()
  const eventStreams = new Set()
  let goal = null
  let activeTurn
  let pendingAutomaticRetry
  let eventClock = Date.now()

  function rpc(method, params, contextId) {
    rpcCalls.push({ method, params, contextId })
    switch (method) {
      case 'config/read': return { config: { model: 'fixture', sandbox_mode: 'workspace-write', approval_policy: 'on-request' } }
      case 'configRequirements/read': return { requirements: null }
      case 'thread/list': return { data: [{ ...thread, turns: [] }], nextCursor: null }
      case 'thread/loaded/list': return { data: [threadId], nextCursor: null }
      // Keep every native failure in history. Only the app may project a
      // confirmed association out of the visible transcript.
      case 'thread/turn-page': return { thread, threadTurnStartIndex: 0, hasMoreOlder: false, codesGoalRetryLinks: goalRetryLinks }
      case 'thread/goal/get': return { goal }
      case 'thread/goal/set':
        requests.push(params)
        pendingAutomaticRetry = params.origin === 'automatic' && params.status === 'active'
          && thread.turns.at(-1)?.status === 'failed' ? thread.turns.at(-1).id : undefined
        goal = { threadId, createdAt: now(), tokensUsed: 0, timeUsedSeconds: 0, tokenBudget: null,
          ...goal, objective: params.objective ?? goal?.objective, status: params.status, updatedAt: now() }
        return { goal }
      case 'thread/revert': case 'turn/start': case 'turn/steer': case 'codes/queue/add': case 'codes/queue/steer':
        requests.push(method)
    }
    return { data: [], nextCursor: null }
  }

  const api = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 0,
    fetch(request, server) {
      const path = new URL(request.url).pathname
      if (path === '/codex-api/rpc' && server.upgrade(request, { data: {
        contextId: request.headers.get('x-codes-fixture-context'),
      } })) return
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
      if (path === '/codex-api/model-catalog') return Response.json({ data: [{ id: 'fixture' }], defaultModel: 'fixture' })
      if (path.startsWith('/codex-api/')) return Response.json({ data: [] })
      const file = resolve(dist, path === '/' ? 'index.html' : path.slice(1))
      return file.startsWith(dist + '/') ? new Response(Bun.file(file)) : new Response(null, { status: 404 })
    },
    websocket: { message(socket, data) {
      const { id, method, params } = JSON.parse(data)
      socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: rpc(method, params, socket.data.contextId) }))
    } },
  })

  function emit(method, params, atIso = new Date(eventClock++).toISOString()) {
    const event = { method, params: { threadId, ...params }, atIso }
    if (!eventStreams.size) throw new Error(`Fixture event stream is not ready for ${method}`)
    const bytes = Buffer.from('data: ' + JSON.stringify(event) + '\n\n')
    for (const stream of eventStreams) stream.controller.enqueue(bytes)
    return atIso
  }

  function setStatus(status) {
    thread.status = status
    emit('thread/status/changed', { status })
  }

  function setGoalStatus(status, turnId) {
    goal = { ...goal, status, updatedAt: now() }
    emit('thread/goal/updated', { goal, turnId })
  }

  function emitItem(method, turn, item) {
    const index = turn.items.findIndex(row => row.id === item.id)
    if (index < 0) turn.items.push({ ...item })
    else if (method === 'completed') turn.items[index] = { ...item }
    emit('item/' + method, { turnId: turn.id, item })
  }

  function startTurn(prompt) {
    // Explicit ordinary turns cannot consume an automatic wake.
    pendingAutomaticRetry = undefined
    const turn = { id: crypto.randomUUID(), startedAt: now(), items: [], status: 'inProgress', error: null }
    activeTurn = turn
    thread.turns.push(turn)
    if (goal) emit('thread/goal/updated', { goal, turnId: null })
    setStatus({ type: 'active', activeFlags: [] })
    emit('turn/started', { turn })
    if (prompt) emitItem('completed', turn, { id: crypto.randomUUID(), type: 'userMessage',
      content: [{ type: 'text', text: prompt, text_elements: [] }] })
    return turn
  }

  function confirmGoalRetry(turn) {
    const link = deferredGoalRetryLinks.get(turn.id)
    if (!link) throw new Error('No accepted automatic Goal wake for turn ' + turn.id)
    deferredGoalRetryLinks.delete(turn.id)
    confirmGoalRetryOnCompletion.delete(turn.id)
    goalRetryLinks.push(link)
    emit('codes/thread/goalRetryLink', link)
  }

  function startGoalRetryTurn({ deferLink = false } = {}) {
    const failedTurnId = pendingAutomaticRetry
    if (!failedTurnId) throw new Error('An automatic Goal wake must be acknowledged before its retry starts')
    const turn = startTurn()
    deferredGoalRetryLinks.set(turn.id, { failedTurnId, resumedTurnId: turn.id })
    // The real bridge verifies the completed successor's native provenance
    // before persisting an association; a bare start never confirms a retry.
    if (!deferLink) confirmGoalRetryOnCompletion.add(turn.id)
    return turn
  }

  function completeTurn(turn, error = null) {
    Object.assign(turn, { status: error ? 'failed' : 'completed', completedAt: now(), error })
    if (activeTurn?.id === turn.id) activeTurn = undefined
    if (goal) setGoalStatus(error ? 'blocked' : 'complete', turn.id)
    if (error) {
      setStatus({ type: 'systemError' })
      emit('error', { error, turnId: turn.id, willRetry: false })
    }
    emit('turn/completed', { turn })
    if (!error) setStatus({ type: 'idle' })
    if (confirmGoalRetryOnCompletion.has(turn.id)) confirmGoalRetry(turn)
  }

  function failGoalAttempt(message) {
    // Fail the currently accepted Goal attempt. Starting an extra turn here
    // would leave the correlated retry turn in progress and break its history
    // chain, which is exactly the behavior this browser regression guards.
    const turn = activeTurn ?? startTurn()
    completeTurn(turn, { message, codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } } })
  }

  function emitRetry(turn, progress, cause, atIso) {
    const error = { message: `Reconnecting ${progress}`, additionalDetails: cause }
    const emittedAt = emit('error', { error, turnId: turn.id, willRetry: true }, atIso)
    if (!atIso) (turn.codesRetryAttempts ??= []).push({ atIso: emittedAt, error })
    return emittedAt
  }

  function checkpoint(name) {
    thread.name = name
    emit('thread/name/updated', { threadName: name })
  }

  return { api, requests, emit, emitItem, emitRetry, startTurn, startGoalRetryTurn, confirmGoalRetry,
    completeTurn, failGoalAttempt, checkpoint,
    failedTurnIds: () => thread.turns.filter(turn => turn.status === 'failed').map(turn => turn.id),
    retryLinkCount: () => goalRetryLinks.length,
    historyReadCount: contextId => rpcCalls.filter(call => (!contextId || call.contextId === contextId)
      && ['thread/turn-page', 'thread/read', 'thread/turns/list', 'thread/items/list', 'thread/items/read'].includes(call.method)).length,
    streamReady: (contextId = 'primary') => [...eventStreams].some(stream => stream.contextId === contextId),
  }
}

async function enableRetry(page) {
  await page.locator('.sidebar-settings-button').click()
  const toggle = page.locator('#goal-auto-retry-switch')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  const limit = page.locator('select[aria-describedby=goal-auto-retry-limit-help]')
  await expect(limit).toHaveValue('3')
  await limit.selectOption('2')
  await page.locator('.settings-workspace-back').click()
  const composer = page.locator('textarea.thread-composer-input')
  await composer.fill('/goal ' + objective)
  await composer.press('Enter')
}

function goalRequests(wakes) {
  const wake = { threadId, origin: 'automatic', status: 'active' }
  return [{ threadId, origin: 'user', objective, status: 'active', tokenBudget: null }, ...Array(wakes).fill(wake)]
}

function screen(page) {
  const root = page.locator('.content-thread > .conversation-root')
  const status = page.locator('.thread-row[data-active=true] .thread-status-indicator:visible').first()
  return {
    root, status, title: page.locator('.thread-row[data-active=true]:visible .thread-row-title').first(),
    pending: root.locator('[data-goal-auto-retry-status]'), retries: root.locator('article[data-will-retry=true]'),
    failures: root.locator('article.system-error'), prompt: root.locator('.message-stack[data-role=user]').filter({ hasText: objective }),
  }
}

const historyPartials = ['first', 'second', 'third'].map(attempt => ({
  commentary: `Preserved commentary from ${attempt} Goal attempt.`,
  command: `bun run fixture-goal-${attempt}`,
  output: `Preserved command output from ${attempt} Goal attempt.`,
}))

function addAttemptHistory(fixture, turn, attempt) {
  const { commentary, command, output } = historyPartials[attempt]
  fixture.emitItem('completed', turn, { id: `goal-commentary-${attempt}`, type: 'agentMessage', phase: 'commentary', text: commentary })
  fixture.emitItem('completed', turn, { id: `goal-command-${attempt}`, type: 'commandExecution',
    command, cwd: '/fixture', status: 'completed', aggregatedOutput: output, exitCode: 0 })
}

async function expectAttemptHistory(page) {
  const { root } = screen(page)
  // Native Desktop-style process groups may be collapsed after loading. Open
  // the real disclosures so commentary and command output are checked visibly.
  for (const selector of ['[data-turn-disclosure-button]', '.activity-group-toggle', '.command-execution-row']) {
    const toggles = root.locator(selector + ':visible')
    for (const toggle of await toggles.all()) {
      if (await toggle.getAttribute('aria-expanded') !== 'false') continue
      await toggle.click()
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    }
  }
  for (const { commentary, command, output } of historyPartials) {
    await expect(root.getByText(commentary, { exact: true })).toBeVisible()
    await expect(root.locator('.command-text').filter({ hasText: command })).toHaveText(command)
    await expect(root.locator('.thread-tool-output-text').filter({ hasText: output })).toHaveText(output)
  }
}

async function goalRetriesExhausted(page, fixture, capture, openFreshPage) {
  await enableRetry(page)
  const { pending, failures, status, prompt } = screen(page)
  const messages = ['first', 'second', 'third'].map(id => 'HTTP 429 Too Many Requests, request id ' + id)
  let attempt = fixture.startTurn()
  for (const [index, message] of messages.entries()) {
    await expect(page.locator('.thread-goal-status')).toHaveText('进行中的目标')
    addAttemptHistory(fixture, attempt, index)
    fixture.failGoalAttempt(message)
    if (index === messages.length - 1) break
    await expect(pending).toContainText((index + 1) + '/2')
    await expect(page.locator('.thread-goal-status')).toHaveText('等待重试')
    await expect(status.locator('.thread-spinner')).toBeVisible()
    await expect(failures).toHaveCount(0)
    await expect.poll(() => fixture.requests).toEqual(goalRequests(index + 1))
    // The live Goal wake is acknowledged before Codex starts the next turn.
    // Keep that ordering explicit; an unrelated turn start cancels the retry.
    attempt = fixture.startGoalRetryTurn()
    await expect(page.locator('.thread-goal-status')).toHaveText('进行中的目标')
  }
  for (const phase of ['live', 'reload']) {
    if (phase === 'reload') await page.reload()
    await expect(failures.locator('.turn-error-summary')).toHaveText(['请求过于频繁，请稍后重试。'])
    await expect(prompt).toHaveCount(1)
    await expect(status).toHaveAttribute('data-state', 'error')
    await expect(pending).toHaveCount(0)
    const details = failures.locator('.turn-error-details-toggle')
    await expect(details).toHaveAttribute('aria-expanded', 'false')
    await details.click()
    await expect(failures.locator('.turn-error-details-content li')).toHaveText(messages)
    await capture(phase)
  }
  expect(fixture.failedTurnIds()).toHaveLength(3)
  expect(fixture.retryLinkCount()).toBe(2)
  const requestsBeforeFreshRead = structuredClone(fixture.requests)
  const fresh = await openFreshPage('exhausted-fresh-browser')
  const freshScreen = screen(fresh)
  await expect(freshScreen.failures.locator('.turn-error-summary')).toHaveText(['请求过于频繁，请稍后重试。'])
  await expect(freshScreen.status).toHaveAttribute('data-state', 'error')
  await expect(freshScreen.pending).toHaveCount(0)
  const details = freshScreen.failures.locator('.turn-error-details-toggle')
  await expect(details).toHaveAttribute('aria-expanded', 'false')
  await details.click()
  await expect(freshScreen.failures.locator('.turn-error-details-content li')).toHaveText(messages)
  await expectAttemptHistory(fresh)
  expect(fixture.requests, 'reading durable associations in an empty browser must not activate a Goal').toEqual(requestsBeforeFreshRead)
  await capture('fresh-browser', fresh)
  await freshScreen.failures.locator('.turn-error-details-content').scrollIntoViewIfNeeded()
  await capture('fresh-browser-diagnostics', fresh)
  expect(fixture.requests).toEqual(goalRequests(2))
}

async function goalRetryRecovered(page, fixture, capture, openFreshPage) {
  const { root, pending, retries, failures, status, prompt, title } = screen(page)
  const previousFailure = 'Earlier turn ended because the input was invalid.'
  fixture.completeTurn(fixture.startTurn('Run an independent turn first.'), { message: previousFailure, codexErrorInfo: 'other' })
  await expect(failures.locator('.turn-error-summary')).toHaveText([previousFailure])
  await enableRetry(page)
  await expect(page.locator('.thread-goal-status')).toHaveText('进行中的目标')
  const recoveredDiagnostic = 'HTTP 429 Too Many Requests, request id goal-recovered'
  fixture.failGoalAttempt(recoveredDiagnostic)
  await expect(pending).toContainText('1/2')
  await expect(status.locator('.thread-spinner')).toBeVisible()
  await expect(page.locator('.thread-goal-status')).toHaveText('等待重试')
  await expect(failures.locator('.turn-error-summary')).toHaveText([previousFailure])
  await expect.poll(() => fixture.requests).toEqual(goalRequests(1))
  await expect(page.locator('.thread-goal-status')).toHaveText('等待重试')
  // The recovery RPC has been accepted, but the replacement turn has not
  // started yet. The transient failure must not flash in this interval.
  await expect(failures.locator('.turn-error-summary')).toHaveText([previousFailure])
  await expect(pending).toContainText('1/2')
  await expect(page.locator('.thread-goal-status')).toHaveText('等待重试')
  await capture('goal-ack-before-turn-start')

  // This browser has no local automatic-wake state. Before confirmation it
  // must retain the terminal failure; a bare next turn is not retry evidence.
  const observer = await openFreshPage('recovered-live-observer')
  const observed = screen(observer)
  await expect(observed.failures).toHaveCount(2)
  const retry = fixture.startGoalRetryTurn({ deferLink: true })
  const answer = 'The goal passed on its automatic retry.'
  fixture.emitItem('completed', retry, { id: 'goal-recovered-answer', type: 'agentMessage', phase: 'final_answer', text: answer })
  fixture.completeTurn(retry)
  fixture.checkpoint('Goal recovery delivered')
  await expect(title).toHaveText('Goal recovery delivered')
  await expect(observed.title).toHaveText('Goal recovery delivered')
  await expect(observed.failures).toHaveCount(2)
  // An idle completion may already have queued its one reconciliation page.
  // Let that settle before measuring whether the display-only link itself
  // causes any history traffic.
  await observer.waitForTimeout(650)
  const readsBeforeLink = fixture.historyReadCount('recovered-live-observer')
  expect(readsBeforeLink).toBeGreaterThan(0)
  fixture.confirmGoalRetry(retry)
  fixture.checkpoint('Durable Goal retry link delivered')
  await expect(observed.title).toHaveText('Durable Goal retry link delivered')
  await expect(observed.failures.locator('.turn-error-summary')).toHaveText([previousFailure])
  await expect(observed.root.getByText(answer, { exact: true })).toBeVisible()
  await observer.waitForTimeout(300)
  expect(fixture.historyReadCount('recovered-live-observer'),
    'compact retry-link SSE must update already-open browsers without reading history').toBe(readsBeforeLink)
  await capture('observer-link-sse', observer)
  for (const phase of ['live', 'reload']) {
    if (phase === 'reload') await page.reload()
    await expect(root.getByText(answer, { exact: true })).toBeVisible()
    await expect(prompt).toHaveCount(1)
    await expect(failures.locator('.turn-error-summary')).toHaveText([previousFailure])
    await expect(retries).toHaveCount(0)
    await expect(root).not.toContainText(recoveredDiagnostic)
    await expect(status).toHaveAttribute('data-state', 'ready')
    await capture(phase)
  }

  const laterFailure = 'Independent later turn failed permanently.'
  fixture.completeTurn(fixture.startTurn('Run another independent turn.'), { message: laterFailure, codexErrorInfo: 'other' })
  await expect(failures.locator('.turn-error-summary')).toHaveText([previousFailure, laterFailure])
  await expect(root.getByText(answer, { exact: true })).toBeVisible()
  await expect(retries).toHaveCount(0)
  await capture('independent-terminal')
  expect(fixture.failedTurnIds()).toHaveLength(3)
  expect(fixture.retryLinkCount()).toBe(1)
  const requestsBeforeFreshRead = structuredClone(fixture.requests)
  const fresh = await openFreshPage('recovered-fresh-browser')
  const freshScreen = screen(fresh)
  await expect(freshScreen.root.getByText(answer, { exact: true })).toBeVisible()
  await expect(freshScreen.failures.locator('.turn-error-summary')).toHaveText([previousFailure, laterFailure])
  await expect(freshScreen.root).not.toContainText(recoveredDiagnostic)
  await expect(freshScreen.retries).toHaveCount(0)
  await expect(freshScreen.pending).toHaveCount(0)
  await expect(freshScreen.status).toHaveAttribute('data-state', 'error')
  expect(fixture.requests, 'fresh-browser hydration must not submit or retry work').toEqual(requestsBeforeFreshRead)
  await capture('fresh-browser', fresh)
  expect(fixture.requests).toEqual(goalRequests(1))
}

async function providerRetryLifecycle(page, fixture, capture) {
  const { root, retries, failures, status, title } = screen(page)
  const turn = fixture.startTurn('Verify one native Codex retry.')
  const command = { id: 'already-running-command', type: 'commandExecution', command: 'bun run fixture', cwd: '/fixture', status: 'inProgress' }
  fixture.emitItem('started', turn, command)
  const commandRow = root.locator('.command-execution-row')
  await expect(commandRow).toBeVisible()
  const firstCause = 'provider diagnostic for retry 1'
  const firstAt = fixture.emitRetry(turn, '1/5', firstCause)
  await expect(retries).toHaveCount(1)
  await expect(retries).toContainText('1/5')
  await expect(failures).toHaveCount(0)

  const commentary = { id: 'provider-commentary', type: 'agentMessage', text: '', phase: 'commentary' }
  fixture.emitItem('started', turn, commentary)
  fixture.emit('item/commandExecution/outputDelta', { turnId: turn.id, itemId: command.id, delta: 'background command output' })
  await commandRow.click()
  await expect(root.locator('.thread-tool-output-text')).toHaveText('background command output')
  await expect(retries).toContainText('1/5')
  await capture('retrying')

  commentary.text = 'Output resumed after the first reconnect.'
  fixture.emit('item/agentMessage/delta', { turnId: turn.id, itemId: commentary.id, phase: commentary.phase, delta: commentary.text })
  await expect(root).toContainText(commentary.text)
  await expect(retries).toHaveCount(0)
  await expect(failures).toHaveCount(0)

  // Wait for an unrelated name notification received after the replay. A
  // negative assertion alone could run before the error frame was processed.
  fixture.emitRetry(turn, '1/5', firstCause, firstAt)
  fixture.checkpoint('Earlier retry replay delivered')
  await expect(title).toHaveText('Earlier retry replay delivered')
  await expect(retries, 'replaying a superseded notification must not restart a cleared retry indicator').toHaveCount(0)

  const secondCause = 'provider diagnostic for retry 2'
  fixture.emitRetry(turn, '2/5', secondCause)
  await expect(retries).toContainText('2/5')
  fixture.emitItem('completed', turn, commentary)
  fixture.emitItem('completed', turn, { ...command, status: 'completed', aggregatedOutput: 'background command output', exitCode: 0 })
  const answer = 'The native Codex retry recovered.'
  fixture.emitItem('completed', turn, { id: 'provider-answer', type: 'agentMessage', text: answer, phase: 'final_answer' })
  fixture.completeTurn(turn)
  await expect(root.getByText(answer, { exact: true })).toBeVisible()
  await expect(retries).toHaveCount(0)
  await expect(failures).toHaveCount(0)
  await capture('recovered')

  await page.reload()
  await expect(root.getByText(answer, { exact: true })).toBeVisible()
  await expect(retries).toHaveCount(0)
  await expect(failures).toHaveCount(0)
  await capture('recovered-reload')

  const failed = fixture.startTurn('Verify a separate terminal failure.')
  const partial = 'Partial output before the terminal failure.'
  fixture.emitItem('completed', failed, { id: 'partial-failed-reply', type: 'agentMessage', phase: 'commentary', text: partial })
  fixture.emitRetry(failed, '1/5', 'provider diagnostic before fatal')
  await expect(retries).toContainText('1/5')
  const fatal = 'Invalid request ended this turn.'
  fixture.completeTurn(failed, { message: fatal, codexErrorInfo: 'other' })
  for (const phase of ['terminal', 'reload']) {
    if (phase === 'reload') await page.reload()
    await expect(failures.locator('.turn-error-summary')).toHaveText([fatal])
    await expect(status).toHaveAttribute('data-state', 'error')
    await expect(root).toContainText(partial)
    await expect(root.getByText(answer, { exact: true })).toBeVisible()
    await expect(retries).toHaveCount(0)
    await expect(root).not.toContainText(firstCause)
    await expect(root).not.toContainText(secondCause)
    await capture(phase)
  }
  expect(fixture.requests).toEqual([])
}

let browser
const report = []
let candidateIdentityAfter
let candidateIdentityError
if (artifacts) mkdirSync(artifacts, { recursive: true })
try {
  browser = await chromium.launch({ executablePath: existsSync(chromium.executablePath()) ? undefined : Bun.which('chromium') })
  for (const [name, exercise] of Object.entries({ goalRetriesExhausted, goalRetryRecovered, providerRetryLifecycle })) {
    const fixture = createFixture()
    const { api } = fixture
    const result = { name, passed: false, screenshots: [] }
    report.push(result)
    const contexts = new Set()
    const pages = new Set()
    const errors = []
    const openPage = async label => {
      // Deliberately create a brand-new BrowserContext without storageState.
      // This catches false successes that only work because sessionStorage or
      // an in-memory singleton from the original window hid the failure.
      const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block',
        extraHTTPHeaders: { 'X-CodeS-Fixture-Context': label } })
      contexts.add(context)
      await context.addInitScript(() => {
        Object.defineProperty(window, '__codesRetryInitialStorage', { value: {
          local: Object.keys(window.localStorage), session: Object.keys(window.sessionStorage),
        } })
      })
      const page = await context.newPage()
      pages.add(page)
      page.setDefaultTimeout(8000)
      page.on('pageerror', error => errors.push(`${label}: ${error.message}`))
      await page.route('**/*', route => {
        if (route.request().url().startsWith(api.url.href)) return route.continue()
        errors.push(`${label}: Unexpected external request: ` + new URL(route.request().url()).origin)
        return route.abort()
      })
      await page.routeWebSocket(/.*/, socket => {
        if (socket.url() === 'ws://' + api.url.host + '/codex-api/rpc') return void socket.connectToServer()
        errors.push(`${label}: Unexpected WebSocket: ` + new URL(socket.url()).origin)
        return socket.close()
      })
      await page.goto(api.url.href + '#/thread/' + threadId)
      expect(await page.evaluate(() => window.__codesRetryInitialStorage),
        label + ': app initialization must start without local or session storage').toEqual({ local: [], session: [] })
      await page.locator('textarea.thread-composer-input').waitFor()
      await expect.poll(() => fixture.streamReady(label)).toBe(true)
      return page
    }
    let page
    const capture = async (phase, target = page) => {
      if (!artifacts) return
      const file = resolve(artifacts, `${name}-${phase}.png`)
      await target.screenshot({ path: file, timeout: 5000 })
      result.screenshots.push(file)
    }
    const openFreshPage = async label => openPage(label)
    try {
      page = await openPage('primary')
      await exercise(page, fixture, capture, openFreshPage)
      expect(errors).toEqual([])
      result.passed = true
      console.log(`${name}: pass`)
    } catch (error) {
      result.error = String(error)
      await capture('failure').catch(() => {})
      console.error(`${name}: failed`, error)
      process.exitCode = 1
    } finally {
      for (const child of pages) await child.close().catch(() => {})
      for (const context of contexts) await context.close().catch(() => {})
      api.stop(true)
    }
  }
} finally {
  await browser?.close()
  try {
    candidateIdentityAfter = await inspectCandidate()
    if (JSON.stringify(candidateIdentityAfter) !== JSON.stringify(candidateIdentityBefore)) {
      throw new Error('Candidate or ready manifest changed during the browser run')
    }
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
  }
  if (artifacts) writeFileSync(resolve(artifacts, 'report.json'), JSON.stringify(payload, null, 2) + '\n')
}
