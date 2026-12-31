import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import express from 'express'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'
import { ToolNotificationPreview } from '../src/server/toolOutputProjection.ts'

const root = process.cwd()
const reportPath = process.env.CODES_OUTPUT_WINDOW_REPORT ?? '/tmp/codes-b16-output-window-browser-report.json'
const artifacts = process.env.CODES_OUTPUT_WINDOW_ARTIFACTS ?? '/tmp/codes-b16-output-window-browser-artifacts'
const buildDir = mkdtempSync(join(tmpdir(), 'codes-output-window-browser-'))
const paths = [
  'src/components/content/ThreadToolOutput.vue',
  'src/components/content/ThreadCommandExecution.vue',
  'src/components/content/threadOutputWindow.ts',
  'src/components/content/threadDisclosureState.ts',
  'src/components/content/threadToolOutputContent.ts',
  'src/components/content/ThreadToolOutputPreview.vue',
  'src/server/toolOutputProjection.ts',
  'scripts/output-window-browser-fixture.ts',
  'scripts/output-window-browser-fixture.html',
  'scripts/test-output-window-browser.mjs',
]
const hash = value => createHash('sha256').update(value).digest('hex')
const sourceHashes = () => Object.fromEntries(paths.map(path => [path, hash(readFileSync(resolve(path)))]))
const report = { root, startedAt: new Date().toISOString(), passed: false, checks: [], browserErrors: [], blockedRequests: [], rpcRequests: [], sourceBefore: sourceHashes() }
mkdirSync(artifacts, { recursive: true })
const check = (name, passed, observed = {}) => {
  report.checks.push({ name, passed, observed })
  assert.ok(passed, name + ': ' + JSON.stringify(observed))
}
const saveReport = () => {
  report.completedAt = new Date().toISOString()
  report.sourceAfter = sourceHashes()
  report.sourceStable = JSON.stringify(report.sourceBefore) === JSON.stringify(report.sourceAfter)
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
}
let server
let browser
let page
let currentCheck = 'initial build'
try {
  await build({
    configFile: false, root, plugins: [vue(), tailwindcss()],
    build: { outDir: buildDir, emptyOutDir: true, rollupOptions: { input: { fixture: resolve('scripts/output-window-browser-fixture.html') } } },
  })
  const app = express()
  app.get('/favicon.ico', (_request, response) => response.status(204).end())
  app.use(express.static(buildDir, { fallthrough: false }))
  server = createServer(app)
  await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done) })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = 'http://127.0.0.1:' + address.port
  browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US', reducedMotion: 'reduce' })
  await context.addInitScript(() => {
    window.__outputWindowCopied = ''
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async value => { window.__outputWindowCopied = value },
    } })
  })
  page = await context.newPage()
  page.on('pageerror', error => report.browserErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') report.browserErrors.push(message.text()) })
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === base && !url.pathname.startsWith('/codex-api/')) return route.continue()
    report.blockedRequests.push(url.href)
    return route.abort()
  })
  const pending = []
  await page.routeWebSocket(/.*/, socket => {
    if (socket.url() !== 'ws://127.0.0.1:' + address.port + '/codex-api/rpc') {
      report.blockedRequests.push(socket.url())
      return socket.close()
    }
    socket.onMessage(value => {
      const request = JSON.parse(String(value))
      report.rpcRequests.push(request)
      pending.push({ request, socket })
    })
  })
  await page.goto(base + '/scripts/output-window-browser-fixture.html', { waitUntil: 'networkidle' })
  const host = page.locator('#command-host')
  const toggle = host.locator('.command-execution-row')
  const output = host.locator('.thread-tool-output-text')
  const pager = host.locator('.output-pages span')
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const reset = options => page.evaluate(options => window.__outputWindowFixture.reset(options), options)
  const open = async () => {
    await toggle.waitFor()
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await settle()
  }
  const read = async (threadId, turnId, itemId = 'output-command') => {
    await expect.poll(() => pending.length).toBe(1)
    const next = pending.shift()
    assert.equal(next.request.method, 'thread/items/read')
    assert.deepEqual(next.request.params, { threadId, turnId, itemIds: [itemId], deferImages: true })
    return next
  }
  const respond = (read, value) => read.socket.send(JSON.stringify({ jsonrpc: '2.0', id: read.request.id, result: {
    threadId: read.request.params.threadId, data: [{ turnId: read.request.params.turnId, item: {
      id: read.request.params.itemIds[0], type: 'commandExecution', command: 'bun output-window-fixture', cwd: '/fixture',
      status: 'completed', aggregatedOutput: value, exitCode: 0, durationMs: 100,
    } }],
  } }))
  const fail = read => read.socket.send(JSON.stringify({ jsonrpc: '2.0', id: read.request.id, error: { code: -32000, message: 'Synthetic output failure' } }))
  const metrics = () => output.evaluate(node => ({ top: node.scrollTop, max: Math.max(0, node.scrollHeight - node.clientHeight), chars: node.textContent.length }))
  const setTop = async value => {
    await output.evaluate((node, value) => { node.scrollTop = value; node.dispatchEvent(new Event('scroll', { bubbles: true })) }, value)
    await settle()
    return metrics()
  }
  const visibleCharacter = () => output.evaluate(node => {
    const text = node.firstChild
    const value = node.textContent
    const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight) || 18
    const topAt = offset => {
      const range = document.createRange()
      range.setStart(text, offset)
      range.setEnd(text, offset + 1)
      return range.getBoundingClientRect().top - node.getBoundingClientRect().top - node.clientTop
    }
    let low = 0
    let high = Math.max(0, value.length - 1)
    while (low < high) {
      const middle = Math.floor((low + high) / 2)
      if (topAt(middle) + lineHeight <= 1) low = middle + 1
      else high = middle
    }
    return { sample: value.slice(low, low + 40), top: topAt(low), offset: low, lineHeight }
  })
  const expectReading = async (expected, name) => {
    await expect.poll(async () => (await visibleCharacter()).sample).toBe(expected.sample)
    const actual = await visibleCharacter()
    check(name, Math.abs(actual.top - expected.top) <= 1, { expected, actual, metrics: await metrics() })
  }
  const firstPage = value => {
    let end = Math.min(32_000, value.length)
    const previous = value.charCodeAt(end - 1), next = value.charCodeAt(end)
    if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--
    return value.slice(0, end)
  }
  const allPages = async expected => {
    const result = await page.evaluate(async () => {
      const host = document.querySelector('#command-host')
      const button = label => [...host.querySelectorAll('.output-pages button')].find(node => node.textContent === label)
      const first = button('First page')
      if (first && !first.disabled) { first.click(); await window.__outputWindowFixture.flush() }
      const values = []
      let maxChars = 0
      let splitPair = false
      let guard = 0
      while (true) {
        const value = host.querySelector('.thread-tool-output-text').textContent
        values.push(value)
        maxChars = Math.max(maxChars, value.length)
        const first = value.charCodeAt(0), last = value.charCodeAt(value.length - 1)
        splitPair ||= first >= 0xdc00 && first <= 0xdfff || last >= 0xd800 && last <= 0xdbff
        const next = button('Next page')
        if (!next || next.disabled) break
        if (++guard > 1_000) throw new Error('Output pagination did not terminate')
        next.click()
        await window.__outputWindowFixture.flush()
      }
      const value = values.join('')
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
      return { pages: values.length, length: value.length, maxChars, splitPair, sha256: [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('') }
    })
    assert.equal(result.length, expected.length)
    assert.equal(result.sha256, hash(expected))
    assert.ok(result.maxChars <= 32_001)
    assert.equal(result.splitPair, false)
    await settle()
    return result
  }

  // The complete source remains reachable without ever mounting it at once.
  for (const scenario of [
    { id: 'exact-limit', value: 'a'.repeat(32_000) },
    { id: 'one-meg-single-line', value: 'b'.repeat(1_048_576 - 12) + 'ONE-MEG-END!' },
    { id: 'over-cache-budget', value: 'c'.repeat(8 * 1024 * 1024 + 87) + 'OVER-CACHE-END!' },
    { id: 'multiline-surrogate', value: 'd'.repeat(31_999) + '😀' + Array.from({ length: 3_000 }, (_, index) => '\n中文 row ' + index + ' payload').join('') + '\nUNICODE-END' },
  ]) {
    currentCheck = scenario.id
    const before = report.rpcRequests.length
    await reset({ threadId: scenario.id, turnId: 'large-turn', output: 'Saved preview.', deferred: true })
    await open()
    await expect(host.getByText('Loading full output…', { exact: true })).toBeVisible()
    check(scenario.id + '-one-click-no-second-show', await host.getByRole('button', { name: 'Show full output', exact: true }).count() === 0)
    respond(await read(scenario.id, 'large-turn'), scenario.value)
    await expect(output).toHaveText(firstPage(scenario.value))
    const collected = await allPages(scenario.value)
    check(scenario.id + '-bounded-contiguous-all-pages', report.rpcRequests.length === before + 1, collected)
    if (scenario.id === 'one-meg-single-line') {
      await host.getByRole('button', { name: 'First page', exact: true }).click()
      await host.getByRole('button', { name: 'Next page', exact: true }).click()
      await setTop(480)
      const bookmark = { page: await pager.textContent(), text: await output.textContent(), top: (await metrics()).top }
      await toggle.click()
      await expect(output).toHaveCount(0)
      await open()
      await expect(pager).toHaveText(bookmark.page)
      await expect(output).toHaveText(bookmark.text)
      await expect.poll(async () => (await metrics()).top).toBe(bookmark.top)
      check('completed-close-reopen-restores-page-offset-without-read', report.rpcRequests.length === before + 1, { page: bookmark.page, top: bookmark.top })
    }
    if (scenario.id === 'over-cache-budget') {
      // The cache intentionally does not retain >8 Mi characters. Preview
      // and Copy share their one new exact-item read, then copy all bytes.
      const previewReads = report.rpcRequests.length
      await page.locator('#open-preview').click()
      const dialog = page.getByRole('dialog', { name: 'Command output' })
      await dialog.waitFor()
      const exact = await read(scenario.id, 'large-turn')
      await dialog.getByRole('button', { name: 'Copy output', exact: true }).click()
      await settle()
      assert.equal(report.rpcRequests.length, previewReads + 1)
      respond(exact, scenario.value)
      await expect.poll(() => page.evaluate(() => window.__outputWindowCopied.length)).toBe(scenario.value.length)
      const copied = await page.evaluate(async () => {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(window.__outputWindowCopied))
        return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
      })
      const previewChars = await dialog.locator('.thread-tool-output-text').evaluate(node => node.textContent.length)
      check('over-cache-full-copy-shares-read-and-preview-stays-bounded', copied === hash(scenario.value) && previewChars <= 32_001, { copiedLength: scenario.value.length, copiedSha256: copied, previewChars, exactReads: report.rpcRequests.length - previewReads })
      await page.screenshot({ path: join(artifacts, 'large-command-preview.png') })
      await dialog.getByRole('button', { name: 'Close', exact: true }).click()
      await dialog.waitFor({ state: 'detached' })
    }
  }

  const live = Array.from({ length: 240 }, (_, index) => 'live unique row ' + String(index).padStart(4, '0') + ' payload data\n').join('')
  const prefix = Array.from({ length: 2_000 }, (_, index) => 'archived prefix row ' + index + '\n').join('')
  const full = prefix + live + 'FINAL COMMAND END\n'
  currentCheck = 'live-short-follow-and-complete'
  await reset({ threadId: 'live-follow', turnId: 'live-turn', status: 'inProgress', output: live, deferred: true, origin: 'suffix' })
  const liveStartReads = report.rpcRequests.length
  await open()
  await expect(output).toHaveText(live)
  await expect.poll(async () => { const value = await metrics(); return value.max - value.top }).toBeLessThanOrEqual(1)
  await page.evaluate(value => window.__outputWindowFixture.replaceOutput(value), live + 'later live line\n')
  await expect.poll(async () => { const value = await metrics(); return value.max - value.top }).toBeLessThanOrEqual(1)
  check('live-short-output-keeps-one-page-and-follows-without-rpc', await pager.count() === 0 && report.rpcRequests.length === liveStartReads, await metrics())
  await page.evaluate(() => window.__outputWindowFixture.complete('Different saved prefix.', true))
  const followRead = await read('live-follow', 'live-turn')
  await expect(output).toContainText('later live line')
  respond(followRead, prefix + live + 'later live line\nFINAL COMMAND END\n')
  await expect(output).toContainText('FINAL COMMAND END')
  await expect.poll(async () => { const value = await metrics(); return value.max - value.top }).toBeLessThanOrEqual(1)
  const followPage = await pager.textContent()
  const followNumbers = followPage.match(/Page (\d+) of (\d+)/)
  check('live-to-completed-bottom-reader-lands-on-final-page', followNumbers?.[1] === followNumbers?.[2], { page: followPage, metrics: await metrics() })

  currentCheck = 'detached-completion-reader'
  await reset({ threadId: 'live-detached', turnId: 'live-turn', status: 'inProgress', output: live, deferred: true, origin: 'suffix' })
  await open()
  await setTop(620)
  const detached = await visibleCharacter()
  await page.evaluate(() => window.__outputWindowFixture.complete('Different saved prefix.', true))
  const detachedRead = await read('live-detached', 'live-turn')
  await expect(output).toHaveText(live)
  await setTop(800)
  const whilePending = await visibleCharacter()
  respond(detachedRead, full)
  await expectReading(whilePending, 'completion-preserves-reader-who-moved-during-full-read')
  check('detached-reading-actually-moved-before-result', detached.sample !== whilePending.sample, { initial: detached.sample, pending: whilePending.sample })

  currentCheck = 'pending-completion-close-reopen'
  await reset({ threadId: 'live-remount', turnId: 'live-turn', status: 'inProgress', output: live, deferred: true, origin: 'suffix' })
  await open()
  await setTop(900)
  const beforeClose = await visibleCharacter()
  await page.evaluate(() => window.__outputWindowFixture.complete('Changed saved prefix.', true))
  const remountRead = await read('live-remount', 'live-turn')
  await toggle.click()
  await expect(output).toHaveCount(0)
  await open()
  const pendingBookmark = await page.evaluate(() => window.__outputWindowFixture.bookmark())
  check('pending-completion-retains-only-bounded-bookmark', !!pendingBookmark?.outputCompletion?.anchor && pendingBookmark.outputCompletion.anchor.text.length <= 192, { bookmark: pendingBookmark })
  assert.equal(pending.length, 0, 'reopen should join its already in-flight exact read')
  respond(remountRead, full)
  await expectReading(beforeClose, 'pending-completion-remount-restores-live-reading-target')
  await page.screenshot({ path: join(artifacts, 'completion-reading-bookmark.png') })

  currentCheck = 'completion-failure-retry'
  await reset({ threadId: 'live-retry', turnId: 'live-turn', status: 'inProgress', output: live, deferred: true, origin: 'suffix' })
  await open()
  await setTop(500)
  const retryPosition = await visibleCharacter()
  await page.evaluate(() => window.__outputWindowFixture.complete('Saved preview.', true))
  fail(await read('live-retry', 'live-turn'))
  await expect(host.getByText('Could not load full output', { exact: true })).toBeVisible()
  await expect(output).toHaveText(live)
  await host.getByRole('button', { name: 'Retry', exact: true }).click()
  respond(await read('live-retry', 'live-turn'), full)
  await expectReading(retryPosition, 'completion-failure-and-retry-preserve-reading-target')

  currentCheck = 'thread-turn-item-scope'
  const scoped = 'scope-a row payload\n'.repeat(6_000)
  await reset({ threadId: 'scope-a', turnId: 'scope-turn-a', itemId: 'shared-item', deferred: true })
  await open()
  respond(await read('scope-a', 'scope-turn-a', 'shared-item'), scoped)
  await expect(output).toHaveText(firstPage(scoped))
  await host.getByRole('button', { name: 'Next page', exact: true }).click()
  await setTop(480)
  const scopeBookmark = { page: await pager.textContent(), text: await output.textContent(), top: (await metrics()).top }
  for (const target of [{ threadId: 'scope-b', turnId: 'scope-turn-a' }, { threadId: 'scope-a', turnId: 'scope-turn-b' }]) {
    await page.evaluate(options => window.__outputWindowFixture.switchScope(options), { ...target, itemId: 'shared-item', deferred: true })
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await open()
    respond(await read(target.threadId, target.turnId, 'shared-item'), 'isolated ' + target.threadId + '/' + target.turnId + '\n' + 'separate row\n'.repeat(3_500))
    await expect(pager).toHaveText(/Page 1 of /)
    await expect.poll(async () => (await metrics()).top).toBe(0)
    check('same-item-scope-isolated-' + target.threadId + '-' + target.turnId, (await output.textContent()).startsWith('isolated ' + target.threadId + '/' + target.turnId))
  }
  const returnReads = report.rpcRequests.length
  await page.evaluate(() => window.__outputWindowFixture.switchScope({ threadId: 'scope-a', turnId: 'scope-turn-a', itemId: 'shared-item', deferred: true }))
  await open()
  await expect(pager).toHaveText(scopeBookmark.page)
  await expect(output).toHaveText(scopeBookmark.text)
  await expect.poll(async () => (await metrics()).top).toBe(scopeBookmark.top)
  check('returning-to-original-scope-restores-page-and-offset', report.rpcRequests.length === returnReads, { page: scopeBookmark.page, top: scopeBookmark.top })

  currentCheck = 'unmount-late-response'
  await reset({ threadId: 'late-output', turnId: 'late-turn', deferred: true })
  await open()
  const lateRead = await read('late-output', 'late-turn')
  await page.evaluate(() => window.__outputWindowFixture.setMounted(false))
  respond(lateRead, 'late completed output\n' + 'late row\n'.repeat(8_000))
  await settle()
  check('unmounted-output-ignores-late-ui-response', await host.locator('.thread-tool-output').count() === 0)
  const lateReads = report.rpcRequests.length
  await page.evaluate(() => window.__outputWindowFixture.setMounted(true))
  await open()
  await expect(output).toContainText('late completed output')
  check('remount-uses-shared-completed-exact-read', report.rpcRequests.length === lateReads && (await metrics()).chars <= 32_001, await metrics())

  currentCheck = 'nondeferred-authoritative-correction'
  await reset({ threadId: 'inline-correction', turnId: 'inline-turn', status: 'inProgress', output: live, deferred: false })
  await open()
  const inlineReads = report.rpcRequests.length
  await page.evaluate(value => window.__outputWindowFixture.complete(value, false), prefix + live + 'FIRST INLINE END')
  await expect(output).toContainText('FIRST INLINE END')
  await page.evaluate(value => window.__outputWindowFixture.replaceOutput(value), prefix + live + 'FIXED INLINE END')
  await expect(output).toContainText('FIXED INLINE END')
  check('nondeferred-completion-keeps-following-authoritative-output-corrections', report.rpcRequests.length === inlineReads && (await metrics()).chars <= 32_001, await metrics())

  for (const origin of ['prefix', 'suffix']) {
    currentCheck = 'repeated-' + origin + '-pending-remount'
    const row = 'repeated log line payload\n'
    const preview = row.repeat(240)
    const fullLog = row.repeat(4_000)
    const scope = 'repeated-' + origin
    await reset({ threadId: scope, turnId: 'repeated-turn', status: 'inProgress', output: preview, deferred: true, origin: origin === 'suffix' ? 'prefix' : origin })
    await open()
    await setTop(950)
    const visible = await visibleCharacter()
    const oldBookmark = await page.evaluate(() => window.__outputWindowFixture.bookmark())
    const sourceLength = preview.length
    if (origin === 'suffix') {
      // The same repeated text can acquire new provenance without a body,
      // status, page or length change. The saved rendered range must update.
      await page.evaluate(() => window.__outputWindowFixture.replaceOrigin('suffix'))
    }
    await page.evaluate(() => window.__outputWindowFixture.completeAndRemount('Saved prefix.', true))
    const completion = await read(scope, 'repeated-turn')
    const saved = await page.evaluate(() => window.__outputWindowFixture.bookmark())
    assert.ok(saved?.outputCompletion?.anchor, 'same-update remount captures its live reading bookmark')
    const anchor = saved.outputCompletion.anchor
    assert.equal(anchor.origin, origin)
    const target = (origin === 'suffix' ? fullLog.length - sourceLength : 0) + anchor.sourceOffset
    const expectedPage = Math.floor(target / 32_000)
    respond(completion, fullLog)
    await expect(pager).toHaveText('Page ' + (expectedPage + 1) + ' of ' + Math.ceil(fullLog.length / 32_000))
    await expectReading(visible, 'repeated-' + origin + '-same-update-remount-keeps-visible-row')
    const mapped = await visibleCharacter()
    check('repeated-' + origin + '-keeps-original-range', expectedPage * 32_000 + mapped.offset === target, {
      oldBookmark, anchor, target, expectedPage, mappedOffset: mapped.offset,
    })
  }

  currentCheck = 'production-projected-prefix'
  {
    const projection = new ToolNotificationPreview()
    const threadId = 'projected-prefix'
    const turnId = 'projection-turn'
    const row = 'production repeated log line payload\n'
    let livePreview = ''
    let deferred = false
    for (let index = 0; index < 33; index++) {
      const projected = projection.project({ method: 'item/commandExecution/outputDelta', params: {
        threadId, turnId, itemId: 'output-command', delta: row,
      } }, threadId)
      if (projected) { livePreview += projected.params.delta; deferred ||= projected.params.outputDeferred === true }
    }
    assert.equal(livePreview, row.repeat(32))
    assert.equal(deferred, true)
    await reset({ threadId, turnId, status: 'inProgress', output: livePreview, deferred })
    await open()
    await setTop(120)
    const visible = await visibleCharacter()
    await page.evaluate(() => window.__outputWindowFixture.completeAndRemount('', true))
    const exact = await read(threadId, turnId)
    const bookmark = await page.evaluate(() => window.__outputWindowFixture.bookmark())
    assert.equal(bookmark.outputCompletion.anchor.origin, 'prefix')
    respond(exact, row.repeat(1_000))
    await expect(pager).toHaveText('Page 1 of 2')
    await expectReading(visible, 'production-projected-deferred-prefix-keeps-early-reading-range')
  }

  currentCheck = 'final invariants'
  check('all-rpc-reads-are-exact-items-without-history-polling', report.rpcRequests.every(request => request.method === 'thread/items/read' && request.params.itemIds.length === 1), { count: report.rpcRequests.length })
  check('all-pending-output-reads-resolved', pending.length === 0, { pending: pending.length })
  check('no-browser-errors-or-network-escape', report.browserErrors.length === 0 && report.blockedRequests.length === 0, { browserErrors: report.browserErrors, blockedRequests: report.blockedRequests })
  check('source-remained-stable', JSON.stringify(report.sourceBefore) === JSON.stringify(sourceHashes()))
  report.passed = true
  saveReport()
  console.log(JSON.stringify(report, null, 2))
} catch (error) {
  report.failure = { currentCheck, message: error instanceof Error ? error.message : String(error) }
  if (page) await page.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true }).catch(() => {})
  saveReport()
  console.error(JSON.stringify(report, null, 2))
  throw error
} finally {
  if (browser) await browser.close()
  if (server?.listening) await new Promise(done => server.close(done))
  rmSync(buildDir, { recursive: true, force: true })
}
