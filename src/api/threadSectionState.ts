import type { ThreadSection, ThreadSectionChangedNotification } from './threadSections'

export type ThreadSectionState = {
  sections: ThreadSection[]
  /** Server assignments may briefly reference a not-yet-loaded section. */
  sectionIdByThreadId: Record<string, string>
}

export type ThreadSectionGroup = {
  section: ThreadSection | null
  threadIds: string[]
}

export function emptyThreadSectionState(): ThreadSectionState {
  return { sections: [], sectionIdByThreadId: {} }
}

export function replaceThreadSections(
  state: ThreadSectionState,
  sections: readonly ThreadSection[],
): ThreadSectionState {
  const seen = new Set<string>()
  const unique = sections.filter(section => {
    if (!section.id || seen.has(section.id)) return false
    seen.add(section.id)
    return true
  })
  return { ...state, sections: [...unique] }
}

export function applyThreadSectionChanged(
  state: ThreadSectionState,
  change: ThreadSectionChangedNotification,
): ThreadSectionState {
  const threadId = change.threadId.trim()
  if (!threadId) return state
  const next = { ...state.sectionIdByThreadId }
  if (change.sectionId === null) delete next[threadId]
  else if (change.sectionId.trim()) next[threadId] = change.sectionId.trim()
  else return state
  return { ...state, sectionIdByThreadId: next }
}

/** Remove a deleted section locally; its threads fall back to the unassigned group. */
export function removeThreadSection(state: ThreadSectionState, sectionId: string): ThreadSectionState {
  const id = sectionId.trim()
  const sections = state.sections.filter(section => section.id !== id)
  const assignments = Object.fromEntries(Object.entries(state.sectionIdByThreadId)
    .filter(([, assignedSectionId]) => assignedSectionId !== id))
  return { sections, sectionIdByThreadId: assignments }
}

export function sectionIdForThread(state: ThreadSectionState, threadId: string): string | null {
  const sectionId = state.sectionIdByThreadId[threadId]
  return sectionId && state.sections.some(section => section.id === sectionId) ? sectionId : null
}

/** Preserve server section order and empty sections; unknown assignments safely fall back. */
export function groupThreadIdsBySection(
  state: ThreadSectionState,
  threadIds: readonly string[],
): ThreadSectionGroup[] {
  const buckets = new Map<string, string[]>(state.sections.map(section => [section.id, []]))
  const unassigned: string[] = []
  for (const threadId of threadIds) {
    const sectionId = sectionIdForThread(state, threadId)
    const bucket = sectionId ? buckets.get(sectionId) : undefined
    if (bucket) bucket.push(threadId)
    else unassigned.push(threadId)
  }
  return [
    ...state.sections.map(section => ({ section, threadIds: buckets.get(section.id) ?? [] })),
    ...(unassigned.length ? [{ section: null, threadIds: unassigned }] : []),
  ]
}
