import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium, expect } from '@playwright/test'

const buildDir = mkdtempSync(join(tmpdir(), 'codes-agent-panel-'))
const artifacts = resolve(process.env.CODES_AGENT_TEST_ARTIFACTS ?? '/tmp/codes-agent-panel-artifacts')
const reportFile = resolve(process.env.CODES_AGENT_TEST_REPORT ?? '/tmp/codes-agent-panel-browser.json')
mkdirSync(artifacts, { recursive: true })
const sources = ['src/components/content/AgentPanel.vue', 'src/components/content/FloatingDetailDialog.vue', 'src/components/content/ThreadPendingRequestPanel.vue', 'scripts/agent-panel-browser-fixture.html', 'scripts/agent-panel-browser-fixture.ts', 'scripts/test-agent-panel-browser.mjs']
const fingerprints = () => Object.fromEntries(sources.map(file => [file, createHash('sha256').update(readFileSync(file)).digest('hex')]))
const sourceBefore = fingerprints()
const scenarios = []
let browser
let server
try {
  await build({ configFile: false, root: process.cwd(), plugins: [vue(), tailwindcss()], build: {
    outDir: buildDir, emptyOutDir: true, rollupOptions: { input: { fixture: resolve('scripts/agent-panel-browser-fixture.html') } },
  } })
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    const file = resolve(buildDir, '.' + new URL(request.url).pathname)
    return file.startsWith(buildDir + '/') ? new Response(Bun.file(file)) : new Response(null, { status: 404 })
  } })
  browser = await chromium.launch({ headless: true })
  async function scenario(name, viewport, theme, exercise) {
    const context = await browser.newContext({ viewport, locale: 'en-US', colorScheme: theme, reducedMotion: 'reduce', serviceWorkers: 'block' })
    const page = await context.newPage()
    const errors = []; const blocked = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => {
      if (new URL(route.request().url()).origin === server.url.origin) return route.continue()
      blocked.push(route.request().url()); return route.abort()
    })
    await page.routeWebSocket(/.*/, socket => { blocked.push(socket.url()); return socket.close() })
    const result = { name, viewport, theme, passed: false, errors, blocked }
    scenarios.push(result)
    try {
      await page.goto(server.url.origin + '/scripts/agent-panel-browser-fixture.html')
      await page.evaluate(theme => { document.documentElement.style.colorScheme = theme; document.documentElement.classList.toggle('dark', theme === 'dark') }, theme)
      await exercise(page, result)
      assert.deepEqual(errors, []); assert.deepEqual(blocked, [])
      result.passed = true; console.log(name + ': pass')
    } catch (error) {
      result.error = String(error)
      await page.screenshot({ path: join(artifacts, name + '-failure.png') }).catch(() => {})
      throw error
    } finally { await context.close() }
  }
  const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const open = async page => { await page.locator('#open-agent').click(); await expect(page.getByRole('dialog', { name: 'Subagents' })).toBeVisible() }
  const state = (page, values) => page.evaluate(values => Object.assign(window.agentPanelFixture, values), values)
  const body = page => page.locator('.agent-panel-content')
  const send = page => page.getByRole('dialog').getByRole('button', { name: 'Send', exact: true })
  async function wheelToEnd(page) {
    const area = body(page); const bounds = await area.boundingBox(); assert.ok(bounds)
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + Math.min(200, bounds.height / 2))
    for (let index = 0; index < 8; index++) {
      await page.mouse.wheel(0, 700); await frames(page)
      if (await area.evaluate(node => node.scrollTop >= node.scrollHeight - node.clientHeight - 2)) return
    }
    throw new Error('Wheel never reached the end of the agent request content')
  }
  for (const [name, viewport, theme] of [
    ['long-input-desktop-light', { width: 1280, height: 900 }, 'light'],
    ['long-input-mobile-dark', { width: 390, height: 844 }, 'dark'],
    ['long-input-short-dark', { width: 1024, height: 480 }, 'dark'],
  ]) {
    await scenario(name, viewport, theme, async (page, result) => {
      await state(page, { requestKind: 'input', questionCount: 10 })
      const draft = page.locator('#parent-draft'); const draftBefore = await draft.inputValue()
      await open(page)
      const headerBefore = await page.locator('.agent-panel-heading').boundingBox(); const dialogBefore = await page.getByRole('dialog').boundingBox(); assert.ok(headerBefore && dialogBefore)
      assert.ok(dialogBefore.x > 0 && dialogBefore.y > 0 && dialogBefore.x + dialogBefore.width < viewport.width && dialogBefore.y + dialogBefore.height < viewport.height)
      const dimensions = await body(page).evaluate(node => ({ top: node.scrollTop, clientHeight: node.clientHeight, scrollHeight: node.scrollHeight, overflow: getComputedStyle(node).overflowY }))
      assert.equal(dimensions.overflow, 'auto'); assert.ok(dimensions.scrollHeight > dimensions.clientHeight)
      assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollTop), 0)
      await wheelToEnd(page)
      await expect(send(page)).toBeInViewport()
      assert.deepEqual(await page.locator('.agent-panel-heading').boundingBox(), headerBefore, 'scrolling the request keeps the heading and close button fixed')
      assert.equal(await page.getByRole('dialog').evaluate(node => node.scrollTop), 0, 'the dialog is not implicitly scrolled')
      await page.screenshot({ path: join(artifacts, name + '.png') })
      await page.getByRole('dialog').getByRole('textbox', { name: 'Other answer', exact: true }).last().fill('Keep this final detail')
      await send(page).click()
      await expect(page.locator('.agent-pending-request')).toHaveCount(0)
      const replies = await page.evaluate(() => window.agentPanelFixture.replies)
      assert.equal(replies.length, 1); assert.equal(replies[0].runtimeId, 'fixture-runtime'); assert.equal(Object.keys(replies[0].result.answers).length, 10)
      assert.deepEqual(replies[0].result.answers['question-9'].answers, ['Keep', 'Keep this final detail'])
      await expect(page.locator('.agent-transcript')).toContainText('I need a few details before continuing.')
      await page.getByRole('button', { name: 'Close subagents', exact: true }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0); await expect(draft).toHaveValue(draftBefore); await expect(page.locator('#open-agent')).toBeFocused()
      result.requestContent = dimensions
    })
  }
  await scenario('short-input-and-approval', { width: 1280, height: 900 }, 'light', async page => {
    await state(page, { requestKind: 'input', questionCount: 1 }); await open(page)
    await expect(send(page)).toBeInViewport(); await expect(page.locator('.agent-transcript')).toBeInViewport()
    await send(page).click(); await expect(page.locator('.agent-pending-request')).toHaveCount(0)
    await state(page, { requestKind: 'approval' }); await expect(page.getByRole('button', { name: 'Allow once', exact: true })).toBeInViewport()
    await page.locator('summary[aria-label="More approval options"]').click()
    const decision = page.getByRole('menuitem', { name: 'Allow for session', exact: true }); await expect(decision).toBeInViewport()
    const buttonBox = await decision.boundingBox(); const contentBox = await body(page).boundingBox(); assert.ok(buttonBox && contentBox)
    assert.ok(buttonBox.y >= contentBox.y && buttonBox.y + buttonBox.height <= contentBox.y + contentBox.height)
    await decision.click(); await expect(page.locator('.agent-pending-request')).toHaveCount(0)
    const replies = await page.evaluate(() => window.agentPanelFixture.replies); assert.equal(replies.length, 2); assert.equal(replies[1].result.decision, 'acceptForSession')
  })
  for (const [name, theme, viewport] of [['list-return-light', 'light', { width: 1280, height: 900 }], ['list-return-dark-mobile', 'dark', { width: 390, height: 844 }]]) {
    await scenario(name, viewport, theme, async (page, result) => {
      await state(page, { selected: '' }); await open(page)
      const list = page.locator('.agent-list'); const last = page.locator('.agent-list-row').last()
      await last.scrollIntoViewIfNeeded(); const before = await list.evaluate(node => node.scrollTop); assert.ok(before > 100)
      const id = await last.getAttribute('data-agent-id'); await last.click()
      await expect(page.locator('.agent-transcript')).toBeVisible(); await page.getByRole('button', { name: 'Back to subagents', exact: true }).click()
      await expect(page.locator('.agent-list-row[data-agent-id="' + id + '"]')).toBeFocused()
      assert.ok(Math.abs((await list.evaluate(node => node.scrollTop)) - before) < 2, 'return retains list reading offset')
      await page.screenshot({ path: join(artifacts, name + '.png') })
      result.listTopBefore = before; result.listTopAfter = await list.evaluate(node => node.scrollTop)
    })
  }
  await scenario('list-return-removed-row-and-focus-ownership', { width: 1280, height: 900 }, 'light', async page => {
    await state(page, { selected: '' }); await open(page)
    await page.locator('.agent-list-row').last().click()
    await state(page, { removedAgent: 'child-fixture-44' })
    await page.getByRole('button', { name: 'Back to subagents', exact: true }).click()
    await expect(page.locator('.agent-list-row').last()).toBeFocused()
    await page.locator('.agent-list-row').last().click()
    const close = page.getByRole('button', { name: 'Close subagents', exact: true })
    await page.evaluate(() => { window.agentPanelFixture.selected = ''; document.querySelector('.agent-panel-close').focus() })
    await expect(page.locator('.agent-list')).toBeVisible(); await expect(close).toBeFocused()
    await page.evaluate(() => { window.agentPanelFixture.parentId = 'another-parent'; window.agentPanelFixture.failed = true })
    await frames(page); await expect(close).toBeFocused()
  })
  await scenario('transcript-independent-scroll-and-escape', { width: 1280, height: 900 }, 'dark', async page => {
    await state(page, { longTranscript: true }); await open(page)
    const transcript = page.locator('.agent-transcript .conversation-list')
    await expect.poll(() => transcript.evaluate(node => node.scrollTop)).toBeGreaterThan(1000)
    const bounds = await transcript.boundingBox(); assert.ok(bounds)
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2); await page.mouse.wheel(0, -600); await frames(page)
    const top = await transcript.evaluate(node => node.scrollTop); assert.ok(top > 0)
    assert.equal(await body(page).evaluate(node => node.scrollTop), 0)
    await page.keyboard.press('Escape'); await expect(page.getByRole('dialog')).toHaveCount(0); await expect(page.locator('#open-agent')).toBeFocused()
    await open(page); await expect.poll(() => transcript.evaluate((node, savedTop) => Math.abs(node.scrollTop - savedTop), top)).toBeLessThan(2)
    assert.equal(await body(page).evaluate(node => node.scrollTop), 0)
  })
} finally {
  try { await browser?.close(); server?.stop(true) } finally {
    rmSync(buildDir, { recursive: true, force: true })
    const sourceAfter = fingerprints(); const sourceStable = JSON.stringify(sourceBefore) === JSON.stringify(sourceAfter)
    writeFileSync(reportFile, JSON.stringify({ scenarios, sourceBefore, sourceAfter, sourceStable, artifacts }, null, 2) + '\n')
    if (!sourceStable) process.exitCode = 1
    console.log(JSON.stringify({ report: reportFile, scenarios: scenarios.length, allPassed: scenarios.length > 0 && scenarios.every(row => row.passed), sourceStable }))
  }
}
