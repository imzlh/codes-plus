import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import express from 'express'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { createServer as createHttpServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { chromium } from 'playwright'

const rpcCalls = []
const browserErrors = []
const eventStreams = new Set()
let browser
let wss
const buildDir = mkdtempSync(join(tmpdir(), 'codes-mcp-panel-browser-'))

function jsonRpcResult(method) {
  if (method === 'mcpServerStatus/list') {
    return { data: [{
      name: 'github',
      authStatus: 'notLoggedIn',
      tools: { create_issue: { name: 'create_issue', title: 'Create issue', description: 'Create a test issue' } },
      resources: [],
      resourceTemplates: [],
    }] }
  }
  if (method === 'config/read') return { config: { mcp_servers: {} }, origins: {}, layers: [] }
  if (method === 'config/mcpServer/reload') return {}
  return {}
}

function broadcast(method, params) {
  const frame = `data: ${JSON.stringify({ method, params })}\n\n`
  for (const stream of eventStreams) stream.write(frame)
}

async function waitForStatusReads(expected) {
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    const actual = rpcCalls.filter(call => call.method === 'mcpServerStatus/list').length
    if (actual >= expected) return actual
    await new Promise(resolveWait => setTimeout(resolveWait, 10))
  }
  return rpcCalls.filter(call => call.method === 'mcpServerStatus/list').length
}

await build({
  configFile: false,
  root: process.cwd(),
  plugins: [vue(), tailwindcss()],
  build: {
    outDir: buildDir,
    emptyOutDir: true,
    rollupOptions: { input: { fixture: resolve('scripts/mcp-panel-browser-fixture.html') } },
  },
})

const app = express()
app.get('/codex-api/events', (_request, response) => {
  response.status(200).set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  })
  eventStreams.add(response)
  response.write('event: ready\ndata: {"ok":true,"runtimeId":"mcp-fixture"}\n\n')
  response.write('event: heartbeat\ndata: {}\n\n')
  response.on('close', () => eventStreams.delete(response))
})
app.use(express.static(buildDir, { fallthrough: false }))
const server = createHttpServer(app)

try {
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rejectListen)
      resolveListen()
    })
  })

  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/codex-api/rpc') {
      socket.destroy()
      return
    }
    wss.handleUpgrade(request, socket, head, webSocket => wss.emit('connection', webSocket, request))
  })
  wss.on('connection', socket => {
    socket.on('message', raw => {
      const request = JSON.parse(raw.toString())
      rpcCalls.push({ method: request.method, params: request.params ?? null })
      socket.send(JSON.stringify({
        jsonrpc: '2.0',
        id: request.id,
        result: jsonRpcResult(request.method),
      }))
    })
  })

  const base = `http://127.0.0.1:${address.port}`
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 900, height: 800 }, locale: 'en-US' })
  page.on('pageerror', error => browserErrors.push(`${error.message}${error.stack ? `\n${error.stack}` : ''}`))
  page.on('console', message => { if (message.type() === 'error') browserErrors.push(message.text()) })
  page.on('request', request => {
    if (new URL(request.url()).origin !== base) browserErrors.push(`Unexpected external request: ${request.url()}`)
  })
  await page.goto(base + '/scripts/mcp-panel-browser-fixture.html', { waitUntil: 'domcontentloaded' })
  const card = page.locator('.mcp-server-card').filter({ hasText: 'github' })
  await card.waitFor()
  assert.equal(await card.locator('.mcp-server-startup-status').count(), 0, 'no startup status appears before an app-server notification')
  await card.getByRole('button', { name: 'Details' }).click()
  await page.getByText('Create issue', { exact: true }).waitFor()
  const initialStatusReads = rpcCalls.filter(call => call.method === 'mcpServerStatus/list').length
  assert.equal(initialStatusReads, 1)
  const eventStreamDeadline = Date.now() + 3_000
  while (eventStreams.size === 0 && Date.now() < eventStreamDeadline) {
    await new Promise(resolveWait => setTimeout(resolveWait, 10))
  }
  assert.equal(eventStreams.size, 1, 'MCP panel opened one notification stream')

  broadcast('mcpServer/startupStatus/updated', {
    threadId: 'different-thread',
    name: 'github',
    status: 'failed',
    durationMs: 5,
    error: 'wrong scope',
    failureReason: null,
  })
  await page.waitForTimeout(50)
  assert.equal(await card.locator('.mcp-server-startup-status').count(), 0, 'a thread-scoped notification from another thread is ignored')
  assert.equal(rpcCalls.filter(call => call.method === 'mcpServerStatus/list').length, initialStatusReads)

  broadcast('mcpServer/startupStatus/updated', {
    threadId: null,
    name: 'github',
    status: 'starting',
    durationMs: null,
    error: null,
    failureReason: null,
  })
  await card.locator('.mcp-server-startup-status[data-state="starting"]').getByText('Starting', { exact: true }).waitFor()
  assert.equal(rpcCalls.filter(call => call.method === 'mcpServerStatus/list').length, initialStatusReads, 'starting does not reload the status list')

  broadcast('mcpServer/startupStatus/updated', {
    threadId: 'thread-browser-fixture',
    name: 'github',
    status: 'ready',
    durationMs: 42,
    error: null,
    failureReason: null,
  })
  await card.locator('.mcp-server-startup-status[data-state="ready"]').getByText('Ready', { exact: true }).waitFor()
  assert.equal(await waitForStatusReads(2), 2, 'ready triggers one status-list reload')

  broadcast('mcpServer/startupStatus/updated', {
    threadId: 'thread-browser-fixture',
    name: 'github',
    status: 'failed',
    durationMs: 81,
    error: 'server process exited',
    failureReason: 'reauthenticationRequired',
  })
  await card.locator('.mcp-server-startup-status[data-state="failed"]').getByText('Failed · Reauthentication required', { exact: true }).waitFor()
  assert.equal(await waitForStatusReads(3), 3, 'failed triggers another status-list reload')

  broadcast('mcpServer/oauthLogin/completed', {
    threadId: null,
    name: 'github',
    success: true,
    error: null,
  })
  await page.getByRole('status').filter({ hasText: 'github: OAuth connected' }).waitFor()

  broadcast('mcpServer/oauthLogin/completed', {
    threadId: 'thread-browser-fixture',
    name: 'github',
    success: false,
    error: 'consent denied',
  })
  await page.getByRole('status').filter({ hasText: 'github: Failed · consent denied' }).waitFor()

  assert.equal(await waitForStatusReads(5), 5, 'OAuth completion messages also refresh the server list')
  assert.deepEqual(browserErrors, [])
  console.log(JSON.stringify({
    startupStates: ['starting', 'ready', 'failed / reauthentication required'],
    threadScopeFiltering: 'passed',
    statusReloads: 5,
    oauthNotifications: ['success', 'failure'],
    browserErrors,
  }, null, 2))
} finally {
  await browser?.close()
  if (wss) await new Promise(resolveClose => wss.close(resolveClose))
  server.closeAllConnections()
  await new Promise(resolveClose => server.close(() => resolveClose()))
  rmSync(buildDir, { recursive: true, force: true })
}
