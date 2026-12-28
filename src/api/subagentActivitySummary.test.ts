import { afterEach, describe, expect, it, vi } from 'vitest'
import { rpcCall } from './codexRpcClient'
import { clearSubagentActivitySummaryCache, readSubagentActivitySummary } from './subagentActivitySummary'

vi.mock('./codexRpcClient')
const rpc = vi.mocked(rpcCall)

describe('subagent activity summary', () => {
  afterEach(() => {
    clearSubagentActivitySummaryCache()
    vi.resetAllMocks()
  })

  it('loads only the latest turn header then bounded compact metadata, and caches per parent action', async () => {
    rpc.mockResolvedValueOnce({ data: [{ id: 'child-turn', items: [] }] })
      .mockResolvedValueOnce({ data: [
        { turnId: 'child-turn', record: { type: 'command' } },
        { turnId: 'child-turn', record: { type: 'command' } },
        { turnId: 'child-turn', record: { type: 'fileEdits', files: [
          { path: 'src/a.ts', added: 2, removed: 1 },
          { path: 'src/a.ts', added: 1, removed: 0 },
          { path: 'src/b.ts', added: 0, removed: 4 },
        ] } },
        { turnId: 'child-turn', record: { type: 'commentary', text: 'not copied' } },
      ] })

    const first = readSubagentActivitySummary('parent-action', 'child-thread')
    const replay = readSubagentActivitySummary('parent-action', 'child-thread')
    await expect(first).resolves.toEqual({ commandCount: 2, editedFileCount: 2 })
    await expect(replay).resolves.toEqual({ commandCount: 2, editedFileCount: 2 })
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc).toHaveBeenNthCalledWith(1, 'thread/turns/list', {
      threadId: 'child-thread', limit: 1, sortDirection: 'desc', itemsView: 'notLoaded',
    })
    expect(rpc).toHaveBeenNthCalledWith(2, 'thread/metadata/list', {
      threadId: 'child-thread', turnId: 'child-turn', limit: 128,
    })
  })

  it('caches a failed lookup for the same parent action and separates later parent actions', async () => {
    rpc.mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce({ data: [{ id: 'turn-2' }] })
      .mockResolvedValueOnce({ data: [{ record: { type: 'command' } }] })

    await expect(readSubagentActivitySummary('action-a', 'child')).resolves.toBeNull()
    await expect(readSubagentActivitySummary('action-a', 'child')).resolves.toBeNull()
    await expect(readSubagentActivitySummary('action-b', 'child')).resolves.toEqual({ commandCount: 1, editedFileCount: 0 })
    expect(rpc).toHaveBeenCalledTimes(3)
  })

  it('returns null when there is no child turn', async () => {
    rpc.mockResolvedValueOnce({ data: [] })
    await expect(readSubagentActivitySummary('action', 'empty-child')).resolves.toBeNull()
    expect(rpc).toHaveBeenCalledExactlyOnceWith('thread/turns/list', {
      threadId: 'empty-child', limit: 1, sortDirection: 'desc', itemsView: 'notLoaded',
    })
  })
})
