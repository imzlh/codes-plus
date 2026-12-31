import { reactive, shallowReactive } from 'vue'
import type { UiMessage } from '../../types/codex'
import { activityGroupNeedsDisclosure, type ConversationEntry, type WorkedActivityGroup } from './threadWorkedGrouping'
import type { ToolOutputAnchor } from './threadOutputWindow'

export type ItemDisclosure = {
  outputScrollTop: number
  /** Zero-based page for command/tool results; no output text is retained. */
  outputPage?: number
  /** Undefined until an output has been opened and its scroll intent observed. */
  outputFollowsBottom?: boolean
  /** Pending live-to-complete mapping survives a remount. The anchor keeps
   * at most 192 code units of context, never a whole output or message. */
  outputCompletion?: { key: string; followsBottom: boolean; anchor?: ToolOutputAnchor }
}

function createDisclosureState() {
  return {
    expandedItems: shallowReactive(new Map<string, ItemDisclosure>()),
    // A tool may be deliberately closed and reopened. Keep its last small
    // scroll bookmark separately from expansion state so the DOM can unmount
    // without losing the reading position. Pending completion anchors retain
    // only a bounded context, never the full output.
    outputPositions: new Map<string, ItemDisclosure>(),
    itemDetails: reactive(new Map<string, Set<string>>()),
    groupExpansion: reactive(new Map<string, boolean>()),
    workedExpansion: reactive(new Map<string, boolean>()),
  }
}

// Restore the same disclosure tree before the scroll bookmark is applied.
// Keep keys, preferences, offsets and bounded anchors, never whole message
// bodies or callbacks.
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
  const { expandedItems, outputPositions, itemDetails, groupExpansion, workedExpansion } = readDisclosures(key)

  function rememberOutputPosition(key: string, disclosure: ItemDisclosure): void {
    outputPositions.delete(key)
    outputPositions.set(key, disclosure)
    while (outputPositions.size > 128) outputPositions.delete(outputPositions.keys().next().value!)
  }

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
    const disclosure = expandedItems.get(key)
    if (disclosure) {
      expandedItems.delete(key)
      rememberOutputPosition(key, disclosure)
    } else {
      pauseFollowing()
      const previous = outputPositions.get(key)
      if (previous) outputPositions.delete(key)
      expandedItems.set(key, previous ?? { outputScrollTop: 0 })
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

  function hasDisclosures(): boolean {
    return !!(expandedItems.size || outputPositions.size || itemDetails.size || groupExpansion.size || workedExpansion.size)
  }

  function pruneDisclosureKeys(messageKeys: readonly string[]): void {
    if (!hasDisclosures()) return
    const items = new Set(messageKeys)
    for (const keys of [expandedItems, outputPositions, itemDetails, groupExpansion, workedExpansion]) {
      for (const key of keys.keys()) if (!items.has(key)) keys.delete(key)
    }
  }

  function pruneDisclosures(messages: readonly UiMessage[]): void {
    if (hasDisclosures()) pruneDisclosureKeys(messages.map(messageKey))
  }

  return {
    isItemExpanded, itemDisclosure, itemDetails, isActivityGroupExpanded, isWorkedEntryExpanded, hasWorkedPreference,
    toggleItem, toggleItemDetail, toggleActivityGroup, toggleWorkedEntry, hasDisclosures, pruneDisclosureKeys, pruneDisclosures,
  }
}
