import { describe, expect, it } from 'vitest'
import type { UiProjectGroup, UiThread } from '../types/codex'
import { projectTitle, projectTitles, sidebarProjectGroups, sidebarProjects, sortThreads } from './threadOrder'

function row(id: string, recency = '2026-12-25T12:00:00.000Z'): UiThread {
  return {
    id,
    title: id,
    projectName: '/project',
    path: '',
    cwd: '/project',
    hasWorktree: false,
    createdAtIso: recency,
    updatedAtIso: recency,
    recencyAtIso: recency,
    preview: '',
    unread: false,
    inProgress: false,
  }
}

function history(id: string, cwd: string, hasWorktree = false): UiProjectGroup {
  const projectName = cwd || 'Projectless'
  return { projectName, threads: [{ ...row(id), projectName, cwd, hasWorktree }] }
}

function membership(groups: UiProjectGroup[]) {
  return groups.map((group) => [group.projectName, group.threads.map((thread) => thread.id)])
}

describe('project titles', () => {
  it('uses the shortest distinct suffix across local, drive and remote paths in configured order', () => {
    const roots = ['/work/api', '/one/work/api', 'D:\\two\\work\\api', 'ssh://host/code/api/', '/docs', '/docs', '/']
    expect([...projectTitles(roots, {})]).toEqual([
      ['/work/api', '/work/api'], ['/one/work/api', 'one/work/api'], ['D:\\two\\work\\api', 'two/work/api'],
      ['ssh://host/code/api/', 'code/api'], ['/docs', 'docs'], ['/', '/'],
    ])
    expect(projectTitle('/three/work/api', roots, {})).toBe('three/work/api')
  })

  it('keeps repeated custom labels and distinguishes roots with identical normalized paths', () => {
    const roots = ['/a/app', '/b/app', '/c/app', '/x//tools', '/x/tools/']
    const labels = { '/a/app': '  Client ', '/b/app': 'Client', '/c/app': ' ' }
    expect([...projectTitles(roots, labels).values()]).toEqual(['Client', 'Client', 'app', '/x//tools', '/x/tools/'])
  })
})

describe('sidebar project membership', () => {
  it('shows each cwd under the deepest configured directory without changing history', () => {
    const groups = [
      history('root', '/work/app'), history('docs', '/work/app/docs'),
      history('nested', '/work/app/api/src'), history('other', '/second/app/src'),
      history('outside', '/work/apple/docs'), history('sibling', '/other/app/docs'),
    ]
    const snapshot = structuredClone(groups)
    const projects = sidebarProjects(groups, ['/work/app', '/empty', '/second/app', '/work/app/api'])
    expect(membership(projects)).toEqual([
      ['/work/app', ['docs', 'root']], ['/empty', []], ['/second/app', ['other']], ['/work/app/api', ['nested']],
    ])
    expect(projects[0].threads[0]).toBe(groups[1].threads[0])
    expect(groups).toEqual(snapshot)
  })

  it('matches real paths and aliases even when the visible root is already deduplicated', () => {
    const paths = { '/link': '/work/app', '/other-link': '/work/app', '/work/app': '/work/app' }
    const groups = [
      history('alias', '/other-link/docs'), history('real', '/work/app/docs'),
      history('nested', '/link/api/src'), history('exact', '/other-link'),
    ]
    expect(membership(sidebarProjects(groups, ['/link', '/work/app/api'], paths))).toEqual([
      ['/link', ['alias', 'exact', 'real']], ['/work/app/api', ['nested']],
    ])
  })

  it('keeps projectless chats, remote sessions and independent worktrees out of enclosing projects', () => {
    const registered = '/user/.codex/worktrees/registered/app'
    const groups = [
      history('empty', ''), history('chat', '/user/Documents/Codex/2026-12-25/new-chat'),
      history('remote', 'ssh://host/user/app'), history('external', '/user/other-copy', true),
      history('internal', '/user/app/.git/worktrees/other', true), history('registered', registered, true),
      history('local', '/user/app/src'),
    ]
    expect(membership(sidebarProjects(groups, ['/user', registered]))).toEqual([
      ['/user', ['local']], [registered, ['registered']],
    ])
  })

  it('matches normalized drive paths and folder boundaries', () => {
    const groups = [history('inside', 'd:\\work\\App\\src'), history('outside', 'D:/work/app-other')]
    expect(membership(sidebarProjects(groups, ['D:/WORK/app/']))).toEqual([['D:/WORK/app/', ['inside']]])
  })

  it('keeps escaped directories and network shares out of local folders', () => {
    const groups = [
      history('escaped', '/work/app/../other'), history('network', '//work/app/share'),
      history('unknown', '/work/app/gone/src'), history('inside', '/work/app/./src'),
    ]
    expect(membership(sidebarProjects(groups, ['/work/app'], { '/work/app/gone': null }))).toEqual([
      ['/work/app', ['inside']],
    ])
  })

  it('limits project actions to exact folders and exact aliases across display merges', () => {
    const paths = { '/link': '/work/app' }
    const groups = [history('exact', '/link'), history('nested', '/link/docs'), history('real', '/work/app')]
    const { projects, actionGroups } = sidebarProjectGroups(groups, ['/work/app', '/empty'], paths)
    expect(membership(projects)).toEqual([['/work/app', ['exact', 'nested', 'real']], ['/empty', []]])
    expect(membership(actionGroups)).toEqual([['/work/app', ['exact', 'real']], ['/empty', []]])
  })
})

describe('thread order', () => {
  it('keeps second-precision timestamp ties in the same order when pages arrive reversed', () => {
    const ids = ['row-a', 'row-b', 'row-c', 'row-d']
    expect(sortThreads(ids.toReversed().map((id) => row(id)), 'updated').map((thread) => thread.id)).toEqual(ids)
  })

  it('keeps the visible tie order when adding a new tied conversation', () => {
    const visible = [row('row-c'), row('row-a')]
    const incoming = [row('row-d'), row('row-a'), row('row-b'), row('row-c')]
    expect(sortThreads(incoming, 'updated', visible).map((thread) => thread.id))
      .toEqual(['row-c', 'row-a', 'row-b', 'row-d'])
  })
})
