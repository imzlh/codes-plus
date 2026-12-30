import { describe, expect, it } from 'vitest'
import { contextMenuAriaShortcut, contextMenuPointerGrace, findContextMenuTypeaheadMatch, hasEnabledContextMenuActions, isContextMenuItemDisabled, isPointerInContextMenuGrace, matchesContextMenuShortcut } from './contextActionMenu'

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

describe('context menu typeahead', () => {
  const items = [
    { id: 'move', label: 'Move to section', children: [{ id: 'in-child', label: 'Copy nested item' }] },
    { id: 'disabled', label: 'Copy unavailable', disabled: true },
    { id: 'copy-link', label: 'Copy link' },
    { id: 'copy-path', label: 'Copy path' },
    { id: 'empty', label: 'Copy empty submenu', children: [] },
    { id: 'delete', label: 'Delete' },
  ]

  it('cycles repeated characters among enabled labels and wraps', () => {
    expect(findContextMenuTypeaheadMatch(items, 'c', 'move')?.id).toBe('copy-link')
    expect(findContextMenuTypeaheadMatch(items, 'cc', 'copy-link')?.id).toBe('copy-path')
    expect(findContextMenuTypeaheadMatch(items, 'CCC', 'copy-path')?.id).toBe('copy-link')
  })

  it('extends a prefix without skipping the currently matched item and keeps menu levels separate', () => {
    expect(findContextMenuTypeaheadMatch(items, 'copy l', 'copy-link')?.id).toBe('copy-link')
    expect(findContextMenuTypeaheadMatch(items, 'copy p', 'copy-link')?.id).toBe('copy-path')
    expect(findContextMenuTypeaheadMatch(items, 'copy n', 'move')).toBeUndefined()
    expect(findContextMenuTypeaheadMatch(items, 'missing', 'copy-link')).toBeUndefined()
  })

  it('handles translated and non-BMP labels without splitting characters', () => {
    const translated = [{ id: 'first', label: '复制链接' }, { id: 'second', label: '复制路径' }]
    expect(findContextMenuTypeaheadMatch(translated, '复制路', 'first')?.id).toBe('second')
    const emoji = [{ id: 'one', label: '🗂 Files' }, { id: 'two', label: '🗂 Projects' }]
    expect(findContextMenuTypeaheadMatch(emoji, '🗂🗂', 'one')?.id).toBe('two')
    expect(findContextMenuTypeaheadMatch(emoji, '', 'one')).toBeUndefined()
  })
})

describe('context menu pointer traversal', () => {
  it('protects diagonal travel toward the open submenu and rejects travel away', () => {
    const grace = contextMenuPointerGrace({ x: 774, y: 246 }, { left: 809, right: 1009, top: 214, bottom: 372 }, 'right')
    expect(isPointerInContextMenuGrace({ x: 787, y: 259 }, 'right', grace)).toBe(true)
    expect(isPointerInContextMenuGrace({ x: 787, y: 259 }, 'left', grace)).toBe(false)
    expect(isPointerInContextMenuGrace({ x: 787, y: 259 }, undefined, grace)).toBe(false)
    expect(isPointerInContextMenuGrace({ x: 787, y: 370 }, 'right', grace)).toBe(false)
  })

  it('uses the same protection when the child flips left', () => {
    const grace = contextMenuPointerGrace({ x: 506, y: 246 }, { left: 271, right: 471, top: 214, bottom: 372 }, 'left')
    expect(isPointerInContextMenuGrace({ x: 493, y: 259 }, 'left', grace)).toBe(true)
    expect(isPointerInContextMenuGrace({ x: 493, y: 259 }, 'right', grace)).toBe(false)
    expect(isPointerInContextMenuGrace({ x: 493, y: 370 }, 'left', grace)).toBe(false)
  })
})
