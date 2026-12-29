import assert from 'node:assert/strict'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright'

const browserErrors = []
const blockedRequests = []
const viewport = { width: 1280, height: 900 }
let retryImageRequests = 0
let clipboardFetchRequests = 0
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
  let expected404 = false
  page.on('pageerror', error => browserErrors.push(error.message))
  page.on('console', message => {
    if (message.type() !== 'error') return
    if (message.location().url === retryUrl && message.text().includes('404') && !expected404) {
      expected404 = true
      return
    }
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
  await page.route(base + '/fixture-first.png', route => route.fulfill(imageResponse))
  await page.route(retryUrl, async route => {
    const resourceType = route.request().resourceType()
    if (resourceType === 'image') retryImageRequests += 1
    else if (resourceType === 'fetch') clipboardFetchRequests += 1
    if (resourceType === 'image' && retryImageRequests === 1) {
      await route.fulfill({ status: 404, contentType: 'text/plain', headers: { 'cache-control': 'no-store' }, body: 'fixture miss' })
      return
    }
    await route.fulfill(imageResponse)
  })
  await page.goto(base + '/scripts/attachment-preview-browser-fixture.html')

  const trigger = page.getByRole('button', { name: 'Open image preview' })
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
  await Promise.all([
    page.waitForResponse(response => response.url() === retryUrl && response.request().resourceType() === 'fetch'),
    dialog.getByRole('button', { name: 'Retry' }).click(),
  ])
  await attachment.waitFor()
  assert.equal(await attachment.evaluate(image => image.currentSrc), retryUrl)
  assert.equal(retryImageRequests, 2, 'failed image and retry each trigger one image load')
  assert.equal(clipboardFetchRequests, 1, 'successful image is fetched once for clipboard prefetch')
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

  await dialog.getByRole('button', { name: 'Close' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await trigger.evaluate(element => element === document.activeElement), true, 'Close restores focus to the opening attachment control')

  await trigger.click()
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await trigger.evaluate(element => element === document.activeElement), true, 'Escape restores focus to the opening attachment control')

  assert.deepEqual(browserErrors, [])
  assert.deepEqual(blockedRequests, [])
  console.log(JSON.stringify({
    attachmentChanges: 4,
    zoomStates: 2,
    retry,
    closeMethods: ['button', 'Escape'],
    floatingBounds: bounds,
    browserErrors,
    blockedRequests,
  }, null, 2))
} finally {
  await browser?.close()
  await server.close()
}
