import { describe, expect, it } from 'vitest'
import { createThreadProjectionCache, type ThreadProjectionCacheKey } from './useDesktopState'
import type { UiMessage } from '../types/codex'

function key(overrides: Partial<ThreadProjectionCacheKey> = {}): ThreadProjectionCacheKey {
  const messages: UiMessage[] = []
  return {
    persisted: messages,
    optimisticSource: messages,
    optimisticFiltered: messages,
    livePlanSource: messages,
    liveCommandsSource: messages,
    liveFileChangesSource: messages,
    liveTurnDiffSource: messages,
    liveAgentSource: messages,
    liveMessageOrder: {},
    goalRetryHistoryRevision: 1,
    goalRetryHistoryVisible: messages,
    goalRetryActivityRevision: 1,
    goalRetryActivityVisible: messages,
    turnIndices: undefined,
    parentThreadId: null,
    summaries: {},
    closingTurn: undefined,
    runtimeStatus: 'idle',
    selectedOrInspected: false,
    completedItems: undefined,
    projectionRevision: 1,
    ...overrides,
  }
}

describe('thread projection cache', () => {
  it('reuses a result for an identical per-thread tuple', () => {
    const cache = createThreadProjectionCache()
    const projection: UiMessage[] = [{ id: 'one', role: 'user', text: 'one' }]
    const first = key()

    cache.set('thread-a', first, projection)

    expect(cache.get('thread-a', first)).toBe(projection)
    expect(cache.get('thread-a', { ...first })).toBe(projection)
  })

  it('keeps entries isolated and invalidates all result-affecting tuple fields', () => {
    const cache = createThreadProjectionCache()
    const projection: UiMessage[] = [{ id: 'one', role: 'user', text: 'one' }]
    const first = key()

    cache.set('thread-a', first, projection)

    expect(cache.get('thread-b', first)).toBeUndefined()
    expect(cache.get('thread-a', { ...first, projectionRevision: 2 })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, parentThreadId: 'parent' })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, summaries: { turn: { turnId: 'turn', durationMs: 1 } } })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, persisted: [] })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, livePlanSource: [] })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, liveMessageOrder: {} })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, goalRetryHistoryVisible: [] })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, goalRetryActivityRevision: 2 })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, turnIndices: {} })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, closingTurn: 'turn' })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, runtimeStatus: 'working' })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, selectedOrInspected: true })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, completedItems: new Set(['item']) })).toBeUndefined()
    expect(cache.get('thread-a', { ...first, optimisticFiltered: [] })).toBeUndefined()
  })

  it('clears one thread without disturbing another entry', () => {
    const cache = createThreadProjectionCache()
    const projection: UiMessage[] = [{ id: 'one', role: 'user', text: 'one' }]
    const first = key()
    const second = key({ parentThreadId: 'other' })

    cache.set('thread-a', first, projection)
    cache.set('thread-b', second, projection)
    cache.clear('thread-a')

    expect(cache.get('thread-a', first)).toBeUndefined()
    expect(cache.get('thread-b', second)).toBe(projection)
  })
})
