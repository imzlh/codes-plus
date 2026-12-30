import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium, expect } from '@playwright/test'
const buildDir = mkdtempSync(tmpdir() + '/codes-settings-config-')
const report = []
const configA = { approval_policy: 'on-request', sandbox_mode: 'workspace-write', sandbox_workspace_write: { network_access: true }, web_search: 'cached' }
const configB = { approval_policy: 'never', sandbox_mode: 'read-only', sandbox_workspace_write: { network_access: false }, web_search: 'live' }
function fixture() {
  const calls = []; const waiting = []; const writes = []
  let holdReads = false; let holdWrites = false; let failReads = false; let config = { ...configA }
  const respond = (entry, value, failure = false) => entry.socket.send(JSON.stringify({ jsonrpc: '2.0', id: entry.request.id,
    ...(failure ? { error: { code: -32000, message: value } } : { result: value }),
  }))
  const readResult = request => request.method === 'configRequirements/read' ? { requirements: null }
    : { config: request.params.cwd === '/project-b' ? { ...configB } : { ...config }, origins: {}, layers: [] }
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0,
    fetch(request, service) {
      const path = new URL(request.url).pathname
      if (path === '/codex-api/rpc' && service.upgrade(request)) return
      const file = resolve(buildDir, '.' + path)
      return file.startsWith(buildDir + '/') ? new Response(Bun.file(file)) : new Response(null, { status: 404 })
    }, websocket: { message(socket, raw) {
      const request = JSON.parse(raw.toString()); const entry = { socket, request }; calls.push(request)
      if (request.method === 'config/value/write') {
        writes.push(request.params)
        if (holdWrites) waiting.push(entry)
        else { config = { ...config, [request.params.keyPath]: request.params.value }; respond(entry, {}) }
      } else if (request.method === 'mock/settings/barrier') respond(entry, {})
      else if (holdReads) waiting.push(entry)
      else if (request.method === 'config/read' && failReads) respond(entry, 'Synthetic readback unavailable', true)
      else respond(entry, readResult(request))
    } },
  })
  return { server, calls, writes, waiting,
    holdReads: value => { holdReads = value }, holdWrites: value => { holdWrites = value }, failReads: value => { failReads = value },
    resolve(entry, configOverride) {
      const index = waiting.indexOf(entry); if (index >= 0) waiting.splice(index, 1)
      if (entry.request.method === 'config/value/write') { config = { ...config, [entry.request.params.keyPath]: entry.request.params.value }; respond(entry, {}) }
      else respond(entry, configOverride && entry.request.method === 'config/read' ? { config: configOverride, origins: {}, layers: [] } : readResult(entry.request))
    },
  }
}
let browser
try {
  await build({ configFile: false, root: process.cwd(), plugins: [vue(), tailwindcss()], build: {
    outDir: buildDir, emptyOutDir: true,
    rollupOptions: { input: { fixture: resolve('scripts/settings-config-lifecycle-browser-fixture.html') } },
  } })
  browser = await chromium.launch({ headless: true })
  async function scenario(name, panels, exercise) {
    const api = fixture(); const context = await browser.newContext({ locale: 'en-US', serviceWorkers: 'block' }); const page = await context.newPage()
    const errors = []; const blocked = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === api.server.url.origin) return route.continue()
      blocked.push(route.request().url()); return route.abort()
    })
    await page.routeWebSocket(/.*/, socket => {
      if (socket.url() === 'ws://' + api.server.url.host + '/codex-api/rpc') return void socket.connectToServer()
      blocked.push(socket.url()); return socket.close()
    })
    const controls = {
      approval: page.locator('.execution-settings-field select').nth(0), sandbox: page.locator('.execution-settings-field select').nth(1),
      network: page.locator('.execution-settings-field select').nth(2), web: page.locator('.web-search-settings-field select'),
      executionSave: page.locator('.execution-settings-save'), webSave: page.locator('.web-search-settings-save'),
    }
    try {
      await exercise({ page, api, ...controls, open: () => page.goto(api.server.url.origin + '/scripts/settings-config-lifecycle-browser-fixture.html?panels=' + panels) })
      assert.deepEqual(errors, []); assert.deepEqual(blocked, [])
      report.push({ name, passed: true, writes: api.writes.length, errors, blocked }); console.log(name + ': pass')
    } catch (error) { report.push({ name, passed: false, error: String(error), errors, blocked }); throw error }
    finally { await context.close(); api.server.stop(true) }
  }
  // The barrier receipt uses the same ordered WebSocket after released replies,
  // so an absence check cannot pass before an old settings reply is processed.
  const frames = page => page.evaluate(async () => {
    await window.settingsConfigFixture.barrier()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  await scenario('old project responses cannot overwrite current controls', 'both', async ({ page, api, open, approval, sandbox, web }) => {
    api.holdReads(true); await open(); await expect.poll(() => api.waiting.length).toBe(4); const old = [...api.waiting]
    api.holdReads(false); await page.evaluate(() => window.settingsConfigFixture.cwd('/project-b'))
    await expect(approval).toHaveValue('never'); await expect(sandbox).toHaveValue('read-only'); await expect(web).toHaveValue('live')
    old.forEach(entry => api.resolve(entry, configA)); await frames(page)
    await expect(approval).toHaveValue('never'); await expect(sandbox).toHaveValue('read-only'); await expect(web).toHaveValue('live')
    await expect(approval).toBeEnabled(); await expect(web).toBeEnabled()
  })
  await scenario('older completion cannot finish newer loading or same-project return', 'both', async ({ page, api, open, approval, web }) => {
    api.holdReads(true); await open(); await expect.poll(() => api.waiting.length).toBe(4); const first = [...api.waiting]
    await page.evaluate(() => window.settingsConfigFixture.cwd('/project-b')); await expect.poll(() => api.waiting.length).toBe(8); const second = api.waiting.slice(4)
    await page.evaluate(() => window.settingsConfigFixture.cwd('/project-a')); await expect.poll(() => api.waiting.length).toBe(12); const third = api.waiting.slice(8)
    first.forEach(entry => api.resolve(entry, configB)); second.forEach(entry => api.resolve(entry, configB)); await frames(page)
    await expect(approval).toBeDisabled(); await expect(web).toBeDisabled()
    third.forEach(entry => api.resolve(entry, configA))
    await expect(approval).toBeEnabled(); await expect(web).toBeEnabled(); await expect(approval).toHaveValue('on-request'); await expect(web).toHaveValue('cached')
  })
  for (const panels of ['execution', 'web']) {
    await scenario(panels + ' accepted write with failed readback has no success claim', panels, async ({ page, api, open, approval, web, executionSave, webSave }) => {
      await open(); const field = panels === 'execution' ? approval : web
      await expect(field).toBeEnabled(); await field.selectOption(panels === 'execution' ? 'never' : 'live')
      api.failReads(true); await (panels === 'execution' ? executionSave : webSave).click()
      const error = page.locator(panels === 'execution' ? '.execution-settings-message--error' : '.web-search-settings-error')
      await expect(error).toHaveText('Synthetic readback unavailable')
      await expect(page.locator('.execution-settings-message--success, .web-search-settings-success')).toHaveCount(0)
      await expect(page.locator('#settings-updated')).toHaveText('[]'); assert.equal(api.writes.length, 1)
      api.failReads(false); await page.getByRole('button', { name: 'Reload', exact: true }).click()
      await expect(field).toBeEnabled(); await expect(field).toHaveValue(panels === 'execution' ? 'never' : 'live'); await expect(error).toHaveCount(0)
    })
    await scenario(panels + ' late save cannot update next project', panels, async ({ page, api, open, approval, sandbox, web, executionSave, webSave }) => {
      await open(); const field = panels === 'execution' ? approval : web
      await expect(field).toBeEnabled(); await field.selectOption(panels === 'execution' ? 'never' : 'live')
      if (panels === 'execution') await sandbox.selectOption('read-only')
      api.holdWrites(true); await (panels === 'execution' ? executionSave : webSave).click(); await expect.poll(() => api.writes.length).toBe(1); const oldWrite = api.waiting[0]
      await page.evaluate(() => window.settingsConfigFixture.cwd('/project-b')); await expect(field).toBeEnabled(); await expect(field).toHaveValue(panels === 'execution' ? 'never' : 'live')
      const readsBeforeReceipt = api.calls.filter(call => call.method === 'config/read').length
      api.resolve(oldWrite); await frames(page)
      assert.equal(api.writes.length, 1, 'invalidated save must not submit remaining stale draft')
      assert.equal(api.calls.filter(call => call.method === 'config/read').length, readsBeforeReceipt, 'old save cannot refresh the new project')
      await expect(page.locator('.execution-settings-message--success, .web-search-settings-success')).toHaveCount(0); await expect(page.locator('#settings-updated')).toHaveText('[]'); await expect(field).toBeEnabled()
    })
    await scenario(panels + ' unmounted save cannot update same-project replacement', panels, async ({ page, api, open, approval, sandbox, network, web, executionSave, webSave }) => {
      await open(); const field = panels === 'execution' ? approval : web
      await expect(field).toBeEnabled(); await field.selectOption(panels === 'execution' ? 'never' : 'live')
      if (panels === 'execution') { await sandbox.selectOption('read-only'); await network.selectOption('block') }
      api.holdWrites(true); await (panels === 'execution' ? executionSave : webSave).click()
      await expect.poll(() => api.writes.length).toBe(1); const oldWrite = api.waiting[0]
      await page.evaluate(() => window.settingsConfigFixture.show(false)); await expect(field).toHaveCount(0)
      await page.evaluate(() => window.settingsConfigFixture.show(true)); await expect(field).toBeEnabled()
      await expect(field).toHaveValue(panels === 'execution' ? 'on-request' : 'cached')
      await field.selectOption(panels === 'execution' ? 'untrusted' : 'disabled')
      const readsBeforeReceipt = api.calls.filter(call => call.method === 'config/read' || call.method === 'configRequirements/read').length
      // The first user-global write may already be accepted; disposal only
      // prevents later stale writes, readback and local completion effects.
      api.resolve(oldWrite); await frames(page)
      assert.equal(api.writes.length, 1, 'unmounted save must not submit remaining stale fields')
      assert.equal(api.calls.filter(call => call.method === 'config/read' || call.method === 'configRequirements/read').length, readsBeforeReceipt, 'unmounted save must not request readback')
      await expect(field).toHaveValue(panels === 'execution' ? 'untrusted' : 'disabled'); await expect(field).toBeEnabled()
      if (panels === 'execution') { await expect(sandbox).toHaveValue('workspace-write'); await expect(network).toHaveValue('allow') }
      await expect(page.locator('.execution-settings-message--success, .web-search-settings-success')).toHaveCount(0)
      await expect(page.locator('.execution-settings-message--error, .web-search-settings-error')).toHaveCount(0)
      await expect(page.locator('#settings-updated')).toHaveText('[]')
    })
    await scenario(panels + ' normal save confirms latest effective value', panels, async ({ page, api, open, approval, sandbox, web, executionSave, webSave }) => {
      await open(); const field = panels === 'execution' ? approval : web
      await expect(field).toBeEnabled(); await field.selectOption(panels === 'execution' ? 'never' : 'live'); if (panels === 'execution') await sandbox.selectOption('read-only')
      await (panels === 'execution' ? executionSave : webSave).click()
      await expect(page.locator(panels === 'execution' ? '.execution-settings-message--success' : '.web-search-settings-success')).toHaveText(panels === 'execution' ? 'Execution settings saved.' : 'Web search settings saved.')
      await expect(field).toBeEnabled(); assert.equal(api.writes.length, panels === 'execution' ? 2 : 1)
      await expect(page.locator('#settings-updated')).toHaveText(panels === 'execution' ? '[]' : '[{"cwd":"/project-a","mode":"live"}]')
    })
  }
  await scenario('unmounted load cannot publish into replacement panels', 'both', async ({ page, api, open, approval, web }) => {
    api.holdReads(true); await open(); await expect.poll(() => api.waiting.length).toBe(4); const old = [...api.waiting]
    await page.evaluate(() => window.settingsConfigFixture.show(false)); await expect(approval).toHaveCount(0)
    api.holdReads(false); await page.evaluate(() => { window.settingsConfigFixture.cwd('/project-b'); window.settingsConfigFixture.show(true) })
    await expect(approval).toHaveValue('never'); await expect(web).toHaveValue('live'); old.forEach(entry => api.resolve(entry, configA)); await frames(page)
    await expect(approval).toHaveValue('never'); await expect(web).toHaveValue('live'); await expect(page.locator('#settings-updated')).toHaveText('[]')
  })
} finally {
  try { await browser?.close() } finally {
    rmSync(buildDir, { recursive: true, force: true })
    const file = '/tmp/codes-next3-settings-config-browser-result.json'
    writeFileSync(file, JSON.stringify({ scenarios: report }, null, 2) + '\n')
    console.log(JSON.stringify({ report: file, scenarios: report.length, allPassed: report.length > 0 && report.every(result => result.passed) }))
  }
}
