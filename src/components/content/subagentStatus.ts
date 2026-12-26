import type { UiLanguage } from '../../composables/useUiLanguage'
import type { UiMessage, UiSubAgentGroup, UiSubAgentGroupStatus, UiThreadRuntimeStatus, UiToolCallData } from '../../types/codex'

type AgentRow = UiSubAgentGroup & { preview: string; effort?: string }

export type SubagentProgress = {
  turnId: string
  status: UiSubAgentGroupStatus
  atMs: number
  live: boolean
  anchor: string
  parentId: string
}

export function subagentRuntimeStatus(status: UiThreadRuntimeStatus): UiSubAgentGroupStatus | undefined {
  if (status === 'working') return 'working'
  if (status === 'awaiting-approval' || status === 'awaiting-response') return 'waiting'
  if (status === 'error') return 'failed'
  if (status === 'interrupted') return 'interrupted'
  if (status === 'ready') return 'done'
}

export function subagentTurnOutcome(status: string): UiThreadRuntimeStatus | undefined {
  if (status === 'completed') return 'ready'
  if (status === 'failed' || status === 'errored') return 'error'
  if (status === 'interrupted' || status === 'aborted' || status === 'cancelled') return 'interrupted'
}

type SubagentTarget = { index: number; anchor: string; atMs: number; waiting: boolean }

export function subagentTargets(messages: readonly UiMessage[], parentId: string) {
  const targets = new Map<string, SubagentTarget>()
  for (const [index, message] of messages.entries()) {
    const call = message.toolCall
    if (call?.kind !== 'collab' || !call.subagentGroup) continue
    const latest = new Map<string, { id: string; status: string; atMs: number; waiting?: boolean }>()
    for (const { id, toolCall } of call.collabEvents ?? []) {
      const activity = toolCall.subAgentActivity
      if (activity) {
        if (activity.kind !== 'interacted') latest.set(activity.agentThreadId, {
          id, status: activity.kind, atMs: activity.completedAtMs ?? activity.startedAtMs ?? 0,
        })
        continue
      }
      for (const agent of toolCall.agents ?? []) {
        if (agent.status === 'unknown' && !(toolCall.status === 'completed'
          && ['spawnAgent', 'resumeAgent', 'sendInput', 'followupTask'].includes(toolCall.action ?? ''))) continue
        if (agent.status === 'notFound' && toolCall.action === 'closeAgent') continue
        latest.set(agent.threadId.trim(), { id, status: agent.status, atMs: 0, waiting: toolCall.action === 'wait' })
      }
    }
    for (const agent of call.subagentGroup) {
      const threadId = agent.threadId.trim()
      if (!threadId || threadId === parentId) continue
      const event = latest.get(threadId)
      const status = call.turnSubagentStatuses?.[threadId] ?? agent.status
      const previous = targets.get(threadId)
      if (!event && previous && (status === 'updated' || status === 'unavailable')) {
        targets.set(threadId, { ...previous, index })
        continue
      }
      const anchor = [message.turnId, event?.id ?? message.id, event?.status ?? status].join('\u0000')
      const waiting = event?.waiting === true && (status === 'waiting' || status === 'working')
      targets.set(threadId, { index, anchor, atMs: event?.atMs || Date.parse(message.sentAtIso ?? '') || 0, waiting })
    }
  }
  return targets
}

export function projectSubagentProgress(
  messages: UiMessage[],
  parentId: string,
  targets: ReadonlyMap<string, SubagentTarget>,
  progress: ReadonlyMap<string, SubagentProgress>,
): UiMessage[] {
  let result = messages
  for (const [threadId, target] of targets) {
    const child = progress.get(threadId)
    if (!child || child.parentId !== parentId || (child.anchor && child.anchor !== target.anchor)) continue
    if (child.live && child.anchor ? target.atMs > child.atMs : !target.atMs || target.atMs >= child.atMs) continue
    const message = result[target.index]
    const call = message.toolCall
    if (!call || call.turnSubagentStatuses?.[threadId] === child.status) continue
    if (result === messages) result = messages.slice()
    result[target.index] = { ...message, toolCall: { ...call, turnSubagentStatuses: { ...call.turnSubagentStatuses, [threadId]: child.status } } }
  }
  return result
}

const sections = [
  { label: 'Active subagents', states: ['working', 'waiting'] },
  { label: 'Not completed', states: ['failed', 'interrupted', 'stopped', 'unavailable'] },
  { label: 'Completed', states: ['done'] },
  { label: 'Status unknown', states: ['updated'] },
] satisfies { label: string; states: UiSubAgentGroupStatus[] }[]

function latestStatus(call: UiToolCallData, agent: UiSubAgentGroup, previous?: AgentRow): UiSubAgentGroupStatus {
  const current = call.turnSubagentStatuses?.[agent.threadId] ?? agent.status
  if (!previous) return current
  if (current === 'updated') return previous.status
  if (current === 'unavailable' && ['done', 'failed', 'interrupted', 'stopped'].includes(previous.status)) {
    const closed = call.action === 'closeAgent' || call.collabEvents?.some(({ toolCall }) => toolCall.action === 'closeAgent'
      && toolCall.agents?.some(row => row.threadId === agent.threadId && row.status === 'notFound'))
    if (closed) return previous.status
  }
  return current
}

export function subagentPanelRows(messages: readonly UiMessage[], parentId: string) {
  const agents = new Map<string, AgentRow>()
  for (const { toolCall } of messages) {
    if (toolCall?.kind !== 'collab') continue
    for (const agent of toolCall.subagentGroup ?? []) {
      const threadId = agent.threadId.trim()
      if (!threadId || threadId === parentId) continue
      const previous = agents.get(threadId)
      const activity = toolCall.collabEvents?.find(event => event.toolCall.subAgentActivity?.agentThreadId === threadId)?.toolCall.subAgentActivity
      const task = toolCall.collabEvents?.find(event => event.toolCall.action === 'spawnAgent'
        && event.toolCall.receiverThreadIds?.includes(threadId))?.toolCall.detail
      agents.set(threadId, {
        ...agent,
        threadId,
        status: latestStatus(toolCall, agent, previous),
        displayName: agent.agentPath ? agent.displayName : previous?.displayName ?? agent.displayName,
        model: agent.model || previous?.model,
        effort: activity?.reasoningEffort || previous?.effort,
        preview: agent.message || task || previous?.preview || '',
      })
    }
  }
  const all = [...agents.values()]
  return {
    agents,
    sections: sections.map(({ label, states }) => ({
      label,
      agents: all.filter(agent => states.some(status => status === agent.status)),
    })).filter(section => section.agents.length),
  }
}

export function joinSubagentSummaries(labels: string[], language: UiLanguage): string {
  return language === 'zh-CN' ? labels.join('，') : new Intl.ListFormat(language, { type: 'unit' }).format(labels)
}
