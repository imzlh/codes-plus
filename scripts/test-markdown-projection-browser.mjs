import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright'

const repository = resolve(process.env.CODES_REPO_ROOT ?? process.cwd())
const reportPath = resolve(process.env.CODES_MARKDOWN_REPORT ?? '/tmp/codes-b22-markdown-projection-browser-report.json')
const artifactDir = resolve(process.env.CODES_MARKDOWN_ARTIFACT_DIR ?? mkdtempSync(join(tmpdir(), 'codes-b22-markdown-artifacts-')))
const buildDir = mkdtempSync(join(tmpdir(), 'codes-b22-markdown-build-'))
mkdirSync(artifactDir, { recursive: true })
const ownedPaths = [
  'src/components/content/ThreadMessageMarkdown.vue',
  'src/components/content/ThreadInlineSegments.vue',
  'src/components/content/ThreadImageThumbnail.vue',
  'src/components/content/threadMarkdownProjection.ts',
  'src/components/content/threadMarkdownBlocks.ts',
  'src/components/content/threadMarkdownItParser.ts',
  'src/components/content/threadInlineSegments.ts',
  'src/components/content/threadFileLinks.ts',
  'src/components/content/threadMath.ts',
  'scripts/markdown-projection-browser-fixture.html',
  'scripts/markdown-projection-browser-fixture.ts',
  'scripts/test-markdown-projection-browser.mjs',
]
const hash = value => createHash('sha256').update(value).digest('hex')
const sourceHashes = () => Object.fromEntries(ownedPaths.map(path => [path, hash(readFileSync(resolve(repository, path)))]))
const report = { passed: false, startedAt: new Date().toISOString(), checks: [], browserErrors: [], blockedRequests: [], sourceBefore: sourceHashes(), artifacts: artifactDir }
let server
let browser
function check(name, condition, observed = {}) { assert.ok(condition, name + ': ' + JSON.stringify(observed)); report.checks.push({ name, observed }) }
function checkEqual(name, actual, expected) { assert.deepEqual(actual, expected, name); report.checks.push({ name, observed: actual }) }
function frames(page) { return page.evaluate(() => new Promise(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)))) }

try {
  await build({
    configFile: false,
    root: repository,
    plugins: [vue(), tailwindcss()],
    build: { outDir: buildDir, emptyOutDir: true, rollupOptions: { input: { fixture: resolve(repository, 'scripts/markdown-projection-browser-fixture.html') } } },
  })
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === '/fixture-a.svg' || url.pathname === '/fixture-b.svg') {
        const fill = url.pathname.includes('-a') ? '#395fe6' : '#d24c59'
        return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="' + fill + '"/></svg>', { headers: { 'Content-Type': 'image/svg+xml' } })
      }
      if (url.pathname.startsWith('/codex-api/')) return new Response('unexpected api', { status: 500 })
      const relative = url.pathname === '/' ? '/index.html' : url.pathname
      const path = resolve(buildDir, '.' + relative)
      if (!path.startsWith(buildDir + '/')) return new Response(null, { status: 404 })
      const file = Bun.file(path)
      return await file.exists() ? new Response(file) : new Response(null, { status: 404 })
    },
  })
  const origin = server.url.origin
  browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'en-US', serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(15_000)
  page.on('pageerror', error => report.browserErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') report.browserErrors.push(message.text()) })
  await page.route('**/*', route => {
    const requestOrigin = new URL(route.request().url()).origin
    if (requestOrigin === origin) return route.continue()
    report.blockedRequests.push(route.request().url())
    return route.abort()
  })
  await page.routeWebSocket(/.*/, socket => {
    report.blockedRequests.push(socket.url())
    return socket.close()
  })
  await page.goto(origin + '/scripts/markdown-projection-browser-fixture.html', { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__markdownFixture?.ready === true)
  await page.locator('.message-image-button[data-state="ready"]').first().waitFor()
  await page.locator('.message-math-block .katex').waitFor()
  await frames(page)

  const before = await page.evaluate(() => window.__markdownFixture.getCounts())
  check('baseline has list and highlight work', before.listCalls > 0 && before.highlightCalls > 0, before)
  await page.evaluate(() => {
    const root = document.querySelector('.message-text-flow')
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      if (node.data.startsWith('Stable selected paragraph')) {
        const selection = getSelection()
        selection.removeAllRanges()
        const range = document.createRange()
        range.setStart(node, 0); range.setEnd(node, 6); selection.addRange(range)
        window.__markdownSelectedNode = node
        return
      }
    }
    throw new Error('stable selection text missing')
  })
  const selectedBefore = await page.evaluate(() => getSelection().toString())
  const copy = page.locator('button[data-code-copy="true"]').first()
  await copy.focus()
  await copy.evaluate(node => { window.__markdownCopyNode = node })
  await page.evaluate(() => window.__markdownFixture.append(' appended-one'))
  await page.getByText('Trailing paragraph appended-one', { exact: true }).waitFor()
  await frames(page)
  const afterAppend = await page.evaluate(() => window.__markdownFixture.getCounts())
  check('tail append skips unchanged list/highlight blocks', afterAppend.listCalls === before.listCalls && afterAppend.highlightCalls === before.highlightCalls, { before, afterAppend })
  const selectionAfter = await page.evaluate(() => ({ sameNode: getSelection().anchorNode === window.__markdownSelectedNode, text: getSelection().toString() }))
  check('tail append preserves selected early text', selectionAfter.sameNode && selectionAfter.text === selectedBefore, { selectedBefore, selectionAfter })
  check('tail append preserves focused code button', await page.evaluate(() => document.activeElement === window.__markdownCopyNode && window.__markdownCopyNode?.isConnected === true), {})

  const link = page.getByRole('link', { name: 'Relative source', exact: true })
  const oldHref = await link.getAttribute('href')
  await page.evaluate(() => window.__markdownFixture.setCwd('/fixture/changed'))
  await frames(page)
  const newHref = await link.getAttribute('href')
  check('cwd updates retained relative link', oldHref !== newHref && decodeURI(newHref).includes('/fixture/changed/src/source.ts'), { oldHref, newHref })

  const oldLabel = await copy.getAttribute('aria-label')
  await page.evaluate(() => window.__markdownFixture.setLanguage('zh-CN'))
  await frames(page)
  const zhLabel = await copy.getAttribute('aria-label')
  check('locale updates retained toolbar label', oldLabel !== zhLabel && zhLabel, { oldLabel, zhLabel })
  await page.evaluate(() => window.__markdownFixture.setLanguage('en'))
  await frames(page)

  const beforeHighlight = await page.evaluate(() => window.__markdownFixture.getCounts())
  await page.evaluate(() => window.__markdownFixture.setHighlightVersion(7))
  await page.locator('[data-fixture-highlight="7"]').waitFor()
  const afterHighlight = await page.evaluate(() => window.__markdownFixture.getCounts())
  check('highlight version invalidates retained code', afterHighlight.highlightCalls > beforeHighlight.highlightCalls, { beforeHighlight, afterHighlight })
  await page.evaluate(() => window.__markdownFixture.bumpMathVersion())
  await page.locator('.message-math-block .katex').waitFor()
  check('math remains rendered after version invalidation', await page.locator('.message-math-block .katex').count() > 0)

  const firstImage = page.locator('.message-image-button').first()
  await firstImage.evaluate(node => { window.__markdownFirstImage = node })
  await page.evaluate(() => window.__markdownFixture.addSecondImage())
  await page.locator('.message-image-button').nth(1).waitFor()
  check('retained first image DOM stays mounted', await page.evaluate(() => document.querySelector('.message-image-button') === window.__markdownFirstImage && window.__markdownFirstImage?.isConnected === true))
  await firstImage.click()
  checkEqual('first image opens current gallery at index zero', await page.evaluate(() => window.__markdownFixture.getGallery()), { images: [origin + '/fixture-a.svg', origin + '/fixture-b.svg'], index: 0 })
  await page.locator('.message-image-button').nth(1).click()
  check('second image opens current gallery at index one', (await page.evaluate(() => window.__markdownFixture.getGallery())).index === 1)

  await page.evaluate(() => window.__markdownFixture.setText(window.__markdownFixture.getBody().replace('Stable selected paragraph remains mounted.', 'Corrected paragraph now replaces the earlier content.')))
  await page.getByText('Corrected paragraph now replaces the earlier content.', { exact: true }).waitFor()
  check('nonappend correction updates early content', await page.getByText('Stable selected paragraph remains mounted.', { exact: true }).count() === 0)
  check('browser has no errors or escaped requests', report.browserErrors.length === 0 && report.blockedRequests.length === 0, { browserErrors: report.browserErrors, blockedRequests: report.blockedRequests })
  report.passed = true
  await page.screenshot({ path: join(artifactDir, 'markdown-projection-final.png'), fullPage: true })
} catch (error) {
  report.failure = String(error?.stack ?? error)
  throw error
} finally {
  report.sourceAfter = sourceHashes()
  report.sourceStable = JSON.stringify(report.sourceBefore) === JSON.stringify(report.sourceAfter)
  writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n')
  await browser?.close()
  server?.stop(true)
  rmSync(buildDir, { recursive: true, force: true })
}

console.log(JSON.stringify(report, null, 2))
