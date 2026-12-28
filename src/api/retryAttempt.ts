import type { UiMessage, UiTurnError } from '../types/codex'
import { findFinalAnswerIndex } from '../utils/turnActivity'
import { isRetryStatusMessage, normalizeTurnError, turnErrorAttemptMessage } from './threadErrors'

/** Retain the provider's diagnostic, not a transient progress label. */
export function retryAttemptCause(error: UiTurnError): UiTurnError | null {
  if (!error.willRetry) return null
  if (!isRetryStatusMessage(error.message)) return error

  const lines = (error.additionalDetails ?? '').split('\n').filter(line => !isRetryStatusMessage(line))
  const index = lines.findIndex(line => line.trim())
  if (index < 0) return null
  return {
    ...error,
    message: lines[index].trim(),
    additionalDetails: lines.slice(index + 1).join('\n').trim() || undefined,
  }
}

export function sameTurnErrorDiagnostic(first: UiMessage, second: UiMessage): boolean {
  return first.messageType === 'turnError' && second.messageType === 'turnError'
    && first.turnId === second.turnId
    && first.text === second.text
    && first.turnError?.additionalDetails === second.turnError?.additionalDetails
    && JSON.stringify(first.turnError?.codexErrorInfo) === JSON.stringify(second.turnError?.codexErrorInfo)
    && (!first.turnError?.itemId || !second.turnError?.itemId || first.turnError.itemId === second.turnError.itemId)
}

/** Merge a settled turn's bounded bridge history before grouping its work. */
export function insertRetryAttempts(messages: UiMessage[], entries: unknown[], turnId: string, turnIndex: number, completed: boolean): void {
  const attempts: { row: UiMessage; beforeItemId?: string }[] = []
  const seen = new Set<string>()
  for (const value of entries) {
    if (!value || typeof value !== 'object') continue
    const { atIso, error, itemId, beforeItemId } = value as Record<string, unknown>
    if (typeof atIso !== 'string' || !/^\d{4}-\d{2}-\d{2}T/u.test(atIso) || !Number.isFinite(Date.parse(atIso))
      || !error || typeof error !== 'object' || Array.isArray(error)) continue
    const { message, additionalDetails, codexErrorInfo } = error as Record<string, unknown>
    const normalized = normalizeTurnError({ message, additionalDetails, codexErrorInfo }, {
      turnId, itemId: typeof itemId === 'string' ? itemId : undefined, willRetry: true,
    })
    const cause = normalized && retryAttemptCause(normalized)
    if (!cause) continue
    const row = turnErrorAttemptMessage(cause, atIso, turnIndex)
    if (seen.has(row.id)) continue
    seen.add(row.id)
    attempts.push({ row, beforeItemId: typeof beforeItemId === 'string' ? beforeItemId : undefined })
  }
  if (!attempts.length) return

  const last = messages.at(-1)
  const terminal = last?.turnError?.willRetry === false ? last : undefined
  const answer = findFinalAnswerIndex(messages)
  let position = messages.length - (terminal ? 1 : 0)
  const fallback = answer >= 0 && (completed || messages[answer].phase === 'final_answer') ? answer : position
  // Walk backwards: an unanchored retry must also precede any later retry
  // whose next visible item was a steer, tool, or commentary message.
  const positions = new Map(messages.map((row, index) => [row.id, index]))
  for (let index = attempts.length - 1; index >= 0; index--) {
    const { row, beforeItemId } = attempts[index]
    const anchor = beforeItemId ? positions.get(beforeItemId) : undefined
    position = Math.min(position, anchor ?? fallback)
    if (terminal && index === attempts.length - 1 && position === messages.length - 1 && sameTurnErrorDiagnostic(row, terminal)) {
      messages[position] = { ...terminal, id: row.id, sentAtIso: row.sentAtIso }
    } else {
      messages.splice(position, 0, row)
    }
  }
}
