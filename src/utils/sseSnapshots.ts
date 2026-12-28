export type SseNotification = { method: string; params: unknown; atIso: string }
export type SnapshotPart = string | [offset: number, length: number]

export const SNAPSHOT_METHOD = 'codes/snapshot'
export const SNAPSHOT_DELTA = 'codes/snapshotDelta'
export const MAX_SNAPSHOT_CHARS = 8 * 1024 * 1024
export const MAX_SNAPSHOT_PARTS = 128
const MAX_SNAPSHOTS = 32
// Keep the separate stream accumulator bounded per item and per connection.
// The completed item is held in snapshots too, so this is an additional budget.
const MAX_AGENT_CHARS = MAX_SNAPSHOT_CHARS / 2
// Let one long answer use the full aggregate accumulator allowance. A much
// smaller item cap caused a sharp bandwidth cliff at 512 KiB: the stream had
// already delivered the text, then completion resent the entire answer.
const MAX_AGENT_CHARS_PER_ITEM = MAX_AGENT_CHARS

// Retain bounded blocks, not an array entry per token. Joining only the new
// pieces avoids repeatedly copying the whole prefix of a long message.
class AgentText {
  private readonly blocks: string[] = []
  private readonly pieces: string[] = []
  length = 0

  append(text: string): void {
    this.length += text.length
    this.pieces.push(text)
    if (this.pieces.length === 256) {
      this.blocks.push(this.pieces.join(''))
      this.pieces.length = 0
    }
  }

  body(): string {
    return this.blocks.concat(this.pieces).join('')
  }
}

type Snapshot = { threadId: string; turnId: string; revision: number; text: string; agent?: AgentText }
type Update = { duplicate: true } | { duplicate: false; previous?: Snapshot; revision: number; text: string }

export function row(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

// Detect a stale or incomplete replay even when its UTF-16 length matches.
export function textChecksum(text: string): number {
  let checksum = 0x811c9dc5
  for (let i = 0; i < text.length; i++) checksum = Math.imul(checksum ^ text.charCodeAt(i), 0x01000193)
  return checksum >>> 0
}

export class SseSnapshots {
  private readonly snapshots = new Map<string, Snapshot>()
  private revision = 0
  private chars = 0
  private agentChars = 0

  constructor(private readonly reuseText = false) {}

  find(revision: number): string | undefined {
    for (const snapshot of this.snapshots.values()) {
      if (snapshot.revision === revision) return snapshot.text
    }
  }

  private remove(key: string): void {
    const snapshot = this.snapshots.get(key)
    if (!snapshot) return
    this.chars -= snapshot.text.length
    if (snapshot.agent) this.agentChars -= snapshot.agent.length
    this.snapshots.delete(key)
  }

  private trimAgentText(): void {
    while (this.agentChars > MAX_AGENT_CHARS) {
      let dropped = false
      for (const snapshot of this.snapshots.values()) {
        if (!snapshot.agent) continue
        this.agentChars -= snapshot.agent.length
        delete snapshot.agent
        dropped = true
        break
      }
      if (!dropped) return
    }
  }

  observe({ method, params }: SseNotification, restored?: string): Update | undefined {
    if (method === 'codes/appServer/restarted' || method === 'codes/appServer/exited') {
      this.snapshots.clear()
      this.chars = this.agentChars = 0
      return
    }
    const value = row(params)
    const threadId = value?.threadId
    if (!value || typeof threadId !== 'string' || !threadId) return
    if (method === 'thread/reverted') {
      // Invalidate tentative text without changing the snapshot revision
      // sequence for a connection which did not opt into text references.
      for (const [key, snapshot] of this.snapshots) if (snapshot.threadId === threadId) this.remove(key)
      return
    }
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
    const append = this.reuseText && method === 'item/agentMessage/delta'
    if (!diff && !patch && !item && !queue && !append) return
    const turnId = queue ? '' : value.turnId
    const itemId = patch || append ? value.itemId : item ? item.id : ''
    if (typeof turnId !== 'string' || (!queue && !turnId) || typeof itemId !== 'string' || ((patch || item || append) && !itemId)) return
    const key = JSON.stringify([threadId, turnId, itemId])
    const previous = this.snapshots.get(key)
    if (append) {
      const agent = previous?.agent
      const delta = value.delta
      if (!agent || typeof delta !== 'string' || !delta) return
      if (agent.length + delta.length > MAX_AGENT_CHARS_PER_ITEM) {
        this.agentChars -= agent.length
        delete previous.agent
      } else {
        agent.append(delta)
        this.agentChars += delta.length
        this.trimAgentText()
      }
      return
    }
    const completed = method === 'item/completed'
    if (completed && !previous) return
    const text = restored ?? JSON.stringify(value)
    if ((diff || patch) && previous?.text === text) return { duplicate: true }
    this.remove(key)
    if (text.length > MAX_SNAPSHOT_CHARS) return
    const revision = ++this.revision
    if (!completed) {
      const snapshot: Snapshot = { threadId, turnId, revision, text }
      if (this.reuseText && item?.type === 'agentMessage' && typeof item.text === 'string'
        && item.text.length <= MAX_AGENT_CHARS_PER_ITEM) {
        snapshot.agent = new AgentText()
        snapshot.agent.append(item.text)
        this.agentChars += item.text.length
      }
      this.snapshots.set(key, snapshot)
      this.chars += text.length
      while (this.chars > MAX_SNAPSHOT_CHARS || this.snapshots.size > MAX_SNAPSHOTS) {
        this.remove(this.snapshots.keys().next().value!)
      }
      this.trimAgentText()
    }
    return { duplicate: false, previous, revision, text }
  }
}
