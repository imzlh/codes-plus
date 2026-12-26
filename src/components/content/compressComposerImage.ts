// Keep a single decoded source and canvas alive at a time, including when the
// composer and a history editor both have uploads in flight.
let conversionQueue = Promise.resolve()
const MAX_PIXELS = 16 * 1024 * 1024
const MAX_WEBP_SIDE = 16_383
const HEADER_BYTES = 256 * 1024

export function canCompressComposerImage(file: File): boolean {
  if (!file.size || typeof createImageBitmap !== 'function'
    || (typeof OffscreenCanvas === 'undefined' && typeof document === 'undefined')) return false
  if (!file.type || file.type === 'application/octet-stream') return /\.(png|jpe?g|bmp)$/i.test(file.name)
  return /^image\/(png|x-png|jpe?g|bmp|x-ms-bmp)$/i.test(file.type)
}

function fits(width: number, height: number): boolean {
  return width > 0 && height > 0 && width <= MAX_WEBP_SIDE && height <= MAX_WEBP_SIDE
    && width * height <= MAX_PIXELS
}

// Check dimensions before allocating the bitmap. Unknown or unusually long
// headers keep the original, as do animations (a canvas only draws one frame).
function isStaticRaster(header: DataView): boolean {
  if (header.byteLength < 24) return false
  if (header.getUint32(0) === 0x89504e47 && header.getUint32(4) === 0x0d0a1a0a) {
    if (header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 // IHDR
      || !fits(header.getUint32(16), header.getUint32(20))) return false
    // APNG's acTL must precede IDAT. Walk chunk boundaries, not payload bytes.
    for (let offset = 33; offset + 8 <= header.byteLength; offset += 12 + header.getUint32(offset)) {
      const type = header.getUint32(offset + 4)
      if (type === 0x6163544c) return false // acTL
      if (type === 0x49444154) return true // IDAT
    }
  } else if (header.getUint16(0) === 0xffd8) {
    // JPEG stores dimensions in the start-of-frame segment, after any EXIF.
    let offset = 2
    while (offset + 9 <= header.byteLength && header.getUint8(offset) === 0xff) {
      const marker = header.getUint8(offset + 1)
      if (marker === 0xff) { offset++; continue }
      if (marker === 0xda || marker === 0xd9) return false
      const length = header.getUint16(offset + 2)
      if (length < 2) return false
      if (marker >= 0xc0 && marker <= 0xc3) {
        return length >= 7 && fits(header.getUint16(offset + 7), header.getUint16(offset + 5))
      }
      offset += 2 + length
    }
  } else if (header.byteLength >= 26 && header.getUint16(0) === 0x424d && header.getUint32(14, true) >= 40) {
    return fits(header.getInt32(18, true), Math.abs(header.getInt32(22, true)))
  }
  return false
}

async function convert(file: File, signal: AbortSignal): Promise<File> {
  if (signal.aborted) return file
  const header = new DataView(await file.slice(0, HEADER_BYTES).arrayBuffer())
  if (signal.aborted || !isStaticRaster(header)) return file
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  let canvas: OffscreenCanvas | HTMLCanvasElement | undefined
  try {
    const { width, height } = bitmap
    if (signal.aborted || !fits(width, height)) return file
    if (typeof OffscreenCanvas !== 'undefined') {
      canvas = new OffscreenCanvas(width, height)
    } else {
      canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
    }
    const context = canvas.getContext('2d')
    if (!context) return file
    context.drawImage(bitmap, 0, 0)
    const quality = header.getUint16(0) === 0xffd8 ? 0.85 : 0.93
    const type = 'image/webp'
    const blob = await encodeWebP(canvas, quality)
    // Unsupported encoders silently return PNG in some browsers.
    if (signal.aborted || !blob || blob.type !== type || !blob.size || blob.size >= file.size) return file
    const stem = file.name.replace(/\.[^.]*$/, '') || 'image'
    return new File([blob], stem + '.webp', { type, lastModified: file.lastModified })
  } finally {
    bitmap.close()
    if (canvas) canvas.width = canvas.height = 0
  }
}

function encodeWebP(canvas: OffscreenCanvas | HTMLCanvasElement, quality: number): Promise<Blob | null> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type: 'image/webp', quality })
  return new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality))
}

export function compressComposerImage(file: File, signal: AbortSignal): Promise<File> {
  if (signal.aborted || !canCompressComposerImage(file)) return Promise.resolve(file)
  const result = conversionQueue.then(() => convert(file, signal)).catch(() => file)
  conversionQueue = result.then(() => {})
  return result
}
