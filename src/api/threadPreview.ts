import type { UiMessage, UiThread } from '../types/codex'
import { activityTurnKey, isFinalAnswer } from '../utils/turnActivity'
import type { Turn } from './appServerDtos'
import { rpcCall } from './codexRpcClient'
import { normalizeThreadItemV2 } from './normalizers/v2'

const PREVIEW_LIMIT = 64

export function lastThreadReply(messages: UiMessage[]): string {
  let latestTurn = ''
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    const turn = activityTurnKey(message)
    if (message.role === 'user' || (turn && latestTurn && latestTurn !== turn)) break
    if (turn) latestTurn = turn
    if (isFinalAnswer(message)) return message.text.trim()
  }
  return ''
}

async function readThreadPreview(threadId: string): Promise<string> {
  const { data: [turn] } = await rpcCall<{ data: Turn[] }>('thread/turns/list', {
    threadId, limit: 1, sortDirection: 'desc', itemsView: 'summary',
  })
  if (!turn) return ''
  return lastThreadReply(turn.items
    .filter((item) => item.type === 'agentMessage' && typeof item.text === 'string')
    .flatMap(normalizeThreadItemV2))
}

export function createThreadPreviewReader(): (thread: UiThread) => Promise<string> {
  const previews = new Map<string, Promise<string>>()
  return ({ id, updatedAtIso, recencyAtIso, inProgress }) => {
    const key = JSON.stringify([id, updatedAtIso, recencyAtIso, inProgress])
    const cached = previews.get(key)
    if (cached) return cached
    const request = readThreadPreview(id).catch(() => {
      if (previews.get(key) === request) previews.delete(key)
      return ''
    })
    previews.set(key, request)
    if (previews.size > PREVIEW_LIMIT) {
      const oldest = previews.keys().next().value
      if (oldest !== undefined) previews.delete(oldest)
    }
    return request
  }
}
