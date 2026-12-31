import { normalizeTurnError } from '../api/threadErrors.js'
import { retryAttemptCause } from '../api/retryAttempt.js'
import type { UiTurnError } from '../types/codex.js'
import { row } from '../utils/sseSnapshots.js'
import { hiddenTurnItem } from './publicItem.js'

const MAX_THREADS = 64
const MAX_ATTEMPTS = 32
const MAX_BYTES = 32 * 1024
const MAX_ID_LENGTH = 256
const MAX_TERMINAL_ERRORS = 32

type Row = Record<string, unknown>
type Attempt = {
  atIso: string
  error: Pick<UiTurnError, 'message' | 'additionalDetails' | 'codexErrorInfo'>
  itemId?: string
  beforeItemId?: string
}
type Entry = { turnId: string; attempt: Attempt; bytes: number }
type TerminalEntry = { turnId: string; error: Attempt['error']; bytes: number }

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_ID_LENGTH && /^[\w.:-]+$/u.test(value)
}

function visible(value: Record<string, unknown>, threadId: string, turnId: string): boolean {
  return !hiddenTurnItem(value) && value.ephemeral !== true
    && (value.threadId == null || value.threadId === threadId) && (value.thread_id == null || value.thread_id === threadId)
    && (value.turnId == null || value.turnId === turnId) && (value.turn_id == null || value.turn_id === turnId)
}

function itemScoped(value: Row): boolean {
  return value.item != null || value.itemId != null || value.item_id != null
}

function enrichFailure<T extends Row>(header: T, terminal: TerminalEntry, threadId: string): T {
  if (!visible(header, threadId, terminal.turnId) || itemScoped(header) || header.willRetry === true
    || typeof header.message !== 'string' || !header.message.trim() || header.error != null) return header
  const current = normalizeTurnError(header)
  const { message, additionalDetails, codexErrorInfo } = terminal.error
  if (!current || current.message !== message
    || current.additionalDetails && additionalDetails && current.additionalDetails !== additionalDetails
    || current.codexErrorInfo && codexErrorInfo && JSON.stringify(current.codexErrorInfo) !== JSON.stringify(codexErrorInfo)) return header
  const fillDetails = additionalDetails && !current.additionalDetails && (header.additionalDetails == null
    || typeof header.additionalDetails === 'string' && !header.additionalDetails.trim())
  const fillInfo = codexErrorInfo && !current.codexErrorInfo && header.codexErrorInfo == null
  if (!fillDetails && !fillInfo) return header
  return { ...header, ...(fillDetails ? { additionalDetails } : {}), ...(fillInfo ? { codexErrorInfo } : {}) }
}

// Codex persists the terminal failure but not the preceding error notifications.
// Keep only their public diagnostics, independent of the high-volume token ring.
export class TurnRetryHistory {
  private readonly threads = new Map<string, Entry[]>()
  private readonly terminalErrors = new Map<string, TerminalEntry[]>()
  private readonly lastEventAtByThread = new Map<string, number>()

  clear(threadId?: string): void {
    if (threadId) {
      this.threads.delete(threadId)
      this.terminalErrors.delete(threadId)
      this.lastEventAtByThread.delete(threadId)
    } else {
      this.threads.clear()
      this.terminalErrors.clear()
      this.lastEventAtByThread.clear()
    }
  }

  record(threadId: string, params: Record<string, unknown> | null): string | undefined {
    if (!params || typeof params.willRetry !== 'boolean' || !validId(threadId) || params.threadId !== threadId) return
    const { turnId, itemId } = params
    const error = row(params.error)
    if (!validId(turnId) || !error || !visible(params, threadId, turnId) || !visible(error, threadId, turnId)) return
    const turn = row(params.turn)
    const item = row(params.item)
    if (turn && (turn.id !== turnId || !visible(turn, threadId, turnId))) return
    if (item && !visible(item, threadId, turnId)) return
    if (!params.willRetry && (itemScoped(params) || itemScoped(error) || error.willRetry === true
      || typeof error.message !== 'string' || !error.message.trim())) return
    const normalized = normalizeTurnError({
      message: error.message, additionalDetails: error.additionalDetails, codexErrorInfo: error.codexErrorInfo,
      httpStatusCode: error.httpStatusCode,
    }, { willRetry: params.willRetry })
    if (!normalized) return
    if (!params.willRetry) {
      this.recordTerminalError(threadId, turnId, normalized)
      return
    }
    const atIso = this.nextEventTime(threadId)
    if (!retryAttemptCause(normalized)) return atIso

    const entries = this.threads.get(threadId) ?? []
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

  private nextEventTime(threadId: string): string {
    const atMs = Math.max(Date.now(), (this.lastEventAtByThread.get(threadId) ?? 0) + 1)
    this.lastEventAtByThread.delete(threadId)
    this.lastEventAtByThread.set(threadId, atMs)
    if (this.lastEventAtByThread.size > MAX_THREADS) this.lastEventAtByThread.delete(this.lastEventAtByThread.keys().next().value!)
    return new Date(atMs).toISOString()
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
    const entries = this.threads.get(threadId) ?? []
    const terminals = this.terminalErrors.get(threadId) ?? []
    if (!entries.length && !terminals.length) return result
    const page = row(result)
    const thread = row(page?.thread)
    if (!thread || thread.id !== threadId || thread.ephemeral || thread.hidden || !Array.isArray(thread.turns)) return result
    const turns = thread.turns.map(value => {
      const turn = row(value)
      if (!turn || !validId(turn.id) || !visible(turn, threadId, turn.id)
        || turn.id === activeTurnId || turn.id === thread.activeTurnId || turn.id === thread.active_turn_id
        || (turn.status !== 'completed' && turn.status !== 'failed' && turn.status !== 'interrupted')) return value
      const header = turn.status === 'failed' && row(turn.error)
      const terminal = header && terminals.find(entry => entry.turnId === turn.id)
      const error = header && terminal ? enrichFailure(header, terminal, threadId) : turn.error
      const next = error === turn.error ? turn : { ...turn, error }
      const attempts = entries.filter(entry => entry.turnId === turn.id).map(entry => entry.attempt)
      return attempts.length ? { ...next, codesRetryAttempts: attempts } : next
    })
    return { ...page, thread: { ...thread, turns } }
  }

  private recordTerminalError(threadId: string, turnId: string, normalized: UiTurnError): void {
    const entries = this.terminalErrors.get(threadId) ?? []
    const existingIndex = entries.findIndex(entry => entry.turnId === turnId)
    const previous = existingIndex >= 0 ? entries.splice(existingIndex, 1)[0] : undefined
    const { message, additionalDetails, codexErrorInfo } = normalized
    const error = { message, additionalDetails, codexErrorInfo }
    const merged = previous ? enrichFailure(error, previous, threadId) : error
    const bytes = Buffer.byteLength(JSON.stringify({ turnId, error: merged })) + 16
    entries.push({ turnId, error: merged, bytes })
    let total = entries.reduce((sum, entry) => sum + entry.bytes, 0)
    while (entries.length > MAX_TERMINAL_ERRORS || total > MAX_BYTES) total -= entries.shift()!.bytes
    this.terminalErrors.delete(threadId)
    this.terminalErrors.set(threadId, entries)
    if (this.terminalErrors.size > MAX_THREADS) this.terminalErrors.delete(this.terminalErrors.keys().next().value!)
  }
}
