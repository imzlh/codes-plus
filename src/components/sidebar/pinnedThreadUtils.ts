import { shallowRef } from 'vue'
import { getPinnedThreadState, persistPinnedThreadIds } from '../../api/codexGateway'

type PinEdit = (current: string[]) => string[]

export function usePinnedThreads() {
  const ids = shallowRef<string[]>([])
  const initialEdits: PinEdit[] = []
  let loaded = false

  function publish(previous: string[], next: string[]): void {
    const changed = next.length !== previous.length || next.some((id, index) => id !== previous[index])
    ids.value = changed ? next : previous
    if (changed) void persistPinnedThreadIds(next)
  }

  void getPinnedThreadState().then(({ threadIds }) => {
    const initial = Array.isArray(threadIds)
      ? [...new Set(threadIds.filter((id) => typeof id === 'string').map((id) => id.trim()).filter(Boolean))]
      : []
    loaded = true
    publish(initial, initialEdits.reduce((current, edit) => edit(current), initial))
    initialEdits.length = 0
  })

  function editPins(edit: PinEdit): void {
    if (!loaded) initialEdits.push(edit)
    else publish(ids.value, edit(ids.value))
  }

  function removeThreadPins(removed: string[]): void {
    if (!removed.length) return
    const removedIds = new Set(removed)
    editPins((current) => current.filter((id) => !removedIds.has(id)))
  }

  function toggleThreadPin(threadId: string): void {
    editPins((current) => current.includes(threadId)
      ? current.filter((id) => id !== threadId)
      : [threadId, ...current])
  }

  return { ids, removeThreadPins, toggleThreadPin }
}

export function reconcilePinnedThreadIds(
  pinnedThreadIds: string[],
  loadedThreadIds: Set<string>,
  options: { canPruneMissing: boolean },
): string[] {
  if (!options.canPruneMissing) return pinnedThreadIds
  return pinnedThreadIds.filter((threadId) => loadedThreadIds.has(threadId))
}
