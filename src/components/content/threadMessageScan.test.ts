import { computed, reactive, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { UiMessage } from '../../types/codex'
import { createMessageTextSearch, createScopedMessageKeySnapshot } from './threadMessageScan'

function row(id: string, text = ''): UiMessage {
  return { id, role: 'assistant', text, turnId: 'turn' }
}

describe('transcript discovery scans', () => {
  it('scans only changed bodies and observes corrections on an existing message', () => {
    const matches = vi.fn((text: string) => text.includes('```'))
    const search = createMessageTextSearch(matches)
    const archive = row('archive', 'Unchanged older prose')
    const tail = row('tail', 'Current')
    expect(search([archive, tail])).toBe(false)
    expect(matches).toHaveBeenCalledTimes(2)
    expect(search([archive, tail])).toBe(false)
    expect(matches).toHaveBeenCalledTimes(2)
    const delta = { ...tail, text: 'Current answer' }
    expect(search([archive, delta])).toBe(false)
    expect(matches).toHaveBeenCalledTimes(3)
    delta.text += '\n```ts\nconst n = 1'
    expect(search([archive, delta])).toBe(true)
    expect(matches).toHaveBeenCalledTimes(4)
    delta.text = 'Corrected back to prose'
    expect(search([archive, delta])).toBe(false)
    expect(matches).toHaveBeenCalledTimes(5)
  })

  it('drops transcript dependencies once the lazy highlighter is ready', () => {
    const ready = ref(false)
    const messages = ref([row('archive', 'Prose'), row('tail', 'Text')])
    const search = createMessageTextSearch(text => text.includes('```'))
    const discover = vi.fn(() => !ready.value && search(messages.value))
    const value = computed(discover)
    expect(value.value).toBe(false)
    messages.value[1].text += '\n```ts'
    expect(value.value).toBe(true)
    ready.value = true
    expect(value.value).toBe(false)
    const completedScans = discover.mock.calls.length
    messages.value[1].text += '\nlet n = 1'
    messages.value = [...messages.value, row('next', '```js')]
    expect(value.value).toBe(false)
    expect(discover).toHaveBeenCalledTimes(completedScans)
  })
})

describe('disclosure key snapshots', () => {
  it('keeps one key snapshot for output-only changes but updates insertions, removals and ordering', () => {
    const read = createScopedMessageKeySnapshot(() => 'thread')
    const archive = row('archive')
    const tail = row('tail')
    const initial = read([archive, tail])
    expect(initial).toEqual(['["thread","id:turn","archive"]', '["thread","id:turn","tail"]'])
    expect(read([archive, { ...tail, text: 'delta' }])).toBe(initial)
    const appended = read([archive, tail, row('next')])
    expect(appended).not.toBe(initial)
    expect(appended).toHaveLength(3)
    const reordered = read([tail, archive, row('next')])
    expect(reordered).not.toBe(appended)
    expect(reordered[0]).toBe(initial[1])
    const removed = read([tail])
    expect(removed).toEqual([initial[1]])
    expect(read([])).toEqual([])
  })

  it('tracks in-place item/turn rekeys after cache hits and isolates repeated IDs across threads', () => {
    const state = reactive({ thread: 'first', revision: 0, messages: [row('pending')] })
    state.messages[0].turnId = undefined
    state.messages[0].turnIndex = 0
    const read = createScopedMessageKeySnapshot(() => state.thread)
    const keys = computed(() => { void state.revision; return read(state.messages) })
    const prime = () => { state.revision++; void keys.value; state.revision++; void keys.value }
    expect(keys.value).toEqual(['["first","index:0","pending"]'])
    const initial = keys.value
    prime()
    expect(keys.value).toBe(initial)
    state.messages[0].text = 'body only'
    expect(keys.value).toBe(initial)
    state.messages[0].id = 'saved'
    expect(keys.value).toEqual(['["first","index:0","saved"]'])
    prime()
    state.messages[0].turnId = 'accepted'
    expect(keys.value).toEqual(['["first","id:accepted","saved"]'])
    prime()
    state.thread = 'second'
    expect(keys.value).toEqual(['["second","id:accepted","saved"]'])
  })
})
