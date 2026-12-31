import type { ThreadSectionState } from '../../api/threadSectionState'
import { sectionIdForThread } from '../../api/threadSectionState'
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
  if (!state.sections.length) return []
  const groups = state.sections.map<LoadedThreadSectionGroup>(section => ({ section, threads: [] }))
  const bySection = new Map(groups.map(group => [group.section.id, group]))
  const seen = new Set<string>()
  for (const thread of threads) {
    if (thread.parentThreadId) continue
    const group = bySection.get(state.sectionIdByThreadId[thread.id])
    if (!group || excludedThreadIds?.has(thread.id) || seen.has(thread.id)) continue
    group.threads.push(thread)
    seen.add(thread.id)
  }
  return groups
}

export function isLoadedThreadInKnownSection(state: ThreadSectionState, threadId: string): boolean {
  return sectionIdForThread(state, threadId) !== null
}
