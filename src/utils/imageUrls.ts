import { isAbsoluteLikePath } from '../pathUtils.js'

export function normalizeFileUrlToPath(pathValue: string): string {
  if (!pathValue.startsWith('file://')) return pathValue
  let stripped = pathValue.replace(/^file:\/\//u, '')
  try {
    stripped = decodeURIComponent(stripped)
  } catch {
    return stripped
  }
  if (/^\/[A-Za-z]:\//u.test(stripped)) {
    stripped = stripped.slice(1)
  }
  return stripped
}

export function toRenderableImageUrl(value: string): string {
  const normalized = value.trim()
  if (normalized.startsWith('/codex-local-image?')) return normalized
  if (normalized.startsWith('file://') || isAbsoluteLikePath(normalized)) {
    return `/codex-local-image?path=${encodeURIComponent(normalized)}`
  }
  return normalized
}

/** Normalize an inline generation result without decoding the whole image. */
export function inlineGeneratedImageUrl(value: string): string | null {
  const header = /^data:image\/[\w.+-]+;base64,/iu.exec(value)?.[0] ?? ''
  // Newlines wrap long Base64 strings, but spaces can turn ordinary error
  // sentences into apparently valid payloads if removed.
  const payload = value.slice(header.length).replace(/[\r\n]/gu, '')
  if (payload.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(payload)) return null
  if (payload.endsWith('=') && payload.length % 4 !== 0) return null
  if (header) return header + payload
  let mime: string
  if (payload.startsWith('/9j/')) mime = 'jpeg'
  else if (payload.startsWith('R0lGOD')) mime = 'gif'
  else if (payload.startsWith('UklGR')) mime = 'webp'
  else if (payload.startsWith('Qk')) mime = 'bmp'
  else if (/^AAAA[A-Za-z0-9+/]{2}Z0eX/u.test(payload)) mime = 'avif'
  else if (payload.startsWith('iVBORw0KGgo') || payload.endsWith('=')) mime = 'png'
  else return null
  return 'data:image/' + mime + ';base64,' + payload
}
