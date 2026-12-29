import { describe, expect, it } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { UiThread } from '../../types/codex'
import ThreadStatusIcon from './ThreadStatusIcon.vue'

function render(options: Partial<UiThread>): Promise<string> {
  const thread = {
    id: 'thread-1',
    title: 'Thread',
    projectName: 'project',
    path: '',
    cwd: '/project',
    hasWorktree: false,
    createdAtIso: '',
    updatedAtIso: '',
    preview: 'Prompt',
    unread: false,
    inProgress: false,
    ...options,
  } satisfies UiThread
  return renderToString(h(ThreadStatusIcon, { thread }))
}

describe('ThreadStatusIcon', () => {
  it.each([
    ['terminal runtime error', { runtimeStatus: 'error' as const }],
    ['terminal error with an outdated progress flag', { runtimeStatus: 'error' as const, inProgress: true }],
    // A separately recorded thread-level system error remains visible when a
    // later stale runtime snapshot no longer reports it.
    ['preserved system error', { systemError: true, runtimeStatus: 'ready' as const }],
  ])('renders a distinct accessible red error marker for %s', async (_name, thread) => {
    const html = await render(thread)
    expect(html).toContain('data-state="error"')
    expect(html).toContain('data-tooltip="Error"')
    expect(html).toContain('aria-label="Error"')
    expect(html).toContain('role="img"')
    expect(html).toContain('viewbox="0 0 16 16"')
    expect(html).not.toMatch(/>Error</u)
  })

  it.each(['ready', 'idle'] as const)('retains a visible Ready check for a settled %s thread without text or a working spinner', async runtimeStatus => {
    const html = await render({ runtimeStatus })
    expect(html).toContain('data-state="ready"')
    expect(html).toContain('data-tooltip="Ready"')
    expect(html).toContain('aria-label="Ready"')
    expect(html).toContain('class="thread-status-indicator"')
    expect(html).not.toContain('thread-spinner')
    expect(html).not.toMatch(/>Ready</u)
  })

  it('keeps a manually interrupted conversation distinct from both Ready and Error', async () => {
    const html = await render({ runtimeStatus: 'interrupted', unread: true })
    expect(html).toContain('data-state="interrupted"')
    expect(html).toContain('data-tooltip="Stopped · Unread"')
    expect(html).toContain('aria-label="Stopped · Unread"')
    expect(html).toContain('viewbox="0 0 20 20"')
    expect(html).not.toContain('data-state="ready"')
    expect(html).not.toContain('data-state="error"')
  })

  it.each([
    ['live status', { runtimeStatus: 'working' as const, inProgress: true }],
    ['progress flag only', { inProgress: true }],
  ])('shows active execution instead of a stale system error from the previous turn (%s)', async (_name, active) => {
    const html = await render({ systemError: true, ...active })
    expect(html).toContain('data-state="working"')
    expect(html).toContain('class="thread-spinner"')
    expect(html).toContain('data-tooltip="Working"')
    expect(html).toContain('aria-label="Working"')
    expect(html).not.toContain('data-state="error"')
    expect(html).not.toMatch(/>Working</u)
  })

  it('keeps the actionable approval marker ahead of an overlapping thread error', async () => {
    const html = await render({ runtimeStatus: 'error', pendingRequestState: 'approval' })
    expect(html).toContain('data-state="awaiting-approval"')
    expect(html).toContain('data-tooltip="Awaiting approval"')
    expect(html).not.toContain('data-state="error"')
    expect(html).not.toMatch(/>Awaiting approval</u)
  })
})
