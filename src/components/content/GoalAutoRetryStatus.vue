<template>
  <ThreadErrorRow
    data-goal-auto-retry-status
    :data-state="state.status"
    :error="error"
    :text-animations-enabled="textAnimationsEnabled"
    live
  >
    <template #action>
      <button type="button" class="goal-retry-cancel" data-error-action="cancel-retry" @click="emit('cancel')">
        {{ t('Cancel retry') }}
      </button>
    </template>
  </ThreadErrorRow>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { missingHttpStatus } from '../../api/threadErrors'
import type { UiTurnError } from '../../types/codex'
import ThreadErrorRow from './ThreadErrorRow.vue'
import { formatPersistentDuration } from './persistentTurnStatus'

export type GoalAutoRetryView = {
  status: 'idle' | 'scheduled' | 'running'
  attempt: number
  maxAttempts: number
  failedTurnId: string
  retryAtMs: number | null
  failure?: UiTurnError
}

const props = defineProps<{ state: GoalAutoRetryView; textAnimationsEnabled?: boolean }>()
const emit = defineEmits<{ cancel: [] }>()
const { t, uiLanguage } = useUiLanguage()
const now = ref(Date.now())
onMounted(() => {
  watch(() => props.state.retryAtMs, (dueAt, _previous, onCleanup) => {
    if (!dueAt) return
    now.value = Date.now()
    const timer = window.setInterval(() => { now.value = Date.now() }, 1000)
    onCleanup(() => window.clearInterval(timer))
  }, { immediate: true })
})

const error = computed<UiTurnError>(() => {
  const { attempt, maxAttempts, retryAtMs, failure } = props.state
  const remaining = retryAtMs ? Math.ceil((retryAtMs - now.value) / 1000) : 0
  const title = remaining > 0
    ? t('Retrying goal in {time}', { time: formatPersistentDuration(remaining * 1000, uiLanguage.value) })
    : t('Retrying goal')
  return {
    message: title + ' · ' + attempt + '/' + maxAttempts,
    willRetry: true,
    previousAttempts: failure?.previousAttempts,
    additionalDetails: failure
      ? [failure.message, missingHttpStatus(failure), failure.additionalDetails].filter(Boolean).join('\n')
      : undefined,
  }
})
</script>

<style scoped>
@reference "tailwindcss";

.goal-retry-cancel {
  @apply shrink-0 cursor-pointer rounded-md border-0 bg-transparent px-1.5 text-[13px] transition-colors;
  color: var(--codex-muted-text);
}

.goal-retry-cancel:is(:hover, :focus-visible) {
  color: var(--codex-text);
  background: var(--codex-control-hover);
}
</style>
