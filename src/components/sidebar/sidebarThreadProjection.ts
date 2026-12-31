import type { UiProjectGroup, UiThread } from '../../types/codex'
import { createSidebarProjectMembership, sortThreads, threadTimestamp, type ProjectRootPaths, type ThreadSortMode } from '../../utils/threadOrder'

/** Reuse only the current projection; no past history/query results are kept. */
export function retainThreadRows(previous: UiThread[] | undefined, next: UiThread[]): UiThread[] {
  return previous?.length === next.length && next.every((thread, index) => thread === previous[index]) ? previous : next
}

export function retainThreadGroups(previous: UiProjectGroup[] | undefined, next: UiProjectGroup[]): UiProjectGroup[] {
  const byName = new Map(previous?.map(group => [group.projectName, group]))
  const groups = next.map(group => {
    const old = byName.get(group.projectName)
    const threads = retainThreadRows(old?.threads, group.threads)
    return old && old.threads === threads ? old : threads === group.threads ? group : { ...group, threads }
  })
  return previous?.length === groups.length && groups.every((group, index) => group === previous[index]) ? previous : groups
}

type OrderSnapshot = { rows: UiThread[]; times: Map<string, number>; mode: ThreadSortMode }

function threadTimes(groups: UiProjectGroup[], mode: ThreadSortMode): Map<string, number> {
  const times = new Map<string, number>()
  for (const group of groups) for (const thread of group.threads) times.set(thread.id, threadTimestamp(thread, mode))
  return times
}

/** Status, title and read receipts replace rows without changing the order.
 * Inspect scalar clocks so reactive in-place clock/ID edits remain visible. */
export function createThreadOrderProjection() {
  let snapshot: OrderSnapshot | undefined
  return (groups: UiProjectGroup[], mode: ThreadSortMode): UiThread[] => {
    const rows = groups.flatMap(group => group.threads)
    const current = new Map(rows.map(thread => [thread.id, thread]))
    const times = threadTimes(groups, mode)
    const sameOrderKeys = snapshot !== undefined && snapshot.mode === mode && current.size === rows.length
      && snapshot.rows.length === rows.length && times.size === snapshot.times.size
      && [...times].every(([id, time]) => snapshot!.times.get(id) === time)
    const next = sameOrderKeys
      ? snapshot!.rows.map(thread => current.get(thread.id)!)
      : sortThreads(rows, mode, snapshot?.rows)
    const ordered = retainThreadRows(snapshot?.rows, next)
    snapshot = { rows: ordered, times, mode }
    return ordered
  }
}

type ProjectProjection = ReturnType<ReturnType<typeof createSidebarProjectMembership>>

/** Normalize cwd/root membership only when it changes; sort only projects
 * containing a changed clock. One scalar pass remains for in-place edits. */
export function createSidebarProjectProjection() {
  const memberships = createSidebarProjectMembership()
  let previous: ProjectProjection | undefined
  let previousMode: ThreadSortMode | undefined
  let previousTimes = new Map<string, number>()
  return (groups: UiProjectGroup[], roots: string[], paths: ProjectRootPaths, mode: ThreadSortMode): ProjectProjection => {
    const membership = memberships(groups, roots, paths)
    const times = threadTimes(groups, mode)
    const uniqueIds = times.size === groups.reduce((sum, group) => sum + group.threads.length, 0)
    const oldByName = new Map(previous?.projects.map(group => [group.projectName, group]))
    const projected = membership.projects.map(group => {
      const old = oldByName.get(group.projectName)
      const current = new Map(group.threads.map(thread => [thread.id, thread]))
      const keepOrder = old !== undefined && uniqueIds && previousMode === mode && old.threads.length === group.threads.length
        && current.size === group.threads.length && old.threads.every(thread => current.has(thread.id)
          && previousTimes.get(thread.id) === times.get(thread.id))
      const rows = keepOrder ? old!.threads.map(thread => current.get(thread.id)!) : sortThreads(group.threads, mode, old?.threads)
      return { projectName: group.projectName, threads: rows }
    })
    const projects = retainThreadGroups(previous?.projects, projected)
    const actionGroups = retainThreadGroups(previous?.actionGroups, membership.actionGroups === membership.projects ? projects : membership.actionGroups.map((group, index) => {
      const included = new Set(group.threads)
      return { projectName: group.projectName, threads: projects[index].threads.filter(thread => included.has(thread)) }
    }))
    const result = previous?.projects === projects && previous.actionGroups === actionGroups ? previous : { projects, actionGroups }
    previous = result
    previousTimes = times
    previousMode = mode
    return result
  }
}

/** Weak keys release previews with discarded source arrays. A current prefix
 * check also handles an in-place insertion/reorder of a reactive list. */
export function createThreadPreviewProjection(limit = 10) {
  const previews = new WeakMap<UiThread[], UiThread[]>()
  const empty: UiThread[] = []
  return (rows: UiThread[], options: { collapsed: boolean; expanded: boolean; searching: boolean }): UiThread[] => {
    if (options.collapsed) return empty
    if (options.searching || options.expanded || rows.length <= limit) return rows
    const old = previews.get(rows)
    if (old?.length === limit && old.every((thread, index) => thread === rows[index])) return old
    const preview = rows.slice(0, limit)
    previews.set(rows, preview)
    return preview
  }
}
