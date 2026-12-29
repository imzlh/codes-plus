export type McpStartupState = 'starting' | 'ready' | 'failed' | 'cancelled'
export type McpStartupFailureReason = 'reauthenticationRequired' | null

export type McpServerStartupUpdate = {
  threadId: string | null
  name: string
  status: McpStartupState
  durationMs: number | null
  error: string | null
  failureReason: McpStartupFailureReason
}

export type McpServerOauthUpdate = {
  threadId: string | null
  name: string
  success: boolean
  error: string | null
}

export type McpStartupFeedback = McpServerStartupUpdate

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function optionalDuration(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

export function readMcpServerStartupUpdate(notification: { method: string; params: unknown }): McpServerStartupUpdate | null {
  if (notification.method !== 'mcpServer/startupStatus/updated') return null
  const params = record(notification.params)
  const name = optionalString(params?.name)
  const status = params?.status
  if (!name || (status !== 'starting' && status !== 'ready' && status !== 'failed' && status !== 'cancelled')) return null
  return {
    threadId: optionalString(params?.threadId),
    name,
    status,
    durationMs: optionalDuration(params?.durationMs),
    error: optionalString(params?.error),
    failureReason: params?.failureReason === 'reauthenticationRequired' ? 'reauthenticationRequired' : null,
  }
}

export function readMcpServerOauthUpdate(notification: { method: string; params: unknown }): McpServerOauthUpdate | null {
  if (notification.method !== 'mcpServer/oauthLogin/completed') return null
  const params = record(notification.params)
  const name = optionalString(params?.name)
  if (!name || typeof params?.success !== 'boolean') return null
  return {
    threadId: optionalString(params.threadId),
    name,
    success: params.success,
    error: optionalString(params.error),
  }
}

/** Global MCP events apply to every settings view; scoped events apply only to that thread. */
export function mcpNotificationMatchesThread(threadId: string | null, currentThreadId: string): boolean {
  if (threadId === null) return true
  const current = currentThreadId.trim()
  return current.length > 0 && threadId === current
}

export function mcpStartupFeedbackKey(threadId: string | null, name: string): string {
  return `${threadId ?? '*'}:${name}`
}

export function resolveMcpStartupFeedback(
  feedbackByKey: Readonly<Record<string, McpStartupFeedback>>,
  name: string,
  currentThreadId: string,
): McpStartupFeedback | null {
  const current = currentThreadId.trim()
  const scoped = current ? feedbackByKey[mcpStartupFeedbackKey(current, name)] : undefined
  return scoped ?? feedbackByKey[mcpStartupFeedbackKey(null, name)] ?? null
}
