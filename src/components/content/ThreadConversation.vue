<template>
  <section class="conversation-root" @click.capture="onConversationClick" @contextmenu.capture="onConversationContextMenu">
    <p v-if="isLoading" class="conversation-loading">{{ t('Loading messages...') }}</p>

    <p
      v-else-if="!writerLocked && displayMessages.length === 0 && pendingRequests.length === 0 && !liveOverlay && !retryHistoryEdit"
      class="conversation-empty"
    >
      {{ t('No messages in this thread yet.') }}
    </p>

    <ul
      v-else
      ref="conversationListRef"
      class="conversation-list"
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
          {{ t(isLoadingMore || isLoadingPersistedAbove ? 'Loading earlier messages…' : 'Some chat history hasn’t loaded yet') }}
        </button>
      </li>
      <li v-if="parentAgentActivityMessage" class="conversation-item conversation-item-parent-agent" data-role="system">
        <div class="message-row" data-role="system">
          <div class="message-stack" data-role="system">
            <ThreadToolCallCard :data="parentAgentActivityMessage.toolCall!" :parent-activity="true" @select-thread="emit('selectThread', $event)" />
          </div>
        </div>
      </li>
      <li
        v-for="entry in visibleEntries"
        :key="entryStateKey(entry)"
        class="conversation-item"
        :class="{
          'has-unanswered-changes': unansweredChanges(entry),
          'conversation-item-arriving': entry === visibleEntries.at(-1) && arrivingEntryKey === entryStateKey(entry),
        }"
        :data-role="entryRole(entry)"
        :data-message-type="entryType(entry)"
        :data-turn-key="activityTurnKey(entry.groups[0].messages[0])"
        :data-entry-key="entryStateKey(entry)"
      >
        <div class="message-row" :data-role="entryRole(entry)" :data-message-type="entryType(entry)">
          <ThreadWorkedTurn
            v-slot="{ group }"
            :message="entry.worked"
            :groups="entry.groups"
            :expanded="isWorkedEntryExpanded(entry)"
            :animate="autoFollowOutput || hasWorkedPreference(entry)"
            @toggle-worked="toggleWorkedEntry(entry)"
          >
            <ThreadActivityGroup
              :key="group.id"
              :group="group"
              :expanded="isActivityGroupExpanded(group)"
              :plain="!activityGroupNeedsDisclosure(group)"
              :live="groupOwnsLiveActivity(group, liveState, liveOverlay)"
              :text-animations-enabled="isTextAnimationEnabled"
              @toggle="toggleActivityGroup(entry, group)"
            >
              <template v-if="groupOwnsLiveActivity(group, liveState, liveOverlay) && turnChanges.live" #progress>
                <span class="changes-separator" aria-hidden="true">·</span>
                <ThreadFileChangeSummary :summary="turnChanges.live" live @open-diff="openDiffViewer" />
              </template>
              <div v-if="group.kind === 'image'" class="viewed-images">
                <ThreadImageThumbnail
                  v-for="(src, index) in viewedImages(group.messages)"
                  :key="index"
                  :src="src"
                  :alt="t('Viewed image')"
                  variant="viewed"
                  @open="openImageModal(viewedImages(group.messages), index)"
                />
              </div>
              <template v-else>
                <template v-for="message in group.messages" :key="messageStateKey(message)">
                  <ThreadCommandExecution
                    v-if="message.commandExecution"
                    :data-transcript-key="messageStateKey(message)"
                    :message="message"
                    :thread-id="activeThreadId"
                    :live="group.messages.length === 1 && groupOwnsLiveActivity(group, liveState, liveOverlay) && isActivityInProgress(message)"
                    :text-animations-enabled="isTextAnimationEnabled"
                    :disclosure="itemDisclosure(message)"
                    @toggle="toggleItem(entry, group, message)"
                  >
                    <template v-if="group.messages.length === 1 && groupOwnsLiveActivity(group, liveState, liveOverlay) && turnChanges.live" #progress>
                      <span class="changes-separator" aria-hidden="true">·</span>
                      <ThreadFileChangeSummary :summary="turnChanges.live" live @open-diff="openDiffViewer" />
                    </template>
                  </ThreadCommandExecution>
                  <div
                    v-else-if="message.messageType === 'fileChange'"
                    class="activity-edits"
                    :data-transcript-key="messageStateKey(message)"
                    :data-status="message.fileChangeStatus"
                  >
                    <div v-for="row in fileChangeActivityRows(message, t)" :key="row.key" class="activity-file-row">
                      <component
                        :is="row.change ? 'button' : 'span'"
                        :type="row.change ? 'button' : undefined"
                        :aria-haspopup="row.change ? 'dialog' : undefined"
                        :onClick="row.change ? () => openFileChange(message, row.change) : undefined"
                        class="activity-file"
                        :data-tooltip="row.path || undefined"
                      >
                        <IconCodexEdit />
                        <ThinkingShimmer
                          v-if="isLiveFileRow(group)"
                          variant="activity"
                          start-with-sweep
                          :message="row.label"
                          :active="isTextAnimationEnabled"
                        />
                        <span v-else>{{ row.label }}</span>
                      </component>
                      <template v-if="isLiveFileRow(group) && turnChanges.live">
                        <span class="changes-separator" aria-hidden="true">·</span>
                        <ThreadFileChangeSummary :summary="turnChanges.live" live @open-diff="openDiffViewer" />
                      </template>
                    </div>
                  </div>
                  <div
                    v-else
                    class="message-stack"
                    :data-transcript-key="messageStateKey(message)"
                    :data-role="message.role"
                  >
                    <slot v-if="isEditingHistoryMessage(message)" name="history-editor" />
                    <ThreadErrorRow
                      v-else-if="message.messageType === 'turnError' && message.turnError"
                      :error="message.turnError"
                      :allow-retry="!!retryTurnId && retryTurnId === message.turnId"
                      :read-only="readOnly || turnRunning || !!editingMessageId || pendingRequests.length > 0"
                      @select-model="emit('selectModel')"
                      @retry="emit('retryTurn', message.turnId)"
                    />
                    <article v-else class="message-body" :data-role="message.role">
                      <ThreadImageGeneration
                        v-if="isImageGeneration(message)"
                        :thread-id="activeThreadId"
                        :message="message"
                        :animate="isTextAnimationEnabled && groupOwnsLiveActivity(group, liveState, liveOverlay)"
                        @open-image="openImageModal([$event], 0)"
                      >
                        <template v-if="turnChanges.live && groupOwnsLiveActivity(group, liveState, liveOverlay)">
                          <span class="changes-separator" aria-hidden="true">·</span>
                          <ThreadFileChangeSummary :summary="turnChanges.live" live @open-diff="openDiffViewer" />
                        </template>
                      </ThreadImageGeneration>
                      <ul
                        v-if="message.images && message.images.length > 0"
                        class="message-image-list"
                        :class="{ 'message-generated-image-list': message.generatedImage }"
                        :data-role="message.role"
                      >
                        <li v-for="(imageUrl, index) in message.images" :key="index" class="message-image-item">
                          <ThreadImageThumbnail
                            :src="imageUrl"
                            :alt="message.generatedImage ? t('Generated image') : t('User attachment')"
                            :variant="message.generatedImage ? 'generated' : message.role === 'user' ? 'attachment' : undefined"
                            @open="openImageModal(message.images!, index)"
                          />
                        </li>
                      </ul>

                      <div v-if="message.fileAttachments && message.fileAttachments.length > 0" class="message-file-attachments">
                        <span v-for="att in message.fileAttachments" :key="`${messageStateKey(message)}:${att.path}`" class="message-file-chip">
                          <span class="message-file-chip-icon">📄</span>
                          <a
                            class="message-file-link message-file-chip-name"
                            :href="toBrowseUrl(att.path)"
                            target="_blank"
                            rel="noopener noreferrer"
                            :data-tooltip="att.path"
                          >
                            {{ att.label }}
                          </a>
                        </span>
                      </div>

                      <div v-if="message.skills && message.skills.length > 0" class="message-skill-attachments">
                        <a
                          v-for="skill in message.skills"
                          :key="`${messageStateKey(message)}:${skill.path}`"
                          class="message-skill-chip"
                          :href="toBrowseUrl(skill.path)"
                          :data-tooltip="skill.path"
                        >
                          <span class="message-skill-chip-prefix">{{ t('Skill') }}</span>
                          <span class="message-skill-chip-name">{{ skill.name }}</span>
                        </a>
                      </div>

                      <article
                        v-if="!isImageGeneration(message) && (message.text.length > 0 || message.toolCall || message.isUnhandled)"
                        class="message-card"
                        :class="{ 'message-card-final-answer': message.phase === 'final_answer' && message.role === 'assistant' }"
                        :data-role="message.role"
                      >
                        <details v-if="message.isUnhandled" class="message-unhandled-item">
                          <summary>{{ message.messageType ? t('Unsupported app-server item: {type}', { type: message.messageType }) : t('Unsupported app-server item') }}</summary>
                          <pre>{{ message.rawPayload || t('(no payload)') }}</pre>
                        </details>
                        <ThreadAutomationPrompt v-if="message.automation" :prompt="message.automation" />
                        <ThreadToolCallCard
                          v-if="message.toolCall"
                          :data="message.toolCall"
                          :message="message"
                          :thread-id="activeThreadId"
                          :expanded="isItemExpanded(message)"
                          :expanded-details="itemDetails.get(messageStateKey(message))"
                          @toggle="toggleItem(entry, group, message)"
                          @toggle-detail="toggleItemDetail(message, $event)"
                          @select-thread="emit('selectThread', $event)"
                        />
                        <ThreadPlanCard
                          v-else-if="showPlanCardInThread(message)"
                          :read-only="readOnly"
                          :implement-disabled="implementDisabled"
                          :message="message"
                          :collapsed="isPlanCollapsed(message)"
                          :copied="copiedResponseAnchorId === messageStateKey(message)"
                          :text-animations-enabled="isTextAnimationEnabled"
                          :render-markdown-as-html="renderMarkdownBlocksAsHtml"
                          @download="downloadPlan(message)"
                          @copy="copyResponse(message)"
                          @toggle-collapse="togglePlanCollapsed(message)"
                          @implement="implementPlan(message)"
                        />
                        <p v-else-if="message.role === 'user' && !message.automation" class="message-text message-text-plain">{{ message.text }}</p>
                        <ThreadMessageMarkdown
                          v-else-if="message.role !== 'user' && !message.automation"
                          :message-id="messageStateKey(message)"
                          :blocks="getMessageBlocks(message)"
                          :cwd="props.cwd"
                          :highlight-version="highlightCacheVersion"
                          :math-render-version="mathRenderVersion"
                          :get-inline-segments="getInlineSegments"
                          :to-browse-url="toBrowseUrl"
                          :render-list-item-content-as-html="renderListItemContentAsHtml"
                          :render-highlighted-code-as-html="renderCachedHighlightedCodeAsHtml"
                          @open-image="openImageModal"
                        />
                      </article>

                      <ThreadFileChangeSummary
                        v-if="turnChanges.byAnswer[transcriptItemKey(message)]"
                        v-bind="changeCardProps(turnChanges.byAnswer[transcriptItemKey(message)])"
                        @open-diff="openDiffViewer"
                        @undo="undoChanges"
                      />

                      <div
                        v-if="showMessageToolbar(message)"
                        class="message-toolbar"
                        :class="{ 'message-toolbar--goal': isGoalSource(message) || isGoalAnswer(message) }"
                        :data-role="message.role"
                      >
                        <button
                          v-if="showCopyResponseButton(message)"
                          type="button"
                          class="message-copy-button"
                          :data-copied="copiedResponseAnchorId === messageStateKey(message)"
                          :aria-label="copyMessageButtonLabel(message)"
                          :data-tooltip="copyMessageButtonLabel(message)"
                          @click="copyResponse(message)"
                        >
                          <IconCodexCopy class="icon-svg message-copy-icon" />
                        </button>
                        <ThreadMessageActions
                          v-if="showMessageActionsMenu(message)"
                          :key="message.role"
                          :message-key="messageStateKey(message)"
                          :action="message.role === 'user' ? 'edit' : 'fork'"
                          @edit="editMessage(message)"
                          @fork="forkResponse(message)"
                        />
                        <span v-if="isGoalSource(message)" class="message-goal-source" data-goal-source="true">
                          <IconCodexGoal class="message-goal-icon" />
                          <span>{{ t('Sent as goal') }}</span>
                        </span>
                        <span v-if="isGoalAnswer(message)" class="message-goal-achieved" data-goal-achieved="true">
                          <span class="message-goal-divider" aria-hidden="true" />
                          <IconCodexCheckCircle class="message-goal-achieved-icon" />
                          <span>{{ t('Goal achieved in {time}', { time: goalElapsedTime }) }}</span>
                        </span>
                      </div>
                    </article>
                  </div>
                </template>
              </template>
            </ThreadActivityGroup>
          </ThreadWorkedTurn>
        </div>
        <div v-if="unansweredChanges(entry)" class="message-row">
          <ThreadFileChangeSummary :summary="unansweredChanges(entry)" :cwd="cwd" read-only @open-diff="openDiffViewer" />
        </div>
      </li>
      <li v-if="retryHistoryEdit" class="conversation-item" data-role="user">
        <div class="message-row" data-role="user">
          <slot name="history-editor" />
        </div>
      </li>
      <li v-if="liveOverlay && (liveState.label || liveOverlay.errorText || liveOverlay.error || showLiveChanges)" class="conversation-item conversation-item-overlay">
        <div class="message-row">
          <div class="message-stack">
            <article class="live-overlay-inline" aria-live="polite">
              <p v-if="liveState.label || showLiveChanges" class="live-overlay-label">
                <ThinkingShimmer
                  v-if="liveState.label"
                  :message="t(liveState.label)"
                  :active="isTextAnimationEnabled"
                  :start-with-sweep="liveState.label === 'Compacting context'"
                />
                <template v-if="showLiveChanges">
                  <span v-if="liveState.label" class="changes-separator" aria-hidden="true">·</span>
                  <ThreadFileChangeSummary :summary="turnChanges.live" live @open-diff="openDiffViewer" />
                </template>
              </p>
              <ThreadErrorRow
                v-if="liveOverlay.error"
                :error="liveOverlay.error"
                live
              />
              <div v-else-if="liveOverlay.errorText" class="live-overlay-error">
                <span>{{ liveOverlay.errorText }}</span>
              </div>
            </article>
          </div>
        </div>
      </li>
      <li ref="bottomAnchorRef" class="conversation-bottom-anchor" />
    </ul>

    <button
      v-if="showJumpToLatestButton"
      type="button"
      class="jump-to-latest-button"
      :data-tooltip="t('Jump to latest')"
      :aria-label="t('Jump to latest output')"
      @click="jumpToLatest"
    >
      <IconCodexArrowUp class="icon-svg jump-to-latest-icon" />
    </button>

    <OverlayTransition kind="preview">
      <ThreadImagePreview
        v-if="imagePreview"
        :images="imagePreview.images"
        :initial-index="imagePreview.index"
        @close="imagePreview = null"
      />
    </OverlayTransition>

    <Teleport v-if="fileLinkContext" :to="fileLinkContext.contextElement.closest('dialog') ?? 'body'">
      <div
        ref="fileLinkContextMenuRef"
        class="file-link-context-menu"
        :style="fileLinkContextMenuStyle"
        role="menu"
        :aria-label="t('Link actions')"
        @pointerdown.self.prevent
        @contextmenu.prevent
        @keydown.esc.prevent.stop="closeFileLinkMenu"
        @keydown.tab.stop="closeFileLinkMenu"
        @keydown.up.down.home.end.prevent.stop="navigateFileLinkMenu"
      >
        <button type="button" class="file-link-context-menu-item" role="menuitem" tabindex="-1" @click="selectFileLinkAction('open')">
          {{ t('Open link') }}
        </button>
        <button type="button" class="file-link-context-menu-item" role="menuitem" tabindex="-1" @click="selectFileLinkAction('copy')">
          {{ t('Copy link') }}
        </button>
        <button v-if="fileLinkContext.editUrl" type="button" class="file-link-context-menu-item" role="menuitem" tabindex="-1" @click="selectFileLinkAction('edit')">
          {{ t('Edit file') }}
        </button>
      </div>
    </Teleport>

    <OverlayTransition kind="detail">
      <ThreadDiffViewer
        :key="diffViewerKey"
        v-if="activeDiffSummary"
        :summary="activeDiffSummary"
        :initial-file-key="diffRequest?.initialFileKey"
        :scope-label="diffScopeLabel"
        :cwd="props.cwd"
        @close="closeDiffViewer"
      />
    </OverlayTransition>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, ref, shallowRef, watch } from 'vue'
import { autoUpdate, flip, shift, useFloating } from '@floating-ui/vue'
import type { UiFileChange, UiLiveOverlay, UiMessage, UiPlanStep, UiServerRequest } from '../../types/codex'
import { withGoalMessage, type ThreadGoalDisplay } from '../../api/threadGoal'
import { draftFromUserMessage, type TurnDraft } from '../../app/turnHistoryActions'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import { isActiveWriterError } from '../../composables/useDesktopState'
import { undoTurnFiles } from '../../api/codexGateway'
import ThinkingShimmer from './ThinkingShimmer.vue'
import ThreadCommandExecution from './ThreadCommandExecution.vue'
import ThreadDiffViewer from './ThreadDiffViewer.vue'
import ThreadFileChangeSummary from './ThreadFileChangeSummary.vue'
import ThreadMessageActions from './ThreadMessageActions.vue'
import ThreadMessageMarkdown from './ThreadMessageMarkdown.vue'
import ThreadImageGeneration from './ThreadImageGeneration.vue'
import ThreadImagePreview from './ThreadImagePreview.vue'
import ThreadImageThumbnail from './ThreadImageThumbnail.vue'
import ThreadPlanCard from './ThreadPlanCard.vue'
import ThreadToolCallCard from './ThreadToolCallCard.vue'
import ThreadAutomationPrompt from './ThreadAutomationPrompt.vue'
import ThreadErrorRow from './ThreadErrorRow.vue'
import ThreadWorkedTurn from './ThreadWorkedTurn.vue'
import ThreadActivityGroup from './ThreadActivityGroup.vue'
import { activityGroupNeedsDisclosure, buildConversationEntries, groupOwnsLiveActivity, isActivityInProgress, liveActivityState } from './threadWorkedGrouping'
import type { ConversationEntry, WorkedActivityGroup } from './threadWorkedGrouping'
import { useThreadDisclosures } from './threadDisclosureState'
import { activityTurnKey, isImageGeneration, transcriptItemKey } from '../../utils/turnActivity'
import {
  buildPlanCopyText,
  planStepStatusIcon,
  readPlanExplanation,
  readPlanMarkdown,
  readPlanSteps,
  showPlanCardInThread,
} from './threadPlanUtils'
import {
  normalizePathSeparators,
  resolveRelativePath,
  toBrowseUrl as buildBrowseUrl,
  toEditUrlFromBrowseHref as buildEditUrlFromBrowseHref,
} from './threadFileLinks'
import { parseInlineSegments } from './threadInlineSegments'
import type { InlineSegment } from './threadInlineSegments'
import {
  escapeHtml,
  parseMessageBlocks,
  renderListItemContentAsHtml as renderMarkdownListItemContentAsHtml,
  renderMarkdownBlocksAsHtml as renderMarkdownBlocksToHtml,
} from './threadMarkdownBlocks'
import type { ListItem, MessageBlock } from './threadMarkdownBlocks'
import { mathRenderVersion } from './threadMath'
import {
  buildFileChangeCopyText as buildFileChangeCopyTextForCwd,
  CODE_LANGUAGE_ALIASES,
  fileChangeActivityRows,
  fileChangeKey,
  summarizeTurnChanges,
  readFileChangeMessageSummary,
} from './threadFileChanges'
import type { TurnFileChangeSummary } from './threadFileChanges'
import {
  buildCopyableMessageContentByAnchorId,
  buildCopyableResponseContentByAnchorId,
  buildForkableTurnIndexByAnchorId,
} from './threadMessageActions'

import {
  IconCodexArrowUp,
  IconCodexCheckCircle,
  IconCodexCopy,
  IconCodexEdit,
} from '../icons/codex'
import IconCodexGoal from '../icons/codex/IconCodexGoal.vue'
import { formatTurnDuration } from '../../utils/turnDuration'

type HighlightJsModule = (typeof import('highlight.js/lib/common'))['default']

const {
  isItemExpanded, itemDisclosure, itemDetails, isActivityGroupExpanded, isWorkedEntryExpanded, hasWorkedPreference,
  toggleItem, toggleItemDetail, toggleActivityGroup, toggleWorkedEntry, pruneDisclosures,
} = useThreadDisclosures(messageStateKey, pauseForDisclosure)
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
const fileLinkContextMenuRef = ref<HTMLElement | null>(null)
const fileLinkContext = shallowRef<{
  contextElement: HTMLAnchorElement
  getBoundingClientRect: () => DOMRect
  browseUrl: string
  editUrl: string
} | null>(null)
const { floatingStyles: fileLinkContextMenuStyle } = useFloating(fileLinkContext, fileLinkContextMenuRef, {
  strategy: 'fixed',
  placement: 'bottom-start',
  whileElementsMounted: autoUpdate,
  middleware: [flip({ padding: 8 }), shift({ padding: 8, crossAxis: true })],
})
const { t, uiLanguage } = useUiLanguage()

/**
 * Expansion state belongs to the active conversation. Item ids are normally
 * UUIDs, but restored/synthetic rows can reuse ids while a component is being
 * switched between threads. Namespacing here also covers the short render
 * window before the activeThreadId watcher clears the old state.
 */
function interactionStateKey(id: string, turnKey = ''): string {
  return JSON.stringify([props.activeThreadId, turnKey, id])
}

function messageStateKey(message: UiMessage): string {
  return interactionStateKey(message.id, activityTurnKey(message))
}

function entryStateKey(entry: ConversationEntry): string {
  const first = entry.worked ?? entry.groups[0]?.messages[0]
  return interactionStateKey(entry.id, first ? activityTurnKey(first) : '')
}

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
    && !workedProcessIds.value.has(transcriptItemKey(message))
    && !(message.messageType ?? '').endsWith('.live')
}

function isLiveFileRow(group: WorkedActivityGroup): boolean {
  return !activityGroupNeedsDisclosure(group) && groupOwnsLiveActivity(group, liveState.value, props.liveOverlay)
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

const props = defineProps<{
  messages: UiMessage[]
  pendingRequests: UiServerRequest[]
  readOnly?: boolean
  implementDisabled?: boolean
  writerLocked?: boolean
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
}>()

const emit = defineEmits<{
  selectThread: [threadId: string]
  forkThread: [payload: { threadId: string; turnIndex: number }]
  editHistoryMessage: [payload: { messageId: string; turnId: string; draft: TurnDraft }]
  undoError: [threadId: string, error: unknown]
  implementPlan: [payload: { turnId: string }]
  selectModel: []
  retryTurn: [turnId?: string]
  respondServerRequest: [payload: { id: number; result?: unknown; error?: { code?: number; message: string } }]
}>()

const isTextAnimationEnabled = computed(() => props.textAnimationsEnabled !== false)

const conversationListRef = ref<HTMLElement | null>(null)
const bottomAnchorRef = ref<HTMLElement | null>(null)
const imagePreview = ref<{ images: string[]; index: number } | null>(null)
const copiedResponseAnchorId = ref('')
const toolQuestionAnswers = ref<Record<string, string>>({})
const toolQuestionOtherAnswers = ref<Record<string, string>>({})
const mcpElicitationAnswers = ref<Record<string, string | number | boolean | string[]>>({})
const autoFollowOutput = ref(true)
const atConversationBottom = ref(true)
const BOTTOM_THRESHOLD_PX = 16

let conversationScrollFrame = 0
let bottomLockFrame = 0
let bottomLockFramesLeft = 0
let copiedMessageResetTimer: ReturnType<typeof setTimeout> | null = null
let copiedCodeBlockResetTimer: ReturnType<typeof setTimeout> | null = null
let copiedCodeBlockButton: HTMLButtonElement | null = null
let conversationScrollPromise: Promise<void> | null = null
const trackedPendingImages = new WeakSet<HTMLImageElement>()
let userScrollIntentUntil = 0
let userScrollDirection = 0
let conversationTouchY: number | null = null
let isDraggingConversationScrollbar = false
let conversationResizeObserver: ResizeObserver | null = null
const observedConversationElements = new Set<Element>()
const highlightJsModule = ref<HighlightJsModule | null>(null)
const highlightCacheVersion = ref(0)
let highlightJsLoader: Promise<void> | null = null
const MESSAGE_BLOCK_CACHE_LIMIT = 300
const INLINE_SEGMENT_CACHE_LIMIT = 1200
const MARKDOWN_HTML_CACHE_LIMIT = 300
const HIGHLIGHT_HTML_CACHE_LIMIT = 250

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

const messageBlockCache = new Map<string, MessageBlockCacheEntry>()
const inlineSegmentCache = new Map<string, InlineSegment[]>()
const markdownHtmlCache = new Map<string, MarkdownHtmlCacheEntry>()
const highlightHtmlCache = new Map<string, string>()

function setBoundedCacheEntry<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): V {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  while (cache.size > limit) {
    const oldestKey = cache.keys().next().value as K | undefined
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
  }
  return value
}

const RENDER_WINDOW_SIZE = 50
const LOAD_MORE_CHUNK = 30
const LOAD_MORE_SCROLL_THRESHOLD_PX = 200

const renderWindowStart = ref(0)
const isLoadingMore = ref(false)

const displayMessages = computed(() => withGoalMessage(props.messages, props.goalDisplay))
const goalElapsedTime = computed(() => formatTurnDuration(
  Math.max(0, props.goalDisplay?.timeUsedSeconds ?? 0) * 1000,
))

function isParentAgentActivity(message: UiMessage): boolean {
  const parent = props.parentThreadId?.trim()
  return !!parent && message.toolCall?.subAgentActivity?.agentThreadId === parent
}

const parentAgentActivityMessage = computed(() => {
  for (let i = props.messages.length - 1; i >= 0; i--) {
    if (isParentAgentActivity(props.messages[i])) return props.messages[i]
  }
  return null
})

const transcript = computed(() => buildConversationEntries(
  displayMessages.value.filter((message) => !isParentAgentActivity(message)), props.liveOverlay,
))
const visibleEntries = computed(() => transcript.value.slice(renderWindowStart.value))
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
const workedProcessIds = computed(() => new Set(transcript.value.flatMap((entry) =>
  entry.groups.flatMap((group) => group.collapsible ? group.messages.map(transcriptItemKey) : []))))

function entryRole(entry: ConversationEntry): UiMessage['role'] {
  return entry.worked || entry.groups[0].kind !== 'message' ? 'system' : entry.groups[0].messages[0].role
}

function entryType(entry: ConversationEntry): string {
  if (entry.worked) return 'worked'
  const group = entry.groups[0]
  return group.messages.length > 1 ? group.kind : group.messages[0].messageType ?? ''
}

const hasMoreAbove = computed(() => renderWindowStart.value > 0 || props.hasMorePersistedAbove === true)

const showJumpToLatestButton = computed(
  () => !autoFollowOutput.value && !atConversationBottom.value,
)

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

const forkableTurnIndexByAnchorId = computed<Record<string, number>>(() => {
  return buildForkableTurnIndexByAnchorId(displayMessages.value, isCopyableAssistantMessage)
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

function showMessageActionsMenu(message: UiMessage): boolean {
  return !isSyntheticGoalMessage(message) && (showEditMessageButton(message) || showForkResponseButton(message))
}

function showCopyResponseButton(message: UiMessage): boolean {
  return typeof copyableMessageContentByAnchorId.value[transcriptItemKey(message)] === 'string'
}

function showForkResponseButton(message: UiMessage): boolean {
  return message.role === 'assistant' && !props.readOnly && typeof forkableTurnIndexByAnchorId.value[transcriptItemKey(message)] === 'number'
}

function showMessageToolbar(message: UiMessage): boolean {
  if (isGoalSource(message) || isGoalAnswer(message)) return true
  if (workedProcessIds.value.has(transcriptItemKey(message))) return false
  return showCopyResponseButton(message)
    || showEditMessageButton(message)
    || showForkResponseButton(message)
}

function copyMessageButtonLabel(message: UiMessage): string {
  if (copiedResponseAnchorId.value === messageStateKey(message)) {
    return message.role === 'assistant' ? t('Response copied') : t('Message copied')
  }
  return message.role === 'assistant' ? t('Copy response') : t('Copy message')
}

const turnChanges = computed(() => summarizeTurnChanges(
  props.messages,
  props.liveOverlay?.errorText ? undefined : props.liveOverlay?.turnId,
))
const showLiveChanges = computed(() => turnChanges.value.live && !liveState.value.groupId)

function unansweredChanges(entry: ConversationEntry): TurnFileChangeSummary | null {
  const last = entry.groups.at(-1)?.messages.at(-1)
  return last ? turnChanges.value.byLastItem.get(transcriptItemKey(last)) ?? null : null
}

const undoingKey = ref('')
const undoneKeys = ref(new Set<string>())
const undoErrors = ref(new Map<string, string>())
const blockUndo = computed(() => props.turnRunning || props.isLoading || props.pendingRequests.length > 0
  || Boolean(props.liveOverlay && !props.liveOverlay.errorText))

function changeCardProps(summary: TurnFileChangeSummary) {
  const key = interactionStateKey('undo', summary.turnId)
  return {
    summary,
    cwd: props.cwd,
    readOnly: props.readOnly || !props.activeThreadId.trim(),
    turnRunning: blockUndo.value || Boolean(undoingKey.value),
    undoPending: undoingKey.value === key,
    undone: undoneKeys.value.has(key),
    undoError: undoErrors.value.get(key),
  }
}

async function undoChanges(summary: TurnFileChangeSummary): Promise<void> {
  const threadId = props.activeThreadId.trim()
  const turnId = summary.turnId
  if (!threadId || !turnId || props.readOnly || blockUndo.value || undoingKey.value) return
  if (summary.source !== 'metadata' || turnChanges.value.byTurnId.get(turnId) !== summary) return
  const key = interactionStateKey('undo', turnId)
  if (undoneKeys.value.has(key)) return
  undoingKey.value = key
  undoErrors.value.delete(key)
  try {
    await undoTurnFiles(threadId, turnId)
    undoneKeys.value.add(key)
    if (props.activeThreadId === threadId && activeDiffSummary.value?.turnId === turnId) closeDiffViewer()
  } catch (error) {
    if (isActiveWriterError(error)) {
      emit('undoError', threadId, error)
      return
    }
    const message = error instanceof Error ? error.message.trim() : ''
    undoErrors.value.set(key, message || t('Could not undo these changes.'))
  } finally {
    undoingKey.value = ''
  }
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

function copyTextWithSelectionFallback(text: string): boolean {
  if (typeof document === 'undefined') return false

  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', 'true')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  document.body.appendChild(textarea)
  textarea.focus()
  textarea.select()
  textarea.setSelectionRange(0, text.length)

  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    document.body.removeChild(textarea)
  }
}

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

async function copyCodeBlock(button: HTMLButtonElement): Promise<void> {
  const block = button.closest('.message-code-block')
  const code = block?.querySelector<HTMLElement>('.message-code-pre code')
  const text = code?.textContent ?? ''
  if (!text) return

  let copied = false
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      copied = true
    } catch {
      copied = false
    }
  }

  if (!copied) {
    copied = copyTextWithSelectionFallback(text)
  }

  if (copied) markCodeCopyButtonCopied(button)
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

async function copyResponse(message: UiMessage): Promise<void> {
  const actionKey = transcriptItemKey(message)
  const stateKey = messageStateKey(message)
  const content = copyableMessageContentByAnchorId.value[actionKey] ?? ''
  if (!content) return

  let copied = false
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(content)
      copied = true
    } catch {
      copied = false
    }
  }

  if (!copied) {
    copied = copyTextWithSelectionFallback(content)
  }

  if (!copied) return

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
}

function forkResponse(message: UiMessage): void {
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
    && typeof message.turnIndex === 'number' && Boolean(message.turnId?.trim())
    && Boolean(message.text.trim() || message.images?.length || message.fileAttachments?.length)
}

function editMessage(message: UiMessage): void {
  if (!message.turnId || !showEditMessageButton(message)) return
  emit('editHistoryMessage', { messageId: message.id, turnId: message.turnId, draft: draftFromUserMessage(message, props.cwd) })
}

function isEditingHistoryMessage(message: UiMessage): boolean {
  return message.role === 'user' && !!props.editingMessageId && props.editingMessageId === message.id
    && !!props.editingMessageTurnId && props.editingMessageTurnId === message.turnId
    && !props.retryHistoryEdit
}

function getInlineSegments(text: string): InlineSegment[] {
  const cached = inlineSegmentCache.get(text)
  if (cached) {
    inlineSegmentCache.delete(text)
    inlineSegmentCache.set(text, cached)
    return cached
  }
  return setBoundedCacheEntry(inlineSegmentCache, text, parseInlineSegments(text), INLINE_SEGMENT_CACHE_LIMIT)
}

function toBrowseUrl(pathValue: string): string {
  return buildBrowseUrl(pathValue, props.cwd)
}

function onConversationContextMenu(event: MouseEvent): void {
  const anchor = event.target instanceof Element ? event.target.closest('a.message-file-link') : null
  if (!(anchor instanceof HTMLAnchorElement)) return
  const browseUrl = anchor.getAttribute('href')?.trim()
  if (!browseUrl || browseUrl === '#') return

  event.preventDefault()
  event.stopPropagation()
  const { clientX, clientY } = event
  fileLinkContext.value = {
    contextElement: anchor,
    getBoundingClientRect: () => new DOMRect(clientX, clientY, 0, 0),
    browseUrl,
    editUrl: buildEditUrlFromBrowseHref(browseUrl, window.location.href),
  }
}

function closeFileLinkMenu(): void {
  const anchor = fileLinkContext.value?.contextElement
  fileLinkContext.value = null
  anchor?.focus({ preventScroll: true })
}

function navigateFileLinkMenu(event: KeyboardEvent): void {
  const buttons = Array.from(fileLinkContextMenuRef.value?.querySelectorAll('button') ?? [])
  const current = buttons.findIndex(button => button === document.activeElement)
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (current + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
  buttons[next]?.focus()
}

async function selectFileLinkAction(action: 'open' | 'copy' | 'edit'): Promise<void> {
  const context = fileLinkContext.value
  if (!context) return
  const href = action === 'edit' ? context.editUrl : context.browseUrl
  closeFileLinkMenu()
  if (!href) return
  if (action !== 'copy') {
    window.open(href, '_blank', 'noopener,noreferrer')
    return
  }
  try {
    await navigator.clipboard.writeText(href)
  } catch {
    copyTextWithSelectionFallback(href)
  }
}

watch(fileLinkContext, (context, _, onCleanup) => {
  if (!context) return
  fileLinkContextMenuRef.value?.querySelector('button')?.focus({ preventScroll: true })
  const outside = (event: Event) => {
    if (event.target instanceof Node && !fileLinkContextMenuRef.value?.contains(event.target)) fileLinkContext.value = null
  }
  const listeners = new AbortController()
  const { signal } = listeners
  window.addEventListener('pointerdown', outside, { capture: true, signal })
  window.addEventListener('focusin', outside, { capture: true, signal })
  window.addEventListener('blur', () => { fileLinkContext.value = null }, { signal })
  onCleanup(() => listeners.abort())
}, { flush: 'post' })

function getMessageBlocks(message: UiMessage): MessageBlock[] {
  const key = messageStateKey(message)
  const cached = messageBlockCache.get(key)
  if (cached && cached.text === message.text && cached.cwd === props.cwd) {
    messageBlockCache.delete(key)
    messageBlockCache.set(key, cached)
    return cached.blocks
  }
  const blocks = parseMessageBlocks(message.text)
  return setBoundedCacheEntry(
    messageBlockCache,
    key,
    { text: message.text, cwd: props.cwd, blocks },
    MESSAGE_BLOCK_CACHE_LIMIT,
  ).blocks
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
  const cached = highlightHtmlCache.get(cacheKey)
  if (cached !== undefined) {
    highlightHtmlCache.delete(cacheKey)
    highlightHtmlCache.set(cacheKey, cached)
    return cached
  }
  return setBoundedCacheEntry(
    highlightHtmlCache,
    cacheKey,
    renderHighlightedCodeAsHtmlUncached(language, value),
    HIGHLIGHT_HTML_CACHE_LIMIT,
  )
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
    markdownHtmlCache.delete(cacheKey)
    markdownHtmlCache.set(cacheKey, cached)
    return cached.html
  }
  const html = renderMarkdownBlocksToHtml(text, {
    getInlineSegments,
    toBrowseUrl,
    renderHighlightedCodeAsHtml: renderCachedHighlightedCodeAsHtml,
  })
  return setBoundedCacheEntry(
    markdownHtmlCache,
    cacheKey,
    {
      text,
      cwd: props.cwd,
      highlightVersion: highlightCacheVersion.value,
      mathVersion: mathRenderVersion.value,
      html,
    },
    MARKDOWN_HTML_CACHE_LIMIT,
  ).html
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

function scrollToBottom(): void {
  const container = conversationListRef.value
  if (!container || !bottomAnchorRef.value) return
  // Scroll only this list. scrollIntoView can also move ancestor panes and
  // ignores the bottom padding in the floating agent transcript.
  const bottom = container.scrollHeight - container.clientHeight
  if (container.scrollTop < bottom) container.scrollTop = bottom
}

function cancelBottomLock(): void {
  if (bottomLockFrame) cancelAnimationFrame(bottomLockFrame)
  bottomLockFrame = 0
  bottomLockFramesLeft = 0
}

function pauseForDisclosure(): void {
  userScrollIntentUntil = 0
  userScrollDirection = 0
  autoFollowOutput.value = false
  cancelBottomLock()
}

function markUserScrollIntent(towardEarlierMessages: boolean): void {
  userScrollIntentUntil = Date.now() + 900
  userScrollDirection = towardEarlierMessages ? -1 : 1
  if (!towardEarlierMessages) {
    if (atConversationBottom.value) autoFollowOutput.value = true
    return
  }
  autoFollowOutput.value = false
  cancelBottomLock()
}

function markScrollDelta(target: EventTarget | null, delta: number): void {
  const output = target instanceof Element && target.closest('.thread-tool-output-text, .command-text')
  if (output && (delta < 0 ? output.scrollTop > 0 : output.scrollTop + output.clientHeight < output.scrollHeight)) return
  markUserScrollIntent(delta < 0)
}

function onConversationWheel(event: WheelEvent): void {
  if (!event.ctrlKey && event.deltaY !== 0) markScrollDelta(event.target, event.deltaY)
}

function onConversationTouchStart(event: TouchEvent): void {
  conversationTouchY = event.touches[0]?.clientY ?? null
}

function onConversationTouchMove(event: TouchEvent): void {
  if (event.touches.length !== 1) return
  const nextY = event.touches[0]?.clientY ?? null
  if (nextY === null || conversationTouchY === null) return
  const delta = conversationTouchY - nextY
  conversationTouchY = nextY
  if (Math.abs(delta) > 1) markScrollDelta(event.target, delta)
}

function onConversationPointerDown(event: PointerEvent): void {
  const container = conversationListRef.value
  if (!container || event.pointerType === 'touch') return
  const bounds = container.getBoundingClientRect()
  // Overlay scrollbars have zero layout width and sit inside the border box.
  const scrollbarWidth = Math.max(container.offsetWidth - container.clientWidth, 12)
  const scrollbarStart = getComputedStyle(container).direction === 'rtl' ? bounds.left : bounds.right - scrollbarWidth
  if (event.clientX < scrollbarStart || event.clientX > scrollbarStart + scrollbarWidth) return
  isDraggingConversationScrollbar = true
  markUserScrollIntent(false)
}

function onConversationPointerUp(): void {
  if (!isDraggingConversationScrollbar) return
  isDraggingConversationScrollbar = false
  userScrollIntentUntil = Date.now() + 250
}

function onConversationKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented) return
  const target = event.target
  if (target instanceof HTMLElement) {
    if (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
    if (event.key === ' ' && target.closest('button, summary')) return
    if (target !== document.body && target !== document.documentElement && !conversationListRef.value?.contains(target)) return
  }
  if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) {
    markUserScrollIntent(true)
  } else if (['ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) {
    markUserScrollIntent(false)
  }
}

function isAtBottom(container: HTMLElement): boolean {
  const distance = container.scrollHeight - (container.scrollTop + container.clientHeight)
  return distance <= BOTTOM_THRESHOLD_PX
}

function applyConversationScrollState(): void {
  const container = conversationListRef.value
  if (!container) return

  if (autoFollowOutput.value) {
    enforceBottomState()
    return
  }
}

function enforceBottomState(): void {
  const container = conversationListRef.value
  if (!container) return
  scrollToBottom()
}

function shouldLockToBottom(): boolean {
  return autoFollowOutput.value
}

function runBottomLockFrame(): void {
  if (!shouldLockToBottom()) {
    bottomLockFramesLeft = 0
    bottomLockFrame = 0
    return
  }

  enforceBottomState()
  bottomLockFramesLeft -= 1
  if (bottomLockFramesLeft <= 0) {
    bottomLockFrame = 0
    return
  }
  bottomLockFrame = requestAnimationFrame(runBottomLockFrame)
}

function scheduleBottomLock(frames = 6): void {
  if (!shouldLockToBottom()) return
  if (bottomLockFrame) {
    cancelAnimationFrame(bottomLockFrame)
    bottomLockFrame = 0
  }
  bottomLockFramesLeft = Math.max(frames, 1)
  bottomLockFrame = requestAnimationFrame(runBottomLockFrame)
}

function onPendingImageSettled(): void {
  scheduleBottomLock(3)
}

function jumpToLatest(): void {
  autoFollowOutput.value = true
  userScrollIntentUntil = 0
  userScrollDirection = 0
  enforceBottomState()
  scheduleBottomLock(4)
}

async function loadMoreAbove(): Promise<void> {
  const container = conversationListRef.value
  if (!container || !hasMoreAbove.value || isLoadingMore.value || props.isLoadingPersistedAbove === true) return

  autoFollowOutput.value = false
  cancelBottomLock()
  isLoadingMore.value = true
  const threadIdAtStart = props.activeThreadId

  const prevScrollHeight = container.scrollHeight
  const prevScrollTop = container.scrollTop

  try {
    if (renderWindowStart.value > 0) {
      renderWindowStart.value = Math.max(0, renderWindowStart.value - LOAD_MORE_CHUNK)
    } else if (props.hasMorePersistedAbove === true) {
      await props.loadEarlierMessages?.(threadIdAtStart)
    }

    await nextTick()

    // Discard scroll restoration if the thread changed while we were awaiting.
    if (props.activeThreadId === threadIdAtStart) {
      container.scrollTop = prevScrollTop + (container.scrollHeight - prevScrollHeight)
    }
  } finally {
    isLoadingMore.value = false
  }
}

defineExpose({
  jumpToLatest,
})

function bindPendingImageHandlers(): void {
  if (!shouldLockToBottom()) return
  const container = conversationListRef.value
  if (!container) return

  const images = container.querySelectorAll<HTMLImageElement>('img.message-image-preview')
  for (const image of images) {
    if (image.complete || trackedPendingImages.has(image)) continue
    trackedPendingImages.add(image)
    image.addEventListener('load', onPendingImageSettled, { once: true })
    image.addEventListener('error', onPendingImageSettled, { once: true })
  }
}

function bindConversationResizeObserver(): void {
  const container = conversationListRef.value
  if (!container || typeof ResizeObserver === 'undefined') return
  if (!conversationResizeObserver) {
    conversationResizeObserver = new ResizeObserver(() => {
      // Fonts, images, disclosures and the composer can change the scrollable
      // height without changing messages. That resize must preserve following.
      if (shouldLockToBottom()) {
        enforceBottomState()
        scheduleBottomLock(2)
      } else if (conversationListRef.value) {
        atConversationBottom.value = isAtBottom(conversationListRef.value)
      }
    })
  }
  const targets = new Set<Element>([container, ...container.children])
  for (const previous of observedConversationElements) {
    if (targets.has(previous)) continue
    conversationResizeObserver.unobserve(previous)
    observedConversationElements.delete(previous)
  }
  for (const target of targets) {
    if (observedConversationElements.has(target)) continue
    observedConversationElements.add(target)
    conversationResizeObserver.observe(target, { box: 'border-box' })
  }
}

async function scheduleConversationScroll(): Promise<void> {
  if (conversationScrollPromise) return conversationScrollPromise

  conversationScrollPromise = nextTick().then(() => new Promise<void>((resolve) => {
    if (conversationScrollFrame) {
      cancelAnimationFrame(conversationScrollFrame)
    }
    conversationScrollFrame = requestAnimationFrame(() => {
      conversationScrollFrame = 0
      conversationScrollPromise = null
      bindConversationResizeObserver()
      applyConversationScrollState()
      bindPendingImageHandlers()
      scheduleBottomLock()
      resolve()
    })
  }))

  return conversationScrollPromise
}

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

function preserveTranscriptPosition(container: HTMLElement): void {
  const bounds = container.getBoundingClientRect()
  const positions = new Map<string, number>()
  const outputOffsets = new Map<string, number>()
  let reading: { key: string; top: number; scrolled: boolean } | undefined
  const outputSelector = '.thread-tool-output-text:not([inert] *)'
  const rows = () => container.querySelectorAll<HTMLElement>('[data-transcript-key]')
  for (const row of rows()) {
    const box = row.getBoundingClientRect()
    if (box.top >= bounds.bottom) break
    if (box.bottom <= bounds.top || row.closest('[inert]')) continue
    const key = row.dataset.transcriptKey!
    const output = row.querySelector(outputSelector)
    if (output) {
      const scrollTop = output.scrollTop
      if (!reading || (!reading.scrolled && scrollTop > 0)) {
        const rect = output.getBoundingClientRect()
        if (rect.top < bounds.bottom && rect.bottom > bounds.top) {
          reading = { key, top: rect.top, scrolled: scrollTop > 0 }
        }
      }
      if (scrollTop && !row.classList.contains('command-execution')) outputOffsets.set(key, scrollTop)
    }
    if (box.top >= bounds.top || box.bottom > bounds.bottom || output) positions.set(key, box.top)
  }
  if (!positions.size) return
  void nextTick(() => {
    if (autoFollowOutput.value || container !== conversationListRef.value) return
    let offset: number | undefined
    for (const row of rows()) {
      const key = row.dataset.transcriptKey!
      const top = positions.get(key)
      if (top === undefined || row.closest('[inert]')) continue
      const outputTop = outputOffsets.get(key)
      if (reading?.key === key || outputTop) {
        const output = row.querySelector(outputSelector)
        if (output && reading?.key === key) offset = output.getBoundingClientRect().top - reading.top
        if (output && outputTop) output.scrollTop = outputTop
      }
      offset ??= row.getBoundingClientRect().top - top
    }
    if (offset) container.scrollTop += offset
  })
}

watch([() => props.messages, () => props.activeThreadId], ([messages, id], [, previousId]) => {
  if (id !== previousId) pruneDisclosures([])
  else if (!props.isLoading) pruneDisclosures(messages)
})

watch(
  [transcript, () => props.activeThreadId],
  async ([entries, threadId], [previous, previousThreadId]) => {
    if (props.isLoading) return

    const container = conversationListRef.value
    if (container && threadId === previousThreadId) preserveDisclosureFocus(container, threadId)
    const latestStart = Math.max(0, entries.length - RENDER_WINDOW_SIZE)
    if (autoFollowOutput.value || threadId !== previousThreadId) {
      renderWindowStart.value = latestStart
    } else {
      if (container && !isLoadingMore.value && previous.some((entry, index) => {
        const next = entries[index]
        return entry.id !== next?.id || entry.streaming !== next.streaming
          || entry.groups.length !== next.groups.length
          || entry.groups[0].messages.length !== next.groups[0].messages.length
      })) preserveTranscriptPosition(container)
      renderWindowStart.value = Math.min(renderWindowStart.value, latestStart)
    }

    await scheduleConversationScroll()
  },
)

watch(conversationListRef, () => {
  void scheduleConversationScroll()
}, { flush: 'post' })

watch(
  () => props.messages.some((message) => message.text.includes('```')),
  (hasCodeBlocks) => {
    if (!hasCodeBlocks || highlightJsModule.value) return
    void ensureHighlightJsLoaded()
  },
  { immediate: true },
)

watch(
  () => props.pendingRequests,
  async () => {
    if (props.isLoading) return
    await scheduleConversationScroll()
  },
  { deep: true },
)

watch(
  () => props.liveOverlay,
  async (overlay) => {
    if (!overlay) return
    if (!autoFollowOutput.value) return
    await nextTick()
    if (!autoFollowOutput.value) return
    enforceBottomState()
    scheduleBottomLock(8)
  },
  { deep: true },
)

watch(
  () => props.isLoading,
  async (loading) => {
    if (loading) return
    renderWindowStart.value = Math.max(0, transcript.value.length - RENDER_WINDOW_SIZE)
    await scheduleConversationScroll()
  },
)

watch(
  () => props.activeThreadId,
  async () => {
    copiedResponseAnchorId.value = ''
    fileLinkContext.value = null
    autoFollowOutput.value = true
    userScrollIntentUntil = 0
    userScrollDirection = 0
    conversationTouchY = null
    isDraggingConversationScrollbar = false
    imagePreview.value = null
    isLoadingMore.value = false
    closeDiffViewer()
    // Apply immediately for cached threads where isLoading never toggles.
    renderWindowStart.value = Math.max(0, transcript.value.length - RENDER_WINDOW_SIZE)
    await scheduleConversationScroll()
  },
  { flush: 'post' },
)

function onConversationScroll(): void {
  const container = conversationListRef.value
  if (!container || props.isLoading) return
  atConversationBottom.value = isAtBottom(container)
  const userIsScrolling = isDraggingConversationScrollbar || Date.now() <= userScrollIntentUntil
  if (isDraggingConversationScrollbar) autoFollowOutput.value = atConversationBottom.value
  else if (userIsScrolling && userScrollDirection > 0 && atConversationBottom.value) autoFollowOutput.value = true
  else if (autoFollowOutput.value && !atConversationBottom.value) scheduleBottomLock(2)
  if (userIsScrolling && !autoFollowOutput.value && hasMoreAbove.value && !isLoadingMore.value && container.scrollTop < LOAD_MORE_SCROLL_THRESHOLD_PX) {
    void loadMoreAbove()
  }
}

function viewedImages(messages: UiMessage[]): string[] {
  return messages.flatMap((message) => message.images ?? [])
}

function openImageModal(images: string[], index: number): void {
  imagePreview.value = { images, index }
}

onMounted(() => {
  window.addEventListener('keydown', onConversationKeydown)
  window.addEventListener('pointerup', onConversationPointerUp)
  window.addEventListener('pointercancel', onConversationPointerUp)
})

onUpdated(bindConversationResizeObserver)

onBeforeUnmount(() => {
  clearRenderCaches()
  if (conversationScrollFrame) {
    cancelAnimationFrame(conversationScrollFrame)
    conversationScrollFrame = 0
  }
  if (bottomLockFrame) {
    cancelAnimationFrame(bottomLockFrame)
    bottomLockFrame = 0
  }
  if (copiedMessageResetTimer) {
    clearTimeout(copiedMessageResetTimer)
    copiedMessageResetTimer = null
  }
  if (copiedCodeBlockResetTimer) {
    clearTimeout(copiedCodeBlockResetTimer)
    copiedCodeBlockResetTimer = null
  }
  copiedCodeBlockButton = null
  conversationResizeObserver?.disconnect()
  conversationResizeObserver = null
  observedConversationElements.clear()
  window.removeEventListener('keydown', onConversationKeydown)
  window.removeEventListener('pointerup', onConversationPointerUp)
  window.removeEventListener('pointercancel', onConversationPointerUp)
})
</script>

<style scoped>
@reference "tailwindcss";

.conversation-root {
  @apply relative h-full min-h-0 min-w-0 p-0 flex flex-col overflow-y-hidden overflow-x-hidden bg-transparent border-none rounded-none;
}

.conversation-loading {
  @apply m-0 px-6 text-sm text-slate-500;
}

.conversation-empty {
  @apply m-0 px-6 text-sm text-slate-500;
}

.conversation-list {
  @apply h-full min-h-0 list-none m-0 px-2 sm:px-6 py-0 overflow-y-auto overflow-x-visible flex flex-col gap-4;
  padding-top: 2px;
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

.conversation-item.has-unanswered-changes { @apply flex-col; }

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
  @apply absolute left-1/2 bottom-4 z-20 inline-flex h-[32.4px] w-[32.4px] -translate-x-1/2 items-center justify-center rounded-full border border-slate-300 bg-white/96 text-slate-700 shadow-sm shadow-slate-900/10 transition hover:-translate-x-1/2 hover:-translate-y-px hover:bg-white hover:text-slate-900;
}

.jump-to-latest-icon {
  @apply h-[14.4px] w-[14.4px];
  transform: rotate(180deg);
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

.message-body {
  @apply flex flex-col min-w-0 max-w-full;
  width: fit-content;
}

.message-body[data-role='assistant'],
.message-body[data-role='system'] {
  width: 100%;
}

.message-body[data-role='user'] {
  @apply ml-auto items-end;
  align-self: flex-end;
}

.message-toolbar {
  @apply relative mt-1.5 self-start inline-flex items-center gap-0.5 opacity-0 transition-opacity duration-150;
}

.message-toolbar[data-role='user'] {
  @apply self-end;
}

.message-toolbar--goal,
.message-toolbar:has(.message-actions-trigger[aria-expanded='true']),
.message-stack:hover .message-toolbar,
.message-toolbar:focus-within {
  @apply opacity-100;
}

.message-toolbar--goal[data-role='assistant'] {
  @apply mt-2.5;
}

@media (hover: hover) {
  .message-stack:not(:hover) .message-toolbar--goal[data-role='user']:not(:focus-within):not(:has([aria-expanded='true'])) > button {
    opacity: 0;
  }
}

@media (hover: none) {
  .message-toolbar {
    @apply opacity-100;
  }
}

.message-copy-button,
.message-fork-button {
  @apply inline-flex h-6 w-6 items-center justify-center rounded-md border border-transparent p-0 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300;
}

.message-copy-button[data-copied='true'] {
  background-color: var(--codex-success-bg);
  color: var(--codex-success-fg);
}

.message-copy-button[data-copied='true']:hover {
  background-color: var(--codex-success-bg);
  color: var(--codex-success-fg);
}

.message-edit-button {
  @apply inline-flex h-6 w-6 items-center justify-center rounded-md border border-transparent p-0 text-zinc-500 transition hover:bg-zinc-100 hover:text-zinc-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-300;
}

.message-copy-icon {
  @apply h-4 w-4;
}

.message-goal-source {
  @apply mx-1 inline-flex items-center gap-2 text-xs leading-5;
  color: var(--codex-muted-text);
}

.message-goal-icon,
.message-goal-achieved-icon {
  @apply size-4 shrink-0;
}

.message-goal-achieved {
  @apply ms-1.5 inline-flex h-full items-center gap-1.5 text-xs leading-5;
  color: var(--codex-muted-text);
}

.message-goal-divider {
  @apply h-3 shrink-0 border-s;
  border-color: var(--codex-border);
}

.message-image-list {
  @apply m-0 mb-2 flex max-w-full list-none flex-wrap items-end gap-2 p-0;
}

.message-image-list[data-role='user'] {
  @apply ml-auto justify-end;
}

.message-image-list[data-role='user'] .message-image-item {
  @apply flex-none;
}

.message-generated-image-list {
  @apply my-2 gap-3;
}

.message-image-item {
  @apply m-0 min-w-0 max-w-full;
}

.message-file-attachments {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.message-skill-attachments {
  @apply mb-2 flex flex-wrap justify-end gap-1.5;
}

.message-file-chip {
  @apply inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-xs text-zinc-700;
}

.message-skill-chip {
  @apply inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs no-underline transition;
  border-color: var(--codex-skill-border);
  background-color: var(--codex-skill-bg);
  color: var(--codex-skill-fg);
}

.message-skill-chip:hover {
  border-color: var(--codex-skill);
  background-color: color-mix(in srgb, var(--codex-skill-bg) 78%, var(--codex-skill) 22%);
  color: var(--codex-skill-fg);
}

.message-skill-chip-prefix {
  @apply shrink-0 font-medium;
  color: var(--codex-skill-fg);
}

.message-skill-chip-name {
  @apply min-w-0 max-w-48 truncate font-mono;
}

.message-file-chip-icon {
  @apply text-[10px] leading-none;
}

.message-file-chip-name {
  @apply truncate max-w-48 font-mono;
}

.message-card {
  @apply max-w-[min(48rem,100%)] px-0 py-0 bg-transparent border-none rounded-none;
}

.message-text {
  @apply m-0 whitespace-pre-wrap break-words;
  color: var(--codex-text);
  font-size: var(--codex-chat-font-size);
  line-height: var(--codex-chat-line-height);
  overflow-wrap: anywhere;
}

/* 用户气泡常含长路径/URL，这类连续串不含换行点，
   仅靠 overflow-wrap 会被整体挪到下一行、导致上一行右侧留大片空白，
   故对纯文本用户消息允许在行尾任意字符处断行以填满行宽 */
.message-text-plain {
  word-break: break-all;
}

.message-file-link {
  @apply text-sm leading-relaxed no-underline hover:underline underline-offset-2;
  color: var(--codex-link);
}

.message-file-link:hover {
  color: var(--codex-link-hover);
}

.file-link-context-menu {
  @apply z-[70] overflow-y-auto overscroll-contain rounded-2xl border p-1.5 shadow-lg;
  width: min(9rem, calc(100vw - 16px));
  max-height: calc(100dvh - 16px);
  background: var(--codex-popover-surface);
  border-color: var(--codex-border);
  color: var(--codex-text);
}

.file-link-context-menu-item {
  @apply block w-full rounded-[10px] border-0 bg-transparent px-2.5 py-1.5 text-start text-[13px] leading-[18px] outline-none;
  color: inherit;
  overflow-wrap: anywhere;
}

.file-link-context-menu-item:is(:hover, :focus-visible) { background: var(--codex-control-hover); }

@media (pointer: coarse) {
  .file-link-context-menu-item { @apply min-h-10 text-sm; }
}

.message-stack[data-role='user'] {
  @apply items-end;
}

.message-stack[data-role='assistant'],
.message-stack[data-role='system'] {
  @apply items-start;
}

.message-card[data-role='user'] {
  @apply rounded-2xl px-4 py-3 max-w-[min(560px,100%)];
  background-color: var(--codex-message-bubble-bg);
  width: fit-content;
  margin-left: auto;
  align-self: flex-end;
}

.message-card[data-role='assistant'],
.message-card[data-role='system'] {
  @apply px-0 py-0 bg-transparent border-none rounded-none;
}

.message-unhandled-item {
  @apply max-w-[min(48rem,100%)] rounded-lg border px-3 py-2 text-xs;
  border-color: var(--codex-file-summary-border);
  background-color: var(--codex-file-summary-bg);
  color: var(--codex-muted-text);
}

.message-unhandled-item summary {
  @apply cursor-pointer font-medium;
  color: var(--codex-text);
}

.message-unhandled-item pre {
  @apply mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words;
  font-family: var(--codex-code-font-family);
}

:global(.dark) .message-file-chip {
  @apply border-zinc-700 bg-zinc-900 text-zinc-200;
}

:global(.dark) .message-skill-chip {
  border-color: var(--codex-skill-border);
  background-color: var(--codex-skill-bg);
  color: var(--codex-skill-fg);
}

:global(.dark) .message-skill-chip-prefix {
  color: var(--codex-skill-fg);
}

.conversation-item[data-message-type='worked'] .message-stack:not([data-role='user']),
.conversation-item[data-message-type='worked'] .message-body:not([data-role='user']),
.conversation-item[data-message-type='worked'] .message-card:not([data-role='user']) {
  @apply w-full max-w-full;
}

.conversation-item[data-message-type='fileChange'] .message-stack,
.conversation-item[data-message-type='fileChange'] .message-body,
.conversation-item[data-message-type='fileChange'] .message-card {
  @apply w-full max-w-full;
}

.viewed-images {
  @apply flex min-w-0 items-start gap-1 overflow-x-auto;
}

.viewed-image { @apply shrink-0; }

.activity-edits {
  @apply flex w-full min-w-0 flex-col gap-1.5;
}

.activity-file-row { @apply flex min-w-0 items-center; }

.activity-file {
  @apply inline-flex min-w-0 max-w-full items-center gap-2 border-0 bg-transparent p-0;
  color: var(--codex-activity-text);
  font-size: var(--codex-chat-font-size);
  line-height: calc(var(--codex-chat-font-size) + 8px);
}

.activity-file svg { @apply size-4 shrink-0; }
.activity-file span { @apply truncate; }
button.activity-file { @apply cursor-pointer; }
button.activity-file:is(:hover, :focus-visible) { color: var(--codex-text); }
.activity-edits:is([data-status='failed'], [data-status='declined']) .activity-file { color: var(--codex-muted-text); }

.icon-svg {
  @apply w-5 h-5;
}

.message-copy-icon.icon-svg {
  @apply h-4 w-4;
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
