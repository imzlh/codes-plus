<template>
  <template v-if="live && summary?.changes.length">
    <button
      ref="liveTrigger"
      type="button"
      class="file-change-summary-row is-live"
      data-context-menu-surface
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
      @contextmenu="openContextMenu"
      @keydown="openContextMenu"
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
        data-context-menu-surface
        role="menu"
        tabindex="-1"
        :style="liveMenuStyle"
        :aria-label="t('Changed files')"
        @pointerenter="cancelLiveMenuClose"
        @pointerleave="scheduleLiveMenuClose"
        @focusout="onLiveMenuFocusOut"
        @contextmenu="openContextMenu"
        @keydown="onLiveMenuKeydown"
      >
        <ul class="file-change-live-files">
          <li v-for="row in liveRows" :key="fileChangeKey(row.change)" class="file-change-live-file">
            <button
              type="button"
              role="menuitem"
              :aria-label="[row.path, '+' + row.change.addedLineCount, '-' + row.change.removedLineCount].join(' · ')"
              @contextmenu="openContextMenu($event, row.change)"
              @keydown="openContextMenu($event, row.change)"
              @click="openLiveFile(row.change)"
            >
              <span class="file-change-summary-name" :data-tooltip="row.path">{{ row.name }}</span>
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
  <div
    v-else-if="summary?.changes.length"
    class="file-change-summary-footer"
    data-context-menu-surface
    @contextmenu="openContextMenu"
    @keydown="openContextMenu"
  >
    <button
      type="button"
      class="file-change-summary-row file-change-summary-row--completed"
      :aria-label="[t('View changes'), title, '+' + totals.added, '-' + totals.removed].join(' · ')"
      aria-haspopup="dialog"
      @click="openChanges"
    >
      <span class="file-change-label" :data-tooltip="singlePath">{{ title }}</span>
      <span class="file-change-summary-totals">
        <span data-tone="add">+{{ totals.added }}</span>
        <span data-tone="remove">-{{ totals.removed }}</span>
      </span>
      <span class="file-change-summary-hint" aria-hidden="true">{{ t('View changes') }} <IconCodexArrowTopRight /></span>
    </button>
    <button
      v-if="canUndo"
      type="button"
      class="file-change-undo"
      :disabled="actionPending || turnRunning"
      :data-tooltip="actionPending ? actionPendingLabel : turnRunning ? t(undone ? 'Wait for the current turn to finish before reapplying it.' : 'Wait for the current turn to finish before undoing it.') : actionLabel"
      @click="runAction"
    >
      <span>{{ actionPending ? actionPendingLabel : actionLabel }}</span>
      <IconCodexArrowRotateCcw v-if="undone" aria-hidden="true" />
      <IconCodexUndo v-else aria-hidden="true" />
    </button>
    <p v-if="undoError" class="file-change-undo-error" role="alert">{{ undoError }}</p>
  </div>
  <p v-if="contextStatus" class="file-change-context-status" :role="contextStatusFailed ? 'alert' : 'status'">
    {{ contextStatus }}
    <button type="button" :aria-label="t('Close')" @click="dismissContextStatus"><IconCodexX /></button>
  </p>
  <ContextActionMenu
    v-if="contextMenu"
    :anchor="contextMenu.anchor"
    :items="contextItems"
    @select="selectContextAction"
    @close="contextMenu = null"
  />
</template>

<script setup lang="ts">
import { autoUpdate, flip, offset, shift, useFloating } from '@floating-ui/vue'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import type { UiFileChange } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexArrowRotateCcw, IconCodexArrowTopRight, IconCodexCopy, IconCodexEdit, IconCodexUndo, IconCodexX } from '../icons/codex'
import ContextActionMenu from '../common/ContextActionMenu.vue'
import type { ContextMenuAnchor, ContextMenuItem } from '../common/contextActionMenu'
import { copyText } from './threadConversationContext'
import { diffContextAnchor, diffContextPaths, selectedDiffContextText } from './threadDiffContext'
import RollingNumber from './RollingNumber.vue'
import { getBasename } from './threadFileLinks'
import {
  displayFileChangePath,
  buildFileChangeCopyText,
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
  reapplyPending?: boolean
  undone?: boolean
  undoError?: string
}>()
const emit = defineEmits<{
  'open-diff': [summary: TurnFileChangeSummary, change?: UiFileChange]
  undo: [summary: TurnFileChangeSummary]
  reapply: [summary: TurnFileChangeSummary]
}>()

const { t, uiLanguage } = useUiLanguage()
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
const liveLabel = computed(() => fileChangeSummaryLabel(props.summary, t))
const liveCounts = computed(() => fileChangeSummaryStatusParts(props.summary))
const totals = computed(() => fileChangeSummaryTotals(props.summary))
const changes = computed(() => props.summary?.changes ?? [])
const canUndo = computed(() => props.summary?.source === 'metadata' && props.summary.turnId && !props.readOnly)
const actionPending = computed(() => Boolean(props.undoPending || props.reapplyPending))
const actionLabel = computed(() => props.undone ? t('Reapply') : t('Undo'))
const actionPendingLabel = computed(() => props.undone ? t('Reapplying…') : t('Undoing…'))
const singlePath = computed(() => changes.value.length === 1 ? changePath(changes.value[0]) : undefined)
const title = computed(() => singlePath.value
  ? t('Edited {name}', { name: getBasename(singlePath.value) })
  : t('Edited {count} files', { count: changes.value.length }))
const liveRows = computed(() => changes.value.map(change => {
  const path = changePath(change)
  return { change, path, name: getBasename(path) }
}))
const contextMenu = shallowRef<{ anchor: ContextMenuAnchor; fileKey: string | null; selection: string } | null>(null)
const contextStatus = ref('')
const contextStatusFailed = ref(false)
let contextRevision = 0
const contextChange = computed(() => changes.value.find(change => fileChangeKey(change) === contextMenu.value?.fileKey))
const contextItems = computed<ContextMenuItem[]>(() => {
  const menu = contextMenu.value
  if (!menu || !props.summary) return []
  const change = contextChange.value
  const items: ContextMenuItem[] = []
  if (menu.selection) items.push({ id: 'copy-selection', label: t('Copy selection'), icon: IconCodexCopy })
  items.push({ id: 'view-changes', label: t('View changes'), icon: IconCodexEdit, dividerBefore: items.length > 0 })
  const target = change ?? (changes.value.length === 1 ? changes.value[0] : null)
  if (target) {
    const paths = diffContextPaths(target, props.cwd ?? '')
    items.push(
      { id: 'copy-absolute-path', label: t('Copy absolute path'), icon: IconCodexCopy, dividerBefore: true, disabled: !paths.browse },
      { id: 'copy-relative-path', label: t('Copy relative path'), icon: IconCodexCopy, disabled: paths.relative === null },
    )
  } else items.push({ id: 'copy-paths', label: t('Copy file paths'), icon: IconCodexCopy, dividerBefore: true })
  items.push({ id: 'copy-summary', label: t('Copy change summary'), icon: IconCodexCopy })
  if (canUndo.value && !change) items.push({
    id: props.undone ? 'reapply' : 'undo', label: actionPending.value ? actionPendingLabel.value : actionLabel.value,
    icon: props.undone ? IconCodexArrowRotateCcw : IconCodexUndo, dividerBefore: true,
    disabled: actionPending.value || props.turnRunning,
  })
  return items
})

function openContextMenu(event: MouseEvent | KeyboardEvent, change?: UiFileChange): void {
  const anchor = diffContextAnchor(event)
  if (!anchor || !props.summary?.changes.length) return
  event.preventDefault()
  event.stopPropagation()
  contextRevision++
  contextStatus.value = ''
  cancelLiveMenuClose()
  const scope = event.currentTarget instanceof HTMLElement ? event.currentTarget : anchor.target
  contextMenu.value = {
    anchor, fileKey: change ? fileChangeKey(change) : null,
    selection: selectedDiffContextText(scope, anchor, event instanceof KeyboardEvent),
  }
}

async function selectContextAction(id: string): Promise<void> {
  const menu = contextMenu.value
  const summary = props.summary
  const item = contextItems.value.find(candidate => candidate.id === id)
  if (!menu || !summary || !menu.anchor.target.isConnected || !item || item.disabled) return
  const change = contextChange.value
  const target = change ?? (changes.value.length === 1 ? changes.value[0] : null)
  if (id === 'view-changes') {
    cancelLiveMenuClose()
    // Keep a clicked live-row target until the owned context menu dispatches.
    liveMenuSuppressed.value = true
    liveMenuOpen.value = false
    emit('open-diff', summary, change ?? undefined)
    return
  }
  if (id === 'undo' || id === 'reapply') return runAction()
  const paths = target && diffContextPaths(target, props.cwd ?? '')
  const text = id === 'copy-selection' ? menu.selection
    : id === 'copy-absolute-path' ? paths?.absolute
      : id === 'copy-relative-path' ? paths?.relative
        : id === 'copy-paths' ? changes.value.map(file => diffContextPaths(file, props.cwd ?? '').absolute).join('\n')
          : id === 'copy-summary' ? buildFileChangeCopyText(change ? { ...summary, changes: [change] } : summary, props.cwd ?? '') : ''
  if (!text) return
  const revision = ++contextRevision
  try {
    const copied = await copyText(text)
    if (revision !== contextRevision) return
    contextStatusFailed.value = !copied
    contextStatus.value = t(copied ? 'Copied' : 'Could not copy. Try again or use the keyboard shortcut.')
  } catch {
    if (revision === contextRevision) {
      contextStatusFailed.value = true
      contextStatus.value = t('Could not copy. Try again or use the keyboard shortcut.')
    }
  }
}

function resetContext(): void {
  contextMenu.value = null
  dismissContextStatus()
}

function dismissContextStatus(): void {
  contextRevision++
  contextStatus.value = ''
}

watch([uiLanguage, () => props.cwd, () => props.readOnly, () => props.summary?.turnId], resetContext)
watch([() => props.summary, contextChange], ([summary, change]) => {
  if (!summary || (contextMenu.value?.fileKey && !change)) resetContext()
})

function changePath(change: UiFileChange): string {
  return displayFileChangePath(change.movedToPath || change.path, props.cwd ?? '')
}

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
  if (contextMenu.value) return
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
  if (contextMenu.value) return
  if (!isLiveMenuTarget(event.relatedTarget)) scheduleLiveMenuClose()
}

function onLiveMenuFocusOut(event: FocusEvent): void {
  if (contextMenu.value) return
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
  openContextMenu(event)
  if (event.defaultPrevented) return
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

function runAction(): void {
  if (!props.summary || !canUndo.value || actionPending.value || props.turnRunning) return
  if (props.undone) emit('reapply', props.summary)
  else emit('undo', props.summary)
}

watch(() => props.live, (live) => {
  if (!live) liveMenuOpen.value = false
})

onBeforeUnmount(() => {
  cancelLiveMenuClose()
  resetContext()
})
</script>

<style scoped>
@reference "tailwindcss";

.file-change-summary-footer {
  @apply grid min-w-0 max-w-full items-center gap-x-2 gap-y-1;
  grid-template-columns: minmax(0, max-content) auto;
}
.file-change-summary-hint { @apply hidden items-center gap-1 whitespace-nowrap; font-size: calc(var(--codex-chat-font-size) - 1px); color: var(--codex-muted-text); }
.file-change-summary-hint svg { @apply size-4; }
.file-change-summary-totals { @apply inline-flex shrink-0 items-center gap-1 leading-none tracking-tight tabular-nums; }
[data-tone='add'] { color: var(--codex-change-added); }
[data-tone='remove'] { color: var(--codex-change-removed); }

.file-change-undo,
.file-change-undone {
  @apply flex min-h-7 shrink-0 items-center justify-center gap-1 whitespace-nowrap px-2;
  border-radius: var(--codex-radius-lg);
  font-size: calc(var(--codex-ui-font-size) - 1px);
}
.file-change-undo svg { @apply size-3.5; }
.file-change-undo { @apply cursor-pointer disabled:cursor-default disabled:opacity-50; }
.file-change-undone { color: var(--codex-muted-text); }
.file-change-undo-error {
  @apply col-span-full m-0 min-w-0 text-xs;
  overflow-wrap: anywhere;
  color: var(--codex-change-removed);
}
.file-change-context-status { @apply m-0 flex items-center gap-2 py-1 text-xs; color: var(--codex-muted-text); }
.file-change-context-status[role='alert'] { color: var(--codex-change-removed); }
.file-change-context-status button { @apply flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm; }
.file-change-context-status button:hover { background: var(--codex-control-hover); }
.file-change-context-status button svg { @apply size-3; }
.file-change-summary-row {
  @apply min-h-7 min-w-0 max-w-full cursor-pointer items-center gap-1 self-start border-0 bg-transparent p-0 text-left;
  color: var(--codex-muted-text);
  font-size: var(--codex-chat-font-size);
  line-height: calc(var(--codex-chat-font-size) + 8px);
}
.file-change-summary-row.is-live {
  @apply inline-flex;
  border-radius: var(--codex-radius-sm);
  padding-inline: 4px;
}
.file-change-summary-name,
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
.file-change-undo:focus-visible,
.file-change-summary-row:focus-visible { outline: 2px solid var(--codex-focus-ring); outline-offset: -2px; }

.file-change-summary-row--completed {
  @apply grid;
  grid-template-columns: minmax(0, 1fr) max-content;
}
.file-change-summary-row--completed .file-change-label { @apply font-medium; }

@media (hover: hover) {
  .file-change-summary-row--completed .file-change-summary-totals,
  .file-change-summary-hint { grid-area: 1 / 2; }
  .file-change-summary-hint { @apply invisible inline-flex; }
  .file-change-summary-row--completed:is(:hover, :focus-visible) .file-change-summary-totals { visibility: hidden; }
  .file-change-summary-row--completed:is(:hover, :focus-visible) .file-change-summary-hint { visibility: visible; }
  .file-change-undo:hover:not(:disabled) { background: var(--codex-control-hover); }
}
</style>
