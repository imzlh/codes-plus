import type { UiThread } from '../../types/codex'
import { sortThreads, threadTimestamp } from '../../utils/threadOrder'

type ActivityDay = 'Today' | 'Yesterday' | 'This week' | 'Last week' | 'Earlier'
type ActivitySection = { label: 'Priority' | 'Pinned' | ActivityDay; threads: UiThread[] }
type ActivityOptions = {
  showPriority: boolean
  showPinned: boolean
  now: Date
  /** Updated-recency order of conversations, including pins when hidden. */
  orderedThreads?: readonly UiThread[]
}

export function needsAttention(thread: UiThread): boolean {
  return priorityRank(thread) < 2
}

function priorityRank(thread: UiThread): 0 | 1 | 2 | 3 {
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
  { showPriority, showPinned, now, orderedThreads }: ActivityOptions,
  previous?: ActivitySection[],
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
  const priorityByRank: [UiThread[], UiThread[], UiThread[]] = [[], [], []]
  if (showPriority) sections.set('Priority', priority)
  if (showPinned && pinned.length) sections.set('Pinned', pinned)
  const threads = orderedThreads ?? sortThreads(showPinned ? conversations.slice() : [...conversations, ...pinned], 'updated')
  for (const thread of threads) {
    const rank = showPriority ? priorityRank(thread) : 3
    if (rank !== 3) {
      priorityByRank[rank].push(thread)
      continue
    }
    const timestamp = threadTimestamp(thread)
    const label = dates.find(([, start]) => timestamp >= start)?.[0] ?? 'Earlier'
    if (!sections.has(label)) sections.set(label, [])
    sections.get(label)?.push(thread)
  }
  for (const rank of priorityByRank) for (const thread of rank) priority.push(thread)
  if (!sections.size) sections.set('Today', [])
  const previousByLabel = new Map(previous?.map(section => [section.label, section]))
  const next = Array.from(sections, ([label, threads]) => {
    const old = previousByLabel.get(label)
    return old && old.threads.length === threads.length && threads.every((thread, index) => thread === old.threads[index])
      ? old : { label, threads }
  })
  return previous?.length === next.length && next.every((section, index) => section === previous[index]) ? previous : next
}
