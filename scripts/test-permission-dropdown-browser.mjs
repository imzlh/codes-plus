import assert from 'node:assert/strict'
import { createServer } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from 'playwright'

const permissionApiId = '\0permission-browser-test:api'
const composerPermissionsId = '\0permission-browser-test:composable'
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
    if (!normalizedImporter.includes('ComposerPermissionDropdown.vue')) return null
    if (normalizedSource === '../../api/threadPermissions' || normalizedSource.endsWith('/src/api/threadPermissions.ts')) return permissionApiId
    if (normalizedSource === './useComposerPermissions' || normalizedSource.endsWith('/src/components/content/useComposerPermissions.ts')) return composerPermissionsId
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
        export const updateThreadPermissions = async (threadId, overrides) => {
          const current = state()
          current.updateCalls.push({ threadId, overrides })
          if (current.updateBehavior === 'reject') throw new Error('fixture save rejected')
        }
      `
    }
    if (id === composerPermissionsId) {
      return `
        import { ref, shallowRef } from 'vue'
        export function useComposerPermissions() {
          const data = shallowRef({
            settings: window.__permissionBrowserState.settings,
            requirements: null, profiles: [], config: {}, unloaded: false,
          })
          return { data, liveSettings: shallowRef(data.value.settings), waitingForWrite: ref(false), isLoading: ref(false), errorMessage: ref(''), load: async () => {}, generation: 0 }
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
  page.on('pageerror', error => browserErrors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') browserErrors.push(message.text()) })
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/codex-api/')) realApiRequests.push(request.url())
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
  }

  await mount()
  const trigger = page.locator('.composer-permission-trigger')
  assert.equal(await trigger.getAttribute('aria-label'), 'Ask for approval', 'trigger announces current permission mode')
  await trigger.press('ArrowDown')
  const menu = page.getByRole('menu')
  await menu.waitFor()
  assert.equal(await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.dataset.mode : '')), 'read-only', 'ArrowDown opens and focuses the first mode')
  await page.keyboard.press('ArrowDown')
  assert.equal(await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.dataset.mode : '')), 'workspace-write', 'ArrowDown moves focus through menu options')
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
  console.log(JSON.stringify({ scenarios: 5, checksPassed: true, browserErrors, realApiRequests }, null, 2))
} finally {
  await browser?.close()
  await server.close()
}
