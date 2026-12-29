import { getOlderThreadMessages, getThreadDetail, type ThreadTurnPage } from '../api/codexGateway'
import type { UiMessage, UiMessageImage, UiThread } from '../types/codex'
import { readPlanMarkdown } from '../components/content/threadPlanUtils'
import { transcriptItemKey } from '../utils/turnActivity'

export type ThreadClipboardSnapshot = {
  threadId?: string
  messages: readonly UiMessage[]
  hasMoreOlder: boolean
}

export type ThreadClipboardOptions = {
  signal?: AbortSignal
  snapshot?: ThreadClipboardSnapshot
}

type ClipboardPage = Pick<ThreadTurnPage, 'messages' | 'hasMoreOlder'>
  & Partial<Pick<ThreadTurnPage, 'turnIndexByTurnId' | 'startTurnIndex'>>

const INCOMPLETE_HISTORY = 'Could not read the full conversation history.'

function assertNotAborted(signal?: AbortSignal): void {
  signal?.throwIfAborted()
}

/** The gateway does not cancel an already dispatched RPC. Stop this action
 * immediately on cancellation, and do not schedule the remaining pages. */
function readPage(read: () => Promise<ThreadTurnPage>, signal?: AbortSignal): Promise<ThreadTurnPage> {
  assertNotAborted(signal)
  if (!signal) return read()
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'))
    signal.addEventListener('abort', onAbort, { once: true })
    Promise.resolve().then(() => {
      assertNotAborted(signal)
      return read()
    }).then(page => {
      signal.removeEventListener('abort', onAbort)
      if (signal.aborted) onAbort()
      else resolve(page)
    }, error => {
      signal.removeEventListener('abort', onAbort)
      reject(error)
    })
  })
}

function copyMessages(messages: readonly UiMessage[]): UiMessage[] {
  return messages.map(message => ({
    ...message,
    ...(message.images ? { images: [...message.images] } : {}),
    ...(message.fileAttachments ? { fileAttachments: message.fileAttachments.map(file => ({ ...file })) } : {}),
    ...(message.skills ? { skills: message.skills.map(skill => ({ ...skill })) } : {}),
    ...(message.plan ? { plan: { ...message.plan, steps: message.plan.steps.map(step => ({ ...step })) } } : {}),
  }))
}

function oldestTurn(page: ClipboardPage): { id: string; index?: number } | undefined {
  let oldest: { id: string; index?: number } | undefined
  for (const [rawId, index] of Object.entries(page.turnIndexByTurnId ?? {})) {
    const id = rawId.trim()
    if (!id || !Number.isSafeInteger(index) || index < 0) continue
    if (!oldest || oldest.index === undefined || index < oldest.index) oldest = { id, index }
  }
  if (oldest) return oldest
  for (const message of page.messages) {
    const id = message.turnId?.trim()
    if (!id) continue
    const index = Number.isSafeInteger(message.turnIndex) && message.turnIndex! >= 0 ? message.turnIndex : undefined
    if (!oldest) oldest = { id, index }
    else if (index !== undefined && oldest.index !== undefined && index < oldest.index) oldest = { id, index }
  }
  return oldest
}

function uniqueMessages(pagesNewestFirst: readonly UiMessage[][]): UiMessage[] {
  const messages: UiMessage[] = []
  const positions = new Map<string, number>()
  for (let page = pagesNewestFirst.length - 1; page >= 0; page--) {
    for (const message of pagesNewestFirst[page]) {
      // Anonymous records and unscoped IDs cannot safely be deduplicated. A
      // replay updates its original position rather than crossing a steer.
      const identified = Boolean(message.id.trim())
        && Boolean(message.turnId?.trim() || Number.isSafeInteger(message.turnIndex))
      const key = identified ? transcriptItemKey(message) : ''
      const previous = key ? positions.get(key) : undefined
      if (previous !== undefined) messages[previous] = message
      else {
        if (key) positions.set(key, messages.length)
        messages.push(message)
      }
    }
  }
  return messages
}

/** Explicit clipboard copy is separate from detailed export: load the missing
 * conversation pages, but never select/resume a thread or hydrate binary/tool
 * results. Gateway page readers validate the requested thread owner. */
export async function readThreadClipboardMarkdown(
  thread: Pick<UiThread, 'id' | 'title'>,
  options: ThreadClipboardOptions = {},
): Promise<string> {
  const id = thread.id.trim()
  if (!id || (options.snapshot?.threadId !== undefined && options.snapshot.threadId.trim() !== id)) {
    throw new Error('The conversation is no longer available.')
  }
  const { signal, snapshot } = options
  assertNotAborted(signal)
  let page: ClipboardPage = snapshot
    ? { messages: copyMessages(snapshot.messages), hasMoreOlder: snapshot.hasMoreOlder }
    : await readPage(() => getThreadDetail(id), signal)
  const pages = [copyMessages(page.messages)]
  const visited = new Set<string>()

  while (page.hasMoreOlder) {
    assertNotAborted(signal)
    const cursor = oldestTurn(page)
    if (!cursor || visited.has(cursor.id)) throw new Error(INCOMPLETE_HISTORY)
    visited.add(cursor.id)
    const older = await readPage(() => getOlderThreadMessages(id, cursor.id), signal)
    assertNotAborted(signal)
    const next = oldestTurn(older)
    // The server returns an empty terminal page when a saved beforeTurnId no
    // longer exists. Genuine empty turns still have cursor metadata, so an
    // absent/repeated cursor must fail rather than copy a history fragment.
    if (!next || visited.has(next.id)) throw new Error(INCOMPLETE_HISTORY)
    if (next && cursor.index !== undefined && next.index !== undefined && next.index >= cursor.index) {
      throw new Error(INCOMPLETE_HISTORY)
    }
    if (next?.id === cursor.id) throw new Error(INCOMPLETE_HISTORY)
    pages.push(copyMessages(older.messages))
    page = older
  }

  assertNotAborted(signal)
  return buildThreadClipboardMarkdown(thread, uniqueMessages(pages))
}

function isPublicConversationMessage(message: UiMessage): boolean {
  if (message.isUnhandled || message.phase === 'analysis' || message.phase === 'reasoning') return false
  const type = message.messageType ?? ''
  if (message.role === 'system') return type === 'imageGeneration' && message.generatedImageRef === true
  if (message.role === 'user') return !type || /^userMessage(?:\.|$)/u.test(type)
  if (message.role !== 'assistant') return false
  if (message.generatedImage || message.generatedImageRef) return true
  if (message.commandExecution || message.toolCall) return false
  if (type === 'plan' || type === 'plan.live') return message.plan?.presentation !== 'dock'
  return !type || type === 'agentMessage' || type === 'agentMessage.live'
}

function markdownText(value: string): string {
  return value.replace(/([\\`*_{}\[\]()#+\-.!])/gu, '\\$1')
}

function inlineCode(value: string): string {
  const text = value.replace(/[\r\n]/gu, ' ')
  const ticks = '`'.repeat(Math.max(0, ...Array.from(text.matchAll(/`+/gu), match => match[0].length)) + 1)
  const padding = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ')) ? ' ' : ''
  return ticks + padding + text + padding + ticks
}

function imageReference(image: UiMessageImage, generated: boolean): string {
  if (typeof image !== 'string') return generated ? '[Generated image]' : '[Image attachment]'
  const source = image.trim()
  // Data URLs can contain megabytes of pixels. Blob URLs are only meaningful
  // in their originating page; neither belongs on the text clipboard.
  if (!source || source.length > 2048 || /^(?:data|blob):/iu.test(source)) {
    return generated ? '[Generated image]' : '[Image attachment]'
  }
  return inlineCode(source)
}

/** Public conversation Markdown, with no raw records, hidden reasoning, tool
 * arguments/output, image bytes, or attachment hydration. */
export function buildThreadClipboardMarkdown(
  thread: Pick<UiThread, 'id' | 'title'>,
  messages: readonly UiMessage[],
): string {
  const lines = ['# ' + markdownText(thread.title.trim() || 'Untitled conversation'), '']
  for (const message of messages) {
    if (!isPublicConversationMessage(message)) continue
    const text = message.role === 'system' ? '' : (message.messageType === 'plan' || message.messageType === 'plan.live')
      ? readPlanMarkdown(message) : message.text.trim()
    const files = message.role === 'system' ? [] : message.fileAttachments ?? []
    const skills = message.role === 'system' ? [] : message.skills ?? []
    const images = message.images ?? []
    if (!text && !files.length && !skills.length && !images.length && !message.generatedImageRef) continue
    lines.push(message.role === 'user' ? '## User' : '## Assistant', '')
    if (text) lines.push(text, '')
    if (files.length) {
      lines.push('Files:')
      for (const file of files) {
        const name = file.label.trim()
        lines.push('- ' + (name ? markdownText(name) + ': ' : '') + inlineCode(file.path))
      }
      lines.push('')
    }
    if (skills.length) {
      lines.push('Skills:')
      for (const skill of skills) lines.push('- ' + markdownText(skill.name) + ': ' + inlineCode(skill.path))
      lines.push('')
    }
    if (images.length || message.generatedImageRef) {
      lines.push('Images:')
      for (const image of images) lines.push('- ' + imageReference(image, Boolean(message.generatedImage || message.generatedImageRef)))
      if (!images.length) lines.push('- [Generated image]')
      lines.push('')
    }
  }
  return lines.join('\n').trimEnd() + '\n'
}
