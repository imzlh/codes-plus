<template>
  <button
    ref="button"
    type="button"
    class="message-image-button"
    :class="{ 'viewed-image': variant === 'viewed', 'attachment-image': variant === 'attachment', 'generated-image': variant === 'generated' }"
    :data-state="status"
    :aria-label="placeholder ? alt : status === 'failed' ? t('Image failed to load') + ' · ' + t('Retry') : t('Open image preview')"
    :aria-busy="status === 'loading'"
    :aria-describedby="copyError ? copyErrorId : undefined"
    :disabled="placeholder"
    :aria-haspopup="placeholder || status === 'failed' ? undefined : 'dialog'"
    @click="status === 'failed' ? retry() : emit('open')"
    @contextmenu="onContextMenu"
    @keydown="onContextKeydown"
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
    <span v-if="copyError" :id="copyErrorId" class="message-image-copy-error" role="alert">{{ t('Could not copy to clipboard') }}</span>
  </button>
  <ContextActionMenu
    v-if="contextMenu"
    :anchor="contextMenu.anchor"
    :items="contextMenu.items"
    @select="selectContextAction"
    @close="contextMenu = null"
  />
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch } from 'vue'
import { IconLoader2 } from '@tabler/icons-vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiMessageImage } from '../../types/codex'
import ContextActionMenu from '../common/ContextActionMenu.vue'
import type { ContextMenuAnchor, ContextMenuItem } from '../common/contextActionMenu'
import { IconCodexArrowRotateCcw, IconCodexCopy, IconCodexDownload, IconCodexDocumentSearch, IconCodexImageSquare } from '../icons/codex'
import { attachmentContextAnchor, copyImage, hasTextSelectionWithin, imageSourceName, isDownloadableImageSource, triggerDownload } from './attachmentContext'
import { useThreadImageSource, type ThreadImageOwner } from './useThreadImageSource'
import { useAttachmentCopy } from './useAttachmentCopy'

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
const contextMenu = shallowRef<{ anchor: ContextMenuAnchor; items: ContextMenuItem[] } | null>(null)
const copyErrorId = useId()
const attachmentIdentity = computed(() => [
  props.src, source.value, props.owner?.threadId, props.owner?.turnId, props.owner?.itemId, props.owner?.kind,
])
const { copyError, runCopy } = useAttachmentCopy(() => attachmentIdentity.value)
watch(attachmentIdentity, () => { contextMenu.value = null }, { flush: 'sync' })
const imageName = computed(() => imageSourceName(source.value, props.alt || t('Image preview')))
const contextItems = computed<ContextMenuItem[]>(() => [
  { id: 'open', label: t('Open image preview'), icon: IconCodexDocumentSearch, disabled: status.value !== 'ready' },
  { id: 'copy', label: t('Copy image'), icon: IconCodexCopy, disabled: status.value !== 'ready' },
  { id: 'download', label: t('Download image'), icon: IconCodexDownload, disabled: !isDownloadableImageSource(source.value) },
])

function onContextMenu(event: MouseEvent): void {
  const target = event.currentTarget
  if (event.defaultPrevented || !(target instanceof HTMLElement) || hasTextSelectionWithin(target, event)) return
  const anchor = attachmentContextAnchor(event)
  if (!anchor) return
  event.preventDefault()
  event.stopPropagation()
  contextMenu.value = { anchor, items: contextItems.value }
}

function onContextKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented) return
  const anchor = attachmentContextAnchor(event)
  if (!anchor) return
  event.preventDefault()
  event.stopPropagation()
  contextMenu.value = { anchor, items: contextItems.value }
}

async function selectContextAction(id: string): Promise<void> {
  if (id === 'open' && status.value === 'ready') emit('open')
  if (id === 'copy' && status.value === 'ready') await runCopy(signal => copyImage(source.value, signal))
  if (id === 'download' && isDownloadableImageSource(source.value)) triggerDownload(source.value, imageName.value)
}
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
.message-image-copy-error {
  @apply absolute inset-x-0 bottom-0 p-1 text-center text-xs;
  background: var(--codex-surface);
  color: var(--codex-change-removed);
}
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
