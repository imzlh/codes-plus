import { describe, expect, it, vi } from 'vitest'
import type { FileUploadOptions } from '../../api/codexGateway'
import { useComposerFileUploads, type ComposerFileUpload } from './useComposerFileUploads'

type PendingUpload = {
  file: File
  options: FileUploadOptions
  resolve: (path: string | null) => void
}

function uploadHarness() {
  const pending: PendingUpload[] = []
  const upload = vi.fn((file: File, options: FileUploadOptions = {}) => new Promise<string | null>((resolve) => {
    pending.push({ file, options, resolve })
  }))
  return { upload, pending }
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

function setRelativePath(file: File, path: string): File {
  Object.defineProperty(file, 'webkitRelativePath', { configurable: true, value: path })
  return file
}

describe('composer file uploads', () => {
  it('keeps mixed uploads per file and retries only the failed source', async () => {
    const { upload, pending } = uploadHarness()
    const uploads = useComposerFileUploads(upload)
    const pdf = new File(['pdf'], 'report.pdf', { type: 'application/pdf' })
    const zip = new File(['zip'], 'archive.zip', { type: 'application/zip' })

    uploads.addFiles([{ file: pdf }, { file: zip }])
    expect(upload).toHaveBeenCalledTimes(2)
    expect(uploads.items.value.map(item => item.status)).toEqual(['uploading', 'uploading'])

    pending[0].options.onProgress?.(50, 100)
    pending[1].options.onProgress?.(10, null)
    expect(uploads.items.value.map(item => item.percent)).toEqual([50, null])

    pending[0].options.onUploaded?.()
    expect(uploads.items.value[0].status).toBe('processing')
    pending[0].resolve('/tmp/report.pdf')
    pending[1].resolve(null)
    await flush()

    expect(uploads.items.value.map(item => item.status)).toEqual(['ready', 'failed'])
    expect(uploads.attachments.value).toEqual([{ label: 'report.pdf', path: '/tmp/report.pdf', fsPath: '/tmp/report.pdf' }])
    expect(uploads.failedCount.value).toBe(1)
    expect(uploads.hasIncomplete.value).toBe(true)

    const failed = uploads.items.value[1]
    const retry = uploads.retry(failed.id)
    expect(upload).toHaveBeenCalledTimes(3)
    expect(upload.mock.calls[2][0]).toBe(zip)
    pending[2].resolve('/tmp/archive.zip')
    await retry

    expect(uploads.items.value.map(item => item.status)).toEqual(['ready', 'ready'])
    expect(uploads.attachments.value).toEqual([
      { label: 'report.pdf', path: '/tmp/report.pdf', fsPath: '/tmp/report.pdf' },
      { label: 'archive.zip', path: '/tmp/archive.zip', fsPath: '/tmp/archive.zip' },
    ])
  })

  it('aborts and removes a single in-flight upload without accepting late results', async () => {
    const { upload, pending } = uploadHarness()
    const uploads = useComposerFileUploads(upload)
    const file = new File(['data'], 'remove-me.pdf', { type: 'application/pdf' })

    const [item] = uploads.addFiles([{ file }])
    const signal = pending[0].options.signal
    uploads.remove(item.id)

    expect(signal?.aborted).toBe(true)
    expect(uploads.items.value).toEqual([])
    expect(uploads.pendingCount.value).toBe(0)
    pending[0].resolve('/tmp/late.pdf')
    await flush()
    expect(uploads.attachments.value).toEqual([])
  })

  it('retains failed folder members independently and preserves their relative labels', async () => {
    const { upload, pending } = uploadHarness()
    const uploads = useComposerFileUploads(upload)
    const first = setRelativePath(new File(['a'], 'a.txt'), 'docs/a.txt')
    const second = setRelativePath(new File(['b'], 'b.txt'), 'docs/b.txt')

    const group = uploads.addFolder([first, second])
    expect(group?.name).toBe('docs')
    pending[0].resolve('/tmp/docs-a.txt')
    pending[1].resolve(null)
    await flush()

    const rows = uploads.groupItems(group!)
    expect(rows).toHaveLength(2)
    expect(rows.map(item => [item.label, item.status])).toEqual([
      ['docs/a.txt', 'ready'],
      ['docs/b.txt', 'failed'],
    ])
    expect(uploads.attachments.value).toEqual([{
      label: 'docs/a.txt', path: '/tmp/docs-a.txt', fsPath: '/tmp/docs-a.txt',
    }])

    const failed = rows.find((item): item is ComposerFileUpload => item.status === 'failed')!
    const retry = uploads.retry(failed.id)
    expect(upload.mock.calls[2][0]).toBe(second)
    pending[2].resolve('/tmp/docs-b.txt')
    await retry
    expect(uploads.attachments.value).toHaveLength(2)
    expect(uploads.failedCount.value).toBe(0)
  })
})
