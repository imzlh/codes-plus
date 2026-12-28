import { afterEach, describe, expect, it, vi } from 'vitest'
import { attachmentFileUrl, loadAttachmentFile } from './attachmentFile'

afterEach(() => vi.unstubAllGlobals())

describe('attachment file preview', () => {
  it('resolves local names without treating fragments, queries or nonlocal schemes as links', () => {
    const name = '计划 #L2? 100%.md'
    const url = '/codex-local-browse/work/' + encodeURIComponent(name)
    expect(attachmentFileUrl('../' + name, '/work/src')).toBe(url)
    expect(attachmentFileUrl('file:///work/' + encodeURIComponent(name), '')).toBe(url)
    expect(attachmentFileUrl('https://example.org/report.pdf', '/work')).toBe('')
    expect(attachmentFileUrl('data:text/html,<div>', '/work')).toBe('')
    expect(attachmentFileUrl('//example.org/report.pdf', '/work')).toBe('')
    expect(attachmentFileUrl('report.txt', '')).toBe('')
  })

  it('keeps the Windows drive or share when resolving extended and relative paths', () => {
    const share = '\\\\server\\share'
    const file = '报告 #1.pdf'
    const sharedUrl = '/codex-local-file?path=' + encodeURIComponent(share + '\\' + file)
    expect(attachmentFileUrl(share + '\\' + file, '')).toBe(sharedUrl)
    expect(attachmentFileUrl('\\\\?\\UNC\\server\\share\\' + file, '')).toBe(sharedUrl)
    expect(attachmentFileUrl('..\\..\\' + file, share + '\\sub')).toBe(sharedUrl)
    const driveUrl = '/codex-local-file?path=' + encodeURIComponent('C:/work/' + file)
    expect(attachmentFileUrl('\\\\?\\C:\\work\\' + file, '')).toBe(driveUrl)
    expect(attachmentFileUrl('..\\' + file, '\\\\?\\C:\\work\\sub')).toBe(driveUrl)
    expect(attachmentFileUrl('file:///C:/work/' + encodeURIComponent(file), share)).toBe(driveUrl)
  })

  it('caps reads when a server ignores Range and drops partial UTF-8 characters at the boundary', async () => {
    const prefix = 'a'.repeat(65535)
    const cancel = vi.fn()
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(prefix + '中'))
      },
      cancel,
    })
    const fetchFile = vi.fn().mockResolvedValue(new Response(body))
    vi.stubGlobal('fetch', fetchFile)
    const { signal } = new AbortController()
    const preview = await loadAttachmentFile('/codex-local-browse/work/notes.txt', signal)

    expect(fetchFile).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      headers: { Range: 'bytes=0-65536' }, signal,
    }))
    expect(preview).toEqual({ kind: 'text', content: prefix, truncated: true })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('distinguishes empty files, unsupported binary data and missing files', async () => {
    const fetchFile = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */0' } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 0, 3])))
      .mockResolvedValueOnce(new Response(new Uint8Array([255, 254, 253])))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
    vi.stubGlobal('fetch', fetchFile)
    const load = () => loadAttachmentFile('/codex-local-browse/work/notes', new AbortController().signal)
    await expect(load()).resolves.toEqual({ kind: 'text', content: '', truncated: false })
    await expect(load()).resolves.toEqual({ kind: 'unsupported' })
    await expect(load()).resolves.toEqual({ kind: 'unsupported' })
    await expect(load()).rejects.toThrow()
  })

  it('only embeds a PDF when the viewer and server both support it', async () => {
    const fetchFile = vi.fn()
      .mockResolvedValueOnce(new Response(null, { headers: { 'Content-Type': 'text/html' } }))
      .mockResolvedValue(new Response(null, { headers: { 'Content-Type': 'application/pdf' } }))
    vi.stubGlobal('fetch', fetchFile)
    vi.stubGlobal('navigator', { pdfViewerEnabled: true })
    const load = () => loadAttachmentFile('/codex-local-browse/work/book.pdf', new AbortController().signal)
    await expect(load()).resolves.toEqual({ kind: 'unsupported' })
    await expect(load()).resolves.toEqual({ kind: 'pdf' })
    vi.stubGlobal('navigator', { pdfViewerEnabled: false })
    await expect(load()).resolves.toEqual({ kind: 'unsupported' })
    expect(fetchFile).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: 'HEAD' }))
  })
})
