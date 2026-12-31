import { describe, expect, it, vi } from 'vitest'
import { computed, reactive, watch, watchEffect } from 'vue'
import type { UiMessage } from '../../types/codex'
import { activityTurnKey, transcriptItemKey } from '../../utils/turnActivity'
import { useThreadDisclosures } from './threadDisclosureState'
import { buildConversationEntries } from './threadWorkedGrouping'
import { createScopedMessageKeySnapshot } from './threadMessageScan'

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
  it('prunes only structural disclosure changes while preserving body-only updates', () => {
    const source = reactive({ messages: [command('retained')] })
    const state = useThreadDisclosures(message => JSON.stringify(['', activityTurnKey(message), message.id]), vi.fn())
    const readKeys = createScopedMessageKeySnapshot(() => '')
    const keys = computed(() => readKeys(source.messages))
    const prune = vi.fn((snapshot: readonly string[]) => state.pruneDisclosureKeys(snapshot))
    const stop = watch(keys, prune, { immediate: true, flush: 'sync' })
    const [entry] = buildConversationEntries(source.messages)
    state.toggleItem(entry, entry.groups[0], source.messages[0])
    state.itemDisclosure(source.messages[0])!.outputScrollTop = 42
    source.messages = [{ ...source.messages[0], text: 'new output' }]
    expect(prune).toHaveBeenCalledTimes(1)
    expect(state.itemDisclosure(source.messages[0])?.outputScrollTop).toBe(42)
    source.messages[0].turnId = 'accepted'
    expect(prune).toHaveBeenCalledTimes(2)
    expect(state.itemDisclosure(source.messages[0])).toBeUndefined()
    source.messages = []
    expect(prune).toHaveBeenCalledTimes(3)
    stop()
  })

  it('restores an expanded command inside Worked when returning to the same transcript only', () => {
    const commandRow = command('check')
    const entry = completed([commandRow, command('check-2')])
    const group = entry.groups[0]
    const first = useThreadDisclosures(transcriptItemKey, vi.fn(), 'main:thread-a')
    first.toggleWorkedEntry(entry)
    first.toggleActivityGroup(entry, group)
    first.toggleItem(entry, group, commandRow)
    first.itemDisclosure(commandRow)!.outputScrollTop = 1178

    for (const key of ['main:thread-b', 'panel:thread-a']) {
      const other = useThreadDisclosures(transcriptItemKey, vi.fn(), key)
      expect(other.isWorkedEntryExpanded(entry)).toBe(false)
      expect(other.isItemExpanded(commandRow)).toBe(false)
    }
    const restored = useThreadDisclosures(transcriptItemKey, vi.fn(), 'main:thread-a')
    expect(restored.isWorkedEntryExpanded(entry)).toBe(true)
    expect(restored.isActivityGroupExpanded(group)).toBe(true)
    expect(restored.itemDisclosure(commandRow)?.outputScrollTop).toBe(1178)
    restored.pruneDisclosures([])
    expect(useThreadDisclosures(transcriptItemKey, vi.fn(), 'main:thread-a').isWorkedEntryExpanded(entry)).toBe(false)
  })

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
    state.itemDisclosure(first)!.outputFollowsBottom = false
    expect(render).toHaveBeenCalledTimes(1)
    stop()

    const done = completed([{ ...first }, command('test')])
    const group = done.groups[0]
    state.toggleActivityGroup(done, group)
    state.toggleActivityGroup(done, group)
    state.toggleWorkedEntry(done)
    state.toggleWorkedEntry(done)
    expect(state.itemDisclosure(group.messages[0])?.outputScrollTop).toBe(11140)
    expect(state.itemDisclosure(group.messages[0])?.outputFollowsBottom).toBe(false)
    expect(state.itemDisclosure(command('build', 'second'))).toBeUndefined()
    state.itemDisclosure(first)!.outputScrollTop = 0
    expect(state.itemDisclosure(group.messages[0])?.outputScrollTop).toBe(0)
    state.itemDisclosure(first)!.outputFollowsBottom = true
    expect(state.itemDisclosure(group.messages[0])?.outputFollowsBottom).toBe(true)
    state.pruneDisclosures([])
    expect(state.itemDisclosure(first)).toBeUndefined()
  })

  it('retains the explicit output offset and follow intent after closing and reopening an item', () => {
    const state = useThreadDisclosures(transcriptItemKey, vi.fn())
    const message = command('close-reopen')
    const [entry] = buildConversationEntries([message])
    const group = entry.groups[0]

    state.toggleItem(entry, group, message)
    state.itemDisclosure(message)!.outputScrollTop = 0
    state.itemDisclosure(message)!.outputFollowsBottom = false
    state.toggleItem(entry, group, message)
    expect(state.itemDisclosure(message)).toBeUndefined()

    state.toggleItem(entry, group, message)
    expect(state.itemDisclosure(message)).toMatchObject({ outputScrollTop: 0, outputFollowsBottom: false })
    state.toggleItem(entry, group, message)
    state.pruneDisclosures([])
    state.toggleItem(entry, group, message)
    expect(state.itemDisclosure(message)).toEqual({ outputScrollTop: 0 })
  })

  it('bounds closed output bookmarks and restores the newest retained bookmark', () => {
    const state = useThreadDisclosures(transcriptItemKey, vi.fn())
    const messages = Array.from({ length: 129 }, (_, index) => command('bounded-' + index))
    const entries = messages.map(message => buildConversationEntries([message])[0])
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]
      const entry = entries[index]
      state.toggleItem(entry, entry.groups[0], message)
      state.itemDisclosure(message)!.outputScrollTop = index + 1
      state.itemDisclosure(message)!.outputPage = index + 1
      state.itemDisclosure(message)!.outputFollowsBottom = false
      state.toggleItem(entry, entry.groups[0], message)
    }

    state.toggleItem(entries[0], entries[0].groups[0], messages[0])
    expect(state.itemDisclosure(messages[0])).toEqual({ outputScrollTop: 0 })
    state.toggleItem(entries[128], entries[128].groups[0], messages[128])
    expect(state.itemDisclosure(messages[128])).toMatchObject({ outputScrollTop: 129, outputPage: 129, outputFollowsBottom: false })
  })

  it('keeps paged tool reading bookmarks across closing, transcript return and regrouping only for the owning item', () => {
    const state = useThreadDisclosures(transcriptItemKey, vi.fn(), 'main:paged-tool')
    const item: UiMessage = {
      id: 'same-id', turnId: 'first', role: 'system', text: 'Lookup', messageType: 'mcpToolCall',
      toolCall: { name: 'Lookup', kind: 'mcp', status: 'completed', output: 'preview' },
    }
    const entry = completed([item])
    state.toggleItem(entry, entry.groups[0], item)
    const bookmark = state.itemDisclosure(item)!
    bookmark.outputPage = 1
    bookmark.outputScrollTop = 480
    state.toggleItem(entry, entry.groups[0], item)
    const returned = useThreadDisclosures(transcriptItemKey, vi.fn(), 'main:paged-tool')
    returned.toggleItem(entry, entry.groups[0], item)
    expect(returned.itemDisclosure(item)).toBe(bookmark)
    expect(returned.itemDisclosure(item)).toMatchObject({ outputPage: 1, outputScrollTop: 480 })
    expect(returned.itemDisclosure({ ...item, turnId: 'second' })).toBeUndefined()
    expect(useThreadDisclosures(transcriptItemKey, vi.fn(), 'panel:paged-tool').itemDisclosure(item)).toBeUndefined()
    expect(useThreadDisclosures(transcriptItemKey, vi.fn(), 'main:another-tool').itemDisclosure(item)).toBeUndefined()
    returned.pruneDisclosures([])
    expect(returned.itemDisclosure(item)).toBeUndefined()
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
