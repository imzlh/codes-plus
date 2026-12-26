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

export function turnErrorBrief(value: string): string {
  let message = value.trim()
  if (message.startsWith('{') && message.endsWith('}')) {
    try {
      message = extractErrorMessage(JSON.parse(message), message).trim() || message
    } catch {}
  }
  return cleanText(message, BRIEF_LIMIT)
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
  const additionalDetails = cleanText(readString(source?.additionalDetails), DETAILS_LIMIT)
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
