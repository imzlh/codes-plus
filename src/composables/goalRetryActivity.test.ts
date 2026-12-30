import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ThreadGoal } from '../api/threadGoal'
import { turnErrorMessage } from '../api/threadErrors'
import type { UiMessage } from '../types/codex'
import { createGoalRetryActivity } from './goalRetryActivity'

const threadId = 'thread'
const first = { failedTurnId: 'a', resumedTurnId: 'b' }
const second = { failedTurnId: 'b', resumedTurnId: 'c' }
const indices = { earlier: 0, a: 1, b: 2, c: 3 }
const terminal = (turnId: string, message = 'Synthetic terminal error') =>
  turnErrorMessage({ turnId, message, willRetry: false })
const goal = (changes: Partial<ThreadGoal> = {}): ThreadGoal => ({
  threadId, objective: 'Finish the fixture', status: 'active', tokenBudget: null,
  tokensUsed: 0, timeUsedSeconds: 0, createdAt: 1, updatedAt: 2, ...changes,
})

afterEach(() => vi.unstubAllGlobals())

describe('temporary server-confirmed Goal retry presentation', () => {
  it('covers only the exact source turn diagnostic and preserves public work and independent failures', () => {
    const activity = createGoalRetryActivity()
    const source = terminal('a')
    const independent = terminal('earlier', 'Earlier independent failure')
    const successor = terminal('b', 'B is still a distinct failure')
    const itemError = turnErrorMessage({ turnId: 'a', itemId: 'tool', message: 'Tool failed', willRetry: false })
    const reconnect = turnErrorMessage({ turnId: 'a', message: 'Reconnecting 1/5', willRetry: true })
    const commentary: UiMessage = { id: 'commentary', role: 'assistant', text: 'Inspecting files', turnId: 'a', phase: 'commentary' }
    const output: UiMessage = { id: 'output', role: 'assistant', text: 'Command output', turnId: 'b', messageType: 'commandExecution' }
    const otherKind: UiMessage = { ...source, id: 'attached-diagnostic', messageType: 'otherDiagnostic' }
    const rows = [independent, commentary, source, itemError, reconnect, otherKind, output, successor]
    const original = structuredClone(rows)
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
    activity.receive(threadId, first, true, goal())
    const visible = activity.messages(threadId, rows, indices, 'b')
    expect(visible).toEqual([independent, commentary, itemError, reconnect, otherKind, output, successor])
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(visible)
    expect(rows).toEqual(original)
    expect(activity.messages('other-thread', rows, indices, 'b')).toBe(rows)
  })

  it('requires a loaded later successor that owns the current runtime', () => {
    const activity = createGoalRetryActivity()
    const rows = [terminal('a')]
    activity.receive(threadId, first, true)
    for (const lookup of [undefined, {}, { a: 1 }, { b: 2 }, { a: 2, b: 1 }, { a: 1, b: 1 }]) {
      expect(activity.messages(threadId, rows, lookup, 'b')).toBe(rows)
    }
    expect(activity.messages(threadId, rows, indices, 'c')).toBe(rows)
    expect(activity.messages(threadId, rows, indices, '')).toBe(rows)
    expect(activity.messages(threadId, rows, indices, 'b')).toEqual([])
  })

  it('retains proven B coverage through completion and duplicate true until final rejection or durable takeover', () => {
    const activity = createGoalRetryActivity()
    const rows = [terminal('a'), terminal('b')]
    activity.receive(threadId, first, true)
    activity.completed(threadId, 'b')
    expect(activity.messages(threadId, rows, indices, '')).toEqual([rows[1]])
    activity.receive(threadId, first, true)
    expect(activity.messages(threadId, rows, indices, '')).toEqual([rows[1]])
    activity.receive(threadId, first, false)
    expect(activity.messages(threadId, rows, indices, '')).toBe(rows)
    activity.receive(threadId, first, true)
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
  })

  it('hydrates an empty observer from a latest page without local retry state or storage', () => {
    const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
    vi.stubGlobal('window', { localStorage: storage, sessionStorage: storage })
    const rows = [terminal('a'), terminal('earlier')]
    const observer = createGoalRetryActivity()
    observer.page(threadId, first, observer.revision(threadId), 'b', goal())
    expect(observer.messages(threadId, rows, indices, 'b')).toEqual([rows[1]])
    const settlingObserver = createGoalRetryActivity()
    settlingObserver.page(threadId, first, settlingObserver.revision(threadId), '', goal({ status: 'complete' }))
    expect(settlingObserver.messages(threadId, rows, indices, '')).toEqual([rows[1]])
    expect(storage.getItem).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(storage.removeItem).not.toHaveBeenCalled()
  })

  it('rejects stale page activity after SSE and stale page null after a newer pair', () => {
    const activity = createGoalRetryActivity()
    const rows = [terminal('a'), terminal('b')]
    const captured = activity.revision(threadId)
    activity.receive(threadId, first, false)
    activity.page(threadId, first, captured, 'b')
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
    const older = activity.revision(threadId)
    activity.receive(threadId, second, true)
    activity.page(threadId, null, older, 'c')
    expect(activity.messages(threadId, rows, indices, 'c')).toEqual([rows[0]])
  })

  it('uses current page null to restore a source but ignores absent or foreign active snapshots', () => {
    const activity = createGoalRetryActivity()
    const rows = [terminal('a')]
    activity.receive(threadId, first, true)
    const current = activity.revision(threadId)
    activity.page(threadId, undefined, current, 'b')
    expect(activity.messages(threadId, rows, indices, 'b')).toEqual([])
    activity.page(threadId, first, current, 'c')
    expect(activity.messages(threadId, rows, indices, 'b')).toEqual([])
    activity.page(threadId, null, current, 'b')
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
  })

  it('cannot import an in-flight pre-reset page under the same default revision', () => {
    const activity = createGoalRetryActivity()
    const rows = [terminal('a')]
    const beforeReset = activity.revision(threadId)
    activity.reset()
    expect(activity.revision(threadId)).not.toBe(beforeReset)
    activity.page(threadId, first, beforeReset, 'b')
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
    activity.page(threadId, first, activity.revision(threadId), 'b')
    expect(activity.messages(threadId, rows, indices, 'b')).toEqual([])
    activity.reset()
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
  })

  it('revokes the resumed ownership without poisoning that turn as a later retry source', () => {
    const activity = createGoalRetryActivity()
    const rows = [terminal('a'), terminal('b')]
    activity.invalidate(threadId, ['b'])
    activity.receive(threadId, first, true)
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
    activity.receive(threadId, second, true)
    expect(activity.messages(threadId, rows, indices, 'c')).toEqual([rows[0]])
    const other = { failedTurnId: 'c', resumedTurnId: 'd' }
    activity.receive(threadId, other, true)
    const later = [terminal('c')]
    expect(activity.messages(threadId, later, { c: 0, d: 1 }, 'd')).toEqual([])
    activity.invalidate(threadId)
    activity.receive(threadId, other, true)
    expect(activity.messages(threadId, later, { c: 0, d: 1 }, 'd')).toBe(later)
  })

  it('scopes late input acknowledgements to their captured resumed owner', () => {
    const activity = createGoalRetryActivity()
    const rows = [terminal('a'), terminal('b')]
    activity.receive(threadId, first, true)
    activity.invalidateOwner(threadId, 'b')
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
    activity.receive(threadId, first, true)
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
    activity.receive(threadId, second, true)
    const visible = activity.messages(threadId, rows, indices, 'c')
    expect(visible).toEqual([rows[0]])
    activity.invalidateOwner(threadId, 'b')
    activity.invalidateOwner(threadId, '')
    expect(activity.messages(threadId, rows, indices, 'c')).toBe(visible)
    activity.invalidateOwner(threadId, 'c')
    expect(activity.messages(threadId, rows, indices, 'c')).toBe(rows)
  })

  it('does not let an old pair clear a newer B to C activity', () => {
    const activity = createGoalRetryActivity()
    const rows = [terminal('a'), terminal('b')]
    activity.receive(threadId, first, true)
    activity.receive(threadId, second, true)
    activity.receive(threadId, first, false)
    expect(activity.messages(threadId, rows, indices, 'c')).toEqual([rows[0]])
    activity.receive(threadId, first, true)
    expect(activity.messages(threadId, rows, indices, 'c')).toEqual([rows[0]])
  })

  it('restores A on unrelated active ownership and cannot revive it with a late completed B or true', () => {
    const activity = createGoalRetryActivity()
    const rows = [terminal('a')]
    activity.receive(threadId, first, true)
    activity.turn(threadId, 'b')
    expect(activity.messages(threadId, rows, indices, 'b')).toEqual([])
    activity.turn(threadId, 'c')
    activity.completed(threadId, 'b')
    activity.receive(threadId, first, true)
    expect(activity.messages(threadId, rows, indices, '')).toBe(rows)
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
  })

  it('invalidates an earlier history request when newer turn ownership arrives before activity', () => {
    const activity = createGoalRetryActivity()
    const rows = [terminal('a')]
    const beforeTurn = activity.revision(threadId)
    activity.turn(threadId, 'c')
    activity.page(threadId, first, beforeTurn, 'b')
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
  })

  it('keeps the source and successor error boundaries but releases on independent or unscoped error', () => {
    const rows = [terminal('a'), terminal('b')]
    for (const owned of ['a', 'b']) {
      const activity = createGoalRetryActivity()
      activity.receive(threadId, first, true)
      activity.error(threadId, owned)
      expect(activity.messages(threadId, rows, indices, 'b')).toEqual([rows[1]])
    }
    for (const independent of ['c', '']) {
      const activity = createGoalRetryActivity()
      activity.receive(threadId, first, true)
      activity.error(threadId, independent)
      expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
    }
  })

  it('clears interrupted B while preserving A and all partial work', () => {
    const activity = createGoalRetryActivity()
    const partial: UiMessage = { id: 'partial', role: 'assistant', text: 'Saved partial reply', turnId: 'b' }
    const rows = [terminal('a'), partial]
    activity.receive(threadId, first, true)
    activity.completed(threadId, 'b', true)
    expect(activity.messages(threadId, rows, indices, '')).toBe(rows)
    activity.receive(threadId, first, true)
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
  })

  it('keeps valid Goal status updates but revokes on changed identity, pause, missing or foreign Goal', () => {
    const rows = [terminal('a')]
    for (const mutation of [null, goal({ objective: 'Another goal' }), goal({ createdAt: 5 }),
      goal({ tokenBudget: 100 }), goal({ status: 'paused' }), goal({ threadId: 'foreign' })]) {
      const activity = createGoalRetryActivity()
      activity.receive(threadId, first, true, goal())
      activity.goal(threadId, mutation)
      expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
    }
    const activity = createGoalRetryActivity()
    activity.receive(threadId, first, true)
    activity.goal(threadId, goal())
    activity.goal(threadId, goal({ status: 'blocked', tokensUsed: 100, updatedAt: 20 }))
    activity.completed(threadId, 'b')
    activity.goal(threadId, goal({ status: 'complete', timeUsedSeconds: 30, updatedAt: 30 }))
    expect(activity.messages(threadId, rows, indices, '')).toEqual([])
  })

  it('rejects malformed pairs and Goal state that already precludes activity', () => {
    const activity = createGoalRetryActivity()
    const rows = [terminal('a')]
    for (const value of [undefined, null, [], { failedTurnId: 'a', resumedTurnId: 'a' },
      { failedTurnId: 'a', resumedTurnId: null }, { failedTurnId: '../a', resumedTurnId: 'b' }]) {
      activity.receive(threadId, value, true)
      expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
    }
    activity.receive('../thread', first, true)
    expect(activity.messages('../thread', rows, indices, 'b')).toBe(rows)
    activity.receive(threadId, first, true, goal({ status: 'paused' }))
    expect(activity.messages(threadId, rows, indices, 'b')).toBe(rows)
  })

  it('bounds retained active threads without allowing an evicted page revision to become current again', () => {
    const activity = createGoalRetryActivity()
    const rows = [terminal('a')]
    const initialRevision = activity.revision('unseen')
    for (let i = 0; i < 130; i += 1) activity.receive('thread-' + i, first, true)
    expect(activity.messages('thread-0', rows, indices, 'b')).toBe(rows)
    expect(activity.messages('thread-129', rows, indices, 'b')).toEqual([])
    activity.page('unseen', first, initialRevision, 'b')
    expect(activity.messages('unseen', rows, indices, 'b')).toBe(rows)
  })
})
