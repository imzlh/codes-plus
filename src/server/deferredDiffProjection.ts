import { parseTurnDiff } from '../composables/turnDiff.js'
import { countFileChangeLines } from '../utils/fileChangeCounts.js'
import { row, type SseNotification } from '../utils/sseSnapshots.js'
import type { DeferredDiffStore } from './deferredDiffStore.js'

const HISTORY_INLINE_BUDGET = 192 * 1024
const LIVE_INLINE_BUDGET = 16 * 1024
const SMALL_FILE_BUDGET = 16 * 1024
type Row = Record<string, unknown>
type Source = { record: Row; turnId: string; itemId: string; turnDiff: boolean }

function id(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
}

function diffBytes(value: unknown): number {
  return typeof value === 'string' ? Buffer.byteLength(value) : 0
}

/** Budget a whole event or history page, rather than each file independently. */
function project(
  threadId: string,
  sources: Source[],
  store: DeferredDiffStore,
  budget = HISTORY_INLINE_BUDGET,
): Map<Row, Row> {
  const replacements = new Map<Row, Row>()
  let bytes = 0
  for (const { record, turnDiff } of sources) {
    if (turnDiff) bytes += diffBytes(record.diff)
    else if (Array.isArray(record.changes)) {
      for (const change of record.changes) bytes += diffBytes(row(change)?.diff)
    }
  }
  if (bytes <= budget) return replacements

  // Keep small edits immediately readable beside a large file. A patch made
  // of many moderate edits still needs to fit the same overall budget.
  let smallBytes = 0
  const groups = sources.map(source => {
    const { record, turnDiff } = source
    let changes: unknown[] = []
    if (turnDiff && typeof record.diff === 'string') {
      const diff = record.diff
      let start = diff.search(/^diff --git /mu)
      if (start < 0 && /^--- .+\r?\n\+\+\+ /u.test(diff)) start = 0
      const body = start > 0 ? diff.slice(start) : diff
      const files = parseTurnDiff(body)
      // The UI parser may skip unknown or incomplete blocks. Never discard
      // them in transit by replacing a partial parse with a summary. A
      // leading preamble stays attached to the first real file.
      if (files.reduce((size, file) => size + file.diff.length, 0) === body.length) {
        changes = files
        if (start > 0 && files.length) {
          files[0].diff = diff.slice(0, start) + files[0].diff
        }
      }
    } else if (Array.isArray(record.changes)) changes = record.changes
    const sizes = changes.map(change => diffBytes(row(change)?.diff))
    for (const size of sizes) if (size < SMALL_FILE_BUDGET) smallBytes += size
    return { ...source, changes, sizes, pending: new Map<number, Row & { diffRef: string }>() }
  })
  const selectedSmall = new Set<string>()
  if (budget === LIVE_INLINE_BUDGET && smallBytes > budget) {
    let excess = smallBytes - budget
    const candidates = groups.flatMap((group, groupIndex) => group.sizes
      .map((size, index) => ({ groupIndex, index, size }))
      .filter(candidate => candidate.size > 0 && candidate.size < SMALL_FILE_BUDGET))
      .sort((first, second) => second.size - first.size || second.groupIndex - first.groupIndex || second.index - first.index)
    for (const candidate of candidates) {
      selectedSmall.add(candidate.groupIndex + ':' + candidate.index)
      excess -= candidate.size
      if (excess <= 0) break
    }
  }
  const effectiveMinimum = budget === LIVE_INLINE_BUDGET
    ? SMALL_FILE_BUDGET
    : smallBytes > budget ? 512 : SMALL_FILE_BUDGET
  for (const [groupIndex, group] of groups.entries()) {
    const { turnId, itemId, turnDiff, changes, sizes, pending } = group
    for (const [index, value] of changes.entries()) {
      if (budget === LIVE_INLINE_BUDGET) {
        if (sizes[index] < effectiveMinimum && !selectedSmall.has(groupIndex + ':' + index)) continue
      } else if (sizes[index] < effectiveMinimum) continue
      const change = row(value)
      if (!change || !id(change.path) || typeof change.diff !== 'string' || !change.diff.trim()) continue
      const operation = turnDiff ? change.operation : row(change.kind)?.type
      if (operation !== 'add' && operation !== 'delete' && operation !== 'update') continue
      const scope = JSON.stringify([itemId, change.path, index])
      const diffRef = store.put(threadId, turnId, scope, change.diff)
      if (!diffRef) continue
      const counts = turnDiff ? undefined : countFileChangeLines(change.diff, operation)
      pending.set(index, { ...change, ...counts, diff: '', diffRef })
    }
  }

  // A large page may exceed the cache. An evicted or refused file stays
  // inline; never advertise a reference that's already unavailable.
  for (const { record, turnDiff, changes, pending } of groups) {
    let projected: unknown[] | undefined
    for (const [index, candidate] of pending) {
      if (!store.has(candidate.diffRef)) continue
      projected ??= changes.slice()
      projected[index] = candidate
    }
    if (!projected) continue
    replacements.set(record, turnDiff
      ? { ...record, diff: '', fileChanges: projected }
      : { ...record, changes: projected })
  }
  return replacements
}

export function projectDiffNotification(notification: SseNotification, store: DeferredDiffStore): SseNotification {
  const { method } = notification
  if (method !== 'turn/diff/updated' && method !== 'item/fileChange/patchUpdated' && method !== 'item/completed') return notification
  const params = row(notification.params)
  if (!params || !id(params.threadId) || !id(params.turnId)) return notification
  const { threadId, turnId } = params
  const completed = method === 'item/completed'
  const record = completed ? row(params.item) : params
  if (!record || (completed && record.type !== 'fileChange')) return notification
  const turnDiff = method === 'turn/diff/updated'
  const itemId = turnDiff ? turnId + ':diff' : completed ? record.id : params.itemId
  if (!id(itemId)) return notification
  const replacement = project(threadId, [{ record, turnId, itemId, turnDiff }], store,
    LIVE_INLINE_BUDGET).get(record)
  if (!replacement) return notification
  return { ...notification, params: completed ? { ...params, item: replacement } : replacement }
}

export function projectDiffPage(page: unknown, store: DeferredDiffStore): unknown {
  const response = row(page)
  const thread = row(response?.thread)
  if (!thread || !id(thread.id) || !Array.isArray(thread.turns)) return page
  const sources: Source[] = []
  for (const entry of thread.turns) {
    const turn = row(entry)
    if (!turn || !id(turn.id)) continue
    if (typeof turn.diff === 'string') sources.push({ record: turn, turnId: turn.id, itemId: turn.id + ':diff', turnDiff: true })
    if (!Array.isArray(turn.items)) continue
    for (const value of turn.items) {
      const item = row(value)
      if (!item || !id(item.id) || (item.type !== 'fileChange' && item.type !== 'turnDiff')) continue
      sources.push({ record: item, turnId: turn.id, itemId: item.id, turnDiff: item.type === 'turnDiff' })
    }
  }
  const replacements = project(thread.id, sources, store)
  if (!replacements.size) return page
  const turns = thread.turns.map((entry: Row) => {
    const turn = replacements.get(entry) ?? entry
    if (!Array.isArray(turn?.items) || !turn.items.some(item => replacements.has(item))) return turn
    return { ...turn, items: turn.items.map((item: Row) => replacements.get(item) ?? item) }
  })
  return { ...response, thread: { ...thread, turns } }
}
