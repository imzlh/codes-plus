export type SseNotification = { method: string; params: unknown; atIso: string }
export type SnapshotPart = string | [offset: number, length: number]

export const SNAPSHOT_METHOD = 'codes/snapshot'
export const SNAPSHOT_DELTA = 'codes/snapshotDelta'
export const MAX_SNAPSHOT_CHARS = 8 * 1024 * 1024
export const MAX_SNAPSHOT_PARTS = 128
const MAX_SNAPSHOTS = 32

type Snapshot = { threadId: string; turnId: string; revision: number; text: string }
type Update = { duplicate: true } | { duplicate: false; previous?: Snapshot; revision: number; text: string }

export function row(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export class SseSnapshots {
  private readonly snapshots = new Map<string, Snapshot>()
  private revision = 0
  private chars = 0

  find(revision: number): string | undefined {
    for (const snapshot of this.snapshots.values()) {
      if (snapshot.revision === revision) return snapshot.text
    }
  }

  private remove(key: string): void {
    const snapshot = this.snapshots.get(key)
    if (!snapshot) return
    this.chars -= snapshot.text.length
    this.snapshots.delete(key)
  }

  observe({ method, params }: SseNotification, restored?: string): Update | undefined {
    if (method === 'codes/appServer/restarted' || method === 'codes/appServer/exited') {
      this.snapshots.clear()
      this.chars = 0
      return
    }
    const value = row(params)
    const threadId = value?.threadId
    if (!value || typeof threadId !== 'string' || !threadId) return
    if (method === 'turn/completed' || method === 'thread/closed' || method === 'thread/deleted') {
      const turnId = row(value.turn)?.id ?? value.turnId
      for (const [key, snapshot] of this.snapshots) {
        if (snapshot.threadId === threadId && (method !== 'turn/completed' || turnId === snapshot.turnId)) this.remove(key)
      }
      return
    }
    const queue = method === 'thread/queue/changed' && Array.isArray(value.queue)
    const diff = method === 'turn/diff/updated' && typeof value.diff === 'string'
    const patch = method === 'item/fileChange/patchUpdated' && Array.isArray(value.changes)
    const item = method === 'item/started' || method === 'item/completed' ? row(value.item) : null
    if (!diff && !patch && !item && !queue) return
    const turnId = queue ? '' : value.turnId
    const itemId = patch ? value.itemId : item ? item.id : ''
    if (typeof turnId !== 'string' || (!queue && !turnId) || typeof itemId !== 'string' || ((patch || item) && !itemId)) return
    const key = JSON.stringify([threadId, turnId, itemId])
    const previous = this.snapshots.get(key)
    const completed = method === 'item/completed'
    if (completed && !previous) return
    const text = restored ?? JSON.stringify(value)
    if ((diff || patch) && previous?.text === text) return { duplicate: true }
    this.remove(key)
    if (text.length > MAX_SNAPSHOT_CHARS) return
    const revision = ++this.revision
    if (!completed) {
      this.snapshots.set(key, { threadId, turnId, revision, text })
      this.chars += text.length
      while (this.chars > MAX_SNAPSHOT_CHARS || this.snapshots.size > MAX_SNAPSHOTS) {
        this.remove(this.snapshots.keys().next().value!)
      }
    }
    return { duplicate: false, previous, revision, text }
  }
}
