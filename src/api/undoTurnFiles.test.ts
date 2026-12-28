import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexApiError } from './codexErrors'
import { reapplyTurnFiles, undoTurnFiles } from './codexGateway'
import { rpcCall } from './codexRpcClient'

vi.mock('./codexRpcClient')
const rpc = vi.mocked(rpcCall)

describe('undoTurnFiles', () => {
  afterEach(() => vi.resetAllMocks())

  it('sends only threadId and turnId through the RPC endpoint', async () => {
    rpc.mockResolvedValueOnce({ revertedPaths: [' src/a.ts ', 'docs/readme.md'] })

    await expect(undoTurnFiles(' thread-1 ', ' turn-1 ')).resolves.toEqual({
      revertedPaths: [' src/a.ts ', 'docs/readme.md'],
    })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('thread/undo-turn-files', { threadId: 'thread-1', turnId: 'turn-1' })
  })

  it('rejects a response without a non-empty reverted path', async () => {
    rpc.mockResolvedValueOnce({ revertedPaths: ['', 3, '  '] })
    await expect(undoTurnFiles('thread-1', 'turn-1')).rejects.toThrow('没有可撤销的文件改动')
  })

  it('preserves the original RPC error for conflicting edits', async () => {
    const error = new CodexApiError('后续编辑已改变 src/a.ts，无法安全撤销', {
      code: 'rpc_error', status: 409, method: 'thread/undo-turn-files',
    })
    rpc.mockRejectedValueOnce(error)
    await expect(undoTurnFiles('thread-1', 'turn-1')).rejects.toBe(error)
  })
})

describe('reapplyTurnFiles', () => {
  afterEach(() => vi.resetAllMocks())

  it('sends only threadId and turnId through the reapply RPC endpoint', async () => {
    rpc.mockResolvedValueOnce({ reappliedPaths: ['src/a.ts'] })

    await expect(reapplyTurnFiles(' thread-1 ', ' turn-1 ')).resolves.toEqual({
      reappliedPaths: ['src/a.ts'],
    })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('thread/reapply-turn-files', { threadId: 'thread-1', turnId: 'turn-1' })
  })

  it('rejects a response without a non-empty reapplied path', async () => {
    rpc.mockResolvedValueOnce({ reappliedPaths: ['', 3, '  '] })
    await expect(reapplyTurnFiles('thread-1', 'turn-1')).rejects.toThrow('没有可恢复的文件改动')
  })
})
