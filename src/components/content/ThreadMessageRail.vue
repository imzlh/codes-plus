<template>
  <div v-if="shown" class="thread-message-rail-layer">
    <nav ref="rail" class="thread-message-rail" :aria-label="t('User messages')" @pointerleave="onPointerLeave" @keydown="onRailKeydown">
      <div
        ref="ticks"
        v-memo="[prompts, visibleIndices, tabIndex, activePosition, previewIndex, uiLanguage]"
        class="thread-message-rail-ticks"
      >
        <button
          v-for="item in prompts"
          :key="item.key"
          :ref="el => setTick(item.index, el)"
          type="button"
          class="thread-message-tick"
          :class="{ 'is-visible': visibleIndices.has(item.index) }"
          :data-entry-key="item.key"
          :data-entry-index="item.index"
          :data-position="item.position"
          :aria-label="t('Jump to user message {position}', { position: item.position })"
          :aria-current="visibleIndices.has(item.index) ? 'location' : undefined"
          :aria-describedby="previewIndex === item.index ? previewId : undefined"
          :tabindex="tabIndex === item.index ? 0 : -1"
          @click="jump(item.index)"
          @pointerenter="onPointerEnter(item.index)"
          @focus="onFocus(item.index)"
          @blur="onBlur"
          @pointerdown="onPointerDown"
        ><span class="thread-message-tick-line" :style="{ '--rail-scale': lineScale(item.position) }" aria-hidden="true" /></button>
      </div>
      <div v-if="previewPrompt" :id="previewId" class="thread-message-preview" role="tooltip">
        <p class="thread-message-preview-prompt">{{ previewPrompt.preview }}</p>
        <p v-if="previewPrompt.answer" class="thread-message-preview-answer">{{ previewPrompt.answer }}</p>
      </div>
    </nav>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { ConversationEntry } from './threadWorkedGrouping'
import {
  buildThreadMessageRailIndex,
  buildThreadMessageRailPrompt,
  findNextThreadMessageRailIndex,
} from './threadMessageRail'

const props = defineProps<{
  entries: readonly ConversationEntry[]
  activeThreadId: string
  container: HTMLElement | null
  isComplete: boolean
  isLoading: boolean
  readOnly?: boolean
}>()
const emit = defineEmits<{ jump: [index: number, instant?: boolean] }>()
const { t, uiLanguage } = useUiLanguage()
const rail = ref<HTMLElement | null>(null)
const ticks = ref<HTMLDivElement | null>(null)
const visibleKeys = ref(new Set<string>())
const focusIndex = ref(-1)
const hoverIndex = ref(-1)
const previewIndex = ref(-1)
const lastNavigationPromptIndex = ref(-1)
const hasRoom = ref(false)
const overflow = ref(false)
const previewId = 'thread-prompt-preview-' + Math.random().toString(36).slice(2, 10)
const tickElements = new Map<number, HTMLButtonElement>()
let previewTimer: ReturnType<typeof setTimeout> | undefined
let closeTimer: ReturnType<typeof setTimeout> | undefined
let highlightTimer: ReturnType<typeof setTimeout> | undefined
let highlightedCard: HTMLElement | undefined
let pointerStart: { id: number; y: number; moved: boolean; index: number } | undefined
let suppressClickUntil = 0

const transcript = computed<ReturnType<typeof buildThreadMessageRailIndex>>(previous => buildThreadMessageRailIndex(
  props.readOnly || props.isLoading || !props.isComplete ? [] : props.entries, props.activeThreadId, previous,
))
const prompts = computed(() => transcript.value.prompts)
const visibleIndices = computed(() => {
  const indices = new Set<number>()
  for (const key of visibleKeys.value) {
    const index = transcript.value.ownerByKey.get(key)
    if (index !== undefined) indices.add(index)
  }
  return indices
})
const currentIndex = computed(() => visibleIndices.value.size
  ? Math.max(...visibleIndices.value) : prompts.value.at(-1)?.index ?? -1)
const tabIndex = computed(() => focusIndex.value >= 0 ? focusIndex.value : currentIndex.value)
const activePosition = computed(() => {
  const index = hoverIndex.value >= 0 ? hoverIndex.value : focusIndex.value
  return index >= 0 ? prompts.value.find(item => item.index === index)?.position : undefined
})
const previewPrompt = computed(() => {
  if (previewIndex.value < 0) return
  const item = prompts.value.find(item => item.index === previewIndex.value)
  if (item) return buildThreadMessageRailPrompt(props.entries, item.index, item.position, props.activeThreadId, t)
})
const previewTop = computed(() => {
  const element = tickElements.get(previewIndex.value)
  return element && rail.value ? element.getBoundingClientRect().top - rail.value.getBoundingClientRect().top + element.offsetHeight / 2 : 0
})
const shown = computed(() => hasRoom.value && overflow.value
  && !props.readOnly && !props.isLoading && props.isComplete && prompts.value.length >= 4)

function updateGeometry(): void {
  const container = props.container
  if (!container || props.readOnly || props.isLoading || !props.isComplete || prompts.value.length < 4) {
    overflow.value = false
    hasRoom.value = false
    return
  }
  overflow.value = container.scrollHeight > container.clientHeight + 1
  // The current virtual window may contain only work rows. Their left edge
  // still represents the available gutter for the rail.
  const firstRow = container.querySelector<HTMLElement>('.conversation-item .message-row')
  const left = firstRow?.getBoundingClientRect().left ?? Number.POSITIVE_INFINITY
  hasRoom.value = left - container.getBoundingClientRect().left >= 48
}
function lineScale(position: number): number {
  if (activePosition.value === undefined) return 6 / 26
  const distance = Math.abs(position - activePosition.value)
  return (distance === 0 ? 26 : distance === 1 ? 20 : distance === 2 ? 14 : distance === 3 ? 10 : 6) / 26
}
function setTick(index: number, element: unknown): void {
  if (element instanceof HTMLButtonElement) tickElements.set(index, element)
  else tickElements.delete(index)
}
function ensureTickVisible(index: number): void {
  const box = ticks.value
  const button = tickElements.get(index)
  if (!box || !button) return
  if (button.offsetTop < box.scrollTop) box.scrollTop = button.offsetTop
  else if (button.offsetTop + button.offsetHeight > box.scrollTop + box.clientHeight)
    box.scrollTop = button.offsetTop + button.offsetHeight - box.clientHeight
}
function onPointerEnter(index: number): void {
  if (closeTimer) clearTimeout(closeTimer)
  closeTimer = undefined
  hoverIndex.value = index
  if (previewIndex.value < 0) {
    if (previewTimer) clearTimeout(previewTimer)
    previewTimer = undefined
    previewTimer = setTimeout(() => { previewIndex.value = index; previewTimer = undefined }, 150)
  } else previewIndex.value = index
}
function onFocus(index: number): void {
  focusIndex.value = index
  previewIndex.value = index
  ensureTickVisible(index)
}
function onBlur(event: FocusEvent): void {
  if (event.relatedTarget instanceof Node && rail.value?.contains(event.relatedTarget)) return
  focusIndex.value = -1
  if (hoverIndex.value < 0) previewIndex.value = -1
}
function onPointerLeave(): void {
  if (previewTimer) clearTimeout(previewTimer)
  previewTimer = undefined
  if (closeTimer) clearTimeout(closeTimer)
  hoverIndex.value = -1
  closeTimer = setTimeout(() => { if (focusIndex.value < 0) previewIndex.value = -1 }, 80)
}
async function highlight(index: number): Promise<void> {
  await nextTick()
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  const prompt = prompts.value.find(item => item.index === index)
  const row = prompt
    ? [...(props.container?.querySelectorAll<HTMLElement>('[data-entry-key]') ?? [])]
      .find(element => element.dataset.entryKey === prompt.key)
    : null
  const card = row?.querySelector<HTMLElement>('.message-card[data-role="user"]')
  if (!card) return
  highlightedCard?.classList.remove('message-rail-highlight')
  card.classList.remove('message-rail-highlight')
  void card.offsetWidth
  card.classList.add('message-rail-highlight')
  highlightedCard = card
  if (highlightTimer) clearTimeout(highlightTimer)
  highlightTimer = setTimeout(() => card.classList.remove('message-rail-highlight'), 1500)
}
function jump(index: number, instant = false): void {
  if (Date.now() < suppressClickUntil || !prompts.value.some(item => item.index === index)) return
  focusIndex.value = index
  lastNavigationPromptIndex.value = index
  hoverIndex.value = -1
  previewIndex.value = -1
  emit('jump', index, instant)
  void highlight(index)
}
function nearestIndex(y: number): number {
  const box = ticks.value
  if (!box || !prompts.value.length) return -1
  const position = Math.max(0, Math.min(box.scrollHeight - 1, y - box.getBoundingClientRect().top + box.scrollTop))
  return prompts.value[Math.max(0, Math.min(prompts.value.length - 1, Math.floor(position / 10)))]?.index ?? -1
}
function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || event.isPrimary === false) return
  const button = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null
  pointerStart = { id: event.pointerId, y: event.clientY, moved: false, index: Number(button?.dataset.entryIndex ?? -1) }
  window.addEventListener('pointermove', onPointerMove, { passive: true })
  window.addEventListener('pointerup', onPointerUp, { once: true })
  window.addEventListener('pointercancel', onPointerUp, { once: true })
}
function onPointerMove(event: PointerEvent): void {
  if (!pointerStart || event.pointerId !== pointerStart.id || (!pointerStart.moved && Math.abs(event.clientY - pointerStart.y) < 6)) return
  pointerStart.moved = true
  const index = nearestIndex(event.clientY)
  if (index < 0 || index === pointerStart.index) return
  hoverIndex.value = index
  previewIndex.value = index
  ensureTickVisible(index)
  suppressClickUntil = Date.now() + 350
  focusIndex.value = index
  lastNavigationPromptIndex.value = index
  emit('jump', index, true)
  void highlight(index)
  pointerStart.index = index
}
function onPointerUp(event: PointerEvent): void {
  if (!pointerStart || event.pointerId !== pointerStart.id) return
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerUp)
  pointerStart = undefined
}
function onRailKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && previewIndex.value >= 0) {
    previewIndex.value = -1
    return
  }
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return
  const button = event.target instanceof HTMLElement ? event.target.closest<HTMLButtonElement>('.thread-message-tick') : null
  if (!button) return
  const position = Number(button.dataset.position) - 1
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? prompts.value.length - 1
    : Math.max(0, Math.min(prompts.value.length - 1, position + (event.key === 'ArrowDown' ? 1 : -1)))
  const item = prompts.value[next]
  if (!item) return
  event.preventDefault()
  focusIndex.value = item.index
  ensureTickVisible(item.index)
  tickElements.get(item.index)?.focus({ preventScroll: true })
}
function onGlobalKeydown(event: KeyboardEvent): void {
  if (!shown.value) return
  if (event.key === 'Escape' && !event.defaultPrevented && previewIndex.value >= 0
    && !document.querySelector('[aria-modal="true"]:not([inert])')) {
    const escapeTarget = event.target
    if (escapeTarget instanceof Node && (rail.value?.contains(escapeTarget) || props.container?.contains(escapeTarget)
      || escapeTarget === document.body || escapeTarget === document.documentElement)) {
      if (previewTimer) clearTimeout(previewTimer)
      previewTimer = undefined
      if (closeTimer) clearTimeout(closeTimer)
      closeTimer = undefined
      hoverIndex.value = -1
      previewIndex.value = -1
      event.preventDefault()
    }
    return
  }
  if (event.defaultPrevented || event.repeat || event.isComposing || !event.altKey || event.ctrlKey || event.metaKey
    || event.shiftKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return
  const target = event.target
  if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/u.test(target.tagName))) return
  if (target instanceof Node && target !== document.body && target !== document.documentElement
    && !props.container?.contains(target) && !rail.value?.contains(target)) return
  if (document.querySelector('[aria-modal="true"]:not([inert])')) return
  const activeRailIndex = document.activeElement instanceof HTMLElement && rail.value?.contains(document.activeElement)
    ? focusIndex.value : -1
  const visibleFallbackIndex = currentIndex.value
  const direction = event.key === 'ArrowDown' ? 1 : -1
  const baseIndex = activeRailIndex >= 0 ? activeRailIndex
    : prompts.value.some(item => item.index === lastNavigationPromptIndex.value)
      ? lastNavigationPromptIndex.value : visibleFallbackIndex
  const nextIndex = findNextThreadMessageRailIndex(prompts.value, activeRailIndex, lastNavigationPromptIndex.value,
    visibleFallbackIndex, direction)
  const item = prompts.value.find(prompt => prompt.index === nextIndex)
  if (!item || nextIndex === baseIndex) return
  event.preventDefault()
  focusIndex.value = item.index
  ensureTickVisible(item.index)
  jump(item.index)
}
// Virtual pages can mount older rows without changing the transcript. Track
// the list's direct children so streaming text never rebuilds these observers.
watch([() => props.container, () => prompts.value.length >= 4, () => props.activeThreadId],
  ([container, enabled], _, onCleanup) => {
    visibleKeys.value.clear()
    if (!enabled || !container) {
      updateGeometry()
      return
    }
    const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(updateGeometry)
    const visibility = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver(changes => {
      for (const { target, isIntersecting } of changes) {
        if (!(target instanceof HTMLElement) || target.parentElement !== container) continue
        const key = target.dataset.entryKey
        if (!key) continue
        if (isIntersecting) visibleKeys.value.add(key)
        else visibleKeys.value.delete(key)
      }
    }, { root: container, rootMargin: '-16px 0px 0px 0px' })
    const observe = (row: Node) => {
      if (!(row instanceof HTMLElement)) return
      resize?.observe(row)
      if (row.dataset.entryKey) visibility?.observe(row)
    }
    resize?.observe(container)
    for (const child of container.children) observe(child)
    const changes = new MutationObserver(records => {
      let removedRow = false
      for (const record of records) {
        for (const row of record.removedNodes) {
          if (!(row instanceof HTMLElement)) continue
          removedRow = true
          resize?.unobserve(row)
          visibility?.unobserve(row)
          if (row.dataset.entryKey) visibleKeys.value.delete(row.dataset.entryKey)
        }
        for (const row of record.addedNodes) observe(row)
      }
      // ResizeObserver already measures newly mounted rows after layout.
      // Removal alone can end overflow without resizing any remaining row.
      if (!resize || removedRow) updateGeometry()
    })
    changes.observe(container, { childList: true })
    updateGeometry()
    onCleanup(() => {
      changes.disconnect()
      visibility?.disconnect()
      resize?.disconnect()
    })
  }, { immediate: true, flush: 'post' })
watch([shown, currentIndex], ([visible, index]) => {
  if (visible && focusIndex.value < 0 && hoverIndex.value < 0) ensureTickVisible(index)
}, { flush: 'post' })
watch(prompts, items => {
  if (focusIndex.value >= 0 && !items.some(item => item.index === focusIndex.value)) focusIndex.value = -1
})
watch(() => props.activeThreadId, () => {
  focusIndex.value = -1
  hoverIndex.value = -1
  previewIndex.value = -1
  lastNavigationPromptIndex.value = -1
})
onMounted(() => window.addEventListener('keydown', onGlobalKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  if (previewTimer) clearTimeout(previewTimer)
  if (closeTimer) clearTimeout(closeTimer)
  if (highlightTimer) clearTimeout(highlightTimer)
  highlightedCard?.classList.remove('message-rail-highlight')
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  window.removeEventListener('pointercancel', onPointerUp)
  tickElements.clear()
})
</script>

<style scoped>
@reference "tailwindcss";
.thread-message-rail-layer { @apply pointer-events-none absolute inset-0 z-20; }
.thread-message-rail { @apply pointer-events-auto absolute left-4 top-1/2 flex -translate-y-1/2 flex-col; width:36px; max-height:min(70vh,40rem); }
.thread-message-rail-ticks { @apply flex max-h-full flex-col overflow-x-hidden overflow-y-auto; scrollbar-width:none; mask-image:linear-gradient(to bottom,transparent,black 10px,black calc(100% - 10px),transparent); }
.thread-message-rail-ticks::-webkit-scrollbar { display:none; }
.thread-message-tick { @apply relative flex h-[10px] w-9 shrink-0 items-center justify-start border-0 bg-transparent p-0; color:var(--codex-text); cursor:pointer; }
.thread-message-tick:focus-visible { outline:2px solid var(--codex-focus-ring); outline-offset:1px; border-radius:3px; }
.thread-message-tick-line { @apply block h-[2px] w-[26px] origin-left; transform:scaleX(var(--rail-scale)); background:currentColor; opacity:.4; transition:transform 150ms cubic-bezier(.23,1,.32,1),opacity 80ms ease-out; }
.thread-message-tick.is-visible .thread-message-tick-line { opacity:.6; }
.thread-message-tick:hover .thread-message-tick-line,.thread-message-tick:focus-visible .thread-message-tick-line { opacity:1; }
.thread-message-preview { @apply pointer-events-auto absolute left-9 z-30 w-80 max-w-[min(20rem,calc(100vw-2rem))] -translate-y-1/2 rounded-xl border p-2 shadow-lg; top:v-bind('previewTop + "px"'); color:var(--codex-text); background:var(--codex-elevated-surface); border-color:var(--codex-border-heavy); box-shadow:var(--codex-shadow),0 10px 24px rgba(0,0,0,.12); }
.thread-message-preview-prompt { @apply m-0 overflow-hidden text-ellipsis whitespace-nowrap px-2 py-1 text-sm font-medium; max-width:300px; }
.thread-message-preview-answer { @apply m-0 mt-1 overflow-hidden px-2 text-sm leading-5; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3; }
@media (max-width:767px) { .thread-message-rail { @apply left-3; } }
@media (prefers-reduced-motion:reduce) { .thread-message-tick-line { transition:none; } }
</style>
