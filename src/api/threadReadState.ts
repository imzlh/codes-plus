import type { UiThreadReadState } from '../types/codex.js'

export function normalizeThreadReadState(value: unknown): UiThreadReadState | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const { revision, firstUnread } = value as Record<string, unknown>
  if (typeof revision !== 'string' || !revision.trim()) return undefined
  if (firstUnread === null) return { revision, firstUnread: null }
  if (!firstUnread || typeof firstUnread !== 'object' || Array.isArray(firstUnread)) return undefined
  const { type, turnId } = firstUnread as Record<string, unknown>
  if (type === 'threadStart') return { revision, firstUnread: { type } }
  if (type === 'turn' && typeof turnId === 'string' && turnId.trim()) {
    return { revision, firstUnread: { type, turnId } }
  }
  return undefined
}
