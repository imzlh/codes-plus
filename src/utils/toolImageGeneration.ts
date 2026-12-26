import { inlineGeneratedImageUrl } from './imageUrls.js'

type Item = Record<string, unknown>
export type ToolImageGeneration = {
  status: 'inProgress' | 'completed' | 'failed' | 'interrupted'
  images: string[]
  text: string
}

function record(value: unknown): Item | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Item : null
}

// Viewers and screenshots return the same content blocks. Match the actual
// operation, never its arguments, server name alone or the presence of images.
export function isImageGenerationTool(item: Item | null): boolean {
  if (!item || (item.type !== 'dynamicToolCall' && item.type !== 'functionCallOutput' && item.type !== 'mcpToolCall')) return false
  const name = item.type === 'functionCallOutput' ? item.name : item.tool
  const scope = item.type === 'mcpToolCall' ? item.server : item.namespace
  if (name === 'generate_image' || name === 'image_generation') return true
  if (!scope && name === 'image_gen.imagegen') return true
  return name === 'imagegen' && (!scope || scope === 'image_gen' || scope === 'image_generation')
}

function generationStatus(item: Item, result: Item | null): ToolImageGeneration['status'] {
  const status = typeof item.status === 'string' ? item.status.trim().toLowerCase() : ''
  if (['cancelled', 'canceled', 'interrupted', 'aborted'].includes(status)) return 'interrupted'
  if (status === 'failed' || status === 'error' || item.success === false || item.error || item.failure || result?.isError === true) return 'failed'
  if (['inprogress', 'in_progress', 'running', 'pending', 'queued', 'generating'].includes(status)) return 'inProgress'
  if (item.type === 'functionCallOutput' || status === 'completed' || item.completedAtMs != null || item.success === true) return 'completed'
  return 'inProgress'
}

// Validate the declared raster type from just the header bytes. In particular,
// RIFF audio, renamed files and ordinary base64 strings are not image previews.
function inlineImage(raw: string): string | null {
  const header = /^data:image\/(png|jpeg|webp|gif|bmp|avif);base64,/iu.exec(raw)
  if (!header) return null
  const url = inlineGeneratedImageUrl(raw)
  if (!url || url.length < header[0].length + 16) return null
  const bytes = atob(url.slice(header[0].length, header[0].length + 16))
  switch (header[1].toLowerCase()) {
    case 'png': return bytes.startsWith('\x89PNG\r\n\x1a\n') ? url : null
    case 'jpeg': return bytes.startsWith('\xff\xd8\xff') ? url : null
    case 'webp': return bytes.startsWith('RIFF') && bytes.slice(8) === 'WEBP' ? url : null
    case 'gif': return /^GIF8[79]a/u.test(bytes) ? url : null
    case 'bmp': return bytes.startsWith('BM') ? url : null
    case 'avif': return /^ftypavi[fs]$/u.test(bytes.slice(4)) ? url : null
    default: return null
  }
}

function imageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (/^data:/iu.test(raw)) return inlineImage(raw)
  if (/^\/codex-local-image\?path=[^&#\s]+$/u.test(raw)) return raw
  if (!/^https:\/\/[^/\s]/iu.test(raw)) return null
  try {
    const url = new URL(raw)
    return url.hostname && !url.username && !url.password ? raw : null
  } catch {
    return null
  }
}

function blockImage(type: unknown, block: Item): string | null {
  if (type === 'dynamicToolCall' && block.type === 'inputImage') return imageUrl(block.imageUrl)
  // Function file_id is not a thread/images/read reference.
  if (type === 'functionCallOutput' && block.type === 'input_image') return imageUrl(block.image_url)
  if (type === 'mcpToolCall' && block.type === 'image' && typeof block.mimeType === 'string' && typeof block.data === 'string') {
    return inlineImage('data:' + block.mimeType + ';base64,' + block.data)
  }
  return null
}

// Some tools repeat the entire image in a text block. Never promote text to
// an image, and keep the actual captions around such redundant blocks.
function isCaption(value: string): boolean {
  const content = value.trim()
  if (!content || /^data:image\/[\w.+-]+;base64,/iu.test(content)) return false
  if (!/^(?:iVBORw0KGgo|\/9j\/|R0lGOD|UklGR|Qk|AAAA[A-Za-z0-9+/]{2}Z0eX)/u.test(content)) return true
  return content.length < 16 || !inlineGeneratedImageUrl(content)
}

export function readToolImageGeneration(item: Item): ToolImageGeneration | null {
  if (!isImageGenerationTool(item)) return null
  const result = record(item.result)
  const status = generationStatus(item, result)
  const output = item.type === 'dynamicToolCall' ? item.contentItems : item.type === 'functionCallOutput' ? item.output : result?.content
  const images = new Set<string>()
  const text: string[] = []
  const projected = Array.isArray(item.generatedImageUrls) ? item.generatedImageUrls : null
  if (status === 'completed' && projected) {
    for (const value of projected) {
      const url = imageUrl(value)
      if (url) images.add(url)
    }
  }
  for (const value of Array.isArray(output) ? output : [output]) {
    const block = record(value)
    if (typeof value === 'string') text.push(value)
    if (!block || block.hidden === true) continue
    if (typeof block.text === 'string' && (block.type == null || ['inputText', 'input_text', 'text'].includes(String(block.type)))) {
      text.push(block.text)
    } else if (status === 'completed' && !projected) {
      const url = blockImage(item.type, block)
      if (url) images.add(url)
    }
  }
  const error = item.error ?? item.failure
  const message = typeof error === 'string' ? error : record(error)?.message
  if (typeof message === 'string' && message && !text.includes(message)) text.push(message)
  return { status, images: [...images], text: text.filter(isCaption).join('\n') }
}
