import { isImeComposingKeydown } from '../../utils/keyboard'
import { getPathLeafName } from '../../pathUtils'
import { normalizeFileUrlToPath } from '../../utils/imageUrls'
import type { ContextMenuAnchor } from './contextActionMenu'

export type GlobalEditableTarget = {
  element: HTMLInputElement | HTMLTextAreaElement | HTMLElement
  contentEditable: boolean
  readOnly: boolean
  disabled: boolean
  selectionStart: number | null
  selectionEnd: number | null
  selectionRange: Range | null
  selectionText: string
}

export type GlobalLinkTarget = {
  element: HTMLAnchorElement
  href: string
  rawHref: string
  filePath: string
}

export type GlobalImageTarget = {
  element: HTMLImageElement
  source: string
  name: string
  canCopy: boolean
  canDownload: boolean
}

export type GlobalContextMenuDetails = {
  anchor: ContextMenuAnchor
  target: HTMLElement
  selectionText: string
  editable: GlobalEditableTarget | null
  link: GlobalLinkTarget | null
  image: GlobalImageTarget | null
}

export function isGlobalContextMenuKey(event: KeyboardEvent): boolean {
  if (event.repeat || event.isComposing || isImeComposingKeydown(event)) return false
  if (event.ctrlKey || event.altKey || event.metaKey) return false
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
}

export function isContextActionMenuTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('.context-action-menu'))
}

function eventElement(event: MouseEvent | KeyboardEvent): HTMLElement | null {
  const target = event.target
  if (target instanceof HTMLElement) return target
  if (target instanceof Node && target.parentElement instanceof HTMLElement) return target.parentElement
  return null
}

function eventAnchor(event: MouseEvent | KeyboardEvent, target: HTMLElement): ContextMenuAnchor {
  if (event instanceof MouseEvent) return { x: event.clientX, y: event.clientY, target }
  const rect = target.getBoundingClientRect()
  return { x: rect.left, y: rect.bottom, target }
}

function selectionRangeWithin(target: Node, event: MouseEvent | KeyboardEvent): { text: string; range: Range | null } {
  if (typeof window === 'undefined') return { text: '', range: null }
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return { text: '', range: null }
  const range = selection.getRangeAt(0)
  try {
    if (!range.intersectsNode(target)) return { text: '', range: null }
    if (event instanceof MouseEvent) {
      const rects = Array.from(range.getClientRects())
      if (rects.length > 0 && !rects.some(rect => (
        event.clientX >= rect.left && event.clientX <= rect.right
        && event.clientY >= rect.top && event.clientY <= rect.bottom
      ))) return { text: '', range: null }
    }
  } catch {
    return { text: '', range: null }
  }
  const text = selection.toString()
  return text ? { text, range: range.cloneRange() } : { text: '', range: null }
}

function textControlTarget(target: HTMLElement): HTMLInputElement | HTMLTextAreaElement | null {
  const control = target.closest('input, textarea')
  if (control instanceof HTMLTextAreaElement) return control
  if (!(control instanceof HTMLInputElement)) return null
  const type = control.type.toLowerCase()
  if (['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(type)) return null
  return control
}

function contentEditableTarget(target: HTMLElement): HTMLElement | null {
  const candidate = target.closest<HTMLElement>('[contenteditable]:not([contenteditable="false"])')
  return candidate?.isContentEditable ? candidate : null
}

function readEditableTarget(target: HTMLElement, event: MouseEvent | KeyboardEvent): GlobalEditableTarget | null {
  const control = textControlTarget(target)
  if (control) {
    const selectionStart = control.selectionStart
    const selectionEnd = control.selectionEnd
    const selectionText = selectionStart !== null && selectionEnd !== null && selectionEnd > selectionStart
      ? control.value.slice(selectionStart, selectionEnd)
      : ''
    return {
      element: control,
      contentEditable: false,
      readOnly: control.readOnly,
      disabled: control.disabled,
      selectionStart,
      selectionEnd,
      selectionRange: null,
      selectionText,
    }
  }

  const editor = contentEditableTarget(target)
  if (!editor) return null
  const selection = selectionRangeWithin(editor, event)
  return {
    element: editor,
    contentEditable: true,
    readOnly: editor.getAttribute('aria-readonly') === 'true',
    disabled: editor.getAttribute('aria-disabled') === 'true',
    selectionStart: null,
    selectionEnd: null,
    selectionRange: selection.range,
    selectionText: selection.text,
  }
}

function filePathFromHref(url: URL): string {
  if (url.origin !== window.location.origin || !url.pathname.startsWith('/codex-local-browse/')) return ''
  try {
    const rawPath = decodeURIComponent(url.pathname.slice('/codex-local-browse'.length))
    return normalizeFileUrlToPath(rawPath.replace(/^\/(?=[a-z]:\/)/iu, ''))
  } catch {
    return ''
  }
}

function readLinkTarget(target: HTMLElement): GlobalLinkTarget | null {
  const element = target.closest<HTMLAnchorElement>('a[href]')
  if (!element) return null
  const rawHref = element.getAttribute('href')?.trim() ?? ''
  if (!rawHref || rawHref === '#') return null
  let url: URL
  try {
    url = new URL(rawHref, window.location.href)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  return { element, href: url.href, rawHref, filePath: filePathFromHref(url) }
}

function imageSourceIsSafe(source: string): boolean {
  if (!source) return false
  if (/^data:image\//iu.test(source) || /^blob:/iu.test(source)) return true
  try {
    const url = new URL(source, window.location.href)
    return url.origin === window.location.origin && url.pathname === '/codex-local-image'
  } catch {
    return false
  }
}

function imageName(source: string, alt: string): string {
  const fallback = alt.trim() || 'image'
  try {
    const url = new URL(source, window.location.href)
    const path = url.pathname === '/codex-local-image'
      ? normalizeFileUrlToPath(url.searchParams.get('path') ?? '')
      : url.pathname
    const leaf = getPathLeafName(path)
    return leaf || fallback
  } catch {
    return fallback
  }
}

function readImageTarget(target: HTMLElement): GlobalImageTarget | null {
  const element = target.closest<HTMLImageElement>('img')
  if (!element) return null
  const source = element.currentSrc || element.src || element.getAttribute('src') || ''
  const safe = imageSourceIsSafe(source)
  return {
    element,
    source,
    name: imageName(source, element.alt),
    canCopy: safe && typeof navigator !== 'undefined' && Boolean(navigator.clipboard?.write) && typeof ClipboardItem !== 'undefined',
    canDownload: safe,
  }
}

export function createGlobalContextMenuDetails(event: MouseEvent | KeyboardEvent): GlobalContextMenuDetails | null {
  const target = eventElement(event)
  if (!target || !target.isConnected) return null
  const editable = readEditableTarget(target, event)
  const image = editable ? null : readImageTarget(target)
  const link = editable || image ? null : readLinkTarget(target)
  const selection = editable?.selectionText
    ? { text: editable.selectionText, range: editable.selectionRange }
    : selectionRangeWithin(target, event)
  return {
    anchor: eventAnchor(event, target),
    target,
    selectionText: selection.text,
    editable,
    link,
    image,
  }
}
