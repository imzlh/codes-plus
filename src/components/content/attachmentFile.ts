import { encodeBrowsePath, isAbsoluteLikePath, normalizePathForUi } from '../../pathUtils'
import { joinPath, normalizeAbsolutePath } from '../../utils/pathHelpers'
import { resolveRelativePath } from './threadFileLinks'

const previewBytes = 64 * 1024

export type AttachmentFilePreview =
  | { kind: 'text'; content: string; truncated: boolean }
  | { kind: 'image' | 'audio' | 'video' | 'pdf' | 'unsupported' }

export function attachmentFileUrl(path: string, cwd: string): string {
  const source = normalizePathForUi(path)
  if (!source || source.startsWith('//')) return ''
  if (/^[a-z][a-z0-9+.-]*:/iu.test(source) && !source.startsWith('file:///') && !isAbsoluteLikePath(source)) return ''
  const base = normalizePathForUi(cwd)
  const candidate = base.startsWith('\\\\') && !isAbsoluteLikePath(source) && !source.startsWith('file:///')
    ? joinPath(base, source)
    : source
  const resolved = candidate.startsWith('\\\\') ? normalizeAbsolutePath(candidate) : resolveRelativePath(candidate, base)
  if (!isAbsoluteLikePath(resolved) || /[\r\n\0]/u.test(resolved)) return ''
  return resolved.startsWith('/')
    ? '/codex-local-browse' + encodeBrowsePath(resolved)
    : '/codex-local-file?path=' + encodeURIComponent(resolved)
}

async function readTextPreview(url: string, signal: AbortSignal): Promise<AttachmentFilePreview> {
  const response = await fetch(url, {
    signal,
    redirect: 'error',
    headers: { Range: 'bytes=0-' + previewBytes },
  })
  if (response.status === 416 && response.headers.get('content-range') === 'bytes */0') {
    return { kind: 'text', content: '', truncated: false }
  }
  if (!response.ok || !response.body) throw new Error('Could not load this file.')

  const reader = response.body.getReader()
  const bytes = new Uint8Array(previewBytes + 1)
  let length = 0
  try {
    while (length < bytes.length) {
      const { done, value } = await reader.read()
      if (done) break
      const chunk = value.subarray(0, bytes.length - length)
      if (chunk.includes(0)) return { kind: 'unsupported' }
      bytes.set(chunk, length)
      length += chunk.length
    }
  } finally {
    void reader.cancel().catch(() => {})
  }

  const truncated = length > previewBytes
  const decoder = new TextDecoder('utf-8', { fatal: true })
  try {
    const content = decoder.decode(bytes.subarray(0, Math.min(length, previewBytes)), { stream: truncated })
    return { kind: 'text', content, truncated }
  } catch {
    return { kind: 'unsupported' }
  }
}

export async function loadAttachmentFile(url: string, signal: AbortSignal): Promise<AttachmentFilePreview> {
  if (!url) return { kind: 'unsupported' }
  if (/\.(avif|bmp|gif|jpe?g|png|svg|webp)$/iu.test(url)) return { kind: 'image' }
  if (/\.(m4v|mov|mp4|ogv|webm)$/iu.test(url)) return { kind: 'video' }
  if (/\.(aac|flac|m4a|mp3|ogg|opus|wav)$/iu.test(url)) return { kind: 'audio' }
  if (!/\.(pdf|zip|7z|gz|rar|tar|xz|bz2|exe|dll|bin|docx?|xlsx?|pptx?|woff2?|ttf|otf)$/iu.test(url)) {
    return readTextPreview(url, signal)
  }

  const response = await fetch(url, { method: 'HEAD', signal, redirect: 'error' })
  if (!response.ok) throw new Error('Could not load this file.')
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
  if (mime === 'application/pdf' && navigator.pdfViewerEnabled !== false) return { kind: 'pdf' }
  return { kind: 'unsupported' }
}
