import type { ContextMenuAnchor } from '../common/contextActionMenu'
import { isImeComposingKeydown } from '../../utils/keyboard'
import { isGlobalContextMenuKey } from '../common/globalContextMenu'
import { hasTextSelectionWithin } from '../content/attachmentContext'

export function threadContextLink(threadId: string, currentHref: string): string {
  const url = new URL(currentHref)
  url.search = ''
  url.hash = '/thread/' + encodeURIComponent(threadId)
  return url.href
}

export function sidebarMenuAnchor(event: MouseEvent | KeyboardEvent): ContextMenuAnchor | null {
  if (event.defaultPrevented) return null
  if (event instanceof KeyboardEvent && (
    (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))
    || event.ctrlKey || event.altKey || event.metaKey || isImeComposingKeydown(event)
  )) return null
  const target = (event.target instanceof Element && event.target.closest('button'))
    || (event.currentTarget instanceof HTMLElement && event.currentTarget.querySelector('button'))
  if (!target) return null
  event.preventDefault()
  event.stopPropagation()
  if (event instanceof KeyboardEvent && event.repeat) return null
  if (event instanceof MouseEvent && event.type === 'contextmenu') {
    return { x: event.clientX, y: event.clientY, target }
  }
  const { left, bottom } = target.getBoundingClientRect()
  return { x: left, y: bottom, target }
}

/** Only blank tree space and section headings own the background menu. */
export function sidebarBackgroundMenuAnchor(event: MouseEvent | KeyboardEvent): ContextMenuAnchor | null {
  if (event.defaultPrevented || (event instanceof KeyboardEvent && !isGlobalContextMenuKey(event))) return null
  const source = event.target
  const root = event.currentTarget
  if (!(source instanceof Element) || !(root instanceof HTMLElement) || !root.contains(source)) return null
  if (source.closest('dialog, [role="dialog"], .context-action-menu, .organize-menu-panel, '
    + '.thread-row, .project-row, .thread-section-row, input, textarea, select, a[href], '
    + '[contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return null
  const button = source.closest<HTMLButtonElement>('button')
  if (hasTextSelectionWithin(source, event)) return null
  // Ordinary sidebar controls get the sidebar menu too; right-click never
  // activates the control's primary action. Editors and rich row owners above
  // remain separate. A background click restores focus to the tree itself.
  const target = button ?? root
  const rect = target.getBoundingClientRect()
  const anchor = event instanceof MouseEvent
    ? { target, x: event.clientX, y: event.clientY }
    : { target, x: rect.left, y: rect.bottom }
  event.preventDefault()
  event.stopPropagation()
  return anchor
}
