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
  let goalRetryActivity = null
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
      case 'thread/turn-page': return { thread, threadTurnStartIndex: 0, hasMoreOlder: false,
        codesGoalRetryLinks: goalRetryLinks, codesGoalRetryActivity: goalRetryActivity }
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

  function setGoalRetryActivity(link, active) {
    if (active) goalRetryActivity = { ...link }
    else if (goalRetryActivity?.failedTurnId === link.failedTurnId
      && goalRetryActivity.resumedTurnId === link.resumedTurnId) goalRetryActivity = null
    emit('codes/thread/goalRetryActivity', { ...link, active })
  }

  function emitCommandOutput(turn, command, delta) {
    const item = turn.items.find(row => row.id === command.id)
    if (!item) throw new Error('Cannot emit output for an unknown command: ' + command.id)
    item.aggregatedOutput = (item.aggregatedOutput ?? '') + delta
    emit('item/commandExecution/outputDelta', { turnId: turn.id, itemId: command.id, delta })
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

  function completeTurn(turn, error = null, { terminalErrorSent = false } = {}) {
    Object.assign(turn, { status: error ? 'failed' : 'completed', completedAt: now(), error })
    if (activeTurn?.id === turn.id) activeTurn = undefined
    if (goal) setGoalStatus(error ? 'blocked' : 'complete', turn.id)
    if (error) {
      setStatus({ type: 'systemError' })
      if (!terminalErrorSent) emit('error', { error, turnId: turn.id, willRetry: false })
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

  function emitTransientError(turn, error, atIso) {
    const emittedAt = emit('error', { error, turnId: turn.id, willRetry: true }, atIso)
    if (!atIso) (turn.codesRetryAttempts ??= []).push({ atIso: emittedAt, error })
    return emittedAt
  }

  function emitRetry(turn, progress, cause, atIso) {
    return emitTransientError(turn, { message: `Reconnecting ${progress}`, additionalDetails: cause }, atIso)
  }

  function checkpoint(name) {
    thread.name = name
    emit('thread/name/updated', { threadName: name })
  }

  function disconnectPrimary() {
    const [stream] = [...eventStreams].filter(stream => stream.contextId === 'primary')
    expect(stream).toBeDefined()
    eventStreams.delete(stream)
    stream.controller.close()
  }

  return { api, requests, emit, emitItem, emitRetry, emitTransientError, startTurn, startGoalRetryTurn, confirmGoalRetry,
    setGoalRetryActivity, emitCommandOutput, completeTurn, failGoalAttempt, checkpoint, disconnectPrimary,
    turnPageCount: () => rpcCalls.filter(call => call.method === 'thread/turn-page').length,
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

async function expectAttemptHistory(page, partials = historyPartials) {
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
  for (const { commentary, command, output } of partials) {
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

async function retryActivityBarrier(fixture, label, ...pages) {
  fixture.checkpoint(label)
  for (const page of pages) {
    await expect(screen(page).title).toHaveText(label)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
}

async function expectRunningRetryWork(page, partial) {
  const { root, pending } = screen(page)
  await expect(root.getByText(partial.commentary, { exact: true })).toBeVisible()
  const command = root.locator('.command-execution-row').filter({ hasText: partial.command })
  await expect(command).toBeVisible()
  if (await command.getAttribute('aria-expanded') === 'false') await command.click()
  await expect(root.locator('.thread-tool-output-text').filter({ hasText: partial.output })).toHaveText(partial.output)
  await expect(page.locator('.thread-composer-stop')).toBeVisible()
  await expect(page.locator('.thread-composer-stop')).toBeEnabled()
  await expect(pending, 'real retry work must use normal working controls, not the waiting overlay').toHaveCount(0)
}

async function watchRetryErrorFlashes(page, summary) {
  await page.evaluate(summaryText => {
    const root = document.querySelector('.content-thread > .conversation-root')
    if (!root) throw new Error('No active transcript for retry error flash probe')
    const flashes = []
    const sample = () => {
      const errors = [...root.querySelectorAll('article.system-error .turn-error-summary')].map(node => node.textContent)
      if (errors.includes(summaryText)) flashes.push(errors)
    }
    const observer = new MutationObserver(sample)
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    sample()
    window.__codesRetryErrorFlashProbe = { observer, flashes }
  }, summary)
  return async () => {
    const flashes = await page.evaluate(() => {
      const probe = window.__codesRetryErrorFlashProbe
      probe.observer.disconnect()
      delete window.__codesRetryErrorFlashProbe
      return probe.flashes
    })
    expect(flashes, 'source error must never reappear during completion and durable handoff').toEqual([])
  }
}

async function goalRetryLiveActivity(page, fixture, capture, openFreshPage) {
  const primary = screen(page)
  const earlierFailure = 'Earlier independent error must stay visible during an active Goal retry.'
  const rateLimitSummary = '请求过于频繁，请稍后重试。'
  const earlier = fixture.startTurn('An earlier independent invalid request.')
  const earlierRetryAt = fixture.emitRetry(earlier, '1/5')
  await expect(primary.retries).toContainText('1/5')
  fixture.completeTurn(earlier, {
    message: earlierFailure, codexErrorInfo: 'other',
  })
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([earlierFailure])
  await enableRetry(page)
  await expect(page.locator('.thread-goal-status')).toHaveText('进行中的目标')
  await expect.poll(() => fixture.requests).toEqual(goalRequests(0))

  const sourceHistory = { commentary: 'Partial source A output must survive recovery.',
    command: 'bun run fixture-source-before-retry', output: 'Original source A tool output.' }
  const source = fixture.startTurn()
  fixture.emitItem('completed', source, { id: 'live-source-commentary', type: 'agentMessage',
    phase: 'commentary', text: sourceHistory.commentary })
  fixture.emitItem('completed', source, { id: 'live-source-command', type: 'commandExecution',
    command: sourceHistory.command, cwd: '/fixture', status: 'completed', aggregatedOutput: sourceHistory.output, exitCode: 0 })
  fixture.failGoalAttempt('HTTP 429 Too Many Requests, request id active-retry-source')
  await expect(primary.pending).toContainText('1/2')
  await expect.poll(() => fixture.requests).toEqual(goalRequests(1))
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([earlierFailure])
  await capture('acknowledged-before-start')

  const retry = fixture.startGoalRetryTurn({ deferLink: true })
  const link = { failedTurnId: source.id, resumedTurnId: retry.id }
  await retryActivityBarrier(fixture, 'Bare B start is not retry provenance', page)
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([earlierFailure, rateLimitSummary])
  await expect(primary.pending).toHaveCount(0)
  await expect(page.locator('.thread-composer-stop')).toBeEnabled()
  await capture('unproven-start-keeps-source-error')

  const live = { commentary: 'Retry B is working before durable confirmation.',
    command: 'bun run fixture-delayed-retry', output: 'Live B command output before confirmation.' }
  fixture.emitItem('completed', retry, { id: 'live-retry-commentary', type: 'agentMessage', phase: 'commentary', text: live.commentary })
  const command = { id: 'live-retry-command', type: 'commandExecution', command: live.command, cwd: '/fixture', status: 'inProgress' }
  fixture.emitItem('started', retry, command)
  fixture.emitCommandOutput(retry, command, live.output)
  await expectRunningRetryWork(page, live)
  await retryActivityBarrier(fixture, 'Public B work also is not retry provenance', page)
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([earlierFailure, rateLimitSummary])

  const readsBeforeActivity = fixture.historyReadCount('primary')
  fixture.setGoalRetryActivity(link, true)
  await retryActivityBarrier(fixture, 'Exact verified B activity delivered', page)
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([earlierFailure])
  await expect(primary.status).toHaveAttribute('data-state', 'working')
  await expectRunningRetryWork(page, live)
  await page.waitForTimeout(350)
  expect(fixture.historyReadCount('primary'), 'compact activity SSE must not request transcript history').toBe(readsBeforeActivity)
  expect(fixture.retryLinkCount(), 'temporary activity must not become a durable association').toBe(0)
  await capture('verified-active-retry')

  const observer = await openFreshPage('active-retry-observer')
  const observed = screen(observer)
  await expect(observed.failures.locator('.turn-error-summary')).toHaveText([earlierFailure])
  await expect(observed.status).toHaveAttribute('data-state', 'working')
  await expectRunningRetryWork(observer, live)
  expect(fixture.requests, 'a new observer may import activity but must not activate a Goal').toEqual(goalRequests(1))
  await capture('fresh-observer-active-retry', observer)
  const finishPrimaryFlashProbe = await watchRetryErrorFlashes(page, rateLimitSummary)
  const finishObserverFlashProbe = await watchRetryErrorFlashes(observer, rateLimitSummary)

  // Replaying X's old reconnect must not revoke the verified A → B activity,
  // even in the observer which never saw the original notification.
  fixture.emitRetry(earlier, '1/5', undefined, earlierRetryAt)
  await retryActivityBarrier(fixture, 'Earlier reconnect during verified retry', page, observer)
  for (const view of [primary, observed]) {
    await expect(view.failures.locator('.turn-error-summary')).toHaveText([earlierFailure])
    await expect(view.retries).toHaveCount(0)
    await expect(view.status).toHaveAttribute('data-state', 'working')
  }

  const answer = 'Retry B completed while final provenance persistence was still pending.'
  fixture.emitItem('completed', retry, { ...command, status: 'completed', aggregatedOutput: live.output, exitCode: 0 })
  fixture.emitItem('completed', retry, { id: 'live-retry-answer', type: 'agentMessage', phase: 'final_answer', text: answer })
  fixture.completeTurn(retry)
  await retryActivityBarrier(fixture, 'B complete with final link withheld', page, observer)
  for (const target of [page, observer]) {
    await expect(screen(target).failures.locator('.turn-error-summary')).toHaveText([earlierFailure])
    await expect(screen(target).root.getByText(answer, { exact: true })).toBeVisible()
    await expect(target.locator('.thread-composer-stop')).toHaveCount(0)
  }
  // Allow the ordinary idle reconciliation page before measuring the compact
  // final handoff; that page also carries the still-active exact pair.
  await page.waitForTimeout(650)
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([earlierFailure])
  await expect(observed.failures.locator('.turn-error-summary')).toHaveText([earlierFailure])
  expect(fixture.retryLinkCount()).toBe(0)
  await capture('completed-before-final-link')

  const readsBeforeLink = { primary: fixture.historyReadCount('primary'), observer: fixture.historyReadCount('active-retry-observer') }
  fixture.confirmGoalRetry(retry)
  fixture.setGoalRetryActivity(link, false)
  await retryActivityBarrier(fixture, 'Durable link precedes temporary activity clear', page, observer)
  await page.waitForTimeout(350)
  for (const target of [page, observer]) {
    await expect(screen(target).failures.locator('.turn-error-summary')).toHaveText([earlierFailure])
    await expect(screen(target).root.getByText(answer, { exact: true })).toBeVisible()
  }
  expect(fixture.historyReadCount('primary')).toBe(readsBeforeLink.primary)
  expect(fixture.historyReadCount('active-retry-observer')).toBe(readsBeforeLink.observer)
  await finishPrimaryFlashProbe()
  await finishObserverFlashProbe()
  await capture('confirmed-without-error-flash')
  await page.reload()
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([earlierFailure])
  await expect(primary.root.getByText(answer, { exact: true })).toBeVisible()
  await expectAttemptHistory(page, [sourceHistory, live])
  await capture('reloaded-raw-work-preserved')
  expect(fixture.failedTurnIds()).toHaveLength(2)
  expect(fixture.retryLinkCount()).toBe(1)
  expect(fixture.requests).toEqual(goalRequests(1))
}

async function goalRetryActivityCleared(page, fixture, capture, openFreshPage) {
  const primary = screen(page)
  const rateLimitSummary = '请求过于频繁，请稍后重试。'
  await enableRetry(page)
  await expect(page.locator('.thread-goal-status')).toHaveText('进行中的目标')
  await expect.poll(() => fixture.requests).toEqual(goalRequests(0))
  const source = fixture.startTurn()
  fixture.failGoalAttempt('HTTP 429 Too Many Requests, request id revoke-source-A')
  await expect(primary.pending).toContainText('1/2')
  await expect.poll(() => fixture.requests).toEqual(goalRequests(1))
  const retry = fixture.startGoalRetryTurn({ deferLink: true })
  const first = { failedTurnId: source.id, resumedTurnId: retry.id }
  fixture.setGoalRetryActivity(first, true)
  await retryActivityBarrier(fixture, 'A covered only by exact temporary B activity', page)
  await expect(primary.failures).toHaveCount(0)
  await expect(page.locator('.thread-composer-stop')).toBeEnabled()
  const readsBeforeClear = fixture.historyReadCount('primary')
  fixture.setGoalRetryActivity(first, false)
  await retryActivityBarrier(fixture, 'Revoked activity restores A without a final link', page)
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([rateLimitSummary])
  await page.waitForTimeout(350)
  expect(fixture.historyReadCount('primary')).toBe(readsBeforeClear)
  await capture('revoked-activity-restores-error')

  fixture.failGoalAttempt('HTTP 429 Too Many Requests, request id revoke-source-B')
  await expect(primary.pending).toContainText('2/2')
  await expect.poll(() => fixture.requests).toEqual(goalRequests(2))
  const secondRetry = fixture.startGoalRetryTurn({ deferLink: true })
  const second = { failedTurnId: retry.id, resumedTurnId: secondRetry.id }
  fixture.setGoalRetryActivity(second, true)
  await retryActivityBarrier(fixture, 'Only B is covered by exact C activity', page)
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([rateLimitSummary])
  const sourceFailure = primary.failures.filter({ has: page.locator('.turn-error-details-toggle') })
  const sourceDetails = sourceFailure.locator('.turn-error-details-toggle')
  await sourceDetails.click()
  await expect(sourceFailure.locator('.turn-error-details-content')).toContainText('request id revoke-source-A')
  await expect(sourceFailure.locator('.turn-error-details-content')).not.toContainText('request id revoke-source-B')
  fixture.setGoalRetryActivity(first, false)
  await retryActivityBarrier(fixture, 'Stale A B clear must not revoke newer B C activity', page)
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([rateLimitSummary])
  await expect(sourceFailure.locator('.turn-error-details-content')).toContainText('request id revoke-source-A')
  await expect(sourceFailure.locator('.turn-error-details-content')).not.toContainText('request id revoke-source-B')
  await expect(page.locator('.thread-composer-stop')).toBeEnabled()
  await capture('stale-clear-preserves-newer-activity')

  const answer = 'C completed but its retry association was deliberately rejected.'
  fixture.emitItem('completed', secondRetry, { id: 'cleared-retry-answer', type: 'agentMessage', phase: 'final_answer', text: answer })
  fixture.completeTurn(secondRetry)
  await retryActivityBarrier(fixture, 'C complete while temporary proof awaits final decision', page)
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([rateLimitSummary])
  fixture.setGoalRetryActivity(second, false)
  await retryActivityBarrier(fixture, 'Rejected final provenance restores both source failures', page)
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([rateLimitSummary, rateLimitSummary])
  await expect(primary.root.getByText(answer, { exact: true })).toBeVisible()
  await capture('unconfirmed-completion-restores-errors')

  const independentPrompt = 'Run an unrelated manual request after retry cancellation.'
  const independent = fixture.startTurn(independentPrompt)
  await retryActivityBarrier(fixture, 'Unrelated manual turn must not cover A or B', page)
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([rateLimitSummary, rateLimitSummary])
  await expect(primary.root.getByText(independentPrompt, { exact: true })).toBeVisible()
  const independentError = 'Independent manual turn failed permanently.'
  fixture.completeTurn(independent, { message: independentError, codexErrorInfo: 'other' })
  await expect(primary.failures.locator('.turn-error-summary')).toHaveText([rateLimitSummary, rateLimitSummary, independentError])
  const fresh = await openFreshPage('cleared-activity-observer')
  await expect(screen(fresh).failures.locator('.turn-error-summary')).toHaveText([rateLimitSummary, rateLimitSummary, independentError])
  await expect(screen(fresh).root.getByText(answer, { exact: true })).toBeVisible()
  await expect(screen(fresh).root.getByText(independentPrompt, { exact: true })).toBeVisible()
  await capture('independent-failure-retained', fresh)
  expect(fixture.retryLinkCount()).toBe(0)
  expect(fixture.failedTurnIds()).toHaveLength(3)
  expect(fixture.requests).toEqual(goalRequests(2))
}

async function providerRetryLifecycle(page, fixture, capture) {
  const { root, retries, failures, status, title } = screen(page)
  async function checkExport(...expected) {
    // Right-click the list padding: a message has its own contextual actions.
    await root.locator('.conversation-list').click({ button: 'right', position: { x: 16, y: 60 } })
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('[role="menuitem"][data-action="export-conversation"]').click(),
    ])
    const markdown = await readText(await download.createReadStream())
    expect(markdown).not.toMatch(/provider diagnostic|Reconnecting \d+\/5/)
    let remainder = markdown
    for (const text of expected) {
      expect(remainder).toContain(text)
      remainder = remainder.slice(remainder.indexOf(text) + text.length)
    }
  }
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
  await expect(status).toHaveAttribute('data-state', 'working')

  const supersedingCause = 'provider diagnostic replacing retry 1'
  const supersedingAt = fixture.emitRetry(turn, '2/5', supersedingCause)
  await expect(retries).toHaveCount(1)
  await expect(retries).toContainText('2/5')
  await expect(retries.locator('.stream-error-heading')).toHaveAttribute('aria-label', /2\/5$/)

  const commentary = { id: 'provider-commentary', type: 'agentMessage', text: '', phase: 'commentary' }
  fixture.emitItem('started', turn, commentary)
  fixture.emit('item/commandExecution/outputDelta', { turnId: turn.id, itemId: command.id, delta: 'background command output' })
  await commandRow.click()
  await expect(root.locator('.thread-tool-output-text')).toHaveText('background command output')
  await expect(retries).toContainText('2/5')
  await capture('retrying')

  commentary.text = 'Output resumed after the first reconnect.'
  fixture.emit('item/agentMessage/delta', { turnId: turn.id, itemId: commentary.id, phase: commentary.phase, delta: commentary.text })
  await expect(root).toContainText(commentary.text)
  await expect(retries).toHaveCount(0)
  await expect(failures).toHaveCount(0)

  // Wait for an unrelated name notification received after the replay. A
  // negative assertion alone could run before the error frame was processed.
  fixture.emitRetry(turn, '1/5', firstCause, firstAt)
  fixture.emitRetry(turn, '2/5', supersedingCause, supersedingAt)
  fixture.checkpoint('Earlier retry replay delivered')
  await expect(title).toHaveText('Earlier retry replay delivered')
  await expect(retries, 'replaying a superseded notification must not restart a cleared retry indicator').toHaveCount(0)

  const secondCause = 'provider diagnostic for retry 2'
  fixture.emitRetry(turn, '3/5', secondCause)
  await expect(retries).toContainText('3/5')
  // A repeated empty header announces a possible replay. Separate the chunks
  // with barriers so the client can't coalesce them into one fresh delta.
  fixture.emitItem('started', turn, { ...commentary, text: '' })
  const sendDelta = delta => fixture.emit('item/agentMessage/delta', {
    turnId: turn.id, itemId: commentary.id, phase: commentary.phase, delta,
  })
  for (const [index, chunk] of [commentary.text.slice(0, 7), commentary.text.slice(7)].entries()) {
    sendDelta(chunk)
    await retryActivityBarrier(fixture, 'Replayed commentary chunk ' + index, page)
    await expect(root.getByText(commentary.text, { exact: true })).toBeVisible()
    await expect(retries, 'Replayed text is not renewed output').toContainText('3/5')
  }
  const continuation = ' Work continues.'
  sendDelta(continuation)
  commentary.text += continuation
  await expect(root.getByText(commentary.text, { exact: true })).toBeVisible()
  await expect(retries, 'New text clears the retry before item completion').toHaveCount(0)
  fixture.emitItem('completed', turn, commentary)
  fixture.emitItem('completed', turn, { ...command, status: 'completed', aggregatedOutput: 'background command output', exitCode: 0 })
  const answer = 'The native Codex retry recovered.'
  fixture.emitItem('completed', turn, { id: 'provider-answer', type: 'agentMessage', text: answer, phase: 'final_answer' })
  fixture.completeTurn(turn)
  await expect(root.getByText(answer, { exact: true })).toBeVisible()
  await expect(retries).toHaveCount(0)
  await expect(failures).toHaveCount(0)
  await expect(status).toHaveAttribute('data-state', 'ready')
  await capture('recovered')
  const retained = [command.command, 'background command output', commentary.text, answer]
  await checkExport(...retained)

  await page.reload()
  await expect(root.getByText(answer, { exact: true })).toBeVisible()
  await expect(retries).toHaveCount(0)
  await expect(failures).toHaveCount(0)
  await expect(status).toHaveAttribute('data-state', 'ready')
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
    await expect(root).not.toContainText(supersedingCause)
    await capture(phase)
    if (phase === 'terminal') await checkExport(...retained, partial, fatal)
  }
  expect(fixture.requests).toEqual([])
}

async function providerTerminalBeforeLateRetry(page, fixture, capture) {
  const { root, retries, failures, status } = screen(page)
  const failed = fixture.startTurn('Reject a retry delivered after a terminal error.')
  const terminal = { message: 'The provider ended this turn.', codexErrorInfo: 'other' }
  const summaries = failures.locator('.turn-error-summary')
  fixture.emit('error', { turnId: failed.id, error: terminal, willRetry: false })
  await expect(summaries).toHaveText([terminal.message])
  await expect(status).toHaveAttribute('data-state', 'error')

  // This is a new notification, not a duplicate the client can drop by ID.
  // Withhold turn/completed until the late frame has reached the transcript.
  fixture.emitRetry(failed, '2/5')
  await retryActivityBarrier(fixture, 'Late retry delivered before completion', page)
  await expect(retries).toHaveCount(0)
  await expect(summaries).toHaveText([terminal.message])
  await expect(status).toHaveAttribute('data-state', 'error')
  await capture('terminal-before-completion')

  fixture.completeTurn(failed, terminal, { terminalErrorSent: true })
  await retryActivityBarrier(fixture, 'Terminal turn settled', page)
  await expect(summaries).toHaveText([terminal.message])
  await expect(retries).toHaveCount(0)

  const next = fixture.startTurn('Retry a separate request.')
  fixture.emitRetry(next, '1/5')
  await expect(retries).toHaveCount(1)
  await expect(retries).toContainText('1/5')
  await expect(status).toHaveAttribute('data-state', 'working')
  await expect(summaries).toHaveText([terminal.message])
  await capture('next-turn-retrying')

  const answer = 'The next request recovered.'
  fixture.emitItem('completed', next, { id: 'next-answer', type: 'agentMessage', phase: 'final_answer', text: answer })
  fixture.completeTurn(next)
  await expect(root.getByText(answer, { exact: true })).toBeVisible()
  await expect(status).toHaveAttribute('data-state', 'ready')
  await expect(retries).toHaveCount(0)
  await expect(summaries).toHaveText([terminal.message])
  expect(fixture.requests).toEqual([])
}

async function providerRetryHistoryRecovery(page, fixture, capture) {
  const { root, retries, failures, status, title } = screen(page)
  const turn = fixture.startTurn('Recover the running turn from history.')
  const commentary = 'Already visible before the connection dropped.'
  const command = 'bun run previous-work'
  const output = 'Late output from the earlier command.'
  fixture.emitItem('completed', turn, { id: 'earlier-note', type: 'agentMessage', phase: 'commentary', text: commentary })
  fixture.emitItem('started', turn, { id: 'earlier-tool', type: 'commandExecution', command, cwd: '/fixture', status: 'inProgress' })
  await expect(root.locator('.command-execution-row').filter({ hasText: command })).toBeVisible()
  const cause = 'HTTP 503 unavailable during reconnect'
  const retryAt = fixture.emitRetry(turn, '1/5', cause)
  await expect(retries).toContainText('1/5')

  // Close the actual stream. Only a turn-page read can expose the offline
  // changes; neither reconnect sends item notifications or restarts the turn.
  const previous = turn.items.find(item => item.id === 'earlier-tool')
  const reads = fixture.turnPageCount()
  fixture.disconnectPrimary()
  Object.assign(previous, { status: 'completed', aggregatedOutput: output, exitCode: 0 })
  await expect.poll(() => fixture.turnPageCount()).toBe(reads + 1)
  await expectAttemptHistory(page, [{ commentary, command, output }])
  await expect(retries, 'Finishing old work is not a successful retry').toContainText('1/5')

  fixture.disconnectPrimary()
  const nextCommand = 'bun run resumed-work'
  turn.items.push({ id: 'resumed-tool', type: 'commandExecution', command: nextCommand, cwd: '/fixture', status: 'inProgress' })
  await expect.poll(() => fixture.turnPageCount()).toBe(reads + 2)
  await expect(root.locator('.command-execution-row').filter({ hasText: nextCommand })).toBeVisible()
  await expect(retries, 'New work restored from history clears the retry without waiting for prose').toHaveCount(0)
  fixture.emitRetry(turn, '1/5', cause, retryAt)
  fixture.checkpoint('Replayed after recovery from history')
  await expect(title).toHaveText('Replayed after recovery from history')
  await expect(retries).toHaveCount(0)
  await expect(failures).toHaveCount(0)
  await expect(status).toHaveAttribute('data-state', 'working')
  await expectAttemptHistory(page, [{ commentary, command, output }])
  expect(fixture.requests).toEqual([])
  await capture('resumed-without-prose')
}

async function providerRetryGroupedAgents(page, fixture, capture) {
  const { root, retries, failures, status } = screen(page)
  const turn = fixture.startTurn('Keep retrying while an existing child finishes.')
  addAttemptHistory(fixture, turn, 0)
  const spawn = { id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['child'] }
  const wait = { ...spawn, id: 'wait', tool: 'wait' }
  fixture.emitItem('completed', turn, spawn)
  fixture.emitItem('completed', turn, wait)

  // Load the grouped history first: the wait ID is only a nested action in
  // the restored transcript, not a standalone row available for deduplication.
  const group = root.locator('.tool-call-collab-group-toggle')
  const actions = root.locator('.tool-call-collab-event .tool-call-name')
  const child = root.locator('.tool-call-collab-overview-row')
  await expect(group).toBeVisible()
  await page.reload()
  await expect(group).toBeVisible()
  await expect.poll(() => fixture.streamReady()).toBe(true)
  if (await group.getAttribute('aria-expanded') === 'false') await group.click()
  await expect(actions).toHaveText(['已创建', '已等待'])
  await expect(child).toHaveAttribute('data-agent-status', 'working')
  const cause = 'HTTP 429 while waiting for model capacity'
  const retryAt = fixture.emitRetry(turn, '1/5', cause)
  await expect(retries).toContainText('1/5')
  fixture.emitItem('completed', turn, wait)
  await retryActivityBarrier(fixture, 'Nested wait replay delivered', page)
  await expect(retries, 'Replaying an earlier action is not recovery').toContainText('1/5')

  fixture.emitItem('completed', turn, { id: 'child-done', type: 'subAgentActivity', kind: 'completed',
    agentThreadId: 'child', agentPath: '/root/child' })
  await expect(child).toHaveAttribute('data-agent-status', 'done')
  await expect(root.locator('.tool-call-collab-event')).toHaveCount(2)
  await expect(retries, 'A hidden child update is not parent progress').toContainText('1/5')
  await capture('child-finished-still-retrying')

  fixture.emitItem('completed', turn, { ...spawn, id: 'resume', tool: 'resumeAgent' })
  await expect(actions).toHaveText(['已创建', '已等待', '已恢复'])
  await expect(retries, 'A visible resume clears the retry before any new prose').toHaveCount(0)
  fixture.emitRetry(turn, '1/5', cause, retryAt)
  await retryActivityBarrier(fixture, 'Earlier retry replay after agent resume', page)
  await expect(retries).toHaveCount(0)
  await expect(failures).toHaveCount(0)
  await expect(status).toHaveAttribute('data-state', 'working')
  await expectAttemptHistory(page, [historyPartials[0]])
  await capture('agent-resumed')

  const answer = 'The parent finished after resuming the child.'
  fixture.emitItem('completed', turn, { id: 'parent-answer', type: 'agentMessage', text: answer, phase: 'final_answer' })
  fixture.completeTurn(turn)
  await expect(root.getByText(answer, { exact: true })).toBeVisible()
  await expect(status).toHaveAttribute('data-state', 'ready')
  await expectAttemptHistory(page, [historyPartials[0]])
  await expect(retries).toHaveCount(0)
  await expect(failures).toHaveCount(0)
  expect(fixture.requests).toEqual([])
}

async function providerRetryOnlyOnModelProgress(page, fixture, capture) {
  const { root, retries, failures, status } = screen(page)
  const prompt = 'Wait for the model while I run a local check.'
  const turn = fixture.startTurn(prompt)
  const plan = { id: 'plan', type: 'plan', text: '- [ ] Review the output' }
  const summary = { id: 'earlier-summary', type: 'reasoning' }
  fixture.emit('item/plan/delta', { turnId: turn.id, itemId: plan.id, delta: plan.text })
  fixture.emitItem('started', turn, summary)
  fixture.emitItem('completed', turn, summary)
  const cause = 'HTTP 429: waiting for a retry slot'
  const retryAt = fixture.emitRetry(turn, '2/5', cause)
  const stillRetrying = async label => {
    await retryActivityBarrier(fixture, label, page)
    await expect(retries, label).toHaveCount(1)
    await expect(retries).toContainText('2/5')
    await expect(failures).toHaveCount(0)
    await expect(status).toHaveAttribute('data-state', 'working')
  }
  await stillRetrying('Retry started')
  fixture.emit('item/reasoning/summaryTextDelta', { turnId: turn.id, itemId: summary.id, summaryIndex: 0, delta: 'Old summary' })
  await stillRetrying('Closed summary delivered')
  fixture.emitItem('completed', turn, plan)
  fixture.emit('item/plan/delta', { turnId: turn.id, itemId: plan.id, delta: 'Late fragment' })
  fixture.emit('turn/plan/updated', { turnId: turn.id, plan: [{ step: 'Late step', status: 'completed' }] })
  await stillRetrying('Unchanged and stale plan delivered')

  const local = { commentary: 'Background check finished.', command: 'bun run local-check', output: 'Local check passed.' }
  fixture.emitItem('completed', turn, { id: 'local', type: 'commandExecution', source: 'userShell', command: local.command,
    cwd: '/fixture', status: 'completed', aggregatedOutput: local.output, exitCode: 0 })
  await stillRetrying('User shell delivered')
  fixture.emitItem('completed', turn, { id: 'notice', type: 'agentMessage', delivery: 'async', phase: 'commentary', text: local.commentary })
  await stillRetrying('Background message delivered')
  await expectAttemptHistory(page, [local])
  await expect(retries).toBeVisible()
  await capture('local-work-still-retrying')

  const agent = { id: 'model-command', type: 'commandExecution', source: 'agent', command: 'bun run review',
    cwd: '/fixture', status: 'inProgress' }
  fixture.emitItem('started', turn, agent)
  await expect(root.locator('.command-execution-row').filter({ hasText: agent.command })).toBeVisible()
  await expect(retries, 'The new model command clears the status before any answer').toHaveCount(0)
  fixture.emitRetry(turn, '2/5', cause, retryAt)
  await retryActivityBarrier(fixture, 'Recovered retry replay delivered', page)
  await expect(retries).toHaveCount(0)
  fixture.emitItem('completed', turn, { ...agent, status: 'completed', aggregatedOutput: 'Reviewed.', exitCode: 0 })
  const answer = 'The model resumed and reviewed the local check.'
  fixture.emitItem('completed', turn, { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: answer })
  fixture.completeTurn(turn)
  for (const phase of ['recovered', 'reload']) {
    if (phase === 'reload') await page.reload()
    await expect(root.getByText(answer, { exact: true })).toBeVisible()
    await expect(root.getByText(prompt, { exact: true })).toBeVisible()
    await expect(status).toHaveAttribute('data-state', 'ready')
    await expectAttemptHistory(page, [local])
    await expect(retries).toHaveCount(0)
    await expect(failures).toHaveCount(0)
    await expect(root).not.toContainText(cause)
    await capture(phase)
  }
  expect(fixture.requests).toEqual([])
}

async function providerUnnumberedRetryLifecycle(page, fixture, capture) {
  const { root, retries, failures, status, title } = screen(page)
  const retainedWork = []
  for (const [httpStatusCode, initialMessage, currentMessage] of [
    [429, 'HTTP 429 Too Many Requests', 'HTTP 429 transient limit, retrying'],
    [503, 'HTTP 503 Service Unavailable', 'HTTP 503 upstream temporarily unavailable'],
  ]) {
    const turn = fixture.startTurn(`Verify unnumbered ${httpStatusCode} recovery.`)
    const commentary = `Public commentary before ${httpStatusCode} recovery.`
    const command = `bun run fixture-recovered-${httpStatusCode}`
    const output = `Tool output after ${httpStatusCode} recovery.`
    const answer = `The unnumbered ${httpStatusCode} retry recovered.`
    const diagnostic = suffix => ({
      additionalDetails: `request id unnumbered-${httpStatusCode}-${suffix}`,
      codexErrorInfo: { responseStreamDisconnected: { httpStatusCode } },
    })
    fixture.emitItem('completed', turn, { id: `unnumbered-commentary-${httpStatusCode}`,
      type: 'agentMessage', phase: 'commentary', text: commentary })
    const first = { message: initialMessage, ...diagnostic('first') }
    const current = { message: currentMessage, ...diagnostic('current') }
    const retrySummary = message => httpStatusCode === 429 ? '服务器繁忙，正在重新连接' : message
    const retryDetails = error => httpStatusCode === 429
      ? error.message + '\n' + error.additionalDetails : error.additionalDetails
    const firstAt = fixture.emitTransientError(turn, first)
    await expect(retries).toHaveCount(1)
    await expect(retries.locator('.turn-error-summary')).toHaveText(retrySummary(initialMessage))
    await retries.locator('.turn-error-details-toggle').click()
    await expect(retries.locator('.turn-error-details-content')).toHaveText(retryDetails(first))
    const currentAt = fixture.emitTransientError(turn, current)
    await expect(retries).toHaveCount(1)
    await expect(retries.locator('.turn-error-summary')).toHaveText(retrySummary(currentMessage))
    await expect(failures).toHaveCount(0)
    await expect(status).toHaveAttribute('data-state', 'working')
    await expect(retries.locator('.turn-error-details-content')).toHaveText(retryDetails(current))
    await expect(root).not.toContainText(first.additionalDetails)
    await capture(`${httpStatusCode}-retrying`)

    // A newly accepted tool is real model progress even before another prose
    // delta. It must clear the temporary error without losing earlier prose.
    const item = { id: `unnumbered-command-${httpStatusCode}`, type: 'commandExecution',
      command, cwd: '/fixture', status: 'inProgress' }
    fixture.emitItem('started', turn, item)
    const row = root.locator('.command-execution-row').filter({ hasText: command })
    await expect(row).toBeVisible()
    await expect(retries).toHaveCount(0)
    await expect(failures).toHaveCount(0)
    await expect(root).toContainText(commentary)
    await expect(status).toHaveAttribute('data-state', 'working')
    fixture.emitTransientError(turn, first, firstAt)
    fixture.emitTransientError(turn, current, currentAt)
    fixture.checkpoint(`Unnumbered ${httpStatusCode} replay delivered`)
    await expect(title).toHaveText(`Unnumbered ${httpStatusCode} replay delivered`)
    await expect(retries).toHaveCount(0)
    await expect(failures).toHaveCount(0)
    await expect(root).not.toContainText(current.additionalDetails)

    fixture.emitCommandOutput(turn, item, output)
    fixture.emitItem('completed', turn, { ...item, status: 'completed', aggregatedOutput: output, exitCode: 0 })
    fixture.emitItem('completed', turn, { id: `unnumbered-answer-${httpStatusCode}`, type: 'agentMessage',
      phase: 'final_answer', text: answer })
    fixture.completeTurn(turn)
    retainedWork.push({ commentary, command, output })
    await expect(root.getByText(answer, { exact: true })).toBeVisible()
    await expect(retries).toHaveCount(0)
    await expect(failures).toHaveCount(0)
    await expect(status).toHaveAttribute('data-state', 'ready')
    await expectAttemptHistory(page, retainedWork)
    await capture(`${httpStatusCode}-recovered`)

    await page.reload()
    await expect(root.getByText(answer, { exact: true })).toBeVisible()
    await expect(retries).toHaveCount(0)
    await expect(failures).toHaveCount(0)
    await expect(status).toHaveAttribute('data-state', 'ready')
    await expectAttemptHistory(page, retainedWork)
    await expect(root).not.toContainText(first.additionalDetails)
    await expect(root).not.toContainText(current.additionalDetails)
    await capture(`${httpStatusCode}-recovered-reload`)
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
  for (const [name, exercise] of Object.entries({ goalRetriesExhausted, goalRetryRecovered, goalRetryLiveActivity,
    goalRetryActivityCleared, providerRetryLifecycle, providerUnnumberedRetryLifecycle, providerRetryHistoryRecovery,
    providerRetryGroupedAgents, providerRetryOnlyOnModelProgress, providerTerminalBeforeLateRetry })) {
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
