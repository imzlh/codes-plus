import { describe, expect, it } from 'vitest'
import { classifyThreadError, retryablePrompt, threadErrorAction, threadErrorSummary } from './threadErrorPresentation'
import type { UiMessage, UiTurnError } from '../../types/codex'

const error = (overrides: Partial<UiTurnError> = {}): UiTurnError => ({
  message: 'The request failed',
  willRetry: false,
  ...overrides,
})

describe('thread error presentation', () => {
  it('maps capacity errors to a retry row and friendly summary', () => {
    const value = error({ codexErrorInfo: 'serverOverloaded' })
    expect(classifyThreadError(value)).toBe('server-overloaded')
    expect(threadErrorSummary(value, false).key).toBe('Server is busy. Please try again.')
    expect(threadErrorAction(value, false)).toBe('retry')
  })

  it('maps model errors to a model picker action', () => {
    const value = error({ message: 'The request failed', codexErrorInfo: 'modelNotFound' })
    expect(classifyThreadError(value)).toBe('model-unavailable')
    expect(threadErrorSummary(value, false).key).toBe('This model isn’t available')
    expect(threadErrorAction(value, false)).toBe('select-model')
  })

  it('keeps transient retries additive and actionless', () => {
    const value = error({ codexErrorInfo: 'serverOverloaded', willRetry: true })
    expect(threadErrorSummary(value, true)).toEqual({ key: 'Server is busy, reconnecting' })
    expect(threadErrorAction(value, true)).toBeNull()
  })

  it('keeps the original message for a retry attempt once it enters transcript history', () => {
    const value = error({ message: 'Selected model is at capacity. Try again later.', willRetry: true })
    expect(threadErrorSummary(value, false)).toEqual({ key: value.message })
  })

  it('keeps the attempt count separate from the translated status and preserves non-progress messages', () => {
    const retry = error({ message: 'Reconnecting 1/5', willRetry: true })
    expect(threadErrorSummary(retry, true)).toEqual({ key: 'Reconnecting', progress: '1/5' })
    const busy = { ...retry, message: 'Reconnecting... 2/5', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } } }
    expect(threadErrorSummary(busy, true)).toEqual({ key: 'Server is busy, reconnecting', progress: '2/5' })
    const other = { ...retry, message: 'Reconnecting after a timeout' }
    expect(threadErrorSummary(other, true)).toEqual({ key: other.message })
    expect(threadErrorSummary({ ...retry, willRetry: false }, false)).toEqual({ key: retry.message })
  })

  it('hides retry actions on older capacity errors', () => {
    const value = error({ codexErrorInfo: 'policyCapacityUnavailable' })
    expect(threadErrorAction(value, false, false)).toBeNull()
  })

  it('reserves the busy reconnect label for a stream disconnection with HTTP 429', () => {
    const disconnected = { responseStreamDisconnected: { httpStatusCode: 429 } }
    expect(classifyThreadError(error({ willRetry: true, codexErrorInfo: disconnected }))).toBe('server-overloaded')
    expect(classifyThreadError(error({ codexErrorInfo: disconnected }))).toBe('generic')
    expect(classifyThreadError(error({ willRetry: true, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 504, id: 429 } } }))).toBe('generic')
    expect(classifyThreadError(error({ message: 'Disk capacity is low' }))).toBe('generic')
  })

  it('offers retry only for an actual prompt in the latest failed turn', () => {
    const prompt: UiMessage = { role: 'user', id: 'u', text: 'run', messageType: 'userMessage', turnId: 'turn', turnIndex: 1 }
    const failure: UiMessage = { role: 'system', id: 'e', text: 'busy', messageType: 'turnError', turnId: 'turn', turnIndex: 1,
      turnError: error({ turnId: 'turn', codexErrorInfo: 'policyCapacityUnavailable' }) }
    const later = { ...prompt, turnId: 'later', turnIndex: 2 }
    expect(retryablePrompt([prompt, failure])).toBe(prompt)
    expect(retryablePrompt([failure])).toBeUndefined()
    expect(retryablePrompt([prompt, failure, later])).toBeUndefined()
    expect(retryablePrompt([prompt, later, failure])).toBeUndefined()
    expect(retryablePrompt([{ ...prompt, messageType: 'userMessage.optimistic' }, failure])).toBeUndefined()
  })
})
