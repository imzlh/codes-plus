<template>
  <div
    ref="panel"
    class="project-menu-panel"
    role="menu"
    :aria-label="t('Project actions')"
    :style="floatingStyles"
    @mousedown.self.prevent
    @keydown="onKeydown"
    @contextmenu.prevent
  >
    <template v-for="item in items" :key="item.action">
      <div v-if="item.separator" class="project-menu-separator" role="separator" />
      <button
        class="project-menu-item"
        role="menuitem"
        type="button"
        tabindex="-1"
        :aria-keyshortcuts="item.key || undefined"
        @pointerenter="focusItem"
        @click="select(item.action)"
      >
        <component :is="item.icon" aria-hidden="true" />
        <span>{{ t(item.label) }}</span>
        <kbd v-if="item.key" aria-hidden="true">{{ item.key }}</kbd>
      </button>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { autoUpdate, flip, offset, shift, useFloating, type ReferenceElement } from '@floating-ui/vue'
import { IconFolderOpen, IconPin, IconPinFilled } from '@tabler/icons-vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { isImeComposingKeydown } from '../../utils/keyboard'
import { IconCodexArchive, IconCodexSettingsCog, IconCodexX } from '../icons/codex'

export type ProjectMenuAction = 'pin' | 'settings' | 'open' | 'archive' | 'remove'

const props = defineProps<{
  trigger: HTMLElement
  point?: { x: number; y: number }
  pinned: boolean
}>()
const emit = defineEmits<{ select: [action: ProjectMenuAction]; close: [] }>()
const { t } = useUiLanguage()
const items = computed(() => [
  { action: 'pin', label: props.pinned ? 'Unpin project' : 'Pin project', icon: props.pinned ? IconPinFilled : IconPin, key: 'P', separator: false },
  { action: 'settings', label: 'Local project settings', icon: IconCodexSettingsCog, key: 'E', separator: false },
  { action: 'open', label: 'Open in file manager', icon: IconFolderOpen, key: 'O', separator: true },
  { action: 'archive', label: 'Archive chats', icon: IconCodexArchive, key: 'A', separator: true },
  { action: 'remove', label: 'Remove project', icon: IconCodexX, key: '', separator: true },
] as const)
const panel = ref<HTMLElement | null>(null)
const anchor = computed<ReferenceElement>(() => {
  const point = props.point
  if (!point) return props.trigger
  return { getBoundingClientRect: () => new DOMRect(point.x, point.y, 0, 0), contextElement: props.trigger }
})
const { floatingStyles } = useFloating(anchor, panel, {
  strategy: 'fixed',
  placement: 'bottom-start',
  whileElementsMounted: autoUpdate,
  middleware: [offset(() => props.point ? 0 : 4), flip({ padding: 8 }), shift({ padding: 8, crossAxis: true })],
})

function focusItem(event: PointerEvent): void {
  if (event.pointerType === 'mouse' && event.currentTarget instanceof HTMLElement) event.currentTarget.focus({ preventScroll: true })
}

function select(action: ProjectMenuAction): void {
  props.trigger.focus({ preventScroll: true })
  emit('select', action)
}

function onKeydown(event: KeyboardEvent): void {
  if (isImeComposingKeydown(event) || event.ctrlKey || event.altKey || event.metaKey) return
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') event.preventDefault()
    event.stopPropagation()
    props.trigger.focus({ preventScroll: true })
    emit('close')
    return
  }
  const item = items.value.find((entry) => entry.key && entry.key === event.key.toUpperCase())
  if (item) {
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) select(item.action)
    return
  }
  const buttons = Array.from(panel.value?.querySelectorAll('button') ?? [])
  const current = buttons.findIndex((button) => button === document.activeElement)
  let next: number
  switch (event.key) {
    case 'Home': next = 0; break
    case 'End': next = buttons.length - 1; break
    case 'ArrowUp': next = (current + buttons.length - 1) % buttons.length; break
    case 'ArrowDown': next = (current + 1) % buttons.length; break
    default: return
  }
  event.preventDefault()
  event.stopPropagation()
  buttons[next]?.focus()
}

function closeOutside(event: Event): void {
  const target = event.target
  if (target instanceof Node && !panel.value?.contains(target) && !props.trigger.contains(target)) emit('close')
}

const listeners = new AbortController()
onMounted(() => {
  panel.value?.querySelector('button')?.focus({ preventScroll: true })
  const { signal } = listeners
  window.addEventListener('pointerdown', closeOutside, { capture: true, signal })
  window.addEventListener('focusin', closeOutside, { capture: true, signal })
  window.addEventListener('blur', () => emit('close'), { signal })
})
onBeforeUnmount(() => listeners.abort())
</script>

<style scoped>
@reference "tailwindcss";

.project-menu-panel {
  @apply z-[80] flex flex-col overflow-y-auto rounded-2xl p-1.5 shadow-lg;
  width: min(12.75rem, calc(100vw - 16px));
  max-height: calc(100dvh - 16px);
  background: light-dark(#fff, #292929);
  color: var(--codex-text);
  outline: 0.5px solid var(--codex-border-light);
}

.project-menu-item {
  @apply flex min-h-[30px] shrink-0 items-center gap-1.5 rounded-xl px-2 text-left text-[13px];
  color: inherit;
}

.project-menu-item:focus {
  outline: none;
  background: var(--codex-control-hover);
}

.project-menu-item svg {
  @apply size-[17px] shrink-0;
  stroke-width: 1.6;
}

.project-menu-item kbd {
  @apply ms-auto min-w-4 text-center font-sans text-xs;
  color: var(--codex-activity-text);
}

.project-menu-separator {
  @apply pointer-events-none mx-2 my-1 h-px shrink-0;
  background: var(--codex-border);
}
</style>
