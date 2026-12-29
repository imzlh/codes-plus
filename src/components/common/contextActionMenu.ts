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
