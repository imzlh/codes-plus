// Use the compiled app with a new browser profile and a loopback-only Codex fixture.
import { chromium, expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const dist = resolve(process.argv[2] ?? 'dist')
if (!existsSync(dist + '/index.html')) throw new Error('Run bun run build first')
const threadId = '11111111-1111-4111-8111-111111111111'
const objective = '检查重试次数'
const now = () => Math.floor(Date.now() / 1000)
const thread = {
  id: threadId, name: 'Fixture', preview: 'Fixture', cwd: '/fixture', createdAt: now(), updatedAt: now(),
  turns: [], status: { type: 'idle' },
}
const requests = []
let goal = null
let events

function rpc(method, params) {
  switch (method) {
    case 'config/read': return { config: { model: 'fixture', sandbox_mode: 'workspace-write', approval_policy: 'on-request' } }
    case 'configRequirements/read': return { requirements: null }
    case 'thread/list': return { data: [{ ...thread, turns: [] }], nextCursor: null }
    case 'thread/loaded/list': return { data: [threadId], nextCursor: null }
    case 'thread/turn-page': return { thread, threadTurnStartIndex: 0, hasMoreOlder: false }
    case 'thread/goal/get': return { goal }
    case 'thread/goal/set':
      requests.push(params)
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
    if (path === '/codex-api/rpc' && server.upgrade(request)) return
    if (path === '/codex-api/events') {
      const body = new ReadableStream({ start(controller) {
        events = controller
        events.enqueue(Buffer.from('event: ready\ndata: {"ok":true,"runtimeId":"fixture"}\n\n'))
      } })
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    if (path === '/codex-api/model-catalog') return Response.json({ data: [{ id: 'fixture' }], defaultModel: 'fixture' })
    if (path.startsWith('/codex-api/')) return Response.json({ data: [] })
    const file = resolve(dist, path === '/' ? 'index.html' : path.slice(1))
    return file.startsWith(dist + '/') ? new Response(Bun.file(file)) : new Response(null, { status: 404 })
  },
  websocket: { message(socket, data) {
    const { id, method, params } = JSON.parse(data)
    socket.send(JSON.stringify({ jsonrpc: '2.0', id, result: rpc(method, params) }))
  } },
})

function emit(method, params) {
  const event = { method, params: { threadId, ...params }, atIso: new Date().toISOString() }
  events.enqueue(Buffer.from('data: ' + JSON.stringify(event) + '\n\n'))
}

// Replay the native event order. Keep every failed turn in history for the reload.
function failAttempt(message) {
  const turn = { id: crypto.randomUUID(), startedAt: now(), items: [], status: 'inProgress' }
  thread.turns.push(turn)
  emit('thread/goal/updated', { goal, turnId: null })
  emit('thread/status/changed', { status: { type: 'active', activeFlags: [] } })
  emit('turn/started', { turn })
  const error = { message, codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } } }
  Object.assign(turn, { status: 'failed', completedAt: now(), error })
  goal = { ...goal, status: 'blocked', updatedAt: now() }
  thread.status = { type: 'systemError' }
  emit('thread/goal/updated', { goal, turnId: turn.id })
  emit('thread/status/changed', { status: thread.status })
  emit('error', { error, turnId: turn.id, willRetry: false })
  emit('turn/completed', { turn })
}

let browser
try {
  browser = await chromium.launch({ executablePath: existsSync(chromium.executablePath()) ? undefined : Bun.which('chromium') })
  const page = await browser.newPage({ locale: 'zh-CN', serviceWorkers: 'block' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    if (route.request().url().startsWith(api.url.href)) return route.continue()
    errors.push('Unexpected external request')
    return route.abort()
  })
  await page.routeWebSocket(/.*/, socket => {
    if (socket.url() === 'ws://' + api.url.host + '/codex-api/rpc') return void socket.connectToServer()
    errors.push('Unexpected WebSocket')
    return socket.close()
  })
  page.setDefaultTimeout(8000)
  await page.goto(api.url.href + '#/thread/' + threadId)
  const composer = page.locator('textarea.thread-composer-input')
  await composer.waitFor()
  await page.locator('.sidebar-settings-button').click()
  const toggle = page.locator('#goal-auto-retry-switch')
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await toggle.click()
  const limit = page.locator('select[aria-describedby=goal-auto-retry-limit-help]')
  await expect(limit).toHaveValue('3')
  await limit.selectOption('2')
  await page.locator('.settings-workspace-back').click()
  await composer.fill('/goal ' + objective)
  await composer.press('Enter')

  const pending = page.locator('[data-goal-auto-retry-status]')
  const failures = page.locator('article.system-error')
  const status = page.locator('.thread-row[data-active=true] .thread-status-indicator:visible').first()
  const messages = ['first', 'second', 'third'].map(id => 'HTTP 429 Too Many Requests, request id ' + id)
  for (const [index, message] of messages.entries()) {
    await expect(page.locator('.thread-goal-status')).toHaveText('进行中的目标')
    failAttempt(message)
    if (index === messages.length - 1) break
    await expect(pending).toContainText((index + 1) + '/2')
    await expect(status.locator('.thread-spinner')).toBeVisible()
    await expect(failures).toHaveCount(0)
  }

  for (const reload of [false, true]) {
    if (reload) await page.reload()
    await expect(failures.locator('.turn-error-summary')).toHaveText(['请求过于频繁，请稍后重试。'])
    await expect(page.locator('.message-stack[data-role=user]').filter({ hasText: objective })).toHaveCount(1)
    await expect(status).toHaveAttribute('data-state', 'error')
    await expect(pending).toHaveCount(0)
    const details = failures.locator('.turn-error-details-toggle')
    await expect(details).toHaveAttribute('aria-expanded', 'false')
    await details.click()
    await expect(failures.locator('.turn-error-details-content li')).toHaveText(messages)
  }
  const wake = { threadId, origin: 'automatic', status: 'active' }
  expect(requests).toEqual([{ threadId, origin: 'user', objective, status: 'active', tokenBudget: null }, wake, wake])
  expect(errors).toEqual([])
  console.log('Goal retry: 2 automatic recoveries, 1 error with 3 ordered diagnostics before and after reload')
} finally {
  await browser?.close()
  api.stop(true)
}
