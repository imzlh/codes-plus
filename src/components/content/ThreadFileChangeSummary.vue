<template>
  <template v-if="live && summary?.changes.length">
    <button
      ref="liveTrigger"
      type="button"
      class="file-change-summary-row is-live"
      :aria-label="[t('View changes'), liveLabel, ...liveCounts.map(part => t(part.label))].join(' · ')"
      :aria-controls="liveMenuId"
      :aria-expanded="liveMenuOpen"
      aria-haspopup="menu"
      @click="openLiveChanges"
      @pointerenter="onLivePointerEnter"
      @pointerleave="scheduleLiveMenuClose"
      @focusin="showLiveMenu"
      @focusout="onLiveTriggerFocusOut"
      @keydown.down.prevent="focusLiveMenu(false)"
      @keydown.up.prevent="focusLiveMenu(true)"
    >
      <span class="file-change-label">{{ liveLabel }}</span>
      <span v-for="part in liveCounts" :key="part.tone" :data-tone="part.tone" class="file-change-count">
        <template v-if="textAnimationsEnabled && part.tone !== 'neutral'">{{ part.label[0] }}<RollingNumber :value="part.label.slice(1)" /></template>
        <template v-else>{{ t(part.label) }}</template>
      </span>
    </button>
    <Teleport to="body">
      <div
        v-if="liveMenuOpen"
        :id="liveMenuId"
        ref="liveMenu"
        class="file-change-live-menu"
        role="menu"
        tabindex="-1"
        :style="liveMenuStyle"
        :aria-label="t('Changed files')"
        @pointerenter="cancelLiveMenuClose"
        @pointerleave="scheduleLiveMenuClose"
        @focusout="onLiveMenuFocusOut"
        @keydown="onLiveMenuKeydown"
      >
        <ul class="file-change-live-files">
          <li v-for="row in liveRows" :key="fileChangeKey(row.change)" class="file-change-live-file">
            <button
              type="button"
              role="menuitem"
              :aria-label="[row.path, '+' + row.change.addedLineCount, '-' + row.change.removedLineCount].join(' · ')"
              @click="openLiveFile(row.change)"
            >
              <span class="file-change-summary-name" :title="row.name">{{ row.name }}</span>
              <span class="file-change-summary-totals">
                <span data-tone="add">+{{ row.change.addedLineCount }}</span>
                <span data-tone="remove">-{{ row.change.removedLineCount }}</span>
              </span>
            </button>
          </li>
        </ul>
      </div>
    </Teleport>
  </template>
  <article v-else-if="summary?.changes.length" class="file-change-summary-card">
    <header class="file-change-summary-header">
      <button class="file-change-summary-main" type="button" :aria-label="[t('View changes'), title, '+' + totals.added, '-' + totals.removed].join(' · ')" aria-haspopup="dialog" @click="openChanges">
        <span class="file-change-summary-icon" aria-hidden="true">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round">
            <rect x="2.5" y="2" width="15" height="16" rx="2.75" />
            <path d="M7.5 7.5h5M10 5v5M7.5 13.5h5" />
          </svg>
        </span>
        <span class="file-change-summary-heading">
          <strong>{{ title }}</strong>
          <span class="file-change-summary-totals">
            <span data-tone="add">+{{ totals.added }}</span>
            <span data-tone="remove">-{{ totals.removed }}</span>
          </span>
          <span class="file-change-summary-hint" aria-hidden="true">{{ t('View changes') }} <IconCodexArrowTopRight /></span>
        </span>
      </button>
      <span v-if="undone" role="status" class="file-change-undone">{{ t('Undone') }}</span>
      <button
        v-else-if="canUndo"
        type="button"
        class="file-change-undo"
        :disabled="undoPending || turnRunning"
        :data-tooltip="turnRunning ? t('Wait for the current turn to finish before undoing it.') : t('Undo')"
        @click="undoChanges"
      >
        <span>{{ undoPending ? t('Undoing…') : t('Undo') }}</span>
        <IconCodexUndo aria-hidden="true" />
      </button>
      <button type="button" class="file-change-view" aria-haspopup="dialog" @click="openChanges">
        {{ t('View changes') }}
      </button>
    </header>
    <p v-if="undoError" class="file-change-undo-error" role="alert">{{ undoError }}</p>
    <div v-if="summary.changes.length > 1" class="file-change-summary-list">
      <button
        v-for="row in visibleRows"
        :key="fileChangeKey(row.change)"
        type="button"
        class="file-change-summary-file"
        :data-tooltip="row.path"
        aria-haspopup="dialog"
        @click="emit('open-diff', summary, row.change)"
      >
        <span class="file-change-summary-path">
          <span v-if="row.directory" class="file-change-summary-directory">{{ row.directory }}</span><span class="file-change-summary-name">{{ row.name }}</span>
        </span>
        <span class="file-change-summary-totals">
          <span data-tone="add">+{{ row.change.addedLineCount }}</span>
          <span data-tone="remove">-{{ row.change.removedLineCount }}</span>
        </span>
      </button>
      <button
        v-if="remaining > 0"
        type="button"
        class="file-change-summary-more"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        {{ expanded ? t('Show fewer files') : remaining === 1 ? t('Show 1 more file') : t('Show {count} more files', { count: remaining }) }}
        <IconCodexChevronRight aria-hidden="true" />
      </button>
    </div>
  </article>
</template>

<script setup lang="ts">
import { autoUpdate, flip, offset, shift, useFloating } from '@floating-ui/vue'
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import type { UiFileChange } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexArrowTopRight, IconCodexChevronRight, IconCodexUndo } from '../icons/codex'
import RollingNumber from './RollingNumber.vue'
import { getBasename } from './threadFileLinks'
import {
  displayFileChangePath,
  fileChangeKey,
  fileChangeSummaryLabel,
  fileChangeSummaryStatusParts,
  fileChangeSummaryTotals,
  type TurnFileChangeSummary,
} from './threadFileChanges'

const props = defineProps<{
  summary: TurnFileChangeSummary | null
  live?: boolean
  textAnimationsEnabled?: boolean
  cwd?: string
  readOnly?: boolean
  turnRunning?: boolean
  undoPending?: boolean
  undone?: boolean
  undoError?: string
}>()
const emit = defineEmits<{
  'open-diff': [summary: TurnFileChangeSummary, change?: UiFileChange]
  undo: [summary: TurnFileChangeSummary]
}>()

const { t } = useUiLanguage()
const expanded = ref(false)
const liveTrigger = ref<HTMLButtonElement | null>(null)
const liveMenu = ref<HTMLElement | null>(null)
const liveMenuOpen = ref(false)
const liveMenuSuppressed = ref(false)
const liveMenuId = 'file-change-live-menu-' + useId()
const liveMenuCloseTimer = ref<number | null>(null)
const { floatingStyles: liveMenuStyle } = useFloating(liveTrigger, liveMenu, {
  placement: 'top',
  strategy: 'fixed',
  whileElementsMounted: autoUpdate,
  middleware: [offset(4), flip({ padding: 8 }), shift({ padding: 8 })],
})
const previewCount = 3
const liveLabel = computed(() => fileChangeSummaryLabel(props.summary, t))
const liveCounts = computed(() => fileChangeSummaryStatusParts(props.summary))
const totals = computed(() => fileChangeSummaryTotals(props.summary))
const changes = computed(() => props.summary?.changes ?? [])
const remaining = computed(() => changes.value.length - previewCount)
const canUndo = computed(() => props.summary?.source === 'metadata' && props.summary.turnId && !props.readOnly)
const title = computed(() => {
  const [first] = changes.value
  if (changes.value.length === 1) return t('Edited {name}', { name: getBasename(first.movedToPath || first.path) })
  return t('Edited {count} files', { count: changes.value.length })
})
const visibleRows = computed(() => {
  const files = expanded.value ? changes.value : changes.value.slice(0, previewCount)
  return files.map(change => {
    const path = displayFileChangePath(change.movedToPath || change.path, props.cwd ?? '')
    const name = getBasename(path)
    return { change, path, name, directory: path.slice(0, -name.length) }
  })
})
const liveRows = computed(() => changes.value.map(change => {
  const path = displayFileChangePath(change.movedToPath || change.path, props.cwd ?? '')
  const name = getBasename(path)
  return { change, path, name, directory: path.slice(0, -name.length) }
}))

function cancelLiveMenuClose(): void {
  if (liveMenuCloseTimer.value !== null) {
    window.clearTimeout(liveMenuCloseTimer.value)
    liveMenuCloseTimer.value = null
  }
}

function showLiveMenu(): void {
  if (liveMenuSuppressed.value || !props.live || !changes.value.length) return
  cancelLiveMenuClose()
  liveMenuOpen.value = true
}

function onLivePointerEnter(): void {
  liveMenuSuppressed.value = false
  showLiveMenu()
}

function scheduleLiveMenuClose(): void {
  cancelLiveMenuClose()
  liveMenuCloseTimer.value = window.setTimeout(() => {
    liveMenuCloseTimer.value = null
    liveMenuOpen.value = false
  }, 100)
}

function isLiveMenuTarget(target: EventTarget | null): boolean {
  return target instanceof Node && (liveTrigger.value?.contains(target) === true || liveMenu.value?.contains(target) === true)
}

function onLiveTriggerFocusOut(event: FocusEvent): void {
  if (!isLiveMenuTarget(event.relatedTarget)) scheduleLiveMenuClose()
}

function onLiveMenuFocusOut(event: FocusEvent): void {
  if (!isLiveMenuTarget(event.relatedTarget)) scheduleLiveMenuClose()
}

function liveMenuButtons(): HTMLButtonElement[] {
  return Array.from(liveMenu.value?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]') ?? [])
}

function focusLiveMenu(last: boolean): void {
  liveMenuSuppressed.value = false
  showLiveMenu()
  void nextTick(() => {
    const buttons = liveMenuButtons()
    ;(last ? buttons.at(-1) : buttons[0])?.focus({ preventScroll: true })
  })
}

function onLiveMenuKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    liveMenuSuppressed.value = true
    liveMenuOpen.value = false
    liveTrigger.value?.focus({ preventScroll: true })
    return
  }
  const buttons = liveMenuButtons()
  const current = buttons.findIndex(button => button === document.activeElement)
  const next = event.key === 'Home' ? 0
    : event.key === 'End' ? buttons.length - 1
      : event.key === 'ArrowDown' ? (current + 1 + buttons.length) % buttons.length
        : event.key === 'ArrowUp' ? (current - 1 + buttons.length) % buttons.length : -1
  if (next < 0 || !buttons.length) return
  event.preventDefault()
  const button = buttons[next]
  button?.focus({ preventScroll: true })
  button?.scrollIntoView({ block: 'nearest' })
}

function openLiveChanges(): void {
  cancelLiveMenuClose()
  liveMenuSuppressed.value = false
  liveMenuOpen.value = false
  if (props.summary) emit('open-diff', props.summary)
}

function openLiveFile(change: UiFileChange): void {
  cancelLiveMenuClose()
  liveMenuOpen.value = false
  if (props.summary) emit('open-diff', props.summary, change)
}

function openChanges(): void {
  if (props.summary) emit('open-diff', props.summary, changes.value.length === 1 ? changes.value[0] : undefined)
}

function undoChanges(): void {
  if (props.summary && canUndo.value && !props.undoPending && !props.turnRunning) emit('undo', props.summary)
}

watch(() => props.live, (live) => {
  if (!live) liveMenuOpen.value = false
})

onBeforeUnmount(() => {
  cancelLiveMenuClose()
})
</script>

<style scoped>
@reference "tailwindcss";

.file-change-summary-card {
  @apply w-full min-w-0 overflow-hidden border;
  container-type: inline-size;
  border-radius: var(--codex-radius-lg);
  border-color: var(--codex-file-summary-border);
  color: var(--codex-text);
  background: color-mix(in srgb, var(--codex-surface) 40%, var(--codex-subtle-surface));
  font-size: var(--codex-chat-font-size);
  line-height: 1.5;
}

.file-change-summary-header { @apply flex min-w-0 items-center gap-2 p-3; }
.file-change-summary-main { @apply flex min-w-0 flex-1 items-center gap-2.5 text-left; }
.file-change-summary-icon {
  @apply flex size-10 shrink-0 items-center justify-center;
  border-radius: var(--codex-radius-lg);
  background-color: var(--codex-surface-under);
  color: var(--codex-muted-text);
}
.file-change-summary-icon svg { @apply size-5; }
.file-change-summary-heading { @apply flex min-w-0 flex-col gap-1; }
.file-change-summary-heading strong { @apply truncate font-medium; }
.file-change-summary-heading .file-change-summary-totals,
.file-change-summary-hint {
  @apply h-4;
  font-size: calc(var(--codex-chat-font-size) - 1px);
}
.file-change-summary-hint { @apply hidden items-center gap-1 whitespace-nowrap; color: var(--codex-muted-text); }
.file-change-summary-hint svg { @apply size-4; }
.file-change-summary-header:focus-within .file-change-summary-totals { display: none; }
.file-change-summary-header:focus-within .file-change-summary-hint { display: inline-flex; }
.file-change-summary-totals { @apply inline-flex shrink-0 items-center gap-1 leading-none tracking-tight tabular-nums; }
[data-tone='add'] { color: var(--codex-change-added); }
[data-tone='remove'] { color: var(--codex-change-removed); }

.file-change-summary-card button { @apply cursor-pointer disabled:cursor-default disabled:opacity-50; }
.file-change-undo,
.file-change-view,
.file-change-undone {
  @apply flex min-h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap px-2;
  border-radius: var(--codex-radius-lg);
  font-size: calc(var(--codex-ui-font-size) - 1px);
}
.file-change-undo svg { @apply size-3.5; }
.file-change-undone { color: var(--codex-muted-text); }
.file-change-view {
  @apply border;
  border-color: var(--codex-file-summary-border);
  background: var(--codex-muted-surface);
}
.file-change-summary-list { @apply flex min-w-0 flex-col border-t; border-color: var(--codex-file-row-border); }
.file-change-summary-file,
.file-change-summary-more {
  @apply flex min-h-9 w-full min-w-0 items-center gap-2 px-3 text-left;
}
.file-change-summary-file {
  @apply justify-between;
  background: color-mix(in srgb, var(--codex-surface) 60%, transparent);
}
.file-change-summary-path { @apply flex min-w-0; }
.file-change-summary-directory { @apply truncate; color: var(--codex-muted-text); }
.file-change-summary-name { @apply max-w-full shrink-0 truncate; }
.file-change-summary-more svg { @apply size-3.5; }
.file-change-summary-more[aria-expanded='true'] svg { transform: rotate(180deg); }
.file-change-undo-error {
  @apply m-0 border-t px-3 py-2;
  overflow-wrap: anywhere;
  border-color: var(--codex-file-row-border);
  color: var(--codex-change-removed);
}
.file-change-summary-row {
  @apply inline-flex min-w-0 max-w-full shrink-0 cursor-pointer items-center gap-1 self-start border-0 bg-transparent p-0 text-left;
  color: var(--codex-muted-text);
  font-size: var(--codex-chat-font-size);
  line-height: calc(var(--codex-chat-font-size) + 8px);
}
.file-change-summary-row.is-live {
  border-radius: var(--codex-radius-sm);
  min-height: 28px;
  padding-inline: 4px;
}
.file-change-label { @apply min-w-0 truncate; }
.file-change-count {
  @apply inline-flex shrink-0 items-baseline gap-1 leading-none tracking-tight tabular-nums;
}
.file-change-summary-row:hover,
.file-change-summary-row:focus-visible { color: var(--codex-text); }
.file-change-live-menu {
  @apply z-50 min-w-64 max-w-[min(26rem,calc(100vw-16px))] overflow-hidden border shadow-xl;
  border-radius: var(--codex-radius-md);
  border-color: var(--codex-border-heavy);
  background: var(--codex-elevated-surface);
  color: var(--codex-text);
  box-shadow: var(--codex-shadow), 0 12px 32px rgb(0 0 0 / 16%);
}
.file-change-live-files {
  @apply m-0 flex max-h-72 list-none flex-col gap-2 overflow-y-auto overscroll-contain p-1;
  scrollbar-width: thin;
  scrollbar-color: var(--codex-scrollbar-thumb) transparent;
}
.file-change-live-file { @apply m-0 min-w-0; }
.file-change-live-file > button {
  @apply flex min-h-8 w-full min-w-0 cursor-pointer items-center justify-between gap-4 rounded-sm px-3 py-1.5 text-left;
  font-size: var(--codex-chat-font-size);
  line-height: 1.5;
}
.file-change-live-file > button:hover,
.file-change-live-file > button:focus-visible { background: var(--codex-control-hover); outline: none; }
.file-change-summary-card button:focus-visible,
.file-change-summary-row:focus-visible { outline: 2px solid var(--codex-focus-ring); outline-offset: -2px; }

@media (hover: hover) {
  .file-change-summary-header:hover .file-change-summary-totals { display: none; }
  .file-change-summary-header:hover .file-change-summary-hint { display: inline-flex; }
  .file-change-summary-header:hover { background: color-mix(in srgb, var(--codex-control-hover) 30%, transparent); }
  .file-change-summary-file:hover,
  .file-change-summary-more:hover,
  .file-change-view:hover,
  .file-change-undo:hover:not(:disabled) { background: var(--codex-control-hover); }
}
@container (max-width: 360px) {
  .file-change-summary-header { @apply gap-1 p-2; }
  .file-change-summary-icon { @apply hidden; }
  .file-change-view,
  .file-change-undo,
  .file-change-undone { @apply px-1.5; }
}
@container (max-width: 245px) {
  .file-change-summary-header { @apply flex-wrap; }
  .file-change-summary-main { @apply basis-full; }
}
</style>
