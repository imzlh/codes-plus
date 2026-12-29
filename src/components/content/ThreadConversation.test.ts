import { afterEach, describe, expect, it } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { turnErrorMessage } from '../../api/threadErrors'
import { setUiLanguage } from '../../composables/useUiLanguage'
import type { UiLiveOverlay, UiMessage, UiServerRequest } from '../../types/codex'
import ThreadConversation from './ThreadConversation.vue'

const turnId = 'turn-1'
const active = { turnId, activityLabel: 'Thinking', errorText: '' }
const error = { turnId, willRetry: true, message: 'Reconnecting 1/5', additionalDetails: 'Network unavailable' }
const reconnecting = { ...active, errorText: error.message, error }
const answer: UiMessage = { id: 'answer', turnId, role: 'assistant', text: 'Tests passed.', phase: 'final_answer' }
const messages: UiMessage[] = [
  { id: 'note', turnId, role: 'assistant', messageType: 'agentMessage', text: 'Checking changes.', phase: 'commentary' },
  ...['cat README.md', 'bun test'].map((command, index): UiMessage => ({
    id: 'check-' + index, turnId, role: 'system', text: command, messageType: 'commandExecution',
    commandExecution: { command, cwd: '/app', status: 'completed', aggregatedOutput: 'OK', exitCode: 0 },
  })),
  {
    id: 'diff', turnId, role: 'system', text: '', messageType: 'turnDiff',
    fileChanges: [
      { path: 'README.md', operation: 'update', diff: '-old\n+new', addedLineCount: 1, removedLineCount: 1 },
      { path: 'docs/tests/threads-git.md', operation: 'update', diff: '-old\n+a\n+b\n+c\n+d', addedLineCount: 4, removedLineCount: 1 },
    ],
  },
]

afterEach(() => setUiLanguage('auto'))

function render(liveOverlay: UiLiveOverlay | null, items = messages, pendingRequests: UiServerRequest[] = []) {
  return renderToString(h(ThreadConversation, {
    activeThreadId: 'thread-1', cwd: '/app', isLoading: false, pendingRequests,
    turnRunning: !!liveOverlay, liveOverlay, messages: items,
  }))
}

describe('ThreadConversation user attachments', () => {
  it('shows mixed uploads before the prompt without a browse link or temporary path', async () => {
    const html = await render(null, [{
      id: 'prompt', turnId, role: 'user', messageType: 'userMessage', text: 'Compare these files',
      images: [{ index: 1, sourceKey: 'deferred-header' }, '/work/photo.png'],
      fileAttachments: [
        { label: 'notes/README.md', path: '/tmp/codes-uploads/f-secret/README.md' },
        { label: '设计', path: '/work/设计.pdf' },
      ],
    }])
    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(4)
    expect(html).toMatch(/attachment-image.*data-tooltip="README.md".*data-tooltip="设计.pdf".*Compare these files/s)
    expect(html).not.toMatch(/codes-uploads|deferred-header|notes\/README|codex-local-browse|target="_blank"/)
  })

  it('keeps an optimistic placeholder inert beside an openable file with no empty bubble', async () => {
    const html = await render(null, [{
      id: 'pending', role: 'user', text: '', images: [{ index: 1, fileId: 'pending-remote-image' }],
      fileAttachments: [{ label: '.gitignore', path: '/work/.gitignore' }],
    }])
    expect(html).toMatch(/<button[^>]*attachment-image[^>]*disabled/)
    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(1)
    expect(html).toContain('data-tooltip=".gitignore"')
    expect(html).not.toMatch(/pending-remote-image|class="message-card"/)
  })
})

describe('ThreadConversation turn changes', () => {
  it('shows and localizes the official stopped duration row', async () => {
    const stopped: UiMessage = {
      id: 'turn-summary:turn-1', turnId, role: 'system', messageType: 'worked', text: 'You stopped after 12s',
    }
    expect(await render(null, [messages[0], stopped])).toContain('You stopped after 12s')
    setUiLanguage('zh-CN')
    expect(await render(null, [messages[0], stopped])).toContain('你已停止，耗时 12秒')
  })

  it('shows a single Goal retry countdown, restoring the terminal action on cancellation', async () => {
    const failure = { turnId, message: 'Selected model is at capacity.', willRetry: false, codexErrorInfo: 'serverOverloaded' }
    const items = [
      turnErrorMessage({ turnId: 'previous', message: 'Earlier failure', willRetry: false }),
      { id: 'prompt', turnId, role: 'user' as const, text: 'Continue' },
      turnErrorMessage(failure),
    ]
    const base = {
      activeThreadId: 'thread-1', cwd: '/app', isLoading: false, pendingRequests: [],
      liveOverlay: null, messages: items, retryTurnId: turnId,
    }
    const html = await renderToString(h(ThreadConversation, { ...base, goalRetry: {
      status: 'scheduled', attempt: 2, maxAttempts: 3, retryAtMs: Date.now() + 12_000,
      failedTurnId: turnId, failure,
    } }))
    expect(html).toContain('Earlier failure')
    expect(html).toContain('Continue')
    expect(html).toContain('Retrying goal in 12s · 2/3')
    expect(html).toMatch(/data-goal-auto-retry-status.*aria-expanded="false".*data-error-action="cancel-retry"/s)
    expect(html).not.toContain('data-error-action="retry"')
    expect(html).not.toContain(failure.message)
    const canceled = await renderToString(h(ThreadConversation, base))
    expect(canceled).not.toContain('data-goal-auto-retry-status')
    expect(canceled).toContain(failure.message)
    expect(canceled).toContain('data-error-action="retry"')
  })

  it.each([
    ['while working', active],
    ['while reconnecting', reconnecting],
  ] as const)('keeps the compact summary outside the transcript %s', async (_, overlay) => {
    const html = await render(overlay)
    expect(html).toMatch(/activity-group-toggle[^>]*aria-expanded="false"/)
    expect(html.match(/data-message-type="stream-error"/g) ?? []).toHaveLength(overlay === reconnecting ? 1 : 0)
    if (overlay.error) expect(html).toMatch(/turn-error-details-toggle[^>]*aria-expanded="false"/)
    expect(html).not.toContain(error.additionalDetails)
    expect(html).not.toContain('data-message-type="turnDiff"')
    expect(html.match(/file-change-summary-row is-live/g)).toHaveLength(1)
    expect(html).toMatch(/<\/ul>.*data-in-progress-fixed-content.*file-change-summary-row is-live/s)
    expect(html).toContain('+5 · -2')
  })

  it('keeps a running tool card directly reachable with one live highlighted disclosure', async () => {
    const tool: UiMessage = {
      id: 'lookup', turnId, role: 'system', text: 'Lookup', messageType: 'mcpToolCall',
      toolCall: { kind: 'mcp', name: 'Lookup', status: 'inProgress', detail: '{"query":"needle"}' },
    }
    const html = await render({ ...active, activityLabel: 'Running MCP tool' }, [tool])

    expect(html).not.toContain('activity-group-toggle')
    expect(html.match(/tool-call-toggle[^>]*aria-expanded="false"/g)).toHaveLength(1)
    expect(html).toContain('Calling Lookup')
    expect(html).toContain('thinking-shimmer')
  })

  it('anchors a retry after a partial answer without finalizing its changes', async () => {
    const html = await render(reconnecting, [...messages, { ...answer, messageType: 'agentMessage.live' }])
    expect(html).toMatch(/message-card-final-answer.*data-message-type="stream-error".*data-will-retry="true"/s)
    expect(html).not.toContain('data-message-type="turnDiff"')
    expect(html.match(/file-change-summary-row is-live/g)).toHaveLength(1)
  })

  it('shows only the current transient failure and removes all recovered attempt rows', async () => {
    const failure = { turnId, willRetry: true, message: 'HTTP 503 provider temporarily unavailable' }
    const attempts = ['attempt-1', 'attempt-2'].map((id): UiMessage => ({
      id, turnId, role: 'system', text: failure.message, messageType: 'turnError', turnError: failure,
    }))
    const live = await render({ ...active, error: failure, errorText: failure.message }, attempts)
    expect(live).not.toContain('retry-attempt-error')
    expect(live.match(/data-will-retry="true"/g)).toHaveLength(1)
    const recovered = await render(active, attempts)
    expect(recovered).not.toContain('retry-attempt-error')
    expect(recovered).not.toContain(failure.message)
    const settled = await render(null, [...attempts, answer])
    expect(settled).toContain('message:answer')
    expect(settled).not.toMatch(/retry-attempt-error|worked-separator|stream-error/)
    const onlyAttempts = await render(null, attempts)
    expect(onlyAttempts).toContain('No messages in this thread yet.')
    const terminal = { ...attempts[1], id: 'turn-error:attempt:promoted', turnError: { ...failure, willRetry: false } }
    const failed = await render(null, [attempts[0], terminal])
    expect(failed.match(/data-will-retry="false"/g)).toHaveLength(1)
    expect(failed).toContain(failure.message)
  })

  it('hides the summary without moving it into the transcript while approval is pending', async () => {
    const html = await render(reconnecting, messages, [{
      id: 42, method: 'item/commandExecution/requestApproval', threadId: 'thread-1', turnId,
      itemId: 'check-2', receivedAtIso: '2026-12-27T12:00:00Z', params: { command: 'bun test' },
    }])
    expect(html).toContain('data-will-retry="true"')
    expect(html).not.toContain('file-change-summary-row')
    expect(html).not.toContain('data-message-type="turnDiff"')
  })

  it('keeps interrupted edits reviewable without offering undo', async () => {
    const html = await render(null)
    expect(html).toMatch(/activity-group-toggle.*data-message-type="turnDiff".*file-change-summary-row--completed[^>]*aria-haspopup="dialog"/s)
    expect(html).toContain('+5 · -2')
    expect(html).not.toContain('file-change-undo')
  })

  it('places one compact review action and undo after the completed answer', async () => {
    const html = await render(null, [...messages, answer])
    expect(html).not.toContain('data-in-progress-fixed-content')
    expect(html).not.toContain('stream-error')
    expect(html.match(/data-message-type="turnDiff"/g)).toHaveLength(1)
    expect(html).toMatch(/message-card-final-answer.*<\/li>.*data-message-type="turnDiff".*file-change-summary-row--completed[^>]*aria-haspopup="dialog"/s)
    expect(html).toContain('aria-label="View changes · Edited 2 files · +5 · -2"')
    expect(html).not.toMatch(/file-change-summary-list|threads-git\.md/)
    expect(html).toContain('class="file-change-undo"')
    expect(html).not.toMatch(/file-change-undo[^>]*disabled/)
  })

  it('names a moved file and blocks undo while the next turn runs', async () => {
    const diff: UiMessage = {
      id: 'move', turnId, role: 'system', text: '', messageType: 'turnDiff',
      fileChanges: [{ path: 'old.md', movedToPath: 'docs/new.md', operation: 'update', diff: '+new', addedLineCount: 1, removedLineCount: 0 }],
    }
    const html = await render({ ...active, turnId: 'next' }, [diff, answer])
    expect(html).toContain('aria-label="View changes · Edited new.md · +1 · -0"')
    expect(html).toContain('data-tooltip="docs/new.md"')
    expect(html).toMatch(/file-change-undo[^>]*disabled[^>]*data-tooltip="Wait for the current turn to finish before undoing it\."/)
  })
})
