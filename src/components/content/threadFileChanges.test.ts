import { describe, expect, it } from 'vitest'
import { computed, reactive, ref } from 'vue'
import type { UiFileChange, UiMessage } from '../../types/codex'
import { transcriptItemKey } from '../../utils/turnActivity'
import {
  answerTurnDiffRows,
  aggregateFileChanges,
  buildDiffViewerLines,
  buildFileChangeCopyText,
  buildFileChangeDeltaParts,
  createTurnFileChangesProjector,
  diffViewerMarker,
  displayFileChangePath,
  fileChangeActivityRows,
  fileChangeOperationLabel,
  fileChangeOperationTone,
  fileChangeSummaryLabel,
  fileChangeSummaryStatusParts,
  fileChangeSummaryTotals,
  formatFileChangeCountLabel,
  formatFileChangeDelta,
  hasDiffViewerContent,
  hasStructuredUnifiedDiff,
  inferDiffViewerLanguage,
  isFileChangeMessage,
  readActiveDiffViewerChange,
  readFileChangeMessageSummary,
  summarizeTurnChanges,
} from './threadFileChanges'

function fileChange(options: Partial<UiFileChange> = {}): UiFileChange {
  return {
    path: 'src/App.vue',
    operation: 'update',
    movedToPath: null,
    diff: '',
    addedLineCount: 0,
    removedLineCount: 0,
    ...options,
  }
}

function message(options: Partial<UiMessage> = {}): UiMessage {
  return {
    id: 'file-change-1',
    role: 'assistant',
    text: '',
    messageType: 'fileChange',
    fileChangeStatus: 'completed',
    fileChanges: [fileChange()],
    ...options,
  }
}

describe('thread file change utilities', () => {
  it('retains 100 historical patch summaries and answer rows across unrelated streamed replacements', () => {
    const project = createTurnFileChangesProjector()
    const history = Array.from({ length: 100 }, (_, index) => {
      const turnId = 'history-' + index
      return [
        message({ id: 'edit-a', turnId, fileChanges: [fileChange({ diff: '+first-' + index, addedLineCount: 1 })] }),
        message({ id: 'edit-b', turnId, fileChanges: [fileChange({ diff: '-second-' + index, removedLineCount: 1 })] }),
        { id: 'answer', turnId, role: 'assistant' as const, messageType: 'agentMessage', phase: 'final_answer' as const, text: 'Done ' + index },
      ]
    }).flat()
    const command: UiMessage = {
      id: 'command', turnId: 'current', role: 'system', messageType: 'commandExecution', text: 'bun test',
      commandExecution: { command: 'bun test', cwd: '/work', status: 'inProgress', aggregatedOutput: 'tick 0' },
    }
    const first = project([...history, command], 'current', 'thread-a')
    const firstRows = answerTurnDiffRows(history, first.byAnswer)
    expect(firstRows).toHaveLength(100)
    for (let tick = 1; tick <= 5; tick++) {
      const next = project([...history, { ...command, commandExecution: { ...command.commandExecution!, aggregatedOutput: 'tick ' + tick } }], 'current', 'thread-a')
      expect(next).toBe(first)
      expect(answerTurnDiffRows(history, next.byAnswer, firstRows)).toBe(firstRows)
      for (const row of firstRows) {
        expect(next.byAnswer[row.messageKey]).toBe(row.summary)
        expect(next.byAnswer[row.messageKey].changes).toBe(row.summary.changes)
      }
    }
    const amended = history.map(item => item.turnId === 'history-42' && item.id === 'edit-b'
      ? { ...item, fileChanges: [fileChange({ diff: '-corrected', removedLineCount: 3 })] } : item)
    const changed = project([...amended, command], 'current', 'thread-a')
    expect(changed.byTurnId.get('history-42')).not.toBe(first.byTurnId.get('history-42'))
    expect(changed.byTurnId.get('history-42')?.changes[0].diff).toBe('+first-42\n-corrected')
    expect(changed.byTurnId.get('history-41')).toBe(first.byTurnId.get('history-41'))
    expect(changed.byTurnId.get('history-43')).toBe(first.byTurnId.get('history-43'))
    const scoped = project([...amended, command], 'current', 'thread-b')
    expect(scoped.byTurnId.get('history-41')).not.toBe(first.byTurnId.get('history-41'))
    expect(project([], undefined, 'thread-b').byTurnId.size).toBe(0)
    expect(project(history, undefined, 'thread-b').byTurnId.get('history-41')).not.toBe(scoped.byTurnId.get('history-41'))
  })

  it('tracks consecutive cache hits and in-place patch/part corrections without mutating old summaries', () => {
    const project = createTurnFileChangesProjector()
    const rows = reactive<UiMessage[]>([
      message({ turnId: 'one', fileChanges: [fileChange({ diff: '+initial', addedLineCount: 1, diffParts: [{ diff: '+initial' }] })] }),
      { id: 'answer', turnId: 'one', role: 'assistant', messageType: 'agentMessage', phase: 'final_answer', text: 'Done' },
    ])
    const revision = ref(0)
    const summary = computed(() => {
      revision.value
      return project(rows).byTurnId.get('one')
    })
    const first = summary.value!
    revision.value++
    expect(summary.value).toBe(first)
    revision.value++
    expect(summary.value).toBe(first)
    rows[0].fileChanges![0].diffParts![0].diff = '+part correction'
    const corrected = summary.value!
    expect(corrected).not.toBe(first)
    expect(corrected.changes[0].diffParts![0].diff).toBe('+part correction')
    expect(first.changes[0].diffParts![0].diff).toBe('+initial')
    Object.assign(rows[0].fileChanges![0], { path: 'new.ts', addedLineCount: 4, diffRef: 'a'.repeat(64) })
    expect(summary.value?.changes[0]).toMatchObject({ path: 'new.ts', addedLineCount: 4, diffRef: 'a'.repeat(64) })
  })

  it('reuses summary content while updating answer, stopped-work and live anchors, then clears empty snapshots', () => {
    const project = createTurnFileChangesProjector()
    const edit = message({ turnId: 'one', fileChanges: [fileChange({ diff: '+saved', addedLineCount: 1 })] })
    const retry: UiMessage = { id: 'error', turnId: 'one', role: 'system', messageType: 'turnError', text: 'HTTP 503', turnError: { turnId: 'one', message: 'HTTP 503', willRetry: true } }
    const initial = project([edit, retry])
    const summary = initial.byLastItem.get(transcriptItemKey(edit))!
    retry.turnError!.willRetry = false
    expect(project([edit, retry]).byLastItem.get(transcriptItemKey(retry))).toBe(summary)
    const answer: UiMessage = { id: 'answer', turnId: 'one', role: 'assistant', text: 'Done' }
    const answered = project([edit, retry, answer])
    expect(answered.byAnswer[transcriptItemKey(answer)]).toBe(summary)
    const answerRows = answerTurnDiffRows([answer], answered.byAnswer)
    answer.id = 'corrected-answer'
    const rekeyed = project([edit, retry, answer])
    const rekeyedRows = answerTurnDiffRows([answer], rekeyed.byAnswer, answerRows)
    expect(rekeyedRows).not.toBe(answerRows)
    expect(rekeyedRows[0].messageKey).toBe(transcriptItemKey(answer))
    expect(rekeyedRows[0].summary).toBe(summary)
    expect(project([edit, answer], 'one').live).toBe(summary)
    expect(project([edit, answer]).byAnswer[transcriptItemKey(answer)]).toBe(summary)
    const empty = message({ id: 'snapshot', turnId: 'one', messageType: 'turnDiff', fileChanges: [] })
    expect(project([edit, answer, empty]).byTurnId.size).toBe(0)
    empty.fileChanges!.push(fileChange({ diff: '+snapshot', addedLineCount: 2 }))
    expect(project([edit, answer, empty]).byTurnId.get('one')?.changes[0].diff).toBe('+snapshot')
    empty.fileChanges!.length = 0
    expect(project([edit, answer, empty]).byAnswer).toEqual({})
  })

  it('invalidates source ownership/status and legacy index changes while retaining unaffected turns', () => {
    const project = createTurnFileChangesProjector()
    const edit = message({ turnIndex: 7, fileChanges: [fileChange({ diff: '+legacy', addedLineCount: 1 })] })
    const answer: UiMessage = { id: 'answer', turnIndex: 7, role: 'assistant', text: 'Done' }
    const sibling = message({ id: 'edit', turnId: 'sibling', fileChanges: [fileChange({ diff: '+sibling', addedLineCount: 2 })] })
    const initial = project([edit, answer, sibling])
    const original = initial.byAnswer[transcriptItemKey(answer)]
    expect(original.turnId).toBeUndefined()
    const siblingSummary = initial.byLastItem.get(transcriptItemKey(sibling))
    edit.id = 'corrected-source'
    const renamed = project([edit, answer, sibling])
    expect(renamed.byAnswer[transcriptItemKey(answer)]).not.toBe(original)
    expect(renamed.byAnswer[transcriptItemKey(answer)].sourceMessageIds).toEqual(['corrected-source'])
    expect(renamed.byLastItem.get(transcriptItemKey(sibling))).toBe(siblingSummary)
    edit.fileChangeStatus = 'inProgress'
    answer.fileChanges = [fileChange({ diff: '+must not fall back', addedLineCount: 9 })]
    expect(project([edit, answer, sibling]).byAnswer[transcriptItemKey(answer)]).toBeUndefined()
    edit.fileChangeStatus = 'completed'
    edit.turnIndex = 8
    expect(project([edit, answer, sibling]).byAnswer[transcriptItemKey(answer)]?.source).toBe('assistant')
    const moved = project([edit, { ...answer, turnIndex: 8 }, sibling])
    expect(moved.byAnswer[transcriptItemKey({ ...answer, turnIndex: 8 })].sourceMessageIds).toEqual(['corrected-source'])
    expect(moved.byTurnId.has('8')).toBe(false)
  })

  it('anchors a late patch to an earlier answer and removes it on an empty snapshot', () => {
    const rows = reactive<UiMessage[]>([
      { id: 'answer', turnId: 'a', role: 'assistant', text: 'Done' },
      { id: 'answer', turnId: 'b', role: 'assistant', text: 'Other work' },
      { id: 'diff', turnId: 'a', role: 'system', messageType: 'turnDiff', text: '', fileChanges: [] },
    ])
    const answers = computed(() => summarizeTurnChanges(rows).byAnswer)
    expect(answers.value).toEqual({})
    rows[2].fileChanges!.push(fileChange({ diff: '+saved', addedLineCount: 1 }))
    expect(Object.keys(answers.value)).toEqual([transcriptItemKey(rows[0])])
    rows[2].fileChanges!.pop()
    expect(answers.value).toEqual({})
  })

  it('keeps interrupted edits anchored to visible work after a trailing retry is hidden', () => {
    const edit = message({
      id: 'edit', turnId: 'stopped', fileChanges: [fileChange({ diff: '+saved', addedLineCount: 1 })],
    })
    const retry: UiMessage = {
      id: 'retry', role: 'system', turnId: 'stopped', messageType: 'turnError', text: 'HTTP 503',
      turnError: { turnId: 'stopped', message: 'HTTP 503', willRetry: true },
    }
    const changes = summarizeTurnChanges([edit, retry])
    expect([...changes.byLastItem.keys()]).toEqual([transcriptItemKey(edit)])
    expect(changes.byLastItem.get(transcriptItemKey(edit))?.changes).toEqual(edit.fileChanges)
    const terminal = { ...retry, turnError: { ...retry.turnError!, willRetry: false } }
    expect([...summarizeTurnChanges([edit, terminal]).byLastItem.keys()]).toEqual([transcriptItemKey(terminal)])
  })

  it('projects completed answer changes as ordered transcript rows after their answer items', () => {
    const first = { ...message({ id: 'answer-a', role: 'assistant', phase: 'final_answer', turnId: 'a' }), fileChanges: [fileChange({ path: 'a.ts', diff: '+a', addedLineCount: 1 })] }
    const unrelated = { ...message({ id: 'note', role: 'assistant', turnId: 'a' }), messageType: 'agentMessage' }
    const second = { ...message({ id: 'answer-b', role: 'assistant', phase: 'final_answer', turnId: 'b' }), fileChanges: [fileChange({ path: 'b.ts', diff: '+b', addedLineCount: 1 })] }
    const firstSummary = readFileChangeMessageSummary(first)!
    const secondSummary = readFileChangeMessageSummary(second)!
    const rows = answerTurnDiffRows([first, unrelated, second], {
      [transcriptItemKey(second)]: secondSummary,
      [transcriptItemKey(first)]: firstSummary,
    })
    expect(rows.map(row => [row.message.id, row.summary.changes[0].path])).toEqual([
      ['answer-a', 'a.ts'], ['answer-b', 'b.ts'],
    ])
  })

  it('detects completed file change messages and builds message summaries', () => {
    const completed = message({ fileChanges: [fileChange({ diff: '+new', addedLineCount: 1 })] })
    expect(isFileChangeMessage(completed)).toBe(true)
    expect(readFileChangeMessageSummary(completed)).toEqual({
      changes: completed.fileChanges,
      sourceMessageIds: ['file-change-1'],
      source: 'metadata',
    })

    expect(isFileChangeMessage(message({ fileChangeStatus: 'inProgress' }))).toBe(false)
    expect(readFileChangeMessageSummary(message({ fileChanges: [] }))).toBeNull()
  })

  it('keeps running previews separate from applied changes for the same path', () => {
    const applied = fileChange({ diff: '+done', addedLineCount: 1 })
    const pending = fileChange({ diff: '-done\n+pending', addedLineCount: 1, removedLineCount: 1 })
    const completed = message({ turnId: 'one', fileChanges: [applied] })
    const editing = message({ turnId: 'one', id: 'next', fileChangeStatus: 'inProgress', fileChanges: [pending, fileChange({ path: 'empty.ts' })] })
    expect(readFileChangeMessageSummary(editing)).toMatchObject({ source: 'preview', changes: [pending] })
    expect(buildDiffViewerLines(pending).map(line => [line.kind, line.oldLine, line.newLine])).toEqual([
      ['remove', null, null], ['add', null, null],
    ])
    expect(fileChangeActivityRows(editing, key => key).map(row => row.change)).toEqual([pending, null])
    expect(summarizeTurnChanges([completed, editing], 'one').live?.changes).toEqual([applied])
    expect(summarizeTurnChanges([editing], 'one').live).toBeNull()
    expect(readFileChangeMessageSummary(message())).toBeNull()
  })

  it.each(['declined', 'failed', 'interrupted'] as const)('does not count a %s patch or offer it as an applied diff', fileChangeStatus => {
    const patch = fileChange({ diff: '+not applied', addedLineCount: 1 })
    const edit = message({ turnId: 'one', fileChanges: [patch], fileChangeStatus })
    const answer = message({ id: 'answer', turnId: 'one', messageType: 'agentMessage', text: 'Done.', fileChanges: [patch] })
    expect(readFileChangeMessageSummary(edit)).toBeNull()
    expect(fileChangeActivityRows(edit, key => key)[0].change).toBeNull()
    expect(summarizeTurnChanges([edit, answer]).byTurnId.size).toBe(0)
  })

  it('labels interrupted file edits without an active editing claim, including an empty patch', () => {
    const edit = message({ fileChangeStatus: 'interrupted', fileChanges: [fileChange({ path: 'src/stopped.ts' })] })
    const translate = (key: string, args?: Record<string, string | number>) => key.replace('{name}', String(args?.name ?? ''))
    expect(fileChangeActivityRows(edit, translate)).toMatchObject([{ label: 'Edit interrupted: stopped.ts', change: null }])
    expect(fileChangeActivityRows({ ...edit, fileChanges: [] }, translate)).toMatchObject([{ label: 'File edit interrupted', change: null }])
  })

  it('merges repeated paths in first-seen patch order', () => {
    const changes = aggregateFileChanges([
      fileChange({
        path: 'src/b.ts',
        operation: 'update',
        diff: 'first',
        addedLineCount: 2,
        removedLineCount: 1,
      }),
      fileChange({
        path: 'src/a.ts',
        operation: 'delete',
        diff: 'deleted',
        removedLineCount: 3,
      }),
      fileChange({
        path: 'src/b.ts',
        operation: 'add',
        diff: 'second',
        addedLineCount: 4,
      }),
      fileChange({
        path: 'src/c.ts',
        operation: 'update',
        diff: 'edited',
        addedLineCount: 1,
      }),
    ])

    expect(changes.map((change) => `${change.operation}:${change.path}`)).toEqual([
      'add:src/b.ts',
      'delete:src/a.ts',
      'update:src/c.ts',
    ])
    expect(changes[0]).toMatchObject({
      path: 'src/b.ts',
      operation: 'add',
      diff: 'first\nsecond',
      addedLineCount: 6,
      removedLineCount: 1,
    })
  })

  it('keeps ordered patches when a file has both inline and deferred edits', () => {
    const refA = 'a'.repeat(64)
    const refB = 'b'.repeat(64)
    const first = fileChange({ diff: '+first', addedLineCount: 1 })
    const large = fileChange({ diffRef: refA, removedLineCount: 5000 })
    const [before] = aggregateFileChanges([first, large])
    const [after] = aggregateFileChanges([fileChange({ diff: '+between', addedLineCount: 1 }), fileChange({ diffRef: refB, addedLineCount: 2 })])
    const [merged] = aggregateFileChanges([before, after, fileChange({ diff: '-last', removedLineCount: 1 })])
    expect(merged).toEqual(fileChange({
      diffParts: [
        { diff: '+first' }, { diff: '', diffRef: refA }, { diff: '+between' },
        { diff: '', diffRef: refB }, { diff: '-last' },
      ],
      addedLineCount: 4, removedLineCount: 5001,
    }))
    expect(hasDiffViewerContent(merged)).toBe(true)
    expect(before.diffParts).toHaveLength(2)
    expect(aggregateFileChanges([large, large])[0].diffRef).toBe(refA)
    const context = fileChange({ diff: ' unchanged' })
    const [repeated] = aggregateFileChanges([large, context, first, large])
    expect(repeated.diffParts).toEqual([
      { diff: '', diffRef: refA }, { diff: ' unchanged' }, { diff: '+first' }, { diff: '', diffRef: refA },
    ])
  })

  it('allows deferred previews and retains binary and mode-only edits without line counts', () => {
    const binary = fileChange({ path: 'assets/logo.bin', diffRef: 'a'.repeat(64) })
    const mode = fileChange({ path: 'run', diff: 'old mode 100644\nnew mode 100755' })
    const pending = message({ turnId: 'one', fileChangeStatus: 'inProgress', fileChanges: [binary] })
    expect(fileChangeActivityRows(pending, key => key)[0].change).toEqual(binary)
    expect(readFileChangeMessageSummary(pending)?.changes).toEqual([binary])
    expect(summarizeTurnChanges([pending], 'one').live).toBeNull()
    const snapshot = message({ turnId: 'one', messageType: 'turnDiff', fileChanges: [binary, mode] })
    expect(summarizeTurnChanges([snapshot], 'one').live?.changes).toEqual([binary, mode])
  })

  it('pairs each answer with only its own aggregate and excludes placeholder changes', () => {
    const messages = ['first', 'second'].flatMap((turnId, index) => [
      message({
        id: turnId + ':edit', turnId,
        fileChanges: [
          fileChange({ path: 'empty.ts', diff: '@@ -1,1 +1,1 @@\n unchanged' }),
          fileChange({ path: turnId + '.ts', diff: '+new', addedLineCount: index + 1 }),
        ],
      }),
      message({ id: turnId + ':answer', messageType: 'agentMessage', text: 'Complete.', turnId }),
    ])

    const summary = summarizeTurnChanges(messages)
    expect(summary.byTurnId.size).toBe(2)
    expect(summary.byAnswer[transcriptItemKey(messages[1])]).toBe(summary.byTurnId.get('first'))
    expect(summary.byAnswer[transcriptItemKey(messages[3])]).toBe(summary.byTurnId.get('second'))
    expect(summary.byAnswer[transcriptItemKey(messages[1])].changes.map(change => change.path)).toEqual(['first.ts'])
    expect(fileChangeSummaryTotals(summary.byAnswer[transcriptItemKey(messages[3])])).toEqual({ added: 2, removed: 0 })
    expect(readFileChangeMessageSummary(messages[0])?.turnId).toBe('first')
  })

  it('can review a legacy indexed turn without guessing a writable turn id', () => {
    const messages = [
      message({ turnIndex: 4, fileChanges: [fileChange({ diff: '-old', removedLineCount: 1 })] }),
      message({ id: 'answer', turnIndex: 4, messageType: 'agentMessage', text: 'Complete.' }),
    ]
    const changes = summarizeTurnChanges(messages)

    expect(changes.byAnswer[transcriptItemKey(messages[1])].changes).toHaveLength(1)
    expect(changes.byAnswer[transcriptItemKey(messages[1])].turnId).toBeUndefined()
    expect(changes.byTurnId.size).toBe(0)
  })

  it('keeps per-answer and unanswered changes separate when turns reuse item ids and edit the same path', () => {
    const shared = 'src/shared.ts'
    const makeTurn = (turnId: string, added: number, unanswered: boolean): UiMessage[] => {
      const edit = message({
        id: 'edit-item', turnId, fileChanges: [fileChange({ path: shared, diff: '+' + turnId, addedLineCount: added })],
      })
      return unanswered ? [edit] : [edit, message({
        id: 'answer-item', turnId, messageType: 'agentMessage', text: 'Done.',
      })]
    }
    const prior = makeTurn('prior', 1, false)
    const current = makeTurn('current', 2, false)
    const pending = makeTurn('pending', 3, true)
    const summary = summarizeTurnChanges([...prior, ...current, ...pending])
    const priorKey = transcriptItemKey(prior[1])
    const currentKey = transcriptItemKey(current[1])
    const pendingKey = transcriptItemKey(pending[0])

    expect(Object.keys(summary.byAnswer)).toEqual([priorKey, currentKey])
    expect(summary.byAnswer[priorKey].changes).toMatchObject([{ path: shared, diff: '+prior', addedLineCount: 1 }])
    expect(summary.byAnswer[currentKey].changes).toMatchObject([{ path: shared, diff: '+current', addedLineCount: 2 }])
    expect(summary.byLastItem.get(pendingKey)?.changes).toMatchObject([{ path: shared, diff: '+pending', addedLineCount: 3 }])
  })

  it('counts replayed tool ids only once and stays compact while a final answer is streaming', () => {
    const edit = message({ turnId: 'live', fileChanges: [fileChange({ diff: '+new', addedLineCount: 1 })] })
    const final = message({ id: 'answer', turnId: 'live', messageType: 'agentMessage.live', phase: 'final_answer', text: 'Done' })
    const result = summarizeTurnChanges([edit, edit, final], 'live')
    expect(result.byAnswer).toEqual({})
    expect(result.live?.sourceMessageIds).toEqual([edit.id])
    expect(fileChangeSummaryTotals(result.live)).toEqual({ added: 1, removed: 0 })
    expect(summarizeTurnChanges([edit, final]).byAnswer[transcriptItemKey(final)]).toEqual(result.live)
  })

  it('formats operation labels, deltas, summaries, and copied text', () => {
    const moved = fileChange({
      path: '/Users/a/project/src/old.ts',
      movedToPath: '/Users/a/project/src/new.ts',
      addedLineCount: 0,
      removedLineCount: 0,
    })
    const editedMove = fileChange({ movedToPath: 'src/new.ts', addedLineCount: 3 })
    const added = fileChange({ operation: 'add', addedLineCount: 5 })
    const deleted = fileChange({ operation: 'delete', removedLineCount: 2 })

    expect(fileChangeOperationLabel(moved)).toBe('Moved')
    expect(fileChangeOperationLabel(editedMove)).toBe('Moved + edited')
    expect(fileChangeOperationLabel(added)).toBe('Added')
    expect(fileChangeOperationLabel(deleted)).toBe('Deleted')
    expect(fileChangeOperationTone(moved)).toBe('move')
    expect(formatFileChangeDelta(fileChange({ addedLineCount: 3, removedLineCount: 1 }))).toBe('+3 -1')
    expect(buildFileChangeDeltaParts(0, 0, 'Ready')).toEqual([{ tone: 'neutral', label: 'Ready' }])

    const summary = { changes: [moved, added], sourceMessageIds: [], source: 'metadata' as const }
    expect(formatFileChangeCountLabel(2)).toBe('2 files changed')
    expect(formatFileChangeCountLabel(2, (key, params) => `${key}:${params?.count ?? ''}`)).toBe('{count} files changed:2')
    expect(fileChangeSummaryLabel(null)).toBe('Modified files')
    expect(fileChangeSummaryLabel(summary)).toBe('2 files changed')
    expect(fileChangeSummaryStatusParts({ ...summary, changes: [moved] })).toEqual([{ tone: 'neutral', label: 'Moved' }])
    expect(displayFileChangePath('/Users/a/project/src/App.vue', '/Users/a/project')).toBe('src/App.vue')
    expect(buildFileChangeCopyText(summary, '/Users/a/project')).toBe([
      'Modified files:',
      '- Moved: src/old.ts -> src/new.ts',
      '- Added: src/App.vue (+5)',
    ].join('\n'))
  })

  it('parses structured unified diffs with line numbers and markers', () => {
    const change = fileChange({
      path: 'src/example.ts',
      diff: [
        'diff --git a/src/example.ts b/src/example.ts',
        '--- a/src/example.ts',
        '+++ b/src/example.ts',
        '@@ -10,3 +10,4 @@',
        ' const old = 1',
        '-const removed = true',
        '+const added = true',
        ' const after = 2',
      ].join('\n'),
    })

    expect(hasStructuredUnifiedDiff(change)).toBe(true)
    const lines = buildDiffViewerLines(change)
    expect(lines.map((line) => line.kind)).toEqual([
      'meta',
      'meta',
      'meta',
      'hunk',
      'context',
      'remove',
      'add',
      'context',
    ])
    expect(lines.slice(4).map((line) => [line.oldLine, line.newLine, line.text])).toEqual([
      [10, 10, 'const old = 1'],
      [11, null, 'const removed = true'],
      [null, 11, 'const added = true'],
      [12, 12, 'const after = 2'],
    ])
    expect(diffViewerMarker(lines[3])).toBe('@@')
    expect(diffViewerMarker(lines[5])).toBe('-')
    expect(diffViewerMarker(lines[6])).toBe('+')
  })

  it('builds synthetic diff lines for non-unified content and selects active changes', () => {
    const added = fileChange({ path: 'src/new.ts', operation: 'add', diff: 'one\ntwo\n' })
    const deleted = fileChange({ path: 'src/old.ts', operation: 'delete', diff: 'gone' })
    const update = fileChange({ path: 'src/component.vue', movedToPath: 'src/component.ts' })

    expect(buildDiffViewerLines(added).map((line) => [line.kind, line.oldLine, line.newLine, line.text])).toEqual([
      ['add', null, 1, 'one'],
      ['add', null, 2, 'two'],
    ])
    expect(buildDiffViewerLines(deleted).map((line) => [line.kind, line.oldLine, line.newLine, line.text])).toEqual([
      ['remove', 1, null, 'gone'],
    ])
    expect(buildDiffViewerLines(null)).toEqual([])
    expect(hasDiffViewerContent(fileChange({ diff: 'content' }))).toBe(true)
    expect(hasDiffViewerContent(fileChange({ diff: '   ' }))).toBe(false)
    expect(inferDiffViewerLanguage(update)).toBe('typescript')
    expect(readActiveDiffViewerChange([added, deleted], 'missing')).toBe(added)
    expect(readActiveDiffViewerChange([added, deleted], 'src/old.ts\u0000')).toBe(deleted)
    expect(readActiveDiffViewerChange([], '')).toBeNull()
  })
})
