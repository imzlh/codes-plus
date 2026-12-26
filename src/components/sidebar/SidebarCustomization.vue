<template>
  <dialog
    ref="dialog"
    class="sidebar-customization"
    :style="floatingStyles"
    :aria-label="t('Customize sidebar')"
    @keydown.esc.stop
    @cancel.prevent="emit('close')"
    @click.self="onBackdropClick"
  >
    <header>
      <span>{{ t('Customize sidebar') }}</span>
      <button type="button" autofocus @click="emit('close')">{{ t('Done') }}</button>
    </header>
    <div
      v-for="(item, index) in items"
      :key="item.id"
      class="sidebar-customization-row"
      :class="{ 'is-dragged': dragged === item.id }"
      draggable="true"
      @dragstart="dragged = item.id"
      @dragover.prevent="onDragOver(index)"
      @dragend="dragged = null"
      @drop.prevent="dragged = null"
    >
      <button type="button" class="pin-button" :aria-pressed="item.pinned" @click="toggle(item.id)">
        <component :is="item.pinned ? IconCodexCheckCircleFilled : IconCircle" aria-hidden="true" />
        <SidebarDestinationIcon :id="item.id" />
        {{ t(destinationLabels[item.id]) }}
      </button>
      <button
        type="button"
        class="order-button"
        :aria-label="t('Move up') + ': ' + t(destinationLabels[item.id])"
        :disabled="index === 0"
        @click="move(index, index - 1)"
      >
        <IconChevronUp aria-hidden="true" />
      </button>
      <button
        type="button"
        class="order-button"
        :aria-label="t('Move down') + ': ' + t(destinationLabels[item.id])"
        :disabled="index === items.length - 1"
        @click="move(index, index + 1)"
      >
        <IconChevronDown aria-hidden="true" />
      </button>
    </div>
    <button type="button" class="reset-button" @click="items = sidebarDestinations()">
      <IconRestore aria-hidden="true" />{{ t('Reset customization') }}
    </button>
  </dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, toRef } from 'vue'
import { autoUpdate, offset, shift, size, useFloating } from '@floating-ui/vue'
import { IconChevronDown, IconChevronUp, IconCircle, IconRestore } from '@tabler/icons-vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexCheckCircleFilled } from '../icons/codex'
import SidebarDestinationIcon from './SidebarDestinationIcon.vue'
import { destinationLabels, sidebarDestinations, type Destination, type SidebarDestination } from './sidebarDestinations'

const props = defineProps<{ anchor: HTMLElement }>()
const items = defineModel<SidebarDestination[]>({ required: true })
const emit = defineEmits<{ close: [] }>()
const { t } = useUiLanguage()
const dialog = ref<HTMLDialogElement | null>(null)
const dragged = ref<Destination | null>(null)
const { floatingStyles } = useFloating(toRef(props, 'anchor'), dialog, {
  strategy: 'fixed',
  placement: 'bottom-start',
  whileElementsMounted: autoUpdate,
  middleware: [
    offset(({ rects }) => -rects.reference.height - 4),
    shift({ padding: 5, crossAxis: true }),
    size({ apply: ({ rects, elements }) => { elements.floating.style.width = rects.reference.width + 'px' } }),
  ],
})

function toggle(id: Destination): void {
  items.value = items.value.map(item => item.id === id ? { ...item, pinned: !item.pinned } : item)
}

function move(from: number, to: number): void {
  const sorted = [...items.value]
  const [entry] = sorted.splice(from, 1)
  if (!entry) return
  sorted.splice(to, 0, entry)
  items.value = sorted
}

function onDragOver(index: number): void {
  if (!dragged.value) return
  const from = items.value.findIndex(item => item.id === dragged.value)
  if (from >= 0 && index !== from) move(from, index)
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

.sidebar-customization {
  @apply m-0 overflow-y-auto rounded-xl p-1 text-sm shadow-lg outline-none;
  max-width: calc(100vw - 10px);
  max-height: min(50dvh, 300px);
  color: var(--codex-text);
  background: light-dark(var(--codex-popover-surface), #292929);
  border: 1px solid var(--codex-border);
}

.sidebar-customization::backdrop {
  background: transparent;
}

.sidebar-customization header,
.sidebar-customization-row,
.sidebar-customization button {
  @apply flex min-h-8 items-center rounded-lg;
}

.sidebar-customization header {
  @apply justify-between ps-2;
  color: var(--codex-muted-text);
}

.sidebar-customization button {
  @apply cursor-pointer gap-2 px-2 text-left;
}

.sidebar-customization button:enabled:is(:hover, :focus-visible) {
  background: var(--codex-control-hover);
}

.sidebar-customization button:disabled {
  @apply cursor-default opacity-25;
}

.sidebar-customization svg {
  @apply size-4 shrink-0;
  stroke-width: 1.6;
}

.sidebar-customization-row.is-dragged {
  @apply opacity-50;
}

.pin-button {
  @apply flex-1;
}

.sidebar-customization header button,
.pin-button[aria-pressed='true'] svg:first-child {
  color: var(--codex-link);
}

.order-button,
.reset-button,
.pin-button[aria-pressed='false'] svg:first-child {
  color: var(--codex-muted-text);
}

.reset-button {
  @apply mt-1 w-full text-[13px];
}
</style>
