<template>
  <FloatingDetailDialog
    class="diff-viewer-shell"
    style="--detail-width: clamp(560px, 51vw, 820px)"
    :aria-label="title"
    data-context-menu-surface
    @contextmenu="openContextMenu"
    @keydown="openContextMenu"
    @close="emit('close')"
  >
    <header class="diff-header">
      <div class="diff-title">
        <IconFileDiff aria-hidden="true" />
        <h2>{{ title }}</h2>
        <span v-if="scopeLabel" class="diff-scope">{{ scopeLabel }}</span>
        <span class="diff-stats">
          <span class="added">+{{ totals.added }}</span>
          <span class="removed">-{{ totals.removed }}</span>
        </span>
        <button type="button" class="diff-action diff-viewer-close" autofocus :aria-label="t('Close diff viewer')" @click="emit('close')">
          <IconCodexX />
        </button>
      </div>
      <div class="diff-tools">
        <label v-if="files.length > 1" class="diff-jump" :data-tooltip="t('Jump to file')">
          {{ fileCountLabel }}
          <IconCodexChevronRight />
          <select :aria-label="t('Jump to file')" @change="onJump">
            <option disabled selected value="">{{ t('Jump to file') }}</option>
            <option v-for="(file, index) in files" :key="file.key" :value="index">{{ file.path }}</option>
          </select>
        </label>
        <span v-else>{{ fileCountLabel }}</span>
        <button
          type="button"
          class="diff-action diff-fold"
          :aria-label="foldLabel"
          :data-tooltip="foldLabel"
          @click="toggleAll"
        >
          <IconFold v-if="anyOpen" aria-hidden="true" />
          <IconArrowsVertical v-else aria-hidden="true" />
        </button>
        <button
          type="button"
          class="diff-action"
          :aria-label="t('Word wrap')"
          :data-tooltip="t('Word wrap')"
          :aria-pressed="wrap"
          @click="wrap = !wrap"
        >
          <IconTextWrap aria-hidden="true" />
        </button>
      </div>
    </header>
    <div ref="list" class="diff-files" :aria-label="t(preview ? 'Files' : 'Changed files')">
      <section v-for="(file, index) in files" :key="file.key" class="diff-file" :data-diff-file-key="file.key">
        <button
          type="button"
          class="diff-viewer-file-button"
          :aria-expanded="expanded(file)"
          :data-tooltip="preview ? file.path : t(fileChangeOperationLabel(file.change)) + ' · ' + file.path"
          @click="expansion.set(file.key, !expanded(file))"
        >
          <IconMarkdown v-if="/\.md$/iu.test(file.name)" class="diff-file-icon markdown" aria-hidden="true" />
          <span v-else-if="/\.tsx?$/iu.test(file.name)" class="diff-file-icon typescript" aria-hidden="true">TS</span>
          <IconFileCode v-else class="diff-file-icon" aria-hidden="true" />
          <span class="diff-path" dir="rtl"><bdi dir="ltr"><span>{{ file.directory }}</span>{{ file.name }}</bdi></span>
          <IconCodexChevronRight class="diff-chevron" />
          <span class="diff-stats">
            <span class="added">+{{ file.change.addedLineCount }}</span>
            <span class="removed">-{{ file.change.removedLineCount }}</span>
          </span>
        </button>
        <ThreadDiffLines v-if="expanded(file)" :change="file.change" :wrap="wrap" @page-change="scrollToFile(index)" />
      </section>
    </div>
    <p v-if="contextStatus" class="diff-context-status" :role="contextStatusFailed ? 'alert' : 'status'">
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
  </FloatingDetailDialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { IconArrowsVertical, IconFileCode, IconFileDiff, IconFold, IconMarkdown, IconTextWrap } from '@tabler/icons-vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexChevronRight, IconCodexComment, IconCodexCopy, IconCodexEdit, IconCodexLinkExternal, IconCodexX } from '../icons/codex'
import ContextActionMenu from '../common/ContextActionMenu.vue'
import type { ContextMenuAnchor, ContextMenuItem } from '../common/contextActionMenu'
import { loadFileChangeDiff } from '../../api/deferredDiff'
import { copyText } from './threadConversationContext'
import { diffContextAnchor, diffContextPaths, selectedDiffContextText } from './threadDiffContext'
import FloatingDetailDialog from './FloatingDetailDialog.vue'
import ThreadDiffLines from './ThreadDiffLines.vue'
import { diffFiles } from './threadDiffView'
import {
  fileChangeOperationLabel,
  fileChangeSummaryTotals,
  formatFileChangeCountLabel,
  hasDeferredDiff,
  type TurnFileChangeSummary,
} from './threadFileChanges'

const props = defineProps<{
  summary: TurnFileChangeSummary
  initialFileKey?: string
  scopeLabel: string
  cwd: string
  readOnly?: boolean
  requestChangesDisabled?: boolean
}>()
const emit = defineEmits<{ close: []; requestChanges: [text: string] }>()
const { t, uiLanguage } = useUiLanguage()
const files = computed(() => diffFiles(props.summary.changes, props.cwd))
const preview = computed(() => props.summary.source === 'preview')
const canRequestChanges = computed(() => !props.readOnly && !props.requestChangesDisabled && !preview.value)
const title = computed(() => t(preview.value ? 'Preview' : 'Changes'))
const fileCountLabel = computed(() => {
  const count = files.value.length
  if (!preview.value) return formatFileChangeCountLabel(count, t)
  return count === 1 ? t('1 file') : t('{count} files', { count })
})
const totals = computed(() => fileChangeSummaryTotals(props.summary))
const list = ref<HTMLElement>()
const wrap = ref(false)
const expansion = reactive(new Map<string, boolean>())
const anyOpen = computed(() => files.value.some(expanded))
const foldLabel = computed(() => t(anyOpen.value ? 'Collapse all diffs' : 'Expand all diffs'))
const contextMenu = shallowRef<{ anchor: ContextMenuAnchor; fileKey: string | null; selection: string } | null>(null)
const contextStatus = ref('')
const contextStatusFailed = ref(false)
const contextFile = computed(() => files.value.find(file => file.key === contextMenu.value?.fileKey))
let contextRevision = 0
let contextRead: AbortController | null = null
const contextItems = computed<ContextMenuItem[]>(() => {
  const menu = contextMenu.value
  if (!menu) return []
  const file = contextFile.value
  const items: ContextMenuItem[] = []
  if (menu.selection) items.push({ id: 'copy-selection', label: t('Copy selected lines'), icon: IconCodexCopy })
  if (file) {
    const paths = diffContextPaths(file.change, props.cwd)
    if (canRequestChanges.value) items.push({ id: 'request-changes', label: t('Request changes'), icon: IconCodexComment })
    if (file.change.operation !== 'delete' && paths.browse) {
      items.push({ id: 'open-file', label: t('Open file'), icon: IconCodexLinkExternal, dividerBefore: items.length > 0 })
      if (!props.readOnly && paths.edit) items.push({ id: 'edit-file', label: t('Open in editor'), icon: IconCodexEdit })
    }
    items.push(
      { id: 'copy-absolute-path', label: t('Copy absolute path'), icon: IconCodexCopy, dividerBefore: items.length > 0, disabled: !paths.browse },
      { id: 'copy-relative-path', label: t('Copy relative path'), icon: IconCodexCopy, disabled: paths.relative === null },
      { id: 'copy-diff', label: t('Copy diff'), icon: IconCodexCopy, disabled: !file.change.diff
        && !file.change.diffParts?.some(part => part.diff) && !hasDeferredDiff(file.change) },
      { id: 'toggle-file', label: t(expanded(file) ? 'Collapse file' : 'Expand file'), icon: IconCodexChevronRight, dividerBefore: true },
    )
  }
  items.push(
    { id: 'word-wrap', label: t('Word wrap'), checked: wrap.value, dividerBefore: items.length > 0 },
    { id: 'toggle-all', label: foldLabel.value, icon: anyOpen.value ? IconFold : IconArrowsVertical },
  )
  return items
})

function openContextMenu(event: MouseEvent | KeyboardEvent): void {
  const anchor = diffContextAnchor(event)
  if (!anchor) return
  const section = anchor.target.closest<HTMLElement>('[data-diff-file-key]')
  event.preventDefault()
  event.stopPropagation()
  contextRevision++
  contextRead?.abort()
  contextRead = null
  contextStatus.value = ''
  contextMenu.value = {
    anchor,
    fileKey: section?.dataset.diffFileKey ?? null,
    selection: section ? selectedDiffContextText(section, anchor, event instanceof KeyboardEvent) : '',
  }
}

async function selectContextAction(id: string): Promise<void> {
  const menu = contextMenu.value
  const item = contextItems.value.find(candidate => candidate.id === id)
  if (!menu || !menu.anchor.target.isConnected || !item || item.disabled) return
  const file = contextFile.value
  const paths = file && diffContextPaths(file.change, props.cwd)
  if (id === 'word-wrap') { wrap.value = !wrap.value; return }
  if (id === 'toggle-all') return toggleAll()
  if (id === 'toggle-file' && file) { expansion.set(file.key, !expanded(file)); return }
  if (id === 'open-file' && paths?.browse) { window.open(paths.browse, '_blank', 'noopener,noreferrer'); return }
  if (id === 'edit-file' && paths?.edit && !props.readOnly) { window.open(paths.edit, '_blank', 'noopener,noreferrer'); return }
  if (id === 'request-changes' && paths && canRequestChanges.value) {
    const reference = paths.relative ?? paths.absolute
    emit('requestChanges', t('Please update {path}.', { path: reference }) + (menu.selection ? '\n\n' + menu.selection : ''))
    return
  }
  const revision = ++contextRevision
  const controller = new AbortController()
  contextRead?.abort()
  contextRead = controller
  try {
    if (id === 'copy-diff' && file && hasDeferredDiff(file.change)) setContextStatus(t('Loading full diff…'))
    const text = id === 'copy-selection' ? menu.selection
      : id === 'copy-absolute-path' ? paths?.absolute
        : id === 'copy-relative-path' ? paths?.relative
          : id === 'copy-diff' && file ? await loadFileChangeDiff(file.change, controller.signal) : ''
    if (!text || controller.signal.aborted || revision !== contextRevision) return
    const copied = await copyText(text)
    if (!controller.signal.aborted && revision === contextRevision) setContextStatus(t(copied
      ? 'Copied' : 'Could not copy. Try again or use the keyboard shortcut.'), !copied)
  } catch {
    if (!controller.signal.aborted && revision === contextRevision) setContextStatus(t('Could not load changes.'), true)
  } finally {
    if (contextRead === controller) contextRead = null
  }
}

function setContextStatus(text: string, failed = false): void {
  contextStatusFailed.value = failed
  contextStatus.value = text
}

function resetContext(): void {
  contextMenu.value = null
  dismissContextStatus()
}

function dismissContextStatus(): void {
  contextStatus.value = ''
  contextRevision++
  contextRead?.abort()
  contextRead = null
}

watch([uiLanguage, () => props.cwd, () => props.readOnly, () => props.summary.turnId], resetContext)
watch(canRequestChanges, () => { contextMenu.value = null })
watch(contextFile, file => { if (contextMenu.value?.fileKey && !file) resetContext() })
onBeforeUnmount(resetContext)

function expanded(file: ReturnType<typeof diffFiles>[number]): boolean {
  if (expansion.has(file.key)) return expansion.get(file.key)!
  if (props.initialFileKey) return props.initialFileKey === file.key
  return files.value.length === 1 || (!hasDeferredDiff(file.change) && file.change.operation !== 'delete')
}

function toggleAll(): void {
  const next = !anyOpen.value
  for (const file of files.value) expansion.set(file.key, next)
}

function onJump(event: Event): void {
  const select = event.target as HTMLSelectElement
  const index = Number(select.value)
  select.value = ''
  expansion.set(files.value[index].key, true)
  void nextTick(() => scrollToFile(index))
}

function scrollToFile(index: number): void {
  const target = list.value?.children[index]
  if (target instanceof HTMLElement && list.value) list.value.scrollTop = target.offsetTop
}

onMounted(() => {
  if (props.initialFileKey) scrollToFile(files.value.findIndex(file => file.key === props.initialFileKey))
})
</script>

<style scoped>
@reference "tailwindcss";

.diff-header {
  @apply shrink-0 px-2 pt-1.5 pb-1;
  border-bottom: 1px solid var(--codex-border);
}

.diff-title, .diff-tools { @apply flex min-w-0 items-center gap-1; }
.diff-title { @apply min-h-9 gap-2 ps-2; }
.diff-title h2 { @apply m-0 truncate font-medium; font-size: var(--codex-ui-font-size); }
.diff-title > svg { @apply size-4 shrink-0; }
.diff-scope { @apply truncate; color: var(--codex-muted-text); }
.diff-tools { @apply mt-1 min-h-8; color: var(--codex-muted-text); font-size: 13px; }
.diff-tools > span { @apply ps-2; }
.diff-action, .diff-jump {
  @apply relative inline-flex h-8 cursor-pointer items-center justify-center rounded-lg;
  color: var(--codex-muted-text);
}
.diff-jump { @apply min-w-0 gap-1 px-2; }
.diff-jump select { @apply absolute inset-0 w-full cursor-pointer opacity-0; }
.diff-jump svg { @apply size-3.5 rotate-90; }
.diff-action { @apply w-8 shrink-0; }
.diff-action svg { @apply size-4; }
.diff-viewer-close, .diff-fold { @apply ms-auto; }
.diff-viewer-close svg { @apply size-[18px]; }
.diff-action:hover, .diff-action[aria-pressed='true'], .diff-jump:hover {
  background: var(--codex-control-hover);
  color: var(--codex-text);
}
.diff-action:focus-visible, .diff-viewer-file-button:focus-visible, .diff-jump:has(:focus-visible) {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: -2px;
}

.diff-files {
  @apply relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain pb-3;
  --diff-file-header: 40px;
  container-type: inline-size;
}
.diff-file + .diff-file { border-top: 1px solid var(--codex-border); }
.diff-viewer-file-button {
  @apply sticky top-0 z-10 flex w-full min-w-0 cursor-pointer items-center gap-2 px-4 py-2 text-start;
  min-height: var(--diff-file-header);
  color: var(--codex-text);
  background: var(--codex-bg);
}
.diff-viewer-file-button:hover { background: color-mix(in srgb, var(--codex-text) 4%, var(--codex-bg)); }
.diff-file-icon { @apply size-4 shrink-0; color: var(--codex-muted-text); }
.diff-file-icon.markdown { color: var(--codex-change-added); }
.diff-file-icon.typescript {
  @apply inline-flex items-center justify-center rounded-[4px] text-[9px] font-semibold;
  color: light-dark(#2260a4, #6dacee);
  background-color: color-mix(in srgb, currentColor 18%, transparent);
}
.diff-path { @apply min-w-0 truncate; text-align: left; }
.diff-path span { color: var(--codex-muted-text); }
.diff-chevron { @apply size-3.5 shrink-0; color: var(--codex-muted-text); }
.diff-viewer-file-button[aria-expanded='true'] .diff-chevron { transform: rotate(90deg); }
.diff-stats { @apply inline-flex shrink-0 gap-1 tabular-nums leading-none tracking-tight; }
.diff-viewer-file-button .diff-stats { @apply ms-auto; }
.added { color: var(--codex-change-added); }
.removed { color: var(--codex-change-removed); }
.diff-context-status { @apply m-0 flex min-h-9 shrink-0 items-center gap-2 px-4 py-2 text-xs; border-top: 1px solid var(--codex-border); color: var(--codex-muted-text); }
.diff-context-status[role='alert'] { color: var(--codex-change-removed); }
.diff-context-status button { @apply ms-auto flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md; }
.diff-context-status button:hover { background: var(--codex-control-hover); }
.diff-context-status button svg { @apply size-3.5; }

@media (hover: hover) {
  .diff-viewer-file-button:not(:hover, :focus-visible) .diff-chevron { opacity: 0; }
}
@media (max-width: 767px) {
  .diff-files { --diff-file-header: 44px; }
  .diff-action { @apply size-10; }
  .diff-viewer-file-button { @apply gap-1.5 px-3 text-[13px]; }
  .diff-stats, .diff-scope { font-size: 13px; }
}
</style>
