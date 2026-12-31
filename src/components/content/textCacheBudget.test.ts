import { describe, expect, it } from 'vitest'
import { createTextCacheBudget } from './textCacheBudget'

describe('shared text cache character budget', () => {
  it('keeps the local entry cap and refreshes hits without estimating them again', () => {
    const budget = createTextCacheBudget(100)
    let estimates = 0
    const cache = budget.createCache<string>(2, (key, value) => {
      estimates++
      return key.length + value.length
    })
    cache.set('old', '')
    cache.set('second', '2')
    expect(cache.get('old')).toBe('')
    cache.set('third', '3')
    expect(cache.get('second')).toBeUndefined()
    expect(cache.get('old')).toBe('')
    expect(estimates).toBe(3)
    expect(budget.usedCharacterWeight).toBe(9)
  })

  it('evicts the globally oldest cache entry after a newer entry is touched', () => {
    type Entry = { text: string }
    const budget = createTextCacheBudget(30)
    const history = budget.createCache<Entry>(10, (key, entry) => key.length + entry.text.length)
    const live = budget.createCache<Entry>(10, (key, entry) => key.length + entry.text.length)
    const mounted = { text: 'prefix' }
    history.set('old', { text: 'first' })
    live.set('live', mounted)
    expect(history.get('old')).toBeDefined()

    live.set('reply', { text: '1234567890123456' })

    expect(history.get('old')).toBeDefined()
    expect(live.get('live')).toBeUndefined()
    expect(live.get('reply')).toBeDefined()
    expect(mounted.text).toBe('prefix')
    expect(budget.usedCharacterWeight).toBe(29)
  })

  it('does not cache one entry larger than the entire budget', () => {
    const budget = createTextCacheBudget(10)
    const cache = budget.createCache<string>(10, (key, value) => key.length + value.length)
    cache.set('old', 'value')

    expect(cache.set('large', 'abcdef')).toBe('abcdef')

    expect(cache.get('old')).toBe('value')
    expect(cache.get('large')).toBeUndefined()
    expect(budget.usedCharacterWeight).toBe(8)
  })

  it('accounts for replacement, deletion and clear exactly once', () => {
    const budget = createTextCacheBudget(100)
    const first = budget.createCache<string>(10, (key, value) => key.length + value.length)
    const second = budget.createCache<string>(10, (key, value) => key.length + value.length)
    first.set('key', 'one')
    expect(budget.usedCharacterWeight).toBe(6)

    first.set('key', 'longer')
    expect(budget.usedCharacterWeight).toBe(9)

    second.set('id', 'value')
    expect(budget.usedCharacterWeight).toBe(16)
    first.delete('key')
    first.delete('key')
    expect(budget.usedCharacterWeight).toBe(7)

    second.clear()
    expect(budget.usedCharacterWeight).toBe(0)
  })

  it('bounds prefix history while retaining the most recent value', () => {
    const budget = createTextCacheBudget(8_000_000)
    const cache = budget.createCache<string>(1200, (key, value) => key.length + value.length)
    let body = ''
    let firstPrefix = ''

    for (let tick = 0; tick < 600; tick += 1) {
      body += (tick === 0 ? '' : ' ') + String(tick).padStart(4, '0')
        + ' live assistant delta: revise the local benchmark fixture safely.'
      if (tick === 0) firstPrefix = body
      cache.set(body, body)
    }

    expect(cache.get(firstPrefix)).toBeUndefined()
    expect(cache.get(body)).toBe(body)
    expect(budget.usedCharacterWeight).toBeLessThanOrEqual(8_000_000)
  })
})
