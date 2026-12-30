<template>
  <Teleport :to="teleportTo">
    <div
      ref="panel"
      class="context-action-menu"
      role="menu"
      tabindex="-1"
      v-bind="$attrs"
      :data-context-menu-owner="ownerId"
      :data-context-menu-level="root ? 'root' : 'submenu'"
      :data-positioned="isPositioned"
      :data-placement="placement"
      :style="[floatingStyles, { visibility: isPositioned ? 'visible' : 'hidden' }]"
      @contextmenu.stop.prevent
      @keydown.stop="onKeydown"
      @pointerenter="onPointerEnter"
      @pointerleave="onPointerLeave"
    >
      <template v-for="(item, index) in items" :key="item.id">
        <div v-if="index && item.dividerBefore" role="separator" />
        <button
          type="button"
          :role="item.checked === undefined || item.children ? 'menuitem' : 'menuitemcheckbox'"
          tabindex="-1"
          class="context-action-menu-item"
          :class="{ danger: item.danger }"
          :data-action="item.id"
          :data-submenu-open="openChild?.id === item.id || undefined"
          :disabled="isContextMenuItemDisabled(item)"
          :aria-keyshortcuts="contextMenuAriaShortcut(item)"
          :aria-checked="item.checked"
          :aria-haspopup="item.children ? 'menu' : undefined"
          :aria-expanded="item.children ? openChild?.id === item.id : undefined"
          :aria-controls="item.children && openChild?.id === item.id ? childPanelId : undefined"
          @mousedown.prevent
          @pointermove="onPointerMove($event, item)"
          @pointerleave="onItemPointerLeave($event, item)"
          @click.stop="activate(item, $event.currentTarget as HTMLElement)"
        >
          <span v-if="hasIcons" class="context-action-menu-icon" aria-hidden="true">
            <IconCodexCheckMd v-if="item.checked" />
            <component :is="item.icon" v-else-if="item.icon" />
          </span>
          <span class="context-action-menu-label">{{ item.label }}</span>
          <span v-if="item.shortcut || item.children" class="context-action-menu-trailing" aria-hidden="true">
            <kbd v-if="item.shortcut">{{ item.shortcut }}</kbd>
            <IconCodexChevronRight v-if="item.children" />
          </span>
        </button>
      </template>
    </div>
    <ContextActionMenuPanel
      v-if="openChild?.children && childAnchor"
      ref="childMenu"
      :id="childPanelId"
      :key="openChild.id"
      :reference="childAnchor"
      :items="openChild.children"
      :owner-id="ownerId"
      :teleport-to="teleportTo"
      :focus-on-open="focusChildOnOpen"
      :aria-label="openChild.label"
      @select="emit('select', $event)"
      @close="emit('close')"
      @return="closeChild(true)"
      @enter="onDescendantEnter"
    />
  </Teleport>
</template>

<script setup lang="ts">
import { autoUpdate, flip, offset, shift, useFloating } from '@floating-ui/vue'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import { isImeComposingKeydown } from '../../utils/keyboard'
import { IconCodexCheckMd, IconCodexChevronRight } from '../icons/codex'
import {
  contextMenuAriaShortcut, contextMenuPointerGrace, findContextMenuTypeaheadMatch,
  isContextMenuItemDisabled, isPointerInContextMenuGrace, matchesContextMenuShortcut,
  type ContextMenuAnchor, type ContextMenuItem, type ContextMenuPointerGrace,
} from './contextActionMenu'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  reference: ContextMenuAnchor | HTMLElement
  items: readonly ContextMenuItem[]
  ownerId: string
  teleportTo: Element | string
  root?: boolean
  focusOnOpen?: boolean
}>()
const emit = defineEmits<{ select: [item: ContextMenuItem]; close: []; return: []; enter: [] }>()
const panel = ref<HTMLElement | null>(null)
const openChildId = ref<string | null>(null)
const openChild = computed(() => props.items.find(item => item.id === openChildId.value) ?? null)
const childAnchor = shallowRef<HTMLElement | null>(null)
const childMenu = ref<{ containsFocus: () => boolean } | null>(null)
const childPanelId = useId()
const focusChildOnOpen = ref(false)
const hasChecks = computed(() => props.items.some(item => item.checked !== undefined))
const hasIcons = computed(() => hasChecks.value || props.items.some(item => Boolean(item.icon)))
const referenceElement = computed(() => {
  if (props.reference instanceof HTMLElement) return props.reference
  const { x, y, target } = props.reference
  return { contextElement: target, getBoundingClientRect: () => new DOMRect(x, y, 0, 0) }
})
const { floatingStyles, isPositioned, placement } = useFloating(referenceElement, panel, {
  strategy: 'fixed',
  placement: props.root ? 'bottom-start' : 'right-start',
  middleware: [offset(props.root ? 2 : 4), flip({ padding: 6 }), shift({ padding: 6, crossAxis: true })],
  whileElementsMounted: autoUpdate,
})
let hoverTimer: ReturnType<typeof setTimeout> | undefined
let closeTimer: ReturnType<typeof setTimeout> | undefined
let searchTimer: ReturnType<typeof setTimeout> | undefined
let search = ''
let pointerGraceTimer: ReturnType<typeof setTimeout> | undefined
let pointerGrace: ContextMenuPointerGrace | undefined
let lastPointerX: number | undefined

function clearPointerGrace(): void {
  clearTimeout(pointerGraceTimer)
  pointerGrace = undefined
}

function clearSearch(): void {
  clearTimeout(searchTimer)
  search = ''
}

function cancelHoverTimers(): void {
  clearTimeout(hoverTimer)
  clearTimeout(closeTimer)
}

function closeChild(restoreFocus = false): void {
  cancelHoverTimers()
  clearPointerGrace()
  const trigger = childAnchor.value
  openChildId.value = null
  childAnchor.value = null
  if (restoreFocus) trigger?.focus({ preventScroll: true })
}

function containsFocus(): boolean {
  return Boolean(panel.value?.contains(document.activeElement) || childMenu.value?.containsFocus())
}

defineExpose({ containsFocus })

function focusFirst(): void {
  const first = panel.value?.querySelector<HTMLButtonElement>('button:enabled') ?? panel.value
  first?.focus({ preventScroll: true })
}

function openSubmenu(item: ContextMenuItem, target: HTMLElement, keyboard: boolean): void {
  // Hover callbacks can outlive the item tree they captured. Resolve the
  // current item so a late hover cannot reopen a removed or disabled parent.
  const currentItem = props.items.find(candidate => candidate.id === item.id)
  if (!currentItem?.children || isContextMenuItemDisabled(currentItem)) return
  item = currentItem
  cancelHoverTimers()
  clearPointerGrace()
  clearSearch()
  focusChildOnOpen.value = keyboard
  childAnchor.value = target
  if (openChild.value?.id === item.id) {
    if (keyboard) {
      const child = document.getElementById(childPanelId)
      ;(child?.querySelector<HTMLButtonElement>('button:enabled') ?? child)?.focus({ preventScroll: true })
    }
    return
  }
  openChildId.value = item.id
}

function activate(item: ContextMenuItem, target: HTMLElement): void {
  if (isContextMenuItemDisabled(item)) return
  if (item.children) openSubmenu(item, target, true)
  else emit('select', item)
}

function onPointerMove(event: PointerEvent, item: ContextMenuItem): void {
  const target = event.currentTarget
  if (event.pointerType !== 'mouse' || !(target instanceof HTMLButtonElement) || target.disabled) return
  const direction = lastPointerX === undefined || lastPointerX === event.clientX ? undefined
    : event.clientX > lastPointerX ? 'right' : 'left'
  lastPointerX = event.clientX
  if (item.id !== openChildId.value && pointerGrace
    && isPointerInContextMenuGrace({ x: event.clientX, y: event.clientY }, direction, pointerGrace)) {
    cancelHoverTimers()
    return
  }
  clearPointerGrace()
  if (target !== document.activeElement) {
    clearSearch()
    target.focus({ preventScroll: true })
  }
  clearTimeout(closeTimer)
  clearTimeout(hoverTimer)
  if (item.children) {
    if (openChild.value?.id !== item.id) hoverTimer = setTimeout(() => openSubmenu(item, target, false), 100)
  } else if (openChild.value) {
    hoverTimer = setTimeout(() => closeChild(), 180)
  }
}

function onItemPointerLeave(event: PointerEvent, item: ContextMenuItem): void {
  if (event.pointerType !== 'mouse' || item.id !== openChildId.value) return
  const child = document.getElementById(childPanelId)
  if (!child) return
  const rect = child.getBoundingClientRect()
  const side = rect.left >= event.clientX ? 'right' : 'left'
  clearPointerGrace()
  clearTimeout(hoverTimer)
  pointerGrace = contextMenuPointerGrace({ x: event.clientX, y: event.clientY }, rect, side)
  pointerGraceTimer = setTimeout(clearPointerGrace, 300)
}

function onDescendantEnter(): void {
  cancelHoverTimers()
  clearPointerGrace()
  emit('enter')
}

function onPointerEnter(): void {
  cancelHoverTimers()
  emit('enter')
}

function onPointerLeave(event: PointerEvent): void {
  if (event.pointerType !== 'mouse') return
  clearTimeout(hoverTimer)
  clearTimeout(closeTimer)
  if (openChild.value) closeTimer = setTimeout(() => closeChild(), pointerGrace ? 300 : 240)
}

function onKeydown(event: KeyboardEvent): void {
  if (isImeComposingKeydown(event)) return
  clearPointerGrace()
  if (event.key === 'Tab') { emit('close'); return }
  if (event.key === 'Escape') {
    event.preventDefault()
    clearSearch()
    if (openChild.value) closeChild(true)
    else if (props.root) emit('close')
    else emit('return')
    return
  }
  const shortcut = props.items.find(item => !isContextMenuItemDisabled(item) && matchesContextMenuShortcut(item, event))
  if (shortcut) {
    event.preventDefault()
    clearSearch()
    if (!event.repeat) {
      const target = Array.from(panel.value?.querySelectorAll<HTMLButtonElement>('button') ?? [])
        .find(button => button.dataset.action === shortcut.id)
      if (target) activate(shortcut, target)
    }
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  if (event.key === 'ArrowLeft' && !props.root) { event.preventDefault(); clearSearch(); emit('return'); return }
  const buttons = Array.from(panel.value?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])
  if (!buttons.length) return
  const current = buttons.findIndex(button => button === document.activeElement)
  if (event.key === 'Enter' || (event.key === ' ' && !search)) {
    const target = buttons[current]
    const item = props.items.find(candidate => candidate.id === target?.dataset.action)
    if (item && target) {
      event.preventDefault()
      if (!event.repeat) activate(item, target)
    }
    return
  }
  if (event.key === 'ArrowRight') {
    clearSearch()
    const target = buttons[current]
    const item = props.items.find(candidate => candidate.id === target?.dataset.action)
    if (item?.children && target) { event.preventDefault(); openSubmenu(item, target, true) }
    return
  }
  if (Array.from(event.key).length === 1 && (!/\s/u.test(event.key) || event.key === ' ' && search)) {
    event.preventDefault()
    clearTimeout(searchTimer)
    search = Array.from(search + event.key).slice(-64).join('')
    searchTimer = setTimeout(clearSearch, 1000)
    const match = findContextMenuTypeaheadMatch(props.items, search, buttons[current]?.dataset.action)
    const target = buttons.find(button => button.dataset.action === match?.id)
    if (target) {
      closeChild()
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'nearest' })
    }
    return
  }
  let next: number
  switch (event.key) {
    case 'Home': case 'PageUp': next = 0; break
    case 'End': case 'PageDown': next = buttons.length - 1; break
    case 'ArrowUp': next = current <= 0 ? buttons.length - 1 : current - 1; break
    case 'ArrowDown': next = (current + 1) % buttons.length; break
    default: return
  }
  event.preventDefault()
  clearSearch()
  closeChild()
  buttons[next]?.focus({ preventScroll: true })
  buttons[next]?.scrollIntoView({ block: 'nearest' })
}

watch(isPositioned, positioned => { if (positioned && props.focusOnOpen) focusFirst() }, { flush: 'post' })
watch(() => props.items, async (_nextItems, previousItems) => {
  const focused = document.activeElement
  const owner = panel.value
  if (!(focused instanceof HTMLButtonElement) || !owner?.contains(focused)) return

  const actionId = focused.dataset.action
  const previousIndex = previousItems.findIndex(item => item.id === actionId)
  if (!actionId || previousIndex < 0) return

  await nextTick()

  const nextItem = props.items.find(item => item.id === actionId)
  if (!isContextMenuItemDisabled(nextItem ?? { disabled: true })) return

  // A caller may deliberately focus something else while this reactive update
  // is queued. Recover only when disabling/removing the focused action itself
  // caused focus to fall to the document or left it on the stale button.
  const active = document.activeElement
  if (active !== document.body && active !== focused) return

  const candidates = [
    ...props.items.slice(Math.max(previousIndex + 1, 0)),
    ...props.items.slice(0, Math.max(previousIndex, 0)).reverse(),
  ]
  for (const candidate of candidates) {
    if (isContextMenuItemDisabled(candidate)) continue
    const button = Array.from(owner.querySelectorAll<HTMLButtonElement>('button:enabled'))
      .find(element => element.dataset.action === candidate.id)
    if (!button) continue
    button.focus({ preventScroll: true })
    button.scrollIntoView({ block: 'nearest' })
    return
  }
  focusFirst()
}, { deep: true, flush: 'pre' })
watch(() => {
  const item = openChild.value
  return openChildId.value !== null && (!item?.children || isContextMenuItemDisabled(item))
}, async invalid => {
  if (!invalid) return
  const restoreFocus = childMenu.value?.containsFocus()
  const parentId = openChildId.value
  closeChild()
  if (!restoreFocus) return
  await nextTick()
  // Preserve an outside focus change while Vue removes the child panel.
  if (!panel.value?.isConnected || (document.activeElement !== document.body
    && !panel.value.contains(document.activeElement))) return
  const parent = Array.from(panel.value.querySelectorAll<HTMLButtonElement>('button:enabled'))
    .find(button => button.dataset.action === parentId)
  if (parent) parent.focus({ preventScroll: true })
  else focusFirst()
})
watch(() => props.reference, async () => {
  clearSearch()
  closeChild()
  await nextTick()
  if (isPositioned.value && props.focusOnOpen) focusFirst()
}, { flush: 'post' })
onBeforeUnmount(() => { cancelHoverTimers(); clearSearch(); clearPointerGrace() })
</script>

<style scoped>
@reference "tailwindcss";

.context-action-menu {
  @apply z-[100] flex w-max select-none flex-col overflow-y-auto overscroll-contain p-1 outline-none;
  min-width: min(200px, calc(100vw - 12px));
  max-width: min(22rem, calc(100vw - 12px));
  max-height: calc(100dvh - 12px);
  border-radius: var(--codex-radius-xl);
  background: var(--codex-popover-surface);
  color: var(--codex-text);
  box-shadow: 0 0 0 0.5px var(--codex-border-heavy), 0 3px 6px rgb(0 0 0 / 6%), 0 8px 24px rgb(0 0 0 / 12%);
  scrollbar-width: thin;
  scrollbar-color: var(--codex-scrollbar-thumb) transparent;
}
.context-action-menu[data-placement^='bottom'] { transform-origin: top left; }
.context-action-menu[data-placement^='top'] { transform-origin: bottom left; }
.context-action-menu[data-placement^='right'] { transform-origin: top left; }
.context-action-menu[data-placement^='left'] { transform-origin: top right; }
.context-action-menu [role='separator'] {
  @apply pointer-events-none mx-2 my-1 h-px shrink-0;
  background: var(--codex-border);
}
.context-action-menu-item {
  @apply flex min-h-[30px] shrink-0 cursor-pointer items-center gap-2 border-0 bg-transparent px-2 py-1 text-start outline-none disabled:cursor-default disabled:opacity-45;
  border-radius: var(--codex-radius-sm);
  color: inherit;
  font-size: calc(var(--codex-ui-font-size) - 1px);
  line-height: 18px;
  overflow-wrap: anywhere;
}
.context-action-menu-item:enabled:hover,
.context-action-menu-item:focus,
.context-action-menu-item[data-submenu-open='true'] { background: var(--codex-control-hover); }
.context-action-menu-item.danger { color: light-dark(#c62c33, #ff8585); }
.context-action-menu-icon { @apply flex size-[17px] shrink-0 items-center justify-center; }
.context-action-menu-icon svg { @apply size-[17px]; stroke-width: 1.6; }
.context-action-menu-label { @apply min-w-0 flex-1; }
.context-action-menu-trailing { @apply ms-auto flex min-w-[17px] shrink-0 items-center justify-end gap-2 ps-4; }
.context-action-menu-trailing svg { @apply size-[14px]; }
.context-action-menu-item kbd {
  @apply shrink-0 whitespace-nowrap text-end;
  font: inherit;
  font-size: var(--codex-text-sm);
  color: var(--codex-muted-text);
}
@media (prefers-reduced-motion: no-preference) {
  .context-action-menu[data-positioned='true'] {
    animation: context-action-menu-in 100ms cubic-bezier(.2, .7, .2, 1) both;
  }
}
@keyframes context-action-menu-in {
  from { opacity: 0; scale: .98; }
  to { opacity: 1; scale: 1; }
}
@media (pointer: coarse) {
  .context-action-menu-item { @apply min-h-10 text-sm; }
}
</style>
