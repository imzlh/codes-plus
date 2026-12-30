import { isImeComposingKeydown } from '../../utils/keyboard'
import { detectShortcutPlatform, type ShortcutPlatform } from '../../utils/shortcuts'
import { getPathLeafName } from '../../pathUtils'
import { normalizeFileUrlToPath } from '../../utils/imageUrls'
import { IconCodexCopy, IconCodexDownload, IconCodexLink, IconCodexLinkExternal } from '../icons/codex'
import type { ContextMenuAnchor, ContextMenuItem, ContextMenuShortcut } from './contextActionMenu'
import { getEditableContextPasteHandler } from './editableContextPaste'

export type GlobalEditableTarget = {
  element: HTMLInputElement | HTMLTextAreaElement | HTMLElement
  contentEditable: boolean
  readOnly: boolean
  disabled: boolean
  selectionStart: number | null
  selectionEnd: number | null
  selectionRange: Range | null
  selectionText: string
  /** Contents and saved selection still belong to this menu invocation. */
  isCurrent: () => boolean
  copyProtected?: boolean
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

export type GlobalContextMenuCapabilities = {
  cutSupported: boolean
  copySupported: boolean
  pasteAllowed: boolean
  undoEnabled?: boolean
  redoEnabled?: boolean
  platform?: ShortcutPlatform
}

export function buildGlobalContextMenuItems(
  details: GlobalContextMenuDetails,
  capabilities: GlobalContextMenuCapabilities,
  translate: (key: string) => string,
  contextualItems: readonly ContextMenuItem[] = [],
): ContextMenuItem[] {
  const items: ContextMenuItem[] = []
  const editable = details.editable
  if (editable) {
    const hasSelection = Boolean(editable.selectionText) && !editable.copyProtected
    const canEdit = !editable.disabled && !editable.readOnly
    const platform = capabilities.platform ?? detectShortcutPlatform()
    const shortcut = (action: GlobalEditShortcut) => ({ shortcut: globalEditShortcut(action, platform), shortcutKeys: globalEditShortcutKeys(action, platform) })
    items.push(
      { id: 'undo', label: translate('Undo'), ...shortcut('undo'), disabled: !canEdit || !capabilities.undoEnabled },
      { id: 'redo', label: translate('Redo'), ...shortcut('redo'), disabled: !canEdit || !capabilities.redoEnabled },
      { id: 'cut', label: translate('Cut'), ...shortcut('cut'), dividerBefore: true, disabled: !hasSelection || !canEdit || !capabilities.cutSupported },
      { id: 'copy-editable', label: translate('Copy'), icon: IconCodexCopy, ...shortcut('copy'), disabled: !hasSelection || editable.disabled || !capabilities.copySupported },
      { id: 'paste', label: translate('Paste'), ...shortcut('paste'), disabled: !canEdit || !capabilities.pasteAllowed },
      { id: 'select-all', label: translate('Select all'), dividerBefore: true, ...shortcut('select-all'), disabled: editable.disabled },
    )
    return items
  }

  if (details.selectionText) {
    items.push({ id: 'copy-selection', label: translate('Copy selection'), icon: IconCodexCopy })
  }
  if (details.link) {
    items.push({ id: 'open-link', label: translate('Open link'), icon: IconCodexLinkExternal })
    items.push({ id: 'copy-link', label: translate('Copy link'), icon: IconCodexLink, dividerBefore: items.length > 0 })
    if (details.link.filePath) {
      items.push({ id: 'copy-path', label: translate('Copy file path'), icon: IconCodexCopy })
    }
  }
  if (details.image) {
    if (details.image.canCopy) items.push({ id: 'copy-image', label: translate('Copy image'), icon: IconCodexCopy, dividerBefore: items.length > 0 })
    if (details.image.canDownload) items.push({ id: 'download-image', label: translate('Download image'), icon: IconCodexDownload })
  }
  if (contextualItems.length) {
    items.push(...contextualItems.map((item, index) => index === 0 && items.length
      ? { ...item, dividerBefore: true } : item))
  }
  return items
}

type GlobalEditShortcut = 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'select-all'

export function globalEditShortcut(action: GlobalEditShortcut, platform: ShortcutPlatform = detectShortcutPlatform()): string {
  if (action === 'redo') return platform === 'mac' ? '⇧⌘Z' : platform === 'windows' ? 'Ctrl+Y' : 'Ctrl+Shift+Z'
  const key = { undo: 'Z', cut: 'X', copy: 'C', paste: 'V', 'select-all': 'A' }[action]
  return platform === 'mac' ? `⌘${key}` : `Ctrl+${key}`
}

export function globalEditShortcutKeys(action: GlobalEditShortcut, platform: ShortcutPlatform = detectShortcutPlatform()): ContextMenuShortcut {
  const primary = platform === 'mac' ? { meta: true } : { ctrl: true }
  if (action === 'redo') return platform === 'windows'
    ? { key: 'Y', ...primary }
    : { key: 'Z', ...primary, shift: true }
  return { key: { undo: 'Z', cut: 'X', copy: 'C', paste: 'V', 'select-all': 'A' }[action], ...primary }
}

export function globalEditableHistoryCapabilities(editable: GlobalEditableTarget | null): { undoEnabled: boolean; redoEnabled: boolean } {
  const enabled = (command: string): boolean => {
    if (!editable || editable.readOnly || !editableElementIsActive(editable)) return false
    try { return document.queryCommandEnabled?.(command) === true } catch { return false }
  }
  return { undoEnabled: enabled('undo'), redoEnabled: enabled('redo') }
}

export async function runGlobalEditableContextAction(
  editable: GlobalEditableTarget,
  action: string,
): Promise<boolean> {
  if (!editableTargetIsAvailable(editable) || !editable.isCurrent()) return false
  const changesText = action === 'undo' || action === 'redo' || action === 'cut' || action === 'paste'
  if (changesText && editableTargetIsReadOnly(editable)) return false
  if (!restoreEditableSelection(editable)) return false
  if (action === 'undo' || action === 'redo') return executeEditingCommand(action)
  if (action === 'cut' || action === 'copy-editable') {
    if (!editable.selectionText || editable.copyProtected
      || (editable.element instanceof HTMLInputElement && editable.element.type === 'password')) return false
    if (executeEditingCommand(action === 'cut' ? 'cut' : 'copy')) return true
    if (!navigator.clipboard?.writeText) return false
    const unchanged = unchangedEditableSelection(editable)
    try {
      await navigator.clipboard.writeText(editable.selectionText)
      if (action === 'copy-editable') return true
      return unchanged() && replaceEditableText(editable, '', 'deleteByCut')
    } catch {
      return false
    }
  }
  if (action === 'select-all') {
    if (editable.contentEditable) {
      const selection = window.getSelection()
      if (!selection) return false
      const range = document.createRange()
      range.selectNodeContents(editable.element)
      selection.removeAllRanges()
      selection.addRange(range)
      return true
    }
    if (editable.element instanceof HTMLInputElement || editable.element instanceof HTMLTextAreaElement) {
      editable.element.select()
      return true
    }
    return false
  }
  if (action === 'paste') {
    const unchanged = unchangedEditableSelection(editable)
    const handler = getEditableContextPasteHandler(editable.element)
    if (handler) return handler({
      isCurrent: unchanged,
      insertText: text => unchanged() && replaceEditableText(editable, text, 'insertFromPaste'),
    })
    try {
      const text = await navigator.clipboard.readText()
      if (!text) return true
      // A permission prompt or clipboard read may outlive the editor/selection.
      // Never move focus back or overwrite newer typing when that happens.
      return unchanged() && replaceEditableText(editable, text, 'insertFromPaste')
    } catch {
      return false
    }
  }
  return false
}

function executeEditingCommand(command: string, value?: string): boolean {
  try { return document.execCommand(command, false, value) } catch { return false }
}

function unchangedEditableSelection(editable: GlobalEditableTarget): () => boolean {
  const control = editable.element
  const text = editable.contentEditable ? control.innerHTML : (control as HTMLInputElement).value
  const selection = editable.contentEditable ? window.getSelection() : null
  const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null
  const start = editable.contentEditable ? null : (control as HTMLInputElement).selectionStart
  const end = editable.contentEditable ? null : (control as HTMLInputElement).selectionEnd
  return () => {
    if (!editableElementIsActive(editable)) return false
    if (editable.contentEditable) {
      if (control.innerHTML !== text) return false
      const currentSelection = window.getSelection()
      const current = currentSelection?.rangeCount ? currentSelection.getRangeAt(0) : null
      return range && current
        ? range.startContainer === current.startContainer && range.startOffset === current.startOffset
          && range.endContainer === current.endContainer && range.endOffset === current.endOffset
        : range === null && current === null
    }
    const input = control as HTMLInputElement
    return input.value === text && input.selectionStart === start && input.selectionEnd === end
  }
}

function editableTargetIsAvailable(editable: GlobalEditableTarget): boolean {
  const element = editable.element
  if (!element.isConnected || editable.disabled) return false
  return element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
    ? !element.disabled
    : element.getAttribute('aria-disabled') !== 'true'
}

function editableTargetIsReadOnly(editable: GlobalEditableTarget): boolean {
  const element = editable.element
  return editable.readOnly || (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
    ? element.readOnly
    : !element.isContentEditable || element.getAttribute('aria-readonly') === 'true')
}

function editableElementIsActive(editable: GlobalEditableTarget): boolean {
  if (!editableTargetIsAvailable(editable)) return false
  const root = editable.element.getRootNode()
  const shadowActive = root instanceof ShadowRoot && root.activeElement === editable.element
  if (editable.contentEditable) {
    return editable.element === document.activeElement
      || editable.element.contains(document.activeElement)
      || shadowActive
  }
  return document.activeElement === editable.element || shadowActive
}

function restoreEditableSelection(editable: GlobalEditableTarget): boolean {
  if (!editableTargetIsAvailable(editable)) return false
  editable.element.focus({ preventScroll: true })
  if (editable.contentEditable) {
    if (!editable.selectionRange) return true
    const selection = window.getSelection()
    if (!selection) return false
    selection.removeAllRanges()
    selection.addRange(editable.selectionRange.cloneRange())
    return true
  }
  if (editable.selectionStart === null || editable.selectionEnd === null) return true
  if (!(editable.element instanceof HTMLInputElement || editable.element instanceof HTMLTextAreaElement)) return false
  try {
    editable.element.setSelectionRange(editable.selectionStart, editable.selectionEnd)
    return true
  } catch {
    return false
  }
}

function replaceEditableText(editable: GlobalEditableTarget, text: string, inputType: 'insertFromPaste' | 'deleteByCut'): boolean {
  if (!editableElementIsActive(editable) || editableTargetIsReadOnly(editable)) return false
  // insertText participates in the browser's native undo history for both
  // textarea/input and contenteditable. setRangeText is only a fallback.
  if (executeEditingCommand('insertText', text)) return true
  if (editable.contentEditable) return false
  const control = editable.element
  if (!(control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)) return false
  const start = control.selectionStart
  const end = control.selectionEnd
  if (start === null || end === null) return false
  const beforeInput = new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data: text })
  if (!control.dispatchEvent(beforeInput)) return false
  const maxLength = control.maxLength
  const value = maxLength >= 0 ? text.slice(0, Math.max(0, maxLength - control.value.length + end - start)) : text
  try { control.setRangeText(value, start, end, 'end') } catch { return false }
  control.dispatchEvent(new InputEvent('input', { bubbles: true, inputType, data: value }))
  return true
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
  '[data-context-menu-surface]',
  '.thread-tree-root',
  '.conversation-root',
  '.thread-row',
  '.thread-section-row',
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
  // Native controls inside an explicitly owned dialog still need the global
  // synchronous override when the local menu intentionally excludes them.
  if (source.closest('audio, video, select, iframe')) return true
  // Explicitly owned surfaces keep file/turn actions alongside a selection.
  // Their handler also owns the selected-text copy action.
  const explicitOwner = source.closest('[data-context-menu-surface]')
  if (explicitOwner) {
    const dialog = source.closest('dialog, [role="dialog"]')
    // A sidebar tree contains its native dialogs. Their non-editor content is
    // outside the tree's background handler, while a diff marked on its own
    // dialog still owns the event.
    if (dialog && dialog !== explicitOwner && explicitOwner.contains(dialog)) return true
    if (explicitOwner.getAttribute('data-context-menu-surface') === 'sidebar-tree'
      && selectionRangeWithin(explicitOwner, event).text) return true
    return false
  }
  const owner = source.closest(localContextMenuOwnerSelector)
  if (!owner) return true
  if (owner.matches('.conversation-root') && !source.closest('.conversation-list')) return true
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
    const value = control.value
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
      isCurrent: () => control.value === value && control.selectionStart === selectionStart
        && control.selectionEnd === selectionEnd,
      copyProtected: control instanceof HTMLInputElement && control.type === 'password',
    }
  }

  const editor = contentEditableTarget(target)
  if (!editor) return null
  const selection = selectionRangeWithin(editor, event)
  const currentSelection = window.getSelection()
  const caret = currentSelection?.isCollapsed && currentSelection.rangeCount ? currentSelection.getRangeAt(0) : null
  const range = selection.range ?? (caret && editor.contains(caret.startContainer) && editor.contains(caret.endContainer)
    ? caret.cloneRange() : null)
  const html = editor.innerHTML
  const start = range && { node: range.startContainer, offset: range.startOffset }
  const end = range && { node: range.endContainer, offset: range.endOffset }
  return {
    element: editor,
    contentEditable: true,
    readOnly: editor.getAttribute('aria-readonly') === 'true',
    disabled: editor.getAttribute('aria-disabled') === 'true',
    selectionStart: null,
    selectionEnd: null,
    selectionRange: range,
    selectionText: selection.text,
    isCurrent: () => {
      if (editor.innerHTML !== html) return false
      if (!range) return true
      const selection = window.getSelection()
      const current = selection?.rangeCount ? selection.getRangeAt(0) : null
      return Boolean(start && end && current && editor.contains(start.node) && editor.contains(end.node)
        && range.startContainer === start.node && range.startOffset === start.offset
        && range.endContainer === end.node && range.endOffset === end.offset
        && current.startContainer === start.node && current.startOffset === start.offset
        && current.endContainer === end.node && current.endOffset === end.offset)
    },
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
