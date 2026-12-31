import { shallowReactive } from 'vue'
import { missingHttpStatus } from '../api/threadErrors'
import type { UiMessage, UiTurnError } from '../types/codex'
import { MAX_GOAL_RETRY_LINKS, normalizeGoalRetryLinks, type GoalRetryLink } from '../types/goalRetryLinks'

const storageKey = 'codes.goal-retry-links.v2'
const unverifiedStorageKey = 'codes.goal-retry-links.v1'
const maxLinks = MAX_GOAL_RETRY_LINKS
type Link = [threadId: string, failed: string, resumed: string]

function validId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_.-]{1,128}$/u.test(id)
}

function readLinks(): Link[] {
  try {
    // Previous releases inferred native successors from the next turn/output.
    // Those associations cannot be promoted to verified bridge provenance.
    window.sessionStorage.removeItem(unverifiedStorageKey)
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(stored) && stored.length <= maxLinks && stored.every(row =>
      Array.isArray(row) && row.length === 3 && row.every(validId))) return stored
    window.sessionStorage.removeItem(storageKey)
  } catch { /* Storage can be disabled. */ }
  return []
}

// Display metadata only. Session storage caches verified bridge confirmations
// through a reload. Neither source authorizes retry work; diagnostics always
// come from the actual thread history.
export function createGoalRetryHistory() {
  const links = shallowReactive(new Map<string, Map<string, string>>())
  let saved = readLinks()
  const restored = new Map<string, GoalRetryLink[]>()
  for (const [threadId, failedTurnId, resumedTurnId] of saved) {
    const rows = restored.get(threadId) ?? []
    rows.push({ failedTurnId, resumedTurnId })
    restored.set(threadId, rows)
  }
  if ([...restored.values()].some(rows => normalizeGoalRetryLinks(rows) === undefined)) {
    saved = []
  } else {
    for (const [threadId, rows] of restored) {
      links.set(threadId, new Map(rows.map(({ failedTurnId, resumedTurnId }) => [failedTurnId, resumedTurnId])))
    }
  }

  function save() {
    try {
      if (saved.length) window.sessionStorage.setItem(storageKey, JSON.stringify(saved))
      else window.sessionStorage.removeItem(storageKey)
    } catch { /* Keep the in-memory associations. */ }
  }

  function merge(threadId: string, value: unknown): void {
    if (!validId(threadId)) return
    const incoming = normalizeGoalRetryLinks(value)
    if (!incoming?.length) return
    const current = links.get(threadId)
    const additions = incoming.filter(({ failedTurnId, resumedTurnId }) => current?.get(failedTurnId) !== resumedTurnId)
    if (!additions.length) return
    // Each source is bounded separately. Validate their complete union before
    // evicting old entries; dropping entries first could conceal a conflict or
    // cycle, while applying the wire limit here would reject every new link
    // once the tab reaches capacity.
    const combined = new Map(current)
    const previous = new Map([...combined].map(([failed, resumed]) => [resumed, failed]))
    for (const { failedTurnId, resumedTurnId } of additions) {
      if ((combined.has(failedTurnId) && combined.get(failedTurnId) !== resumedTurnId)
        || (previous.has(resumedTurnId) && previous.get(resumedTurnId) !== failedTurnId)) return
      combined.set(failedTurnId, resumedTurnId)
      previous.set(resumedTurnId, failedTurnId)
    }
    for (const { failedTurnId } of additions) {
      const visited = new Set<string>()
      for (let turn: string | undefined = failedTurnId; turn !== undefined; turn = combined.get(turn)) {
        if (visited.has(turn)) return
        visited.add(turn)
      }
    }
    // Conflicting provenance must never broaden the set of hidden failures.
    // A partial page can only add validated links, never replace known links.
    links.set(threadId, combined)
    for (const { failedTurnId, resumedTurnId } of additions) saved.push([threadId, failedTurnId, resumedTurnId])
    while (saved.length > maxLinks) {
      const [oldId, oldTurn] = saved.shift()!
      const remaining = new Map(links.get(oldId))
      remaining.delete(oldTurn)
      if (remaining.size) links.set(oldId, remaining)
      else links.delete(oldId)
    }
    save()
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
    record(threadId: string, failedTurnId: string, resumedTurnId: string) {
      merge(threadId, [{ failedTurnId, resumedTurnId }])
    },
    merge(threadId: string, value: unknown) {
      merge(threadId, value)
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

/** Apply a validated set of bridge links to an isolated transcript, without
 * reading or updating the active tab's history or scheduling any work. */
export function projectGoalRetryMessages(messages: UiMessage[], links: GoalRetryLink[], indices: Record<string, number>): UiMessage[] {
  const turns = new Map(links.map(link => [link.failedTurnId, link.resumedTurnId]))
  return project(messages, turns, indices).visible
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
