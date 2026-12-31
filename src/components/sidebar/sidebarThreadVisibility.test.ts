import { computed, reactive, shallowRef } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { UiProjectGroup, UiThread } from '../../types/codex'
import { retainThreadGroups } from './sidebarThreadProjection'
import { createSidebarThreadVisibilityProjection } from './sidebarThreadVisibility'

function row(id: string, projectName = '/work/app'): UiThread {
  return {
    id, title: id, projectName, cwd: projectName, path: '', hasWorktree: false,
    createdAtIso: '2026-12-31T12:00:00.000Z', updatedAtIso: '2026-12-31T12:00:00.000Z',
    preview: '', unread: false, inProgress: false, runtimeStatus: 'ready',
  }
}

function group(projectName: string, threads: UiThread[]): UiProjectGroup {
  return { projectName, threads }
}

function ids(groups: UiProjectGroup[]) {
  return groups.map(group => [group.projectName, group.threads.map(thread => thread.id)])
}

describe('sidebar project visibility projection', () => {
  it('refilters only the changed project among 1500 rows while retaining unrelated project arrays', () => {
    const groups = shallowRef(Array.from({ length: 100 }, (_, project) => {
      const name = '/work/repo-' + project
      return group(name, Array.from({ length: 15 }, (_, index) => row(project + '-' + index, name)))
    }))
    const matches = vi.fn((thread: UiThread) => !thread.parentThreadId)
    const project = createSidebarThreadVisibilityProjection(matches)
    const visible = computed<UiProjectGroup[]>((previous) => retainThreadGroups(previous, groups.value.map(group => ({
      projectName: group.projectName, threads: project(group),
    }))))
    const first = visible.value
    expect(matches).toHaveBeenCalledTimes(1500)
    matches.mockClear()
    const changed = { ...groups.value[57].threads[4], title: 'Renamed', unread: true, runtimeStatus: 'working' as const }
    groups.value = groups.value.map((group, index) => index === 57
      ? { ...group, threads: group.threads.map((thread, index) => index === 4 ? changed : thread) }
      : group)
    const next = visible.value
    expect(matches).toHaveBeenCalledTimes(15)
    expect(next[57].threads[4]).toBe(changed)
    expect(next[57].threads).not.toBe(first[57].threads)
    for (let index = 0; index < 100; index++) {
      if (index === 57) continue
      expect(next[index]).toBe(first[index])
      expect(next[index].threads).toBe(first[index].threads)
    }
    matches.mockClear()
    groups.value = groups.value.slice()
    expect(visible.value).toBe(next)
    expect(matches).not.toHaveBeenCalled()
  })

  it('tracks in-place title, preview, parent, ID and thread-array changes after cached reads', () => {
    const state = reactive({
      groups: [group('/a', [row('a', '/a')]), group('/b', [row('b', '/b')])],
      query: '', pinned: new Set<string>(), sectioned: new Set<string>(), remoteMatches: new Set<string>(),
    })
    const project = createSidebarThreadVisibilityProjection(thread => !state.pinned.has(thread.id)
      && (state.query ? state.remoteMatches.has(thread.id) || thread.title.includes(state.query) || thread.preview.includes(state.query) : !thread.parentThreadId)
      && !state.sectioned.has(thread.id))
    const visible = computed<UiProjectGroup[]>((previous) => retainThreadGroups(previous, state.groups.map(group => ({
      projectName: group.projectName, threads: project(group),
    }))))
    const first = visible.value
    state.groups = state.groups.slice()
    expect(visible.value).toBe(first)
    state.groups[0].threads[0].parentThreadId = 'parent'
    expect(ids(visible.value)).toEqual([['/a', []], ['/b', ['b']]])
    expect(visible.value[1]).toBe(first[1])
    state.query = 'match'
    expect(ids(visible.value)).toEqual([['/a', []], ['/b', []]])
    state.groups[0].threads[0].title = 'match title'
    expect(ids(visible.value)).toEqual([['/a', ['a']], ['/b', []]])
    state.groups[0].threads[0].title = 'changed'
    state.groups[1].threads[0].preview = 'match preview'
    expect(ids(visible.value)).toEqual([['/a', []], ['/b', ['b']]])
    state.remoteMatches.add('a')
    expect(ids(visible.value)).toEqual([['/a', ['a']], ['/b', ['b']]])
    state.groups[0].threads[0].id = 'renamed-a'
    expect(ids(visible.value)).toEqual([['/a', []], ['/b', ['b']]])
    state.remoteMatches.add('renamed-a')
    expect(ids(visible.value)).toEqual([['/a', ['renamed-a']], ['/b', ['b']]])
    state.query = ''
    state.groups[0].threads[0].parentThreadId = null
    expect(ids(visible.value)).toEqual([['/a', ['renamed-a']], ['/b', ['b']]])
    state.groups[0].threads.push(row('inserted', '/a'))
    expect(ids(visible.value)).toEqual([['/a', ['renamed-a', 'inserted']], ['/b', ['b']]])
    state.groups[0].threads.splice(0, 1)
    expect(ids(visible.value)).toEqual([['/a', ['inserted']], ['/b', ['b']]])
    state.groups[0].threads = [row('replacement', '/a')]
    expect(ids(visible.value)).toEqual([['/a', ['replacement']], ['/b', ['b']]])
  })

  it('invalidates cached groups for current pin, section and shared-search transitions', () => {
    const state = reactive({
      groups: [group('/a', [row('a', '/a')]), group('/b', [row('b', '/b')])],
      query: '', pinned: new Set<string>(), sectioned: new Set<string>(),
    })
    const matches = vi.fn((thread: UiThread) => !state.pinned.has(thread.id) && !state.sectioned.has(thread.id)
      && (!state.query || thread.title.includes(state.query) || thread.preview.includes(state.query)))
    const project = createSidebarThreadVisibilityProjection(matches)
    const visible = computed<UiProjectGroup[]>((previous) => retainThreadGroups(previous, state.groups.map(group => ({
      projectName: group.projectName, threads: project(group),
    }))))
    const first = visible.value
    state.groups = state.groups.slice()
    expect(visible.value).toBe(first)
    matches.mockClear()
    state.pinned.add('a')
    expect(ids(visible.value)).toEqual([['/a', []], ['/b', ['b']]])
    expect(matches).toHaveBeenCalledTimes(1)
    expect(visible.value[1]).toBe(first[1])
    state.pinned.delete('a')
    expect(ids(visible.value)).toEqual([['/a', ['a']], ['/b', ['b']]])
    state.sectioned.add('b')
    expect(ids(visible.value)).toEqual([['/a', ['a']], ['/b', []]])
    state.sectioned.delete('b')
    expect(ids(visible.value)).toEqual([['/a', ['a']], ['/b', ['b']]])
    matches.mockClear()
    state.query = 'absent'
    expect(ids(visible.value)).toEqual([['/a', []], ['/b', []]])
    expect(matches).toHaveBeenCalledTimes(2)
    state.query = ''
    expect(ids(visible.value)).toEqual([['/a', ['a']], ['/b', ['b']]])
    const removed = state.groups.pop()!
    expect(ids(visible.value)).toEqual([['/a', ['a']]])
    state.query = 'b'
    state.groups.push(removed)
    expect(ids(visible.value)).toEqual([['/a', []], ['/b', ['b']]])
    state.sectioned.add('b')
    expect(ids(visible.value)).toEqual([['/a', []], ['/b', []]])
  })
})
