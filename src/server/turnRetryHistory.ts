import { normalizeTurnError } from '../api/threadErrors.js'
import { retryAttemptCause } from '../api/retryAttempt.js'
import type { UiTurnError } from '../types/codex.js'
import { row } from '../utils/sseSnapshots.js'
import { hiddenTurnItem } from './publicItem.js'

const MAX_THREADS = 64
const MAX_ATTEMPTS = 32
const MAX_BYTES = 32 * 1024
const MAX_ID_LENGTH = 256

type Attempt = {
  atIso: string
  error: Pick<UiTurnError, 'message' | 'additionalDetails' | 'codexErrorInfo'>
  itemId?: string
  beforeItemId?: string
}
type Entry = { turnId: string; attempt: Attempt; bytes: number }

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_ID_LENGTH && /^[\w.:-]+$/u.test(value)
}

function visible(value: Record<string, unknown>, threadId: string, turnId: string): boolean {
  return !hiddenTurnItem(value) && value.ephemeral !== true
    && (value.threadId == null || value.threadId === threadId) && (value.thread_id == null || value.thread_id === threadId)
    && (value.turnId == null || value.turnId === turnId) && (value.turn_id == null || value.turn_id === turnId)
}

// Codex persists the terminal failure but not the preceding error notifications.
// Keep only their public diagnostics, independent of the high-volume token ring.
export class TurnRetryHistory {
  private readonly threads = new Map<string, Entry[]>()

  clear(threadId?: string): void {
    if (threadId) this.threads.delete(threadId)
    else this.threads.clear()
  }

  record(threadId: string, params: Record<string, unknown> | null): string | undefined {
    if (!params || params.willRetry !== true || !validId(threadId) || params.threadId !== threadId) return
    const { turnId, itemId } = params
    const error = row(params.error)
    if (!validId(turnId) || !error || !visible(params, threadId, turnId) || !visible(error, threadId, turnId)) return
    const turn = row(params.turn)
    const item = row(params.item)
    if (turn && (turn.id !== turnId || !visible(turn, threadId, turnId))) return
    if (item && !visible(item, threadId, turnId)) return
    const normalized = normalizeTurnError({
      message: error.message, additionalDetails: error.additionalDetails, codexErrorInfo: error.codexErrorInfo,
    }, { willRetry: true })
    if (!normalized || !retryAttemptCause(normalized)) return

    const entries = this.threads.get(threadId) ?? []
    const previous = entries.at(-1)
    // Time is part of the live and replayed row ID. Two identical causes can
    // arrive together in a single read from the keeper.
    const atIso = new Date(Math.max(Date.now(), previous ? Date.parse(previous.attempt.atIso) + 1 : 0)).toISOString()
    const { message, additionalDetails, codexErrorInfo } = normalized
    const attempt: Attempt = {
      atIso, ...(validId(itemId) ? { itemId } : {}),
      error: { message, ...(additionalDetails ? { additionalDetails } : {}), ...(codexErrorInfo ? { codexErrorInfo } : {}) },
    }
    // Reserve space for the anchor and array framing before retaining this row.
    const bytes = Buffer.byteLength(JSON.stringify(attempt)) + MAX_ID_LENGTH + 32
    entries.push({ turnId, attempt, bytes })
    let total = entries.reduce((sum, entry) => sum + entry.bytes, 0)
    while (entries.length > MAX_ATTEMPTS || total > MAX_BYTES) total -= entries.shift()!.bytes
    this.threads.delete(threadId)
    this.threads.set(threadId, entries)
    if (this.threads.size > MAX_THREADS) this.threads.delete(this.threads.keys().next().value!)
    return atIso
  }

  anchor(threadId: string, turnId: string, item: Record<string, unknown>): void {
    const entries = this.threads.get(threadId)
    if (!entries || !validId(item.id) || !visible(item, threadId, turnId)) return
    for (const entry of entries) {
      if (entry.turnId === turnId && !entry.attempt.beforeItemId) {
        entry.attempt = { ...entry.attempt, beforeItemId: item.id }
      }
    }
  }

  attach(threadId: string, result: unknown, activeTurnId?: string): unknown {
    const entries = this.threads.get(threadId)
    if (!entries) return result
    const page = row(result)
    const thread = row(page?.thread)
    if (!thread || thread.id !== threadId || thread.ephemeral || thread.hidden || !Array.isArray(thread.turns)) return result
    const turns = thread.turns.map(value => {
      const turn = row(value)
      if (!turn || !validId(turn.id) || !visible(turn, threadId, turn.id)
        || turn.id === activeTurnId || turn.id === thread.activeTurnId || turn.id === thread.active_turn_id
        || (turn.status !== 'completed' && turn.status !== 'failed' && turn.status !== 'interrupted')) return value
      const attempts = entries.filter(entry => entry.turnId === turn.id).map(entry => entry.attempt)
      return attempts.length ? { ...turn, codesRetryAttempts: attempts } : value
    })
    return { ...page, thread: { ...thread, turns } }
  }
}
