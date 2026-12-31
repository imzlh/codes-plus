import { describe, expect, it } from 'vitest'
import {
  groupCollaborationMessages,
  normalizeThreadGroupsV2,
  normalizeThreadMessagesV2,
  normalizeThreadItemV2,
  normalizeThreadSummariesV2,
  normalizeThreadSummaryV2,
  readActiveTurnIdFromResponse,
  readThreadInProgressFromResponse,
  toUiFileChanges,
} from './v2'
import type { ThreadReadResponse } from '../appServerDtos'
import type { UiMessage } from '../../types/codex'
import { turnErrorAttemptMessage } from '../threadErrors'

function threadReadResponseWithContent(
  content: ThreadReadResponse['thread']['turns'][number]['items'][number][],
  turnOverride: Record<string, unknown> = {},
): ThreadReadResponse {
  return {
    thread: {
      id: 'thread-1',
      preview: 'Use a skill',
      modelProvider: 'openai',
      createdAt: 1,
      updatedAt: 2,
      path: null,
      cwd: '/tmp/project',
      cliVersion: 'test',
      source: 'appServer',
      gitInfo: null,
      turns: [{
        id: 'turn-1',
        status: 'completed',
        error: null,
        ...turnOverride,
        items: content,
      } as ThreadReadResponse['thread']['turns'][number]],
    },
  }
}

describe('normalizeThreadMessagesV2', () => {
  it('returns ordinary transcripts by identity when no collaboration grouping is needed', () => {
    const messages: UiMessage[] = [
      { id: 'user', role: 'user', text: 'Hello', messageType: 'userMessage' },
      { id: 'answer', role: 'assistant', text: 'Plain answer', messageType: 'agentMessage' },
    ]
    expect(groupCollaborationMessages(messages)).toBe(messages)
    expect(groupCollaborationMessages(messages, 'parent-thread')).toBe(messages)
  })

  it('preserves matching client IDs alongside server IDs on both live and historical user messages', () => {
    const items = ['local-1', 'local-2', null, '  '].map((clientId, index) => ({
      type: 'userMessage' as const, id: 'server-' + index, clientId,
      content: [{ type: 'text' as const, text: 'again', text_elements: [] }],
    }))
    const live = items.flatMap(normalizeThreadItemV2)
    const history = normalizeThreadMessagesV2(threadReadResponseWithContent(items))
    for (const messages of [live, history]) {
      expect(messages.map(({ id, clientId }) => [id, clientId])).toEqual([
        ['server-0', 'local-1'], ['server-1', 'local-2'], ['server-2', undefined], ['server-3', undefined],
      ])
    }
  })

  it('marks deferred tool results without serializing their omitted payloads', () => {
    const items = [
      { type: 'commandExecution', id: 'cmd-deferred', command: 'cat huge.log', cwd: '/tmp', status: 'completed', aggregatedOutput: 'preview', exitCode: 0, outputDeferred: true },
      { type: 'mcpToolCall', id: 'mcp-deferred', server: 'local', tool: 'read', status: 'completed', arguments: {}, result: { content: [{ text: 'preview' }], huge: 'x'.repeat(100) }, error: null, outputDeferred: true },
      { type: 'dynamicToolCall', id: 'dynamic-deferred', namespace: 'local', tool: 'read', status: 'completed', arguments: {}, contentItems: [{ text: 'preview' }], outputDeferred: true },
      { type: 'functionCallOutput', id: 'function-deferred', name: 'read', output: 'preview', outputDeferred: true },
      { type: 'commandExecution', id: 'cmd-complete', command: 'printf ok', cwd: '/tmp', status: 'completed', aggregatedOutput: 'complete', exitCode: 0 },
    ]

    const messages = items.map((item) => normalizeThreadItemV2(item as never)[0])
    expect(messages.slice(0, 4).map((message) => message?.outputDeferred)).toEqual([true, true, true, true])
    expect(messages[0]?.commandExecution?.aggregatedOutput).toBe('preview')
    expect(messages.slice(0, 4).every((message) => message?.rawPayload === undefined)).toBe(true)
    expect(messages[4]?.outputDeferred).toBeUndefined()
    expect(messages[4]?.commandExecution?.aggregatedOutput).toBe('complete')
  })

  it('keeps file change states and diffs in both live items and historical turns', () => {
    const changes = [{ path: 'src/app.ts', kind: { type: 'update' as const, move_path: null }, diff: '-old\n+new\n' }]
    const items = (['inProgress', 'completed', 'failed', 'declined'] as const).map((status) => ({
      id: 'edit-' + status, type: 'fileChange' as const, status, changes,
    }))
    const history = normalizeThreadMessagesV2(threadReadResponseWithContent(items, { status: 'inProgress' }), 5)
    expect(history).toHaveLength(items.length)
    for (const [index, item] of items.entries()) {
      const expected = {
        id: item.id, messageType: 'fileChange', role: 'system', fileChangeStatus: item.status,
        fileChanges: [{ path: 'src/app.ts', operation: 'update', diff: changes[0].diff }],
      }
      expect(normalizeThreadItemV2(item)).toMatchObject([expected])
      expect(history[index]).toMatchObject({ ...expected, turnId: 'turn-1', turnIndex: 5 })
    }
  })

  it.each(['failed', 'declined'] as const)('retains a %s edit with no changes between assistant messages', (status) => {
    const history = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'agentMessage', id: 'before', text: 'Checking' },
      { type: 'fileChange', id: 'edit', changes: [], status },
      { type: 'agentMessage', id: 'after', text: 'Continuing' },
    ], { status: 'inProgress' }))
    expect(history.map(message => message.id)).toEqual(['before', 'edit', 'after'])
    expect(history[1]).toMatchObject({ messageType: 'fileChange', fileChangeStatus: status, fileChanges: [] })
  })

  it('settles pending ordinary operations in interrupted history without claiming edits were applied or children stopped', () => {
    const changes = [{ path: 'src/stopped.ts', kind: { type: 'update', move_path: null }, diff: '-old\n+pending\n' }]
    const items = [
      { id: 'command', type: 'commandExecution', command: 'bun inspect', status: 'inProgress', aggregatedOutput: 'partial command' },
      { id: 'mcp', type: 'mcpToolCall', server: 'fixture', tool: 'inspect', arguments: { path: 'src' }, status: 'inProgress', result: { content: [{ text: 'partial MCP' }] } },
      { id: 'dynamic', type: 'dynamicToolCall', namespace: 'fixture', tool: 'inspect', status: 'inProgress', arguments: {}, contentItems: [{ text: 'partial dynamic' }] },
      { id: 'edit', type: 'fileChange', status: 'inProgress', changes },
      { id: 'empty-edit', type: 'fileChange', status: 'inProgress', changes: [] },
      { id: 'done-edit', type: 'fileChange', status: 'completed', changes },
      { id: 'failed-mcp', type: 'mcpToolCall', server: 'fixture', tool: 'inspect', status: 'failed', error: { message: 'actual failure' } },
      { id: 'child', type: 'subAgentActivity', kind: 'started', agentThreadId: 'child-thread', agentPath: '/root/child', startedAtMs: 1000, completedAtMs: null },
    ]
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent(items as never, { status: 'interrupted' }))
    const byId = (id: string) => messages.find(message => message.id === id)!
    expect(byId('command')).toMatchObject({ interruptedByTurn: true, commandExecution: { status: 'interrupted', aggregatedOutput: 'partial command' } })
    expect(byId('mcp')).toMatchObject({ interruptedByTurn: true, toolCall: { status: 'interrupted', output: 'partial MCP' } })
    expect(byId('dynamic')).toMatchObject({ interruptedByTurn: true, toolCall: { status: 'interrupted', output: 'partial dynamic' } })
    expect(byId('edit')).toMatchObject({ interruptedByTurn: true, fileChangeStatus: 'interrupted', fileChanges: [{ path: 'src/stopped.ts', diff: changes[0]!.diff }] })
    expect(byId('empty-edit')).toMatchObject({ interruptedByTurn: true, fileChangeStatus: 'interrupted', fileChanges: [] })
    expect(byId('done-edit')).toMatchObject({ fileChangeStatus: 'completed' })
    expect(byId('done-edit').interruptedByTurn).toBeUndefined()
    expect(byId('failed-mcp')).toMatchObject({ toolCall: { status: 'failed', output: 'actual failure' } })
    expect(byId('failed-mcp').interruptedByTurn).toBeUndefined()
    expect(messages.find(message => message.toolCall?.subAgentActivity)?.toolCall?.subAgentActivity?.kind).toBe('started')
    expect(messages.at(-1)?.text).toBe('You stopped')
    const running = normalizeThreadMessagesV2(threadReadResponseWithContent(items as never, { status: 'inProgress' }))
    expect(running.find(message => message.id === 'edit')?.fileChangeStatus).toBe('inProgress')
  })

  it('preserves a historical turn patch as metadata and never invents ids for writes', () => {
    const diff = 'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-before\n+after\n'
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'agentMessage', id: 'answer', text: 'Done' },
    ], { id: '', diff }), 12)
    expect(messages).toHaveLength(2)
    expect(messages.every(item => !item.turnId && item.turnIndex === 12)).toBe(true)
    expect(messages.at(-1)).toMatchObject({
      messageType: 'turnDiff', text: '',
      fileChanges: [{ path: 'README.md', addedLineCount: 1, removedLineCount: 1 }],
    })
  })

  it('keeps deferred patch references and counts for file items, turn items and top-level turn snapshots', () => {
    const edit = { path: 'file.txt', diff: '', diffRef: 'a'.repeat(64), addedLineCount: 777, removedLineCount: 5 }
    const changes = [{ ...edit, kind: { type: 'update' as const, move_path: 'next.txt' } }]
    const fileChanges = [{ ...edit, operation: 'update', movedToPath: 'next.txt' }]
    const item = { type: 'fileChange' as const, id: 'edit', status: 'completed' as const, changes }
    const turnItem = { id: 'summary', type: 'turnDiff', diff: '', fileChanges }
    const history = normalizeThreadMessagesV2(threadReadResponseWithContent([item, turnItem as never], { diff: '', fileChanges }))
    expect(history.filter(row => row.fileChanges).map(row => row.fileChanges)).toEqual([fileChanges, fileChanges, fileChanges])
    expect(normalizeThreadItemV2(item)[0]?.fileChanges).toEqual(fileChanges)
  })

  it('uses inline patches over stale references and counts content lines consistently', () => {
    const change = { path: 'a', kind: { type: 'add' }, diff: '', diffRef: 'a'.repeat(64), addedLineCount: 99, removedLineCount: 0 }
    const rows = toUiFileChanges([
      { ...change, diff: 'a\r\n\r\n' }, { ...change, diff: '\n' }, { ...change, diff: 'a\nb' },
      { ...change, diffRef: '1' }, { ...change, removedLineCount: -1 },
    ])
    expect(rows.map(row => row.addedLineCount)).toEqual([2, 1, 2, 0, 0])
    expect(rows.every(row => !row.diffRef)).toBe(true)
  })

  it('restores a bounded terminal turn error after its preceding tool history', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'agentMessage', id: 'before-tool', text: 'Checking now' },
      { type: 'commandExecution', id: 'tool-1', command: 'bun test', cwd: '/tmp', status: 'completed', aggregatedOutput: 'PASS', exitCode: 0 },
    ], {
      status: 'failed',
      error: {
        message: 'Upstream failed\nbriefly',
        codexErrorInfo: 'serverOverloaded',
        additionalDetails: 'x'.repeat(5000),
      },
    }))
    expect(messages.map(message => message.messageType)).toEqual(['agentMessage', 'commandExecution', 'turnError'])
    expect(messages.at(-1)).toMatchObject({
      id: 'turn-error:turn:turn-1', turnId: 'turn-1', turnIndex: 0,
      text: 'Upstream failed briefly',
      turnError: { codexErrorInfo: 'serverOverloaded', willRetry: false },
    })
    expect(messages.at(-1)?.turnError?.additionalDetails).toHaveLength(4096)
    expect(messages.at(-1)?.rawPayload).toBeUndefined()
  })

  describe('recent retry diagnostics on settled pages', () => {
    const error = { message: 'Upstream unavailable', additionalDetails: 'request id A' }
    const first = { atIso: '2026-12-28T01:00:00.001Z', error }
    const second = { ...first, atIso: '2026-12-28T01:00:00.002Z' }
    const final = { type: 'agentMessage' as const, id: 'answer', text: 'Fixed.', phase: 'final_answer' }

    it('places retry causes before a steer and before the final answer using stable live IDs', () => {
      const before = {
        ...first, beforeItemId: 'steer', itemId: 'tool-1',
        error: { message: 'Reconnecting 1/5', additionalDetails: 'Retrying\nUpstream unavailable\nrequest id A' },
      }
      const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
        { type: 'agentMessage', id: 'checking', text: 'Checking.' },
        { type: 'userMessage', id: 'steer', content: [{ type: 'text', text: 'Also run tests', text_elements: [] }] },
        final,
      ], { codesRetryAttempts: [before, first, second] }), 7)
      const ids = [first, second].map(({ atIso }) => turnErrorAttemptMessage({ ...error, turnId: 'turn-1', willRetry: true }, atIso).id)
      expect(messages.map(row => row.id)).toEqual(['checking', ids[0], 'steer', ids[1], 'turn-summary:turn-1', 'answer'])
      expect(messages[1]).toMatchObject({ turnId: 'turn-1', turnIndex: 7, sentAtIso: first.atIso, turnError: { ...error, itemId: 'tool-1' } })
    })

    it('promotes only the final matching attempt, preserving independent and distinct causes', () => {
      const terminal = { ...error, additionalDetails: 'request id B' }
      const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([], {
        status: 'failed', error: terminal, codesRetryAttempts: [first, { ...second, error: terminal }],
      }))
      expect(messages.map(row => [row.sentAtIso, row.turnError?.willRetry, row.turnError?.additionalDetails])).toEqual([
        [first.atIso, true, error.additionalDetails], [second.atIso, false, terminal.additionalDetails],
      ])
      expect(messages[1].id).toBe(turnErrorAttemptMessage({ ...terminal, turnId: 'turn-1', willRetry: true }, second.atIso).id)
    })

    it('keeps matching failures separate when work resumed between them', () => {
      const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
        { type: 'commandExecution', id: 'tool-1', command: 'bun test', cwd: '/tmp', status: 'completed', aggregatedOutput: 'PASS', exitCode: 0 },
      ], { status: 'failed', error, codesRetryAttempts: [{ ...first, beforeItemId: 'tool-1' }] }))
      expect(messages.map(row => row.turnError?.willRetry ?? row.id)).toEqual([true, 'tool-1', false])
    })

    it('rejects invalid or progress-only entries and never replays a stale active turn', () => {
      const payload = threadReadResponseWithContent([], { status: 'interrupted', codesRetryAttempts: [
        null, {}, { ...first, atIso: 'invalid' }, { ...first, error: 'bad' }, { ...first, error: { message: 'Retrying' } }, first,
      ] })
      expect(normalizeThreadMessagesV2(payload).map(row => row.text)).toEqual([error.message])
      payload.thread.turns[0].status = 'inProgress'
      expect(normalizeThreadMessagesV2(payload)).toEqual([])
      payload.thread.turns[0].status = 'completed'
      Object.assign(payload.thread, { status: { type: 'active' }, activeTurnId: 'turn-1' })
      expect(normalizeThreadMessagesV2(payload)).toEqual([])
    })
  })

  it('counts only changed lines in complete patches, including header-like hunk content', () => {
    const changes = toUiFileChanges([
      { path: 'new.md', kind: { type: 'add' }, diff: '--- /dev/null\n+++ b/new.md\n@@ -0,0 +1,2 @@\n+one\n+two\n' },
      { path: 'old.md', kind: { type: 'delete' }, diff: 'diff --git a/old.md b/old.md\n--- a/old.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-old' },
      { path: 'update.ts', kind: { type: 'update' }, diff: '@@ -1 +1 @@\n--- old\n+++ new' },
      { path: 'content.ts', kind: { type: 'add' }, diff: 'first\nsecond\n' },
    ])
    expect(changes.map(change => [change.addedLineCount, change.removedLineCount])).toEqual([[2, 0], [0, 1], [1, 1], [2, 0]])
  })

  it('renders uploaded images once and keeps unrelated file attachments, including same-named files', () => {
    const [message] = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      id: 'upload',
      content: [
        {
          type: 'text',
          text: [
            '# Files mentioned by the user:',
            '## notes.md: /project/notes.md',
            '## screen shot.png: /project/screen shot.png',
            '## screen shot.png: /tmp/codes-uploads/shot/screen shot.png',
            '## 图.png: /tmp/图.png',
            '## other.png: C:\\Temp\\other.png',
            '## My request for Codex:',
            'Compare these.',
          ].join('\n'),
          text_elements: [],
        },
        { type: 'localImage', path: '/tmp/codes-uploads/shot/screen shot.png' },
        { type: 'image', url: 'file:///tmp/%E5%9B%BE.png' },
        { type: 'image', url: '/codex-local-image?path=c%3A%2Ftemp%2Fother.png' },
      ],
    }]))

    expect(message).toMatchObject({
      text: 'Compare these.',
      images: [
        '/codex-local-image?path=%2Ftmp%2Fcodes-uploads%2Fshot%2Fscreen%20shot.png',
        '/codex-local-image?path=file%3A%2F%2F%2Ftmp%2F%25E5%259B%25BE.png',
        '/codex-local-image?path=c%3A%2Ftemp%2Fother.png',
      ],
      fileAttachments: [
        { label: 'notes.md', path: '/project/notes.md' },
        { label: 'screen shot.png', path: '/project/screen shot.png' },
      ],
    })
  })

  it('prefers ordered image content over the legacy images array and accepts image_url', () => {
    const item = {
      type: 'userMessage',
      id: 'mixed',
      content: [
        { type: 'image', url: '/tmp/image.png', image_url: '/tmp/image.png' },
        { type: 'image', image_url: 'data:image/png;base64,aGVsbG8=' },
        { type: 'input_image', image_url: 'https://example.com/image.jpg' },
        { type: 'local_image', path: 'C:\\Temp\\screen.png' },
      ],
      images: ['/tmp/duplicate.png'],
    } as unknown as ThreadReadResponse['thread']['turns'][number]['items'][number]

    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([item]))

    expect(messages).toHaveLength(1)
    expect(messages[0].images).toEqual([
      '/codex-local-image?path=%2Ftmp%2Fimage.png',
      'data:image/png;base64,aGVsbG8=',
      'https://example.com/image.jpg',
      '/codex-local-image?path=C%3A%5CTemp%5Cscreen.png',
    ])
  })

  it('keeps deferred user images in content order, including local images, text and skills', () => {
    const ref = { turnId: 'turn-1', itemId: 'mixed', width: 1, height: 1 }
    const item = {
      type: 'userMessage', id: ref.itemId, content: [
        { type: 'localImage', path: '/fixture/one.png' },
        { type: 'text', text: 'First' },
        { type: 'image', imageRef: { ...ref, index: 2, sourceKey: 'fixture-2:1' } },
        { type: 'skill', name: 'design', path: '/fixture/SKILL.md' },
        { type: 'image', imageRef: { ...ref, index: 4, sourceKey: null } },
        { type: 'text', text: 'Last' },
        { type: 'image', fileId: 'attachment' },
        { type: 'image', url: '/fixture/direct.png', fileId: 'unused', imageRef: { ...ref, index: 7 } },
      ],
      images: ['/fixture/duplicate.png'],
    }
    const history = normalizeThreadMessagesV2(threadReadResponseWithContent([item as never]))
    const live = normalizeThreadItemV2({ ...item, turnId: ref.turnId } as never)
    for (const messages of [history, live]) {
      expect(messages).toMatchObject([{
        id: ref.itemId, role: 'user', text: 'First\nLast', skills: [{ name: 'design', path: '/fixture/SKILL.md' }],
      }])
      expect(messages[0].images).toEqual([
        '/codex-local-image?path=%2Ffixture%2Fone.png', { index: 2, sourceKey: 'fixture-2:1' },
        { index: 4 }, { index: 6, fileId: 'attachment' }, '/codex-local-image?path=%2Ffixture%2Fdirect.png',
      ])
    }
  })

  it('preserves image-only prompts and original indices after the bridge removes private blocks', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'userMessage', id: 'file', content: [{ type: 'image', fileId: 'opaque', imageContentIndex: 1 }] },
      { type: 'userMessage', id: 'ref', content: [{ type: 'image', imageContentIndex: 3,
        imageRef: { turnId: 'turn-1', itemId: 'ref', index: 3, sourceKey: 'opaque:0' } }] },
    ] as never[]))
    expect(messages).toMatchObject([
      { id: 'file', text: '', turnId: 'turn-1', images: [{ index: 1, fileId: 'opaque' }] },
      { id: 'ref', text: '', turnId: 'turn-1', images: [{ index: 3, sourceKey: 'opaque:0' }] },
    ])
  })

  it('does not renumber file-only images when the user attached the same image twice', () => {
    const local = { type: 'localImage', path: '/fixture/repeated.png' }
    const [message] = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage', id: 'mixed', content: [local, local, { type: 'image', fileId: 'file-three' }],
    } as never]))
    const url = '/codex-local-image?path=%2Ffixture%2Frepeated.png'
    expect(message.images).toEqual([url, url, { index: 2, fileId: 'file-three' }])
  })

  it('ignores unowned or invalid user image references without falling back to an unrelated file ID', () => {
    const ref = { turnId: 'turn-1', itemId: 'owner', index: 0, sourceKey: 'secret' }
    const item = (block: Record<string, unknown>) => ({
      type: 'userMessage', id: ref.itemId, content: [{ type: 'image', fileId: 'private', ...block }],
    }) as never
    expect(normalizeThreadItemV2(item({ imageRef: ref }))).toEqual([])
    const inputs = [
      ...[{ itemId: 'other' }, { turnId: 'other' }, { index: 1 }, { index: '0' }, { sourceKey: ' ' }, { sourceKey: 1 }]
        .map(fields => item({ imageRef: { ...ref, ...fields } })),
      item({ imageRef: ref, imageContentIndex: -1 }), item({ imageRef: ref, hidden: true }),
      item({ imageRef: null }), item({ fileId: '  ' }), item({ imageRef: ref, type: 'input_image' }),
      item({ type: 'unknown', imageRef: ref }), item({ type: 'unknown', fileId: undefined, sourceKey: 'private' }),
    ]
    expect(normalizeThreadMessagesV2(threadReadResponseWithContent(inputs))).toEqual([])
  })

  it('deduplicates upload envelope metadata with deferred images but retains project files', () => {
    const text = [
      '# Files mentioned by the user:', '## shot.png: /tmp/codes-uploads/f-1/shot.png',
      '## shot.png: /project/shot.png', '## My request for Codex:', 'Compare.',
    ].join('\n')
    const [message] = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage', id: 'shot', content: [
        { type: 'text', text }, { type: 'image', imageRef: { turnId: 'turn-1', itemId: 'shot', index: 1 } },
      ],
    } as never]))
    expect(message).toMatchObject({
      text: 'Compare.', images: [{ index: 1 }], fileAttachments: [{ label: 'shot.png', path: '/project/shot.png' }],
    })
  })

  it('recovers image-only history when content is missing or has no valid image', () => {
    const items = [
      { type: 'userMessage', id: 'legacy', images: [null, ' ', '/tmp/photo.png'] },
      { type: 'userMessage', id: 'legacy-local', images: null, local_images: ['/tmp/snapshot.png'] },
      {
        type: 'userMessage',
        id: 'pasted',
        content: [{ type: 'image', url: '' }],
        images: ['/codex-local-image?path=%2Ftmp%2Fpaste.png'],
      },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items']

    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent(items))

    expect(messages.map((message) => message.images)).toEqual([
      ['/codex-local-image?path=%2Ftmp%2Fphoto.png'],
      ['/codex-local-image?path=%2Ftmp%2Fsnapshot.png'],
      ['/codex-local-image?path=%2Ftmp%2Fpaste.png'],
    ])
  })

  it('recovers standalone uploads from a text-only echo without converting project or folder files', () => {
    const [message] = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage', id: 'echo', content: [{
        type: 'text', text_elements: [],
        text: [
          '# Files mentioned by the user:',
          '## project.png: /project/project.png',
          '## sprites/asset.png: /tmp/codes-uploads/f-1/asset.png',
          '## paste.png: /tmp/codes-uploads/f-2/paste.png',
          '## paste.png: /tmp/codes-uploads/f-2/paste.png',
          '## My request for Codex:',
        ].join('\n'),
      }],
    }]))

    expect(message.text).toBe('')
    expect(message.images).toEqual(['/codex-local-image?path=%2Ftmp%2Fcodes-uploads%2Ff-2%2Fpaste.png'])
    expect(message.fileAttachments?.map((file) => file.label)).toEqual(['project.png', 'sprites/asset.png'])
  })

  it('only unwraps the outer attachment header, retaining an example in the actual request', () => {
    const request = 'Explain:\n# Files mentioned by the user:\n## demo.png: /fixture/codes-uploads/f-1/demo.png\n## My request for Codex:\nLook.'
    const text = '# Files mentioned by the user:\n\n## note.md: /project/note.md\n\n## My request for Codex:\n\n' + request + '\n'
    const payload = threadReadResponseWithContent([{
      type: 'userMessage', id: 'outer', content: [{ type: 'text', text, text_elements: [] }],
    }])
    payload.thread.preview = text
    expect(normalizeThreadMessagesV2(payload)[0]).toMatchObject({
      text: request, images: [], fileAttachments: [{ label: 'note.md', path: '/project/note.md' }],
    })
    expect(normalizeThreadSummaryV2(payload).preview).toBe(request)
  })

  it('does not assemble an attachment header across separate text inputs', () => {
    const lines = ['# Files mentioned by the user:', '## demo.png: /fixture/codes-uploads/f-1/demo.png', '## My request for Codex:', 'Explain.']
    const [message] = normalizeThreadItemV2({
      type: 'userMessage', id: 'separate', content: [
        ...lines.map(text => ({ type: 'text' as const, text, text_elements: [] })),
        { type: 'localImage', path: '/fixture/actual.png' },
      ],
    })
    expect(message.text).toBe(lines.join('\n'))
    expect(message.images).toEqual(['/codex-local-image?path=%2Ffixture%2Factual.png'])
    expect(message.fileAttachments).toBeUndefined()
  })

  it('preserves literal separators and line ranges in uploaded filenames', () => {
    const text = [
      '# Files mentioned by the user:',
      '## notes: weekly.txt: /tmp/codes-uploads/f-1/notes: weekly.txt',
      '## drafts/readme (lines 1-2): /tmp/codes-uploads/f-2/readme (lines 1-2)',
      '## shot: 1.png: /tmp/codes-uploads/f-3/shot: 1.png',
      '## sample: draft.ts: src/sample: draft.ts (line 3)',
      '## My request for Codex:',
      'Compare.',
    ].join('\n')
    const item = { type: 'userMessage' as const, id: 'uploads', content: [{ type: 'text' as const, text, text_elements: [] }] }
    const payload = threadReadResponseWithContent([item])
    payload.thread.preview = text
    expect(normalizeThreadSummaryV2(payload).preview).toBe('Compare.')
    for (const [message] of [normalizeThreadItemV2(item), normalizeThreadMessagesV2(payload)]) {
      expect(message.text).toBe('Compare.')
      expect(message.images).toEqual(['/codex-local-image?path=%2Ftmp%2Fcodes-uploads%2Ff-3%2Fshot%3A%201.png'])
      expect(message.fileAttachments).toEqual([
        { label: 'notes: weekly.txt', path: '/tmp/codes-uploads/f-1/notes: weekly.txt' },
        { label: 'drafts/readme (lines 1-2)', path: '/tmp/codes-uploads/f-2/readme (lines 1-2)' },
        { label: 'sample: draft.ts', path: 'src/sample: draft.ts' },
      ])
    }
  })

  it('retains relative project references as files and only recovers CodeS upload paths as images', () => {
    const [message] = normalizeThreadItemV2({
      type: 'userMessage', id: 'paths', content: [{ type: 'text', text_elements: [], text: [
        '# Files mentioned by the user:',
        '## README.md: docs/README.md (lines 1-3)',
        '## relative.png: samples/codes-uploads/f-1/relative.png',
        '## project.png: /project/codes-uploads/mock/project.png',
        '## actual.png: C:\\Temp\\codes-uploads\\f-J9kRfS\\actual.png',
        '## My request for Codex:',
        'Compare.',
      ].join('\r\n') }],
    })
    expect(message).toMatchObject({
      text: 'Compare.',
      images: ['/codex-local-image?path=C%3A%5CTemp%5Ccodes-uploads%5Cf-J9kRfS%5Cactual.png'],
      fileAttachments: [
        { label: 'README.md', path: 'docs/README.md' },
        { label: 'relative.png', path: 'samples/codes-uploads/f-1/relative.png' },
        { label: 'project.png', path: '/project/codes-uploads/mock/project.png' },
      ],
    })
  })

  it('hides upload metadata when an image is rewritten to an inline proxy URL', () => {
    const preview = '# Files mentioned by the user:\n\n## shot.png: /tmp/codes-uploads/f-1/shot.png\n\n## My request for Codex:\n\n'
    const url = '/codex-local-image?path=%2Ftmp%2Fcodes-inline-media%2Finline-image-1.png'
    const payload = threadReadResponseWithContent([{
      type: 'userMessage', id: 'proxy', content: [
        { type: 'text', text_elements: [], text: preview },
        { type: 'image', url },
      ],
    }])
    const [message] = normalizeThreadMessagesV2(payload)
    expect(message.images).toEqual([url])
    expect(message.fileAttachments).toBeUndefined()
    payload.thread.preview = preview
    expect(normalizeThreadSummaryV2(payload)).toMatchObject({ title: '[Image]', preview: '[Image]' })
    payload.thread.preview += 'Tell me what changed'
    expect(normalizeThreadSummaryV2(payload)).toMatchObject({ title: 'Tell me what changed', preview: 'Tell me what changed' })
    payload.thread.name = 'Custom title'
    expect(normalizeThreadSummaryV2(payload)).toMatchObject({ title: 'Custom title', preview: 'Tell me what changed' })
  })

  it('preserves selected skill inputs on the rendered user message', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      id: 'user-1',
      content: [
        { type: 'text', text: 'Use the browser skill', text_elements: [] },
        { type: 'skill', name: 'browser-use:browser', path: '/Users/igor/.codex/skills/browser/SKILL.md' },
      ],
    }]))

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 'user-1',
      role: 'user',
      text: 'Use the browser skill',
      skills: [{ name: 'browser-use:browser', path: '/Users/igor/.codex/skills/browser/SKILL.md' }],
    })
  })

  it('renders skill-only user messages instead of dropping them as raw blocks', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      id: 'user-2',
      content: [
        { type: 'skill', name: 'reviewer', path: '/Users/igor/.codex/skills/reviewer/SKILL.md' },
      ],
    }]))

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 'user-2',
      role: 'user',
      text: '',
      skills: [{ name: 'reviewer', path: '/Users/igor/.codex/skills/reviewer/SKILL.md' }],
    })
    expect(messages[0].isUnhandled).toBeUndefined()
  })

  it('applies a base turn index for paged thread slices', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      id: 'user-3',
      content: [{ type: 'text', text: 'Paged message', text_elements: [] }],
    }]), 12)

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 'user-3',
      turnId: 'turn-1',
      turnIndex: 12,
    })
  })

  it('reads message time from UUIDv7 item ids when no explicit timestamp exists', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      id: '019da7c0-4e12-7a91-837c-f7c11cc8ab6c',
      content: [{ type: 'text', text: 'Timed message', text_elements: [] }],
    }]))

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: '019da7c0-4e12-7a91-837c-f7c11cc8ab6c',
      sentAtIso: '2026-04-19T21:58:11.218Z',
    })
  })

  it('inserts a worked separator before the final assistant result for historical completed turns', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      {
        type: 'agentMessage',
        id: 'assistant-process-1',
        text: 'I will inspect the relevant files first.',
      },
      {
        type: 'commandExecution',
        id: 'cmd-2',
        command: 'rg -n worked src',
        cwd: '/tmp/project',
        processId: null,
        status: 'completed',
        aggregatedOutput: 'src/App.vue:1:worked',
        exitCode: 0,
        durationMs: 15,
      } as ThreadReadResponse['thread']['turns'][number]['items'][number],
      {
        type: 'agentMessage',
        id: 'assistant-final-1',
        text: 'Implemented and verified.',
      },
    ], { durationMs: 61_000 }))

    expect(messages.map((message) => message.id)).toEqual([
      'assistant-process-1',
      'cmd-2',
      'turn-summary:turn-1',
      'assistant-final-1',
    ])
    expect(messages[2]).toMatchObject({
      role: 'system',
      text: 'Worked for 1m 1s',
      messageType: 'worked',
      turnId: 'turn-1',
      turnIndex: 0,
    })
    expect(messages[2]?.sentAtIso).toBeUndefined()
  })

  it('keeps an official stopped marker with elapsed time after interrupted history', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'agentMessage', id: 'assistant-progress', phase: 'commentary', text: 'Checking the files.' },
      { type: 'commandExecution', id: 'cmd-stopped', command: 'bun test', cwd: '/tmp', status: 'interrupted', aggregatedOutput: 'still running', exitCode: null },
    ], { status: 'interrupted', startedAt: 1_798_000_000, completedAt: 1_798_000_012, durationMs: 12_000 }))

    expect(messages.map(message => message.id)).toEqual(['assistant-progress', 'cmd-stopped', 'turn-summary:turn-1'])
    expect(messages.at(-1)).toMatchObject({
      id: 'turn-summary:turn-1', role: 'system', text: 'You stopped after 12s', messageType: 'worked', turnId: 'turn-1',
    })
  })

  it('places one duration before the last final when steering introduces the first tool call', () => {
    const first = { type: 'agentMessage' as const, id: 'first', phase: 'final_answer', text: 'First result.' }
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      first,
      { type: 'userMessage', id: 'steer', content: [{ type: 'text', text: 'Also check the code', text_elements: [] }] },
      { ...first, id: 'middle', text: 'One more check.' },
      { type: 'fileChange', id: 'edit', changes: [], status: 'declined' },
      { ...first, id: 'last', text: 'Checked.' },
    ], { durationMs: 42_000 }))

    expect(messages.map(message => message.id)).toEqual(['first', 'steer', 'middle', 'edit', 'turn-summary:turn-1', 'last'])
    expect(messages[4]?.text).toBe('Worked for 42s')
  })

  it('does not insert a worked separator when a completed turn has no final assistant result', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'commandExecution',
      id: 'cmd-without-final',
      command: 'pnpm test',
      cwd: '/tmp/project',
      processId: null,
      status: 'completed',
      aggregatedOutput: '',
      exitCode: 0,
      durationMs: 2_000,
    } as ThreadReadResponse['thread']['turns'][number]['items'][number]], { durationMs: 2_000 }))

    expect(messages.map((message) => message.id)).toEqual(['cmd-without-final'])
  })

  it.each(['final_answer', undefined])('keeps unphased progress before the %s answer in one historical work section', phase => {
    const note = { type: 'agentMessage' as const, id: 'note', text: 'I am checking the current files.' }
    const final = { type: 'agentMessage' as const, id: 'answer', text: 'The files are already correct.', phase }
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([note, final]))
    expect(messages.map(message => message.id)).toEqual(['note', 'turn-summary:turn-1', 'answer'])
    expect(messages[1]).toMatchObject({ messageType: 'worked', text: 'Worked' })
    expect(messages[2]?.text).toBe(final.text)
  })

  it('marks work before a steering prompt even when the answer immediately follows the prompt', () => {
    const note = { type: 'agentMessage' as const, id: 'note', text: 'I am checking the crop.' }
    const steer = { type: 'userMessage' as const, id: 'steer', content: [{ type: 'text' as const, text: 'Keep the proportions.', text_elements: [] }] }
    const final = { ...note, id: 'answer', text: 'Fixed.', phase: 'final_answer' }
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([note, steer, final], { durationMs: 12_000 }))
    expect(messages.map(message => message.id)).toEqual(['note', 'steer', 'turn-summary:turn-1', 'answer'])
    expect(messages[2]?.text).toBe('Worked for 12s')
  })

  it('does not mistake ongoing or post-answer prose for finished work', () => {
    const note = { type: 'agentMessage' as const, id: 'note', text: 'Checking the current files.' }
    const final = { ...note, id: 'answer', text: 'Done.', phase: 'final_answer' }
    const progress = { ...note, id: 'later', phase: 'commentary' }
    for (const payload of [
      threadReadResponseWithContent([final]),
      threadReadResponseWithContent([final, progress]),
      threadReadResponseWithContent([note, progress]),
      threadReadResponseWithContent([note, final], { status: 'inProgress' }),
      threadReadResponseWithContent([note, final], { status: 'failed' }),
    ]) {
      expect(normalizeThreadMessagesV2(payload).some(message => message.messageType === 'worked')).toBe(false)
    }
  })

  it('requires an actual answer after a partial response before folding earlier work', () => {
    const note = { type: 'agentMessage' as const, id: 'note', text: 'Looking into this.' }
    const partial = { ...note, id: 'partial', phase: 'partial_answer', text: 'The issue affects the crop.' }
    const final = { ...note, id: 'answer', text: 'Fixed.', phase: 'final_answer' }
    const pending = normalizeThreadMessagesV2(threadReadResponseWithContent([note, partial]))
    expect(pending.map(message => message.id)).toEqual(['note', 'partial'])
    const complete = normalizeThreadMessagesV2(threadReadResponseWithContent([partial, final]))
    expect(complete.map(message => message.id)).toEqual(['partial', 'turn-summary:turn-1', 'answer'])
  })

  it('waits for a stale completed page to settle before treating unphased live prose as a final answer', () => {
    const payload = threadReadResponseWithContent([
      { type: 'agentMessage', id: 'before', text: 'Inspecting.', phase: 'commentary' },
      { type: 'agentMessage', id: 'pending', text: 'One more check.' },
    ] as ThreadReadResponse['thread']['turns'][number]['items'])
    Object.assign(payload.thread, { status: { type: 'active' }, activeTurnId: 'turn-1' })
    expect(normalizeThreadMessagesV2(payload).map(message => message.id)).toEqual(['before', 'pending'])
    Object.assign(payload.thread, { activeTurnId: 'turn-2' })
    expect(normalizeThreadMessagesV2(payload).map(message => message.id)).toEqual(['before', 'turn-summary:turn-1', 'pending'])
  })

  it('does not add an empty summary for persistent subagent and generated image rows', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'subAgentActivity', id: 'child', kind: 'started', agentThreadId: 'helper', agentPath: '/root/helper' },
      { type: 'imageGeneration', id: 'image', status: 'completed', savedPath: '/fixture/result.png' },
      { type: 'agentMessage', id: 'answer', text: 'Done.', phase: 'final_answer' },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items']))
    expect(messages.map(message => message.id)).toEqual(['child', 'image', 'answer'])
  })

  it('keeps collaboration and MCP tool calls visible in the timeline', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      {
        type: 'collabAgentToolCall',
        id: 'collab-1',
        tool: 'spawnAgent',
        status: 'completed',
        senderThreadId: 'thread-1',
        receiverThreadIds: ['agent-thread-1'],
        prompt: 'Inspect the API surface',
        agentsStates: {
          'agent-thread-1': { status: 'completed', message: 'Done' },
          'agent-thread-2': { status: 'running', message: 'Inspecting' },
        },
      },
      {
        type: 'mcpToolCall',
        id: 'mcp-1',
        server: 'filesystem',
        tool: 'list_directory',
        status: 'completed',
        arguments: { path: '/tmp' },
        result: { content: [{ type: 'text', text: 'ok' }], structuredContent: null },
        error: null,
        durationMs: 12,
      },
      { type: 'agentMessage', id: 'answer-1', text: 'Done.' },
    ]))

    expect(messages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        messageType: 'collabAgentToolCall',
        toolCall: expect.objectContaining({
          kind: 'collab',
          name: 'Spawn agent',
          agentIds: ['agent-thread-1', 'agent-thread-2'],
          agents: [
            { threadId: 'agent-thread-1', status: 'completed', message: 'Done' },
            { threadId: 'agent-thread-2', status: 'running', message: 'Inspecting' },
          ],
        }),
      }),
      expect.objectContaining({ messageType: 'mcpToolCall', toolCall: expect.objectContaining({ kind: 'mcp', name: 'filesystem · list_directory', status: 'completed' }) }),
    ]))
  })

  it.each([
    ['started', 'inProgress', 'running'],
    ['interacted', 'inProgress', 'running'],
    ['interrupted', 'completed', 'shutdown'],
    ['completed', 'completed', 'completed'],
  ] as const)('normalizes sub-agent activity kind %s into a linked collaboration card', (kind, status, agentStatus) => {
    const item = {
      type: 'subAgentActivity',
      model: 'gpt-5.4',
      reasoningEffort: 'high',
      id: 'sub-agent-' + kind,
      kind,
      agentThreadId: '01JAGENTTHREAD',
      agentPath: '/root/reviewer',
      startedAtMs: 1797526210713,
      completedAtMs: kind === 'completed' ? 1797526210713 : null,
    } as unknown as ThreadReadResponse['thread']['turns'][number]['items'][number]

    const [message] = normalizeThreadMessagesV2(threadReadResponseWithContent([item]))

    expect(message).toMatchObject({
      id: 'sub-agent-' + kind,
      role: 'system',
      messageType: 'subAgentActivity',
      toolCall: {
        kind: 'collab',
        name: 'Sub-agent ' + kind,
        status,
        agentIds: ['01JAGENTTHREAD'],
        agents: [{ threadId: '01JAGENTTHREAD', status: agentStatus, message: '/root/reviewer' }],
        subAgentActivity: {
          kind,
          model: 'gpt-5.4',
          reasoningEffort: 'high',
          agentThreadId: '01JAGENTTHREAD',
          agentPath: '/root/reviewer',
          displayName: 'Reviewer',
          displayStatus: { started: 'active', interacted: 'updated', interrupted: 'interrupted', completed: 'completed' }[kind],
          isMessage: kind === 'interacted',
        },
      },
    })
    expect(message?.toolCall?.detail).toBe('')
    expect(message?.isUnhandled).toBeUndefined()
  })

  it('keeps separate wait calls in one turn disclosure with the final state of each agent', () => {
    const collabCall = (id: string) => ({
      id,
      role: 'system' as const,
      text: 'Wait for agents',
      messageType: 'collabAgentToolCall',
      turnId: 'turn-1',
      toolCall: {
        kind: 'collab' as const,
        name: 'Wait for agents',
        status: 'completed' as const,
        agentIds: ['agent-1', 'agent-2'],
        agents: [
          { threadId: 'agent-1', status: 'running' as const, message: null },
          { threadId: 'agent-2', status: 'running' as const, message: null },
        ],
      },
    })
    const activity = (id: string, kind: 'started' | 'interacted' | 'completed') => ({
      id,
      role: 'system' as const,
      text: 'Sub-agent ' + kind,
      messageType: 'subAgentActivity',
      turnId: 'turn-1',
      toolCall: {
        kind: 'collab' as const,
        name: 'Sub-agent ' + kind,
        status: kind === 'completed' ? 'completed' as const : 'inProgress' as const,
        subAgentActivity: {
          kind,
          agentThreadId: 'agent-1',
          agentPath: '/root/reviewer',
          model: null,
          reasoningEffort: null,
          startedAtMs: null,
          completedAtMs: kind === 'completed' ? 1 : null,
        },
      },
    })

    const messages = groupCollaborationMessages([
      collabCall('collab-call-1'),
      activity('agent-started', 'started'),
      activity('agent-interacted', 'interacted'),
      collabCall('collab-call-2'),
      activity('agent-completed', 'completed'),
    ])

    // The official renderer projects every multi-agent action in a turn onto
    // the first visible action disclosure. The second action remains available
    // as a nested collab event rather than creating a duplicate timeline row.
    expect(messages.map((message) => message.id)).toEqual(['collab-call-1'])
    expect(messages[0]?.toolCall?.subagentGroup).toEqual([
      expect.objectContaining({ threadId: 'agent-1', displayName: 'Reviewer', status: 'done', activityKind: 'completed' }),
      expect.objectContaining({ threadId: 'agent-2', displayName: 'Agent agent-2', status: 'working' }),
    ])
    expect(messages[0]?.toolCall?.collabEvents?.map((event) => event.id)).toEqual([
      'collab-call-1',
      'agent-started',
      'agent-interacted',
      'collab-call-2',
      'agent-completed',
    ])
  })

  it('preserves nested actions, identities and terminal state when a live stream overlays a snapshot', () => {
    const items = [
      { type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['agent'], agentsStates: {}, model: 'gpt-5', prompt: 'Check UI' },
      { type: 'subAgentActivity', id: 'working', kind: 'started', agentThreadId: 'agent', agentPath: '/root/ui_reviewer' },
      { type: 'agentMessage', id: 'comment', phase: 'commentary', text: 'Checking.' },
      { type: 'collabAgentToolCall', id: 'wait', tool: 'wait', status: 'inProgress', receiverThreadIds: ['agent'], agentsStates: {} },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items']
    const snapshot = normalizeThreadMessagesV2(threadReadResponseWithContent(items))
    expect(snapshot.map((message) => message.id)).toEqual(['spawn', 'comment', 'wait'])
    expect(groupCollaborationMessages(snapshot)).toEqual(snapshot)
    const current = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'collabAgentToolCall', id: 'wait', tool: 'wait', status: 'completed', receiverThreadIds: ['agent'], agentsStates: { agent: { status: 'completed', message: 'Ready' } } },
      { type: 'subAgentActivity', id: 'ping', kind: 'interacted', agentThreadId: 'agent', agentPath: '/root/ui_reviewer' },
      { type: 'collabAgentToolCall', id: 'close', tool: 'closeAgent', status: 'completed', receiverThreadIds: ['agent'], agentsStates: { agent: { status: 'notFound' } } },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items']))
    const merged = groupCollaborationMessages([...snapshot, ...current])
    expect(merged.map((message) => message.id)).toEqual(['spawn', 'comment', 'wait'])
    expect(merged[0]?.toolCall?.turnSubagentStatuses).toEqual({ agent: 'working' })
    expect(merged[2]?.toolCall?.turnSubagentStatuses).toEqual({ agent: 'done' })
    const events = merged[2]?.toolCall?.collabEvents?.filter((event) => !event.hidden)
    expect(events?.map((event) => event.id)).toEqual(['wait', 'close'])
    expect(merged[0]?.toolCall?.collabEvents?.[0]?.toolCall).toMatchObject({ detail: 'Check UI', subagentGroup: [{ displayName: 'Ui reviewer', model: 'gpt-5' }] })
    expect(events?.[0]?.toolCall).toMatchObject({ status: 'completed', subagentGroup: [{ message: 'Ready', displayName: 'Ui reviewer', model: 'gpt-5' }] })
    expect(groupCollaborationMessages(merged)).toEqual(merged)
  })


  it('keeps the parent thread separate and shows failed empty waits', () => {
    const payload = threadReadResponseWithContent([
      { type: 'subAgentActivity', id: 'parent', kind: 'interacted', agentThreadId: 'parent-thread', agentPath: '/root' },
      { type: 'collabAgentToolCall', id: 'wait', tool: 'wait', status: 'completed', receiverThreadIds: [], agentsStates: {} },
      { type: 'collabAgentToolCall', id: 'failure', tool: 'wait', status: 'failed', receiverThreadIds: [], agentsStates: {} },
      { type: 'collabAgentToolCall', id: 'interrupt', tool: 'interruptAgent', status: 'interrupted', receiverThreadIds: ['child'], agentsStates: { child: { status: 'interrupted' } } },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items'])
    payload.thread.source = { subAgent: { parentThreadId: 'parent-thread' } } as unknown as ThreadReadResponse['thread']['source']
    const messages = normalizeThreadMessagesV2(payload)
    expect(messages.map((message) => message.id)).toEqual(['parent', 'failure'])
    expect(messages[1]?.toolCall?.collabEvents?.map((event) => event.id)).toEqual(['failure', 'interrupt'])
    expect(messages[1]?.toolCall?.turnSubagentStatuses).toEqual({ child: 'interrupted' })
    expect(groupCollaborationMessages(messages, 'parent-thread')).toEqual(messages)
  })

  it('does not fold an activity into a collaboration call from a different turn', () => {
    const collabCall = {
      id: 'old-call', role: 'system' as const, text: 'Spawn agent', messageType: 'collabAgentToolCall', turnId: 'turn-old',
      toolCall: { kind: 'collab' as const, name: 'Spawn agent', status: 'completed' as const, agentIds: ['agent-1'], agents: [] },
    }
    const activity = {
      id: 'new-turn-activity', role: 'system' as const, text: 'Sub-agent started', messageType: 'subAgentActivity', turnId: 'turn-new',
      toolCall: {
        kind: 'collab' as const, name: 'Sub-agent started', status: 'inProgress' as const,
        subAgentActivity: { kind: 'started' as const, agentThreadId: 'agent-1', agentPath: '/root/reviewer', model: null, reasoningEffort: null, startedAtMs: null, completedAtMs: null },
      },
    }

    const messages = groupCollaborationMessages([collabCall, activity])

    expect(messages.map((message) => message.id)).toEqual(['old-call', 'new-turn-activity'])
    expect(messages[0]?.toolCall?.subagentGroup).toEqual([
      expect.objectContaining({ threadId: 'agent-1', status: 'working' }),
    ])
    expect(messages[0]?.toolCall?.subagentGroup?.[0]?.activityKind).toBeUndefined()
  })

  it('keeps unmatched lifecycle history inside one stable agent disclosure', () => {
    const activity = (id: string, kind: 'started' | 'interacted' | 'completed') => ({
      id,
      role: 'system' as const,
      text: 'Sub-agent ' + kind,
      messageType: 'subAgentActivity',
      turnId: 'turn-child',
      toolCall: {
        kind: 'collab' as const,
        name: 'Sub-agent ' + kind,
        status: kind === 'completed' ? 'completed' as const : 'inProgress' as const,
        agentIds: ['agent-1'],
        agents: [{ threadId: 'agent-1', status: kind === 'completed' ? 'completed' as const : 'running' as const, message: '/root' }],
        subAgentActivity: {
          kind,
          agentThreadId: 'agent-1',
          agentPath: '/root',
          model: null,
          reasoningEffort: null,
          startedAtMs: null,
          completedAtMs: kind === 'completed' ? 1 : null,
        },
      },
    })

    const messages = groupCollaborationMessages([
      activity('activity-1', 'started'),
      activity('activity-2', 'interacted'),
      activity('activity-3', 'interacted'),
    ])

    expect(messages.map((message) => message.id)).toEqual(['activity-1'])
    expect(messages[0]?.toolCall?.subagentGroup).toEqual([
      expect.objectContaining({ threadId: 'agent-1', status: 'working', activityKind: 'interacted' }),
    ])
    expect(messages[0]?.toolCall?.collabEvents?.map((event) => event.id)).toEqual([
      'activity-1', 'activity-2', 'activity-3',
    ])
  })

  it('groups lifecycle-only agents while keeping different turns separate', () => {
    const activity = (id: string, turnId: string, agentThreadId: string, kind: 'started' | 'completed') => ({
      id,
      role: 'system' as const,
      text: 'Sub-agent ' + kind,
      messageType: 'subAgentActivity',
      turnId,
      toolCall: {
        kind: 'collab' as const,
        name: 'Sub-agent ' + kind,
        status: kind === 'completed' ? 'completed' as const : 'inProgress' as const,
        subAgentActivity: {
          kind,
          agentThreadId,
          agentPath: `/root/${agentThreadId}`,
          model: null,
          reasoningEffort: null,
          startedAtMs: null,
          completedAtMs: kind === 'completed' ? 1 : null,
        },
      },
    })

    const messages = groupCollaborationMessages([
      activity('agent-1-start', 'turn-1', 'agent-1', 'started'),
      activity('agent-2-start', 'turn-1', 'agent-2', 'started'),
      activity('agent-1-done', 'turn-1', 'agent-1', 'completed'),
      activity('agent-1-next', 'turn-2', 'agent-1', 'started'),
    ])

    expect(messages.map((message) => message.id)).toEqual(['agent-1-start', 'agent-1-next'])
    expect(messages[0]?.toolCall?.subagentGroup).toEqual([
      expect.objectContaining({ threadId: 'agent-1', status: 'done', activityKind: 'completed' }),
      expect.objectContaining({ threadId: 'agent-2', status: 'working', activityKind: 'started' }),
    ])
    expect(messages.map((message) => message.turnId)).toEqual(['turn-1', 'turn-2'])
  })

  it('folds a TUI lifecycle-only batch of agents into one disclosure', () => {
    const items = Array.from({ length: 6 }, (_, index) => ({
      type: 'subAgentActivity', id: `started-${index}`, kind: 'started',
      agentThreadId: `agent-${index}`, agentPath: `/root/worker_${index}`,
    })) as unknown as ThreadReadResponse['thread']['turns'][number]['items']
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent(items))

    expect(messages.map((message) => message.id)).toEqual(['started-0'])
    expect(messages[0]?.toolCall?.subagentGroup).toHaveLength(6)
    expect(messages[0]?.toolCall?.collabEvents?.map((event) => event.id)).toEqual(items.map((item) => item.id))
    expect(groupCollaborationMessages(messages)).toEqual(messages)
  })

  it('opens a new agent scope after commentary while later lifecycle updates stay with their assignment', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'collabAgentToolCall', id: 'spawn-first', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['first'], agentsStates: {} },
      { type: 'commandExecution', id: 'command', command: 'pwd', status: 'completed', aggregatedOutput: '/tmp' },
      { type: 'subAgentActivity', id: 'first-start', kind: 'started', agentThreadId: 'first', agentPath: '/root/first' },
      { type: 'agentMessage', id: 'commentary', phase: 'commentary', text: 'The first agent is reviewing the implementation.' },
      { type: 'collabAgentToolCall', id: 'spawn-second', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['second'], agentsStates: {} },
      { type: 'subAgentActivity', id: 'second-start', kind: 'started', agentThreadId: 'second', agentPath: '/root/second' },
      { type: 'subAgentActivity', id: 'first-done', kind: 'completed', agentThreadId: 'first', agentPath: '/root/first' },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items']))

    expect(messages.map((message) => message.id)).toEqual(['spawn-first', 'command', 'commentary', 'spawn-second'])
    expect(messages[0]?.toolCall?.collabEvents?.map((event) => event.id)).toEqual(['spawn-first', 'first-start', 'first-done'])
    expect(messages[0]?.toolCall?.turnSubagentStatuses).toEqual({ first: 'done' })
    expect(messages[3]?.toolCall?.collabEvents?.map((event) => event.id)).toEqual(['spawn-second', 'second-start'])
    expect(messages[3]?.toolCall?.turnSubagentStatuses).toEqual({ second: 'working' })
    expect(groupCollaborationMessages(messages)).toEqual(messages)
  })

  it('does not replace an earlier call or a different tool when another turn reuses the collaboration ID', () => {
    const spawn = (turnId: string, child: string): UiMessage => ({
      id: 'reused', role: 'system', messageType: 'collabAgentToolCall', turnId, text: 'Spawn agent',
      toolCall: { kind: 'collab', name: 'Spawn agent', action: 'spawnAgent', status: 'completed', receiverThreadIds: [child] },
    })
    const inspect: UiMessage = {
      id: 'reused', role: 'system', messageType: 'mcpToolCall', turnId: 'between', text: 'Inspect',
      toolCall: { kind: 'mcp', name: 'Inspect', status: 'failed' },
    }
    const grouped = groupCollaborationMessages([spawn('first', 'a'), inspect, spawn('last', 'b')])
    expect(grouped.map((message) => message.turnId)).toEqual(['first', 'between', 'last'])
    expect(grouped[0]?.toolCall?.turnSubagentStatuses).toEqual({ a: 'working' })
    expect(grouped[1]).toEqual(inspect)
    expect(grouped[2]?.toolCall?.turnSubagentStatuses).toEqual({ b: 'working' })
    expect(groupCollaborationMessages(grouped)).toEqual(grouped)
  })

  it('uses completedAtMs to mark an interacted activity complete', () => {
    const item = {
      type: 'subAgentActivity',
      model: null,
      reasoningEffort: null,
      id: 'sub-agent-interacted-complete',
      kind: 'interacted',
      agentThreadId: '01JAGENTTHREAD',
      agentPath: '/root/name',
      startedAtMs: 1797526210713,
      completedAtMs: 1797526210713,
    } as unknown as ThreadReadResponse['thread']['turns'][number]['items'][number]

    const [message] = normalizeThreadMessagesV2(threadReadResponseWithContent([item]))

    expect(message?.toolCall).toMatchObject({
      status: 'completed',
      agents: [{ threadId: '01JAGENTTHREAD', status: 'completed' }],
      subAgentActivity: { kind: 'interacted', model: null, reasoningEffort: null, completedAtMs: 1797526210713 },
    })
  })

  it('keeps an interrupted agent distinct from a completed agent', () => {
    const parent: UiMessage = {
      id: 'collab-interrupted-parent',
      role: 'system',
      text: 'Wait for agents',
      messageType: 'collabAgentToolCall',
      turnId: 'turn-interrupted',
      toolCall: {
        kind: 'collab',
        name: 'Wait for agents',
        status: 'completed',
        agentIds: ['agent-interrupted'],
        agents: [{ threadId: 'agent-interrupted', status: 'shutdown', message: null }],
      },
    }
    const activity: UiMessage = {
      id: 'activity-interrupted',
      role: 'system',
      text: 'Agent activity',
      messageType: 'subAgentActivity',
      turnId: 'turn-interrupted',
      toolCall: {
        kind: 'collab',
        name: 'Sub-agent interrupted',
        status: 'completed',
        subAgentActivity: {
          kind: 'interrupted',
          agentThreadId: 'agent-interrupted',
          agentPath: '/root/worker',
          model: null,
          reasoningEffort: null,
          startedAtMs: null,
          completedAtMs: 1,
        },
      },
    }

    const [message] = groupCollaborationMessages([parent, activity])
    expect(message?.toolCall?.subagentGroup).toEqual([
      expect.objectContaining({ threadId: 'agent-interrupted', status: 'interrupted', activityKind: 'interrupted' }),
    ])
  })

  it('renders current app-server tool and lifecycle item types instead of marking them unknown', () => {
    const items = [
      { type: 'dynamicToolCall', id: 'dynamic-1', namespace: 'browser', tool: 'open', arguments: { url: 'https://example.com' }, status: 'completed', contentItems: [{ type: 'inputText', text: 'ok' }], success: true, durationMs: 12 },
      { type: 'functionCallOutput', id: 'function-1', namespace: 'browser', name: 'open', output: 'opened' },
      { type: 'hookPrompt', id: 'hook-1', fragments: [{ text: 'Run the hook', hookRunId: 'hook-run-1' }] },
      { type: 'sleep', id: 'sleep-1', durationMs: 1500 },
      { type: 'imageGeneration', id: 'image-generation-1', status: 'failed', revisedPrompt: null, failure: { type: 'usageLimitExceeded', limitId: 'codex', resetsAt: null }, generationId: null },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items']

    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent(items))

    expect(messages.map((message) => message.messageType)).toEqual([
      'dynamicToolCall',
      'functionCallOutput',
      'hookPrompt',
      'sleep',
      'imageGeneration',
    ])
    expect(messages.every((message) => message.isUnhandled !== true)).toBe(true)
    expect(messages[0]?.toolCall).toMatchObject({ kind: 'generic', name: 'browser · open', status: 'completed' })
    expect(messages[4]?.toolCall?.output).toContain('usageLimitExceeded')
  })

  it('keeps tool-generated images and captions at their original position on both live and historical reads', () => {
    const local = '/codex-local-image?path=%2Ffixture%2Fresult.png'
    const remote = 'https://images.example.test/proof.png'
    const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
    const items = [
      { type: 'dynamicToolCall', id: 'dynamic', namespace: 'image_gen', tool: 'imagegen', status: 'completed', generatedImageUrls: [local, remote], contentItems: [{ type: 'inputText', text: 'Two options' }], outputDeferred: true },
      { type: 'userMessage', id: 'steer', content: [{ type: 'text', text: 'One more' }] },
      { type: 'mcpToolCall', id: 'mcp', server: 'art', tool: 'generate_image', status: 'completed', result: { content: [{ type: 'image', mimeType: 'image/gif', data: gif }] } },
      { type: 'functionCallOutput', id: 'function', name: 'generate_image', output: [{ type: 'input_image', image_url: local }, { type: 'input_text', text: 'One option' }] },
      { type: 'agentMessage', id: 'reply', phase: 'final_answer', text: 'Done.' },
    ] as never[]
    for (const messages of [items.flatMap(normalizeThreadItemV2), normalizeThreadMessagesV2(threadReadResponseWithContent(items))]) {
      expect(messages).toMatchObject([
        { id: 'dynamic', messageType: 'imageView', generatedImage: true, images: [local, remote], outputDeferred: true, toolCall: { status: 'completed', output: 'Two options' } },
        { id: 'steer', role: 'user' },
        { id: 'mcp', messageType: 'imageView', generatedImage: true, images: ['data:image/gif;base64,' + gif] },
        { id: 'function', messageType: 'imageView', generatedImage: true, images: [local], toolCall: { output: 'One option' } },
        { id: 'reply', role: 'assistant', text: 'Done.' },
      ])
      expect(JSON.stringify(messages.map(message => message.toolCall))).not.toContain(gif)
    }
  })

  it('keeps text-only generation results and inspected images as ordinary tools without inventing an image reference', () => {
    const items = [
      { type: 'functionCallOutput', id: 'file-only', name: 'generate_image', output: [{ type: 'input_image', file_id: 'opaque-image-id' }, { type: 'input_text', text: 'Saved to disk' }] },
      { type: 'dynamicToolCall', id: 'text-only', namespace: 'image_gen', tool: 'imagegen', status: 'completed', contentItems: [{ type: 'inputText', text: 'No result' }] },
      { type: 'mcpToolCall', id: 'view', server: 'image_gen', tool: 'view_image', status: 'completed', result: { content: [{ type: 'image', mimeType: 'image/png', data: 'encoded-image' }, { type: 'text', text: 'Viewed' }] } },
    ] as never[]
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent(items))
    expect(messages.map(message => message.messageType)).toEqual(['functionCallOutput', 'dynamicToolCall', 'mcpToolCall'])
    expect(messages.map(message => message.toolCall?.output)).toEqual(['Saved to disk', 'No result', 'Viewed'])
    expect(messages.every(message => !message.images && !message.generatedImage && !message.generatedImageRef)).toBe(true)
    expect(JSON.stringify(messages)).not.toContain('opaque-image-id')
  })

  it('honors explicit failures and never promotes partial tool previews to finished images', () => {
    const items = [
      { type: 'dynamicToolCall', id: 'failed', tool: 'imagegen', status: 'completed', success: false, contentItems: [{ type: 'inputText', text: 'Quota exceeded' }, { type: 'inputImage', imageUrl: 'https://images.example.test/partial.png' }] },
      { type: 'mcpToolCall', id: 'error', server: 'art', tool: 'generate_image', status: 'failed', error: { message: 'No capacity' } },
      { type: 'dynamicToolCall', id: 'stalled', tool: 'imagegen', status: 'inProgress' },
    ] as never[]
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent(items))
    expect(messages).toMatchObject([
      { messageType: 'imageGeneration', toolCall: { status: 'failed', output: 'Quota exceeded' } },
      { messageType: 'imageGeneration', toolCall: { status: 'failed', output: 'No capacity' } },
      { messageType: 'imageGeneration', toolCall: { status: 'interrupted' } },
    ])
    expect(JSON.stringify(messages)).not.toContain('partial.png')
  })

  it('preserves image generation calls and outputs across inline, saved and externalized history', () => {
    const items = [
      { type: 'imageGeneration', id: 'inline', status: 'completed', result: 'aGVsbG8=', revisedPrompt: 'Draw a dot' },
      { type: 'imageGeneration', id: 'saved', status: 'completed', savedPath: '/fixture/dot.png', fileId: 'file-one' },
      { type: 'imageView', id: 'externalized', generatedImage: true, path: '/fixture/two.png' },
      { type: 'imageGeneration', id: 'file-only', status: 'completed', fileId: 'opaque' },
      { type: 'imageView', id: 'view', path: '/fixture/seen.png' },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items']
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent(items))
    const call = { kind: 'generic', name: 'Image generation', status: 'completed' }
    expect(messages).toMatchObject([
      { id: 'inline', messageType: 'imageView', generatedImage: true, images: ['data:image/png;base64,aGVsbG8='], toolCall: { ...call, detail: 'Draw a dot' } },
      { id: 'saved', messageType: 'imageView', generatedImage: true, images: ['/codex-local-image?path=%2Ffixture%2Fdot.png'], toolCall: call },
      { id: 'externalized', messageType: 'imageView', generatedImage: true, images: ['/codex-local-image?path=%2Ffixture%2Ftwo.png'], toolCall: call },
      { id: 'file-only', messageType: 'imageGeneration', generatedImageRef: true, toolCall: call },
      { id: 'view', messageType: 'imageView', images: ['/codex-local-image?path=%2Ffixture%2Fseen.png'] },
    ])
    expect(messages[3]?.images).toBeUndefined()
    expect(messages[4]?.toolCall).toBeUndefined()
    expect(messages[4]?.generatedImage).not.toBe(true)
    expect(messages.every(message => !message.rawPayload)).toBe(true)
  })

  it('exposes completed opaque generated-image references without inventing image URLs', () => {
    const items = [
      { type: 'imageGeneration', id: 'native-ref', status: 'completed', fileId: 'opaque-native' },
      { type: 'imageGeneration', id: 'invalid-result-ref', status: 'completed', result: 'not-an-image', fileId: 'opaque-invalid' },
      { type: 'imageView', id: 'view-ref', generatedImage: true, status: 'completed', fileId: 'opaque-view' },
      { type: 'imageGeneration', id: 'failed-ref', status: 'failed', fileId: 'opaque-failed' },
      { type: 'imageGeneration', id: 'pending-ref', status: 'in_progress', fileId: 'opaque-pending' },
      { type: 'imageGeneration', id: 'empty-ref', status: 'completed', fileId: '  ' },
      { type: 'imageGeneration', id: 'saved-ref', status: 'completed', savedPath: '/fixture/saved.png', fileId: 'opaque-saved' },
      { type: 'imageView', id: 'ordinary-view', path: '/fixture/viewed.png' },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items']

    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent(items, { status: 'inProgress' }))

    expect(messages.map(message => message.id)).toEqual(items.map(item => item.id))
    expect(messages.slice(0, 3)).toMatchObject([
      { role: 'system', text: 'Image generation', messageType: 'imageGeneration', generatedImageRef: true, toolCall: { name: 'Image generation', status: 'completed' } },
      { role: 'system', text: 'Image generation', messageType: 'imageGeneration', generatedImageRef: true, toolCall: { name: 'Image generation', status: 'completed' } },
      { role: 'system', text: 'Image generation', messageType: 'imageGeneration', toolCall: { name: 'Image generation', status: 'completed' } },
    ])
    expect(messages.slice(0, 3).every(message => message.images === undefined)).toBe(true)
    // Current v2 imageView carries a path, not an opaque fileId.
    expect(messages[2]?.generatedImageRef).toBeUndefined()
    expect(messages.slice(3, 6).every(message => message.generatedImageRef === undefined)).toBe(true)
    expect(messages[3]?.toolCall?.status).toBe('failed')
    expect(messages[4]?.toolCall?.status).toBe('inProgress')
    expect(messages[5]?.toolCall?.status).toBe('completed')
    expect(messages[6]).toMatchObject({
      messageType: 'imageView', generatedImage: true,
      images: ['/codex-local-image?path=%2Ffixture%2Fsaved.png'],
      toolCall: { name: 'Image generation', status: 'completed' },
    })
    expect(messages[6]).toMatchObject({ turnId: 'turn-1', generatedImageRef: true })
    expect(messages[7]).toMatchObject({ messageType: 'imageView', images: ['/codex-local-image?path=%2Ffixture%2Fviewed.png'] })
    expect(messages[7]?.generatedImageRef).toBeUndefined()
    expect(messages[7]?.toolCall).toBeUndefined()
  })

  it('reads deferred generation references only for the owning turn, item and image slot', () => {
    const generation = (id: string, overrides: Record<string, unknown> = {}) => ({
      type: 'imageGeneration', id, status: 'completed',
      imageRef: { itemId: id, turnId: 'turn-1', index: 0, sourceKey: 'opaque-source' }, ...overrides,
    })
    const items = [
      generation('draw'),
      generation('wrong-item', { imageRef: { itemId: 'draw', turnId: 'turn-1', index: 0 } }),
      generation('wrong-turn', { imageRef: { itemId: 'wrong-turn', turnId: 'turn-2', index: 0 } }),
      generation('wrong-index', { imageRef: { itemId: 'wrong-index', turnId: 'turn-1', index: 1 } }),
      generation('no-turn', { imageRef: { itemId: 'no-turn', index: 0 } }),
      generation('pending', { status: 'in_progress' }),
      generation('failed', { status: 'failed' }),
      generation('path', { savedPath: '/fixture/result.png', imageRef: null }),
      generation('inline', { result: 'aGVsbG8=', imageRef: null }),
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items']
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent(items, { status: 'inProgress' }))
    expect(messages.filter(message => message.generatedImageRef).map(message => message.id)).toEqual(['draw'])
    expect(messages.filter(message => message.images?.length).map(message => message.id)).toEqual(['path', 'inline'])
    expect(JSON.stringify(messages)).not.toContain('opaque-source')
    expect(normalizeThreadItemV2(items[0])[0]?.generatedImageRef).toBe(true)
    expect(normalizeThreadItemV2(items[1])[0]?.generatedImageRef).toBeUndefined()
    expect(normalizeThreadItemV2({ ...items[2], turnId: 'turn-1' } as never)[0]?.generatedImageRef).toBeUndefined()
  })

  it('keeps the exact turn and deferred owner beside a saved-path generated image', () => {
    const [saved] = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'imageGeneration', id: 'draw', status: 'completed', savedPath: '/fixture/result.png',
      imageRef: { itemId: 'draw', turnId: 'turn-1', index: 0, sourceKey: 'generation-result' },
    } as never]))
    expect(saved).toMatchObject({
      id: 'draw', turnId: 'turn-1', messageType: 'imageView', generatedImage: true, generatedImageRef: true,
      images: ['/codex-local-image?path=%2Ffixture%2Fresult.png'],
    })

    const [ordinary] = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'imageView', id: 'viewed', path: '/fixture/viewed.png',
    } as never]))
    expect(ordinary).toMatchObject({ messageType: 'imageView', images: ['/codex-local-image?path=%2Ffixture%2Fviewed.png'] })
    expect(ordinary?.generatedImage).toBeUndefined()
    expect(ordinary?.generatedImageRef).toBeUndefined()
  })

  it.each([
    ['/9j/4AAQSkZJ\r\nRgABAQAAAQABAAD/2Q==', 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2Q=='],
    ['data:image/gif;base64,R0lGODlh\nAQAB', 'data:image/gif;base64,R0lGODlhAQAB'],
  ])('preserves the image type of wrapped generation results: %s', (result, url) => {
    const [message] = normalizeThreadItemV2({ type: 'imageGeneration', id: 'draw', status: 'completed', fileId: 'durable', result } as never)
    expect(message.images).toEqual([url])
    expect(message.generatedImageRef).toBe(true)
  })

  it.each(['failed', 'not an image', 'pending', 'invalid', 'error 400', 'failed='])('uses the durable reference instead of interpreting %s as bare base64', result => {
    const [message] = normalizeThreadItemV2({ type: 'imageGeneration', id: 'draw', status: 'completed', fileId: 'durable', result } as never)
    expect(message).toMatchObject({ messageType: 'imageGeneration', generatedImageRef: true })
    expect(message.images).toBeUndefined()
  })

  it('never displays image generation previews as successful results', () => {
    const statuses = ['in_progress', 'generating', 'inProgress', 'failed', 'cancelled', 'interrupted']
    const items = statuses.map(status => ({
      type: 'imageGeneration', id: status, status, result: '/codex-local-image?path=preview', savedPath: '/fixture/partial.png',
    })) as unknown as ThreadReadResponse['thread']['turns'][number]['items']
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent(items, { status: 'inProgress' }))
    expect(messages.map(message => message.toolCall?.status)).toEqual([
      'inProgress', 'inProgress', 'inProgress', 'failed', 'interrupted', 'interrupted',
    ])
    expect(messages.every(message => message.messageType === 'imageGeneration' && !message.images && !message.rawPayload)).toBe(true)
    expect(items.flatMap(normalizeThreadItemV2).map(message => message.toolCall)).toEqual(messages.map(message => message.toolCall))
  })

  it('keeps an interrupted history item active when its turn is still the externally active turn', () => {
    const payload = threadReadResponseWithContent([
      { type: 'imageGeneration', id: 'draw', status: 'in_progress', completedAtMs: null },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items'], { status: 'interrupted' })
    Object.assign(payload.thread, { status: { type: 'active' }, activeTurnId: 'turn-1' })

    expect(normalizeThreadMessagesV2(payload)).toMatchObject([
      { id: 'draw', turnId: 'turn-1', messageType: 'imageGeneration', toolCall: { status: 'inProgress' } },
    ])
    expect(readActiveTurnIdFromResponse(payload)).toBe('turn-1')
  })

  it('settles dangling generation without output at an explicitly completed turn', () => {
    const payload = threadReadResponseWithContent([
      { type: 'imageGeneration', id: 'draw', status: 'in_progress', completedAtMs: null },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items'], { status: 'completed' })

    expect(normalizeThreadMessagesV2(payload)).toMatchObject([
      { id: 'draw', messageType: 'imageGeneration', toolCall: { status: 'interrupted' } },
    ])
  })

  it('does not default unknown outputless statuses to success or render status text as an image', () => {
    const unknown = normalizeThreadItemV2({
      type: 'imageGeneration', id: 'unknown', status: 'provider_waiting',
    } as unknown as ThreadReadResponse['thread']['turns'][number]['items'][number])[0]
    const completed = normalizeThreadItemV2({
      type: 'imageGeneration', id: 'placeholder', status: 'completed', result: 'completed',
    } as unknown as ThreadReadResponse['thread']['turns'][number]['items'][number])[0]
    const error = normalizeThreadItemV2({
      type: 'imageGeneration', id: 'error', status: 'completed', result: 'quota exceeded',
    } as unknown as ThreadReadResponse['thread']['turns'][number]['items'][number])[0]

    expect(unknown).toMatchObject({ messageType: 'imageGeneration', toolCall: { status: 'inProgress' } })
    expect(completed).toMatchObject({ messageType: 'imageGeneration', toolCall: { status: 'completed' } })
    expect(completed?.images).toBeUndefined()
    expect(error).toMatchObject({ messageType: 'imageGeneration', toolCall: { status: 'completed' } })
    expect(error?.images).toBeUndefined()
  })

  it.each(['failed', 'interrupted'])('ends pending image generation when reloading a turn marked %s', status => {
    const items = [
      { type: 'image_generation', id: 'finished', status: 'completed', saved_path: '/fixture/result.png' },
      { type: 'imageView', id: 'pending', generatedImage: true, status: 'generating', path: '/fixture/preview.png' },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items']
    const [finished, pending] = normalizeThreadMessagesV2(threadReadResponseWithContent(items, { status }))
    expect(finished).toMatchObject({ toolCall: { status: 'completed' }, images: ['/codex-local-image?path=%2Ffixture%2Fresult.png'] })
    expect(pending).toMatchObject({ messageType: 'imageGeneration', toolCall: { status } })
    expect(pending?.images).toBeUndefined()
  })

  it('retains sleep lifecycle and timer metadata for a persistent turn', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'sleep', id: 'sleep-active', durationMs: 90_000, startedAt: '2026-12-24T10:00:00.000Z' },
      { type: 'sleep', id: 'sleep-completed', durationMs: 10_000, startedAtMs: 1798106400000, completedAtMs: 1798106410000 },
      { type: 'sleep', id: 'sleep-status-completed', status: 'completed', durationMs: 5_000 },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items']))

    expect(messages[0]).toMatchObject({
      toolCall: { status: 'inProgress' },
      sleep: { startedAtMs: Date.parse('2026-12-24T10:00:00.000Z'), completedAtMs: null, durationMs: 90_000 },
    })
    expect(messages[1]).toMatchObject({
      toolCall: { status: 'completed' },
      sleep: { startedAtMs: 1798106400000, completedAtMs: 1798106410000, durationMs: 10_000 },
    })
    expect(messages[2]?.toolCall?.status).toBe('completed')
  })

  it('ends a sleep without a completion timestamp when a snapshot resumes reasoning', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'sleep', id: 'sleep', durationMs: 30_000, startedAtMs: 1798106400000 },
      { type: 'reasoning', id: 'next', summary: ['Reviewing the results'], content: [] },
    ] as unknown as ThreadReadResponse['thread']['turns'][number]['items'], { status: 'inProgress' }))
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      messageType: 'sleep', toolCall: { status: 'completed' },
      sleep: { startedAtMs: 1798106400000, completedAtMs: null, durationMs: 30_000 },
    })
  })

  it('keeps reasoning out of the transcript while retaining web search items', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'reasoning', id: 'reason-1', summary: ['Check the repository'], content: ['private raw reasoning'] },
      { type: 'webSearch', id: 'search-1', query: 'Codex app server protocol', action: { type: 'search', query: 'Codex app server protocol', queries: null } },
      { type: 'agentMessage', id: 'answer-2', text: 'Found it.' },
    ]))

    expect(messages.some((message) => message.id === 'reason-1')).toBe(false)
    expect(messages).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'search-1', messageType: 'webSearch', toolCall: expect.objectContaining({ query: 'Codex app server protocol', action: 'search' }) }),
    ]))
  })

  it('distinguishes web actions and preserves their targets for live items, history and copying', () => {
    const url = 'https://example.org/docs?q=rpc#v2'
    const items: ThreadReadResponse['thread']['turns'][number]['items'] = [
      { type: 'webSearch', id: 'search', query: 'summary', action: { type: 'search', query: url, queries: [url, '  ', 'protocol'] } },
      { type: 'webSearch', id: 'open', query: 'summary', action: { type: 'openPage', url } },
      { type: 'webSearch', id: 'find', query: 'summary', action: { type: 'findInPage', url, pattern: 'thread/read' } },
      { type: 'webSearch', id: 'other', query: 'another action', action: { type: 'other' } },
    ]

    for (const messages of [items.flatMap(normalizeThreadItemV2), normalizeThreadMessagesV2(threadReadResponseWithContent(items))]) {
      expect(messages.map(message => message.toolCall)).toEqual([
        { kind: 'webSearch', status: 'completed', action: 'search', name: 'Web search', query: url, queries: [url, 'protocol'], detail: url + '\nprotocol' },
        { kind: 'webSearch', status: 'completed', action: 'openPage', name: 'Open page', url, detail: url },
        { kind: 'webSearch', status: 'completed', action: 'findInPage', name: 'Find in page', url, pattern: 'thread/read', detail: 'thread/read\n' + url },
        { kind: 'webSearch', status: 'completed', action: 'other', name: 'Web activity', detail: 'another action' },
      ])
      expect(messages.map(message => message.text)).toEqual([url + '\nprotocol', url, 'thread/read\n' + url, 'another action'])
    }
  })

  it('restores only bridge-observed web actions on the active turn', () => {
    const item = { type: 'webSearch' as const, id: 'open', query: '', action: { type: 'openPage' as const, url: 'https://example.org' } }
    const observed = { ...item, codesWebInProgress: true }
    const page = threadReadResponseWithContent([observed, { ...item, id: 'ordinary' }], { status: 'inProgress' })
    page.thread.turns.unshift({ ...page.thread.turns[0]!, id: 'prior', status: 'completed', items: [observed] })
    expect(normalizeThreadMessagesV2(page).map(row => row.toolCall?.status)).toEqual(['completed', 'inProgress', 'completed'])
    expect(normalizeThreadItemV2(observed)[0]?.toolCall?.status).toBe('completed')
    page.thread.turns[1]!.status = 'interrupted'
    expect(normalizeThreadMessagesV2(page).some(row => row.toolCall?.status === 'inProgress')).toBe(false)
  })

  it('uses web display fallbacks only when the action lacks a target', () => {
    const url = 'https://example.org/docs'
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'webSearch', id: 'plain', query: 'plain search', action: null },
      { type: 'webSearch', id: 'multiple', query: '', action: { type: 'search', query: null, queries: ['first', 'second'] } },
      { type: 'webSearch', id: 'fallback', query: 'fallback', action: { type: 'search', query: ' ', queries: null } },
      { type: 'webSearch', id: 'open', query: url, action: { type: 'openPage', url: null } },
      { type: 'webSearch', id: 'find', query: 'pattern', action: { type: 'findInPage', url, pattern: null } },
      { type: 'webSearch', id: 'no-pattern', query: url, action: { type: 'findInPage', url, pattern: null } },
    ]))

    expect(messages.map(message => message.toolCall)).toMatchObject([
      { action: 'search', query: 'plain search' },
      { action: 'search', query: 'first', queries: ['first', 'second'] },
      { action: 'search', query: 'fallback' },
      { action: 'openPage', url },
      { action: 'findInPage', url, pattern: 'pattern' },
      { action: 'findInPage', url, detail: url },
    ])
    expect(messages[5]?.toolCall?.pattern).toBeUndefined()
  })

  it('preserves unrecognized thread items and their full raw payload', () => {
    const unknownItem = {
      type: 'terminalInteraction',
      id: 'terminal-interaction-1',
      processId: 'pty-1',
      stdin: 'y\n',
      futureMetadata: { source: 'app-server', sequence: 3 },
    } as unknown as ThreadReadResponse['thread']['turns'][number]['items'][number]

    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([unknownItem]))

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      id: 'terminal-interaction-1',
      role: 'system',
      text: '',
      messageType: 'terminalInteraction',
      isUnhandled: true,
      turnId: 'turn-1',
      turnIndex: 0,
    })
    expect(JSON.parse(messages[0]?.rawPayload ?? 'null')).toEqual(unknownItem)
  })

  it('continues to omit recognized items that have no displayable content', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([
      { type: 'reasoning', id: 'reason-empty', summary: [], content: [] },
    ]))

    expect(messages).toEqual([])
  })

  it('renders valid automation heartbeats as instruction cards', () => {
    const messages = normalizeThreadMessagesV2(threadReadResponseWithContent([{
      type: 'userMessage',
      id: 'automation-message',
      content: [{ type: 'text', text: '<codex_automation>\n<automation_id>daily-check</automation_id>\n<current_time_iso>2026-12-17T00:00:00.000Z</current_time_iso>\n<instructions>&lt;check&gt; open changes &amp; report&lt;/check&gt;</instructions>\n</codex_automation>', text_elements: [] }],
    }]))

    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      messageType: 'userMessage',
      text: '<check> open changes & report</check>',
      automation: { automationId: 'daily-check', instructions: '<check> open changes & report</check>' },
    })
  })
})

describe('user attachment templates', () => {
  it.each([
    'Sample\n# Files mentioned by the user:\n## demo.png: /fixture/codes-uploads/f-1/demo.png',
    '# Files mentioned by the user:\n## demo.png: /fixture/codes-uploads/f-1/demo.png',
    '# Files mentioned by the user:\n## demo.png: /fixture/codes-uploads/f-1/demo.png\nNot a file\n## My request for Codex:\nExplain.',
    '~~~markdown\n# Files mentioned by the user:\n## demo.png: /fixture/codes-uploads/f-1/demo.png\n## My request for Codex:\nExplain.\n~~~',
    'Notes\n## My request for Codex:\nPlease keep this heading.',
    '# Files mentioned by the user:\n\nA heading in my notes\n## My request for Codex:\nDo it.',
    '# Files mentioned by the user:\n\n## Design: notes',
    '# Files mentioned by the user:\n## Design: notes\n## My request for Codex:\nExplain these headings.',
    'Example of a template:\n# Files mentioned by the user:\n## diagram.png: /tmp/diagram.png\n## My request for Codex:\nExplain.',
  ])('keeps ordinary Markdown outside a complete attachment template', (preview) => {
    const item = { type: 'userMessage' as const, id: 'example', content: [{ type: 'text' as const, text: preview, text_elements: [] }] }
    const payload = threadReadResponseWithContent([item])
    payload.thread.preview = preview
    expect(normalizeThreadSummaryV2(payload)).toMatchObject({ title: preview, preview })
    for (const [message] of [normalizeThreadItemV2(item), normalizeThreadMessagesV2(payload)]) {
      expect(message.images).toEqual([])
      expect(message.fileAttachments).toBeUndefined()
      expect(message.text).toBe(preview)
    }
  })
})

describe('normalizeThreadSummaryV2', () => {
  it('preserves the thread JSONL path separately from the working directory', () => {
    const summary = normalizeThreadSummaryV2({
      thread: {
        id: 'thread-path',
        preview: 'Path test',
        modelProvider: 'openai',
        createdAt: 1,
        updatedAt: 2,
        path: '/Users/test/.codex/sessions/thread-path.jsonl',
        cwd: '/Users/test/project',
        cliVersion: 'test',
        source: 'appServer',
        gitInfo: null,
        turns: [],
      },
    })

    expect(summary).toMatchObject({
      path: '/Users/test/.codex/sessions/thread-path.jsonl',
      cwd: '/Users/test/project',
    })
  })

  it('normalizes a missing thread JSONL path to an empty string', () => {
    const summary = normalizeThreadSummaryV2({
      thread: {
        id: 'thread-without-path',
        preview: 'No path',
        modelProvider: 'openai',
        createdAt: 1,
        updatedAt: 2,
        path: null,
        cwd: '/Users/test/project',
        cliVersion: 'test',
        source: 'appServer',
        gitInfo: null,
        turns: [],
      },
    })

    expect(summary.path).toBe('')
  })

  it('uses the sub-agent source label when a child thread has no preview title', () => {
    const summary = normalizeThreadSummaryV2({
      thread: {
        id: 'agent-thread',
        preview: '',
        modelProvider: 'openai',
        createdAt: 1,
        updatedAt: 2,
        path: null,
        cwd: '/tmp/project',
        cliVersion: 'test',
        source: {
          subAgent: {
            parentThreadId: 'parent-thread',
            depth: 1,
            agentPath: '/root/reviewer',
            agentNickname: 'Reviewer',
            agentRole: null,
          },
        } as unknown as ThreadReadResponse['thread']['source'],
        gitInfo: null,
        turns: [],
      },
    })

    expect(summary).toMatchObject({ title: 'Reviewer', parentThreadId: 'parent-thread' })
  })

  it('extracts the parent thread id from the app-server thread_spawn source shape', () => {
    const summary = normalizeThreadSummaryV2({
      thread: {
        id: 'nested-agent-thread',
        preview: '',
        modelProvider: 'openai',
        createdAt: 1,
        updatedAt: 2,
        path: null,
        cwd: '/tmp/project',
        cliVersion: 'test',
        source: {
          subAgent: {
            thread_spawn: {
              parent_thread_id: 'nested-parent-thread',
              depth: 1,
              agent_path: '/root/reviewer',
              agent_nickname: 'Reviewer',
            },
          },
        } as unknown as ThreadReadResponse['thread']['source'],
        gitInfo: null,
        turns: [],
      },
    })

    expect(summary.parentThreadId).toBe('nested-parent-thread')
    expect(summary.title).toBe('Reviewer')
  })
})

describe('thread runtime status', () => {
  it('shows a confirmed external completion only on list rows without conflicting activity', () => {
    const base = { ...threadReadResponseWithContent([]).thread, status: { type: 'notLoaded' }, turns: [] }
    const completed = { ...base, turnStatus: 'completed' }
    const rows = [
      completed,
      { ...base, turnStatus: 'failed' },
      { ...base, turnStatus: 'interrupted' },
      base,
      { ...base, preview: '' },
      { ...completed, activeTurnId: 'newer' },
      { ...completed, active_turn_id: 'newer' },
      { ...completed, inProgress: true },
      { ...completed, status: { type: 'active', activeFlags: ['waitingOnApproval'] } },
      { ...completed, status: { type: 'active', activeFlags: ['waitingOnUserInput'] } },
      { ...completed, status: { type: 'systemError' } },
    ].map((row, index) => ({ ...row, id: String(index), updatedAt: 100 - index }))
    const payload = { data: rows, nextCursor: null }
    for (const threads of [normalizeThreadSummariesV2(payload), normalizeThreadGroupsV2(payload)[0]!.threads]) {
      expect(threads.map(({ runtimeStatus, inProgress }) => [runtimeStatus, inProgress])).toEqual([
        ['ready', false], ['error', false], ['interrupted', false], ['notLoaded', false], ['notLoaded', false],
        ['notLoaded', false], ['notLoaded', false], ['working', true], ['awaiting-approval', true],
        ['awaiting-response', true], ['error', false],
      ])
    }
    expect(normalizeThreadSummaryV2({ thread: completed }).runtimeStatus).toBe('notLoaded')
  })

  it('distinguishes loaded, failed, waiting and unloaded rows even when thread/list omits turns', () => {
    const base = { ...threadReadResponseWithContent([]).thread, turns: [] }
    const rows = [
      { type: 'notLoaded' },
      { type: 'idle' },
      { type: 'systemError' },
      { type: 'active', activeFlags: [] },
      { type: 'active', activeFlags: ['waitingOnApproval'] },
      { type: 'active', activeFlags: ['waitingOnApproval', 'waitingOnUserInput'] },
    ].map((status, index) => ({ ...base, id: String(index), status }))
    const groups = normalizeThreadGroupsV2({ data: [...rows, { ...rows[1]!, id: 'empty', preview: '' }], nextCursor: null })
    expect(groups[0]!.threads.map(({ runtimeStatus, inProgress }) => [runtimeStatus, inProgress])).toEqual([
      ['notLoaded', false], ['ready', false], ['error', false], ['working', true],
      ['awaiting-approval', true], ['awaiting-response', true], ['idle', false],
    ])
  })

  it('prioritizes current server activity and errors over stale history without lighting up unloaded history', () => {
    const payload = threadReadResponseWithContent([], { status: 'inProgress' })
    Object.assign(payload.thread, { status: { type: 'systemError' } })
    expect(normalizeThreadSummaryV2(payload)).toMatchObject({ runtimeStatus: 'error', inProgress: false })
    expect(readActiveTurnIdFromResponse(payload)).toBe('')
    Object.assign(payload.thread.turns[0]!, { status: 'failed' })
    Object.assign(payload.thread, { status: { type: 'idle' } })
    expect(normalizeThreadSummaryV2(payload).runtimeStatus).toBe('error')
    Object.assign(payload.thread, { status: { type: 'active', activeFlags: [] } })
    expect(normalizeThreadSummaryV2(payload).runtimeStatus).toBe('working')
    Object.assign(payload.thread.turns[0]!, { status: 'completed' })
    Object.assign(payload.thread, { status: { type: 'notLoaded' } })
    expect(normalizeThreadSummaryV2(payload).runtimeStatus).toBe('notLoaded')
  })

  it.each([
    { type: 'active', activeFlags: ['waitingOnApproval'] },
    { type: 'running' },
    { type: 'inProgress' },
    'active',
    'running',
    'inProgress',
  ])('recognizes an externally running thread from runtime status %j without an active persisted turn', (status) => {
    const payload = threadReadResponseWithContent([])
    Object.assign(payload.thread, { status })

    expect(readThreadInProgressFromResponse(payload)).toBe(true)
    expect(normalizeThreadSummaryV2(payload).inProgress).toBe(true)
    expect(normalizeThreadGroupsV2({ data: [payload.thread], nextCursor: null })[0]?.threads[0]?.inProgress).toBe(true)
    // The last stored turn is complete; its id must never become the active id.
    expect(readActiveTurnIdFromResponse(payload)).toBe('')

    payload.thread.turns = []
    expect(readThreadInProgressFromResponse(payload)).toBe(true)
  })

  it('uses an explicit active turn id only while the thread is running', () => {
    const payload = threadReadResponseWithContent([])
    Object.assign(payload.thread, { status: { type: 'active', activeFlags: [] }, activeTurnId: '  active-external-turn  ' })
    expect(readActiveTurnIdFromResponse(payload)).toBe('active-external-turn')

    Object.assign(payload.thread, { status: { type: 'idle' } })
    expect(readThreadInProgressFromResponse(payload)).toBe(false)
    expect(readActiveTurnIdFromResponse(payload)).toBe('')
  })

  it('retains turn status support for app-server versions without runtime thread status', () => {
    const payload = threadReadResponseWithContent([], { id: 'active-turn', status: 'inProgress' })
    expect(readThreadInProgressFromResponse(payload)).toBe(true)
    expect(normalizeThreadSummaryV2(payload).inProgress).toBe(true)
    expect(readActiveTurnIdFromResponse(payload)).toBe('active-turn')

    Object.assign(payload.thread.turns[0]!, { status: 'completed' })
    expect(readThreadInProgressFromResponse(payload)).toBe(false)
    expect(readActiveTurnIdFromResponse(payload)).toBe('')
  })

  it('supports explicit progress and snake case active ids without guessing from completed history', () => {
    const payload = threadReadResponseWithContent([])
    Object.assign(payload.thread, { inProgress: true, active_turn_id: 'external-turn' })
    expect(readThreadInProgressFromResponse(payload)).toBe(true)
    expect(readActiveTurnIdFromResponse(payload)).toBe('external-turn')

    Object.assign(payload.thread, { inProgress: false })
    expect(readThreadInProgressFromResponse(payload)).toBe(false)
    expect(readActiveTurnIdFromResponse(payload)).toBe('')
  })
})

describe('thread sections in list and read summaries', () => {
  it('normalizes the current optional section identity and safely leaves old payloads unassigned', () => {
    const assigned = threadReadResponseWithContent([])
    Object.assign(assigned.thread, { section: { id: 'section-a', name: 'Review', appearance: null } })
    const unassigned = threadReadResponseWithContent([])
    Object.assign(unassigned.thread, { section: null })
    const oldPayload = threadReadResponseWithContent([])

    expect(normalizeThreadSummaryV2(assigned).sectionId).toBe('section-a')
    expect(normalizeThreadSummaryV2(unassigned).sectionId).toBeNull()
    expect(normalizeThreadSummaryV2(oldPayload)).not.toHaveProperty('sectionId')
  })
})
