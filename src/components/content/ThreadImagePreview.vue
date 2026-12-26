<template>
  <dialog
    ref="dialog"
    class="image-modal-backdrop"
    :aria-label="t('Image preview')"
    @keydown.stop
    @keydown.left.prevent="move(-1)"
    @keydown.right.prevent="move(1)"
    @cancel.prevent="emit('close')"
    @click.self="emit('close')"
  >
    <div class="image-modal-actions">
      <button
        v-if="status === 'ready'"
        type="button"
        :aria-label="t(zoomed ? 'Zoom out' : 'Zoom in')"
        :data-tooltip="t(zoomed ? 'Zoom out' : 'Zoom in')"
        @click="toggleZoom()"
      >
        <IconZoomOut v-if="zoomed" />
        <IconZoomIn v-else />
      </button>
      <button
        v-if="allowReplace"
        type="button"
        :aria-label="t('Replace image')"
        :data-tooltip="t('Replace image')"
        @click="picker?.click()"
      >
        <IconCodexPencil />
      </button>
      <button type="button" class="image-modal-close" :aria-label="t('Close image preview')" autofocus @click="emit('close')">
        <IconCodexX />
      </button>
    </div>
    <div
      ref="stage"
      class="image-modal-stage"
      :class="{ zoomed }"
      @click.self="emit('close')"
      @touchstart.passive="onTouchStart"
      @touchend.passive="onTouchEnd"
    >
      <div v-if="status === 'failed'" role="alert" class="image-modal-error">
        {{ t('Image failed to load') }}
        <button type="button" @click="retry">{{ t('Retry') }}</button>
      </div>
      <template v-else>
        <IconLoader2 v-if="status === 'loading'" role="status" :aria-label="t('Loading image…')" class="image-modal-loader" />
        <img
          v-if="source"
          :key="source"
          ref="image"
          class="image-modal-image"
          :style="{ width: zoomed ? zoomWidth + 'px' : undefined }"
          :src="source"
          :alt="t('Expanded message image')"
          referrerpolicy="no-referrer"
          draggable="false"
          @load="settle"
          @error="settle"
          @click="toggleZoom"
        />
      </template>
    </div>
    <div v-if="images.length > 1" class="image-modal-navigation">
      <button type="button" :aria-label="t('Previous image')" :disabled="index === 0" @click="move(-1)">
        <IconCodexChevronRight class="previous" />
      </button>
      <span aria-live="polite">{{ index + 1 }} / {{ images.length }}</span>
      <button type="button" :aria-label="t('Next image')" :disabled="index === images.length - 1" @click="move(1)">
        <IconCodexChevronRight />
      </button>
    </div>
    <input v-if="allowReplace" ref="picker" hidden type="file" accept="image/*" @change="onSelectReplacement" />
  </dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { IconLoader2, IconZoomIn, IconZoomOut } from '@tabler/icons-vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiMessageImage } from '../../types/codex'
import { IconCodexChevronRight, IconCodexPencil, IconCodexX } from '../icons/codex'
import { useThreadImageSource, type ThreadImageOwner } from './useThreadImageSource'

const props = defineProps<{ images: UiMessageImage[]; owner?: ThreadImageOwner; initialIndex: number; allowReplace?: boolean }>()
const emit = defineEmits<{ close: []; replace: [index: number, file: File] }>()
const { t } = useUiLanguage()
const dialog = ref<HTMLDialogElement | null>(null)
const stage = ref<HTMLDivElement | null>(null)
const image = ref<HTMLImageElement | null>(null)
const index = ref(props.initialIndex)
const selected = computed(() => props.images[index.value])
const { source, status, retry, settle } = useThreadImageSource(() => selected.value, () => props.owner)
const zoomWidth = ref(0)
const zoomed = computed(() => zoomWidth.value > 0)
const picker = ref<HTMLInputElement | null>(null)

watch(selected, (image) => {
  if (!image) emit('close')
  zoomWidth.value = 0
})

function move(delta: number): void {
  if (props.images[index.value + delta]) index.value += delta
}

function onSelectReplacement(): void {
  const file = picker.value?.files?.[0]
  if (file) emit('replace', index.value, file)
  if (picker.value) picker.value.value = ''
}

async function toggleZoom(event?: MouseEvent): Promise<void> {
  const target = image.value
  const container = stage.value
  if (!target || !container || status.value !== 'ready') return
  if (zoomed.value) {
    zoomWidth.value = 0
    return
  }
  const horizontal = event ? event.offsetX / target.width : 0.5
  const vertical = event ? event.offsetY / target.height : 0.5
  zoomWidth.value = Math.max(target.naturalWidth, target.width * 2)
  await nextTick()
  container.scrollLeft = target.width * horizontal - container.clientWidth / 2
  container.scrollTop = target.height * vertical - container.clientHeight / 2
}

let touchStart: Touch | undefined

function onTouchStart(event: TouchEvent): void {
  touchStart = !zoomed.value && event.touches.length === 1 ? event.touches[0] : undefined
}

function onTouchEnd(event: TouchEvent): void {
  const touch = event.changedTouches[0]
  if (!touchStart || !touch) return
  const distance = touch.clientX - touchStart.clientX
  const vertical = touch.clientY - touchStart.clientY
  touchStart = undefined
  if (Math.abs(distance) > Math.max(48, Math.abs(vertical))) move(distance < 0 ? 1 : -1)
}

onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())
</script>

<style scoped>
@reference "tailwindcss";

.image-modal-backdrop {
  @apply m-0 h-dvh w-full max-h-none max-w-none overflow-hidden border-0 bg-transparent text-white;
  padding: max(10px, env(safe-area-inset-top)) max(12px, env(safe-area-inset-right)) max(10px, env(safe-area-inset-bottom)) max(12px, env(safe-area-inset-left));
}

.image-modal-backdrop[open] {
  @apply grid gap-2;
  grid-template-rows: 44px minmax(0, 1fr) 44px;
}

.image-modal-backdrop::backdrop { background: rgb(0 0 0 / 84%); }
.image-modal-actions { @apply flex items-center justify-self-end gap-1; }
.image-modal-navigation { @apply flex items-center justify-self-center gap-3 text-sm tabular-nums; }
.image-modal-navigation .previous { transform: rotate(180deg); }
.image-modal-backdrop button {
  @apply inline-flex size-11 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-white transition-colors enabled:hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white disabled:cursor-default disabled:opacity-30;
}
.image-modal-backdrop button svg { @apply size-5; }
.image-modal-backdrop .image-modal-close svg { @apply size-6; }
.image-modal-stage { @apply relative flex min-h-0 min-w-0 overflow-auto overscroll-contain; }
.image-modal-image { @apply m-auto block h-auto max-h-full w-auto max-w-full flex-none cursor-zoom-in; }
.zoomed .image-modal-image { @apply max-h-none max-w-none cursor-zoom-out; }
.image-modal-loader { @apply absolute inset-0 m-auto size-6 motion-safe:animate-spin; }
.image-modal-error { @apply m-auto flex flex-col items-center gap-2 text-sm; }
.image-modal-error button { @apply w-auto bg-white/10 px-5; }
</style>
