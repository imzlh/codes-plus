import type { ContextMenuAnchor } from '../common/contextActionMenu'
import { isImeComposingKeydown } from '../../utils/keyboard'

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
