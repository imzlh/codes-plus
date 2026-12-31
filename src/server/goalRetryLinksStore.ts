import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, lstat, mkdir, open, opendir, rename, rm, unlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

export type GoalRetryLink = { failedTurnId: string; resumedTurnId: string }
export const MAX_GOAL_RETRY_LINKS = 256
const maxRecordBytes = 512
const maxDirectoryEntries = MAX_GOAL_RETRY_LINKS * 4
const directoryName = 'codes-goal-retry-links-v1'
const lockWaitMs = 5_000
const lockRetryMs = 10

type StoredLink = GoalRetryLink & { file: string; modifiedAt: number }
type WriterLockDatabase = { exec(sql: string): unknown; close(): void }

function openWriterLock(path: string): WriterLockDatabase {
  // Bun owns the application runtime. The Node implementation lets Vitest and
  // read-only Node consumers import this module without a Bun dependency.
  const require = createRequire(import.meta.url)
  if (process.versions.bun) {
    const { Database } = require('bun:sqlite') as { Database: new (path: string) => WriterLockDatabase }
    return new Database(path)
  }
  const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (path: string) => WriterLockDatabase }
  return new DatabaseSync(path)
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.-]{1,128}$/u.test(value)
}

function idName(value: string): string {
  // Encoding avoids path components such as '.' and '..' without weakening
  // the public ID validation or depending on a native database.
  return Buffer.from(value, 'utf8').toString('base64url')
}

function linkName(failedTurnId: string): string { return `f-${idName(failedTurnId)}.json` }

function sameLink(first: GoalRetryLink, second: GoalRetryLink): boolean {
  return first.failedTurnId === second.failedTurnId && first.resumedTurnId === second.resumedTurnId
}

function parseLink(value: unknown): GoalRetryLink | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (Object.keys(row).length !== 2 || !validId(row.failedTurnId) || !validId(row.resumedTurnId)
    || row.failedTurnId === row.resumedTurnId) return null
  return { failedTurnId: row.failedTurnId, resumedTurnId: row.resumedTurnId }
}

type LinkGraphComponent<T extends GoalRetryLink> = {
  links: T[]
  ambiguous: boolean
}

/** Split the stored graph into connected components and classify each one.
 * A component is safe only when it is a single path: each turn has at most one
 * predecessor and successor, and the component is not a cycle. */
function linkGraphComponents<T extends GoalRetryLink>(links: T[]): LinkGraphComponent<T>[] {
  const neighbors = new Map<string, Set<string>>()
  const incoming = new Map<string, number>()
  const outgoing = new Map<string, number>()
  for (const { failedTurnId: failed, resumedTurnId: resumed } of links) {
    const left = neighbors.get(failed) ?? new Set<string>()
    const right = neighbors.get(resumed) ?? new Set<string>()
    left.add(resumed)
    right.add(failed)
    neighbors.set(failed, left)
    neighbors.set(resumed, right)
    incoming.set(resumed, (incoming.get(resumed) ?? 0) + 1)
    outgoing.set(failed, (outgoing.get(failed) ?? 0) + 1)
  }
  const visited = new Set<string>()
  const components: LinkGraphComponent<T>[] = []
  for (const first of neighbors.keys()) {
    if (visited.has(first)) continue
    const pending = [first]
    const nodes = new Set<string>()
    let edges = 0
    let ambiguous = false
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (visited.has(node)) continue
      visited.add(node)
      nodes.add(node)
      const count = outgoing.get(node) ?? 0
      edges += count
      if (count > 1 || (incoming.get(node) ?? 0) > 1) ambiguous = true
      for (const neighbor of neighbors.get(node) ?? []) if (!visited.has(neighbor)) pending.push(neighbor)
    }
    // With at most one incoming and outgoing edge, each component is a path
    // or a cycle. A cycle has as many edges as nodes.
    if (edges >= nodes.size) ambiguous = true
    components.push({
      ambiguous,
      links: links.filter(row => nodes.has(row.failedTurnId) && nodes.has(row.resumedTurnId)),
    })
  }
  return components
}

function unambiguousLinks<T extends GoalRetryLink>(links: T[]): T[] {
  const rejected = new Set(linkGraphComponents(links)
    .filter(component => component.ambiguous)
    .flatMap(component => component.links))
  return links.filter(link => !rejected.has(link))
}

async function realDirectory(path: string): Promise<boolean> {
  try {
    const stat = await lstat(path)
    return stat.isDirectory() && !stat.isSymbolicLink()
  } catch { return false }
}

async function readLink(path: string, name: string): Promise<StoredLink | null> {
  let handle
  try {
    // NONBLOCK keeps a replaced FIFO from hanging a history request. fstat
    // and the bounded read also cover platforms without NOFOLLOW.
    const before = await lstat(path)
    if (!before.isFile() || before.isSymbolicLink() || before.size > maxRecordBytes) return null
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxRecordBytes || stat.ino !== before.ino || stat.dev !== before.dev) return null
    const bytes = Buffer.alloc(maxRecordBytes + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    if (bytesRead > maxRecordBytes) return null
    const row = parseLink(JSON.parse(bytes.toString('utf8', 0, bytesRead)))
    if (!row || linkName(row.failedTurnId) !== name) return null
    return { ...row, file: path, modifiedAt: stat.mtimeMs }
  } catch { return null } finally { await handle?.close().catch(() => {}) }
}

function oldestFirst(first: StoredLink, second: StoredLink): number {
  return first.modifiedAt - second.modifiedAt || (first.file < second.file ? -1 : first.file > second.file ? 1 : 0)
}

/** CodeS-owned display metadata. This never authorizes a Goal operation.
 * Construction and streaming output perform no disk I/O. Records are written
 * only after the shared observer confirms an exact retry successor. */
export class GoalRetryLinksStore {
  private readonly root: string
  private readonly mutations = new Map<string, Promise<unknown>>()

  constructor(codexHome: string) { this.root = join(resolve(codexHome), directoryName) }

  private threadDirectory(threadId: string): string { return join(this.root, `t-${idName(threadId)}`) }
  private lockDatabase(threadId: string): string { return join(this.root, `.lock-t-${idName(threadId)}.sqlite`) }

  private async entries(threadId: string): Promise<StoredLink[] | null> {
    const directory = this.threadDirectory(threadId)
    if (!await realDirectory(this.root) || !await realDirectory(directory)) return []
    let directoryHandle
    try {
      // Keep the inode pinned until the final check. clear() atomically moves
      // the whole directory before deleting it, so a reader cannot accidentally
      // rehabilitate half of an ambiguous component during cleanup/recreation.
      directoryHandle = await open(directory, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0))
      const before = await directoryHandle.stat()
      if (!before.isDirectory()) return null
      const result: StoredLink[] = []
      let count = 0
      for await (const entry of await opendir(directory)) {
        // Too much unexpected material fails closed rather than selecting an
        // arbitrary prefix of a potentially conflicting graph.
        if (++count > maxDirectoryEntries) return null
        if (!/^f-[A-Za-z0-9_-]{1,171}\.json$/u.test(entry.name) || !entry.isFile() || entry.isSymbolicLink()) continue
        const row = await readLink(join(directory, entry.name), entry.name)
        if (row) result.push(row)
      }
      const after = await lstat(directory)
      if (!after.isDirectory() || after.isSymbolicLink() || after.ino !== before.ino || after.dev !== before.dev) return null
      return result.sort(oldestFirst)
    } catch { return null } finally { await directoryHandle?.close().catch(() => {}) }
  }

  private async ensureRoot(): Promise<boolean> {
    let handle
    try {
      await mkdir(this.root, { recursive: true, mode: 0o700 })
      handle = await open(this.root, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0))
      if (!(await handle.stat()).isDirectory()) return false
      await handle.chmod(0o700)
      return true
    } catch { return false } finally { await handle?.close().catch(() => {}) }
  }

  private async ensureDirectory(threadId: string): Promise<string | null> {
    let handle
    try {
      const directory = this.threadDirectory(threadId)
      await mkdir(directory, { mode: 0o700 }).catch(error => { if (error?.code !== 'EEXIST') throw error })
      handle = await open(directory, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0))
      if (!(await handle.stat()).isDirectory()) return null
      await handle.chmod(0o700)
      return directory
    } catch { return null } finally { await handle?.close().catch(() => {}) }
  }

  /** A writer must observe one complete graph before it can publish or prune.
   * The standalone CodeS database stores no records: its transaction provides
   * a cross-process kernel lock, released even when a writer is killed. Reads
   * stay lock-free and no Codex database is opened or changed. */
  private async acquireLock(threadId: string): Promise<(() => Promise<void>) | null> {
    const path = this.lockDatabase(threadId)
    let handle
    let database: WriterLockDatabase | undefined
    try {
      // Pre-create a private regular file and reject symlinks/FIFOs before the
      // SQLite constructor can inspect it. Keep its inode pinned for the lock.
      handle = await open(path, constants.O_CREAT | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0), 0o600)
      const before = await handle.stat()
      const named = await lstat(path)
      if (!before.isFile() || !named.isFile() || named.isSymbolicLink() || before.ino !== named.ino || before.dev !== named.dev) return null
      await handle.chmod(0o600)
      const oldUmask = process.umask(0o077)
      try { database = openWriterLock(path) } finally { process.umask(oldUmask) }
      const lockDatabase = database
      const lockHandle = handle
      lockDatabase.exec('PRAGMA busy_timeout = 0')
      // A second process may publish a burst of confirmed retries. Wait
      // asynchronously so a busy writer cannot stall the SSE event loop.
      const deadline = performance.now() + lockWaitMs
      for (;;) {
        try {
          lockDatabase.exec('BEGIN IMMEDIATE')
          const after = await lstat(path)
          if (!after.isFile() || after.isSymbolicLink() || after.ino !== before.ino || after.dev !== before.dev) return null
          database = undefined
          handle = undefined
          return async () => {
            try { lockDatabase.exec('ROLLBACK') } catch { /* Closing also releases the transaction. */ }
            try { lockDatabase.close() } catch { /* Original thread work must remain unaffected. */ }
            await lockHandle.close().catch(() => {})
          }
        } catch (error) {
          const row = error as { code?: string; errcode?: number }
          if (row.code !== 'SQLITE_BUSY' && row.errcode !== 5) return null
        }
        const remaining = deadline - performance.now()
        if (remaining <= 0) return null
        await new Promise(resolveRetry => setTimeout(resolveRetry, Math.min(remaining, lockRetryMs)))
      }
    } catch { return null } finally {
      try { database?.close() } catch { /* A failed lock never affects Goal execution. */ }
      await handle?.close().catch(() => {})
    }
  }

  private async serialize<T>(threadId: string, mutate: () => Promise<T>): Promise<T> {
    const previous = this.mutations.get(threadId)
    const current = (previous ?? Promise.resolve()).catch(() => {}).then(mutate)
    this.mutations.set(threadId, current)
    try { return await current } finally { if (this.mutations.get(threadId) === current) this.mutations.delete(threadId) }
  }

  async list(threadId: string): Promise<GoalRetryLink[]> {
    if (!validId(threadId)) return []
    const entries = await this.entries(threadId)
    if (!entries) return []
    return unambiguousLinks(entries).slice(-MAX_GOAL_RETRY_LINKS)
      .map(({ failedTurnId, resumedTurnId }) => ({ failedTurnId, resumedTurnId }))
  }

  async record(threadId: string, failedTurnId: string, resumedTurnId: string): Promise<boolean> {
    const row = parseLink({ failedTurnId, resumedTurnId })
    if (!validId(threadId) || !row) return false
    return this.serialize(threadId, async () => {
      if (!await this.ensureRoot()) return false
      const release = await this.acquireLock(threadId)
      if (!release) return false
      try {
        const directory = await this.ensureDirectory(threadId)
        if (!directory) return false
        const entries = await this.entries(threadId)
        if (!entries) return false
        const previous = entries.find(entry => entry.failedTurnId === failedTurnId)
        if (previous) return sameLink(previous, row) && unambiguousLinks(entries).includes(previous)
        if (!unambiguousLinks([...entries, row]).includes(row)) return false
        // Keep every ambiguous component as immutable conflict evidence. Even
        // deleting all of one component file-by-file could let a lock-free reader
        // accept the temporarily remaining edges. When this evidence alone fills
        // the store, refuse new associations instead of erasing that evidence.
        const valid = unambiguousLinks(entries)
        if (entries.length - valid.length >= MAX_GOAL_RETRY_LINKS) return false
        const targetName = linkName(failedTurnId)
        const target = join(directory, targetName)
        const temporary = join(directory, `.tmp-${process.pid}-${randomUUID()}`)
        let handle
        try {
          handle = await open(temporary, 'wx', 0o600)
          await handle.writeFile(JSON.stringify(row), 'utf8')
          await handle.sync()
          await handle.close()
          handle = undefined
          try { await link(temporary, target) } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            const existing = await readLink(target, targetName)
            if (!existing || !sameLink(existing, row)) return false
          }
          const published = await this.entries(threadId)
          if (!published) return false
          // All writers share the same per-thread lock. Only valid path edges
          // are eligible for oldest-first eviction; invalid evidence is retained.
          const excess = Math.max(0, published.length - MAX_GOAL_RETRY_LINKS)
          for (const old of unambiguousLinks(published).sort(oldestFirst).slice(0, excess)) {
            await unlink(old.file).catch(error => { if (error?.code !== 'ENOENT') throw error })
          }
          const directoryHandle = await open(directory, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0))
          try { await directoryHandle.sync() } finally { await directoryHandle.close() }
          const confirmed = await this.entries(threadId)
          return !!confirmed && unambiguousLinks(confirmed).some(existing => sameLink(existing, row))
        } catch { return false } finally {
          await handle?.close().catch(() => {})
          await unlink(temporary).catch(() => {})
        }
      } finally { await release() }
    })
  }

  async clear(threadId: string): Promise<void> {
    if (!validId(threadId)) return
    await this.serialize(threadId, async () => {
      const directory = this.threadDirectory(threadId)
      if (!await realDirectory(this.root) || !await realDirectory(directory)) return
      const release = await this.acquireLock(threadId)
      if (!release) return
      try {
        if (!await realDirectory(directory)) return
        // The caller cancels pending retry observation before this lifecycle
        // cleanup. No stored association may schedule work after a clear.
        const detached = join(this.root, `.clear-t-${idName(threadId)}-${randomUUID()}`)
        try { await rename(directory, detached) } catch { return }
        await rm(detached, { recursive: true, force: true }).catch(() => {})
        let handle
        try {
          handle = await open(this.root, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0))
          await handle.sync()
        } catch { /* Cleanup must not prevent the original thread action. */ } finally { await handle?.close().catch(() => {}) }
      } finally { await release() }
    })
  }
}
