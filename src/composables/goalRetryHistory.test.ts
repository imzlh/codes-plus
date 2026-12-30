import { afterEach, describe, expect, it, vi } from 'vitest'
import { turnErrorMessage } from '../api/threadErrors'
import { MAX_GOAL_RETRY_LINKS } from '../types/goalRetryLinks'
import { createGoalRetryHistory } from './goalRetryHistory'

const first = turnErrorMessage({ turnId: 'a', message: 'HTTP 503', willRetry: false })
const second = turnErrorMessage({ turnId: 'b', message: 'HTTP 429', willRetry: false })
const turns = { a: 0, b: 1 }

afterEach(() => vi.unstubAllGlobals())

describe('Goal retry display history', () => {
  function installSessionStorage() {
    const stored = new Map<string, string>()
    vi.stubGlobal('window', { sessionStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value) },
      removeItem: (key: string) => { stored.delete(key) },
    } })
    return stored
  }

  it('only folds terminal turn errors with an observed later successor in that thread', () => {
    const tool = turnErrorMessage({ turnId: 'a', itemId: 'tool', message: 'Tool refused', willRetry: false })
    const reconnect = turnErrorMessage({ turnId: 'a', message: 'Retrying', willRetry: true })
    const rows = [tool, reconnect, first, second]
    const history = createGoalRetryHistory()
    history.record('thread', 'a', 'b')
    expect(history.messages('thread', rows, turns)).toEqual([tool, reconnect,
      { ...second, turnError: { ...second.turnError, previousAttempts: ['HTTP 503'] } }])
    expect(history.messages('other', rows, turns)).toBe(rows)
    expect(history.messages('thread', [first], { a: 0 })).toEqual([first])
    expect(history.messages('thread', rows, { b: 0, a: 1 })).toBe(rows)
    history.forget('thread')
    expect(history.messages('thread', rows, turns)).toBe(rows)
    expect(second.turnError?.previousAttempts).toBeUndefined()
  })

  it('ignores a cyclic saved chain and can still record new turns when tab storage is unavailable', () => {
    vi.stubGlobal('window', { sessionStorage: {
      getItem: () => JSON.stringify([['thread', 'a', 'b'], ['thread', 'b', 'a']]),
      setItem: () => { throw new Error('Storage unavailable') },
    } })
    const history = createGoalRetryHistory()
    const rows = [first, second]
    expect(history.messages('thread', rows, turns)).toBe(rows)
    history.record('thread', 'a', 'b')
    expect(history.messages('thread', rows, turns)).toHaveLength(1)
  })

  it('discards associations written by versions that inferred native retry ownership from the next turn', () => {
    const stored = installSessionStorage()
    stored.set('codes.goal-retry-links.v1', JSON.stringify([['thread', 'a', 'b']]))
    const history = createGoalRetryHistory()
    const rows = [first, second]
    expect(history.messages('thread', rows, turns)).toBe(rows)
    expect(stored.size).toBe(0)
    history.merge('thread', [{ failedTurnId: 'a', resumedTurnId: 'b' }])
    expect(stored.has('codes.goal-retry-links.v2')).toBe(true)
    expect(createGoalRetryHistory().messages('thread', rows, turns)).toHaveLength(1)
  })

  it('stores IDs rather than diagnostics and retains only relationships before a reverted turn', () => {
    let stored = ''
    vi.stubGlobal('window', { sessionStorage: {
      getItem: () => null,
      setItem: (_key: string, value: string) => { stored = value },
      removeItem: () => { stored = '' },
    } })
    const history = createGoalRetryHistory()
    history.record('thread', 'a', 'b')
    history.record('thread', 'b', 'c')
    expect(stored).toBe(JSON.stringify([['thread', 'a', 'b'], ['thread', 'b', 'c']]))
    expect(stored).not.toContain('HTTP')
    const c = turnErrorMessage({ turnId: 'c', message: 'HTTP 429', willRetry: false })
    const rows = [first, second, c]
    history.retainBefore('thread', 'c', { a: 0, b: 1, c: 2 })
    const projected = history.messages('thread', rows.slice(0, 2), { a: 0, b: 1 })
    expect(projected.map(row => row.turnId)).toEqual(['b'])
    expect(projected[0]?.turnError?.previousAttempts).toEqual(['HTTP 503'])
    history.retainBefore('thread', 'b', { a: 0, b: 1, c: 2 })
    expect(history.messages('thread', rows.slice(0, 2), { a: 0, b: 1 })).toEqual(rows.slice(0, 2))
    expect(stored).toBe('')
  })

  it('hydrates unordered server links in an empty tab and retains independent terminal errors and public output', () => {
    const stored = installSessionStorage()
    expect(stored.size).toBe(0)
    const history = createGoalRetryHistory()
    const earlier = turnErrorMessage({ turnId: 'earlier', message: 'Independent earlier failure', willRetry: false })
    const later = turnErrorMessage({ turnId: 'later', message: 'Independent later failure', willRetry: false })
    const commentary = { id: 'note', role: 'assistant' as const, text: 'Checking the files.', turnId: 'a', phase: 'commentary' as const }
    const output = { id: 'output', role: 'assistant' as const, text: 'Completed command output', turnId: 'b' }
    const answer = { id: 'answer', role: 'assistant' as const, text: 'Recovered answer', turnId: 'c', phase: 'final_answer' as const }
    const rows = [earlier, commentary, first, output, second, answer, later]
    history.merge('thread', [
      { failedTurnId: 'b', resumedTurnId: 'c' },
      { failedTurnId: 'a', resumedTurnId: 'b' },
    ])
    expect(history.messages('thread', rows, { earlier: 0, a: 1, b: 2, c: 3, later: 4 }))
      .toEqual([earlier, commentary, output, answer, later])
    expect(stored.values().next().value).not.toMatch(/Checking|Completed|Recovered|HTTP/u)
    const restored = createGoalRetryHistory()
    expect(restored.messages('thread', rows, { earlier: 0, a: 1, b: 2, c: 3, later: 4 }))
      .toEqual([earlier, commentary, output, answer, later])
  })

  it('keeps an incomplete historical chain visible until each successor has been loaded', () => {
    installSessionStorage()
    const history = createGoalRetryHistory()
    const rows = [first, second]
    history.merge('thread', [{ failedTurnId: 'a', resumedTurnId: 'b' }, { failedTurnId: 'b', resumedTurnId: 'c' }])
    expect(history.messages('thread', [first], { a: 0, c: 2 })).toEqual([first])
    const partial = history.messages('thread', rows, turns)
    expect(partial).toEqual([{ ...second, turnError: { ...second.turnError, previousAttempts: ['HTTP 503'] } }])
    // An older page can carry only one edge, or no metadata at all. Neither
    // invalidates the already validated remainder of a chain.
    history.merge('thread', [{ failedTurnId: 'a', resumedTurnId: 'b' }])
    history.merge('thread', undefined)
    history.merge('thread', [])
    expect(history.messages('thread', rows, turns)).toBe(partial)
    expect(history.messages('thread', rows, { a: 0, b: 1, c: 2 })).toEqual([])
  })

  it('ignores conflicts and cycles across separately valid batches without invalidating cached projections', () => {
    installSessionStorage()
    const history = createGoalRetryHistory()
    const rows = [first, second]
    history.merge('thread', [{ failedTurnId: 'a', resumedTurnId: 'b' }])
    const visible = history.messages('thread', rows, turns)
    for (const value of [
      [{ failedTurnId: 'a', resumedTurnId: 'c' }],
      [{ failedTurnId: 'c', resumedTurnId: 'b' }],
      [{ failedTurnId: 'b', resumedTurnId: 'a' }],
      [{ failedTurnId: 'b', resumedTurnId: 'c' }, { failedTurnId: 'c', resumedTurnId: 'a' }],
      [{ failedTurnId: 'a', resumedTurnId: 'b' }],
      [{ failedTurnId: '../bad', resumedTurnId: 'c' }],
      null,
    ]) {
      history.merge('thread', value)
      expect(history.messages('thread', rows, turns)).toBe(visible)
    }
    history.merge('other', [{ failedTurnId: 'x', resumedTurnId: 'y' }])
    expect(history.messages('thread', rows, turns)).toBe(visible)
    expect(history.messages('thread', rows, { ...turns })).not.toBe(visible)
  })

  it('accepts new links at capacity, validates conflicts before eviction, and evicts globally oldest entries', () => {
    const stored = installSessionStorage()
    const history = createGoalRetryHistory()
    const rows = [first, second]
    history.record('oldest', 'a', 'b')
    const chain = Array.from({ length: MAX_GOAL_RETRY_LINKS - 1 }, (_, index) => ({
      failedTurnId: 't' + index, resumedTurnId: 't' + (index + 1),
    }))
    history.merge('thread', chain)
    const before = stored.values().next().value
    // A conflicting addition must not evict an unrelated thread's valid link.
    history.record('thread', 't255', 't0')
    expect(stored.values().next().value).toBe(before)
    history.record('thread', 't255', 't256')
    expect(history.messages('oldest', rows, turns)).toBe(rows)
    expect(JSON.parse(stored.values().next().value!)).toHaveLength(MAX_GOAL_RETRY_LINKS)
    const fullChain = stored.values().next().value
    // This cycle would disappear if t0 -> t1 were evicted before validation.
    history.record('thread', 't256', 't0')
    expect(stored.values().next().value).toBe(fullChain)
    history.record('thread', 't256', 't257')
    const error = (index: number) => turnErrorMessage({ turnId: 't' + index, message: 'Failure ' + index, willRetry: false })
    const all = [error(0), error(1), error(256), error(257)]
    const projected = history.messages('thread', all, { t0: 0, t1: 1, t256: 256, t257: 257 })
    expect(projected.map(row => row.turnId)).toEqual(['t0', 't1', 't257'])
    expect(projected.at(-1)?.turnError?.previousAttempts).toEqual(['Failure 256'])
    expect(createGoalRetryHistory().messages('thread', all, { t0: 0, t1: 1, t256: 256, t257: 257 })).toEqual(projected)
  })

  it('clears hydrated links on thread removal and account reset without leaving stale cached suppression', () => {
    const stored = installSessionStorage()
    const history = createGoalRetryHistory()
    const rows = [first, second]
    for (const id of ['thread', 'other']) history.merge(id, [{ failedTurnId: 'a', resumedTurnId: 'b' }])
    expect(history.messages('thread', rows, turns)).toHaveLength(1)
    history.forget('thread')
    expect(history.messages('thread', rows, turns)).toBe(rows)
    expect(history.messages('other', rows, turns)).toHaveLength(1)
    expect(stored.values().next().value).not.toContain('thread')
    history.clear()
    expect(history.messages('other', rows, turns)).toBe(rows)
    expect(stored.size).toBe(0)
  })
})
