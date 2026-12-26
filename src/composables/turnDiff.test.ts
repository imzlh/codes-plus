import { describe, expect, it } from 'vitest'
import { parseTurnDiff, readTurnDiffUpdate, toTurnDiffMessage } from './turnDiff'
import { buildDiffViewerLines, summarizeTurnChanges } from '../components/content/threadFileChanges'
import { buildConversationEntries } from '../components/content/threadWorkedGrouping'
import type { UiMessage } from '../types/codex'
import { transcriptItemKey } from '../utils/turnActivity'

const patch = [
  'diff --git a/src/App.vue b/src/App.vue',
  '--- a/src/App.vue',
  '+++ b/src/App.vue',
  '@@ -3 +3,2 @@',
  '-before',
  '+after',
  '+++value',
  'diff --git a/hello world.md b/hello world.md',
  'new file mode 100644',
  '--- /dev/null',
  '+++ b/hello world.md',
  '@@ -0,0 +1 @@',
  '+hello',
].join('\n')

describe('readTurnDiffUpdate', () => {
  it('normalizes a turn diff notification payload', () => {
    expect(readTurnDiffUpdate({ threadId: ' thread-1 ', turnId: ' turn-1 ', diff: 'diff --git a/a b/a' })).toEqual({
      threadId: 'thread-1',
      turnId: 'turn-1',
      diff: 'diff --git a/a b/a',
    })
  })

  it('distinguishes an empty replacement snapshot from a missing patch', () => {
    expect(readTurnDiffUpdate({ threadId: 'thread-1', turnId: 'turn-1', diff: '' })?.diff).toBe('')
    expect(readTurnDiffUpdate({ threadId: 'thread-1', turnId: 'turn-1' })).toBeNull()
    expect(readTurnDiffUpdate(null)).toBeNull()
    expect(parseTurnDiff('diff --git a/a b/a')).toEqual([])
  })

  it('keeps mixed inline and deferred files and rejects malformed snapshot metadata', () => {
    const ids = { threadId: 'thread', turnId: 'turn' }
    const change = { ...parseTurnDiff(patch)[0], diff: '', diffRef: 'b'.repeat(64) }
    const inline = parseTurnDiff(patch)[1]
    const fileChanges = [change, inline]
    const update = readTurnDiffUpdate({ ...ids, diff: '', fileChanges: [
      ...fileChanges, { ...change, diffRef: 'B'.repeat(64) }, { ...change, addedLineCount: 1.5 },
      { ...change, removedLineCount: Number.MAX_SAFE_INTEGER + 1 }, { ...change, path: '' },
      { ...change, operation: 'edit' }, { ...change, movedToPath: {} }, null,
    ] })
    expect(toTurnDiffMessage(update!).fileChanges).toEqual(fileChanges)
    expect(toTurnDiffMessage(readTurnDiffUpdate({ ...ids, diff: patch, fileChanges })!).fileChanges).toEqual(parseTurnDiff(patch))
  })

  it('splits real patches by path, excluding file headers from counts and preserving hunk content', () => {
    const changes = parseTurnDiff(patch)
    expect(changes).toMatchObject([
      { path: 'src/App.vue', operation: 'update', addedLineCount: 2, removedLineCount: 1 },
      { path: 'hello world.md', operation: 'add', addedLineCount: 1, removedLineCount: 0 },
    ])
    expect(buildDiffViewerLines(changes[0]).at(-1)).toMatchObject({ kind: 'add', text: '++value', newLine: 4 })
    expect(buildDiffViewerLines(changes[1]).at(-1)).toMatchObject({ kind: 'add', text: 'hello', newLine: 1 })
    expect(parseTurnDiff('--- "a/\\344\\270\\255.md"\n+++ /dev/null\n@@ -5 +0,0 @@\n-x\n')[0]).toMatchObject({
      path: '中.md', operation: 'delete', addedLineCount: 0, removedLineCount: 1,
    })
    expect(parseTurnDiff('diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n')[0])
      .toMatchObject({ path: 'a', movedToPath: 'b', addedLineCount: 0, removedLineCount: 0 })
  })

  it('keeps tools grouped and the latest aggregate attached to one answer, without double counting edits', () => {
    const update = { threadId: 'thread-1', turnId: 'turn-1', diff: patch }
    const diff = toTurnDiffMessage(update)
    const edit: UiMessage = {
      id: 'edit',
      role: 'system',
      text: '',
      messageType: 'fileChange',
      fileChangeStatus: 'completed',
      turnId: update.turnId,
      fileChanges: diff.fileChanges?.slice(0, 1),
    }
    const active = [edit, diff, { ...edit, id: 'edit-2' }]
    const entries = buildConversationEntries(active)
    expect(entries).toHaveLength(1)
    expect(entries[0].groups[0].messages.map((m) => m.id)).toEqual(['edit', 'edit-2'])
    const activeSummary = summarizeTurnChanges(active, update.turnId)
    expect(activeSummary.live?.changes).toHaveLength(2)
    expect(activeSummary.live?.changes.find((c) => c.path === 'src/App.vue')?.addedLineCount).toBe(2)
    const answer: UiMessage = { id: 'answer', role: 'assistant', text: 'Done', phase: 'final_answer', turnId: update.turnId }
    const completed = summarizeTurnChanges([...active, answer])
    expect(completed.live).toBeNull()
    expect(completed.byAnswer[transcriptItemKey(answer)]).toEqual(activeSummary.live)
    const cleared = toTurnDiffMessage({ ...update, diff: '' })
    expect(summarizeTurnChanges([...active, cleared, answer]).byAnswer).toEqual({})
    expect(summarizeTurnChanges([edit, answer]).byAnswer[transcriptItemKey(answer)].changes).toEqual(edit.fileChanges)
    expect(summarizeTurnChanges([diff, { ...answer, turnId: 'other-turn' }]).byAnswer).toEqual({})
  })
})
