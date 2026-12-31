import { describe, expect, it } from 'vitest'
import { TurnRetryHistory } from './turnRetryHistory'

const threadId = 'thread'
const turnId = 'turn'
const message = 'Request failed'
const details = 'HTTP 400, invalid_request_error, request id request-34'
const codexErrorInfo = { httpConnectionFailed: { httpStatusCode: 400 } }

function failedError(overrides: Record<string, unknown> = {}) {
  return {
    threadId, turnId, willRetry: false,
    error: { message, additionalDetails: details, codexErrorInfo, ...overrides },
  }
}

function page(status: string, error: Record<string, unknown> = { message }) {
  return { thread: { id: threadId, turns: [{ id: turnId, status, error }] } }
}

function failedTurn(result: unknown) {
  return (result as { thread: { turns: Array<Record<string, unknown>> } }).thread.turns[0]!
}

describe('bounded terminal retry metadata', () => {
  it('fills missing diagnostic fields only on an exactly matching failed turn', () => {
    const history = new TurnRetryHistory()
    history.record(threadId, failedError())

    expect(failedTurn(history.attach(threadId, page('failed')))?.error).toEqual({
      message, additionalDetails: details, codexErrorInfo,
    })
    history.record(threadId, { threadId, turnId, willRetry: false, error: { message } })
    for (const error of [{ message, additionalDetails: details }, { message, codexErrorInfo }]) {
      expect(failedTurn(history.attach(threadId, page('failed', error))).error)
        .toEqual({ message, additionalDetails: details, codexErrorInfo })
    }
  })

  it('does not enrich a conflicting message, diagnostic, thread, or turn', () => {
    const history = new TurnRetryHistory()
    history.record(threadId, failedError())
    expect(failedTurn(history.attach(threadId, page('failed', { message: 'Different failure' })))?.error)
      .toEqual({ message: 'Different failure' })
    for (const error of [{ message, additionalDetails: 'conflict' }, { message, codexErrorInfo: 'other' },
      { message, hidden: true }, { message, turnId: 'other' }, { message, itemId: 'tool' }]) {
      expect(failedTurn(history.attach(threadId, page('failed', error))).error).toEqual(error)
    }
    for (const [owner, id] of [['another-thread', turnId], [threadId, 'another-turn']]) {
      expect(failedTurn(history.attach(threadId, {
        thread: { id: owner, turns: [{ id, status: 'failed', error: { message } }] },
      })).error).toEqual({ message })
    }
  })

  it('skips active turns and ignores hidden, mismatched and item-scoped events', () => {
    const history = new TurnRetryHistory()
    for (const override of [{ hidden: true }, { turn: { id: 'other' } }, { itemId: 'tool' }, { item: { id: 'tool' } },
      { error: { message, additionalDetails: details, itemId: 'tool' } }, { willRetry: undefined }]) {
      history.record(threadId, { ...failedError(), ...override })
    }
    const sparse = page('failed')
    expect(failedTurn(history.attach(threadId, sparse)).error).toEqual({ message })
    history.record(threadId, failedError())
    expect(failedTurn(history.attach(threadId, sparse, turnId)).error).toEqual({ message })
    const active = { thread: { ...sparse.thread, activeTurnId: turnId } }
    expect(failedTurn(history.attach(threadId, active)).error).toEqual({ message })
  })

  it.each(['completed', 'interrupted', 'inProgress'])('does not enrich a %s page', status => {
    const history = new TurnRetryHistory()
    history.record(threadId, failedError())
    expect(failedTurn(history.attach(threadId, page(status)))?.error).toEqual({ message })
  })

  it('does not treat a retry-only diagnostic as terminal page metadata', () => {
    const history = new TurnRetryHistory()
    history.record(threadId, {
      threadId, turnId, willRetry: true, error: { message, additionalDetails: details, codexErrorInfo },
    })
    const turn = failedTurn(history.attach(threadId, page('failed')))
    expect(turn.error).toEqual({ message })
    expect(turn.codesRetryAttempts).toHaveLength(1)
  })

  it('bounds terminal errors and clears them with thread and runtime history', () => {
    const history = new TurnRetryHistory()
    for (let index = 0; index < 33; index += 1) {
      history.record(threadId, {
        threadId, turnId: 'turn-' + index, willRetry: false,
        error: { message: 'Failure ' + index, additionalDetails: details },
      })
    }
    const read = (index: number) => failedTurn(history.attach(threadId, {
      thread: { id: threadId, turns: [{ id: 'turn-' + index, status: 'failed', error: { message: 'Failure ' + index } }] },
    })).error
    expect(read(0)).toEqual({ message: 'Failure 0' })
    expect(read(32)).toEqual({ message: 'Failure 32', additionalDetails: details })
    history.clear(threadId)
    expect(read(32)).toEqual({ message: 'Failure 32' })
    history.record(threadId, failedError())
    history.clear()
    expect(failedTurn(history.attach(threadId, page('failed')))?.error).toEqual({ message })
  })
})
