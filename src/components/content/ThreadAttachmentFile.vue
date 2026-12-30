<template>
  <section class="attachment-file" @contextmenu="onContextMenu" @keydown="onContextKeydown">
    <div v-if="preview.kind === 'loading'" class="file-state" role="status">
      <IconLoader2 class="motion-safe:animate-spin" aria-hidden="true" />
      {{ t('Loading…') }}
    </div>
    <div v-else-if="preview.kind === 'error'" class="file-state" role="alert">
      <IconCodexAlert aria-hidden="true" />
      {{ t('Could not load this file.') }}
      <button type="button" class="file-action" @click="retryCount++">
        <IconCodexArrowRotateCcw /> {{ t('Retry') }}
      </button>
    </div>
    <div v-else-if="preview.kind === 'unsupported'" class="file-state">
      <IconCodexDocumentSearch aria-hidden="true" />
      {{ t('Preview unavailable for this file type.') }}
    </div>
    <div v-else-if="preview.kind === 'text'" class="file-scroll" tabindex="0">
      <pre v-if="preview.content">{{ preview.content }}</pre>
      <p v-else class="empty-file">{{ t('This file is empty.') }}</p>
    </div>
    <iframe
      v-else-if="preview.kind === 'pdf'"
      :key="url"
      :src="url"
      :aria-label="filename"
      class="file-document"
      referrerpolicy="no-referrer"
    />
    <div v-else class="file-media">
      <img
        v-if="preview.kind === 'image'"
        :key="url"
        :src="url"
        :alt="filename"
        referrerpolicy="no-referrer"
        @error="onMediaError"
      />
      <component
        :is="preview.kind"
        v-else
        ref="media"
        :key="url"
        :src="url"
        :aria-label="filename"
        controls
        playsinline
        preload="metadata"
        @error="onMediaError"
      />
    </div>
    <footer v-if="url && preview.kind !== 'error'" class="file-footer">
      <span v-if="preview.kind === 'text' && preview.truncated">{{ t('Showing the first 64 KB.') }}</span>
      <a class="file-action" :href="url" :download="filename">
        <IconCodexDownload /> {{ t('Download file') }}
      </a>
    </footer>
    <p v-if="copyError" class="file-copy-error" role="alert">{{ t('Could not copy to clipboard') }}</p>
    <ContextActionMenu
      v-if="contextMenu"
      :anchor="contextMenu.anchor"
      :items="contextMenu.items"
      @select="selectContextAction"
      @close="contextMenu = null"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { IconLoader2 } from '@tabler/icons-vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiFileAttachment } from '../../types/codex'
import ContextActionMenu from '../common/ContextActionMenu.vue'
import type { ContextMenuAnchor, ContextMenuItem } from '../common/contextActionMenu'
import { IconCodexAlert, IconCodexArrowRotateCcw, IconCodexCopy, IconCodexDocumentSearch, IconCodexDownload } from '../icons/codex'
import { attachmentContextAnchor, hasTextSelectionWithin, triggerDownload } from './attachmentContext'
import { attachmentFileUrl, loadAttachmentFile, type AttachmentFilePreview } from './attachmentFile'
import { copyText } from './threadConversationContext'
import { attachmentFileName } from './threadFileLinks'
import { useAttachmentCopy } from './useAttachmentCopy'

const props = defineProps<{ file: UiFileAttachment; cwd: string }>()
const { t } = useUiLanguage()
const filename = computed(() => attachmentFileName(props.file))
const url = computed(() => attachmentFileUrl(props.file.path, props.cwd))
const retryCount = ref(0)
const media = ref<HTMLMediaElement | null>(null)
const preview = shallowRef<AttachmentFilePreview | { kind: 'loading' | 'error' }>({ kind: 'loading' })
const contextMenu = shallowRef<{ anchor: ContextMenuAnchor; items: ContextMenuItem[] } | null>(null)
const { copyError, runCopy } = useAttachmentCopy(() => [props.file.path, props.file.label, props.cwd])

const contextItems = computed<ContextMenuItem[]>(() => [
  { id: 'copy-name', label: t('Copy file name'), icon: IconCodexCopy },
  { id: 'download', label: t('Download file'), icon: IconCodexDownload, disabled: !url.value || preview.value.kind === 'error' },
])

function onContextMenu(event: MouseEvent): void {
  const target = event.target
  if (event.defaultPrevented || !(target instanceof Node) || hasTextSelectionWithin(event.currentTarget as Node, event)) return
  if (target instanceof Element && target.closest('audio, video, input, textarea, select')) return
  const anchor = attachmentContextAnchor(event)
  if (!anchor) return
  event.preventDefault()
  event.stopPropagation()
  contextMenu.value = { anchor, items: contextItems.value }
}

function onContextKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented) return
  if (event.target instanceof Element && event.target.closest('audio, video, input, textarea, select, iframe')) return
  const anchor = attachmentContextAnchor(event)
  if (!anchor) return
  event.preventDefault()
  event.stopPropagation()
  contextMenu.value = { anchor, items: contextItems.value }
}

async function selectContextAction(id: string): Promise<void> {
  if (id === 'copy-name') await runCopy(() => copyText(filename.value))
  if (id === 'download' && url.value) triggerDownload(url.value, filename.value)
}

watch([url, retryCount], async ([path], _, onCleanup) => {
  const controller = new AbortController()
  contextMenu.value = null
  const { signal } = controller
  onCleanup(() => {
    controller.abort()
    if (!media.value) return
    media.value.pause()
    media.value.removeAttribute('src')
    media.value.load()
  })
  preview.value = { kind: 'loading' }
  try {
    const next = await loadAttachmentFile(path, signal)
    if (!signal.aborted) preview.value = next
  } catch {
    if (!signal.aborted) preview.value = { kind: 'error' }
  }
}, { immediate: true })

function onMediaError(event: Event): void {
  const element = event.target as HTMLImageElement | HTMLMediaElement
  if (!element.isConnected || element.getAttribute('src') !== url.value) return
  const mediaError = 'error' in element ? element.error : null
  preview.value = { kind: mediaError && mediaError.code >= MediaError.MEDIA_ERR_DECODE ? 'unsupported' : 'error' }
}
</script>

<style scoped>
@reference "tailwindcss";

.attachment-file { @apply flex min-h-0 min-w-0 flex-1 flex-col; }
.file-scroll { @apply min-h-0 flex-1 overflow-auto overscroll-contain px-5 py-4; }
.file-scroll pre {
  @apply m-0 whitespace-pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 4;
  font: var(--codex-code-font-size) / 1.65 var(--codex-code-font-family);
}
.file-state, .file-media { @apply flex min-h-0 min-w-0 flex-1 items-center justify-center p-5; }
.file-state, .empty-file { @apply text-sm; color: var(--codex-muted-text); }
.file-state { @apply flex-col gap-3 text-center; }
.file-state > svg { @apply size-6; }
.file-media > * { @apply max-h-full max-w-full object-contain; }
.file-media audio { @apply w-full; }
.file-document { @apply min-h-0 w-full flex-1 border-0; }
.file-footer {
  @apply flex shrink-0 items-center gap-2 border-t px-4 py-2 text-xs;
  color: var(--codex-muted-text);
  border-color: var(--codex-border);
}
.file-action {
  @apply inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-2 text-sm no-underline;
  color: var(--codex-text);
}
.file-footer .file-action { @apply ms-auto; }
.file-copy-error { @apply m-0 shrink-0 px-4 py-2 text-xs; color: var(--codex-change-removed); }
.file-action svg { @apply size-4; }
.file-action:hover { background: var(--codex-control-hover); }
.file-action:active { background: var(--codex-control-bg); }
.file-action:focus-visible, .file-scroll:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: -2px;
}
</style>
