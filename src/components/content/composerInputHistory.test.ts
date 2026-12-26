import { describe, expect, it } from 'vitest'
import {
  EMPTY_COMPOSER_INPUT_HISTORY_CURSOR,
  isComposerHistoryCaretBoundary,
  isComposerHistoryCaretEdge,
  moveComposerInputHistory,
  readComposerHistoryPage,
} from './composerInputHistory'

const messages = (texts: string[]) => texts.map((text, index) => ({ id: String(index), text }))

describe('composer input history', () => {
  it('only starts browsing from the corresponding text edge with a collapsed selection', () => {
    expect(isComposerHistoryCaretBoundary('prompt', 0, 0, 'ArrowUp')).toBe(true)
    expect(isComposerHistoryCaretBoundary('prompt', 6, 6, 'ArrowUp')).toBe(true)
    expect(isComposerHistoryCaretBoundary('one\ntwo', 7, 7, 'ArrowUp')).toBe(false)
    expect(isComposerHistoryCaretBoundary('prompt', 6, 6, 'ArrowDown')).toBe(true)
    expect(isComposerHistoryCaretBoundary('prompt', 3, 3, 'ArrowUp')).toBe(false)
    expect(isComposerHistoryCaretBoundary('prompt', 3, 3, 'ArrowDown')).toBe(false)
    expect(isComposerHistoryCaretBoundary('prompt', 0, 4, 'ArrowUp')).toBe(false)
    expect(isComposerHistoryCaretBoundary('prompt', null, null, 'ArrowUp')).toBe(false)
    expect(isComposerHistoryCaretEdge('prompt', 0, 0)).toBe(true)
    expect(isComposerHistoryCaretEdge('prompt', 6, 6)).toBe(true)
    expect(isComposerHistoryCaretEdge('prompt', 3, 3)).toBe(false)
    expect(isComposerHistoryCaretEdge('prompt', 0, 1)).toBe(false)
  })

  it('moves backward, holds the oldest item, then restores the current draft', () => {
    const history = readComposerHistoryPage(messages(['first', '', 'second'])).texts
    let cursor = { ...EMPTY_COMPOSER_INPUT_HISTORY_CURSOR }
    let draft = 'current draft'

    let move = moveComposerInputHistory(history, draft, cursor, -1)
    draft = move.draft; cursor = move.cursor
    expect(draft).toBe('second')
    move = moveComposerInputHistory(history, draft, cursor, -1)
    draft = move.draft; cursor = move.cursor
    expect(draft).toBe('first')
    move = moveComposerInputHistory(history, draft, cursor, -1)
    expect(move.draft).toBe('first')
    expect(move.handled).toBe(true)
    move = moveComposerInputHistory(history, move.draft, move.cursor, 1)
    expect(move.draft).toBe('second')
    move = moveComposerInputHistory(history, move.draft, move.cursor, 1)
    expect(move.draft).toBe('current draft')
    expect(move.cursor).toEqual(EMPTY_COMPOSER_INPUT_HISTORY_CURSOR)
  })

  it('does not start downward navigation without an active history cursor', () => {
    const result = moveComposerInputHistory(['one'], 'draft', { ...EMPTY_COMPOSER_INPUT_HISTORY_CURSOR }, 1)
    expect(result).toEqual({
      draft: 'draft',
      cursor: EMPTY_COMPOSER_INPUT_HISTORY_CURSOR,
      handled: false,
    })
  })

  it('keeps duplicate messages and their chronological order', () => {
    const history = readComposerHistoryPage(messages(['same', 'same', 'later'])).texts
    let cursor = { ...EMPTY_COMPOSER_INPUT_HISTORY_CURSOR }
    const first = moveComposerInputHistory(history, '', cursor, -1)
    cursor = first.cursor
    const second = moveComposerInputHistory(history, first.draft, cursor, -1)
    expect(first.draft).toBe('later')
    expect(second.draft).toBe('same')
    expect(second.cursor.index).toBe(1)
  })

  it('anchors older pages to message IDs, even when identical prompts arrive during the read', () => {
    const same = messages(['same', 'same'])
    const snapshot = readComposerHistoryPage(same)
    const expanded = readComposerHistoryPage([
      { id: 'earlier', text: 'before' }, ...same, { id: 'new', text: 'same' },
    ], snapshot)
    expect(expanded.texts).toEqual(['before', 'same', 'same'])
    expect(readComposerHistoryPage([{ id: 'unrelated', text: 'same' }], expanded)).toEqual(expanded)
  })

  it.each([
    [{ turnId: 'turn-a' }, { turnId: 'turn-b' }],
    [{ turnIndex: 0 }, { turnIndex: 1 }],
  ])('prepends an older turn that reuses the current message ID (%o, %o)', (first, second) => {
    const older = { id: 'user', text: 'A', ...first }
    const current = { id: 'user', text: 'B', ...second }
    const snapshot = readComposerHistoryPage([current])
    const expanded = readComposerHistoryPage([older, current], snapshot)

    expect(expanded.texts).toEqual(['A', 'B'])
    expect(readComposerHistoryPage([older, current], expanded).texts).toEqual(['A', 'B'])
  })
})
