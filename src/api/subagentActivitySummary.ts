import { rpcCall } from './codexRpcClient'

type LatestTurn = { id?: unknown }
type LatestTurnsResponse = { data?: unknown }
type MetadataResponse = { data?: unknown }

export type SubagentActivitySummary = {
  commandCount: number
  editedFileCount: number
}

const SUMMARY_LIMIT = 128
const CACHE_LIMIT = 256
const FAILED_CACHE_TTL_MS = 60_000
const summaryCache = new Map<string, { promise: Promise<SubagentActivitySummary | null>; expiresAt: number }>()

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readTurnId(value: unknown): string {
  const data = record(value)?.data
  if (!Array.isArray(data)) return ''
  for (const candidate of data.slice(0, 1)) {
    const id = record(candidate)?.id
    if (typeof id === 'string' && id.trim()) return id.trim()
  }
  return ''
}

function projectSummary(value: unknown): SubagentActivitySummary | null {
  const data = record(value)?.data
  if (!Array.isArray(data)) return null
  let commandCount = 0
  const editedFiles = new Set<string>()
  for (const entryValue of data.slice(0, SUMMARY_LIMIT)) {
    const entry = record(entryValue)
    const metadata = record(entry?.record)
    if (!metadata) continue
    if (metadata.type === 'command') {
      commandCount += 1
      continue
    }
    if (metadata.type !== 'fileEdits' || !Array.isArray(metadata.files)) continue
    for (const fileValue of metadata.files.slice(0, SUMMARY_LIMIT)) {
      const path = record(fileValue)?.path
      if (typeof path === 'string' && path.trim()) editedFiles.add(path.trim().slice(0, 512))
    }
  }
  return { commandCount, editedFileCount: editedFiles.size }
}

async function readSummary(threadId: string): Promise<SubagentActivitySummary | null> {
  const turns = await rpcCall<LatestTurnsResponse>('thread/turns/list', {
    threadId,
    limit: 1,
    sortDirection: 'desc',
    itemsView: 'notLoaded',
  })
  const turnId = readTurnId(turns)
  if (!turnId) return null

  // The metadata API returns compact typed markers, never command output, diffs,
  // prompts, or assistant text. Keep it scoped to one completed turn and bounded.
  const metadata = await rpcCall<MetadataResponse>('thread/metadata/list', {
    threadId,
    turnId,
    limit: SUMMARY_LIMIT,
  })
  return projectSummary(metadata)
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
