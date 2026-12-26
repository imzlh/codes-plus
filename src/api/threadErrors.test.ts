import { describe, expect, it } from 'vitest'
import { normalizeTurnError, turnErrorMessage, turnErrorMessageId } from './threadErrors'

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
