// A partial batch waits at most 32 ms. Full batches and control events go
// straight to the stream, whose writer handles backpressure.
const FLUSH_INTERVAL_MS = 32
// Encoded delta content only, excluding JSON quotes and the SSE envelope.
export const MAX_SSE_DELTA_BYTES = 3 * 1024
const deltaMethods = new Set([
  'item/agentMessage/delta',
  'item/commandExecution/outputDelta',
  'item/fileChange/outputDelta',
  'item/plan/delta',
  'item/reasoning/summaryTextDelta',
])

type Notification = { method: string; params: unknown; atIso: string }
type Pending = {
  event: Notification
  key: string
  params: Record<string, unknown>
  chunks: string[]
  bytes: number
}

function hasId(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0
}

function deltaPrefix(value: string, start: number, limit: number) {
  let end = start
  let bytes = 0
  while (end < value.length) {
    const code = value.codePointAt(end)!
    let size = 1
    if (code === 34 || code === 92) size = 2
    else if (code < 32) size = code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6
    else if (code >= 0xd800 && code <= 0xdfff) size = 6 // JSON escapes lone surrogates.
    else if (code > 0xffff) size = 4
    else if (code >= 0x800) size = 3
    else if (code >= 0x80) size = 2
    if (bytes + size > limit) break
    bytes += size
    end += code > 0xffff ? 2 : 1
  }
  return { end, bytes }
}

function batchableDelta(event: Notification) {
  if (!deltaMethods.has(event.method) || !event.params || typeof event.params !== 'object') return null
  const params = event.params as Record<string, unknown>
  const { delta, outputDeferred, ...metadata } = params
  if (typeof delta !== 'string' || (!delta && outputDeferred !== true)) return null
  if (!hasId(params.threadId ?? params.thread_id ?? params.conversationId ?? params.conversation_id)
    || !hasId(params.turnId ?? params.turn_id) || !hasId(params.itemId ?? params.item_id)) return null
  return { key: JSON.stringify(metadata), delta, metadata, outputDeferred: outputDeferred === true }
}

export function createSseNotificationBatch(send: (event: Notification) => void) {
  let pending: Pending | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false

  function flush(outputDeferred = false): void {
    if (!pending) return
    clearTimeout(timer)
    timer = undefined
    const batch = pending
    pending = null
    send({
      ...batch.event,
      params: {
        ...batch.params,
        delta: batch.chunks.join(''),
        ...(outputDeferred ? { outputDeferred: true } : {}),
      },
    })
  }

  function enqueue(event: Notification): void {
    if (closed) return
    const next = batchableDelta(event)
    if (pending && (!next || pending.event.method !== event.method || pending.key !== next.key)) flush()
    if (closed) return
    if (!next) return send(event)

    // Consume one frame at a time: writing may close a backpressured stream.
    let start = 0
    do {
      pending ??= { event, key: next.key, params: next.metadata, chunks: [], bytes: 0 }
      const { end, bytes } = deltaPrefix(next.delta, start, MAX_SSE_DELTA_BYTES - pending.bytes)
      pending.chunks.push(next.delta.slice(start, end))
      pending.bytes += bytes
      const last = end === next.delta.length
      if (!last || pending.bytes === MAX_SSE_DELTA_BYTES || next.outputDeferred) {
        flush(last && next.outputDeferred)
      } else if (!timer) {
        timer = setTimeout(flush, FLUSH_INTERVAL_MS)
        timer.unref()
      }
      start = end
    } while (!closed && start < next.delta.length)
  }

  function close(): void {
    closed = true
    clearTimeout(timer)
    pending = null
  }

  return { enqueue, flush, close }
}
