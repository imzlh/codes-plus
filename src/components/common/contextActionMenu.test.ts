import { describe, expect, it } from 'vitest'
import { contextMenuAriaShortcut, hasEnabledContextMenuActions, isContextMenuItemDisabled, matchesContextMenuShortcut } from './contextActionMenu'

describe('context menu visibility', () => {
  it('hides empty and disabled-only menus', () => {
    expect(hasEnabledContextMenuActions([])).toBe(false)
    expect(hasEnabledContextMenuActions([{ disabled: true }])).toBe(false)
  })

  it('keeps a menu when at least one action can run', () => {
    expect(hasEnabledContextMenuActions([{ disabled: true }, {}, { disabled: false }])).toBe(true)
  })

  it('disables empty submenus and submenus with no actionable leaves', () => {
    expect(isContextMenuItemDisabled({ children: [] })).toBe(true)
    expect(hasEnabledContextMenuActions([{ children: [{ id: 'current', label: 'Current', disabled: true, checked: true }] }])).toBe(false)
    expect(hasEnabledContextMenuActions([{ children: [{ id: 'next', label: 'Next', checked: false }] }])).toBe(true)
    expect(isContextMenuItemDisabled({ disabled: true, children: [{ id: 'next', label: 'Next' }] })).toBe(true)
  })
})

function keyEvent(key: string, modifiers: Partial<Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>> = {}) {
  return { key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers }
}

describe('context menu shortcuts', () => {
  it('runs Control and Meta shortcuts only with their declared modifiers', () => {
    const controlCopy = { shortcut: 'Ctrl+C', shortcutKeys: { key: 'c', ctrl: true } }
    const commandCopy = { shortcut: '⌘C', shortcutKeys: { key: 'c', meta: true } }
    expect(matchesContextMenuShortcut(controlCopy, keyEvent('c', { ctrlKey: true }))).toBe(true)
    expect(matchesContextMenuShortcut(commandCopy, keyEvent('C', { metaKey: true }))).toBe(true)
    expect(matchesContextMenuShortcut(controlCopy, keyEvent('c', { metaKey: true }))).toBe(false)
    expect(matchesContextMenuShortcut(commandCopy, keyEvent('c'))).toBe(false)
  })

  it('distinguishes Undo from Redo and rejects extra modifiers', () => {
    const undo = { shortcutKeys: { key: 'z', ctrl: true } }
    const redo = { shortcutKeys: { key: 'z', ctrl: true, shift: true } }
    expect(matchesContextMenuShortcut(undo, keyEvent('Z', { ctrlKey: true, shiftKey: true }))).toBe(false)
    expect(matchesContextMenuShortcut(redo, keyEvent('Z', { ctrlKey: true, shiftKey: true }))).toBe(true)
    expect(matchesContextMenuShortcut(redo, keyEvent('z', { ctrlKey: true, shiftKey: true, altKey: true }))).toBe(false)
  })

  it('preserves letter shortcuts without inventing combinations from displayed labels', () => {
    expect(matchesContextMenuShortcut({ shortcut: 'R' }, keyEvent('r'))).toBe(true)
    expect(matchesContextMenuShortcut({ shortcut: 'R' }, keyEvent('R', { shiftKey: true }))).toBe(true)
    expect(matchesContextMenuShortcut({ shortcut: 'R' }, keyEvent('r', { ctrlKey: true }))).toBe(false)
    expect(matchesContextMenuShortcut({ shortcut: '⌘C' }, keyEvent('c', { metaKey: true }))).toBe(false)
  })

  it('exposes platform-independent ARIA shortcut names', () => {
    expect(contextMenuAriaShortcut({ shortcutKeys: { key: 'C', meta: true } })).toBe('Meta+C')
    expect(contextMenuAriaShortcut({ shortcutKeys: { key: 'Z', ctrl: true, shift: true } })).toBe('Control+Shift+Z')
    expect(contextMenuAriaShortcut({ shortcut: 'R' })).toBe('R')
    expect(contextMenuAriaShortcut({ shortcut: '⌘C' })).toBeUndefined()
  })
})
