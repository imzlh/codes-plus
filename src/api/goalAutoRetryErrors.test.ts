import { describe, expect, it, vi } from 'vitest'
import { goalAutoRetryDelayMs, isGoalAutoRetryableError, startFailureForGoalAutoRetry } from './goalAutoRetryErrors'
import { CodexApiError } from './codexErrors'
import { normalizeTurnError } from './threadErrors'
import type { UiTurnError } from '../types/codex'

const error = (message: string, codexErrorInfo?: UiTurnError['codexErrorInfo']): UiTurnError => ({
  message, codexErrorInfo, willRetry: false,
})

describe('Goal automatic retry error classifier', () => {
  it.each([
    error('The request failed', 'rateLimitExceeded'),
    error('Selected model is at capacity', 'serverOverloaded'),
    error('Temporary provider outage', 'internalServerError'),
    error('The transport closed before the response', 'transport'),
    error('HTTP 429 from provider', { responseStreamDisconnected: { httpStatusCode: 429 } }),
    error('HTTP 503 from provider', { httpConnectionFailed: { httpStatusCode: 503 } }),
    error('stream disconnected before completion', { responseStreamDisconnected: { httpStatusCode: null } }),
    error('gateway timeout'),
    error('Request failed: status code 408'),
    normalizeTurnError({ message: 'Rejected', httpStatusCode: 429 }),
    normalizeTurnError({ message: '{"error":{"message":"Please wait","code":"rate_limit_exceeded"}}' }),
  ])('accepts recoverable failure %#', (failure) => {
    expect(isGoalAutoRetryableError(failure)).toBe(true)
  })

  it.each([
    error('The selected model was not found', 'modelNotFound'),
    error('HTTP 429', 'usageLimitExceeded'),
    error('HTTP 429', 'organizationSpendLimitExceeded'),
    error('HTTP 429', 'sessionBudgetExceeded'),
    error('HTTP 429', 'activeTurnNotSteerable'),
    error('HTTP 429', 'contextWindowExceeded'),
    error('Account quota exceeded', { responseStreamDisconnected: { httpStatusCode: 429 } }),
    error('HTTP 401 upstream connection rejected'),
    error('Request rejected; request id: req-503-429'),
    { ...error('HTTP 429'), itemId: 'failed-tool' },
    normalizeTurnError({ message: '{"error":{"message":"Too many requests","code":"insufficient_quota"}}', httpStatusCode: 429 }),
    normalizeTurnError({ message: 'Upstream refused the request', httpStatusCode: 401 }),
    error('Account quota exceeded', 'other'),
    error('RPC thread/resume failed: already has an active writer'),
    error('Invalid request', 'badRequest'),
    error('Authentication required', 'unauthorized'),
    error('HTTP 400 invalid request', { httpConnectionFailed: { httpStatusCode: 400 } }),
  ])('rejects non-recoverable failure %#', (failure) => {
    expect(isGoalAutoRetryableError(failure)).toBe(false)
  })

  it('does not schedule an upstream retry that is already in progress', () => {
    expect(isGoalAutoRetryableError({ ...error('HTTP 503'), willRetry: true })).toBe(false)
  })

  it.each([
    'HTTP 429 Too Many Requests, request id cancel-source-A',
    'HTTP 429 Too Many Requests, request_id: req-budget-permission',
    'HTTP 429 Too Many Requests; correlation-id = quota-cancelled',
    'HTTP 429 Too Many Requests\nx-request-id: abort-budget-1',
    'HTTP 429 Too Many Requests\nX-Correlation-ID: permission-denied',
    'HTTP 429 Too Many Requests, requestId: "cancelled"',
    "HTTP 429 Too Many Requests, correlation_id: 'budget'",
    'HTTP 429 Too Many Requests, request-id: `permission`',
    '{"message":"HTTP 429 Too Many Requests","request_id":"quota-cancelled"}',
  ])('does not classify an opaque diagnostic ID as a hard failure: %s', message => {
    const failure = error(message)
    const original = structuredClone(failure)
    expect(isGoalAutoRetryableError(failure)).toBe(true)
    expect(failure).toEqual(original)
  })

  it('ignores normalized provider request IDs without discarding their diagnostics or typed status', () => {
    const failure = normalizeTurnError({
      message: JSON.stringify({ error: { message: 'Too many requests', type: 'rate_limit_error',
        code: 'rate_limit_exceeded', request_id: 'req-cancel-budget-permission' } }),
      httpStatusCode: 429,
    })
    const original = structuredClone(failure)
    expect(failure?.additionalDetails).toContain('request id req-cancel-budget-permission')
    expect(isGoalAutoRetryableError(failure)).toBe(true)
    expect(failure).toEqual(original)
    expect(isGoalAutoRetryableError({ ...failure!, codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } } })).toBe(false)
    expect(isGoalAutoRetryableError({ ...failure!, codexErrorInfo: 'usageLimitExceeded' })).toBe(false)
  })

  it.each([
    'HTTP 429, request id cancel-source-A; account quota exceeded',
    'HTTP 429, request_id: req-1; cancelled by user',
    'HTTP 429, correlationId: timeout-503; authentication required',
    'HTTP 429, x-request-id: req-network-503; permission denied',
    'HTTP 429, request id cancelled',
    'HTTP 429, request id cancelled.',
    'HTTP 429, request id cancelled by user',
    'HTTP 429, invalid request id req-1',
    'HTTP 429, invalid request id: req-1',
    'HTTP 429, request identifier: cancelled',
    'HTTP 429, invalid_request_id: cancel-source-A',
    'HTTP 429, request_id: "cancelled by user"',
    'HTTP 429, request_id: "cancelled',
    '{"message":"HTTP 429","request_id":"quota-1","code":"insufficient_quota"}',
  ])('keeps semantic hard failures and ambiguous diagnostics: %s', message => {
    expect(isGoalAutoRetryableError(error(message))).toBe(false)
  })

  it.each([
    'Request rejected, request id network-timeout-503',
    'Request rejected; correlation_id: rate_limit_exceeded',
    'Request rejected\nx-request-id: HTTP-503',
  ])('does not infer a recoverable error from identifier text alone: %s', message => {
    expect(isGoalAutoRetryableError(error(message))).toBe(false)
  })

  it('honors inline Retry-After when turn/start includes a flattened provider diagnostic', () => {
    const failure = startFailureForGoalAutoRetry(new Error('HTTP 429\nRetry-After: 5\nrequest id: req-1'))
    expect(goalAutoRetryDelayMs(failure, 0)).toBe(5000)
    expect(goalAutoRetryDelayMs(failure, 3)).toBe(6000)
  })

  it('respects the UTC deadline emitted by Codex for 429 without shortening a longer backoff or header', () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T21:56:53.750Z'))
    try {
      const failure = error('exceeded retry limit, last status: 429 Too Many Requests. Try again at 2026-12-28 21:56:56 UTC.',
        { responseTooManyFailedAttempts: { httpStatusCode: 429 } })
      expect(isGoalAutoRetryableError(failure)).toBe(true)
      expect(goalAutoRetryDelayMs(failure, 0)).toBe(2250)
      expect(goalAutoRetryDelayMs(failure, 2)).toBe(3000)
      expect(goalAutoRetryDelayMs({ ...failure, additionalDetails: 'Retry-After: 4' }, 0)).toBe(4000)
      now.mockReturnValue(Date.parse('2026-12-28T21:56:57Z'))
      expect(goalAutoRetryDelayMs(failure, 0)).toBe(750)
    } finally {
      now.mockRestore()
    }
  })

  it.each([
    [new Error('HTTP 429 Too Many Requests'), true],
    [{ httpStatusCode: 429 }, true],
    [{ code: 'network_error', message: 'socket closed' }, true],
    [new CodexApiError('The thread has been removed', { code: 'rpc_error', status: 502 }), false],
    [new CodexApiError('Provider returned HTTP 429', { code: 'rpc_error', status: 502 }), true],
    [new CodexApiError('The connection failed', { code: 'http_error', status: 401 }), false],
    [new CodexApiError('Slow down', { code: 'http_error', status: 429 }), true],
    [new CodexApiError('Some other failure', { code: 'http_error', status: 502 }), true],
    [new CodexApiError('Usage limit reached', { code: 'http_error', status: 429 }), false],
    [{ status: 503, message: 'Service Unavailable' }, true],
    [new Error('HTTP 409 writer conflict'), false],
    [new Error('Invalid request'), false],
  ])('classifies turn/start exception %j', (cause, retryable) => {
    expect(startFailureForGoalAutoRetry(cause) !== null).toBe(retryable)
  })
})
