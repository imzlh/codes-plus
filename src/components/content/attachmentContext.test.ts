import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachmentContextAnchor, hasTextSelectionWithin } from './attachmentContext'

class TestMouseEvent {
  defaultPrevented = false
  constructor(public clientX = 0, public clientY = 0) {}
}

class TestKeyboardEvent {
  defaultPrevented = false
  key = 'ContextMenu'
  keyCode = 0
  repeat = false
  isComposing = false
  ctrlKey = false
  metaKey = false
  altKey = false
  shiftKey = false
}

class TestElement {
  getBoundingClientRect() { return { left: 20, bottom: 40 } }
  closest() { return this }
}

function installDom() {
  vi.stubGlobal('MouseEvent', TestMouseEvent)
  vi.stubGlobal('KeyboardEvent', TestKeyboardEvent)
  vi.stubGlobal('HTMLElement', TestElement)
}

afterEach(() => vi.unstubAllGlobals())

describe('attachment context selection ownership', () => {
  it('only yields mouse context actions when the pointer intersects selected text', () => {
    installDom()
    const range = {
      intersectsNode: () => true,
      getClientRects: () => [{ left: 10, right: 70, top: 10, bottom: 30 }],
    }
    vi.stubGlobal('window', { getSelection: () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => range }) })
    const target = {} as Node
    expect(hasTextSelectionWithin(target, new TestMouseEvent(25, 20) as MouseEvent)).toBe(true)
    expect(hasTextSelectionWithin(target, new TestMouseEvent(150, 150) as MouseEvent)).toBe(false)
    expect(hasTextSelectionWithin(target, new TestKeyboardEvent() as KeyboardEvent)).toBe(true)
  })

  it('does not claim unrelated, collapsed, or detached selection ranges', () => {
    installDom()
    const target = {} as Node
    vi.stubGlobal('window', { getSelection: () => ({ isCollapsed: true, rangeCount: 0 }) })
    expect(hasTextSelectionWithin(target)).toBe(false)
    vi.stubGlobal('window', { getSelection: () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => ({ intersectsNode: () => false }) }) })
    expect(hasTextSelectionWithin(target)).toBe(false)
    vi.stubGlobal('window', { getSelection: () => ({ isCollapsed: false, rangeCount: 1, getRangeAt: () => { throw new Error('detached') } }) })
    expect(hasTextSelectionWithin(target)).toBe(false)
  })
})

describe('attachment context event ownership', () => {
  it('ignores events already claimed by the global menu', () => {
    installDom()
    const event = Object.assign(new TestMouseEvent(5, 7), { defaultPrevented: true, currentTarget: new TestElement() })
    expect(attachmentContextAnchor(event as unknown as MouseEvent)).toBeNull()
  })

  it('anchors accepted pointer and keyboard triggers to the attachment control', () => {
    installDom()
    const target = new TestElement()
    const pointer = Object.assign(new TestMouseEvent(5, 7), { currentTarget: target })
    expect(attachmentContextAnchor(pointer as unknown as MouseEvent)).toEqual({ target, x: 5, y: 7 })
    const keyboard = Object.assign(new TestKeyboardEvent(), { target })
    expect(attachmentContextAnchor(keyboard as unknown as KeyboardEvent)).toEqual({ target, x: 20, y: 40 })
  })

  it.each([
    { repeat: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true },
    { isComposing: true }, { keyCode: 229 }, { key: 'F10', shiftKey: false }, { key: 'ArrowLeft' },
  ])('rejects repeated, modified, composing or unrelated keyboard events: %j', override => {
    installDom()
    const event = Object.assign(new TestKeyboardEvent(), override, { target: new TestElement() })
    expect(attachmentContextAnchor(event as unknown as KeyboardEvent)).toBeNull()
  })
})
