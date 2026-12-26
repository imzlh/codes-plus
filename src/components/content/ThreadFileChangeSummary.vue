<template>
  <button
    v-if="live && summary?.changes.length"
    type="button"
    class="file-change-summary-row is-live"
    :data-tooltip="t('View changes')"
    :aria-label="[t('View changes'), liveLabel, ...liveCounts.map(part => t(part.label))].join(' · ')"
    aria-haspopup="dialog"
    @click="emit('open-diff', summary)"
  >
    <span class="file-change-label">{{ liveLabel }}</span>
    <span v-for="part in liveCounts" :key="part.tone" :data-tone="part.tone" class="file-change-count">{{ t(part.label) }}</span>
  </button>
  <article v-else-if="summary?.changes.length" class="file-change-summary-card">
    <header class="file-change-summary-header">
      <button class="file-change-summary-main" type="button" :data-tooltip="t('View changes')" aria-haspopup="dialog" @click="openChanges">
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
import { computed, ref } from 'vue'
import type { UiFileChange } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexChevronRight, IconCodexUndo } from '../icons/codex'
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

function openChanges(): void {
  if (props.summary) emit('open-diff', props.summary, changes.value.length === 1 ? changes.value[0] : undefined)
}

function undoChanges(): void {
  if (props.summary && canUndo.value && !props.undoPending && !props.turnRunning) emit('undo', props.summary)
}
</script>

<style scoped>
@reference "tailwindcss";

.file-change-summary-card {
  @apply mt-4 w-full min-w-0 overflow-hidden border;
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
.file-change-summary-heading .file-change-summary-totals {
  font-size: calc(var(--codex-chat-font-size) - 1px);
}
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
  @apply inline-flex min-w-0 max-w-full shrink-0 cursor-pointer items-center gap-1.5 self-start border-0 bg-transparent p-0 text-left;
  color: var(--codex-muted-text);
  font-size: var(--codex-chat-font-size);
  line-height: calc(var(--codex-chat-font-size) + 8px);
}
.file-change-label { @apply min-w-0 truncate; }
.file-change-count { @apply shrink-0 text-[13px] tabular-nums; }
.file-change-summary-row:hover,
.file-change-summary-row:focus-visible { color: var(--codex-text); }
.file-change-summary-card button:focus-visible,
.file-change-summary-row:focus-visible { outline: 2px solid var(--codex-focus-ring); outline-offset: -2px; }

@media (hover: hover) {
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
