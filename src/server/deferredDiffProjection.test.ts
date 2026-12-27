import { describe, expect, it, vi } from 'vitest'
import { createSseNotificationDecoder } from '../api/sseNotificationProjection'
import { parseTurnDiff } from '../composables/turnDiff'
import type { UiFileChange } from '../types/codex'
import { DeferredDiffStore } from './deferredDiffStore'
import { projectDiffNotification, projectDiffPage } from './deferredDiffProjection'
import { createSseNotificationProjection } from './sseNotificationProjection'

const ids = { threadId: 'demo', turnId: 'turn' }
const itemId = 'edit'
const update = (diff: string, path = 'app.ts') => ({ path, diff, kind: { type: 'update' } })
const patch = (text: string, path = 'app.ts') =>
  'diff --git a/' + path + ' b/' + path + '\n--- a/' + path + '\n+++ b/' + path + '\n@@ -1 +1 @@\n-old\n+' + text + '\n'
const event = (method: string, params: object) => ({ method, params: { ...ids, ...params }, atIso: '2026-01-01T00:00:00Z' })

function contents(store: DeferredDiffStore, change: Pick<UiFileChange, 'diff' | 'diffRef'>): string {
  if (!change.diffRef) return change.diff
  const parts = []
  for (let offset = 0; ; ) {
    const { text, total } = store.read({ ref: change.diffRef, offset })
    parts.push(text)
    offset += text.length
    if (offset === total) return parts.join('')
  }
}

describe('on-demand large patches', () => {
  it('keeps live patches small when parallel tools evict snapshot bases, without changing history previews', () => {
    const store = new DeferredDiffStore()
    const encode = createSseNotificationProjection()
    const decode = createSseNotificationDecoder()
    const body = 'x'.repeat(176 * 1024)
    const history = { thread: { id: 'thread', turns: [{ id: 't', diff: patch(body) }] } }
    expect(projectDiffPage(history, store)).toBe(history)
    // 34 independently updated snapshots exceed the per-connection cache.
    for (const version of ['a', 'b']) {
      let bytes = 0
      for (let index = 0; index < 17; index++) {
        const threadId = 'thread-' + index
        const diff = patch(body + version)
        for (const input of [
          event('turn/diff/updated', { threadId, diff }),
          event('item/fileChange/patchUpdated', { threadId, itemId, changes: [update(diff)] }),
        ]) {
          const frame = JSON.stringify(encode(projectDiffNotification(input, store)))
          bytes += Buffer.byteLength(frame)
          const decoded = decode(JSON.parse(frame))!
          const params = decoded.params as { fileChanges?: UiFileChange[]; changes: UiFileChange[] }
          expect(contents(store, (params.fileChanges ?? params.changes)[0])).toBe(diff)
        }
      }
      expect(bytes).toBeLessThan(16 * 1024)
    }
  })

  it('retains the complete preamble of a Git patch too large for snapshot deltas', () => {
    const store = new DeferredDiffStore()
    const diff = 'Summary of edits\n' + patch('x'.repeat(9 * 1024 * 1024)) + patch('end', 'last.txt')
    const projected = projectDiffNotification(event('turn/diff/updated', { diff }), store)
    expect(JSON.stringify(projected).length).toBeLessThan(1024)
    const files = (projected.params as { fileChanges: UiFileChange[] }).fileChanges
    expect(files.map(file => file.path)).toEqual(['app.ts', 'last.txt'])
    expect(files.map(file => contents(store, file)).join('')).toBe(diff)
  })

  it('keeps hundreds of live file references addressable within the bounded byte budget', () => {
    const store = new DeferredDiffStore()
    const changes = Array.from({ length: 650 }, (_, index) => {
      const path = 'src/file-' + index + '.ts'
      return update(patch('x'.repeat(32 * 1024), path), path)
    })
    const projected = projectDiffNotification(event('turn/diff/updated', {
      diff: changes.map(change => change.diff).join(''),
    }), store)
    const files = (projected.params as { fileChanges: UiFileChange[] }).fileChanges
    expect(files).toHaveLength(changes.length)
    expect(files.every(file => file.diff === '' && !!file.diffRef)).toBe(true)
    expect(files.map(file => contents(store, file))).toEqual(changes.map(change => change.diff))
  })

  it('keeps interleaved turn and file snapshots small, including patches beyond the SSE cache', () => {
    const store = new DeferredDiffStore()
    const encode = createSseNotificationProjection()
    const decode = createSseNotificationDecoder()
    let bytes = 0
    const snapshots: { change: UiFileChange; diff: string }[] = []
    for (const size of [4.1, 4.1, 8.1]) {
      const diff = patch('x'.repeat(Math.floor(size * 1024 * 1024)) + snapshots.length)
      const events = [event('turn/diff/updated', { diff }), event('item/fileChange/patchUpdated', { itemId, changes: [update(diff)] })]
      for (const input of events) {
        const data = JSON.stringify(encode(projectDiffNotification(input, store)))
        bytes += Buffer.byteLength('data: ' + data + '\n\n')
        const restored = decode(JSON.parse(data))!
        expect(restored.method).toBe(input.method)
        const params = restored.params as { fileChanges?: UiFileChange[]; changes: UiFileChange[] }
        const change = (params.fileChanges ?? params.changes)[0]
        expect(change).toMatchObject({ diff: '', path: 'app.ts', addedLineCount: 1, removedLineCount: 1, diffRef: expect.any(String) })
        snapshots.push({ change, diff })
      }
    }
    expect(bytes).toBeLessThan(4096)
    expect(new Set(snapshots.map(s => s.change.diffRef)).size).toBe(snapshots.length)
    for (const { change, diff } of snapshots) expect(contents(store, change)).toBe(diff)
  })

  it.each(['completed', 'declined', 'failed'])('preserves %s and reuses the preview reference without mutating the source', status => {
    const store = new DeferredDiffStore()
    const first = { path: '第一行', kind: { type: 'add' }, diff: '汉'.repeat(40_000) + '\n尾行' }
    const second = { path: 'gone', kind: { type: 'delete' }, diff: 'x'.repeat(100_000) }
    const tiny = update('+small')
    const changes = [first, second, tiny]
    const preview = projectDiffNotification(event('item/fileChange/patchUpdated', { itemId, changes }), store)
    const item = { id: itemId, type: 'fileChange', status, changes }
    const completed = projectDiffNotification(event('item/completed', { item }), store)
    const projected = (preview.params as { changes: UiFileChange[] }).changes
    expect(projected).toMatchObject([
      { path: first.path, kind: first.kind, diff: '', diffRef: expect.any(String), addedLineCount: 2, removedLineCount: 0 },
      { path: second.path, kind: second.kind, diff: '', diffRef: expect.any(String), addedLineCount: 0, removedLineCount: 1 },
      tiny,
    ])
    expect(completed.params).toEqual({ ...ids, item: { ...item, changes: projected } })
    expect(projected.map(c => contents(store, c))).toEqual(changes.map(c => c.diff))
    expect(item.changes[0]).not.toHaveProperty('diffRef')
  })

  it('projects history across turn.diff, turnDiff and fileChange without hiding small files', () => {
    const store = new DeferredDiffStore()
    const diff = patch('x'.repeat(80_000)) + patch('y', 'small.md')
    const first = { type: 'userMessage', id: 'question', content: [] }
    const edit = { type: 'fileChange', id: itemId, changes: [update(diff)] }
    const page = { threadTurnStartIndex: 8, thread: { id: 'chat', turns: [
      { id: 't1', diff, items: [first, edit] },
      { id: 't2', items: [{ id: 'snapshot', type: 'turnDiff', diff }] },
    ] } }
    const projected = projectDiffPage(page, store) as { thread: { turns: Array<{ items: Record<string, unknown>[]; fileChanges: UiFileChange[] }> } }
    expect(projected).toMatchObject({ threadTurnStartIndex: 8, thread: { turns: [
      { id: 't1', diff: '', items: [first, { id: itemId, changes: [{ diff: '', diffRef: expect.any(String) }] }] },
      { id: 't2', items: [{ id: 'snapshot', type: 'turnDiff', diff: '' }] },
    ] } })
    for (const files of [projected.thread.turns[0].fileChanges, projected.thread.turns[1].items[0].fileChanges as UiFileChange[]]) {
      expect(files[0].diffRef).toBeTruthy()
      expect(files[1].diffRef).toBeUndefined()
      expect(files.map(c => contents(store, c)).join('')).toBe(diff)
      expect(parseTurnDiff('', files)).toEqual(files)
    }
    expect(page.thread.turns[0].diff).toBe(diff)
    expect(edit.changes[0].diff).toBe(diff)
  })

  it('preserves the original data on refused or evicted references', () => {
    const store = new DeferredDiffStore()
    const changes = [update('+a'.repeat(65_536)), update('+b'.repeat(65_536))]
    const input = event('item/fileChange/patchUpdated', { itemId, changes })
    vi.spyOn(store, 'put').mockReturnValueOnce('a'.repeat(64)).mockReturnValueOnce(undefined)
    expect(projectDiffNotification(input, store)).toBe(input)
  })

  it('leaves small neighbors inline but also bounds batches of sub-threshold files', () => {
    const store = new DeferredDiffStore()
    const small = update('+small\n'.repeat(1000))
    const input = (changes: unknown[]) => event('item/fileChange/patchUpdated', { itemId, changes })
    const mixed = projectDiffNotification(input([update('+large\n'.repeat(40_000)), small]), store)
    expect(mixed.params).toMatchObject({ changes: [{ diffRef: expect.any(String) }, small] })
    const changes = Array.from({ length: 32 }, (_, i) => ({ ...small, path: 'file-' + i }))
    const batch = projectDiffNotification(input(changes), store)
    expect(JSON.stringify(batch).length).toBeLessThan(24_576)
    const deferred = (batch.params as { changes: UiFileChange[] }).changes
    expect(deferred.reduce((sum, change) => sum + Buffer.byteLength(change.diff), 0)).toBeLessThanOrEqual(16 * 1024)
    expect(deferred.filter(change => !change.diffRef)).toHaveLength(2)
    expect(deferred.map(change => contents(store, change))).toEqual(changes.map(change => change.diff))
    const refs = deferred.flatMap(change => change.diffRef ? [change.diffRef] : [])
    expect(refs.length).toBeGreaterThan(0)
    expect(new Set(refs).size).toBe(refs.length)
  })

  it('passes through small, cleared, unparseable and unrelated notifications', () => {
    const store = new DeferredDiffStore()
    const bad = 'no patch'.repeat(40_000)
    for (const input of [
      event('turn/diff/updated', { diff: patch('small') }),
      event('turn/diff/updated', { diff: '' }),
      event('turn/diff/updated', { diff: bad }),
      event('item/completed', { item: { id: itemId, type: 'agentMessage', text: bad } }),
      event('item/fileChange/patchUpdated', { itemId, changes: [{ path: 'x', kind: { type: 'other' }, diff: bad }] }),
    ]) expect(projectDiffNotification(input, store)).toBe(input)
    const preamble = 'unrecognized\n' + patch(bad)
    const preambleStore = new DeferredDiffStore()
    const projected = projectDiffNotification(event('turn/diff/updated', { diff: preamble }), preambleStore)
    const files = (projected.params as { fileChanges: UiFileChange[] }).fileChanges
    expect(files.map(file => contents(preambleStore, file)).join('')).toBe(preamble)
  })
})
