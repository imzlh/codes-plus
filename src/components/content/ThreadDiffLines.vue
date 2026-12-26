<template>
  <div v-if="progress !== null" class="diff-load-state diff-loading" role="status">
    {{ t(displayed ? 'Updating changes…' : 'Loading changes…') }}<span v-if="progress">{{ progress }}%</span>
  </div>
  <div v-else-if="loadError" class="diff-load-state diff-error" role="alert">
    <span>{{ t('Could not load changes.') }}</span>
    <button type="button" @click="loadDiff">{{ t('Retry') }}</button>
  </div>
  <nav v-if="pageCount > 1" class="diff-pages" :aria-label="t('Diff pages')">
    <button type="button" :disabled="page === 0" :aria-label="t('First page')" :data-tooltip="t('First page')" @click="goTo(0)">
      <IconChevronsLeft aria-hidden="true" />
    </button>
    <button type="button" :disabled="page === 0" :aria-label="t('Previous page')" :data-tooltip="t('Previous page')" @click="goTo(page - 1)">
      <IconChevronLeft aria-hidden="true" />
    </button>
    <span aria-live="polite">{{ t('Page {page} of {total}', { page: page + 1, total: pageCount }) }}</span>
    <button type="button" :disabled="page === pageCount - 1" :aria-label="t('Next page')" :data-tooltip="t('Next page')" @click="goTo(page + 1)">
      <IconChevronRight aria-hidden="true" />
    </button>
    <button type="button" :disabled="page === pageCount - 1" :aria-label="t('Last page')" :data-tooltip="t('Last page')" @click="goTo(pageCount - 1)">
      <IconChevronsRight aria-hidden="true" />
    </button>
  </nav>
  <div v-if="rows.length" :key="page" class="diff-viewer-lines" :class="{ 'is-wrapped': wrap }" tabindex="0">
    <div class="diff-code">
      <template v-for="row in rows" :key="row.key">
        <div v-if="row.omitted" class="diff-gap">
          {{ row.omitted === 1 ? t('1 unmodified line') : t('{count} unmodified lines', { count: row.omitted }) }}
        </div>
        <div v-else class="diff-viewer-line" :data-kind="row.kind">
          <span class="diff-viewer-line-number">
            {{ row.newLine ?? row.oldLine }}
            <span class="diff-viewer-line-marker">{{ diffViewerMarker(row) }}</span>
          </span>
          <code class="diff-viewer-line-code">{{ row.text }}</code>
        </div>
      </template>
    </div>
  </div>
  <p v-else-if="progress === null && !loadError" class="diff-empty">{{ t('No diff available') }}</p>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { IconChevronLeft, IconChevronRight, IconChevronsLeft, IconChevronsRight } from '@tabler/icons-vue'
import { loadFileChangeDiff } from '../../api/deferredDiff'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiFileChange } from '../../types/codex'
import { createDiffPages } from './threadDiffView'
import { diffViewerMarker, fileChangeKey, hasDeferredDiff } from './threadFileChanges'

const props = defineProps<{ change: UiFileChange; wrap: boolean }>()
const emit = defineEmits<{ pageChange: [] }>()
const { t } = useUiLanguage()
const displayed = shallowRef<UiFileChange>()
const preview = shallowRef<UiFileChange>()
const loadError = ref(false)
const progress = ref<number | null>(null)
const page = ref(0)
let activeLoad: AbortController | null = null

const pages = computed(() => displayed.value && createDiffPages(displayed.value))
const pageCount = computed(() => pages.value?.pageCount ?? 1)
// A partial download can show the first page, but cannot tell us how many
// pages exist. Keep a previous complete version navigable during updates.
const rows = computed(() => pages.value?.rows(page.value) ?? (preview.value ? createDiffPages(preview.value).rows(0) : []))

function goTo(index: number): void {
  page.value = index
  emit('pageChange')
}

// Summaries can be rebuilt on every text delta, even when the patch is unchanged.
function sameContent(a: UiFileChange, b: UiFileChange): boolean {
  return a.operation === b.operation && a.diff === b.diff && a.diffRef === b.diffRef
    && a.diffParts?.length === b.diffParts?.length
    && (!a.diffParts || a.diffParts.every(({ diff, diffRef }, index) => {
      const part = b.diffParts?.[index]
      return part?.diff === diff && part.diffRef === diffRef
    }))
}

function cancelLoad(): void {
  activeLoad?.abort()
  activeLoad = null
  preview.value = undefined
}

async function loadDiff(): Promise<void> {
  if (activeLoad) return
  const version = props.change
  const controller = new AbortController()
  activeLoad = controller
  loadError.value = false
  progress.value = 0
  try {
    const diff = await loadFileChangeDiff(version, controller.signal, (received, total) => {
      if (!controller.signal.aborted && total > 0) progress.value = Math.floor(received * 100 / total)
    }, displayed.value ? undefined : prefix => {
      if (!controller.signal.aborted) preview.value = { ...version, diff: prefix }
    })
    if (!controller.signal.aborted) displayed.value = { ...version, diff }
  } catch {
    if (!controller.signal.aborted && sameContent(version, props.change)) {
      loadError.value = true
    }
  } finally {
    if (!controller.signal.aborted) {
      activeLoad = null
      preview.value = undefined
      progress.value = null
      // Finish one immutable snapshot before starting the newest. Restarting
      // on every live patch would starve the preview on slow connections.
      if (!sameContent(version, props.change)) void loadDiff()
    }
  }
}

watch(() => props.change, (change, previous) => {
  if (previous && fileChangeKey(previous) !== fileChangeKey(change)) {
    cancelLoad()
    displayed.value = undefined
    page.value = 0
  } else if (previous && sameContent(previous, change)) return
  loadError.value = false
  if (hasDeferredDiff(change)) void loadDiff()
  else {
    cancelLoad()
    progress.value = null
    displayed.value = change
  }
}, { immediate: true })
watch(pageCount, count => { page.value = Math.min(page.value, count - 1) })
onBeforeUnmount(cancelLoad)
</script>

<style scoped>
@reference "tailwindcss";

.diff-viewer-lines {
  @apply overflow-x-auto overscroll-x-contain;
  font: var(--codex-code-font-size) / 1.82 var(--codex-code-font-family);
  tab-size: 4;
}

.diff-load-state {
  @apply flex items-center gap-2 px-4 py-3 text-sm;
  color: var(--codex-muted-text);
}
.diff-error button { @apply cursor-pointer rounded-md px-2 py-1; color: var(--codex-text); }
.diff-pages {
  @apply sticky z-[5] flex flex-wrap items-center justify-center gap-1 px-2 py-1 text-xs tabular-nums;
  top: var(--diff-file-header);
  background: var(--codex-bg);
  color: var(--codex-muted-text);
}
.diff-pages button { @apply inline-flex size-8 cursor-pointer items-center justify-center rounded-lg; }
.diff-pages svg { @apply size-4; }
.diff-pages button:hover:not(:disabled), .diff-error button:hover { color: var(--codex-text); background: var(--codex-control-hover); }
.diff-pages button:focus-visible, .diff-error button:focus-visible { outline: 2px solid var(--codex-focus-ring); }
.diff-pages button:disabled { @apply cursor-default opacity-40; }

.diff-viewer-lines:focus-visible { outline: 2px solid var(--codex-focus-ring); outline-offset: -2px; }
.diff-code { @apply w-max min-w-full; }
.is-wrapped .diff-code { @apply w-full; }
.is-wrapped .diff-viewer-line-code { white-space: pre-wrap; overflow-wrap: anywhere; }

.diff-gap, .diff-empty {
  @apply select-none;
  color: var(--codex-muted-text);
  font: var(--codex-text-sm) / 1.45 var(--codex-ui-font-family);
}

.diff-empty { @apply m-0 px-4 pb-3; }
.diff-gap {
  @apply sticky left-2 mx-2 my-0.5 rounded-md px-2 py-1.5;
  width: calc(100cqw - 16px);
  background: var(--codex-control-hover);
}

.diff-viewer-line {
  --line-color: var(--codex-muted-text);
  --line-bg: var(--codex-bg);
  @apply flex items-stretch;
  background: var(--line-bg);
}

.diff-viewer-line[data-kind='add'] {
  --line-color: var(--codex-change-added);
  --line-bg: color-mix(in srgb, var(--line-color) 13%, var(--codex-bg));
}

.diff-viewer-line[data-kind='remove'] {
  --line-color: var(--codex-change-removed);
  --line-bg: color-mix(in srgb, var(--line-color) 13%, var(--codex-bg));
}

.diff-viewer-line-number {
  @apply sticky left-0 inline-flex shrink-0 select-none justify-end pl-1 text-right;
  min-width: 7.5ch;
  color: var(--line-color);
  background: color-mix(in srgb, var(--codex-bg) 43%, var(--line-bg));
}

.diff-viewer-line-marker { @apply w-5 shrink-0 text-center; }
.diff-viewer-line-code { @apply min-w-0 flex-1 whitespace-pre px-2; }
.diff-viewer-line[data-kind='meta'] .diff-viewer-line-code { @apply italic; color: var(--codex-muted-text); }
</style>
