<template>
  <article
    class="turn-error-row"
    :class="{ 'stream-error': live && error.willRetry, 'system-error': !live || !error.willRetry }"
    :data-will-retry="error.willRetry ? 'true' : 'false'"
    :data-error-kind="errorKind"
    :role="error.willRetry ? 'status' : 'alert'"
  >
    <div class="turn-error-content">
      <p class="turn-error-summary">{{ summaryText }}</p>
      <div v-if="error.additionalDetails" class="turn-error-details">
        <button
          type="button"
          class="turn-error-details-toggle"
          :aria-expanded="detailsExpanded"
          :aria-controls="detailsId"
          @click="detailsExpanded = !detailsExpanded"
        >
          <span>{{ t('Error details') }}</span>
          <IconCodexChevronRight class="turn-error-details-chevron" />
        </button>
        <div :id="detailsId" class="turn-error-details-content" :hidden="!detailsExpanded">
          <p>{{ error.additionalDetails }}</p>
        </div>
      </div>
      <div v-if="action && !readOnly" class="turn-error-actions">
        <button
          v-if="action === 'select-model'"
          type="button"
          class="turn-error-action"
          data-error-action="select-model"
          @click="emit('select-model')"
        >
          {{ t('Choose another model') }}
        </button>
        <button
          v-else
          type="button"
          class="turn-error-action"
          data-error-action="retry"
          @click="emit('retry')"
        >
          {{ t('Retry') }}
        </button>
      </div>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import type { UiTurnError } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexChevronRight } from '../icons/codex'
import { classifyThreadError, threadErrorAction, threadErrorSummaryKey } from './threadErrorPresentation'

const props = withDefaults(defineProps<{
  error: UiTurnError
  live?: boolean
  allowRetry?: boolean
  readOnly?: boolean
}>(), { live: false, allowRetry: false })

const emit = defineEmits<{
  'select-model': []
  retry: []
}>()

const { t } = useUiLanguage()
const detailsId = useId()
const detailsExpanded = ref(false)

const errorKind = computed(() => classifyThreadError(props.error))
const action = computed(() => threadErrorAction(props.error, props.live, props.allowRetry))
const summaryText = computed(() => {
  const summary = threadErrorSummaryKey(props.error, props.live)
  const progress = props.error.willRetry && /^Reconnecting(?:\.\.\.)?\s+(\d+\/\d+)$/u.exec(props.error.message)?.[1]
  return progress ? t(summary) + ' ' + progress : t(summary)
})
</script>

<style scoped>
@reference "tailwindcss";

.turn-error-row {
  @apply w-full max-w-[min(48rem,100%)] py-1;
  color: var(--codex-muted-text);
}

.turn-error-content {
  @apply flex min-w-0 flex-col items-start gap-1;
}

.turn-error-summary {
  @apply m-0 whitespace-pre-wrap break-words text-sm leading-5;
  overflow-wrap: anywhere;
}

.stream-error .turn-error-summary {
  color: var(--codex-description-text, var(--codex-muted-text));
}

.system-error .turn-error-summary {
  color: var(--codex-text);
}

.turn-error-details {
  @apply w-full max-w-full text-sm leading-5;
}

.turn-error-details-toggle {
  @apply inline-flex w-fit cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left text-sm leading-5;
  color: var(--codex-muted-text);
}

.turn-error-details-toggle:hover,
.turn-error-details-toggle:focus-visible {
  color: var(--codex-text);
}

.turn-error-details-toggle:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: 2px;
}

.turn-error-details-chevron {
  @apply size-3.5 shrink-0 transition-transform duration-150;
}

.turn-error-details-toggle[aria-expanded='true'] .turn-error-details-chevron {
  transform: rotate(90deg);
}

.turn-error-details-content {
  @apply mt-1 max-w-full;
}

.turn-error-details-content p {
  @apply m-0 whitespace-pre-wrap break-words;
  color: var(--codex-muted-text);
  overflow-wrap: anywhere;
}

.turn-error-actions {
  @apply flex flex-wrap gap-2;
}

.turn-error-action {
  @apply inline-flex cursor-pointer items-center rounded-md border px-3 py-1.5 text-xs transition;
  border-color: var(--codex-border-heavy, var(--codex-border));
  color: var(--codex-text);
  background: var(--codex-control-bg, transparent);
}

.turn-error-action:hover,
.turn-error-action:focus-visible {
  background: var(--codex-control-hover);
  outline: none;
}

.turn-error-action:focus-visible {
  box-shadow: 0 0 0 2px var(--codex-focus-ring);
}

@media (prefers-reduced-motion: reduce) {
  .turn-error-details-chevron { transition: none; }
}
</style>
