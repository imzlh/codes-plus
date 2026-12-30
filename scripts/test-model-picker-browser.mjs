import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import express from 'express'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { createServer } from 'node:http'
import { chromium } from 'playwright'

const browserErrors = []
const externalRequests = []
let browser
const buildDir = mkdtempSync(join(tmpdir(), 'codes-model-picker-browser-'))
await build({
  configFile: false,
  root: process.cwd(),
  plugins: [vue(), tailwindcss()],
  build: {
    outDir: buildDir,
    emptyOutDir: true,
    rollupOptions: { input: { fixture: resolve('scripts/model-picker-browser-fixture.html') } },
  },
})

const app = express()
app.use(express.static(buildDir, { fallthrough: false }))
const server = createServer(app)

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
  const base = `http://127.0.0.1:${address.port}`
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 720, height: 620 }, locale: 'en-US' })
  page.on('pageerror', error => browserErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') browserErrors.push(message.text()) })
  page.on('request', request => {
    if (new URL(request.url()).origin !== base) externalRequests.push(request.url())
  })
  await page.goto(base + '/scripts/model-picker-browser-fixture.html', { waitUntil: 'networkidle' })

  const modelTrigger = page.getByRole('button', { name: /^Select model:/ })
  const effortTrigger = page.getByRole('button', { name: /^Reasoning effort/ })
  await modelTrigger.click()
  const picker = page.locator('[data-model-picker-view]')
  await picker.waitFor()
  assert.equal(await picker.getAttribute('data-model-picker-view'), 'models')
  const search = page.getByRole('searchbox', { name: 'Search models...' })
  assert.equal(await search.evaluate(element => element === document.activeElement), true, 'opening the model menu focuses its search field')
  assert.equal(await page.getByRole('menuitemradio').count(), 2, 'unavailable models are excluded')

  await search.fill('sonnet claude')
  assert.deepEqual(await page.getByRole('menuitemradio').allTextContents(), ['Claude 3.7 Sonnet'])
  await search.fill('gpt codex')
  assert.deepEqual(await page.getByRole('menuitemradio').allTextContents(), ['5.6 Codex'])
  await search.fill('not a model')
  await page.getByRole('status').getByText('No models match this filter.').waitFor()
  await search.fill('sonnet')
  await page.getByRole('menuitemradio', { name: /Claude 3\.7 Sonnet/ }).click()
  await page.waitForFunction(() => window.__modelPickerState.model === 'claude-3-7-sonnet')
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await modelTrigger.evaluate(element => element === document.activeElement), true, 'selecting a model restores focus to its trigger')

  await effortTrigger.click()
  assert.equal(await picker.getAttribute('data-model-picker-view'), 'reasoning')
  let slider = page.getByRole('slider', { name: 'Reasoning effort' })
  assert.equal(await slider.getAttribute('aria-valuetext'), 'High', 'the selected model default effort is shown')
  await slider.press('Home')
  await page.waitForFunction(() => window.__modelPickerState.effort === 'low')
  assert.equal(await slider.getAttribute('aria-valuetext'), 'Light')
  await slider.press('End')
  await page.waitForFunction(() => window.__modelPickerState.effort === 'high')

  await page.locator('[data-model-picker-view-toggle]').click()
  await search.waitFor()
  await search.fill('GPT-5.6 Codex')
  await page.getByRole('menuitemradio', { name: /5\.6 Codex/ }).click()
  await page.waitForFunction(() => window.__modelPickerState.model === 'gpt-5.6-codex')
  await effortTrigger.click()
  slider = page.getByRole('slider', { name: 'Reasoning effort' })
  assert.equal(await slider.getAttribute('aria-valuetext'), 'High', 'compatible effort is preserved when switching models')
  await slider.press('ArrowRight')
  await page.waitForFunction(() => window.__modelPickerState.effort === 'ultra')

  const sliderRect = await slider.boundingBox()
  assert.ok(sliderRect)
  await page.mouse.move(sliderRect.x + sliderRect.width * 0.2, sliderRect.y + sliderRect.height / 2)
  await page.mouse.down()
  await page.mouse.move(sliderRect.x + sliderRect.width * 0.88, sliderRect.y + sliderRect.height / 2, { steps: 5 })
  await page.mouse.up()
  await page.waitForFunction(() => window.__modelPickerState.effort === 'ultra')
  await page.getByRole('button', { name: 'Reset reasoning effort to default' }).click()
  await page.waitForFunction(() => window.__modelPickerState.effort === '')

  await page.getByRole('button', { name: /^Reasoning effort/ }).click()
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await effortTrigger.evaluate(element => element === document.activeElement), true, 'Escape restores focus to the effort trigger')
  await modelTrigger.click()
  await page.locator('#outside').click()
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#outside').evaluate(element => element === document.activeElement), true, 'outside dismissal leaves focus on the clicked control')

  await modelTrigger.click()
  await search.fill('sonnet')
  await page.keyboard.press('ArrowDown')
  assert.equal(await page.getByRole('menuitemradio').evaluate(element => element === document.activeElement), true,
    'model rows remain keyboard-focusable with ArrowDown')
  await page.keyboard.press('Tab')
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await effortTrigger.evaluate(element => element === document.activeElement), true,
    'Tab from the filtered model list continues after its invoking model button')

  await modelTrigger.click()
  await search.fill('')
  await page.keyboard.press('ArrowDown')
  const modelRows = page.getByRole('menuitemradio')
  assert.equal(await modelRows.first().evaluate(element => element === document.activeElement), true,
    'ArrowDown enters the model list from search')
  await page.keyboard.press('End')
  assert.equal(await modelRows.last().evaluate(element => element === document.activeElement), true,
    'End still moves to the last model option')
  await page.keyboard.press('Home')
  assert.equal(await search.evaluate(element => element === document.activeElement), true,
    'Home still moves to the first focusable control, the model search field')
  await page.keyboard.press('Tab')
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await effortTrigger.evaluate(element => element === document.activeElement), true,
    'Tab leaves the model list after preserving Home/End navigation')

  await modelTrigger.click()
  await page.keyboard.press('Shift+Tab')
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#permission').evaluate(element => element === document.activeElement), true,
    'Shift+Tab from model search continues before its invoking model button')
  await page.keyboard.press('Shift+Tab')
  assert.equal(await page.locator('#plus').evaluate(element => element === document.activeElement), true,
    'native Shift+Tab continues from permission to the preceding Add control after dismissal')

  await effortTrigger.click()
  slider = page.getByRole('slider', { name: 'Reasoning effort' })
  await page.keyboard.press('Tab')
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#outside').evaluate(element => element === document.activeElement), true,
    'Tab from the reasoning slider continues after its invoking effort button')

  await effortTrigger.click()
  await page.keyboard.press('Shift+Tab')
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await modelTrigger.evaluate(element => element === document.activeElement), true,
    'Shift+Tab from the reasoning slider returns to the preceding model button')

  await page.evaluate(() => window.__openModelPickerFromSlash())
  await picker.waitFor()
  await page.keyboard.press('Tab')
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#composer-input').evaluate(element => element === document.activeElement), true,
    'Tab from a slash-command picker hands focus to the composer editor after its command row')
  assert.equal(await page.evaluate(() => window.__modelPickerSlashDismissCount), 1,
    'leaving a slash-command picker also dismisses its parent menu')

  assert.deepEqual(browserErrors, [])
  assert.deepEqual(externalRequests, [])
  console.log(JSON.stringify({
    modelMenu: 'opens and searches name/id with multi-token filters',
    selection: 'updates model and restores trigger focus',
    reasoningSlider: 'opens, supports Home/End/ArrowRight/pointer drag, commits and resets',
    dismissal: 'Escape restores effort trigger focus; outside click leaves focus outside',
    browserErrors,
    externalRequests,
  }, null, 2))
} finally {
  await browser?.close()
  server.closeAllConnections()
  await new Promise(resolveClose => server.close(() => resolveClose()))
  rmSync(buildDir, { recursive: true, force: true })
}
