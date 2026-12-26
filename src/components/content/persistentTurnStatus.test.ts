import { describe, expect, it } from 'vitest'
import { formatPersistentDuration, persistentElapsedMs, persistentRemainingMs } from './persistentTurnStatus'

describe('persistent turn timer', () => {
  it('formats elapsed and remaining durations without going below zero', () => {
    expect(persistentElapsedMs(10_000, 97_000)).toBe(87_000)
    expect(persistentRemainingMs(10_000, 90_000, 97_000)).toBe(3_000)
    expect(persistentRemainingMs(10_000, 90_000, 101_000)).toBe(0)
    expect(persistentElapsedMs(null, 97_000)).toBeNull()
  })

  it('uses concise Chinese and English labels', () => {
    expect(formatPersistentDuration(87_000, 'zh-CN')).toBe('1分钟 27秒')
    expect(formatPersistentDuration(87_000, 'en')).toBe('1m 27s')
    expect(formatPersistentDuration(3_661_000, 'en')).toBe('1h 1m 1s')
  })
})
