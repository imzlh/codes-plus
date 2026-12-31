<template>
  <div class="message-row" :data-role="entryRole" :data-message-type="entryType">
    <ThreadWorkedTurn
      v-slot="{ group }"
      :message="entry.worked"
      :groups="entry.groups"
      :expanded="workedExpanded"
      :animate="animateWorked"
      @toggle-worked="context.disclosures.value.toggleWorkedEntry(entry)"
    >
      <ThreadStoppedTurnStatus v-if="entry.stopped" :message="entry.stopped" />
      <ThreadActivityGroup
        v-else
        :key="group.id"
        :group="group"
        :expanded="groupView(group).expanded"
        :plain="groupView(group).plain"
        :live="groupView(group).live"
        :text-animations-enabled="textAnimationsEnabled"
        @toggle="context.disclosures.value.toggleActivityGroup(entry, group)"
      >
        <div v-if="group.kind === 'image'" class="viewed-images">
          <ThreadImageThumbnail
            v-for="(src, index) in viewedImages(group.messages)"
            :key="index"
            :src="src"
            :alt="t('Viewed image')"
            variant="viewed"
            @open="context.openImageModal(viewedImages(group.messages), index)"
          />
        </div>
        <template v-else>
          <template v-for="message in group.messages" :key="context.messageStateKey(message)">
            <ThreadCommandExecution
              v-if="message.commandExecution"
              :data-transcript-key="context.messageStateKey(message)"
              :message="message"
              :thread-id="activeThreadId"
              :live="group.messages.length === 1 && groupView(group).live && isActivityInProgress(message)"
              :text-animations-enabled="textAnimationsEnabled"
              :disclosure="messageView(message).disclosure"
              @toggle="context.disclosures.value.toggleItem(entry, group, message)"
            >
            </ThreadCommandExecution>
            <div
              v-else-if="message.messageType === 'fileChange'"
              class="activity-edits"
              :data-transcript-key="context.messageStateKey(message)"
              :data-status="message.fileChangeStatus"
            >
              <div v-for="row in fileChangeActivityRows(message, t)" :key="row.key" class="activity-file-row">
                <component
                  :is="row.change ? 'button' : 'span'"
                  :type="row.change ? 'button' : undefined"
                  :aria-haspopup="row.change ? 'dialog' : undefined"
                  :onClick="row.change ? () => context.openFileChange(message, row.change) : undefined"
                  class="activity-file"
                  :data-file-change-key="row.key || undefined"
                  :data-tooltip="row.path || undefined"
                >
                  <IconCodexEdit />
                  <ThinkingShimmer
                    v-if="groupView(group).liveFile"
                    variant="activity"
                    start-with-sweep
                    :message="row.label"
                    :active="textAnimationsEnabled"
                  />
                  <span v-else>{{ row.label }}</span>
                </component>
              </div>
            </div>
            <div
              v-else
              class="message-stack"
              :data-transcript-key="context.messageStateKey(message)"
              :data-role="message.role"
            >
              <slot v-if="messageView(message).editing" name="history-editor" />
              <ThreadErrorRow
                v-else-if="message.messageType === 'turnError' && message.turnError"
                :error="message.turnError"
                :allow-retry="messageView(message).allowRetry"
                :read-only="errorActionsReadOnly"
                @select-model="context.selectModel()"
                @retry="context.retryTurn(message.turnId)"
              />
              <article v-else class="message-body" :data-role="message.role">
                <ThreadImageGeneration
                  v-if="isImageGeneration(message)"
                  :thread-id="activeThreadId"
                  :message="message"
                  :animate="textAnimationsEnabled && groupView(group).live"
                  @open-image="(url, owner) => context.openImageModal([url], 0, owner)"
                >
                </ThreadImageGeneration>
                <ThreadMessageAttachments
                  v-if="message.role === 'user' && (message.images?.length || message.fileAttachments?.length)"
                  :images="message.images ?? []"
                  :files="message.fileAttachments ?? []"
                  :cwd="cwd"
                  :owner="context.imageOwner(message)"
                  @open="context.openAttachment(message, $event)"
                />
                <ul
                  v-else-if="message.images && message.images.length > 0"
                  class="message-image-list"
                  :class="{ 'message-generated-image-list': message.generatedImage }"
                >
                  <li v-for="(image, index) in message.images" :key="index" class="message-image-item">
                    <ThreadImageThumbnail
                      :src="image"
                      :owner="context.imageOwner(message)"
                      :alt="message.generatedImage ? t('Generated image') : t('User attachment')"
                      :variant="message.generatedImage ? 'generated' : undefined"
                      @open="context.openImageModal(message.images!, index, context.imageOwner(message))"
                    />
                  </li>
                </ul>

                <div v-if="message.skills && message.skills.length > 0" class="message-skill-attachments">
                  <a
                    v-for="skill in message.skills"
                    :key="`${context.messageStateKey(message)}:${skill.path}`"
                    class="message-skill-chip"
                    :href="context.toBrowseUrl(skill.path)"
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
                    :expanded="messageView(message).itemExpanded"
                    :disclosure="messageView(message).disclosure"
                    :expanded-details="messageView(message).details"
                    :live="group.messages.length === 1 && groupView(group).live && isActivityInProgress(message)"
                    :text-animations-enabled="textAnimationsEnabled"
                    @toggle="context.disclosures.value.toggleItem(entry, group, message)"
                    @toggle-detail="context.disclosures.value.toggleItemDetail(message, $event)"
                    @select-thread="context.selectThread($event)"
                  />
                  <ThreadPlanCard
                    v-else-if="showPlanCardInThread(message)"
                    :read-only="readOnly"
                    :implement-disabled="implementDisabled"
                    :message="message"
                    :collapsed="messageView(message).planCollapsed"
                    :copied="messageView(message).copied"
                    :text-animations-enabled="textAnimationsEnabled"
                    :render-markdown-as-html="context.renderMarkdownBlocksAsHtml"
                    @download="context.downloadPlan(message)"
                    @copy="context.copyResponse(message)"
                    @toggle-collapse="context.togglePlanCollapsed(message)"
                    @implement="context.implementPlan(message)"
                  />
                  <p v-else-if="message.role === 'user' && !message.automation" class="message-text message-text-plain">{{ message.text }}</p>
                  <ThreadMessageMarkdown
                    v-else-if="message.role !== 'user' && !message.automation"
                    :message-id="context.messageStateKey(message)"
                    :blocks="context.getMessageBlocks(message)"
                    :cwd="cwd"
                    :highlight-version="highlightCacheVersion"
                    :math-render-version="mathRenderVersion"
                    :get-inline-segments="context.getInlineSegments"
                    :to-browse-url="context.toBrowseUrl"
                    :render-list-item-content-as-html="context.renderListItemContentAsHtml"
                    :render-highlighted-code-as-html="context.renderCachedHighlightedCodeAsHtml"
                    @open-image="context.openImageModal"
                  />
                </article>

                <div
                  v-if="messageView(message).toolbar"
                  class="message-toolbar"
                  :class="{ 'message-toolbar--goal': messageView(message).goalSource || messageView(message).goalAnswer }"
                  :data-role="message.role"
                >
                  <button
                    v-if="messageView(message).copy"
                    type="button"
                    class="message-copy-button"
                    :data-copied="messageView(message).copied"
                    :aria-label="messageView(message).copyLabel"
                    :data-tooltip="messageView(message).copyLabel"
                    data-tooltip-side="bottom"
                    @click="context.copyResponse(message)"
                  >
                    <IconCodexCopy />
                  </button>
                  <button
                    v-if="messageView(message).edit"
                    type="button"
                    class="message-edit-button"
                    :aria-label="t('Edit this message')"
                    :data-tooltip="t('Edit this message')"
                    data-tooltip-side="bottom"
                    @click="context.editMessage(message)"
                  >
                    <IconCodexEdit />
                  </button>
                  <button
                    v-else-if="messageView(message).fork"
                    type="button"
                    class="message-fork-button"
                    :aria-label="t('Fork from here')"
                    :data-tooltip="t('Fork from here')"
                    data-tooltip-side="bottom"
                    @click="context.forkResponse(message)"
                  >
                    <IconCodexWorktree />
                  </button>
                  <span v-if="messageView(message).goalSource" class="message-goal-source" data-goal-source="true">
                    <IconCodexGoal class="message-goal-icon" />
                    <span>{{ t('Sent as goal') }}</span>
                  </span>
                  <span v-if="messageView(message).goalAnswer" class="message-goal-achieved" data-goal-achieved="true">
                    <span class="message-goal-divider" aria-hidden="true" />
                    <IconCodexCheckCircle class="message-goal-achieved-icon" />
                    <span>{{ t('Goal achieved in {time}', { time: messageView(message).goalElapsedTime }) }}</span>
                  </span>
                </div>
              </article>
            </div>
          
</template>
      </template>
    </ThreadActivityGroup>
  </ThreadWorkedTurn>
</div>
</template>

<script setup lang="ts">
import { computed, proxyRefs } from 'vue'
import type { UiMessage } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { isImageGeneration } from '../../utils/turnActivity'
import { fileChangeActivityRows } from './threadFileChanges'
import { showPlanCardInThread } from './threadPlanUtils'
import { activityGroupNeedsDisclosure, isActivityInProgress, type ConversationEntry, type WorkedActivityGroup } from './threadWorkedGrouping'
import { useConversationEntryContext } from './threadConversationEntryContext'
import ThinkingShimmer from './ThinkingShimmer.vue'
import ThreadCommandExecution from './ThreadCommandExecution.vue'
import ThreadMessageAttachments from './ThreadMessageAttachments.vue'
import ThreadMessageMarkdown from './ThreadMessageMarkdown.vue'
import ThreadImageGeneration from './ThreadImageGeneration.vue'
import ThreadImageThumbnail from './ThreadImageThumbnail.vue'
import ThreadPlanCard from './ThreadPlanCard.vue'
import ThreadToolCallCard from './ThreadToolCallCard.vue'
import ThreadAutomationPrompt from './ThreadAutomationPrompt.vue'
import ThreadErrorRow from './ThreadErrorRow.vue'
import ThreadWorkedTurn from './ThreadWorkedTurn.vue'
import ThreadStoppedTurnStatus from './ThreadStoppedTurnStatus.vue'
import ThreadActivityGroup from './ThreadActivityGroup.vue'
import { IconCodexCheckCircle, IconCodexCopy, IconCodexEdit, IconCodexWorktree } from '../icons/codex'
import IconCodexGoal from '../icons/codex/IconCodexGoal.vue'

const props = defineProps<{ entry: ConversationEntry }>()
const context = useConversationEntryContext()
const { t } = useUiLanguage()
const { activeThreadId, cwd, readOnly, implementDisabled, errorActionsReadOnly,
  textAnimationsEnabled, highlightCacheVersion, mathRenderVersion } = context

const entryRole = computed<UiMessage['role']>(() => props.entry.worked || props.entry.groups[0].kind !== 'message'
  ? 'system' : props.entry.groups[0].messages[0].role)
const entryType = computed(() => {
  if (props.entry.worked) return 'worked'
  const group = props.entry.groups[0]
  return group.messages.length > 1 ? group.kind : group.messages[0].messageType ?? ''
})
const workedExpanded = computed(() => context.disclosures.value.isWorkedEntryExpanded(props.entry))
const animateWorked = computed(() => context.autoFollowOutput.value || context.disclosures.value.hasWorkedPreference(props.entry))

/** Predicate reads belong inside primitive computed selectors. The source
 * maps/live overlay can change for another turn without rerendering this body.
 * Message bodies remain the original reactive objects, including late updates. */
function createMessageView(message: UiMessage) {
  const copied = computed(() => context.copiedResponseAnchorId.value === context.messageStateKey(message))
  const goalAnswer = computed(() => context.isGoalAnswer(message))
  const disclosure = computed(() => context.disclosures.value.itemDisclosure(message))
  return proxyRefs({
    editing: computed(() => context.isEditingHistoryMessage(message)),
    goalSource: computed(() => context.isGoalSource(message)),
    goalAnswer,
    goalElapsedTime: computed(() => goalAnswer.value ? context.goalElapsedTime.value : ''),
    toolbar: computed(() => context.showMessageToolbar(message)),
    copy: computed(() => context.showCopyResponseButton(message)),
    edit: computed(() => context.showEditMessageButton(message)),
    fork: computed(() => context.showForkResponseButton(message)),
    copied,
    copyLabel: computed(() => t(copied.value
      ? message.role === 'assistant' ? 'Response copied' : 'Message copied'
      : message.role === 'assistant' ? 'Copy response' : 'Copy message')),
    planCollapsed: computed(() => context.isPlanCollapsed(message)),
    allowRetry: computed(() => !!context.retryTurnId.value && context.retryTurnId.value === message.turnId),
    disclosure,
    itemExpanded: computed(() => !!disclosure.value),
    details: computed(() => context.disclosures.value.itemDetails.get(context.messageStateKey(message))),
  })
}

const messageViews = new WeakMap<UiMessage, ReturnType<typeof createMessageView>>()
function messageView(message: UiMessage) {
  let view = messageViews.get(message)
  if (!view) {
    view = createMessageView(message)
    messageViews.set(message, view)
  }
  return view
}

function createGroupView(group: WorkedActivityGroup) {
  const plain = computed(() => !activityGroupNeedsDisclosure(group))
  const live = computed(() => {
    // Normal transcript text never owns the activity shimmer. Generation
    // progress is the exception: it lives on a standalone message row.
    const last = group.messages.at(-1)
    return (group.kind === 'activity' || !!last && isImageGeneration(last)) && context.groupIsLive(group)
  })
  return proxyRefs({
    plain, live,
    expanded: computed(() => context.disclosures.value.isActivityGroupExpanded(group)),
    liveFile: computed(() => plain.value && live.value),
  })
}
const groupViews = new WeakMap<WorkedActivityGroup, ReturnType<typeof createGroupView>>()
function groupView(group: WorkedActivityGroup) {
  let view = groupViews.get(group)
  if (!view) {
    view = createGroupView(group)
    groupViews.set(group, view)
  }
  return view
}

function viewedImages(messages: UiMessage[]): string[] {
  return messages.flatMap(message => message.images ?? []).filter(image => typeof image === 'string')
}
</script>

<style scoped>
@reference "tailwindcss";

.message-stack {
  @apply flex flex-col w-full min-w-0;
}

@media (prefers-reduced-motion: no-preference) {
  .message-card.message-rail-highlight {
    animation: message-rail-highlight 1400ms ease-out;
  }
}

@keyframes message-rail-highlight {
  0%, 35% { background-color: color-mix(in srgb, var(--codex-text) 14%, var(--codex-message-bubble-bg)); }
  100% { background-color: var(--codex-message-bubble-bg); }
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
.message-stack:hover .message-toolbar,
.message-toolbar:focus-within {
  @apply opacity-100;
}

.message-toolbar--goal[data-role='assistant'] {
  @apply mt-2.5;
}

@media (hover: hover) {
  .message-stack:not(:hover) .message-toolbar--goal[data-role='user']:not(:focus-within) > button {
    opacity: 0;
  }
}

@media (hover: none) {
  .message-toolbar {
    @apply opacity-100;
  }
}

.message-toolbar > button {
  @apply inline-flex size-6 items-center justify-center rounded-md border border-transparent bg-transparent p-0 transition-colors;
  color: var(--codex-muted-text);
}

.message-toolbar > button:hover {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.message-toolbar > button:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
}

.message-toolbar > button > svg {
  @apply size-4;
}

@media (pointer: coarse) {
  .message-toolbar > button { @apply size-8; }
}

.message-toolbar > .message-copy-button[data-copied='true'] {
  background-color: var(--codex-success-bg);
  color: var(--codex-success-fg);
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

.message-generated-image-list {
  @apply my-2 gap-3;
}

.message-image-item {
  @apply m-0 min-w-0 max-w-full;
}

.message-attachments + :is(.message-card, .message-skill-attachments) {
  @apply mt-2;
}

.message-skill-attachments {
  @apply mb-2 flex flex-wrap justify-end gap-1.5;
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
.activity-edits:is([data-status='failed'], [data-status='declined'], [data-status='interrupted']) .activity-file { color: var(--codex-muted-text); }


</style>
