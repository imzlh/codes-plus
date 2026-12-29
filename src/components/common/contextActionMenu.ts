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
}

export function hasEnabledContextMenuActions(items: readonly Pick<ContextMenuItem, 'disabled'>[]): boolean {
  return items.some(item => !item.disabled)
}
