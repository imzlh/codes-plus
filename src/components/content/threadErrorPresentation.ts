import { isCapacityTurnError } from '../../api/threadErrors'
import type { UiMessage, UiTurnError } from '../../types/codex'

export type ThreadErrorKind = 'server-overloaded' | 'model-unavailable' | 'generic'
export type ThreadErrorAction = 'retry' | 'select-model' | null

export function classifyThreadError(error: UiTurnError): ThreadErrorKind {
  if (isCapacityTurnError(error)) return 'server-overloaded'
  if (error.codexErrorInfo === 'modelNotFound') return 'model-unavailable'
  return 'generic'
}

export function threadErrorSummaryKey(error: UiTurnError, live: boolean): string {
  const kind = classifyThreadError(error)
  if (live && error.willRetry) {
    if (kind === 'server-overloaded') return 'Server is busy, reconnecting'
    return /^Reconnecting(?:\.\.\.)?(?:\s|$)/u.test(error.message) ? 'Reconnecting' : error.message
  }
  if (kind === 'server-overloaded') return 'Server is busy. Please try again.'
  if (kind === 'model-unavailable') return 'This model isn’t available'
  return error.message
}

export function threadErrorAction(error: UiTurnError, live: boolean, allowRetry = true): ThreadErrorAction {
  if (live || error.willRetry) return null
  const kind = classifyThreadError(error)
  if (kind === 'model-unavailable') return 'select-model'
  if (kind === 'server-overloaded' && allowRetry) return 'retry'
  return null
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
