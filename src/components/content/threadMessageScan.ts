import type { UiMessage } from '../../types/codex'
import { activityTurnKey } from '../../utils/turnActivity'

/** Keep unchanged archive bodies out of repeated discovery scans. Reading
 * text on a hit still lets Vue observe an in-place correction. */
export function createMessageTextSearch(matches: (text: string) => boolean) {
  const results = new WeakMap<Pick<UiMessage, 'text'>, { text: string; matches: boolean }>()
  return (messages: readonly Pick<UiMessage, 'text'>[]): boolean => messages.some(message => {
    const text = message.text
    const previous = results.get(message)
    if (previous?.text === text) return previous.matches
    const found = matches(text)
    results.set(message, { text, matches: found })
    return found
  })
}

/** Disclosure membership depends on the owning thread, turn and item, not
 * body/output updates. Retain its array and encoded keys until that changes. */
export function createScopedMessageKeySnapshot(getThreadId: () => string) {
  const encoded = new WeakMap<UiMessage, { threadId: string; turnKey: string; id: string; key: string }>()
  let previous: readonly string[] = []
  return (messages: readonly UiMessage[]): readonly string[] => {
    const threadId = getThreadId()
    let next: string[] | undefined
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]
      // Read identity fields even on cache hits to track in-place rekeys.
      const id = message.id
      const turnKey = activityTurnKey(message)
      const cached = encoded.get(message)
      const unchanged = cached && cached.threadId === threadId && cached.turnKey === turnKey && cached.id === id
      const key = unchanged ? cached.key : JSON.stringify([threadId, turnKey, id])
      if (!unchanged) encoded.set(message, { threadId, turnKey, id, key })
      if (!next && previous[index] !== key) next = previous.slice(0, index)
      next?.push(key)
    }
    if (!next && previous.length === messages.length) return previous
    previous = next ?? previous.slice(0, messages.length)
    return previous
  }
}
