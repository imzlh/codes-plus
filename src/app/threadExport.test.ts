import { describe, expect, it, vi } from 'vitest'
import type { UiMessage } from '../types/codex'
import { buildThreadMarkdown, resolveExportImages } from './threadExport'

describe('exported user attachments', () => {
  const thread = { id: 'thread', title: 'Export' }
  const messages: UiMessage[] = [
    { id: 'user', turnId: 'first', role: 'user', text: 'Hello', images: [
      '/image.png', { index: 3, sourceKey: 'private-key' }, { index: 5, fileId: 'private-file' },
    ] },
    { id: 'user', turnId: 'second', role: 'user', text: '', images: [{ index: 3 }, { index: 4 }] },
  ]

  it('reads only deferred images and keeps readable placeholders without serializing private metadata', async () => {
    const readImage = vi.fn().mockResolvedValueOnce('/first')
      .mockRejectedValueOnce(new Error('unavailable: private-key')).mockResolvedValueOnce('/last')
    const output = await resolveExportImages(messages, { user: readImage, generated: vi.fn() }, new AbortController().signal)
    expect(readImage.mock.calls).toEqual([
      ['first', 'user', { index: 3, sourceKey: 'private-key' }],
      ['second', 'user', { index: 3 }], ['second', 'user', { index: 4 }],
    ])
    const markdown = buildThreadMarkdown(thread, output!)
    expect(markdown).toContain('Images:\n- /image.png\n- /first\n- [Image unavailable]')
    expect(markdown).toContain('Images:\n- [Image unavailable]\n- /last')
    expect(markdown).not.toMatch(/private-|object Object|fileId|sourceKey/)
    expect(messages[0].images?.[1]).toEqual({ index: 3, sourceKey: 'private-key' })
  })

  it('retains native generated images on demand and marks an inaccessible result', async () => {
    const native: UiMessage = { id: 'result', role: 'system', turnId: 'turn', text: 'Image generation', generatedImageRef: true }
    const generated = vi.fn().mockResolvedValueOnce('/generated.png').mockRejectedValueOnce(new Error('private-error'))
    const output = await resolveExportImages([native, { ...native, id: 'missing' }], { user: vi.fn(), generated }, new AbortController().signal)
    expect(generated.mock.calls).toEqual([['turn', 'result'], ['turn', 'missing']])
    const markdown = buildThreadMarkdown(thread, output!)
    expect(markdown).toContain('Images:\n- /generated.png')
    expect(markdown).toContain('Images:\n- [Image unavailable]')
    expect(markdown).not.toContain('private-error')
  })

  it('stops reading the previous conversation after cancellation', async () => {
    const controller = new AbortController()
    const readImage = vi.fn(async () => {
      controller.abort()
      throw controller.signal.reason
    })
    await expect(resolveExportImages(messages, { user: readImage, generated: vi.fn() }, controller.signal)).resolves.toBeNull()
    expect(readImage).toHaveBeenCalledOnce()
  })
})
