import { afterEach, describe, expect, it, vi } from 'vitest'
import { canCompressComposerImage, compressComposerImage } from './compressComposerImage'

// Synthetic image headers only: the browser codecs are replaced below.
function png(chunk = 'IDAT', width = 900, height = 600) {
  const bytes = new Uint8Array(128)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  // A payload containing 'acTL' does not make a static image animated.
  view.setUint32(33, 4)
  bytes.set(new TextEncoder().encode('tEXtacTL'), 37)
  bytes.set(new TextEncoder().encode(chunk), 53)
  bytes.set(new TextEncoder().encode('IDAT'), 73)
  return new File([bytes], 'ui.dark.PNG', { type: 'image/png', lastModified: 12345 })
}

function mockCodecs() {
  const bitmap = { width: 900, height: 600, close: vi.fn() }
  const decode = vi.fn(async () => bitmap)
  const drawImage = vi.fn()
  const webp = new Blob(['RIFF....WEBPVP8 '], { type: 'image/webp' })
  const encode = vi.fn(async () => webp)
  vi.stubGlobal('createImageBitmap', decode)
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {}
    getContext() { return { drawImage } }
    convertToBlob = encode
  })
  return { bitmap, decode, drawImage, webp, encode }
}

const convert = (file: File) => compressComposerImage(file, new AbortController().signal)

describe('compressing image attachments before upload', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('sends a smaller WebP with the correct filename and draws the oriented bitmap at full size', async () => {
    const { bitmap, decode, drawImage, webp } = mockCodecs()
    const image = png()
    const result = await convert(image)
    expect(result).toMatchObject({ name: 'ui.dark.webp', type: 'image/webp', size: webp.size, lastModified: 12345 })
    expect(decode).toHaveBeenCalledWith(image, { imageOrientation: 'from-image' })
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0)
    expect(bitmap.close).toHaveBeenCalledOnce()
  })

  it('accepts a progressive JPEG with metadata and a bottom-up BMP without a MIME type', async () => {
    mockCodecs()
    const jpeg = new Uint8Array(80)
    jpeg.set([255, 216, 255, 225, 0, 6, 69, 120, 105, 102, 255, 194, 0, 17, 8, 2, 88, 3, 132])
    const bmp = new Uint8Array(80)
    bmp.set([66, 77])
    bmp.set([40, 0, 0, 0, 132, 3, 0, 0, 88, 2, 0, 0], 14)
    expect((await convert(new File([jpeg], 'paste', { type: 'image/jpeg' }))).name).toBe('paste.webp')
    expect((await convert(new File([bmp], 'copy.bmp'))).name).toBe('copy.webp')
  })

  it('leaves animated, unsupported, mislabelled and oversized files untouched before decode', async () => {
    const { decode } = mockCodecs()
    for (const type of ['image/gif', 'image/apng', 'image/webp', 'image/svg+xml', 'image/avif', 'application/pdf']) {
      expect(canCompressComposerImage(new File([png()], 'image.png', { type }))).toBe(false)
    }
    for (const file of [png('acTL'), png('IDAT', 8000, 8000), png('IDAT', 17000, 1),
      new File(['GIF89a', new Uint8Array(60)], 'wrong.png', { type: 'image/png' })]) {
      expect(await convert(file)).toBe(file)
    }
    expect(decode).not.toHaveBeenCalled()
  })

  it('returns the very same file on larger, missing, failed or non-WebP output', async () => {
    const { encode, bitmap } = mockCodecs()
    const file = png()
    encode.mockResolvedValueOnce(new Blob([file], { type: 'image/webp' }))
      .mockResolvedValueOnce(new Blob(['fallback'], { type: 'image/png' }))
      .mockResolvedValueOnce(new Blob([], { type: 'image/webp' }))
      .mockRejectedValueOnce(new Error('encoder unavailable'))
    for (let i = 0; i < 4; i++) expect(await convert(file)).toBe(file)
    expect(bitmap.close).toHaveBeenCalledTimes(4)
    vi.stubGlobal('createImageBitmap', undefined)
    expect(await convert(file)).toBe(file)
  })

  it('does not allocate concurrent bitmaps or decode cancelled queued files', async () => {
    const { decode, bitmap, webp, encode } = mockCodecs()
    let finish!: (blob: Blob) => void
    const started = new Promise<void>(resolve => {
      encode.mockImplementationOnce(() => new Promise(done => { finish = done; resolve() }))
    })
    const controller = new AbortController()
    const file = png()
    const first = compressComposerImage(file, controller.signal)
    const cancelled = compressComposerImage(file, controller.signal)
    const last = convert(file)
    await started
    expect(decode).toHaveBeenCalledOnce()
    controller.abort()
    finish(webp)
    expect(await first).toBe(file)
    expect(await cancelled).toBe(file)
    expect((await last).type).toBe('image/webp')
    expect(bitmap.close).toHaveBeenCalledTimes(2)
  })
})
