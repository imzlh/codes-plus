import { shallowReactive } from 'vue'
import { missingHttpStatus } from '../api/threadErrors'
import type { UiMessage, UiTurnError } from '../types/codex'

const storageKey = 'codes.goal-retry-links.v1'
const maxLinks = 256
type Link = [threadId: string, failed: string, resumed: string]

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_.-]{1,128}$/u.test(id)
}

function readLinks(): Link[] {
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(stored) && stored.length <= maxLinks && stored.every(row =>
      Array.isArray(row) && row.length === 3 && row.every(validId))) return stored
    window.sessionStorage.removeItem(storageKey)
  } catch { /* Storage can be disabled. */ }
  return []
}

// Tab-local display metadata only. Never infer ownership or retry work from a
// stored link. Diagnostics always come from the actual thread history.
export function createGoalRetryHistory() {
  const links = shallowReactive(new Map<string, Map<string, string>>())
  let saved = readLinks()
  function add([threadId, failed, resumed]: Link): boolean {
    const current = links.get(threadId)
    // Append in receipt order. Each successor must be a fresh turn, so a
    // malformed saved chain cannot create cycles or join two requests.
    if (failed === resumed || current?.has(failed) || current?.has(resumed)
      || current && [...current.values()].includes(resumed)) return false
    links.set(threadId, new Map(current).set(failed, resumed))
    return true
  }
  if (!saved.every(add)) {
    saved = []
    links.clear()
  }

  function save() {
    try {
      if (saved.length) window.sessionStorage.setItem(storageKey, JSON.stringify(saved))
      else window.sessionStorage.removeItem(storageKey)
    } catch { /* Keep the in-memory associations. */ }
  }

  // The persisted array and turn lookup are immutable snapshots. Streaming
  // assistant deltas change neither, so don't rescan the transcript per token.
  const cache = new WeakMap<UiMessage[], ReturnType<typeof project>>()
  function history(threadId: string, messages: UiMessage[], indices: Record<string, number> | undefined) {
    const turns = links.get(threadId)
    if (!turns || !indices) return
    const cached = cache.get(messages)
    if (cached?.turns === turns && cached.indices === indices) return cached
    const result = project(messages, turns, indices)
    cache.set(messages, result)
    return result
  }

  return {
    record(threadId: string, failed: string, resumed: string) {
      const row: Link = [threadId, failed, resumed]
      if (!row.every(validId) || !add(row)) return
      saved.push(row)
      if (saved.length > maxLinks) {
        const [oldId, oldTurn] = saved.shift()!
        const remaining = new Map(links.get(oldId))
        remaining.delete(oldTurn)
        if (remaining.size) links.set(oldId, remaining)
        else links.delete(oldId)
      }
      save()
    },
    forget(threadId: string) {
      if (!links.delete(threadId)) return
      saved = saved.filter(([id]) => id !== threadId)
      save()
    },
    retainBefore(threadId: string, before: string, indices: Record<string, number>) {
      const current = links.get(threadId)
      const cutoff = indices[before]
      if (!current || cutoff === undefined) return
      const retained = [...current].filter(([failed, resumed]) =>
        indices[failed] !== undefined && indices[resumed] !== undefined
        && indices[failed] < cutoff && indices[resumed] < cutoff)
      if (retained.length === current.size) return
      if (retained.length) links.set(threadId, new Map(retained))
      else links.delete(threadId)
      saved = saved.filter(([id, failed, resumed]) => id !== threadId
        || retained.some(([keepFailed, keepResumed]) => failed === keepFailed && resumed === keepResumed))
      save()
    },
    clear() {
      links.clear()
      saved = []
      save()
    },
    messages(threadId: string, messages: UiMessage[], indices?: Record<string, number>): UiMessage[] {
      return history(threadId, messages, indices)?.visible ?? messages
    },
    failure(threadId: string, messages: UiMessage[], indices: Record<string, number> | undefined,
      pending: { failedTurnId: string; failure: UiTurnError }): UiTurnError {
      return history(threadId, messages, indices)?.withDetails(pending.failedTurnId, pending.failure) ?? pending.failure
    },
  }
}

function project(messages: UiMessage[], turns: Map<string, string>, indices: Record<string, number>) {
  const earlier = new Map<string, string[]>()
  const rows = messages.filter(({ turnId, turnError: error }) => {
    if (!turnId || !error || error.willRetry || error.itemId || !turns.has(turnId)) return true
    let last = turnId
    // Only follow IDs actually present in the current history. A reverted
    // or partially loaded successor must never hide a retained failure.
    for (let next = turns.get(last); next && indices[next] > indices[last]; next = turns.get(last)) last = next
    if (last === turnId) return true
    const details = earlier.get(last) ?? []
    details.push([error.message, missingHttpStatus(error), error.additionalDetails].filter(Boolean).join('\n'))
    earlier.set(last, details)
    return false
  })
  const withDetails = (id: string, error: UiTurnError): UiTurnError => {
    const previousAttempts = earlier.get(id)
    return previousAttempts ? { ...error, previousAttempts } : error
  }
  const visible = earlier.size ? rows.map(row => {
    const error = row.turnError
    return row.turnId && error && !error.itemId && !error.willRetry && earlier.has(row.turnId)
      ? { ...row, turnError: withDetails(row.turnId, error) } : row
  }) : messages
  return { turns, indices, visible, withDetails }
}
