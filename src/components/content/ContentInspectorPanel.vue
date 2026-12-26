<template>
  <FloatingDetailDialog
    class="content-inspector-panel"
    style="--detail-width: 360px; --detail-height: auto"
    :aria-label="t('Inspector')"
    @close="$emit('close')"
  >
    <header class="content-inspector-header">
      <strong>{{ t('Inspector') }}</strong>
      <button class="content-inspector-close" type="button" :aria-label="t('Hide inspector')" @click="$emit('close')">
        <IconCodexX />
      </button>
    </header>
    <div class="content-inspector-scroll">
      <section class="content-inspector-section">
        <div class="content-inspector-heading-row">
          <h2 class="content-inspector-heading">{{ t('Environment') }}</h2>
        </div>
        <div class="content-inspector-rows">
          <div class="content-inspector-row">
            <IconCodexPullRequestOpen class="content-inspector-row-icon" />
            <span class="content-inspector-row-label">{{ t('Changes') }}</span>
            <span class="content-inspector-row-value">{{ gitStatusText }}</span>
          </div>
          <div class="content-inspector-row">
            <IconCodexLaptop class="content-inspector-row-icon" />
            <span class="content-inspector-row-label">{{ t('Local') }}</span>
          </div>
          <div v-if="canShowBranchStatus" class="content-inspector-row" :data-tooltip="branchStatusTitle">
            <IconCodexWorktree class="content-inspector-row-icon" />
            <span class="content-inspector-row-label">{{ branchDisplayLabel }}</span>
          </div>
          <div v-if="canShowBranchStatus" class="content-inspector-row">
            <IconCodexSendToCloud class="content-inspector-row-icon" />
            <span class="content-inspector-row-label">{{ t('Commit or push') }}</span>
          </div>
          <div v-if="commitText" class="content-inspector-row">
            <span class="content-inspector-row-spacer" aria-hidden="true" />
            <span class="content-inspector-row-label content-inspector-row-label--muted">{{ commitText }}</span>
          </div>
          <button
            v-if="showOpenTerminal"
            class="content-inspector-row content-inspector-row-button"
            type="button"
            :disabled="isOpeningTerminal"
            :data-tooltip="t('Open in terminal')"
            @click="$emit('open-terminal')"
          >
            <IconCodexTerminal class="content-inspector-row-icon" />
            <span class="content-inspector-row-label">{{ t('Open in terminal') }}</span>
          </button>
        </div>
      </section>

      <section v-if="showProgressSection" class="content-inspector-section">
        <div class="content-inspector-heading-row content-inspector-progress-heading-row">
          <h2 class="content-inspector-heading">{{ t('Progress') }}</h2>
          <button
            class="content-inspector-progress-heading-button"
            type="button"
            :aria-label="progressToggleLabel"
            :data-tooltip="progressToggleLabel"
            @click="$emit('toggle-progress')"
          >
            <IconCodexChevronRight
              class="content-inspector-progress-chevron"
              :class="{ 'is-expanded': progressExpanded }"
            />
          </button>
        </div>
        <div v-if="progressExpanded" class="content-inspector-rows content-inspector-progress-rows">
          <div
            v-for="item in progressItems"
            :key="item.label"
            class="content-inspector-row"
          >
            <IconCodexCheckCircleFilled
              v-if="getProgressDotState(item.status) === 'done'"
              class="content-inspector-status-icon"
              data-state="done"
              aria-hidden="true"
            />
            <IconCodexUnselectedCircle
              v-else
              class="content-inspector-status-icon"
              :data-state="getProgressDotState(item.status)"
              aria-hidden="true"
            />
            <span class="content-inspector-row-label">{{ item.label }}</span>
          </div>
        </div>
      </section>
    </div>
  </FloatingDetailDialog>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import FloatingDetailDialog from './FloatingDetailDialog.vue'
import type { InspectorPlanProgressItem } from './inspectorProgress'
import {
  IconCodexCheckCircleFilled,
  IconCodexChevronRight,
  IconCodexLaptop,
  IconCodexPullRequestOpen,
  IconCodexSendToCloud,
  IconCodexX,
  IconCodexTerminal,
  IconCodexUnselectedCircle,
  IconCodexWorktree,
} from '../icons/codex'

const props = defineProps<{
  gitStatusText: string
  commitText: string
  canShowBranchStatus: boolean
  currentBranch: string | null
  headSha: string | null
  headSubject: string | null
  loadingBranches: boolean
  showProgressSection: boolean
  progressToggleLabel: string
  progressExpanded: boolean
  progressItems: InspectorPlanProgressItem[]
  showOpenTerminal: boolean
  isOpeningTerminal: boolean
}>()

defineEmits<{
  close: []
  'toggle-progress': []
  'open-terminal': []
}>()

const { t } = useUiLanguage()
const branchDisplayLabel = computed(() => {
  if (props.currentBranch) return props.currentBranch
  if (props.headSubject) return props.headSubject
  if (props.headSha) return `Detached ${props.headSha}`
  return props.loadingBranches ? t('Loading Git state') : t('Detached HEAD')
})
const branchStatusTitle = computed(() => `${t('Current branch')}: ${branchDisplayLabel.value}`)

function getProgressDotState(status: string): 'done' | 'active' | 'idle' {
  if (status === 'completed') return 'done'
  if (status === 'inProgress') return 'active'
  return 'idle'
}
</script>

<style scoped>
@reference "tailwindcss";

.content-inspector-header {
  @apply flex shrink-0 items-center justify-between border-b py-2 pe-2 ps-4;
  border-color: var(--codex-border);
}

.content-inspector-header strong { @apply text-sm font-medium; }
.content-inspector-close { @apply inline-flex size-8 cursor-pointer items-center justify-center rounded-lg; color: var(--codex-muted-text); }
.content-inspector-close svg { @apply size-4; }
.content-inspector-close:hover { color: var(--codex-text); background: var(--codex-control-hover); }

.content-inspector-scroll {
  @apply min-h-0 overflow-y-auto overscroll-contain py-4;
}

.content-inspector-section {
  @apply flex flex-col pb-2.5;
}

.content-inspector-section:last-child {
  @apply pb-0;
}

.content-inspector-heading {
  @apply m-0 px-4 pb-1 text-sm font-medium leading-5;
  color: var(--codex-muted-text);
}

.content-inspector-heading-row {
  @apply flex items-center justify-between gap-3 px-4 pb-1;
}

.content-inspector-heading-row .content-inspector-heading {
  @apply px-0 pb-0;
}

.content-inspector-progress-heading-row {
  @apply items-center;
}

.content-inspector-progress-heading-button {
  @apply inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-0 bg-transparent p-0 transition focus:outline-none focus-visible:ring-2;
  color: var(--codex-muted-text);
  --tw-ring-color: var(--codex-focus-ring);
}

.content-inspector-progress-heading-button:hover {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.content-inspector-progress-chevron {
  @apply h-4 w-4 transition-transform;
}

.content-inspector-progress-chevron.is-expanded {
  transform: rotate(90deg);
}

.content-inspector-rows {
  @apply flex flex-col gap-0 px-4;
}

.content-inspector-row {
  @apply flex min-h-7 min-w-0 items-center gap-2.5 rounded-md px-0 py-0.5 text-sm leading-5;
  color: var(--codex-text);
}

.content-inspector-row-icon,
.content-inspector-row-spacer {
  @apply h-4.5 w-4.5 shrink-0;
}

.content-inspector-row-icon {
  color: var(--codex-muted-text);
}

.content-inspector-row-label {
  @apply min-w-0 flex-1 truncate leading-5;
}

.content-inspector-row-value {
  @apply ml-auto max-w-40 shrink-0 truncate text-right text-xs;
  color: var(--codex-muted-text);
}

.content-inspector-row-button {
  @apply w-full cursor-pointer border-0 bg-transparent text-left transition focus:outline-none focus-visible:ring-2;
  --tw-ring-color: var(--codex-focus-ring);
}

.content-inspector-row-button:hover:not(:disabled) {
  background-color: var(--codex-control-hover);
}

.content-inspector-row-button:disabled {
  @apply cursor-default opacity-60;
}

.content-inspector-row-label--muted {
  @apply text-xs;
  color: var(--codex-muted-text);
}

.content-inspector-empty {
  @apply py-0.5 text-sm leading-5;
  color: var(--codex-muted-text);
}

.content-inspector-status-icon {
  @apply h-4.5 w-4.5 shrink-0;
  color: var(--codex-muted-text);
}

.content-inspector-status-icon[data-state='done'] {
  color: var(--codex-muted-text);
}

.content-inspector-status-icon[data-state='active'] {
  color: var(--codex-text);
}

.content-inspector-source-mark {
  @apply inline-flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-md text-[10px] font-semibold;
  background-color: var(--codex-subtle-surface);
  color: var(--codex-muted-text);
}

</style>
