<template>
  <button
    ref="trigger"
    type="button"
    class="message-actions-trigger"
    :data-message-action-trigger="messageKey"
    aria-haspopup="menu"
    :aria-expanded="open"
    :aria-controls="open ? menuId : undefined"
    :aria-label="t('More actions')"
    :data-tooltip="open ? undefined : t('More actions')"
    @click="open = !open"
    @keydown.down.up.prevent.stop="open = true"
  >
    <IconCodexThreeDots class="message-actions-icon" />
  </button>
  <Teleport v-if="open" to="body">
    <div
      :id="menuId"
      ref="menu"
      class="message-action-menu"
      :data-message-action-menu="messageKey"
      :style="floatingStyles"
      role="menu"
      :aria-label="t('More actions')"
      @pointerdown.self.prevent
      @keydown.esc.prevent.stop="closeAndFocusTrigger"
      @keydown.tab.stop="closeAndFocusTrigger"
      @keydown.up.down.home.end.prevent.stop
    >
      <button
        ref="item"
        type="button"
        class="message-action-menu-item"
        role="menuitem"
        tabindex="-1"
        @click="select"
      >
        <IconCodexEdit v-if="action === 'edit'" class="message-edit-icon" />
        <IconCodexWorktree v-else class="message-fork-icon" />
        <span>{{ t(action === 'edit' ? 'Edit this message' : 'Fork thread from this response') }}</span>
      </button>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, useId, watch } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexEdit, IconCodexThreeDots, IconCodexWorktree } from '../icons/codex'
import { useComposerPopover } from './useComposerPopover'

const props = defineProps<{ messageKey: string; action: 'edit' | 'fork' }>()
const emit = defineEmits<{ edit: []; fork: [] }>()
const { t } = useUiLanguage()
const menuId = useId()
const open = ref(false)
const trigger = ref<HTMLButtonElement | null>(null)
const menu = ref<HTMLElement | null>(null)
const item = ref<HTMLButtonElement | null>(null)
const { floatingStyles } = useComposerPopover(trigger, menu, props.action === 'edit' ? 'bottom-end' : 'bottom-start', false)

function closeAndFocusTrigger(): void {
  open.value = false
  trigger.value?.focus({ preventScroll: true })
}

function select(): void {
  closeAndFocusTrigger()
  if (props.action === 'edit') emit('edit')
  else emit('fork')
}

watch(open, (visible, _, onCleanup) => {
  if (!visible || !trigger.value) return
  item.value?.focus({ preventScroll: true })
  const visibility = new IntersectionObserver(([entry]) => {
    if (entry && !entry.intersectionRatio) open.value = false
  }, { threshold: 0.01 })
  visibility.observe(trigger.value)
  const outside = (event: Event) => {
    const target = event.target
    if (target instanceof Node && !trigger.value?.contains(target) && !menu.value?.contains(target)) open.value = false
  }
  const listeners = new AbortController()
  const { signal } = listeners
  window.addEventListener('pointerdown', outside, { capture: true, signal })
  window.addEventListener('focusin', outside, { capture: true, signal })
  window.addEventListener('blur', () => { open.value = false }, { signal })
  onCleanup(() => {
    visibility.disconnect()
    listeners.abort()
  })
}, { flush: 'post' })
</script>

<style scoped>
@reference "tailwindcss";

.message-actions-trigger {
  @apply inline-flex size-6 items-center justify-center rounded-md border-0 bg-transparent p-0 transition-colors;
  color: var(--codex-muted-text);
}

.message-actions-trigger:is(:hover, [aria-expanded='true']) {
  color: var(--codex-text);
  background: var(--codex-control-hover);
}

.message-actions-trigger:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
}

.message-actions-icon { @apply size-5; }

.message-action-menu {
  @apply z-[70] w-max overflow-y-auto overscroll-contain rounded-2xl border p-1.5 shadow-lg;
  background: var(--codex-popover-surface);
  border-color: var(--codex-border);
  color: var(--codex-text);
}

.message-action-menu-item {
  @apply flex w-full items-center gap-2 rounded-[10px] border-0 bg-transparent px-2.5 py-1.5 text-start text-[13px] leading-[18px] outline-none;
  color: inherit;
  overflow-wrap: anywhere;
}

.message-action-menu-item:is(:hover, :focus-visible) { background: var(--codex-control-hover); }
.message-action-menu-item svg { @apply size-4 shrink-0; }

@media (pointer: coarse) {
  .message-action-menu-item { @apply min-h-10 text-sm; }
}
</style>
