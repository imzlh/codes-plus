import { afterEach, describe, expect, it, vi } from 'vitest'
import { rpcCall } from './codexRpcClient'
import { clearSubagentActivitySummaryCache, readSubagentActivitySummary, subagentActivitySummaryParts } from './subagentActivitySummary'

vi.mock('./codexRpcClient')
const rpc = vi.mocked(rpcCall)

describe('subagent activity summary', () => {
  afterEach(() => {
    clearSubagentActivitySummaryCache()
    vi.resetAllMocks()
  })

  it('requests only the tiny server projection and caches it per parent action', async () => {
    rpc.mockResolvedValueOnce({ turnId: 'child-turn', callCount: 3, exploredCallCount: 1, ranCommandCount: 2, rawItem: { aggregatedOutput: 'must not be returned by the bridge' } })
    const first = readSubagentActivitySummary('parent-action', 'child-thread')
    const replay = readSubagentActivitySummary('parent-action', 'child-thread')

    await expect(first).resolves.toEqual({ callCount: 3, exploredCallCount: 1, ranCommandCount: 2 })
    await expect(replay).resolves.toEqual({ callCount: 3, exploredCallCount: 1, ranCommandCount: 2 })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('codes/thread/subagentActivitySummary', { threadId: 'child-thread' })
  })

  it('caches a failed lookup for the same parent action and separates later parent actions', async () => {
    rpc.mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce({ callCount: 1, exploredCallCount: 0, ranCommandCount: 1 })

    await expect(readSubagentActivitySummary('action-a', 'child')).resolves.toBeNull()
    await expect(readSubagentActivitySummary('action-a', 'child')).resolves.toBeNull()
    await expect(readSubagentActivitySummary('action-b', 'child')).resolves.toEqual({ callCount: 1, exploredCallCount: 0, ranCommandCount: 1 })
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it.each([
    { callCount: 0, exploredCallCount: 0, ranCommandCount: 0 },
    { callCount: 2, exploredCallCount: 1, ranCommandCount: 0 },
    { callCount: 2, exploredCallCount: 0, ranCommandCount: 2 },
    { callCount: 3, exploredCallCount: 1, ranCommandCount: 2 },
  ])('accepts the bounded TUI projection %#', async summary => {
    rpc.mockResolvedValueOnce(summary)
    await expect(readSubagentActivitySummary('action', 'child')).resolves.toEqual(summary)
  })

  it.each([
    { callCount: 1, exploredCallCount: 1, ranCommandCount: 1 },
    { callCount: -1, exploredCallCount: 0, ranCommandCount: 0 },
    { callCount: 1, exploredCallCount: 0, ranCommandCount: 2 },
    { callCount: 1, exploredCallCount: '1', ranCommandCount: 0 },
    { callCount: Number.MAX_SAFE_INTEGER + 1, exploredCallCount: 0, ranCommandCount: 0 },
  ])('rejects malformed or inconsistent summary %#', async summary => {
    rpc.mockResolvedValueOnce(summary)
    await expect(readSubagentActivitySummary('action', 'child')).resolves.toBeNull()
  })

  it.each([
    [{ callCount: 3, exploredCallCount: 1, ranCommandCount: 2 }, [
      { key: 'Explored files' }, { key: 'Ran {count} commands', count: 2 },
    ]],
    [{ callCount: 2, exploredCallCount: 0, ranCommandCount: 2 }, [
      { key: 'Ran {count} commands', count: 2 },
    ]],
    [{ callCount: 2, exploredCallCount: 2, ranCommandCount: 0 }, [
      { key: 'Explored files' },
    ]],
    // Any unsuccessful or unfinished non-shell command leaves a gap and
    // suppresses the TUI summary rather than presenting a partial count.
    [{ callCount: 3, exploredCallCount: 1, ranCommandCount: 1 }, []],
    [{ callCount: 1, exploredCallCount: 0, ranCommandCount: 1 }, []],
    [null, []],
  ] as const)('formats the TUI group label only for a complete multi-call summary %#', (summary, expected) => {
    expect(subagentActivitySummaryParts(summary)).toEqual(expected)
  })
})
