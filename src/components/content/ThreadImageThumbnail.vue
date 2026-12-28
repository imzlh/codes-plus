<template>
  <button
    ref="button"
    type="button"
    class="message-image-button"
    :class="{ 'viewed-image': variant === 'viewed', 'attachment-image': variant === 'attachment', 'generated-image': variant === 'generated' }"
    :data-state="status"
    :aria-label="placeholder ? alt : status === 'failed' ? t('Image failed to load') + ' · ' + t('Retry') : t('Open image preview')"
    :aria-busy="status === 'loading'"
    :disabled="placeholder"
    :aria-haspopup="placeholder || status === 'failed' ? undefined : 'dialog'"
    @click="status === 'failed' ? retry() : emit('open')"
  >
    <IconCodexImageSquare v-if="placeholder" class="message-image-loader" aria-hidden="true" />
    <span v-else-if="status === 'failed'" class="message-image-failed">
      <IconCodexArrowRotateCcw />
      {{ t('Retry') }}
    </span>
    <template v-else>
      <IconLoader2 v-if="status === 'loading'" class="message-image-loader" aria-hidden="true" />
      <img
        v-if="source"
        :key="source"
        class="message-image-preview"
        :class="{ 'message-generated-image-preview': variant === 'generated', 'message-markdown-image': variant === 'markdown' }"
        :src="source"
        :alt="alt"
        loading="lazy"
        referrerpolicy="no-referrer"
        @load="settle"
        @error="settle"
      />
    </template>
  </button>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { IconLoader2 } from '@tabler/icons-vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiMessageImage } from '../../types/codex'
import { IconCodexArrowRotateCcw, IconCodexImageSquare } from '../icons/codex'
import { useThreadImageSource, type ThreadImageOwner } from './useThreadImageSource'

const props = defineProps<{
  src: UiMessageImage
  owner?: ThreadImageOwner
  alt: string
  variant?: 'attachment' | 'viewed' | 'generated' | 'markdown'
}>()
const emit = defineEmits<{ open: [] }>()
const { t } = useUiLanguage()
const button = ref<HTMLButtonElement | null>(null)
const placeholder = computed(() => !props.owner && typeof props.src !== 'string')
const { source, status, retry, settle } = useThreadImageSource(() => props.src, () => props.owner, button)
</script>

<style scoped>
@reference "tailwindcss";

.message-image-button {
  @apply relative block w-fit max-w-full cursor-zoom-in overflow-hidden rounded-lg border-0 p-0 transition-opacity hover:opacity-85;
  background: var(--codex-subtle-surface);
  color: var(--codex-muted-text);
}

.message-image-button::after {
  @apply pointer-events-none absolute inset-0 rounded-[inherit];
  content: '';
  box-shadow: inset 0 0 0 1px var(--codex-border-heavy);
}

.message-image-button:focus-visible { outline: 2px solid var(--codex-focus-ring); }
.message-image-button:disabled { cursor: default; }
.message-image-button[data-state='loading'], .message-image-failed { @apply size-20; }
.message-image-button[data-state='loading'] img { @apply opacity-0; }
.message-image-loader { @apply absolute inset-0 m-auto size-4 motion-safe:animate-spin; }
.message-image-failed { @apply flex cursor-pointer flex-col items-center justify-center gap-1 text-xs; }
.message-image-failed svg { @apply size-4; }
.message-image-preview { @apply block h-auto max-h-20 w-auto max-w-[min(10rem,100%)] object-contain; }
.attachment-image { @apply size-20; border-radius: var(--codex-radius-lg); }
.attachment-image.single-attachment { @apply h-36 w-54; }
.attachment-image.single-attachment[data-state='ready'] { @apply size-auto; }
.attachment-image:focus-visible { outline-offset: -2px; }
.attachment-image .message-image-failed { @apply size-full; }
.attachment-image img { @apply size-full max-h-full max-w-full object-cover; border-radius: var(--codex-radius-md); }
.attachment-image.single-attachment img { @apply h-auto max-h-36 w-auto object-contain; }
.viewed-image img { max-width: min(20rem, 100%); }
.generated-image { max-width: min(560px, 100%); }
.message-generated-image-preview { @apply max-h-[min(460px,62vh)] max-w-full; }
.message-markdown-image {
  @apply max-h-[min(460px,62vh)] max-w-[min(560px,100%)];
}
</style>
