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
