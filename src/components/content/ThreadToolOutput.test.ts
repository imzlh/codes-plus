import { describe, expect, it } from 'vitest'
import { commandOutputBottom, isOutputAtBottom, outputBottomGap } from './threadOutputScroll'

describe('command output scroll following', () => {
  it('treats a small bottom gap as pinned', () => {
    expect(outputBottomGap({ scrollHeight: 240, clientHeight: 100, scrollTop: 132 })).toBe(8)
    expect(isOutputAtBottom({ scrollHeight: 240, clientHeight: 100, scrollTop: 132 })).toBe(true)
    expect(isOutputAtBottom({ scrollHeight: 240, clientHeight: 100, scrollTop: 129 })).toBe(false)
  })

  it('returns the latest bottom only while following is enabled', () => {
    const output = { scrollHeight: 540, clientHeight: 240, scrollTop: 0 }
    expect(commandOutputBottom(output, true)).toBe(300)
    expect(commandOutputBottom(output, false)).toBeUndefined()
  })

  it('does not report a negative gap for short output', () => {
    expect(outputBottomGap({ scrollHeight: 80, clientHeight: 240, scrollTop: 0 })).toBe(0)
    expect(isOutputAtBottom({ scrollHeight: 80, clientHeight: 240, scrollTop: 0 })).toBe(true)
  })
})
