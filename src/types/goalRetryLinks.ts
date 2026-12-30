export type GoalRetryLink = { failedTurnId: string; resumedTurnId: string }

export const MAX_GOAL_RETRY_LINKS = 256

export function isGoalRetryId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_.-]{1,128}$/u.test(value)
}

/** Display-only provenance. Missing or ambiguous metadata must keep errors visible. */
export function normalizeGoalRetryLinks(value: unknown): GoalRetryLink[] | undefined {
  if (!Array.isArray(value) || value.length > MAX_GOAL_RETRY_LINKS) return
  const next = new Map<string, string>()
  const previous = new Map<string, string>()
  for (const row of value) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return
    const { failedTurnId, resumedTurnId } = row as Record<string, unknown>
    if (!isGoalRetryId(failedTurnId) || !isGoalRetryId(resumedTurnId) || failedTurnId === resumedTurnId) return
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
