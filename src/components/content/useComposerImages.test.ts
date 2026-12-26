import { afterEach, describe, expect, it, vi } from 'vitest'
import { uploadFile, type FileUploadOptions } from '../../api/codexGateway'
import { canCompressComposerImage, compressComposerImage } from './compressComposerImage'
import { hasComposerDraftContent } from './threadComposerDraft'
import { useComposerImages } from './useComposerImages'

vi.mock('../../api/codexGateway', () => ({ uploadFile: vi.fn() }))
vi.mock('./compressComposerImage', () => ({ canCompressComposerImage: vi.fn(() => false), compressComposerImage: vi.fn() }))

function pendingCompression() {
  let resolve!: (file: File) => void
  const pending = new Promise<File>(finish => { resolve = finish })
  vi.mocked(canCompressComposerImage).mockReturnValueOnce(true)
  vi.mocked(compressComposerImage).mockReturnValueOnce(pending)
  return {
    async finish(file: File) {
      resolve(file)
      await pending
      await Promise.resolve()
    },
  }
}

function pendingUpload() {
  let resolve!: (path: string | null) => void
  const request = new Promise<string | null>(finish => { resolve = finish })
  let events!: FileUploadOptions
  vi.mocked(uploadFile).mockImplementationOnce((_, options) => {
    events = options!
    return request
  })
  return {
    get events() { return events },
    async finish(path: string | null) {
      resolve(path)
      await request
    },
  }
}

const photo = new File(['a'], 'photo.png', { type: 'image/png' })
const sketch = new File(['b'], 'sketch.png', { type: 'image/png' })
const webp = new File(['webp'], 'photo.webp', { type: 'image/webp' })
const sketchUrl = '/codex-local-image?path=%2Ftmp%2Fsketch.png'

describe('composer images', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(uploadFile).mockReset()
    vi.mocked(canCompressComposerImage).mockReset()
    vi.mocked(compressComposerImage).mockReset()
  })

  it('keeps an image with only a file ID sendable without a fake preview or upload', () => {
    const images = useComposerImages()
    const original = { imageUrls: [], imageFiles: [{ index: 0, fileId: 'opaque-image' }] }
    images.replaceImages(original)
    const [image] = images.selectedImages.value
    expect(image.status).toBe('ready')
    expect(image.name).not.toContain('opaque-image')
    expect(images.hasIncompleteImages.value).toBe(false)
    expect(images.previewImages.value).toEqual([])
    expect(images.imageDraft.value).toEqual(original)
    expect(uploadFile).not.toHaveBeenCalled()
    images.removeImage(image.id)
    expect(images.imageDraft.value).toEqual({ imageUrls: [] })
  })

  it('never promotes missing upload metadata from storage to a saved history attachment', () => {
    const images = useComposerImages()
    const restored = { imageUrls: [], incompleteImages: [{ index: 0, name: 'first.jpg', fileId: 'not-an-attachment' }] }
    images.replaceImages(restored)
    expect(images.hasIncompleteImages.value).toBe(true)
    expect(images.imageDraft.value).toEqual({ imageUrls: [], incompleteImages: [{ index: 0, name: 'first.jpg' }] })
  })

  it('retains file-only images in order through failed replacement, draft recovery and gallery edits', async () => {
    const images = useComposerImages()
    images.replaceImages({ imageUrls: [sketchUrl], imageFiles: [
      { index: 0, fileId: 'first' }, { index: 2, fileId: 'last' },
    ] })
    const first = pendingUpload()
    images.attachImage(photo, images.selectedImages.value[0].id)
    await first.finish(null)
    const draft = images.imageDraft.value
    expect(draft).toEqual({ imageUrls: [sketchUrl], imageFiles: [{ index: 2, fileId: 'last' }],
      incompleteImages: [{ index: 0, name: photo.name }] })
    images.replaceImages(draft)
    expect(images.imageDraft.value).toEqual(draft)
    expect(images.hasIncompleteImages.value).toBe(true)
    images.removeImage(images.selectedImages.value[0].id)
    const replacement = pendingUpload()
    images.replacePreviewImage(0, photo)
    await replacement.finish('/tmp/photo.png')
    const photoUrl = '/codex-local-image?path=%2Ftmp%2Fphoto.png'
    expect(images.imageDraft.value).toEqual({ imageUrls: [photoUrl], imageFiles: [{ index: 1, fileId: 'last' }] })
    const last = pendingUpload()
    images.attachImage(sketch, images.selectedImages.value[1].id)
    await last.finish('/tmp/sketch.png')
    expect(images.imageDraft.value).toEqual({ imageUrls: [photoUrl, sketchUrl] })
    expect(images.hasIncompleteImages.value).toBe(false)
    images.replaceImages({ imageUrls: [] })
  })

  it('blocks sending while compressing, then uploads and retries the same WebP in selection order', async () => {
    const images = useComposerImages()
    const compression = pendingCompression()
    const other = pendingUpload()
    images.attachImage(photo)
    const first = images.selectedImages.value[0]
    const preview = first.previewUrl
    expect(first.status).toBe('compressing')
    expect(images.hasIncompleteImages.value).toBe(true)
    expect(uploadFile).not.toHaveBeenCalled()
    images.attachImage(sketch)
    expect(vi.mocked(uploadFile).mock.calls[0][0]).toBe(sketch)
    await other.finish('/tmp/sketch.png')
    expect(images.imageDraft.value).toEqual({ imageUrls: [sketchUrl], incompleteImages: [{ index: 0, name: photo.name }] })

    const request = pendingUpload()
    await compression.finish(webp)
    expect(vi.mocked(uploadFile).mock.calls[1][0]).toBe(webp)
    expect(first).toMatchObject({ name: webp.name, status: 'uploading', previewUrl: preview })
    request.events.onProgress?.(125, 500)
    expect(first.percent).toBe(25)
    request.events.onUploaded?.()
    expect(first.status).toBe('processing')
    await request.finish(null)
    expect(first.status).toBe('failed')
    const retry = pendingUpload()
    const retrying = images.retryImage(first)
    expect(compressComposerImage).toHaveBeenCalledTimes(1)
    expect(vi.mocked(uploadFile).mock.calls[2][0]).toBe(webp)
    await retry.finish('/tmp/photo.webp')
    await retrying
    expect(images.hasIncompleteImages.value).toBe(false)
    expect(images.imageDraft.value.imageUrls).toEqual(['/codex-local-image?path=%2Ftmp%2Fphoto.webp', sketchUrl])
    images.replaceImages({ imageUrls: [] })
  })

  it.each(['remove', 'replace', 'switch'])('never uploads a late conversion after %s', async action => {
    const images = useComposerImages()
    const compression = pendingCompression()
    images.attachImage(photo)
    const image = images.selectedImages.value[0]
    const signal = vi.mocked(compressComposerImage).mock.calls[0][1]
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    if (action === 'remove') images.removeImage(image.id)
    else if (action === 'replace') {
      const replacement = pendingUpload()
      images.replacePreviewImage(0, sketch)
      await replacement.finish('/tmp/sketch.png')
    } else images.replaceImages({ imageUrls: [sketchUrl] })
    expect(signal.aborted).toBe(true)
    expect(revoke).toHaveBeenCalledWith(image.previewUrl)
    await compression.finish(webp)
    expect(vi.mocked(uploadFile).mock.calls.map(([file]) => file.name)).toEqual(action === 'replace' ? [sketch.name] : [])
    expect(images.imageDraft.value.imageUrls).toEqual(action === 'remove' ? [] : [sketchUrl])
    images.replaceImages({ imageUrls: [] })
  })

  it('falls back to the original file if the browser fails to encode WebP', async () => {
    vi.mocked(canCompressComposerImage).mockReturnValueOnce(true)
    vi.mocked(compressComposerImage).mockRejectedValueOnce(new Error('Encoder unavailable'))
    const images = useComposerImages()
    const request = pendingUpload()
    images.attachImage(photo)
    await vi.waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(1))
    expect(vi.mocked(uploadFile).mock.calls[0][0]).toBe(photo)
    await request.finish('/tmp/photo.png')
    expect(images.selectedImages.value[0].status).toBe('ready')
    images.replaceImages({ imageUrls: [] })
  })

  it('keeps selection order and a local preview when another image finishes before a retry', async () => {
    const images = useComposerImages()
    const first = pendingUpload()
    const second = pendingUpload()
    images.attachImage(photo)
    images.attachImage(sketch)
    const image = images.selectedImages.value[0]
    const preview = image.previewUrl
    expect(preview).toMatch(/^blob:/)
    first.events.onProgress?.(147, 305)
    expect(image.percent).toBe(48)
    first.events.onUploaded?.()
    await second.finish('/tmp/sketch.png')
    expect(image.status).toBe('processing')
    expect(images.hasIncompleteImages.value).toBe(true)
    await first.finish(null)
    expect(image.status).toBe('failed')
    expect(images.hasIncompleteImages.value).toBe(true)
    expect(images.imageDraft.value).toEqual({ imageUrls: [sketchUrl], incompleteImages: [{ index: 0, name: photo.name }] })

    const retry = pendingUpload()
    const retrying = images.retryImage(image)
    expect(image.percent).toBeNull()
    expect(image.previewUrl).toBe(preview)
    await retry.finish('/tmp/a b.png')
    await retrying
    expect(images.hasIncompleteImages.value).toBe(false)
    expect(images.imageDraft.value).toEqual({ imageUrls: ['/codex-local-image?path=%2Ftmp%2Fa%20b.png', sketchUrl] })
    images.replaceImages({ imageUrls: [] })
  })

  it('replaces a restored image in place and ignores late results from a superseded upload', async () => {
    const images = useComposerImages()
    const original = { imageUrls: [sketchUrl, '/tmp/old.png', 'https://example.com/last.png'] }
    images.replaceImages(original)
    const middleId = images.selectedImages.value[1].id
    const first = pendingUpload()
    images.attachImage(photo, middleId)
    const replacement = images.selectedImages.value[1]
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const second = pendingUpload()
    images.attachImage(sketch, replacement.id)
    expect(first.events.signal?.aborted).toBe(true)
    expect(revoke).toHaveBeenCalledWith(replacement.previewUrl)
    expect(images.hasIncompleteImages.value).toBe(true)
    await second.finish('/tmp/new.png')
    await first.finish('/tmp/obsolete.png')
    images.attachImage(photo, middleId)
    expect(images.imageDraft.value.imageUrls).toEqual([sketchUrl, '/codex-local-image?path=%2Ftmp%2Fnew.png', original.imageUrls[2]])
    expect(original.imageUrls[1]).toBe('/tmp/old.png')
    expect(images.hasIncompleteImages.value).toBe(false)
    images.replaceImages({ imageUrls: [] })
  })

  it('restores a missing middle slot without reordering later uploaded images', async () => {
    const images = useComposerImages()
    const first = pendingUpload()
    const middle = pendingUpload()
    const last = pendingUpload()
    images.attachImage(photo)
    images.attachImage(new File(['middle'], 'middle.png', { type: 'image/png' }))
    images.attachImage(sketch)
    await first.finish('/tmp/first.png')
    await middle.finish(null)
    await last.finish('/tmp/last.png')
    const draft = JSON.parse(JSON.stringify(images.imageDraft.value))
    images.replaceImages(draft)
    expect(images.selectedImages.value.map(image => [image.name, image.status])).toEqual([
      ['first.png', 'ready'], ['middle.png', 'missing'], ['last.png', 'ready'],
    ])
    expect(images.imageDraft.value).toEqual({
      imageUrls: ['/codex-local-image?path=%2Ftmp%2Ffirst.png', '/codex-local-image?path=%2Ftmp%2Flast.png'],
      incompleteImages: [{ index: 1, name: 'middle.png' }],
    })
    images.replaceImages({ imageUrls: [] })
  })

  it('aborts on removal and draft replacement, revokes previews, and ignores late responses', async () => {
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const images = useComposerImages()
    const removed = pendingUpload()
    const replaced = pendingUpload()
    images.attachImage(photo)
    images.attachImage(sketch)
    const [first, second] = images.selectedImages.value
    images.removeImage(first.id)
    expect(removed.events.signal?.aborted).toBe(true)
    expect(replaced.events.signal?.aborted).toBe(false)
    images.replaceImages({ imageUrls: [sketchUrl] })
    expect(replaced.events.signal?.aborted).toBe(true)
    await removed.finish('/tmp/late.png')
    await replaced.finish('/tmp/old.png')
    expect(images.imageDraft.value).toEqual({ imageUrls: [sketchUrl] })
    images.replaceImages({ imageUrls: [] })
    expect(revoke.mock.calls).toEqual([[first.previewUrl], [second.previewUrl]])
  })

  it('keeps interrupted image-only drafts blocked after storage restoration until reselected or removed', async () => {
    const images = useComposerImages()
    const failed = pendingUpload()
    images.attachImage(photo)
    await failed.finish(null)
    const draft = { text: '', skills: [], fileAttachments: [], ...images.imageDraft.value }
    expect(hasComposerDraftContent(draft)).toBe(true)
    expect(JSON.stringify(draft)).not.toContain('blob:')
    images.replaceImages(JSON.parse(JSON.stringify(draft)))
    const missing = images.selectedImages.value[0]
    expect(missing.status).toBe('missing')
    expect(images.hasIncompleteImages.value).toBe(true)
    const replacement = pendingUpload()
    images.attachImage(sketch, missing.id)
    await replacement.finish('/tmp/sketch.png')
    expect(images.imageDraft.value).toEqual({ imageUrls: [sketchUrl] })
    expect(images.hasIncompleteImages.value).toBe(false)
    images.replaceImages({ imageUrls: [] })
  })
})
