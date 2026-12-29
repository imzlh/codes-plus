import { describe, expect, it } from 'vitest'
import {
  applyThreadSectionChanged,
  emptyThreadSectionState,
  groupThreadIdsBySection,
  removeThreadSection,
  replaceThreadSections,
  sectionIdForThread,
} from './threadSectionState'
import type { ThreadSection } from './threadSections'

const section = (id: string): ThreadSection => ({ id, name: id.toUpperCase(), appearance: null })

describe('thread section state model', () => {
  it('keeps empty custom sections in server order and assigns known threads without duplication', () => {
    let state = replaceThreadSections(emptyThreadSectionState(), [section('b'), section('a')])
    state = applyThreadSectionChanged(state, { threadId: 'one', sectionId: 'a' })
    state = applyThreadSectionChanged(state, { threadId: 'two', sectionId: 'b' })

    expect(groupThreadIdsBySection(state, ['one', 'two', 'three'])).toEqual([
      { section: section('b'), threadIds: ['two'] },
      { section: section('a'), threadIds: ['one'] },
      { section: null, threadIds: ['three'] },
    ])
  })

  it('updates and clears assignments from section change notifications', () => {
    let state = replaceThreadSections(emptyThreadSectionState(), [section('a'), section('b')])
    state = applyThreadSectionChanged(state, { threadId: 'thread', sectionId: 'a' })
    state = applyThreadSectionChanged(state, { threadId: 'thread', sectionId: 'b' })
    expect(sectionIdForThread(state, 'thread')).toBe('b')

    state = applyThreadSectionChanged(state, { threadId: 'thread', sectionId: null })
    expect(sectionIdForThread(state, 'thread')).toBeNull()
  })

  it('does not invent a group for unknown section IDs and clears assignments on delete', () => {
    let state = replaceThreadSections(emptyThreadSectionState(), [section('a')])
    state = applyThreadSectionChanged(state, { threadId: 'thread', sectionId: 'late-section' })
    expect(sectionIdForThread(state, 'thread')).toBeNull()
    expect(groupThreadIdsBySection(state, ['thread'])).toEqual([
      { section: section('a'), threadIds: [] },
      { section: null, threadIds: ['thread'] },
    ])

    state = applyThreadSectionChanged(state, { threadId: 'thread', sectionId: 'a' })
    state = removeThreadSection(state, 'a')
    expect(sectionIdForThread(state, 'thread')).toBeNull()
    expect(state.sections).toEqual([])
  })
})
