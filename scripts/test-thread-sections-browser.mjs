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

async function checkSidebarWindows(page) {
  const count = 320
  const projectName = '/work/alpha'
  const threads = Array.from({ length: count }, (_, index) => {
    const time = new Date(Date.UTC(2020, 0, 1, 12) - index * 1000).toISOString()
    return {
      id: 'window-' + index, title: 'Conversation ' + index, projectName, cwd: projectName,
      createdAtIso: time, updatedAtIso: time, path: '', preview: '', hasWorktree: false,
      runtimeStatus: 'ready', unread: false, inProgress: false, sectionId: 'section-work',
    }
  })
  await page.evaluate(group => {
    window.__threadSectionFixture.setViewport(340)
    window.__threadSectionFixture.setActivityView(false)
    window.__threadSectionFixture.replace([group], 'updated')
  }, { projectName, threads })

  // Scroll to a logical row, not a locator: offscreen rows should not be mounted.
  const checkWindow = async (list, target) => {
    const snapshot = await list.evaluate(async (element, { index, count }) => {
      const viewport = element.closest('.sidebar-scrollable')
      const view = viewport.getBoundingClientRect()
      const height = element.querySelector('.thread-row').getBoundingClientRect().height
      const gap = parseFloat(getComputedStyle(element).rowGap) || 0
      const stride = height + gap
      viewport.scrollTop += element.getBoundingClientRect().top - view.top + index * stride + (height - view.height) / 2
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      const bounds = element.getBoundingClientRect()
      const rows = [...element.querySelectorAll('.thread-row')]
      const visible = rows.filter(row => {
        const rect = row.getBoundingClientRect()
        return rect.top >= view.top && rect.bottom <= view.bottom
      })
      return {
        expectedHeight: stride * count - gap, height: bounds.height,
        start: Math.max(0, Math.ceil((view.top - bounds.top) / stride)),
        end: Math.min(count, Math.floor((view.bottom - bounds.top + gap) / stride)),
        ids: rows.map(row => row.dataset.threadId),
        visible: visible.map(row => ({
          index: (row.getBoundingClientRect().top - bounds.top) / stride,
          title: row.querySelector('.thread-row-title').textContent,
          id: row.dataset.threadId,
          position: Number(row.getAttribute('aria-posinset')),
          size: Number(row.getAttribute('aria-setsize')),
        })),
      }
    }, { index: target, count })
    assert.equal(snapshot.height, snapshot.expectedHeight, 'window keeps the full list height')
    assert.ok(snapshot.ids.length < 50, 'only mount the viewport, overscan and retained rows')
    assert.equal(new Set(snapshot.ids).size, snapshot.ids.length, 'mounted rows have unique IDs')
    assert.ok(snapshot.visible.some(row => row.index === target), 'logical row ' + target + ' is visible')
    assert.equal(snapshot.visible.length, snapshot.end - snapshot.start, 'every full row in the viewport must be painted')
    for (const [offset, row] of snapshot.visible.entries()) {
      const index = snapshot.start + offset
      assert.deepEqual(row, { index, title: threads[index].title, id: threads[index].id, position: index + 1, size: count },
        'every visible row matches its physical and accessible position')
    }
  }

  const section = page.locator('.thread-section-list').first()
  await section.locator('.thread-row[aria-setsize="' + count + '"]').first().waitFor()
  await checkWindow(section, 0)
  await checkWindow(section, 118)
  const button = index => section.locator('[data-thread-id="window-' + index + '"] .thread-main-button')
  await button(118).focus()
  threads[118] = { ...threads[118], title: 'Updated while focused', runtimeStatus: 'working', inProgress: true, unread: true }
  await page.evaluate(thread => window.__threadSectionFixture.updateThread(thread.id, thread), threads[118])
  await button(118).locator('.thread-row-title').filter({ hasText: 'Updated while focused' }).waitFor()
  assert.equal(await section.locator('[data-thread-id="window-118"] .thread-status-indicator').getAttribute('data-state'), 'working')
  assert.equal(await section.locator('[data-thread-id="window-118"] .thread-status-indicator').getAttribute('data-unread'), 'true')
  assert.ok(await button(118).evaluate(el => el === document.activeElement), 'a metadata replacement keeps the same focused conversation')
  await checkWindow(section, count - 1)
  assert.ok(await button(118).evaluate(el => el === document.activeElement), 'scrolling away preserves keyboard focus')
  await checkWindow(section, 118)
  await page.keyboard.press('Enter')
  assert.equal(await button(118).getAttribute('aria-current'), 'page', 'the focused conversation can still be opened')

  await checkWindow(section, 255)
  await button(255).click({ button: 'right' })
  const pin = page.locator('.context-action-menu [data-action="pin"]')
  await pin.waitFor()
  threads[255] = { ...threads[255], title: 'Updated with menu open', runtimeStatus: 'error', unread: true }
  await page.evaluate(thread => window.__threadSectionFixture.updateThread(thread.id, thread), threads[255])
  await button(255).locator('.thread-row-title').filter({ hasText: 'Updated with menu open' }).waitFor()
  await pin.waitFor()
  assert.equal(await section.locator('[data-thread-id="window-255"] .thread-status-indicator').getAttribute('data-state'), 'error')
  await checkWindow(section, 64)
  await pin.waitFor({ state: 'detached' })
  await button(64).click({ button: 'right' })
  const pinResponse = page.waitForResponse(response => response.url().endsWith('/codex-api/thread-pins') && response.request().method() === 'PUT')
  await pin.click()
  await pinResponse
  assert.deepEqual(pinnedThreadIds, ['window-64'], 'menu acts on the clicked row after scrolling, not the old anchor or selection')
  const pinned = page.locator('.pinned-section [data-thread-id="window-64"]')
  await pinned.hover()
  const unpinResponse = page.waitForResponse(response => response.url().endsWith('/codex-api/thread-pins') && response.request().method() === 'PUT')
  await pinned.getByRole('button', { name: 'Unpin thread' }).click()
  await unpinResponse
  await pinned.waitFor({ state: 'detached' })

  const project = page.locator('.project-group[data-project-name="/work/alpha"]')
  await page.evaluate(group => window.__threadSectionFixture.replace([group], 'updated'),
    { projectName, threads: threads.map(thread => ({ ...thread, sectionId: null })) })
  await project.getByRole('button', { name: 'Show more', exact: true }).click()
  await checkWindow(project.locator('.thread-list'), 200)
  assert.equal(await section.locator('.thread-row').count(), 0, 'regrouped conversations leave their section')
  await project.locator('[data-thread-id="window-200"] .thread-main-button').click({ button: 'right' })
  await page.locator('.context-action-menu [data-action="rename"]').click()
  const rename = page.getByRole('dialog', { name: 'Rename thread' })
  await rename.waitFor()
  await checkWindow(project.locator('.thread-list'), 64)
  await page.keyboard.press('Escape')
  await rename.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => document.activeElement.closest('[data-thread-id]')?.dataset.threadId),
    'window-118', 'after the original row leaves the window, Esc restores the selection instead of a recycled button')
  await page.evaluate(() => {
    for (const id of ['window-118', 'window-255']) window.__threadSectionFixture.updateThread(id,
      { runtimeStatus: 'ready', inProgress: false, unread: false }, true)
    window.__threadSectionFixture.setActivityView(true)
  })
  const activity = page.locator('.activity-section .thread-list')
  await checkWindow(activity, 150)
  await checkWindow(activity, count - 1)
  assert.equal(await activity.locator('[aria-current="page"] .thread-row-title').textContent(), 'Updated while focused',
    'selected conversation remains available outside the activity window')
}

async function checkManyProjects(page) {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const projectCount = 120
  const rowsPerProject = 10
  const groups = Array.from({ length: projectCount }, (_, project) => {
    const projectName = '/work/repo-' + project
    const threads = Array.from({ length: rowsPerProject }, (_, row) => {
      const id = 'repo-' + project + '-row-' + row
      const time = new Date(Date.UTC(2020, 0, 1, 12) - row * 1000).toISOString()
      return { id, title: id, projectName, cwd: projectName, path: '', hasWorktree: false, createdAtIso: time,
        updatedAtIso: time, preview: '', unread: false, inProgress: false, runtimeStatus: 'ready' }
    })
    return { projectName, threads }
  })
  const metrics = await page.evaluate(async groups => {
    const fixture = window.__threadSectionFixture
    fixture.setViewport(340)
    const start = performance.now()
    fixture.setActivityView(false)
    fixture.setRoots(groups.map(group => group.projectName))
    fixture.replace(groups, 'updated')
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    return {
      replaceToTwoFramesMs: Math.round(performance.now() - start),
      projects: document.querySelectorAll('.project-group').length,
      mountedRows: document.querySelectorAll('.project-group .thread-row').length,
      pageElements: document.getElementsByTagName('*').length,
    }
  }, groups)
  console.log(JSON.stringify({ manyProjects: metrics }))
  assert.equal(metrics.projects, projectCount)
  const at = async (project, row) => {
    const group = page.locator('.project-group[data-project-name="' + groups[project].projectName + '"]')
    const snapshot = await group.locator('.thread-list').evaluate(async (list, { row, rowsPerProject }) => {
      const viewport = list.closest('.sidebar-scrollable')
      const bounds = viewport.getBoundingClientRect()
      const rect = list.getBoundingClientRect()
      viewport.scrollTop += rect.top - bounds.top + (row + 0.5) * rect.height / rowsPerProject - bounds.height / 2
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      const item = document.elementFromPoint(bounds.left + 95, bounds.top + bounds.height / 2)?.closest('.thread-row')
      return {
        id: item?.dataset.threadId, title: item?.querySelector('.thread-row-title')?.textContent,
        size: Number(item?.getAttribute('aria-setsize')), position: Number(item?.getAttribute('aria-posinset')),
        mounted: document.querySelectorAll('.project-group .thread-row').length,
      }
    }, { row, rowsPerProject })
    const expected = groups[project].threads[row]
    assert.equal(snapshot.id, expected.id, 'hit-test center of viewport after scrolling to ' + expected.id)
    assert.equal(snapshot.title, expected.title)
    assert.equal(snapshot.position, row + 1)
    assert.equal(snapshot.size, rowsPerProject)
    return snapshot.mounted
  }
  const counts = [metrics.mountedRows, await at(0, 5), await at(60, 5)]
  const focused = page.locator('[data-thread-id="repo-60-row-5"] .thread-main-button')
  await focused.focus()
  counts.push(await at(projectCount - 1, 5))
  assert.ok(await focused.evaluate(el => el === document.activeElement), 'an offscreen project retains its focused row')
  await page.keyboard.press('Shift+Tab')
  assert.equal(await page.evaluate(() => document.activeElement.closest('[data-thread-id]')?.dataset.threadId),
    'repo-60-row-4', 'reverse tab reaches the immediately preceding conversation')
  assert.ok(Math.max(...counts) < projectCount * rowsPerProject / 3, 'window short lists by total visible demand: ' + counts)
}

async function checkProjectSearch(page) {
  const projectName = '/work/alpha'
  const time = '2020-01-01T12:00:00.000Z'
  const thread = { id: 'search-id', title: 'Unique words', projectName, cwd: projectName, path: '', hasWorktree: false,
    createdAtIso: time, updatedAtIso: time, preview: '', unread: false, inProgress: false, runtimeStatus: 'ready' }
  await page.evaluate(group => {
    const fixture = window.__threadSectionFixture
    fixture.setViewport(620)
    fixture.setRoots([group.projectName])
    fixture.replace([group], 'updated')
    fixture.search('unique')
  }, { projectName, threads: [thread] })
  const rows = page.locator('[data-thread-id="search-id"]')
  const inProject = page.locator('.project-group [data-thread-id="search-id"]')
  const inRecents = page.locator('.thread-list-global [data-thread-id="search-id"]')
  await inProject.waitFor()
  assert.equal(await rows.count(), 1, 'local search does not duplicate a project conversation in Recents')
  for (const control of ['.project-main-button', '.projects-section .sidebar-section-title']) {
    await page.locator(control).click()
    await inRecents.waitFor()
    assert.equal(await rows.count(), 1, 'collapsed project still has one reachable match')
    await page.locator(control).click()
    await inProject.waitFor()
    assert.equal(await rows.count(), 1, 'expanded project owns the result again')
  }
  await inProject.locator('.thread-main-button').click({ button: 'right' })
  const menu = page.locator('.context-action-menu [data-action="rename"]')
  await menu.waitFor()
  await page.evaluate(group => window.__threadSectionFixture.replace([group], 'updated'),
    { projectName, threads: [{ ...thread, title: 'Changed by a notification' }] })
  await rows.waitFor({ state: 'detached' })
  await menu.waitFor({ state: 'detached' })
  await page.evaluate(() => window.__threadSectionFixture.search(''))
  await inProject.waitFor()
  assert.equal(await inProject.locator('.thread-row-title').textContent(), 'Changed by a notification')
  await page.getByRole('button', { name: 'Organize threads' }).click()
  await page.getByRole('button', { name: 'Show project chats' }).click()
  await inRecents.waitFor()
  assert.equal(await rows.count(), 2, 'the ordinary Recents view respects Show project chats')
  await page.evaluate(() => window.__threadSectionFixture.search('changed'))
  await inRecents.waitFor({ state: 'detached' })
  assert.equal(await rows.count(), 1, 'search stays deduplicated even with Show project chats enabled')
  await page.evaluate(() => window.__threadSectionFixture.search('new-match'))
  await rows.waitFor({ state: 'detached' })
  await page.evaluate(() => window.__threadSectionFixture.updateThread('search-id', { title: 'new-match by live rename' }, true))
  await inProject.waitFor()
  assert.equal(await rows.count(), 1, 'an in-place live rename enters the current search exactly once')
  await page.evaluate(() => window.__threadSectionFixture.updateThread('search-id', { title: 'no longer matches', preview: '' }, true))
  await rows.waitFor({ state: 'detached' })
  await page.evaluate(() => window.__threadSectionFixture.search(''))
}

async function checkMetadataAndRouting(page) {
  const time = '2020-01-01T12:00:00.000Z'
  const thread = (id, cwd, recencyAtIso = time) => ({
    id, title: id, projectName: cwd, cwd, path: '', hasWorktree: false,
    createdAtIso: time, updatedAtIso: time, recencyAtIso, preview: '', unread: false,
    inProgress: false, runtimeStatus: 'ready', sectionId: null,
  })
  const groups = [
    { projectName: '/alias', threads: [thread('route-exact', '/alias', '2020-01-01T13:00:00.000Z')] },
    { projectName: '/alias/docs', threads: [thread('route-child', '/alias/docs')] },
    { projectName: '/other', threads: [thread('route-other', '/other')] },
  ]
  await page.evaluate(groups => {
    const fixture = window.__threadSectionFixture
    fixture.search('')
    fixture.setActivityView(false)
    fixture.setViewport(620)
    fixture.setRoots(['/link', '/other'])
    fixture.setPaths({ '/link': '/work/app', '/alias': '/work/app' })
    fixture.replace(groups, 'updated')
  }, groups)
  const list = root => page.locator('.project-group[data-project-name="' + root + '"] .thread-list')
  const rows = root => list(root).locator('.thread-row').evaluateAll(rows => rows.map(row => row.dataset.threadId))
  const child = () => page.locator('.project-group [data-thread-id="route-child"]')
  await child().waitFor()
  assert.deepEqual(await rows('/link'), ['route-exact', 'route-child'])
  const exactNode = await page.locator('.project-group [data-thread-id="route-exact"]').elementHandle()
  await page.evaluate(() => window.__threadSectionFixture.updateThread('route-child', {
    title: 'Live child update', runtimeStatus: 'working', inProgress: true, unread: true,
    readState: { firstUnread: { type: 'threadStart' }, revision: 'read-2' },
  }))
  await child().locator('.thread-row-title').filter({ hasText: 'Live child update' }).waitFor()
  assert.deepEqual(await rows('/link'), ['route-exact', 'route-child'], 'non-ordering metadata keeps the visible order')
  assert.equal(await child().locator('.thread-status-indicator').getAttribute('data-state'), 'working')
  assert.equal(await child().locator('.thread-status-indicator').getAttribute('data-unread'), 'true')
  assert.ok(await exactNode.evaluate(node => node === document.querySelector('.project-group [data-thread-id="route-exact"]')),
    'an unrelated row keeps its DOM identity through metadata replacement')
  await page.evaluate(() => window.__threadSectionFixture.updateThread('route-child', {
    recencyAtIso: '2020-01-02T12:00:00.000Z', runtimeStatus: 'ready', inProgress: false,
  }, true))
  await page.waitForFunction(() => document.querySelector('.project-group[data-project-name="/link"] .thread-row')?.dataset.threadId === 'route-child')
  assert.deepEqual(await rows('/link'), ['route-child', 'route-exact'], 'a true in-place recency update changes order')
  await page.evaluate(() => window.__threadSectionFixture.updateThread('route-child', { hasWorktree: true }, true))
  await page.locator('.project-group [data-thread-id="route-child"]').waitFor({ state: 'detached' })
  await page.evaluate(() => window.__threadSectionFixture.updateThread('route-child', { hasWorktree: false }, true))
  await child().waitFor()
  await page.evaluate(() => window.__threadSectionFixture.setPaths({ '/link': '/work/app', '/alias': '/other' }))
  await page.locator('.project-group[data-project-name="/other"] [data-thread-id="route-child"]').waitFor()
  assert.deepEqual(await rows('/link'), [], 'an alias change releases the old display membership')
  assert.deepEqual(await rows('/other'), ['route-child', 'route-exact', 'route-other'])
  await page.evaluate(() => window.__threadSectionFixture.setRoots(['/other/docs', '/other', '/link']))
  await page.locator('.project-group[data-project-name="/other/docs"] [data-thread-id="route-child"]').waitFor()
  assert.deepEqual(await rows('/other/docs'), ['route-child'], 'a new deeper root owns the descendant')
  assert.deepEqual(await rows('/other'), ['route-exact', 'route-other'])
  await exactNode.dispose()
  await page.evaluate(() => window.__threadSectionFixture.setPaths({}))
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
  if (process.argv.includes('--many-projects-only')) {
    await checkManyProjects(page)
    assert.deepEqual(browserErrors, [])
  } else await runAllChecks(page)
} finally {
  await browser?.close()
  if (wss) await new Promise(resolveClose => wss.close(resolveClose))
  server.closeAllConnections()
  await new Promise(resolveClose => server.close(() => resolveClose()))
  if (process.env.KEEP_THREAD_SECTION_BROWSER_BUILD !== '1') {
    rmSync(buildDir, { recursive: true, force: true })
  } else {
    console.log('Preserved fixture build at ' + buildDir)
  }
}

async function runAllChecks(page) {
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

  await checkSidebarWindows(page)
  await checkManyProjects(page)
  await checkProjectSearch(page)
  await checkMetadataAndRouting(page)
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
    windowedSectionsProjectsAndActivity: 'passed',
    offscreenFocusAndContextTarget: 'passed',
    manyShortProjectLists: 'passed',
    projectSearchAndDetachedMenu: 'passed',
    metadataReplacementRetainsOrderAndFocus: 'passed',
    inPlaceSearchClockWorktreeAndRootRouting: 'passed',
    browserErrors,
  }, null, 2))
}
