<template>
  <Teleport :to="anchor.target.closest('dialog[open]') ?? 'body'">
    <div
      ref="panel"
      class="context-action-menu"
      role="menu"
      tabindex="-1"
      :aria-label="t('More actions')"
      v-bind="$attrs"
      :style="floatingStyles"
      @contextmenu.stop.prevent
      @keydown.stop="onKeydown"
    >
      <template v-for="(item, index) in items" :key="item.id">
        <div v-if="index && item.dividerBefore" role="separator" />
        <button
          type="button"
          role="menuitem"
          tabindex="-1"
          class="context-action-menu-item"
          :class="{ danger: item.danger }"
          :data-action="item.id"
          :disabled="item.disabled"
          :aria-keyshortcuts="item.shortcut?.length === 1 ? item.shortcut : undefined"
          @mousedown.prevent
          @pointermove="onPointerMove"
          @click.stop="finish(item)"
        >
          <component :is="item.icon" v-if="item.icon" aria-hidden="true" />
          <span>{{ item.label }}</span>
          <kbd v-if="item.shortcut" aria-hidden="true">{{ item.shortcut }}</kbd>
        </button>
      </template>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { autoUpdate, flip, offset, shift, useFloating } from '@floating-ui/vue'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { isImeComposingKeydown } from '../../utils/keyboard'
import type { ContextMenuAnchor, ContextMenuItem } from './contextActionMenu'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ anchor: ContextMenuAnchor; items: readonly ContextMenuItem[] }>()
const emit = defineEmits<{ select: [id: string]; close: [] }>()
const { t } = useUiLanguage()
const panel = ref<HTMLElement | null>(null)
const point = computed(() => {
  const { x, y, target } = props.anchor
  return { contextElement: target, getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }
})
const { floatingStyles } = useFloating(point, panel, {
  strategy: 'fixed',
  placement: 'bottom-start',
  middleware: [offset(2), flip({ padding: 6 }), shift({ padding: 6, crossAxis: true })],
  whileElementsMounted: autoUpdate,
})

const listeners = new AbortController()

function finish(item?: ContextMenuItem): void {
  if (item?.disabled || listeners.signal.aborted) return
  listeners.abort()
  const trigger = props.anchor.target.closest<HTMLElement>(
    'button, a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), '
    + '[contenteditable="true"], [tabindex], dialog[open]',
  )
  trigger?.focus({ preventScroll: true })
  if (item) emit('select', item.id)
  emit('close')
}

function dismiss(): void {
  listeners.abort()
  emit('close')
}

function dismissOutside(event: Event): void {
  const target = event.target
  if (target instanceof Node && panel.value?.contains(target)) return
  const trigger = props.anchor.target
  if (target instanceof Node && trigger.contains(target) && trigger.matches('[aria-haspopup="menu"][aria-expanded="true"]')
    && (event.type === 'focusin' || (event instanceof PointerEvent && event.button === 0))) return
  dismiss()
}

function onPointerMove(event: PointerEvent): void {
  const target = event.currentTarget
  if (event.pointerType === 'mouse' && target instanceof HTMLElement && target !== document.activeElement) target.focus({ preventScroll: true })
}

function focusFirst(): void {
  const first = panel.value?.querySelector<HTMLButtonElement>('button:enabled') ?? panel.value
  first?.focus({ preventScroll: true })
}

function onKeydown(event: KeyboardEvent): void {
  if (isImeComposingKeydown(event)) return
  if (event.key === 'Escape' || event.key === 'Tab') {
    if (event.key === 'Escape') event.preventDefault()
    finish()
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  const shortcut = props.items.find(item => !item.disabled && item.shortcut?.length === 1
    && item.shortcut.toUpperCase() === event.key.toUpperCase())
  if (shortcut) {
    event.preventDefault()
    if (!event.repeat) finish(shortcut)
    return
  }
  const buttons = Array.from(panel.value?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])
  if (!buttons.length) return
  const current = buttons.findIndex(button => button === document.activeElement)
  let next: number
  switch (event.key) {
    case 'Home': next = 0; break
    case 'End': next = buttons.length - 1; break
    case 'ArrowUp': next = current <= 0 ? buttons.length - 1 : current - 1; break
    case 'ArrowDown': next = (current + 1) % buttons.length; break
    default: return
  }
  event.preventDefault()
  buttons[next]?.focus()
}

watch([() => props.anchor.target, () => props.anchor.x, () => props.anchor.y], focusFirst, { flush: 'post' })
onMounted(() => {
  focusFirst()
  const options = { capture: true, signal: listeners.signal }
  window.addEventListener('pointerdown', dismissOutside, options)
  window.addEventListener('focusin', dismissOutside, options)
  window.addEventListener('wheel', dismissOutside, { ...options, passive: true })
  document.addEventListener('scroll', event => {
    if (event.target === document || (event.target instanceof Element && event.target.contains(props.anchor.target))) dismiss()
  }, options)
  window.addEventListener('blur', dismiss, { signal: listeners.signal })
})
onBeforeUnmount(() => listeners.abort())
</script>

<style scoped>
@reference "tailwindcss";

.context-action-menu {
  @apply z-[100] flex w-max select-none flex-col overflow-y-auto overscroll-contain p-1 outline-none;
  min-width: min(180px, calc(100vw - 12px));
  max-width: min(22rem, calc(100vw - 12px));
  max-height: calc(100dvh - 12px);
  border-radius: var(--codex-radius-2xl);
  background: var(--codex-popover-surface);
  color: var(--codex-text);
  box-shadow: 0 0 0 0.5px var(--codex-border-heavy), 0 3px 6px rgb(0 0 0 / 6%), 0 8px 24px rgb(0 0 0 / 12%);
  scrollbar-width: thin;
  scrollbar-color: var(--codex-scrollbar-thumb) transparent;
}
.context-action-menu [role='separator'] {
  @apply pointer-events-none mx-2 my-1 h-px shrink-0;
  background: var(--codex-border);
}
.context-action-menu-item {
  @apply flex min-h-[30px] shrink-0 cursor-pointer items-center gap-2 border-0 bg-transparent px-2 py-1 text-start outline-none disabled:cursor-default disabled:opacity-45;
  border-radius: var(--codex-radius-lg);
  color: inherit;
  font-size: calc(var(--codex-ui-font-size) - 1px);
  line-height: 18px;
  overflow-wrap: anywhere;
}
.context-action-menu-item:focus { background: var(--codex-control-hover); }
.context-action-menu-item.danger { color: light-dark(#c62c33, #ff8585); }
.context-action-menu-item svg { @apply size-[17px] shrink-0; stroke-width: 1.6; }
.context-action-menu-item kbd {
  @apply ms-auto ps-4 text-end;
  font: inherit;
  font-size: var(--codex-text-sm);
  color: var(--codex-muted-text);
}
@media (pointer: coarse) {
  .context-action-menu-item { @apply min-h-10 text-sm; }
}
</style>
