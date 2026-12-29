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

const browserErrors = []
const rpcCalls = []
const pendingBrowserRequests = new Set()
const sections = [
  { id: 'section-work', name: 'Work', appearance: null },
  { id: 'section-empty', name: 'Empty section', appearance: null },
]
const notifications = new Set()
let browser
let wss
const buildDir = mkdtempSync(join(tmpdir(), 'codes-thread-sections-browser-'))
const fixtureEntry = resolve('scripts/thread-sections-browser-fixture.html')
await build({
  configFile: false,
  root: process.cwd(),
  plugins: [vue(), tailwindcss()],
  build: {
    outDir: buildDir,
    emptyOutDir: true,
    rollupOptions: { input: { fixture: fixtureEntry } },
  },
})
const app = express()
app.get('/codex-api/thread-pins', (_request, response) => response.json({ data: { threadIds: [] } }))
app.put('/codex-api/thread-pins', (_request, response) => response.json({ ok: true }))
app.get('/codex-api/events', (_request, response) => {
  response.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
  response.write(': connected\n\n')
  response.on('close', () => response.end())
})
app.use(express.static(buildDir, { fallthrough: false }))
const server = createHttpServer(app)

function rpcResult(method, params) {
  if (method === 'threadSection/list') return { data: sections, nextCursor: null }
  if (method === 'threadSection/create') {
    const section = { id: 'section-created', name: params.name, appearance: params.appearance ?? null }
    sections.push(section)
    return { section }
  }
  if (method === 'threadSection/update') {
    const index = sections.findIndex(section => section.id === params.sectionId)
    assert.notEqual(index, -1, 'update targets an existing section')
    sections[index] = { ...sections[index], name: params.name, appearance: params.appearance ?? null }
    return { section: sections[index] }
  }
  if (method === 'threadSection/delete') {
    const index = sections.findIndex(section => section.id === params.sectionId)
    assert.notEqual(index, -1, 'delete targets an existing section')
    sections.splice(index, 1)
    return {}
  }
  if (method === 'thread/section/move') {
    for (const socket of notifications) socket.send(JSON.stringify({ method: 'thread/section/changed', params: { threadId: params.threadId, sectionId: params.sectionId } }))
    return {}
  }
  return {}
}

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
    notifications.add(socket)
    socket.on('close', () => notifications.delete(socket))
    socket.on('message', raw => {
      const request = JSON.parse(raw.toString())
      rpcCalls.push({ method: request.method, params: request.params ?? null })
      const result = rpcResult(request.method, request.params ?? {})
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
    })
  })

  const base = `http://127.0.0.1:${address.port}`
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 420, height: 920 }, locale: 'en-US' })
  page.setDefaultNavigationTimeout(120_000)
  page.on('pageerror', error => browserErrors.push(`${error.message}${error.stack ? `\n${error.stack}` : ''}`))
  page.on('console', message => { if (message.type() === 'error') browserErrors.push(message.text()) })
  page.on('request', request => pendingBrowserRequests.add(request.url()))
  page.on('requestfinished', request => pendingBrowserRequests.delete(request.url()))
  page.on('requestfailed', request => {
    pendingBrowserRequests.delete(request.url())
    browserErrors.push(`Request failed ${request.url()}: ${request.failure()?.errorText ?? 'unknown'}`)
  })
  page.on('request', request => {
    if (new URL(request.url()).origin !== base) browserErrors.push('Unexpected external request: ' + request.url())
  })
  const navigation = await page.goto(base + '/scripts/thread-sections-browser-fixture.html', { waitUntil: 'commit' })
  assert.ok(navigation?.ok(), `fixture document responded with ${navigation?.status()}`)
  await page.waitForLoadState('domcontentloaded', { timeout: 300_000 }).catch(() => {
    throw new Error(`Fixture module graph did not reach DOMContentLoaded. Pending requests: ${[...pendingBrowserRequests].join(' | ')}. Recent browser diagnostics: ${browserErrors.slice(-10).join(' | ')}`)
  })
  await page.waitForSelector('#app .thread-tree-root', { timeout: 120_000 })
  await page.getByText('Work', { exact: true }).waitFor({ timeout: 120_000 })
  assert.equal(await page.getByText('Alpha conversation', { exact: true }).count(), 1, 'snapshot-assigned thread is rendered once, under its section')
  assert.equal(await page.getByText('Alpha conversation', { exact: true }).count(), 1, 'snapshot assignment is not duplicated in Projects/Recents')
  assert.equal(await page.locator('.thread-section-group').count(), 2, 'empty server section remains visible')
  assert.equal(await page.locator('.thread-section-group').nth(1).locator('.thread-section-empty-row').innerText(), 'No conversations in this section.')

  await page.getByRole('button', { name: 'Create section' }).click()
  await page.getByRole('textbox', { name: 'Section name' }).fill('Created section')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Created section', { exact: true }).waitFor()
  assert.ok(rpcCalls.some(call => call.method === 'threadSection/create' && call.params.name === 'Created section'))

  await page.getByRole('button', { name: 'Section actions for Work' }).click()
  await page.getByRole('menuitem', { name: 'Rename section' }).click()
  await page.getByRole('textbox', { name: 'Section name' }).fill('Renamed Work')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Renamed Work', { exact: true }).waitFor()
  assert.ok(rpcCalls.some(call => call.method === 'threadSection/update' && call.params.sectionId === 'section-work' && call.params.name === 'Renamed Work'))

  await page.getByRole('button', { name: /Beta conversation/ }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Move to Renamed Work' }).click()
  await page.getByText('Beta conversation', { exact: true }).waitFor()
  assert.equal(await page.getByText('Beta conversation', { exact: true }).count(), 1, 'section change notification groups the moved thread exactly once')
  const moveCall = rpcCalls.find(call => call.method === 'thread/section/move' && call.params.threadId === 'thread-b')
  assert.ok(moveCall)
  assert.equal(moveCall.params.sectionId, 'section-work')
  await page.waitForFunction(() => document.querySelector('[aria-label="Rename Work actions for renamed section?"]') || document.body.textContent?.includes('Beta conversation'))

  await page.getByRole('button', { name: 'Section actions for Created section' }).click()
  await page.getByRole('menuitem', { name: 'Delete section' }).click()
  const confirmation = page.getByRole('dialog', { name: 'Delete section?' })
  await confirmation.waitFor()
  await confirmation.getByRole('button', { name: 'Cancel' }).click()
  assert.equal(await page.getByText('Created section', { exact: true }).count(), 1, 'cancel keeps section and sends no delete')
  assert.equal(rpcCalls.filter(call => call.method === 'threadSection/delete').length, 0)

  await page.getByRole('button', { name: 'Section actions for Created section' }).click()
  await page.getByRole('menuitem', { name: 'Delete section' }).click()
  await page.getByRole('dialog', { name: 'Delete section?' }).getByRole('button', { name: 'Delete section', exact: true }).click()
  await page.getByText('Renamed Work', { exact: true }).waitFor()
  assert.equal(await page.getByText('Created section', { exact: true }).count(), 0)
  assert.ok(rpcCalls.some(call => call.method === 'threadSection/delete' && call.params.sectionId === 'section-created'))

  assert.deepEqual(browserErrors, [])
  console.log(JSON.stringify({
    websocketRpcMethods: rpcCalls.map(call => call.method),
    initialThreadSectionCount: 1,
    emptySectionVisible: true,
    createRenameMoveDelete: 'passed',
    canceledDeleteDoesNotCallRpc: true,
    browserErrors,
  }, null, 2))
} finally {
  await browser?.close()
  if (wss) await new Promise(resolveClose => wss.close(resolveClose))
  server.closeAllConnections()
  await new Promise(resolveClose => server.close(() => resolveClose()))
  if (process.env.KEEP_THREAD_SECTION_BROWSER_BUILD !== '1') {
    rmSync(buildDir, { recursive: true, force: true })
  } else {
    console.log(`Preserved fixture build at ${buildDir}`)
  }
}
