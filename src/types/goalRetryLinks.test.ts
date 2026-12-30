import { describe, expect, it } from 'vitest'
import { MAX_GOAL_RETRY_LINKS, normalizeGoalRetryLink, normalizeGoalRetryLinks } from './goalRetryLinks'

const link = (failedTurnId: string, resumedTurnId: string) => ({ failedTurnId, resumedTurnId })

describe('Goal retry provenance metadata', () => {
  it('validates one activity pair and strips unrelated transport fields', () => {
    const source = { ...link('failed', 'resumed'), threadId: 'thread', active: true, text: 'Do not retain this' }
    expect(normalizeGoalRetryLink(source)).toEqual(link('failed', 'resumed'))
    expect(normalizeGoalRetryLink(source)).not.toBe(source)
    expect(source.text).toBe('Do not retain this')
    for (const value of [undefined, null, [], [link('a', 'b')], {}, link('a', 'a'),
      link('a ', 'b'), link('a', 'b/unsafe'), { failedTurnId: 'a', resumedTurnId: 3 }]) {
      expect(normalizeGoalRetryLink(value)).toBeUndefined()
    }
  })

  it('orders unordered chains without retaining unrelated fields or mutating the payload', () => {
    const rows = [link('b', 'c'), { ...link('x', 'y'), prompt: 'Do not retain this' }, link('a', 'b'), link('a', 'b')]
    const original = structuredClone(rows)
    const normalized = normalizeGoalRetryLinks(rows)
    expect(normalized).toEqual([link('a', 'b'), link('b', 'c'), link('x', 'y')])
    expect(rows).toEqual(original)
    expect(normalized?.[0]).not.toBe(rows[2])
  })

  it('distinguishes valid empty data from unavailable or invalid data', () => {
    expect(normalizeGoalRetryLinks([])).toEqual([])
    for (const value of [undefined, null, {}, '[]', [null], [[]], [link('a', 'a')],
      [link('a ', 'b')], [link('a', 'b/c')], [link('a', 'b:unknown')], [link('', 'b')],
      [link('a'.repeat(129), 'b')], [{ failedTurnId: 'a' }]]) {
      expect(normalizeGoalRetryLinks(value)).toBeUndefined()
    }
  })

  it('rejects a whole ambiguous batch rather than hiding part of its failures', () => {
    for (const rows of [
      [link('a', 'b'), link('a', 'c')],
      [link('a', 'c'), link('b', 'c')],
      [link('a', 'b'), link('b', 'a')],
      [link('a', 'b'), link('x', 'y'), link('y', 'z'), link('z', 'x')],
    ]) expect(normalizeGoalRetryLinks(rows)).toBeUndefined()
  })

  it('bounds raw metadata before deduplication and accepts the complete maximum chain', () => {
    const rows = Array.from({ length: MAX_GOAL_RETRY_LINKS }, (_, index) => link('t' + index, 't' + (index + 1)))
    expect(normalizeGoalRetryLinks([...rows].reverse())).toEqual(rows)
    expect(normalizeGoalRetryLinks([...rows, link('t256', 't257')])).toBeUndefined()
    expect(normalizeGoalRetryLinks(Array.from({ length: MAX_GOAL_RETRY_LINKS + 1 }, () => link('a', 'b')))).toBeUndefined()
  })
})
