export type GoalRetryLink = { failedTurnId: string; resumedTurnId: string }

export const MAX_GOAL_RETRY_LINKS = 256

export function isGoalRetryId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.-]{1,128}$/u.test(value)
}

/** A single display association, without retaining unrelated notification fields. */
export function normalizeGoalRetryLink(value: unknown): GoalRetryLink | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const { failedTurnId, resumedTurnId } = value as Record<string, unknown>
  if (!isGoalRetryId(failedTurnId) || !isGoalRetryId(resumedTurnId) || failedTurnId === resumedTurnId) return
  return { failedTurnId, resumedTurnId }
}

/** Display-only provenance. Missing or ambiguous metadata must keep errors visible. */
export function normalizeGoalRetryLinks(value: unknown): GoalRetryLink[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_GOAL_RETRY_LINKS) return
  const next = new Map<string, string>()
  const previous = new Map<string, string>()
  for (const row of value) {
    const link = normalizeGoalRetryLink(row)
    if (!link) return
    const { failedTurnId, resumedTurnId } = link
    if ((next.has(failedTurnId) && next.get(failedTurnId) !== resumedTurnId)
      || (previous.has(resumedTurnId) && previous.get(resumedTurnId) !== failedTurnId)) return
    next.set(failedTurnId, resumedTurnId)
    previous.set(resumedTurnId, failedTurnId)
  }
  const result: GoalRetryLink[] = []
  const roots = [...next.keys()].filter(id => !previous.has(id)).sort()
  for (const root of roots) {
    for (let failed = root, resumed = next.get(failed); resumed !== undefined; resumed = next.get(failed)) {
      result.push({ failedTurnId: failed, resumedTurnId: resumed })
      failed = resumed
    }
  }
  // A cycle has no root, including a cycle disconnected from otherwise valid chains.
  return result.length === next.size ? result : undefined
}
