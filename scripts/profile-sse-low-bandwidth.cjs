// Real production UI and EventSource, isolated loopback API. No Codex process,
// credentials, model calls or saved conversations are used by this profile.
const { chromium } = require('playwright')
const { existsSync } = require('node:fs')
const { resolve } = require('node:path')
const { createSseNotificationBatch } = require('../src/server/sseNotificationBatch.ts')
const { createSseNotificationProjection } = require('../src/server/sseNotificationProjection.ts')
const { ToolNotificationPreview } = require('../src/server/toolOutputProjection.ts')

const durationMs = Number(process.env.CODES_LOW_BANDWIDTH_DURATION_MS ?? 180_000)
const dist = resolve(__dirname, '../dist')
const threadId = '11111111-1111-4111-8111-111111111111'
const turnId = 'turn'
const prompt = '模拟长回复'
const tool = { id: 'tool', type: 'commandExecution', command: 'build', status: 'inProgress' }
const answer = { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '' }
const turn = { id: turnId, status: 'inProgress', items: [
  { id: 'user', type: 'userMessage', content: [{ type: 'text', text: prompt }] },
] }
const thread = {
  id: threadId, cwd: '/fixture', name: prompt, preview: prompt,
  createdAt: Math.floor(Date.now() / 1000), updatedAt: Math.floor(Date.now() / 1000),
  status: { type: 'active', activeFlags: [] }, turns: [turn],
}
const stats = { requests: 0, frames: 0, sseBytes: 0, bytesPerMinute: [], rpc: {}, errors: [] }

function rpc(method) {
  stats.rpc[method] = (stats.rpc[method] ?? 0) + 1
  switch (method) {
    case 'thread/list': return { data: [{ ...thread, turns: [] }], nextCursor: null }
    case 'thread/loaded/list': return { data: [threadId] }
    case 'thread/turn-page': return { thread, threadTurnStartIndex: 0, hasMoreOlder: false }
    case 'thread/resume': case 'thread/read': return { thread: { ...thread, turns: [] } }
    case 'thread/goal/get': return { goal: null }
    case 'config/read': return { config: { model: 'fixture' } }
    case 'model/list': return { data: [{ id: 'fixture', model: 'fixture' }] }
    default: return { data: [] }
  }
}

function fixture() {
  let stream
  let start = Date.now()
  const preview = new ToolNotificationPreview()
  const encode = createSseNotificationProjection({ reuseText: true, reuseChangedText: true })
  function send(frame) {
    const bytes = Buffer.from(frame)
    stream.enqueue(bytes)
    stats.frames++
    stats.sseBytes += bytes.length
    const minute = Math.floor((Date.now() - start) / 60_000)
    stats.bytesPerMinute[minute] = (stats.bytesPerMinute[minute] ?? 0) + bytes.length
  }
  const batch = createSseNotificationBatch(event => send('data: ' + JSON.stringify(event) + '\n\n'))
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request, server) {
      const { pathname } = new URL(request.url)
      if (pathname === '/codex-api/rpc') {
        if (server.upgrade(request)) return
        return new Response(null, { status: 400 })
      }
      if (pathname === '/codex-api/events') {
        stats.requests++
        server.timeout(request, 0)
        const body = new ReadableStream({ start(controller) {
          stream = controller
          send('event: ready\ndata: {"ok":true,"runtimeId":"fixture"}\n\n')
        } })
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } })
      }
      if (pathname.startsWith('/codex-api/')) return Response.json({ data: [] })
      return new Response(Bun.file(dist + (pathname === '/' ? '/index.html' : pathname)))
    },
    websocket: { message(socket, data) {
      const { id, method } = JSON.parse(data)
      socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: rpc(method) }))
    } },
  })
  return {
    url: server.url.href + '#/thread/' + threadId,
    begin() { start = Date.now() },
    emit(method, data) {
      const projected = preview.project({ method, params: { threadId, turnId, ...data } }, threadId)
      const event = projected && encode({ ...projected, atIso: new Date().toISOString() })
      if (event) batch.enqueue(event)
    },
    close() { batch.close(); server.stop(true) },
  }
}

async function profile(page, api) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Network.enable')
  const requests = new Set()
  stats.receivedBytes = 0
  cdp.on('Network.responseReceived', event => {
    if (event.response.mimeType === 'text/event-stream') requests.add(event.requestId)
  })
  cdp.on('Network.dataReceived', event => {
    if (requests.has(event.requestId)) stats.receivedBytes += event.dataLength
  })
  const completed = new Promise(resolve => {
    cdp.on('Network.eventSourceMessageReceived', event => {
      if (requests.has(event.requestId) && JSON.parse(event.data).method === 'turn/completed') resolve(true)
    })
  })
  page.on('pageerror', error => stats.errors.push(error.message))
  const throttle = { offline: false, latency: 40, downloadThroughput: 125_000, uploadThroughput: 125_000 }
  stats.throttle = throttle
  await cdp.send('Network.emulateNetworkConditions', throttle)
  const navigation = Date.now()
  await page.goto(api.url, { waitUntil: 'domcontentloaded', timeout: 90_000 })
  const composer = page.locator('textarea.thread-composer-input')
  await page.locator('.message-text-plain', { hasText: prompt }).waitFor({ timeout: 30_000 })
  await composer.waitFor()
  stats.coldMs = Date.now() - navigation
  if (!stats.requests) throw new Error('No SSE stream')
  await page.evaluate(() => {
    window.profile = { longTasks: 0, frameStalls: 0, maxFrameMs: 0 }
    new PerformanceObserver(list => { window.profile.longTasks += list.getEntries().length }).observe({ type: 'longtask' })
    let last = performance.now()
    function frame(now) {
      const elapsed = Math.round(now - last)
      if (elapsed > 50) window.profile.frameStalls++
      window.profile.maxFrameMs = Math.max(window.profile.maxFrameMs, elapsed)
      last = now
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  })
  api.begin()
  api.emit('item/started', { item: tool })
  api.emit('item/started', { item: answer })
  const text = page.locator('.message-row[data-role="assistant"] .message-text-flow').last()
  const inputMs = []
  const paragraph = '验证增量响应、工具输出、补丁与草稿。'.repeat(3)
  const toolOutput = '构建中'.repeat(300)
  const started = Date.now()
  const pageCount = stats.rpc['thread/turn-page']
  let draft = ''
  let nextProbe = 0
  let body = ''
  let index = 0
  while (Date.now() - started < durationMs) {
    const delta = String(index++) + '：' + paragraph
    body += delta
    api.emit('item/agentMessage/delta', { itemId: answer.id, delta })
    api.emit('item/commandExecution/outputDelta', { itemId: tool.id, delta: toolOutput })
    if (index % 10 === 1) {
      api.emit('turn/diff/updated', { diff: '--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-old\n+new-' + index + '\n' })
    }
    if (Date.now() >= nextProbe) {
      nextProbe = Date.now() + 1000
      const before = Date.now()
      draft += '字'
      await composer.fill(draft, { timeout: 3000 })
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      inputMs.push(Date.now() - before)
    }
    await Bun.sleep(Math.max(0, started + index * 100 - Date.now()))
  }
  stats.streamMs = Date.now() - started
  stats.chunks = index
  stats.inputProbes = inputMs.length
  stats.inputP95Ms = inputMs.sort((a, b) => a - b)[Math.ceil(inputMs.length * 0.95) - 1]
  stats.maxInputMs = inputMs.at(-1)
  stats.bodyBytes = Buffer.byteLength(body)
  if (stats.rpc['thread/turn-page'] !== pageCount || stats.rpc['thread/read']) throw new Error('Unexpected history read during streaming')
  if (!(await text.textContent()).startsWith('0：' + paragraph)) throw new Error('No live reply in the DOM')
  const final = { ...answer, text: body }
  api.emit('item/completed', { item: { ...tool, status: 'completed', outputDeferred: true } })
  api.emit('item/completed', { item: final })
  turn.items.push({ ...tool, status: 'completed', outputDeferred: true }, final)
  turn.status = 'completed'
  thread.status = { type: 'idle' }
  api.emit('turn/completed', { turn })
  if (!await Promise.race([completed, Bun.sleep(5000)])) throw new Error('Missing terminal SSE event')
  await page.waitForFunction(length => document.querySelector('.message-row[data-role="assistant"] .message-text-flow')?.textContent?.length >= length, body.length, { timeout: 5000 })
  stats.finalMs = Date.now() - started - stats.streamMs
  stats.bodyComplete = (await text.textContent()) === body
  stats.draftComplete = (await composer.inputValue()) === draft
  Object.assign(stats, await page.evaluate(() => window.profile))
  if (!stats.bodyComplete || !stats.draftComplete || stats.requests !== 1 || stats.errors.length || stats.receivedBytes !== stats.sseBytes) {
    throw new Error('Unexpected SSE reconnect, incomplete response, lost draft or browser error')
  }
}

async function main() {
  if (!Number.isSafeInteger(durationMs) || durationMs < 1000) throw new Error('Set CODES_LOW_BANDWIDTH_DURATION_MS to an integer >= 1000')
  if (!existsSync(dist + '/index.html')) throw new Error('Build the frontend first with bun run build')
  const browser = await chromium.launch({ headless: true, executablePath:
    existsSync(chromium.executablePath()) ? chromium.executablePath() : Bun.which('chromium') ?? undefined,
  })
  const api = fixture()
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 980 }, serviceWorkers: 'block' })
    await profile(page, api)
  } catch (error) {
    stats.errors.push(String(error))
    process.exitCode = 1
  } finally {
    await browser.close()
    api.close()
    const report = resolve(__dirname, '../output/playwright/sse-low-bandwidth-' + Date.now() + '.json')
    await Bun.write(report, JSON.stringify(stats, null, 2))
    console.log(JSON.stringify({ report, ...stats }, null, 2))
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
