import { reactive, shallowReactive } from 'vue'
import type { UiMessage } from '../../types/codex'
import { activityGroupNeedsDisclosure, type ConversationEntry, type WorkedActivityGroup } from './threadWorkedGrouping'

export type ItemDisclosure = { outputScrollTop: number }

function createDisclosureState() {
  return {
    expandedItems: shallowReactive(new Map<string, ItemDisclosure>()),
    itemDetails: reactive(new Map<string, Set<string>>()),
    groupExpansion: reactive(new Map<string, boolean>()),
    workedExpansion: reactive(new Map<string, boolean>()),
  }
}

// Restore the same disclosure tree before the scroll bookmark is applied.
// Keep only keys, preferences and offsets, never message bodies or callbacks.
const disclosures = new Map<string, ReturnType<typeof createDisclosureState>>()

function readDisclosures(key: string) {
  if (!key) return createDisclosureState()
  const state = disclosures.get(key) ?? createDisclosureState()
  disclosures.delete(key)
  disclosures.set(key, state)
  if (disclosures.size > 32) disclosures.delete(disclosures.keys().next().value!)
  return state
}

export function useThreadDisclosures(messageKey: (message: UiMessage) => string, pauseFollowing: () => void, key = '') {
  const { expandedItems, itemDetails, groupExpansion, workedExpansion } = readDisclosures(key)

  function itemDisclosure(message: UiMessage): ItemDisclosure | undefined {
    return expandedItems.get(messageKey(message))
  }

  function isItemExpanded(message: UiMessage): boolean {
    return !!itemDisclosure(message)
  }

  function groupPreference(group: WorkedActivityGroup): boolean | undefined {
    const explicit = groupExpansion.get(messageKey(group.messages[0]))
    if (explicit !== undefined || !expandedItems.size) return explicit
    return group.messages.some(isItemExpanded) ? true : undefined
  }

  function isActivityGroupExpanded(group: WorkedActivityGroup): boolean {
    return groupPreference(group) ?? group.kind === 'image'
  }

  // Steering creates several disclosures in one turn. Anchor each to its
  // first real item so it survives a live marker being replaced by history.
  function workedKey(entry: ConversationEntry): string {
    return messageKey(entry.groups[0].messages[0])
  }

  function isWorkedEntryExpanded(entry: ConversationEntry): boolean {
    if (!entry.worked) return false
    return workedExpansion.get(workedKey(entry))
      ?? (entry.streaming === true || entry.groups.some(group => group.collapsible && groupPreference(group)))
  }

  function hasWorkedPreference(entry: ConversationEntry): boolean {
    return !!entry.worked && workedExpansion.has(workedKey(entry))
  }

  function toggleWorkedEntry(entry: ConversationEntry): void {
    if (!entry.worked) return
    const expanded = !isWorkedEntryExpanded(entry)
    if (expanded) pauseFollowing()
    workedExpansion.set(workedKey(entry), expanded)
  }

  function toggleActivityGroup(entry: ConversationEntry, group: WorkedActivityGroup): void {
    const expanded = !isActivityGroupExpanded(group)
    if (expanded) pauseFollowing()
    groupExpansion.set(messageKey(group.messages[0]), expanded)
    if (entry.worked && group.collapsible) workedExpansion.set(workedKey(entry), true)
  }

  function toggleItem(entry: ConversationEntry, group: WorkedActivityGroup, message: UiMessage): void {
    const key = messageKey(message)
    const grouped = activityGroupNeedsDisclosure(group)
    if (!expandedItems.delete(key)) {
      pauseFollowing()
      expandedItems.set(key, { outputScrollTop: 0 })
      if (!grouped) groupExpansion.delete(key)
    }
    if (grouped) groupExpansion.set(messageKey(group.messages[0]), true)
    if (entry.worked && group.collapsible) workedExpansion.set(workedKey(entry), true)
  }

  function toggleItemDetail(message: UiMessage, detail: string): void {
    const key = messageKey(message)
    const details = itemDetails.get(key) ?? new Set<string>()
    if (!details.delete(detail)) {
      pauseFollowing()
      details.add(detail)
    }
    if (details.size) itemDetails.set(key, details)
    else itemDetails.delete(key)
  }

  function pruneDisclosures(messages: readonly UiMessage[]): void {
    if (!expandedItems.size && !itemDetails.size && !groupExpansion.size && !workedExpansion.size) return
    const items = new Set(messages.map(messageKey))
    for (const keys of [expandedItems, itemDetails, groupExpansion, workedExpansion]) {
      for (const key of keys.keys()) if (!items.has(key)) keys.delete(key)
    }
  }

  return {
    isItemExpanded, itemDisclosure, itemDetails, isActivityGroupExpanded, isWorkedEntryExpanded, hasWorkedPreference,
    toggleItem, toggleItemDetail, toggleActivityGroup, toggleWorkedEntry, pruneDisclosures,
  }
}
