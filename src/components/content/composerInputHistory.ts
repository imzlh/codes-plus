import type { UiMessage } from '../../types/codex'
import { transcriptItemKey } from '../../utils/turnActivity'

export type ComposerInputHistoryCursor = {
  /** -1 means that the user is editing the current draft. */
  index: number
  /** Draft to restore when ArrowDown leaves the history list. */
  draftBeforeHistory: string
}

export const EMPTY_COMPOSER_INPUT_HISTORY_CURSOR: ComposerInputHistoryCursor = {
  index: -1,
  draftBeforeHistory: '',
}

export type ComposerInputHistoryMove = {
  draft: string
  cursor: ComposerInputHistoryCursor
  /** True when the key should prevent the textarea's default cursor movement. */
  handled: boolean
}

export type ComposerHistoryMessage = Pick<UiMessage, 'id' | 'turnId' | 'turnIndex' | 'text'>
export type ComposerHistoryPage = { oldestKey: string; texts: string[] }

/** Keep the original newer messages stable while more history is prepended. */
export function readComposerHistoryPage(
  messages: readonly ComposerHistoryMessage[] = [],
  snapshot?: ComposerHistoryPage | null,
): ComposerHistoryPage {
  const boundary = snapshot ? messages.findIndex((item) => transcriptItemKey(item) === snapshot.oldestKey) : messages.length
  if (snapshot && boundary <= 0) return snapshot
  const older = messages.slice(0, boundary).filter((message) => message.text.trim().length > 0)
  return {
    oldestKey: older.length ? transcriptItemKey(older[0]) : snapshot?.oldestKey ?? '',
    texts: [...older.map((message) => message.text), ...(snapshot?.texts ?? [])],
  }
}

/** Only begin history browsing at the corresponding edge of the current text. */
export function isComposerHistoryCaretBoundary(
  text: string,
  selectionStart: number | null,
  selectionEnd: number | null,
  key: 'ArrowUp' | 'ArrowDown',
): boolean {
  if (!isComposerHistoryCaretEdge(text, selectionStart, selectionEnd)) return false
  if (key === 'ArrowDown') return selectionEnd === text.length
  return selectionStart === 0 || !text.includes('\n')
}

export function isComposerHistoryCaretEdge(
  text: string,
  selectionStart: number | null,
  selectionEnd: number | null,
): boolean {
  return selectionStart !== null
    && selectionEnd !== null
    && selectionStart === selectionEnd
    && (selectionStart === 0 || selectionEnd === text.length)
}

/**
 * Move through sent user messages without losing the draft that was present
 * before the first ArrowUp. The cursor is deliberately index based so the
 * caller can keep navigation stable when an edge is reached.
 */
export function moveComposerInputHistory(
  history: readonly string[],
  currentDraft: string,
  cursor: ComposerInputHistoryCursor,
  direction: -1 | 1,
): ComposerInputHistoryMove {
  if (history.length === 0) {
    return { draft: currentDraft, cursor, handled: false }
  }

  if (direction < 0) {
    const startIndex = cursor.index >= 0 ? cursor.index : history.length
    const nextIndex = Math.max(0, startIndex - 1)
    return {
      draft: history[nextIndex] ?? '',
      cursor: {
        index: nextIndex,
        draftBeforeHistory: cursor.index >= 0 ? cursor.draftBeforeHistory : currentDraft,
      },
      handled: true,
    }
  }

  if (cursor.index < 0) {
    return { draft: currentDraft, cursor, handled: false }
  }

  if (cursor.index < history.length - 1) {
    const nextIndex = cursor.index + 1
    return {
      draft: history[nextIndex] ?? '',
      cursor: { ...cursor, index: nextIndex },
      handled: true,
    }
  }

  return {
    draft: cursor.draftBeforeHistory,
    cursor: { ...EMPTY_COMPOSER_INPUT_HISTORY_CURSOR },
    handled: true,
  }
}
