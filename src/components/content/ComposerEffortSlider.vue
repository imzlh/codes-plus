<template>
  <div
    class="effort-slider"
    data-model-picker-power-slider
    :class="{ dragging: drag, joined, holding, ultra: current === 'ultra', fast }"
    dir="ltr"
    @pointermove="move"
    @pointerup="finish"
    @pointercancel="cancelPointer"
    @lostpointercapture="cancelPointer"
    @wheel="onWheel"
  >
    <div
      v-if="steps.length"
      ref="track"
      class="effort-track"
      :class="{ single: steps.length === 1 }"
      :style="{ '--position': position }"
      data-reasoning-slider
      role="slider"
      tabindex="0"
      :aria-label="t('Reasoning effort')"
      :aria-description="t('Use Left and Right arrow keys to adjust power')"
      :aria-valuemin="0"
      :aria-valuemax="steps.length - 1 + Number(hasPersistent)"
      :aria-valuenow="index"
      :aria-valuetext="reasoningEffortLabel(current)"
      @keydown="onKeydown"
      @pointerdown="start($event, false)"
    >
      <span class="effort-bed" />
      <span class="effort-fill" />
      <span class="effort-scale">
        <span
          v-for="(step, i) in steps"
          :key="step"
          class="effort-tick"
          :class="{ passed: i <= index }"
          :style="{ left: (100 * i / intervals) + '%' }"
        />
      </span>
      <span class="effort-thumb" />
    </div>
    <button
      v-if="hasPersistent"
      type="button"
      class="effort-persistent"
      aria-label="Persistent"
      :aria-pressed="selected === 'persistent'"
      :data-tooltip="'Persistent · ' + t('Continue working on long-running tasks.')"
      :disabled="!steps.length && selected === 'persistent'"
      @pointerdown="start($event, true)"
      @click="togglePersistent"
    >
      <IconInfinity :size="16" stroke="1.6" aria-hidden="true" />
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { IconInfinity } from '@tabler/icons-vue'
import { t } from '../../composables/useUiLanguage'
import { isImeComposingKeydown } from '../../utils/keyboard'
import { reasoningEffortLabel } from './modelMenuOptions'

const props = defineProps<{ efforts: string[]; selected: string; previous?: string; fast: boolean }>()
const emit = defineEmits<{
  preview: [effort: string]
  commit: [effort: string]
  holding: [isHolding: boolean]
  confirm: []
}>()

const track = ref<HTMLElement | null>(null)
const steps = computed(() => props.efforts.filter(step => step !== 'persistent'))
const hasPersistent = computed(() => props.efforts.includes('persistent'))
const intervals = computed(() => Math.max(steps.value.length - 1, 1))
const drag = ref<{
  id: number; start: number; offset: number; width: number; progress: number; fromPersistent: boolean
} | null>(null)
const holding = ref(false)
const ready = ref(false)
let holdTimer: ReturnType<typeof setTimeout> | undefined
let draggedButton = false

const joined = computed(() => drag.value ? ready.value : props.selected === 'persistent')
const index = computed(() => {
  if (joined.value) return steps.value.length
  if (drag.value) return Math.round(drag.value.progress * intervals.value)
  return Math.max(0, steps.value.indexOf(props.selected))
})
const current = computed(() => joined.value ? 'persistent' : steps.value[index.value])
const position = computed(() => {
  if (steps.value.length < 2) return '50%'
  const ratio = drag.value?.progress ?? Math.min(1, index.value / intervals.value)
  return 'calc(13px + (100% - 26px) * ' + ratio + ')'
})

function commit(value: string | undefined) {
  if (value && value !== props.selected) emit('commit', value)
}

function togglePersistent(event: MouseEvent) {
  if (event.detail && draggedButton) return
  const fallback = props.previous && steps.value.includes(props.previous) ? props.previous : steps.value.at(-1)
  commit(props.selected === 'persistent' ? fallback : 'persistent')
}

function stopHold() {
  clearTimeout(holdTimer)
  if (holding.value) emit('holding', false)
  holding.value = ready.value = false
}

// Dragging past the last ordinary step must be deliberate. A small retreat cancels the hold.
function pullPastEnd(distance: number) {
  if (distance < 73) stopHold()
  if (distance < 80 || holding.value || ready.value) return
  holding.value = true
  emit('holding', true)
  holdTimer = setTimeout(() => {
    holding.value = false
    ready.value = true
    emit('holding', false)
  }, 1000)
}

function start(event: PointerEvent, fromPersistent: boolean) {
  if (!event.isPrimary || event.button !== 0 || !track.value || drag.value) return
  draggedButton = false
  if (fromPersistent && !joined.value) return
  const target = event.currentTarget as HTMLElement
  const rect = track.value.getBoundingClientRect()
  // The thumb's center is inset by 13px at either end of the track.
  const width = Math.max(1, rect.width - 26)
  const first = rect.left + 13
  // A moving thumb may still cover the user's next click after a keyboard change or cancellation.
  const grabDistance = event.clientX - first - index.value / intervals.value * width
  const offset = !joined.value && Math.abs(grabDistance) <= 14 ? first + grabDistance : first
  event.preventDefault()
  target.focus({ preventScroll: true })
  target.setPointerCapture(event.pointerId)
  drag.value = { id: event.pointerId, start: event.clientX, offset, width, fromPersistent, progress: 0 }
  window.addEventListener('blur', cancel)
  window.addEventListener('keydown', cancelOnEscape, true)
  document.addEventListener('visibilitychange', cancel)
  move(event)
}

function move(event: PointerEvent) {
  const d = drag.value
  if (!d || d.id !== event.pointerId) return
  const distance = event.clientX - d.offset
  if (d.fromPersistent) {
    draggedButton ||= Math.abs(event.clientX - d.start) > 4
    ready.value = event.clientX > d.start - 15
  } else if (hasPersistent.value) {
    pullPastEnd(distance - d.width)
  }
  d.progress = steps.value.length === 1 ? 0 : Math.max(0, Math.min(1, distance / d.width))
  emit('preview', holding.value ? 'persistent' : current.value)
}

function cancelOnEscape(event: KeyboardEvent) {
  if (event.key === 'Escape' && !event.defaultPrevented && !event.repeat && !isImeComposingKeydown(event)
    && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) cancel()
}

function cancel() {
  if (!drag.value) return
  window.removeEventListener('blur', cancel)
  window.removeEventListener('keydown', cancelOnEscape, true)
  document.removeEventListener('visibilitychange', cancel)
  drag.value = null
  stopHold()
  emit('preview', '')
}

function cancelPointer(event: PointerEvent) {
  if (event.pointerId === drag.value?.id) cancel()
}

function finish(event: PointerEvent) {
  if (event.pointerId !== drag.value?.id) return
  commit(current.value)
  cancel()
}

function step(delta: number) {
  // Only an explicit click, keyboard activation or hold can turn on Persistent.
  commit(steps.value[index.value + delta])
}

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || isImeComposingKeydown(event) || event.ctrlKey || event.metaKey
    || event.altKey || event.shiftKey || drag.value) return
  switch (event.key) {
    case 'ArrowLeft': step(-1); break
    case 'ArrowRight': step(1); break
    case 'Home': commit(steps.value[0]); break
    case 'End': commit(steps.value.at(-1)); break
    case 'Enter': case ' ': emit('confirm'); break
    default: return
  }
  event.preventDefault()
  event.stopPropagation()
}

let accumulated = 0
let lastWheel = 0
function onWheel(event: WheelEvent) {
  if (event.ctrlKey || drag.value) return
  event.preventDefault()
  event.stopPropagation()
  const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : -event.deltaY
  if (event.timeStamp - lastWheel > 160 || accumulated * delta < 0) accumulated = 0
  lastWheel = event.timeStamp
  accumulated += event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? delta : Math.sign(delta) * 30
  if (Math.abs(accumulated) < 30) return
  const direction = Math.sign(accumulated)
  accumulated -= direction * 30
  step(direction)
}

onBeforeUnmount(cancel)
</script>

<style scoped>
.effort-slider {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 2px 6px;
  margin-inline: 2px;
  user-select: none;
  touch-action: none;
}
.effort-track { position: relative; flex: 1; height: 28px; cursor: pointer; outline: none; }
.effort-track.single { flex: 0 0 28px; }
.effort-bed, .effort-fill {
  position: absolute;
  inset: 2px 0;
  border-radius: 12px;
  pointer-events: none;
}
.effort-bed {
  background: color-mix(in srgb, var(--codex-text) 10%, transparent);
  box-shadow: inset 0 0 0 .5px var(--codex-border);
}
.effort-fill {
  width: var(--position);
  border-radius: 12px 0 0 12px;
  background: #0285ff;
  overflow: hidden;
}
.ultra .effort-fill {
  background: linear-gradient(90deg, #0285ff, #924ff7, #0285ff) 0 0 / 200% 100%;
}
.joined .effort-fill {
  width: calc(100% + 22px);
  background: radial-gradient(ellipse 70% 350% at top, #4b1dbc, #b48bff);
}
.effort-scale { position: absolute; inset: 0 13px; }
.effort-tick {
  position: absolute;
  top: 50%;
  translate: -50% -50%;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--codex-muted-text) 50%, transparent);
}
.effort-tick.passed { background: #ffffff4d; }
.effort-tick::before { content: ''; position: absolute; inset: -8px; }
.effort-slider:not(.dragging) .effort-tick:hover { scale: 2; }
.effort-thumb, .effort-persistent {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: white;
  box-shadow: inset 0 0 0 .5px #0002, 0 0 2px #0002;
}
.effort-thumb { position: absolute; left: var(--position); translate: -50% 0; cursor: grab; }
.effort-persistent {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  color: #666;
  cursor: pointer;
}
.effort-persistent svg { pointer-events: none; }
.joined .effort-thumb { visibility: hidden; }
.joined .effort-persistent, .holding .effort-persistent { color: #532d8d; }
.dragging :is(.effort-track, .effort-thumb, .effort-persistent) { cursor: grabbing; }
.effort-track:focus-visible .effort-thumb,
.joined .effort-track:focus-visible + .effort-persistent,
.effort-persistent:focus-visible { outline: 2px solid var(--codex-focus-ring); }

@media (prefers-reduced-motion: no-preference) {
  .effort-tick { transition: scale 120ms ease; }
  .effort-thumb { transition: scale 140ms ease; }
  .effort-slider:not(.dragging) .effort-thumb { transition-property: scale, left; }
  .effort-slider:not(.dragging) .effort-fill { transition: width 140ms ease; }
  .dragging .effort-thumb, .effort-thumb:hover { scale: 1.14286; }
  .holding .effort-persistent { animation: hold 1s ease-in-out both; }
  .ultra .effort-fill { animation: flow 3s linear infinite; }
  :is(.ultra, .joined, .fast) .effort-fill::after {
    content: '';
    position: absolute;
    inset: 0;
    background:
      radial-gradient(circle at 14% 63%, #fffa .7px, transparent 1.6px),
      radial-gradient(circle at 41% 34%, #fffb 1px, transparent 1.7px),
      radial-gradient(circle at 86% 57%, #fffd .5px, transparent 1.3px);
    background-size: 53px 100%;
    animation: drift 2.2s ease-in-out infinite alternate;
  }
  .fast .effort-fill::after { animation: speed 1s linear infinite; }
  :is(.ultra, .joined, .fast) .effort-tick.passed { opacity: 0; }
}
@keyframes hold { from { opacity: .6; } to { scale: 1.1; } }
@keyframes flow { to { background-position-x: 200%; } }
@keyframes drift { from { translate: 0 -3px; } to { translate: 0 3px; } }
@keyframes speed { to { background-position-x: 53px; } }
</style>
