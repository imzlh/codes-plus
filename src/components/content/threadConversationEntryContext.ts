import { inject, type InjectionKey, type Ref } from 'vue'
import type { UiFileChange, UiMessage, UiMessageImage } from '../../types/codex'
import type { useThreadDisclosures } from './threadDisclosureState'
import type { WorkedActivityGroup } from './threadWorkedGrouping'
import type { InlineSegment } from './threadInlineSegments'
import type { ListItem, MessageBlock } from './threadMarkdownBlocks'
import type { ThreadImageOwner } from './useThreadImageSource'

/** One controller per mounted conversation. Refs stay live without making a
 * fresh parent-render prop or scoped slot for every historical entry. */
export type ConversationEntryContext = {
  activeThreadId: Readonly<Ref<string>>
  cwd: Readonly<Ref<string>>
  readOnly: Readonly<Ref<boolean | undefined>>
  implementDisabled: Readonly<Ref<boolean | undefined>>
  errorActionsReadOnly: Readonly<Ref<boolean>>
  retryTurnId: Readonly<Ref<string | undefined>>
  textAnimationsEnabled: Readonly<Ref<boolean>>
  autoFollowOutput: Readonly<Ref<boolean>>
  highlightCacheVersion: Readonly<Ref<number>>
  mathRenderVersion: Readonly<Ref<number>>
  goalElapsedTime: Readonly<Ref<string>>
  copiedResponseAnchorId: Readonly<Ref<string>>
  disclosures: Readonly<Ref<ReturnType<typeof useThreadDisclosures>>>
  messageStateKey: (message: UiMessage) => string
  groupIsLive: (group: WorkedActivityGroup) => boolean
  isEditingHistoryMessage: (message: UiMessage) => boolean
  isGoalSource: (message: UiMessage) => boolean
  isGoalAnswer: (message: UiMessage) => boolean
  isPlanCollapsed: (message: UiMessage) => boolean
  showMessageToolbar: (message: UiMessage) => boolean
  showCopyResponseButton: (message: UiMessage) => boolean
  showEditMessageButton: (message: UiMessage) => boolean
  showForkResponseButton: (message: UiMessage) => boolean
  getMessageBlocks: (message: UiMessage) => MessageBlock[]
  getInlineSegments: (text: string) => InlineSegment[]
  toBrowseUrl: (path: string) => string
  renderListItemContentAsHtml: (item: ListItem) => string
  renderCachedHighlightedCodeAsHtml: (language: string, value: string) => string
  renderMarkdownBlocksAsHtml: (text: string) => string
  imageOwner: (message: UiMessage) => ThreadImageOwner | undefined
  openAttachment: (message: UiMessage, index: number) => void
  openImageModal: (images: UiMessageImage[], index: number, owner?: ThreadImageOwner) => void
  openFileChange: (message: UiMessage, change: UiFileChange | null) => void
  downloadPlan: (message: UiMessage) => void
  copyResponse: (message: UiMessage) => Promise<boolean>
  togglePlanCollapsed: (message: UiMessage) => void
  implementPlan: (message: UiMessage) => void
  editMessage: (message: UiMessage) => void
  forkResponse: (message: UiMessage) => void
  selectThread: (threadId: string) => void
  selectModel: () => void
  retryTurn: (turnId?: string) => void
}

export const conversationEntryContextKey: InjectionKey<ConversationEntryContext> = Symbol('conversation-entry')

export function useConversationEntryContext(): ConversationEntryContext {
  const context = inject(conversationEntryContextKey)
  if (!context) throw new Error('Conversation entry requires its conversation controller')
  return context
}
