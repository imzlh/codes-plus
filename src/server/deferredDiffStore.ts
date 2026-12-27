import { createHash } from 'node:crypto'

export const MAX_DEFERRED_DIFF_ENTRIES = 2048
const MAX_BYTES = 64 * 1024 * 1024
const MAX_DIFF_BYTES = 32 * 1024 * 1024
const CHUNK_LENGTH = 32 * 1024
const READ_LEASE_MS = 15_000

type Entry = {
  threadId: string
  scope: string
  bytes: Buffer
  encoding: 'latin1' | 'utf16le'
  protectedUntil: number
}

/** Shared by the bridge's subscribers. References identify immutable versions, never paths. */
export class DeferredDiffStore {
  private readonly entries = new Map<string, Entry>()
  private readonly latest = new Map<string, string>()
  private size = 0

  has(ref: string): boolean {
    return this.entries.has(ref)
  }

  put(threadId: string, turnId: string, itemId: string, diff: string): string | undefined {
    if (diff.length > MAX_DIFF_BYTES) return
    // Own the bytes: a substring could otherwise keep an entire turn alive.
    // These two encodings preserve JS code units, including lone surrogates.
    const encoding = /[^\x00-\xff]/u.test(diff) ? 'utf16le' : 'latin1'
    if (encoding === 'utf16le' && diff.length * 2 > MAX_DIFF_BYTES) return
    const bytes = Buffer.from(diff, encoding)
    const scope = createHash('sha256').update(JSON.stringify([threadId, turnId, itemId])).digest('hex')
    const ref = createHash('sha256').update(scope).update(encoding).update(bytes).digest('hex')
    const existing = this.entries.get(ref)
    if (existing) {
      this.entries.delete(ref)
      this.entries.set(ref, existing)
    } else {
      if (!this.makeRoom(scope, bytes.length)) return
      this.entries.set(ref, { threadId, scope, bytes, encoding, protectedUntil: 0 })
      this.size += bytes.length
    }
    this.latest.set(scope, ref)
    return ref
  }

  read(params: unknown): { ref: string; offset: number; total: number; text: string } {
    const { ref, offset } = (params ?? {}) as { ref?: unknown; offset?: unknown }
    if (typeof ref !== 'string' || !/^[a-f0-9]{64}$/u.test(ref)) throw new RangeError('Invalid deferred diff reference')
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
      throw new RangeError('Invalid deferred diff offset')
    }
    const entry = this.entries.get(ref)
    if (!entry) throw new Error('Deferred diff is no longer available')
    const { bytes, encoding } = entry
    const width = encoding === 'utf16le' ? 2 : 1
    const total = bytes.length / width
    const splitsPair = (at: number) => width === 2 && at > 0 && at < total
      && (bytes.readUInt16LE(at * 2 - 2) & 0xfc00) === 0xd800 && (bytes.readUInt16LE(at * 2) & 0xfc00) === 0xdc00
    if (offset > total || splitsPair(offset)) throw new RangeError('Invalid deferred diff offset')
    let end = Math.min(offset + CHUNK_LENGTH, total)
    if (splitsPair(end)) end--
    // A browser reaching the end must not drop another browser's read lease.
    if (end < total) entry.protectedUntil = Date.now() + READ_LEASE_MS
    this.entries.delete(ref)
    this.entries.set(ref, entry)
    return { ref, offset, total, text: bytes.toString(encoding, offset * width, end * width) }
  }

  clear(threadId?: string): void {
    for (const [ref, entry] of this.entries) {
      if (threadId === undefined || entry.threadId === threadId) this.remove(ref, entry)
    }
  }

  private remove(ref: string, entry: Entry): void {
    this.entries.delete(ref)
    if (this.latest.get(entry.scope) === ref) this.latest.delete(entry.scope)
    this.size -= entry.bytes.length
  }

  private makeRoom(scope: string, bytes: number): boolean {
    let remaining = this.size + bytes
    if (remaining <= MAX_BYTES && this.entries.size < MAX_DEFERRED_DIFF_ENTRIES) return true
    const now = Date.now()
    const victims: [string, Entry][] = []
    // First reclaim superseded revisions in LRU order. Only then consider
    // other items' latest versions. A failed admission leaves the cache intact.
    for (const reclaimLatest of [false, true]) {
      for (const [ref, entry] of this.entries) {
        const current = entry.scope !== scope && this.latest.get(entry.scope) === ref
        if (current !== reclaimLatest || entry.protectedUntil > now) continue
        victims.push([ref, entry])
        remaining -= entry.bytes.length
        if (remaining <= MAX_BYTES) {
          for (const [key, victim] of victims) this.remove(key, victim)
          return true
        }
      }
    }
    return false
  }
}
