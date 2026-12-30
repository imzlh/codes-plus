import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:http'
import express from 'express'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { chromium } from 'playwright'
import { expect } from '@playwright/test'

const root = process.cwd()
const resultPath = process.env.CODES_GROUPING_TEST_REPORT ?? '/tmp/codes-next-grouping-browser-result.json'
const buildDir = mkdtempSync(join(tmpdir(), 'codes-grouping-scroll-browser-'))
const report = {
  root,
  checks: [],
  errors: [],
  externalRequests: [],
  sourceHashes: Object.fromEntries([
    'src/components/content/threadDisclosureState.ts',
    'src/components/content/ThreadToolOutput.vue',
    'src/components/content/ThreadToolCallCard.vue',
    'src/components/content/ThreadConversationEntryBody.vue',
    'src/components/content/threadDisclosureState.test.ts',
    'scripts/grouping-scroll-browser-fixture.ts',
    'scripts/test-grouping-scroll-browser.mjs',
  ].map(path => [path, createHash('sha256').update(readFileSync(resolve(path))).digest('hex')])),
}
const addCheck = (name, condition, observed) => {
  report.checks.push({ name, passed: condition, observed })
  assert.ok(condition, name + ': ' + JSON.stringify(observed))
}
await build({
  configFile: false,
  root,
  plugins: [vue(), tailwindcss()],
  build: { outDir: buildDir, emptyOutDir: true, rollupOptions: { input: { fixture: resolve('scripts/grouping-scroll-browser-fixture.html') } } },
})

const app = express()
app.use(express.static(buildDir, { fallthrough: false }))
const server = createServer(app)
let browser
try {
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', resolveListen)
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = 'http://127.0.0.1:' + address.port
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  page.on('pageerror', error => report.errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') report.errors.push(message.text()) })
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === base) return route.continue()
    report.externalRequests.push(url.href)
    return route.abort()
  })
  const outputReads = []
  const pendingOutputReads = []
  await page.routeWebSocket(/.*/, socket => {
    if (socket.url() !== 'ws://' + address.address + ':' + address.port + '/codex-api/rpc') {
      report.externalRequests.push(socket.url())
      return socket.close()
    }
    socket.onMessage(message => {
      const request = JSON.parse(String(message))
      outputReads.push(request)
      pendingOutputReads.push({ request, socket })
    })
  })
  await page.goto(base + '/scripts/grouping-scroll-browser-fixture.html', { waitUntil: 'networkidle' })
  const itemSelector = id => '[data-transcript-key*=' + JSON.stringify(id) + ']'
  const outputFor = id => page.locator(itemSelector(id)).locator('.thread-tool-output-text')
  const buttonFor = id => page.locator(itemSelector(id)).locator('.command-execution-row')
  const openOutput = async id => {
    const button = buttonFor(id)
    await button.waitFor()
    if (await button.getAttribute('aria-expanded') !== 'true') await button.click()
    await outputFor(id).waitFor()
    return outputFor(id)
  }
  const setScroll = async (locator, top) => {
    await locator.evaluate((node, position) => {
      node.scrollTop = position
      node.dispatchEvent(new Event('scroll', { bubbles: true }))
    }, top)
    await page.waitForTimeout(35)
    return locator.evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight }))
  }
  const resetA = async () => {
    await page.evaluate(() => {
      const controls = window.__groupScrollControls
      controls.threadId = 'group-scroll-a'
      controls.turnRunning = true
      controls.liveOverlay = { turnId: 'group-scroll-turn-a', activityLabel: 'Running command', errorText: '' }
      controls.messages = [
        { id: 'prompt-a', turnId: 'group-scroll-turn-a', turnIndex: 0, role: 'user', messageType: 'userMessage', text: 'Read this running output.' },
        { id: 'command-a', turnId: 'group-scroll-turn-a', turnIndex: 0, role: 'system', messageType: 'commandExecution', text: 'bun scroll-fixture',
          commandExecution: { command: 'bun scroll-fixture', cwd: '/fixture', status: 'inProgress', aggregatedOutput: window.__groupScrollMakeOutput(200, 'command-a'), exitCode: null } },
      ]
    })
    return openOutput('command-a')
  }
  await page.waitForSelector('.conversation-list')
  let output = await openOutput('command-a')
  let dimensions = await output.evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight }))
  addCheck('newly-opened-output-follows-bottom-by-default', dimensions.max > 100 && dimensions.top === dimensions.max, dimensions)
  dimensions = await setScroll(output, 0)
  addCheck('explicit-top-detaches-from-following', dimensions.top === 0, dimensions)

  await page.evaluate(() => {
    window.__groupScrollControls.messages.push({
      id: 'second-command', turnId: 'group-scroll-turn-a', turnIndex: 0, role: 'system', messageType: 'commandExecution', text: 'bun second-fixture',
      commandExecution: { command: 'bun second-fixture', status: 'inProgress', aggregatedOutput: 'second command output', exitCode: null },
    })
  })
  output = await openOutput('command-a')
  dimensions = await output.evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight }))
  addCheck('new-tool-group-preserves-top', dimensions.top === 0, dimensions)

  await buttonFor('command-a').click()
  await outputFor('command-a').waitFor({ state: 'hidden' })
  output = await openOutput('command-a')
  dimensions = await output.evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight }))
  addCheck('close-reopen-preserves-top', dimensions.top === 0, dimensions)

  await page.evaluate(() => {
    const controls = window.__groupScrollControls
    controls.threadId = 'group-scroll-b'
    controls.turnRunning = false
    controls.liveOverlay = null
    controls.messages = [{ id: 'prompt-b', turnId: 'group-scroll-turn-b', role: 'user', messageType: 'userMessage', text: 'Separate conversation.' }]
  })
  await page.getByText('Separate conversation.', { exact: true }).waitFor()
  await page.evaluate(() => {
    const controls = window.__groupScrollControls
    controls.threadId = 'group-scroll-a'
    controls.turnRunning = true
    controls.liveOverlay = { turnId: 'group-scroll-turn-a', activityLabel: 'Running command', errorText: '' }
    controls.messages = [
      { id: 'prompt-a', turnId: 'group-scroll-turn-a', turnIndex: 0, role: 'user', messageType: 'userMessage', text: 'Read this running output.' },
      { id: 'command-a', turnId: 'group-scroll-turn-a', turnIndex: 0, role: 'system', messageType: 'commandExecution', text: 'bun scroll-fixture',
        commandExecution: { command: 'bun scroll-fixture', cwd: '/fixture', status: 'inProgress', aggregatedOutput: window.__groupScrollMakeOutput(200, 'command-a'), exitCode: null } },
      { id: 'second-command', turnId: 'group-scroll-turn-a', turnIndex: 0, role: 'system', messageType: 'commandExecution', text: 'bun second-fixture',
        commandExecution: { command: 'bun second-fixture', status: 'inProgress', aggregatedOutput: 'second command output', exitCode: null } },
    ]
  })
  output = await openOutput('command-a')
  dimensions = await output.evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight }))
  addCheck('thread-switch-return-preserves-top', dimensions.top === 0, dimensions)

  const detached = await setScroll(output, 0)
  await page.evaluate(() => {
    window.__groupScrollControls.messages[1].commandExecution.aggregatedOutput =
      window.__groupScrollMakeOutput(240, 'command-a-expanded')
  })
  await page.waitForTimeout(50)
  dimensions = await output.evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight }))
  addCheck('detached-reader-does-not-follow-live-growth', dimensions.top === detached.top && dimensions.max > detached.max, dimensions)
  dimensions = await setScroll(output, Number.MAX_SAFE_INTEGER)
  addCheck('explicit-bottom-reenables-following', dimensions.top === dimensions.max, dimensions)
  await page.evaluate(() => {
    window.__groupScrollControls.messages[1].commandExecution.aggregatedOutput += '\nlater output after bottom return'
  })
  await page.waitForTimeout(80)
  dimensions = await output.evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight }))
  addCheck('bottom-reader-follows-live-growth', dimensions.top === dimensions.max, dimensions)

  output = await resetA()
  await setScroll(output, 0)
  await page.evaluate(() => {
    window.__groupScrollControls.messages.push({
      id: 'final-a', turnId: 'group-scroll-turn-a', turnIndex: 0, role: 'assistant', messageType: 'agentMessage.live',
      phase: 'final_answer', text: 'All command-output checks passed.',
    })
  })
  await page.getByText('All command-output checks passed.', { exact: true }).waitFor()
  await page.waitForTimeout(40)
  output = await openOutput('command-a')
  dimensions = await output.evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight }))
  addCheck('worked-regroup-preserves-top', dimensions.top === 0, dimensions)
  await page.screenshot({ path: '/tmp/codes-next-grouping-fixed-top.png', fullPage: true })

  const middleTarget = Math.floor(dimensions.max / 2)
  await setScroll(output, middleTarget)
  await page.evaluate(() => {
    window.__groupScrollControls.messages = window.__groupScrollControls.messages.map(message =>
      message.id === 'final-a' ? { ...message, text: 'A changed final answer.' } : message)
  })
  await page.getByText('A changed final answer.', { exact: true }).waitFor()
  await page.waitForTimeout(35)
  output = await openOutput('command-a')
  dimensions = await output.evaluate(node => ({ top: node.scrollTop, max: node.scrollHeight - node.clientHeight }))
  addCheck('worked-regroup-preserves-middle-offset', dimensions.top === middleTarget, { ...dimensions, expected: middleTarget })
  await page.screenshot({ path: '/tmp/codes-next-grouping-fixed-middle.png', fullPage: true })

  // Generic/MCP outputs share the same reading bookmarks as command output,
  // including the page. All transitions use the real conversation component.
  const toolId = 'long-mcp'
  const tool = page.locator(itemSelector(toolId))
  const toolToggle = tool.locator('.tool-call-toggle')
  const toolOutput = tool.locator('.thread-tool-output-text')
  const toolPage = tool.locator('.output-pages span')
  const resetTool = async ({ threadId = 'paged-tools', turnId = 'paged-turn', deferred = false, short = false } = {}) => {
    await page.evaluate(({ threadId, turnId, deferred, short }) => {
      const controls = window.__groupScrollControls
      controls.threadId = threadId
      controls.turnRunning = true
      controls.liveOverlay = { turnId, activityLabel: 'Thinking', errorText: '' }
      controls.messages = [
        { id: 'tool-prompt', turnId, role: 'user', messageType: 'userMessage', text: 'Read the long tool result.' },
        { id: 'long-mcp', turnId, role: 'system', messageType: 'mcpToolCall', text: 'Long lookup', outputDeferred: deferred,
          toolCall: { kind: 'mcp', name: 'Long lookup', status: 'completed',
            output: deferred ? 'Small history preview.' : short ? 'Shortened tool result.'
              : Array.from({ length: 2400 }, (_, i) => 'MCP row ' + i.toString().padStart(4, '0') + ' payload payload').join('\n') } },
      ]
    }, { threadId, turnId, deferred, short })
  }
  const openTool = async () => {
    await toolToggle.waitFor()
    if (await toolToggle.getAttribute('aria-expanded') !== 'true') await toolToggle.click()
    await toolOutput.waitFor()
  }
  const readTool = async () => ({ page: await toolPage.textContent(), top: await toolOutput.evaluate(node => node.scrollTop),
    text: (await toolOutput.textContent()).slice(0, 60) })
  await resetTool()
  await openTool()
  await tool.getByRole('button', { name: 'Next page', exact: true }).click()
  await expect(toolPage).toHaveText('Page 2 of 3')
  await setScroll(toolOutput, 480)
  const reading = await readTool()
  await toolToggle.click()
  await toolOutput.waitFor({ state: 'hidden' })
  await openTool()
  await expect.poll(readTool).toEqual(reading)
  addCheck('mcp-close-reopen-preserves-page-and-offset', true, { reading, reopened: await readTool() })

  await resetTool({ threadId: 'another-paged-thread' })
  await openTool()
  await expect(toolPage).toHaveText('Page 1 of 3')
  addCheck('same-tool-id-in-other-thread-is-isolated', await toolOutput.evaluate(node => node.scrollTop) === 0, await readTool())
  await resetTool()
  await openTool()
  await expect.poll(readTool).toEqual(reading)
  addCheck('mcp-thread-return-preserves-reading', true, await readTool())

  await page.evaluate(() => window.__groupScrollControls.messages.push({
    id: 'mcp-final', turnId: 'paged-turn', role: 'assistant', phase: 'final_answer', text: 'The tool result is ready.',
  }))
  await page.getByText('The tool result is ready.', { exact: true }).waitFor()
  await openTool()
  await expect.poll(readTool).toEqual(reading)
  addCheck('mcp-worked-regroup-preserves-reading', true, await readTool())

  await resetTool({ turnId: 'different-paged-turn' })
  await openTool()
  await expect(toolPage).toHaveText('Page 1 of 3')
  addCheck('same-tool-id-in-other-turn-is-isolated', await toolOutput.evaluate(node => node.scrollTop) === 0, await readTool())
  await resetTool()
  await openTool()
  await expect(toolPage).toHaveText('Page 1 of 3')
  addCheck('removed-tool-bookmark-is-pruned', await toolOutput.evaluate(node => node.scrollTop) === 0, await readTool())
  await tool.getByRole('button', { name: 'Next page', exact: true }).click()
  await setScroll(toolOutput, 480)
  await expect.poll(readTool).toEqual(reading)

  // A small deferred preview must not erase a saved full-result bookmark.
  await resetTool({ deferred: true })
  await expect.poll(() => pendingOutputReads.length).toBe(1)
  await expect(tool.getByText('Loading full output…', { exact: true })).toBeVisible()
  const deferredRead = pendingOutputReads.shift()
  addCheck('deferred-output-read-has-exact-item-identity', deferredRead.request.method === 'thread/items/read'
    && JSON.stringify(deferredRead.request.params.itemIds) === JSON.stringify([toolId])
    && deferredRead.request.params.threadId === 'paged-tools' && deferredRead.request.params.turnId === 'paged-turn', deferredRead.request)
  deferredRead.socket.send(JSON.stringify({ jsonrpc: '2.0', id: deferredRead.request.id, error: { code: -32000, message: 'Synthetic output read failure' } }))
  await expect(tool.getByText('Could not load full output', { exact: true })).toBeVisible()
  await tool.getByRole('button', { name: 'Retry', exact: true }).click()
  await expect.poll(() => pendingOutputReads.length).toBe(1)
  const retriedRead = pendingOutputReads.shift()
  const completeOutput = Array.from({ length: 2400 }, (_, i) => 'MCP row ' + i.toString().padStart(4, '0') + ' payload payload').join('\n')
  retriedRead.socket.send(JSON.stringify({ jsonrpc: '2.0', id: retriedRead.request.id, result: { threadId: 'paged-tools', data: [{
    turnId: 'paged-turn', item: { id: toolId, type: 'mcpToolCall', server: 'fixture', tool: 'Long lookup',
      arguments: {}, status: 'completed', result: { content: [{ type: 'text', text: completeOutput }] }, error: null },
  }] } }))
  await expect.poll(readTool).toEqual(reading)
  addCheck('deferred-read-failure-and-retry-preserve-bookmark', true, { restored: await readTool(), reads: outputReads.length })
  await toolToggle.click()
  await toolOutput.waitFor({ state: 'hidden' })
  await openTool()
  await expect.poll(readTool).toEqual(reading)
  addCheck('cached-deferred-remount-preserves-bookmark-without-read', outputReads.length === 2, await readTool())

  await resetTool({ short: true })
  await expect(toolOutput).toHaveText('Shortened tool result.')
  await expect(toolPage).toHaveCount(0)
  addCheck('shortened-output-clamps-invalid-saved-page', await toolOutput.evaluate(node => node.scrollTop) === 0, { text: await toolOutput.textContent() })
  await page.screenshot({ path: '/tmp/codes-next3-grouping-tool-bookmark.png', fullPage: true })

  assert.deepEqual(report.errors, [], 'browser console is clear: ' + report.errors.join(' | '))
  assert.deepEqual(report.externalRequests, [], 'the fixture makes no external requests')
  report.passed = report.checks.every(check => check.passed)
  writeFileSync(resultPath, JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report, null, 2))
} catch (error) {
  report.passed = false
  writeFileSync(resultPath, JSON.stringify(report, null, 2) + '\n')
  console.error(JSON.stringify(report, null, 2))
  throw error
} finally {
  if (browser) await browser.close()
  await new Promise(resolveClose => server.close(resolveClose))
  rmSync(buildDir, { recursive: true, force: true })
}
