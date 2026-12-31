<template>
  <section
    class="conversation-root"
    @click.capture="onConversationClick"
    @contextmenu="onConversationContextMenu"
    @keydown="onConversationContextMenu"
  >
    <p v-if="isLoading" class="conversation-loading">{{ t('Loading messages...') }}</p>

    <p
      v-else-if="!writerLocked && displayMessages.length === 0 && pendingRequests.length === 0 && !liveOverlay && !goalRetry && !retryHistoryEdit"
      class="conversation-empty"
    >
      {{ t('No messages in this thread yet.') }}
    </p>

    <ul
      v-else
      ref="conversationListRef"
      class="conversation-list"
      tabindex="0"
      :aria-label="t('Conversation')"
      :data-following="autoFollowOutput"
      @keydown="onConversationKeydown"
      @scroll="onConversationScroll"
      @wheel.passive="onConversationWheel"
      @touchstart.passive="onConversationTouchStart"
      @touchmove.passive="onConversationTouchMove"
      @pointerdown="onConversationPointerDown"
    >
      <li v-if="hasMoreAbove" class="conversation-load-more">
        <button
          type="button"
          class="load-more-button"
          :disabled="isLoadingMore || isLoadingPersistedAbove"
          @click="loadMoreAbove"
        >
          {{ t(isLoadingMore || isLoadingPersistedAbove ? 'Loading earlier messages…' : historyFailed ? 'Retry' : 'Some chat history hasn’t loaded yet') }}
        </button>
      </li>
      <li v-if="parentAgentActivityMessage" class="conversation-item conversation-item-parent-agent" data-role="system">
        <div class="message-row" data-role="system">
          <div class="message-stack" data-role="system">
            <ThreadToolCallCard :data="parentAgentActivityMessage.toolCall!" :parent-activity="true" @select-thread="emit('selectThread', $event)" />
          </div>
        </div>
      </li>
      <template v-for="{ entry, rowKey } in renderEntries" :key="rowKey" v-memo="entryMemo(entry, rowKey)">
      <li
        v-if="'streamError' in entry"
        class="conversation-item"
        data-role="system"
        data-message-type="stream-error"
        :data-turn-key="entry.turnKey"
        :data-entry-key="rowKey"
      >
        <div class="message-row">
          <ThreadErrorRow :error="entry.streamError" :text-animations-enabled="isTextAnimationEnabled" live />
        </div>
      </li>
      <template v-else>
      <li
        class="conversation-item"
        :class="{
          'conversation-item-arriving': entry === visibleEntries.at(-1) && arrivingEntryKey === rowKey,
        }"
        :data-role="entryRole(entry)"
        :data-message-type="entryType(entry)"
        :data-turn-key="activityTurnKey(entry.groups[0].messages[0])"
        :data-entry-key="rowKey"
      >
        <ThreadConversationEntryBody v-if="editingEntryKey !== rowKey" :entry="entry" />
        <ThreadConversationEntryBody v-else :entry="entry">
          <template #history-editor><slot name="history-editor" /></template>
        </ThreadConversationEntryBody>
      </li>
      <li
        v-for="row in answerChangeRows(entry)"
        :key="'turn-diff:' + transcriptItemKey(row.message)"
        class="conversation-item conversation-item-turn-diff"
        data-role="system"
        data-message-type="turnDiff"
        :data-turn-key="activityTurnKey(row.message)"
        :data-entry-key="rowKey + ':turn-diff:' + row.message.id"
      >
        <div class="message-row">
          <ThreadFileChangeSummary
            v-bind="changeCardProps(row.summary)"
            @open-diff="openDiffViewer"
            @undo="undoChanges"
            @reapply="reapplyChanges"
          />
        </div>
      </li>
      <li
        v-if="unansweredChanges(entry)"
        class="conversation-item conversation-item-turn-diff"
        data-role="system"
        data-message-type="turnDiff"
        :data-turn-key="activityTurnKey(entry.groups[0].messages[0])"
        :data-entry-key="rowKey + ':turn-diff'"
      >
        <div class="message-row">
          <ThreadFileChangeSummary :summary="unansweredChanges(entry)" :cwd="cwd" read-only @open-diff="openDiffViewer" />
        </div>
      </li>
      </template>
      </template>
      <li v-if="retryHistoryEdit" class="conversation-item" data-role="user">
        <div class="message-row" data-role="user">
          <slot name="history-editor" />
        </div>
      </li>
      <li
        v-if="liveOverlay && (liveState.label || (!liveOverlay.error && liveOverlay.errorText) || (liveOverlay.error && !liveErrorEntry))"
        class="conversation-item conversation-item-overlay"
      >
        <div class="message-row">
          <div class="message-stack">
            <article class="live-overlay-inline" aria-live="polite">
              <p v-if="liveState.label" class="live-overlay-label">
                <ThinkingShimmer
                  v-if="liveState.label"
                  :message="t(liveState.label)"
                  :active="isTextAnimationEnabled"
                  :start-with-sweep="liveState.label === 'Compacting context'"
                />
              </p>
              <ThreadErrorRow v-if="liveOverlay.error" :error="liveOverlay.error" :text-animations-enabled="isTextAnimationEnabled" live />
              <div v-else-if="liveOverlay.errorText" class="live-overlay-error">
                <span>{{ liveOverlay.errorText }}</span>
              </div>
            </article>
          </div>
        </div>
      </li>
      <li v-if="goalRetry" class="conversation-item" data-role="system">
        <div class="message-row">
          <GoalAutoRetryStatus :state="goalRetry" :text-animations-enabled="isTextAnimationEnabled" @cancel="emit('cancelGoalRetry')" />
        </div>
      </li>
      <li class="conversation-bottom-anchor" aria-hidden="true" />
    </ul>

    <ThreadMessageRail
      :entries="transcript"
      :active-thread-id="activeThreadId"
      :container="conversationListRef"
      :is-complete="hasMorePersistedAbove !== true"
      :is-loading="isLoading"
      :read-only="readOnly"
      @jump="jumpToEntry"
    />

    <div
      v-if="showLiveChangesDock"
      class="conversation-live-changes"
      data-in-progress-fixed-content
      aria-live="polite"
    >
      <div class="message-row conversation-live-changes-row">
        <ThreadFileChangeSummary
          :summary="turnChanges.live"
          :cwd="cwd"
          :text-animations-enabled="isTextAnimationEnabled"
          live
          @open-diff="openDiffViewer"
        />
      </div>
    </div>

    <button
      type="button"
      class="jump-to-latest-button"
      :disabled="!showJumpToLatestButton"
      :aria-hidden="!showJumpToLatestButton"
      :data-tooltip="t('Jump to latest')"
      :aria-label="t('Jump to latest output')"
      @click="jumpToLatest"
    >
      <span class="jump-to-latest-face" aria-hidden="true">
        <span v-if="liveOverlay && !liveOverlay.errorText" class="jump-to-latest-dots" :data-animated="isTextAnimationEnabled">
          <span /><span /><span />
        </span>
        <IconCodexArrowUp class="jump-to-latest-icon" />
      </span>
    </button>

    <OverlayTransition kind="detail">
      <ThreadAttachmentPreview
        v-if="attachmentPreview"
        :key="attachmentPreview.key"
        :images="attachmentPreview.images"
        :files="attachmentPreview.files"
        :owner="attachmentPreview.owner"
        :initial-index="attachmentPreview.index"
        :cwd="props.cwd"
        @close="attachmentPreview = null"
      />
    </OverlayTransition>

    <OverlayTransition kind="preview">
      <ThreadImagePreview
        v-if="imagePreview"
        :images="imagePreview.images"
        :owner="imagePreview.owner"
        :initial-index="imagePreview.index"
        @close="imagePreview = null"
      />
    </OverlayTransition>

    <ContextActionMenu
      v-if="conversationMenu"
      :anchor="conversationMenu.anchor"
      :items="conversationMenu.items"
      @select="selectConversationAction"
      @close="conversationMenu = null"
    />
    <OverlayTransition kind="detail">
      <ThreadToolOutputPreview
        v-if="activeToolOutputPreview && toolOutputPreview"
        :key="toolOutputPreview.key"
        :thread-id="activeThreadId"
        :message="activeToolOutputPreview"
        @close="toolOutputPreview = null"
      />
    </OverlayTransition>
    <div v-if="contextActionStatus" class="conversation-context-status" role="status" aria-live="polite">
      {{ contextActionStatus }}
    </div>

    <OverlayTransition kind="detail">
      <ThreadDiffViewer
        :key="diffViewerKey"
        v-if="activeDiffSummary"
        :summary="activeDiffSummary"
        :initial-file-key="diffRequest?.initialFileKey"
        :scope-label="diffScopeLabel"
        :cwd="props.cwd"
        :read-only="readOnly || !!editingMessageId || !!retryHistoryEdit"
        :request-changes-disabled="!canQuote"
        @request-changes="requestDiffChanges"
        @close="closeDiffViewer"
      />
    </OverlayTransition>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, provide, ref, shallowRef, toRef, watch } from 'vue'
import ContextActionMenu from '../common/ContextActionMenu.vue'
import { hasEnabledContextMenuActions, type ContextMenuAnchor, type ContextMenuItem } from '../common/contextActionMenu'
import type { UiFileAttachment, UiFileChange, UiLiveOverlay, UiMessage, UiMessageImage, UiPlanStep, UiServerRequest } from '../../types/codex'
import { withGoalMessage, type ThreadGoalDisplay } from '../../api/threadGoal'
import type { ThreadImageOwner } from './useThreadImageSource'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import { isActiveWriterError } from '../../composables/useDesktopState'
import { reapplyTurnFiles, undoTurnFiles } from '../../api/codexGateway'
import ThinkingShimmer from './ThinkingShimmer.vue'
import ThreadDiffViewer from './ThreadDiffViewer.vue'
import ThreadFileChangeSummary from './ThreadFileChangeSummary.vue'
import ThreadImagePreview from './ThreadImagePreview.vue'
import ThreadMessageRail from './ThreadMessageRail.vue'
import ThreadConversationEntryBody from './ThreadConversationEntryBody.vue'
import { conversationEntryContextKey } from './threadConversationEntryContext'
import ThreadToolCallCard from './ThreadToolCallCard.vue'
import ThreadToolOutputPreview from './ThreadToolOutputPreview.vue'
import ThreadErrorRow from './ThreadErrorRow.vue'
import GoalAutoRetryStatus, { type GoalAutoRetryView } from './GoalAutoRetryStatus.vue'
import { activityGroupNeedsDisclosure, createConversationEntriesProjector, groupOwnsLiveActivity, isActivityInProgress, liveActivityState, liveTranscriptTurnId, liveTurnErrorEntryIndex } from './threadWorkedGrouping'
import type { ConversationEntry } from './threadWorkedGrouping'
import { createConversationEntryKey } from './threadConversationEntryKey'
import { useThreadDisclosures } from './threadDisclosureState'
import { useConversationScroll } from './useConversationScroll'
import { activityTurnKey, isImageGeneration, transcriptItemKey } from '../../utils/turnActivity'
import { webAction } from '../../utils/webActivity'
import { webPageLink } from '../../utils/webPageLink'
import {
  buildPlanCopyText,
  planStepStatusIcon,
  readPlanExplanation,
  readPlanMarkdown,
  readPlanSteps,
  showPlanCardInThread,
  showImplementPlanButton,
} from './threadPlanUtils'
import { threadErrorAction } from './threadErrorPresentation'
import { resolveRelativePath, toBrowseUrl as buildBrowseUrl } from './threadFileLinks'
import { conversationAgentTargets, conversationLink, conversationMenuAnchor, conversationQuoteText, copyText, selectedConversationText } from './threadConversationContext'
import { inlineThreadToolOutput, readThreadToolOutput } from './threadToolOutputContent'
import { appendPlainInlineSegments, parseInlineSegments } from './threadInlineSegments'
import type { InlineSegment } from './threadInlineSegments'
import { createTextCacheBudget } from './textCacheBudget'
import { appendPlainMarkdownParagraph, retainMarkdownBlocks } from './threadMarkdownProjection'
import { createMessageTextSearch, createScopedMessageKeySnapshot } from './threadMessageScan'
import {
  escapeHtml,
  parseMessageBlocks,
  renderListItemContentAsHtml as renderMarkdownListItemContentAsHtml,
  renderMarkdownBlocksAsHtml as renderMarkdownBlocksToHtml,
} from './threadMarkdownBlocks'
import type { ListItem, MessageBlock } from './threadMarkdownBlocks'
import { mathRenderVersion } from './threadMath'
import {
  answerTurnDiffRows,
  buildFileChangeCopyText as buildFileChangeCopyTextForCwd,
  CODE_LANGUAGE_ALIASES,
  createTurnFileChangesProjector,
  fileChangeActivityRows,
  fileChangeKey,
  readFileChangeMessageSummary,
} from './threadFileChanges'
import type { AnswerTurnDiffRow, TurnFileChangeSummary } from './threadFileChanges'
import {
  buildCopyableMessageContentByAnchorId,
  buildCopyableResponseContentByAnchorId,
  buildForkableTurnIndexByAnchorId,
  copyableMessageKeys,
} from './threadMessageActions'

import {
  IconCodexArrowUp,
  IconCodexCopy,
  IconCodexEdit,
  IconCodexChevronRight,
  IconCodexLink,
  IconCodexLinkExternal,
  IconCodexWorktree,
  IconCodexDocumentSearch,
  IconCodexChat,
  IconCodexChats,
  IconCodexDownload,
} from '../icons/codex'
import { formatTurnDuration } from '../../utils/turnDuration'

type HighlightJsModule = (typeof import('highlight.js/lib/common'))['default']

const ThreadAttachmentPreview = defineAsyncComponent(() => import('./ThreadAttachmentPreview.vue'))
const collapsedPlanIds = ref<Set<string>>(new Set())
const diffRequest = ref<{
  generation: number
  turnId?: string
  messageKey?: string
  initialFileKey?: string
  fallback?: TurnFileChangeSummary
} | null>(null)
let nextDiffRequestGeneration = 0
const diffViewerKey = computed(() => interactionStateKey(String(diffRequest.value?.generation ?? 0), 'diff'))
type ConversationAction = Omit<ContextMenuItem, 'children'> & { run?: () => unknown; copy?: boolean; children?: ConversationAction[] }
const conversationMenu = shallowRef<{ anchor: ContextMenuAnchor; items: ConversationAction[]; threadId: string } | null>(null)
const toolOutputPreview = shallowRef<{ key: string; threadId: string } | null>(null)
const activeToolOutputPreview = computed(() => {
  const preview = toolOutputPreview.value
  return preview?.threadId === props.activeThreadId
    ? displayMessages.value.find(message => messageStateKey(message) === preview.key) : undefined
})
const contextActionStatus = ref('')
let contextStatusTimer: ReturnType<typeof setTimeout> | undefined
let contextActionRevision = 0
const { t, uiLanguage } = useUiLanguage()

/**
 * Restored/synthetic rows can reuse ids across both threads and turns.
 */
function interactionStateKey(id: string, turnKey = ''): string {
  return JSON.stringify([props.activeThreadId, turnKey, id])
}

function messageStateKey(message: UiMessage): string {
  return interactionStateKey(message.id, activityTurnKey(message))
}

const entryStateKey = createConversationEntryKey(() => props.activeThreadId)

function isPlanCollapsed(message: UiMessage): boolean {
  return collapsedPlanIds.value.has(messageStateKey(message))
}

function togglePlanCollapsed(message: UiMessage): void {
  const key = messageStateKey(message)
  const next = new Set(collapsedPlanIds.value)
  if (next.has(key)) {
    next.delete(key)
  } else {
    next.add(key)
  }
  collapsedPlanIds.value = next
}

function downloadPlan(message: UiMessage): void {
  if (typeof document === 'undefined') return
  const content = readPlanMarkdown(message).trim() || buildPlanCopyText(message)
  if (!content) return

  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
  const url = window.URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = 'plan.md'
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  window.URL.revokeObjectURL(url)
}

function implementPlan(message: UiMessage): void {
  const turnId = message.turnId?.trim() ?? ''
  if (!turnId) return
  emit('implementPlan', { turnId })
}

function isCopyableAssistantMessage(message: UiMessage): boolean {
  return message.role === 'assistant'
    && message.messageType !== 'reasoning'
    && message.messageType !== 'reasoning.live'
    && message.messageType !== 'imageView'
    && !isImageGeneration(message)
    && message.phase !== 'commentary'
    && message.phase !== 'partial_answer'
    && !workedProcessIds.value.has(transcriptItemKey(message))
    && !(message.messageType ?? '').endsWith('.live')
}

function openFileChange(message: UiMessage, change: UiFileChange | null): void {
  if (!change) return
  if (message.fileChangeStatus === 'inProgress') {
    diffRequest.value = {
      generation: ++nextDiffRequestGeneration,
      messageKey: transcriptItemKey(message),
      initialFileKey: fileChangeKey(change),
    }
  } else openDiffViewer(readFileChangeMessageSummary(message), change)
}

function openDiffViewer(summary: TurnFileChangeSummary | null, change?: UiFileChange): void {
  if (!summary?.changes.length) return
  const generation = ++nextDiffRequestGeneration
  const initialFileKey = change && fileChangeKey(change)
  const turn = summary.turnId && turnChanges.value.byTurnId.get(summary.turnId)
  diffRequest.value = turn && (!initialFileKey || turn.changes.some(file => fileChangeKey(file) === initialFileKey))
    ? { generation, turnId: summary.turnId, initialFileKey }
    : { generation, fallback: summary, initialFileKey }
}

function closeDiffViewer(): void {
  diffRequest.value = null
}

function requestDiffChanges(text: string): void {
  if (!canQuote.value || !text.trim()) return
  emit('quoteText', { threadId: props.activeThreadId, text }, closeDiffViewer)
}

const props = defineProps<{
  messages: UiMessage[]
  pendingRequests: UiServerRequest[]
  readOnly?: boolean
  implementDisabled?: boolean
  writerLocked?: boolean
  quoteDisabled?: boolean
  turnRunning?: boolean
  editingMessageId?: string
  editingMessageTurnId?: string
  retryHistoryEdit?: boolean
  retryTurnId?: string
  liveOverlay: UiLiveOverlay | null
  sleepCountdownVisible?: boolean
  isLoading: boolean
  activeThreadId: string
  parentThreadId?: string | null
  cwd: string
  hasMorePersistedAbove?: boolean
  isLoadingPersistedAbove?: boolean
  loadEarlierMessages?: (threadId: string) => Promise<void>
  textAnimationsEnabled?: boolean
  goalDisplay?: ThreadGoalDisplay | null
  goalRetry?: GoalAutoRetryView | null
}>()
const canQuote = computed(() => Boolean(props.activeThreadId) && !props.quoteDisabled && !props.readOnly
  && !props.editingMessageId && !props.retryHistoryEdit && props.pendingRequests.length === 0)

const emit = defineEmits<{
  selectThread: [threadId: string]
  forkThread: [payload: { threadId: string; turnIndex: number }]
  editHistoryMessage: [payload: { messageId: string; turnId: string }]
  undoError: [threadId: string, error: unknown]
  implementPlan: [payload: { turnId: string }]
  selectModel: []
  retryTurn: [turnId?: string]
  respondServerRequest: [payload: { id: number; result?: unknown; error?: { code?: number; message: string } }]
  cancelGoalRetry: []
  quoteText: [payload: { threadId: string; text: string }, onAccepted?: () => void]
  conversationAction: [payload: { threadId: string; action: string }]
}>()

const isTextAnimationEnabled = computed(() => props.textAnimationsEnabled !== false)

const conversationListRef = ref<HTMLElement | null>(null)
const imagePreview = shallowRef<{ images: UiMessageImage[]; index: number; owner?: ThreadImageOwner } | null>(null)
const attachmentPreview = shallowRef<{
  key: symbol
  images: UiMessageImage[]
  files: UiFileAttachment[]
  owner?: ThreadImageOwner
  index: number
} | null>(null)
const copiedResponseAnchorId = ref('')
const toolQuestionAnswers = ref<Record<string, string>>({})
const toolQuestionOtherAnswers = ref<Record<string, string>>({})
const mcpElicitationAnswers = ref<Record<string, string | number | boolean | string[]>>({})
let copiedMessageResetTimer: ReturnType<typeof setTimeout> | null = null
let copiedCodeBlockResetTimer: ReturnType<typeof setTimeout> | null = null
let copiedCodeBlockButton: HTMLButtonElement | null = null
const highlightJsModule = ref<HighlightJsModule | null>(null)
const highlightCacheVersion = ref(0)
let highlightJsLoader: Promise<void> | null = null
const MESSAGE_BLOCK_CACHE_LIMIT = 300
const INLINE_SEGMENT_CACHE_LIMIT = 1200
const MARKDOWN_HTML_CACHE_LIMIT = 300
const HIGHLIGHT_HTML_CACHE_LIMIT = 250
const TEXT_CACHE_CHARACTER_LIMIT = 8_000_000

type MessageBlockCacheEntry = {
  text: string
  cwd: string
  blocks: MessageBlock[]
}

type MarkdownHtmlCacheEntry = {
  text: string
  cwd: string
  highlightVersion: number
  mathVersion: number
  html: string
}

const { createCache } = createTextCacheBudget(TEXT_CACHE_CHARACTER_LIMIT)
const messageBlockCache = createCache<MessageBlockCacheEntry>(
  MESSAGE_BLOCK_CACHE_LIMIT,
  (key, entry) => key.length + entry.cwd.length + 2 * entry.text.length,
)
const inlineSegmentCache = createCache<InlineSegment[]>(
  INLINE_SEGMENT_CACHE_LIMIT,
  text => 2 * text.length,
)
const markdownHtmlCache = createCache<MarkdownHtmlCacheEntry>(
  MARKDOWN_HTML_CACHE_LIMIT,
  (key, entry) => key.length + entry.text.length + entry.cwd.length + entry.html.length,
)
const highlightHtmlCache = createCache<string>(
  HIGHLIGHT_HTML_CACHE_LIMIT,
  (key, html) => key.length + html.length,
)

const displayMessages = computed(() => {
  // The pending retry owns the same failure's diagnostics. Keep the original
  // row intact so canceling restores the terminal error and its manual action.
  const retryTurn = props.goalRetry?.failedTurnId
  const items = props.messages.filter(message => !(message.messageType === 'turnError' && message.turnError?.willRetry === true)
    && !(retryTurn && message.turnId === retryTurn
      && message.turnError && !message.turnError.willRetry && !message.turnError.itemId))
  return withGoalMessage(items, props.goalDisplay)
})
const goalElapsedTime = computed(() => formatTurnDuration(
  Math.max(0, props.goalDisplay?.timeUsedSeconds ?? 0) * 1000,
))

const parentAgentActivityMessage = computed(() => {
  const parent = props.parentThreadId?.trim()
  if (!parent) return null
  for (let i = props.messages.length - 1; i >= 0; i--) {
    if (props.messages[i].toolCall?.subAgentActivity?.agentThreadId === parent) return props.messages[i]
  }
  return null
})

const projectConversationEntries = createConversationEntriesProjector()
const transcript = computed(() => {
  const parent = props.parentThreadId?.trim()
  const messages = parent
    ? displayMessages.value.filter(message => message.toolCall?.subAgentActivity?.agentThreadId !== parent)
    : displayMessages.value
  return projectConversationEntries(messages, props.liveOverlay, props.activeThreadId)
})
const liveErrorEntry = computed(() => {
  const streamError = props.liveOverlay?.error
  if (!streamError) return
  const index = liveTurnErrorEntryIndex(transcript.value, streamError.turnId || props.liveOverlay?.turnId || '')
  if (index < 0) return
  const turnKey = activityTurnKey(transcript.value[index].groups[0].messages[0])
  const key = 'stream-error:' + JSON.stringify([props.activeThreadId, turnKey])
  return { index, streamError, turnKey, key }
})
const {
  viewKey, autoFollowOutput, renderWindowStart, hasMoreAbove, isLoadingMore, historyFailed, loadMoreAbove,
  showJumpToLatestButton, jumpToLatest, jumpToEntry, prepareForSubmit, pauseForDisclosure, rememberReadingPosition,
  onConversationScroll, onConversationWheel, onConversationTouchStart, onConversationTouchMove,
  onConversationPointerDown, onConversationKeydown,
} = useConversationScroll(props, conversationListRef, transcript, entryStateKey, preserveDisclosureFocus)
const disclosures = computed(() => useThreadDisclosures(messageStateKey, pauseForDisclosure, viewKey.value))
const visibleEntries = computed(() => transcript.value.slice(renderWindowStart.value))
const editingEntryKey = computed(() => {
  if (!props.editingMessageId || !props.editingMessageTurnId || props.retryHistoryEdit) return ''
  const entry = transcript.value.find(item => item.groups.some(group => group.messages.some(isEditingHistoryMessage)))
  return entry ? entryStateKey(entry) : ''
})
type RenderEntry = ConversationEntry | NonNullable<typeof liveErrorEntry.value>
const renderEntries = computed(() => {
  const live = liveErrorEntry.value
  const entries = visibleEntries.value.map<{ entry: RenderEntry; rowKey: string }>(entry => ({
    entry, rowKey: entryStateKey(entry),
  }))
  if (live && live.index >= renderWindowStart.value) {
    entries.splice(live.index - renderWindowStart.value + 1, 0, { entry: live, rowKey: live.key })
  }
  return entries
})
// Animate a live addition once, never a re-mounted history page, an earlier
// entry revealed by rollback, or another delta for the current message.
const arrivingEntryKey = ref('')
watch([() => props.activeThreadId, () => props.isLoading, transcript], ([id, loading, entries], [oldId, wasLoading, previous]) => {
  const tail = entries.at(-1)
  if (loading || wasLoading || id !== oldId || !tail) {
    arrivingEntryKey.value = ''
    return
  }
  const tailKey = entryStateKey(tail)
  const previousTail = previous.at(-1)
  if (previousTail && tailKey === entryStateKey(previousTail)) return
  const type = entryType(tail)
  const incoming = type === 'userMessage.optimistic' || type === 'agentMessage.live'
  arrivingEntryKey.value = incoming && autoFollowOutput.value && !previous.some(entry => entryStateKey(entry) === tailKey)
    ? tailKey : ''
})

const liveState = computed(() => liveActivityState(
  transcript.value, props.liveOverlay, props.pendingRequests.length > 0 || props.sleepCountdownVisible === true,
))
// Read every input, including in-place edits, but don't invalidate every
// historical toolbar when a streamed update leaves its anchors unchanged.
function stableKeys(previous: Set<string> | undefined, next: Set<string>): Set<string> {
  if (!previous || previous.size !== next.size) return next
  for (const key of next) if (!previous.has(key)) return next
  return previous
}

const workedProcessIds = computed<Set<string>>(previous => {
  const keys = new Set<string>()
  for (const entry of transcript.value) {
    if (!entry.worked) continue
    for (const group of entry.groups) {
      if (group.collapsible) for (const message of group.messages) keys.add(transcriptItemKey(message))
    }
  }
  return stableKeys(previous, keys)
})

function entryRole(entry: ConversationEntry): UiMessage['role'] {
  return entry.worked || entry.groups[0].kind !== 'message' ? 'system' : entry.groups[0].messages[0].role
}

function entryType(entry: ConversationEntry): string {
  if (entry.worked) return 'worked'
  const group = entry.groups[0]
  return group.messages.length > 1 ? group.kind : group.messages[0].messageType ?? ''
}

function ensureHighlightJsLoaded(): Promise<void> {
  if (highlightJsModule.value) return Promise.resolve()
  if (!highlightJsLoader) {
    highlightJsLoader = import('highlight.js/lib/common')
      .then((module) => {
        highlightJsModule.value = module.default
        highlightHtmlCache.clear()
        markdownHtmlCache.clear()
        highlightCacheVersion.value += 1
      })
      .finally(() => {
        highlightJsLoader = null
      })
  }
  return highlightJsLoader
}

type ParsedToolQuestion = {
  id: string
  header: string
  question: string
  isSecret: boolean
  isOther: boolean
  options: Array<{ label: string; description: string }>
}
type McpElicitationFieldOption = {
  value: string
  label: string
}
type McpElicitationField = {
  key: string
  label: string
  description: string
  required: boolean
  kind: 'string' | 'number' | 'boolean' | 'singleEnum' | 'multiEnum'
  inputType: string
  options: McpElicitationFieldOption[]
  defaultValue: string | number | boolean | string[]
}

const copyAnchors = computed<Set<string>>(previous => {
  const keys = copyableMessageKeys(displayMessages.value, isCopyableAssistantMessage)
  for (const [key, summary] of Object.entries(turnChanges.value.byAnswer)) {
    if (summary.source === 'metadata' && summary.changes.length) keys.add(key)
  }
  return stableKeys(previous, keys)
})

// Only the copy action reads this computed. Resolve paths, attachments and
// response parts from the latest transcript, including any late corrections.
const copyableResponseContentByAnchorId = computed<Record<string, string>>(() => {
  const fileChangeCopyByAnchorId: Record<string, string> = {}
  for (const [anchorMessageId, summary] of Object.entries(turnChanges.value.byAnswer)) {
    if (summary.source !== 'metadata') continue
    const fileChangeCopy = buildFileChangeCopyText(summary)
    if (!fileChangeCopy) continue
    fileChangeCopyByAnchorId[anchorMessageId] = fileChangeCopy
  }
  return buildCopyableResponseContentByAnchorId(displayMessages.value, isCopyableAssistantMessage, fileChangeCopyByAnchorId)
})

const copyableMessageContentByAnchorId = computed<Record<string, string>>(() => {
  return buildCopyableMessageContentByAnchorId(displayMessages.value, copyableResponseContentByAnchorId.value)
})

const liveTurnId = computed(() => props.liveOverlay?.turnId)
const forkableTurnIndexByAnchorId = computed<Record<string, number>>(previous => {
  const next = buildForkableTurnIndexByAnchorId(displayMessages.value, isCopyableAssistantMessage)
  if (!previous) return next
  const keys = Object.keys(next)
  return keys.length === Object.keys(previous).length && keys.every(key => previous[key] === next[key]) ? previous : next
})

function isSyntheticGoalMessage(message: UiMessage): boolean {
  return message.messageType === 'threadGoal.synthetic' && props.goalDisplay?.synthetic?.message.id === message.id
}

function isGoalSource(message: UiMessage): boolean {
  return message.role === 'user' && !!props.goalDisplay
    && (props.goalDisplay.userMessageKey === transcriptItemKey(message) || isSyntheticGoalMessage(message))
}

function isGoalAnswer(message: UiMessage): boolean {
  return message.role === 'assistant' && !!props.goalDisplay && props.goalDisplay.answerMessageKey === transcriptItemKey(message)
}

function showCopyResponseButton(message: UiMessage): boolean {
  return copyAnchors.value.has(transcriptItemKey(message))
}

function showForkResponseButton(message: UiMessage): boolean {
  // The app-server accepts earlier turns while a later one is still running.
  return message.role === 'assistant' && !props.readOnly
    && !(liveTurnId.value && message.turnId === liveTurnId.value)
    && typeof forkableTurnIndexByAnchorId.value[transcriptItemKey(message)] === 'number'
}

function showMessageToolbar(message: UiMessage): boolean {
  if (isGoalSource(message) || isGoalAnswer(message)) return true
  if (workedProcessIds.value.has(transcriptItemKey(message))) return false
  return showCopyResponseButton(message)
    || showEditMessageButton(message)
    || showForkResponseButton(message)
}

const projectTurnFileChanges = createTurnFileChangesProjector()
const turnChanges = computed(() => projectTurnFileChanges(
  props.messages,
  liveTranscriptTurnId(props.liveOverlay),
  props.activeThreadId,
))

const showLiveChangesDock = computed(() => Boolean(
  turnChanges.value.live
  && !props.isLoading
  && !props.writerLocked
  && props.pendingRequests.length === 0
  && !props.sleepCountdownVisible
))

function unansweredChanges(entry: ConversationEntry): TurnFileChangeSummary | null {
  const { byLastItem } = turnChanges.value
  if (!byLastItem.size) return null
  const last = entry.groups.at(-1)?.messages.at(-1)
  return last ? byLastItem.get(transcriptItemKey(last)) ?? null : null
}

const hasAnswerChanges = computed(() => Object.keys(turnChanges.value.byAnswer).length > 0)
const noAnswerChanges: AnswerTurnDiffRow[] = []
const answerRowsByEntry = new WeakMap<ConversationEntry, { threadId: string; rows: AnswerTurnDiffRow[] }>()
function answerChangeRows(entry: ConversationEntry): readonly AnswerTurnDiffRow[] {
  if (!hasAnswerChanges.value) return noAnswerChanges
  const messages = entry.groups.length === 1 ? entry.groups[0].messages : entry.groups.flatMap(group => group.messages)
  const previous = answerRowsByEntry.get(entry)
  const rows = answerTurnDiffRows(messages, turnChanges.value.byAnswer,
    previous?.threadId === props.activeThreadId ? previous.rows : undefined)
  answerRowsByEntry.set(entry, { threadId: props.activeThreadId, rows })
  return rows
}

function entryMemo(entry: RenderEntry, rowKey: string) {
  if ('streamError' in entry || entry === visibleEntries.value.at(-1) || rowKey === editingEntryKey.value) return [{}]
  const changes = answerChangeRows(entry)
  const unanswered = unansweredChanges(entry)
  const memo: unknown[] = [entry, entryRole(entry), entryType(entry), activityTurnKey(entry.groups[0].messages[0]), changes, unanswered]
  if (changes.length || unanswered) {
    memo.push(props.activeThreadId, props.cwd, props.readOnly, blockUndo.value)
    for (const row of changes) {
      memo.push(turnFileChangeActions.value.get(interactionStateKey('file-change-action', row.summary.turnId)))
    }
  }
  return memo
}

type TurnFileChangeAction = 'undo' | 'reapply'
type TurnFileChangeActionState = {
  undone: boolean
  pending?: TurnFileChangeAction
  error?: string
}
const turnFileChangeActions = ref(new Map<string, TurnFileChangeActionState>())
const blockUndo = computed(() => props.turnRunning || props.isLoading || props.pendingRequests.length > 0
  || Boolean(props.liveOverlay && (!props.liveOverlay.errorText || props.liveOverlay.error?.willRetry)))

function changeCardProps(summary: TurnFileChangeSummary) {
  const key = interactionStateKey('file-change-action', summary.turnId)
  const state = turnFileChangeActions.value.get(key)
  return {
    summary,
    cwd: props.cwd,
    readOnly: props.readOnly || !props.activeThreadId.trim(),
    turnRunning: blockUndo.value,
    undoPending: state?.pending === 'undo',
    reapplyPending: state?.pending === 'reapply',
    undone: state?.undone === true,
    undoError: state?.error,
  }
}

function setTurnFileChangeAction(key: string, state: TurnFileChangeActionState | null): void {
  const next = new Map(turnFileChangeActions.value)
  if (state) next.set(key, state)
  else next.delete(key)
  turnFileChangeActions.value = next
}

async function applyTurnFileChangeAction(summary: TurnFileChangeSummary, action: TurnFileChangeAction): Promise<void> {
  const threadId = props.activeThreadId.trim()
  const turnId = summary.turnId
  if (!threadId || !turnId || props.readOnly || blockUndo.value) return
  const currentSummary = turnChanges.value.byTurnId.get(turnId)
  if (summary.source !== 'metadata' || !currentSummary || currentSummary.source !== 'metadata') return
  const key = interactionStateKey('file-change-action', turnId)
  const previous = turnFileChangeActions.value.get(key)
  if (previous?.pending || (action === 'undo' ? previous?.undone : !previous?.undone)) return
  setTurnFileChangeAction(key, {
    undone: previous?.undone === true,
    pending: action,
  })
  try {
    if (action === 'undo') await undoTurnFiles(threadId, turnId)
    else await reapplyTurnFiles(threadId, turnId)
    setTurnFileChangeAction(key, { undone: action === 'undo' })
    if (action === 'undo' && props.activeThreadId === threadId && activeDiffSummary.value?.turnId === turnId) closeDiffViewer()
  } catch (error) {
    if (isActiveWriterError(error)) {
      const message = error instanceof Error ? error.message.trim() : ''
      setTurnFileChangeAction(key, {
        undone: previous?.undone === true,
        error: message || t(action === 'undo' ? 'Could not undo these changes.' : 'Could not reapply these changes.'),
      })
      emit('undoError', threadId, error)
      return
    }
    const message = error instanceof Error ? error.message.trim() : ''
    setTurnFileChangeAction(key, {
      undone: previous?.undone === true,
      error: message || t(action === 'undo' ? 'Could not undo these changes.' : 'Could not reapply these changes.'),
    })
  }
}

async function undoChanges(summary: TurnFileChangeSummary): Promise<void> {
  await applyTurnFileChangeAction(summary, 'undo')
}

async function reapplyChanges(summary: TurnFileChangeSummary): Promise<void> {
  await applyTurnFileChangeAction(summary, 'reapply')
}

function buildFileChangeCopyText(summary: TurnFileChangeSummary | null): string {
  return buildFileChangeCopyTextForCwd(summary, props.cwd)
}

const activeDiffSummary = computed(() => {
  const request = diffRequest.value
  if (request?.messageKey) {
    const message = props.messages.find(item => transcriptItemKey(item) === request.messageKey)
    const summary = message && readFileChangeMessageSummary(message)
    return summary?.changes.some(file => fileChangeKey(file) === request.initialFileKey) ? summary : null
  }
  return request?.turnId ? turnChanges.value.byTurnId.get(request.turnId) : request?.fallback
})

watch(activeDiffSummary, summary => {
  if (!summary) closeDiffViewer()
})

const diffScopeLabel = computed(() => {
  const turnId = diffRequest.value?.turnId
  if (!turnId) return ''
  if (turnId === props.liveOverlay?.turnId) return t('Current turn')
  if (turnId === props.messages.at(-1)?.turnId) return t('Last turn')
  const index = props.messages.find(message => message.turnId === turnId)?.turnIndex
  return index === undefined ? '' : t('Turn {number}', { number: index + 1 })
})

function setCodeCopyButton(button: HTMLButtonElement, copied: boolean): void {
  const label = t(copied ? 'Code copied' : 'Copy code')
  button.dataset.copied = String(copied)
  button.setAttribute('aria-label', label)
  button.dataset.tooltip = label
}

watch(uiLanguage, () => {
  if (copiedCodeBlockButton?.isConnected) setCodeCopyButton(copiedCodeBlockButton, true)
}, { flush: 'post' })

function markCodeCopyButtonCopied(button: HTMLButtonElement): void {
  if (copiedCodeBlockResetTimer) {
    clearTimeout(copiedCodeBlockResetTimer)
    copiedCodeBlockResetTimer = null
  }
  if (copiedCodeBlockButton && copiedCodeBlockButton !== button && copiedCodeBlockButton.isConnected) {
    setCodeCopyButton(copiedCodeBlockButton, false)
  }

  copiedCodeBlockButton = button
  setCodeCopyButton(button, true)

  copiedCodeBlockResetTimer = setTimeout(() => {
    if (copiedCodeBlockButton === button && button.isConnected) {
      setCodeCopyButton(button, false)
    }
    copiedCodeBlockButton = null
    copiedCodeBlockResetTimer = null
  }, 1600)
}

async function copyCodeBlock(button: HTMLButtonElement): Promise<boolean> {
  const block = button.closest('.message-code-block')
  const code = block?.querySelector<HTMLElement>('.message-code-pre code')
  const copied = await copyText(code?.textContent ?? '')
  if (copied) markCodeCopyButtonCopied(button)
  return copied
}

function onConversationClick(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof Element)) return

  const codeCopyButton = target.closest<HTMLButtonElement>('button[data-code-copy="true"]')
  if (!codeCopyButton) return

  event.preventDefault()
  event.stopPropagation()
  void copyCodeBlock(codeCopyButton)
}

async function copyResponse(message: UiMessage): Promise<boolean> {
  const actionKey = transcriptItemKey(message)
  const stateKey = messageStateKey(message)
  const content = copyableMessageContentByAnchorId.value[actionKey] ?? ''
  if (!await copyText(content)) return false

  copiedResponseAnchorId.value = stateKey
  if (copiedMessageResetTimer) {
    clearTimeout(copiedMessageResetTimer)
  }
  copiedMessageResetTimer = setTimeout(() => {
    if (copiedResponseAnchorId.value === stateKey) {
      copiedResponseAnchorId.value = ''
    }
    copiedMessageResetTimer = null
  }, 1800)
  return true
}

function forkResponse(message: UiMessage): void {
  if (!showForkResponseButton(message)) return
  const turnIndex = forkableTurnIndexByAnchorId.value[transcriptItemKey(message)]
  if (typeof turnIndex !== 'number') return
  if (!props.activeThreadId) return
  emit('forkThread', {
    threadId: props.activeThreadId,
    turnIndex,
  })
}

function showEditMessageButton(message: UiMessage): boolean {
  return !props.readOnly && !props.editingMessageId && !props.retryHistoryEdit && message.role === 'user' && !message.isUnhandled
    && !isSyntheticGoalMessage(message)
    && typeof message.turnIndex === 'number' && Boolean(message.turnId?.trim())
    && Boolean(message.text.trim() || message.images?.length || message.fileAttachments?.length)
}

function editMessage(message: UiMessage): void {
  if (!message.turnId || !showEditMessageButton(message)) return
  emit('editHistoryMessage', { messageId: message.id, turnId: message.turnId })
}

function isEditingHistoryMessage(message: UiMessage): boolean {
  return message.role === 'user' && !!props.editingMessageId && props.editingMessageId === message.id
    && !!props.editingMessageTurnId && props.editingMessageTurnId === message.turnId
    && !props.retryHistoryEdit
}

function getInlineSegments(text: string): InlineSegment[] {
  return inlineSegmentCache.get(text) ?? inlineSegmentCache.set(text, parseInlineSegments(text))
}

function toBrowseUrl(pathValue: string): string {
  return buildBrowseUrl(pathValue, props.cwd)
}

function conversationActions(anchor: ContextMenuAnchor, selection: string): ConversationAction[] {
  const { target } = anchor
  const items: ConversationAction[] = []
  const append = (actions: ConversationAction[]) => {
    if (!actions.length) return
    if (items.length) actions[0] = { ...actions[0], dividerBefore: true }
    items.push(...actions)
  }
  if (selection) items.push({ id: 'copy-selection', label: t('Copy selection'), icon: IconCodexCopy, copy: true, run: () => copyText(selection) })

  const key = target.closest<HTMLElement>('[data-transcript-key]')?.dataset.transcriptKey
  const message = displayMessages.value.find(candidate => messageStateKey(candidate) === key)
  const latestMessage = () => displayMessages.value.find(candidate => messageStateKey(candidate) === key)
  const entryKey = target.closest<HTMLElement>('[data-entry-key]')?.dataset.entryKey
  const liveError = liveErrorEntry.value
  const streamError = liveError?.key === entryKey ? liveError?.streamError : undefined
  const entry = transcript.value.find(candidate => entryStateKey(candidate) === entryKey)
  const webTool = message?.toolCall?.kind === 'webSearch' ? message.toolCall : undefined
  const href = webTool ? webPageLink(webTool) : target.closest<HTMLAnchorElement>('a[href]')?.getAttribute('href')
  if (href) {
    const address = conversationLink(href, window.location.href)
    if (address) {
      const links: ConversationAction[] = [
        { id: 'open-link', label: t('Open link'), icon: IconCodexLinkExternal, run: () => window.open(address.href, '_blank', 'noopener,noreferrer') },
        { id: 'copy-link', label: t('Copy link'), icon: IconCodexLink, copy: true, run: () => copyText(new URL(address.href, window.location.href).href) },
      ]
      if (!webTool && address.path) links.push({ id: 'copy-path', label: t('Copy file path'), icon: IconCodexCopy, copy: true, run: () => copyText(address.path) })
      if (!webTool && address.editUrl && !props.readOnly) links.push({ id: 'edit-file', label: t('Edit file'), icon: IconCodexEdit, run: () => window.open(address.editUrl, '_blank', 'noopener,noreferrer') })
      append(links)
    }
  }

  const code = target.closest('.message-inline-code, .message-code-block')
  if (code) {
    const button = code.querySelector<HTMLButtonElement>('button[data-code-copy="true"]')
    append([{
      id: 'copy-code', label: t('Copy code'), icon: IconCodexCopy, copy: true,
      run: () => button ? copyCodeBlock(button) : copyText(code.querySelector('pre code')?.textContent ?? code.textContent ?? ''),
    }])
  }

  if (message?.messageType === 'fileChange') {
    const changeKey = target.closest<HTMLElement>('[data-file-change-key]')?.dataset.fileChangeKey
    const row = fileChangeActivityRows(message, t).find(candidate => candidate.key === changeKey)
    const change = message.fileChanges?.find(candidate => fileChangeKey(candidate) === changeKey)
    if (change) {
      const actions: ConversationAction[] = []
      if (row?.change) actions.push({
        id: 'view-file-changes', label: t('View file changes'), icon: IconCodexEdit,
        run: () => {
          const current = latestMessage()
          const currentRow = current && fileChangeActivityRows(current, t).find(candidate => candidate.key === changeKey)
          if (current && currentRow?.change) openFileChange(current, currentRow.change)
        },
      })
      const path = resolveRelativePath(change.path, props.cwd)
      actions.push({ id: 'copy-path', label: t('Copy file path'), icon: IconCodexCopy, copy: true, run: () => copyText(path) })
      append(actions)
    }
  } else if (message?.turnError || streamError) {
    const error = message?.turnError ?? streamError!
    const diagnostics = [error.message, error.additionalDetails, ...(error.previousAttempts ?? [])].filter(Boolean).join('\n\n')
    const errors: ConversationAction[] = [{ id: 'copy-error', label: t('Copy error details'), icon: IconCodexCopy, copy: true, run: () => copyText(diagnostics) }]
    const action = threadErrorAction(error, Boolean(streamError), props.retryTurnId === message?.turnId)
    const available = () => !props.readOnly && !props.turnRunning && !props.editingMessageId && props.pendingRequests.length === 0
    if (action === 'retry' && available()) errors.push({ id: 'retry-turn', label: t('Retry'), icon: IconCodexChevronRight, run: () => { if (available() && props.retryTurnId === message?.turnId) emit('retryTurn', message?.turnId) } })
    else if (action === 'select-model' && available()) errors.push({ id: 'select-model', label: t('Choose another model'), icon: IconCodexChevronRight, run: () => { if (available()) emit('selectModel') } })
    const toggle = target.closest('.turn-error-row')?.querySelector<HTMLButtonElement>('.turn-error-details-toggle')
    if (toggle) errors.push({ id: 'toggle-error', label: t(toggle.getAttribute('aria-expanded') === 'true' ? 'Collapse details' : 'Expand details'), icon: IconCodexChevronRight, run: () => { if (toggle.isConnected) toggle.click() } })
    append(errors)
  } else if (message?.commandExecution || message?.toolCall) {
    const toolActions: ConversationAction[] = []
    if (message.commandExecution) {
      const command = message.commandExecution.command || message.text
      toolActions.push({ id: 'copy-command', label: t('Copy command'), icon: IconCodexCopy, copy: true, disabled: !command, run: () => copyText(command) })
    } else if (webTool && webAction(webTool.action) === 'search') {
      const query = webTool.queries?.join('\n') || webTool.query || webTool.detail
      const label = t((webTool.queries?.length ?? 0) > 1 ? 'Copy search queries' : 'Copy search query')
      if (query) toolActions.push({ id: 'copy-search-query', label, icon: IconCodexCopy, copy: true, run: () => copyText(query) })
    } else if (webTool?.action === 'findInPage') {
      const pattern = webTool.pattern
      if (pattern) toolActions.push({ id: 'copy-search-pattern', label: t('Copy search pattern'), icon: IconCodexCopy, copy: true, run: () => copyText(pattern) })
    } else if (message.toolCall?.kind !== 'collab' && webTool?.action !== 'openPage') {
      const input = message.toolCall?.detail?.replace(/^Input:\s*/u, '') || message.toolCall?.query || ''
      if (input) toolActions.push({ id: 'copy-tool-input', label: t('Copy tool input'), icon: IconCodexCopy, copy: true, run: () => copyText(input) })
    }
    if (message.commandExecution || message.toolCall?.kind !== 'collab') {
      const canReadDeferredOutput = message.outputDeferred && !isActivityInProgress(message)
        && Boolean(props.activeThreadId && message.turnId && message.id)
      const outputAvailable = canReadDeferredOutput || Boolean(inlineThreadToolOutput(message))
      if (!webTool || outputAvailable) toolActions.push({
        id: 'view-output', label: t('View full output'), icon: IconCodexDocumentSearch,
        disabled: !outputAvailable && !isActivityInProgress(message),
        run: () => {
          const current = latestMessage()
          if (current) toolOutputPreview.value = { key: messageStateKey(current), threadId: props.activeThreadId }
        },
      }, {
        id: 'copy-output', label: t('Copy output'), icon: IconCodexCopy, copy: true, disabled: !outputAvailable,
        run: async () => {
          const current = latestMessage()
          if (!current) return false
          return copyText(await readThreadToolOutput(props.activeThreadId, current))
        },
      })
    } else {
      const directAgent = target.closest<HTMLButtonElement>('.tool-call-agent-link, .tool-call-subagent-activity-row, .tool-call-agent')
        ?? target.closest('.tool-call-collab-overview-row, .tool-call-collab-row')?.querySelector<HTMLButtonElement>('.tool-call-agent-link')
      if (directAgent) {
        toolActions.push({ id: 'open-agent', label: t('Open agent details'), icon: IconCodexChats, run: () => { if (directAgent.isConnected) directAgent.click() } })
      } else {
        const agents = conversationAgentTargets(message.toolCall)
        const agentActions = agents.map<ConversationAction>(agent => ({
          id: 'open-agent:' + agent.threadId, label: agents.length === 1 ? t('Open agent details') : agent.label,
          run: () => emit('selectThread', agent.threadId),
        }))
        if (agentActions.length === 1) toolActions.push({ ...agentActions[0], icon: IconCodexChats })
        else if (agentActions.length) toolActions.push({ id: 'open-agents', label: t('Open agent details'), icon: IconCodexChats, children: agentActions })
      }
    }
    append(toolActions)
    const toggleSelector = '.command-execution-row[aria-expanded], .tool-call-toggle[aria-expanded], .tool-call-collab-event-toggle[aria-expanded]'
    const toggle = target.closest<HTMLButtonElement>(toggleSelector)
      ?? target.closest('.tool-call-collab-event')?.querySelector<HTMLButtonElement>(toggleSelector)
      ?? target.closest('.command-execution, .tool-call')?.querySelector<HTMLButtonElement>(toggleSelector)
    if (toggle && !toggle.disabled) append([{
      id: 'toggle-details', label: t(toggle.getAttribute('aria-expanded') === 'true' ? 'Collapse details' : 'Expand details'), icon: IconCodexChevronRight,
      run: () => { if (toggle.isConnected && !toggle.disabled) toggle.click() },
    }])
  } else if (message && target.closest('.message-stack')) {
    const messageActions: ConversationAction[] = []
    if (showCopyResponseButton(message)) {
      messageActions.push({ id: 'copy-message', label: message.role === 'assistant' ? t('Copy response') : t('Copy message'), icon: IconCodexCopy, copy: true, run: () => copyResponse(message) })
    } else if (conversationQuoteText(message)) {
      messageActions.push({ id: 'copy-message', label: t('Copy message'), icon: IconCodexCopy, copy: true, run: () => copyText(message.text) })
    }
    const stack = target.closest('.message-body') ?? target.closest('.message-stack')?.querySelector('.message-body')
    const selected = window.getSelection()
    const quoteSelection = selection && selected?.rangeCount && stack?.contains(selected.anchorNode) && stack.contains(selected.focusNode) ? selection : ''
    const quote = (!selection || quoteSelection) && conversationQuoteText(message, quoteSelection)
    if (quote && canQuote.value) messageActions.push({
      id: 'quote-message', label: t(selection ? 'Quote selection' : 'Quote message'), icon: IconCodexChat,
      run: () => { if (canQuote.value) emit('quoteText', { threadId: props.activeThreadId, text: quote }) },
    })
    if (showEditMessageButton(message)) messageActions.push({ id: 'edit-message', label: t('Edit this message'), icon: IconCodexEdit, run: () => editMessage(message) })
    else if (showForkResponseButton(message)) messageActions.push({ id: 'fork', label: t('Fork from here'), icon: IconCodexWorktree, run: () => forkResponse(message) })
    append(messageActions)
    if (showPlanCardInThread(message)) {
      const plans: ConversationAction[] = [
        { id: 'download-plan', label: t('Download plan'), icon: IconCodexDownload, run: () => downloadPlan(message) },
        { id: 'toggle-plan', label: t(isPlanCollapsed(message) ? 'Expand plan' : 'Collapse plan'), icon: IconCodexChevronRight, run: () => togglePlanCollapsed(message) },
      ]
      if (showImplementPlanButton(message) && !props.readOnly) plans.push({ id: 'implement-plan', label: t('Implement plan'), icon: IconCodexChevronRight, disabled: props.implementDisabled, run: () => { if (!props.readOnly && !props.implementDisabled) implementPlan(message) } })
      append(plans)
    }
  }

  // Group headers and their whitespace refer to the same disclosure. Keep
  // this usable even when collapsed items have not been mounted.
  if (!message) {
    const activityId = target.closest<HTMLElement>('[data-activity-group]')?.dataset.activityGroup
    const activity = entry?.groups.find(group => group.id === activityId)
    const groups: ConversationAction[] = []
    if (activity && entry && activityGroupNeedsDisclosure(activity)) groups.push({
      id: 'toggle-group', label: t(disclosures.value.isActivityGroupExpanded(activity) ? 'Collapse details' : 'Expand details'), icon: IconCodexChevronRight,
      run: () => disclosures.value.toggleActivityGroup(entry, activity),
    })
    if (entry?.worked) groups.push({
      id: 'toggle-worked', label: t(disclosures.value.isWorkedEntryExpanded(entry) ? 'Collapse work details' : 'Expand work details'), icon: IconCodexChevronRight,
      run: () => disclosures.value.toggleWorkedEntry(entry),
    })
    if (entry) {
      const index = transcript.value.indexOf(entry)
      for (let i = index; i >= 0; i--) {
        const prompt = transcript.value[i].groups[0]?.messages[0]
        if (prompt?.role !== 'user') continue
        const promptKey = entryStateKey(transcript.value[i])
        groups.push({ id: 'jump-to-prompt', label: t('Go to user message'), icon: IconCodexChat, run: () => {
          const currentIndex = transcript.value.findIndex(candidate => entryStateKey(candidate) === promptKey)
          if (currentIndex >= 0) return jumpToEntry(currentIndex)
        } })
        break
      }
    }
    append(groups)
    append([{ id: 'jump-to-latest', label: t('Jump to latest'), icon: IconCodexArrowUp, run: jumpToLatest }])
    if (!entry && props.activeThreadId && !props.parentThreadId) append([
      { id: 'copy-conversation-link', label: t('Copy conversation link'), icon: IconCodexLink, run: () => emit('conversationAction', { threadId: props.activeThreadId, action: 'copy-link' }) },
      { id: 'copy-conversation-markdown', label: t('Copy conversation as Markdown'), icon: IconCodexCopy, run: () => emit('conversationAction', { threadId: props.activeThreadId, action: 'copy-markdown' }) },
      { id: 'export-conversation', label: t('Export chat'), icon: IconCodexDownload, run: () => emit('conversationAction', { threadId: props.activeThreadId, action: 'export' }) },
    ])
  }
  return items
}

function onConversationContextMenu(event: MouseEvent | KeyboardEvent): void {
  const anchor = conversationMenuAnchor(event)
  if (!anchor) return
  const items = conversationActions(anchor, selectedConversationText(anchor, event instanceof KeyboardEvent))
  event.preventDefault()
  event.stopPropagation()
  conversationMenu.value = hasEnabledContextMenuActions(items) ? { anchor, items, threadId: props.activeThreadId } : null
}

function setContextActionStatus(message: string): void {
  if (contextStatusTimer !== undefined) clearTimeout(contextStatusTimer)
  contextActionStatus.value = message
  contextStatusTimer = setTimeout(() => { contextActionStatus.value = '' }, 3000)
}

async function selectConversationAction(id: string): Promise<void> {
  const menu = conversationMenu.value
  if (!menu?.anchor.target.isConnected || menu.threadId !== props.activeThreadId) return
  const findAction = (items: ConversationAction[]): ConversationAction | undefined => {
    for (const item of items) {
      if (item.disabled) continue
      if (item.id === id) return item
      const child = item.children && findAction(item.children)
      if (child) return child
    }
  }
  const action = findAction(menu.items)
  if (!action?.run) return
  const revision = ++contextActionRevision
  if (id === 'copy-output') {
    const key = menu.anchor.target.closest<HTMLElement>('[data-transcript-key]')?.dataset.transcriptKey
    if (displayMessages.value.find(message => messageStateKey(message) === key)?.outputDeferred) {
      setContextActionStatus(t('Loading full output…'))
    }
  }
  try {
    const result = await action.run()
    if (revision !== contextActionRevision) return
    if (action.copy) setContextActionStatus(t(result === false ? 'Could not copy. Try again or use the keyboard shortcut.' : 'Copied'))
  } catch {
    if (revision === contextActionRevision) setContextActionStatus(t(action.copy
      ? 'Could not copy. Try again or use the keyboard shortcut.' : 'Could not complete this action. Try again.'))
  }
}

watch([uiLanguage, () => props.readOnly, canQuote], () => { conversationMenu.value = null })

function getMessageBlocks(message: UiMessage): MessageBlock[] {
  const key = messageStateKey(message)
  const cached = messageBlockCache.get(key)
  if (cached && cached.text === message.text && cached.cwd === props.cwd) return cached.blocks
  const appended = cached && cached.cwd === props.cwd
    ? appendPlainMarkdownParagraph(cached.blocks, cached.text, message.text)
    : undefined
  const blocks = appended ?? retainMarkdownBlocks(cached?.blocks, parseMessageBlocks(message.text))
  const previousTail = cached?.blocks.at(-1)
  if (cached && previousTail?.kind === 'paragraph') {
    const replacement = blocks[cached.blocks.length - 1]
    const previousInlineSegments = inlineSegmentCache.get(previousTail.value)
    if (appended && replacement?.kind === 'paragraph') {
      const segments = appendPlainInlineSegments(
        previousTail.value,
        replacement.value,
        previousInlineSegments,
      )
      if (segments) inlineSegmentCache.set(replacement.value, segments)
      else if (replacement.value !== previousTail.value) inlineSegmentCache.delete(previousTail.value)
    } else if (replacement?.kind !== 'paragraph' || replacement.value !== previousTail.value) {
      inlineSegmentCache.delete(previousTail.value)
    }
  }
  return messageBlockCache.set(key, { text: message.text, cwd: props.cwd, blocks }).blocks
}

function normalizeCodeLanguage(language: string): string {
  const token = language.trim().split(/\s+/u)[0]?.toLowerCase() ?? ''
  if (!token) return ''
  return CODE_LANGUAGE_ALIASES[token] ?? token
}

function renderHighlightedCodeAsHtmlUncached(language: string, value: string): string {
  const normalizedLanguage = normalizeCodeLanguage(language)
  if (!normalizedLanguage) return escapeHtml(value)
  const highlighter = highlightJsModule.value
  if (!highlighter) return escapeHtml(value)

  try {
    if (highlighter.getLanguage(normalizedLanguage)) {
      return highlighter.highlight(value, {
        language: normalizedLanguage,
        ignoreIllegals: true,
      }).value
    }
  } catch {
    // Fall back to plain escaped code when highlighting fails.
  }

  return escapeHtml(value)
}

function renderCachedHighlightedCodeAsHtml(language: string, value: string): string {
  const cacheKey = `${highlightCacheVersion.value}\u0000${normalizeCodeLanguage(language)}\u0000${language}\u0000${value}`
  return highlightHtmlCache.get(cacheKey) ?? highlightHtmlCache.set(cacheKey, renderHighlightedCodeAsHtmlUncached(language, value))
}

function renderListItemContentAsHtml(item: ListItem): string {
  return renderMarkdownListItemContentAsHtml(item, {
    getInlineSegments,
    toBrowseUrl,
    renderHighlightedCodeAsHtml: renderCachedHighlightedCodeAsHtml,
  })
}

function renderMarkdownBlocksAsHtml(text: string): string {
  const cacheKey = `${uiLanguage.value}\u0000${props.cwd}\u0000${highlightCacheVersion.value}\u0000${mathRenderVersion.value}\u0000${text}`
  const cached = markdownHtmlCache.get(cacheKey)
  if (
    cached &&
    cached.text === text &&
    cached.cwd === props.cwd &&
    cached.highlightVersion === highlightCacheVersion.value &&
    cached.mathVersion === mathRenderVersion.value
  ) {
    return cached.html
  }
  const html = renderMarkdownBlocksToHtml(text, {
    getInlineSegments,
    toBrowseUrl,
    renderHighlightedCodeAsHtml: renderCachedHighlightedCodeAsHtml,
  })
  return markdownHtmlCache.set(cacheKey, {
    text,
    cwd: props.cwd,
    highlightVersion: highlightCacheVersion.value,
    mathVersion: mathRenderVersion.value,
    html,
  }).html
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function formatIsoTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleTimeString()
}

function readRequestReason(request: UiServerRequest): string {
  const params = asRecord(request.params)
  const reason = typeof params?.reason === 'string' ? params.reason.trim() : ''
  if (reason) return reason
  const message = typeof params?.message === 'string' ? params.message.trim() : ''
  if (message) return message
  return typeof params?.prompt === 'string' ? params.prompt.trim() : ''
}

function requestDisplayTitle(request: UiServerRequest): string {
  if (request.method === 'item/commandExecution/requestApproval') return 'Command approval required'
  if (request.method === 'item/fileChange/requestApproval') return 'File change approval required'
  if (request.method === 'item/permissions/requestApproval') return 'Permissions approval required'
  if (request.method === 'mcpServer/elicitation/request') return 'MCP server input required'
  if (request.method === 'item/tool/requestUserInput') return 'Input required'
  if (request.method === 'item/tool/call') return 'Tool call waiting for response'
  return request.method
}

function readMcpElicitationServerName(request: UiServerRequest): string {
  const params = asRecord(request.params)
  return typeof params?.serverName === 'string' ? params.serverName.trim() : ''
}

function readMcpElicitationUrl(request: UiServerRequest): string {
  const params = asRecord(request.params)
  return typeof params?.url === 'string' ? params.url.trim() : ''
}

function mcpElicitationAnswerKey(requestId: number, fieldKey: string): string {
  return `${String(requestId)}:${fieldKey}`
}

function readMcpElicitationFields(request: UiServerRequest): McpElicitationField[] {
  const params = asRecord(request.params)
  const requestedSchema = asRecord(params?.requestedSchema)
  const properties = asRecord(requestedSchema?.properties)
  if (!properties) return []

  const required = new Set(
    Array.isArray(requestedSchema?.required)
      ? requestedSchema.required.filter((entry): entry is string => typeof entry === 'string')
      : [],
  )

  return Object.entries(properties)
    .map(([key, value]) => parseMcpElicitationField(key, asRecord(value), required.has(key)))
    .filter((field): field is McpElicitationField => field !== null)
}

function parseMcpElicitationField(
  key: string,
  schema: Record<string, unknown> | null,
  required: boolean,
): McpElicitationField | null {
  if (!schema) return null

  const label = typeof schema.title === 'string' && schema.title.trim().length > 0 ? schema.title.trim() : key
  const description = typeof schema.description === 'string' ? schema.description.trim() : ''
  const type = typeof schema.type === 'string' ? schema.type.trim() : ''

  if (type === 'boolean') {
    return { key, label, description, required, kind: 'boolean', inputType: 'checkbox', options: [], defaultValue: schema.default === true }
  }

  if (type === 'number' || type === 'integer') {
    return {
      key,
      label,
      description,
      required,
      kind: 'number',
      inputType: 'number',
      options: [],
      defaultValue: typeof schema.default === 'number' ? schema.default : '',
    }
  }

  const options = readMcpElicitationOptions(schema)
  if (type === 'array') {
    return {
      key,
      label,
      description,
      required,
      kind: 'multiEnum',
      inputType: 'checkbox',
      options,
      defaultValue: Array.isArray(schema.default)
        ? schema.default.filter((entry): entry is string => typeof entry === 'string')
        : [],
    }
  }

  if (options.length > 0) {
    return {
      key,
      label,
      description,
      required,
      kind: 'singleEnum',
      inputType: 'select',
      options,
      defaultValue: (typeof schema.default === 'string' ? schema.default : '') || options[0]?.value || '',
    }
  }

  return {
    key,
    label,
    description,
    required,
    kind: 'string',
    inputType: readMcpElicitationInputType(schema),
    options: [],
    defaultValue: typeof schema.default === 'string' ? schema.default : '',
  }
}

function readMcpElicitationOptions(schema: Record<string, unknown>): McpElicitationFieldOption[] {
  const titledSource = Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(schema.anyOf) ? schema.anyOf : []
  const titledOptions = titledSource
    .map((option) => asRecord(option))
    .map((option) => ({
      value: typeof option?.const === 'string' ? option.const : '',
      label: typeof option?.title === 'string' && option.title.trim().length > 0 ? option.title : (typeof option?.const === 'string' ? option.const : ''),
    }))
    .filter((option) => option.value.length > 0)
  if (titledOptions.length > 0) return titledOptions

  const items = asRecord(schema.items)
  if (items) {
    const nestedOptions = readMcpElicitationOptions(items)
    if (nestedOptions.length > 0) return nestedOptions
  }

  const values = Array.isArray(schema.enum) ? schema.enum.filter((entry): entry is string => typeof entry === 'string') : []
  const names = Array.isArray(schema.enumNames) ? schema.enumNames.filter((entry): entry is string => typeof entry === 'string') : []
  return values.map((value, index) => ({ value, label: names[index] || value }))
}

function readMcpElicitationInputType(schema: Record<string, unknown>): string {
  const format = typeof schema.format === 'string' ? schema.format.trim() : ''
  if (format === 'email') return 'email'
  if (format === 'uri') return 'url'
  if (format === 'date') return 'date'
  if (format === 'date-time') return 'datetime-local'
  return 'text'
}

function readMcpElicitationFieldValue(requestId: number, field: McpElicitationField): string | number | boolean | string[] {
  const saved = mcpElicitationAnswers.value[mcpElicitationAnswerKey(requestId, field.key)]
  return saved === undefined ? field.defaultValue : saved
}

function readMcpElicitationMultiValue(requestId: number, field: McpElicitationField): string[] {
  const value = readMcpElicitationFieldValue(requestId, field)
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

function toolQuestionKey(requestId: number, questionId: string): string {
  return `${String(requestId)}:${questionId}`
}

function readToolQuestions(request: UiServerRequest): ParsedToolQuestion[] {
  const params = asRecord(request.params)
  const questions = Array.isArray(params?.questions) ? params.questions : []
  const parsed: ParsedToolQuestion[] = []

  for (const row of questions) {
    const question = asRecord(row)
    if (!question) continue
    const id = typeof question.id === 'string' ? question.id : ''
    if (!id) continue

    const options = Array.isArray(question.options)
      ? question.options
        .map((option) => asRecord(option))
        .map((option) => ({
          label: typeof option?.label === 'string' ? option.label : '',
          description: typeof option?.description === 'string' ? option.description : '',
        }))
        .filter((option) => option.label.length > 0)
      : []

    parsed.push({
      id,
      header: typeof question.header === 'string' ? question.header : '',
      question: typeof question.question === 'string' ? question.question : '',
      isSecret: question.isSecret === true,
      isOther: question.isOther === true,
      options,
    })
  }

  return parsed
}

function readQuestionAnswer(requestId: number, questionId: string, fallback: string): string {
  const key = toolQuestionKey(requestId, questionId)
  const saved = toolQuestionAnswers.value[key]
  if (typeof saved === 'string' && saved.length > 0) return saved
  return fallback
}

function onQuestionAnswerInput(requestId: number, questionId: string, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const key = toolQuestionKey(requestId, questionId)
  toolQuestionAnswers.value = {
    ...toolQuestionAnswers.value,
    [key]: target.value,
  }
}

function readQuestionOptionDescription(requestId: number, question: ParsedToolQuestion): string {
  const selected = readQuestionAnswer(requestId, question.id, question.options[0]?.label || '')
  const match = question.options.find((option) => option.label === selected)
  return match?.description ?? ''
}

function readQuestionOtherAnswer(requestId: number, questionId: string): string {
  const key = toolQuestionKey(requestId, questionId)
  return toolQuestionOtherAnswers.value[key] ?? ''
}

function onQuestionAnswerChange(requestId: number, questionId: string, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLSelectElement)) return
  const key = toolQuestionKey(requestId, questionId)
  toolQuestionAnswers.value = {
    ...toolQuestionAnswers.value,
    [key]: target.value,
  }
}

function onQuestionOtherAnswerInput(requestId: number, questionId: string, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const key = toolQuestionKey(requestId, questionId)
  toolQuestionOtherAnswers.value = {
    ...toolQuestionOtherAnswers.value,
    [key]: target.value,
  }
}

function onMcpElicitationFieldInput(requestId: number, field: McpElicitationField, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLSelectElement)) return
  mcpElicitationAnswers.value = {
    ...mcpElicitationAnswers.value,
    [mcpElicitationAnswerKey(requestId, field.key)]: target.value,
  }
}

function onMcpElicitationBooleanToggle(requestId: number, field: McpElicitationField, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  mcpElicitationAnswers.value = {
    ...mcpElicitationAnswers.value,
    [mcpElicitationAnswerKey(requestId, field.key)]: target.checked,
  }
}

function onMcpElicitationMultiToggle(
  requestId: number,
  field: McpElicitationField,
  optionValue: string,
  event: Event,
): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const next = new Set(readMcpElicitationMultiValue(requestId, field))
  if (target.checked) next.add(optionValue)
  else next.delete(optionValue)
  mcpElicitationAnswers.value = {
    ...mcpElicitationAnswers.value,
    [mcpElicitationAnswerKey(requestId, field.key)]: Array.from(next),
  }
}

function onRespondApproval(requestId: number, decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel'): void {
  emit('respondServerRequest', {
    id: requestId,
    result: { decision },
  })
}

function onRespondPermissionsApproval(request: UiServerRequest, scope: 'turn' | 'session'): void {
  const params = asRecord(request.params)
  const permissions = asRecord(params?.permissions) ?? {}
  emit('respondServerRequest', {
    id: request.id,
    result: {
      permissions,
      scope,
    },
  })
}

function buildMcpElicitationContent(request: UiServerRequest): Record<string, unknown> {
  const content: Record<string, unknown> = {}
  for (const field of readMcpElicitationFields(request)) {
    const value = readMcpElicitationFieldValue(request.id, field)
    if (field.kind === 'multiEnum') {
      const arrayValue = Array.isArray(value) ? value : []
      if (arrayValue.length > 0 || field.required) content[field.key] = arrayValue
      continue
    }
    if (field.kind === 'boolean') {
      content[field.key] = Boolean(value)
      continue
    }
    if (field.kind === 'number') {
      const numberValue = typeof value === 'number' ? value : Number(String(value).trim())
      if (!Number.isNaN(numberValue)) content[field.key] = numberValue
      continue
    }
    const textValue = String(value ?? '').trim()
    if (textValue.length > 0 || field.required) content[field.key] = textValue
  }
  return content
}

function onRespondMcpElicitation(request: UiServerRequest, action: 'accept' | 'decline' | 'cancel'): void {
  const params = asRecord(request.params)
  const result: Record<string, unknown> = { action }
  if (action === 'accept' && typeof params?.mode === 'string' && params.mode === 'form') {
    result.content = buildMcpElicitationContent(request)
  }
  emit('respondServerRequest', {
    id: request.id,
    result,
  })
}

function onRespondToolRequestUserInput(request: UiServerRequest): void {
  const questions = readToolQuestions(request)
  const answers: Record<string, { answers: string[] }> = {}

  for (const question of questions) {
    const selected = readQuestionAnswer(request.id, question.id, question.options[0]?.label || '')
    const other = readQuestionOtherAnswer(request.id, question.id).trim()
    const values = [selected, other].map((value) => value.trim()).filter((value) => value.length > 0)
    answers[question.id] = { answers: values }
  }

  emit('respondServerRequest', {
    id: request.id,
    result: { answers },
  })
}

function onRespondToolCallFailure(requestId: number): void {
  emit('respondServerRequest', {
    id: requestId,
    result: {
      success: false,
      contentItems: [
        {
          type: 'inputText',
          text: 'Tool call rejected from CodeS.',
        },
      ],
    },
  })
}

function onRespondToolCallSuccess(requestId: number): void {
  emit('respondServerRequest', {
    id: requestId,
    result: {
      success: true,
      contentItems: [],
    },
  })
}

function onRespondEmptyResult(requestId: number): void {
  emit('respondServerRequest', {
    id: requestId,
    result: {},
  })
}

function onRejectUnknownRequest(requestId: number): void {
  emit('respondServerRequest', {
    id: requestId,
    error: {
      code: -32000,
      message: 'Rejected from CodeS.',
    },
  })
}

defineExpose({ jumpToLatest, prepareForSubmit, rememberReadingPosition })

function clearRenderCaches(): void {
  messageBlockCache.clear()
  inlineSegmentCache.clear()
  markdownHtmlCache.clear()
  highlightHtmlCache.clear()
}

// Final answers reparent live tools under Worked. An unopened command can
// also disappear into a newly formed group, even while following output.
function preserveDisclosureFocus(container: HTMLElement, threadId: string): void {
  const focused = document.activeElement
  if (!(focused instanceof HTMLButtonElement) || !container.contains(focused)) return
  const itemButtons = '.command-execution-row, .tool-call-toggle, button.activity-file'
  if (!focused.matches(itemButtons + ', .activity-group-toggle, [data-turn-disclosure-button]')) return
  const turn = focused.closest<HTMLElement>('[data-turn-key]')?.dataset.turnKey
  if (turn === undefined) return
  const group = focused.closest<HTMLElement>('[data-activity-group]')?.dataset.activityGroup
  const disclosureGroup = focused.dataset.turnDisclosureButton
  const item = focused.closest<HTMLElement>('[data-transcript-key]')?.dataset.transcriptKey

  void nextTick(() => {
    if (container !== conversationListRef.value || threadId !== props.activeThreadId) return
    if (focused.isConnected && !focused.disabled && !focused.closest('[inert]')) return
    if (document.activeElement !== document.body && document.activeElement !== focused) return

    // Only query the rendered list when a control was actually lost. Never
    // reopen a disclosure to recover focus or target its leaving animation.
    const owner = visibleEntries.value.find(entry => activityTurnKey(entry.groups[0].messages[0]) === turn
      && entry.groups.some(candidate => item
        ? candidate.messages.some(message => messageStateKey(message) === item)
        : candidate.id === (group ?? disclosureGroup)))
    const ownerRow = owner
      ? container.querySelector<HTMLElement>(`[data-entry-key="${CSS.escape(entryStateKey(owner))}"]`)
      : null
    const find = (selector: string) => ownerRow?.querySelector<HTMLButtonElement>(`${selector}:enabled:not([inert] *)`) ?? null
    const target = (item && find(`[data-transcript-key="${CSS.escape(item)}"] :is(${itemButtons})`))
      || (group && find(`[data-activity-group="${CSS.escape(group)}"] .activity-group-toggle`))
      || find('[data-turn-disclosure-button]')
    target?.focus({ preventScroll: true })
  })
}

const readDisclosureKeys = createScopedMessageKeySnapshot(() => props.activeThreadId)
const noDisclosureKeys: readonly string[] = []
const disclosureKeys = computed(() => disclosures.value.hasDisclosures()
  ? readDisclosureKeys(props.messages) : noDisclosureKeys)
watch([disclosureKeys, () => props.isLoading, disclosures], ([keys, loading, state]) => {
  if (!loading) state.pruneDisclosureKeys(keys)
}, { immediate: true })

const hasCodeFence = createMessageTextSearch(text => text.includes('```'))
watch(
  () => !highlightJsModule.value && hasCodeFence(props.messages),
  (hasCodeBlocks) => {
    if (!hasCodeBlocks || highlightJsModule.value) return
    void ensureHighlightJsLoaded()
  },
  { immediate: true },
)

watch(() => props.activeThreadId, () => {
  contextActionRevision++
  contextActionStatus.value = ''
  copiedResponseAnchorId.value = ''
  conversationMenu.value = null
  toolOutputPreview.value = null
  imagePreview.value = null
  attachmentPreview.value = null
  closeDiffViewer()
})

function imageOwner(message: UiMessage): ThreadImageOwner | undefined {
  if (!message.turnId || !props.activeThreadId) return
  if (message.messageType === 'userMessage') {
    return { threadId: props.activeThreadId, turnId: message.turnId, itemId: message.id }
  }
  if (message.messageType === 'imageView' && message.generatedImage === true && message.generatedImageRef === true) {
    return { threadId: props.activeThreadId, turnId: message.turnId, itemId: message.id, kind: 'generated' }
  }
}

function openAttachment(message: UiMessage, index: number): void {
  const owner = imageOwner(message)
  const files = message.fileAttachments ?? []
  let images = message.images ?? []
  if (index < 0 || index >= images.length + files.length) return
  // File-only placeholders in optimistic prompts cannot be opened yet.
  if (!owner) {
    if (index < images.length && typeof images[index] !== 'string') return
    index -= images.slice(0, index).filter(image => typeof image !== 'string').length
    images = images.filter(image => typeof image === 'string')
  }
  attachmentPreview.value = { key: Symbol(), images, files, index, owner }
}

function openImageModal(images: UiMessageImage[], index: number, owner?: ThreadImageOwner): void {
  imagePreview.value = { images, index, owner }
}

provide(conversationEntryContextKey, {
  activeThreadId: toRef(props, 'activeThreadId'),
  cwd: toRef(props, 'cwd'),
  readOnly: toRef(props, 'readOnly'),
  implementDisabled: toRef(props, 'implementDisabled'),
  errorActionsReadOnly: computed(() => Boolean(props.readOnly || props.turnRunning
    || props.editingMessageId || props.pendingRequests.length > 0)),
  retryTurnId: toRef(props, 'retryTurnId'),
  textAnimationsEnabled: isTextAnimationEnabled,
  autoFollowOutput,
  highlightCacheVersion,
  mathRenderVersion,
  goalElapsedTime,
  copiedResponseAnchorId,
  disclosures,
  messageStateKey,
  groupIsLive: group => groupOwnsLiveActivity(group, liveState.value, props.liveOverlay),
  isEditingHistoryMessage,
  isGoalSource,
  isGoalAnswer,
  isPlanCollapsed,
  showMessageToolbar,
  showCopyResponseButton,
  showEditMessageButton,
  showForkResponseButton,
  getMessageBlocks,
  getInlineSegments,
  toBrowseUrl,
  renderListItemContentAsHtml,
  renderCachedHighlightedCodeAsHtml,
  renderMarkdownBlocksAsHtml,
  imageOwner,
  openAttachment,
  openImageModal,
  openFileChange,
  downloadPlan,
  copyResponse,
  togglePlanCollapsed,
  implementPlan,
  editMessage,
  forkResponse,
  selectThread: threadId => emit('selectThread', threadId),
  selectModel: () => emit('selectModel'),
  retryTurn: turnId => emit('retryTurn', turnId),
})

onBeforeUnmount(() => {
  contextActionRevision++
  if (contextStatusTimer !== undefined) clearTimeout(contextStatusTimer)
  clearRenderCaches()
  if (copiedMessageResetTimer) {
    clearTimeout(copiedMessageResetTimer)
    copiedMessageResetTimer = null
  }
  if (copiedCodeBlockResetTimer) {
    clearTimeout(copiedCodeBlockResetTimer)
    copiedCodeBlockResetTimer = null
  }
  copiedCodeBlockButton = null
})
</script>

<style scoped>
@reference "tailwindcss";

.conversation-root {
  @apply relative h-full min-h-0 min-w-0 p-0 flex flex-col overflow-y-hidden overflow-x-hidden bg-transparent border-none rounded-none;
}

.conversation-context-status {
  position: absolute;
  z-index: 30;
  inset-inline-start: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  max-width: calc(100% - 32px);
  padding: 7px 12px;
  border-radius: 10px;
  background: var(--codex-popover-surface);
  box-shadow: 0 0 0 0.5px var(--codex-border-heavy), 0 3px 12px rgb(0 0 0 / 12%);
  color: var(--codex-text);
  font-size: 12px;
  line-height: 18px;
  pointer-events: none;
}

.conversation-loading {
  @apply m-0 px-6 text-sm text-slate-500;
}

.conversation-empty {
  @apply m-0 px-6 text-sm text-slate-500;
}

.conversation-list {
  @apply flex-1 min-h-0 list-none m-0 px-2 sm:px-6 py-0 overflow-y-auto overflow-x-visible flex flex-col gap-4;
  padding-top: 2px;
}

.conversation-list[data-following='true'] { overflow-anchor: none; }

@media (pointer: fine) {
  .conversation-list {
    scrollbar-gutter: stable both-edges;
    scrollbar-width: thin;
    scrollbar-color: color-mix(in srgb, var(--codex-text) 30%, transparent) transparent;
  }
}

@media (prefers-contrast: more), (forced-colors: active) {
  .conversation-list { scrollbar-color: CanvasText Canvas; }
}

.conversation-load-more {
  @apply flex justify-center py-1.5 m-0;
}

.load-more-button {
  @apply cursor-pointer border-0 bg-transparent px-0 py-0 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40;
  color: var(--codex-muted-text);
}

.load-more-button:hover {
  color: var(--codex-text);
  text-decoration: underline;
  text-underline-offset: 3px;
}

.conversation-item {
  @apply m-0 flex w-full min-w-0 shrink-0;
}

.conversation-item[data-role='user']:has(.message-goal-source) {
  @apply mb-4;
}

/* A child thread starts with the parent-agent disclosure. Codex leaves a
   full message gap before the child activity group, rather than stacking the
   two disclosures as adjacent rows. */
.conversation-item-parent-agent {
  margin-bottom: 31px;
}

.conversation-item-request {
  @apply justify-center;
}

.conversation-item-overlay {
  @apply justify-center;
}

@media (prefers-reduced-motion: no-preference) {
  .conversation-item-arriving {
    animation: message-arrive 150ms cubic-bezier(.2, .75, .25, 1);
  }

  .live-overlay-label,
  .live-overlay-error {
    transition: opacity 110ms ease-out;
    @starting-style { opacity: .5; }
  }
}

@keyframes message-arrive {
  from { opacity: .55; transform: translateY(3px); }
}

.conversation-item-turn-diff { @apply flex-col; }

/* In-progress changes are a single composer-adjacent status row. Keep it
   outside the scroll viewport so the transcript never renders a duplicate
   inline diff beside a tool or retry status. */
.conversation-live-changes {
  @apply relative z-10 shrink-0 px-2 sm:px-6;
}

.conversation-live-changes-row {
  @apply min-h-7 items-center justify-center gap-2 pb-1;
}

.message-row {
  @apply relative w-full min-w-0 max-w-[min(48rem,100%)] mx-auto flex;
}

.message-row[data-role='user'] {
  @apply justify-end;
}

.message-row[data-role='assistant'],
.message-row[data-role='system'] {
  @apply justify-start;
}

.conversation-bottom-anchor {
  @apply h-px;
}

.jump-to-latest-button {
  /* The grid already leaves 12px between this pane and the composer. */
  @apply absolute bottom-3 left-1/2 z-20 inline-flex size-8 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 print:hidden;
  color: var(--codex-text);
}

.conversation-root:has(.conversation-live-changes) .jump-to-latest-button {
  bottom: 3.5rem;
}

.jump-to-latest-button:disabled {
  @apply pointer-events-none invisible opacity-0;
}

.jump-to-latest-button:has(.jump-to-latest-dots) { width: 40px; }
.jump-to-latest-button:focus-visible { outline: 2px solid var(--codex-focus-ring); }

.jump-to-latest-face {
  @apply pointer-events-none flex size-full max-w-10 items-center justify-center rounded-full border bg-clip-padding shadow-md;
  border-color: var(--codex-border);
  background-color: var(--codex-surface);
}

.jump-to-latest-icon { @apply size-5 rotate-180; }
.jump-to-latest-dots { @apply flex items-center gap-1; }
.jump-to-latest-dots > span { @apply size-1 rounded-full bg-current opacity-70; }
.jump-to-latest-dots + .jump-to-latest-icon { display: none; }

/* Keep the hit target in place when the dots give way to the arrow. */
.jump-to-latest-button:is(:hover, :focus-visible) .jump-to-latest-face { max-width: 32px; }
.jump-to-latest-button:is(:hover, :focus-visible) .jump-to-latest-dots { display: none; }
.jump-to-latest-button:is(:hover, :focus-visible) .jump-to-latest-icon { display: block; }

@media (pointer: coarse) {
  .jump-to-latest-button::before { content: ''; position: absolute; inset: -6px; }
}

@media (prefers-reduced-motion: no-preference) {
  .jump-to-latest-button { transition: width 120ms ease-out, opacity 120ms ease-out, visibility 120ms; }
  .jump-to-latest-face { transition: max-width 120ms ease-out; }
  .jump-to-latest-button:enabled .jump-to-latest-dots[data-animated='true'] > span {
    animation: jump-dot-wave 1s steps(6, end) infinite;
    &:nth-child(2) { animation-delay: 100ms; }
    &:nth-child(3) { animation-delay: 200ms; }
  }
}

@keyframes jump-dot-wave {
  0%, 10%, 70%, 100% { transform: translateY(0); }
  25% { transform: translateY(1.2px); }
  55% { transform: translateY(-2px); }
}

.message-stack {
  @apply flex flex-col w-full min-w-0;
}

.request-card {
  @apply w-full max-w-[min(var(--chat-column-max,45rem),100%)] rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 flex flex-col gap-2;
}

.request-title {
  @apply m-0 text-sm leading-5 font-semibold text-amber-900;
}

.request-meta {
  @apply m-0 text-xs leading-4 text-amber-700;
}

.request-reason {
  @apply m-0 text-sm leading-5 text-amber-900 whitespace-pre-wrap break-words;
  overflow-wrap: anywhere;
}

.request-actions {
  @apply flex flex-wrap gap-2;
}

.request-button {
  @apply rounded-md border border-amber-300 bg-white px-3 py-1.5 text-xs text-amber-900 hover:bg-amber-100 transition;
}

.request-button-primary {
  @apply border-amber-500 bg-amber-500 text-white hover:bg-amber-600;
}

.request-user-input {
  @apply flex flex-col gap-3;
}

.request-question {
  @apply flex flex-col gap-1;
}

.request-question-title {
  @apply m-0 text-sm leading-5 font-medium text-amber-900;
}

.request-question-text {
  @apply m-0 text-xs leading-4 text-amber-800;
}

.request-question-option-description {
  @apply m-0 text-xs leading-4 text-amber-700;
}

.request-link {
  @apply inline-flex w-fit rounded-md border border-amber-300 bg-white px-3 py-1.5 text-xs text-amber-900 hover:bg-amber-100 transition;
}

.request-select {
  @apply h-8 rounded-md border border-amber-300 bg-white px-2 text-sm text-amber-900;
}

.request-input {
  @apply h-8 rounded-md border border-amber-300 bg-white px-2 text-sm text-amber-900 placeholder:text-amber-500;
}

.request-checkbox-list {
  @apply flex flex-col gap-1.5;
}

.request-checkbox-row {
  @apply flex items-center gap-2 text-sm text-amber-900;
}

.live-overlay-inline {
  @apply w-full max-w-[min(var(--chat-column-max,45rem),100%)] px-0 py-1 flex flex-col gap-1;
}

.live-overlay-label {
  @apply m-0 flex min-w-0 items-center font-normal;
}

.changes-separator { @apply mx-2; color: var(--codex-muted-text); }

.live-overlay-error {
  @apply m-0 flex items-start justify-between gap-3 text-sm leading-5 whitespace-pre-wrap;
  color: var(--codex-muted-text);
}

</style>

<!--
  全局高亮覆盖：通过 v-html 注入的代码块（计划卡片、worked 过程）不带 scoped data-v 属性，
  scoped 的 :deep(.hljs*) 规则无法命中它们，会回退到全局 github-dark 主题（深色背景 + 错误配色，
  在浅色模式下尤为明显，例如 ```json``` 显示为深色块）。此处用非 scoped 规则统一两条渲染路径。
-->
<style>
.message-code-pre .hljs {
  display: block;
  padding: 0;
  background: transparent;
  color: var(--codex-code-text);
}

.message-code-pre .hljs-subst {
  color: var(--codex-code-text);
}

.message-code-pre .hljs-comment,
.message-code-pre .hljs-quote {
  color: var(--codex-code-comment);
}

.message-code-pre .hljs-keyword,
.message-code-pre .hljs-selector-tag,
.message-code-pre .hljs-meta .hljs-keyword,
.message-code-pre .hljs-doctag,
.message-code-pre .hljs-built_in,
.message-code-pre .hljs-type {
  color: var(--codex-code-keyword);
}

.message-code-pre .hljs-string,
.message-code-pre .hljs-attr,
.message-code-pre .hljs-symbol,
.message-code-pre .hljs-bullet {
  color: var(--codex-code-string);
}

.message-code-pre .hljs-title,
.message-code-pre .hljs-section,
.message-code-pre .hljs-name,
.message-code-pre .hljs-selector-id,
.message-code-pre .hljs-selector-class,
.message-code-pre .hljs-function .hljs-title,
.message-code-pre .hljs-class .hljs-title {
  color: var(--codex-code-title);
}

.message-code-pre .hljs-number,
.message-code-pre .hljs-literal,
.message-code-pre .hljs-variable,
.message-code-pre .hljs-template-variable {
  color: var(--codex-code-number);
}

.message-code-pre .hljs-addition {
  color: var(--codex-diff-added);
  background-color: transparent;
}

.message-code-pre .hljs-deletion {
  color: var(--codex-diff-removed);
  background-color: transparent;
}

/* JSON 语法会输出大量 hljs-punctuation（{ } : , [ ]），github-dark 主题未配色，
   统一使用代码文本色，避免与正文颜色不一致 */
.message-code-pre .hljs-punctuation {
  color: var(--codex-code-text);
}
</style>
