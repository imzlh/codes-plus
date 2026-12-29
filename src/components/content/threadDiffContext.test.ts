import { describe, expect, it } from 'vitest'
import { diffContextPaths } from './threadDiffContext'

describe('diff context file paths', () => {
  it('opens and copies the destination of a renamed file', () => {
    expect(diffContextPaths({ path: '/repo/old.ts', movedToPath: 'src/new.ts' }, '/repo')).toEqual({
      absolute: '/repo/src/new.ts', relative: 'src/new.ts',
      browse: '/codex-local-browse/repo/src/new.ts', edit: '/codex-local-edit/repo/src/new.ts',
    })
  })

  it('keeps file names with URL punctuation and spaces in the path', () => {
    const paths = diffContextPaths({ path: '/repo/src/what #2? 50%.ts', movedToPath: null }, '/repo')
    expect(new URL(paths.browse, 'http://localhost').pathname).toBe('/codex-local-browse/repo/src/what%20%232%3F%2050%25.ts')
    expect(new URL(paths.browse, 'http://localhost').search).toBe('')
    expect(new URL(paths.browse, 'http://localhost').hash).toBe('')
  })

  it('computes relative paths outside the working directory without prefix collisions', () => {
    expect(diffContextPaths({ path: '/repo-other/a.ts', movedToPath: null }, '/repo').relative).toBe('../repo-other/a.ts')
    expect(diffContextPaths({ path: '/repo/shared/a.ts', movedToPath: null }, '/repo/project/src').relative).toBe('../../shared/a.ts')
  })

  it('handles Windows separator and drive casing and declines impossible relative paths', () => {
    const slash = String.fromCharCode(92)
    const current = diffContextPaths({ path: ['c:', 'Repo', 'src', 'a.ts'].join(slash), movedToPath: null }, ['C:', 'repo'].join(slash))
    expect(current.absolute).toBe('c:/Repo/src/a.ts')
    expect(current.relative).toBe('src/a.ts')
    expect(current.browse).toBe('/codex-local-file?path=c%3A%2FRepo%2Fsrc%2Fa.ts')
    expect(current.edit).toBe('')
    expect(diffContextPaths({ path: 'D:/other/a.ts', movedToPath: null }, 'C:/repo').relative).toBeNull()
  })

  it('preserves UNC shares and only computes paths relative to the same share', () => {
    const slash = String.fromCharCode(92)
    const cwd = slash.repeat(2) + ['Server', 'Share', 'repo'].join(slash)
    const target = diffContextPaths({ path: 'src/a.ts', movedToPath: null }, cwd)
    expect(target.absolute).toBe(slash.repeat(2) + ['Server', 'Share', 'repo', 'src', 'a.ts'].join(slash))
    expect(target.relative).toBe('src/a.ts')
    expect(target.browse).toBe('/codex-local-file?path=' + encodeURIComponent(target.absolute))
    expect(target.edit).toBe('')
    expect(diffContextPaths({ path: slash.repeat(2) + ['server', 'other', 'a.ts'].join(slash), movedToPath: null }, cwd).relative).toBeNull()
  })

  it('does not offer a host file opener for an unresolved project path', () => {
    expect(diffContextPaths({ path: 'src/a.ts', movedToPath: null }, '')).toEqual({
      absolute: 'src/a.ts', relative: 'src/a.ts', browse: '', edit: '',
    })
  })
})
