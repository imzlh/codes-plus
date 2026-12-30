import type { UiTurnError } from '../types/codex'
import { normalizeTurnError, turnErrorHttpStatus, validHttpStatus } from './threadErrors'

const transientInfo = new Set([
  'rateLimitExceeded', 'serverOverloaded', 'policyCapacityUnavailable', 'internalServerError', 'flexUnavailable',
  'network', 'timeout', 'transport', 'connection', 'disconnected',
])

function isTransientStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599)
}

export function goalAutoRetryDelayMs(failure: UiTurnError | null, retryIndex: number): number {
  let delay = Math.min(60_000, 750 * 2 ** retryIndex)
  if (!failure) return delay
  const now = Date.now()
  // A turn/start exception may flatten header lines into the error message.
  const diagnostic = failure.message + '\n' + (failure.additionalDetails ?? '')
  const hint = /\bretry-after\s*:\s*(\d+(?:\.\d+)?|[a-z]{3}, \d{2} [a-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT)\b/iu.exec(diagnostic)?.[1]
  if (hint) {
    const headerDelay = hint.includes(',') ? Date.parse(hint) - now : Math.ceil(Number(hint) * 1000)
    if (Number.isSafeInteger(headerDelay)) delay = Math.max(delay, headerDelay)
  }
  // For a 429, Codex can replace Retry-After with an absolute UTC timestamp.
  const native = /\btry again at (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC\b/iu.exec(diagnostic)
  if (native) {
    const retryAt = Date.parse(native[1] + 'T' + native[2] + 'Z')
    if (Number.isFinite(retryAt)) delay = Math.max(delay, retryAt - now)
  }
  return delay
}

// 429 also covers hard account limits. Replaying the same input cannot fix those.
function needsUserAction(text: string): boolean {
  return /active writer|writer conflict|permission|forbidden|unauthori[sz]ed|authentication|invalid.*(?:key|request|parameter)|bad request|precondition|failed to validate/iu.test(text)
    || /quota|budget|(?:usage|spend|billing|context(?: window)?)[_ -]limit|context window exceeded|insufficient[_ -]credits/iu.test(text)
    || /model (?:is )?(?:not supported|not found|unsupported|does not exist)|(?:policy|hook) (?:violation|denied)|sandbox|abort(?:ed)?|cancel(?:l?ed)?/iu.test(text)
}

/** Diagnostic identifiers are opaque metadata, not retry reasons. Only omit
 * complete labelled values; ambiguous prose and semantic error fields stay. */
function withoutDiagnosticIds(text: string): string {
  return text.replace(
    /(^|[^a-z0-9_-])(["']?)((?:x[-_])?(?:request|correlation)(?:[ \t]+|[_-])?id)\2([ \t]*[:=][ \t]*|[ \t]+)(?:(["'`])([a-z0-9][a-z0-9_.:-]{0,127})\5|([a-z0-9][a-z0-9_.:-]{0,127}))(?=[ \t]*(?:$|[,;)}\]\r\n]))/gimu,
    (match, prefix, labelQuote, label, separator, valueQuote, _quotedValue, plainValue) => {
      // Whitespace prose such as “request id cancelled” is ambiguous unless
      // the value has machine structure. Quoted or key/value fields are clear.
      if (!/[:=]/u.test(separator) && !valueQuote
        && !/[0-9]|[a-z0-9][_.:-][a-z0-9]/iu.test(plainValue)) return match
      return prefix + labelQuote + label + labelQuote + separator
    },
  )
}

export function isGoalAutoRetryableError(failure: UiTurnError | null): boolean {
  if (!failure || failure.willRetry || failure.itemId || !failure.message.trim()) return false
  const text = withoutDiagnosticIds(failure.message + '\n' + (failure.additionalDetails ?? ''))
  if (needsUserAction(text)) return false

  // A known app-server error takes precedence over arbitrary words in its details.
  const info = failure.codexErrorInfo
  if (typeof info === 'string' && info !== 'other') return transientInfo.has(info)
  const status = turnErrorHttpStatus(failure)
  if (typeof status === 'number') return isTransientStatus(status)
  if (typeof info === 'object' && status === undefined) return false

  // Some providers include the HTTP status only in their diagnostic. Avoid
  // matching arbitrary numbers such as request IDs and token counts.
  const reported = /(?:^|\bhttp(?:\/\d+(?:\.\d+)?)?|\bstatus(?:\s*code)?|\()\s*[:=]?\s*([45]\d\d)\b/imu.exec(text)
  if (reported) return isTransientStatus(Number(reported[1]))
  return status === null
    || /rate[_ -]?limit|too many requests|capacity|overloaded|temporar(?:y|ily)|(?:service|upstream|provider) unavailable|bad gateway|server[_ -]error/iu.test(text)
    || /timeout|timed out|network|connection|transport|disconnected|failed to fetch|socket hang up|ECONNRESET|ETIMEDOUT/iu.test(text)
}

/** Classify a failed turn/start with the same policy as terminal SSE errors. */
export function startFailureForGoalAutoRetry(cause: unknown): UiTurnError | null {
  const record = (cause && typeof cause === 'object' ? cause : {}) as Record<string, unknown>
  // dispatchRpc maps all app-server exceptions to 502, including invalid
  // params and missing threads. This wrapper alone is not a provider outage.
  const bridgeError = record.code === 'rpc_error' && record.status === 502
  const status = validHttpStatus(record.httpStatusCode) ?? (bridgeError ? undefined : validHttpStatus(record.status))
  const failure = normalizeTurnError(cause) ?? (status ? normalizeTurnError('HTTP ' + status) : null)
  if (!failure) return null
  if (status && (!failure.codexErrorInfo || failure.codexErrorInfo === 'other')) {
    failure.codexErrorInfo = { httpConnectionFailed: { httpStatusCode: status } }
  } else if (!failure.codexErrorInfo && record.code === 'network_error') {
    failure.codexErrorInfo = 'network'
  }
  return isGoalAutoRetryableError(failure) ? failure : null
}
