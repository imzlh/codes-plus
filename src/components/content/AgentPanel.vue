<template>
  <FloatingDetailDialog
    class="agent-panel"
    style="--detail-width: clamp(480px, 40vw, 620px)"
    :aria-label="t('Subagents')"
    @close="emit('close')"
  >
    <header class="agent-panel-heading">
      <template v-if="transcript.id">
        <button type="button" class="agent-panel-back" :aria-label="t('Back to subagents')" @click="emit('select', '')">
          <IconCodexArrowLeft />
        </button>
        <ThreadToolCallAvatar :seed="transcript.id" />
        <strong>{{ agentName(transcript.id, transcript.context?.agentNickname || selected?.displayName) }}</strong>
        <span v-if="modelLabel" class="agent-model" :data-tooltip="modelLabel">{{ modelLabel }}</span>
      </template>
      <strong v-else class="ps-2">{{ t('Subagents') }}</strong>
      <button ref="closeButton" type="button" class="agent-panel-close" autofocus :aria-label="t('Close subagents')" @click="emit('close')">
        <IconCodexX />
      </button>
    </header>
    <template v-if="transcript.id">
      <div v-if="transcript.failed" role="alert" class="agent-notice">
        {{ t('Could not load this subagent.') }}
        <button type="button" @click="emit('retry')">{{ t('Retry') }}</button>
      </div>
      <ThreadConversation
        v-if="transcript.messages.length || transcript.liveOverlay"
        :key="transcript.id"
        class="agent-transcript"
        :messages="transcript.messages"
        :active-thread-id="transcript.id"
        :parent-thread-id="transcript.parentThreadId"
        :cwd="transcript.context?.cwd || cwd"
        :live-overlay="transcript.liveOverlay"
        :pending-requests="pendingRequests"
        :is-loading="false"
        :read-only="true"
        :has-more-persisted-above="transcript.hasMore"
        :is-loading-persisted-above="transcript.loadingMore"
        :load-earlier-messages="loadEarlierMessages"
        :text-animations-enabled="textAnimationsEnabled"
        @select-thread="emit('select', $event)"
      />
      <ThreadPendingRequestPanel
        v-if="pendingRequests.length"
        class="agent-pending-request"
        :request="pendingRequests.at(-1) ?? null"
        :request-count="pendingRequests.length"
        @respond-server-request="emit('respondServerRequest', $event)"
      />
      <p
        v-if="!transcript.failed && !transcript.messages.length && !transcript.liveOverlay && !pendingRequests.length"
        class="agent-notice"
        role="status"
      >
        {{ transcript.loaded ? t('No subagent activity yet.') : t('Loading messages...') }}
      </p>
    </template>
    <div v-else class="agent-list">
      <template v-for="section in panel.sections" :key="section.label">
        <h3>{{ t(section.label) }} · {{ section.agents.length }}</h3>
        <button v-for="agent in section.agents" :key="agent.threadId" type="button" class="agent-list-row" @click="emit('select', agent.threadId)">
          <ThreadToolCallAvatar :seed="agent.threadId" />
          <span class="agent-list-copy">
            <strong>{{ agentName(agent.threadId, agent.displayName) }}</strong>
            <span v-if="agent.preview">{{ agent.preview }}</span>
          </span>
          <span
            class="agent-status"
            role="img"
            :data-status="agent.status"
            :aria-label="t(statuses[agent.status].label)"
            :data-tooltip="t(statuses[agent.status].label)"
          >
            <component :is="statuses[agent.status].icon" />
          </span>
          <IconCodexChevronRight />
        </button>
      </template>
      <p v-if="!panel.agents.size" class="agent-notice">{{ t('No subagent activity yet.') }}</p>
    </div>
  </FloatingDetailDialog>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { useDesktopState } from '../../composables/useDesktopState'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiMessage, UiServerRequest, UiServerRequestReply } from '../../types/codex'
import {
  IconCodexArrowLeft, IconCodexChat, IconCodexCheckCircle, IconCodexChevronRight, IconCodexClock,
  IconCodexPause, IconCodexQuestionMarkCircle, IconCodexRegenerate, IconCodexStop, IconCodexX, IconCodexXCircle,
} from '../icons/codex'
import FloatingDetailDialog from './FloatingDetailDialog.vue'
import { reasoningEffortLabel } from './modelMenuOptions'
import { subagentPanelRows } from './subagentStatus'
import ThreadConversation from './ThreadConversation.vue'
import ThreadPendingRequestPanel from './ThreadPendingRequestPanel.vue'
import ThreadToolCallAvatar from './ThreadToolCallAvatar.vue'

const props = defineProps<{
  parentId: string
  parentMessages: UiMessage[]
  cwd: string
  transcript: ReturnType<typeof useDesktopState>['agentTranscript']['value']
  pendingRequests: UiServerRequest[]
  loadEarlierMessages: (threadId: string) => Promise<void>
  textAnimationsEnabled: boolean
}>()
const emit = defineEmits<{
  select: [id: string]
  close: []
  retry: []
  respondServerRequest: [payload: UiServerRequestReply]
}>()
const { t } = useUiLanguage()
const closeButton = ref<HTMLButtonElement | null>(null)
watch([() => props.transcript.id, () => props.transcript.failed], () => {
  if (document.activeElement === document.body) closeButton.value?.focus({ preventScroll: true })
}, { flush: 'post' })

function agentName(id: string, name?: string): string {
  if (name && !name.startsWith('Agent ')) return name
  return t('Agent {id}', { id: id.length > 16 ? id.slice(0, 8) + '…' + id.slice(-5) : id })
}

const statuses = {
  working: { label: 'Working', icon: IconCodexRegenerate },
  waiting: { label: 'Waiting', icon: IconCodexClock },
  updated: { label: 'updated', icon: IconCodexChat },
  done: { label: 'Completed', icon: IconCodexCheckCircle },
  failed: { label: 'Failed', icon: IconCodexXCircle },
  interrupted: { label: 'Interrupted', icon: IconCodexPause },
  stopped: { label: 'Stopped', icon: IconCodexStop },
  unavailable: { label: 'Unavailable', icon: IconCodexQuestionMarkCircle },
}
const panel = computed(() => subagentPanelRows(props.parentMessages, props.parentId))
const selected = computed(() => panel.value.agents.get(props.transcript.id))
const modelLabel = computed(() => {
  const model = props.transcript.context?.model || selected.value?.model
  const effort = props.transcript.context?.effort || selected.value?.effort
  if (!model) return ''
  return model.replace(/^gpt-/i, 'GPT-') + (effort ? ' · ' + reasoningEffortLabel(effort) : '')
})
</script>

<style scoped>
@reference "tailwindcss";

.agent-panel-heading {
  @apply flex shrink-0 items-center gap-2 border-b p-2;
  border-color: var(--codex-border);
}
.agent-panel-heading strong, .agent-list-copy strong { @apply flex-1 truncate font-medium; }
.agent-panel-back, .agent-panel-close { @apply inline-flex size-8 shrink-0 items-center justify-center rounded-lg; }
.agent-panel-heading svg, .agent-list-row svg { @apply size-4; }
.agent-panel-heading button, .agent-notice button, .agent-list-row { @apply cursor-pointer; }
.agent-panel-heading button:hover, .agent-list-row:hover { background: var(--codex-control-hover); }
.agent-model { @apply max-w-[40%] truncate text-xs; }
.agent-notice, .agent-model, .agent-list-copy span, .agent-list h3,
.agent-panel-heading button, .agent-list-row > svg, .agent-status { color: var(--codex-muted-text); }
.agent-status { @apply inline-flex size-4 shrink-0; }
.agent-status[data-status='working'] { @apply motion-safe:animate-spin; }
.agent-status[data-status='failed'] { color: light-dark(#c62c33, #ff8585); }
.agent-status[data-status='interrupted'] { color: light-dark(#ab5705, #f7b955); }
.agent-notice { @apply m-0 px-4 py-4 text-sm; }
.agent-notice button { @apply ms-1 underline; color: var(--codex-text); }
.agent-list { @apply overflow-y-auto overscroll-contain px-2 pb-3; }
.agent-list h3 { @apply mb-1 mt-3 px-2 text-xs font-medium; }
.agent-list-row { @apply flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-start; }
.agent-list-row :deep(.agent-avatar), .agent-panel-heading :deep(.agent-avatar) { @apply size-5 basis-5; }
.agent-list-copy { @apply flex min-w-0 flex-1 flex-col gap-0.5; }
.agent-list-copy span { @apply truncate text-xs; }
.agent-transcript { @apply min-h-0 flex-1; }
.agent-transcript :deep(.conversation-list) { @apply overscroll-contain px-4 py-5; }
.agent-pending-request { @apply shrink-0; }
</style>
