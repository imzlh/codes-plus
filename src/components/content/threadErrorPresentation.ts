import { isCapacityTurnError, isRetryStatusMessage, missingHttpStatus } from '../../api/threadErrors'
import type { UiMessage, UiTurnError } from '../../types/codex'

export type ThreadErrorKind = 'server-overloaded' | 'model-unavailable' | 'generic'
export type ThreadErrorAction = 'retry' | 'select-model' | null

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
  const reconnecting = live && error.willRetry
  // Keep the provider's exact wording when the primary line is localized.
  const cause = error.message !== summary.key && !isRetryStatusMessage(error.message) ? error.message : ''
  const lines = [cause, error.additionalDetails?.trim(), reconnecting && status].filter(Boolean)
  return {
    ...summary,
    suffix: status && !reconnecting ? ' (' + status + ')' : '',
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
