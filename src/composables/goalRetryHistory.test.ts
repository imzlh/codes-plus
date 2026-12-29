import { afterEach, describe, expect, it, vi } from 'vitest'
import { turnErrorMessage } from '../api/threadErrors'
import { createGoalRetryHistory } from './goalRetryHistory'

const first = turnErrorMessage({ turnId: 'a', message: 'HTTP 503', willRetry: false })
const second = turnErrorMessage({ turnId: 'b', message: 'HTTP 429', willRetry: false })
const turns = { a: 0, b: 1 }

afterEach(() => vi.unstubAllGlobals())

describe('Goal retry display history', () => {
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
})
