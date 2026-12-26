import { realpath, stat } from 'node:fs/promises'
import { parse } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { normalizePathForUi } from '../pathUtils.js'

async function resolveLocalDirectory(path: string): Promise<string | null | undefined> {
  try {
    if (!(await stat(path)).isDirectory()) return null
    return await realpath(path)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOTDIR') return null
    if (code !== 'ENOENT' || /^\/(?:mnt|media|run\/media|Volumes|net)(?:\/|$)/u.test(path)) return
    if (process.platform === 'win32' && !await stat(parse(path).root).catch(() => null)) return
    return null
  }
}

export async function getWorkspaceRootRealPaths(state: {
  order: string[]
  projectOrder: string[]
  remoteProjects: Array<{ id: string; remotePath?: string }>
}): Promise<Record<string, string | null>> {
  const remoteIds = new Set(state.remoteProjects.map((project) => project.id))
  const remotePaths = new Set(state.remoteProjects.map((project) => project.remotePath))
  const roots = new Set(state.order)
  for (const root of state.projectOrder) {
    if (!remotePaths.has(root)) roots.add(root)
  }
  const paths: Record<string, string | null> = {}
  const deadline = delay(500, undefined, { ref: false })
  await Promise.all(Array.from(roots, async (root) => {
    const path = normalizePathForUi(root)
    const local = process.platform === 'win32' ? /^[a-z]:[\\/]/iu.test(path) : /^\/(?!\/)/u.test(path)
    if (!local || remoteIds.has(root)) return
    const resolved = await Promise.race([resolveLocalDirectory(path), deadline])
    if (resolved !== undefined) paths[root] = resolved
  }))
  return paths
}
