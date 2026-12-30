import type { UiThread } from '../../types/codex'
import { sortThreads, threadTimestamp } from '../../utils/threadOrder'

type ActivityDay = 'Today' | 'Yesterday' | 'This week' | 'Last week' | 'Earlier'
type ActivitySection = { label: 'Priority' | 'Pinned' | ActivityDay; threads: UiThread[] }
type ActivityOptions = { showPriority: boolean; showPinned: boolean; now: Date }

export function needsAttention(thread: UiThread): boolean {
  return priorityRank(thread) < 2
}

function priorityRank(thread: UiThread): number {
  // Match the status icon: a preserved error needs attention unless a new
  // working turn has already superseded it. An explicit terminal status wins
  // over an outdated inProgress flag.
  const working = thread.runtimeStatus === 'working' || (!thread.runtimeStatus && thread.inProgress)
  if (thread.pendingRequestState || thread.runtimeStatus === 'awaiting-approval'
    || thread.runtimeStatus === 'awaiting-response' || thread.runtimeStatus === 'error'
    || (thread.systemError && !working)) return 0
  if (thread.unread) return 1
  if (thread.inProgress || thread.runtimeStatus === 'working') return 2
  return 3
}

export function activitySections(
  conversations: UiThread[],
  pinned: UiThread[],
  { showPriority, showPinned, now }: ActivityOptions,
): ActivitySection[] {
  const midnight = (offset: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).getTime()
  const mondayOffset = -((now.getDay() + 6) % 7)
  const dates: [ActivityDay, number][] = [
    ['Today', midnight(0)],
    ['Yesterday', midnight(-1)],
    ['This week', midnight(mondayOffset)],
    ['Last week', midnight(mondayOffset - 7)],
  ]
  const sections = new Map<ActivitySection['label'], UiThread[]>()
  const priority: UiThread[] = []
  if (showPriority) sections.set('Priority', priority)
  if (showPinned && pinned.length) sections.set('Pinned', pinned)
  const threads = showPinned ? conversations.slice() : [...conversations, ...pinned]
  for (const thread of sortThreads(threads, 'updated')) {
    if (showPriority && priorityRank(thread) < 3) {
      priority.push(thread)
      continue
    }
    const timestamp = threadTimestamp(thread)
    const label = dates.find(([, start]) => timestamp >= start)?.[0] ?? 'Earlier'
    if (!sections.has(label)) sections.set(label, [])
    sections.get(label)?.push(thread)
  }
  priority.sort((left, right) => priorityRank(left) - priorityRank(right))
  if (!sections.size) sections.set('Today', [])
  return Array.from(sections, ([label, threads]) => ({ label, threads }))
}
