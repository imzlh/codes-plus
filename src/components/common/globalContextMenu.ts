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
  element: HTMLAnchorElement | SVGAElement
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

const globalContextMenuEventPaths = new WeakMap<Event, readonly EventTarget[]>()

export function rememberGlobalContextMenuEventPath(event: MouseEvent | KeyboardEvent): void {
  if (typeof event.composedPath !== 'function') return
  globalContextMenuEventPaths.set(event, event.composedPath())
}

export function isGlobalContextMenuKey(event: KeyboardEvent): boolean {
  if (event.repeat || event.isComposing || isImeComposingKeydown(event)) return false
  if (event.ctrlKey || event.altKey || event.metaKey) return false
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
}

export function isContextActionMenuTarget(target: EventTarget | null): boolean {
  return typeof Element !== 'undefined' && target instanceof Element && Boolean(target.closest('.context-action-menu'))
}

const localContextMenuOwnerSelector = [
  '.conversation-root',
  '.thread-row',
  '.project-row',
  '.archived-thread-row',
  '.message-image-button',
  '.attachment-file-button',
  '.attachment-preview',
  '.attachment-file',
].join(', ')

/**
 * These surfaces have richer, component-owned context actions. Every other
 * contextmenu must be cancelled synchronously by the app-level capture
 * handler; waiting for a microtask is too late to reliably suppress the
 * browser's native menu.
 */
export function shouldHandleGlobalContextMenu(event: MouseEvent | KeyboardEvent): boolean {
  if (event.defaultPrevented || isContextActionMenuTarget(event.target)) return false
  const source = eventPathElement(event)
  if (!source) return true
  // Editors have browser menus by default but no component-owned menu. The
  // global menu keeps the same copy/cut/paste/select-all behavior there.
  if (readEditableTarget(source, event)) return true
  const owner = source.closest(localContextMenuOwnerSelector)
  if (!owner) return true
  if (owner.matches('.conversation-root') && !source.closest('.conversation-list')) return true
  if (source.closest('audio, video, select, iframe')) return true
  // Attachment menus intentionally yield when text is selected. Let the
  // global menu copy that selection instead of exposing the browser menu.
  if (!owner.matches('.conversation-root') && selectionRangeWithin(owner, event).text) return true
  return false
}

/** Cancel the browser menu before invoking the app menu callback. */
export function dispatchGlobalContextMenu(
  event: MouseEvent | KeyboardEvent,
  open: (event: MouseEvent | KeyboardEvent) => void,
): boolean {
  if (!shouldHandleGlobalContextMenu(event)) return false
  rememberGlobalContextMenuEventPath(event)
  event.preventDefault()
  open(event)
  return true
}

function eventPathElement(event: MouseEvent | KeyboardEvent): Element | null {
  if (typeof Element === 'undefined' || typeof Node === 'undefined') return null
  const path = globalContextMenuEventPaths.get(event)
    ?? (typeof event.composedPath === 'function' ? event.composedPath() : [])
  for (const entry of path) {
    if (entry instanceof Element) return entry
    if (entry instanceof Node && entry.parentElement instanceof Element) return entry.parentElement
  }
  const target = event.target
  if (target instanceof Element) return target
  if (target instanceof Node && target.parentElement instanceof Element) return target.parentElement
  return null
}

function eventElement(event: MouseEvent | KeyboardEvent): HTMLElement | null {
  const element = eventPathElement(event)
  if (element instanceof HTMLElement) return element
  let current: Node | null = element
  while (current) {
    if (current instanceof HTMLElement) return current
    current = current.parentNode
  }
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

function textControlTarget(target: Element): HTMLInputElement | HTMLTextAreaElement | null {
  const control = target.closest('input, textarea')
  if (control instanceof HTMLTextAreaElement) return control
  if (!(control instanceof HTMLInputElement)) return null
  const type = control.type.toLowerCase()
  if (['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit'].includes(type)) return null
  return control
}

function contentEditableTarget(target: Element): HTMLElement | null {
  const candidate = target.closest<HTMLElement>('[contenteditable]:not([contenteditable="false"])')
  return candidate?.isContentEditable ? candidate : null
}

function readEditableTarget(target: Element, event: MouseEvent | KeyboardEvent): GlobalEditableTarget | null {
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

function readLinkTarget(target: Element, path: readonly EventTarget[] = []): GlobalLinkTarget | null {
  const element = target.closest('a[href]')
    ?? path.find(entry => entry instanceof HTMLAnchorElement || entry instanceof SVGAElement)
  if (!(element instanceof HTMLAnchorElement) && !(element instanceof SVGAElement)) return null
  const rawHref = element.getAttribute('href')?.trim() ?? ''
  if (!rawHref || rawHref === '#') return null
  let url: URL
  try {
    url = new URL(rawHref, window.location.href)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'mailto:' && url.protocol !== 'tel:') return null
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
  if (/^(?:data:|blob:)/iu.test(source)) return fallback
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

function readImageTarget(target: Element, path: readonly EventTarget[] = []): GlobalImageTarget | null {
  const element = target.closest<HTMLImageElement>('img')
    ?? path.find((entry): entry is HTMLImageElement => entry instanceof HTMLImageElement)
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
    ?? (typeof document !== 'undefined' && document.body instanceof HTMLElement ? document.body : null)
  if (!target || !target.isConnected) return null
  const path = globalContextMenuEventPaths.get(event)
    ?? (typeof event.composedPath === 'function' ? event.composedPath() : [])
  const source = eventPathElement(event) ?? target
  const editable = readEditableTarget(source, event)
  const image = editable ? null : readImageTarget(source, path)
  const link = editable ? null : readLinkTarget(source, path)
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
