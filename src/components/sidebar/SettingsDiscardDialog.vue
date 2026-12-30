<template>
  <dialog
    ref="dialog"
    class="settings-discard-dialog"
    tabindex="-1"
    :aria-labelledby="titleId"
    :aria-describedby="descriptionId"
    @keydown.stop="onKeydown"
    @cancel.prevent="emit('cancel')"
    @click.self="onBackdropClick"
  >
    <h2 :id="titleId">{{ t('Discard changes?') }}</h2>
    <p :id="descriptionId" :role="saving ? 'status' : undefined">
      {{ t(saving ? 'A change is still being saved. Leaving stops the remaining changes. Changes already sent may still be saved.' : 'You have unsaved changes. Discard them and continue?') }}
    </p>
    <div class="settings-discard-actions">
      <button type="button" autofocus @click="emit('cancel')">{{ t('Keep editing') }}</button>
      <button type="button" class="settings-discard-confirm" @click="emit('discard')">{{ t('Discard changes') }}</button>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { isImeComposingKeydown } from '../../utils/keyboard'

defineProps<{ saving: boolean }>()
const emit = defineEmits<{ cancel: []; discard: [] }>()
const { t } = useUiLanguage()
const dialog = ref<HTMLDialogElement | null>(null)
const titleId = useId()
const descriptionId = useId()
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && (event.repeat || isImeComposingKeydown(event))) event.preventDefault()
  if (event.key !== 'Tab') return
  const buttons = Array.from(dialog.value?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? [])
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
  if (index >= 0 && (event.shiftKey ? index > 0 : index < buttons.length - 1)) return
  event.preventDefault()
  buttons.at(event.shiftKey ? -1 : 0)?.focus()
}
function onBackdropClick(event: MouseEvent): void {
  const bounds = dialog.value?.getBoundingClientRect()
  if (bounds && (event.clientX < bounds.left || event.clientX >= bounds.right
    || event.clientY < bounds.top || event.clientY >= bounds.bottom)) emit('cancel')
}
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())
</script>

<style scoped>
@reference "tailwindcss";
.settings-discard-dialog {
  @apply m-auto border-0 p-5 outline-none;
  width: min(420px, calc(100vw - 32px));
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  border-radius: var(--codex-radius-2xl);
  background: var(--codex-popover-surface);
  color: var(--codex-text);
  box-shadow: 0 0 0 .5px var(--codex-border), 0 12px 40px rgb(0 0 0 / 18%);
  font-size: var(--codex-ui-font-size);
}
.settings-discard-dialog::backdrop { background: rgb(0 0 0 / 24%); }
.settings-discard-dialog h2 { @apply m-0 text-base font-semibold; }
.settings-discard-dialog p { @apply mb-5 mt-2 text-sm leading-5; color: var(--codex-muted-text); }
.settings-discard-actions { @apply flex flex-wrap justify-end gap-2; }
.settings-discard-actions button {
  @apply min-h-9 cursor-pointer rounded-lg border px-3 font-medium transition-colors disabled:cursor-default disabled:opacity-40;
  border-color: var(--codex-border);
  background: var(--codex-bg);
}
.settings-discard-actions button:hover:not(:disabled) { background: var(--codex-control-hover); }
.settings-discard-actions .settings-discard-confirm { color: var(--codex-change-removed); }
.settings-discard-actions button:focus-visible { outline: 2px solid var(--codex-focus-ring); outline-offset: 2px; }
</style>
