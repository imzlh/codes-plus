import { describe, expect, it } from 'vitest'
import {
  buildGlobalContextMenuItems,
  dispatchGlobalContextMenu,
  globalEditShortcut,
  globalEditShortcutKeys,
  isGlobalContextMenuKey,
  type GlobalContextMenuDetails,
  type GlobalEditableTarget,
} from './globalContextMenu'

function key(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key: 'ContextMenu',
    repeat: false,
    isComposing: false,
    keyCode: 0,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    ...overrides,
  } as KeyboardEvent
}

describe('global context menu keyboard trigger', () => {
  it.each([
    ['ContextMenu', key()],
    ['Shift+F10', key({ key: 'F10', shiftKey: true })],
  ])('accepts %s', (_, event) => {
    expect(isGlobalContextMenuKey(event)).toBe(true)
  })

  it.each([
    key({ repeat: true }),
    key({ isComposing: true }),
    key({ keyCode: 229 }),
    key({ ctrlKey: true }),
    key({ altKey: true }),
    key({ metaKey: true }),
    key({ key: 'F10' }),
  ])('rejects unsupported keyboard events', event => {
    expect(isGlobalContextMenuKey(event)).toBe(false)
  })
})

describe('global context menu dispatch', () => {
  it('cancels the browser default synchronously before opening the app menu', () => {
    const order: string[] = []
    const event = {
      target: null,
      defaultPrevented: false,
      composedPath: () => [],
      preventDefault() {
        this.defaultPrevented = true
        order.push('preventDefault')
      },
    } as unknown as MouseEvent

    expect(dispatchGlobalContextMenu(event, () => order.push('open'))).toBe(true)
    expect(order).toEqual(['preventDefault', 'open'])
  })

  it('does not take an event already claimed by a component context menu', () => {
    const order: string[] = []
    const event = {
      target: null,
      defaultPrevented: true,
      composedPath: () => [],
      preventDefault: () => order.push('preventDefault'),
    } as unknown as MouseEvent

    expect(dispatchGlobalContextMenu(event, () => order.push('open'))).toBe(false)
    expect(order).toEqual([])
  })
})

function editingDetails(overrides: Partial<GlobalEditableTarget> = {}): GlobalContextMenuDetails {
  const element = {} as HTMLTextAreaElement
  return {
    anchor: { x: 0, y: 0, target: element },
    target: element,
    selectionText: '',
    link: null,
    image: null,
    editable: {
      element, contentEditable: false, readOnly: false, disabled: false,
      selectionStart: 0, selectionEnd: 0, selectionRange: null, selectionText: '',
      isCurrent: () => true,
      ...overrides,
    },
  }
}

describe('global editing menu', () => {
  const capabilities = { cutSupported: true, copySupported: true, pasteAllowed: true, platform: 'linux' as const }
  const translate = (key: string) => key

  it('keeps edit commands in place when clipboard or selection is unavailable', () => {
    const items = buildGlobalContextMenuItems(editingDetails(), { ...capabilities, pasteAllowed: false }, translate)
    expect(items.map(item => item.id)).toEqual(['undo', 'redo', 'cut', 'copy-editable', 'paste', 'select-all'])
    expect(items.filter(item => !item.disabled).map(item => item.id)).toEqual(['select-all'])
    const available = buildGlobalContextMenuItems(editingDetails({ selectionText: 'selected' }), { ...capabilities, undoEnabled: true }, translate)
    expect(available.map(item => item.id)).toEqual(items.map(item => item.id))
    expect(available.filter(item => !item.disabled).map(item => item.id)).toEqual(['undo', 'cut', 'copy-editable', 'paste', 'select-all'])
  })

  it('leaves application navigation out of editable menus', () => {
    const items = buildGlobalContextMenuItems(editingDetails(), capabilities, translate, [{ id: 'app-new-chat', label: 'New chat' }])
    expect(items.map(item => item.id)).toEqual(['undo', 'redo', 'cut', 'copy-editable', 'paste', 'select-all'])
  })

  it('leaves read-only selection copyable while preventing text mutations', () => {
    const items = buildGlobalContextMenuItems(editingDetails({ readOnly: true, selectionText: 'selected' }), { ...capabilities, undoEnabled: true, redoEnabled: true }, translate)
    expect(items.filter(item => !item.disabled).map(item => item.id)).toEqual(['copy-editable', 'select-all'])
    expect(buildGlobalContextMenuItems(editingDetails({ disabled: true, selectionText: 'selected' }), capabilities, translate).every(item => item.disabled)).toBe(true)
  })

  it('disables copying and cutting protected text', () => {
    const items = buildGlobalContextMenuItems(editingDetails({ copyProtected: true, selectionText: 'secret' }), capabilities, translate)
    expect(items.find(item => item.id === 'cut')?.disabled).toBe(true)
    expect(items.find(item => item.id === 'copy-editable')?.disabled).toBe(true)
    expect(items.find(item => item.id === 'paste')?.disabled).toBe(false)
  })

  it('uses the host platform editing shortcuts', () => {
    expect(globalEditShortcut('copy', 'linux')).toBe('Ctrl+C')
    expect(globalEditShortcut('copy', 'windows')).toBe('Ctrl+C')
    expect(globalEditShortcut('copy', 'mac')).toBe('⌘C')
    expect(globalEditShortcut('redo', 'linux')).toBe('Ctrl+Shift+Z')
    expect(globalEditShortcut('redo', 'windows')).toBe('Ctrl+Y')
    expect(globalEditShortcut('redo', 'mac')).toBe('⇧⌘Z')
    expect(globalEditShortcutKeys('copy', 'linux')).toEqual({ key: 'C', ctrl: true })
    expect(globalEditShortcutKeys('copy', 'mac')).toEqual({ key: 'C', meta: true })
    expect(globalEditShortcutKeys('redo', 'linux')).toEqual({ key: 'Z', ctrl: true, shift: true })
    expect(globalEditShortcutKeys('redo', 'windows')).toEqual({ key: 'Y', ctrl: true })
    expect(globalEditShortcutKeys('redo', 'mac')).toEqual({ key: 'Z', meta: true, shift: true })
    const copy = buildGlobalContextMenuItems(editingDetails({ selectionText: 'copy me' }), capabilities, translate).find(item => item.id === 'copy-editable')
    expect(copy?.shortcutKeys).toEqual({ key: 'C', ctrl: true })
  })
})

describe('contextual background actions', () => {
  const capabilities = { cutSupported: true, copySupported: true, pasteAllowed: true }
  const details = { ...editingDetails(), editable: null }
  const contextualItems = [{ id: 'app-search', label: 'Search conversations' }]

  it('shows actual surface actions on an otherwise empty background', () => {
    expect(buildGlobalContextMenuItems(details, capabilities, key => key, contextualItems)).toEqual(contextualItems)
  })

  it('preserves the selected-text action and separates surface commands', () => {
    const items = buildGlobalContextMenuItems({ ...details, selectionText: 'selected' }, capabilities, key => key, contextualItems)
    expect(items.map(item => item.id)).toEqual(['copy-selection', 'app-search'])
    expect(items[1].dividerBefore).toBe(true)
    expect(contextualItems[0]).not.toHaveProperty('dividerBefore')
  })
})
