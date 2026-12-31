import type { UiProjectGroup, UiThread } from '../types/codex'
import { isProjectlessChatPath, normalizePathForComparison, normalizePathForUi } from '../pathUtils.js'
import { isWorktreePath, normalizeAbsolutePath } from './pathHelpers'

export type ThreadSortMode = 'created' | 'updated'

// Metadata writes change updatedAt without necessarily changing the position
// of a conversation. The app-server keeps a separate clock for that purpose.
export function threadTimestamp(thread: UiThread, mode: ThreadSortMode = 'updated'): number {
  const value = mode === 'created' ? thread.createdAtIso : thread.recencyAtIso ?? thread.updatedAtIso
  const timestamp = Date.parse(value)
  if (Number.isFinite(timestamp)) return timestamp
  return Date.parse(thread.updatedAtIso) || Date.parse(thread.createdAtIso) || 0
}

export function sortThreads(threads: UiThread[], mode: ThreadSortMode, previous?: UiThread[]): UiThread[] {
  // A server timestamp has only second precision. Keep already displayed peers
  // in place even if two projects are re-ordered or a page arrives out of order.
  const position = new Map(previous?.map((thread, index) => [thread.id, index]))
  return threads.sort((first, second) => {
    const delta = threadTimestamp(second, mode) - threadTimestamp(first, mode)
    if (delta) return delta
    const left = position.get(first.id)
    const right = position.get(second.id)
    if (left !== undefined || right !== undefined) {
      return (left ?? position.size) - (right ?? position.size)
    }
    // CLI timestamps have second precision; different server/page order for
    // otherwise tied rows must not reshuffle them after a browser refresh.
    return first.id < second.id ? -1 : first.id > second.id ? 1 : 0
  })
}

export type ProjectRootPaths = Record<string, string | null>

/** Compare folders from the leaf up. Only roots with a shared suffix need
 * another pass, and a custom label takes its root out of disambiguation. */
export function projectTitles(roots: readonly string[], labels: Record<string, string>): Map<string, string> {
  const titles = new Map<string, string>()
  type Folder = { root: string; parts: string[] }
  const unnamed: Folder[] = []
  for (const root of roots) {
    if (titles.has(root)) continue
    const label = labels[root]?.trim()
    // Preserve the raw path if even its full suffix is ambiguous.
    titles.set(root, label || root)
    if (!label) unnamed.push({ root, parts: root.split(/[\\/]+/u).filter(Boolean) })
  }

  const pending = [{ folders: unnamed, depth: 1 }]
  while (pending.length) {
    const { folders, depth } = pending.pop()!
    const bySegment = new Map<string, Folder[]>()
    for (const folder of folders) {
      const segment = folder.parts.at(-depth)
      if (segment === undefined) continue
      const peers = bySegment.get(segment)
      if (peers) peers.push(folder)
      else bySegment.set(segment, [folder])
    }
    for (const peers of bySegment.values()) {
      if (peers.length > 1) pending.push({ folders: peers, depth: depth + 1 })
      else titles.set(peers[0].root, peers[0].parts.slice(-depth).join('/'))
    }
  }
  return titles
}

export function projectTitle(root: string, roots: readonly string[], labels: Record<string, string>): string {
  // A selected folder may not be one of the configured roots.
  return labels[root]?.trim() || projectTitles([...roots, root], labels).get(root)!
}

export function projectKey(path: string, realPaths: ProjectRootPaths): string {
  return directoryKey(realPaths[path] ?? path)
}

function directoryKey(path: string): string {
  return normalizePathForComparison(path).replace(/\/+$/u, '') || '/'
}

function closestDirectory(path: string, directories: ReadonlyMap<string, unknown>): string | undefined {
  for (let end = path.length; end > 0; end = path.lastIndexOf('/', end - 1)) {
    const key = path.slice(0, end)
    if (directories.has(key)) return key
  }
  return path.startsWith('/') && directories.has('/') ? '/' : undefined
}

function isLocalDirectory(path: string): boolean {
  return /^(?:\/(?!\/)|[a-z]:[\\/])/iu.test(normalizePathForUi(path))
}

function resolveAlias(path: string, aliases: ReadonlyMap<string, string | null>): string | null {
  if (!aliases.size) return path
  const alias = closestDirectory(path, aliases)
  if (!alias) return path
  const real = aliases.get(alias)
  if (!real) return null
  return (real === '/' ? '' : real) + path.slice(alias.length) || '/'
}

export function visibleProjectRoots(roots: string[], realPaths: ProjectRootPaths): string[] {
  const seen = new Set<string>()
  return roots.filter((root) => {
    if (realPaths[root] === null) return false
    const key = projectKey(root, realPaths)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Historical cwd groups also power routing, search, and file actions. Only
 * configured workspace roots are projects in the sidebar. */
export function sidebarProjects(
  groups: UiProjectGroup[],
  roots: string[],
  realPaths: ProjectRootPaths = {},
  mode: ThreadSortMode = 'updated',
  previous?: UiProjectGroup[],
): UiProjectGroup[] {
  return sidebarProjectGroups(groups, roots, realPaths, mode, previous).projects
}

export function sidebarProjectGroups(
  groups: UiProjectGroup[],
  roots: string[],
  realPaths: ProjectRootPaths = {},
  mode: ThreadSortMode = 'updated',
  previous?: UiProjectGroup[],
): { projects: UiProjectGroup[]; actionGroups: UiProjectGroup[] } {
  const projects = new Map<string, UiProjectGroup>()
  for (const root of visibleProjectRoots(roots, realPaths)) {
    projects.set(projectKey(root, realPaths), { projectName: root, threads: [] })
  }
  const aliases = new Map<string, string | null>()
  for (const [alias, real] of Object.entries(realPaths)) {
    if (alias !== real && isLocalDirectory(alias)) aliases.set(directoryKey(alias), real && directoryKey(real))
  }
  const descendants = new Set<UiThread>()
  for (const group of groups) {
    const cwd = group.projectName
    const key = projectKey(cwd, realPaths)
    const exact = projects.get(key)
    if (exact) {
      exact.threads.push(...group.threads)
      continue
    }
    if (!isLocalDirectory(cwd) || isProjectlessChatPath(cwd)) continue
    const target = resolveAlias(key.includes('/.') ? directoryKey(normalizeAbsolutePath(key)) : key, aliases)
    if (!target) continue
    const root = closestDirectory(target, projects)
    if (!root) continue
    const project = projects.get(root)!
    if (!isLocalDirectory(project.projectName)) continue
    const registeredWorktree = isWorktreePath(root)
    if (!registeredWorktree && isWorktreePath(target)) continue
    for (const thread of group.threads) {
      if (thread.hasWorktree && !registeredWorktree) continue
      project.threads.push(thread)
      descendants.add(thread)
    }
  }
  const previousByName = new Map(previous?.map((group) => [group.projectName, group.threads]))
  for (const project of projects.values()) {
    sortThreads(project.threads, mode, previousByName.get(project.projectName))
  }
  const visible = [...projects.values()]
  const actionGroups = descendants.size ? visible.map((group) => ({
    projectName: group.projectName,
    threads: group.threads.filter((thread) => !descendants.has(thread)),
  })) : visible
  return { projects: visible, actionGroups }
}
