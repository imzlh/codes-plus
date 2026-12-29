import type { LocationQuery, RouteLocationRaw } from 'vue-router'

export function canonicalSubagentRoute(
  threadId: string,
  parentThreadId: string,
  agentQuery: LocationQuery['agent'],
  agentQueryParentThreadId: string,
): RouteLocationRaw | null {
  const childId = threadId.trim()
  const parentId = parentThreadId.trim()
  if (!childId || !parentId || childId === parentId) return null
  const requestedAgent = typeof agentQuery === 'string' ? agentQuery.trim() : ''
  const agentId = requestedAgent && agentQueryParentThreadId.trim() === parentId ? requestedAgent : childId
  return {
    name: 'thread',
    params: { threadId: parentId },
    query: { agent: agentId },
  }
}
