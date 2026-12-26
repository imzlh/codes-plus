import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeferredDiffStore } from '../server/deferredDiffStore'
import type { UiFileChange } from '../types/codex'
import { rpcCall } from './codexRpcClient'
import { loadFileChangeDiff } from './deferredDiff'

vi.mock('./codexRpcClient')
const rpc = vi.mocked(rpcCall)
const change: UiFileChange = {
  path: 'src/example.ts', operation: 'update', diff: '', addedLineCount: 1, removedLineCount: 0,
}

describe('deferred file changes', () => {
  afterEach(() => vi.resetAllMocks())

  it('shows the first validated chunk while the second is pending without caching an incomplete version', async () => {
    const diffRef = '1'.repeat(64)
    const start = { ref: diffRef, offset: 0, text: '+first\n', total: 13 }
    let finish!: (chunk: typeof start) => void
    const second = new Promise<typeof start>(resolve => { finish = resolve })
    const controller = new AbortController()
    const preview = vi.fn()
    rpc.mockResolvedValueOnce(start).mockReturnValueOnce(second)
    const pending = loadFileChangeDiff({ ...change, diffRef }, controller.signal, undefined, preview)
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledTimes(2))
    expect(preview).toHaveBeenCalledExactlyOnceWith(start.text)
    controller.abort()
    finish({ ...start, offset: start.text.length, text: '+last\n' })
    await expect(pending).rejects.toBe(controller.signal.reason)
    rpc.mockResolvedValueOnce({ ...start, text: '+first\n+last\n' })
    await expect(loadFileChangeDiff({ ...change, diffRef }, new AbortController().signal)).resolves.toBe('+first\n+last\n')
    expect(rpc).toHaveBeenCalledTimes(3)
  })

  it('previews a bounded, ordered prefix across inline, cached and remote edits only once', async () => {
    const store = new DeferredDiffStore()
    const first = store.put('t', 'turn', 'one', '+one')!
    const prefix = '+zero\n+one\n'
    const line = '+' + 'x'.repeat(32_767 - prefix.length - 1)
    const second = store.put('t', 'turn', 'two', line + '🌱remote tail\n')!
    const third = store.put('t', 'turn', 'three', '-last')!
    rpc.mockImplementation(async (_method, params) => store.read(params))
    const signal = new AbortController().signal
    await loadFileChangeDiff({ ...change, diffRef: first }, signal)
    const diffParts = [{ diff: '+zero' }, ...[first, second, third].map(diffRef => ({ diff: '', diffRef }))]
    const preview = vi.fn()
    await expect(loadFileChangeDiff({ ...change, diffParts }, signal, undefined, preview))
      .resolves.toBe(prefix + line + '🌱remote tail\n-last')
    expect(preview).toHaveBeenCalledExactlyOnceWith(prefix + line)
    preview.mockClear()
    await loadFileChangeDiff({ ...change, diffParts }, signal, undefined, preview)
    expect(preview).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledTimes(4)
  })

  it('reads by UTF-16 offset, including a shortened chunk at an emoji, and reuses the complete version', async () => {
    const store = new DeferredDiffStore()
    const text = '+'.repeat(32_767) + '🌱' + '行'.repeat(32_768)
    const diffRef = store.put('t', 'turn', 'item', text)!
    rpc.mockImplementation(async (_method, params) => store.read(params))
    const signal = new AbortController().signal
    const progress = vi.fn()
    await expect(loadFileChangeDiff({ ...change, diffRef }, signal, progress)).resolves.toBe(text)
    expect(progress.mock.calls).toEqual([[32_767, text.length], [65_535, text.length], [text.length, text.length]])
    await expect(loadFileChangeDiff({ ...change, diffRef }, signal)).resolves.toBe(text)
    expect(rpc.mock.calls).toEqual([0, 32_767, 65_535].map(offset => ['codes/diff/read', { ref: diffRef, offset }, signal]))
  })

  it('pins all versions before the first await, merges in order and reuses repeated versions', async () => {
    const store = new DeferredDiffStore()
    const a = store.put('t', 'turn', 'first', '+first')!
    const b = store.put('t', 'turn', 'last', '-last')!
    const parts = [{ diff: '', diffRef: a }, { diff: '+middle' }, { diff: '', diffRef: b }, { diff: '', diffRef: a }]
    const progress = vi.fn()
    rpc.mockImplementation(async (_method, params) => store.read(params))
    const pending = loadFileChangeDiff({ ...change, diffParts: parts }, new AbortController().signal, progress)
    expect(rpc).toHaveBeenCalledTimes(1)
    parts[2].diffRef = a
    await expect(pending).resolves.toBe('+first\n+middle\n-last\n+first')
    expect(progress.mock.calls).toEqual([[1, 4], [2, 4], [3, 4], [4, 4]])
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('keeps recently reopened versions while evicting older ones', async () => {
    const store = new DeferredDiffStore()
    const files = Array.from({ length: 33 }, (_, i) => ({ ...change, diffRef: store.put('t', 'turn', 'item', '+' + i)! }))
    rpc.mockImplementation(async (_method, params) => store.read(params))
    const signal = new AbortController().signal
    for (const file of files.slice(0, 32)) await loadFileChangeDiff(file, signal)
    await loadFileChangeDiff(files[0], signal)
    await loadFileChangeDiff(files[32], signal)
    rpc.mockClear()
    await expect(loadFileChangeDiff(files[0], signal)).resolves.toBe('+0')
    await expect(loadFileChangeDiff(files[1], signal)).resolves.toBe('+1')
    expect(rpc).toHaveBeenCalledExactlyOnceWith('codes/diff/read', { ref: files[1].diffRef, offset: 0 }, signal)
  })

  it('does not accept a late response after cancellation or cache the partial text', async () => {
    const diffRef = 'c'.repeat(64)
    const controller = new AbortController()
    const first = { ref: diffRef, offset: 0, text: 'ab', total: 4 }
    rpc.mockResolvedValueOnce(first).mockImplementationOnce(async () => {
      controller.abort()
      return { ...first, offset: 2, text: 'cd' }
    })
    const progress = vi.fn()
    await expect(loadFileChangeDiff({ ...change, diffRef }, controller.signal, progress)).rejects.toMatchObject({ name: 'AbortError' })
    expect(progress.mock.calls).toEqual([[2, 4]])
    rpc.mockResolvedValueOnce({ ...first, text: 'abcd' })
    await expect(loadFileChangeDiff({ ...change, diffRef }, new AbortController().signal)).resolves.toBe('abcd')
    expect(rpc).toHaveBeenCalledTimes(3)
  })

  it('stops on abort between chunks and ignores invalid references without sending RPC', async () => {
    const controller = new AbortController()
    const diffRef = 'd'.repeat(64)
    rpc.mockResolvedValueOnce({ ref: diffRef, offset: 0, text: 'a', total: 2 })
    await expect(loadFileChangeDiff({ ...change, diffRef }, controller.signal, () => controller.abort())).rejects.toMatchObject({ name: 'AbortError' })
    await expect(loadFileChangeDiff({ ...change, diffRef }, controller.signal)).rejects.toBe(controller.signal.reason)
    await expect(loadFileChangeDiff({ ...change, diffRef: 'invalid' }, new AbortController().signal)).rejects.toMatchObject({ code: 'invalid_response' })
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['version changed', { ref: '0'.repeat(64) }], ['offset skipped', { offset: 3 }], ['total changed', { total: 5 }],
    ['empty chunk', { text: '' }], ['overrun', { text: 'cde' }], ['missing text', { text: null }],
  ])('rejects an incomplete read: %s', async (_name, invalid) => {
    const diffRef = 'e'.repeat(64)
    rpc.mockResolvedValueOnce({ ref: diffRef, offset: 0, text: 'ab', total: 4 })
      .mockResolvedValueOnce({ ref: diffRef, offset: 2, text: 'cd', total: 4, ...invalid })
    await expect(loadFileChangeDiff({ ...change, diffRef }, new AbortController().signal)).rejects.toMatchObject({ code: 'invalid_response' })
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('rejects oversized responses and propagates expiration without retry', async () => {
    const diffRef = 'f'.repeat(64)
    const preview = vi.fn()
    const read = () => loadFileChangeDiff({ ...change, diffRef }, new AbortController().signal, undefined, preview)
    const expired = new Error('Deferred diff is no longer available')
    rpc.mockResolvedValueOnce({ ref: diffRef, offset: 0, text: 'a'.repeat(32_769), total: 32_769 })
      .mockResolvedValueOnce({ ref: diffRef, offset: 0, text: 'a', total: 2 ** 31 })
      .mockRejectedValueOnce(expired)
    await expect(read()).rejects.toMatchObject({ code: 'invalid_response' })
    await expect(read()).rejects.toMatchObject({ code: 'invalid_response' })
    await expect(read()).rejects.toBe(expired)
    expect(preview).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledTimes(3)
  })
})
