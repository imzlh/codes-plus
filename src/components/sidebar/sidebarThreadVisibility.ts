import { computed, type ComputedRef } from 'vue'
import type { UiProjectGroup, UiThread } from '../../types/codex'
import { retainThreadRows } from './sidebarThreadProjection'

/** Immutable snapshots keep unrelated projects out of repeated row filters.
 * Per-group computeds still track reactive in-place edits and shared filters.
 * Discarded source groups are weak keys, rather than retained search history. */
export function createSidebarThreadVisibilityProjection(isVisible: (thread: UiThread) => boolean) {
  const filtered = new WeakMap<UiProjectGroup, ComputedRef<UiThread[]>>()
  return (group: UiProjectGroup): UiThread[] => {
    let rows = filtered.get(group)
    if (!rows) {
      rows = computed<UiThread[]>((previous) => retainThreadRows(previous, group.threads.filter(isVisible)))
      filtered.set(group, rows)
    }
    return rows.value
  }
}
