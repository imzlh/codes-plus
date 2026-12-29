import { describe, expect, it, vi } from 'vitest'
import {
  getEditableContextPasteHandler,
  readContextClipboardPayload,
  registerEditableContextPasteHandler,
  runContextClipboardPaste,
} from './editableContextPaste'

function clipboardItem(contents: Record<string, Blob>): ClipboardItem {
  return { types: Object.keys(contents), getType: async (type: string) => contents[type] } as ClipboardItem
}

describe('composer-owned context paste', () => {
  it('does not let obsolete cleanup remove a newer editor handler', () => {
    const editor = {} as HTMLTextAreaElement
    const first = vi.fn(async () => true)
    const second = vi.fn(async () => true)
    const disposeFirst = registerEditableContextPasteHandler(editor, first)
    const disposeSecond = registerEditableContextPasteHandler(editor, second)
    disposeFirst()
    expect(getEditableContextPasteHandler(editor)).toBe(second)
    disposeSecond()
    expect(getEditableContextPasteHandler(editor)).toBeUndefined()
  })

  it('reads text and one encoding per image without reading unrelated HTML', async () => {
    const item = clipboardItem({
      'text/html': new Blob(['<b>plain text</b>'], { type: 'text/html' }),
      'text/plain': new Blob(['plain text'], { type: 'text/plain' }),
      'image/png': new Blob(['png'], { type: 'image/png' }),
      'image/webp': new Blob(['webp'], { type: 'image/webp' }),
    })
    const getType = vi.spyOn(item, 'getType')
    const payload = await readContextClipboardPayload({ read: async () => [item] })
    expect(payload.text).toBe('plain text')
    expect(payload.images).toHaveLength(1)
    expect(payload.images[0].type).toBe('image/png')
    expect(await payload.images[0].text()).toBe('png')
    expect(getType.mock.calls.map(([type]) => type)).toEqual(['text/plain', 'image/png'])
  })

  it('retains separate images from separate clipboard items', async () => {
    const payload = await readContextClipboardPayload({ read: async () => [
      clipboardItem({ 'image/png': new Blob(['first'], { type: 'image/png' }) }),
      clipboardItem({ 'image/png': new Blob(['second'], { type: 'image/png' }) }),
    ] })
    expect(payload.images).toHaveLength(2)
    expect(payload.images[0].name).not.toBe(payload.images[1].name)
    expect(await Promise.all(payload.images.map(image => image.text()))).toEqual(['first', 'second'])
  })

  it('supports text-only browsers and unsupported rich APIs', async () => {
    const readText = vi.fn(async () => 'text fallback')
    expect(await readContextClipboardPayload({ readText })).toEqual({ text: 'text fallback', images: [] })
    expect(await readContextClipboardPayload({
      read: async () => { throw new DOMException('not supported', 'NotSupportedError') },
      readText,
    })).toEqual({ text: 'text fallback', images: [] })
    expect(readText).toHaveBeenCalledTimes(2)
  })

  it('keeps permission denials visible instead of silently losing clipboard images', async () => {
    const readText = vi.fn(async () => 'text fallback')
    const denied = new DOMException('denied', 'NotAllowedError')
    await expect(readContextClipboardPayload({ read: async () => { throw denied }, readText })).rejects.toBe(denied)
    expect(readText).not.toHaveBeenCalled()
  })

  it('does not partially apply text when an image representation cannot be read', async () => {
    const apply = vi.fn(() => true)
    const item = clipboardItem({ 'text/plain': new Blob(['text']), 'image/png': new Blob(['png']) })
    const originalGetType = item.getType
    item.getType = async type => {
      if (type === 'image/png') throw new DOMException('denied image', 'NotAllowedError')
      return originalGetType(type)
    }
    const request = { isCurrent: () => true, insertText: () => true }
    expect(await runContextClipboardPaste(request, { read: async () => [item] }, apply)).toBe(false)
    expect(apply).not.toHaveBeenCalled()
  })

  it('rejects a delayed clipboard result after the draft or selection changes', async () => {
    let current = true
    let finish!: (value: string) => void
    const readText = vi.fn(() => new Promise<string>(resolve => { finish = resolve }))
    const apply = vi.fn(() => true)
    const paste = runContextClipboardPaste({ isCurrent: () => current, insertText: () => true }, { readText }, apply)
    current = false
    finish('late clipboard result')
    expect(await paste).toBe(false)
    expect(apply).not.toHaveBeenCalled()
  })

  it('does not request clipboard permission for an already stale editor', async () => {
    const readText = vi.fn(async () => 'text')
    const apply = vi.fn(() => true)
    expect(await runContextClipboardPaste({ isCurrent: () => false, insertText: () => true }, { readText }, apply)).toBe(false)
    expect(readText).not.toHaveBeenCalled()
    expect(apply).not.toHaveBeenCalled()
  })

  it('returns failure for unsupported nonempty clipboard contents and empty success for an empty clipboard', async () => {
    await expect(readContextClipboardPayload({ read: async () => [clipboardItem({ 'application/pdf': new Blob(['pdf']) })] })).rejects.toThrow('no supported')
    expect(await readContextClipboardPayload({ read: async () => [] })).toEqual({ text: '', images: [] })
  })
})
