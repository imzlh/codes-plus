import assert from 'node:assert/strict'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium, expect } from '@playwright/test'

const browserErrors = []
const blockedRequests = []
const viewport = { width: 1280, height: 900 }
let retryImageRequests = 0
let clipboardFetchRequests = 0
let clipboardFetchMode = 'success'
let pendingClipboardResponse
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
  const page = await browser.newPage({ viewport, locale: 'en-US' })
  const retryUrl = base + '/fixture-retry.png'
  const firstUrl = base + '/fixture-first.png'
  let expected404 = false
  page.on('pageerror', error => browserErrors.push(error.message))
  page.on('console', message => {
    if (message.type() !== 'error') return
    if (message.location().url === retryUrl && message.text().includes('404') && !expected404) {
      expected404 = true
      return
    }
    if ([firstUrl, retryUrl].includes(message.location().url) && message.text().includes('403')) return
    browserErrors.push(message.text())
  })
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === base && !url.pathname.startsWith('/codex-api/')) return route.continue()
    blockedRequests.push(url.href)
    return route.abort()
  })
  const validPng = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 1600
    canvas.height = 900
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas fixture is unavailable')
    context.fillStyle = '#c44848'
    context.fillRect(0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png')
  })
  const validPngBytes = Buffer.from(validPng.slice(validPng.indexOf(',') + 1), 'base64')
  const imageResponse = { contentType: 'image/png', headers: { 'cache-control': 'no-store' }, body: validPngBytes }
  await page.route(base + '/codex-local-browse/fixture.txt', route => route.fulfill({ contentType: 'text/plain', body: 'Fixture text file.' }))
  async function fulfillClipboardFetch(route) {
    clipboardFetchRequests += 1
    if (clipboardFetchMode === 'deferred') {
      pendingClipboardResponse = route
      return
    }
    await route.fulfill(clipboardFetchMode === 'denied'
      ? { status: 403, contentType: 'text/plain', body: 'fixture copy denied' } : imageResponse)
  }
  await page.route(firstUrl, route => route.request().resourceType() === 'fetch'
    ? fulfillClipboardFetch(route) : route.fulfill(imageResponse))
  await page.route(retryUrl, async route => {
    const resourceType = route.request().resourceType()
    if (resourceType === 'image') retryImageRequests += 1
    else if (resourceType === 'fetch') return fulfillClipboardFetch(route)
    if (resourceType === 'image' && retryImageRequests === 1) {
      await route.fulfill({ status: 404, contentType: 'text/plain', headers: { 'cache-control': 'no-store' }, body: 'fixture miss' })
      return
    }
    await route.fulfill(imageResponse)
  })
  await page.addInitScript(() => {
    const clipboard = { mode: 'success', writes: 0, active: [], deferred: undefined }
    Object.assign(window, { attachmentClipboard: clipboard })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      write(items) {
        clipboard.writes++
        clipboard.active.push(navigator.userActivation.isActive)
        if (clipboard.mode === 'denied') return Promise.reject(new DOMException('fixture denied', 'NotAllowedError'))
        if (clipboard.mode === 'deferred') return new Promise((resolve, reject) => {
          clipboard.deferred = { resolve, reject }
          // Model a browser that has already consumed the image preparation.
          void items[0].getType('image/png').catch(() => {})
        })
        return items[0].getType('image/png').then(blob => {
          if (blob.type !== 'image/png') throw new Error('Expected clipboard PNG')
        })
      },
      writeText() { return clipboard.mode === 'denied' ? Promise.reject(new DOMException('fixture denied', 'NotAllowedError')) : Promise.resolve() },
    } })
    const execCommand = document.execCommand.bind(document)
    document.execCommand = function(command, ...args) {
      return command === 'copy' && clipboard.mode === 'denied' ? false : execCommand(command, ...args)
    }
  })
  await page.goto(base + '/scripts/attachment-preview-browser-fixture.html')

  const trigger = page.locator('#open-preview')
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Attachment preview' })
  const attachment = dialog.getByRole('img', { name: /^Image [12]$/ })
  const count = dialog.locator('.attachment-count')
  const next = dialog.getByRole('button', { name: 'Next attachment' })
  const previous = dialog.getByRole('button', { name: 'Previous attachment' })
  await dialog.waitFor()
  const bounds = await dialog.boundingBox()
  assert.ok(bounds)
  assert.ok(bounds.x > 0 && bounds.y > 0 && bounds.x + bounds.width < viewport.width && bounds.y + bounds.height < viewport.height,
    'floating dialog remains inside viewport with edge spacing')
  assert.match(await dialog.locator('h2').innerText(), /Image 1/)
  assert.equal(await count.innerText(), '1 / 2')
  await attachment.waitFor()
  assert.equal(await attachment.evaluate(image => image.naturalWidth), 1600)

  await next.click()
  assert.equal(await count.innerText(), '2 / 2')
  assert.equal(await next.isDisabled(), true)
  assert.match(await dialog.getByRole('alert').innerText(), /Image failed to load/)
  assert.equal(retryImageRequests, 1)
  assert.equal(clipboardFetchRequests, 0)
  await dialog.getByRole('button', { name: 'Retry' }).click()
  await attachment.waitFor()
  await expect(attachment).toHaveJSProperty('naturalWidth', 1600)
  assert.equal(await attachment.evaluate(image => image.currentSrc), retryUrl)
  assert.equal(retryImageRequests, 2, 'failed image and retry each trigger one image load')
  assert.equal(clipboardFetchRequests, 0, 'retrying an image does not prefetch clipboard bytes')
  const retry = { imageLoads: retryImageRequests, clipboardFetches: clipboardFetchRequests }

  const fittedWidth = await attachment.evaluate(image => image.width)
  assert.ok(fittedWidth > 0 && fittedWidth < bounds.width)
  await dialog.getByRole('button', { name: 'Zoom in' }).click()
  assert.equal(await attachment.evaluate(image => image.width), 1600)
  await dialog.getByRole('button', { name: 'Zoom out' }).click()
  assert.equal(await attachment.evaluate(image => image.width), fittedWidth)

  await page.keyboard.press('ArrowLeft')
  assert.equal(await count.innerText(), '1 / 2', 'ArrowLeft changes to previous attachment')
  assert.match(await dialog.locator('h2').innerText(), /Image 1/)
  await page.keyboard.press('ArrowRight')
  assert.equal(await count.innerText(), '2 / 2', 'ArrowRight changes to next attachment')
  await previous.click()
  assert.equal(await count.innerText(), '1 / 2', 'previous button changes attachment')
  assert.equal(await previous.isDisabled(), true, 'first attachment disables Previous')
  assert.equal(clipboardFetchRequests, 0, 'open, zoom and gallery navigation never prepare clipboard bytes')

  const copyError = dialog.getByRole('alert')
  const thumbnail = page.locator('#thumbnail-fixture .message-image-button')
  async function copy(target) {
    await target.click({ button: 'right' })
    await page.getByRole('menuitem', { name: 'Copy image', exact: true }).click()
  }
  async function clipboardMode(mode) {
    await page.evaluate(mode => { window.attachmentClipboard.mode = mode }, mode)
  }

  await copy(attachment)
  await expect.poll(() => clipboardFetchRequests).toBe(1)
  await expect.poll(() => page.evaluate(() => window.attachmentClipboard.writes)).toBe(1)
  await expect(copyError).toHaveCount(0)

  await clipboardMode('denied')
  clipboardFetchMode = 'deferred'
  await copy(attachment)
  await expect(copyError).toHaveText('Could not copy to clipboard')
  await expect.poll(() => Boolean(pendingClipboardResponse)).toBe(true)
  await pendingClipboardResponse.fulfill({ status: 403, contentType: 'text/plain', body: 'late denied fixture' })
  pendingClipboardResponse = undefined
  await expect(attachment).toHaveJSProperty('naturalWidth', 1600)

  await clipboardMode('success')
  clipboardFetchMode = 'denied'
  await copy(attachment)
  await expect(copyError).toHaveText('Could not copy to clipboard')
  clipboardFetchMode = 'success'
  await copy(attachment)
  await expect(copyError).toHaveCount(0)

  await clipboardMode('deferred')
  await copy(attachment)
  await expect.poll(() => page.evaluate(() => Boolean(window.attachmentClipboard.deferred))).toBe(true)
  await next.click()
  await previous.click()
  await page.evaluate(() => {
    window.attachmentClipboard.deferred.reject(new DOMException('late denied', 'NotAllowedError'))
    window.attachmentClipboard.deferred = undefined
  })
  await expect(copyError).toHaveCount(0)

  await copy(attachment)
  await expect.poll(() => page.evaluate(() => Boolean(window.attachmentClipboard.deferred))).toBe(true)
  await dialog.getByRole('button', { name: 'Close' }).click()
  await trigger.click()
  await dialog.waitFor()
  await page.evaluate(() => {
    window.attachmentClipboard.deferred.reject(new DOMException('closed copy denied', 'NotAllowedError'))
    window.attachmentClipboard.deferred = undefined
  })
  await expect(copyError).toHaveCount(0)

  await dialog.getByRole('button', { name: 'Close' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await trigger.evaluate(element => element === document.activeElement), true, 'Close restores focus to the opening attachment control')

  await clipboardMode('denied')
  await copy(thumbnail)
  await expect(thumbnail.getByRole('alert')).toHaveText('Could not copy to clipboard')
  await expect(thumbnail).toHaveAttribute('aria-describedby', /.+/)
  await clipboardMode('success')
  await copy(thumbnail)
  await expect(thumbnail.getByRole('alert')).toHaveCount(0)
  for (const scope of ['#file-card-fixture', '#file-preview-fixture']) {
    const attachmentFile = page.locator(scope)
    for (const mode of ['denied', 'success']) {
      await clipboardMode(mode)
      await attachmentFile.locator(scope === '#file-card-fixture' ? '.attachment-file-button' : '.attachment-file').click({ button: 'right' })
      await page.getByRole('menuitem', { name: 'Copy file name', exact: true }).click()
      if (mode === 'denied') await expect(attachmentFile.getByRole('alert')).toHaveText('Could not copy to clipboard')
      else await expect(attachmentFile.getByRole('alert')).toHaveCount(0)
    }
  }
  const writesBeforeStaleMenu = await page.evaluate(() => window.attachmentClipboard.writes)
  await thumbnail.click({ button: 'right' })
  await expect(page.getByRole('menuitem', { name: 'Copy image', exact: true })).toBeVisible()
  await page.evaluate(() => window.attachmentFixture.changeOwner())
  await expect(page.getByRole('menuitem', { name: 'Copy image', exact: true })).toHaveCount(0)
  assert.equal(await page.evaluate(() => window.attachmentClipboard.writes), writesBeforeStaleMenu,
    'a menu from the old attachment owner closes without copying a new owner image')
  await clipboardMode('denied')
  await copy(thumbnail)
  await expect(thumbnail.getByRole('alert')).toBeVisible()
  await page.evaluate(() => window.attachmentFixture.changeOwner())
  await expect(thumbnail.getByRole('alert')).toHaveCount(0)

  await clipboardMode('deferred')
  await copy(thumbnail)
  await expect.poll(() => page.evaluate(() => Boolean(window.attachmentClipboard.deferred))).toBe(true)
  await page.evaluate(() => window.attachmentFixture.changeOwner())
  await page.evaluate(() => {
    window.attachmentClipboard.deferred.reject(new DOMException('other owner denied', 'NotAllowedError'))
    window.attachmentClipboard.deferred = undefined
  })
  await expect(thumbnail.getByRole('alert')).toHaveCount(0)

  await trigger.click()
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await trigger.evaluate(element => element === document.activeElement), true, 'Escape restores focus to the opening attachment control')
  const clipboard = await page.evaluate(() => ({ writes: window.attachmentClipboard.writes, active: window.attachmentClipboard.active }))
  assert.ok(clipboard.writes >= 9)
  assert.ok(clipboard.active.every(Boolean), 'clipboard.write begins during the explicit menu user activation')

  assert.deepEqual(browserErrors, [])
  assert.deepEqual(blockedRequests, [])
  console.log(JSON.stringify({
    attachmentChanges: 4,
    zoomStates: 2,
    retry,
    clipboard: { ...clipboard, fetches: clipboardFetchRequests, copyLifecycleCases: 11 },
    closeMethods: ['button', 'Escape'],
    floatingBounds: bounds,
    browserErrors,
    blockedRequests,
  }, null, 2))
} finally {
  await browser?.close()
  await server.close()
}
