<template>
  <article
    class="turn-error-row"
    :class="{
      'stream-error': retrying,
      'system-error': !error.willRetry,
      'retry-attempt-error': error.willRetry && !retrying,
    }"
    :data-will-retry="error.willRetry ? 'true' : 'false'"
    :data-error-kind="errorKind"
    :role="error.willRetry ? 'status' : 'alert'"
  >
    <div class="turn-error-content">
      <svg v-if="error.willRetry" class="stream-error-icon" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round">
        <path d="M1.3 5.2a10.4 10.4 0 0 1 13.4 0M3.25 7.7a7.5 7.5 0 0 1 9.5 0M5.35 10.28a3.75 3.75 0 0 1 5.3 0" />
        <circle cx="8" cy="12.85" r=".925" fill="currentColor" stroke="none" />
      </svg>
      <IconCodexAlert v-else class="system-error-icon" />
      <div class="turn-error-copy">
        <component
          :is="details ? 'button' : 'div'"
          class="turn-error-heading"
          :class="{ 'turn-error-details-toggle': details, 'stream-error-heading': retrying }"
          :type="details ? 'button' : undefined"
          :aria-expanded="details ? expanded : undefined"
          :aria-controls="details ? detailsId : undefined"
          :aria-label="progress ? summaryText + ' ' + summary.progress : undefined"
          :onClick="details ? toggleDetails : undefined"
        >
          <span class="turn-error-summary" :class="{ 'turn-error-retry-attempt': error.willRetry && !retrying }">{{ summaryText }}<span v-if="progress" class="stream-error-progress" aria-hidden="true">
            <RollingNumber v-if="textAnimationsEnabled" :value="progress[0]" /><template v-else>{{ progress[0] }}</template>/{{ progress[1] }}
          </span></span>
          <IconCodexChevronRight v-if="details" class="turn-error-details-chevron" />
        </component>
        <ThreadDisclosure v-if="details" :id="detailsId" :expanded="expanded" class="turn-error-details">
          <ol v-if="Array.isArray(details)" class="turn-error-details-content">
            <li v-for="(attempt, index) in details" :key="index">{{ attempt }}</li>
          </ol>
          <p v-else class="turn-error-details-content">{{ details }}</p>
        </ThreadDisclosure>
      </div>
      <slot name="action" />
      <button
        v-if="action && !readOnly"
        type="button"
        class="turn-error-action"
        :data-error-action="action"
        @click="action === 'retry' ? emit('retry') : emit('select-model')"
      >
        {{ t(action === 'retry' ? 'Retry' : 'Choose another model') }}
      </button>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import type { UiTurnError } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexAlert, IconCodexChevronRight } from '../icons/codex'
import RollingNumber from './RollingNumber.vue'
import ThreadDisclosure from './ThreadDisclosure.vue'
import { classifyThreadError, threadErrorAction, threadErrorDisplay } from './threadErrorPresentation'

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
const retrying = computed(() => props.live && props.error.willRetry)
const errorKind = computed(() => classifyThreadError(props.error))
const action = computed(() => threadErrorAction(props.error, props.live, props.allowRetry))
const summary = computed(() => threadErrorDisplay(props.error, props.live))
const progress = computed(() => summary.value.progress?.split('/'))
const summaryText = computed(() => t(summary.value.key) + summary.value.suffix)
const details = computed(() => summary.value.details)
const expanded = ref(false)
watch([() => props.error.turnId, () => props.error.itemId, retrying, () => !!details.value], () => { expanded.value = false })
function toggleDetails() {
  expanded.value = !expanded.value
}
</script>

<style scoped>
@reference "tailwindcss";

.turn-error-row {
  @apply w-full min-w-0;
  container-type: inline-size;
}

.turn-error-content {
  @apply flex min-w-0 items-start gap-2;
  font-size: var(--codex-chat-font-size, 14px);
  line-height: calc(var(--codex-chat-font-size, 14px) + 8px);
  color: color-mix(in srgb, var(--codex-muted-text) 80%, transparent);
}

.system-error .turn-error-content {
  @apply items-center gap-3 py-4 ps-5 pe-3;
  font-size: calc(var(--codex-ui-font-size, 14px) - 1px);
  line-height: 1.625;
  color: var(--codex-text);
  background: var(--codex-surface);
  border-radius: var(--codex-radius-3xl);
  box-shadow: 0 0 0 .5px var(--codex-border-heavy), var(--codex-shadow);
}

.system-error-icon {
  @apply size-[18px] shrink-0;
}

.turn-error-content:has(.turn-error-details-toggle) .system-error-icon {
  @apply self-start;
  margin-top: calc(.5lh - 9px);
}

.stream-error-icon {
  @apply size-4 shrink-0;
  margin-top: calc(.5lh - 8px);
  color: var(--codex-activity-text);
}

.turn-error-copy {
  @apply min-w-0 flex-1;
}

.turn-error-heading {
  @apply flex min-w-0 max-w-full items-start gap-1 border-0 bg-transparent p-0 text-start;
  color: inherit;
  font: inherit;
}

.turn-error-summary,
.turn-error-details-content {
  @apply m-0 min-w-0 whitespace-pre-wrap;
  overflow-wrap: anywhere;
}

.stream-error-progress {
  @apply ms-1 inline-flex shrink-0 items-baseline whitespace-nowrap tabular-nums;
}

.turn-error-details {
  @apply w-full max-w-full;
}

.turn-error-details-content {
  @apply mt-1 select-text;
  color: var(--codex-muted-text);
}

ol.turn-error-details-content {
  @apply list-decimal ps-6 tabular-nums;
}

ol.turn-error-details-content li + li {
  @apply mt-1;
}

.turn-error-details-toggle {
  @apply cursor-pointer rounded-sm;
}

.turn-error-details-toggle:is(:hover, :focus-visible) {
  color: var(--codex-text);
}

.turn-error-details-chevron {
  @apply size-3.5 shrink-0 opacity-0 transition-[transform,opacity] duration-150;
  margin-top: calc(.5lh - 7px);
  color: var(--codex-muted-text);
}

.turn-error-details-toggle[aria-expanded='true'] .turn-error-details-chevron {
  transform: rotate(90deg);
}

.turn-error-details-toggle:is(:hover, :focus-visible, [aria-expanded='true']) .turn-error-details-chevron,
.system-error .turn-error-details-chevron {
  opacity: 1;
}

.turn-error-action {
  @apply inline-flex min-h-6 shrink-0 cursor-pointer items-center justify-center rounded-lg border px-2 py-0.5 leading-[18px];
  border-color: var(--codex-border);
  color: var(--codex-text);
  background: var(--codex-muted-surface);
}

.turn-error-action[data-error-action='select-model'] {
  @apply col-start-2 min-h-9 justify-self-start px-4 font-medium;
}

.turn-error-content:has([data-error-action='select-model']) {
  @apply grid gap-y-1.5;
  grid-template-columns: 18px minmax(0, 1fr);
}

.turn-error-content:has([data-error-action='select-model']) .system-error-icon {
  grid-row: span 2;
}

.turn-error-action:hover {
  background: var(--codex-control-hover);
}

.turn-error-action:focus-visible,
.turn-error-details-toggle:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: 2px;
}

@container (width < 560px) {
  .system-error .turn-error-content:has([data-error-action='retry']) {
    @apply grid items-start gap-y-2 px-4;
    grid-template-columns: 18px minmax(0, 1fr);
  }

  .turn-error-action[data-error-action='retry'] {
    @apply col-span-full justify-self-center;
  }
}

@media (hover: none) {
  .turn-error-details-chevron { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .turn-error-details-chevron { transition: none; }
}
</style>
