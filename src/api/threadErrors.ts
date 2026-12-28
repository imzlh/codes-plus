import type { UiMessage, UiTurnError } from '../types/codex'
import { extractErrorMessage } from './codexErrors'

const BRIEF_LIMIT = 512
const DETAILS_LIMIT = 4096

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function cleanText(value: string, limit: number): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, limit)
    .trim()
}

/** Keep line boundaries in upstream diagnostics; the error card renders them as supplied. */
function cleanDetails(value: string, limit: number): string {
  return value
    .replace(/\r\n?/gu, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, ' ')
    .split('\n')
    .map((line) => line.replace(/[\t ]+/gu, ' ').trim())
    .join('\n')
    .slice(0, limit)
    .trim()
}

export function turnErrorBrief(value: string): string {
  let message = value.trim()
  if (message.startsWith('{') && message.endsWith('}')) {
    try {
      message = extractErrorMessage(JSON.parse(message), message).trim() || message
    } catch {}
  }
  return cleanText(message, BRIEF_LIMIT)
}

/** Status-only retry notices describe the spinner, not another provider failure. */
export function isRetryStatusMessage(value: string): boolean {
  const message = value.trim()
  return /^Reconnecting(?:\.\.\.)?\s+\d+\/\d+$/u.test(message)
    || /^Retrying(?:\.\.\.)?$/u.test(message)
}

export function isCapacityTurnError(error?: UiTurnError | null): boolean {
  const info = error?.codexErrorInfo
  return info === 'serverOverloaded' || info === 'policyCapacityUnavailable'
    || (error?.willRetry === true && typeof info === 'object'
      && asRecord(info?.responseStreamDisconnected)?.httpStatusCode === 429)
}

function readCodexErrorInfo(value: unknown): UiTurnError['codexErrorInfo'] {
  if (typeof value === 'string') return value.trim().slice(0, 160) || undefined
  const record = asRecord(value)
  if (!record) return undefined
  const entries = Object.entries(record)
  if (entries.length !== 1) return undefined
  const [key, details] = entries[0] ?? []
  if (!key || !asRecord(details)) return undefined
  return { [key]: details }
}

export type TurnErrorInput = {
  turnId?: string
  itemId?: string
  willRetry?: boolean
}

/** Project an app-server turn or error notification into a bounded UI value. */
export function normalizeTurnError(payload: unknown, options: TurnErrorInput = {}): UiTurnError | null {
  const outer = asRecord(payload)
  const nested = asRecord(outer?.error)
  const source = nested ?? outer
  const message = turnErrorBrief(readString(source?.message) || readString(outer?.error) || readString(payload))
  if (!message) return null

  const turnId = readString(options.turnId) || readString(outer?.turnId)
  const itemId = readString(options.itemId)
  const additionalDetails = cleanDetails(readString(source?.additionalDetails), DETAILS_LIMIT)
  const codexErrorInfo = readCodexErrorInfo(source?.codexErrorInfo)
  const willRetry = options.willRetry === true || outer?.willRetry === true

  return {
    message,
    ...(turnId ? { turnId } : {}),
    ...(itemId ? { itemId } : {}),
    willRetry,
    ...(codexErrorInfo ? { codexErrorInfo } : {}),
    ...(additionalDetails ? { additionalDetails } : {}),
  }
}

export function turnErrorMessageId(turnId = '', itemId = ''): string {
  const stableTurnId = readString(turnId)
  const stableItemId = readString(itemId)
  if (stableTurnId) return 'turn-error:turn:' + stableTurnId
  return 'turn-error:item:' + (stableItemId || 'unknown')
}

export function turnErrorMessage(error: UiTurnError, turnIndex?: number): UiMessage {
  return {
    id: turnErrorMessageId(error.turnId, error.itemId),
    role: 'system',
    text: error.message,
    messageType: 'turnError',
    turnError: error,
    ...(error.turnId ? { turnId: error.turnId } : {}),
    ...(typeof turnIndex === 'number' ? { turnIndex } : {}),
  }
}

let nextFallbackAttemptOrder = 0

function errorFingerprint(error: UiTurnError): string {
  const value = JSON.stringify([error.message, error.additionalDetails ?? '', error.codexErrorInfo ?? null])
  let first = 0x811c9dc5
  let second = 0x9e3779b9
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    first = Math.imul(first ^ code, 0x01000193)
    second = Math.imul(second ^ code, 0x85ebca6b)
  }
  return (first >>> 0).toString(36) + (second >>> 0).toString(36)
}

/**
 * A retryable upstream failure is an event in its own right. Key it by the
 * bridge event timestamp and full diagnostic so multiple attempts in one turn
 * remain visible while a replay of the same SSE event resolves to the same row.
 */
export function turnErrorAttemptMessage(error: UiTurnError, atIso: string, turnIndex?: number): UiMessage {
  const eventTime = atIso.trim() || 'received-' + (++nextFallbackAttemptOrder)
  const turnKey = error.turnId?.trim() || error.itemId?.trim() || 'unknown'
  const id = [turnKey, eventTime, errorFingerprint(error)].map(encodeURIComponent).join(':')
  return {
    ...turnErrorMessage(error, turnIndex),
    id: 'turn-error:attempt:' + id,
    ...(atIso.trim() ? { sentAtIso: atIso.trim() } : {}),
  }
}
