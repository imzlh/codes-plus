<template>
  <ul ref="list" class="thread-list" :style="listStyle" @focusin="onFocus" @focusout="onBlur" @pointerdown.capture="onPointerDown">
    <SidebarThreadRow
      v-for="({ index, key }, position) in windowRows.rows"
      :key="key"
      :thread="threads[index]"
      :active="threads[index].id === selectedThreadId"
      :pinned="pinnedIds.has(threads[index].id)"
      :menu-target="menu?.threadId === threads[index].id ? menu.anchor.target : undefined"
      :project="project"
      :project-name="projectDisplayNameById[threads[index].projectName]"
      :get-thread-reply="getThreadReply"
      :read-preview="readPreview"
      :data-thread-id="threads[index].id"
      :aria-posinset="index + 1"
      :aria-setsize="threads.length"
      :style="gapBefore(index, position)"
      @select="emit('select', $event)"
      @pin="emit('pin', $event)"
      @archive="(id, title) => emit('archive', id, title)"
      @menu="(anchor, id) => emit('menu', anchor, id)"
    />
    <slot v-if="!threads.length" />
  </ul>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watchPostEffect } from 'vue'
import type { UiThread } from '../../types/codex'
import type { ContextMenuAnchor } from '../common/contextActionMenu'
import type { ObserveThreadList } from './useSidebarViewport'
import SidebarThreadRow from './SidebarThreadRow.vue'

const props = defineProps<{
  observeList: ObserveThreadList
  windowShortLists: boolean
  threads: UiThread[]
  selectedThreadId: string
  pinnedIds: ReadonlySet<string>
  menu: { threadId: string; anchor: ContextMenuAnchor } | null
  project?: boolean
  activity?: boolean
  projectDisplayNameById: Record<string, string>
  getThreadReply: (threadId: string) => string
  readPreview: (thread: UiThread) => Promise<string>
}>()

const emit = defineEmits<{
  select: [threadId: string]
  pin: [threadId: string]
  archive: [threadId: string, title: string]
  menu: [anchor: ContextMenuAnchor | null, threadId: string]
}>()

const list = ref<HTMLElement | null>(null)
const focusedId = ref('')
const start = ref(0)
const end = ref(0)
// The usual ten-row project preview is cheap on its own but can be repeated
// hundreds of times. Keep the first and last entry for native keyboard access.
const windowed = computed(() => props.threads.length > (props.windowShortLists ? 2 : 40))
const rowHeight = computed(() => props.activity ? 30 : 34)
const gap = computed(() => props.activity ? 1 : 0)
const stride = computed(() => rowHeight.value + gap.value)
const listStyle = computed(() => ({ '--thread-row-height': rowHeight.value + 'px', rowGap: gap.value + 'px' }))

function onFocus(event: FocusEvent): void {
  if (event.target instanceof Element) focusedId.value = event.target.closest<HTMLElement>('[data-thread-id]')?.dataset.threadId ?? ''
}

function onBlur(event: FocusEvent): void {
  // During Tab navigation the browser can flush a render between focusout
  // and focusin. Keep the neighbouring row mounted until focus arrives.
  if (event.relatedTarget instanceof Node && list.value?.contains(event.relatedTarget)) return
  focusedId.value = ''
}

// Some browsers do not focus buttons on pointerdown. Never let their click
// land on a different conversation after scrolling under a held pointer.
let press: AbortController | undefined
function onPointerDown(event: PointerEvent): void {
  if (!windowed.value || !event.isPrimary) return
  press?.abort()
  press = new AbortController()
  const options = { capture: true, signal: press.signal }
  const release = () => {
    press?.abort()
    press = undefined
  }
  window.addEventListener('pointerup', release, options)
  window.addEventListener('pointercancel', release, options)
  window.addEventListener('blur', release, options)
}
onBeforeUnmount(() => press?.abort())

// Never remove the endpoints (native Tab / Shift+Tab entry), the current
// selection, a menu anchor, or the focused row and its tab neighbours.
const indexById = computed(() => new Map(props.threads.map((thread, index) => [thread.id, index])))
const indices = computed(() => {
  const count = props.threads.length
  if (!windowed.value) return Array.from({ length: count }, (_, index) => index)
  const rows = new Set([0, count - 1])
  for (let i = start.value; i < Math.min(count, end.value); i++) rows.add(i)
  for (const id of [props.selectedThreadId, props.menu?.threadId, focusedId.value]) {
    if (!id) continue
    const index = indexById.value.get(id)
    if (index === undefined) continue
    rows.add(index)
    if (id === focusedId.value) {
      if (index > 0) rows.add(index - 1)
      if (index + 1 < count) rows.add(index + 1)
    }
  }
  return [...rows].sort((a, b) => a - b)
})

// Recycle only when scrolling the same snapshot. Preserve keys for overlap
// and avoid moving focused elements or anchors during keyed DOM updates.
type WindowRow = { index: number; id: string; key: number }
let nextKey = 0
const windowRows = computed<{ threads: UiThread[]; rows: WindowRow[] }>(previous => {
  const threads = props.threads
  const old = previous?.rows ?? []
  const keys = new Map(old.map(row => [row.id, row.key]))
  const rows = indices.value.map(index => ({ index, id: threads[index].id }))
  const canReuse = windowed.value && previous?.threads === threads && !press && !focusedId.value && !props.menu
  const visible = new Set(rows.map(row => row.id))
  const free = canReuse ? old.filter(row => !visible.has(row.id)) : []
  let cursor = 0
  return {
    threads,
    rows: rows.map(row => ({ ...row, key: keys.get(row.id) ?? free[cursor++]?.key ?? nextKey++ })),
  }
})

// Keep the full scroll extent without spacer elements in the accessible list.
function gapBefore(index: number, position: number) {
  const skipped = position ? index - indices.value[position - 1] - 1 : 0
  return skipped ? { marginBlockStart: skipped * stride.value + 'px' } : undefined
}

watchPostEffect(onCleanup => {
  const element = list.value
  if (!element || !windowed.value) return
  if (!element.closest('.sidebar-scrollable')) {
    end.value = props.threads.length
    return
  }
  const height = stride.value
  onCleanup(props.observeList(element, (offset, viewportHeight) => {
    // Off-screen groups keep the same empty range as the viewport moves.
    const count = props.threads.length
    start.value = Math.min(count, Math.max(0, Math.floor(offset / height) - 6))
    end.value = Math.min(count, Math.max(0, Math.ceil((offset + viewportHeight) / height) + 6))
  }))
})
</script>
