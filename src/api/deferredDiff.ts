import type { UiFileChange } from '../types/codex'
import { mergeFileChangeDiff } from '../utils/mergeFileChangeDiff'
import { CodexApiError } from './codexErrors'
import { rpcCall } from './codexRpcClient'

const method = 'codes/diff/read'
const MAX_CHUNK_CHARS = 32 * 1024
const MAX_DIFF_CHARS = 32 * 1024 * 1024
const MAX_CACHED_CHARS = 16 * 1024 * 1024
const cache = new Map<string, string>()
let cachedChars = 0

type Progress = (received: number, total: number) => void
type Preview = (prefix: string) => void
type DiffChunk = { ref: string; offset: number; total: number; text: string }

// Cache only complete immutable versions in memory. In-flight reads belong
// to the viewer that started them, so closing it cancels just that read.
function remember(ref: string, text: string): void {
  if (text.length > MAX_CACHED_CHARS) return
  cachedChars += text.length - (cache.get(ref)?.length ?? 0)
  cache.delete(ref)
  cache.set(ref, text)
  while (cachedChars > MAX_CACHED_CHARS || cache.size > 32) {
    const oldest = cache.keys().next().value!
    cachedChars -= cache.get(oldest)!.length
    cache.delete(oldest)
  }
}

function invalidChunk(): CodexApiError {
  return new CodexApiError('Invalid or incomplete diff response', { method, code: 'invalid_response' })
}

async function readDiff(ref: string, signal: AbortSignal, progress?: Progress, firstChunk?: Preview): Promise<string> {
  if (typeof ref !== 'string' || !/^[a-f0-9]{64}$/u.test(ref)) throw invalidChunk()
  const cached = cache.get(ref)
  if (cached !== undefined) {
    remember(ref, cached)
    progress?.(cached.length, cached.length)
    return cached
  }

  const pieces: string[] = []
  let offset = 0
  let total: number | undefined
  do {
    signal.throwIfAborted()
    const chunk = await rpcCall<DiffChunk>(method, { ref, offset }, signal)
    signal.throwIfAborted()
    if (chunk?.ref !== ref || chunk.offset !== offset || !Number.isSafeInteger(chunk.total)
      || chunk.total <= 0 || chunk.total > MAX_DIFF_CHARS || (total !== undefined && total !== chunk.total)
      || typeof chunk.text !== 'string' || !chunk.text.length || chunk.text.length > MAX_CHUNK_CHARS
      || offset + chunk.text.length > chunk.total) throw invalidChunk()
    total = chunk.total
    pieces.push(chunk.text)
    offset += chunk.text.length
    progress?.(offset, total)
    if (chunk.offset === 0 && !signal.aborted) firstChunk?.(chunk.text)
  } while (offset < total)
  signal.throwIfAborted()
  const text = pieces.join('')
  remember(ref, text)
  return text
}

export async function loadFileChangeDiff(
  change: UiFileChange, signal: AbortSignal, onProgress?: Progress, onPreview?: Preview,
): Promise<string> {
  signal.throwIfAborted()
  // Freeze the list before awaiting RPC. A live update may replace a later
  // part while this version is still being read over a slow connection.
  const parts = change.diffParts?.map(({ diff, diffRef }) => ({ diff, diffRef })) ?? [change]
  let result = ''
  // Publish one bounded prefix on the first network response, including any
  // inline or cached edits that precede it. Never merge it into the final text.
  const preview = (chunk: string) => {
    if (!onPreview) return
    const prefix = result.length >= MAX_CHUNK_CHARS ? result : mergeFileChangeDiff(result, chunk)
    let end = Math.min(prefix.length, MAX_CHUNK_CHARS)
    if (end < prefix.length && prefix.codePointAt(end - 1)! > 0xffff) end--
    onPreview(prefix.slice(0, end))
    onPreview = undefined
  }
  for (const [index, { diff, diffRef }] of parts.entries()) {
    // Each part's size is unknown until its first response. Weight parts
    // equally so that progress never moves backwards between versions.
    const progress: Progress | undefined = parts.length === 1 ? onProgress
      : (received, total) => onProgress?.(index + received / total, parts.length)
    const text = diffRef === undefined ? diff : await readDiff(diffRef, signal, progress, onPreview && preview)
    if (diffRef === undefined) progress?.(1, 1)
    signal.throwIfAborted()
    result = mergeFileChangeDiff(result, text)
  }
  return result
}
