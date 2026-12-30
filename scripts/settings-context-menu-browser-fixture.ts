import { createApp, h, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import '../src/style.css'
import AppSidebar from '../src/components/sidebar/AppSidebar.vue'
import AccountSettingsPanel from '../src/components/content/AccountSettingsPanel.vue'
import ContextActionMenu from '../src/components/common/ContextActionMenu.vue'
import { buildSettingsHelp } from '../src/app/appConfig'
import { appContextMenuSurface, buildAppContextMenuItems } from '../src/app/appContextMenu'
import {
  buildGlobalContextMenuItems,
  createGlobalContextMenuDetails,
  dispatchGlobalContextMenu,
  globalEditableHistoryCapabilities,
  isGlobalContextMenuKey,
  runGlobalEditableContextAction,
  type GlobalContextMenuDetails,
} from '../src/components/common/globalContextMenu'
import { hasEnabledContextMenuActions, type ContextMenuItem } from '../src/components/common/contextActionMenu'
import { copyText } from '../src/components/content/threadConversationContext'
import { t } from '../src/composables/useUiLanguage'
import { rpcCall } from '../src/api/codexRpcClient'

type MenuState = { details: GlobalContextMenuDetails; items: ContextMenuItem[] } | null

const settingsOpen = ref(false)
const sidebarRef = ref<InstanceType<typeof AppSidebar> | null>(null)
const menu = ref<MenuState>(null)
const state = reactive({ handled: false, defaultPrevented: false, target: '', actions: [] as string[], lastAction: '' })
const account = {
  accountId: 'context-fixture-account',
  authMode: 'chatgpt',
  email: 'fixture@example.test',
  planType: 'Plus',
  lastRefreshedAtIso: '2026-12-01T00:00:00.000Z',
  lastActivatedAtIso: null,
  quotaSnapshot: null,
  quotaUpdatedAtIso: null,
  quotaStatus: 'idle',
  quotaError: null,
  unavailableReason: null,
  isActive: true,
}
const accountTwo = { ...account, accountId: 'context-fixture-account-two', email: 'second@example.test', isActive: false }
const accountThree = { ...account, accountId: 'context-fixture-account-three', email: 'third@example.test', isActive: false }
const accountFour = { ...account, accountId: 'context-fixture-account-four', email: 'fourth@example.test', isActive: false }
const removalCalls: string[] = []
let failNextRemoval = false
let completeRemoval: (() => void) | undefined
const accountState = {
  accounts: ref([account, accountTwo, accountThree, accountFour]),
  isLoadingAccounts: ref(false),
  isRefreshingAccounts: ref(false),
  switchingAccountId: ref(''),
  removingAccountId: ref(''),
  isStartingCodexLogin: ref(false),
  isCompletingCodexLogin: ref(false),
  isCodexLoginModalOpen: ref(false),
  accountActionError: ref(''),
  onRefreshAccounts: async () => undefined,
  onStartCodexLogin: async () => undefined,
  onSwitchAccount: async () => undefined,
  onRemoveAccount: async (accountId: string) => {
    removalCalls.push(accountId)
    accountState.removingAccountId.value = accountId
    await new Promise<void>(resolve => { completeRemoval = resolve })
    completeRemoval = undefined
    if (failNextRemoval) {
      failNextRemoval = false
      accountState.accountActionError.value = 'Synthetic account removal failure'
    } else {
      accountState.accounts.value = accountState.accounts.value.filter(item => item.accountId !== accountId)
    }
    accountState.removingAccountId.value = ''
  },
}
const pinnedThreads = { ids: ref<string[]>([]), toggleThreadPin: () => undefined }
const sidebarProps = {
  isSidebarCollapsed: false,
  groups: [],
  configuredProjectRoots: [],
  projectRootRealPaths: {},
  threadSortMode: 'updated',
  projectDisplayNameById: {},
  projectGitRepoByName: {},
  projectCwdByName: {},
  selectedThreadId: '',
  getThreadReply: () => '',
  pinnedThreads,
  ensureThreadSummaryLoaded: async () => false,
  archiveThread: async () => false,
  performThreadAction: async () => undefined,
  automationThreadId: '',
  automationCwd: '',
  automationScope: 'thread',
  isLoadingThreads: false,
  isThreadListFullyLoaded: true,
  hasMoreThreadHistory: false,
  isLoadingMoreThreadHistory: false,
  searchQuery: '',
  isSearchVisible: false,
  searchMatchedThreadIds: null,
  settingsHelp: buildSettingsHelp(t),
  sendWithEnter: true,
  inProgressSendMode: 'steer',
  darkMode: 'system',
  uiLanguage: 'en',
  restoreLastChat: true,
  showContextWindowUsage: true,
  keepScreenAwake: false,
  goalAutoRetryEnabled: false,
  goalAutoRetryMaxAttempts: 3,
  screenWakeLockSupported: false,
  screenWakeLockUnavailable: false,
  uiLanguageOptions: [{ value: 'en', label: 'English' }],
  chatWidthLabel: 'Comfortable',
  codeBlockScrollbarsEnabled: true,
  textAnimationsEnabled: true,
  dictationEnabled: false,
  dictationClickToToggle: false,
  dictationAutoSend: false,
  dictationLanguage: 'auto',
  dictationLanguageOptions: [{ value: 'auto', label: 'Automatic' }],
  isTelegramConfigOpen: false,
  telegramBotTokenDraft: '',
  telegramAllowedUserIdsDraft: '',
  telegramConfigError: '',
  isTelegramSaving: false,
  telegramStatusText: '',
  modelCatalogConfigText: '',
  modelCatalogConfigPath: '',
  modelCatalogConfigError: '',
  modelCatalogOptions: [],
  isModelCatalogSaving: false,
  isCodexCliRestartConfirming: false,
  isRestartingCodexCli: false,
  codexCliRestartMessage: '',
  codexCliRestartError: '',
  showThreadContextBadge: false,
  threadContextBadgeState: '',
  threadContextTooltip: '',
  threadContextPrimaryText: '',
  threadContextSecondaryText: '',
  worktreeName: '',
  appVersion: 'fixture',
}

declare global {
  interface Window {
    __settingsContextState: typeof state
    __settingsContextOpen: (section?: string) => Promise<void>
    __settingsContextClose: () => void
    __settingsContextRequestClose: () => void
    __settingsContextBarrier: () => Promise<void>
    __settingsContextFailNextRemoval: () => void
    __settingsContextRemovalCalls: () => string[]
    __settingsContextCompleteRemoval: () => void
  }
}

function buildMenu(event: MouseEvent | KeyboardEvent): void {
  const details = createGlobalContextMenuDetails(event)
  if (!details) {
    menu.value = null
    return
  }
  const surface = appContextMenuSurface(details.target)
  const contextualItems = surface ? buildAppContextMenuItems({
    surface,
    currentThreadId: '',
    sidebarCollapsed: false,
    canExport: false,
    canRename: false,
  }, t) : []
  const items = buildGlobalContextMenuItems(details, {
    cutSupported: true,
    copySupported: true,
    pasteAllowed: true,
    ...globalEditableHistoryCapabilities(details.editable),
  }, t, contextualItems)
  menu.value = hasEnabledContextMenuActions(items) ? { details, items } : null
}

function onGlobalContextMenu(event: MouseEvent | KeyboardEvent): void {
  const handled = dispatchGlobalContextMenu(event, buildMenu)
  state.handled = handled
  state.defaultPrevented = event.defaultPrevented
  state.target = event.target instanceof Element ? event.target.tagName.toLowerCase() : ''
}

async function selectMenuAction(id: string): Promise<void> {
  const details = menu.value?.details
  state.lastAction = id
  state.actions.push(id)
  if (id === 'app-search-settings') sidebarRef.value?.focusSettingsSearch()
  else if (id === 'app-close-settings') sidebarRef.value?.requestSettingsClose()
  else if (id === 'copy-selection' && details) await copyText(details.selectionText)
  else if (details?.editable) await runGlobalEditableContextAction(details.editable, id)
  menu.value = null
}

function closeMenu(): void {
  menu.value = null
}

function openSettings(section = 'settings-account-section'): Promise<void> {
  sidebarRef.value?.scrollSettingsTo(section)
  settingsOpen.value = true
  return nextTick()
}

function closeSettings(): void {
  settingsOpen.value = false
}

window.__settingsContextState = state
window.__settingsContextOpen = openSettings
window.__settingsContextClose = closeSettings
window.__settingsContextRequestClose = () => sidebarRef.value?.requestSettingsClose()
window.__settingsContextBarrier = async () => { await rpcCall('mock/settings/barrier'); await nextTick() }
window.__settingsContextFailNextRemoval = () => { failNextRemoval = true }
window.__settingsContextRemovalCalls = () => [...removalCalls]
window.__settingsContextCompleteRemoval = () => { completeRemoval?.() }

const app = createApp({
  setup() {
    const onKeydown = (event: KeyboardEvent) => { if (isGlobalContextMenuKey(event)) onGlobalContextMenu(event) }
    onMounted(async () => {
      window.addEventListener('contextmenu', onGlobalContextMenu, true)
      window.addEventListener('keydown', onKeydown, true)
      await nextTick()
      await openSettings()
      document.documentElement.dataset.fixtureReady = 'true'
    })
    onBeforeUnmount(() => {
      window.removeEventListener('contextmenu', onGlobalContextMenu, true)
      window.removeEventListener('keydown', onKeydown, true)
    })
    return () => h('main', { class: 'settings-context-menu-fixture' }, [
      h('style', `
        html, body, #app { min-height: 100%; }
        body { margin: 0; }
        .settings-context-menu-fixture { min-height: 100vh; padding: 16px; }
        .settings-context-menu-fixture > .sidebar-root { width: 320px; height: calc(100vh - 32px); }
        @media (max-width: 680px) { .settings-context-menu-fixture { padding: 0; } .settings-context-menu-fixture > .sidebar-root { width: 100%; height: 100vh; } }
      `),
      h(AppSidebar, {
        ...sidebarProps,
        ref: sidebarRef,
        isSettingsOpen: settingsOpen.value,
        'onUpdate:isSettingsOpen': (value: boolean) => { settingsOpen.value = value },
      }, {
        account: () => h(AccountSettingsPanel, { state: accountState as never, isSwitchBlocked: false, snapshots: [] }),
      }),
      menu.value ? h(ContextActionMenu, {
        anchor: menu.value.details.anchor,
        items: menu.value.items,
        onSelect: selectMenuAction,
        onClose: closeMenu,
      }) : null,
      h('output', { id: 'context-state', 'aria-live': 'polite' }, JSON.stringify(state)),
    ])
  },
})

app.mount('#app')
