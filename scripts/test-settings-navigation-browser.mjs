import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium, expect } from '@playwright/test'

const buildDir = mkdtempSync(tmpdir() + '/codes-settings-navigation-')
const reportPath = process.env.CODES_SETTINGS_NAVIGATION_REPORT ?? '/tmp/codes-next4-settings-navigation-final.json'
const sourcePaths = [
  'src/components/sidebar/AppSidebar.vue', 'src/components/sidebar/settingsNavigationGuard.ts',
  'src/components/sidebar/SettingsDiscardDialog.vue', 'src/components/content/ExecutionSettingsPanel.vue',
  'src/components/content/WebSearchSettings.vue', 'scripts/settings-context-menu-browser-fixture.ts',
  'scripts/test-settings-navigation-browser.mjs',
]
const fingerprint = () => Object.fromEntries(sourcePaths.map(path => [path, createHash('sha256').update(readFileSync(path)).digest('hex')]))
const sourceBefore = fingerprint()
const report = []
let browser
function fixture() {
  let config = { approval_policy: 'on-request', sandbox_mode: 'workspace-write', sandbox_workspace_write: { network_access: true }, web_search: 'cached' }
  let holdWrites = false; let failReads = false
  const calls = []; const waiting = []; const writes = []
  const respond = (entry, result, error) => entry.socket.send(JSON.stringify({ jsonrpc: '2.0', id: entry.request.id,
    ...(error ? { error: { code: -32000, message: error } } : { result }),
  }))
  function acceptWrite(entry, failure) {
    if (failure) return respond(entry, null, failure)
    const { keyPath, value } = entry.request.params
    if (keyPath === 'sandbox_workspace_write.network_access') config = { ...config, sandbox_workspace_write: { network_access: value } }
    else config = { ...config, [keyPath]: value }
    respond(entry, {})
  }
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, idleTimeout: 0, fetch(request, service) {
    const path = new URL(request.url).pathname
    if (path === '/codex-api/rpc' && service.upgrade(request)) return
    if (path === '/codex-api/events') return new Response(': fixture ready\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    const file = resolve(buildDir, '.' + path)
    return file.startsWith(buildDir + '/') ? new Response(Bun.file(file)) : new Response(null, { status: 404 })
  }, websocket: { message(socket, raw) {
    const request = JSON.parse(raw.toString()); calls.push(request); const entry = { socket, request }
    if (request.method === 'config/value/write') {
      writes.push(request.params)
      if (holdWrites) waiting.push(entry)
      else acceptWrite(entry)
    } else if (request.method === 'config/read' && failReads) respond(entry, null, 'Synthetic readback unavailable')
    else respond(entry, request.method === 'config/read' ? { config: { ...config }, origins: {}, layers: [] }
      : request.method === 'configRequirements/read' ? { requirements: null } : { data: [], nextCursor: null })
  } } })
  return { server, calls, waiting, writes, holdWrites: value => { holdWrites = value }, failReads: value => { failReads = value },
    release(failure) { const entry = waiting.shift(); assert.ok(entry, 'a held write exists'); acceptWrite(entry, failure) },
  }
}
try {
  await build({ configFile: false, root: process.cwd(), plugins: [vue(), tailwindcss()], build: {
    outDir: buildDir, emptyOutDir: true, rollupOptions: { input: { fixture: resolve('scripts/settings-context-menu-browser-fixture.html') } },
  } })
  browser = await chromium.launch({ headless: true })
  async function scenario(name, exercise, { width = 1280, height = 900, dark = false } = {}) {
    const api = fixture(); const context = await browser.newContext({ viewport: { width, height }, locale: 'en-US', serviceWorkers: 'block', colorScheme: dark ? 'dark' : 'light' })
    const page = await context.newPage(); const errors = []; const blocked = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => new URL(route.request().url()).origin === api.server.url.origin ? route.continue() : (blocked.push(route.request().url()), route.abort()))
    await page.routeWebSocket(/.*/, socket => {
      if (socket.url() === 'ws://' + api.server.url.host + '/codex-api/rpc') return void socket.connectToServer()
      blocked.push(socket.url()); return socket.close()
    })
    const dialog = page.locator('.settings-workspace')
    const confirmation = page.getByRole('dialog', { name: 'Discard changes?', exact: true })
    const approval = page.locator('.execution-settings-field select').nth(0)
    const sandbox = page.locator('.execution-settings-field select').nth(1)
    const web = page.locator('.web-search-settings-field select')
    const search = dialog.locator('.settings-search input')
    const nav = label => dialog.getByRole('button', { name: label, exact: true })
    const keep = () => confirmation.getByRole('button', { name: 'Keep editing', exact: true }).click()
    const discard = () => confirmation.getByRole('button', { name: 'Discard changes', exact: true }).click()
    const open = async (section = 'settings-general-section') => {
      await page.evaluate(sectionId => window.__settingsContextOpen(sectionId), section)
      if (section === 'settings-general-section') await expect(approval).toBeEnabled()
      else if (section === 'settings-configuration-section') await expect(web).toBeEnabled()
      else await expect(dialog).toBeVisible()
    }
    const barrier = () => page.evaluate(async () => { await window.__settingsContextBarrier(); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))) })
    try {
      await page.goto(api.server.url.origin + '/scripts/settings-context-menu-browser-fixture.html')
      await page.waitForFunction(() => document.documentElement.dataset.fixtureReady === 'true')
      await page.evaluate(enabled => document.documentElement.classList.toggle('dark', enabled), dark)
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains('dark')), dark)
      await exercise({ page, api, dialog, confirmation, approval, sandbox, web, search, nav, keep, discard, open, barrier })
      assert.deepEqual(errors, []); assert.deepEqual(blocked, [])
      report.push({ name, passed: true, writes: api.writes.length, errors, blocked }); console.log(name + ': pass')
    } catch (error) {
      report.push({ name, passed: false, error: String(error), errors, blocked })
      await page.screenshot({ path: '/tmp/codes-next4-settings-navigation-failure.png', fullPage: true }).catch(() => {})
      throw error
    } finally { await context.close(); api.server.stop(true) }
  }

  await scenario('execution section navigation retains draft until explicit discard', async ({ page, api, approval, nav, confirmation, keep, discard, open }) => {
    await open(); await approval.selectOption('never'); await nav('Appearance').click()
    await expect(confirmation).toBeVisible(); await expect(approval).toHaveValue('never')
    await expect(confirmation.getByRole('button', { name: 'Keep editing' })).toBeFocused()
    await keep(); await expect(approval).toHaveValue('never'); await expect(nav('Appearance')).toBeFocused()
    await nav('General').click(); await expect(confirmation).toHaveCount(0)
    await nav('Appearance').click(); await discard(); await expect(page.locator('#settings-appearance-section')).toBeVisible()
    await nav('General').click(); await expect(approval).toHaveValue('on-request'); assert.equal(api.writes.length, 0)
  })
  await scenario('web search navigation preserves query and query-first Escape', async ({ page, api, dialog, web, search, confirmation, keep, discard, open }) => {
    await open('settings-configuration-section'); await web.selectOption('live'); await search.fill('Appearance'); await search.press('Enter')
    await expect(confirmation).toBeVisible(); await expect(web).toHaveValue('live'); await keep(); await expect(search).toHaveValue('Appearance')
    await web.focus(); await page.keyboard.press('Escape'); await expect(search).toHaveValue(''); await expect(confirmation).toHaveCount(0); await expect(dialog).toBeVisible()
    await search.fill('Appearance'); await search.press('Enter'); await discard(); await expect(page.locator('#settings-appearance-section')).toBeVisible(); assert.equal(api.writes.length, 0)
  })
  await scenario('settings search Enter respects IME and processed keyboard events', async ({ page, search, approval, confirmation, open }) => {
    await open(); await approval.selectOption('never'); await search.fill('Appearance'); await search.focus()
    for (const keyState of [{ isComposing: true }, { keyCode: 229 }, { preventBefore: true }]) {
      const outcome = await search.evaluate((input, keyState) => {
        const { preventBefore, ...init } = keyState
        const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })
        if (preventBefore) event.preventDefault()
        input.dispatchEvent(event)
        return { prevented: event.defaultPrevented, focused: document.activeElement === input }
      }, keyState)
      assert.equal(outcome.prevented, Boolean(keyState.preventBefore), 'unowned IME/processed Enter remains unprevented by Settings')
      assert.equal(outcome.focused, true, 'unowned Enter keeps the search input focused')
      await expect(confirmation).toHaveCount(0); await expect(page.locator('#settings-general-section')).toBeVisible()
      await expect(approval).toHaveValue('never')
    }
    await search.press('Enter'); await expect(confirmation).toBeVisible(); await expect(approval).toHaveValue('never')
  })
  await scenario('Back and Escape retain draft and discard closes once', async ({ page, dialog, approval, nav, confirmation, keep, discard, open }) => {
    await open(); await approval.selectOption('never'); await nav('Back to app').click(); await expect(confirmation).toBeVisible(); await keep()
    await approval.focus(); await page.keyboard.press('Escape'); await expect(confirmation).toBeVisible(); await page.keyboard.press('Escape')
    await expect(confirmation).toHaveCount(0); await expect(approval).toHaveValue('never'); await expect(approval).toBeFocused()
    await page.keyboard.press('Escape'); await discard(); await expect(dialog).toHaveCount(0)
    await page.locator('.sidebar-settings-button').click(); await expect(approval).toHaveValue('on-request'); await expect(confirmation).toHaveCount(0)
  })
  await scenario('backdrops retain draft until explicit discard', async ({ page, dialog, approval, confirmation, discard, open }) => {
    await open(); await approval.selectOption('never')
    await page.locator('.settings-modal-layer').click({ position: { x: 2, y: 2 } }); await expect(confirmation).toBeVisible()
    await confirmation.click({ position: { x: -4, y: -4 }, force: true }); await expect(confirmation).toHaveCount(0)
    await expect(approval).toHaveValue('never'); await expect(dialog).toBeVisible()
    await page.locator('.settings-modal-layer').click({ position: { x: 2, y: 2 } }); await discard(); await expect(dialog).toHaveCount(0)
  })
  await scenario('custom Close settings and exposed close use draft guard', async ({ page, api, dialog, web, confirmation, keep, discard, open }) => {
    await open('settings-configuration-section'); await web.selectOption('live')
    await page.locator('#settings-configuration-heading').click({ button: 'right' })
    await page.locator('.context-action-menu [data-action="app-close-settings"]').click()
    await expect(confirmation).toBeVisible(); await keep(); await expect(web).toHaveValue('live')
    await page.evaluate(() => window.__settingsContextRequestClose()); await discard(); await expect(dialog).toHaveCount(0); assert.equal(api.writes.length, 0)
  })
  await scenario('clean reverted and autosaved preferences leave directly', async ({ page, approval, sandbox, nav, confirmation, open }) => {
    await open(); await approval.selectOption('never'); await approval.selectOption('on-request'); await nav('Appearance').click()
    await expect(page.locator('#settings-appearance-section')).toBeVisible(); await expect(confirmation).toHaveCount(0)
    await nav('General').click(); await expect(approval).toBeEnabled(); await sandbox.selectOption('danger-full-access')
    const fullAccess = page.locator('.permission-confirm'); await expect(fullAccess).toBeVisible(); await page.keyboard.press('Escape')
    await expect(fullAccess).toHaveCount(0); await expect(confirmation).toHaveCount(0); await expect(sandbox).toHaveValue('workspace-write')
    await nav('Appearance').click(); await page.getByRole('combobox', { name: 'Theme', exact: true }).selectOption('dark'); await nav('Back to app').click()
    await expect(page.locator('.settings-workspace')).toHaveCount(0); await expect(confirmation).toHaveCount(0)
  })
  await scenario('nested Full Access menu and IME Escape preserve owner', async ({ page, dialog, approval, sandbox, confirmation, open }) => {
    await open(); await approval.selectOption('never'); await sandbox.selectOption('danger-full-access')
    await expect(page.locator('.permission-confirm')).toBeVisible(); await page.keyboard.press('Escape')
    await expect(page.locator('.permission-confirm')).toHaveCount(0); await expect(confirmation).toHaveCount(0); await expect(approval).toHaveValue('never')
    await page.locator('#settings-general-heading').click({ button: 'right' }); await expect(page.locator('.context-action-menu')).toBeVisible(); await page.keyboard.press('Escape')
    await expect(page.locator('.context-action-menu')).toHaveCount(0); await expect(confirmation).toHaveCount(0); await expect(dialog).toBeVisible()
    for (const extra of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { ctrlKey: true }]) {
      await approval.evaluate((element, extra) => element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...extra })), extra)
      await expect(confirmation).toHaveCount(0)
    }
  })
  for (const form of ['execution', 'web']) {
    await scenario(form + ' pending Save finishes before requested navigation', async ({ page, api, approval, sandbox, web, nav, confirmation, open, barrier }) => {
      await open(form === 'execution' ? 'settings-general-section' : 'settings-configuration-section')
      const field = form === 'execution' ? approval : web; await field.selectOption(form === 'execution' ? 'never' : 'live')
      if (form === 'execution') await sandbox.selectOption('read-only')
      api.holdWrites(true); await page.locator(form === 'execution' ? '.execution-settings-save' : '.web-search-settings-save').click()
      await expect.poll(() => api.waiting.length).toBe(1); await nav('Appearance').click(); await expect(confirmation).toBeVisible()
      await expect(confirmation.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled()
      await expect(confirmation).toContainText('A change is still being saved.')
      api.holdWrites(false); api.release(); await barrier()
      await expect(page.locator('#settings-appearance-section')).toBeVisible(); await expect(confirmation).toHaveCount(0)
      assert.equal(api.writes.length, form === 'execution' ? 2 : 1)
    })
    await scenario(form + ' explicit Discard leaves a pending Save and suppresses later work', async ({ page, api, approval, sandbox, web, nav, confirmation, discard, open, barrier }) => {
      await open(form === 'execution' ? 'settings-general-section' : 'settings-configuration-section')
      const field = form === 'execution' ? approval : web; await field.selectOption(form === 'execution' ? 'never' : 'live')
      if (form === 'execution') await sandbox.selectOption('read-only')
      api.holdWrites(true); await page.locator(form === 'execution' ? '.execution-settings-save' : '.web-search-settings-save').click()
      await expect.poll(() => api.waiting.length).toBe(1); await nav('Appearance').click(); await expect(confirmation).toBeVisible()
      await expect(confirmation).toContainText('Changes already sent may still be saved.')
      await discard(); await expect(page.locator('#settings-appearance-section')).toBeVisible(); await expect(confirmation).toHaveCount(0)
      const readsBefore = api.calls.filter(call => call.method === 'config/read' || call.method === 'configRequirements/read').length
      api.release(); await barrier()
      assert.equal(api.writes.length, 1, 'explicit departure stops unsent fields but permits accepted first write')
      assert.equal(api.calls.filter(call => call.method === 'config/read' || call.method === 'configRequirements/read').length, readsBefore, 'disposed save never reads back into another section')
      await expect(page.locator('.execution-settings-message--success, .web-search-settings-success')).toHaveCount(0)
      await expect(page.locator('#settings-appearance-section')).toBeVisible()
    })
    await scenario(form + ' rejected Save preserves draft and pending destination', async ({ page, api, approval, web, nav, confirmation, keep, discard, open, barrier }) => {
      await open(form === 'execution' ? 'settings-general-section' : 'settings-configuration-section')
      const field = form === 'execution' ? approval : web; await field.selectOption(form === 'execution' ? 'never' : 'live')
      api.holdWrites(true); await page.locator(form === 'execution' ? '.execution-settings-save' : '.web-search-settings-save').click()
      await expect.poll(() => api.waiting.length).toBe(1); await nav('Appearance').click(); await expect(confirmation).toBeVisible()
      api.release('Synthetic save rejected'); await barrier(); await expect(confirmation.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled()
      await keep(); await expect(field).toHaveValue(form === 'execution' ? 'never' : 'live')
      await expect(page.locator(form === 'execution' ? '.execution-settings-message--error' : '.web-search-settings-error')).toHaveText('Synthetic save rejected')
      await nav('Appearance').click(); await discard(); await expect(page.locator('#settings-appearance-section')).toBeVisible(); assert.equal(api.writes.length, 1)
    })
    await scenario(form + ' failed readback keeps draft confirmation without success', async ({ page, api, approval, web, nav, confirmation, keep, open, barrier }) => {
      await open(form === 'execution' ? 'settings-general-section' : 'settings-configuration-section')
      const field = form === 'execution' ? approval : web; await field.selectOption(form === 'execution' ? 'never' : 'live')
      api.holdWrites(true); await page.locator(form === 'execution' ? '.execution-settings-save' : '.web-search-settings-save').click()
      await expect.poll(() => api.waiting.length).toBe(1); await nav('Appearance').click(); await expect(confirmation).toBeVisible()
      api.failReads(true); api.holdWrites(false); api.release(); await barrier()
      await expect(confirmation.getByRole('button', { name: 'Discard changes', exact: true })).toBeEnabled(); await keep()
      await expect(page.locator(form === 'execution' ? '.execution-settings-message--error' : '.web-search-settings-error')).toHaveText('Synthetic readback unavailable')
      await expect(page.locator('.execution-settings-message--success, .web-search-settings-success')).toHaveCount(0)
      await nav('Appearance').click(); await expect(confirmation).toBeVisible(); assert.equal(api.writes.length, 1)
    })
  }
  await scenario('Keep editing cancels deferred navigation while Save continues', async ({ page, api, approval, nav, confirmation, keep, open, barrier }) => {
    await open(); await approval.selectOption('never'); api.holdWrites(true); await page.locator('.execution-settings-save').click(); await expect.poll(() => api.waiting.length).toBe(1)
    await nav('Appearance').click(); await expect(confirmation).toBeVisible(); await keep(); api.holdWrites(false); api.release(); await barrier()
    await expect(page.locator('.execution-settings-message--success')).toBeVisible(); await expect(approval).toHaveValue('never'); await expect(confirmation).toHaveCount(0)
    await nav('Appearance').click(); await expect(page.locator('#settings-appearance-section')).toBeVisible(); await expect(confirmation).toHaveCount(0)
  })
  await scenario('external close clears pending destination before reopening', async ({ page, api, approval, nav, confirmation, open, barrier }) => {
    await open(); await approval.selectOption('never'); api.holdWrites(true); await page.locator('.execution-settings-save').click(); await expect.poll(() => api.waiting.length).toBe(1)
    await nav('Appearance').click(); await expect(confirmation).toBeVisible()
    await page.evaluate(() => window.__settingsContextClose()); await expect(page.locator('.settings-workspace')).toHaveCount(0); await expect(confirmation).toHaveCount(0)
    await page.locator('.sidebar-settings-button').click(); await expect(approval).toBeEnabled(); await expect(approval).toHaveValue('on-request')
    await approval.selectOption('untrusted'); const readsBefore = api.calls.filter(call => call.method === 'config/read').length
    api.release(); await barrier(); await expect(approval).toHaveValue('untrusted'); await expect(confirmation).toHaveCount(0)
    assert.equal(api.calls.filter(call => call.method === 'config/read').length, readsBefore, 'old save must not refresh the reopened panel')
    await expect(page.locator('#settings-general-section')).toBeVisible()
  })
  for (const [name, options] of [['desktop dark', { dark: true }], ['mobile light', { width: 390, height: 844 }], ['mobile dark', { width: 320, height: 568, dark: true }]]) {
    await scenario(name + ' confirmation fits and traps keyboard focus', async ({ page, approval, nav, confirmation, keep, open }) => {
      await open(); await approval.selectOption('never'); await nav('Appearance').click(); await expect(confirmation).toBeVisible()
      const bounds = await confirmation.boundingBox(); const viewport = page.viewportSize(); assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width + 1 && bounds.y + bounds.height <= viewport.height + 1)
      for (let n = 0; n < 4; n++) { await page.keyboard.press(n < 2 ? 'Tab' : 'Shift+Tab'); assert.equal(await confirmation.evaluate(element => element.contains(document.activeElement)), true) }
      await page.screenshot({ path: '/tmp/codes-next4-settings-navigation-' + name.replaceAll(' ', '-') + '.png', fullPage: true })
      await keep(); await expect(approval).toHaveValue('never')
    }, options)
  }
} finally {
  try { await browser?.close() } finally {
    rmSync(buildDir, { recursive: true, force: true })
    const sourceAfter = fingerprint(); const stable = JSON.stringify(sourceBefore) === JSON.stringify(sourceAfter)
    writeFileSync(reportPath, JSON.stringify({ scenarios: report, sourceBefore, sourceAfter, sourceStable: stable }, null, 2) + '\n')
    console.log(JSON.stringify({ report: reportPath, scenarios: report.length, allPassed: report.length > 0 && report.every(result => result.passed), sourceStable: stable }))
    assert.equal(stable, true, 'tested source must remain frozen during browser acceptance')
  }
}
