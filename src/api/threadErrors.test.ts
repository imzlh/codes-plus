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

  it('promotes the first nonblank detail when the provider sends an empty message', () => {
    const error = { message: '  ', additionalDetails: '\r\n\t Stream closed\ntrace: abc\n\nprovider: test' }
    expect(normalizeTurnError(error)).toEqual({
      message: 'Stream closed', additionalDetails: 'trace: abc\n\nprovider: test', willRetry: false,
    })
    expect(normalizeTurnError({ additionalDetails: 'Busy' })).toEqual({ message: 'Busy', willRetry: false })
    expect(normalizeTurnError({ message: '', additionalDetails: '\n ' })).toBeNull()
  })

  it('keeps the provider diagnostic suffix on long messages without duplicating metadata', () => {
    const suffix = '(HTTP 503, api_error, request id req-8)'
    const message = 'Provider failed: ' + 'x'.repeat(2048) + suffix
    const error = normalizeTurnError(JSON.stringify({ error: { message, type: 'api_error', request_id: 'req-8' } }))!
    expect(error.message.length).toBeLessThanOrEqual(512)
    expect(error.message.startsWith('Provider failed:')).toBe(true)
    expect(error.message.endsWith(suffix)).toBe(true)
    expect(error.additionalDetails).toBeUndefined()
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
      .toEqual({ message: 'bad request', additionalDetails: 'invalid_request_error', codexErrorInfo: 'other', willRetry: false })
    expect(normalizeTurnError({ error: { message: body }, willRetry: true })?.message).toBe('bad request')
  })

  it('preserves only short diagnostic identifiers alongside multiline provider details', () => {
    const body = JSON.stringify({
      error: { message: 'Request blocked.', type: 'invalid_request_error', code: 'bad_input', param: 'hidden' },
      request_id: 'req-23_abc', trace: 'hidden',
    })
    expect(normalizeTurnError({ message: body, additionalDetails: 'gateway\r\nrequest stage: response' })).toEqual({
      message: 'Request blocked.', willRetry: false,
      additionalDetails: 'gateway\nrequest stage: response\ninvalid_request_error, bad_input, request id req-23_abc',
    })
    expect(normalizeTurnError({ message: body, additionalDetails: 'x'.repeat(5000) })?.additionalDetails).toHaveLength(4096)
    const malformed = { message: 'rejected', type: '<html>', code: 'more\nlines', request_id: 'x'.repeat(129) }
    expect(normalizeTurnError(JSON.stringify({ error: malformed }))).toEqual({ message: 'rejected', willRetry: false })
  })

  it('avoids repeating provider identifiers already in the diagnostic, including type and code aliases', () => {
    const error = { message: 'Service unavailable', type: 'server_error', code: 'server_error', request_id: 'abc-123' }
    expect(normalizeTurnError(JSON.stringify({ error }))?.additionalDetails).toBe('server_error, request id abc-123')
    const message = JSON.stringify({ error: { ...error, message: 'Service unavailable (HTTP 503, server_error)' } })
    expect(normalizeTurnError({ message, additionalDetails: 'request id: abc-123' })?.additionalDetails).toBe('request id: abc-123')
  })

  it('keeps the cause first in reconnect diagnostics and never fabricates a failure from progress', () => {
    const error = { message: 'Reconnecting... 1/5', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } } }
    expect(normalizeTurnError({ error, willRetry: true })).toEqual({ ...error, willRetry: true })
    const details = JSON.stringify({ error: { message: 'Provider failed', code: 'server_error', request_id: 'req-1' }, trace: 'hidden' })
    expect(normalizeTurnError({ error: { ...error, additionalDetails: details }, willRetry: true }))
      .toEqual({ ...error, willRetry: true, additionalDetails: 'Provider failed\nserver_error, request id req-1' })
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

  it('matches live and replayed retry IDs despite extra provider fields', () => {
    const options = { turnId: 'turn-8', willRetry: true }
    const atIso = '2026-12-28T03:00:00.001Z'
    const replay = { message: 'stream lost', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } } }
    const live = normalizeTurnError({ ...replay, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503, extra: true } } }, options)!
    expect(live.codexErrorInfo).toEqual(replay.codexErrorInfo)
    expect(turnErrorAttemptMessage(live, atIso).id).toBe(turnErrorAttemptMessage(normalizeTurnError(replay, options)!, atIso).id)
  })

  it('limits structured diagnostic metadata to public status and known turn kinds', () => {
    const info = (codexErrorInfo: unknown) => normalizeTurnError({ message: 'failed', codexErrorInfo })?.codexErrorInfo
    expect(info({ httpConnectionFailed: { httpStatusCode: null, raw: 'omit' } })).toEqual({ httpConnectionFailed: { httpStatusCode: null } })
    expect(info({ activeTurnNotSteerable: { turnKind: 'review', raw: 'omit' } })).toEqual({ activeTurnNotSteerable: { turnKind: 'review' } })
    expect(info({ activeTurnNotSteerable: { turnKind: 'unknown' } })).toBeUndefined()
    expect(info({ unrelated: { httpStatusCode: 503 } })).toBeUndefined()
    for (const httpStatusCode of [0, 600, 429.1, '503']) {
      expect(info({ responseStreamConnectionFailed: { httpStatusCode } })).toBeUndefined()
    }
  })

  it.each(['request failed', '{malformed}', '{"reason":"unknown"}'])('preserves unrecognized messages: %s', message => {
    expect(normalizeTurnError(message)?.message).toBe(message)
    expect(normalizeTurnError({ error: message })?.message).toBe(message)
  })
})
