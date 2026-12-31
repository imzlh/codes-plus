import { computed, reactive } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UiProjectGroup, UiThread } from '../../types/codex'
import * as threadOrder from '../../utils/threadOrder'
import {
  createThreadByIdProjection,
  createSidebarProjectProjection,
  createThreadOrderProjection,
  createThreadPreviewProjection,
  retainThreadGroups,
  retainThreadRows,
} from './sidebarThreadProjection'

function row(id: string, cwd = '/work/app', at = 0): UiThread {
  const iso = new Date(Date.UTC(2026, 11, 31, 12) + at * 1000).toISOString()
  return {
    id, title: id, projectName: cwd, cwd, path: '', hasWorktree: false,
    createdAtIso: iso, updatedAtIso: iso, recencyAtIso: iso, preview: '',
    unread: false, inProgress: false, runtimeStatus: 'ready',
  }
}

function group(projectName: string, threads: UiThread[]): UiProjectGroup {
  return { projectName, threads }
}

function ids(groups: UiProjectGroup[]) {
  return groups.map(group => [group.projectName, group.threads.map(thread => thread.id)])
}

afterEach(() => vi.restoreAllMocks())

describe('sidebar thread order projection', () => {
  it('replaces status/read/title rows without comparator sorting and retains unchanged order arrays', () => {
    const project = createThreadOrderProjection()
    const a = row('a', '/a', 5)
    const b = row('b', '/b', 2)
    const groups = [group('/a', [a]), group('/b', [b])]
    const initial = project(groups, 'updated')
    const sort = vi.spyOn(threadOrder, 'sortThreads')
    const changed = { ...b, title: 'renamed', unread: true, readState: { firstUnread: null, revision: 'r2' }, runtimeStatus: 'working' as const }
    const updated = project([groups[0], group('/b', [changed])], 'updated')
    expect(sort).not.toHaveBeenCalled()
    expect(updated).toEqual([a, changed])
    expect(updated[0]).toBe(initial[0])
    expect(project([groups[0], group('/b', [changed])], 'updated')).toBe(updated)
    expect(sort).not.toHaveBeenCalled()
  })

  it('sorts real clock/membership/mode changes and preserves same-second visible ties', () => {
    const project = createThreadOrderProjection()
    const a = row('a', '/a', 3)
    const b = row('b', '/b', 1)
    const first = project([group('/a', [a]), group('/b', [b])], 'updated')
    const tied = { ...b, recencyAtIso: a.recencyAtIso }
    expect(project([group('/b', [tied]), group('/a', [a])], 'updated').map(thread => thread.id)).toEqual(['a', 'b'])
    const newer = { ...tied, recencyAtIso: row('x', '', 6).recencyAtIso }
    expect(project([group('/a', [a]), group('/b', [newer])], 'updated').map(thread => thread.id)).toEqual(['b', 'a'])
    expect(project([group('/a', [a]), group('/b', [newer])], 'created').map(thread => thread.id)).toEqual(['a', 'b'])
    const c = row('c', '/a', 3)
    expect(project([group('/a', [c, a])], 'created').map(thread => thread.id)).toEqual(['a', 'c'])
    expect(first.map(thread => thread.id)).toEqual(['a', 'b'])
  })

  it('keeps distinct duplicate-ID rows instead of merging them through the metadata fast path', () => {
    const project = createThreadOrderProjection()
    const newer = row('same-id', '/a', 3)
    const older = row('same-id', '/b', 1)
    project([group('/a', [newer]), group('/b', [older])], 'updated')
    const changed = { ...older, title: 'different row' }
    const next = project([group('/b', [changed]), group('/a', [newer])], 'updated')
    expect(next).toEqual([newer, changed])
    expect(next[0]).not.toBe(next[1])
  })

  it('keeps reactive in-place clock, fallback clock and ID changes subscribed after a reuse', () => {
    const state = reactive({ groups: [group('/a', [row('a', '/a', 2), row('b', '/a', 1)])], mode: 'updated' as threadOrder.ThreadSortMode })
    const project = createThreadOrderProjection()
    const ordered = computed(() => project(state.groups, state.mode))
    expect(ordered.value.map(thread => thread.id)).toEqual(['a', 'b'])
    state.groups = state.groups.slice()
    const retained = ordered.value
    state.groups[0].threads[1].recencyAtIso = row('x', '', 6).recencyAtIso
    expect(ordered.value.map(thread => thread.id)).toEqual(['b', 'a'])
    expect(ordered.value).not.toBe(retained)
    state.groups[0].threads[1].id = 'renamed-b'
    expect(ordered.value.map(thread => thread.id)).toEqual(['renamed-b', 'a'])
    delete state.groups[0].threads[1].recencyAtIso
    state.groups[0].threads[1].updatedAtIso = row('x', '', 0).updatedAtIso
    expect(ordered.value.map(thread => thread.id)).toEqual(['a', 'renamed-b'])
    state.mode = 'created'
    expect(ordered.value.map(thread => thread.id)).toEqual(['a', 'renamed-b'])
  })
})

describe('sidebar thread ID projection', () => {
  it('reuses unchanged group maps for a single replacement across 1500 rows', () => {
    const project = createThreadByIdProjection()
    const groups = Array.from({ length: 100 }, (_, projectIndex) => {
      const projectName = '/work/repo-' + projectIndex
      return group(projectName, Array.from({ length: 15 }, (_, threadIndex) => row(
        projectIndex + '-' + threadIndex, projectName, threadIndex,
      )))
    })
    const first = project(groups)
    const unchanged = first.get('12-7')
    const changed = { ...groups[57].threads[4], title: 'Renamed', runtimeStatus: 'working' as const }
    const nextGroups = groups.map((current, index) => index === 57
      ? { ...current, threads: current.threads.map((thread, threadIndex) => threadIndex === 4 ? changed : thread) }
      : current)
    const next = project(nextGroups)

    expect(next).not.toBe(first)
    expect(next.get(changed.id)).toBe(changed)
    expect(next.get('12-7')).toBe(unchanged)
    expect(project(nextGroups.slice())).toBe(next)
  })

  it('keeps last duplicate IDs and rebuilds after in-place edits', () => {
    const project = createThreadByIdProjection()
    const firstRow = row('duplicate', '/a', 2)
    const lastRow = row('duplicate', '/b', 1)
    const groups = [group('/a', [firstRow]), group('/b', [lastRow])]
    const first = project(groups)
    expect(first.get('duplicate')).toBe(lastRow)

    groups[1].threads[0].id = 'renamed'
    const next = project(groups)
    expect(next.has('duplicate')).toBe(true)
    expect(next.get('duplicate')).toBe(firstRow)
    expect(next.get('renamed')).toBe(lastRow)
  })

  it('rebuilds when duplicate groups change order or rows are replaced in place', () => {
    const project = createThreadByIdProjection()
    const firstRow = row('duplicate', '/a', 2)
    const lastRow = row('duplicate', '/b', 1)
    const firstGroup = group('/a', [firstRow])
    const lastGroup = group('/b', [lastRow])
    expect(project([firstGroup, lastGroup]).get('duplicate')).toBe(lastRow)
    expect(project([lastGroup, firstGroup]).get('duplicate')).toBe(firstRow)

    const mutableGroups = [group('/mutable', [row('mutable')])]
    expect(project(mutableGroups).get('mutable')?.title).toBe('mutable')
    mutableGroups[0].threads[0] = { ...mutableGroups[0].threads[0], title: 'Replaced in place' }
    expect(project(mutableGroups).get('mutable')?.title).toBe('Replaced in place')
  })
})

describe('sidebar project projection', () => {
  it('keeps unrelated project/action arrays and skips comparator sorting for metadata changes', () => {
    const project = createSidebarProjectProjection()
    const a = row('a', '/work/app', 5)
    const child = row('child', '/work/app/docs', 3)
    const b = row('b', '/work/other', 2)
    const roots = ['/work/app', '/work/other', '/empty']
    const groups = [group(a.cwd, [a]), group(child.cwd, [child]), group(b.cwd, [b])]
    const first = project(groups, roots, {}, 'updated')
    const sort = vi.spyOn(threadOrder, 'sortThreads')
    const changed = { ...child, title: 'Changed', unread: true, runtimeStatus: 'error' as const }
    const next = project([groups[0], group(child.cwd, [changed]), groups[2]], roots, {}, 'updated')
    expect(sort).not.toHaveBeenCalled()
    expect(next.projects[0].threads).toEqual([a, changed])
    expect(next.projects[1]).toBe(first.projects[1])
    expect(next.projects[2]).toBe(first.projects[2])
    expect(next.actionGroups).toBe(first.actionGroups)
    expect(next.actionGroups[0].threads).toEqual([a])
    const exact = { ...a, readState: { firstUnread: null, revision: 'r2' } }
    const last = project([group(a.cwd, [exact]), group(child.cwd, [changed]), groups[2]], roots, {}, 'updated')
    expect(last.actionGroups[0].threads).toEqual([exact])
    expect(last.actionGroups[1]).toBe(next.actionGroups[1])
    expect(sort).not.toHaveBeenCalled()
  })

  it('sorts only a project whose membership, effective clock or mode changes', () => {
    const project = createSidebarProjectProjection()
    const a = row('a', '/a', 5)
    const b = row('b', '/a', 2)
    const other = group('/other', [row('other', '/other')])
    const roots = ['/a', '/other']
    const first = project([group('/a', [a, b]), other], roots, {}, 'updated')
    const sort = vi.spyOn(threadOrder, 'sortThreads')
    const newer = { ...b, recencyAtIso: row('x', '', 9).recencyAtIso }
    const next = project([group('/a', [a, newer]), other], roots, {}, 'updated')
    expect(sort).toHaveBeenCalledTimes(1)
    expect(next.projects[0].threads.map(thread => thread.id)).toEqual(['b', 'a'])
    expect(next.projects[1]).toBe(first.projects[1])
    sort.mockClear()
    const c = row('c', '/a', 9)
    const inserted = project([group('/a', [c, a, newer]), other], roots, {}, 'updated')
    expect(sort).toHaveBeenCalledTimes(1)
    expect(inserted.projects[0].threads.map(thread => thread.id)).toEqual(['b', 'c', 'a'])
    sort.mockClear()
    project([group('/a', [c, a, newer]), other], roots, {}, 'created')
    expect(sort).toHaveBeenCalledTimes(2)
  })

  it('matches authoritative routing after in-place root/alias/group/worktree/member changes', () => {
    const registered = '/user/.codex/worktrees/registered/app'
    const state = reactive({
      roots: ['/link', '/other', registered],
      paths: { '/link': '/work/app', '/alias': '/work/app' } as threadOrder.ProjectRootPaths,
      groups: [
        group('/alias', [row('exact', '/alias', 4)]),
        group('/alias/docs', [row('child', '/alias/docs', 3)]),
        group('/other', [row('other', '/other', 2)]),
        group(registered, [{ ...row('registered', registered, 1), hasWorktree: true }]),
      ],
      mode: 'updated' as threadOrder.ThreadSortMode,
    })
    const project = createSidebarProjectProjection()
    const result = computed(() => project(state.groups, state.roots, state.paths, state.mode))
    const check = () => {
      const current = result.value
      const expected = threadOrder.sidebarProjectGroups(state.groups, state.roots, state.paths, state.mode, current.projects)
      expect(ids(current.projects)).toEqual(ids(expected.projects))
      expect(ids(current.actionGroups)).toEqual(ids(expected.actionGroups))
      return current
    }
    const first = check()
    state.groups = state.groups.slice()
    expect(check()).toBe(first)
    state.groups[1].threads[0].hasWorktree = true
    expect(check().projects[0].threads.map(thread => thread.id)).toEqual(['exact'])
    state.groups[1].threads[0].hasWorktree = false
    check()
    state.paths['/alias'] = '/other'
    expect(check().projects[1].threads.map(thread => thread.id)).toEqual(['exact', 'child', 'other'])
    state.roots[1] = '/other/docs'
    check()
    state.groups[1].projectName = '/other/docs'
    state.groups[1].threads[0].cwd = '/other/docs'
    expect(check().actionGroups[1].threads.map(thread => thread.id)).toEqual(['child'])
    state.groups[1].threads.push(row('new', '/other/docs', 8))
    check()
    state.groups[1].threads[0].id = 'child-renamed'
    check()
    state.groups.splice(0, 1)
    check()
    state.roots.reverse()
    check()
    delete state.paths['/alias']
    check()
  })

  it('reconciles filtered lists while reactive title/parent/pin/section inputs change', () => {
    const state = reactive({
      groups: [group('/a', [row('a', '/a')]), group('/b', [row('b', '/b')])],
      query: '', pinned: new Set<string>(), sectioned: new Set<string>(),
    })
    const project = createSidebarProjectProjection()
    const projected = computed(() => project(state.groups, ['/a', '/b'], {}, 'updated').projects)
    const visible = computed<UiProjectGroup[]>((previous) => retainThreadGroups(previous, projected.value.map(group => ({
      projectName: group.projectName,
      threads: group.threads.filter(thread => !state.pinned.has(thread.id) && !state.sectioned.has(thread.id)
        && (state.query ? thread.title.includes(state.query) || thread.preview.includes(state.query) : !thread.parentThreadId)),
    })).filter(group => group.threads.length || !state.query)))
    const initial = visible.value
    state.groups[0].threads[0] = { ...state.groups[0].threads[0], runtimeStatus: 'working' }
    expect(visible.value[1]).toBe(initial[1])
    expect(visible.value[0].threads[0].runtimeStatus).toBe('working')
    state.query = 'match'
    expect(visible.value).toEqual([])
    state.groups[0].threads[0].title = 'match title'
    expect(ids(visible.value)).toEqual([['/a', ['a']]])
    state.groups[0].threads[0].title = 'changed'
    expect(visible.value).toEqual([])
    state.groups[1].threads[0].preview = 'match preview'
    expect(ids(visible.value)).toEqual([['/b', ['b']]])
    state.query = ''
    state.groups[0].threads[0].parentThreadId = 'parent'
    expect(visible.value[0].threads).toEqual([])
    state.groups[0].threads[0].parentThreadId = null
    state.pinned.add('a')
    expect(visible.value[0].threads).toEqual([])
    state.pinned.delete('a')
    state.sectioned.add('a')
    expect(visible.value[0].threads).toEqual([])
    state.sectioned.clear()
    expect(visible.value[0].threads.map(thread => thread.id)).toEqual(['a'])
  })
})

describe('sidebar preview projection', () => {
  it('retains previews across selection/menu renders and updates reactive prefix edits', () => {
    const project = createThreadPreviewProjection()
    const state = reactive({ rows: Array.from({ length: 15 }, (_, index) => row('row-' + index)), selected: '', menu: false })
    const options = { collapsed: false, expanded: false, searching: false }
    const preview = computed(() => {
      void state.selected
      void state.menu
      return project(state.rows, options)
    })
    const first = preview.value
    state.selected = 'row-5'
    state.menu = true
    expect(preview.value).toBe(first)
    state.rows[13] = row('outside')
    expect(project(state.rows, options)).toBe(first)
    state.rows[0] = row('replaced')
    expect(preview.value).not.toBe(first)
    expect(preview.value[0].id).toBe('replaced')
    expect(project(state.rows, { ...options, expanded: true })).toBe(state.rows)
    expect(project(state.rows, { ...options, searching: true })).toBe(state.rows)
    const empty = project(state.rows, { ...options, collapsed: true })
    expect(project([row('short')], { ...options, collapsed: true })).toBe(empty)
    const short = [row('short')]
    expect(project(short, options)).toBe(short)
    state.rows.reverse()
    expect(preview.value.map(thread => thread.id)).toEqual(state.rows.slice(0, 10).map(thread => thread.id))
    expect(retainThreadRows(first, first.slice())).toBe(first)
  })
})
