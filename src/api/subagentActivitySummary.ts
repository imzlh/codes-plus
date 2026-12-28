import { rpcCall } from './codexRpcClient'

export type SubagentActivitySummary = {
  callCount: number
  exploredCallCount: number
  ranCommandCount: number
}

export type SubagentActivitySummaryPart =
  | { key: 'Explored files' }
  | { key: 'Ran {count} commands'; count: number }

/** Match Codex's compact multi-command activity row without fabricating partial summaries. */
export function subagentActivitySummaryParts(summary: SubagentActivitySummary | null): SubagentActivitySummaryPart[] {
  if (!summary || summary.callCount <= 1
    || summary.exploredCallCount + summary.ranCommandCount !== summary.callCount) return []
  return [
    ...(summary.exploredCallCount > 0 ? [{ key: 'Explored files' as const }] : []),
    ...(summary.ranCommandCount > 0 ? [{ key: 'Ran {count} commands' as const, count: summary.ranCommandCount }] : []),
  ]
}

const CACHE_LIMIT = 256
const FAILED_CACHE_TTL_MS = 60_000
const summaryCache = new Map<string, { promise: Promise<SubagentActivitySummary | null>; expiresAt: number }>()

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function projectSummary(value: unknown): SubagentActivitySummary | null {
  const raw = record(value)
  if (!raw || !Number.isSafeInteger(raw.callCount) || !Number.isSafeInteger(raw.exploredCallCount)
    || !Number.isSafeInteger(raw.ranCommandCount)) return null
  const callCount = raw.callCount as number
  const exploredCallCount = raw.exploredCallCount as number
  const ranCommandCount = raw.ranCommandCount as number
  if (callCount < 0 || exploredCallCount < 0 || ranCommandCount < 0
    || exploredCallCount + ranCommandCount > callCount) return null
  return { callCount, exploredCallCount, ranCommandCount }
}

async function readSummary(threadId: string): Promise<SubagentActivitySummary | null> {
  // The bridge projects the latest turn's command metadata before returning.
  // Raw command text and output stay on the local app-server connection.
  const result = await rpcCall<unknown>('codes/thread/subagentActivitySummary', { threadId })
  return projectSummary(result)
}

/**
 * Lazily fetch compact child activity after the parent disclosure is opened.
 * Cache by parent action and child id: reopening the same disclosure is free,
 * while a later delegation action for the same child can load its new turn.
 */
export function readSubagentActivitySummary(ownerKey: string, threadId: string): Promise<SubagentActivitySummary | null> {
  const owner = ownerKey.trim()
  const id = threadId.trim()
  if (!owner || !id) return Promise.resolve(null)
  const key = owner + '\u0000' + id
  const cached = summaryCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.promise
  const request = readSummary(id).catch(() => {
    const current = summaryCache.get(key)
    if (current?.promise === request) current.expiresAt = Date.now() + FAILED_CACHE_TTL_MS
    return null
  })
  summaryCache.set(key, { promise: request, expiresAt: Number.POSITIVE_INFINITY })
  if (summaryCache.size > CACHE_LIMIT) {
    const oldest = summaryCache.keys().next().value
    if (oldest !== undefined) summaryCache.delete(oldest)
  }
  return request
}

/** Tests and explicit account/runtime changes can drop stale summaries. */
export function clearSubagentActivitySummaryCache(): void {
  summaryCache.clear()
}
