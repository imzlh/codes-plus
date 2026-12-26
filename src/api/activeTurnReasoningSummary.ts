import type { ThreadReadResponse } from './appServerDtos'
import { publicReasoningSummary } from '../utils/turnActivity'

/**
 * Read the user-facing summary for the currently active reasoning item.
 *
 * Reasoning items are intentionally omitted from the normal transcript because
 * their `content` can contain private chain-of-thought. The app-server's
 * `summary` field is the public progress channel, so this helper only reads the
 * last summary entry when the active turn still ends in a reasoning item. A
 * later tool call or assistant message closes that reasoning state and must not
 * leave an old summary visible.
 */
export function readActiveTurnReasoningSummary(
  payload: ThreadReadResponse,
  activeTurnId: string,
): string {
  const normalizedTurnId = activeTurnId.trim()
  if (!normalizedTurnId) return ''

  const turns = Array.isArray(payload.thread.turns) ? payload.thread.turns : []
  const turn = turns.find((candidate) => typeof candidate?.id === 'string' && candidate.id.trim() === normalizedTurnId)
  if (!turn) return ''

  const lastItem = Array.isArray(turn.items) ? turn.items.at(-1) : undefined
  if (!lastItem || lastItem.type !== 'reasoning' || !Array.isArray(lastItem.summary)) return ''
  if ('lastItemId' in turn && turn.lastItemId !== lastItem.id) return ''

  for (let index = lastItem.summary.length - 1; index >= 0; index -= 1) {
    const summary = lastItem.summary[index]
    if (typeof summary !== 'string') continue
    const publicSummary = publicReasoningSummary(summary)
    if (publicSummary) return publicSummary
  }

  return ''
}
