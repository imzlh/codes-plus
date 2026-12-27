import { describe, expect, it } from 'vitest'
import {
  buildThreadMessageRailIndex,
  buildThreadMessageRailPrompt,
  findNextThreadMessageRailIndex,
} from './threadMessageRail'
import type { ConversationEntry } from './threadWorkedGrouping'
import type { UiMessage } from '../../types/codex'

function entry(id: string, messages: UiMessage[]): ConversationEntry {
  return {
    id,
    groups: [{
      id,
      kind: 'message',
      messages,
      sourceIndex: 0,
      collapsible: false,
    }],
  }
}

function user(id: string, turnId: string, text: string): UiMessage {
  return { id, turnId, turnIndex: 0, role: 'user', messageType: 'userMessage', text }
}

function answer(id: string, turnId: string, text: string, phase = 'final_answer'): UiMessage {
  return { id, turnId, turnIndex: 0, role: 'assistant', messageType: 'agentMessage', phase, text }
}

describe('thread message rail previews and navigation', () => {
  it('keeps long answers and folded steps with the right prompt even when only an answer is mounted', () => {
    const entries = [
      entry('prompt', [user('u1', 'first', 'Inspect the sidebar.')]),
      entry('steps', [answer('status', 'first', 'Inspecting…', 'commentary')]),
      entry('steer', [user('u2', 'first', 'Check the composer too.')]),
      entry('steps2', [answer('status2', 'first', 'Inspecting…', 'commentary')]),
      entry('output', [answer('a1', 'first', 'First answer')]),
      entry('prompt', [user('u1', 'second', 'Check opening a second conversation.')]),
      entry('output', [answer('a1', 'second', 'Second answer')]),
      entry('output', [answer('a1', 'third', 'Unrelated answer with no prompt')]),
    ]
    const { prompts, ownerByKey } = buildThreadMessageRailIndex(entries, 'thread')
    expect(prompts.map(({ index, position }) => [index, position])).toEqual([[0, 1], [2, 2], [5, 3]])
    expect(ownerByKey.get(JSON.stringify(['thread', 'id:first', 'steps']))).toBe(0)
    expect(ownerByKey.get(JSON.stringify(['thread', 'id:first', 'steps2']))).toBe(2)
    expect(ownerByKey.get(JSON.stringify(['thread', 'id:first', 'output']))).toBe(2)
    expect(ownerByKey.get(JSON.stringify(['thread', 'id:second', 'output']))).toBe(5)
    expect(ownerByKey.has(JSON.stringify(['thread', 'id:third', 'output']))).toBe(false)
  })

  it('previews the latest final answer before the next prompt without exposing work output', () => {
    const entries = [
      entry('prompt-1', [user('user-1', 'turn-1', 'Inspect the sidebar width.')]),
      entry('commentary', [answer('note', 'turn-1', 'I am checking the pane.', 'commentary')]),
      entry('command', [{
        id: 'command-1',
        turnId: 'turn-1',
        turnIndex: 0,
        role: 'system',
        messageType: 'commandExecution',
        text: '',
        commandExecution: {
          command: 'cat private.txt',
          cwd: '/workspace',
          status: 'completed',
          aggregatedOutput: 'private tool output',
          exitCode: 0,
          durationMs: 10,
        },
      }]),
      entry('answer-1', [answer('answer-old', 'turn-1', 'An earlier partial response.', 'partial_answer')]),
      entry('answer-2', [answer('answer-final', 'turn-1', 'The completed answer is three clear lines.')]),
      entry('prompt-2', [user('user-2', 'turn-2', 'Now inspect the composer.')]),
      entry('answer-3', [answer('answer-next', 'turn-2', 'Another turn response.')]),
    ]

    const preview = buildThreadMessageRailPrompt(entries, 0, 1, 'thread-1', message => message)

    expect(preview).toMatchObject({
      preview: 'Inspect the sidebar width.',
      answer: 'The completed answer is three clear lines.',
    })
    expect(JSON.stringify(preview)).not.toContain('private tool output')
    expect(preview?.answer).not.toContain('Another turn response.')
  })

  it('stops at a turn boundary even when no later user prompt was loaded', () => {
    const entries = [
      entry('prompt', [user('user', 'turn-1', 'Check the first turn.')]),
      entry('other-turn', [answer('answer', 'turn-2', 'Do not show a different turn.')]),
    ]

    expect(buildThreadMessageRailPrompt(entries, 0, 1, 'thread-1', message => message)?.answer).toBe('')
  })

  it('uses the last navigated prompt after focus leaves the rail', () => {
    const prompts = [0, 1, 2, 3].map(index => ({ index }))

    expect(findNextThreadMessageRailIndex(prompts, -1, 3, 0, -1)).toBe(2)
    expect(findNextThreadMessageRailIndex(prompts, -1, 3, 0, 1)).toBe(3)
    expect(findNextThreadMessageRailIndex(prompts, 2, 3, 0, 1)).toBe(3)
  })
})
