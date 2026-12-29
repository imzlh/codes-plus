import type { ThreadSectionState } from '../../api/threadSectionState'
import { groupThreadIdsBySection, sectionIdForThread } from '../../api/threadSectionState'
import type { ThreadSection } from '../../api/threadSections'
import type { UiThread } from '../../types/codex'

export type LoadedThreadSectionGroup = {
  section: ThreadSection
  threads: UiThread[]
}

/** Group only loaded top-level threads; unknown server section IDs stay unassigned. */
export function loadedThreadSectionGroups(
  state: ThreadSectionState,
  threads: readonly UiThread[],
  excludedThreadIds?: ReadonlySet<string>,
): LoadedThreadSectionGroup[] {
  const byId = new Map<string, UiThread>()
  for (const thread of threads) {
    if (!thread.parentThreadId && !byId.has(thread.id)) byId.set(thread.id, thread)
  }
  return groupThreadIdsBySection(state, [...byId.keys()]).flatMap(group => {
    if (!group.section) return []
    return [{
      section: group.section,
      threads: group.threadIds
        .filter(id => !excludedThreadIds?.has(id))
        .map(id => byId.get(id))
        .filter((thread): thread is UiThread => !!thread),
    }]
  })
}

export function isLoadedThreadInKnownSection(state: ThreadSectionState, threadId: string): boolean {
  return sectionIdForThread(state, threadId) !== null
}
