import { isImeComposingKeydown } from '../../utils/keyboard'
import type { UiMessage, UiToolCallData } from '../../types/codex'
import { isImageGeneration } from '../../utils/turnActivity'
import type { ContextMenuAnchor } from '../common/contextActionMenu'
import { toEditUrlFromBrowseHref } from './threadFileLinks'

/** Only public message prose can become a draft quote. Tool payloads and
 * internal records are deliberately excluded even if called outside the UI. */
export function conversationQuoteText(message: UiMessage, selection = ''): string {
  if ((message.role !== 'user' && message.role !== 'assistant') || message.isUnhandled || message.automation || isImageGeneration(message)
    || message.commandExecution || message.toolCall
    || /^(?:reasoning(?:\.|$)|imageView$|imageGeneration|fileChange$|turnDiff$|turnError$|threadGoal\.|sleep$)/u.test(message.messageType ?? '')) return ''
  return (selection || message.text).trim()
}

/** Keep the clicked agent separate from its siblings in a multi-agent card. */
export function conversationAgentTargets(tool: UiToolCallData): Array<{ threadId: string; label: string }> {
  const agents = new Map<string, string>()
  const add = (id: string | null | undefined, label?: string | null) => {
    const threadId = id?.trim().replace(/^\{(.+)\}$/u, '$1')
    if (!threadId) return
    const previous = agents.get(threadId)
    if (!previous || previous === threadId) agents.set(threadId, label?.trim() || threadId)
  }
  const visit = (item: UiToolCallData) => {
    add(item.subAgentActivity?.agentThreadId, item.subAgentActivity?.displayName || item.subAgentActivity?.agentPath)
    for (const agent of item.subagentGroup ?? []) add(agent.threadId, agent.displayName || agent.agentPath)
    for (const agent of item.agents ?? []) add(agent.threadId)
    for (const threadId of [...item.receiverThreadIds ?? [], ...item.agentIds ?? []]) add(threadId)
  }
  visit(tool)
  for (const event of tool.collabEvents ?? []) if (!event.hidden) visit(event.toolCall)
  return [...agents].map(([threadId, label]) => ({ threadId, label }))
}

export async function copyText(text: string): Promise<boolean> {
  if (!text || typeof document === 'undefined') return false
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {}
  }
  const previous = document.activeElement
  const selection = document.getSelection()
  const range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', 'true')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  const container = previous?.closest('dialog[open]') ?? document.body
  container.appendChild(textarea)
  textarea.focus({ preventScroll: true })
  textarea.select()
  textarea.setSelectionRange(0, text.length)
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    textarea.remove()
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
    if (range && selection) {
      selection.removeAllRanges()
      selection.addRange(range)
    }
  }
}

export function conversationLink(href: string, currentHref: string) {
  const address = href.trim()
  if (!address || address === '#') return null
  let url: URL
  try {
    url = new URL(address, currentHref)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const local = url.origin === new URL(currentHref).origin && url.pathname.startsWith('/codex-local-browse/')
  let path = ''
  if (local) {
    try {
      path = decodeURIComponent(url.pathname.slice('/codex-local-browse'.length)).replace(/^\/(?=[a-z]:\/)/i, '')
    } catch {}
  }
  return {
    href: address,
    path,
    editUrl: local ? toEditUrlFromBrowseHref(address, currentHref) : '',
  }
}

export function conversationMenuAnchor(event: MouseEvent | KeyboardEvent): ContextMenuAnchor | null {
  if (event.defaultPrevented) return null
  if (event instanceof KeyboardEvent && (
    (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))
    || event.repeat || event.ctrlKey || event.metaKey || event.altKey || isImeComposingKeydown(event)
  )) return null
  if (!(event.target instanceof Element)) return null
  const target = event.target.closest<HTMLElement>('button, a[href]') ?? event.target
  if (!(target instanceof HTMLElement) || !target.closest('.conversation-list')
    || target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]')) return null
  if (event instanceof MouseEvent) return { target, x: event.clientX, y: event.clientY }
  const rect = target.getBoundingClientRect()
  return { target, x: rect.left, y: rect.bottom }
}

export function selectedConversationText(anchor: ContextMenuAnchor, keyboard: boolean): string {
  const selection = window.getSelection()
  const list = anchor.target.closest('.conversation-list')
  if (!selection?.rangeCount || selection.isCollapsed || !list?.contains(selection.anchorNode)
    || !list.contains(selection.focusNode)) return ''
  const range = selection.getRangeAt(0)
  if (!range.intersectsNode(anchor.target)) return ''
  if (!keyboard && !Array.from(range.getClientRects()).some(rect =>
    anchor.x >= rect.left && anchor.x <= rect.right && anchor.y >= rect.top && anchor.y <= rect.bottom,
  )) return ''
  return selection.toString()
}
