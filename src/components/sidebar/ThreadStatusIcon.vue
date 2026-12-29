<template>
  <span
    v-if="state"
    class="thread-status-indicator"
    :data-state="state"
    :data-unread="thread.unread || undefined"
    :data-tooltip="label"
    role="img"
    :aria-label="label"
  >
    <IconCodexAlert v-if="state === 'error'" />
    <IconCodexCheckCircle v-else-if="state === 'ready'" />
    <IconCodexStop v-else-if="state === 'interrupted'" />
    <IconCodexShieldExclamation v-else-if="state === 'awaiting-approval'" />
    <IconCodexQuestionMarkCircle v-else-if="state === 'awaiting-response'" />
    <template v-else-if="state === 'working'">
      <svg aria-hidden="true" class="thread-spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="7" opacity=".3" />
        <path d="M12 5a7 7 0 1 1-7 7" stroke-linecap="round" />
      </svg>
      <IconCodexChat class="thread-spinner-static" />
    </template>
  </span>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiThread } from '../../types/codex'
import {
  IconCodexAlert,
  IconCodexChat,
  IconCodexCheckCircle,
  IconCodexQuestionMarkCircle,
  IconCodexShieldExclamation,
  IconCodexStop,
} from '../icons/codex'

const props = defineProps<{ thread: UiThread }>()
const { t } = useUiLanguage()
const labels = {
  'awaiting-response': 'Awaiting response',
  'awaiting-approval': 'Awaiting approval',
  error: 'Error',
  working: 'Working',
  ready: 'Ready',
  interrupted: 'Stopped',
  unread: 'Unread',
}
const state = computed(() => {
  const { pendingRequestState, runtimeStatus, inProgress, unread } = props.thread
  if (pendingRequestState === 'response' || runtimeStatus === 'awaiting-response') return 'awaiting-response'
  if (pendingRequestState === 'approval' || runtimeStatus === 'awaiting-approval') return 'awaiting-approval'
  // The list can still report the previous turn's systemError after a new turn starts.
  if (runtimeStatus === 'working' || (!runtimeStatus && inProgress)) return 'working'
  if (props.thread.systemError || runtimeStatus === 'error') return 'error'
  if (runtimeStatus === 'interrupted') return 'interrupted'
  // The app-server uses both `ready` and `idle` for a settled thread. `idle`
  // is the normal value for a loaded conversation after its turn completes;
  // keep the same completed checkmark for both states instead of dropping the
  // marker and making a finished conversation look like it has no status.
  if (runtimeStatus === 'ready' || runtimeStatus === 'idle') return 'ready'
  return unread ? 'unread' : null
})
const label = computed(() => {
  if (!state.value) return ''
  const text = t(labels[state.value])
  return props.thread.unread && state.value !== 'unread' ? text + ' · ' + t('Unread') : text
})
</script>

<style scoped>
@reference "tailwindcss";

.thread-status-indicator {
  @apply flex size-4 shrink-0 items-center justify-center text-base;
  color: var(--codex-muted-text);
}

.thread-status-indicator[data-state='unread'] {
  @apply size-2 rounded-full;
  background-color: currentColor;
}

.thread-status-indicator[data-state='unread'],
.thread-status-indicator[data-state='ready'][data-unread],
.thread-status-indicator[data-state='awaiting-response'] {
  color: light-dark(#0567d6, #64b5ff);
}

.thread-status-indicator[data-state='error'] {
  color: light-dark(#c62c33, #ff8585);
}

.thread-status-indicator[data-state='interrupted'] {
  color: color-mix(in srgb, var(--codex-muted-text) 82%, transparent);
}

.thread-status-indicator[data-state='awaiting-approval'] {
  color: light-dark(#ab5705, #f7b955);
}

.thread-spinner {
  @apply size-4 animate-spin;
  color: color-mix(in srgb, var(--codex-text) 70%, transparent);
}

.thread-spinner-static { display: none; }

@media (prefers-reduced-motion: reduce) {
  .thread-spinner { display: none; }
  .thread-spinner-static { display: block; }
}
</style>
