import assert from 'node:assert/strict'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright'

const browserErrors = []
const blockedRequests = []
let browser
const server = await createServer({
  configFile: false,
  root: process.cwd(),
  plugins: [vue(), tailwindcss()],
  server: { host: '127.0.0.1', port: 0, strictPort: false },
  appType: 'spa',
})

try {
  await server.listen()
  const address = server.httpServer.address()
  assert.ok(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: async () => 'PASTED',
        writeText: async () => undefined,
      },
    })
    window.__contextClipboardCommands = []
    document.execCommand = (command) => {
      window.__contextClipboardCommands.push(command)
      const target = document.activeElement
      if (command === 'cut' && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        target.setRangeText('', target.selectionStart ?? 0, target.selectionEnd ?? 0, 'start')
        target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteByCut' }))
      }
      return true
    }
  })
  page.on('pageerror', error => browserErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') browserErrors.push(message.text()) })
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === base) return route.continue()
    blockedRequests.push(url.href)
    return route.abort()
  })
  await page.goto(base + '/scripts/global-context-menu-browser-fixture.html', { waitUntil: 'networkidle' })
  await page.waitForSelector('#blank')
  const menu = page.locator('.context-action-menu')

  await page.locator('#blank').click({ button: 'right' })
  const blankState = await page.locator('#context-state').evaluate(node => JSON.parse(node.textContent ?? '{}'))
  assert.deepEqual(blankState, {
    handled: true, defaultPrevented: true, target: 'blank', action: '', actionSucceeded: false,
  }, 'global capture cancels the native menu on blank application surface')
  assert.equal(await menu.count(), 0, 'blank surface does not render an empty app menu')

  await page.evaluate(() => {
    const text = document.querySelector('#selectable')?.firstChild
    if (!text) throw new Error('selectable fixture text missing')
    const range = document.createRange()
    range.setStart(text, 0)
    range.setEnd(text, text.textContent?.length ?? 0)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  })
  const selectionRect = await page.locator('#selectable').boundingBox()
  assert.ok(selectionRect)
  await page.mouse.click(selectionRect.x + 30, selectionRect.y + selectionRect.height / 2, { button: 'right' })
  assert.equal(await menu.locator('[data-action="copy-selection"]').count(), 1, 'selected text produces the real Copy selection menu item')
  await page.keyboard.press('Escape')
  assert.equal(await menu.count(), 0)

  await page.locator('#editable').evaluate(element => {
    if (!(element instanceof HTMLTextAreaElement)) throw new Error('editable fixture missing')
    element.value = 'editable text'
    element.focus()
    element.setSelectionRange(0, 8)
  })
  const editableRect = await page.locator('#editable').boundingBox()
  assert.ok(editableRect)
  await page.mouse.click(editableRect.x + 24, editableRect.y + 16, { button: 'right' })
  const editableActions = await menu.locator('[role="menuitem"]').evaluateAll(elements => elements.map(element => element.getAttribute('data-action')))
  assert.deepEqual(editableActions, ['cut', 'copy-editable', 'paste', 'select-all'], 'editable menu exposes usable native-equivalent commands')
  await menu.locator('[data-action="cut"]').click()
  await page.waitForFunction(() => JSON.parse(document.querySelector('#context-state')?.textContent ?? '{}').action === 'cut')
  assert.equal((await page.locator('#context-state').evaluate(node => JSON.parse(node.textContent ?? '{}'))).actionSucceeded, true)
  assert.equal(await page.locator('#editable').inputValue(), ' text', 'Cut removes the selected input text after restoring the original selection')
  assert.deepEqual(await page.evaluate(() => window.__contextClipboardCommands), ['cut'])

  await page.locator('#editable').evaluate(element => {
    if (!(element instanceof HTMLTextAreaElement)) throw new Error('editable fixture missing')
    element.value = 'before after'
    element.focus()
    element.setSelectionRange(0, 6)
  })
  const copyRect = await page.locator('#editable').boundingBox()
  assert.ok(copyRect)
  await page.mouse.click(copyRect.x + 24, copyRect.y + 16, { button: 'right' })
  await menu.locator('[data-action="copy-editable"]').click()
  await page.waitForFunction(() => JSON.parse(document.querySelector('#context-state')?.textContent ?? '{}').action === 'copy-editable')
  assert.equal((await page.locator('#context-state').evaluate(node => JSON.parse(node.textContent ?? '{}'))).actionSucceeded, true)
  assert.deepEqual(await page.evaluate(() => window.__contextClipboardCommands), ['cut', 'copy'])
  assert.equal(await page.locator('#editable').inputValue(), 'before after', 'Copy leaves input text unchanged')

  await page.locator('#editable').evaluate(element => {
    if (!(element instanceof HTMLTextAreaElement)) throw new Error('editable fixture missing')
    element.focus()
    element.setSelectionRange(7, 12)
  })
  const pasteRect = await page.locator('#editable').boundingBox()
  assert.ok(pasteRect)
  await page.mouse.click(pasteRect.x + 65, pasteRect.y + 16, { button: 'right' })
  await menu.locator('[data-action="paste"]').click()
  await page.waitForFunction(() => JSON.parse(document.querySelector('#context-state')?.textContent ?? '{}').action === 'paste')
  assert.equal((await page.locator('#context-state').evaluate(node => JSON.parse(node.textContent ?? '{}'))).actionSucceeded, true)
  assert.equal(await page.locator('#editable').inputValue(), 'before PASTED', 'Paste replaces only the saved selection')

  await page.locator('#editable').evaluate(element => {
    if (!(element instanceof HTMLTextAreaElement)) throw new Error('editable fixture missing')
    element.value = 'complete sentence'
    element.focus()
    element.setSelectionRange(3, 3)
  })
  const selectAllRect = await page.locator('#editable').boundingBox()
  assert.ok(selectAllRect)
  await page.mouse.click(selectAllRect.x + 24, selectAllRect.y + 16, { button: 'right' })
  await menu.locator('[data-action="select-all"]').click()
  await page.waitForFunction(() => JSON.parse(document.querySelector('#context-state')?.textContent ?? '{}').action === 'select-all')
  assert.equal((await page.locator('#context-state').evaluate(node => JSON.parse(node.textContent ?? '{}'))).actionSucceeded, true)
  assert.deepEqual(await page.locator('#editable').evaluate(element => [element.selectionStart, element.selectionEnd]),
    [0, 'complete sentence'.length], 'Select all changes the actual input selection')

  await page.keyboard.press('Escape')

  await page.getByText('Conversation prompt', { exact: true }).click({ button: 'right' })
  const conversationActions = await menu.locator('[role="menuitem"]').evaluateAll(elements => elements.map(element => element.getAttribute('data-action')))
  assert.ok(conversationActions.includes('edit-message'), 'component-owned conversation menu still exposes message actions')
  const finalState = await page.locator('#context-state').evaluate(node => JSON.parse(node.textContent ?? '{}'))
  assert.equal(finalState.handled, false, 'conversation component keeps ownership instead of opening a competing global menu')
  assert.equal(await page.evaluate(() => window.getSelection()?.toString() ?? ''), '', 'conversation fixture leaves no accidental browser text selection')

  assert.deepEqual(browserErrors, [])
  assert.deepEqual(blockedRequests, [])
  console.log(JSON.stringify({
    blankSurface: 'native menu prevented; empty app menu hidden',
    selectedText: ['copy-selection'],
    editable: {
      menu: editableActions,
      executed: ['cut', 'copy', 'paste', 'select-all'],
      clipboardCommands: await page.evaluate(() => window.__contextClipboardCommands),
    },
    conversation: conversationActions,
    browserErrors,
    blockedRequests,
  }, null, 2))
} finally {
  await browser?.close()
  await server.close()
}
