import type { Component } from 'vue'

export type ContextMenuAnchor = {
  x: number
  y: number
  target: HTMLElement
}

export type ContextMenuItem = {
  id: string
  label: string
  icon?: Component
  dividerBefore?: boolean
  disabled?: boolean
  danger?: boolean
  shortcut?: string
  shortcutKeys?: ContextMenuShortcut
  children?: readonly ContextMenuItem[]
  checked?: boolean
}

export type ContextMenuShortcut = {
  key: string
  ctrl?: boolean
  meta?: boolean
  shift?: boolean
  alt?: boolean
}

type ShortcutKeyEvent = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>

export function matchesContextMenuShortcut(item: Pick<ContextMenuItem, 'shortcut' | 'shortcutKeys'>, event: ShortcutKeyEvent): boolean {
  const shortcut = item.shortcutKeys
  if (shortcut) {
    return shortcut.key.toLowerCase() === event.key.toLowerCase()
      && Boolean(shortcut.ctrl) === event.ctrlKey
      && Boolean(shortcut.meta) === event.metaKey
      && Boolean(shortcut.shift) === event.shiftKey
      && Boolean(shortcut.alt) === event.altKey
  }
  return item.shortcut?.length === 1
    && !event.ctrlKey && !event.metaKey && !event.altKey
    && item.shortcut.toLowerCase() === event.key.toLowerCase()
}

export function contextMenuAriaShortcut(item: Pick<ContextMenuItem, 'shortcut' | 'shortcutKeys'>): string | undefined {
  const shortcut = item.shortcutKeys
  if (!shortcut) return item.shortcut?.length === 1 ? item.shortcut : undefined
  return [shortcut.ctrl ? 'Control' : '', shortcut.meta ? 'Meta' : '', shortcut.alt ? 'Alt' : '', shortcut.shift ? 'Shift' : '', shortcut.key]
    .filter(Boolean).join('+')
}

export function hasEnabledContextMenuActions(items: readonly Pick<ContextMenuItem, 'disabled' | 'children'>[]): boolean {
  return items.some(item => !isContextMenuItemDisabled(item))
}

export function isContextMenuItemDisabled(item: Pick<ContextMenuItem, 'disabled' | 'children'>): boolean {
  return Boolean(item.disabled || (item.children && !hasEnabledContextMenuActions(item.children)))
}

/** Match only this menu level; repeated letters cycle its available labels. */
export function findContextMenuTypeaheadMatch(
  items: readonly ContextMenuItem[], search: string, currentId?: string,
): ContextMenuItem | undefined {
  const characters = Array.from(search.toLocaleLowerCase())
  if (!characters.length) return
  const repeatedCharacter = characters.every(character => character === characters[0])
  const prefix = repeatedCharacter ? characters[0]! : characters.join('')
  const available = items.filter(item => !isContextMenuItemDisabled(item))
  const currentIndex = available.findIndex(item => item.id === currentId)
  const start = currentIndex < 0 ? 0 : currentIndex + (repeatedCharacter ? 1 : 0)
  for (let offset = 0; offset < available.length; offset++) {
    const item = available[(start + offset) % available.length]!
    if (item.label.trimStart().toLocaleLowerCase().startsWith(prefix)) return item
  }
}

type ContextMenuPoint = { x: number; y: number }
export type ContextMenuPointerGrace = { side: 'left' | 'right'; polygon: readonly ContextMenuPoint[] }

export function contextMenuPointerGrace(
  point: ContextMenuPoint, rect: Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom'>, side: 'left' | 'right',
): ContextMenuPointerGrace {
  return { side, polygon: [
    { x: point.x + (side === 'right' ? -5 : 5), y: point.y },
    { x: side === 'right' ? rect.left : rect.right, y: rect.top },
    { x: side === 'right' ? rect.right : rect.left, y: rect.top },
    { x: side === 'right' ? rect.right : rect.left, y: rect.bottom },
    { x: side === 'right' ? rect.left : rect.right, y: rect.bottom },
  ] }
}

/** Protect the open child only while the pointer heads into its actual bounds. */
export function isPointerInContextMenuGrace(
  point: ContextMenuPoint, direction: 'left' | 'right' | undefined, grace: ContextMenuPointerGrace,
): boolean {
  if (direction !== grace.side) return false
  const polygon = grace.polygon
  let inside = false
  for (let index = 0, previous = polygon.length - 1; index < polygon.length; previous = index++) {
    const a = polygon[index]!
    const b = polygon[previous]!
    if ((a.y > point.y) !== (b.y > point.y)
      && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}
