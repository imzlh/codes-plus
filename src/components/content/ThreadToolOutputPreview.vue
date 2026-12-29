<template>
  <FloatingDetailDialog
    class="tool-output-preview"
    style="--detail-width: 640px; --detail-height: 720px"
    :aria-label="title"
    @close="emit('close')"
  >
    <header class="tool-output-preview-header">
      <strong>{{ title }}</strong>
      <div class="tool-output-preview-actions">
        <button type="button" :disabled="copying" :aria-label="t('Copy output')" :data-tooltip="t('Copy output')" @click="copyOutput">
          <IconCodexCheckMd v-if="copied" /><IconCodexCopy v-else />
        </button>
        <button type="button" :aria-label="t('Close')" :data-tooltip="t('Close')" @click="emit('close')"><IconCodexX /></button>
      </div>
    </header>
    <code v-if="message.commandExecution?.command" class="tool-output-preview-command" dir="ltr">{{ message.commandExecution.command }}</code>
    <div class="tool-output-preview-content">
      <ThreadToolOutput :thread-id="threadId" :message="message" :output="inlineThreadToolOutput(message)" />
    </div>
    <p v-if="copyError" class="tool-output-preview-error" role="alert">{{ t('Could not copy. Try again or use the keyboard shortcut.') }}</p>
  </FloatingDetailDialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiMessage } from '../../types/codex'
import { IconCodexCheckMd, IconCodexCopy, IconCodexX } from '../icons/codex'
import FloatingDetailDialog from './FloatingDetailDialog.vue'
import ThreadToolOutput from './ThreadToolOutput.vue'
import { inlineThreadToolOutput, readThreadToolOutput } from './threadToolOutputContent'
import { copyText } from './threadConversationContext'

const props = defineProps<{ threadId: string; message: UiMessage }>()
const emit = defineEmits<{ close: [] }>()
const { t } = useUiLanguage()
const title = computed(() => props.message.commandExecution ? t('Command output') : t('Tool output'))
const copying = ref(false)
const copied = ref(false)
const copyError = ref(false)
let active = true
let reset: ReturnType<typeof setTimeout> | undefined

async function copyOutput(): Promise<void> {
  if (copying.value) return
  const { threadId, message } = props
  copying.value = true
  copyError.value = false
  try {
    const output = await readThreadToolOutput(threadId, message)
    if (!active || props.threadId !== threadId || props.message.id !== message.id || props.message.turnId !== message.turnId) return
    copied.value = await copyText(output)
    if (!active) return
    copyError.value = !copied.value
    if (reset !== undefined) clearTimeout(reset)
    reset = setTimeout(() => { copied.value = false }, 1600)
  } catch {
    if (active) copyError.value = true
  } finally {
    if (active) copying.value = false
  }
}

onBeforeUnmount(() => { active = false; if (reset !== undefined) clearTimeout(reset) })
</script>

<style scoped>
@reference "tailwindcss";
.tool-output-preview-header { @apply flex min-h-12 shrink-0 items-center justify-between gap-3 border-b px-4 py-2; border-color: var(--codex-border); }
.tool-output-preview-header strong { @apply text-sm font-medium; }
.tool-output-preview-actions { @apply flex shrink-0 items-center gap-1; }
.tool-output-preview-actions button { @apply inline-flex size-8 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent disabled:cursor-default disabled:opacity-50; color: var(--codex-muted-text); }
.tool-output-preview-actions button:enabled:hover { background: var(--codex-control-hover); color: var(--codex-text); }
.tool-output-preview-actions button:focus-visible { outline: 2px solid var(--codex-focus-ring); outline-offset: -2px; }
.tool-output-preview-actions svg { @apply size-4; }
.tool-output-preview-command { @apply m-0 max-h-36 shrink-0 overflow-auto whitespace-pre-wrap border-b px-4 py-3; border-color: var(--codex-border); color: var(--codex-muted-text); font: 12px/1.6 var(--codex-code-font-family); overflow-wrap: anywhere; }
.tool-output-preview-content { @apply flex min-h-0 flex-1 flex-col overflow-hidden p-4; }
.tool-output-preview-content :deep(.thread-tool-output) { @apply flex min-h-0 flex-1 flex-col; }
.tool-output-preview-content :deep(.thread-tool-output-text) { min-height: 0; max-height: none; flex: 1 1 auto; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--codex-scrollbar-thumb) transparent; }
.tool-output-preview-error { @apply m-0 shrink-0 px-4 pb-3 text-xs; color: var(--codex-change-removed); }
</style>
