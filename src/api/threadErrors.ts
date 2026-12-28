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

function cleanText(value: string): string {
  const text = value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  // Provider errors often put the HTTP status and request ID at the very end.
  if (text.length <= BRIEF_LIMIT) return text
  const suffix = text.slice(-192).replace(/^[\uDC00-\uDFFF]/u, '')
  const prefix = text.slice(0, BRIEF_LIMIT - 192 - 3).replace(/[\uD800-\uDBFF]$/u, '')
  return prefix.trimEnd() + ' … ' + suffix.trimStart()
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

function diagnosticId(value: unknown): string {
  const id = readString(value)
  return /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(id) ? id : ''
}

/** An upstream JSON error may arrive as either the message or the reconnect cause. */
function providerError(value: string) {
  if (!value.startsWith('{') || !value.endsWith('}')) return
  try {
    const envelope = asRecord(JSON.parse(value))
    const message = extractErrorMessage(envelope, '').trim()
    if (!envelope || !message) return
    const error = asRecord(envelope.error) ?? envelope
    return {
      message,
      type: diagnosticId(error.type),
      code: diagnosticId(error.code),
      requestId: diagnosticId(error.request_id) || diagnosticId(envelope.request_id),
    }
  } catch {}
}

export function turnErrorBrief(value: string): string {
  return cleanText(providerError(value.trim())?.message ?? value)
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

export function validHttpStatus(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined
}

/** Distinguish a transport failure with no HTTP response (null) from an unrelated error. */
export function turnErrorHttpStatus(error: UiTurnError): number | null | undefined {
  const info = asRecord(error.codexErrorInfo)
  if (!info) return undefined
  const variant = info.httpConnectionFailed ?? info.responseStreamConnectionFailed
    ?? info.responseStreamDisconnected ?? info.responseTooManyFailedAttempts
  const status = asRecord(variant)?.httpStatusCode
  return status === null ? null : validHttpStatus(status)
}

/** Only supplement the rendered text: a progress notice must still parse as progress. */
export function missingHttpStatus(error: UiTurnError): string {
  const status = turnErrorHttpStatus(error)
  if (status == null) return ''
  const shown = error.message + '\n' + (error.additionalDetails ?? '')
  const statuses = /(?:^|\bhttp(?:\/\d+(?:\.\d+)?)?|\bstatus(?:\s*code)?|\()\s*[:=]?\s*(\d{3})\b/gimu
  for (const match of shown.matchAll(statuses)) {
    if (Number(match[1]) === status) return ''
  }
  return 'HTTP ' + status
}

function readCodexErrorInfo(value: unknown): UiTurnError['codexErrorInfo'] {
  if (typeof value === 'string') return value.trim().slice(0, 160) || undefined
  const record = asRecord(value)
  if (!record) return undefined
  const keys = Object.keys(record)
  if (keys.length !== 1) return undefined
  const key = keys[0]
  const details = asRecord(record[key])
  if (!details) return undefined
  // Live and cached attempts must fingerprint the same public diagnostic.
  if (key === 'activeTurnNotSteerable') {
    const { turnKind } = details
    return turnKind === 'review' || turnKind === 'compact' ? { [key]: { turnKind } } : undefined
  }
  if (key !== 'httpConnectionFailed' && key !== 'responseStreamConnectionFailed'
    && key !== 'responseStreamDisconnected' && key !== 'responseTooManyFailedAttempts') return undefined
  const { httpStatusCode } = details
  if (httpStatusCode !== null && !validHttpStatus(httpStatusCode)) return undefined
  return { [key]: { httpStatusCode } }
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
  const raw = readString(source?.message) || readString(outer?.error) || readString(payload)
  const brief = providerError(raw)
  let message = cleanText(brief?.message ?? raw)

  const turnId = readString(options.turnId) || readString(outer?.turnId)
  const itemId = readString(options.itemId)
  const rawDetails = readString(source?.additionalDetails)
  const cause = providerError(rawDetails)
  let additionalDetails = cleanDetails(cause?.message ?? rawDetails, DETAILS_LIMIT)
  if (!message) {
    const [firstLine, ...rest] = additionalDetails.split('\n')
    message = cleanText(firstLine)
    if (!message) return null
    additionalDetails = rest.join('\n').trim()
  }
  // State promotes the first detail line to the retry cause once output resumes.
  // Keep that line intact and don't turn progress-only messages into failures.
  if ((brief || cause) && (!isRetryStatusMessage(message) || additionalDetails)) {
    const shown = message + '\n' + additionalDetails
    const metadata = new Set<string>()
    for (const entry of [brief, cause]) {
      if (!entry) continue
      const { type, code, requestId } = entry
      if (type && !shown.includes(type)) metadata.add(type)
      if (code && !shown.includes(code)) metadata.add(code)
      if (requestId && !shown.includes(requestId)) metadata.add('request id ' + requestId)
    }
    const line = [...metadata].join(', ')
    if (line && additionalDetails.length + line.length + 1 <= DETAILS_LIMIT) {
      additionalDetails = additionalDetails ? additionalDetails + '\n' + line : line
    }
  }
  const info = readCodexErrorInfo(source?.codexErrorInfo)
  const httpStatusCode = validHttpStatus(source?.httpStatusCode)
  const codexErrorInfo = httpStatusCode && (!info || info === 'other') ? { httpConnectionFailed: { httpStatusCode } } : info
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
