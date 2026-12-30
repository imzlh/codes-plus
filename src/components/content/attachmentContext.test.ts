import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachmentContextAnchor, clipboardImageBlob, copyImage, hasTextSelectionWithin } from './attachmentContext'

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

describe('attachment image clipboard preparation', () => {
  it('starts the clipboard write before the image fetch resolves', async () => {
    let respond!: (response: Response) => void
    const fetch = vi.fn(() => new Promise<Response>(resolve => { respond = resolve }))
    const write = vi.fn(async (items: Array<{ data: Record<string, Promise<Blob>> }>) => {
      expect(await items[0]!.data['image/png']).toEqual(png)
    })
    const png = new Blob(['png'], { type: 'image/png' })
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('navigator', { clipboard: { write } })
    vi.stubGlobal('ClipboardItem', class { constructor(public data: Record<string, Promise<Blob>>) {} })
    const controller = new AbortController()
    const copied = copyImage('/image.png', controller.signal)
    expect(write).toHaveBeenCalledOnce()
    expect(fetch).toHaveBeenCalledWith('/image.png', { credentials: 'same-origin', signal: expect.any(AbortSignal) })
    respond(new Response(png))
    expect(await copied).toBe(true)
  })

  it('observes late preparation failures when clipboard construction or writing fails first', async () => {
    for (const constructorFails of [true, false]) {
      let reject!: (error: Error) => void
      const fetch = vi.fn(() => new Promise<never>((_, fail) => { reject = fail }))
      vi.stubGlobal('fetch', fetch)
      vi.stubGlobal('navigator', { clipboard: { write: vi.fn().mockRejectedValue(new Error('denied')) } })
      vi.stubGlobal('ClipboardItem', class { constructor() { if (constructorFails) throw new Error('unsupported') } })
      expect(await copyImage('/image.png')).toBe(false)
      reject(new Error('late image failure'))
      await Promise.resolve()
      await Promise.resolve()
    }
  })

  it('aborts preparation after direct clipboard denial and forwards source cancellation', async () => {
    let preparation!: AbortSignal
    vi.stubGlobal('fetch', vi.fn((_source, options) => {
      preparation = options.signal
      return new Promise((_, reject) => preparation.addEventListener('abort', () => reject(new DOMException('canceled', 'AbortError'))))
    }))
    vi.stubGlobal('ClipboardItem', class {})
    vi.stubGlobal('navigator', { clipboard: { write: vi.fn().mockRejectedValue(new Error('denied')) } })
    expect(await copyImage('/image.png')).toBe(false)
    expect(preparation.aborted).toBe(true)

    let finish!: () => void
    vi.stubGlobal('navigator', { clipboard: { write: vi.fn(() => new Promise<void>(resolve => { finish = resolve })) } })
    const external = new AbortController()
    const copied = copyImage('/image.png', external.signal)
    external.abort()
    expect(preparation.aborted).toBe(true)
    finish()
    expect(await copied).toBe(false)
  })

  it('skips preparation when unavailable or canceled and honors cancellation after download', async () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    vi.stubGlobal('navigator', {})
    expect(await copyImage('/image.png')).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
    const controller = new AbortController()
    controller.abort()
    vi.stubGlobal('navigator', { clipboard: { write: vi.fn() } })
    vi.stubGlobal('ClipboardItem', class {})
    expect(await copyImage('/image.png', controller.signal)).toBe(false)
    expect(fetch).not.toHaveBeenCalled()

    let finish!: (blob: Blob) => void
    const pending = new Promise<Blob>(resolve => { finish = resolve })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, blob: () => pending }))
    const active = new AbortController()
    const prepared = clipboardImageBlob('/image.png', active.signal)
    active.abort()
    finish(new Blob(['png'], { type: 'image/png' }))
    await expect(prepared).rejects.toMatchObject({ name: 'AbortError' })
  })
})
