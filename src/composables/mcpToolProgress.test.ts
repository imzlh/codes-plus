import { describe, expect, it } from 'vitest'
import { appendMcpToolProgress } from './mcpToolProgress'

describe('appendMcpToolProgress', () => {
  it('keeps progress ordered and ignores duplicate tail updates', () => {
    const initial = { kind: 'mcp' as const, name: 'server · tool', status: 'inProgress' as const }
    const first = appendMcpToolProgress(initial, 'Connecting')
    expect(appendMcpToolProgress(first, 'Connecting')).toBe(first)
    expect(appendMcpToolProgress(first, 'Reading')).toEqual({
      ...first,
      progress: ['Connecting', 'Reading'],
    })
  })

  it('ignores empty progress messages', () => {
    const initial = { kind: 'mcp' as const, name: 'server · tool', status: 'inProgress' as const }
    expect(appendMcpToolProgress(initial, '  ')).toBe(initial)
  })

  it('extends a cumulative snapshot once per update, keeping nonconsecutive repeats', () => {
    const current = { kind: 'mcp' as const, name: 'server · tool', status: 'inProgress' as const, progress: ['A', 'B'] }
    const next = appendMcpToolProgress(current, ' C ')
    expect(next.progress).toEqual(['A', 'B', 'C'])
    expect(appendMcpToolProgress(next, 'A').progress).toEqual(['A', 'B', 'C', 'A'])
    expect(current.progress).toEqual(['A', 'B'])
  })

  it('retains only the last 40 messages when continuing a full snapshot', () => {
    const progress = Array.from({ length: 40 }, (_, index) => String(index))
    const current = { kind: 'mcp' as const, name: 'server · tool', status: 'inProgress' as const, progress }
    expect(appendMcpToolProgress(current, '40').progress).toEqual([...progress.slice(1), '40'])
  })
})
