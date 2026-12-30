import assert from 'node:assert/strict'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright'

const permissionApiId = '\0permission-browser-test:api'
const pendingPermissionsId = '\0permission-browser-test:pending'
const browserErrors = []
const realApiRequests = []

const permissionFixture = {
  options: [
    { value: 'read-only', label: 'Read only', description: 'Can inspect files but cannot edit them', allowed: true, overrides: { permissions: ':read-only' } },
    { value: 'workspace-write', label: 'Ask for approval', description: 'Only ask for actions detected as potentially unsafe', allowed: true, overrides: { permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: 'user' } },
    { value: 'guardian-approvals', label: 'Approve for me', description: 'Only ask for actions detected as potentially unsafe', allowed: true, overrides: { permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: 'guardian_subagent' } },
    { value: 'full-access', label: 'Full access', description: 'No sandbox or approval prompts', allowed: true, overrides: { permissions: ':full-access', approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } } },
  ],
}

const plugin = {
  name: 'permission-dropdown-browser-fixture',
  enforce: 'pre',
  resolveId(source, importer) {
    const normalizedSource = source.split('?')[0] ?? source
    const normalizedImporter = importer?.split('?')[0] ?? importer ?? ''
    if (normalizedSource === '../src/components/content/pendingComposerPermissions'
      || normalizedSource.endsWith('/src/components/content/pendingComposerPermissions.ts')) return pendingPermissionsId
    if (!normalizedImporter.includes('ComposerPermissionDropdown.vue') && !normalizedImporter.includes('useComposerPermissions.ts')) return null
    if (normalizedSource === '../../api/threadPermissions' || normalizedSource.endsWith('/src/api/threadPermissions.ts')) return permissionApiId
    if (normalizedSource === './pendingComposerPermissions' || normalizedSource.endsWith('/src/components/content/pendingComposerPermissions.ts')) return pendingPermissionsId
    return null
  },
  load(id) {
    if (id === permissionApiId) {
      return `
        const state = () => window.__permissionBrowserState
        export const permissionModeForSettings = settings => {
          if (!settings) return null
          if (settings.activePermissionProfile?.id === ':read-only') return 'read-only'
          if (settings.activePermissionProfile?.id === ':workspace') return 'workspace-write'
          if (settings.sandboxPolicy?.type === 'dangerFullAccess') return 'full-access'
          return 'custom'
        }
        export const permissionOptions = () => state().options
        export const requiresFullAccessConfirmation = overrides => overrides.permissions === ':full-access'
        export const isAutoReviewer = reviewer => reviewer === 'auto_review' || reviewer === 'guardian_subagent'
        export const onThreadPermissionSettings = () => () => {}
        export const getComposerPermissionData = async () => ({
          settings: state().settings, requirements: null, profiles: [], config: {}, unloaded: false,
        })
        export const updateThreadPermissions = async (threadId, overrides) => {
          const current = state()
          current.updateCalls.push({ threadId, overrides })
          if (current.updateBehavior === 'reject') throw new Error('fixture save rejected')
          if (current.updateBehavior === 'deferred') await new Promise((resolve, reject) => { current.pendingSave = { resolve, reject } })
        }
      `
    }
    if (id === pendingPermissionsId) {
      return `
        export const pendingComposerPermissionsKey = Symbol('test-pending-composer-permissions')
        export const matchesPermissionUpdate = () => false
        export const permissionScope = (threadId, cwd) => JSON.stringify([threadId, cwd.trim()])
      `
    }
    return null
  },
}

const server = await createServer({
  configFile: false,
  root: process.cwd(),
  plugins: [plugin, vue()],
  server: { host: '127.0.0.1', port: 0, strictPort: false },
  appType: 'spa',
})
let browser
try {
  await server.listen()
  const address = server.httpServer.address()
  const base = `http://127.0.0.1:${address.port}`
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()
  await page.addInitScript(() => {
    const listeners = new Set()
    const add = document.addEventListener.bind(document)
    const remove = document.removeEventListener.bind(document)
    Object.assign(window, { permissionFocusListenerCount: () => listeners.size })
    document.addEventListener = function(type, listener, options) {
      if (type === 'focusin' && listener && !options?.signal?.aborted) {
        listeners.add(listener)
        options?.signal?.addEventListener('abort', () => listeners.delete(listener), { once: true })
      }
      return add(type, listener, options)
    }
    document.removeEventListener = function(type, listener, options) {
      if (type === 'focusin') listeners.delete(listener)
      return remove(type, listener, options)
    }
  })
  page.on('pageerror', error => browserErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') browserErrors.push(message.text()) })
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/codex-api/')) realApiRequests.push(request.url())
  })
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === base && !url.pathname.startsWith('/codex-api/')) return route.continue()
    realApiRequests.push(url.origin)
    return route.abort()
  })
  await page.goto(base + '/scripts/permission-dropdown-browser-fixture.html', { waitUntil: 'networkidle' })
  await page.waitForFunction(() => typeof window.mountPermissionDropdown === 'function')

  const modeOptions = (disabledMode, reason) => permissionFixture.options.map(option => option.value === disabledMode
    ? { ...option, allowed: false, disabledReason: reason, description: reason }
    : option)
  const mount = async ({ mode = 'workspace-write', disabledMode, reason, updateBehavior = 'resolve' } = {}) => {
    const selected = permissionFixture.options.find(option => option.value === mode)
    const settings = mode === 'read-only'
      ? { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandboxPolicy: { type: 'readOnly' }, activePermissionProfile: { id: ':read-only', extends: null } }
      : mode === 'full-access'
        ? { approvalPolicy: 'never', approvalsReviewer: 'user', sandboxPolicy: { type: 'dangerFullAccess' }, activePermissionProfile: null }
        : { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandboxPolicy: { type: 'workspaceWrite' }, activePermissionProfile: { id: ':workspace', extends: null } }
    assert.ok(selected)
    await page.evaluate(state => window.mountPermissionDropdown(state), {
      settings,
      options: modeOptions(disabledMode, reason),
      updateBehavior,
    })
    await page.waitForSelector('.composer-permission-trigger')
    await page.waitForFunction(() => !document.querySelector('.composer-permission-trigger')?.disabled)
  }
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const focusCount = () => page.evaluate(() => window.permissionFocusListenerCount())
  const startDeferred = async (mode = 'read-only') => {
    await mount({ updateBehavior: 'deferred' })
    const baseline = await focusCount()
    await trigger.click()
    await page.locator('button[data-mode="' + mode + '"]').click()
    if (mode === 'full-access') await page.getByRole('dialog', { name: 'Turn on Full Access?' }).getByRole('button', { name: 'Confirm' }).click()
    await page.waitForFunction(() => Boolean(window.__permissionBrowserState.pendingSave))
    await settle()
    assert.equal(await focusCount(), baseline + 1, 'one save-owned focus listener remains while the write is pending')
    return baseline
  }
  const finishDeferred = async reject => {
    await page.evaluate(reject => {
      const pending = window.__permissionBrowserState.pendingSave
      if (!pending) throw new Error('No pending permission write')
      if (reject) pending.reject(new Error('delayed fixture save rejected'))
      else pending.resolve()
    }, reject)
    await page.waitForFunction(() => window.__permissionBrowserState.saving.size === 0)
    await settle()
  }

  await mount()
  const trigger = page.locator('.composer-permission-trigger')
  assert.equal(await trigger.getAttribute('aria-label'), 'Ask for approval', 'trigger announces current permission mode')
  const composingTrigger = await trigger.evaluate(element => ['isComposing', 'keyCode'].map(composition => {
    const event = new KeyboardEvent('keydown', {
      key: composition === 'isComposing' ? 'ArrowDown' : 'ArrowUp', bubbles: true, cancelable: true,
      isComposing: composition === 'isComposing', keyCode: composition === 'keyCode' ? 229 : 0,
    })
    element.dispatchEvent(event)
    return { prevented: event.defaultPrevented, menuOpen: element.getAttribute('aria-expanded') }
  }))
  assert.deepEqual(composingTrigger, [
    { prevented: false, menuOpen: 'false' }, { prevented: false, menuOpen: 'false' },
  ], 'IME direction keys do not open the permission menu or suppress composition')
  await trigger.press('ArrowDown')
  const menu = page.getByRole('menu')
  await menu.waitFor()
  assert.equal(await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.dataset.mode : '')), 'read-only', 'ArrowDown opens and focuses the first mode')
  await page.keyboard.press('ArrowDown')
  assert.equal(await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.dataset.mode : '')), 'workspace-write', 'ArrowDown moves focus through menu options')
  const composing = await page.evaluate(() => {
    const active = document.activeElement
    const event = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true })
    active?.dispatchEvent(event)
    return { keptFocus: active === document.activeElement, menuOpen: Boolean(document.querySelector('[role="menu"]')) }
  })
  assert.deepEqual(composing, { keptFocus: true, menuOpen: true }, 'IME Escape stays in the permission menu')
  await page.keyboard.press('Escape')
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false', 'Escape closes the menu')
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('composer-permission-trigger')), true, 'Escape returns focus to trigger')

  await mount({ disabledMode: 'guardian-approvals', reason: 'Disabled in config.toml' })
  await page.locator('.composer-permission-trigger').click()
  const configDisabled = page.locator('[data-mode="guardian-approvals"]')
  assert.equal(await configDisabled.getAttribute('aria-disabled'), 'true')
  assert.equal(await configDisabled.getAttribute('data-tooltip'), 'Disabled in config.toml')
  assert.equal(await configDisabled.evaluate(element => element instanceof HTMLButtonElement && element.disabled), false, 'policy-disabled row is not natively disabled')
  await configDisabled.focus()
  assert.equal(await page.evaluate(() => document.activeElement?.dataset?.mode), 'guardian-approvals', 'policy-disabled row remains keyboard focusable')
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(() => window.__permissionBrowserState.updateCalls.length), 0, 'disabled policy choice never mutates settings')
  assert.equal(await page.getByRole('menu').count(), 1, 'disabled choice leaves the menu open')

  await mount({ mode: 'read-only', disabledMode: 'workspace-write', reason: 'Disabled by requirements.toml' })
  await page.locator('.composer-permission-trigger').click()
  const requirementsDisabled = page.locator('[data-mode="workspace-write"]')
  assert.equal(await requirementsDisabled.getAttribute('aria-disabled'), 'true')
  assert.equal(await requirementsDisabled.getAttribute('data-tooltip'), 'Disabled by requirements.toml')
  assert.equal(await requirementsDisabled.evaluate(element => element instanceof HTMLButtonElement && element.disabled), false, 'requirements-disabled row is not natively disabled')
  await requirementsDisabled.focus()
  assert.equal(await page.evaluate(() => document.activeElement?.dataset?.mode), 'workspace-write')
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(() => window.__permissionBrowserState.updateCalls.length), 0, 'requirements policy choice never mutates settings')

  await mount({ updateBehavior: 'reject' })
  await page.locator('.composer-permission-trigger').click()
  await page.locator('[data-mode="read-only"]').click()
  const error = page.getByRole('alert')
  await error.waitFor()
  assert.match(await error.innerText(), /Could not update permissions/)
  assert.equal(await page.evaluate(() => window.__permissionBrowserState.updateCalls.length), 1, 'failure still makes one attempted scoped update')
  assert.equal(await page.evaluate(() => window.__permissionBrowserState.updateCalls[0]?.threadId), 'thread-1', 'failed save is scoped to the active thread')
  assert.equal(await page.evaluate(() => window.__permissionBrowserState.updateCalls[0]?.overrides.permissions), ':read-only', 'failed save attempted the selected mode')
  assert.equal(await page.getByRole('menu').count(), 1, 'failure reopens the menu for recovery')
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'menu', 'save failure returns keyboard focus to the reopened menu')

  const baseline = await startDeferred()
  const draft = page.getByRole('textbox', { name: 'Message draft' })
  await draft.fill('Keep writing while permissions are saved.')
  await finishDeferred(true)
  assert.equal(await draft.evaluate(element => element === document.activeElement), true, 'a delayed permission failure keeps the draft focus chosen while saving')
  assert.equal(await draft.inputValue(), 'Keep writing while permissions are saved.', 'delayed failure preserves the current draft')
  assert.equal(await page.getByRole('menu').count(), 0, 'a delayed failure does not reopen a menu over the chosen draft')
  assert.equal(await trigger.getAttribute('data-mode'), 'workspace-write', 'a failed write keeps the accepted permission mode')
  assert.equal(await trigger.getAttribute('data-tooltip'), 'Could not update permissions', 'closed trigger exposes the failure through the custom tooltip')
  assert.equal(await trigger.evaluate(element => element.classList.contains('composer-permission-load-error')), true, 'closed trigger keeps a visible error cue')
  assert.match(await page.getByRole('alert').textContent(), /Could not update permissions/)
  assert.equal(await focusCount(), baseline, 'settled failure releases its focus listener')
  await trigger.click()
  assert.match(await page.getByRole('menu').getByRole('alert').textContent(), /Could not update permissions/, 'reopening shows error details')
  await page.keyboard.press('Escape')

  await startDeferred()
  await draft.fill('Draft during a successful permission change.')
  await finishDeferred(false)
  assert.equal(await draft.evaluate(element => element === document.activeElement), true, 'successful write also preserves deliberate draft focus')
  assert.equal(await trigger.getAttribute('data-mode'), 'read-only')
  assert.equal(await page.getByRole('alert').count(), 0)

  await startDeferred()
  await page.locator('#permission-outside').focus()
  await page.locator('#permission-outside').evaluate(element => element.remove())
  await finishDeferred(true)
  assert.equal(await page.evaluate(() => document.activeElement === document.body), true, 'removing a deliberately chosen control does not return focus to the old permission action')
  assert.equal(await page.getByRole('menu').count(), 0)

  const disabledBaseline = await startDeferred()
  await page.evaluate(() => { window.__permissionBrowserState.context.disabled = true })
  await settle()
  assert.equal(await focusCount(), disabledBaseline, 'disabling the composer releases pending focus ownership before the write settles')
  await finishDeferred(true)
  assert.equal(await page.getByRole('menu').count(), 0, 'a failure cannot reopen disabled controls')

  const contextBaseline = await startDeferred()
  await draft.fill('Draft belongs to the new conversation.')
  await page.evaluate(() => { window.__permissionBrowserState.context.activeThreadId = 'thread-2' })
  await settle()
  assert.equal(await focusCount(), contextBaseline, 'context replacement releases the former save listener immediately')
  await finishDeferred(true)
  assert.equal(await draft.evaluate(element => element === document.activeElement), true)
  assert.equal(await page.getByRole('alert').count(), 0, 'old-context rejection cannot paint a new-context error')
  assert.equal(await page.getByRole('menu').count(), 0)
  assert.equal(await page.evaluate(() => window.__permissionBrowserState.lastError), undefined, 'old-context failure is not emitted as current')

  const unmountBaseline = await startDeferred()
  await page.evaluate(() => window.unmountPermissionDropdown())
  assert.equal(await focusCount(), unmountBaseline, 'unmount releases a pending save listener without waiting for RPC completion')
  await finishDeferred(true)
  assert.equal(await page.getByRole('menu').count(), 0)
  assert.equal(await page.evaluate(() => window.__permissionBrowserState.lastError), undefined)

  await startDeferred('full-access')
  await draft.fill('Draft after confirming Full Access.')
  await finishDeferred(true)
  assert.equal(await draft.evaluate(element => element === document.activeElement), true, 'a confirmed Full Access failure preserves a draft chosen during the write')
  assert.equal(await page.getByRole('menu').count(), 0)
  assert.equal(await trigger.getAttribute('data-mode'), 'workspace-write')

  await mount()
  await page.locator('.composer-permission-trigger').click()
  await page.locator('[data-mode="full-access"]').click()
  const dialog = page.getByRole('dialog', { name: 'Turn on Full Access?' })
  await dialog.waitFor()
  assert.equal(await page.evaluate(() => window.__permissionBrowserState.updateCalls.length), 0, 'full access is not saved before confirmation')
  await dialog.getByRole('button', { name: 'Confirm' }).click()
  await page.waitForFunction(() => window.__permissionBrowserState.updateCalls.length === 1)
  assert.equal(await page.evaluate(() => window.__permissionBrowserState.updateCalls[0]?.threadId), 'thread-1', 'confirmed save is scoped to the active thread')
  assert.equal(await page.evaluate(() => window.__permissionBrowserState.updateCalls[0]?.overrides.permissions), ':full-access')

  assert.deepEqual(browserErrors, [])
  assert.deepEqual(realApiRequests, [])
  console.log(JSON.stringify({ scenarios: 12, checksPassed: true, asyncLifecycle: 'draft, removed target, disable, context, unmount and Full Access verified', browserErrors, realApiRequests }, null, 2))
} finally {
  await browser?.close()
  await server.close()
}
