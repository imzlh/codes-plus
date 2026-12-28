import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reapplyTurnFiles, undoTurnFiles } from './undoTurnFiles'

const ids = { threadId: 'thread-1', turnId: 'turn-2' }
let root: string
let cwd: string

function git(...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' })
}

function change(path: string, type: string, diff: string) {
  return { type: 'fileChange', status: 'completed', changes: [{ path, kind: { type }, diff }] }
}

function fixture(items: unknown[], diffs: string[] = []) {
  const turns = [
    { id: 'turn-1', status: 'completed', items: [change('earlier', 'add', 'first')] },
    { id: ids.turnId, status: 'completed', items },
    { id: 'turn-3', status: 'completed', items: [change('later', 'add', 'last')] },
  ]
  const thread = { id: ids.threadId, cwd, turns }
  return {
    thread,
    rpc: vi.fn(async () => ({ thread })),
    getStreamEvents: () => diffs.map(diff => ({ method: 'turn/diff/updated', params: { ...ids, diff } })),
  }
}

describe('undoTurnFiles', () => {
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'codes-undo-test-')))
    cwd = join(root, 'worktree')
    await mkdir(cwd)
    git('init', '-q')
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('reverses exactly the latest turn snapshot, preserving staged, previous and later content', async () => {
    const before = Array.from({ length: 24 }, (_, index) => 'line ' + index).join('\n')
    await writeFile(join(cwd, '改动.md'), before)
    await writeFile(join(cwd, 'removed'), 'deleted\n')
    git('add', '改动.md', 'removed')
    await writeFile(join(cwd, 'earlier'), 'first')
    await writeFile(join(cwd, 'later'), 'last')
    await writeFile(join(cwd, '改动.md'), before.replace('line 4', 'first change').replace('line 23', 'final'))
    await rm(join(cwd, 'removed'))
    await writeFile(join(cwd, 'new file'), 'new')
    git('add', '-N', 'new file')
    const index = git('ls-files', '--stage')
    const source = fixture([], ['replaced', git('diff', '--no-ext-diff')])
    const result = await undoTurnFiles(source, ids)
    expect(result.revertedPaths.sort()).toEqual(['new file', 'removed', '改动.md'])
    expect(source.rpc.mock.calls).toEqual([['thread/read', { threadId: ids.threadId, includeTurns: true }]])
    expect(await readFile(join(cwd, '改动.md'), 'utf8')).toBe(before)
    expect(await readFile(join(cwd, 'removed'), 'utf8')).toBe('deleted\n')
    await expect(readFile(join(cwd, 'new file'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(cwd, 'earlier'), 'utf8')).toBe('first')
    expect(await readFile(join(cwd, 'later'), 'utf8')).toBe('last')
    expect(git('ls-files', '--stage')).toBe(index)
    await expect(undoTurnFiles(source, ids)).rejects.toThrow('已撤销')
  })

  it('reconstructs repeated, complete fileChange edits in reverse order in a nested workspace', async () => {
    cwd = join(cwd, 'nested')
    await mkdir(cwd)
    await writeFile(join(cwd, '.gitattributes'), '* text eol=crlf\n')
    await writeFile(join(cwd, 'modified'), 'last\n')
    await writeFile(join(cwd, 'added'), 'added text')
    const source = fixture([
      change(join(cwd, 'modified'), 'update', '@@ -1 +1 @@\n-original\n+intermediate\n'),
      change('modified', 'update', '@@ -1 +1 @@\n-intermediate\n+last\n'),
      change('added', 'add', 'added text'),
      change('deleted', 'delete', 'deleted text'),
    ])
    await expect(undoTurnFiles(source, ids)).resolves.toEqual({ revertedPaths: ['modified', 'added', 'deleted'] })
    expect(await readFile(join(cwd, 'modified'), 'utf8')).toBe('original\n')
    expect(await readFile(join(cwd, 'deleted'), 'utf8')).toBe('deleted text')
    await expect(readFile(join(cwd, 'added'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('preserves the entire set when a manual edit is outside the hunk', async () => {
    const before = 'begin\n' + 'context\n'.repeat(10) + 'end\n'
    await writeFile(join(cwd, 'changed'), before)
    await writeFile(join(cwd, 'other'), 'other\n')
    git('add', 'changed', 'other')
    await writeFile(join(cwd, 'changed'), before.replace('begin', 'updated'))
    await rm(join(cwd, 'other'))
    const source = fixture([], [git('diff')])
    const manual = before.replace('begin', 'updated').replace('end', 'manual')
    await writeFile(join(cwd, 'changed'), manual)
    await expect(undoTurnFiles(source, ids)).rejects.toThrow('已被修改')
    expect(await readFile(join(cwd, 'changed'), 'utf8')).toBe(manual)
    await expect(readFile(join(cwd, 'other'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects paths supplied by the client and verifies thread, turn, status and cwd independently', async () => {
    const source = fixture([change('restored', 'delete', 'contents')])
    for (const key of ['cwd', 'path', 'diff']) {
      await expect(undoTurnFiles(source, { ...ids, [key]: root })).rejects.toThrow('标识')
    }
    expect(source.rpc).not.toHaveBeenCalled()
    await expect(undoTurnFiles(source, { ...ids, threadId: 'unrelated' })).rejects.toThrow('找不到')
    await expect(undoTurnFiles(source, { ...ids, turnId: 'missing' })).rejects.toThrow('找不到')
    source.thread.turns[2].status = 'inProgress'
    await expect(undoTurnFiles(source, ids)).rejects.toThrow('完成')
    source.thread.turns[2].status = 'completed'
    source.thread.cwd = '.'
    await expect(undoTurnFiles(source, ids)).rejects.toThrow('工作目录')
    await expect(readFile(join(cwd, 'restored'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects traversal, symlinks, absolute paths outside cwd, and Git metadata', async () => {
    const external = join(root, 'external')
    await writeFile(external, 'important')
    await symlink(root, join(cwd, 'outside'), 'dir')
    await symlink(external, join(cwd, 'link'))
    for (const path of ['../external', external, 'outside/external', 'link', '.git/HEAD']) {
      await expect(undoTurnFiles(fixture([change(path, 'add', 'important')]), ids)).rejects.toThrow('工作目录')
    }
    expect(await readFile(external, 'utf8')).toBe('important')
  })

  it('does not remove new manual contents, restore over an existing file or partially apply an incomplete diff', async () => {
    await writeFile(join(cwd, 'changed'), 'manual\n')
    for (const edit of [
      change('changed', 'add', 'original'),
      change('changed', 'delete', 'original'),
      change('missing', 'delete', ''),
      change('changed', 'update', '@@\n-original\n+manual\n'),
      change('changed', 'update', '@@ -1 +1 @@\n-before\n+manual'),
      change('later', 'add', 'last'),
    ]) {
      await expect(undoTurnFiles(fixture([change('another', 'delete', 'before'), edit]), ids)).rejects.toThrow()
      expect(await readFile(join(cwd, 'changed'), 'utf8')).toBe('manual\n')
      await expect(readFile(join(cwd, 'another'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })

  it('refuses an empty replacement snapshot even when an earlier item matches', async () => {
    await writeFile(join(cwd, 'new'), 'match')
    const source = fixture([change('new', 'add', 'match')], [''])
    await expect(undoTurnFiles(source, ids)).rejects.toThrow('完整补丁')
    expect(await readFile(join(cwd, 'new'), 'utf8')).toBe('match')
  })

  it('rejects concurrent and repeated undo attempts, including when the file is recreated', async () => {
    const path = join(cwd, 'new')
    await writeFile(path, 'match')
    const source = fixture([change('new', 'add', 'match')])
    const results = await Promise.allSettled([undoTurnFiles(source, ids), undoTurnFiles(source, ids)])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    await writeFile(path, 'match')
    await expect(undoTurnFiles(source, ids)).rejects.toThrow('已撤销')
    expect(await readFile(path, 'utf8')).toBe('match')
  })

  it('reapplies a successful undo from the saved forward patch and allows undoing again', async () => {
    const path = join(cwd, 'changed')
    await writeFile(path, 'before\n')
    git('add', path)
    await writeFile(path, 'after\n')
    const source = fixture([], [git('diff')])

    await expect(undoTurnFiles(source, ids)).resolves.toEqual({ revertedPaths: ['changed'] })
    expect(await readFile(path, 'utf8')).toBe('before\n')
    await writeFile(path, 'manual\n')
    await expect(reapplyTurnFiles(source, ids)).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe('manual\n')
    await writeFile(path, 'before\n')
    await expect(reapplyTurnFiles(source, ids)).resolves.toEqual({ reappliedPaths: ['changed'] })
    expect(await readFile(path, 'utf8')).toBe('after\n')
    await expect(undoTurnFiles(source, ids)).resolves.toEqual({ revertedPaths: ['changed'] })
    expect(await readFile(path, 'utf8')).toBe('before\n')
  })

  it('reapplies additions and deletions from one saved turn patch', async () => {
    await writeFile(join(cwd, 'deleted'), 'gone\n')
    git('add', 'deleted')
    await rm(join(cwd, 'added'), { force: true })
    const source = fixture([
      change('added', 'add', 'new\n'),
      change('deleted', 'delete', 'gone\n'),
    ])
    await writeFile(join(cwd, 'added'), 'new\n')
    await rm(join(cwd, 'deleted'))

    await undoTurnFiles(source, ids)
    await expect(readFile(join(cwd, 'added'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(join(cwd, 'deleted'), 'utf8')).toBe('gone\n')
    await reapplyTurnFiles(source, ids)
    expect(await readFile(join(cwd, 'added'), 'utf8')).toBe('new\n')
    await expect(readFile(join(cwd, 'deleted'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
