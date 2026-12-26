import type { RpcNotification } from '../api/codexRpcClient'

const MAX_BATCH_CHARS = 64 * 1024
const BATCHABLE_METHODS = new Set([
  'item/agentMessage/delta',
  'item/commandExecution/outputDelta',
  'item/reasoning/summaryTextDelta',
])

type PendingDelta = {
  event: RpcNotification
  params: Record<string, unknown>
  key: string
  chunks: string[]
  size: number
  outputDeferred: boolean
}

export function createNotificationBatch(apply: (event: RpcNotification) => void) {
  let pending: PendingDelta[] = []
  let pendingChars = 0
  let frame: number | null = null

  function readString(value: unknown): string {
    return typeof value === 'string' ? value : ''
  }

  function keyFor(params: Record<string, unknown>, method: string): string {
    const threadId = readString(params.threadId) || readString(params.thread_id)
      || readString(params.conversationId) || readString(params.conversation_id)
    const turnId = readString(params.turnId) || readString(params.turn_id)
    const item = params.item && typeof params.item === 'object' && !Array.isArray(params.item)
      ? params.item as Record<string, unknown> : null
    const itemId = readString(params.itemId) || readString(params.item_id) || readString(item?.id)
    const summaryIndex = params.summaryIndex ?? params.summary_index ?? ''
    const phase = method === 'item/agentMessage/delta' ? readString(params.phase) : ''
    return [method, threadId, turnId, itemId, String(summaryIndex), phase].join('\\u0000')
  }

  function cancelFrame(): void {
    if (frame === null || typeof window === 'undefined') return
    window.cancelAnimationFrame?.(frame)
    frame = null
  }

  function discard(): void {
    cancelFrame()
    pending = []
    pendingChars = 0
  }

  function flush(): void {
    if (pending.length === 0) return
    cancelFrame()
    const batch = pending
    pending = []
    pendingChars = 0
    for (const entry of batch) {
      const delta = entry.chunks.join('')
      apply(entry.chunks.length === 1 && !entry.outputDeferred
        ? entry.event
        : {
            ...entry.event,
            params: {
              ...entry.params,
              delta,
              ...(entry.outputDeferred ? { outputDeferred: true } : {}),
            },
          })
    }
  }

  function schedule(): void {
    if (frame !== null || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return
    const nextFrame = window.requestAnimationFrame(() => {
      if (frame === nextFrame) flush()
    })
    frame = nextFrame
  }

  function enqueue(event: RpcNotification): boolean {
    if (!BATCHABLE_METHODS.has(event.method)) return false
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return false
    const params = event.params && typeof event.params === 'object' && !Array.isArray(event.params)
      ? event.params as Record<string, unknown> : null
    const delta = params?.delta
    const outputDeferred = params?.outputDeferred === true
    if (!params || typeof delta !== 'string' || (!delta && !outputDeferred) || delta.length >= MAX_BATCH_CHARS) return false
    const key = keyFor(params, event.method)
    const parts = key.split('\\u0000')
    if (!parts[1] || !parts[2] || !parts[3]) return false

    const previous = pending.at(-1)
    if (previous && previous.key === key && previous.size + delta.length <= MAX_BATCH_CHARS) {
      if (delta) previous.chunks.push(delta)
      previous.size += delta.length
      previous.outputDeferred ||= outputDeferred
    } else {
      pending.push({ event, params, key, chunks: delta ? [delta] : [], size: delta.length, outputDeferred })
    }
    pendingChars += delta.length
    schedule()
    if (pendingChars >= MAX_BATCH_CHARS) flush()
    return true
  }

  return { enqueue, flush, discard }
}
