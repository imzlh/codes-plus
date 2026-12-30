import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import express from 'express'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright'
import { checkConversationRenderTransitions } from './conversation-render-browser-checks.mjs'

const browserErrors = []
const blockedRequests = []
let browser
const buildDir = mkdtempSync(join(tmpdir(), 'codes-context-menu-browser-'))
const artifactDir = process.env.CONTEXT_MENU_ARTIFACT_DIR || mkdtempSync(join(tmpdir(), 'codes-context-menu-artifacts-'))
mkdirSync(artifactDir, { recursive: true })
await build({
  configFile: false,
  root: process.cwd(),
  plugins: [vue(), tailwindcss()],
  build: {
    outDir: buildDir,
    emptyOutDir: true,
    rollupOptions: { input: { fixture: resolve('scripts/global-context-menu-browser-fixture.html') } },
  },
})
const app = express()
app.use(express.static(buildDir, { fallthrough: false }))
const server = createServer(app)

try {
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = `http://127.0.0.1:${address.port}`
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: async () => {
          if (window.__contextClipboardDenied) throw new DOMException('Clipboard permission denied', 'NotAllowedError')
          return 'PASTED'
        },
        writeText: async text => { window.__contextCopiedTexts.push(text) },
      },
    })
    window.__contextClipboardCommands = []
    window.__contextCopiedTexts = []
    window.__contextOpenedLinks = []
    window.__contextClipboardDenied = false
    window.open = (...args) => { window.__contextOpenedLinks.push(args[0]); return null }
    const nativeExecCommand = document.execCommand.bind(document)
    document.execCommand = (command, showUi, value) => {
      window.__contextClipboardCommands.push(command)
      const target = document.activeElement
      if (command === 'cut' && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
        target.setRangeText('', target.selectionStart ?? 0, target.selectionEnd ?? 0, 'start')
        target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteByCut' }))
      }
      if (command === 'cut' || command === 'copy') return true
      return nativeExecCommand(command, showUi, value)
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
  await page.screenshot({ path: join(artifactDir, 'initial-page.png'), fullPage: true })
  const menu = page.locator('.context-action-menu')
  const screenshot = async name => {
    await menu.evaluateAll(async elements => {
      await Promise.all(elements.flatMap(element => element.getAnimations().map(animation => animation.finished.catch(() => undefined))))
    })
    await page.screenshot({ path: join(artifactDir, name), fullPage: true })
  }
  const readState = () => page.locator('#context-state').evaluate(node => JSON.parse(node.textContent ?? '{}'))
  const menuActions = () => menu.locator('[role="menuitem"]').evaluateAll(elements => elements.map(element => element.getAttribute('data-action')))
  const copiedText = () => page.evaluate(() => window.__contextCopiedTexts.at(-1))
  const rightClick = async locator => {
    await locator.scrollIntoViewIfNeeded()
    await page.locator('.conversation-root').evaluateAll(elements => Promise.all(elements.flatMap(element =>
      element.getAnimations({ subtree: true }).filter(animation => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map(animation => animation.finished.catch(() => undefined)))))
    await locator.click({ button: 'right' })
    await menu.waitFor()
  }
  const selectAction = async action => {
    await menu.locator(`[data-action="${action}"]`).click()
    await menu.waitFor({ state: 'hidden' })
  }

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
  await selectAction('copy-selection')
  assert.equal(await copiedText(), 'Select only this text', 'selection action copies only the saved selection')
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
  await screenshot('editable-menu.png')
  assert.ok(['cut', 'copy-editable', 'paste', 'select-all'].every(action => editableActions.includes(action)), 'editable menu exposes usable native-equivalent commands')
  const labelStarts = await menu.locator('.context-action-menu-label').evaluateAll(elements => elements.map(element => Math.round(element.getBoundingClientRect().left)))
  assert.equal(new Set(labelStarts).size, 1, 'mixed icon and plain actions share the same text column')
  assert.equal(await menu.locator('[data-action="copy-editable"] kbd').textContent(), 'Ctrl+C', 'Linux menu displays platform shortcuts')
  await menu.locator('[data-action="cut"]').click()
  await page.waitForFunction(() => JSON.parse(document.querySelector('#context-state')?.textContent ?? '{}').action === 'cut')
  assert.equal((await page.locator('#context-state').evaluate(node => JSON.parse(node.textContent ?? '{}'))).actionSucceeded, true)
  assert.equal(await page.locator('#editable').inputValue(), ' text', 'Cut removes the selected input text after restoring the original selection')
  assert.ok((await page.evaluate(() => window.__contextClipboardCommands)).includes('cut'))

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
  assert.ok((await page.evaluate(() => window.__contextClipboardCommands)).includes('copy'))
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
  await rightClick(page.locator('#editable'))
  assert.equal(await menu.locator('[data-action="undo"]').isEnabled(), true, 'real browser history makes menu Undo available after Paste')
  await selectAction('undo')
  assert.equal(await page.locator('#editable').inputValue(), 'before after', 'menu Undo restores text replaced by Paste')
  await rightClick(page.locator('#editable'))
  assert.equal(await menu.locator('[data-action="redo"]').isEnabled(), true, 'menu Redo reflects native redo availability')
  await selectAction('redo')
  assert.equal(await page.locator('#editable').inputValue(), 'before PASTED', 'menu Redo reapplies the actual browser edit')
  await page.evaluate(() => { window.__contextClipboardDenied = true })
  await rightClick(page.locator('#editable'))
  await selectAction('paste')
  await page.waitForFunction(() => JSON.parse(document.querySelector('#context-state')?.textContent ?? '{}').action === 'paste')
  assert.equal((await readState()).actionSucceeded, false, 'denied clipboard operation reports failure')
  assert.equal(await page.locator('#editable').inputValue(), 'before PASTED', 'clipboard failure preserves the draft')
  await page.evaluate(() => { window.__contextClipboardDenied = false })

  // A draft can change while its nonmodal context menu is still open. Old
  // offsets must never cut/paste a replacement draft or a newer selection.
  for (const action of ['cut', 'copy-editable', 'paste']) {
    await page.locator('#editable').evaluate(element => {
      element.value = 'OLD text'
      element.focus()
      element.setSelectionRange(0, 3)
    })
    await page.keyboard.press('Shift+F10')
    await menu.waitFor()
    const commandsBefore = await page.evaluate(() => window.__contextClipboardCommands.length)
    await page.locator('#editable').evaluate(element => {
      element.value = 'NEW text'
      element.setSelectionRange(4, 8)
      element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }))
    })
    await selectAction(action)
    assert.equal((await readState()).actionSucceeded, false, `${action} rejects a replaced draft`)
    assert.equal(await page.locator('#editable').inputValue(), 'NEW text', `${action} preserves a replaced draft`)
    assert.deepEqual(await page.locator('#editable').evaluate(element => [element.selectionStart, element.selectionEnd]), [4, 8], `${action} leaves the newer selection intact`)
    assert.equal(await page.evaluate(() => window.__contextClipboardCommands.length), commandsBefore, `${action} does not run a browser editing command for stale contents`)
  }
  await page.locator('#editable').evaluate(element => {
    element.value = 'one two three'
    element.focus()
    element.setSelectionRange(0, 3)
  })
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  await page.locator('#editable').evaluate(element => element.setSelectionRange(4, 7))
  await selectAction('cut')
  assert.equal((await readState()).actionSucceeded, false, 'Cut rejects a newer selection even when text is unchanged')
  assert.equal(await page.locator('#editable').inputValue(), 'one two three')
  assert.deepEqual(await page.locator('#editable').evaluate(element => [element.selectionStart, element.selectionEnd]), [4, 7])

  for (const replacement of ['different-text', 'same-html-new-nodes']) {
    await page.locator('#contenteditable').evaluate(element => {
      element.innerHTML = '<b>OLD</b> text'
      element.focus()
      const range = document.createRange()
      range.selectNodeContents(element.querySelector('b'))
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
    })
    await page.keyboard.press('Shift+F10')
    await menu.waitFor()
    const expected = replacement === 'different-text' ? '<b>NEW</b> text' : '<b>OLD</b> text'
    await page.locator('#contenteditable').evaluate((element, html) => {
      element.innerHTML = html
      element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }))
    }, expected)
    await selectAction('cut')
    assert.equal((await readState()).actionSucceeded, false, `rich editor rejects ${replacement}`)
    assert.equal(await page.locator('#contenteditable').innerHTML(), expected, 'stale rich-text range cannot delete replacement nodes')
  }
  await page.locator('#contenteditable').evaluate(element => {
    element.textContent = 'one two three'
    element.focus()
    const range = document.createRange()
    range.setStart(element.firstChild, 0)
    range.setEnd(element.firstChild, 3)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  await page.locator('#contenteditable').evaluate(element => {
    const range = document.createRange()
    range.setStart(element.firstChild, 4)
    range.setEnd(element.firstChild, 7)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
  })
  await menu.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#contenteditable').textContent(), 'one two three')
  assert.equal(await page.evaluate(() => window.getSelection().toString()), 'two', 'new rich selection dismisses the menu without restoring the old range')
  await page.locator('#contenteditable').evaluate(element => { element.textContent = 'Rich text draft' })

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
  await page.locator('#readonly').evaluate(element => {
    element.focus()
    element.setSelectionRange(0, 9)
  })
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  for (const id of ['undo', 'redo', 'cut', 'paste']) {
    assert.equal(await menu.locator(`[data-action="${id}"]`).isDisabled(), true, 'read-only input disables text mutations')
  }
  assert.equal(await menu.locator('[data-action="copy-editable"]').isEnabled(), true, 'read-only input keeps selection copying available')
  assert.equal(await menu.locator('[data-action="select-all"]').isEnabled(), true)
  await page.keyboard.press('Escape')
  await page.locator('#contenteditable').evaluate(element => {
    element.focus()
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  })
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  await selectAction('paste')
  assert.equal(await page.locator('#contenteditable').textContent(), 'PASTED', 'contenteditable paste replaces its saved Range')
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  await selectAction('undo')
  assert.equal(await page.locator('#contenteditable').textContent(), 'Rich text draft', 'contenteditable uses real browser undo history')
  await page.locator('#editable').focus()

  await page.keyboard.press('Escape')

  await page.getByText('Conversation prompt', { exact: true }).click({ button: 'right' })
  const conversationActions = await menu.locator('[role="menuitem"]').evaluateAll(elements => elements.map(element => element.getAttribute('data-action')))
  assert.ok(conversationActions.includes('edit-message'), 'component-owned conversation menu still exposes message actions')
  const finalState = await page.locator('#context-state').evaluate(node => JSON.parse(node.textContent ?? '{}'))
  assert.equal(finalState.handled, false, 'conversation component keeps ownership instead of opening a competing global menu')
  assert.equal(await page.evaluate(() => window.getSelection()?.toString() ?? ''), '', 'conversation fixture leaves no accidental browser text selection')
  await selectAction('edit-message')
  assert.deepEqual(await page.evaluate(() => window.__contextControls.events.at(-1)), {
    action: 'edit', payload: { messageId: 'prompt-1', turnId: 'turn-1' },
  }, 'editing an earlier prompt emits its own message and turn IDs')

  const firstResponse = page.locator('.message-stack[data-role="assistant"]').first()
  await rightClick(firstResponse.locator('.message-text').first())
  await screenshot('response-menu.png')
  assert.ok((await menuActions()).includes('fork'), 'earlier assistant response can be forked directly')
  await selectAction('fork')
  assert.deepEqual(await page.evaluate(() => window.__contextControls.events.at(-1)), {
    action: 'fork', payload: { threadId: 'context-fixture-thread', turnIndex: 0 },
  }, 'fork stops at the clicked earlier turn')
  assert.equal(await page.evaluate(() => window.__contextControls.events.length), 2, 'each chosen message action emits once')

  const code = firstResponse.locator('.message-code-block code')
  await rightClick(code)
  const conversationCodeActions = await menuActions()
  assert.ok(['copy-code', 'copy-message', 'quote-message', 'fork'].every(action => conversationCodeActions.includes(action)), 'code retains its owning response actions')
  await selectAction('copy-code')
  assert.equal(await copiedText(), 'const spacing = 8\nconsole.log(spacing)', 'copy code omits language and copy button labels')

  await code.evaluate(element => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    element.closest('pre')?.setAttribute('tabindex', '0')
    element.closest('pre')?.focus()
  })
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  const selectedCodeActions = await menuActions()
  assert.ok(['copy-selection', 'copy-code', 'copy-message', 'quote-message', 'fork'].every(action => selectedCodeActions.includes(action)), 'selected code retains copy, quote and parent response actions')
  await selectAction('quote-message')
  assert.deepEqual(await page.evaluate(() => window.__contextControls.events.at(-1)), {
    action: 'quote', payload: { threadId: 'context-fixture-thread', text: 'const spacing = 8\nconsole.log(spacing)' },
  }, 'code quoting emits exactly the selected public text and current recipient')
  await page.evaluate(() => window.getSelection()?.removeAllRanges())

  const externalLink = firstResponse.getByRole('link', { name: 'external reference' })
  await externalLink.evaluate(element => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    element.focus()
  })
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  const selectedLinkActions = await menuActions()
  assert.ok(['copy-selection', 'open-link', 'copy-link', 'copy-message', 'quote-message', 'fork'].every(action => selectedLinkActions.includes(action)), 'selected link text keeps link and parent message actions')
  await selectAction('copy-selection')
  assert.equal(await copiedText(), 'external reference')
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  await rightClick(externalLink)
  await selectAction('copy-link')
  assert.equal(await copiedText(), 'https://example.test/reference')
  await rightClick(externalLink)
  await selectAction('open-link')
  assert.equal(await page.evaluate(() => window.__contextOpenedLinks.at(-1)), 'https://example.test/reference')
  const localLink = firstResponse.getByRole('link', { name: 'theme.css', exact: true })
  await rightClick(localLink)
  assert.ok((await menuActions()).includes('edit-file'))
  await selectAction('copy-path')
  assert.equal(await copiedText(), '/work/src/theme.css')

  await page.evaluate(() => { window.__contextControls.readOnly = true })
  await rightClick(firstResponse.locator('.message-text').first())
  assert.deepEqual(await menuActions(), ['copy-message'], 'read-only child conversation permits copying without mutation or fork actions')
  await page.keyboard.press('Escape')
  await rightClick(localLink)
  assert.ok(!(await menuActions()).includes('edit-file'), 'read-only child file link cannot edit workspace files')
  await page.keyboard.press('Escape')
  await page.evaluate(() => { window.__contextControls.readOnly = false })

  const activityGroup = page.locator('.activity-group-toggle').first()
  await rightClick(activityGroup)
  assert.ok((await menuActions()).includes('toggle-group'), 'folded tool group offers its direct disclosure action')
  assert.ok((await menuActions()).includes('jump-to-prompt'), 'folded tool group can locate its owning user message')
  await selectAction('toggle-group')
  const commandRow = page.locator('.command-execution-row').first()
  await commandRow.waitFor()
  await rightClick(commandRow)
  assert.deepEqual(await menuActions(), ['copy-command', 'view-output', 'copy-output', 'toggle-details'], 'command row exposes command, full output preview, copy and disclosure')
  await screenshot('command-menu.png')
  await selectAction('copy-command')
  assert.equal(await copiedText(), 'bun test ui')
  await rightClick(commandRow)
  await selectAction('copy-output')
  await page.waitForFunction(() => window.__contextCopiedTexts.at(-1) === 'First tool output\n2 tests passed\n')
  await rightClick(commandRow)
  await selectAction('view-output')
  const outputDialog = page.getByRole('dialog', { name: 'Command output', exact: true })
  await outputDialog.waitFor()
  assert.equal(await outputDialog.locator('.thread-tool-output-text').textContent(), 'First tool output\n2 tests passed\n', 'full output action opens the real tool reader with the clicked command output')
  const outputBounds = await outputDialog.boundingBox()
  assert.ok(outputBounds && outputBounds.x > 0 && outputBounds.y > 0 && outputBounds.x + outputBounds.width < 1280 && outputBounds.y + outputBounds.height < 900, 'tool detail floats with space on all four sides')
  await screenshot('command-output-preview.png')
  const copiesBeforePreviewButton = await page.evaluate(() => window.__contextCopiedTexts.length)
  await outputDialog.getByRole('button', { name: 'Copy output', exact: true }).click()
  await page.waitForFunction(count => window.__contextCopiedTexts.length === count + 1, copiesBeforePreviewButton)
  assert.equal(await copiedText(), 'First tool output\n2 tests passed\n', 'preview Copy output performs exactly one new copy')
  await outputDialog.getByRole('button', { name: 'Close', exact: true }).click()
  await outputDialog.waitFor({ state: 'hidden' })
  assert.equal(await commandRow.getAttribute('aria-expanded'), 'false', 'floating output preview does not alter inline disclosure state')
  await rightClick(commandRow)
  await selectAction('toggle-details')
  assert.equal(await commandRow.getAttribute('aria-expanded'), 'true', 'command disclosure action expands the actual output')
  const commandOutput = page.locator('.command-execution .thread-tool-output-text').first()
  await commandOutput.waitFor()
  await rightClick(commandOutput)
  await selectAction('copy-output')
  assert.equal(await copiedText(), 'First tool output\n2 tests passed\n', 'right-clicking output copies tool output without the shell command')
  await rightClick(commandRow)
  await selectAction('toggle-details')
  assert.equal(await commandRow.getAttribute('aria-expanded'), 'false')
  const mcpRow = page.locator('.tool-call[data-kind="mcp"] .tool-call-toggle').first()
  await rightClick(mcpRow)
  assert.ok((await menuActions()).includes('copy-tool-input'), 'MCP row exposes the actual tool input')
  await selectAction('copy-tool-input')
  assert.equal(await copiedText(), '{"file":"src/theme.css"}')
  await rightClick(mcpRow)
  await selectAction('copy-output')
  await page.waitForFunction(() => window.__contextCopiedTexts.at(-1) === '{"spacing":8,"radius":10}')
  await page.getByRole('status').getByText('Copied', { exact: true }).waitFor()

  // A real hit-tested gap belongs to the conversation, not the generic page.
  await page.evaluate(() => window.getSelection()?.removeAllRanges())
  const conversationBlank = await page.locator('.conversation-list').evaluate(list => {
    const bounds = list.getBoundingClientRect()
    for (let y = bounds.top + 4; y < bounds.bottom - 4; y += 8) {
      for (const x of [bounds.left + 3, bounds.right - 3, bounds.left + bounds.width / 2]) {
        if (document.elementFromPoint(x, y) === list) return { x, y }
      }
    }
    return null
  })
  assert.ok(conversationBlank, 'conversation fixture has a genuine list background hit target')
  await page.mouse.click(conversationBlank.x, conversationBlank.y, { button: 'right' })
  await menu.waitFor()
  const conversationBlankActions = await menuActions()
  assert.ok(['jump-to-latest', 'copy-conversation-link', 'copy-conversation-markdown', 'export-conversation']
    .every(action => conversationBlankActions.includes(action)), 'conversation whitespace exposes useful scoped actions')
  await selectAction('copy-conversation-markdown')
  assert.deepEqual(await page.evaluate(() => window.__contextControls.events.at(-1)), {
    action: 'conversation', payload: { threadId: 'context-fixture-thread', action: 'copy-markdown' },
  }, 'conversation background emits a captured recipient action')

  // Mount the actual floating diff component. Paths, selection and folding
  // must refer to the clicked file even when neighboring files are present.
  await page.locator('#open-diff-fixture').click()
  const diffDialog = page.getByRole('dialog', { name: 'Changes', exact: true })
  await diffDialog.waitFor()
  const diffFile = name => diffDialog.locator('.diff-file').filter({ has: page.locator('.diff-viewer-file-button', { hasText: name }) })
  const themeFile = diffFile('theme.css')
  const themeHeader = themeFile.locator('.diff-viewer-file-button')
  const renamedFile = diffFile('menu.ts')
  const deletedFile = diffFile('deleted.ts')
  await rightClick(themeHeader)
  const diffFileActions = await menuActions()
  assert.ok(['request-changes', 'open-file', 'edit-file', 'copy-absolute-path', 'copy-relative-path', 'copy-diff', 'toggle-file']
    .every(action => diffFileActions.includes(action)), 'file menu provides work actions')
  assert.equal(await menu.locator('[data-action="word-wrap"]').getAttribute('aria-checked'), 'false')
  await selectAction('copy-absolute-path')
  await page.waitForFunction(() => window.__contextCopiedTexts.at(-1) === '/work/src/theme.css')
  await rightClick(themeHeader)
  await selectAction('copy-relative-path')
  await page.waitForFunction(() => window.__contextCopiedTexts.at(-1) === 'src/theme.css')
  await rightClick(themeHeader)
  await selectAction('copy-diff')
  await page.waitForFunction(() => window.__contextCopiedTexts.at(-1) === '@@ -1 +1 @@\n-const theme = "old"\n+const theme = "new"')
  await rightClick(renamedFile.locator('.diff-viewer-file-button'))
  await selectAction('copy-absolute-path')
  await page.waitForFunction(() => window.__contextCopiedTexts.at(-1) === '/work/src/menu.ts')
  await rightClick(deletedFile.locator('.diff-viewer-file-button'))
  const deletedFileActions = await menuActions()
  assert.equal(deletedFileActions.includes('open-file'), false, 'deleted source is not offered as an existing file')
  assert.equal(deletedFileActions.includes('edit-file'), false)
  await page.keyboard.press('Escape')
  await rightClick(themeHeader)
  await selectAction('word-wrap')
  assert.equal(await diffDialog.getByRole('button', { name: 'Word wrap', exact: true }).getAttribute('aria-pressed'), 'true', 'context wrap action updates the actual viewer control')
  await rightClick(themeHeader)
  assert.equal(await menu.locator('[data-action="word-wrap"]').getAttribute('aria-checked'), 'true')
  await selectAction('toggle-file')
  assert.equal(await themeHeader.getAttribute('aria-expanded'), 'false', 'context fold closes only the clicked file')
  assert.equal(await renamedFile.locator('.diff-viewer-file-button').getAttribute('aria-expanded'), 'true', 'neighboring file remains expanded')
  await rightClick(themeHeader)
  await selectAction('toggle-file')
  const addedLine = themeFile.locator('.diff-viewer-line[data-kind="add"] .diff-viewer-line-code')
  await addedLine.waitFor()
  await themeFile.evaluate(section => {
    const first = section.querySelector('.diff-viewer-line[data-kind="remove"] .diff-viewer-line-code')
    const last = section.querySelector('.diff-viewer-line[data-kind="add"] .diff-viewer-line-code')
    if (!first || !last) throw new Error('diff selection rows missing')
    const range = document.createRange()
    range.setStart(first.firstChild, 0)
    range.setEnd(last.firstChild, last.textContent.length)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    section.querySelector('.diff-viewer-lines')?.focus()
  })
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  await selectAction('copy-selection')
  await page.waitForFunction(() => window.__contextCopiedTexts.at(-1) === 'const theme = "old"\nconst theme = "new"')
  await addedLine.evaluate(element => {
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    element.closest('.diff-viewer-lines')?.focus()
  })
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  assert.ok((await menuActions()).includes('request-changes'), 'selected diff lines retain their file work actions')
  assert.ok((await menuActions()).includes('copy-selection'), 'selected diff lines can be copied without gutters')
  await screenshot('diff-selected-lines-menu.png')
  await selectAction('copy-selection')
  await page.waitForFunction(() => window.__contextCopiedTexts.at(-1) === 'const theme = "new"')
  await addedLine.locator('xpath=ancestor::*[contains(@class,"diff-viewer-lines")][1]').focus()
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  await selectAction('request-changes')
  assert.deepEqual(await page.evaluate(() => window.__contextControls.events.at(-1)), {
    action: 'request-changes', payload: 'Please update src/theme.css.\n\nconst theme = "new"',
  }, 'request changes uses exact selected public lines and clicked file path')
  await page.evaluate(() => { window.getSelection()?.removeAllRanges(); window.__contextControls.readOnly = true })
  await rightClick(themeHeader)
  const readOnlyDiffActions = await menuActions()
  assert.equal(readOnlyDiffActions.includes('request-changes'), false, 'read-only details cannot send a request to a locked composer')
  assert.equal(readOnlyDiffActions.includes('edit-file'), false)
  assert.ok(readOnlyDiffActions.includes('copy-diff'), 'read-only details retain inspection and copying')
  await page.keyboard.press('Escape')
  await diffDialog.getByRole('button', { name: 'Close diff viewer', exact: true }).click()
  await diffDialog.waitFor({ state: 'hidden' })
  await page.evaluate(() => { window.__contextControls.readOnly = false })

  await page.locator('#editable').focus()
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  const firstEnabledId = await menu.locator('button:enabled').first().getAttribute('data-action')
  assert.equal(await menu.locator('button:focus').getAttribute('data-action'), firstEnabledId, 'keyboard open focuses first enabled action')
  await page.keyboard.press('End')
  assert.equal(await menu.locator('button:focus').getAttribute('data-action'), 'select-all')
  await page.keyboard.press('ArrowDown')
  assert.equal(await menu.locator('button:focus').getAttribute('data-action'), firstEnabledId, 'arrow navigation wraps to first enabled action')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('#editable').evaluate(element => document.activeElement === element), true, 'Escape returns focus to the editor')
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await menu.waitFor({ state: 'hidden' })
  assert.deepEqual(await page.locator('#editable').evaluate(element => [element.selectionStart, element.selectionEnd]), [0, 'complete sentence'.length], 'Enter executes the focused menu item')
  await page.locator('#editable').evaluate(element => { element.focus(); element.setSelectionRange(2, 2) })
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  await page.keyboard.press('Control+a')
  await menu.waitFor({ state: 'hidden' })
  assert.deepEqual(await page.locator('#editable').evaluate(element => [element.selectionStart, element.selectionEnd]), [0, 'complete sentence'.length], 'Control+A executes the editor action while menu has focus')
  await page.keyboard.press('Shift+F10')
  await menu.waitFor()
  const insertionsBeforeShortcut = await page.evaluate(() => window.__contextClipboardCommands.filter(command => command === 'insertText').length)
  await page.keyboard.press('Control+v')
  await menu.waitFor({ state: 'hidden' })
  await page.waitForFunction(() => document.querySelector('#editable')?.value === 'PASTED')
  assert.equal(await page.evaluate(() => window.__contextClipboardCommands.filter(command => command === 'insertText').length), insertionsBeforeShortcut + 1, 'Control+V inserts only once through the menu action')
  await page.locator('#editable').evaluate(element => { element.value = 'complete sentence' })
  await rightClick(page.locator('#editable'))
  await page.locator('#outside').click()
  assert.equal(await menu.count(), 0)
  assert.equal(await page.locator('#outside').evaluate(element => document.activeElement === element), true, 'clicking an outside control keeps focus on that control')
  await rightClick(page.locator('#editable'))
  await rightClick(page.locator('#edge-target'))
  assert.equal(await menu.count(), 1, 'right-clicking another target replaces the previous menu')
  assert.deepEqual(await menuActions(), ['open-link', 'copy-link'])
  await page.keyboard.press('Escape')

  // Use the shared menu component with the same children/checked data shape
  // as the real sidebar. Test mouse travel and keyboard ownership, not only
  // that a submenu container is present.
  await page.locator('#submenu-target').focus()
  await page.keyboard.press('Shift+F10')
  const moveParent = page.locator('[data-action="fixture-move"]')
  const sectionNone = page.locator('[data-action="fixture-section-none"]')
  const sectionWork = page.locator('[data-action="fixture-section-work"]')
  const sectionLater = page.locator('[data-action="fixture-section-later"]')
  await moveParent.waitFor({ state: 'visible' })
  assert.equal(await moveParent.getAttribute('aria-haspopup'), 'menu')
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'fixture-move')
  assert.equal(await moveParent.evaluate(element => element === document.activeElement), true)
  await page.keyboard.press('ArrowRight')
  await sectionWork.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'fixture-section-none')
  assert.equal(await sectionWork.getAttribute('role'), 'menuitemcheckbox')
  assert.equal(await sectionWork.getAttribute('aria-checked'), 'true', 'current section is visibly checked')
  assert.equal(await sectionNone.getAttribute('aria-checked'), 'false')
  assert.equal(await sectionNone.evaluate(element => element === document.activeElement), true, 'entering child menu skips its disabled first item')
  await page.keyboard.press('ArrowLeft')
  await sectionWork.waitFor({ state: 'hidden' })
  assert.equal(await moveParent.evaluate(element => element === document.activeElement), true, 'ArrowLeft returns focus to submenu parent')
  await page.keyboard.press('ArrowRight')
  await sectionWork.waitFor({ state: 'visible' })
  await page.keyboard.press('Escape')
  await sectionWork.waitFor({ state: 'hidden' })
  assert.equal(await moveParent.isVisible(), true, 'Escape closes only child menu first')
  assert.equal(await moveParent.evaluate(element => element === document.activeElement), true)
  await page.keyboard.press('Escape')
  await moveParent.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#submenu-target').evaluate(element => element === document.activeElement), true)

  const focusedAction = () => page.evaluate(() => document.activeElement?.getAttribute('data-action'))
  const actionsBeforeTypeahead = await page.evaluate(() => window.__contextControls.submenuActions.length)
  await page.keyboard.press('Shift+F10')
  await moveParent.waitFor({ state: 'visible' })
  await page.keyboard.press('c')
  assert.equal(await focusedAction(), 'fixture-copy', 'typing a root label focuses its action without selecting')
  await page.keyboard.press('ArrowRight')
  const copyLink = page.locator('[data-action="fixture-copy-link"]')
  await copyLink.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'fixture-copy-link')
  await page.keyboard.press('c')
  assert.equal(await focusedAction(), 'fixture-copy-path', 'single-character search cycles to the next available match')
  await page.keyboard.press('c')
  assert.equal(await focusedAction(), 'fixture-copy-link', 'repeated-character search wraps within this submenu')
  await page.keyboard.press('ArrowLeft')
  await copyLink.waitFor({ state: 'hidden' })
  await page.keyboard.press('Home')
  await page.keyboard.press('c')
  await page.keyboard.press('ArrowRight')
  await copyLink.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'fixture-copy-link')
  await page.keyboard.type('copy w', { delay: 30 })
  assert.equal(await focusedAction(), 'fixture-copy-path', 'multiword prefix including Space focuses the matching child')
  assert.equal(await page.evaluate(() => window.__contextControls.submenuActions.length), actionsBeforeTypeahead,
    'typing Space inside a search prefix does not run a menu action')
  await page.waitForTimeout(1050)
  await page.keyboard.press('c')
  assert.equal(await focusedAction(), 'fixture-copy-link', 'search prefix resets after a second without typing')
  await page.keyboard.press('ArrowLeft')
  await copyLink.waitFor({ state: 'hidden' })
  await page.keyboard.press('PageDown')
  assert.equal(await focusedAction(), 'fixture-live-root', 'PageDown focuses the last enabled root action')
  await page.keyboard.press('PageUp')
  assert.equal(await focusedAction(), 'fixture-move', 'PageUp focuses the first enabled root action')
  await page.keyboard.press('ArrowRight')
  await sectionNone.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'fixture-section-none')
  await page.keyboard.press('w')
  assert.equal(await focusedAction(), 'fixture-section-none', 'typeahead skips a disabled checked action')
  await page.keyboard.press('Home')
  await page.keyboard.press('l')
  assert.equal(await focusedAction(), 'fixture-section-later')
  await page.keyboard.press('l')
  assert.equal(await focusedAction(), 'fixture-live-child', 'repeated letters cycle between different child labels')
  await page.keyboard.press('PageUp')
  assert.equal(await focusedAction(), 'fixture-section-none', 'PageUp skips the disabled first child')
  await page.evaluate(() => {
    const target = document.activeElement
    target?.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', isComposing: true, bubbles: true }))
    target?.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true }))
  })
  assert.equal(await focusedAction(), 'fixture-section-none', 'IME composition and unrelated modified keys do not start typeahead')
  await page.keyboard.press('l')
  await page.keyboard.press('Enter')
  await moveParent.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.__contextControls.submenuActions.length), actionsBeforeTypeahead + 1,
    'only explicit Enter selects the focused typeahead result')
  assert.equal(await page.locator('#submenu-target').evaluate(element => element === document.activeElement), true)
  await page.evaluate(() => { window.__contextControls.section = 'work' })

  await rightClick(page.locator('#submenu-target'))
  await moveParent.hover()
  await sectionLater.waitFor({ state: 'visible' })
  await screenshot('submenu-desktop.png')
  const rootBounds = await moveParent.locator('xpath=ancestor::*[@role="menu"][1]').boundingBox()
  const childBounds = await sectionLater.locator('xpath=ancestor::*[@role="menu"][1]').boundingBox()
  assert.ok(rootBounds && childBounds)
  assert.ok(childBounds.x >= rootBounds.x + rootBounds.width - 2, 'submenu opens to the right when space is available')
  const parentBounds = await moveParent.boundingBox()
  const laterBounds = await sectionLater.boundingBox()
  assert.ok(parentBounds && laterBounds)
  const copyParent = page.locator('[data-action="fixture-copy"]')
  const copyBounds = await copyParent.boundingBox()
  assert.ok(copyBounds)
  await page.mouse.move(parentBounds.x + parentBounds.width - 48, parentBounds.y + parentBounds.height / 2)
  await page.mouse.move(copyBounds.x + copyBounds.width - 18, copyBounds.y + copyBounds.height / 2, { steps: 7 })
  await page.waitForTimeout(140)
  assert.equal(await moveParent.getAttribute('data-submenu-open'), 'true', 'diagonal travel toward the open right submenu does not switch to the crossed sibling')
  assert.equal(await focusedAction(), 'fixture-move', 'crossed sibling cannot steal focus during protected traversal')
  await page.mouse.move(laterBounds.x + laterBounds.width / 2, laterBounds.y + laterBounds.height / 2, { steps: 5 })
  assert.equal(await sectionLater.isVisible(), true)
  await moveParent.hover()
  await page.mouse.move(parentBounds.x + parentBounds.width - 3, parentBounds.y + parentBounds.height / 2)
  await page.mouse.move((rootBounds.x + rootBounds.width + childBounds.x) / 2, parentBounds.y + parentBounds.height / 2)
  await page.waitForTimeout(80)
  await page.mouse.move(laterBounds.x + laterBounds.width / 2, laterBounds.y + laterBounds.height / 2, { steps: 5 })
  assert.equal(await sectionLater.isVisible(), true, 'pointer can cross the gap from parent to child menu')
  const actionsBeforeSubmenu = await page.evaluate(() => window.__contextControls.submenuActions.length)
  await sectionLater.click()
  await moveParent.waitFor({ state: 'hidden' })
  assert.deepEqual(await page.evaluate(() => window.__contextControls.submenuActions.slice(-1)), ['fixture-section-later'])
  assert.equal(await page.evaluate(() => window.__contextControls.submenuActions.length), actionsBeforeSubmenu + 1, 'a child click selects only its leaf once')

  await rightClick(page.locator('#submenu-target'))
  await moveParent.hover()
  await sectionLater.waitFor({ state: 'visible' })
  const verticalMove = await moveParent.boundingBox()
  const verticalCopy = await copyParent.boundingBox()
  assert.ok(verticalMove && verticalCopy)
  await page.mouse.move(verticalMove.x + verticalMove.width / 2, verticalMove.y + verticalMove.height / 2)
  await page.mouse.move(verticalCopy.x + verticalCopy.width / 2, verticalCopy.y + verticalCopy.height / 2, { steps: 7 })
  await page.locator('[data-action="fixture-copy-link"]').waitFor({ state: 'visible' })
  assert.equal(await copyParent.getAttribute('data-submenu-open'), 'true', 'ordinary vertical movement still switches to the neighboring submenu')
  await page.locator('#outside').click()

  await rightClick(page.locator('#submenu-target'))
  await moveParent.click()
  await sectionLater.waitFor({ state: 'visible' })
  assert.equal(await sectionLater.getAttribute('aria-checked'), 'true', 'reopening reflects the newly selected section')
  assert.equal(await sectionWork.getAttribute('aria-checked'), 'false')
  await page.locator('#outside').click()
  await moveParent.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#outside').evaluate(element => element === document.activeElement), true, 'outside click closes menu tree without taking outside focus')

  // Keep the same menu mounted while incoming state replaces every item.
  // Reopening the menu would miss stale captured children in the panel.
  await rightClick(page.locator('#submenu-target'))
  await moveParent.click()
  await sectionNone.waitFor({ state: 'visible' })
  await sectionNone.focus()
  const liveRoot = page.locator('.context-action-menu[data-context-menu-level="root"]')
  const liveOwner = await liveRoot.getAttribute('data-context-menu-owner')
  const actionsBeforeUpdate = await page.evaluate(() => window.__contextControls.submenuActions.length)
  await page.evaluate(() => { window.__contextControls.section = 'work' })
  await page.waitForFunction(() => document.querySelector('[data-action="fixture-section-work"]')?.getAttribute('aria-checked') === 'true')
  assert.equal(await sectionWork.isDisabled(), true, 'newly current section disables without closing the menu')
  assert.equal(await sectionLater.getAttribute('aria-checked'), 'false')
  assert.equal(await sectionLater.isEnabled(), true, 'old current section becomes actionable')
  assert.equal(await sectionNone.evaluate(element => element === document.activeElement), true, 'state replacement preserves focus in the open child')
  assert.equal(await liveRoot.getAttribute('data-context-menu-owner'), liveOwner, 'state updates reuse the open menu tree')
  await sectionWork.evaluate(element => element.click())
  assert.equal(await page.evaluate(() => window.__contextControls.submenuActions.length), actionsBeforeUpdate, 'newly disabled leaf cannot send an obsolete move')
  assert.equal(await menu.count(), 2, 'disabled leaf leaves both menu levels open')
  await sectionLater.click()
  await moveParent.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.__contextControls.submenuActions.length), actionsBeforeUpdate + 1, 'updated leaf action still executes once')

  for (const availability of ['disabled', 'empty', 'disabled-leaves', 'removed']) {
    await rightClick(page.locator('#submenu-target'))
    await moveParent.click()
    await sectionNone.waitFor({ state: 'visible' })
    await sectionNone.focus()
    await page.evaluate(value => { window.__contextControls.moveAvailability = value }, availability)
    await sectionNone.waitFor({ state: 'hidden' })
    assert.equal(await liveRoot.count(), 1, `${availability} parent closes only its child menu`)
    if (availability === 'removed') assert.equal(await moveParent.count(), 0, 'removed parent is no longer rendered')
    else assert.equal(await moveParent.isDisabled(), true, `${availability} parent cannot reopen its child`)
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'fixture-copy')
    assert.equal(await page.locator('[data-action="fixture-copy"]').evaluate(element => element === document.activeElement), true, 'invalidating focused child returns focus to an enabled root item')
    assert.equal(await page.evaluate(() => window.__contextControls.submenuActions.length), actionsBeforeUpdate + 1, 'invalidating a parent never selects a leaf')
    await page.locator('#outside').click()
    await liveRoot.waitFor({ state: 'hidden' })
    await page.evaluate(() => { window.__contextControls.moveAvailability = 'available' })
  }

  const liveRootAction = page.locator('[data-action="fixture-live-root"]')
  for (const availability of ['disabled', 'removed']) {
    await page.evaluate(() => { window.__contextControls.liveRootAvailability = 'available' })
    await rightClick(page.locator('#submenu-target'))
    await liveRootAction.focus()
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'fixture-live-root')
    await page.evaluate(value => { window.__contextControls.liveRootAvailability = value }, availability)
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'fixture-direct')
    assert.equal(await page.locator('[data-action="fixture-direct"]').evaluate(element => element === document.activeElement), true,
      `focused root action ${availability} moves focus to the next enabled root sibling`)
    assert.equal(await liveRootAction.count(), availability === 'removed' ? 0 : 1)
    if (availability === 'disabled') assert.equal(await liveRootAction.isDisabled(), true)
    await page.keyboard.press('Escape')
    await liveRootAction.waitFor({ state: 'hidden' })
    assert.equal(await page.locator('#submenu-target').evaluate(element => element === document.activeElement), true,
      `Escape still closes the root menu after focused root action ${availability}`)
  }

  await page.evaluate(() => { window.__contextControls.liveRootAvailability = 'available' })
  await rightClick(page.locator('#submenu-target'))
  await page.locator('[data-action="fixture-direct"]').focus()
  await page.evaluate(() => { window.__contextControls.liveRootAvailability = 'disabled' })
  await page.waitForFunction(() => document.querySelector('[data-action="fixture-live-root"]')?.disabled === true)
  assert.equal(await page.locator('[data-action="fixture-direct"]').evaluate(element => element === document.activeElement), true,
    'updating another root action never steals focus from a still-enabled action')
  await page.keyboard.press('Escape')

  await page.evaluate(() => {
    window.__contextControls.liveOnly = true
    window.__contextControls.liveRootAvailability = 'available'
  })
  await rightClick(page.locator('#submenu-target'))
  const onlyLiveAction = page.locator('[data-action="fixture-live-root"]')
  await onlyLiveAction.focus()
  await page.evaluate(() => { window.__contextControls.liveRootAvailability = 'disabled' })
  await page.waitForFunction(() => {
    const active = document.activeElement
    return active?.getAttribute('role') === 'menu'
      && active.getAttribute('data-context-menu-level') === 'root'
  })
  assert.equal(await liveRoot.evaluate(element => element === document.activeElement), true,
    'root panel receives focus when its only enabled action becomes disabled')
  await page.keyboard.press('Escape')
  await onlyLiveAction.waitFor({ state: 'hidden' })
  await page.evaluate(() => {
    window.__contextControls.liveOnly = false
    window.__contextControls.liveRootAvailability = 'available'
  })

  for (const availability of ['disabled', 'removed']) {
    await page.evaluate(value => {
      window.__contextControls.liveChildAvailability = 'available'
      window.__contextControls.section = value === 'disabled' ? 'none' : 'later'
    }, availability)
    await rightClick(page.locator('#submenu-target'))
    await moveParent.focus()
    await page.keyboard.press('ArrowRight')
    const liveChildAction = page.locator('[data-action="fixture-live-child"]')
    const liveChildBounds = await liveChildAction.boundingBox()
    assert.ok(liveChildBounds, 'keyboard-opened child menu positions its live action')
    await page.mouse.move(liveChildBounds.x + liveChildBounds.width / 2, liveChildBounds.y + liveChildBounds.height / 2)
    await liveChildAction.focus()
    await page.waitForFunction(() => document.activeElement?.getAttribute('data-action') === 'fixture-live-child')
    await page.evaluate(value => { window.__contextControls.liveChildAvailability = value }, availability)
    await page.waitForFunction(() => {
      const active = document.activeElement
      const panel = active?.closest('[role="menu"]')
      return panel?.getAttribute('data-context-menu-level') === 'submenu'
        && active instanceof HTMLButtonElement
        && !active.disabled
        && active.dataset.action !== 'fixture-live-child'
    })
    const childFocusAfterUpdate = await page.evaluate(() => ({
      action: document.activeElement?.getAttribute('data-action'),
      disabled: document.activeElement instanceof HTMLButtonElement && document.activeElement.disabled,
      level: document.activeElement?.closest('[role="menu"]')?.getAttribute('data-context-menu-level'),
    }))
    const expectedChildSibling = availability === 'disabled' ? 'fixture-section-later' : 'fixture-section-work'
    assert.equal(childFocusAfterUpdate.level, 'submenu', `focused child action ${availability} stays in the same menu level`)
    assert.equal(childFocusAfterUpdate.disabled, false, `focused child action ${availability} moves to an enabled sibling`)
    assert.equal(childFocusAfterUpdate.action, expectedChildSibling,
      `focused child action ${availability} skips any now-disabled neighbor to the closest enabled sibling`)
    assert.equal(await liveChildAction.count(), availability === 'removed' ? 0 : 1)
    if (availability === 'disabled') assert.equal(await liveChildAction.isDisabled(), true)
    await page.keyboard.press('Escape')
    await page.locator('[data-context-menu-level="submenu"]').waitFor({ state: 'hidden' })
    assert.equal(await moveParent.evaluate(element => element === document.activeElement), true,
      `Escape returns from child after focused child action ${availability}`)
    await page.keyboard.press('Escape')
    await liveChildAction.waitFor({ state: 'hidden' })
    assert.equal(await page.locator('#submenu-target').evaluate(element => element === document.activeElement), true)
  }

  await page.evaluate(() => { window.__contextControls.liveRootAvailability = 'available' })
  await rightClick(page.locator('#submenu-target'))
  await liveRootAction.focus()
  await page.evaluate(() => {
    window.__contextControls.liveRootAvailability = 'disabled'
    document.querySelector('#outside')?.focus()
  })
  await page.waitForFunction(() => document.activeElement?.id === 'outside')
  assert.equal(await liveRootAction.waitFor({ state: 'hidden' }).then(() => true), true,
    'intentional outside focus closes the menu without being pulled back')
  assert.equal(await page.locator('#outside').evaluate(element => element === document.activeElement), true,
    'menu item recovery never steals an externally moved focus')

  await rightClick(page.locator('#submenu-edge-target'))
  await moveParent.hover()
  await sectionLater.waitFor({ state: 'visible' })
  await screenshot('submenu-edge-desktop.png')
  const edgeRoot = await moveParent.locator('xpath=ancestor::*[@role="menu"][1]').boundingBox()
  const edgeChild = await sectionLater.locator('xpath=ancestor::*[@role="menu"][1]').boundingBox()
  assert.ok(edgeRoot && edgeChild)
  assert.ok(edgeChild.x + edgeChild.width <= edgeRoot.x + 2, 'submenu flips left at the right viewport edge')
  assert.ok(edgeChild.x >= 0 && edgeChild.y >= 0 && edgeChild.x + edgeChild.width <= 1280 && edgeChild.y + edgeChild.height <= 900)
  const edgeMove = await moveParent.boundingBox()
  const edgeCopy = await copyParent.boundingBox()
  const edgeLater = await sectionLater.boundingBox()
  assert.ok(edgeMove && edgeCopy && edgeLater)
  await page.mouse.move(edgeMove.x + 48, edgeMove.y + edgeMove.height / 2)
  await page.mouse.move(edgeCopy.x + 18, edgeCopy.y + edgeCopy.height / 2, { steps: 7 })
  await page.waitForTimeout(140)
  assert.equal(await moveParent.getAttribute('data-submenu-open'), 'true', 'diagonal travel also protects a submenu flipped left')
  await page.mouse.move(edgeLater.x + edgeLater.width / 2, edgeLater.y + edgeLater.height / 2, { steps: 5 })
  assert.equal(await sectionLater.isVisible(), true)
  await page.locator('#outside').click()

  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 720 }]) {
    await page.setViewportSize(viewport)
    await rightClick(page.locator('#edge-target'))
    const bounds = await menu.boundingBox()
    assert.ok(bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height, 'edge menu remains within viewport')
    await screenshot(`edge-menu-${viewport.width}.png`)
    await page.keyboard.press('Escape')
  }
  await page.evaluate(() => { window.__setContextLanguage('zh-CN'); document.documentElement.classList.add('dark') })
  await rightClick(page.locator('#editable'))
  assert.ok((await menu.innerText()).includes('粘贴'), 'menu uses application language')
  await screenshot('editable-menu-dark-mobile-zh.png')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1280, height: 900 })
  await rightClick(page.locator('#submenu-target'))
  await moveParent.hover()
  await sectionLater.waitFor({ state: 'visible' })
  assert.equal(await moveParent.innerText(), '移至分组')
  await screenshot('submenu-dark-zh.png')
  await page.locator('#outside').click()

  const renderTransitions = await checkConversationRenderTransitions(page, {
    menu, rightClick, selectAction, copiedText, screenshot,
  })

  assert.deepEqual(browserErrors, [])
  assert.deepEqual(blockedRequests, [])
  console.log(JSON.stringify({
    blankSurface: 'native menu prevented; empty app menu hidden',
    selectedText: ['copy-selection'],
    editable: {
      menu: editableActions,
      executed: ['cut', 'copy', 'paste', 'select-all'],
      nativeUndoRedo: 'paste → undo → redo verified in Chromium',
      deniedPastePreservesDraft: true,
      clipboardCommands: await page.evaluate(() => window.__contextClipboardCommands),
    },
    conversation: conversationActions,
    conversationCodeActions,
    selectedCodeActions,
    selectedLinkActions,
    conversationBlankActions,
    quoteRecipientAndSelectedText: 'passed',
    tools: ['toggle-group', 'copy-command', 'view-output', 'copy-output', 'toggle-details', 'copy-tool-input'],
    toolOutputPreview: { actualReader: true, floatingBounds: true, inlineDisclosureUnchanged: true },
    diff: { exactPathsIncludingRename: true, deletedOpenersAbsent: true, checkedWrapUpdatesViewer: true, fileFoldIsolation: true, selectedLinesOmitGutters: true, exactRequestChanges: true, readOnlyActions: true },
    submenu: { checkedCurrent: true, hoverTravel: 'right and left diagonal grace plus vertical sibling switching verified', keyboardOwnership: 'passed', typeahead: 'root and submenu prefixes, repeated letters, spaces, timeout, disabled and IME verified', pageKeys: 'passed', edgeFlip: 'passed', singleLeafSelect: true, liveStateReplacement: 'passed', invalidParentClosure: 'passed' },
    earlierTurnTargetsAndReadOnly: 'passed',
    renderTransitions,
    viewportCoverage: [1280, 390],
    browserErrors,
    blockedRequests,
    artifactDir,
  }, null, 2))
} finally {
  await browser?.close()
  server.closeAllConnections()
  await new Promise(resolveClose => server.close(resolveClose))
  rmSync(buildDir, { recursive: true, force: true })
}
