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

type ThreadByIdGroupCache = {
  threads: UiThread[]
  map: Map<string, UiThread>
}

class ThreadByIdLookup {
  constructor(private readonly map: Map<string, UiThread>) {}
  has(id: string): boolean { return this.map.has(id) }
  get(id: string): UiThread | undefined { return this.map.get(id) }
}

/** Cache the flat thread lookup by source group identity.
 *
 * Normal sidebar updates replace only the changed group's thread array. Reuse
 * every other group map and update the global last-wins lookup incrementally.
 * If a caller mutates a snapshot in place, rebuild it so ID changes, inserts,
 * removals, and duplicate-ID fallback remain observable. */
export function createThreadByIdProjection() {
  let previousGroups: UiProjectGroup[] | undefined
  let groupCaches: ThreadByIdGroupCache[] = []
  let occurrences = new Map<string, Map<number, UiThread>>()
  let index = new Map<string, UiThread>()
  let result: ThreadByIdLookup | undefined

  const mapThreads = (threads: UiThread[]): Map<string, UiThread> => {
    const map = new Map<string, UiThread>()
    for (const thread of threads) map.set(thread.id, thread)
    return map
  }

  const rebuild = (groups: UiProjectGroup[]): ThreadByIdLookup => {
    const nextCaches = groups.map(({ threads }) => ({ threads, map: mapThreads(threads) }))
    const nextOccurrences = new Map<string, Map<number, UiThread>>()
    const nextResult = new Map<string, UiThread>()
    for (const [groupIndex, cache] of nextCaches.entries()) {
      for (const [id, thread] of cache.map) {
        let owners = nextOccurrences.get(id)
        if (!owners) {
          owners = new Map<number, UiThread>()
          nextOccurrences.set(id, owners)
        }
        owners.set(groupIndex, thread)
        nextResult.set(id, thread)
      }
    }
    previousGroups = groups
    groupCaches = nextCaches
    occurrences = nextOccurrences
    index = nextResult
    result = new ThreadByIdLookup(index)
    return result
  }

  const updateResult = (id: string): void => {
    const owners = occurrences.get(id)
    if (!owners || owners.size === 0) {
      index.delete(id)
      occurrences.delete(id)
      return
    }
    let lastGroupIndex = -1
    let lastThread: UiThread | undefined
    for (const [groupIndex, thread] of owners) {
      if (groupIndex > lastGroupIndex) {
        lastGroupIndex = groupIndex
        lastThread = thread
      }
    }
    if (lastThread) index.set(id, lastThread)
  }

  return (groups: UiProjectGroup[]): ThreadByIdLookup => {
    // Same-array calls can observe reactive in-place edits. The source arrays
    // are immutable in the normal path, so this fallback is limited to that
    // compatibility case.
    if (!previousGroups || groups === previousGroups || groups.length !== previousGroups.length) {
      return rebuild(groups)
    }

    const changedIndexes: number[] = []
    const changedIds = new Set<string>()
    for (let index = 0; index < groups.length; index += 1) {
      const previous = previousGroups[index]
      const current = groups[index]
      const cache = groupCaches[index]
      if (previous === current) continue
      if (current.threads === cache.threads) return rebuild(groups)
      changedIndexes.push(index)
    }

    if (changedIndexes.length === 0) {
      previousGroups = groups
      return result!
    }

    for (const index of changedIndexes) {
      const oldCache = groupCaches[index]
      for (const id of oldCache.map.keys()) {
        occurrences.get(id)?.delete(index)
        changedIds.add(id)
      }
      const nextCache: ThreadByIdGroupCache = {
        threads: groups[index].threads,
        map: mapThreads(groups[index].threads),
      }
      groupCaches[index] = nextCache
      for (const [id, thread] of nextCache.map) {
        let owners = occurrences.get(id)
        if (!owners) {
          owners = new Map<number, UiThread>()
          occurrences.set(id, owners)
        }
        owners.set(index, thread)
        changedIds.add(id)
      }
    }
    previousGroups = groups
    for (const id of changedIds) updateResult(id)
    result = new ThreadByIdLookup(index)
    return result
  }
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
