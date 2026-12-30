import { describe, expect, it } from 'vitest'
import type { UiThread } from '../../types/codex'
import { activitySections, needsAttention } from './sidebarActivity'

const now = new Date(2025, 0, 2, 12)
const defaults = { now, showPriority: true, showPinned: false }

function thread(id: string, localTime: string, state: Partial<UiThread> = {}): UiThread {
  const timestamp = new Date(localTime).toISOString()
  return {
    id, title: id, projectName: '', path: '', cwd: '', preview: '', hasWorktree: false,
    createdAtIso: timestamp, updatedAtIso: timestamp, unread: false, inProgress: false, ...state,
  }
}

function sections(threads: UiThread[], pinned: UiThread[] = [], options: Partial<typeof defaults> = {}) {
  return activitySections(threads, pinned, { ...defaults, ...options })
    .map(({ label, threads }) => [label, threads.map(thread => thread.id)])
}

describe('activitySections', () => {
  it('groups by local midnight and Monday boundaries across the new year', () => {
    expect(sections([
      thread('prior', '2024-12-22T23:59:59.999'),
      thread('monday', '2024-12-30T00:00'),
      thread('midnight', '2025-01-02T00:00'),
      thread('sunday', '2024-12-29T23:59:59.999'),
      thread('new year', '2025-01-01T00:00'),
      thread('last monday', '2024-12-23T00:00'),
    ], [], { showPriority: false })).toEqual([
      ['Today', ['midnight']], ['Yesterday', ['new year']], ['This week', ['monday']],
      ['Last week', ['sunday', 'last monday']], ['Earlier', ['prior']],
    ])
  })

  it('keeps Sunday under Yesterday on Monday', () => {
    expect(sections([
      thread('saturday', '2025-01-04T23:59'), thread('sunday', '2025-01-05T00:00'),
    ], [], { now: new Date(2025, 0, 6), showPriority: false })).toEqual([
      ['Yesterday', ['sunday']], ['Last week', ['saturday']],
    ])
  })

  it('orders pending and failed chats before unread and working chats, newest first per rank', () => {
    expect(sections([
      thread('active', '2025-01-02T11:00', { inProgress: true }),
      thread('pending', '2025-01-01T06:00', { pendingRequestState: 'approval' }),
      thread('unread', '2025-01-02T09:00', { unread: true, inProgress: true }),
      thread('failed', '2025-01-01T07:00', { runtimeStatus: 'error' }),
      thread('working', '2025-01-02T10:00', { runtimeStatus: 'working' }),
      thread('input', '2025-01-01T08:00', { runtimeStatus: 'awaiting-response' }),
    ])).toEqual([['Priority', ['input', 'failed', 'pending', 'unread', 'active', 'working']]])
  })

  it('keeps preserved terminal failures in Priority and marks them as needing attention', () => {
    const failed = thread('preserved-error', '2025-01-02T08:00', { systemError: true, runtimeStatus: 'ready' })
    const failedWithStaleProgress = thread('terminal-error', '2025-01-02T07:00', { systemError: true, runtimeStatus: 'error', inProgress: true })
    const clean = thread('settled', '2025-01-02T11:00', { runtimeStatus: 'ready' })
    expect(sections([clean, failedWithStaleProgress, failed])).toEqual([
      ['Priority', ['preserved-error', 'terminal-error']], ['Today', ['settled']],
    ])
    expect(needsAttention(failed)).toBe(true)
    expect(needsAttention(failedWithStaleProgress)).toBe(true)
    expect(needsAttention(clean)).toBe(false)
  })

  it('does not rank stale system errors as failures after work resumes, while keeping unread priority', () => {
    const live = thread('live', '2025-01-02T11:00', { systemError: true, runtimeStatus: 'working' })
    const active = thread('active', '2025-01-02T10:00', { systemError: true, inProgress: true })
    const unread = thread('unread', '2025-01-02T09:00', { systemError: true, runtimeStatus: 'working', unread: true })
    const failed = thread('failed', '2025-01-02T07:00', { systemError: true, runtimeStatus: 'idle' })
    const pending = thread('pending', '2025-01-02T08:00', { systemError: true, runtimeStatus: 'working', pendingRequestState: 'approval' })
    expect(sections([live, active, unread, failed, pending])).toEqual([
      ['Priority', ['pending', 'failed', 'unread', 'live', 'active']],
    ])
    expect(needsAttention(live)).toBe(false)
    expect(needsAttention(active)).toBe(false)
    expect(needsAttention(unread)).toBe(true)
    expect(needsAttention(pending)).toBe(true)
  })

  it('prefers recency and falls back to update, creation, then Earlier', () => {
    expect(sections([
      thread('recency', '2025-01-02T08:00', { recencyAtIso: '2025-01-01T08:00' }),
      thread('updated', '2025-01-02T07:00', { recencyAtIso: 'invalid' }),
      thread('created', '2024-12-30T12:00', { updatedAtIso: '' }),
      thread('unknown', '2025-01-02T10:00', { updatedAtIso: '', createdAtIso: '' }),
    ], [], { showPriority: false })).toEqual([
      ['Today', ['updated']], ['Yesterday', ['recency']], ['This week', ['created']], ['Earlier', ['unknown']],
    ])
  })

  it('preserves pin order when shown and redistributes hidden sections without duplicates', () => {
    const chats = [thread('regular', '2025-01-02T09:00')]
    const pins = [thread('first', '2025-01-01T10:00'), thread('second', '2025-01-02T10:00', { unread: true })]
    expect(sections(chats, pins, { showPinned: true })).toEqual([
      ['Priority', []], ['Pinned', ['first', 'second']], ['Today', ['regular']],
    ])
    expect(sections(chats, pins)).toEqual([
      ['Priority', ['second']], ['Today', ['regular']], ['Yesterday', ['first']],
    ])
    expect(sections(chats, pins, { showPriority: false })).toEqual([
      ['Today', ['second', 'regular']], ['Yesterday', ['first']],
    ])
  })

  it('keeps an empty Priority or falls back to Today when hidden', () => {
    expect(sections([])).toEqual([['Priority', []]])
    expect(sections([], [], { showPriority: false, showPinned: true })).toEqual([['Today', []]])
  })
})
