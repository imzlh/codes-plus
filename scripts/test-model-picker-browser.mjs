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
  const picker = page.locator('[data-model-picker-view]')
  const dispatchKey = (target, key, state = {}) => target.evaluate(async (element, { key, state }) => {
    const { preventBefore, ...options } = state
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
    if (preventBefore) event.preventDefault()
    element.dispatchEvent(event)
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return event.defaultPrevented
  }, { key, state })
  const ignoredKeys = [
    { isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { metaKey: true },
    { altKey: true }, { shiftKey: true }, { preventBefore: true },
  ]
  for (const trigger of [modelTrigger, effortTrigger]) {
    await trigger.focus()
    for (const state of ignoredKeys) {
      assert.equal(await dispatchKey(trigger, 'ArrowDown', state), Boolean(state.preventBefore),
        'ignored trigger keys preserve default behavior')
      assert.equal(await picker.count(), 0, 'composition, modified and already-handled keys cannot open a picker')
      assert.equal(await trigger.evaluate(element => element === document.activeElement), true,
        'ignored trigger keys preserve focus')
    }
  }
  assert.deepEqual(await page.evaluate(() => window.__modelPickerState.events), [],
    'ignored trigger keys do not submit model, effort or speed settings')
  await effortTrigger.press('ArrowDown')
  await picker.waitFor()
  assert.equal(await picker.getAttribute('data-model-picker-view'), 'reasoning', 'plain trigger ArrowDown opens reasoning')
  const guardedSlider = page.getByRole('slider', { name: 'Reasoning effort' })
  await guardedSlider.focus()
  for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' ']) {
    for (const state of ignoredKeys) {
      assert.equal(await dispatchKey(guardedSlider, key, state), Boolean(state.preventBefore),
        `ignored slider ${key} preserves default behavior`)
      assert.equal(await picker.getAttribute('data-model-picker-view'), 'reasoning',
        'ignored slider keys cannot confirm or change view')
      assert.equal(await guardedSlider.getAttribute('aria-valuetext'), 'Medium')
      assert.deepEqual(await page.evaluate(() => window.__modelPickerState.events), [],
        'composition and modified slider keys do not change model settings')
    }
  }
  const viewToggle = page.locator('[data-model-picker-view-toggle]')
  await viewToggle.focus()
  for (const state of ignoredKeys) {
    assert.equal(await dispatchKey(viewToggle, 'ArrowRight', state), Boolean(state.preventBefore))
    assert.equal(await picker.getAttribute('data-model-picker-view'), 'reasoning',
      'composition and modified Right cannot switch out of the power panel')
  }
  await viewToggle.press('ArrowRight')
  assert.equal(await picker.getAttribute('data-model-picker-view'), 'models', 'plain Right opens the model list')
  await page.keyboard.press('Escape')
  assert.equal(await picker.getAttribute('data-model-picker-view'), 'reasoning')
  const dragRect = await guardedSlider.boundingBox()
  assert.ok(dragRect)
  await page.mouse.move(dragRect.x + dragRect.width / 2, dragRect.y + dragRect.height / 2)
  await page.mouse.down()
  assert.equal(await page.locator('.effort-slider.dragging').count(), 1)
  for (const state of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { ctrlKey: true }]) {
    assert.equal(await dispatchKey(guardedSlider, 'Escape', state), false)
    assert.equal(await page.locator('.effort-slider.dragging').count(), 1,
      'composition, repeated and modified Escape do not cancel a pointer drag')
    assert.equal(await picker.getAttribute('data-model-picker-view'), 'reasoning')
    assert.deepEqual(await page.evaluate(() => window.__modelPickerState.events), [])
  }
  await page.keyboard.press('Escape')
  await picker.waitFor({ state: 'hidden' })
  await page.mouse.up()
  assert.deepEqual(await page.evaluate(() => window.__modelPickerState.events), [], 'plain Escape cancels preview without committing')

  await modelTrigger.press('ArrowDown')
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

  // Refresh the actual reactive catalog while the real picker owns focus.
  // Unlike search filtering, these updates can remove the active keyed row.
  const catalog = ['gpt-5.6-codex', 'claude-3-7-sonnet', 'unavailable-model']
  const eventsBeforeRefresh = await page.evaluate(() => [...window.__modelPickerState.events])
  const replaceCatalog = async ids => {
    await page.evaluate(ids => window.__replaceModelPickerCatalog(ids), ids)
    await page.waitForFunction(ids => {
      const actual = Array.from(document.querySelectorAll('.model-option')).map(row => row.dataset.modelId)
      return JSON.stringify(actual) === JSON.stringify(ids.filter(id => id !== 'unavailable-model'))
    }, ids)
  }
  await modelTrigger.click()
  await page.keyboard.press('ArrowDown')
  const gptRow = page.locator('[data-model-id="gpt-5.6-codex"]')
  const claudeRow = page.locator('[data-model-id="claude-3-7-sonnet"]')
  await claudeRow.focus()
  await replaceCatalog(['gpt-5.6-codex'])
  assert.equal(await gptRow.evaluate(element => element === document.activeElement), true,
    'removing the focused final model restores the nearest remaining model')
  await page.keyboard.press('ArrowUp')
  assert.equal(await search.evaluate(element => element === document.activeElement), true,
    'catalog removal preserves usable picker keyboard navigation')

  await replaceCatalog(catalog)
  await gptRow.focus()
  await replaceCatalog(['claude-3-7-sonnet'])
  assert.equal(await claudeRow.evaluate(element => element === document.activeElement), true,
    'removing the focused first model restores the following remaining model')
  await replaceCatalog([])
  assert.equal(await search.evaluate(element => element === document.activeElement), true,
    'emptying the catalog returns lost model focus to the search field')
  assert.equal(await picker.getAttribute('data-model-picker-view'), 'models',
    'catalog updates preserve the current picker view')

  await replaceCatalog(catalog)
  await claudeRow.focus()
  const focusedRow = await claudeRow.elementHandle()
  await replaceCatalog(['claude-3-7-sonnet', 'gpt-5.6-codex'])
  assert.equal(await focusedRow.evaluate(element => element === document.activeElement), true,
    'reordering a surviving model preserves its original focused DOM row')
  await search.fill('codex')
  await search.evaluate(element => { element.focus(); element.setSelectionRange(1, 4) })
  await page.evaluate(ids => window.__replaceModelPickerCatalog(ids), catalog)
  await page.waitForFunction(() => document.querySelectorAll('.model-option').length === 1)
  assert.deepEqual(await search.evaluate(element => ({ focused: element === document.activeElement,
    value: element.value, start: element.selectionStart, end: element.selectionEnd })),
  { focused: true, value: 'codex', start: 1, end: 4 },
  'catalog refresh preserves search query, focus and text selection')
  await search.fill('')
  await claudeRow.focus()
  await page.locator('#outside').focus()
  await page.evaluate(() => window.__replaceModelPickerCatalog(['gpt-5.6-codex']))
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#outside').evaluate(element => element === document.activeElement), true,
    'refreshing after deliberate outside focus never reclaims focus or reopens the picker')
  await page.evaluate(ids => window.__replaceModelPickerCatalog(ids), catalog)
  await modelTrigger.click()
  await claudeRow.focus()
  await page.evaluate(() => {
    window.__replaceModelPickerCatalog(['gpt-5.6-codex'])
    document.querySelector('#permission').focus()
  })
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#permission').evaluate(element => element === document.activeElement), true,
    'deliberate outside focus in the same catalog update wins over pending focus repair')
  await page.evaluate(ids => window.__replaceModelPickerCatalog(ids), catalog)

  await page.evaluate(() => window.__openModelPickerFromSlash())
  await search.waitFor()
  await claudeRow.focus()
  await replaceCatalog(['gpt-5.6-codex'])
  assert.equal(await gptRow.evaluate(element => element === document.activeElement), true,
    'a catalog refresh also repairs focus inside the slash-command model submenu')
  await page.keyboard.press('Tab')
  await picker.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#composer-input').evaluate(element => element === document.activeElement), true,
    'catalog repair preserves the slash submenu Tab exit')
  assert.equal(await page.evaluate(() => window.__modelPickerSlashDismissCount), 2,
    'leaving the refreshed slash submenu dismisses its parent once')
  assert.deepEqual(await page.evaluate(() => window.__modelPickerState.events), eventsBeforeRefresh,
    'repairing catalog focus does not change or submit model, effort or speed selections')
  await page.evaluate(ids => window.__replaceModelPickerCatalog(ids), catalog)

  assert.deepEqual(browserErrors, [])
  assert.deepEqual(externalRequests, [])
  console.log(JSON.stringify({
    modelMenu: 'opens and searches name/id with multi-token filters',
    selection: 'updates model and restores trigger focus',
    reasoningSlider: 'opens, supports Home/End/ArrowRight/pointer drag, commits and resets',
    dismissal: 'Escape restores effort trigger focus; outside click leaves focus outside',
    catalogRefresh: 'focused removal, empty catalog, surviving reorder, search selection and outside focus verified',
    browserErrors,
    externalRequests,
  }, null, 2))
} finally {
  await browser?.close()
  server.closeAllConnections()
  await new Promise(resolveClose => server.close(() => resolveClose()))
  rmSync(buildDir, { recursive: true, force: true })
}
