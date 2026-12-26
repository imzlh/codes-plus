<template>
  <OverlayTransition kind="dialog">
    <dialog
      v-if="activeMode"
      ref="panelRef"
      class="sidebar-project-actions-panel"
      aria-modal="true"
      :aria-label="dialogTitle"
      :aria-busy="isArchiving"
      @cancel.prevent="close"
      @keydown.esc="onEscape"
      @click.self="onBackdropClick"
    >
      <header class="sidebar-project-actions-header">
        <div class="sidebar-project-actions-heading">
          <h2>{{ dialogTitle }}</h2>
          <p class="sidebar-project-actions-project-name" :data-tooltip="activeDisplayName">{{ activeDisplayName }}</p>
        </div>
        <button
          class="sidebar-project-actions-close"
          type="button"
          :aria-label="t('Close')"
          :data-tooltip="t('Close')"
          :disabled="isArchiving"
          @click="close"
        >
          <IconCodexX aria-hidden="true" />
        </button>
      </header>

      <template v-if="activeMode === 'settings'">
        <template v-if="deleteProjectPending">
          <div class="sidebar-project-actions-confirm">
            <IconCodexTrash class="sidebar-project-actions-confirm-icon" aria-hidden="true" />
            <h3>{{ t('Delete project sessions?') }}</h3>
            <p>{{ t('This permanently deletes all chat sessions for this project. Project files are not deleted.') }}</p>
          </div>
          <div class="sidebar-project-actions-footer">
            <button
              ref="cancelDeleteRef"
              class="sidebar-project-actions-button"
              type="button"
              @click="cancelDeleteProject"
            >
              {{ t('Cancel') }}
            </button>
            <button
              class="sidebar-project-actions-button sidebar-project-actions-button-danger"
              type="button"
              @click="confirmDeleteProject"
            >
              {{ t('Delete project sessions') }}
            </button>
          </div>
        </template>
        <template v-else>
          <label class="sidebar-project-actions-field">
            <span>{{ t('Project name') }}</span>
            <input
              ref="nameInputRef"
              v-model="settingsDraft"
              class="sidebar-project-actions-input"
              type="text"
              :placeholder="t('Project name')"
              @keydown="onNameKeydown"
              @input="settingsError = ''"
            />
          </label>
          <p v-if="settingsError" class="sidebar-project-actions-error" role="alert">{{ settingsError }}</p>

          <div class="sidebar-project-actions-path-row">
            <div class="sidebar-project-actions-path-copy">
              <span class="sidebar-project-actions-path-label">{{ t('Project folder') }}</span>
              <span class="sidebar-project-actions-path" :data-tooltip="activeCwd">{{ activeCwd || t('Unavailable') }}</span>
            </div>
            <button
              class="sidebar-project-actions-icon-button"
              type="button"
              :aria-label="copiedPath ? t('Copied') : t('Copy project path')"
              :data-tooltip="copiedPath ? t('Copied') : t('Copy project path')"
              :disabled="!activeCwd"
              @click="copyProjectPath"
            >
              <IconCodexCheckMd v-if="copiedPath" aria-hidden="true" />
              <IconCodexCopy v-else aria-hidden="true" />
            </button>
          </div>
          <p v-if="copyError" class="sidebar-project-actions-error" role="alert">{{ copyError }}</p>

          <div class="sidebar-project-actions-list">
            <button class="sidebar-project-actions-row" type="button" @click="onBrowseProjectFiles">
              <IconCodexFolder aria-hidden="true" />
              <span>{{ t('Browse files') }}</span>
            </button>
            <button
              v-if="activeIsGitRepo"
              class="sidebar-project-actions-row"
              type="button"
              @click="onCreateProjectWorktree"
            >
              <IconCodexBranch aria-hidden="true" />
              <span>{{ t('New worktree') }}</span>
            </button>
            <button class="sidebar-project-actions-row" type="button" @click="onManageProjectAutomations">
              <IconCodexClock aria-hidden="true" />
              <span>{{ t('Manage automations') }}</span>
            </button>
          </div>

          <div class="sidebar-project-actions-footer">
            <button class="sidebar-project-actions-button" type="button" @click="close">{{ t('Cancel') }}</button>
            <button
              class="sidebar-project-actions-button sidebar-project-actions-button-primary"
              type="button"
              :disabled="!settingsDraft.trim() || !activeGroup"
              @click="saveSettings"
            >
              {{ t('Save') }}
            </button>
          </div>
          <button class="sidebar-project-actions-delete" type="button" @click="onDeleteProject">
            <IconCodexTrash aria-hidden="true" />
            {{ t('Delete project sessions') }}
          </button>
        </template>
      </template>

      <template v-else>
        <p class="sidebar-project-actions-description">
          {{ t('Archive the chats in this project so they no longer appear in the sidebar.') }}
        </p>
        <div class="sidebar-project-actions-summary">
          <span>{{ t('{count} chats will be archived', { count: archiveCandidates.length }) }}</span>
          <span v-if="runningCount">{{ t('{count} running chats will be skipped', { count: runningCount }) }}</span>
        </div>
        <div v-if="!isThreadListFullyLoaded" class="sidebar-project-actions-warning" role="status">
          <span>{{ t('More chat history is available. Load more before archiving this project.') }}</span>
          <button
            v-if="hasMoreThreadHistory"
            class="sidebar-project-actions-load-more"
            type="button"
            :disabled="isArchiving || isLoadingMoreThreadHistory"
            @click="emit('load-more-thread-history')"
          >
            {{ isLoadingMoreThreadHistory ? t('Loading…') : t('Load more') }}
          </button>
        </div>
        <p v-if="archiveResult?.failedIds.size" class="sidebar-project-actions-error" role="alert">
          {{ t('{count} chats could not be archived.', { count: archiveResult.failedIds.size }) }}
        </p>
        <p v-if="archiveResult?.skippedCount" class="sidebar-project-actions-warning" role="status">
          {{ t('{count} chats were skipped because their state changed.', { count: archiveResult.skippedCount }) }}
        </p>
        <p v-if="archiveResult?.archivedCount" class="sidebar-project-actions-success" role="status">
          {{ t('{count} chats archived.', { count: archiveResult.archivedCount }) }}
        </p>
        <ul v-if="archiveCandidates.length" class="sidebar-project-actions-chat-list">
          <li v-for="thread in archivePreview" :key="thread.id" :data-tooltip="thread.title">{{ thread.title }}</li>
          <li v-if="archiveCandidates.length > archivePreview.length" class="sidebar-project-actions-chat-more">
            {{ t('{count} more', { count: archiveCandidates.length - archivePreview.length }) }}
          </li>
        </ul>
        <p v-else-if="!isArchiving" class="sidebar-project-actions-empty">{{ t('No chats can be archived in this project.') }}</p>
        <div class="sidebar-project-actions-footer">
          <button
            ref="archiveDismissRef"
            class="sidebar-project-actions-button"
            type="button"
            :disabled="isArchiving"
            @click="close"
          >
            {{ archiveResult ? t('Close') : t('Cancel') }}
          </button>
          <button
            class="sidebar-project-actions-button sidebar-project-actions-button-primary"
            type="button"
            :disabled="!canArchive"
            @click="archiveProjectChats"
          >
            {{ isArchiving ? t('Archiving…') : archiveResult?.failedIds.size ? t('Retry') : t('Archive chats') }}
          </button>
        </div>
      </template>
    </dialog>
  </OverlayTransition>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef } from 'vue'
import type { UiProjectGroup, UiThread } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import { isImeComposingKeydown } from '../../utils/keyboard'
import { projectTitle } from '../../utils/threadOrder'
import {
  IconCodexBranch,
  IconCodexCheckMd,
  IconCodexClock,
  IconCodexCopy,
  IconCodexFolder,
  IconCodexTrash,
  IconCodexX,
} from '../icons/codex'

type ProjectActionMode = 'settings' | 'archive'
type ArchiveResult = { failedIds: Set<string>; skippedCount: number; archivedCount: number }

const props = defineProps<{
  groups: UiProjectGroup[]
  projectDisplayNameById: Record<string, string>
  projectGitRepoByName: Record<string, boolean>
  projectCwdByName: Record<string, string>
  archiveThread: (threadId: string) => Promise<boolean>
  isThreadListFullyLoaded: boolean
  hasMoreThreadHistory: boolean
  isLoadingMoreThreadHistory: boolean
}>()

const emit = defineEmits<{
  'rename-project': [payload: { projectName: string; displayName: string }]
  'browse-project-files': [projectName: string]
  'create-project-worktree': [projectName: string]
  'manage-project-automations': [payload: { projectName: string; cwd: string }]
  'delete-project': [projectName: string]
  'request-project-git-status': [projectName: string]
  archived: [payload: { threadIds: string[] }]
  'load-more-thread-history': []
}>()

const { t } = useUiLanguage()
const activeMode = ref<ProjectActionMode | null>(null)
const activeProjectName = ref('')
const settingsDraft = ref('')
const settingsError = ref('')
const copyError = ref('')
const copiedPath = ref(false)
let copyRevision = 0
const isArchiving = ref(false)
const archiveResult = shallowRef<ArchiveResult | null>(null)
const deleteProjectPending = ref(false)
const panelRef = ref<HTMLDialogElement | null>(null)
const nameInputRef = ref<HTMLInputElement | null>(null)
const cancelDeleteRef = ref<HTMLButtonElement | null>(null)
const archiveDismissRef = ref<HTMLButtonElement | null>(null)
const returnFocusEl = ref<HTMLElement | null>(null)

const activeGroup = computed(() => props.groups.find((group) => group.projectName === activeProjectName.value))
const activeDisplayName = computed(() => projectTitle(
  activeProjectName.value,
  props.groups.map((group) => group.projectName),
  props.projectDisplayNameById,
))
const activeCwd = computed(() => props.projectCwdByName[activeProjectName.value]?.trim() || activeProjectName.value)
const activeIsGitRepo = computed(() => props.projectGitRepoByName[activeProjectName.value] === true)
const topLevelThreads = computed(() => {
  const rows = activeGroup.value?.threads ?? []
  const byId = new Map<string, UiThread>()
  for (const thread of rows) {
    if (!thread.id || thread.parentThreadId) continue
    // If two summaries disagree, an active or blocked state takes priority.
    if (!byId.has(thread.id) || isBusy(thread)) byId.set(thread.id, thread)
  }
  return byId
})
const runningCount = computed(() => Array.from(topLevelThreads.value.values()).filter(isBusy).length)
const archiveCandidates = computed(() => {
  const retryIds = archiveResult.value?.failedIds
  return Array.from(topLevelThreads.value.values()).filter((thread) =>
    !isBusy(thread) && (!retryIds || retryIds.has(thread.id)),
  )
})
const archivePreview = computed(() => archiveCandidates.value.slice(0, 6))
const canArchive = computed(() => !isArchiving.value && props.isThreadListFullyLoaded && archiveCandidates.value.length > 0)
const dialogTitle = computed(() => activeMode.value === 'archive' ? t('Archive chats') : t('Local project settings'))

function isBusy(thread: UiThread): boolean {
  return thread.inProgress || !!thread.pendingRequestState || thread.runtimeStatus === 'working'
    || thread.runtimeStatus === 'awaiting-approval' || thread.runtimeStatus === 'awaiting-response'
}

function openDialog(mode: ProjectActionMode, projectName: string, restoreFocus?: HTMLElement | null): void {
  if (activeMode.value || !projectName.trim()) return
  const active = restoreFocus?.isConnected ? restoreFocus : document.activeElement
  returnFocusEl.value = active instanceof HTMLElement ? active : null
  activeProjectName.value = projectName
  activeMode.value = mode
  if (mode === 'settings') {
    settingsDraft.value = activeDisplayName.value
    emit('request-project-git-status', projectName)
  }
  void nextTick(() => {
    if (activeMode.value !== mode) return
    panelRef.value?.showModal()
    if (mode === 'settings') nameInputRef.value?.focus()
    else archiveDismissRef.value?.focus()
  })
}

function openSettings(projectName: string, restoreFocus?: HTMLElement | null): void {
  openDialog('settings', projectName, restoreFocus)
}

function openArchive(projectName: string, restoreFocus?: HTMLElement | null): void {
  openDialog('archive', projectName, restoreFocus)
}

function close(): void {
  if (isArchiving.value) return
  const restoreFocus = returnFocusEl.value
  panelRef.value?.close()
  activeMode.value = null
  activeProjectName.value = ''
  settingsError.value = ''
  copyError.value = ''
  copiedPath.value = false
  copyRevision += 1
  deleteProjectPending.value = false
  archiveResult.value = null
  returnFocusEl.value = null
  void nextTick(() => {
    if (!restoreFocus?.isConnected) return
    restoreFocus.focus({ preventScroll: true })
    // Closing a native dialog may run the browser's focus restoration after
    // Vue removes the node. Re-assert the originating project control once
    // the close event and Teleport unmount have both settled.
    window.setTimeout(() => {
      if (restoreFocus.isConnected) restoreFocus.focus({ preventScroll: true })
    }, 0)
  })
}

function onEscape(event: KeyboardEvent): void {
  if (event.repeat || isImeComposingKeydown(event)) event.preventDefault()
}

function onBackdropClick(event: MouseEvent): void {
  const bounds = panelRef.value?.getBoundingClientRect()
  if (bounds && (event.clientX < bounds.left || event.clientX >= bounds.right
    || event.clientY < bounds.top || event.clientY >= bounds.bottom)) close()
}

function onNameKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.repeat || isImeComposingKeydown(event)) return
  event.preventDefault()
  saveSettings()
}

function copyPathFallback(path: string): boolean {
  const panel = panelRef.value
  if (!panel) return false
  const previous = document.activeElement
  const textarea = document.createElement('textarea')
  textarea.value = path
  textarea.readOnly = true
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  panel.appendChild(textarea)
  try {
    textarea.select()
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    textarea.remove()
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
  }
}

async function copyProjectPath(): Promise<void> {
  const path = activeCwd.value
  if (!path) return
  const revision = ++copyRevision
  copiedPath.value = false
  copyError.value = ''
  let copied = false
  try {
    await navigator.clipboard.writeText(path)
    copied = true
  } catch {
    if (revision !== copyRevision) return
    copied = copyPathFallback(path)
  }
  if (revision !== copyRevision) return
  if (!copied) {
    copyError.value = t('Could not copy project path')
    return
  }
  copiedPath.value = true
  window.setTimeout(() => {
    if (revision === copyRevision) copiedPath.value = false
  }, 1600)
}

function saveSettings(): void {
  if (!activeGroup.value) return
  const displayName = settingsDraft.value.trim()
  if (!displayName) {
    settingsError.value = t('Project name is required.')
    return
  }
  if (displayName !== activeDisplayName.value) {
    emit('rename-project', { projectName: activeProjectName.value, displayName })
  }
  close()
}

function onBrowseProjectFiles(): void {
  const projectName = activeProjectName.value
  close()
  emit('browse-project-files', projectName)
}

function onCreateProjectWorktree(): void {
  const projectName = activeProjectName.value
  close()
  emit('create-project-worktree', projectName)
}

function onManageProjectAutomations(): void {
  const payload = { projectName: activeProjectName.value, cwd: activeCwd.value }
  close()
  emit('manage-project-automations', payload)
}

function onDeleteProject(): void {
  deleteProjectPending.value = true
  void nextTick(() => cancelDeleteRef.value?.focus())
}

function cancelDeleteProject(): void {
  deleteProjectPending.value = false
  void nextTick(() => nameInputRef.value?.focus())
}

function confirmDeleteProject(): void {
  if (!deleteProjectPending.value || !activeGroup.value) return
  const projectName = activeProjectName.value
  close()
  emit('delete-project', projectName)
}

async function archiveProjectChats(): Promise<void> {
  if (!canArchive.value) return
  const ids = archiveCandidates.value.map((thread) => thread.id)
  const previous = archiveResult.value
  const archivedIds: string[] = []
  const result: ArchiveResult = { failedIds: new Set(), archivedCount: 0, skippedCount: 0 }
  isArchiving.value = true
  for (const id of ids) {
    // A previous archive request can refresh the list or a new turn can start
    // during the batch. Only send ids that are still in this project and idle.
    await nextTick()
    const current = topLevelThreads.value.get(id)
    if (!props.isThreadListFullyLoaded || !current || isBusy(current)) {
      result.skippedCount += 1
      continue
    }
    try {
      if (await props.archiveThread(id)) archivedIds.push(id)
      else result.failedIds.add(id)
    } catch {
      result.failedIds.add(id)
    }
  }
  emit('archived', { threadIds: archivedIds })
  isArchiving.value = false
  if (result.failedIds.size || result.skippedCount) {
    result.archivedCount = (previous?.archivedCount ?? 0) + archivedIds.length
    result.skippedCount += previous?.skippedCount ?? 0
    archiveResult.value = result
    void nextTick(() => archiveDismissRef.value?.focus())
  } else {
    close()
  }
}

defineExpose({ openSettings, openArchive, close })
</script>

<style scoped>
@reference "tailwindcss";

.sidebar-project-actions-panel {
  @apply fixed mx-auto my-0 flex-col gap-4 overflow-y-auto rounded-2xl border p-4 shadow-2xl outline-none;
  --project-dialog-top: min(16dvh, 8rem);
  inset: var(--project-dialog-top) 0 auto;
  width: min(28rem, calc(100vw - 2rem));
  max-height: calc(100dvh - var(--project-dialog-top) - 1rem);
  min-height: 0;
  overscroll-behavior: contain;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-popover-surface);
  color: var(--codex-text);
}

.sidebar-project-actions-panel[open] {
  display: flex;
}

.sidebar-project-actions-panel::backdrop {
  background-color: rgb(0 0 0 / 35%);
}

.sidebar-project-actions-panel > :not(.sidebar-project-actions-chat-list) {
  flex-shrink: 0;
}

.sidebar-project-actions-header {
  @apply flex items-start justify-between gap-3;
}

.sidebar-project-actions-heading {
  @apply min-w-0;
}

.sidebar-project-actions-heading h2 {
  @apply m-0 mb-1 truncate text-base font-semibold;
}

.sidebar-project-actions-project-name {
  @apply m-0 truncate text-sm;
  color: var(--codex-muted-text);
}

.sidebar-project-actions-close,
.sidebar-project-actions-icon-button {
  @apply inline-flex size-8 shrink-0 items-center justify-center rounded-lg border-0 bg-transparent transition disabled:cursor-default disabled:opacity-50;
  color: var(--codex-muted-text);
}

.sidebar-project-actions-close:hover:not(:disabled),
.sidebar-project-actions-icon-button:hover:not(:disabled) {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.sidebar-project-actions-close svg,
.sidebar-project-actions-icon-button svg {
  @apply size-4;
}

.sidebar-project-actions-field {
  @apply flex flex-col gap-1.5 text-sm;
}

.sidebar-project-actions-field > span,
.sidebar-project-actions-path-label {
  @apply text-xs;
  color: var(--codex-muted-text);
}

.sidebar-project-actions-input {
  @apply h-9 w-full rounded-lg border px-2.5 text-sm outline-none transition;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-control-bg);
  color: var(--codex-text);
}

.sidebar-project-actions-input:focus {
  border-color: var(--codex-text);
  box-shadow: 0 0 0 2px var(--codex-focus-ring);
}

.sidebar-project-actions-path-row {
  @apply flex items-center gap-2 rounded-lg border px-2.5 py-2;
  border-color: var(--codex-border);
  background-color: var(--codex-muted-surface);
}

.sidebar-project-actions-path-copy {
  @apply flex min-w-0 flex-1 flex-col gap-1;
}

.sidebar-project-actions-path {
  @apply truncate text-xs;
  color: var(--codex-text);
}

.sidebar-project-actions-list {
  @apply flex flex-col border-y;
  border-color: var(--codex-border);
}

.sidebar-project-actions-row {
  @apply flex h-9 items-center gap-2 border-0 border-b bg-transparent px-1 text-left text-sm transition last:border-b-0;
  border-color: var(--codex-border);
  color: var(--codex-text);
}

.sidebar-project-actions-row:hover {
  background-color: var(--codex-control-hover);
}

.sidebar-project-actions-row svg,
.sidebar-project-actions-delete svg {
  @apply size-4 shrink-0;
  color: var(--codex-muted-text);
}

.sidebar-project-actions-footer {
  @apply flex items-center justify-end gap-2;
}

.sidebar-project-actions-button {
  @apply h-9 rounded-lg border px-3 text-sm transition disabled:cursor-default disabled:opacity-50;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-control-bg);
  color: var(--codex-text);
}

.sidebar-project-actions-button:hover:not(:disabled) {
  background-color: var(--codex-control-hover);
}

.sidebar-project-actions-button-primary {
  border-color: var(--codex-primary);
  background-color: var(--codex-primary);
  color: var(--codex-primary-fg);
}

.sidebar-project-actions-button-primary:hover:not(:disabled) {
  border-color: var(--codex-primary-hover);
  background-color: var(--codex-primary-hover);
  color: var(--codex-primary-fg);
}

.sidebar-project-actions-button-danger {
  border-color: color-mix(in srgb, #dc2626 55%, var(--codex-border-heavy));
  background-color: color-mix(in srgb, #dc2626 15%, var(--codex-control-bg));
  color: var(--codex-text);
}

.sidebar-project-actions-button-danger:hover:not(:disabled) {
  border-color: color-mix(in srgb, #dc2626 65%, var(--codex-border-heavy));
  background-color: color-mix(in srgb, #dc2626 24%, var(--codex-control-bg));
}

.sidebar-project-actions-delete,
.sidebar-project-actions-load-more {
  @apply inline-flex items-center gap-2 self-start border-0 bg-transparent p-0 text-xs transition disabled:cursor-default disabled:opacity-50;
  color: var(--codex-muted-text);
}

.sidebar-project-actions-delete:hover,
.sidebar-project-actions-load-more:hover:not(:disabled) {
  color: var(--codex-text);
}

.sidebar-project-actions-description,
.sidebar-project-actions-empty {
  @apply m-0 text-sm leading-5;
  color: var(--codex-muted-text);
}

.sidebar-project-actions-confirm {
  @apply flex flex-col items-center gap-2 py-4 text-center;
}

.sidebar-project-actions-confirm-icon {
  @apply size-8;
  color: var(--codex-muted-text);
}

.sidebar-project-actions-confirm h3 {
  @apply m-0 text-base font-semibold;
}

.sidebar-project-actions-confirm p {
  @apply m-0 max-w-[24rem] text-sm leading-5;
  color: var(--codex-muted-text);
}

.sidebar-project-actions-summary {
  @apply flex flex-col gap-1 rounded-lg border px-3 py-2 text-sm;
  border-color: var(--codex-border);
  background-color: var(--codex-muted-surface);
}

.sidebar-project-actions-warning,
.sidebar-project-actions-error,
.sidebar-project-actions-success {
  @apply m-0 rounded-lg border px-3 py-2 text-xs leading-5;
}

.sidebar-project-actions-warning {
  @apply flex flex-wrap items-center gap-x-2 gap-y-1;
  border-color: color-mix(in srgb, #d97706 40%, var(--codex-border));
  color: var(--codex-text);
}

.sidebar-project-actions-load-more {
  @apply underline underline-offset-2;
}

.sidebar-project-actions-error {
  border-color: color-mix(in srgb, #dc2626 45%, var(--codex-border));
  color: var(--codex-text);
}

.sidebar-project-actions-success {
  border-color: var(--codex-success-border);
  color: var(--codex-success-fg);
}

.sidebar-project-actions-chat-list {
  @apply m-0 min-h-8 max-h-44 list-none overflow-y-auto rounded-lg border p-1;
  border-color: var(--codex-border);
}

.sidebar-project-actions-chat-list li {
  @apply truncate px-2 py-1.5 text-xs;
}

.sidebar-project-actions-chat-more {
  color: var(--codex-muted-text);
}

@media (max-width: 680px) {
  .sidebar-project-actions-panel {
    @apply rounded-xl;
    inset: auto 0 max(0.5rem, env(safe-area-inset-bottom));
    width: calc(100vw - 1rem);
    max-height: calc(100dvh - 3rem);
  }
}
</style>
