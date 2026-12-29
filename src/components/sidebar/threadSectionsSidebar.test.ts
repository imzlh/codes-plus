import { describe, expect, it } from 'vitest'
import { applyThreadSectionChanged, emptyThreadSectionState, replaceThreadSections } from '../../api/threadSectionState'
import type { ThreadSection } from '../../api/threadSections'
import type { UiThread } from '../../types/codex'
import { isLoadedThreadInKnownSection, loadedThreadSectionGroups } from './threadSectionsSidebar'

const thread = (id: string, extra: Partial<UiThread> = {}): UiThread => ({
  id,
  title: id,
  projectName: '/workspace',
  path: '',
  cwd: '/workspace',
  hasWorktree: false,
  createdAtIso: '',
  updatedAtIso: '',
  preview: '',
  unread: false,
  inProgress: false,
  ...extra,
})
const section = (id: string): ThreadSection => ({ id, name: id.toUpperCase(), appearance: null })

describe('sidebar thread sections', () => {
  it('keeps empty sections and groups only loaded top-level conversations once', () => {
    let state = replaceThreadSections(emptyThreadSectionState(), [section('review'), section('later')])
    state = applyThreadSectionChanged(state, { threadId: 'one', sectionId: 'review' })
    state = applyThreadSectionChanged(state, { threadId: 'agent', sectionId: 'review' })

    expect(loadedThreadSectionGroups(state, [
      thread('one'), thread('one'), thread('agent', { parentThreadId: 'one' }), thread('other'),
    ])).toEqual([
      { section: section('review'), threads: [thread('one')] },
      { section: section('later'), threads: [] },
    ])
    expect(isLoadedThreadInKnownSection(state, 'one')).toBe(true)
    expect(isLoadedThreadInKnownSection(state, 'other')).toBe(false)
  })

  it('falls back when an assignment references an unknown section', () => {
    const state = applyThreadSectionChanged(emptyThreadSectionState(), { threadId: 'one', sectionId: 'deleted-elsewhere' })
    expect(loadedThreadSectionGroups(state, [thread('one')])).toEqual([])
    expect(isLoadedThreadInKnownSection(state, 'one')).toBe(false)
  })

  it('hides excluded threads from section rows without dropping their section or assignment', () => {
    let state = replaceThreadSections(emptyThreadSectionState(), [section('review'), section('later')])
    state = applyThreadSectionChanged(state, { threadId: 'one', sectionId: 'review' })

    expect(loadedThreadSectionGroups(state, [thread('one')], new Set(['one']))).toEqual([
      { section: section('review'), threads: [] },
      { section: section('later'), threads: [] },
    ])
    expect(isLoadedThreadInKnownSection(state, 'one')).toBe(true)
  })
})
