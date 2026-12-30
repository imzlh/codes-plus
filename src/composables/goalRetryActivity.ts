import { shallowReactive } from 'vue'
import type { ThreadGoal } from '../api/threadGoal'
import type { UiMessage } from '../types/codex'
import { isGoalRetryId, normalizeGoalRetryLink, type GoalRetryLink } from '../types/goalRetryLinks'

type Activity = { link: GoalRetryLink; completed: boolean; goal?: string }
const maximumThreads = 128
const maximumRetiredPairs = 64
const key = (link: GoalRetryLink) => link.failedTurnId + '\0' + link.resumedTurnId
const goalKey = (goal: ThreadGoal) => JSON.stringify([goal.createdAt, goal.objective, goal.tokenBudget])

/** Temporary server-confirmed presentation only; never persisted or used to
 * schedule work. Durable recovery links belong to goalRetryHistory instead. */
export function createGoalRetryActivity() {
  const activities = shallowReactive(new Map<string, Activity>())
  const revisions = new Map<string, number>()
  const retired = new Map<string, Set<string>>()
  // A manually touched turn cannot later be accepted as the resumed endpoint
  // of a stale automatic association. It can still be the failed endpoint of
  // a new retry (for example B is steered, then later fails and Goal retries B→C).
  const invalidatedResumedTurns = new Map<string, Set<string>>()
  let sequence = 0
  const bump = (threadId: string) => {
    revisions.delete(threadId)
    revisions.set(threadId, ++sequence)
    while (revisions.size > maximumThreads) revisions.delete(revisions.keys().next().value!)
  }
  // An absent/evicted entry must not reuse a pre-reset page's revision. A
  // change in another thread may conservatively reject an old page, too.
  const revision = (threadId: string) => revisions.get(threadId) ?? sequence
  function retire(threadId: string, link: GoalRetryLink) {
    const pairs = retired.get(threadId) ?? new Set<string>()
    pairs.add(key(link))
    while (pairs.size > maximumRetiredPairs) pairs.delete(pairs.values().next().value!)
    retired.delete(threadId)
    retired.set(threadId, pairs)
    while (retired.size > maximumThreads) retired.delete(retired.keys().next().value!)
  }
  function invalidateResumedTurns(threadId: string, turnIds: string[]) {
    const turns = invalidatedResumedTurns.get(threadId) ?? new Set<string>()
    for (const turnId of turnIds) if (isGoalRetryId(turnId)) turns.add(turnId)
    if (!turns.size) return
    while (turns.size > maximumRetiredPairs) turns.delete(turns.values().next().value!)
    invalidatedResumedTurns.delete(threadId)
    invalidatedResumedTurns.set(threadId, turns)
    while (invalidatedResumedTurns.size > maximumThreads) invalidatedResumedTurns.delete(invalidatedResumedTurns.keys().next().value!)
  }
  function invalidate(threadId: string, turnIds: string[] = []) {
    const current = activities.get(threadId)
    if (current) retire(threadId, current.link)
    invalidateResumedTurns(threadId, turnIds)
    activities.delete(threadId)
    bump(threadId)
  }
  function receive(threadId: string, value: unknown, active: boolean, goal?: ThreadGoal | null) {
    const link = normalizeGoalRetryLink(value)
    if (!isGoalRetryId(threadId) || !link) return
    bump(threadId)
    const current = activities.get(threadId)
    if (!active) {
      retire(threadId, link)
      if (current && key(current.link) === key(link)) activities.delete(threadId)
      return
    }
    if (goal && (goal.threadId !== threadId || !['active', 'blocked', 'complete'].includes(goal.status))) {
      retire(threadId, link)
      return
    }
    if (retired.get(threadId)?.has(key(link)) || invalidatedResumedTurns.get(threadId)?.has(link.resumedTurnId)) return
    if (current && key(current.link) === key(link)) return
    if (current) retire(threadId, current.link)
    activities.set(threadId, { link, completed: false, goal: goal ? goalKey(goal) : undefined })
    if (activities.size > maximumThreads) invalidate(activities.keys().next().value!)
  }
  const cache = new WeakMap<UiMessage[], { activity: Activity; indices: Record<string, number>; visible: UiMessage[] }>()
  return {
    revision,
    receive,
    page(threadId: string, value: unknown, revision: number, activeTurnId: string, goal?: ThreadGoal | null) {
      if (revision !== (revisions.get(threadId) ?? sequence) || value === undefined) return
      if (value === null) { invalidate(threadId); return }
      const link = normalizeGoalRetryLink(value)
      if (!link || activeTurnId && activeTurnId !== link.resumedTurnId) return
      receive(threadId, link, true, goal)
      const activity = activities.get(threadId)
      if (activity && !activeTurnId && !activity.completed) activities.set(threadId, { ...activity, completed: true })
    },
    invalidate,
    invalidateOwner(threadId: string, turnId: string) {
      if (!isGoalRetryId(threadId) || !isGoalRetryId(turnId)) return
      const current = activities.get(threadId)
      // A late ACK for input sent to B may clear A→B, but must leave a newer
      // B→C cover intact. Marking only the resumed endpoint also permits B to
      // become the source of that new server-confirmed retry.
      if (current?.link.resumedTurnId === turnId) {
        retire(threadId, current.link)
        activities.delete(threadId)
      }
      invalidateResumedTurns(threadId, [turnId])
      bump(threadId)
    },
    turn(threadId: string, turnId: string) {
      const activity = activities.get(threadId)
      if (activity && turnId && turnId !== activity.link.resumedTurnId) invalidate(threadId)
      else if (!activity && turnId) bump(threadId)
    },
    completed(threadId: string, turnId: string, interrupted = false) {
      const activity = activities.get(threadId)
      if (!activity || activity.link.resumedTurnId !== turnId) return
      if (interrupted) invalidate(threadId)
      else if (!activity.completed) activities.set(threadId, { ...activity, completed: true })
    },
    error(threadId: string, turnId: string) {
      const activity = activities.get(threadId)
      if (activity && turnId !== activity.link.failedTurnId && turnId !== activity.link.resumedTurnId) invalidate(threadId)
    },
    goal(threadId: string, goal: ThreadGoal | null) {
      const activity = activities.get(threadId)
      if (!activity) return
      if (!goal || goal.threadId !== threadId || !['active', 'blocked', 'complete'].includes(goal.status)
        || activity.goal && activity.goal !== goalKey(goal)) invalidate(threadId)
      else if (!activity.goal) activities.set(threadId, { ...activity, goal: goalKey(goal) })
    },
    messages(threadId: string, messages: UiMessage[], indices: Record<string, number> | undefined, activeTurnId: string) {
      const activity = activities.get(threadId)
      if (!activity || !indices || activeTurnId !== activity.link.resumedTurnId && (activeTurnId || !activity.completed)
        || !(indices[activity.link.resumedTurnId] > indices[activity.link.failedTurnId])) return messages
      const previous = cache.get(messages)
      if (previous?.activity === activity && previous.indices === indices) return previous.visible
      const visible = messages.filter(message => !(message.messageType === 'turnError' && message.turnId === activity.link.failedTurnId
        && message.turnError && !message.turnError.willRetry && !message.turnError.itemId))
      const result = visible.length === messages.length ? messages : visible
      cache.set(messages, { activity, indices, visible: result })
      return result
    },
    reset() {
      activities.clear()
      retired.clear()
      invalidatedResumedTurns.clear()
      revisions.clear()
      sequence += 1
    },
  }
}
