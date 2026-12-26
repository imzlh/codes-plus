<template>
  <div
    class="plan-card"
    :data-streaming="message.messageType === 'plan.live'"
    :data-collapsed="isPreview"
  >
    <div class="plan-card-header">
      <p class="plan-card-title">
        <ThinkingShimmer
          :message="t(planCardTitle(message))"
          :active="textAnimationsEnabled && message.messageType === 'plan.live'"
        />
      </p>
      <div class="plan-card-header-actions">
        <button
          v-if="planMarkdown"
          type="button"
          class="plan-card-icon-button"
          :aria-label="t('Download plan')"
          :data-tooltip="t('Download plan')"
          @click="$emit('download')"
        >
          <IconCodexDownload class="icon-svg plan-card-action-icon" />
        </button>
        <button
          v-if="planMarkdown"
          type="button"
          class="plan-card-icon-button"
          :aria-label="t(copied ? 'Plan copied' : 'Copy plan')"
          :data-tooltip="t(copied ? 'Plan copied' : 'Copy plan')"
          @click="$emit('copy')"
        >
          <IconCodexCheckMd v-if="copied" class="icon-svg plan-card-action-icon" />
          <IconCodexCopy v-else class="icon-svg plan-card-action-icon" />
        </button>
        <button
          v-if="canCollapse"
          ref="toggleButton"
          type="button"
          class="plan-card-icon-button"
          :aria-controls="contentId"
          :aria-expanded="!isPreview"
          :aria-label="toggleLabel"
          :data-tooltip="toggleLabel"
          @click="$emit('toggle-collapse')"
        >
          <IconCodexChevron
            class="icon-svg plan-card-action-icon plan-card-collapse-icon"
            :class="{ 'is-collapsed': isPreview }"
          />
        </button>
      </div>
    </div>
    <div
      v-if="planMarkdown"
      class="plan-card-content"
      :data-collapsed="isPreview"
    >
      <div
        :id="contentId"
        class="plan-card-preview"
        :style="{ maxHeight: isPreview ? previewHeight + 'px' : undefined }"
      >
        <div ref="markdown" class="plan-card-markdown" v-html="planHtml" />
      </div>
      <div v-if="isPreview" class="plan-card-collapse-fade">
        <button
          type="button"
          class="plan-card-expand-button"
          :aria-controls="contentId"
          aria-expanded="false"
          @click="expandPlan"
        >
          {{ t('Expand plan') }}
        </button>
      </div>
    </div>
    <div v-if="!readOnly && showImplementPlanButton(message)" class="plan-card-actions">
      <button
        type="button"
        class="plan-card-implement-button"
        :disabled="implementDisabled"
        @click="$emit('implement')"
      >
        {{ t('Implement plan') }}
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import type { UiMessage } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import ThinkingShimmer from './ThinkingShimmer.vue'
import {
  planCardTitle,
  readPlanMarkdown,
  showImplementPlanButton,
} from './threadPlanUtils'
import {
  IconCodexCheckMd,
  IconCodexChevron,
  IconCodexCopy,
  IconCodexDownload,
} from '../icons/codex'

const props = defineProps<{
  message: UiMessage
  readOnly?: boolean
  implementDisabled?: boolean
  collapsed: boolean
  copied: boolean
  textAnimationsEnabled: boolean
  renderMarkdownAsHtml: (text: string) => string
}>()

const emit = defineEmits<{
  download: []
  copy: []
  'toggle-collapse': []
  implement: []
}>()

const { t } = useUiLanguage()
const contentId = useId()
const toggleButton = ref<HTMLButtonElement | null>(null)
const markdown = ref<HTMLElement | null>(null)
const planMarkdown = computed(() => readPlanMarkdown(props.message))
const planHtml = computed(() => props.renderMarkdownAsHtml(planMarkdown.value))
const canCollapse = ref(false)
const previewHeight = ref(0)
const isPreview = computed(() => canCollapse.value && props.collapsed)
const toggleLabel = computed(() => t(isPreview.value ? 'Expand plan summary' : 'Collapse plan summary'))

function expandPlan(): void {
  toggleButton.value?.focus({ preventScroll: true })
  emit('toggle-collapse')
}

function updatePreview(): void {
  const body = markdown.value
  if (!body) {
    canCollapse.value = false
    return
  }
  const bounds = body.getBoundingClientRect()
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
  const maxHeight = 20 * rem
  const expandRowHeight = 2.75 * rem
  canCollapse.value = bounds.height > maxHeight
  previewHeight.value = maxHeight - expandRowHeight
  if (!isPreview.value) {
    for (const control of body.querySelectorAll<HTMLElement>('[inert]')) control.inert = false
    return
  }
  const limit = bounds.top + previewHeight.value
  for (const control of body.querySelectorAll<HTMLElement>('a, button, pre, .message-math-block, .message-table-wrap')) {
    const rect = control.getBoundingClientRect()
    const hidden = rect.top >= limit || (control.matches('a, button') && rect.bottom > limit)
    if (hidden && control.contains(document.activeElement)) toggleButton.value?.focus({ preventScroll: true })
    control.inert = hidden
  }
}

watch(markdown, (body, _, onCleanup) => {
  if (!body) return
  const observer = new ResizeObserver(updatePreview)
  observer.observe(body)
  onCleanup(() => observer.disconnect())
})
watch([planHtml, () => props.collapsed], updatePreview, { flush: 'post' })
</script>

<style scoped>
@reference "tailwindcss";

.plan-card {
  --plan-card-bg: transparent;
  --plan-card-hover-bg: var(--codex-control-hover);
  @apply relative flex max-w-[min(var(--chat-card-max,76ch),100%)] flex-col;
  gap: 0;
  overflow: clip;
  border-radius: 0;
  background-color: var(--plan-card-bg);
  color: var(--codex-text);
}

@supports not (overflow: clip) {
  .plan-card {
    overflow: hidden;
  }
}

.plan-card-header {
  @apply relative flex flex-wrap items-center justify-between gap-2 px-3 py-1.5;
  min-height: 2.25rem;
}

.plan-card-title {
  @apply m-0 min-w-0 flex-1 font-semibold;
  color: var(--codex-text);
  font-size: var(--codex-chat-font-size);
  line-height: var(--codex-chat-line-height);
  letter-spacing: 0;
}

.plan-card-title :deep(.thinking-shimmer) {
  display: inline-block;
  max-width: 100%;
}

.plan-card-header-actions {
  @apply ml-auto flex shrink-0 items-center gap-1;
}

.plan-card-icon-button {
  @apply inline-flex h-7 w-7 items-center justify-center rounded-md border-0 bg-transparent p-0 transition;
  color: var(--codex-muted-text);
}

.plan-card-icon-button:hover {
  background-color: var(--plan-card-hover-bg);
  color: var(--codex-text);
}

.plan-card-icon-button:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: 2px;
}

.plan-card-action-icon.icon-svg {
  @apply h-3.5 w-3.5;
}

@media (prefers-reduced-motion: no-preference) {
  .plan-card-collapse-icon {
    transition: transform 160ms ease;
  }
}

.plan-card-collapse-icon.is-collapsed {
  transform: rotate(180deg);
}

.plan-card-content {
  @apply relative min-w-0 px-3 pb-2;
}

.plan-card-content[data-collapsed='true'] .plan-card-preview {
  overflow: clip;
}

.plan-card-collapse-fade {
  @apply relative flex justify-center pt-2 pb-1;
}

.plan-card-collapse-fade::before {
  content: '';
  @apply pointer-events-none absolute inset-x-0 bottom-full h-5;
  background: linear-gradient(to top, var(--codex-bg), transparent);
}

.plan-card-expand-button {
  @apply pointer-events-auto inline-flex h-8 items-center rounded-md border px-3 text-xs font-medium transition;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-surface);
  color: var(--codex-text);
}

.plan-card-expand-button:hover {
  background-color: var(--codex-control-hover);
}

.plan-card-expand-button:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: 2px;
}

.plan-card-markdown {
  @apply flex flex-col gap-2;
  color: var(--codex-text);
  overflow-wrap: anywhere;
}

.plan-card-markdown :deep(.message-text),
.plan-card-markdown :deep(.message-heading),
.plan-card-markdown :deep(.message-blockquote),
.plan-card-markdown :deep(.message-list),
.plan-card-markdown :deep(.message-table-wrap),
.plan-card-markdown :deep(.message-code-block),
.plan-card-markdown :deep(.message-divider) {
  @apply m-0;
}

.plan-card-markdown :deep(.message-text) {
  @apply whitespace-pre-wrap;
  color: var(--codex-text);
  font-size: var(--codex-chat-font-size);
  line-height: var(--codex-chat-line-height);
}

.plan-card-markdown :deep(.message-heading) {
  color: var(--codex-text);
  letter-spacing: 0;
}

.plan-card-markdown :deep(.message-heading-h1) {
  @apply text-2xl font-semibold leading-tight;
}

.plan-card-markdown :deep(.message-heading-h2) {
  @apply text-xl font-semibold leading-tight;
}

.plan-card-markdown :deep(.message-heading-h3) {
  @apply text-lg font-semibold leading-snug;
}

.plan-card-markdown :deep(.message-heading-h4) {
  @apply text-base font-semibold leading-snug;
}

.plan-card-markdown :deep(.message-heading-h5) {
  @apply text-sm font-semibold leading-snug uppercase;
  letter-spacing: 0;
}

.plan-card-markdown :deep(.message-heading-h6) {
  @apply text-xs font-semibold leading-snug uppercase;
  color: var(--codex-muted-text);
  letter-spacing: 0;
}

.plan-card-markdown :deep(.message-blockquote) {
  @apply rounded-lg py-1 px-3 whitespace-pre-wrap;
  background-color: color-mix(in srgb, var(--codex-text) 4%, transparent);
  color: var(--codex-muted-text);
  font-size: var(--codex-chat-font-size);
  line-height: var(--codex-chat-line-height);
}

.plan-card-markdown :deep(.message-list) {
  @apply flex flex-col gap-1.5 pl-5;
  color: var(--codex-text);
  font-size: var(--codex-chat-font-size);
  line-height: var(--codex-chat-line-height);
}

.plan-card-markdown :deep(.message-list-unordered) {
  @apply list-disc;
}

.plan-card-markdown :deep(.message-list-ordered) {
  @apply list-decimal;
}

.plan-card-markdown :deep(.message-list-item) {
  @apply pl-1;
}

.plan-card-markdown :deep(.message-list-item-text) {
  @apply whitespace-pre-wrap;
}

.plan-card-markdown :deep(.message-list-item-paragraph + .message-list-item-paragraph) {
  @apply mt-2;
}

.plan-card-markdown :deep(.message-task-list) {
  @apply list-none pl-0;
}

.plan-card-markdown :deep(.message-task-item) {
  @apply flex items-start gap-2;
}

.plan-card-markdown :deep(.message-task-checkbox) {
  @apply mt-0.5 select-none text-sm leading-none;
  color: var(--codex-muted-text);
}

.plan-card-markdown :deep(.message-code-block) {
  @apply relative overflow-hidden rounded-lg border shadow-none;
  background-color: var(--codex-code-block-bg);
  border-color: var(--codex-code-block-border);
  color: var(--codex-code-text);
  box-shadow: none;
}

.plan-card-markdown :deep(.message-code-toolbar) {
  @apply pointer-events-none absolute inset-x-0 top-0 z-10 flex h-10 items-center justify-between gap-3 px-3 pt-2;
}

.plan-card-markdown :deep(.message-code-language) {
  @apply min-w-0 truncate font-mono text-xs font-medium normal-case text-zinc-500;
}

.plan-card-markdown :deep(.message-code-copy) {
  @apply pointer-events-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-transparent bg-transparent p-0 transition focus:outline-none focus-visible:ring-2;
  --tw-ring-color: var(--codex-focus-ring);
  color: var(--codex-muted-text);
}

.plan-card-markdown :deep(.message-code-copy:hover) {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.plan-card-markdown :deep(.message-code-copy[data-copied='true']) {
  background-color: var(--codex-success-bg);
  color: var(--codex-success-fg);
}

.plan-card-markdown :deep(.message-code-copy[data-copied='true']:hover) {
  background-color: var(--codex-success-bg);
  color: var(--codex-success-fg);
}

.plan-card-markdown :deep(.message-code-copy-icon) {
  @apply h-4 w-4 shrink-0;
}

.plan-card-markdown :deep(.message-code-copy-icon--check) {
  @apply hidden;
}

.plan-card-markdown :deep(.message-code-copy[data-copied='true'] .message-code-copy-icon--copy) {
  @apply hidden;
}

.plan-card-markdown :deep(.message-code-copy[data-copied='true'] .message-code-copy-icon--check) {
  @apply block;
}

.plan-card-markdown :deep(.message-code-pre) {
  @apply m-0 overflow-x-auto px-4 pt-10 pb-3 leading-6;
  font-size: var(--codex-code-font-size);
}

.plan-card-markdown :deep(.message-inline-code) {
  @apply rounded-md px-1.5 py-0.5 font-mono text-[0.9em];
  background-color: var(--codex-inline-code-bg);
  color: var(--codex-text);
  font-size: var(--codex-code-font-size);
  box-shadow: none;
}

.plan-card-markdown :deep(.message-file-link) {
  @apply underline underline-offset-2;
  color: var(--codex-link);
  text-decoration-color: var(--codex-accent);
}

.plan-card-markdown :deep(.message-table) {
  background-color: var(--codex-surface);
}

.plan-card-markdown :deep(.message-table-wrap) {
  overflow-x: auto;
}

.plan-card-actions {
  @apply flex justify-end px-3 pb-3;
}

.plan-card-implement-button {
  @apply inline-flex h-8 items-center rounded-md border px-3 text-xs font-medium transition;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-surface);
  color: var(--codex-text);
}

.plan-card-implement-button:hover:not(:disabled) {
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-control-hover);
}

.plan-card-implement-button:disabled {
  @apply cursor-default opacity-50;
}

.plan-card-implement-button:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: 2px;
}

.icon-svg {
  @apply h-5 w-5;
}
</style>
