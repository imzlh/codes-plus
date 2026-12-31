// bun scripts/profile-many-threads.cjs /absolute/path/to/compiled-app
// Run candidates sequentially. This measures the app, not a real server or network.
const { chromium } = require('@playwright/test')
const { existsSync } = require('node:fs')
const { resolve, sep } = require('node:path')
const assert = require('node:assert/strict')

if (!process.argv[2]) throw new Error('Pass a compiled app directory explicitly')
const app = resolve(process.argv[2])
if (!existsSync(resolve(app, 'index.html'))) throw new Error('Missing compiled app: ' + app)

const now = () => Math.floor(Date.now() / 1000)
const ms = n => Math.round(n * 10) / 10
const elapsed = start => ms(performance.now() - start)
const title = n => 'Conversation ' + String(n).padStart(5, '0')
const marker = n => 'Transcript' + String(n).padStart(5, '0')
const answer = n => 'Reply for ' + marker(n)
const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
const historyMethods = new Set(['thread/list', 'thread/turn-page', 'thread/read', 'thread/turns/list',
  'thread/items/list', 'thread/items/read'])

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const percentile = p => ms(sorted[Math.ceil(sorted.length * p) - 1])
  return { count: samples.length, p50: percentile(.5), p95: percentile(.95), max: percentile(1) }
}

function fixture(report) {
  const time = now()
  const rows = Array.from({ length: report.requested }, (_, i) => ({
    id: '11111111-1111-4111-8111-' + String(i + 1).padStart(12, '0'),
    name: title(i), preview: 'Prompt ' + i, createdAt: time - i, updatedAt: time - i,
    cwd: '/fixture', model: 'fixture', reasoningEffort: 'medium', turns: [], status: { type: 'idle' },
  }))
  const byId = new Map(rows.map((row, i) => [row.id, i]))
  const sent = new Set()
  const loaded = new Set([rows[0].id])
  const streams = new Set()
  const empty = { data: [], nextCursor: null }
  function history(i) {
    const row = rows[i]
    return { ...row, turns: [{ id: 'turn-' + i, status: 'completed', error: null,
      startedAt: row.createdAt, completedAt: row.updatedAt, items: [
        { id: 'question-' + i, type: 'userMessage', content: [{ type: 'text', text: row.preview, text_elements: [] }] },
        { id: 'reply-' + i, type: 'agentMessage', phase: 'final_answer', text: answer(i) },
      ] }] }
  }
  function rpc(method, params) {
    report.rpc[method] = (report.rpc[method] ?? 0) + 1
    if (historyMethods.has(method)) {
      const phase = report.historyByPhase[report.phase] ??= {}
      phase[method] = (phase[method] ?? 0) + 1
    }
    const i = byId.get(params.threadId)
    switch (method) {
      case 'thread/list': {
        if (params.archived) return empty
        const start = Number(params.cursor ?? 0)
        const data = rows.slice(start, start + params.limit)
        for (const row of data) sent.add(row.id)
        report.distinctReturned = sent.size
        report.pageSizes.push(data.length)
        const end = start + data.length
        return { data, nextCursor: end < rows.length ? String(end) : null }
      }
      case 'thread/loaded/list': return { data: [...loaded], nextCursor: null }
      case 'thread/turn-page': return { thread: history(i), threadTurnStartIndex: 0, hasMoreOlder: false }
      case 'thread/read': return { thread: params.includeTurns ? history(i) : rows[i] }
      case 'thread/resume': loaded.add(params.threadId); return { thread: rows[i], model: 'fixture', reasoningEffort: 'medium' }
      case 'thread/goal/get': return { goal: null }
      case 'config/read': return { config: { model: 'fixture', model_reasoning_effort: 'medium',
        sandbox_mode: 'workspace-write', approval_policy: 'on-request' } }
      case 'configRequirements/read': return { requirements: null }
      case 'model/list': return { data: [{ id: 'fixture', model: 'fixture' }] }
      default: return empty
    }
  }

  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, idleTimeout: 0,
    async fetch(request, api) {
      const { pathname, searchParams } = new URL(request.url)
      if (pathname === '/codex-api/rpc' && api.upgrade(request)) return
      if (pathname === '/codex-api/events') {
        let stream
        const body = new ReadableStream({
          start(controller) {
            stream = controller
            streams.add(controller)
            report.streams++
            controller.enqueue(Buffer.from('event: ready\ndata: {"ok":true,"runtimeId":"fixture"}\n\n'))
          },
          cancel() { streams.delete(stream) },
        })
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
      }
      if (pathname === '/codex-api/thread-search') {
        const { query, limit } = await request.json()
        const threads = rows.filter((row, i) => [row.name, row.preview, answer(i)].some(text =>
          text.toLowerCase().includes(query.toLowerCase()))).slice(0, limit)
        report.searches.push(query)
        return Response.json({ data: { threadIds: threads.map(row => row.id), threads, indexedThreadCount: rows.length } })
      }
      if (pathname === '/codex-api/model-catalog') return Response.json({ data: [{ id: 'fixture', label: 'Fixture',
        reasoningEfforts: ['medium'], defaultReasoningEffort: 'medium' }], defaultModel: 'fixture', defaultReasoningEffort: 'medium' })
      if (pathname === '/codex-api/thread-permissions') return Response.json({
        settings: { approvalPolicy: 'on-request', approvalsReviewer: 'user', permissions: ':workspace',
          sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/fixture'], networkAccess: false,
            excludeTmpdirEnvVar: false, excludeSlashTmp: false } }, unloaded: !loaded.has(searchParams.get('threadId')),
      })
      if (pathname === '/codex-api/thread-titles') return Response.json({ data: { titles: {}, order: [] } })
      if (pathname === '/codex-api/thread-pinned-state') return Response.json({ data: { threadIds: [] } })
      if (pathname.startsWith('/codex-api/')) return Response.json({ data: [] })
      const file = resolve(app, pathname === '/' ? 'index.html' : pathname.slice(1))
      return file.startsWith(app + sep) ? new Response(Bun.file(file)) : new Response(null, { status: 404 })
    },
    websocket: { message(socket, data) {
      const { id, method, params } = JSON.parse(data)
      try {
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: rpc(method, params ?? {}) }))
      } catch (error) {
        report.errors.push(method + ': ' + error.message)
        socket.send(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: error.message } }))
      }
    } },
  })
  function emit(method, params) {
    assert.equal(streams.size, 1, 'Expected one active event stream')
    const event = { method, params: { threadId: rows[0].id, ...params }, atIso: new Date().toISOString() }
    const bytes = Buffer.from('data: ' + JSON.stringify(event) + '\n\n')
    for (const controller of streams) controller.enqueue(bytes)
  }
  return { server, rows, emit }
}

async function typeDuringStream(page, emit, report) {
  const editor = page.locator('textarea.thread-composer-input')
  const turn = { id: 'live-turn', startedAt: now(), status: 'inProgress', items: [], error: null }
  const item = { id: 'live-answer', type: 'agentMessage', phase: 'final_answer', text: '' }
  emit('thread/status/changed', { status: { type: 'active', activeFlags: [] } })
  emit('turn/started', { turn })
  emit('item/started', { turnId: turn.id, item })
  function delta() {
    const delta = (item.text ? ' ' : '') + 'delta' + String(++report.deltas).padStart(4, '0')
    item.text += delta
    emit('item/agentMessage/delta', { turnId: turn.id, itemId: item.id, delta })
  }
  delta()
  const output = page.locator('.conversation-root .message-row[data-role="assistant"] .message-text-flow')
  await output.filter({ hasText: 'delta0001' }).waitFor()
  await editor.focus()
  const timings = []
  const draft = 'draft typing during stream'
  const start = performance.now()
  const interval = setInterval(() => {
    try { delta() } catch (error) { clearInterval(interval); report.errors.push(error.message) }
  }, 50)
  try {
    for (const key of draft) {
      const t = performance.now()
      await page.keyboard.type(key)
      await frames(page)
      timings.push(elapsed(t))
    }
  } finally { clearInterval(interval) }
  report.typingMs = elapsed(start)
  report.keyToTwoFramesMs = stats(timings)
  assert(report.deltas > 1, 'No deltas during typing')
  // Require the entire live text before a complete item could mask a lost delta.
  await output.filter({ hasText: item.text }).waitFor()
  report.liveTextIntact = (await output.allTextContents()).includes(item.text)
  emit('item/completed', { turnId: turn.id, item })
  emit('turn/completed', { turn: { ...turn, completedAt: now(), status: 'completed', items: [item] } })
  emit('thread/status/changed', { status: { type: 'idle' } })
  await page.waitForFunction(() => document.querySelector('.thread-row[data-active="true"] .thread-status-indicator')
    ?.getAttribute('data-state') === 'ready')
  await frames(page)
  report.historyReadsWhileStreaming = Object.values(report.historyByPhase.stream).reduce((a, b) => a + b, 0)
  report.draftIntact = await editor.inputValue() === draft
  report.completedTextIntact = JSON.stringify(await output.allTextContents()) === JSON.stringify([answer(0), item.text])
  assert(report.liveTextIntact && report.draftIntact && report.completedTextIntact, 'Missing transcript or draft')
  assert.equal(report.historyReadsWhileStreaming, 0, 'History reread during live stream')
}

async function exercise(page, api, report) {
  const { rows, server } = api
  const sidebar = page.locator('.sidebar-scrollable:visible')
  const list = sidebar.locator('.thread-list-global')
  const last = rows.length - 1
  const checkThread = async i => {
    await page.waitForFunction(({ id, name, reply }) => location.hash.includes(id)
      && document.querySelector('.thread-row[data-active="true"] .thread-row-title')?.textContent === name
      && document.querySelector('.conversation-root .message-row[data-role="assistant"] .message-text-flow')?.textContent === reply,
    { id: rows[i].id, name: title(i), reply: answer(i) })
    await frames(page)
  }
  report.phase = 'open'
  const start = performance.now()
  await page.goto(server.url.href + '#/thread/' + rows[0].id)
  await checkThread(0)
  await page.locator('textarea.thread-composer-input').waitFor()
  report.openMs = elapsed(start)
  report.initialRows = await list.locator('.thread-row').count()
  report.phase = 'paging'
  const load = sidebar.locator('.thread-history-more-button')
  const pagingStart = performance.now()
  if (report.distinctReturned === rows.length) {
    await sidebar.locator('.thread-show-more-button').filter({ hasText: /^Show more$/i }).first().click()
  }
  while (report.distinctReturned < rows.length) {
    const count = report.distinctReturned
    await load.click()
    await page.waitForFunction(() => !document.querySelector('.thread-history-more-button:disabled'))
    await frames(page)
    assert(report.distinctReturned > count, 'Load more returned no further rows')
  }
  await load.waitFor({ state: 'detached' })
  await frames(page)
  report.expandAndPageMs = elapsed(pagingStart)
  assert.equal(report.distinctReturned, rows.length)
  report.phase = 'scroll'
  const { deltas, centers } = await sidebar.evaluate(async (container, names) => {
    const deltas = []
    const centers = []
    const list = container.querySelector('.thread-list-global')
    const stride = list.querySelector('.thread-row').getBoundingClientRect().height
    if (!stride || list.scrollHeight !== names.length * stride) throw new Error('Incorrect sidebar list height: ' + list.scrollHeight)
    const extent = container.scrollHeight - container.clientHeight
    if (extent <= 0) throw new Error('Sidebar did not expand')
    for (let step = 0; step <= 20; step++) {
      const start = performance.now()
      container.scrollTop = extent * step / 20
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      deltas.push(performance.now() - start)
      // Check hit testing after timing. Endpoints alone can be mounted even if the viewport is blank.
      const view = container.getBoundingClientRect()
      const bounds = list.getBoundingClientRect()
      const index = Math.floor((view.top + view.height / 2 - bounds.top) / stride)
      const x = bounds.left + bounds.width / 2
      const y = bounds.top + (index + .5) * stride
      const row = document.elementFromPoint(x, y)?.closest('.thread-row')
      const hit = row?.getBoundingClientRect()
      const actual = row?.querySelector('.thread-row-title')?.textContent
      if (!list.contains(row) || !hit || y < hit.top || y >= hit.bottom || x < hit.left || x >= hit.right
        || actual !== names[index] || index <= centers.at(-1)) {
        throw new Error('Scroll step ' + step + ': expected ' + names[index] + ' at viewport center, got ' + actual)
      }
      centers.push(index)
    }
    return { deltas, centers }
  }, rows.map(row => row.name))
  report.scrollCenterIndices = centers
  report.scrollToTwoFramesMs = stats(deltas)
  await list.getByText(title(last), { exact: true }).waitFor()
  report.dom = await list.evaluate(el => {
    const titles = Array.from(el.querySelectorAll('.thread-row-title'), node => node.textContent)
    return { mounted: titles.length, distinct: new Set(titles).size, first: titles[0], last: titles.at(-1),
      listHeight: el.scrollHeight, pageElements: document.getElementsByTagName('*').length }
  })
  assert.equal(report.dom.distinct, report.dom.mounted, 'Duplicate rows')
  report.phase = 'switch'
  for (const i of [last, 0, 1, 2, 3, 0]) {
    if (i === 0) await sidebar.evaluate(el => { el.scrollTop = 0 })
    const button = list.getByText(title(i), { exact: true })
    await button.scrollIntoViewIfNeeded()
    const t = performance.now()
    await button.click()
    await checkThread(i)
    report.switchMs.push({ index: i, ms: elapsed(t) })
  }
  report.phase = 'search'
  await page.locator('.sidebar-primary-nav:visible').getByRole('button', { name: 'Search', exact: true }).click()
  const search = page.locator('.sidebar-search-input:visible')
  await search.focus()
  for (const [label, query, index] of [['title', title(last), last], ['body', marker(last - 1), last - 1]]) {
    const t = performance.now()
    await search.fill(query)
    await page.waitForFunction(name => {
      const matches = document.querySelectorAll('.thread-list-global .thread-row-title')
      return matches.length === 1 && matches[0].textContent === name
    }, title(index))
    await frames(page)
    report[label + 'SearchMs'] = elapsed(t)
    if (label === 'body') assert(report.searches.includes(query), 'Missing remote search request')
    const clear = performance.now()
    await search.fill('')
    await list.getByText(title(0), { exact: true }).waitFor()
    await frames(page)
    report[label + 'ClearMs'] = elapsed(clear)
  }
  await search.press('Escape')
  await checkThread(0)
  report.phase = 'stream'
  await typeDuringStream(page, api.emit, report)
  assert.equal(report.streams, 1, 'EventSource reconnected')
  assert.deepEqual(report.errors, [])
  report.phase = 'complete'
}

async function profile(browser, requested) {
  const report = { requested, phase: 'setup', distinctReturned: 0, pageSizes: [], switchMs: [],
    streams: 0, deltas: 0, searches: [], rpc: {}, historyByPhase: { stream: {} }, errors: [] }
  const api = fixture(report)
  let context
  let page
  try {
    context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block', viewport: { width: 1440, height: 980 } })
    page = await context.newPage()
    page.setDefaultTimeout(12_000)
    page.on('pageerror', error => report.errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()) })
    await page.route('**/*', route => {
      if (route.request().url().startsWith(api.server.url.href)) return route.continue()
      report.errors.push('Unexpected request: ' + new URL(route.request().url()).origin)
      return route.abort()
    })
    await page.routeWebSocket(/.*/, socket => {
      if (socket.url() === 'ws://' + api.server.url.host + '/codex-api/rpc') return void socket.connectToServer()
      report.errors.push('Unexpected WebSocket: ' + new URL(socket.url()).origin)
      return socket.close()
    })
    await page.addInitScript(() => {
      window.__longTasks = []
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) window.__longTasks.push(entry.duration)
      }).observe({ type: 'longtask' })
    })
    await exercise(page, api, report)
    const durations = await page.evaluate(() => window.__longTasks)
    report.longTasks = { count: durations.length, totalMs: durations.reduce((a, b) => a + b, 0), maxMs: Math.max(...durations, 0) }
  } catch (error) {
    report.errors.push(String(error.stack ?? error))
    if (page) report.diagnostic = await page.evaluate(() => ({
      hash: location.hash,
      mounted: document.querySelectorAll('.thread-list-global .thread-row').length,
      active: document.querySelector('.thread-row[data-active=true] .thread-row-title')?.textContent,
      conversation: document.querySelector('.conversation-root')?.innerText.slice(-500),
      sidebar: document.querySelector('.sidebar-scrollable')?.innerText.slice(-300),
    })).catch(() => null)
  } finally {
    await context?.close()
    await api.server.stop(true)
  }
  return report
}

async function main() {
  const browser = await chromium.launch({ executablePath: existsSync(chromium.executablePath()) ? undefined : Bun.which('chromium') })
  try {
    const results = []
    for (const count of [50, 1500]) {
      const run = await profile(browser, count)
      results.push(run)
      if (run.errors.length) process.exitCode = 1
    }
    console.log(JSON.stringify({ app, chromium: browser.version(), notes: [
      'Isolated loopback fixture. One sample per scale, warm Chromium, separate storage. No remote network or server workload.',
      'Switch includes click, route, sidebar selection, transcript and two frames. Search includes field fill, unique match and two frames; body includes search debounce.',
      'Scroll sets scrollTop in 20 increments, then checks the center row after each timing. Typing dispatches one key at a time with 50ms SSE ticks. Both wait two animation frames, not INP.',
      'historyByPhase.stream covers the active status event through the ready badge and two frames after completion.',
      'Long tasks span navigation through turn completion. Mounted counts DOM rows, not returned summaries.',
    ], results }, null, 2))
  } finally { await browser.close() }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
