import { activityTurnKey } from '../../utils/turnActivity'
import type { ConversationEntry } from './threadWorkedGrouping'

type EntryKeyState = {
  threadId: string
  turnKey: string
  id: string
  key: string
}

/** Keep disclosure and reading keys scoped to the current thread and turn. */
export function createConversationEntryKey(getThreadId: () => string): (entry: ConversationEntry) => string {
  const states = new WeakMap<ConversationEntry, EntryKeyState>()
  return (entry) => {
    // Read the complete current tuple even on a cache hit so Vue still tracks
    // optimistic rekeys and in-place changes to the first message or marker.
    const first = entry.worked ?? entry.groups[0]?.messages[0]
    const id = entry.id
    const turnKey = first ? activityTurnKey(first) : ''
    const threadId = getThreadId()
    const previous = states.get(entry)
    if (previous && previous.threadId === threadId && previous.turnKey === turnKey && previous.id === id) {
      return previous.key
    }
    const key = JSON.stringify([threadId, turnKey, id])
    states.set(entry, { threadId, turnKey, id, key })
    return key
  }
}
