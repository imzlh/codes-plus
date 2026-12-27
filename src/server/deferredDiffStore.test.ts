import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeferredDiffStore, MAX_DEFERRED_DIFF_ENTRIES } from './deferredDiffStore'

const chunk = 32 * 1024
const mib = 1024 * 1024

afterEach(() => { vi.useRealTimers() })

describe('deferred diff storage', () => {
  it('isolates versions, scopes and UTF-16 content, and clears only the requested thread', () => {
    const store = new DeferredDiffStore()
    const ref = store.put('a', 'b', 'c', '+é')!
    expect(ref).toMatch(/^[a-f0-9]{64}$/u)
    expect(store.put('a', 'b', 'c', '+é')).toBe(ref)
    const other = store.put('ab', '', 'c', '+é')!
    const refs = [ref, other, store.put('a', 'b', 'd', '+é'), store.put('a', 'b', 'c', '+new'),
      store.put('a', 'b', 'c', '\ud800'), store.put('a', 'b', 'c', '\ud801')]
    expect(new Set(refs).size).toBe(refs.length)
    expect(store.read({ ref, offset: 0 }).text).toBe('+é')
    store.clear('a')
    expect(() => store.read({ ref, offset: 0 })).toThrow('no longer available')
    expect(store.read({ ref: other, offset: 0 }).text).toBe('+é')
    store.clear()
    expect(store.has(other)).toBe(false)
  })

  it('returns bounded pieces without splitting a surrogate pair and rejects invalid cursors', () => {
    const store = new DeferredDiffStore()
    const prefix = '字'.repeat(chunk - 1)
    const diff = prefix + '🐱\n+尾行'
    const ref = store.put('a', 'b', 'c', diff)!
    expect(store.read({ ref, offset: 0 })).toEqual({ ref, offset: 0, total: diff.length, text: prefix })
    expect(store.read({ ref, offset: prefix.length }).text).toBe('🐱\n+尾行')
    const invalid = [-1, '1', NaN, 1.2, chunk, diff.length + 1].map(offset => ({ ref, offset }))
    for (const params of [null, {}, { ref: 'invalid', offset: 0 }, ...invalid]) {
      expect(() => store.read(params)).toThrow(RangeError)
    }
  })

  it('refuses new content when all entries are leased, then evicts the least recently read', () => {
    vi.useFakeTimers()
    const store = new DeferredDiffStore()
    const diff = 'a'.repeat(chunk + 1)
    const refs = Array.from({ length: MAX_DEFERRED_DIFF_ENTRIES - 1 }, (_, i) => store.put('t', 'r', String(i), diff)!)
    for (const ref of refs) store.read({ ref, offset: 0 })
    expect(store.put('other', 'r', 'item', diff)).toBeUndefined()
    expect(refs.every(ref => store.has(ref))).toBe(true)
    vi.advanceTimersByTime(16_000)
    store.read({ ref: refs[0], offset: chunk })
    expect(store.put('other', 'r', 'item', diff)).toBeDefined()
    expect(store.has(refs[0])).toBe(true)
    expect(store.has(refs[1])).toBe(false)
  })

  it('keeps other items available while two browsers read an old version at different rates', () => {
    vi.useFakeTimers()
    const store = new DeferredDiffStore()
    const stable = store.put('other', 'b', 'c', '+stable')!
    const first = store.put('a', 'b', 'c', 'x'.repeat(chunk * 3))!
    store.read({ ref: first, offset: 0 })
    vi.advanceTimersByTime(10_000)
    store.read({ ref: first, offset: chunk })
    store.read({ ref: first, offset: 0 })
    store.read({ ref: first, offset: chunk * 2 })
    vi.advanceTimersByTime(10_000)
    const flood = (label: string, count = 1_600) => {
      for (let i = 0; i < count; i++) store.put('a', 'b', 'c', label + i)
    }
    flood('first-')
    expect(store.read({ ref: first, offset: chunk * 2 }).text).toBe('x'.repeat(chunk))
    vi.advanceTimersByTime(16_000)
    flood('second-', 3_500)
    expect(store.has(first)).toBe(false)
    expect(store.read({ ref: stable, offset: 0 }).text).toBe('+stable')
  })

  it('evicts by byte budget and never splices a new large update into a download', () => {
    const store = new DeferredDiffStore()
    const original = '+'.repeat(Math.ceil(8.1 * mib)) + 'old'
    const ref = store.put('t', 'r', 'item', original)!
    const parts = [store.read({ ref, offset: 0 }).text]
    const body = '-'.repeat(Math.ceil(4.1 * mib))
    const versions: string[] = []
    for (let i = 0; i < 8; i++) {
      for (const id of ['diff', 'file']) versions.push(store.put('a', 'b', id, body + i)!)
    }
    expect(versions.every(Boolean)).toBe(true)
    expect(store.has(versions[0])).toBe(false)
    expect(versions.slice(-2).every(version => store.has(version))).toBe(true)
    for (let offset = parts[0].length; offset < original.length;) {
      const { text } = store.read({ ref, offset })
      if (!text || text.length > chunk) throw new Error('Invalid chunk size')
      parts.push(text)
      offset += text.length
    }
    expect(parts.join('') === original).toBe(true)
    expect(store.put('t', 'r', 'item', 'x'.repeat(32 * mib + 1))).toBeUndefined()
  })
})
