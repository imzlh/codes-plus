import { isGoalAutoRetryableError } from '../../api/goalAutoRetryErrors'
import { isCapacityTurnError, isRetryStatusMessage, missingHttpStatus, turnErrorHttpStatus } from '../../api/threadErrors'
import { isStepModelSwitchingDisabledError } from '../../api/turnSettings'
import type { UiMessage, UiTurnError } from '../../types/codex'

export type ThreadErrorKind = 'server-overloaded' | 'model-unavailable' | 'generic'
export type ThreadErrorAction = 'retry' | 'select-model' | null

const rateLimitSummary = 'Too many requests. Try again later.'
const stepModelSwitchingDisabledSummary = 'This turn can’t change model settings'

function isTemporaryRateLimit(error: UiTurnError): boolean {
  const status = turnErrorHttpStatus(error)
  // A flattened start error can lack structured HTTP metadata. Only inspect
  // its primary message: previous attempts in the details may have other codes.
  const rateLimited = status === 429 || (status === undefined && (error.codexErrorInfo === 'rateLimitExceeded'
    || /(?:^|\bhttp\s+|\bstatus:\s*)429\b/iu.test(error.message)))
  // A hard account or budget limit can also have status 429.
  return rateLimited && isGoalAutoRetryableError(error)
}

export function classifyThreadError(error: UiTurnError): ThreadErrorKind {
  if (isCapacityTurnError(error)) return 'server-overloaded'
  if (error.codexErrorInfo === 'modelNotFound') return 'model-unavailable'
  return 'generic'
}

export function threadErrorSummary(error: UiTurnError, live: boolean): { key: string; progress?: string } {
  const kind = classifyThreadError(error)
  if (live && error.willRetry) {
    const progress = /^Reconnecting(?:\.\.\.)?\s+(\d+\/\d+)$/u.exec(error.message)?.[1]
    if (kind === 'server-overloaded') return { key: 'Server is busy, reconnecting', progress }
    return progress ? { key: 'Reconnecting', progress } : { key: error.message }
  }
  // Desktop displays the actual failure even for a capacity retry. The busy
  // label belongs only to the active reconnect indicator.
  if (!error.willRetry && kind === 'model-unavailable') return { key: 'This model isn’t available' }
  if (!error.willRetry && isStepModelSwitchingDisabledError(error.message)) return { key: stepModelSwitchingDisabledSummary }
  if (!error.willRetry && kind === 'generic' && isTemporaryRateLimit(error)) return { key: rateLimitSummary }
  return { key: error.message }
}

export function threadErrorAction(error: UiTurnError, live: boolean, allowRetry = true): ThreadErrorAction {
  if (live || error.willRetry) return null
  const kind = classifyThreadError(error)
  if (kind === 'model-unavailable') return 'select-model'
  if (kind === 'server-overloaded' && allowRetry) return 'retry'
  return null
}

export function threadErrorDisplay(error: UiTurnError, live: boolean) {
  const summary = threadErrorSummary(error, live)
  const status = missingHttpStatus(error)
  // A numbered history always needs a complete last record, even if the
  // heading itself is the error. A live countdown is never a diagnostic.
  if (error.previousAttempts?.length) {
    const lines = [!error.willRetry && error.message, status, error.additionalDetails?.trim()].filter(Boolean)
    const current = [...new Set(lines)].join('\n')
    return { ...summary, suffix: '', details: [...error.previousAttempts, current].filter(Boolean) }
  }
  const statusInDetails = (live && error.willRetry) || summary.key === rateLimitSummary
  const cause = error.message !== summary.key && !isRetryStatusMessage(error.message) ? error.message : ''
  const lines = [cause, error.additionalDetails?.trim(), statusInDetails && status].filter(Boolean)
  return {
    ...summary,
    suffix: status && !statusInDetails ? ' (' + status + ')' : '',
    details: [...new Set(lines)].join('\n'),
  }
}

export function retryablePrompt(messages: readonly UiMessage[]): UiMessage | undefined {
  const last = messages.at(-1)
  if (!last?.turnId || last.messageType !== 'turnError' || !last.turnError
    || last.turnError.willRetry || !isCapacityTurnError(last.turnError)) return
  if (messages.some(message => message.turnIndex !== undefined && last.turnIndex !== undefined && message.turnIndex > last.turnIndex)) return
  return messages.find(message => message.role === 'user' && message.turnId === last.turnId
    && message.messageType === 'userMessage' && !message.automation && !message.isUnhandled
    && (message.text.trim() || message.images?.length || message.fileAttachments?.length))
}
