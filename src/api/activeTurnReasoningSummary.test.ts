import { describe, expect, it } from 'vitest'
import type { ThreadReadResponse } from './appServerDtos'
import { readActiveTurnReasoningSummary } from './activeTurnReasoningSummary'

function payload(turns: unknown[]): ThreadReadResponse {
  return { thread: { turns } } as unknown as ThreadReadResponse
}

describe('readActiveTurnReasoningSummary', () => {
  it('uses the latest public summary entry and strips markdown presentation', () => {
    const response = payload([{
      id: 'turn-live',
      items: [{
        type: 'reasoning',
        id: 'reasoning-1',
        summary: ['**Checking the project**', '**Checking the current thread**'],
        content: ['private chain of thought'],
      }],
    }])

    expect(readActiveTurnReasoningSummary(response, 'turn-live')).toBe('Checking the current thread')
  })

  it('hides a stale public summary when the bridge filtered out the real last item', () => {
    const items = [{ type: 'reasoning', id: 'reason', summary: ['Checking files'] }]
    const read = (lastItemId: string) => readActiveTurnReasoningSummary(payload([{ id: 'turn', lastItemId, items }]), 'turn')
    expect(read('hidden-answer')).toBe('')
    expect(read('reason')).toBe('Checking files')
  })

  it('does not expose reasoning content when the public summary is empty', () => {
    const response = payload([{
      id: 'turn-live',
      items: [{
        type: 'reasoning',
        id: 'reasoning-1',
        summary: [],
        content: ['private chain of thought must stay hidden'],
      }],
    }])

    expect(readActiveTurnReasoningSummary(response, 'turn-live')).toBe('')
  })

  it('clears the summary once a later tool or assistant item arrives', () => {
    const toolAfterReasoning = payload([{
      id: 'turn-tool',
      items: [
        { type: 'reasoning', id: 'reasoning-1', summary: ['Old progress'], content: [] },
        { type: 'commandExecution', id: 'command-1', command: 'pwd' },
      ],
    }])
    const answerAfterReasoning = payload([{
      id: 'turn-answer',
      items: [
        { type: 'reasoning', id: 'reasoning-2', summary: ['Old progress'], content: [] },
        { type: 'agentMessage', id: 'answer-1', text: 'Done' },
      ],
    }])

    expect(readActiveTurnReasoningSummary(toolAfterReasoning, 'turn-tool')).toBe('')
    expect(readActiveTurnReasoningSummary(answerAfterReasoning, 'turn-answer')).toBe('')
  })

  it('requires the requested active turn and ignores blank or mismatched IDs', () => {
    const response = payload([{
      id: 'turn-other',
      items: [{ type: 'reasoning', id: 'reasoning-1', summary: ['Wrong turn'], content: [] }],
    }])

    expect(readActiveTurnReasoningSummary(response, '')).toBe('')
    expect(readActiveTurnReasoningSummary(response, 'turn-live')).toBe('')
  })
})
