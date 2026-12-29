import { describe, expect, it } from 'vitest'
import { dispatchGlobalContextMenu, isGlobalContextMenuKey } from './globalContextMenu'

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
