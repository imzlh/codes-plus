import { describe, expect, it } from 'vitest'
import { isRetryStatusMessage, normalizeTurnError, turnErrorAttemptMessage, turnErrorMessage, turnErrorMessageId } from './threadErrors'

describe('thread error projection', () => {
  it('keeps terminal metadata while bounding display text', () => {
    const error = normalizeTurnError({
      message: '  upstream failed\nwith details  ',
      codexErrorInfo: 'serverOverloaded',
      additionalDetails: 'x'.repeat(5000),
    }, { turnId: 'turn-7' })

    expect(error).toMatchObject({
      message: 'upstream failed with details',
      turnId: 'turn-7',
      willRetry: false,
      codexErrorInfo: 'serverOverloaded',
    })
    expect(error?.additionalDetails).toHaveLength(4096)
    expect(turnErrorMessage(error!, 4)).toMatchObject({
      id: 'turn-error:turn:turn-7',
      messageType: 'turnError',
      turnId: 'turn-7',
      turnIndex: 4,
    })
  })

  it.each([
    ['503 provider diagnostic', 'stream disconnected before completion: Provider temporarily unavailable (HTTP 503, api_error, request id 32aa5fe4)'],
    ['504 first-token timeout', 'stream disconnected before completion: no first token in 60s (504: try your request again)'],
    ['400 request rejection', 'Request blocked. (HTTP 400, invalid_request_error, request id 611de54c)'],
    ['context overflow', 'Codex ran out of room in the model context window. Start a new thread or clear earlier history before retrying.'],
  ])('preserves upstream %s text and diagnostic line breaks', (_, message) => {
    const details = 'Upstream trace:\r\nstatus: 503\r\nrequest id: abc123\n\nprovider: gateway'
    expect(normalizeTurnError({ message, additionalDetails: details })).toMatchObject({
      message,
      additionalDetails: 'Upstream trace:\nstatus: 503\nrequest id: abc123\n\nprovider: gateway',
    })
  })

  it('normalizes retry notifications without exposing the raw payload', () => {
    const error = normalizeTurnError({
      error: { message: 'retry now', additionalDetails: '{raw payload}' },
      willRetry: true,
      turnId: 'turn-8',
    })
    expect(error).toEqual({
      message: 'retry now',
      turnId: 'turn-8',
      willRetry: true,
      additionalDetails: '{raw payload}',
    })
    expect(turnErrorMessageId('turn-8')).toBe('turn-error:turn:turn-8')
    expect(turnErrorMessageId('', 'item-2')).toBe('turn-error:item:item-2')
  })

  it('distinguishes retry status copy from an upstream failure diagnostic', () => {
    expect(isRetryStatusMessage('Retrying')).toBe(true)
    expect(isRetryStatusMessage('Reconnecting... 2/5')).toBe(true)
    expect(isRetryStatusMessage('stream disconnected before completion: HTTP 503')).toBe(false)
  })

  it('gives each retry notification a stable event ID while keeping repeated attempts distinct', () => {
    const error = normalizeTurnError({ message: 'Selected model is at capacity.', additionalDetails: 'provider: gateway' }, {
      turnId: 'turn-8', willRetry: true,
    })!
    const first = turnErrorAttemptMessage(error, '2026-12-28T03:00:00.001Z', 4)
    const replay = turnErrorAttemptMessage({ ...error }, '2026-12-28T03:00:00.001Z', 4)
    const second = turnErrorAttemptMessage(error, '2026-12-28T03:00:00.002Z', 4)

    expect(first.id).toBe(replay.id)
    expect(first.id).not.toBe(second.id)
    expect(first).toMatchObject({ turnId: 'turn-8', turnIndex: 4, sentAtIso: '2026-12-28T03:00:00.001Z', turnError: error })
  })

  it('preserves current v2 modelNotFound and capacity error info strings', () => {
    for (const codexErrorInfo of ['modelNotFound', 'serverOverloaded', 'policyCapacityUnavailable']) {
      expect(normalizeTurnError({ message: 'The request failed', codexErrorInfo }, { turnId: 'turn-current' }))
        .toMatchObject({ codexErrorInfo, turnId: 'turn-current', willRetry: false })
    }
  })

  it('extracts the upstream error message before truncating a JSON envelope', () => {
    const body = JSON.stringify({ error: { message: 'bad request', type: 'invalid_request_error' }, trace: 'x'.repeat(1024) })
    expect(normalizeTurnError(body)?.message).toBe('bad request')
    expect(normalizeTurnError({ message: body, codexErrorInfo: 'other' }))
      .toEqual({ message: 'bad request', codexErrorInfo: 'other', willRetry: false })
    expect(normalizeTurnError({ error: { message: body }, willRetry: true })?.message).toBe('bad request')
  })

  it('keeps structured response stream disconnect information', () => {
    expect(normalizeTurnError({
      message: 'stream lost',
      codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
    })).toMatchObject({
      message: 'stream lost',
      codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
    })
  })

  it.each(['request failed', '{malformed}', '{"reason":"unknown"}'])('preserves unrecognized messages: %s', message => {
    expect(normalizeTurnError(message)?.message).toBe(message)
    expect(normalizeTurnError({ error: message })?.message).toBe(message)
  })
})
