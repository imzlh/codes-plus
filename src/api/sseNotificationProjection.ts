import {
  MAX_SNAPSHOT_CHARS, MAX_SNAPSHOT_PARTS, SNAPSHOT_DELTA, SNAPSHOT_METHOD, SseSnapshots, row, textChecksum,
  type SseNotification,
} from '../utils/sseSnapshots'

function restoreSnapshot(cache: SseSnapshots, params: unknown): string | null {
  const delta = row(params)
  if (!delta || typeof delta.base !== 'number' || typeof delta.length !== 'number'
    || !Number.isInteger(delta.length) || delta.length < 0 || delta.length > MAX_SNAPSHOT_CHARS
    || !Array.isArray(delta.parts) || delta.parts.length > MAX_SNAPSHOT_PARTS) return null
  const base = cache.find(delta.base)
  if (base === undefined) return null
  const chunks: string[] = []
  let length = 0
  for (const part of delta.parts) {
    if (typeof part === 'string') {
      chunks.push(part)
      length += part.length
    } else {
      if (!Array.isArray(part) || part.length !== 2) return null
      const [offset, count] = part
      if (!Number.isInteger(offset) || !Number.isInteger(count) || offset < 0 || count <= 0 || offset + count > base.length) return null
      length += count
      chunks.push(base.slice(offset, offset + count))
    }
    if (length > delta.length) return null
  }
  return length === delta.length ? chunks.join('') : null
}

export function createSseNotificationDecoder() {
  const cache = new SseSnapshots(true)
  return (notification: SseNotification): SseNotification | null => {
    if (notification.method !== SNAPSHOT_METHOD && notification.method !== SNAPSHOT_DELTA) {
      cache.observe(notification)
      return notification
    }
    const frame = row(notification.params)
    if (typeof frame?.method !== 'string' || typeof frame.revision !== 'number') return null
    const text = notification.method === SNAPSHOT_METHOD ? undefined : restoreSnapshot(cache, frame)
    if (text === null) return null
    try {
      const event = { method: frame.method, params: text === undefined ? frame.data : JSON.parse(text), atIso: notification.atIso }
      const snapshot = cache.observe(event, text)
      if (!snapshot || snapshot.duplicate || snapshot.revision !== frame.revision) return null
      if (frame.reuse !== undefined) {
        const reuse = row(frame.reuse)
        const data = row(event.params)
        const item = row(data?.item)
        const previous = snapshot.previous
        if (text !== undefined || event.method !== 'item/completed' || item?.type !== 'agentMessage' || item.text !== ''
          || !previous?.agent || previous.revision !== reuse?.base || previous.agent.length !== reuse.length) return null
        const body = previous.agent.body()
        if (textChecksum(body) !== reuse.checksum) return null
        return { ...event, params: { ...data, item: { ...item, text: body } } }
      }
      return text === undefined || snapshot.previous?.revision === frame.base ? event : null
    } catch {
      return null
    }
  }
}
