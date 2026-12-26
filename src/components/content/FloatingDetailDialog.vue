<template>
  <dialog
    ref="dialog"
    class="floating-detail-dialog"
    v-bind="$attrs"
    @cancel.prevent="emit('close')"
    @keydown.esc="onEscape"
    @click.self="onBackdropClick"
  >
    <slot />
  </dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { isImeComposingKeydown } from '../../utils/keyboard'

defineOptions({ inheritAttrs: false })

const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)

function onEscape(event: KeyboardEvent): void {
  if (event.repeat || isImeComposingKeydown(event)) event.preventDefault()
}

function onBackdropClick(event: MouseEvent): void {
  const bounds = dialog.value?.getBoundingClientRect()
  if (bounds && (event.clientX < bounds.left || event.clientX >= bounds.right
    || event.clientY < bounds.top || event.clientY >= bounds.bottom)) emit('close')
}

onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())
</script>

<style scoped>
@reference "tailwindcss";

.floating-detail-dialog {
  @apply fixed m-0 min-h-0 min-w-0 flex-col overflow-hidden border p-0 outline-none;
  --gap: 16px;
  --top: max(var(--gap), env(safe-area-inset-top));
  --right: max(var(--gap), env(safe-area-inset-right));
  --bottom: max(var(--gap), env(safe-area-inset-bottom));
  --left: max(var(--gap), env(safe-area-inset-left));
  inset: var(--top) var(--right) auto auto;
  width: var(--detail-width, 540px);
  max-width: calc(100vw - var(--left) - var(--right));
  height: var(--detail-height, 100dvh);
  max-height: calc(100dvh - var(--top) - var(--bottom));
  border-radius: 18px;
  border-color: var(--codex-border-heavy);
  background: var(--codex-bg);
  color: var(--codex-text);
  box-shadow: 0 16px 48px rgb(0 0 0 / 18%), 0 2px 8px rgb(0 0 0 / 6%);
}

.floating-detail-dialog[open] { display: flex; }
.floating-detail-dialog::backdrop { background: rgb(0 0 0 / 24%); }

@media (max-width: 920px) {
  .floating-detail-dialog { --gap: 10px; }
}
</style>
