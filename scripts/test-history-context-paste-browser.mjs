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

const buildDir = mkdtempSync(join(tmpdir(), 'codes-history-context-paste-'))
let browser
let fixtureServer
const uploads = []
const errors = []

try {
  await build({
    configFile: false,
    root: process.cwd(),
    plugins: [vue(), tailwindcss()],
    build: {
      outDir: buildDir,
      emptyOutDir: true,
      rollupOptions: { input: { fixture: resolve('scripts/history-context-paste-browser-fixture.html') } },
    },
  })

  const app = express()
  app.post('/codex-api/upload-file', (request, response) => {
    const chunks = []
    request.on('data', chunk => chunks.push(Buffer.from(chunk)))
    request.on('end', () => {
      const body = Buffer.concat(chunks)
      const path = '/synthetic/history-context-paste-' + (uploads.length + 1) + '.svg'
      const multipart = body.toString('latin1')
      uploads.push({
        byteLength: body.length,
        fileHeaders: multipart.match(/Content-Disposition: form-data; name="file"; filename="[^"]+"\r\nContent-Type: [^\r\n]+/u)?.[0] ?? '',
      })
      response.json({ path })
    })
  })
  app.use(express.static(buildDir, { fallthrough: false }))
  const server = createServer(app)
  fixtureServer = server
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')

  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 980, height: 720 }, locale: 'en-US' })
  await page.addInitScript(() => {
    const clipboard = {
      mode: 'image',
      text: '',
      deferred: false,
      readStarted: false,
      readCalls: 0,
      readTextCalls: 0,
      release: undefined,
    }
    const canvas = document.createElement('canvas')
    canvas.width = 1600
    canvas.height = 900
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Synthetic clipboard image canvas is unavailable')
    context.fillStyle = '#b94d4d'
    context.fillRect(0, 0, canvas.width, canvas.height)
    const png = new Promise(resolve => canvas.toBlob(resolve, 'image/png'))
    function items() {
      const types = clipboard.mode === 'mixed' ? ['text/plain', 'image/png'] : ['image/png']
      return [{
        types,
        getType: async type => type === 'text/plain'
          ? new Blob([clipboard.text], { type })
          : await png,
      }]
    }
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => {
          clipboard.readCalls++
          clipboard.readStarted = true
          if (clipboard.mode === 'denied') throw new DOMException('Clipboard permission denied', 'NotAllowedError')
          if (clipboard.deferred) return new Promise(resolve => { clipboard.release = () => resolve(items()) })
          return items()
        },
        readText: async () => {
          clipboard.readTextCalls++
          return clipboard.text
        },
      },
    })
    window.__historyClipboard = clipboard
    window.__historySetClipboard = ({ mode = 'image', text = '', deferred = false } = {}) => {
      clipboard.mode = mode
      clipboard.text = text
      clipboard.deferred = deferred
      clipboard.readStarted = false
      clipboard.release = undefined
    }
    window.__historyReleaseClipboard = () => {
      const release = clipboard.release
      if (!release) throw new Error('The clipboard read has not started')
      clipboard.release = undefined
      release()
    }
    window.__historyKeyboardPasteImage = () => {
      const input = document.querySelector('.history-message-editor-input')
      if (!(input instanceof HTMLTextAreaElement)) throw new Error('The real history editor textarea is missing')
      const event = new Event('paste', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', {
        value: {
          files: [new File(['<svg/>'], 'keyboard-paste.svg', { type: 'image/svg+xml' })],
          getData: () => '',
          items: [],
        },
      })
      input.dispatchEvent(event)
      return event.defaultPrevented
    }
  })
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.origin === `http://127.0.0.1:${address.port}` ? route.continue() : route.abort()
  })
  await page.goto(`http://127.0.0.1:${address.port}/scripts/history-context-paste-browser-fixture.html`, { waitUntil: 'networkidle' })

  const input = page.locator('.history-message-editor-input')
  const menu = page.locator('.context-action-menu[data-context-menu-level="root"]')
  const status = () => page.locator('#paste-state').evaluate(node => JSON.parse(node.textContent || '{}'))
  const setClipboard = (mode, text = '', deferred = false) => page.evaluate(value => window.__historySetClipboard(value), { mode, text, deferred })
  const setRange = (start, end) => input.evaluate((node, range) => node.setSelectionRange(range[0], range[1]), [start, end])
  const rightClick = async () => {
    await input.evaluate(node => {
      const bounds = node.getBoundingClientRect()
      node.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: bounds.left + 18, clientY: bounds.top + 18,
      }))
    })
    await menu.waitFor({ state: 'visible' })
    assert.equal(await menu.locator('[data-action="paste"]').isEnabled(), true, 'the actual global menu enables Paste for the real history editor')
  }
  const pasteFromMenu = async () => {
    await rightClick()
    await menu.locator('[data-action="paste"]').click()
    await menu.waitFor({ state: 'hidden' })
  }
  const waitPasteResult = async expected => {
    await page.waitForFunction(value => JSON.parse(document.querySelector('#paste-state')?.textContent || '{}').pasteResult === value, expected)
  }
  const setDraft = async text => {
    await input.fill(text)
    await input.evaluate(node => node.setSelectionRange(node.value.length, node.value.length))
  }
  const beginDeferredPaste = async (text = 'stable draft') => {
    await page.evaluate(() => {
      window.__historyPasteState.pasteResult = null
    })
    await setDraft(text)
    await setRange(0, Math.min(4, text.length))
    await setClipboard('image', '', true)
    await pasteFromMenu()
    await page.waitForFunction(() => window.__historyClipboard.readStarted)
  }
  const releaseClipboard = async () => page.evaluate(() => window.__historyReleaseClipboard())
  const attachmentRows = page.locator('.history-message-editor-images .thread-composer-attachment')
  const waitReadyAttachments = async count => {
    await page.waitForFunction(expected => Array.from(document.querySelectorAll('.history-message-editor-images .thread-composer-attachment'))
      .filter(row => row.getAttribute('data-state') === 'ready').length === expected, count)
  }

  const initialDraft = await input.inputValue()
  await setClipboard('image')
  await pasteFromMenu()
  await waitPasteResult(true)
  await waitReadyAttachments(1)
  assert.equal(await input.inputValue(), initialDraft, 'image-only paste leaves the history message text alone')
  assert.equal(uploads.length, 1, 'the right-click image enters the existing upload pipeline once')
  assert.equal(uploads[0].byteLength > 0, true)
  assert.match(uploads[0].fileHeaders, /name="file"; filename="pasted-image-[^"]+\.webp"\r\nContent-Type: image\/webp/u,
    'history context images reuse the normal WebP compression path before upload')

  await setDraft('abcdef')
  await setRange(1, 4)
  await setClipboard('mixed', 'X')
  await pasteFromMenu()
  await waitPasteResult(true)
  await waitReadyAttachments(2)
  assert.equal(await input.inputValue(), 'aXef', 'mixed text/image replaces the captured selection through the editor insertion path exactly once')
  assert.equal(uploads.length, 2, 'one mixed clipboard image produces one upload')
  assert.match(uploads[1].fileHeaders, /filename="pasted-image-[^"]+\.webp"\r\nContent-Type: image\/webp/u)

  await setDraft('keep this draft')
  await setRange(0, 4)
  await setClipboard('denied')
  await pasteFromMenu()
  await waitPasteResult(false)
  assert.equal(await input.inputValue(), 'keep this draft', 'clipboard denial leaves current history text intact')
  assert.equal(await attachmentRows.count(), 2, 'clipboard denial adds no image row')
  assert.equal(uploads.length, 2, 'clipboard denial sends no upload request')

  await beginDeferredPaste('same draft')
  await input.fill('temporarily changed')
  await input.fill('same draft')
  await setRange(0, 4)
  await releaseClipboard()
  await waitPasteResult(false)
  assert.equal(await input.inputValue(), 'same draft', 'editing away and back cannot revive a delayed clipboard result')
  assert.equal(uploads.length, 2, 'stale same-value result sends no upload')

  await beginDeferredPaste('disabled draft')
  await page.evaluate(() => { window.__historyPasteState.disabled = true })
  await releaseClipboard()
  await waitPasteResult(false)
  assert.equal(uploads.length, 2, 'a clipboard result resolved after disable sends no upload')
  await page.evaluate(() => { window.__historyPasteState.disabled = false })

  await beginDeferredPaste('composition draft')
  await input.dispatchEvent('compositionstart')
  await releaseClipboard()
  await waitPasteResult(false)
  assert.equal(uploads.length, 2, 'a clipboard result resolved during IME composition sends no upload')
  await input.dispatchEvent('compositionend')

  await beginDeferredPaste('cancel draft')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.waitForFunction(() => !window.__historyPasteState.editorVisible)
  await releaseClipboard()
  await waitPasteResult(false)
  assert.equal(uploads.length, 2, 'a delayed result after cancelling/unmounting sends no upload')

  await page.evaluate(() => {
    window.__historyPasteState.editorVisible = true
    window.__historyPasteState.disabled = false
    window.__historyPasteState.draft = {
      text: 'submit draft', imageUrls: [],
      fileAttachments: [{ label: 'notes.txt', path: '/notes.txt', fsPath: '/work/notes.txt' }],
      skills: [{ name: 'review', path: '/work/.agents/skills/review/SKILL.md' }],
    }
    window.__historyPasteState.submitted = null
    window.__historyPasteState.pasteResult = null
  })
  await input.waitFor({ state: 'visible' })
  await beginDeferredPaste('submit draft')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await page.waitForFunction(() => window.__historyPasteState.submitted !== null && !window.__historyPasteState.editorVisible)
  await releaseClipboard()
  await waitPasteResult(false)
  assert.equal(uploads.length, 2, 'a delayed result after submit/unmount sends no upload')
  const submitted = await status()
  assert.deepEqual(submitted.submitted.fileAttachments, [{ label: 'notes.txt', path: '/notes.txt', fsPath: '/work/notes.txt' }], 'history edit preserves existing file attachments')
  assert.deepEqual(submitted.submitted.skills, [{ name: 'review', path: '/work/.agents/skills/review/SKILL.md' }], 'history edit preserves existing skill attachments')

  await page.evaluate(() => {
    window.__historyPasteState.editorVisible = true
    window.__historyPasteState.draft = { text: 'keyboard draft', imageUrls: [], fileAttachments: [], skills: [] }
  })
  await input.waitFor({ state: 'visible' })
  const keyboardPrevented = await page.evaluate(() => window.__historyKeyboardPasteImage())
  assert.equal(keyboardPrevented, true, 'keyboard image paste remains owned by the real history editor')
  await waitReadyAttachments(1)
  assert.equal(uploads.length, 3, 'keyboard image paste keeps its preexisting single-upload path')
  assert.equal(await page.evaluate(() => window.__historyClipboard.readTextCalls), 0, 'the right-click path reads rich clipboard data, not just plain text')
  assert.deepEqual(errors, [], `the isolated production-component paste fixture has no runtime errors: ${errors.join(' | ')}`)

  await page.screenshot({ path: '/tmp/codes-next-history-paste-final.png', fullPage: true })
  console.log(JSON.stringify({
    passed: true,
    scenarios: [
      'image-only global context Paste enters shared compressed upload flow exactly once',
      'mixed clipboard text and image apply once and preserve selected-range insertion',
      'denied clipboard retains draft and attachments',
      'edited-away-and-back delayed payload is stale',
      'disabled, IME, cancellation/unmount and accepted submit invalidate pending payload',
      'history edit keeps file and skill attachments',
      'existing keyboard image paste remains functional',
    ],
    uploadCount: uploads.length,
    uploads: uploads.map(({ byteLength }) => ({ byteLength })),
    clipboardReadCalls: await page.evaluate(() => window.__historyClipboard.readCalls),
    clipboardReadTextCalls: await page.evaluate(() => window.__historyClipboard.readTextCalls),
    browserErrors: errors,
    screenshot: '/tmp/codes-next-history-paste-final.png',
  }))
} finally {
  await browser?.close()
  await new Promise(resolveClose => fixtureServer?.close(resolveClose))
  rmSync(buildDir, { recursive: true, force: true })
}
