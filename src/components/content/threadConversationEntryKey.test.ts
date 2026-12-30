import { computed, reactive } from 'vue'
import { describe, expect, it } from 'vitest'
import type { UiMessage } from '../../types/codex'
import { createConversationEntryKey } from './threadConversationEntryKey'
import { buildThreadMessageRailIndex } from './threadMessageRail'
import type { ConversationEntry } from './threadWorkedGrouping'

function message(turnId?: string, turnIndex?: number): UiMessage {
  return { id: 'message', role: 'assistant', text: '', turnId, turnIndex }
}

function entry(id: string, first?: UiMessage): ConversationEntry {
  return { id, groups: first ? [{ id: 'group', kind: 'message', sourceIndex: 0, collapsible: false, messages: [first] }] : [] }
}

describe('conversation entry interaction keys', () => {
  it('keeps exact JSON encoding for scoped IDs and escaped text', () => {
    const key = createConversationEntryKey(() => 'thread:"\\\u0000中文')
    const row = entry('row:"\\\u0000🙂', message('  turn:quoted"\\\u0000  '))
    expect(key(row)).toBe(JSON.stringify(['thread:"\\\u0000中文', 'id:turn:quoted"\\\u0000', 'row:"\\\u0000🙂']))
    expect(key(row)).toBe(JSON.stringify(['thread:"\\\u0000中文', 'id:turn:quoted"\\\u0000', 'row:"\\\u0000🙂']))
  })

  it('uses the Worked marker before the first group and leaves a stopped marker out of the key', () => {
    const key = createConversationEntryKey(() => 'thread')
    const row = entry('row', message('group-turn'))
    row.worked = message('worked-turn')
    row.stopped = message('stopped-turn')
    expect(key(row)).toBe('["thread","id:worked-turn","row"]')
    row.worked = undefined
    expect(key(row)).toBe('["thread","id:group-turn","row"]')
    row.groups = []
    expect(key(row)).toBe('["thread","","row"]')
  })

  it('updates the same row when its ID, first message, or turn attribution changes', () => {
    const key = createConversationEntryKey(() => 'thread')
    const first = message(undefined, 0)
    const row = entry('pending', first)
    expect(key(row)).toBe('["thread","index:0","pending"]')
    first.turnId = '  accepted  '
    row.id = 'saved'
    expect(key(row)).toBe('["thread","id:accepted","saved"]')
    first.turnId = '  '
    first.turnIndex = 3
    expect(key(row)).toBe('["thread","index:3","saved"]')
    row.groups[0].messages[0] = message('replacement')
    expect(key(row)).toBe('["thread","id:replacement","saved"]')
  })

  it('isolates repeated row IDs across turns and current thread changes', () => {
    let thread = 'A'
    const key = createConversationEntryKey(() => thread)
    const first = entry('same', message('one'))
    const second = entry('same', message('two'))
    expect(key(first)).toBe('["A","id:one","same"]')
    expect(key(second)).toBe('["A","id:two","same"]')
    thread = 'B'
    expect(key(first)).toBe('["B","id:one","same"]')
    thread = 'A'
    expect(key(first)).toBe('["A","id:one","same"]')
  })

  it('preserves empty and missing runtime values without changing JSON array semantics', () => {
    const key = createConversationEntryKey(() => undefined as unknown as string)
    const row = entry(undefined as unknown as string)
    expect(key(row)).toBe('[null,"",null]')
    expect(key(row)).toBe('[null,"",null]')
    row.id = ''
    expect(key(row)).toBe('[null,"",""]')
  })

  it('keeps tracking in-place changes after consecutive Vue cache hits', () => {
    const state = reactive({ thread: 'thread', revision: 0, row: entry('row', message(undefined, 0)) })
    const key = createConversationEntryKey(() => state.thread)
    const value = computed(() => { void state.revision; return key(state.row) })
    const prime = () => { state.revision++; void value.value; state.revision++; void value.value }
    expect(value.value).toBe('["thread","index:0","row"]')
    prime()
    state.row.id = 'saved'
    expect(value.value).toBe('["thread","index:0","saved"]')
    prime()
    state.row.groups[0].messages[0].turnIndex = 4
    expect(value.value).toBe('["thread","index:4","saved"]')
    prime()
    state.row.groups[0].messages[0].turnId = 'accepted'
    expect(value.value).toBe('["thread","id:accepted","saved"]')
    prime()
    state.row.worked = message('worked')
    expect(value.value).toBe('["thread","id:worked","saved"]')
    prime()
    state.row.worked.turnId = 'completed'
    expect(value.value).toBe('["thread","id:completed","saved"]')
    prime()
    state.row.worked = undefined
    state.row.groups[0].messages[0] = message('replacement')
    expect(value.value).toBe('["thread","id:replacement","saved"]')
    prime()
    state.row.groups[0].messages[0] = message('replacement')
    expect(value.value).toBe('["thread","id:replacement","saved"]')
    prime()
    state.row.groups[0].messages[0].turnId = 'replacement-updated'
    expect(value.value).toBe('["thread","id:replacement-updated","saved"]')
    prime()
    state.thread = 'other'
    expect(value.value).toBe('["other","id:replacement-updated","saved"]')
    prime()
    state.row.groups = []
    expect(value.value).toBe('["other","","saved"]')
  })

  it('uses the same row keys as the message rail for prompt ownership', () => {
    const prompt: UiMessage = { id: 'ask', role: 'user', messageType: 'userMessage', text: 'Inspect', turnId: 'turn' }
    const rows = [entry('prompt', prompt), entry('work', message('turn')), entry('answer', message('turn'))]
    const key = createConversationEntryKey(() => 'thread')
    const rail = buildThreadMessageRailIndex(rows, 'thread')
    expect(rail.prompts).toEqual([{ index: 0, position: 1, key: key(rows[0]) }])
    expect(rows.map(row => rail.ownerByKey.get(key(row)))).toEqual([0, 0, 0])
  })
})
