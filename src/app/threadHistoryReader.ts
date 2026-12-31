import { getOlderThreadMessages, getThreadDetail, type ThreadTurnPage } from '../api/codexGateway'
import { projectGoalRetryMessages } from '../composables/goalRetryHistory'
import type { UiMessage } from '../types/codex'
import { MAX_GOAL_RETRY_LINKS, normalizeGoalRetryLinks, type GoalRetryLink } from '../types/goalRetryLinks'
import { transcriptItemKey } from '../utils/turnActivity'

export type ThreadHistorySnapshot = {
  threadId?: string
  messages: readonly UiMessage[]
  hasMoreOlder: boolean
  turnIndexByTurnId?: Record<string, number>
}

export type ThreadHistoryOptions = {
  signal?: AbortSignal
  snapshot?: ThreadHistorySnapshot
}

type HistoryPage = ThreadHistorySnapshot & Pick<ThreadTurnPage, 'goalRetryLinks'>

type ThreadHistory = {
  messages: UiMessage[]
  turnIndexByTurnId: Record<string, number>
  goalRetryLinks?: GoalRetryLink[]
}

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

function oldestTurn(page: HistoryPage): { id: string; index?: number } | undefined {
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

export async function readThreadHistory(threadId: string, options: ThreadHistoryOptions = {}): Promise<ThreadHistory> {
  const id = threadId.trim()
  const { signal, snapshot } = options
  if (!id || (snapshot?.threadId !== undefined && snapshot.threadId.trim() !== id)) {
    throw new Error('The conversation is no longer available.')
  }
  assertNotAborted(signal)
  const pages: UiMessage[][] = []
  const indices = new Map<string, number>()
  const visited = new Set<string>()
  const links = new Map<string, GoalRetryLink>()
  let hasLinks = false
  let ambiguous = false
  let page: HistoryPage = snapshot ?? await readPage(() => getThreadDetail(id), signal)
  let before: ReturnType<typeof oldestTurn>
  while (true) {
    assertNotAborted(signal)
    const cursor = oldestTurn(page)
    if (before && (!cursor || visited.has(cursor.id) || (before.index !== undefined && cursor.index !== undefined && cursor.index >= before.index))) {
      throw new Error(INCOMPLETE_HISTORY)
    }
    pages.push(copyMessages(page.messages))
    for (const [turnId, index] of Object.entries(page.turnIndexByTurnId ?? {})) {
      if (!turnId.trim() || !Number.isSafeInteger(index) || index < 0) continue
      if (!indices.has(turnId)) indices.set(turnId, index)
      else if (indices.get(turnId) !== index) ambiguous = true
    }
    if (!ambiguous && page.goalRetryLinks !== undefined) {
      const incoming = normalizeGoalRetryLinks(page.goalRetryLinks)
      if (!incoming) ambiguous = true
      else {
        hasLinks = true
        for (const link of incoming) {
          links.set(link.failedTurnId + ':' + link.resumedTurnId, link)
          if (links.size > MAX_GOAL_RETRY_LINKS) {
            ambiguous = true
            break
          }
        }
      }
    }
    if (!page.hasMoreOlder) break
    if (!cursor || visited.has(cursor.id)) throw new Error(INCOMPLETE_HISTORY)
    visited.add(cursor.id)
    before = cursor
    page = await readPage(() => getOlderThreadMessages(id, cursor.id), signal)
  }
  assertNotAborted(signal)
  const messages = uniqueMessages(pages)
  for (const { turnId, turnIndex } of messages) {
    if (!turnId?.trim() || turnIndex === undefined || !Number.isSafeInteger(turnIndex) || turnIndex < 0) continue
    if (!indices.has(turnId)) indices.set(turnId, turnIndex)
    else if (indices.get(turnId) !== turnIndex) ambiguous = true
  }
  const goalRetryLinks = hasLinks && !ambiguous ? normalizeGoalRetryLinks([...links.values()]) : undefined
  const turnIndexByTurnId = Object.fromEntries(indices)
  // A failed attempt and its confirmed successor can be on different pages.
  // Project only after joining all pages, just as the open thread does.
  return {
    messages: goalRetryLinks?.length ? projectGoalRetryMessages(messages, goalRetryLinks, turnIndexByTurnId) : messages,
    turnIndexByTurnId,
    ...(goalRetryLinks ? { goalRetryLinks } : {}),
  }
}
