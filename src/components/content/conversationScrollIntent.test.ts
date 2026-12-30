import { describe, expect, it } from 'vitest'
import {
  conversationScrollProximity,
  CONVERSATION_HISTORY_TRIGGER_GAP,
  CONVERSATION_NEAR_BOTTOM_GAP,
  CONVERSATION_PINNED_GAP,
  shouldRequestEarlierHistory,
} from './conversationScrollIntent'

describe('conversation scroll intent', () => {
  it('distinguishes the near-bottom catch-up zone from being pinned', () => {
    expect(conversationScrollProximity(0)).toEqual({ nearBottom: true, pinnedToBottom: true })
    expect(conversationScrollProximity(CONVERSATION_PINNED_GAP - 1)).toEqual({ nearBottom: true, pinnedToBottom: true })
    expect(conversationScrollProximity(CONVERSATION_PINNED_GAP)).toEqual({ nearBottom: true, pinnedToBottom: false })
    expect(conversationScrollProximity(CONVERSATION_NEAR_BOTTOM_GAP)).toEqual({ nearBottom: true, pinnedToBottom: false })
    expect(conversationScrollProximity(CONVERSATION_NEAR_BOTTOM_GAP + 1)).toEqual({ nearBottom: false, pinnedToBottom: false })
  })

  it('requests earlier history through the 200px top zone', () => {
    expect(shouldRequestEarlierHistory(64, true)).toBe(true)
    expect(shouldRequestEarlierHistory(150, true)).toBe(true)
    expect(shouldRequestEarlierHistory(CONVERSATION_HISTORY_TRIGGER_GAP, true)).toBe(true)
    expect(shouldRequestEarlierHistory(CONVERSATION_HISTORY_TRIGGER_GAP + 1, true)).toBe(false)
    expect(shouldRequestEarlierHistory(0, false)).toBe(false)
  })
})
