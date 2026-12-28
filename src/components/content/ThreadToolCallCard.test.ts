import { afterEach, describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { UiMessage, UiToolCallData } from '../../types/codex'
import { readSubagentActivitySummary } from '../../api/subagentActivitySummary'
import ThreadToolCallCard from './ThreadToolCallCard.vue'

vi.mock('../../api/subagentActivitySummary', () => ({
  readSubagentActivitySummary: vi.fn(),
  subagentActivitySummaryParts: () => [],
}))
const readSummary = vi.mocked(readSubagentActivitySummary)

const row = {
  threadId: 'child-1', displayName: 'Patch reviewer', agentPath: '/root/reviewer',
  status: 'done' as const, message: null, model: 'gpt-5',
}
const eventCall: UiToolCallData = {
  kind: 'collab', name: 'Spawn agent', action: 'spawnAgent', status: 'completed',
  receiverThreadIds: [row.threadId], agentIds: [row.threadId],
  agents: [{ threadId: row.threadId, status: 'completed', message: null }],
  subagentGroup: [row], turnSubagentStatuses: { [row.threadId]: 'done' },
  collabEvents: [{ id: 'spawn-event', toolCall: {
    kind: 'collab', name: 'Spawn agent', action: 'spawnAgent', status: 'completed',
    receiverThreadIds: [row.threadId], agentIds: [row.threadId],
    agents: [{ threadId: row.threadId, status: 'completed', message: null }],
    subagentGroup: [row], turnSubagentStatuses: { [row.threadId]: 'done' },
  } }],
}
const message: UiMessage = {
  id: 'parent-action', turnId: 'parent-turn', role: 'system', text: 'Spawn agent',
  messageType: 'collabAgentToolCall', toolCall: eventCall,
}

async function render(expanded: boolean): Promise<string> {
  return renderToString(h(ThreadToolCallCard, {
    data: eventCall,
    message,
    expanded,
    expandedDetails: new Set<string>(),
  }))
}

describe('ThreadToolCallCard child activity summaries', () => {
  afterEach(() => vi.resetAllMocks())

  it('keeps completed child details behind the collapsed parent group', async () => {
    const html = await render(false)
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('tool-call-agent-activity-summary')
    expect(readSummary).not.toHaveBeenCalled()
  })

  it('does not make metadata RPCs during server rendering, even if the group is already open', async () => {
    const html = await render(true)
    expect(html).toContain('Patch reviewer')
    expect(html).toContain('tool-call-collab-overview')
    expect(html).toContain('/root/reviewer')
    expect(html).toContain('Completed')
    // The agent action itself remains collapsed; the first click on the
    // parent group is enough to show its completion and eventual summary.
    expect(html).toContain('aria-expanded="false"')
    expect(html).not.toContain('tool-call-agent-activity-summary')
    expect(readSummary).not.toHaveBeenCalled()
  })
})
