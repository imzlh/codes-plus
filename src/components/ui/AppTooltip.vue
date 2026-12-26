<template>
  <Teleport v-if="anchor" :to="anchor.closest('dialog[open]') ?? 'body'">
    <div
      :id="id" ref="tooltip" role="tooltip" class="app-tooltip"
      :data-kind="context ? 'context' : undefined"
      :data-side="placement" :style="[floatingStyles, { '--shift-x': (middlewareData.shift?.x ?? 0) + 'px' }]"
    >
      <template v-if="context">
        <div class="app-tooltip-context-heading">
          <strong>{{ context[0] }}</strong>
          <span>{{ context[1] }}</span>
        </div>
        <div class="app-tooltip-context-detail">{{ context[2] }}</div>
        <div class="app-tooltip-context-helper">{{ context[3] }}</div>
      </template>
      <template v-else>
        <span class="app-tooltip-text">{{ text }}</span>
        <kbd v-if="shortcut">{{ shortcut }}</kbd>
      </template>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { autoUpdate, flip, offset, shift, useFloating, type Side } from '@floating-ui/vue'
import { onBeforeUnmount, onMounted, ref, shallowRef, useId } from 'vue'
import { isImeComposingKeydown } from '../../utils/keyboard'

// One delegated host also covers teleported menus and generated Markdown.
// A native modal sits in the top layer, so its tips must be inside it.
type Anchor = HTMLElement | SVGElement
const id = useId()
const anchor = shallowRef<Anchor | null>(null)
const tooltip = ref<HTMLElement | null>(null)
const text = ref('')
const shortcut = ref('')
const context = shallowRef<string[] | null>(null)
const side = ref<Side>('top')
let openedBy: 'hover' | 'focus' | 'click' = 'hover'
let pending: { target: Anchor; timer: number } | undefined
let observer: MutationObserver | undefined

const { floatingStyles, placement, middlewareData } = useFloating(anchor, tooltip, {
  placement: side,
  strategy: 'fixed',
  middleware: [offset(7), flip({ padding: 10 }), shift({ padding: 10, crossAxis: true })],
  whileElementsMounted: (target, tip, update) => autoUpdate(target, tip, () => {
    if (!target.isConnected || !target.getClientRects().length) dismiss()
    else update()
  }),
})

function findAnchor(target: EventTarget | null): Anchor | null {
  return target instanceof Element ? target.closest<Anchor>('[data-tooltip]') : null
}

function cancelPending(): void {
  if (!pending) return
  window.clearTimeout(pending.timer)
  pending = undefined
}

function dismiss(): void {
  cancelPending()
  if (!anchor.value) return
  observer?.disconnect()
  const target = anchor.value
  // Keep any other descriptions, even if they changed while the tip was open.
  const descriptions = target.getAttribute('aria-describedby')?.split(/\s+/).filter(value => value && value !== id)
  if (descriptions?.length) target.setAttribute('aria-describedby', descriptions.join(' '))
  else target.removeAttribute('aria-describedby')
  anchor.value = null
}

function readContent(target: Anchor): void {
  text.value = target.dataset.tooltip?.trim() ?? ''
  shortcut.value = target.dataset.tooltipShortcut?.trim() ?? ''
  const lines = target.dataset.tooltipKind === 'context' ? text.value.split(/\r?\n/) : null
  context.value = lines?.length === 4 ? lines : null
  const placement = target.dataset.tooltipSide
  side.value = placement === 'right' || placement === 'bottom' || placement === 'left' ? placement : 'top'
}

function show(target: Anchor, source: typeof openedBy): void {
  dismiss()
  if (!target.isConnected || !target.getClientRects().length || target.closest('[inert]')) return
  readContent(target)
  if (!text.value) return
  anchor.value = target
  openedBy = source
  const previous = target.getAttribute('aria-describedby') || ''
  target.setAttribute('aria-describedby', (previous + ' ' + id).trim())
  // Only watch the active anchor: live token counts and action labels can
  // change in place while a reader is hovering or using the keyboard.
  observer ??= new MutationObserver(() => {
    if (!anchor.value) return
    readContent(anchor.value)
    if (!text.value) dismiss()
  })
  observer.observe(target, { attributeFilter: ['data-tooltip', 'data-tooltip-shortcut', 'data-tooltip-kind', 'data-tooltip-side'] })
}

function onPointerOver(event: PointerEvent): void {
  if (event.pointerType === 'touch' || event.buttons) return
  const target = findAnchor(event.target)
  if (anchor.value && openedBy === 'focus' && target !== anchor.value) dismiss()
  if (!target || target === anchor.value || target === findAnchor(event.relatedTarget)) return
  dismiss()
  pending = { target, timer: window.setTimeout(() => show(target, 'hover'), 350) }
}

function onPointerOut(event: PointerEvent): void {
  if (event.pointerType === 'touch') return
  const target = findAnchor(event.target)
  if (!target || target === findAnchor(event.relatedTarget)) return
  cancelPending()
  if (target === anchor.value && openedBy === 'hover') dismiss()
}

function onFocus(event: FocusEvent): void {
  const target = findAnchor(event.target)
  if (target && event.target instanceof Element && event.target.matches(':focus-visible')) show(target, 'focus')
  else if (target !== anchor.value) dismiss()
}

function onPress(event: PointerEvent): void {
  cancelPending()
  if (!context.value || anchor.value !== findAnchor(event.target)) dismiss()
}

function onClick(event: MouseEvent): void {
  const target = findAnchor(event.target)
  if (target?.dataset.tooltipKind === 'context' && (target !== anchor.value || openedBy !== 'click')) {
    show(target, 'click')
  } else dismiss()
}

function onKeyDown(event: KeyboardEvent): void {
  if (!anchor.value && pending === undefined) return
  if (isImeComposingKeydown(event)) return
  if (event.key === 'Escape' && anchor.value) {
    // Dismiss the tooltip, not a menu, modal, or running turn underneath it.
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  if (event.key !== 'Shift') dismiss()
}

const listeners = new AbortController()
onMounted(() => {
  const options = { capture: true, signal: listeners.signal }
  document.addEventListener('pointerover', onPointerOver, options)
  document.addEventListener('pointerout', onPointerOut, options)
  document.addEventListener('pointerdown', onPress, options)
  document.addEventListener('click', onClick, options)
  document.addEventListener('focusin', onFocus, options)
  document.addEventListener('focusout', dismiss, options)
  document.addEventListener('scroll', event => {
    // Background transcript streaming may scroll independently of the composer.
    const target = anchor.value ?? pending?.target
    if (target && (event.target === document || (event.target instanceof Element && event.target.contains(target)))) dismiss()
  }, options)
  document.addEventListener('visibilitychange', dismiss, options)
  window.addEventListener('blur', dismiss, options)
  window.addEventListener('hashchange', dismiss, options)
  window.addEventListener('keydown', onKeyDown, options)
})
onBeforeUnmount(() => {
  listeners.abort()
  dismiss()
})
</script>

<style scoped>
.app-tooltip {
  z-index: 150;
  display: flex;
  align-items: center;
  gap: 8px;
  width: max-content;
  max-width: min(24rem, calc(100vw - 20px));
  max-height: calc(100dvh - 20px);
  padding: 5px 10px;
  border-radius: var(--codex-radius-md);
  color: var(--codex-text);
  background: light-dark(var(--codex-popover-surface), #2d2d2d);
  box-shadow: 0 0 0 1px var(--codex-border), 0 2px 5px rgb(0 0 0 / 7%), 0 6px 18px rgb(0 0 0 / 11%);
  font: 450 13px/18px var(--codex-ui-font-family);
  text-align: start;
  overflow-wrap: anywhere;
  pointer-events: none;
}
.app-tooltip-text {
  white-space: pre-line;
  display: -webkit-box;
  -webkit-line-clamp: 8;
  -webkit-box-orient: vertical;
  overflow: hidden;
  max-height: calc(100dvh - 30px);
}
kbd {
  margin-inline-end: -4px;
  border-radius: var(--codex-radius-xs);
  padding-inline: 5px;
  color: var(--codex-muted-text);
  background: var(--codex-control-hover);
  font: inherit;
  font-size: var(--codex-text-sm);
  white-space: nowrap;
}
.app-tooltip[data-kind='context'] {
  display: grid;
  min-width: min(14rem, calc(100vw - 20px));
  gap: 3px;
  padding: 10px 12px;
  border-radius: var(--codex-radius-lg);
  font-variant-numeric: tabular-nums;
  text-wrap: pretty;
}
.app-tooltip[data-kind='context']::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: clamp(12px, 50% - var(--shift-x), 100% - 12px);
  width: 8px;
  height: 8px;
  background: inherit;
  box-shadow: 1px 1px 0 var(--codex-border);
  transform: translate(-50%, 50%) rotate(45deg);
}
.app-tooltip[data-kind='context'][data-side='bottom']::after {
  inset-block: 0 auto;
  transform: translate(-50%, -50%) rotate(225deg);
}
.app-tooltip-context-heading {
  display: flex;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 1px;
}
.app-tooltip-context-heading strong { font-weight: 600; }
.app-tooltip-context-heading span { white-space: nowrap; }
.app-tooltip-context-helper {
  color: var(--codex-muted-text);
  font-size: var(--codex-text-sm);
}
@media (prefers-reduced-motion: no-preference) {
  .app-tooltip {
    transition: opacity 100ms ease-out, translate 115ms ease-out;
    @starting-style { opacity: 0; translate: 0 2px; }
  }
}
</style>
