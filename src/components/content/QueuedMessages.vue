<template>
  <div v-if="messages.length > 0" class="queued-messages">
    <div class="queued-messages-inner">
    <div
      v-for="msg in messages"
      :key="msg.id"
      class="queued-row"
      :class="{
        'is-dragging': draggedMessageId === msg.id,
        'is-drop-target': dropTargetMessageId === msg.id && draggedMessageId !== msg.id,
      }"
      draggable="true"
      @dragstart="onDragStart($event, msg.id)"
      @dragover.prevent="onDragOver(msg.id)"
      @dragleave="onDragLeave(msg.id)"
      @drop.prevent="onDrop(msg.id)"
      @dragend="resetDragState"
    >
      <button
        class="queued-row-drag"
        type="button"
        :aria-label="t('Drag to reorder queued message')"
        :data-tooltip="t('Drag to reorder queued message')"
      >
        <svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" aria-hidden="true">
          <path fill="currentColor" d="M9 5.5A1.5 1.5 0 1 1 6 5.5a1.5 1.5 0 0 1 3 0m0 6.5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0m-1.5 8A1.5 1.5 0 1 0 7.5 17a1.5 1.5 0 0 0 0 3m10-13A1.5 1.5 0 1 0 17.5 4a1.5 1.5 0 0 0 0 3m1.5 5a1.5 1.5 0 1 1-3 0a1.5 1.5 0 0 1 3 0m-1.5 8a1.5 1.5 0 1 0 0-3a1.5 1.5 0 0 0 0 3" />
        </svg>
      </button>
      <svg class="queued-row-icon" xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
          d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      </svg>
      <span class="queued-row-text" :data-tooltip="getMessagePreview(msg)">{{ getMessagePreview(msg) }}</span>
      <div class="queued-row-actions">
        <button class="queued-row-edit" type="button" :data-tooltip="t('Edit queued message')" @click="$emit('edit', msg.id)">{{ t('Edit') }}</button>
        <button class="queued-row-steer" type="button" :data-tooltip="t('Send now without interrupting work')" @click="$emit('steer', msg.id)">{{ t('Steer') }}</button>
        <button class="queued-row-delete" type="button" :aria-label="t('Delete queued message')" :data-tooltip="t('Delete queued message')" @click="$emit('delete', msg.id)">
          <svg xmlns="http://www.w3.org/2000/svg" width="1em" height="1em" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
              d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" />
          </svg>
        </button>
      </div>
    </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'

type QueuedMessageRow = {
  id: string
  text: string
  imageUrls?: string[]
  skills?: Array<{ name: string; path: string }>
  fileAttachments?: Array<{ label: string; path: string; fsPath: string }>
}

defineProps<{
  messages: QueuedMessageRow[]
}>()

const emit = defineEmits<{
  edit: [messageId: string]
  steer: [messageId: string]
  delete: [messageId: string]
  reorder: [payload: { draggedId: string; targetId: string }]
}>()

const { t } = useUiLanguage()
const draggedMessageId = ref('')
const dropTargetMessageId = ref('')

function onDragStart(event: DragEvent, messageId: string): void {
  draggedMessageId.value = messageId
  dropTargetMessageId.value = ''
  event.dataTransfer?.setData('text/plain', messageId)
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
  }
}

function onDragOver(messageId: string): void {
  if (!draggedMessageId.value || draggedMessageId.value === messageId) return
  dropTargetMessageId.value = messageId
}

function onDragLeave(messageId: string): void {
  if (dropTargetMessageId.value === messageId) {
    dropTargetMessageId.value = ''
  }
}

function onDrop(targetId: string): void {
  const draggedId = draggedMessageId.value
  resetDragState()
  if (!draggedId || draggedId === targetId) return
  emit('reorder', { draggedId, targetId })
}

function resetDragState(): void {
  draggedMessageId.value = ''
  dropTargetMessageId.value = ''
}

function getMessagePreview(message: QueuedMessageRow): string {
  const text = message.text.trim()
  if (text) return text

  const parts: string[] = []
  const imageCount = message.imageUrls?.length ?? 0
  const fileCount = message.fileAttachments?.length ?? 0
  const skillCount = message.skills?.length ?? 0

  if (imageCount > 0) parts.push(`${imageCount} ${t(imageCount === 1 ? 'image' : 'images')}`)
  if (fileCount > 0) parts.push(`${fileCount} ${t(fileCount === 1 ? 'file' : 'files')}`)
  if (skillCount > 0) parts.push(`${skillCount} ${t(skillCount === 1 ? 'skill' : 'skills')}`)

  return parts.join(', ') || t('(empty queued message)')
}
</script>

<style scoped>
@reference "tailwindcss";

.queued-messages {
  @apply mx-auto min-w-0;
  width: var(--composer-rail-width);
  padding-bottom: var(--queue-overlap, var(--composer-rail-overlap));
  margin-bottom: calc(-1 * (var(--queue-overlap, var(--composer-rail-overlap)) + var(--composer-stack-gap)));
  border-radius: var(--codex-radius-2xl) var(--codex-radius-2xl) 0 0;
  background: var(--codex-subtle-surface);
  color: var(--codex-text);
}

.queued-messages[aria-busy="true"] .queued-row-actions { opacity: .55; }

.queued-messages-inner {
  @apply flex max-h-[30dvh] flex-col gap-px overflow-y-auto overscroll-contain px-2 py-1;
  border-radius: inherit;
}

.queued-row {
  @apply flex min-w-0 shrink-0 items-center gap-1.5 rounded-lg py-0.5 text-sm transition-colors;
}

.queued-row.is-dragging {
  @apply opacity-50;
}

.queued-row.is-drop-target {
  background: var(--codex-control-hover);
}

.queued-row button {
  @apply inline-flex h-8 shrink-0 items-center justify-center rounded-lg border-0 bg-transparent text-xs font-medium transition-colors sm:h-7;
  color: var(--codex-muted-text);
}

.queued-row button:hover,
.queued-row button:focus-visible {
  background: var(--codex-control-hover);
  color: var(--codex-text);
}

.queued-row button:focus-visible { outline: 2px solid var(--codex-focus-ring); }

.queued-row-drag,
.queued-row-delete {
  @apply w-8 p-0 sm:w-7;
}

.queued-row-drag { @apply cursor-grab active:cursor-grabbing; }

.queued-row-icon,
.queued-row button svg {
  @apply size-4 shrink-0;
}

.queued-row-icon { color: var(--codex-muted-text); }

.queued-row-text {
  @apply min-w-0 flex-1 truncate;
}

.queued-row-actions {
  @apply flex shrink-0 items-center gap-0.5;
}

.queued-row-steer,
.queued-row-edit {
  @apply px-2;
}
</style>
