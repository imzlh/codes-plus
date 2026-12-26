/**
 * Keyboard shortcuts shared by the desktop shell.
 *
 * Codex uses "CmdOrCtrl" shortcuts so the same command works on macOS,
 * Windows, and Linux. Keeping the matching logic here prevents individual
 * components from making subtly different decisions about modifier keys.
 */

export type ShortcutPlatform = 'mac' | 'windows' | 'linux'

export type CodexShortcutId =
  | 'toggleSidebar'
  | 'toggleActivityView'
  | 'openSettings'
  | 'focusSearch'
  | 'newConversation'

export type CodexShortcut = {
  id: CodexShortcutId
  key: string
  modifier: 'primary' | 'meta' | 'ctrl'
  alt?: boolean
}

export const CODEX_SHORTCUTS: Record<CodexShortcutId, CodexShortcut> = {
  toggleSidebar: {
    id: 'toggleSidebar',
    key: 'b',
    modifier: 'primary',
  },
  toggleActivityView: {
    id: 'toggleActivityView',
    key: 'u',
    modifier: 'primary',
    alt: true,
  },
  openSettings: {
    id: 'openSettings',
    key: ',',
    modifier: 'primary',
  },
  focusSearch: {
    id: 'focusSearch',
    key: 'k',
    modifier: 'primary',
  },
  newConversation: {
    id: 'newConversation',
    key: 'n',
    modifier: 'primary',
  },
}

export function detectShortcutPlatform(userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent): ShortcutPlatform {
  if (/Mac|iPhone|iPad|iPod/iu.test(userAgent)) return 'mac'
  if (/Windows/iu.test(userAgent)) return 'windows'
  return 'linux'
}

export function formatCodexShortcut(
  shortcut: CodexShortcut | CodexShortcutId,
  platform: ShortcutPlatform = detectShortcutPlatform(),
): string {
  const definition = typeof shortcut === 'string' ? CODEX_SHORTCUTS[shortcut] : shortcut
  const modifier = definition.modifier === 'primary'
    ? platform === 'mac' ? '⌘' : 'Ctrl'
    : definition.modifier === 'meta' ? '⌘' : 'Ctrl'
  const key = definition.key === ',' ? ',' : definition.key.toUpperCase()
  const alt = definition.alt ? (platform === 'mac' ? '⌥ + ' : 'Alt + ') : ''
  return modifier + ' + ' + alt + key
}

function hasExpectedModifier(
  event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey'>,
  modifier: CodexShortcut['modifier'],
  platform: ShortcutPlatform,
): boolean {
  if (modifier === 'meta') return event.metaKey && !event.ctrlKey
  if (modifier === 'ctrl') return event.ctrlKey && !event.metaKey
  const primaryPressed = platform === 'mac' ? event.metaKey : event.ctrlKey
  const secondaryPressed = platform === 'mac' ? event.ctrlKey : event.metaKey
  return primaryPressed && !secondaryPressed
}

/** Return true when a keyboard event invokes a Codex shell shortcut. */
export function matchesCodexShortcut(
  event: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  shortcut: CodexShortcut | CodexShortcutId,
  platform: ShortcutPlatform = detectShortcutPlatform(),
): boolean {
  const definition = typeof shortcut === 'string' ? CODEX_SHORTCUTS[shortcut] : shortcut
  if (event.altKey !== Boolean(definition.alt) || event.shiftKey) return false
  if (!hasExpectedModifier(event, definition.modifier, platform)) return false
  return event.key.toLowerCase() === definition.key.toLowerCase()
}

/**
 * Inputs and contenteditable regions own most printable shortcuts. Callers can
 * use this guard for commands such as Search that should not steal focus from
 * an editor, while global shell commands such as Sidebar may skip it.
 */
export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  if (target.closest('[contenteditable="true"], [role="textbox"]')) return true
  return (typeof HTMLInputElement !== 'undefined' && target instanceof HTMLInputElement)
    || (typeof HTMLTextAreaElement !== 'undefined' && target instanceof HTMLTextAreaElement)
    || (typeof HTMLSelectElement !== 'undefined' && target instanceof HTMLSelectElement)
}
