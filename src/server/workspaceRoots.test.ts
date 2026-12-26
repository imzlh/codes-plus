import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getWorkspaceRootRealPaths } from './workspaceRoots'

it('distinguishes missing projects, same-named directories and aliases without changing the saved order', async ({ onTestFinished }) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codes-roots-')))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const project = join(base, 'eview')
  const other = join(base, 'other', 'eview')
  const missing = join(base, '文档', 'eview')
  const alias = join(base, 'alias')
  const file = join(base, 'not-a-directory')
  await mkdir(project)
  await mkdir(other, { recursive: true })
  await symlink(project, alias, process.platform === 'win32' ? 'junction' : 'dir')
  await writeFile(file, '')
  const order = [alias, missing, project, other, file, join(file, 'child')]
  const state = { order: [...order], projectOrder: [], remoteProjects: [] }
  expect(await getWorkspaceRootRealPaths(state)).toEqual({
    [project]: project,
    [other]: other,
    [alias]: project,
    [missing]: null,
    [file]: null,
    [join(file, 'child')]: null,
  })
  expect(state.order).toEqual(order)
})

it('checks local directories, aliases and missing roots found only in project order', async ({ onTestFinished }) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'codes-roots-')))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const saved = join(base, 'saved')
  const extra = join(base, 'extra')
  const alias = join(base, 'alias')
  const missing = join(base, 'missing')
  const remote = join(base, 'remote')
  await mkdir(saved)
  await mkdir(extra)
  await symlink(extra, alias, process.platform === 'win32' ? 'junction' : 'dir')
  const projectOrder = [saved, extra, alias, missing, remote, 'remote-id', 'not-a-path']
  const state = {
    order: [saved],
    projectOrder: [...projectOrder],
    remoteProjects: [{ id: 'remote-id', remotePath: remote }, { id: 'other', remotePath: saved }],
  }
  expect(await getWorkspaceRootRealPaths(state)).toEqual({
    [saved]: saved,
    [extra]: extra,
    [alias]: extra,
    [missing]: null,
  })
  expect(state.order).toEqual([saved])
  expect(state.projectOrder).toEqual(projectOrder)
})

it('leaves remote, foreign and inaccessible paths unclassified', async ({ onTestFinished }) => {
  const base = await mkdtemp(join(tmpdir(), 'codes-roots-'))
  onTestFinished(() => rm(base, { recursive: true, force: true }))
  const remote = join(base, 'remote')
  const foreign = process.platform === 'win32' ? '/home/user/repo' : 'C:\\work\\repo'
  const order = [remote, foreign, '//host/share/project', 'ssh://host/project', 'relative']
  if (process.platform !== 'win32') {
    const loop = join(base, 'inaccessible')
    await symlink(loop, loop)
    order.push(loop)
  }
  expect(await getWorkspaceRootRealPaths({ order, projectOrder: [...order], remoteProjects: [{ id: remote }] })).toEqual({})
})
