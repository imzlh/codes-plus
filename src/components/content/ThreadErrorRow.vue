<template>
  <article
    class="turn-error-row"
    :class="{
      'stream-error': retrying,
      'system-error': !retrying,
      'retry-attempt-error': error.willRetry && !retrying,
    }"
    :data-will-retry="error.willRetry ? 'true' : 'false'"
    :data-error-kind="errorKind"
    :role="retrying ? 'status' : 'alert'"
  >
    <div class="turn-error-content">
      <component
        :is="hasDetails ? 'button' : 'div'"
        v-if="retrying"
        class="stream-error-heading"
        :class="{ 'turn-error-details-toggle': hasDetails }"
        :type="hasDetails ? 'button' : undefined"
        :aria-expanded="hasDetails ? detailsExpanded : undefined"
        :aria-controls="hasDetails ? detailsId : undefined"
        :aria-label="retrySummaryLabel"
        :onClick="hasDetails ? toggleDetails : undefined"
      >
        <svg class="stream-error-icon" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round">
          <path d="M1.3 5.2a10.4 10.4 0 0 1 13.4 0M3.25 7.7a7.5 7.5 0 0 1 9.5 0M5.35 10.28a3.75 3.75 0 0 1 5.3 0" />
          <circle cx="8" cy="12.85" r=".925" fill="currentColor" stroke="none" />
        </svg>
        <span class="turn-error-summary">{{ t(summary.key) }}<span v-if="progress" class="stream-error-progress" aria-hidden="true">
          <RollingNumber v-if="textAnimationsEnabled" :value="progress[0]" /><template v-else>{{ progress[0] }}</template>/{{ progress[1] }}
        </span></span>
        <IconCodexChevronRight v-if="hasDetails" class="turn-error-details-chevron" />
      </component>
      <p v-if="retrying && upstreamDiagnostic" class="turn-error-upstream-message stream-error-upstream-message">{{ upstreamDiagnostic }}</p>
      <template v-if="!retrying">
        <p class="turn-error-summary" :class="{ 'turn-error-retry-attempt': error.willRetry }">
          {{ t(summary.key) }}
        </p>
        <p v-if="upstreamMessage" class="turn-error-upstream-message">{{ upstreamMessage }}</p>
        <button
          v-if="hasDetails"
          type="button"
          class="turn-error-details-toggle"
          :aria-expanded="detailsExpanded"
          :aria-controls="detailsId"
          @click="toggleDetails"
        >
          <span>{{ t('Error details') }}</span>
          <IconCodexChevronRight class="turn-error-details-chevron" />
        </button>
      </template>
      <ThreadDisclosure v-if="hasDetails" :id="detailsId" :expanded="detailsExpanded" class="turn-error-details">
        <p class="turn-error-details-content">{{ error.additionalDetails }}</p>
      </ThreadDisclosure>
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
import { watch } from 'vue'
import type { UiTurnError } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexChevronRight } from '../icons/codex'
import RollingNumber from './RollingNumber.vue'
import ThreadDisclosure from './ThreadDisclosure.vue'
import { classifyThreadError, threadErrorAction, threadErrorSummary } from './threadErrorPresentation'

const props = withDefaults(defineProps<{
  error: UiTurnError
  live?: boolean
  allowRetry?: boolean
  readOnly?: boolean
  textAnimationsEnabled?: boolean
}>(), { live: false, allowRetry: false, textAnimationsEnabled: true })

const emit = defineEmits<{
  'select-model': []
  retry: []
}>()

const { t } = useUiLanguage()
const detailsId = useId()
const hasDetails = computed(() => !!props.error.additionalDetails?.trim())
const retrying = computed(() => props.live && props.error.willRetry)
const detailsExpanded = ref(!retrying.value)
watch(retrying, value => { detailsExpanded.value = !value })

function toggleDetails() {
  detailsExpanded.value = !detailsExpanded.value
}

const errorKind = computed(() => classifyThreadError(props.error))
const action = computed(() => threadErrorAction(props.error, props.live, props.allowRetry))
const summary = computed(() => threadErrorSummary(props.error, props.live))
const progress = computed(() => summary.value.progress?.split('/'))
const upstreamMessage = computed(() => {
  const message = props.error.message.trim()
  if (!message || message === summary.value.key) return ''
  if (retrying.value && summary.value.progress
    && /^Reconnecting(?:\.\.\.)?\s+\d+\/\d+$/u.test(message)) return ''
  return message
})
const upstreamDiagnostic = computed(() => {
  if (upstreamMessage.value) return upstreamMessage.value
  // Some app-server retry notifications put provider metadata only in
  // additionalDetails. Surface a short first line beside the live retry label;
  // preserve the complete multiline diagnostic in the disclosure below.
  return props.error.additionalDetails?.split('\n').map(line => line.trim()).find(Boolean) ?? ''
})
const retrySummaryLabel = computed(() => {
  const message = t(summary.value.key)
  return progress.value ? message + ' ' + progress.value.join('/') : message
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

.stream-error {
  @apply py-0;
}

.stream-error .turn-error-content {
  @apply gap-0;
}

.stream-error-heading {
  @apply inline-flex min-w-0 max-w-full items-center gap-1;
}

.stream-error-progress {
  @apply inline-flex shrink-0 items-baseline whitespace-nowrap tabular-nums;
}

.stream-error-icon {
  @apply me-1 size-4 shrink-0;
  color: var(--codex-activity-text);
}

.stream-error .turn-error-summary,
.stream-error .turn-error-details-content {
  @apply min-w-0;
  font-size: var(--codex-chat-font-size, 14px);
  line-height: calc(var(--codex-chat-font-size, 14px) + 8px);
  color: color-mix(in srgb, var(--codex-muted-text) 80%, transparent);
}

.stream-error-heading:is(:hover, :focus-visible).turn-error-details-toggle .turn-error-summary {
  color: var(--codex-text);
}

.stream-error-heading .turn-error-details-chevron {
  @apply size-3 opacity-0;
}

.stream-error-heading:is(:hover, :focus-visible, [aria-expanded='true']) .turn-error-details-chevron {
  opacity: 1;
}

@media (hover: none) {
  .stream-error-heading .turn-error-details-chevron { opacity: 1; }
}

.system-error .turn-error-summary {
  color: var(--codex-text);
}

.retry-attempt-error .turn-error-retry-attempt {
  @apply relative ps-4;
  color: var(--codex-danger-text, #e76b6b);
}

.retry-attempt-error .turn-error-retry-attempt::before {
  content: '';
  position: absolute;
  inset-inline-start: 0;
  top: .42em;
  width: .55em;
  height: .55em;
  background: currentColor;
}

.turn-error-upstream-message {
  @apply m-0 max-w-full whitespace-pre-wrap break-words text-sm leading-5;
  color: var(--codex-muted-text);
  overflow-wrap: anywhere;
}

.stream-error-upstream-message {
  font-size: var(--codex-chat-font-size, 14px);
  line-height: calc(var(--codex-chat-font-size, 14px) + 8px);
  color: color-mix(in srgb, var(--codex-muted-text) 80%, transparent);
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
  @apply size-3.5 shrink-0 transition-[transform,opacity] duration-150;
}

.turn-error-details-toggle[aria-expanded='true'] .turn-error-details-chevron {
  transform: rotate(90deg);
}

.turn-error-details-content {
  @apply m-0 mt-1 max-w-full whitespace-pre-wrap break-words;
  color: var(--codex-muted-text);
  overflow-wrap: anywhere;
}

.retry-attempt-error .turn-error-upstream-message,
.retry-attempt-error .turn-error-details-content {
  color: var(--codex-danger-text, #e76b6b);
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
