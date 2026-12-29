<template>
  <ContextActionMenuPanel
    :reference="anchor"
    :items="items"
    :owner-id="ownerId"
    :teleport-to="anchor.target.closest('dialog[open]') ?? 'body'"
    :aria-label="t('More actions')"
    v-bind="$attrs"
    root
    focus-on-open
    @select="finish"
    @close="finish()"
  />
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, useId } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import ContextActionMenuPanel from './ContextActionMenuPanel.vue'
import type { ContextMenuAnchor, ContextMenuItem } from './contextActionMenu'

defineOptions({ inheritAttrs: false })
const props = defineProps<{ anchor: ContextMenuAnchor; items: readonly ContextMenuItem[] }>()
const emit = defineEmits<{ select: [id: string]; close: [] }>()
const { t } = useUiLanguage()
const ownerId = useId()
const previousFocus = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null
const listeners = new AbortController()

function finish(item?: ContextMenuItem): void {
  if (item?.disabled || listeners.signal.aborted) return
  listeners.abort()
  const trigger = props.anchor.target.closest<HTMLElement>(
    'button, a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), '
    + '[contenteditable="true"], [tabindex], dialog[open]',
  )
  const returnTarget = trigger ?? previousFocus
  if (returnTarget?.isConnected) returnTarget.focus({ preventScroll: true })
  if (item) emit('select', item.id)
  emit('close')
}

function dismiss(): void {
  if (listeners.signal.aborted) return
  listeners.abort()
  emit('close')
}

function dismissOutside(event: Event): void {
  const target = event.target
  if (target instanceof Element && target.closest('[data-context-menu-owner]')?.getAttribute('data-context-menu-owner') === ownerId) return
  const trigger = props.anchor.target
  if (target instanceof Node && trigger.contains(target) && trigger.matches('[aria-haspopup="menu"][aria-expanded="true"]')
    && (event.type === 'focusin' || (event instanceof PointerEvent && event.button === 0))) return
  dismiss()
}

onMounted(() => {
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
