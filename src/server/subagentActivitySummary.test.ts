import { describe, expect, it } from 'vitest'
import { projectSubagentActivitySummary } from './subagentActivitySummary'

describe('projectSubagentActivitySummary', () => {
  it('matches TUI explored/run buckets and ignores user shell commands', () => {
    const result = projectSubagentActivitySummary({ data: [{
      id: 'child-turn',
      items: [
        { type: 'commandExecution', id: 'read', status: 'completed', exitCode: 0, commandActions: [{ type: 'read', name: 'a.ts', path: '/a.ts' }] },
        { type: 'commandExecution', id: 'search-list', status: 'completed', exitCode: 0, commandActions: [{ type: 'search', query: 'x' }, { type: 'listFiles', path: '/src' }] },
        { type: 'commandExecution', id: 'run', source: 'agent', status: 'completed', exitCode: 0, commandActions: [{ type: 'unknown', command: 'test' }] },
        { type: 'commandExecution', id: 'failed', status: 'failed', exitCode: 1, commandActions: [{ type: 'read', name: 'bad', path: '/bad' }] },
        { type: 'commandExecution', id: 'incomplete', status: 'inProgress', exitCode: null, commandActions: [{ type: 'unknown', command: 'sleep' }] },
        { type: 'commandExecution', id: 'unified-interaction', source: 'unifiedExecInteraction', status: 'inProgress', exitCode: null,
          commandActions: [{ type: 'unknown', command: 'interaction' }] },
        { type: 'commandExecution', id: 'shell', source: 'userShell', status: 'completed', exitCode: 0, commandActions: [{ type: 'read', name: 'manual', path: '/manual' }] },
        { type: 'agentMessage', id: 'text', text: 'private assistant text' },
      ],
    }] })

    expect(result).toEqual({
      // The unified-exec interaction is a TUI tool call too; since it doesn't
      // contribute to explored/ran, it leaves the summary intentionally partial.
      turnId: 'child-turn', callCount: 6, exploredCallCount: 2, ranCommandCount: 1,
    })
    expect(JSON.stringify(result)).not.toMatch(/private|\.ts|manual/u)
  })

  it('keeps invalid source unknown but treats unparsed successful actions as ordinary commands', () => {
    const result = projectSubagentActivitySummary({ data: [{
      id: 'turn',
      items: [
        { type: 'commandExecution', id: 'bad-source', source: {}, status: 'completed', exitCode: 0, commandActions: [{ type: 'unknown' }] },
        { type: 'commandExecution', id: 'bad-action', status: 'completed', exitCode: 0, commandActions: [{ type: null }] },
        { type: 'commandExecution', id: 'missing-actions', status: 'completed', exitCode: 0 },
      ],
    }] })

    expect(result).toEqual({ turnId: 'turn', callCount: 3, exploredCallCount: 0, ranCommandCount: 2 })
  })

  it('uses the latest single turn only and returns an empty bounded summary for invalid responses', () => {
    expect(projectSubagentActivitySummary({ data: [] })).toEqual({ turnId: '', callCount: 0, exploredCallCount: 0, ranCommandCount: 0 })
    expect(projectSubagentActivitySummary({ data: [{ id: 'a', items: [] }, { id: 'b', items: [] }] }))
      .toEqual({ turnId: '', callCount: 0, exploredCallCount: 0, ranCommandCount: 0 })
  })
})
