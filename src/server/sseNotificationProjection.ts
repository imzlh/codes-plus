import {
  MAX_SNAPSHOT_PARTS, SNAPSHOT_DELTA, SNAPSHOT_METHOD, SseSnapshots, row, textChecksum,
  type SnapshotPart, type SseNotification,
} from '../utils/sseSnapshots.js'
import { hiddenTurnItem, withoutPrivateFields } from './publicItem.js'
import { compactCommandActions } from './toolOutputProjection.js'

const unusedMethods = new Set([
  'rawResponseItem/completed', 'rawResponse/completed', 'item/reasoning/textDelta',
  'command/exec/outputDelta', 'process/outputDelta', 'thread/search/partial',
  'thread/sample/textDelta', 'thread/prediction/updated', 'mcpServer/event/stream/notification',
  'turn/moderationMetadata', 'fuzzyFileSearch/sessionUpdated',
])

export function projectBrowserNotification(event: SseNotification): SseNotification | null {
  const { method } = event
  if (unusedMethods.has(method) || method.startsWith('codex/event/') || method.startsWith('thread/realtime/')) return null
  if (method === 'app/list/updated') return { ...event, params: {} }
  const params = row(event.params)
  if (!params) return event
  // Process capture is separate from the command output displayed in chat.
  // The hook status line consumes run metadata, not the hook's output log.
  if (method === 'process/exited' && (params.stdout || params.stderr)) {
    return { ...event, params: { ...params, stdout: '', stderr: '' } }
  }
  if (method === 'hook/started' || method === 'hook/completed') {
    const run = row(params.run)
    if (run && Array.isArray(run.entries) && run.entries.length) {
      return { ...event, params: { ...params, run: { ...run, entries: [] } } }
    }
  }
  if (method === 'turn/started' || method === 'turn/completed') {
    const turn = row(params.turn)
    if (turn && Array.isArray(turn.items) && turn.items.length) {
      return { ...event, params: { ...params, turn: { ...turn, items: [], itemsView: 'notLoaded' } } }
    }
  }
  if (method === 'thread/started') {
    const thread = row(params.thread)
    if (thread && Array.isArray(thread.turns) && thread.turns.length) {
      const turnStatus = thread.turnStatus ?? row(thread.turns.at(-1))?.status
      return { ...event, params: { ...params, thread: { ...thread, turns: [], turnStatus } } }
    }
  }
  if (method === 'item/started' || method === 'item/completed') {
    const original = row(params.item)
    if (!original) return event
    if (hiddenTurnItem(original)) return null
    if (original.type === 'reasoning') {
      return { ...event, params: { ...params, item: { type: original.type, id: original.id } } }
    }
    const item = compactCommandActions(withoutPrivateFields(original))
    if (method === 'item/started' && item.type === 'fileChange' && Array.isArray(item.changes) && item.changes.length) {
      const changes = [{ path: row(item.changes[0])?.path }]
      return { ...event, params: { ...params, item: { ...item, changes } } }
    }
    if (item !== original) return { ...event, params: { ...params, item } }
  }
  return event
}

const MATCH_CHARS = 64
const LOOKAHEAD_CHARS = 4096

function snapshotParts(base: string, next: string): SnapshotPart[] | null {
  const parts: SnapshotPart[] = []
  let start = 0
  let cursor = 0
  let copied = 0
  while (cursor < next.length && start < base.length && parts.length < MAX_SNAPSHOT_PARTS - 3) {
    let match = 0
    while (start + match < base.length && base.charCodeAt(start + match) === next.charCodeAt(cursor + match)) match++
    if (match) {
      parts.push([start, match])
      copied += match
      cursor += match
      start += match
    }
    if (start === base.length || cursor === next.length) break

    const window = next.slice(cursor, cursor + LOOKAHEAD_CHARS)
    const end = Math.min(base.length, start + LOOKAHEAD_CHARS)
    let offset = -1
    let anchor = start
    while (anchor + MATCH_CHARS <= end) {
      offset = window.indexOf(base.slice(anchor, anchor + MATCH_CHARS))
      if (offset !== -1) break
      anchor += MATCH_CHARS
    }
    if (offset === -1) break
    if (offset) parts.push(window.slice(0, offset))
    start = anchor
    cursor += offset
  }
  let suffix = 0
  while (suffix < base.length - start && suffix < next.length - cursor
    && base.charCodeAt(base.length - suffix - 1) === next.charCodeAt(next.length - suffix - 1)) suffix++
  if (cursor < next.length - suffix) parts.push(next.slice(cursor, next.length - suffix))
  if (suffix) parts.push([base.length - suffix, suffix])
  return copied + suffix > 96 + parts.length * 16 ? parts : null
}

type ProjectionOptions = { reuseText?: boolean; reuseChangedText?: boolean }

export function createSseNotificationProjection(options?: ProjectionOptions) {
  const encode = createSseSnapshotEncoder(options)
  return (notification: SseNotification) => {
    const event = projectBrowserNotification(notification)
    return event && encode(event)
  }
}

/** Only encode after any asynchronous media projection has settled in order. */
export function createSseSnapshotEncoder(options?: ProjectionOptions) {
  const cache = new SseSnapshots(options?.reuseText)
  return (event: SseNotification): SseNotification | null => {
    const snapshot = cache.observe(event)
    if (!snapshot) return event
    if (snapshot.duplicate) return null
    const { previous, revision, text } = snapshot
    const metadata = { method: event.method, revision }
    if (previous) {
      // Never infer completeness from a byte count. A final answer may have
      // been edited, or this connection may have missed some of its text.
      if (previous.agent && event.method === 'item/completed') {
        const data = row(event.params)
        const item = row(data?.item)
        const body = item?.text
        if (item?.type === 'agentMessage' && typeof body === 'string' && body.length >= 128) {
          const streamedBody = previous.agent.body()
          if (body.length === previous.agent.length && body === streamedBody) {
            const reuse = { base: previous.revision, length: body.length, checksum: textChecksum(body) }
            return {
              method: SNAPSHOT_METHOD,
              params: { ...metadata, reuse, data: { ...data, item: { ...item, text: '' } } },
              atIso: event.atIso,
            }
          }

          // The final item can differ slightly from the text deltas already
          // shown to the browser (for example, a corrected final token). Keep
          // that correction relative to the streamed body instead of sending
          // the entire completed answer a second time. This wire extension is
          // separately negotiated so older clients retain the full snapshot.
          if (options?.reuseChangedText) {
            const parts = snapshotParts(streamedBody, body)
            if (parts) {
              const reuse = {
                base: previous.revision,
                sourceLength: streamedBody.length,
                sourceChecksum: textChecksum(streamedBody),
                length: body.length,
                checksum: textChecksum(body),
                parts,
              }
              const reused = {
                method: SNAPSHOT_METHOD,
                params: { ...metadata, reuse, data: { ...data, item: { ...item, text: '' } } },
                atIso: event.atIso,
              }
              const full = { method: SNAPSHOT_METHOD, params: { ...metadata, data }, atIso: event.atIso }
              if (Buffer.byteLength(JSON.stringify(reused)) < Buffer.byteLength(JSON.stringify(full))) return reused
            }
          }
        }
      }
      const parts = snapshotParts(previous.text, text)
      if (parts) {
        const update = { base: previous.revision, length: text.length, parts }
        if (Buffer.byteLength(JSON.stringify(update)) < Buffer.byteLength(text)) {
          return { method: SNAPSHOT_DELTA, params: { ...metadata, ...update }, atIso: event.atIso }
        }
      }
    }
    return { method: SNAPSHOT_METHOD, params: { ...metadata, data: event.params }, atIso: event.atIso }
  }
}
