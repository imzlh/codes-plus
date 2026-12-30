import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import express from 'express'
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { createServer as createHttpServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { chromium } from 'playwright'

const browserErrors = []
const rpcCalls = []
const pendingBrowserRequests = new Set()
const sections = [
  { id: 'section-work', name: 'Work', appearance: null },
  { id: 'section-empty', name: 'Empty section', appearance: null },
]
let pinnedThreadIds = ['thread-a']
const notifications = new Set()
let browser
let wss
const buildDir = mkdtempSync(join(tmpdir(), 'codes-thread-sections-browser-'))
const fixtureEntry = resolve('scripts/thread-sections-browser-fixture.html')
await build({
  configFile: false,
  root: process.cwd(),
  plugins: [vue(), tailwindcss()],
  build: {
    outDir: buildDir,
    emptyOutDir: true,
    rollupOptions: { input: { fixture: fixtureEntry } },
  },
})
const app = express()
app.use(express.json())
app.get('/codex-api/thread-pins', (_request, response) => response.json({ data: { threadIds: pinnedThreadIds } }))
app.put('/codex-api/thread-pins', (request, response) => {
  pinnedThreadIds = Array.isArray(request.body?.threadIds) ? request.body.threadIds : []
  response.json({ ok: true })
})
app.get('/codex-api/events', (_request, response) => {
  response.status(200).set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
  response.write(': connected\n\n')
  response.on('close', () => response.end())
})
app.use(express.static(buildDir, { fallthrough: false }))
const server = createHttpServer(app)

function rpcResult(method, params) {
  if (method === 'threadSection/list') return { data: sections, nextCursor: null }
  if (method === 'threadSection/create') {
    const section = { id: 'section-created', name: params.name, appearance: params.appearance ?? null }
    sections.push(section)
    return { section }
  }
  if (method === 'threadSection/update') {
    const index = sections.findIndex(section => section.id === params.sectionId)
    assert.notEqual(index, -1, 'update targets an existing section')
    sections[index] = { ...sections[index], name: params.name, appearance: params.appearance ?? null }
    return { section: sections[index] }
  }
  if (method === 'threadSection/delete') {
    const index = sections.findIndex(section => section.id === params.sectionId)
    assert.notEqual(index, -1, 'delete targets an existing section')
    sections.splice(index, 1)
    return {}
  }
  if (method === 'thread/section/move') {
    for (const socket of notifications) socket.send(JSON.stringify({ method: 'thread/section/changed', params: { threadId: params.threadId, sectionId: params.sectionId } }))
    return {}
  }
  return {}
}

try {
  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rejectListen)
      resolveListen()
    })
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/codex-api/rpc') {
      socket.destroy()
      return
    }
    wss.handleUpgrade(request, socket, head, webSocket => wss.emit('connection', webSocket, request))
  })
  wss.on('connection', socket => {
    notifications.add(socket)
    socket.on('close', () => notifications.delete(socket))
    socket.on('message', raw => {
      const request = JSON.parse(raw.toString())
      rpcCalls.push({ method: request.method, params: request.params ?? null })
      const result = rpcResult(request.method, request.params ?? {})
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }))
    })
  })

  const base = `http://127.0.0.1:${address.port}`
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 420, height: 920 }, locale: 'en-US' })
  page.setDefaultNavigationTimeout(120_000)
  page.on('pageerror', error => browserErrors.push(`${error.message}${error.stack ? `\n${error.stack}` : ''}`))
  page.on('console', message => { if (message.type() === 'error') browserErrors.push(message.text()) })
  page.on('request', request => pendingBrowserRequests.add(request.url()))
  page.on('requestfinished', request => pendingBrowserRequests.delete(request.url()))
  page.on('requestfailed', request => {
    pendingBrowserRequests.delete(request.url())
    browserErrors.push(`Request failed ${request.url()}: ${request.failure()?.errorText ?? 'unknown'}`)
  })
  page.on('request', request => {
    if (new URL(request.url()).origin !== base) browserErrors.push('Unexpected external request: ' + request.url())
  })
  const navigation = await page.goto(base + '/scripts/thread-sections-browser-fixture.html', { waitUntil: 'commit' })
  assert.ok(navigation?.ok(), `fixture document responded with ${navigation?.status()}`)
  await page.waitForLoadState('domcontentloaded', { timeout: 300_000 }).catch(() => {
    throw new Error(`Fixture module graph did not reach DOMContentLoaded. Pending requests: ${[...pendingBrowserRequests].join(' | ')}. Recent browser diagnostics: ${browserErrors.slice(-10).join(' | ')}`)
  })
  await page.waitForSelector('#app .thread-tree-root', { timeout: 120_000 })
  await page.getByText('Work', { exact: true }).waitFor({ timeout: 120_000 })
  const alphaTitle = page.locator('.thread-row-title', { hasText: 'Alpha conversation' })
  assert.equal(await page.locator('.pinned-section .thread-row-title', { hasText: 'Alpha conversation' }).count(), 1, 'initially pinned section thread appears in Pinned')
  assert.equal(await page.locator('.thread-section-list .thread-row-title', { hasText: 'Alpha conversation' }).count(), 0, 'initially pinned section thread is omitted from its section rows')
  assert.equal(await alphaTitle.count(), 1, 'initially pinned section thread is rendered exactly once')
  assert.equal(await page.locator('.thread-section-group').count(), 2, 'empty server section remains visible')
  assert.equal(await page.locator('.thread-section-group').first().locator('.thread-section-empty-row').innerText(), 'No conversations in this section.')

  const pinnedAlphaRow = page.locator('.pinned-section .thread-row-item')
  await pinnedAlphaRow.hover()
  const unpinResponse = page.waitForResponse(response => response.url().endsWith('/codex-api/thread-pins') && response.request().method() === 'PUT')
  await pinnedAlphaRow.getByRole('button', { name: 'Unpin thread' }).click()
  await unpinResponse
  assert.deepEqual(pinnedThreadIds, [], 'pin state is persisted by the isolated endpoint')
  await page.waitForFunction(() => document.querySelectorAll('.thread-section-list .thread-row-title').length > 0)
  assert.equal(await page.locator('.pinned-section .thread-row-title', { hasText: 'Alpha conversation' }).count(), 0, 'unpinned section thread leaves Pinned')
  assert.equal(await page.locator('.thread-section-list .thread-row-title', { hasText: 'Alpha conversation' }).count(), 1, 'unpinned section thread returns to its original section')

  await page.getByRole('button', { name: 'Create section' }).click()
  await page.getByRole('textbox', { name: 'Section name' }).fill('Created section')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Created section', { exact: true }).waitFor()
  assert.ok(rpcCalls.some(call => call.method === 'threadSection/create' && call.params.name === 'Created section'))

  const workSectionRow = page.locator('.thread-section-row').filter({ has: page.getByRole('button', { name: 'Section actions for Work' }) })
  const workExpandedBeforeMenu = await workSectionRow.locator('.thread-section-toggle').getAttribute('aria-expanded')
  await workSectionRow.click({ button: 'right' })
  assert.equal(await workSectionRow.locator('.thread-section-toggle').getAttribute('aria-expanded'), workExpandedBeforeMenu, 'right-clicking a section opens its menu without toggling its disclosure')
  await page.getByRole('menuitem', { name: 'Rename section' }).click()
  await page.getByRole('textbox', { name: 'Section name' }).fill('Renamed Work')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByText('Renamed Work', { exact: true }).waitFor()
  assert.ok(rpcCalls.some(call => call.method === 'threadSection/update' && call.params.sectionId === 'section-work' && call.params.name === 'Renamed Work'))

  await page.getByRole('button', { name: /Beta conversation/ }).click({ button: 'right' })
  await page.locator('.context-action-menu [data-action="move-to-section"]').click()
  const noSectionItem = page.locator('.context-action-menu [data-action="remove-from-section"]')
  assert.equal(await noSectionItem.getAttribute('aria-checked'), 'true', 'unassigned thread marks No section as the current location')
  assert.equal(await noSectionItem.isDisabled(), true, 'the current location cannot send a redundant move')
  const movesBeforeAssign = rpcCalls.filter(call => call.method === 'thread/section/move').length
  await page.locator('.context-action-menu [data-action="move-to-section:section-work"]').click()
  await page.locator('.thread-section-list .thread-row-title', { hasText: 'Beta conversation' }).waitFor()
  assert.equal(await page.locator('.thread-row-title', { hasText: 'Beta conversation' }).count(), 1, 'section change notification groups the moved thread exactly once')
  const moveCall = rpcCalls.find(call => call.method === 'thread/section/move' && call.params.threadId === 'thread-b')
  assert.ok(moveCall)
  assert.equal(moveCall.params.sectionId, 'section-work')
  assert.equal(rpcCalls.filter(call => call.method === 'thread/section/move').length, movesBeforeAssign + 1, 'a submenu leaf issues one move RPC')

  await page.getByRole('button', { name: /Beta conversation/ }).click({ button: 'right' })
  await page.locator('.context-action-menu [data-action="move-to-section"]').click()
  const currentSectionItem = page.locator('.context-action-menu [data-action="move-to-section:section-work"]')
  assert.equal(await currentSectionItem.getAttribute('aria-checked'), 'true', 'the submenu reflects the server-notified section assignment')
  assert.equal(await currentSectionItem.isDisabled(), true)
  assert.equal(await noSectionItem.getAttribute('aria-checked'), 'false')
  await noSectionItem.click()
  await page.waitForFunction(() => {
    const title = [...document.querySelectorAll('.thread-row-title')].find(element => element.textContent === 'Beta conversation')
    return title && !title.closest('.thread-section-list')
  })
  assert.equal(await page.locator('.thread-row-title', { hasText: 'Beta conversation' }).count(), 1, 'removing a thread from its section does not duplicate it')
  const threadMoves = rpcCalls.filter(call => call.method === 'thread/section/move')
  assert.equal(threadMoves.length, movesBeforeAssign + 2)
  assert.deepEqual(threadMoves.at(-1).params, { threadId: 'thread-b', sectionId: null }, 'No section moves the clicked thread back to unassigned')

  await page.getByRole('button', { name: 'Section actions for Created section' }).click()
  await page.getByRole('menuitem', { name: 'Delete section' }).click()
  const confirmation = page.getByRole('dialog', { name: 'Delete section?' })
  await confirmation.waitFor()
  await confirmation.getByRole('button', { name: 'Cancel' }).click()
  assert.equal(await page.getByText('Created section', { exact: true }).count(), 1, 'cancel keeps section and sends no delete')
  assert.equal(rpcCalls.filter(call => call.method === 'threadSection/delete').length, 0)

  await page.getByRole('button', { name: 'Section actions for Created section' }).click()
  await page.getByRole('menuitem', { name: 'Delete section' }).click()
  await page.getByRole('dialog', { name: 'Delete section?' }).getByRole('button', { name: 'Delete section', exact: true }).click()
  await page.getByText('Renamed Work', { exact: true }).waitFor()
  assert.equal(await page.getByText('Created section', { exact: true }).count(), 0)
  assert.ok(rpcCalls.some(call => call.method === 'threadSection/delete' && call.params.sectionId === 'section-created'))

  const sectionThreads = () => page.locator('.thread-section-list .thread-row-title').allTextContents()
  const sortedGroup = (id, title, created, updated) => ({
    projectName: '/work/' + id,
    threads: [{
      id, title, projectName: '/work/' + id, cwd: '/work/' + id, path: '', hasWorktree: false,
      createdAtIso: created, updatedAtIso: updated, preview: title, unread: false, inProgress: false,
      runtimeStatus: 'ready', sectionId: 'section-work',
    }],
  })
  const sortedGroups = [
    sortedGroup('sort-alpha', 'Alpha newest', '2026-12-27T00:00:00.000Z', '2026-12-30T00:00:00.000Z'),
    sortedGroup('sort-beta', 'Beta newest', '2026-12-30T00:00:00.000Z', '2026-12-29T00:00:00.000Z'),
    sortedGroup('sort-tie-a', 'Tie alpha', '2026-12-28T00:00:00.000Z', '2026-12-28T00:00:00.000Z'),
    sortedGroup('sort-tie-b', 'Tie beta', '2026-12-28T00:00:00.000Z', '2026-12-28T00:00:00.000Z'),
  ]
  const sectionRpcCountBeforeSort = rpcCalls.length
  await page.evaluate(groups => window.__threadSectionFixture.replace(groups, 'updated'), sortedGroups)
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll('.thread-section-list .thread-row-title')].map(element => element.textContent?.trim())
    return rows.length === 4 && rows[0] === 'Alpha newest'
  })
  assert.deepEqual(await sectionThreads(), ['Alpha newest', 'Beta newest', 'Tie alpha', 'Tie beta'], 'Section rows use updated timestamps and preserve equal-timestamp input order')

  await page.evaluate(() => window.__threadSectionFixture.setSortMode('created'))
  await page.waitForFunction(() => document.querySelector('.thread-section-list .thread-row-title')?.textContent?.trim() === 'Beta newest')
  assert.deepEqual(await sectionThreads(), ['Beta newest', 'Tie alpha', 'Tie beta', 'Alpha newest'], 'Section rows follow the selected created-date sort and preserve ties')

  await page.evaluate(() => {
    window.__threadSectionFixture.setSortMode('updated')
    window.__threadSectionFixture.reverseProjects()
  })
  await page.waitForFunction(() => document.querySelector('.thread-section-list .thread-row-title')?.textContent?.trim() === 'Alpha newest')
  assert.deepEqual(await sectionThreads(), ['Alpha newest', 'Beta newest', 'Tie alpha', 'Tie beta'], 'project reorder cannot reorder Section rows against timestamps')

  const updatedGroups = sortedGroups.map(group => group.projectName.endsWith('/sort-beta')
    ? { ...group, threads: group.threads.map(thread => ({ ...thread, updatedAtIso: '2026-12-31T00:00:00.000Z' })) }
    : group)
  await page.evaluate(groups => window.__threadSectionFixture.replace(groups, 'updated'), updatedGroups)
  await page.waitForFunction(() => document.querySelector('.thread-section-list .thread-row-title')?.textContent?.trim() === 'Beta newest')
  assert.deepEqual(await sectionThreads(), ['Beta newest', 'Alpha newest', 'Tie alpha', 'Tie beta'], 'a changed timestamp immediately changes Section order without breaking timestamp ties')
  assert.equal(rpcCalls.length, sectionRpcCountBeforeSort, 'switching Section sort mode and updating local rows issue no RPC')

  const activityGroup = (id, title, updated, state = {}) => ({
    projectName: '/work/activity',
    threads: [{ id, title, projectName: '/work/activity', cwd: '/work/activity', path: '', hasWorktree: false,
      createdAtIso: updated, updatedAtIso: updated, preview: title, unread: false, inProgress: false,
      runtimeStatus: 'ready', ...state }],
  })
  const preservedFailure = activityGroup('activity-failed', 'Preserved failure', '2026-12-29T08:00:00.000Z', { systemError: true })
  const cleanActivity = activityGroup('activity-clean', 'Clean settled thread', '2026-12-30T09:00:00.000Z')
  const priorityTitles = () => page.locator('.activity-section[data-group="Priority"] .thread-row-title').allTextContents()
  const statusFor = title => page.locator('.activity-section .thread-row-item').filter({ has: page.getByText(title, { exact: true }) }).locator('.thread-status-indicator')
  await page.evaluate(groups => {
    window.__threadSectionFixture.replace(groups, 'updated')
    window.__threadSectionFixture.setActivityView(true)
  }, [preservedFailure, cleanActivity])
  await page.waitForSelector('.thread-tree-root.activity-view')
  await page.waitForFunction(() => document.querySelector('.activity-section[data-group="Priority"] .thread-row-title')?.textContent === 'Preserved failure')
  assert.deepEqual(await priorityTitles(), ['Preserved failure'], 'preserved terminal failure appears in Priority even when runtime snapshot says Ready')
  assert.equal(await statusFor('Preserved failure').getAttribute('data-state'), 'error', 'Priority classification agrees with the visible error icon')
  assert.equal(await statusFor('Preserved failure').textContent(), '', 'error state remains icon-only')
  assert.equal(await statusFor('Clean settled thread').getAttribute('data-state'), 'ready')
  assert.equal(await page.locator('.activity-section:not([data-group="Priority"]) .thread-row-title', { hasText: 'Clean settled thread' }).count(), 1, 'clean settled thread stays under its date')

  const activityStates = [
    activityGroup('activity-resumed', 'Resumed working', '2026-12-30T11:00:00.000Z', { systemError: true, runtimeStatus: 'working', inProgress: true }),
    activityGroup('activity-progress', 'Progress only', '2026-12-30T10:00:00.000Z', { systemError: true, runtimeStatus: undefined, inProgress: true }),
    activityGroup('activity-unread', 'Unread working', '2026-12-30T09:00:00.000Z', { systemError: true, runtimeStatus: 'working', unread: true }),
    activityGroup('activity-pending', 'Pending approval', '2026-12-30T08:00:00.000Z', { systemError: true, runtimeStatus: 'working', pendingRequestState: 'approval' }),
    activityGroup('activity-terminal', 'Terminal with stale progress', '2026-12-30T07:00:00.000Z', { systemError: true, runtimeStatus: 'error', inProgress: true }),
    preservedFailure, cleanActivity,
  ]
  await page.evaluate(groups => window.__threadSectionFixture.replace(groups, 'updated'), activityStates)
  await page.waitForFunction(() => document.querySelectorAll('.activity-section[data-group="Priority"] .thread-row-title').length === 6)
  assert.deepEqual(await priorityTitles(), ['Pending approval', 'Terminal with stale progress', 'Preserved failure', 'Unread working', 'Resumed working', 'Progress only'], 'pending and real failures precede unread and resumed work; stale system errors do not promote running threads')
  for (const title of ['Resumed working', 'Progress only', 'Unread working']) assert.equal(await statusFor(title).getAttribute('data-state'), 'working')
  assert.equal(await statusFor('Pending approval').getAttribute('data-state'), 'awaiting-approval')
  assert.equal(await statusFor('Terminal with stale progress').getAttribute('data-state'), 'error')
  assert.equal(rpcCalls.length, sectionRpcCountBeforeSort, 'local activity state updates issue no additional RPC')

  assert.deepEqual(browserErrors, [])
  console.log(JSON.stringify({
    websocketRpcMethods: rpcCalls.map(call => call.method),
    pinnedSectionDedupRegression: 'passed',
    unpinRestoresSectionMember: true,
    emptySectionVisible: true,
    createRenameMoveDelete: 'passed',
    checkedSectionSubmenuAndRemove: 'passed',
    canceledDeleteDoesNotCallRpc: true,
    sectionRowsRespectSortModeAcrossProjectGroups: 'passed',
    sectionTimestampsAndTiesStayStable: 'passed',
    sectionSortAddsNoRpc: true,
    preservedErrorsAppearInPriority: true,
    resumedWorkDoesNotInheritFailedPriorityRank: true,
    activityStatusChangesAddNoRpc: true,
    browserErrors,
  }, null, 2))
} finally {
  await browser?.close()
  if (wss) await new Promise(resolveClose => wss.close(resolveClose))
  server.closeAllConnections()
  await new Promise(resolveClose => server.close(() => resolveClose()))
  if (process.env.KEEP_THREAD_SECTION_BROWSER_BUILD !== '1') {
    rmSync(buildDir, { recursive: true, force: true })
  } else {
    console.log(`Preserved fixture build at ${buildDir}`)
  }
}
