<template>
  <li
    ref="row"
    class="thread-row-item thread-row"
    :data-active="active"
    :data-pinned="pinned"
    :data-menu-open="menuOpen"
    :data-project="project"
    @contextmenu="openMenu"
    @keydown="openMenu"
    @pointerdown="closePreview"
  >
    <button
      class="thread-main-button"
      type="button"
      :aria-current="active ? 'page' : undefined"
      :aria-describedby="previewVisible ? previewId : undefined"
      @pointerenter="onPointerEnter"
      @pointerleave="closePreview"
      @focus="onFocus"
      @blur="closePreview"
      @click="closePreview(); emit('select', thread.id)"
    >
      <span class="thread-row-status">
        <ThreadStatusIcon :thread="thread" />
      </span>
      <span class="thread-row-title">{{ thread.title }}</span>
      <template v-if="thread.hasWorktree">
        <IconCodexWorktree class="thread-row-worktree-icon" />
        <span class="sr-only">{{ t('Worktree thread') }}</span>
      </template>
      <span v-if="project || pinned" class="thread-row-time">{{ relativeTime }}</span>
    </button>
    <div class="thread-row-actions">
      <button
        class="thread-row-pin-button"
        type="button"
        :aria-label="pinLabel"
        :data-tooltip="pinLabel"
        @click="emit('pin', thread.id)"
      >
        <IconPinFilled v-if="pinned" aria-hidden="true" />
        <IconPin v-else aria-hidden="true" stroke="1.75" />
      </button>
      <button
        class="thread-row-archive-button"
        type="button"
        :aria-label="t('Archive thread')"
        :data-tooltip="t('Archive thread')"
        @click="emit('archive', thread.id, thread.title)"
      >
        <IconCodexArchive />
      </button>
    </div>
    <button
      class="thread-row-menu-button"
      type="button"
      aria-haspopup="menu"
      :aria-label="t('Thread actions')"
      :data-tooltip="menuOpen ? undefined : t('Thread actions')"
      :aria-expanded="menuOpen"
      @click="openMenu"
    >
      <IconCodexThreeDots />
    </button>
    <SidebarThreadPreview
      v-if="previewVisible && row && !menuOpen"
      :id="previewId"
      :anchor="row"
      :thread="thread"
      :project-name="projectName"
      :get-thread-reply="getThreadReply"
      :read-preview="readPreview"
      @close="closePreview"
    />
  </li>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import { IconPin, IconPinFilled } from '@tabler/icons-vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiThread } from '../../types/codex'
import { threadTimestamp } from '../../utils/threadOrder'
import type { ContextMenuAnchor } from '../common/contextActionMenu'
import { IconCodexArchive, IconCodexThreeDots, IconCodexWorktree } from '../icons/codex'
import { sidebarMenuAnchor } from './sidebarContextMenu'
import SidebarThreadPreview from './SidebarThreadPreview.vue'
import ThreadStatusIcon from './ThreadStatusIcon.vue'

const props = defineProps<{
  thread: UiThread
  active: boolean
  pinned: boolean
  menuTarget?: HTMLElement
  project?: boolean
  projectName?: string
  getThreadReply: (threadId: string) => string
  readPreview: (thread: UiThread) => Promise<string>
}>()

const emit = defineEmits<{
  select: [threadId: string]
  pin: [threadId: string]
  archive: [threadId: string, title: string]
  menu: [anchor: ContextMenuAnchor | null, threadId: string]
}>()

const { t } = useUiLanguage()
const pinLabel = computed(() => props.pinned ? t('Unpin thread') : t('Pin thread'))
const relativeTime = computed(() => {
  const minutes = Math.floor((Date.now() - threadTimestamp(props.thread)) / 60000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return minutes + 'm'
  if (minutes < 1440) return Math.floor(minutes / 60) + 'h'
  return Math.floor(minutes / 1440) + 'd'
})
const row = ref<HTMLElement | null>(null)
const menuOpen = computed(() => Boolean(props.menuTarget && row.value?.contains(props.menuTarget)))
const previewId = useId()
const previewVisible = ref(false)
let previewTimer: number | undefined

function closePreview(): void {
  window.clearTimeout(previewTimer)
  previewVisible.value = false
}

function schedulePreview(): void {
  if (menuOpen.value) return
  window.clearTimeout(previewTimer)
  previewTimer = window.setTimeout(() => {
    previewVisible.value = true
  }, 300)
}

function onPointerEnter(event: PointerEvent): void {
  if (event.pointerType !== 'touch' && !event.buttons) schedulePreview()
}

function onFocus(event: FocusEvent): void {
  if (event.target instanceof HTMLElement && event.target.matches(':focus-visible')) schedulePreview()
}

function openMenu(event: MouseEvent | KeyboardEvent): void {
  const anchor = sidebarMenuAnchor(event)
  if (!anchor) return
  closePreview()
  emit('menu', event.type === 'click' && menuOpen.value ? null : anchor, props.thread.id)
}

watch(() => props.thread.id, closePreview, { flush: 'sync' })
onBeforeUnmount(closePreview)
</script>

<style scoped>
@reference "tailwindcss";

.thread-row {
  @apply flex min-w-0 items-center rounded-[10px];
  color: var(--codex-text);
  block-size: var(--thread-row-height, 34px);
}

.thread-row:is([data-active='true'], [data-menu-open='true']) {
  background: var(--codex-control-hover);
}

.thread-main-button {
  @apply relative flex h-full min-w-0 flex-1 items-center gap-2 rounded-[inherit] px-2 text-left;
}

.thread-row-status {
  @apply flex size-4 shrink-0 items-center justify-center;
}

.thread-row-title {
  @apply min-w-0 flex-1 truncate select-none;
}

.thread-row-worktree-icon,
.thread-row-time {
  @apply shrink-0;
  color: var(--codex-muted-text);
  font-size: var(--codex-text-sm);
}

.thread-row-time {
  @apply whitespace-nowrap tabular-nums;
}

.thread-row-actions,
.thread-row-menu-button {
  @apply hidden shrink-0 items-center;
  color: var(--codex-activity-text);
}

.thread-row-actions {
  @apply me-1 gap-0.5;
}

.thread-row-actions button,
.thread-row-menu-button {
  @apply size-6 items-center justify-center rounded-md;
}

.thread-row-actions button {
  @apply flex;
}

.thread-row-actions button:hover,
.thread-row-menu-button:hover {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.thread-row-actions svg {
  @apply size-[15px];
}

.thread-row button:focus-visible {
  outline: 1px solid var(--codex-focus-ring);
  outline-offset: -1px;
}

@media (hover: hover) {
  .thread-row:is(:hover, :focus-within, [data-menu-open='true']) .thread-row-actions {
    display: flex;
  }

  .thread-row:is(:hover, :focus-within, [data-menu-open='true']) .thread-row-time {
    display: none;
  }
}

.thread-row:is(:focus-within, [data-menu-open='true']):not(:has(:focus:not(:focus-visible))) .thread-row-menu-button {
  display: flex;
}

@media (hover: none) {
  .thread-row-menu-button {
    display: flex;
    width: 34px;
    height: 100%;
  }
}
</style>
