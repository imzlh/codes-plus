<template>
  <div class="command-execution" :data-status="execution?.status">
    <div class="command-execution-heading">
      <button
        class="command-execution-row"
        type="button"
        :data-tooltip="label"
        :aria-expanded="!!disclosure"
        :aria-controls="outputId"
        @click="$emit('toggle')"
      >
        <component :is="icon" class="command-execution-icon" />
        <ActivityLabelTransition
          v-if="live"
          :message="label"
          class="command-execution-label"
          :text-animations-enabled="textAnimationsEnabled"
        />
        <span v-else class="command-execution-label">{{ label }}</span>
        <span v-if="failure" class="command-execution-status">{{ failure }}</span>
        <span v-if="duration" class="command-execution-duration">{{ duration }}</span>
        <IconCodexChevronRight class="command-execution-chevron" />
      </button>
      <slot name="progress" />
    </div>
    <ThreadDisclosure :id="outputId" :expanded="!!disclosure" class="command-execution-output-wrap">
      <div class="command-execution-output-inner">
        <pre class="command-text" dir="ltr">{{ command }}</pre>
        <ThreadToolOutput :message="message" :thread-id="threadId" :output="execution?.aggregatedOutput" :disclosure="disclosure" />
        <pre v-if="interactionText" class="command-execution-output" dir="ltr">{{ interactionText }}</pre>
      </div>
    </ThreadDisclosure>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import type { UiMessage } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexChevronRight, IconCodexFolder, IconCodexNotebook, IconCodexSearch, IconCodexTerminal } from '../icons/codex'
import { formatTurnDuration, readTimestampMs } from '../../utils/turnDuration'
import { formatLiveOverlayDuration } from '../../utils/liveOverlay'
import ThreadToolOutput from './ThreadToolOutput.vue'
import ActivityLabelTransition from './ActivityLabelTransition.vue'
import ThreadDisclosure from './ThreadDisclosure.vue'
import type { ItemDisclosure } from './threadDisclosureState'
import { activitySummary, displayCommand } from './activitySummary'

const props = defineProps<{
  message: UiMessage
  disclosure?: ItemDisclosure
  threadId: string
  live: boolean
  textAnimationsEnabled: boolean
}>()
defineEmits<{ toggle: [] }>()
const { t, uiLanguage } = useUiLanguage()
const outputId = useId()
const execution = computed(() => props.message.commandExecution)
const nowMs = ref(Date.now())
let elapsedTimer: ReturnType<typeof setInterval> | undefined
const command = computed(() => displayCommand(execution.value?.command || props.message.text))
const action = computed(() => execution.value?.actions?.length === 1 ? execution.value.actions[0] : null)
const summary = computed(() => activitySummary(
  [props.message],
  execution.value?.status === 'inProgress',
  uiLanguage.value,
  t,
))
const icon = computed(() => {
  if (action.value?.type === 'listFiles') return IconCodexFolder
  if (summary.value.icon === 'list') return IconCodexFolder
  if (summary.value.icon === 'read') return IconCodexNotebook
  if (summary.value.icon === 'search') return IconCodexSearch
  return IconCodexTerminal
})
const label = computed(() => {
  const item = action.value
  const running = execution.value?.status === 'inProgress'
  if (item?.type === 'read' && item.name) return t(running ? 'Reading {name}' : 'Read {name}', { name: compactLabel(item.name) })
  if (item?.type === 'search' && item.query) return t(running ? 'Searching for {query}' : 'Searched for {query}', { query: compactLabel(item.query) })
  if (item?.type === 'listFiles' && item.path) return t(running ? 'Listing {path}' : 'Listed {path}', { path: compactLabel(item.path) })
  if (summary.value.icon !== 'command' || !command.value) return summary.value.label
  return t(running ? 'Running {command}' : 'Ran {command}', { command: compactLabel(command.value) })
})
const failure = computed(() => {
  const ce = execution.value
  if (!ce) return ''
  if (ce.status === 'declined') return t('Declined')
  if (ce.status === 'interrupted') return t('Stopped')
  if (ce.exitCode != null && ce.exitCode !== 0) return t('Exit {code}', { code: ce.exitCode })
  return ce.status === 'failed' ? t('Failed') : ''
})
const startedAtMs = computed(() => {
  const timing = execution.value as (typeof execution.value & { startedAtMs?: unknown; startedAt?: unknown })
  const explicitMs = timing?.startedAtMs
  if (typeof explicitMs === 'number' && Number.isFinite(explicitMs)) return explicitMs
  if (typeof explicitMs === 'string' && explicitMs.trim()) {
    const numericMs = Number(explicitMs)
    if (Number.isFinite(numericMs)) return numericMs
  }
  return readTimestampMs(timing?.startedAt)
})
const running = computed(() => execution.value?.status === 'inProgress')
const runningDuration = computed(() => {
  if (!running.value || startedAtMs.value === null) return ''
  return t('Running for {time}', { time: formatLiveOverlayDuration(Math.max(0, nowMs.value - startedAtMs.value)) })
})
const duration = computed(() => {
  const ce = execution.value
  if (runningDuration.value || !ce || ce.status === 'inProgress' || ce.durationMs == null) return runningDuration.value
  return ce.durationMs < 1000 ? '<1s' : formatTurnDuration(ce.durationMs)
})

function syncElapsedTimer(): void {
  if (elapsedTimer !== undefined) {
    clearInterval(elapsedTimer)
    elapsedTimer = undefined
  }
  if (!running.value || startedAtMs.value === null) return
  nowMs.value = Date.now()
  elapsedTimer = setInterval(() => {
    nowMs.value = Date.now()
  }, 1000)
}

watch([running, startedAtMs], syncElapsedTimer)
onMounted(syncElapsedTimer)
onBeforeUnmount(() => {
  if (elapsedTimer !== undefined) clearInterval(elapsedTimer)
})

const interactionText = computed(() => (execution.value?.terminalInteractions ?? [])
  .map((interaction) => 'stdin: ' + interaction.stdin).join('\n'))

function compactLabel(value: string): string {
  const line = value.slice(0, 160).split(/\r?\n/u, 1)[0] ?? ''
  return line.length < value.length ? line.replace(/[\uD800-\uDBFF]$/u, '') + '…' : line
}
</script>

<style scoped>
@reference "tailwindcss";

.command-execution { @apply flex w-full min-w-0 flex-col; }
.command-execution-heading { @apply flex min-w-0 items-center; }
.command-execution-row {
  @apply inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1 self-start border-0 bg-transparent p-0 text-left;
  font-size: var(--codex-chat-font-size);
  line-height: calc(var(--codex-chat-font-size) + 8px);
  color: var(--codex-activity-text);
}
.command-execution-row:hover, .command-execution-row:focus-visible { color: var(--codex-text); }
.command-execution-icon { @apply me-1 size-4 shrink-0; }
.command-execution-label { @apply min-w-0 truncate; }
.command-execution-status { @apply ms-1 shrink-0 text-xs; color: var(--codex-muted-text); }
.command-execution-duration {
  @apply ms-1 shrink-0 text-xs tabular-nums;
  color: var(--codex-muted-text);
}
.command-execution-duration::before { content: '· '; }
.command-execution-chevron { @apply size-3 shrink-0 opacity-0 transition duration-150; }
.command-execution-row:is(:hover, :focus-visible, [aria-expanded='true']) .command-execution-chevron { opacity: 1; }
.command-execution-row[aria-expanded='true'] .command-execution-chevron { transform: rotate(90deg); }
.command-execution-output-inner {
  @apply mt-2 mb-1 min-w-0 overflow-hidden rounded-xl px-4 py-3;
  color: var(--codex-text);
  background-color: var(--codex-execution-output-bg);
  box-shadow: inset 0 0 0 1px var(--codex-border);
}
.command-text, .command-execution-output {
  @apply m-0 max-h-60 overflow-y-auto whitespace-pre-wrap p-0;
  overflow-wrap: anywhere;
  font-family: var(--codex-code-font-family);
  font-size: var(--codex-code-font-size);
  line-height: 1.5;
}
.command-text { @apply mb-2; color: var(--codex-muted-text); }
@media (hover: none) { .command-execution-chevron { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .command-execution-chevron { transition: none; }
}
</style>
