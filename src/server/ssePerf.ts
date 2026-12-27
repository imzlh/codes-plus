import { row, type SseNotification } from '../utils/sseSnapshots.js'

// Neither method names nor item types from the upstream are safe to log
// verbatim. These lists also bound the map independently of stream length.
const METHODS = new Set([
  'account/rateLimits/updated', 'account/updated', 'app/list/updated', 'error', 'warning',
  'codes/appServer/exited', 'codes/appServer/restarted', 'codes/modelCatalog/changed',
  'codes/thread/activity', 'codes/thread/itemsChanged', 'hook/started', 'hook/completed',
  'item/agentMessage/delta', 'item/commandExecution/outputDelta', 'item/commandExecution/terminalInteraction',
  'item/fileChange/outputDelta', 'item/fileChange/patchUpdated', 'item/mcpToolCall/progress',
  'item/plan/delta', 'item/reasoning/summaryPartAdded', 'item/reasoning/summaryTextDelta',
  'model/rerouted', 'model/safetyBuffering/updated', 'model/verification', 'skills/changed',
  'server/request', 'server/request/resolved', 'serverRequest/resolved',
  'thread/started', 'thread/archived', 'thread/unarchived', 'thread/closed', 'thread/compacted',
  'thread/deleted', 'thread/reverted', 'thread/name/updated', 'thread/queue/changed',
  'thread/goal/updated', 'thread/goal/cleared', 'thread/settings/updated', 'thread/readState/changed',
  'thread/status/changed', 'thread/tokenUsage/updated', 'turn/started', 'turn/completed',
  'turn/diff/updated', 'turn/plan/updated',
])
const ITEMS = new Set([
  'agentMessage', 'userMessage', 'reasoning', 'plan', 'commandExecution', 'fileChange', 'turnDiff',
  'mcpToolCall', 'dynamicToolCall', 'functionCallOutput', 'collabAgentToolCall', 'subAgentActivity',
  'webSearch', 'imageView', 'imageGeneration', 'enteredReviewMode', 'exitedReviewMode',
  'contextCompaction', 'hookPrompt', 'sleep',
])

function category({ method, params }: SseNotification): string {
  if (method === 'item/started' || method === 'item/completed') {
    const type = row(row(params)?.item)?.type
    return method + '.' + (typeof type === 'string' && ITEMS.has(type) ? type : 'other')
  }
  return METHODS.has(method) ? method : 'other'
}

type Counts = { frames: number; bytes: number }
export type SseCloseReason = 'client' | 'server_close' | 'frame_or_byte_limit' | 'media_limit' | 'media_error'

function summarize(methods: Map<string, Counts>): string {
  const sorted = [...methods].sort((a, b) => b[1].bytes - a[1].bytes)
  const rest = sorted.splice(16)
  if (rest.length) sorted.push(['remaining', {
    frames: rest.reduce((total, [, count]) => total + count.frames, 0),
    bytes: rest.reduce((total, [, count]) => total + count.bytes, 0),
  }])
  return sorted.map(([name, { frames, bytes }]) => name + ':' + frames + '/' + bytes).join(',') || 'none'
}

/** One window per connection. Count at write time so queued frames land in
 * the window when the response accepts them, even when write returns false. */
export function createSsePerfWindow(log: (line: string) => void) {
  const snapshots = new WeakMap<SseNotification, string>()
  const methods = new Map<string, Counts>()
  let startedAt = Date.now()
  let scheduledFrames = 0
  let scheduledBytes = 0
  let framesOut = 0
  let applicationBytesOut = 0
  let second = 0
  let secondBytes = 0
  let peakSecondBytes = 0
  let media = 0

  function flush(reason: SseCloseReason | 'interval'): void {
    const now = Date.now()
    const queueOverflows = Number(reason === 'frame_or_byte_limit' || reason === 'media_limit')
    log(`[codex-api-sse] startedAt=${new Date(startedAt).toISOString()} windowMs=${now - startedAt} reason=${reason}`
      + ` framesOut=${framesOut} applicationBytesOut=${applicationBytesOut} peakSecondBytes=${peakSecondBytes}`
      + ` scheduledFrames=${scheduledFrames} scheduledBytes=${scheduledBytes} media=${media} queueOverflows=${queueOverflows}`
      + ` methods=${summarize(methods)}`)
    startedAt = now
    scheduledFrames = scheduledBytes = framesOut = applicationBytesOut = secondBytes = peakSecondBytes = media = 0
    methods.clear()
  }

  const timer = setInterval(() => flush('interval'), 60_000)
  timer.unref()
  return {
    // Snapshot deltas need not contain an item type. Keep the label here,
    // never on the wire. Batched plain deltas retain their own method name.
    noteSnapshot(encoded: SseNotification, source: SseNotification) {
      snapshots.set(encoded, category(source))
    },
    method(event: SseNotification) { return snapshots.get(event) ?? category(event) },
    queueMedia() { media++ },
    schedule(bytes: number) {
      scheduledFrames++
      scheduledBytes += bytes
    },
    write(method: string, bytes: number) {
      framesOut++
      applicationBytesOut += bytes
      const current = Math.floor((Date.now() - startedAt) / 1000)
      if (current !== second) {
        second = current
        secondBytes = 0
      }
      secondBytes += bytes
      peakSecondBytes = Math.max(peakSecondBytes, secondBytes)
      const stats = methods.get(method) ?? { frames: 0, bytes: 0 }
      stats.frames++
      stats.bytes += bytes
      methods.set(method, stats)
    },
    close(reason: SseCloseReason) {
      clearInterval(timer)
      flush(reason)
    },
  }
}
