const FLUSH_INTERVAL_MS = 32
const MAX_DELTA_BYTES = 4 * 1024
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
  outputDeferred: boolean
}

function hasId(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0
}

function batchableDelta(event: Notification) {
  if (!deltaMethods.has(event.method) || !event.params || typeof event.params !== 'object') return null
  const params = event.params as Record<string, unknown>
  const { delta, outputDeferred, ...metadata } = params
  if (typeof delta !== 'string' || (!delta && outputDeferred !== true) || delta.length > MAX_DELTA_BYTES) return null
  if (!hasId(params.threadId ?? params.thread_id ?? params.conversationId ?? params.conversation_id)
    || !hasId(params.turnId ?? params.turn_id) || !hasId(params.itemId ?? params.item_id)) return null
  const bytes = Buffer.byteLength(JSON.stringify(delta)) - 2
  if (bytes > MAX_DELTA_BYTES) return null
  return { key: JSON.stringify(metadata), delta, bytes, params, outputDeferred: outputDeferred === true }
}

export function createSseNotificationBatch(send: (event: Notification) => void) {
  let pending: Pending | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false

  function flush(): void {
    if (!pending) return
    clearTimeout(timer)
    const batch = pending
    pending = null
    if (batch.chunks.length === 1) return send(batch.event)
    send({
      ...batch.event,
      params: {
        ...batch.params,
        delta: batch.chunks.join(''),
        ...(batch.outputDeferred ? { outputDeferred: true } : {}),
      },
    })
  }

  function enqueue(event: Notification): void {
    const next = batchableDelta(event)
    if (pending && (!next || pending.event.method !== event.method || pending.key !== next.key
      || pending.bytes + next.bytes > MAX_DELTA_BYTES)) flush()
    if (closed) return
    if (!next) return send(event)
    if (!pending) {
      pending = { event, key: next.key, params: next.params, chunks: [], bytes: 0, outputDeferred: false }
      timer = setTimeout(flush, FLUSH_INTERVAL_MS)
      timer.unref()
    }
    pending.chunks.push(next.delta)
    pending.bytes += next.bytes
    pending.outputDeferred ||= next.outputDeferred
    if (pending.bytes === MAX_DELTA_BYTES || next.outputDeferred) flush()
  }

  function close(): void {
    closed = true
    clearTimeout(timer)
    pending = null
  }

  return { enqueue, flush, close }
}
