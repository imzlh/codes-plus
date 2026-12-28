export type SubagentActivitySummaryProjection = {
  turnId: string
  callCount: number
  exploredCallCount: number
  ranCommandCount: number
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim() ? value : ''
}

type ActionClassification = 'explore' | 'run' | 'invalid'

function classifyActions(value: unknown): ActionClassification {
  if (!Array.isArray(value)) return 'invalid'
  let explore = value.length > 0
  for (const entry of value) {
    const type = nonEmptyString(record(entry)?.type)
    if (!type) return 'invalid'
    if (type !== 'read' && type !== 'listFiles' && type !== 'search') explore = false
  }
  return explore ? 'explore' : 'run'
}

/**
 * Reduce one `thread/turns/list` summary response to the counters shown by the
 * Codex TUI. Raw items, command text, arguments, output and paths never leave
 * this projection.
 */
export function projectSubagentActivitySummary(value: unknown): SubagentActivitySummaryProjection {
  const root = record(value)
  const data = Array.isArray(root?.data) ? root.data : []
  const turn = data.length === 1 ? record(data[0]) : null
  const turnId = nonEmptyString(turn?.id)
  const items = Array.isArray(turn?.items) ? turn.items : []
  let callCount = 0
  let exploredCallCount = 0
  let ranCommandCount = 0

  for (const candidate of items) {
    const item = record(candidate)
    if (item?.type !== 'commandExecution') continue
    const source = item.source === undefined ? 'agent' : item.source
    if (source === 'userShell') continue
    callCount += 1

    if (item.status !== 'completed' || item.exitCode !== 0) continue
    if (source !== 'agent' && source !== 'unifiedExecStartup' && source !== 'unifiedExecInteraction') continue
    const action = classifyActions(item.commandActions)
    if (action === 'explore') exploredCallCount += 1
    else if (action === 'run') ranCommandCount += 1
  }

  return { turnId, callCount, exploredCallCount, ranCommandCount }
}
