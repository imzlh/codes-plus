import { describe, expect, it } from 'vitest'
import { isGlobalContextMenuKey } from './globalContextMenu'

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
