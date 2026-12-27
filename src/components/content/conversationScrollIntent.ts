export const CONVERSATION_PINNED_GAP = 10
export const CONVERSATION_NEAR_BOTTOM_GAP = 96

export type ConversationScrollProximity = {
  nearBottom: boolean
  pinnedToBottom: boolean
}

export function conversationScrollProximity(gap: number): ConversationScrollProximity {
  const distance = Math.max(0, gap)
  return {
    nearBottom: distance <= CONVERSATION_NEAR_BOTTOM_GAP,
    pinnedToBottom: distance < CONVERSATION_PINNED_GAP,
  }
}

/** New items can catch up from near the bottom; one growing item follows only when pinned. */
export function shouldFollowTranscriptChange(input: {
  tailItemChanged: boolean
  nearBottom: boolean
  pinnedToBottom: boolean
}): boolean {
  return input.tailItemChanged ? input.nearBottom : input.pinnedToBottom
}
