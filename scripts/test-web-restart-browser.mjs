import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'

const require = createRequire(import.meta.url)
const { captureProfileIdentity, frozenManifestPath } = require('./profileBuildIdentity.cjs')
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const candidate = resolve(process.argv[2] ?? process.env.CODES_WEB_RESTART_DIST ?? '/tmp/codes-next4-final-candidate')
const manifest = frozenManifestPath(candidate, process.env.CODES_WEB_RESTART_MANIFEST)
const reportFile = resolve(process.env.CODES_WEB_RESTART_REPORT ?? '/tmp/codes-next4-runtime-integration.json')
const reportMarkdown = resolve(process.env.CODES_WEB_RESTART_REPORT_MD ?? '/tmp/codes-next4-runtime-integration-report.md')
const artifacts = resolve(process.env.CODES_WEB_RESTART_ARTIFACTS ?? '/tmp/codes-next4-runtime-integration-artifacts')
const sourcePaths = ['package.json', 'configs/runtime_defaults.json', 'scripts/profileBuildIdentity.cjs', 'scripts/test-web-restart-browser.mjs', 'scripts/fixtures/web-restart-app-server.mjs']
const report = { passed: false, platform: process.platform, candidate, manifest, scopes: ['synthetic model', 'loopback', 'same page without reload'], startedAt: new Date().toISOString(), browserErrors: [], blockedRequests: [], webProcesses: [], network: [] }
const webProcesses = []
const ownedPids = new Set()
let temporaryRoot, browser, page, identityBefore
let currentWeb
function identity() { return captureProfileIdentity({ dist: candidate, repositoryRoot: root, manifestPath: manifest, sourcePaths }) }
function registerFixturePids(fixture) {
  assert.equal(fixture?.cwd, join(temporaryRoot, 'project'), 'synthetic process was launched from this isolated project')
  for (const pid of [fixture.codexPid, fixture.keeperPid]) {
    assert.ok(Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid, 'synthetic child has a valid recorded PID')
    ownedPids.add(pid)
  }
}
function calls() {
  const file = join(temporaryRoot, 'codex-home', 'calls.jsonl')
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
}
async function until(check, label, timeout = 20_000) {
  const deadline = Date.now() + timeout
  let lastError
  while (Date.now() < deadline) {
    try { const result = await check(); if (result) return result } catch (error) { lastError = error }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error('Timed out: ' + label + (lastError ? ': ' + String(lastError) : ''))
}
function signalKnown(pid, value) {
  assert.ok(ownedPids.has(pid) && Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid, 'PID belongs to this isolated run')
  try { process.kill(pid, value); return true } catch (error) { if (error.code === 'ESRCH') return false; throw error }
}
async function freePort() {
  const server = createServer()
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const port = server.address().port
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  return port
}
function launchWeb(project, workspace, home, command, port) {
  const environment = { PATH: join(temporaryRoot, 'bin'), LANG: 'C.UTF-8', HOME: join(temporaryRoot, 'home'), TMPDIR: join(temporaryRoot, 'tmp'),
    XDG_CONFIG_HOME: join(temporaryRoot, 'xdg-config'), XDG_CACHE_HOME: join(temporaryRoot, 'xdg-cache'), XDG_DATA_HOME: join(temporaryRoot, 'xdg-data'),
    CODEX_HOME: home, CODES_CODEX_COMMAND: command, CODES_HOST: '127.0.0.1', CODES_RESTART_FIXTURE_WORKSPACE: workspace,
    CODES_APPROVAL_POLICY: 'on-request', CODES_SANDBOX_MODE: 'workspace-write' }
  const args = ['src/cli/index.ts', '--no-open', '--no-login', '--no-password', '--port', String(port), workspace]
  const child = spawn(process.execPath, args, { cwd: project, env: environment, stdio: ['ignore', 'pipe', 'pipe'] })
  const record = { pid: child.pid, arguments: args, stdout: '', stderr: '', exitCode: null, signal: null }
  const closed = new Promise(resolve => child.once('close', (code, signal) => { record.exitCode = code; record.signal = signal; resolve({ code, signal }) }))
  child.stdout.setEncoding('utf8').on('data', chunk => { record.stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { record.stderr += chunk })
  child.once('error', error => { record.spawnError = String(error) })
  assert.ok(child.pid, 'Web process was started')
  ownedPids.add(child.pid); webProcesses.push({ child, closed, record }); report.webProcesses.push(record)
  return { child, closed, record }
}
async function waitListening(base, web) {
  await until(async () => {
    assert.equal(web.record.exitCode, null, 'owned Web process remains alive')
    if (!web.record.stdout.includes(`Bind:     ${base}`)) return false
    const response = await fetch(base + '/', { signal: AbortSignal.timeout(500) }).catch(() => null)
    if (!response) return false
    assert.equal(response.status, 200, 'owned Web serves frontend assets')
    const html = Buffer.from(await response.arrayBuffer())
    assert.equal(createHash('sha256').update(html).digest('hex'), identityBefore.build.htmlSha256,
      'reserved port serves the exact frozen candidate HTML')
    return true
  }, 'owned Web listener')
  assert.ok(!web.record.stdout.includes('was unavailable'), 'CLI kept the reserved loopback port')
}
async function stopWeb(web) {
  if (web.child.exitCode !== null || web.child.signalCode !== null) return
  web.child.kill('SIGTERM')
  let timer
  try {
    const result = await Promise.race([web.closed, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Owned Web did not drain within 10s')), 10_000) })])
    assert.deepEqual(result, { code: 0, signal: null }, 'Web SIGTERM drains and exits successfully')
  } finally { clearTimeout(timer) }
}
function textOccurrences(value, part) { return value.split(part).length - 1 }

try {
  assert.ok(process.versions.bun, 'Run this integration with Bun')
  assert.notEqual(process.platform, 'win32', 'Keeper browser acceptance currently requires Linux or macOS')
  assert.ok(manifest, 'A frozen candidate manifest is required')
  identityBefore = identity(); report.identityBefore = identityBefore
  assert.equal(identityBefore.sourceManifestMatchesCurrent, true, 'Frozen source manifest matches current owning product files')
  mkdirSync(artifacts, { recursive: true })
  temporaryRoot = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'codes-web-restart-'))
  const project = join(temporaryRoot, 'project'), home = join(temporaryRoot, 'codex-home'), workspace = join(temporaryRoot, 'workspace')
  for (const directory of [project, home, workspace, 'home', 'tmp', 'xdg-config', 'xdg-cache', 'xdg-data'].map(value => value.startsWith(temporaryRoot) ? value : join(temporaryRoot, value))) mkdirSync(directory, { recursive: true })
  for (const directory of ['src', 'configs', 'documentation']) cpSync(join(root, directory), join(project, directory), { recursive: true, filter: source => source !== join(root, 'src', 'dist') })
  copyFileSync(join(root, 'package.json'), join(project, 'package.json'))
  symlinkSync(join(root, 'node_modules'), join(project, 'node_modules'), 'dir')
  cpSync(candidate, join(project, 'dist'), { recursive: true })
  const toolBin = join(temporaryRoot, 'bin'); mkdirSync(toolBin)
  symlinkSync(process.execPath, join(toolBin, 'bun'))
  writeFileSync(join(home, '.codes-web-restart-fixture'), '')
  const command = join(home, 'synthetic-codex.mjs')
  copyFileSync(join(root, 'scripts/fixtures/web-restart-app-server.mjs'), command); chmodSync(command, 0o700)
  report.snapshotIdentity = captureProfileIdentity({ dist: join(project, 'dist'), repositoryRoot: project, sourcePaths: ['package.json', 'configs/runtime_defaults.json'] })
  assert.deepEqual(report.snapshotIdentity.build.candidateFiles, identityBefore.build.candidateFiles, 'isolated static files exactly match frozen candidate')
  for (const [file, digest] of Object.entries(report.snapshotIdentity.source.files)) assert.equal(digest, identityBefore.source.files[file], 'isolated source snapshot matches ' + file)
  const port = await freePort(), base = 'http://127.0.0.1:' + port
  report.isolation = { temporaryRoot, project, home, workspace, port, command }
  currentWeb = launchWeb(project, workspace, home, command, port); await waitListening(base, currentWeb)
  browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1320, height: 920 }, reducedMotion: 'reduce', serviceWorkers: 'block' })
  await context.route('**/*', route => {
    const target = new URL(route.request().url())
    if (target.origin === base) return route.continue()
    report.blockedRequests.push(target.href); return route.abort()
  })
  await context.routeWebSocket(/.*/, socket => {
    const target = new URL(socket.url())
    if (target.hostname === '127.0.0.1' && target.port === String(port)) return socket.connectToServer()
    report.blockedRequests.push(socket.url()); return socket.close()
  })
  // This observer records server events only. It does not alter RPC, decoding or
  // application state; assertions below still use actual rendered UI controls.
  await context.addInitScript(() => {
    const NativeEventSource = window.EventSource
    window.__restartProbe = { documentId: crypto.randomUUID(), readies: [], notifications: [] }
    window.EventSource = class extends NativeEventSource {
      constructor(url, options) {
        super(url, options)
        this.addEventListener('ready', event => { window.__restartProbe.readies.push(JSON.parse(event.data)) })
        this.addEventListener('message', event => { try { window.__restartProbe.notifications.push(JSON.parse(event.data)) } catch {} })
      }
    }
  })
  page = await context.newPage()
  let documentNavigations = 0
  const frameNavigations = []
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) frameNavigations.push(frame.url()) })
  page.on('pageerror', error => report.browserErrors.push(error.message))
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documentNavigations++
    report.network.push({ method: request.method(), path: new URL(request.url()).pathname })
  })
  await page.goto(base + '/#/thread/thread-web-restart-fixture', { waitUntil: 'domcontentloaded' })
  const composer = page.locator('textarea.thread-composer-input')
  await expect(composer).toBeVisible({ timeout: 25_000 })
  await page.waitForFunction(() => window.__restartProbe.readies.length >= 1, undefined, { timeout: 25_000 })
  const documentId = await page.evaluate(() => window.__restartProbe.documentId)
  await composer.fill('Run the isolated Web restart acceptance.')
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled()
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
  await expect(page.locator('.conversation-root')).toContainText('Restart fixture partial output.', { timeout: 20_000 })
  const initial = await until(() => calls().find(row => row.fixture === true), 'owned synthetic runtime PIDs')
  registerFixturePids(initial)
  report.initialRuntime = { ...initial, runtimeId: await page.evaluate(() => window.__restartProbe.readies[0].runtimeId) }
  const draft = 'Draft remains in this page.\nSecond line with a selected phrase.\nThird line.'
  await composer.fill(draft)
  const readSelection = () => composer.evaluate(input => ({ start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection }))
  await composer.evaluate(input => { input.focus(); input.setSelectionRange(9, 35, 'backward') })
  const selectionBefore = await readSelection()
  assert.deepEqual(selectionBefore, { start: 9, end: 35, direction: 'backward' }, 'draft starts with a backward selection across lines')
  await page.screenshot({ path: join(artifacts, 'before-web-stop.png') })
  const firstPid = currentWeb.child.pid
  await stopWeb(currentWeb)
  await expect(composer).toHaveValue(draft)
  assert.deepEqual(await readSelection(), selectionBefore, 'draft selection remains while Web is offline')
  assert.equal(signalKnown(initial.codexPid, 0), true, 'Codex PID remains alive while Web is offline')
  assert.equal(signalKnown(initial.keeperPid, 0), true, 'keeper PID remains alive while Web is offline')
  signalKnown(initial.codexPid, 'SIGUSR2')
  await until(() => calls().find(row => row.checkpoint === 'offline-emitted'), 'offline synthetic output')
  currentWeb = launchWeb(project, workspace, home, command, port)
  assert.notEqual(currentWeb.child.pid, firstPid, 'Web PID changes')
  await waitListening(base, currentWeb)
  await page.waitForFunction(() => window.__restartProbe.readies.length >= 2, undefined, { timeout: 25_000 })
  await expect(page.locator('.conversation-root')).toContainText('Offline output survived the Web outage.', { timeout: 25_000 })
  await expect(composer).toHaveValue(draft)
  const selectionAfterRestart = await readSelection()
  assert.deepEqual(selectionAfterRestart, selectionBefore, 'draft selection remains after Web reconnect')
  await page.screenshot({ path: join(artifacts, 'after-reconnect-draft.png') })
  signalKnown(initial.codexPid, 'SIGUSR1')
  await until(() => calls().find(row => row.checkpoint === 'approval-emitted'), 'pending synthetic approval')
  await expect(page.locator('.thread-pending-request-shell')).toHaveCount(1)
  const secondPid = currentWeb.child.pid
  await stopWeb(currentWeb)
  assert.equal(signalKnown(initial.codexPid, 0), true, 'Codex PID remains alive while approval is pending')
  assert.equal(signalKnown(initial.keeperPid, 0), true, 'keeper PID remains alive while approval is pending')
  currentWeb = launchWeb(project, workspace, home, command, port)
  assert.notEqual(currentWeb.child.pid, secondPid, 'second Web PID changes while approval is pending')
  await waitListening(base, currentWeb)
  await page.waitForFunction(() => window.__restartProbe.readies.length >= 3, undefined, { timeout: 25_000 })
  await expect(page.locator('.thread-pending-request-shell')).toHaveCount(1)
  // Pending approval temporarily occupies the composer area. Responding restores
  // the existing draft; this tests its preservation across that real lifecycle.
  await page.screenshot({ path: join(artifacts, 'after-reconnect-approval.png') })
  await page.getByRole('button', { name: 'Allow once', exact: true }).click()
  await expect(page.locator('.conversation-root')).toContainText('Final output after approval.', { timeout: 20_000 })
  await until(() => calls().find(row => row.checkpoint === 'completed'), 'synthetic completion')
  await page.waitForFunction(() => window.__restartProbe.notifications.some(row => row.method === 'thread/name/updated' && row.params?.threadName === 'Restart fixture completed'), undefined, { timeout: 25_000 })
  await expect(page.locator('.thread-pending-request-shell')).toHaveCount(0)
  await expect(composer).toHaveValue(draft)
  const selectionAfterApproval = await readSelection()
  assert.deepEqual(selectionAfterApproval, selectionBefore, 'draft selection and direction survive approval replacing the composer')
  const pageState = await page.evaluate(() => ({ ...window.__restartProbe, text: document.querySelector('.conversation-root')?.innerText ?? '' }))
  assert.equal(pageState.documentId, documentId, 'same document throughout Web replacement')
  assert.equal(documentNavigations, 1, 'no new document navigation or page reload during recovery')
  assert.ok(pageState.readies.length >= 3)
  assert.ok(pageState.readies.every(ready => ready.runtimeId === report.initialRuntime.runtimeId), 'SSE attaches to the original runtime')
  assert.equal(calls().filter(row => row.fixture === true).length, 1, 'one synthetic Codex process')
  assert.equal(calls().filter(row => row.method === 'turn/start').length, 1, 'no duplicate turn/start')
  assert.equal(calls().filter(row => row.id === 7301 && !row.method && row.result?.decision === 'accept').length, 1, 'approval accepted once')
  await expect(page.locator('.thread-row-item[data-active="true"] .thread-status-indicator')).toHaveAttribute('data-state', 'ready')
  await expect(page.locator('button.thread-composer-stop')).toHaveCount(0)
  assert.equal(signalKnown(initial.codexPid, 0), true, 'Codex PID remains alive after completion')
  assert.equal(signalKnown(initial.keeperPid, 0), true, 'keeper PID remains alive after completion')
  for (const part of ['Restart fixture partial output.', 'Offline output survived the Web outage.', 'Final output after approval.']) assert.equal(textOccurrences(pageState.text, part), 1, part + ' rendered exactly once')
  report.assertions = { webPidChanges: 2, codexPidRetained: true, keeperPidRetained: true, runtimeIdRetained: true, sameDocument: true, documentNavigations, frameNavigations, draftRetained: true, selectionRetainedThroughWebReconnect: true, selectionRetainedThroughApproval: true, selectionBefore, selectionAfterRestart, selectionAfterApproval, oneTurnStart: true, oneApproval: true, uniquePartialOfflineFinalText: true, sseReadies: pageState.readies }
  await page.screenshot({ path: join(artifacts, 'completed-draft-preserved.png') })
  assert.deepEqual(report.browserErrors, [], 'no uncaught browser errors')
  assert.deepEqual(report.blockedRequests, [], 'no external browser request attempted')
  report.passed = true
} catch (error) {
  report.error = error.stack ?? String(error)
  process.exitCode = 1
  if (page) {
    await page.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true }).catch(() => {})
    report.failureState = await page.evaluate(() => ({ probe: window.__restartProbe, text: document.body.innerText })).catch(() => null)
  }
} finally {
  await browser?.close().catch(() => {})
  for (const web of webProcesses) {
    if (web.child.exitCode !== null || web.child.signalCode !== null) continue
    try { await stopWeb(web) } catch (error) {
      report.cleanupError = String(error); report.passed = false; process.exitCode = 1
      web.child.kill('SIGKILL'); await web.closed
    }
  }
  report.calls = temporaryRoot ? calls() : []
  const fixture = report.calls.find(row => row.fixture === true)
  if (fixture) {
    registerFixturePids(fixture)
    for (const pid of [fixture.keeperPid, fixture.codexPid]) {
      try {
        signalKnown(pid, 'SIGTERM')
        try { await until(() => !signalKnown(pid, 0), 'owned synthetic process cleanup', 5000) }
        catch {
          if (signalKnown(pid, 0)) signalKnown(pid, 'SIGKILL')
          await until(() => !signalKnown(pid, 0), 'owned synthetic process SIGKILL cleanup', 5000)
        }
      } catch (error) { report.cleanupError = String(error); report.passed = false; process.exitCode = 1 }
    }
  }
  try {
    report.identityAfter = identity()
    report.identityStable = JSON.stringify(identityBefore) === JSON.stringify(report.identityAfter)
    if (!report.identityStable) throw new Error('Candidate or source changed during isolated restart acceptance')
  } catch (error) { report.identityError = String(error); report.passed = false; process.exitCode = 1 }
  if (temporaryRoot) rmSync(temporaryRoot, { recursive: true, force: true })
  report.cleanedUp = !report.cleanupError; report.finishedAt = new Date().toISOString()
  writeFileSync(reportFile, JSON.stringify(report, null, 2) + '\n')
  writeFileSync(reportMarkdown, '# Isolated Web process restart browser acceptance\n\n'
    + '- Result: **' + (report.passed ? 'PASS' : 'FAIL') + '**; actual process exit: ' + String(process.exitCode ?? 0) + '.\n'
    + '- Candidate: `' + candidate + '`; ready manifest: `' + manifest + '`.\n'
    + '- Candidate/source identity stable: ' + String(report.identityStable ?? false) + '.\n'
    + '- Owned-process cleanup confirmed: ' + String(report.cleanedUp) + (report.cleanupError ? '; ' + report.cleanupError : '') + '.\n'
    + '- Report: `' + reportFile + '`; artifacts: `' + artifacts + '`.\n'
    + '- Scope: real Bun CLI and compiled App, isolated synthetic Codex JSON-RPC model, loopback browser, Linux/macOS keeper path. No live Codex service, private DB, user conversation, deployment or page reload.\n'
    + (report.error ? '\nFailure: ```\n' + report.error + '\n```\n' : '\nAssertions: Web PID replaced; Codex/keeper/runtime retained; same browser document; one turn/start; offline output, approval and final output once; draft retained.\n'))
  console.log(JSON.stringify({ passed: report.passed, reportFile, reportMarkdown, identityStable: report.identityStable, error: report.error }))
}
