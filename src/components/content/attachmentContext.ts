import { getPathLeafName } from '../../pathUtils'
import type { ContextMenuAnchor } from '../common/contextActionMenu'
import { normalizeFileUrlToPath } from '../../utils/imageUrls'
import { isGlobalContextMenuKey } from '../common/globalContextMenu'

export function clipboardImageBlob(source: string): Promise<Blob> {
  return fetch(source, { credentials: 'same-origin' }).then(async response => {
    if (!response.ok) throw new Error('Could not load image.')
    const sourceBlob = await response.blob()
    if (sourceBlob.type === 'image/png') return sourceBlob
    if (!sourceBlob.type.startsWith('image/')) throw new Error('Unsupported clipboard image.')
    const bitmap = await createImageBitmap(sourceBlob)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Could not copy image.')
      context.drawImage(bitmap, 0, 0)
      const converted = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
      if (!converted || converted.type !== 'image/png') throw new Error('Could not convert image.')
      return converted
    } finally {
      bitmap.close()
    }
  })
}

export async function copyImage(source: string, prepared?: Promise<Blob>): Promise<boolean> {
  if (!source || typeof navigator === 'undefined' || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') return false
  try {
    const png = prepared ?? clipboardImageBlob(source)
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
    return true
  } catch {
    return false
  }
}

export function triggerDownload(source: string, name: string): void {
  if (!source || typeof document === 'undefined') return
  const anchor = document.createElement('a')
  anchor.href = source
  anchor.download = name
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
}

export function isDownloadableImageSource(source: string): boolean {
  return /^(?:\/codex-local-image\?|data:image\/|blob:)/u.test(source)
}

export function imageSourceName(source: string, fallback: string): string {
  if (!source || source.startsWith('data:') || source.startsWith('blob:')) return fallback
  try {
    const url = new URL(source, window.location.href)
    const path = url.pathname === '/codex-local-image'
      ? normalizeFileUrlToPath(url.searchParams.get('path') ?? '')
      : url.pathname
    const leaf = getPathLeafName(path)
    if (leaf && !leaf.startsWith('inline-image-')) return leaf
  } catch {}
  return fallback
}

export function hasTextSelectionWithin(target: Node, event?: MouseEvent | KeyboardEvent): boolean {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || !selection.rangeCount) return false
  try {
    const range = selection.getRangeAt(0)
    if (!range.intersectsNode(target)) return false
    if (event instanceof MouseEvent) {
      const rects = Array.from(range.getClientRects())
      if (rects.length && !rects.some(rect => event.clientX >= rect.left && event.clientX <= rect.right
        && event.clientY >= rect.top && event.clientY <= rect.bottom)) return false
    }
    return true
  } catch {
    return false
  }
}

export function attachmentContextAnchor(event: MouseEvent | KeyboardEvent): ContextMenuAnchor | null {
  if (event.defaultPrevented || (event instanceof KeyboardEvent && !isGlobalContextMenuKey(event))) return null
  const target = event instanceof KeyboardEvent && event.target instanceof HTMLElement
    ? event.target.closest<HTMLElement>('button, a[href], [tabindex]') ?? event.target
    : event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  if (!target) return null
  if (event instanceof MouseEvent) return { target, x: event.clientX, y: event.clientY }
  const rect = target.getBoundingClientRect()
  return { target, x: rect.left, y: rect.bottom }
}
