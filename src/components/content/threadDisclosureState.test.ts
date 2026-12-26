import { describe, expect, it, vi } from 'vitest'
import { watchEffect } from 'vue'
import type { UiMessage } from '../../types/codex'
import { transcriptItemKey } from '../../utils/turnActivity'
import { useThreadDisclosures } from './threadDisclosureState'
import { buildConversationEntries } from './threadWorkedGrouping'

function command(id: string, turnId = 'first'): UiMessage {
  return {
    id, turnId, role: 'system', text: 'test', messageType: 'commandExecution',
    commandExecution: { command: 'test', cwd: '', status: 'completed', aggregatedOutput: 'ok', exitCode: 0 },
  }
}

function completed(messages: UiMessage[]) {
  const turnId = messages[0].turnId
  return buildConversationEntries([
    ...messages,
    { id: 'duration', turnId, role: 'system', text: 'Worked', messageType: 'worked' },
    { id: 'answer', turnId, role: 'assistant', text: 'Done', phase: 'final_answer' },
  ])[0]
}

describe('transcript disclosure state', () => {
  it('keeps each side of a steering prompt independent through replay and pruning', () => {
    const state = useThreadDisclosures(transcriptItemKey, vi.fn())
    const first = command('before')
    const next = command('after')
    const other = command('after-2')
    const entries = buildConversationEntries([
      first,
      { id: 'steer', turnId: first.turnId, role: 'user', text: 'Check the other files' },
      next, other,
      { id: 'duration', turnId: first.turnId, role: 'system', text: 'Worked', messageType: 'worked' },
      { id: 'answer', turnId: first.turnId, role: 'assistant', text: 'Done', phase: 'final_answer' },
    ])
    const [before, after] = entries.filter(entry => entry.worked)

    state.toggleWorkedEntry(before)
    expect(state.isWorkedEntryExpanded(after)).toBe(false)
    expect(state.hasWorkedPreference(after)).toBe(false)
    state.toggleWorkedEntry(after)
    state.toggleWorkedEntry(before)
    state.toggleActivityGroup(after, after.groups[0])
    state.toggleItem(after, after.groups[0], next)
    expect(state.isWorkedEntryExpanded(before)).toBe(false)
    expect(state.isWorkedEntryExpanded(after)).toBe(true)

    state.pruneDisclosures([first, next, other])
    expect(state.isWorkedEntryExpanded(completed([{ ...next }, { ...other }]))).toBe(true)
    expect(state.isWorkedEntryExpanded({ ...before, streaming: true })).toBe(false)
    state.pruneDisclosures([first])
    expect(state.hasWorkedPreference(before)).toBe(true)
    expect(state.hasWorkedPreference(after)).toBe(false)
    expect(state.isWorkedEntryExpanded(after)).toBe(false)
  })

  it('retains a command reading position through regrouping without rerendering on scroll', () => {
    const state = useThreadDisclosures(transcriptItemKey, vi.fn())
    const first = command('build')
    const [single] = buildConversationEntries([first])
    state.toggleItem(single, single.groups[0], first)
    const render = vi.fn(() => state.itemDisclosure(first)?.outputScrollTop)
    const stop = watchEffect(render, { flush: 'sync' })
    state.itemDisclosure(first)!.outputScrollTop = 11140
    expect(render).toHaveBeenCalledTimes(1)
    stop()

    const done = completed([{ ...first }, command('test')])
    const group = done.groups[0]
    state.toggleActivityGroup(done, group)
    state.toggleActivityGroup(done, group)
    state.toggleWorkedEntry(done)
    state.toggleWorkedEntry(done)
    expect(state.itemDisclosure(group.messages[0])?.outputScrollTop).toBe(11140)
    expect(state.itemDisclosure(command('build', 'second'))).toBeUndefined()
    state.itemDisclosure(first)!.outputScrollTop = 0
    expect(state.itemDisclosure(group.messages[0])?.outputScrollTop).toBe(0)
    state.pruneDisclosures([])
    expect(state.itemDisclosure(first)).toBeUndefined()
  })

  it('keeps an open command visible as a group forms and the turn completes', () => {
    const pause = vi.fn()
    const state = useThreadDisclosures(transcriptItemKey, pause)
    const first = command('build')
    const second = command('test')
    const [single] = buildConversationEntries([first])
    state.toggleItem(single, single.groups[0], first)
    const done = completed([first, second])
    expect(state.isWorkedEntryExpanded(done)).toBe(true)
    expect(state.isActivityGroupExpanded(done.groups[0])).toBe(true)
    expect(state.isItemExpanded(first)).toBe(true)
    expect(state.isItemExpanded(second)).toBe(false)
    expect(pause).toHaveBeenCalledTimes(1)

    state.toggleItem(done, done.groups[0], first)
    expect(state.isItemExpanded(first)).toBe(false)
    expect(state.isActivityGroupExpanded(done.groups[0])).toBe(true)
    expect(state.isWorkedEntryExpanded(done)).toBe(true)
  })

  it('respects explicit collapse even with an open descendant and isolates repeated ids', () => {
    const state = useThreadDisclosures(transcriptItemKey, vi.fn())
    const existing = [command('build'), command('test')]
    const [entry] = buildConversationEntries(existing)
    state.toggleActivityGroup(entry, entry.groups[0])
    state.toggleItem(entry, entry.groups[0], existing[0])
    state.toggleActivityGroup(entry, entry.groups[0])
    const done = completed([...existing, command('check')])
    expect(state.isActivityGroupExpanded(done.groups[0])).toBe(false)
    expect(state.isWorkedEntryExpanded(done)).toBe(false)
    state.toggleWorkedEntry(done)
    state.toggleActivityGroup(done, done.groups[0])
    expect(state.isItemExpanded(existing[0])).toBe(true)
    const other = completed([command('build', 'second'), command('test', 'second')])
    expect(state.isWorkedEntryExpanded(other)).toBe(false)
    expect(state.isActivityGroupExpanded(other.groups[0])).toBe(false)
    expect(state.isItemExpanded(other.groups[0].messages[0])).toBe(false)
    state.toggleWorkedEntry(done)
    expect(state.isWorkedEntryExpanded({ ...done, streaming: true })).toBe(false)
  })

  it('keeps tool details through completion but forgets a removed item', () => {
    const state = useThreadDisclosures(transcriptItemKey, vi.fn())
    const item: UiMessage = {
      id: 'probe', turnId: 'first', role: 'system', text: '', messageType: 'mcpToolCall',
      toolCall: { name: 'probe', kind: 'mcp', status: 'inProgress' },
    }
    const [entry] = buildConversationEntries([item])
    state.toggleActivityGroup(entry, entry.groups[0])
    state.toggleItem(entry, entry.groups[0], item)
    state.toggleItemDetail(item, 'output')
    const result: UiMessage = { ...item, toolCall: { ...item.toolCall!, status: 'completed', output: 'ready' } }
    state.pruneDisclosures([result])
    const done = completed([result, command('build')])
    expect(state.isWorkedEntryExpanded(done)).toBe(true)
    expect(state.isItemExpanded(result)).toBe(true)
    expect(state.itemDetails.get(transcriptItemKey(result))?.has('output')).toBe(true)
    state.pruneDisclosures([])
    expect(state.isWorkedEntryExpanded(done)).toBe(false)
    expect(state.isItemExpanded(result)).toBe(false)
    expect(state.itemDetails.size).toBe(0)
  })
})
