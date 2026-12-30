import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import express from 'express'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright'
import { WebSocketServer } from 'ws'

const buildDir = mkdtempSync(join(tmpdir(), 'codes-settings-context-menu-'))
let browser
let fixtureServer
let rpcSockets
const eventResponses = new Set()
const errors = []

try {
  await build({
    configFile: false,
    root: process.cwd(),
    plugins: [vue(), tailwindcss()],
    build: {
      outDir: buildDir,
      emptyOutDir: true,
      rollupOptions: { input: { fixture: resolve('scripts/settings-context-menu-browser-fixture.html') } },
    },
  })

  const app = express()
  app.get('/codex-api/events', (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    response.write(': fixture ready\n\n')
    eventResponses.add(response)
    response.on('close', () => eventResponses.delete(response))
  })
  app.use(express.static(buildDir, { fallthrough: false }))
  const server = createServer(app)
  fixtureServer = server
  rpcSockets = new WebSocketServer({ server, path: '/codex-api/rpc' })
  rpcSockets.on('connection', socket => socket.on('message', frame => {
    const request = JSON.parse(frame.toString())
    const result = request.method === 'config/read'
      ? { config: { approval_policy: 'on-request', sandbox_mode: 'workspace-write' }, origins: {}, layers: [] }
      : request.method === 'configRequirements/read'
        ? { requirements: null }
        : { data: [], nextCursor: null }
    socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
  }))
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' })
  await page.addInitScript(() => {
    window.__settingsContextCopies = []
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async text => { window.__settingsContextCopies.push(text) }, readText: async () => 'fixture paste' },
    })
  })
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.origin === `http://127.0.0.1:${address.port}` ? route.continue() : route.abort()
  })
  await page.goto(`http://127.0.0.1:${address.port}/scripts/settings-context-menu-browser-fixture.html`, { waitUntil: 'networkidle' })
  await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === 'true')

  const dialog = page.locator('.settings-workspace')
  const menu = page.locator('.context-action-menu[data-context-menu-level="root"]')
  const readState = () => page.locator('#context-state').evaluate(node => JSON.parse(node.textContent || '{}'))
  const menuActions = () => menu.locator('[role="menuitem"]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-action')))
  const verifyMenu = async () => {
    await menu.waitFor({ state: 'visible' })
    const state = await readState()
    assert.equal(state.handled, true, 'Settings right-click is handled synchronously by the app')
    assert.equal(state.defaultPrevented, true, 'native browser menu is cancelled on the Settings surface')
    const bounds = await menu.boundingBox()
    assert.ok(bounds, 'the replacement app menu has a visible position')
    const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.context-action-menu') !== null, {
      x: bounds.x + bounds.width / 2,
      y: bounds.y + Math.min(bounds.height / 2, 20),
    })
    assert.equal(hit, true, 'the app menu receives pointer hit testing instead of clicking through')
  }
  const openMenu = async locator => {
    await locator.scrollIntoViewIfNeeded()
    await locator.click({ button: 'right', force: true })
    await verifyMenu()
  }
  const selectAction = async id => {
    await menu.locator(`[data-action="${id}"]`).click()
    await menu.waitFor({ state: 'hidden' })
  }

  assert.equal(await dialog.isVisible(), true, 'real AppSidebar Settings dialog is mounted')
  await openMenu(page.locator('#settings-account-heading'))
  assert.deepEqual(await menuActions(), ['app-search-settings', 'app-close-settings'], 'plain Settings content exposes useful actions')
  await selectAction('app-search-settings')
  assert.equal(await dialog.locator('.settings-search input').evaluate(element => element === document.activeElement), true, 'Search settings focuses the real AppSidebar search field')

  const accountRow = dialog.locator('.account-switch').first()
  await openMenu(accountRow)
  assert.deepEqual(await menuActions(), ['app-search-settings', 'app-close-settings'], 'account row receives the Settings menu instead of a dead suppressed native menu')

  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    const name = document.querySelector('.account-name')
    const text = name?.firstChild
    if (!name || !text) throw new Error('account name text fixture is missing')
    const range = document.createRange()
    range.selectNodeContents(name)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    const rect = range.getBoundingClientRect()
    name.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }))
  })
  await verifyMenu()
  assert.deepEqual(await menuActions(), ['copy-selection', 'app-search-settings', 'app-close-settings'], 'selected text gets Copy selection alongside Settings actions')
  await selectAction('copy-selection')
  assert.equal(await page.evaluate(() => window.__settingsContextCopies.at(-1)), 'fixture@example.test', 'Copy selection copies the selected account text')

  const settingsSearch = dialog.locator('.settings-search input')
  await settingsSearch.fill('model menu')
  await settingsSearch.evaluate(element => {
    element.setSelectionRange(0, 5)
    const rect = element.getBoundingClientRect()
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 }))
  })
  await verifyMenu()
  const editableActions = await menuActions()
  assert.deepEqual(editableActions, ['undo', 'redo', 'cut', 'copy-editable', 'paste', 'select-all'], 'editable Settings input keeps the normal app editing menu')
  assert.equal(editableActions.includes('app-close-settings'), false, 'Settings navigation does not replace field editing actions')
  await selectAction('copy-editable')
  assert.deepEqual(await settingsSearch.evaluate(element => [element.selectionStart, element.selectionEnd]), [0, 5], 'Copy restores the captured Settings input selection')
  assert.equal(await settingsSearch.inputValue(), 'model menu', 'Copy leaves the Settings input text intact')

  await page.evaluate(() => window.__settingsContextOpen('settings-appearance-section'))
  const themeSelect = dialog.locator('select[aria-label="Theme"]')
  await themeSelect.waitFor({ state: 'visible' })
  await openMenu(themeSelect)
  assert.deepEqual(await menuActions(), ['app-search-settings', 'app-close-settings'], 'native select receives the app Settings menu after its native menu is prevented')
  await selectAction('app-close-settings')
  await dialog.waitFor({ state: 'hidden' })

  assert.deepEqual(errors, [], `Settings context-menu browser fixture has no runtime errors: ${errors.join(' | ')}`)
  await browser.close()
  browser = undefined
  for (const response of eventResponses) response.end()
  for (const socket of rpcSockets.clients) socket.terminate()
  await new Promise(resolveClose => rpcSockets.close(resolveClose))
  rpcSockets = undefined
  await new Promise(resolveClose => server.close(resolveClose))
  fixtureServer = undefined
  console.log('Settings context-menu browser checks passed')
} finally {
  await browser?.close()
  for (const response of eventResponses) response.end()
  for (const socket of rpcSockets?.clients ?? []) socket.terminate()
  rpcSockets?.close()
  fixtureServer?.close()
  rmSync(buildDir, { recursive: true, force: true })
}
