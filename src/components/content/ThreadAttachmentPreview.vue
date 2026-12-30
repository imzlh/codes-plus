<template>
  <FloatingDetailDialog
    class="attachment-preview"
    style="--detail-width: clamp(560px, 51vw, 820px)"
    :aria-label="t('Attachment preview')"
    @close="emit('close')"
    @keydown.stop="onKeydown"
    @contextmenu="onContextMenu"
    @focusout="restoreFocus"
  >
    <header ref="header" class="attachment-header" tabindex="-1" autofocus>
      <h2 aria-live="polite" :data-tooltip="name">{{ name }}</h2>
      <template v-if="count > 1">
        <button
          type="button"
          :aria-label="t('Previous attachment')"
          :data-tooltip="t('Previous attachment')"
          data-tooltip-shortcut="←"
          :disabled="index === 0"
          @click="move(-1)"
        >
          <IconCodexChevronRight class="rotate-180" />
        </button>
        <span class="attachment-count" aria-live="polite">{{ index + 1 }} / {{ count }}</span>
        <button
          type="button"
          :aria-label="t('Next attachment')"
          :data-tooltip="t('Next attachment')"
          data-tooltip-shortcut="→"
          :disabled="index === count - 1"
          @click="move(1)"
        >
          <IconCodexChevronRight />
        </button>
      </template>
      <button type="button" :aria-label="t('Close')" :data-tooltip="t('Close')" @click="emit('close')">
        <IconCodexX />
      </button>
    </header>
    <ThreadAttachmentFile v-if="file" :key="index" :file="file" :cwd="cwd" />
    <template v-else>
      <div
        ref="stage"
        class="attachment-stage"
        :class="{ zoomed: zoomWidth }"
        :tabindex="zoomWidth ? 0 : undefined"
        @contextmenu="onContextMenu"
        @touchstart.passive="onTouchStart"
        @touchend.passive="onTouchEnd"
        @touchcancel.passive="cancelSwipe"
      >
        <div v-if="status === 'failed'" class="attachment-error" role="alert">
          {{ t('Image failed to load') }}
          <button type="button" @click="retry"><IconCodexArrowRotateCcw /> {{ t('Retry') }}</button>
        </div>
        <template v-else>
          <IconLoader2 v-if="status === 'loading'" role="status" :aria-label="t('Loading image…')" class="attachment-loader" />
          <img
            v-if="source"
            :key="source"
            ref="image"
            :src="source"
            :alt="name"
            :style="{ width: zoomWidth ? zoomWidth + 'px' : undefined }"
            :class="{ invisible: status === 'loading' }"
            referrerpolicy="no-referrer"
            draggable="false"
            @load="settle"
            @error="settle"
            @click="toggleZoom"
          />
        </template>
      </div>
      <footer v-if="status === 'ready' && image" class="attachment-tools">
        <span>{{ image.naturalWidth }} × {{ image.naturalHeight }}</span>
        <button type="button" :aria-label="zoomLabel" :data-tooltip="zoomLabel" @click="toggleZoom()">
          <IconZoomOut v-if="zoomWidth" />
          <IconZoomIn v-else />
        </button>
        <a
          v-if="downloadable"
          :href="source"
          :download="name"
          :aria-label="t('Download image')"
          :data-tooltip="t('Download image')"
        >
          <IconCodexDownload />
        </a>
      </footer>
    </template>
    <p v-if="copyError" class="attachment-copy-error" role="alert">{{ t('Could not copy to clipboard') }}</p>
    <ContextActionMenu
      v-if="contextMenu"
      :anchor="contextMenu.anchor"
      :items="contextMenu.items"
      @select="selectContextAction"
      @close="contextMenu = null"
    />
  </FloatingDetailDialog>
</template>

<script setup lang="ts">
import { IconLoader2, IconZoomIn, IconZoomOut } from '@tabler/icons-vue'
import { computed, nextTick, ref, watch } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { getPathLeafName } from '../../pathUtils'
import type { UiFileAttachment, UiMessageImage } from '../../types/codex'
import { normalizeFileUrlToPath } from '../../utils/imageUrls'
import ContextActionMenu from '../common/ContextActionMenu.vue'
import type { ContextMenuAnchor, ContextMenuItem } from '../common/contextActionMenu'
import { IconCodexArrowRotateCcw, IconCodexChevronRight, IconCodexCopy, IconCodexDownload, IconCodexX } from '../icons/codex'
import FloatingDetailDialog from './FloatingDetailDialog.vue'
import ThreadAttachmentFile from './ThreadAttachmentFile.vue'
import { attachmentContextAnchor, copyImage, hasTextSelectionWithin, imageSourceName, isDownloadableImageSource, triggerDownload } from './attachmentContext'
import { attachmentFileUrl } from './attachmentFileUrl'
import { copyText } from './threadConversationContext'
import { attachmentFileName } from './threadFileLinks'
import { useThreadImageSource, type ThreadImageOwner } from './useThreadImageSource'
import { useAttachmentCopy } from './useAttachmentCopy'

const props = defineProps<{
  images: UiMessageImage[]
  files: UiFileAttachment[]
  owner?: ThreadImageOwner
  initialIndex: number
  cwd: string
}>()
const emit = defineEmits<{ close: [] }>()
const { t } = useUiLanguage()
const header = ref<HTMLElement | null>(null)
const stage = ref<HTMLDivElement | null>(null)
const image = ref<HTMLImageElement | null>(null)
const index = ref(props.initialIndex)
const count = computed(() => props.images.length + props.files.length)
const file = computed(() => props.files[index.value - props.images.length])
const { source, status, retry, settle } = useThreadImageSource(() => props.images[index.value], () => props.owner)
const zoomWidth = ref(0)
const contextMenu = ref<{ anchor: ContextMenuAnchor; items: ContextMenuItem[] } | null>(null)
const attachmentIdentity = computed(() => [
  index.value, props.images[index.value], source.value, file.value?.path,
  props.owner?.threadId, props.owner?.turnId, props.owner?.itemId, props.owner?.kind,
])
const { copyError, runCopy } = useAttachmentCopy(() => attachmentIdentity.value)
watch(attachmentIdentity, () => { contextMenu.value = null }, { flush: 'sync' })
const zoomLabel = computed(() => t(zoomWidth.value ? 'Zoom out' : 'Zoom in'))
const downloadable = computed(() => isDownloadableImageSource(source.value))
const name = computed(() => {
  if (file.value) return attachmentFileName(file.value)
  if (source.value.startsWith('/codex-local-image?')) {
    const path = new URLSearchParams(source.value.slice(source.value.indexOf('?'))).get('path')
    const leaf = getPathLeafName(normalizeFileUrlToPath(path ?? ''))
    if (leaf && !leaf.startsWith('inline-image-')) return leaf
  }
  return t('Image {index}', { index: index.value + 1 })
})
const contextItems = computed<ContextMenuItem[]>(() => file.value
  ? [
      { id: 'copy-name', label: t('Copy file name'), icon: IconCodexCopy },
      { id: 'download-file', label: t('Download file'), icon: IconCodexDownload, disabled: !attachmentFileUrl(file.value.path, props.cwd) },
    ]
  : [
      { id: 'copy-image', label: t('Copy image'), icon: IconCodexCopy, disabled: status.value !== 'ready' },
      { id: 'download-image', label: t('Download image'), icon: IconCodexDownload, disabled: status.value !== 'ready' || !downloadable.value },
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

async function selectContextAction(id: string): Promise<void> {
  if (id === 'copy-name' && file.value) await runCopy(() => copyText(name.value))
  if (id === 'download-file' && file.value) triggerDownload(attachmentFileUrl(file.value.path, props.cwd), name.value)
  if (id === 'copy-image' && !file.value && status.value === 'ready') {
    await runCopy(signal => copyImage(source.value, signal))
  }
  if (id === 'download-image' && !file.value && downloadable.value) {
    triggerDownload(source.value, imageSourceName(source.value, name.value))
  }
}

function move(delta: number): void {
  const next = index.value + delta
  if (next < 0 || next >= count.value) return
  zoomWidth.value = 0
  index.value = next
}

async function restoreFocus(event: FocusEvent): Promise<void> {
  if (event.relatedTarget) return
  await nextTick()
  if (document.activeElement === document.body) header.value?.focus({ preventScroll: true })
}

function onKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented) return
  if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))
    && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing
    && !(event.target instanceof Element && event.target.closest('audio, video, input, textarea, select, iframe'))) {
    const anchor = attachmentContextAnchor(event)
    if (anchor) {
      event.preventDefault()
      contextMenu.value = { anchor, items: contextItems.value }
    }
    return
  }
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return
  if (event.target instanceof HTMLMediaElement || (zoomWidth.value && event.target === stage.value)) return
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  move(event.key === 'ArrowLeft' ? -1 : 1)
}

let touchStart: Touch | undefined

function onTouchStart(event: TouchEvent): void {
  touchStart = !zoomWidth.value && event.touches.length === 1 ? event.touches[0] : undefined
}

function cancelSwipe(): void {
  touchStart = undefined
}

function onTouchEnd(event: TouchEvent): void {
  const start = touchStart
  cancelSwipe()
  const end = event.changedTouches[0]
  if (!start || !end || start.identifier !== end.identifier || event.touches.length || zoomWidth.value) return
  const horizontal = end.clientX - start.clientX
  const vertical = end.clientY - start.clientY
  if (Math.abs(horizontal) > Math.max(48, Math.abs(vertical))) move(horizontal < 0 ? 1 : -1)
}

async function toggleZoom(event?: MouseEvent): Promise<void> {
  const target = image.value
  const container = stage.value
  if (!target || !container || status.value !== 'ready') return
  if (zoomWidth.value) {
    zoomWidth.value = 0
    return
  }
  const horizontal = event ? event.offsetX / target.width : 0.5
  const vertical = event ? event.offsetY / target.height : 0.5
  zoomWidth.value = Math.max(target.naturalWidth, target.width * 2)
  await nextTick()
  container.scrollLeft = target.width * horizontal - container.clientWidth / 2
  container.scrollTop = target.height * vertical - container.clientHeight / 2
}
</script>

<style scoped>
@reference "tailwindcss";

.attachment-header, .attachment-tools {
  @apply flex min-w-0 shrink-0 items-center gap-1 py-2 pe-2 ps-4 text-xs outline-none;
  color: var(--codex-muted-text);
}
.attachment-header { border-bottom: 1px solid var(--codex-border); }
.attachment-header h2 {
  @apply m-0 min-w-0 flex-1 truncate font-medium;
  color: var(--codex-text);
  font-size: var(--codex-ui-font-size);
}
.attachment-count { @apply whitespace-nowrap tabular-nums; }
.attachment-tools { border-top: 1px solid var(--codex-border); }
.attachment-tools span { @apply me-auto tabular-nums; }
.attachment-header button, .attachment-tools button, .attachment-tools a, .attachment-error button {
  @apply inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent p-0 disabled:cursor-default disabled:opacity-40;
  color: inherit;
}
.attachment-header svg, .attachment-tools svg, .attachment-error svg { @apply size-[18px]; }
.attachment-header button:enabled:hover, .attachment-tools :is(button, a):hover, .attachment-error button:hover {
  color: var(--codex-text);
  background: var(--codex-control-hover);
}
.attachment-preview :is(button, a, .attachment-stage):focus-visible {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: -2px;
}
.attachment-stage {
  @apply relative flex min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain;
  background: var(--codex-subtle-surface);
  color: var(--codex-muted-text);
}
.attachment-stage img { @apply m-auto block h-auto max-h-full w-auto max-w-full flex-none cursor-zoom-in; }
.attachment-stage.zoomed img { @apply max-h-none max-w-none cursor-zoom-out; }
.attachment-loader { @apply absolute inset-0 m-auto size-6 motion-safe:animate-spin; }
.attachment-error { @apply m-auto flex flex-col items-center gap-2 text-sm; }
.attachment-error button { @apply w-auto gap-1.5 px-3; color: var(--codex-text); }
.attachment-copy-error {
  @apply m-0 shrink-0 px-4 py-2 text-xs;
  color: var(--codex-change-removed);
}

@media (pointer: coarse) {
  .attachment-header button, .attachment-tools button, .attachment-tools a { @apply size-10; }
}
</style>
