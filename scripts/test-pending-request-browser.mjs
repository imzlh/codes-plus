import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium, expect } from '@playwright/test'

const buildDir = mkdtempSync(join(tmpdir(), 'codes-pending-request-'))
const artifacts = resolve(process.env.CODES_PENDING_REQUEST_ARTIFACTS ?? '/tmp/codes-pending-request-artifacts')
const reportFile = resolve(process.env.CODES_PENDING_REQUEST_REPORT ?? '/tmp/codes-pending-request-browser.json')
mkdirSync(artifacts, { recursive: true })
const sources = ['src/components/content/ThreadPendingRequestPanel.vue', 'src/styles/tokens.css', 'scripts/pending-request-browser-fixture.html', 'scripts/pending-request-browser-fixture.ts', 'scripts/test-pending-request-browser.mjs']
const fingerprint = () => Object.fromEntries(sources.map(file => [file, createHash('sha256').update(readFileSync(file)).digest('hex')]))
const sourceBefore = fingerprint()
const scenarios = []
let browser
let server

function contrastRatio(background, foreground) {
  const luminance = value => {
    const match = /^rgba?\(([^)]+)\)$/u.exec(value)
    assert.ok(match, `Expected a computed RGB color, got ${value}`)
    const [red, green, blue] = match[1].split(',').slice(0, 3).map(channel => Number(channel.trim()) / 255)
      .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }
  const first = luminance(background); const second = luminance(foreground)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

async function assertPrimaryContrast(page, foregroundSelector, baseSelector, overlaySelector, name) {
  const colors = await page.evaluate(({ foregroundSelector, baseSelector, overlaySelector }) => ({
    foreground: getComputedStyle(document.querySelector(foregroundSelector)).color,
    base: getComputedStyle(document.querySelector(baseSelector)).backgroundColor,
    overlay: getComputedStyle(document.querySelector(overlaySelector)).backgroundColor,
  }), { foregroundSelector, baseSelector, overlaySelector })
  const parse = value => {
    const match = /^rgba?\(([^)]+)\)$/u.exec(value)
    if (!match) throw new Error(`Expected computed RGB color, got ${value}`)
    const values = match[1].split(',').map(part => Number(part.trim()))
    return { rgb: values.slice(0, 3), alpha: values[3] ?? 1 }
  }
  const base = parse(colors.base); const overlay = parse(colors.overlay)
  const background = overlay.alpha === 0 ? base.rgb
    : overlay.alpha === 1 ? overlay.rgb
      : overlay.rgb.map((channel, index) => Math.round(channel * overlay.alpha + base.rgb[index] * (1 - overlay.alpha)))
  const rgb = value => `rgb(${value.join(', ')})`
  const ratio = contrastRatio(rgb(background), colors.foreground)
  assert.ok(ratio >= 4.5, `${name} contrast is ${ratio.toFixed(2)}:1 (${colors.foreground} on ${rgb(background)})`)
  return { foreground: colors.foreground, background: rgb(background), ratio }
}

try {
  await build({ configFile: false, root: process.cwd(), plugins: [vue(), tailwindcss()], build: {
    outDir: buildDir, emptyOutDir: true, rollupOptions: { input: { fixture: resolve('scripts/pending-request-browser-fixture.html') } },
  } })
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch(request) {
    const file = resolve(buildDir, '.' + new URL(request.url).pathname)
    return file.startsWith(buildDir + '/') ? new Response(Bun.file(file)) : new Response(null, { status: 404 })
  } })
  browser = await chromium.launch({ headless: true })
  const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const setRequest = (page, kind) => page.evaluate(kind => {
    window.pendingRequestFixture.kind = kind
    window.pendingRequestFixture.requestId++
    window.pendingRequestFixture.replies = []
  }, kind)
  const replies = page => page.evaluate(() => window.pendingRequestFixture.replies)
  for (const [name, viewport, theme] of [
    ['desktop-light', { width: 1280, height: 900 }, 'light'],
    ['desktop-dark', { width: 1280, height: 900 }, 'dark'],
    ['mobile-light', { width: 390, height: 844 }, 'light'],
    ['mobile-dark', { width: 390, height: 844 }, 'dark'],
    ['narrow-light', { width: 320, height: 680 }, 'light'],
    ['narrow-dark', { width: 320, height: 680 }, 'dark'],
  ]) {
    const context = await browser.newContext({ viewport, locale: 'en-US', colorScheme: theme, reducedMotion: 'reduce', serviceWorkers: 'block' })
    const page = await context.newPage(); const errors = [], blocked = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route('**/*', route => new URL(route.request().url()).origin === server.url.origin ? route.continue() : (blocked.push(route.request().url()), route.abort()))
    await page.routeWebSocket(/.*/, socket => { blocked.push(socket.url()); return socket.close() })
    const result = { name, viewport, theme, passed: false, errors, blocked, captures: [] }
    scenarios.push(result)
    const capture = async kind => {
      await frames(page)
      const metrics = await page.evaluate(() => {
        const el = document.querySelector('.thread-pending-request-shell'); const title = document.querySelector('.thread-pending-request-title')
        const style = getComputedStyle(el); const box = el.getBoundingClientRect()
        return { background: style.backgroundColor, color: style.color, borderColor: style.borderColor, radius: style.borderRadius,
          shadow: style.boxShadow, titleSize: getComputedStyle(title).fontSize, x: box.x, right: box.right,
          primaryBackground: getComputedStyle(document.querySelector('.thread-pending-request-allow-split, .thread-pending-request-primary')).backgroundColor,
          questionBackground: document.querySelector('.thread-pending-request-question') ? getComputedStyle(document.querySelector('.thread-pending-request-question')).backgroundColor : null,
          documentWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth }
      })
      assert.equal(metrics.background, theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(33, 33, 33)', 'card surface follows the active theme')
      assert.equal(metrics.color, theme === 'light' ? 'rgb(26, 28, 31)' : 'rgb(220, 220, 220)', 'card text follows the active theme')
      assert.equal(metrics.shadow, 'none'); assert.equal(metrics.titleSize, '14px')
      assert.ok(metrics.x >= 0 && metrics.right <= viewport.width && metrics.documentWidth <= viewport.width, 'card and content fit the viewport')
      if (kind !== 'approval') assert.equal(metrics.questionBackground, 'rgba(0, 0, 0, 0)', 'questions do not add nested opaque cards')
      const screenshot = join(artifacts, name + '-' + kind + '.png')
      await page.screenshot({ path: screenshot, fullPage: true })
      result.captures.push({ kind, metrics, screenshot })
    }
    try {
      await page.goto(server.url.origin + '/scripts/pending-request-browser-fixture.html?theme=' + theme)
      await page.locator('.thread-pending-request-shell').waitFor()
      await capture('approval')
      const allow = page.getByRole('button', { name: 'Allow once', exact: true })
      const summary = page.locator('.thread-pending-request-allow-menu > summary')
      result.approvalTextContrast = await assertPrimaryContrast(page, '.thread-pending-request-allow', '.thread-pending-request-allow-split', '.thread-pending-request-allow', 'Approval button')
      result.approvalMenuTextContrast = await assertPrimaryContrast(page, '.thread-pending-request-allow-menu > summary', '.thread-pending-request-allow-split', '.thread-pending-request-allow-menu > summary', 'Approval menu button')
      await allow.hover()
      result.approvalHoverContrast = await assertPrimaryContrast(page, '.thread-pending-request-allow', '.thread-pending-request-allow-split', '.thread-pending-request-allow', 'Approval button hover')
      await summary.hover()
      result.approvalMenuHoverContrast = await assertPrimaryContrast(page, '.thread-pending-request-allow-menu > summary', '.thread-pending-request-allow-split', '.thread-pending-request-allow-menu > summary', 'Approval menu hover')
      await allow.focus(); await expect(allow).toBeFocused(); await page.keyboard.press('Enter')
      assert.deepEqual(await replies(page), [{ id: 1, runtimeId: 'pending-fixture-runtime', result: { decision: 'accept' } }])
      await setRequest(page, 'approval')
      await page.locator('summary[aria-label="More approval options"]').click()
      await page.getByRole('menuitem', { name: 'Allow for session', exact: true }).click()
      assert.equal((await replies(page))[0].result.decision, 'acceptForSession')
      await setRequest(page, 'restricted')
      await expect(page.getByRole('button', { name: 'Allow once', exact: true })).toHaveCount(0)
      await expect(page.locator('summary[aria-label="More approval options"]')).toHaveCount(0)
      await page.getByRole('button', { name: 'Deny', exact: true }).click()
      assert.deepEqual((await replies(page))[0].result, { decision: 'decline' })
      await setRequest(page, 'questions')
      const choice = page.locator('.thread-pending-request-question-options select')
      await expect(choice).toHaveCount(1); await choice.selectOption('Full suite')
      await expect(page.locator('.thread-pending-request-question-description')).toHaveText('Run the whole repository test suite.')
      const other = page.getByRole('textbox', { name: 'Other answer', exact: true }); await other.fill('Include the regression case')
      await other.focus(); await page.keyboard.press('Tab'); await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeFocused()
      await capture('questions')
      result.genericButtonTextContrast = await assertPrimaryContrast(page, '.thread-pending-request-primary', '.thread-pending-request-primary', '.thread-pending-request-primary', 'Primary button')
      await page.getByRole('button', { name: 'Send', exact: true }).hover()
      result.genericButtonHoverContrast = await assertPrimaryContrast(page, '.thread-pending-request-primary', '.thread-pending-request-primary', '.thread-pending-request-primary', 'Primary button hover')
      await page.keyboard.press('Enter')
      assert.deepEqual((await replies(page))[0].result, { answers: { verification: { answers: ['Full suite', 'Include the regression case'] } } })
      assert.equal((await replies(page))[0].runtimeId, 'pending-fixture-runtime')
      await setRequest(page, 'questions')
      await expect(choice).toHaveValue('Focused checks'); await expect(other).toHaveValue('')
      await setRequest(page, 'mcp')
      await page.getByRole('button', { name: 'Continue', exact: true }).click()
      assert.deepEqual(await replies(page), [])
      await expect(page.locator('.thread-pending-request-validation-error')).toHaveText('Answer the required field: Workspace name.')
      const nameField = page.locator('.thread-pending-request-input').first(); await nameField.fill('Review workspace')
      await page.locator('.thread-pending-request-select').selectOption('edit')
      await expect(page.locator('.thread-pending-request-validation-error')).toHaveCount(0)
      await capture('mcp')
      await page.getByRole('button', { name: 'Continue', exact: true }).click()
      assert.deepEqual((await replies(page))[0].result, { action: 'accept', content: { name: 'Review workspace', mode: 'edit' } })
      assert.equal((await replies(page))[0].runtimeId, 'pending-fixture-runtime')
      await page.evaluate(() => { window.pendingRequestFixture.stacked = true })
      await expect(page.locator('.thread-pending-request-shell')).toHaveCSS('border-top-left-radius', '0px')
      await expect(page.locator('.thread-pending-request-shell')).toHaveCSS('border-top-right-radius', '0px')
      await expect(page.locator('.thread-pending-request-shell')).toHaveCSS('border-top-width', '0px')
      assert.deepEqual(errors, []); assert.deepEqual(blocked, [])
      result.passed = true; console.log(name + ': pass')
    } catch (error) {
      result.error = String(error)
      await page.screenshot({ path: join(artifacts, name + '-failure.png'), fullPage: true }).catch(() => {})
      throw error
    } finally { await context.close() }
  }
} finally {
  try { await browser?.close(); server?.stop(true) } finally {
    rmSync(buildDir, { recursive: true, force: true })
    const sourceAfter = fingerprint()
    const sourceStable = JSON.stringify(sourceBefore) === JSON.stringify(sourceAfter)
    writeFileSync(reportFile, JSON.stringify({ scenarios, sourceBefore, sourceAfter, sourceStable }, null, 2) + '\n')
    console.log(JSON.stringify({ reportFile, groups: scenarios.length, allPassed: scenarios.length === 6 && scenarios.every(result => result.passed), sourceStable }))
    if (!sourceStable) throw new Error('Source changed during pending request verification')
  }
}
