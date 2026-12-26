<template>
  <div class="thread-composer-attachment" :data-state="image.status">
    <button
      v-if="image.previewUrl"
      type="button"
      class="thread-composer-attachment-preview-trigger"
      :aria-label="t('Preview') + ' ' + image.name"
      :data-tooltip="image.name"
      @click="emit('preview')"
    >
      <img
        v-if="!previewFailed"
        class="thread-composer-attachment-image"
        :src="image.previewUrl"
        :alt="image.name"
        referrerpolicy="no-referrer"
        draggable="false"
        @error="previewFailed = true"
      />
      <template v-else>
        <IconCodexImageSquare class="size-6" />
        <span class="max-w-full truncate px-2">{{ image.name }}</span>
      </template>
    </button>
    <div v-else-if="image.fileId" class="attachment-reference">
      <IconCodexImageSquare class="size-6" />
      <span>{{ image.name }}</span>
    </div>
    <div v-if="busy" class="attachment-overlay">
      <svg
        viewBox="0 0 24 24"
        class="size-6 -rotate-90"
        :class="{ 'motion-safe:animate-spin': percent === null }"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
      >
        <circle cx="12" cy="12" r="10" opacity=".28" />
        <circle cx="12" cy="12" r="10" stroke-linecap="round" pathLength="100" :stroke-dasharray="(percent ?? 28) + ' 100'" />
      </svg>
      <span v-if="image.status === 'compressing'" role="status">{{ t('Compressing…') }}</span>
      <span v-else-if="image.status === 'processing'" role="status">{{ t('Processing…') }}</span>
      <span v-else role="progressbar" :aria-label="image.name" :aria-valuenow="percent ?? undefined">
        {{ percent === null ? t('Uploading…') : t('Uploading · {percent}%', { percent }) }}
      </span>
    </div>
    <div v-else-if="image.status === 'failed' || image.status === 'missing'" class="attachment-overlay attachment-error">
      <span role="alert">{{ image.status === 'failed' ? t('Upload failed') : t('Upload interrupted') }}</span>
      <span v-if="image.status === 'missing'" class="max-w-full truncate px-2">{{ image.name }}</span>
      <button
        type="button"
        class="thread-composer-attachment-retry"
        :aria-label="t(image.status === 'failed' ? 'Retry upload of {name}' : 'Choose {name} again', { name: image.name })"
        :disabled="disabled"
        @click="image.status === 'failed' ? emit('retry') : picker?.click()"
      >
        {{ image.status === 'failed' ? t('Retry') : t('Choose again') }}
      </button>
    </div>
    <span v-else-if="image.previewUrl !== image.url" class="attachment-success" role="status">
      <IconCodexCheckMd class="size-3.5" />
      <span class="sr-only">{{ t('Uploaded {name}', { name: image.name }) }}</span>
    </span>
    <button
      class="thread-composer-attachment-remove"
      type="button"
      :aria-label="removeLabel"
      :data-tooltip="removeLabel"
      :disabled="disabled"
      @click="emit('remove')"
    >
      <IconCodexX />
    </button>
    <button
      v-if="!busy && image.status === 'ready'"
      type="button"
      class="thread-composer-attachment-replace"
      :aria-label="t('Replace {name}', { name: image.name })"
      :data-tooltip="t('Replace {name}', { name: image.name })"
      :disabled="disabled"
      @click="picker?.click()"
    >
      <IconCodexArrowRotateCcw />
    </button>
    <input ref="picker" type="file" hidden accept="image/*" @change="onSelect" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexArrowRotateCcw, IconCodexCheckMd, IconCodexImageSquare, IconCodexX } from '../icons/codex'
import type { ComposerImage } from './useComposerImages'

const props = defineProps<{ image: ComposerImage; disabled: boolean }>()
const emit = defineEmits<{ preview: []; retry: []; remove: []; replace: [file: File] }>()
const { t } = useUiLanguage()
const previewFailed = ref(false)
const picker = ref<HTMLInputElement | null>(null)
const busy = computed(() => props.image.status === 'compressing' || props.image.status === 'uploading' || props.image.status === 'processing')
const percent = computed(() => props.image.status === 'uploading' ? props.image.percent : null)
const removeLabel = computed(() => t(busy.value ? 'Cancel upload of {name}' : 'Remove {name}', { name: props.image.name }))

function onSelect(): void {
  const file = picker.value?.files?.[0]
  if (file && !props.disabled) emit('replace', file)
  if (picker.value) picker.value.value = ''
}
</script>

<style scoped>
@reference "tailwindcss";

.thread-composer-attachment {
  @apply relative shrink-0 text-xs;
  width: 122px;
  aspect-ratio: 1;
  border-radius: var(--codex-radius-lg);
  background: var(--codex-subtle-surface);
  color: var(--codex-muted-text);
}

.thread-composer-attachment-preview-trigger {
  @apply relative flex size-full cursor-zoom-in flex-col items-center justify-center gap-1 overflow-hidden rounded-[inherit] border-0 bg-transparent p-0;
}

.thread-composer-attachment-preview-trigger::after {
  content: '';
  @apply absolute inset-0 rounded-[inherit] transition-colors;
  box-shadow: inset 0 0 0 1px var(--codex-border);
}

.thread-composer-attachment-preview-trigger:hover::after { background: rgb(0 0 0 / 8%); }
.thread-composer-attachment-image { @apply size-full object-cover; }

.attachment-reference {
  @apply flex size-full flex-col items-center justify-center gap-1 rounded-[inherit];
  box-shadow: inset 0 0 0 1px var(--codex-border);
}

.attachment-overlay {
  @apply pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-[inherit] bg-black/55 font-medium text-white tabular-nums;
}

.attachment-error { @apply gap-1.5 bg-black/65; }
.thread-composer-attachment[data-state="missing"] .attachment-error {
  color: var(--codex-text);
  background: transparent;
}

.thread-composer-attachment-retry {
  @apply pointer-events-auto inline-flex h-7 cursor-pointer items-center rounded-full border border-current/40 bg-transparent px-3 hover:bg-current/10;
}

.attachment-success {
  @apply pointer-events-none absolute right-1.5 bottom-1.5 inline-flex size-5 items-center justify-center rounded-full bg-black/65 text-white;
  animation: uploaded 0s 1.2s forwards;
}

@media (prefers-reduced-motion: no-preference) {
  .attachment-success { animation-duration: .18s; }
}

@keyframes uploaded { to { opacity: 0; } }

.thread-composer-attachment-remove {
  @apply absolute -top-0.5 -right-0.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-full border-0 p-0 transition-opacity;
  color: var(--codex-text);
  background: var(--codex-popover-surface);
  box-shadow: 0 0 0 1px var(--codex-border), 0 1px 4px rgb(0 0 0 / 15%);
}

.thread-composer-attachment-remove::after { content: ''; @apply absolute -inset-1 rounded-full; }
.thread-composer-attachment-remove svg { @apply size-4; }
.thread-composer-attachment button:focus-visible { @apply outline-2 outline-offset-1 outline-current; }

.thread-composer-attachment-replace {
  @apply absolute bottom-1 left-1 inline-flex size-6 items-center justify-center rounded-full border-0 p-0;
  color: var(--codex-text);
  background: var(--codex-popover-surface);
  box-shadow: 0 0 0 1px var(--codex-border), 0 1px 4px rgb(0 0 0 / 15%);
}
.thread-composer-attachment-replace svg { @apply size-3.5; }

@media (hover: hover) and (pointer: fine) {
  .thread-composer-attachment[data-state="ready"]:not(:hover, :focus-within) .thread-composer-attachment-remove { opacity: 0; }
  .thread-composer-attachment[data-state="ready"]:not(:hover, :focus-within) .thread-composer-attachment-replace { opacity: 0; }
}

@media (hover: none), (pointer: coarse) {
  .thread-composer-attachment-remove { @apply size-6; }
  .thread-composer-attachment-remove::after { @apply -inset-2; }
  .thread-composer-attachment-replace { @apply size-7; }
  .thread-composer-attachment-retry { @apply h-9 px-4; }
}
</style>
