import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UiMessage, UiThread } from '../types/codex'
import { CodexApiError } from './codexErrors'
import { rpcCall } from './codexRpcClient'
import { createThreadPreviewReader, lastThreadReply } from './threadPreview'

vi.mock('./codexRpcClient')
const rpc = vi.mocked(rpcCall)

const thread: UiThread = {
  id: 'preview', title: 'Check navigation', preview: 'Original request',
  path: '', projectName: 'app', cwd: '/app', hasWorktree: false,
  createdAtIso: '2026-01-01T00:00:00Z', updatedAtIso: '2026-01-01T01:00:00Z',
  inProgress: false, unread: true,
}

function summary(...items: unknown[]) {
  return { data: [{ id: 'last', items }] }
}

describe('thread previews', () => {
  afterEach(() => vi.resetAllMocks())

  it('shares one summary read for pending and repeated hovers and skips activity text', async () => {
    rpc.mockResolvedValueOnce(summary(
      { type: 'userMessage', content: [] },
      { type: 'agentMessage', text: 'An earlier reply' },
      { type: 'agentMessage', phase: 'final_answer', text: '  Navigation fixed.  ' },
      { type: 'agentMessage', phase: 'commentary', text: 'Progress' },
      { type: 'plan', text: 'Plan' },
      { type: 'reasoning', text: 'Internal text' },
    ))
    const read = createThreadPreviewReader()
    expect(await Promise.all([read(thread), read({ ...thread })])).toEqual(['Navigation fixed.', 'Navigation fixed.'])
    expect(await read({ ...thread, unread: false })).toBe('Navigation fixed.')
    expect(rpc).toHaveBeenCalledExactlyOnceWith('thread/turns/list', {
      threadId: thread.id, limit: 1, sortDirection: 'desc', itemsView: 'summary',
    })
  })

  it('retries failed reads, separates thread versions and caches a successful empty summary', async () => {
    rpc.mockRejectedValueOnce(new CodexApiError('Unavailable', { code: 'rpc_error', status: 502, method: 'thread/turns/list' }))
      .mockResolvedValueOnce(summary({ type: 'agentMessage', text: 'Legacy reply' }))
      .mockResolvedValueOnce(summary({ type: 'agentMessage', phase: 'commentary', text: 'Checking' }))
      .mockResolvedValueOnce(summary({ type: 'agentMessage', text: 'Other reply' }))
    const read = createThreadPreviewReader()
    expect(await read(thread)).toBe('')
    expect(await read(thread)).toBe('Legacy reply')
    const next = { ...thread, updatedAtIso: '2026-01-01T02:00:00Z' }
    expect(await read(next)).toBe('')
    expect(await read(next)).toBe('')
    expect(await read({ ...next, id: 'other' })).toBe('Other reply')
    expect(rpc).toHaveBeenCalledTimes(4)
  })

  it('reads only an answer from the current turn of loaded history', () => {
    const messages: UiMessage[] = [
      { id: 'old', turnId: 'one', role: 'assistant', text: 'Old answer' },
      { id: 'plan', turnId: 'two', role: 'assistant', text: 'Steps', messageType: 'plan' },
      { id: 'progress', turnId: 'two', role: 'assistant', phase: 'commentary', text: 'Checking' },
    ]
    expect(lastThreadReply(messages)).toBe('')
    messages.push({ id: 'done', turnId: 'two', role: 'assistant', phase: 'final_answer', text: 'New answer' })
    expect(lastThreadReply(messages)).toBe('New answer')
    messages.push({ id: 'next', role: 'user', text: 'Next request' })
    expect(lastThreadReply(messages)).toBe('')
  })
})
