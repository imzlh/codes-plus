import { describe, expect, it } from 'vitest'
import { groupCollaborationMessages } from '../../api/normalizers/v2'
import type { UiCollabAgentStatus, UiMessage } from '../../types/codex'
import { joinSubagentSummaries, subagentPanelRows } from './subagentStatus'

function event(id: string, states: Record<string, UiCollabAgentStatus>, action = 'wait'): UiMessage {
  return {
    id, turnId: id, role: 'system', messageType: 'collabAgentToolCall', text: '',
    toolCall: {
      kind: 'collab', action, name: action, status: 'completed', receiverThreadIds: Object.keys(states),
      agents: Object.entries(states).map(([threadId, status]) => ({ threadId, status, message: null })),
    },
  }
}

describe('subagent panel status', () => {
  it('counts each visible child once and separates successful, unsuccessful and unknown outcomes', () => {
    const parent = groupCollaborationMessages([
      event('start', { alice: 'running', bob: 'running' }, 'spawnAgent'),
      event('end', {
        ' alice ': 'errored', bob: 'completed', carol: 'interrupted', dana: 'running',
        ellie: 'notFound', fred: 'shutdown', grace: 'unknown', parent: 'completed',
      }),
      event('empty', {}),
    ])
    const panel = subagentPanelRows(parent, 'parent')
    expect(panel.agents.size).toBe(7)
    expect(panel.sections.map(section => [section.label, section.agents.map(agent => agent.status)])).toEqual([
      ['Active subagents', ['working']],
      ['Not completed', ['failed', 'interrupted', 'unavailable', 'stopped']],
      ['Completed', ['done']],
      ['Status unknown', ['updated']],
    ])
  })

  it('keeps known states across updates and cleanup, and accepts an explicit resume', () => {
    const messages = [
      event('wait', { alice: 'errored', bob: 'completed', carol: 'running' }),
      event('later', { alice: 'unknown', bob: 'unknown', carol: 'unknown' }),
      event('close', { alice: 'notFound', bob: 'notFound' }, 'closeAgent'),
    ]
    const statuses = () => [...subagentPanelRows(groupCollaborationMessages(messages), 'parent').agents.values()].map(agent => agent.status)
    expect(statuses()).toEqual(['failed', 'done', 'working'])
    messages.push(event('resume', { alice: 'unknown' }, 'resumeAgent'))
    expect(statuses()).toEqual(['working', 'done', 'working'])
  })

  it('delimits status phrases in both locales', () => {
    expect(joinSubagentSummaries(['第一个执行失败', '第二个已完成'], 'zh-CN')).toBe('第一个执行失败，第二个已完成')
    expect(joinSubagentSummaries(['Alice failed', 'Bob finished'], 'en')).toBe('Alice failed, Bob finished')
  })
})
