import { describe, expect, it } from 'vitest'
import {
  conversationScrollProximity,
  CONVERSATION_NEAR_BOTTOM_GAP,
  CONVERSATION_PINNED_GAP,
  shouldFollowTranscriptChange,
} from './conversationScrollIntent'

describe('conversation scroll intent', () => {
  it('distinguishes the near-bottom catch-up zone from being pinned', () => {
    expect(conversationScrollProximity(0)).toEqual({ nearBottom: true, pinnedToBottom: true })
    expect(conversationScrollProximity(CONVERSATION_PINNED_GAP - 1)).toEqual({ nearBottom: true, pinnedToBottom: true })
    expect(conversationScrollProximity(CONVERSATION_PINNED_GAP)).toEqual({ nearBottom: true, pinnedToBottom: false })
    expect(conversationScrollProximity(CONVERSATION_NEAR_BOTTOM_GAP)).toEqual({ nearBottom: true, pinnedToBottom: false })
    expect(conversationScrollProximity(CONVERSATION_NEAR_BOTTOM_GAP + 1)).toEqual({ nearBottom: false, pinnedToBottom: false })
  })

  it('catches up for a new item in the near-bottom zone but does not chase an item still growing', () => {
    expect(shouldFollowTranscriptChange({ tailItemChanged: true, nearBottom: true, pinnedToBottom: false })).toBe(true)
    expect(shouldFollowTranscriptChange({ tailItemChanged: false, nearBottom: true, pinnedToBottom: false })).toBe(false)
    expect(shouldFollowTranscriptChange({ tailItemChanged: false, nearBottom: false, pinnedToBottom: true })).toBe(true)
    expect(shouldFollowTranscriptChange({ tailItemChanged: true, nearBottom: false, pinnedToBottom: false })).toBe(false)
  })
})
