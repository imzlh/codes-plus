import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UiMessage } from '../../types/codex'

const getThreadItem = vi.hoisted(() => vi.fn())
vi.mock('../../api/codexGateway', () => ({ getThreadItem }))

import { cachedThreadToolOutput, readThreadToolOutput, threadToolOutputKey } from './threadToolOutputContent'

function command(id: string, overrides: Partial<UiMessage> = {}): UiMessage {
  return {
    id, role: 'system', turnId: 'turn-1', messageType: 'commandExecution', text: 'bun test', outputDeferred: true,
    commandExecution: { command: 'bun test', cwd: '/work', status: 'completed', aggregatedOutput: 'preview', exitCode: 0 },
    ...overrides,
  }
}

describe('shared tool output reads', () => {
  beforeEach(() => getThreadItem.mockReset())

  it('copies inline and running output without fetching a historical snapshot', async () => {
    const inline = command('inline', { outputDeferred: false })
    const running = command('running')
    running.commandExecution!.status = 'inProgress'
    running.commandExecution!.aggregatedOutput = 'current streamed text'
    await expect(readThreadToolOutput('thread-1', inline)).resolves.toBe('preview')
    await expect(readThreadToolOutput('thread-1', running)).resolves.toBe('current streamed text')
    expect(getThreadItem).not.toHaveBeenCalled()
  })

  it('shares an in-flight read between expanding and copying, then caches the complete output', async () => {
    const message = command('shared')
    let resolve!: (value: UiMessage) => void
    getThreadItem.mockReturnValueOnce(new Promise<UiMessage>(done => { resolve = done }))
    const expanded = readThreadToolOutput('thread-1', message)
    const copied = readThreadToolOutput('thread-1', message)
    expect(copied).toBe(expanded)
    expect(getThreadItem).toHaveBeenCalledExactlyOnceWith('thread-1', 'turn-1', 'shared')
    const complete = command('shared', { outputDeferred: false })
    complete.commandExecution!.aggregatedOutput = 'complete output beyond the preview'
    resolve(complete)
    await expect(Promise.all([expanded, copied])).resolves.toEqual([
      'complete output beyond the preview', 'complete output beyond the preview',
    ])
    expect(cachedThreadToolOutput(threadToolOutputKey('thread-1', message))).toBe('complete output beyond the preview')
    await expect(readThreadToolOutput('thread-1', message)).resolves.toBe('complete output beyond the preview')
    expect(getThreadItem).toHaveBeenCalledTimes(1)
  })

  it('does not confuse the same item ID in different threads or turns', async () => {
    getThreadItem.mockImplementation(async (_thread: string, turn: string, id: string) => {
      const result = command(id, { turnId: turn, outputDeferred: false })
      result.commandExecution!.aggregatedOutput = _thread + '/' + turn
      return result
    })
    await expect(readThreadToolOutput('thread-a', command('same'))).resolves.toBe('thread-a/turn-1')
    await expect(readThreadToolOutput('thread-b', command('same'))).resolves.toBe('thread-b/turn-1')
    await expect(readThreadToolOutput('thread-a', command('same', { turnId: 'turn-2' }))).resolves.toBe('thread-a/turn-2')
    expect(getThreadItem).toHaveBeenCalledTimes(3)
  })

  it('reports failed or mismatched reads instead of returning the preview and allows a retry', async () => {
    const message = command('retry')
    getThreadItem.mockRejectedValueOnce(new Error('network unavailable'))
    await expect(readThreadToolOutput('thread-1', message)).rejects.toThrow('network unavailable')
    getThreadItem.mockResolvedValueOnce({ ...message, messageType: 'mcpToolCall' })
    await expect(readThreadToolOutput('thread-1', message)).rejects.toThrow('Unexpected thread item type')
    getThreadItem.mockResolvedValueOnce(message)
    await expect(readThreadToolOutput('thread-1', message)).rejects.toThrow('Unexpected thread item type')
    const result = command('retry', { outputDeferred: false })
    result.commandExecution!.aggregatedOutput = 'retried output'
    getThreadItem.mockResolvedValueOnce(result)
    await expect(readThreadToolOutput('thread-1', message)).resolves.toBe('retried output')
    expect(getThreadItem).toHaveBeenCalledTimes(4)
  })

  it('supports MCP output including an empty complete result', async () => {
    const message: UiMessage = {
      id: 'mcp-empty', turnId: 'turn-1', role: 'system', text: 'Tool', messageType: 'mcpToolCall', outputDeferred: true,
      toolCall: { name: 'example.lookup', kind: 'mcp', status: 'completed', output: 'preview' },
    }
    getThreadItem.mockResolvedValueOnce({ ...message, outputDeferred: false, toolCall: { ...message.toolCall, output: '' } })
    await expect(readThreadToolOutput('thread-1', message)).resolves.toBe('')
    await expect(readThreadToolOutput('thread-1', message)).resolves.toBe('')
    expect(getThreadItem).toHaveBeenCalledTimes(1)
  })
})
