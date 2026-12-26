import { parseTurnDiff } from '../composables/turnDiff.js'
import { countFileChangeLines } from '../utils/fileChangeCounts.js'
import { row, type SseNotification } from '../utils/sseSnapshots.js'
import type { DeferredDiffStore } from './deferredDiffStore.js'

const INLINE_BUDGET = 192 * 1024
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
function project(threadId: string, sources: Source[], store: DeferredDiffStore): Map<Row, Row> {
  const replacements = new Map<Row, Row>()
  let bytes = 0
  for (const { record, turnDiff } of sources) {
    if (turnDiff) bytes += diffBytes(record.diff)
    else if (Array.isArray(record.changes)) {
      for (const change of record.changes) bytes += diffBytes(row(change)?.diff)
    }
  }
  if (bytes <= INLINE_BUDGET) return replacements

  // Keep small edits immediately readable beside a large file. A patch made
  // of many moderate edits still needs to fit the same overall budget.
  let smallBytes = 0
  const groups = sources.map(source => {
    const { record, turnDiff } = source
    let changes: unknown[] = []
    if (turnDiff && typeof record.diff === 'string') {
      const files = parseTurnDiff(record.diff)
      // The UI parser may skip unknown or incomplete blocks. Never discard
      // them in transit by replacing a partial parse with a summary.
      if (files.reduce((size, file) => size + file.diff.length, 0) === record.diff.length) changes = files
    } else if (Array.isArray(record.changes)) changes = record.changes
    const sizes = changes.map(change => diffBytes(row(change)?.diff))
    for (const size of sizes) if (size < SMALL_FILE_BUDGET) smallBytes += size
    return { ...source, changes, sizes, pending: new Map<number, Row & { diffRef: string }>() }
  })
  const minimum = smallBytes > INLINE_BUDGET ? 512 : SMALL_FILE_BUDGET
  for (const { turnId, itemId, turnDiff, changes, sizes, pending } of groups) {
    for (const [index, value] of changes.entries()) {
      if (sizes[index] < minimum) continue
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
  const replacement = project(threadId, [{ record, turnId, itemId, turnDiff }], store).get(record)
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
