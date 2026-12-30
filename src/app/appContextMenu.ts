import type { ContextMenuItem, ContextMenuShortcut } from '../components/common/contextActionMenu'
import {
  IconCodexArrowLeft, IconCodexCopy, IconCodexDownload, IconCodexLink, IconCodexPencil, IconCodexPlus, IconCodexSearch, IconCodexSettingsCog,
} from '../components/icons/codex'
import { CODEX_SHORTCUTS, detectShortcutPlatform, formatCodexShortcut, type CodexShortcutId, type ShortcutPlatform } from '../utils/shortcuts'

export type AppContextMenuSurface = 'content' | 'sidebar' | 'settings'

export type AppContextMenuState = {
  surface?: AppContextMenuSurface
  currentThreadId: string
  sidebarCollapsed: boolean
  canExport: boolean
  canRename: boolean
}

/** Resolve the application-owned surface that should supply background actions. */
export function appContextMenuSurface(target: HTMLElement): AppContextMenuSurface | null {
  // The Settings window is an application surface inside the sidebar. Resolve
  // it before the generic dialog exclusions so its background never becomes a
  // dead zone after the global listener cancels the browser menu.
  if (target.closest('.settings-workspace')) return 'settings'
  if (target.closest('dialog, [role="dialog"], [role="menu"], [role="listbox"], [data-context-menu-surface], '
    + '.thread-tree-root, .inspector-panel, .agent-panel')) return null
  if (target.closest('.sidebar-root')) return 'sidebar'
  if (target.closest('.content-root, .desktop-layout')) return 'content'
  return null
}

export function isAppContextMenuSurface(target: HTMLElement): boolean {
  return appContextMenuSurface(target) !== null
}

/** Surface actions are separate from editor/link/image commands and keep captured target IDs. */
export function buildAppContextMenuItems(
  state: AppContextMenuState,
  translate: (key: string) => string,
  platform: ShortcutPlatform = detectShortcutPlatform(),
): ContextMenuItem[] {
  const shortcut = (id: CodexShortcutId) => {
    const definition = CODEX_SHORTCUTS[id]
    const shortcutKeys: ContextMenuShortcut = { key: definition.key,
      ...(platform === 'mac' ? { meta: true } : { ctrl: true }) }
    return { shortcut: formatCodexShortcut(id, platform), shortcutKeys }
  }
  const items: ContextMenuItem[] = []
  if (state.surface === 'settings') {
    return [
      { id: 'app-search-settings', label: translate('Search settings'), icon: IconCodexSearch },
      { id: 'app-close-settings', label: translate('Close settings'), icon: IconCodexArrowLeft },
    ]
  }
  if (state.surface === 'sidebar') {
    items.push(
      { id: 'app-new-chat', label: translate('New chat'), icon: IconCodexPlus, ...shortcut('newConversation') },
      { id: 'app-add-project', label: translate('Add project'), icon: IconCodexPlus, dividerBefore: true },
      { id: 'app-search', label: translate('Search conversations'), icon: IconCodexSearch, ...shortcut('focusSearch') },
      { id: 'app-toggle-activity-view', label: translate('Toggle activity view'), dividerBefore: true },
      { id: 'app-toggle-sidebar', label: translate(state.sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'), ...shortcut('toggleSidebar') },
      { id: 'app-settings', label: translate('Settings'), icon: IconCodexSettingsCog, ...shortcut('openSettings') },
    )
    return items
  }
  if (state.currentThreadId) {
    items.push({ id: 'app-copy-conversation-link', label: translate('Copy conversation link'), icon: IconCodexLink })
    items.push({ id: 'app-copy-conversation-markdown', label: translate('Copy conversation as Markdown'), icon: IconCodexCopy })
    if (state.canRename) items.push({ id: 'app-rename-conversation', label: translate('Rename thread'), icon: IconCodexPencil })
    if (state.canExport) items.push({ id: 'app-export-conversation', label: translate('Export chat'), icon: IconCodexDownload })
  }
  items.push(
    { id: 'app-new-chat', label: translate('New chat'), icon: IconCodexPlus, ...shortcut('newConversation'), dividerBefore: items.length > 0 },
    { id: 'app-search', label: translate('Search conversations'), icon: IconCodexSearch, ...shortcut('focusSearch') },
    { id: 'app-toggle-sidebar', label: translate(state.sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'), ...shortcut('toggleSidebar'), dividerBefore: true },
    { id: 'app-settings', label: translate('Settings'), icon: IconCodexSettingsCog, ...shortcut('openSettings') },
  )
  return items
}

/** Quote only text explicitly supplied by a visible context action; preserve paragraph boundaries. */
export function formatContextQuote(text: string): string {
  const visible = text.replace(/\r\n?/gu, '\n').trim()
  return visible ? visible.split('\n').map(line => line ? '> ' + line : '>').join('\n') + '\n\n' : ''
}
