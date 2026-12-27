import { row } from '../utils/sseSnapshots.js'

const PRIVATE_TURN_ITEM_TYPES = new Set([
  'rawResponse', 'rawResponseItem', 'rawReasoning', 'raw_response', 'raw_response_item', 'raw_reasoning', 'agent_reasoning',
])

export function hiddenTurnItem(item: Record<string, unknown>): boolean {
  if (item.hidden === true || (typeof item.type === 'string' && PRIVATE_TURN_ITEM_TYPES.has(item.type))) return true
  if (item.type !== 'agentMessage') return false
  const display = row(item.moderation)?.display ?? item.display
  return display != null && row(display)?.mode !== 'show'
}

export function withoutPrivateFields(item: Record<string, unknown>): Record<string, unknown> {
  let visible: Record<string, unknown> | undefined
  for (const key of PRIVATE_TURN_ITEM_TYPES) {
    if (!Object.hasOwn(item, key)) continue
    visible ??= { ...item }
    delete visible[key]
  }
  return visible ?? item
}
