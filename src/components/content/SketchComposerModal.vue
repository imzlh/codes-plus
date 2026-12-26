<template>
  <Teleport to="body">
    <div class="sketch-backdrop" role="presentation" @click.self="emit('close')">
      <section class="sketch-dialog" role="dialog" aria-modal="true" :aria-label="t('Sketch editor')">
        <header class="sketch-header">
          <h2>{{ t('Sketch') }}</h2>
          <button type="button" class="sketch-icon-button" :aria-label="t('Close sketch editor')" @click="emit('close')">×</button>
        </header>

        <div class="sketch-toolbar" role="group" :aria-label="t('Sketch tools')">
          <button type="button" :class="{ selected: tool === 'pen' }" :aria-pressed="tool === 'pen'" :aria-label="t('Pen')" @click="tool = 'pen'">✎</button>
          <button type="button" :class="{ selected: tool === 'eraser' }" :aria-pressed="tool === 'eraser'" :aria-label="t('Eraser')" @click="tool = 'eraser'">⌫</button>
          <span class="sketch-toolbar-divider" />
          <button
            v-for="swatch in colors"
            :key="swatch.value"
            type="button"
            class="sketch-color"
            :class="{ selected: tool === 'pen' && color === swatch.value }"
            :style="{ '--swatch': swatch.value }"
            :aria-label="t(swatch.label)"
            :aria-pressed="tool === 'pen' && color === swatch.value"
            @click="tool = 'pen'; color = swatch.value"
          />
          <label class="sketch-width-label">
            <span>{{ t('Line width') }}</span>
            <input v-model.number="lineWidth" type="range" min="2" max="18" />
          </label>
          <button type="button" class="sketch-icon-button" :disabled="strokes.length === 0" :aria-label="t('Undo')" @click="undo">↶</button>
          <button type="button" class="sketch-icon-button" :disabled="redoStrokes.length === 0" :aria-label="t('Redo')" @click="redo">↷</button>
          <button type="button" class="sketch-icon-button" :disabled="strokes.length === 0" :aria-label="t('Clear sketch')" @click="clear"><IconCodexTrash class="sketch-action-icon" aria-hidden="true" /></button>
        </div>

        <canvas
          ref="canvasRef"
          class="sketch-canvas"
          width="1000"
          height="620"
          tabindex="0"
          role="img"
          :aria-label="t('Sketch canvas')"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerEnd"
          @pointercancel="onPointerEnd"
          @lostpointercapture="onPointerEnd"
        />

        <footer class="sketch-footer">
          <button type="button" class="sketch-cancel" @click="emit('close')">{{ t('Cancel') }}</button>
          <button type="button" class="sketch-attach" :disabled="strokes.length === 0 || exporting" @click="attach">{{ t('Attach sketch') }}</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexTrash } from '../icons/codex'

type SketchTool = 'pen' | 'eraser'
type Point = { x: number; y: number }
type Stroke = { tool: SketchTool; color: string; width: number; points: Point[] }

const emit = defineEmits<{ close: []; attach: [file: File] }>()
const exporting = ref(false)
const { t } = useUiLanguage()
const colors = [
  { value: '#171717', label: 'Black ink' },
  { value: '#3b82f6', label: 'Blue ink' },
  { value: '#ef4444', label: 'Red ink' },
  { value: '#16a34a', label: 'Green ink' },
  { value: '#a855f7', label: 'Purple ink' },
]
const canvasRef = ref<HTMLCanvasElement | null>(null)
const tool = ref<SketchTool>('pen')
const color = ref(colors[0].value)
const lineWidth = ref(5)
const strokes = ref<Stroke[]>([])
const redoStrokes = ref<Stroke[]>([])
const activeStroke = ref<Stroke | null>(null)
const activePointerId = ref<number | null>(null)
const returnFocusElement = ref<HTMLElement | null>(null)

function context(): CanvasRenderingContext2D | null {
  return canvasRef.value?.getContext('2d') ?? null
}

function redraw(): void {
  const canvas = canvasRef.value
  const ctx = context()
  if (!canvas || !ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  for (const stroke of strokes.value) {
    if (stroke.points.length === 0) continue
    ctx.beginPath()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = stroke.tool === 'eraser' ? '#ffffff' : stroke.color
    ctx.lineWidth = stroke.tool === 'eraser' ? stroke.width * 3 : stroke.width
    ctx.moveTo(stroke.points[0].x, stroke.points[0].y)
    if (stroke.points.length === 1) {
      ctx.lineTo(stroke.points[0].x + 0.1, stroke.points[0].y + 0.1)
    } else {
      for (const point of stroke.points.slice(1)) ctx.lineTo(point.x, point.y)
    }
    ctx.stroke()
  }
}

function pointFromEvent(event: PointerEvent): Point | null {
  const canvas = canvasRef.value
  if (!canvas) return null
  const rect = canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  return {
    x: Math.max(0, Math.min(canvas.width, (event.clientX - rect.left) * canvas.width / rect.width)),
    y: Math.max(0, Math.min(canvas.height, (event.clientY - rect.top) * canvas.height / rect.height)),
  }
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0 && event.pointerType === 'mouse') return
  if (activePointerId.value !== null) return
  const point = pointFromEvent(event)
  if (!point) return
  event.preventDefault()
  try { (event.currentTarget as HTMLCanvasElement).setPointerCapture(event.pointerId) } catch { /* capture can fail after a touch cancellation */ }
  activePointerId.value = event.pointerId
  const stroke: Stroke = { tool: tool.value, color: color.value, width: lineWidth.value, points: [point] }
  strokes.value = [...strokes.value, stroke]
  redoStrokes.value = []
  activeStroke.value = stroke
  redraw()
}

function onPointerMove(event: PointerEvent): void {
  if (event.pointerId !== activePointerId.value) return
  const stroke = activeStroke.value
  const point = pointFromEvent(event)
  if (!stroke || !point) return
  stroke.points.push(point)
  redraw()
}

function onPointerEnd(event: PointerEvent): void {
  if (event.pointerId !== activePointerId.value) return
  activeStroke.value = null
  activePointerId.value = null
  try { (event.currentTarget as HTMLCanvasElement).releasePointerCapture(event.pointerId) } catch { /* already released */ }
}

function undo(): void {
  activeStroke.value = null
  activePointerId.value = null
  const stroke = strokes.value.at(-1)
  if (!stroke) return
  strokes.value = strokes.value.slice(0, -1)
  redoStrokes.value = [...redoStrokes.value, stroke]
  redraw()
}

function redo(): void {
  activeStroke.value = null
  activePointerId.value = null
  const stroke = redoStrokes.value.at(-1)
  if (!stroke) return
  redoStrokes.value = redoStrokes.value.slice(0, -1)
  strokes.value = [...strokes.value, stroke]
  redraw()
}

function clear(): void {
  activeStroke.value = null
  activePointerId.value = null
  strokes.value = []
  redoStrokes.value = []
  redraw()
}

function attach(): void {
  const canvas = canvasRef.value
  if (!canvas || strokes.value.length === 0 || exporting.value) return
  exporting.value = true
  canvas.toBlob(blob => {
    exporting.value = false
    if (blob && canvasRef.value === canvas) emit('attach', new File([blob], t('Sketch.png'), { type: 'image/png' }))
  }, 'image/png')
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    event.stopPropagation()
    if (event.shiftKey) redo()
    else undo()
    return
  }
  if (event.key === 'Tab') {
    const dialog = document.querySelector<HTMLElement>('.sketch-dialog')
    if (!dialog) return
    const focusable = [...dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), canvas[tabindex]')]
      .filter((element) => element.getClientRects().length > 0)
    const first = focusable[0]
    const last = focusable.at(-1)
    if (!first || !last) return
    const active = document.activeElement
    if (event.shiftKey && (active === first || !dialog.contains(active))) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
      event.preventDefault()
      first.focus()
    }
  }
}

onMounted(() => {
  redraw()
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
  returnFocusElement.value = previous && previous !== document.body
    ? previous
    : [...document.querySelectorAll<HTMLElement>('.thread-composer-attach-trigger')].find((element) => element.getClientRects().length > 0) ?? null
  document.addEventListener('keydown', onKeydown, true)
  void nextTick(() => canvasRef.value?.focus())
})
onBeforeUnmount(() => {
  document.removeEventListener('keydown', onKeydown, true)
  const target = returnFocusElement.value
  if (target?.isConnected) void nextTick(() => target.focus({ preventScroll: true }))
})
</script>

<style scoped>
@reference "tailwindcss";

.sketch-backdrop { @apply fixed inset-0 z-[80] flex items-center justify-center bg-black/55 p-3 sm:p-6; }
.sketch-dialog { @apply flex max-h-[min(90vh,48rem)] w-full max-w-3xl flex-col gap-3 rounded-2xl border p-3 shadow-2xl sm:p-4; border-color: var(--codex-border-heavy); background: var(--codex-surface); color: var(--codex-text); }
.sketch-header { @apply flex items-center justify-between; }
.sketch-header h2 { @apply m-0 text-base font-medium; }
.sketch-toolbar { @apply flex flex-wrap items-center gap-1 rounded-xl border p-1.5; border-color: var(--codex-border); background: var(--codex-muted-surface); }
.sketch-toolbar > button { @apply inline-flex size-8 items-center justify-center rounded-lg border-0 bg-transparent text-lg; color: var(--codex-muted-text); }
.sketch-toolbar > button:hover, .sketch-toolbar > button.selected { background: var(--codex-control-hover); color: var(--codex-text); }
.sketch-toolbar > button:disabled { @apply opacity-40; }
.sketch-toolbar-divider { @apply mx-1 h-5 w-px; background: var(--codex-border-heavy); }
.sketch-color { @apply size-5 rounded-full border-2 border-transparent; background: var(--swatch); }
.sketch-toolbar > button.sketch-color { @apply size-5 rounded-full border-2 border-transparent; background: var(--swatch); }
.sketch-toolbar > button.sketch-color:hover,
.sketch-toolbar > button.sketch-color.selected { background: var(--swatch); filter: brightness(.92); }
.sketch-color.selected { outline: 2px solid var(--codex-text); outline-offset: 2px; }
.sketch-width-label { @apply ms-auto flex items-center gap-2 px-2 text-xs; color: var(--codex-muted-text); }
.sketch-width-label input { @apply w-20 accent-zinc-700; }
.sketch-canvas { @apply block max-h-[65vh] w-full touch-none rounded-xl border bg-white outline-none; aspect-ratio: 1000 / 620; border-color: var(--codex-border-heavy); cursor: crosshair; }
.sketch-canvas:focus-visible { outline: 2px solid var(--codex-focus-ring); outline-offset: 2px; }
.sketch-footer { @apply flex justify-end gap-2; }
.sketch-footer button { @apply rounded-full border px-4 py-2 text-sm; border-color: var(--codex-border-heavy); }
.sketch-cancel { background: transparent; color: var(--codex-muted-text); }
.sketch-attach { background: var(--codex-primary); border-color: var(--codex-primary); color: var(--codex-primary-fg); }
.sketch-attach:disabled { @apply opacity-45; }
.sketch-icon-button { @apply inline-flex size-8 items-center justify-center rounded-full border border-transparent bg-transparent text-lg; color: var(--codex-muted-text); }
.sketch-icon-button:hover:not(:disabled) { background: var(--codex-control-hover); color: var(--codex-text); }
.sketch-icon-button:disabled { @apply opacity-40; }
.sketch-action-icon { @apply size-4; }
</style>
