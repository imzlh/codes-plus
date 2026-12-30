// Synthetic loopback acceptance using the real editor, codecs, attachment UI and XHR.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import express from 'express'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium, expect } from '@playwright/test'

assert.equal(typeof Bun, 'object', 'Run this acceptance with Bun')
const artifacts = resolve(process.env.CODES_UPLOAD_TEST_ARTIFACTS ?? mkdtempSync(join(tmpdir(), 'codes-upload-artifacts-')))
mkdirSync(artifacts, { recursive: true })
const buildDir = mkdtempSync(join(tmpdir(), 'codes-upload-bandwidth-'))
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const inputPaths = [
  'scripts/upload-bandwidth-browser-check.mjs',
  'scripts/upload-bandwidth-browser-fixture.html',
  'scripts/upload-bandwidth-browser-fixture.ts',
  'src/components/content/ThreadHistoryMessageEditor.vue',
  'src/components/content/ComposerImageAttachment.vue',
  'src/components/content/compressComposerImage.ts',
  'src/components/content/useComposerImages.ts',
  'src/api/codexGateway.ts',
]
const inputHashes = () => Object.fromEntries(inputPaths.map(path => [path, sha256(readFileSync(path))]))
const report = {
  startedAt: new Date().toISOString(), passed: false, browserErrors: [], expectedConsoleErrors: [], blockedRequests: [],
  throttle: { offline: false, latency: 40, downloadThroughput: 125000, uploadThroughput: 125000 },
  sourceBefore: inputHashes(), scenarios: {}, uploads: [], errors: [],
  limits: [
    'Real production editor components and browser codecs with a synthetic loopback upload endpoint; not the compiled full App.',
    'CDP network simulation does not establish WAN or whole-App 1Mbps fluidity.',
    'Late HTTP response ownership is covered; interruption of an in-flight native encode is not asserted.',
    'The eight recorded source/procedure hashes are bounded inputs, not a full transitive build identity.',
  ],
}
const uploads = []
let browser, context, fixtureServer, deadline, timeoutClose, timedOut = false, uploadMode = 'success', expected503 = 0, base = ''
const serverErrors = []
const now = () => new Date().toISOString()
const assertWithinDeadline = () => assert.equal(timedOut, false, 'The preparation/browser deadline already expired')

function releaseUpload(entry, status = 200) {
  assert.equal(entry.releasedAt, undefined, 'Each held response is released once')
  entry.releasedAt = now()
  entry.responseStatus = status
  if (entry.response.destroyed || entry.response.writableEnded) { entry.releaseAfterClose = true; return }
  entry.response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  entry.response.end(JSON.stringify(status === 200 ? { path: `/synthetic/upload-${entry.index}/${entry.file.name}` } : { error: 'Synthetic recoverable upload failure' }))
}

function publicUpload(entry) {
  const { response, bytes, ...publicEntry } = entry
  return publicEntry
}

async function main() {
  await build({
    configFile: false, root: process.cwd(), plugins: [vue(), tailwindcss()],
    build: { outDir: buildDir, emptyOutDir: true, rollupOptions: { input: { fixture: resolve('scripts/upload-bandwidth-browser-fixture.html') } } },
  })
  assertWithinDeadline()
  const app = express()
  app.post('/codex-api/upload-file', (request, response) => {
    const mode = uploadMode
    uploadMode = 'success'
    const entry = { index: uploads.length + 1, mode, startedAt: now(), response, receivedBytes: 0, samples: [] }
    uploads.push(entry)
    const chunks = []
    response.on('close', () => { entry.responseClosedAt = now() })
    request.on('aborted', () => { entry.requestAbortedAt = now() })
    request.on('error', error => { entry.requestError = error.message })
    request.on('data', chunk => {
      entry.receivedBytes += chunk.length
      if (entry.receivedBytes > 8 * 1024 * 1024) { request.destroy(new Error('Synthetic upload exceeds 8MiB bound')); return }
      chunks.push(Buffer.from(chunk))
      if (entry.samples.length < 128) entry.samples.push({ at: now(), bytes: entry.receivedBytes })
    })
    request.on('end', () => {
      void (async () => {
        entry.bodyCompletedAt = now()
        const body = Buffer.concat(chunks)
        const form = await new Response(body, { headers: { 'content-type': request.headers['content-type'] ?? '' } }).formData()
        const file = form.get('file')
        assert.ok(file instanceof File, 'The production XHR sends an actual multipart file')
        entry.bytes = Buffer.from(await file.arrayBuffer())
        entry.file = { name: file.name, type: file.type, size: file.size, sha256: sha256(entry.bytes) }
        entry.parsedAt = now()
        if (mode !== 'hold') releaseUpload(entry)
      })().catch(error => {
        serverErrors.push(String(error.stack ?? error))
        if (!response.destroyed && !response.writableEnded) { response.statusCode = 500; response.end() }
      })
    })
  })
  app.get('/favicon.ico', (_request, response) => response.status(204).end())
  app.use(express.static(buildDir, { fallthrough: false }))
  fixtureServer = createServer(app)
  assertWithinDeadline()
  await new Promise((resolveListen, reject) => {
    fixtureServer.once('error', reject)
    fixtureServer.listen(0, '127.0.0.1', resolveListen)
  })
  assertWithinDeadline()
  const address = fixtureServer.address()
  assert.ok(address && typeof address !== 'string')
  base = `http://127.0.0.1:${address.port}`
  const executablePath = existsSync(chromium.executablePath()) ? chromium.executablePath() : Bun.which('chromium')
  assert.ok(executablePath, 'A configured Chromium executable must be available')
  report.browser = { executablePath, launchOptions: { headless: true, executablePath } }
  assertWithinDeadline()
  browser = await chromium.launch(report.browser.launchOptions)
  assertWithinDeadline()
  report.browser.version = browser.version()
  context = await browser.newContext({ viewport: { width: 1024, height: 760 }, locale: 'en-US', serviceWorkers: 'block' })
  assertWithinDeadline()
  await context.routeWebSocket('**/*', socket => { report.blockedRequests.push('Unexpected WebSocket: ' + socket.url()); socket.close() })
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    const expectedStatic = url.pathname === '/scripts/upload-bandwidth-browser-fixture.html'
      || url.pathname.startsWith('/assets/') || url.pathname === '/favicon.ico'
    const expectedUpload = url.pathname === '/codex-api/upload-file' && route.request().method() === 'POST'
    if (url.protocol === 'blob:' || url.protocol === 'data:' || url.origin === base && (expectedStatic || expectedUpload)) return route.continue()
    report.blockedRequests.push(url.href)
    return route.abort()
  })
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  const uploadTerminals = new Map()
  const isUpload = request => request.url() === base + '/codex-api/upload-file' && request.method() === 'POST'
  page.on('requestfailed', request => {
    if (isUpload(request)) uploadTerminals.set(request, { event: 'requestfailed', at: now(), error: request.failure()?.errorText })
  })
  page.on('requestfinished', request => {
    if (isUpload(request)) uploadTerminals.set(request, { event: 'requestfinished', at: now() })
  })
  page.on('pageerror', error => report.browserErrors.push(error.message))
  page.on('crash', () => report.browserErrors.push('Upload fixture page crashed'))
  page.on('console', message => {
    if (message.type() !== 'error') return
    if (message.location().url === base + '/codex-api/upload-file'
      && message.text() === 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)'
      && expected503 === 1) {
      expected503--
      report.expectedConsoleErrors.push({ text: message.text(), url: message.location().url })
      return
    }
    report.browserErrors.push(message.text())
  })
  await page.goto(base + '/scripts/upload-bandwidth-browser-fixture.html', { waitUntil: 'networkidle' })
  await page.locator('.history-message-editor-input').waitFor()
  const samples = await page.evaluate(async () => {
    const encode = (canvas, type, quality) => new Promise((resolveBlob, reject) => canvas.toBlob(blob => blob ? resolveBlob(blob) : reject(new Error('Real canvas codec unavailable')), type, quality))
    async function descriptor(blob, name, dimensions) {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      let binary = ''
      for (let offset = 0; offset < bytes.length; offset += 16384) binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384))
      return { name, type: blob.type, base64: btoa(binary), size: blob.size, ...dimensions }
    }
    const canvas = document.createElement('canvas')
    canvas.width = 768
    canvas.height = 768
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Real raster fixture canvas unavailable')
    const pixels = ctx.createImageData(canvas.width, canvas.height)
    let seed = 0x12345678
    for (let offset = 0; offset < pixels.data.length; offset += 4) {
      for (let channel = 0; channel < 3; channel++) {
        seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5
        pixels.data[offset + channel] = seed & 255
      }
      pixels.data[offset + 3] = 255
    }
    ctx.putImageData(pixels, 0, 0)
    const dimensions = { width: canvas.width, height: canvas.height }
    const png = await descriptor(await encode(canvas, 'image/png'), 'raster.png', dimensions)
    const jpeg = await descriptor(await encode(canvas, 'image/jpeg', 1), 'raster.jpg', dimensions)
    // A minimal one-bit PNG can be smaller than a lossy WebP with sharp edges.
    // Choose an actually measured case rather than assuming a codec-specific size.
    function pngChunk(type, payload) {
      const bytes = new Uint8Array(payload.length + 12)
      const view = new DataView(bytes.buffer)
      view.setUint32(0, payload.length)
      bytes.set(new TextEncoder().encode(type), 4)
      bytes.set(payload, 8)
      let crc = 0xffffffff
      for (const byte of bytes.subarray(4, -4)) {
        crc ^= byte
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
      }
      view.setUint32(bytes.length - 4, (crc ^ 0xffffffff) >>> 0)
      return bytes
    }
    let tiny
    for (const size of [1, 2, 4, 8, 16, 24, 32]) {
      const stride = Math.ceil(size / 8) + 1
      const raw = new Uint8Array(stride * size)
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) if ((x + y) % 2) raw[y * stride + 1 + (x >>> 3)] |= 1 << (7 - x % 8)
      }
      const compressed = await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer()
      const header = new Uint8Array(13)
      const view = new DataView(header.buffer)
      view.setUint32(0, size); view.setUint32(4, size); header[8] = 1
      const original = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header), pngChunk('IDAT', new Uint8Array(compressed)), pngChunk('IEND', new Uint8Array())], { type: 'image/png' })
      const bitmap = await createImageBitmap(original)
      const candidateCanvas = new OffscreenCanvas(size, size)
      candidateCanvas.getContext('2d').drawImage(bitmap, 0, 0)
      bitmap.close()
      const candidate = await candidateCanvas.convertToBlob({ type: 'image/webp', quality: 0.93 })
      candidateCanvas.width = candidateCanvas.height = 0
      if (candidate.type === 'image/webp' && candidate.size >= original.size) {
        tiny = { ...await descriptor(original, 'tiny.png', { width: size, height: size }), candidateWebpSize: candidate.size }
        break
      }
    }
    if (!tiny) throw new Error('No real no-benefit PNG fixture found in the bounded candidate set')
    const svg = await descriptor(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="24" height="18"><rect width="24" height="18" fill="red"/></svg>'], { type: 'image/svg+xml' }), 'vector.svg', { width: 24, height: 18 })
    return { png, jpeg, tiny, svg }
  })
  const files = Object.fromEntries(Object.entries(samples).map(([key, value]) => [key, { ...value, buffer: Buffer.from(value.base64, 'base64') }]))
  report.originalFiles = Object.fromEntries(Object.entries(files).map(([key, file]) => [key, {
    name: file.name, type: file.type, size: file.size, sha256: sha256(file.buffer), width: file.width, height: file.height,
    ...(file.candidateWebpSize === undefined ? {} : { candidateWebpSize: file.candidateWebpSize }),
  }]))
  await page.evaluate(() => {
    window.__uploadProgressSamples = []
    window.__uploadProgressObserver = new MutationObserver(() => {
      for (const progress of document.querySelectorAll('[role="progressbar"]')) {
        if (!(progress instanceof HTMLElement) || !progress.getClientRects().length) continue
        const percent = Number(progress.getAttribute('aria-valuenow'))
        const name = progress.getAttribute('aria-label')
        const previous = window.__uploadProgressSamples.at(-1)
        if (!previous || previous.name !== name || previous.percent !== percent) {
          window.__uploadProgressSamples.push({ at: performance.now(), name, percent, text: progress.textContent })
        }
      }
    })
    window.__uploadProgressObserver.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-valuenow'], characterData: true })
  })
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', report.throttle)
  const input = page.locator('.history-message-editor-input')
  const picker = () => page.locator('.history-message-editor-footer > input[type=file]')
  const rows = () => page.locator('.thread-composer-attachment')
  const readDraft = () => page.locator('#upload-draft-state').evaluate(node => JSON.parse(node.textContent || '{}'))
  const select = async file => { assertWithinDeadline(); await picker().setInputFiles({ name: file.name, mimeType: file.type, buffer: file.buffer }) }
  const newEditor = async () => { await page.locator('#new-editor').click(); await input.waitFor(); await expect(rows()).toHaveCount(0) }
  const waitUpload = async index => {
    await expect.poll(() => Boolean(uploads[index - 1]?.parsedAt), { timeout: 30000 }).toBe(true)
    return uploads[index - 1]
  }
  const waitReady = async () => { await expect(rows()).toHaveCount(1); await expect(rows()).toHaveAttribute('data-state', 'ready') }
  const assertDecoded = async (entry, original, expectedType) => {
    assert.equal(entry.file.type, expectedType)
    if (expectedType === 'image/webp') {
      assert.equal(entry.bytes.toString('ascii', 0, 4), 'RIFF')
      assert.equal(entry.bytes.toString('ascii', 8, 12), 'WEBP')
      assert.ok(entry.file.size < original.size, 'Converted upload is smaller than original')
    }
    const dimensions = await page.evaluate(async ({ base64, type }) => {
      const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([bytes], { type }))
      try { return { width: bitmap.width, height: bitmap.height } } finally { bitmap.close() }
    }, { base64: entry.bytes.toString('base64'), type: entry.file.type })
    assert.deepEqual(dimensions, { width: original.width, height: original.height }, 'Real uploaded bytes decode to original dimensions')
    return dimensions
  }

  uploadMode = 'hold'
  await select(files.png)
  await expect(rows()).toHaveAttribute('data-state', 'uploading')
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled()
  const progress = page.getByRole('progressbar')
  await expect.poll(async () => {
    const value = Number(await progress.getAttribute('aria-valuenow'))
    return value > 0 && value < 100
  }).toBe(true)
  const preview = await rows().locator('img').getAttribute('src')
  const duringDraft = 'Newer text typed while this image uploads.'
  await input.fill(duringDraft)
  await input.evaluate(node => node.setSelectionRange(6, 16))
  await page.screenshot({ path: join(artifacts, 'upload-progress.png') })
  const first = await waitUpload(1)
  await expect(rows()).toHaveAttribute('data-state', 'processing')
  await expect(rows().getByRole('status')).toHaveText('Processing…')
  await page.screenshot({ path: join(artifacts, 'upload-processing.png') })
  const progressSamples = await page.evaluate(() => window.__uploadProgressSamples.filter(sample => sample.name === 'raster.webp' && sample.percent > 0 && sample.percent < 100))
  assert.ok(progressSamples.length >= 2, 'At least two real intermediate progress values are visible')
  assert.ok(progressSamples.some((sample, index) => index > 0 && sample.percent > progressSamples[index - 1].percent), 'Visible progress increases during the throttled upload')
  assert.equal(first.file.name, 'raster.webp')
  const pngDimensions = await assertDecoded(first, files.png, 'image/webp')
  expected503 = 1
  releaseUpload(first, 503)
  await expect(rows()).toHaveAttribute('data-state', 'failed')
  await expect(rows().getByRole('alert')).toHaveText('Upload failed')
  assert.equal(await input.inputValue(), duringDraft)
  assert.deepEqual(await input.evaluate(node => [node.selectionStart, node.selectionEnd]), [6, 16], 'Upload and failure preserve the selected draft range')
  assert.equal(await rows().locator('img').getAttribute('src'), preview)
  assert.equal((await readDraft()).draft.incompleteImages.length, 1)
  await page.screenshot({ path: join(artifacts, 'upload-failed.png') })
  uploadMode = 'hold'
  await rows().getByRole('button', { name: 'Retry upload of raster.webp', exact: true }).click()
  const retry = await waitUpload(2)
  assert.equal(uploads.length, 2, 'One manual retry produces exactly one new request')
  assert.deepEqual(retry.file, first.file, 'Retry preserves exact compressed file bytes and metadata, excluding multipart boundaries')
  releaseUpload(retry)
  await waitReady()
  assert.equal(await input.inputValue(), duringDraft)
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled()
  assert.equal((await readDraft()).draft.imageUrls.length, 1)
  report.scenarios.pngProgressFailureRetry = { passed: true, progressSamples, decoded: pngDimensions, attempts: [first.file, retry.file], draftPreserved: true, initialSelectionPreserved: true }

  await newEditor()
  await select(files.jpeg)
  const jpeg = await waitUpload(3)
  await waitReady()
  assert.equal(jpeg.file.name, 'raster.webp')
  report.scenarios.jpegCompression = { passed: true, original: report.originalFiles.jpeg, uploaded: jpeg.file, decoded: await assertDecoded(jpeg, files.jpeg, 'image/webp') }

  await newEditor()
  await select(files.tiny)
  const tiny = await waitUpload(4)
  await waitReady()
  assert.deepEqual(tiny.file, { name: files.tiny.name, type: files.tiny.type, size: files.tiny.size, sha256: sha256(files.tiny.buffer) }, 'A real no-benefit WebP conversion uploads original PNG bytes')
  report.scenarios.noBenefitKeepsOriginal = { passed: true, original: report.originalFiles.tiny, uploaded: tiny.file, decoded: await assertDecoded(tiny, files.tiny, 'image/png') }

  await newEditor()
  await select(files.svg)
  const svg = await waitUpload(5)
  await waitReady()
  assert.deepEqual(svg.file, { name: files.svg.name, type: files.svg.type, size: files.svg.size, sha256: sha256(files.svg.buffer) }, 'Unsupported SVG is uploaded byte-for-byte without rasterization')
  report.scenarios.unsupportedKeepsOriginal = { passed: true, uploaded: svg.file }

  for (const action of ['remove', 'unmount']) {
    await newEditor()
    const count = uploads.length
    uploadMode = 'hold'
    const [request] = await Promise.all([page.waitForEvent('request', isUpload), select(files.svg)])
    const late = await waitUpload(count + 1)
    assert.equal(late.mode, 'hold')
    assert.equal(uploads.length, count + 1, 'Exactly one held request belongs to the current attachment')
    await expect(rows()).toHaveAttribute('data-state', 'processing')
    assert.equal(uploadTerminals.has(request), false, 'The original HTTP request is still pending before cancellation')
    if (action === 'remove') await rows().getByRole('button', { name: 'Cancel upload of vector.svg', exact: true }).click()
    else { await page.locator('#close-editor').click(); await expect(page.locator('#closed-editor')).toBeVisible() }
    await expect(rows()).toHaveCount(0)
    if (action === 'unmount') await newEditor()
    releaseUpload(late)
    await expect.poll(() => uploadTerminals.has(request), { timeout: 10000 }).toBe(true)
    await expect.poll(() => Boolean(late.responseClosedAt), { timeout: 10000 }).toBe(true)
    await page.evaluate(() => new Promise(resolveFrames => requestAnimationFrame(() => requestAnimationFrame(resolveFrames))))
    await expect(rows()).toHaveCount(0)
    const settledDraft = (await readDraft()).draft
    assert.deepEqual(settledDraft.imageUrls, [], 'A late canceled response does not restore an attachment URL')
    assert.deepEqual(settledDraft.incompleteImages ?? [], [], 'Canceled attachment slots do not reappear')
    assert.equal(uploads.length, count + 1, 'Cancellation does not start another upload')
    report.scenarios[action + 'RejectsLateResponse'] = {
      passed: true, upload: late.file, releasedAt: late.releasedAt, browserTerminal: uploadTerminals.get(request),
      serverClosedAt: late.responseClosedAt, releaseAfterClose: Boolean(late.releaseAfterClose),
    }
  }
  assert.equal(uploads.length, 7, 'Every gesture has exactly its intended request count')
  assert.deepEqual(serverErrors, [])
  assert.deepEqual(report.browserErrors, [])
  assert.deepEqual(report.blockedRequests, [])
  assert.equal(expected503, 0, 'Only the deliberately released503 console error was consumed')
  assert.equal(report.expectedConsoleErrors.length, 1)
  report.scenarioAssertionsPassed = true
  await page.screenshot({ path: join(artifacts, 'upload-final.png') })
}

try {
  // Closing the owned browser on timeout also rejects pending Playwright calls.
  deadline = setTimeout(() => {
    timedOut = true
    report.errors.push('Upload acceptance exceeded180 seconds')
    timeoutClose = Promise.resolve(browser?.close()).catch(error => report.errors.push('Timeout browser cleanup: ' + String(error)))
  }, 180000)
  await main()
} catch (error) {
  report.errors.push(String(error.stack ?? error))
} finally {
  clearTimeout(deadline)
  for (const entry of uploads) {
    if (!entry.releasedAt && entry.file) {
      try { releaseUpload(entry) } catch (error) { report.errors.push('Held response cleanup: ' + String(error)) }
    }
  }
  try { await context?.close() } catch (error) { report.errors.push('Context cleanup: ' + String(error)) }
  try { await browser?.close() } catch (error) { report.errors.push('Browser cleanup: ' + String(error)) }
  await timeoutClose
  if (fixtureServer) {
    fixtureServer.closeAllConnections()
    await new Promise(resolveClose => fixtureServer.close(error => { if (error) report.errors.push('Server cleanup: ' + String(error)); resolveClose() }))
  }
  try { rmSync(buildDir, { recursive: true, force: true }) } catch (error) { report.errors.push('Build cleanup: ' + String(error)) }
  try { report.sourceAfter = inputHashes(); assert.deepEqual(report.sourceAfter, report.sourceBefore); report.identityStable = true }
  catch (error) { report.identityStable = false; report.errors.push('Input identity: ' + String(error)) }
  report.uploads = uploads.map(publicUpload)
  report.serverErrors = serverErrors
  report.buildDirectory = { path: buildDir, removed: !existsSync(buildDir) }
  report.finishedAt = now()
  report.passed = report.scenarioAssertionsPassed === true && report.identityStable && report.buildDirectory.removed
    && report.errors.length === 0 && serverErrors.length === 0 && report.browserErrors.length === 0 && report.blockedRequests.length === 0
  writeFileSync(join(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify({ passed: report.passed, report: join(artifacts, 'report.json'), scenarios: Object.keys(report.scenarios), errors: report.errors }))
  if (!report.passed) process.exitCode = 1
}
