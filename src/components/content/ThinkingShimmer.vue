<template>
  <span
    ref="rootElement"
    class="thinking-shimmer"
    :class="{
      'thinking-shimmer-activity': variant === 'activity',
      'is-active': active,
      'is-sweeping': isSweeping,
    }"
    role="status"
    aria-atomic="true"
  >
    <span class="thinking-shimmer-text">{{ messageText }}</span>
    <span v-if="canAnimate" class="thinking-shimmer-sweep" aria-hidden="true">
      <span class="thinking-shimmer-highlight">{{ messageText }}</span>
    </span>
  </span>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  message?: string
  active?: boolean
  /** Normal thinking labels wait briefly; an activity row starts its first sweep immediately. */
  variant?: 'thinking' | 'activity'
  /** Match Codex's immediate first sweep for a newly active activity heading. */
  startWithSweep?: boolean
}>(), {
  message: 'Thinking',
  active: true,
  variant: 'thinking',
  startWithSweep: false,
})

const rootElement = ref<HTMLElement | null>(null)
const isVisible = ref(true)
const documentVisibility = ref<DocumentVisibilityState>(
  typeof document === 'undefined' ? 'visible' : document.visibilityState,
)
const reducedMotion = ref<'reduce' | 'no-preference'>(
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 'reduce'
    : 'no-preference',
)
const isSweeping = ref(false)
const messageText = computed(() => props.message?.trim() || 'Thinking')
const canAnimate = computed(() => props.active
  && messageText.value.length > 0
  && isVisible.value
  && documentVisibility.value === 'visible'
  && reducedMotion.value !== 'reduce')

let sweepTimer: ReturnType<typeof setTimeout> | undefined
let repeatTimer: ReturnType<typeof setTimeout> | undefined
let intersectionObserver: IntersectionObserver | undefined
let reducedMotionQuery: MediaQueryList | undefined

function syncDocumentVisibility(): void {
  documentVisibility.value = typeof document === 'undefined' ? 'visible' : document.visibilityState
}

function syncReducedMotion(event?: MediaQueryListEvent): void {
  reducedMotion.value = (event?.matches ?? reducedMotionQuery?.matches ?? false) ? 'reduce' : 'no-preference'
}

onMounted(() => {
  syncDocumentVisibility()
  document.addEventListener('visibilitychange', syncDocumentVisibility)

  reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  syncReducedMotion()
  reducedMotionQuery.addEventListener?.('change', syncReducedMotion)

  if ('IntersectionObserver' in window && rootElement.value) {
    intersectionObserver = new IntersectionObserver(([entry]) => {
      isVisible.value = entry?.isIntersecting === true
    })
    intersectionObserver.observe(rootElement.value)
  }
})

function clearTimers(): void {
  if (sweepTimer !== undefined) clearTimeout(sweepTimer)
  if (repeatTimer !== undefined) clearTimeout(repeatTimer)
  sweepTimer = undefined
  repeatTimer = undefined
}

function runSweep(): void {
  sweepTimer = undefined
  if (!canAnimate.value) return

  isSweeping.value = false
  // Force the one-shot keyframe to restart when the same row sweeps again.
  void rootElement.value?.offsetWidth
  isSweeping.value = true
  sweepTimer = setTimeout(() => {
    isSweeping.value = false
    sweepTimer = undefined
  }, 1000)
  repeatTimer = setTimeout(() => {
    repeatTimer = undefined
    runSweep()
  }, 3000)
}

// Streaming summaries change on every delta. Keep the sweep on its own cadence
// so a steadily growing heading does not restart the initial delay indefinitely.
watch([canAnimate, () => props.startWithSweep], ([enabled]) => {
  clearTimers()
  isSweeping.value = false
  if (!enabled) return

  sweepTimer = setTimeout(() => {
    sweepTimer = undefined
    runSweep()
  }, props.startWithSweep ? 0 : 600)
}, { immediate: true })

onBeforeUnmount(() => {
  clearTimers()
  document.removeEventListener('visibilitychange', syncDocumentVisibility)
  reducedMotionQuery?.removeEventListener?.('change', syncReducedMotion)
  intersectionObserver?.disconnect()
})
</script>

<style scoped>
@reference "tailwindcss";

.thinking-shimmer {
  --shimmer-text-secondary: color-mix(in srgb, var(--codex-text) 50%, transparent);
  --shimmer-contrast: rgba(255, 255, 255, 0.75);
  display: inline-block;
  position: relative;
  max-width: 100%;
  overflow: hidden;
  color: inherit;
  font-size: var(--codex-chat-font-size, 14px);
  line-height: calc(var(--codex-chat-font-size, 14px) + 8px);
  user-select: none;
  vertical-align: top;
  white-space: nowrap;
  text-overflow: ellipsis;
  -webkit-text-fill-color: currentColor;
}

.thinking-shimmer-activity {
  /* Codex's activity variant uses the fixed tertiary gray in both themes. */
  --shimmer-text-secondary: #8f8f8f;
  color: var(--shimmer-text-secondary);
}

.thinking-shimmer.is-active {
  color: var(--shimmer-text-secondary);
}

.thinking-shimmer-text {
  display: inline-block;
  max-width: 100%;
  color: inherit;
  text-overflow: inherit;
}

.thinking-shimmer-sweep {
  position: absolute;
  inset: 0 auto 0 0;
  width: 100%;
  overflow: hidden;
  pointer-events: none;
  transform: translateX(-50%);
  -webkit-mask-image: linear-gradient(90deg, transparent 0%, #000 20% 30%, transparent 50% 100%);
  mask-image: linear-gradient(90deg, transparent 0%, #000 20% 30%, transparent 50% 100%);
}

.thinking-shimmer-highlight {
  display: block;
  width: 100%;
  overflow: hidden;
  color: var(--shimmer-contrast);
  white-space: inherit;
  text-overflow: inherit;
  transform: translateX(50%);
  -webkit-text-fill-color: currentColor;
}

.thinking-shimmer.is-sweeping .thinking-shimmer-sweep {
  animation: thinking-shimmer-sweep 1s steps(48, end) 1;
}

.thinking-shimmer.is-sweeping .thinking-shimmer-highlight {
  animation: thinking-shimmer-highlight 1s steps(48, end) 1;
}

@media (prefers-reduced-motion: reduce) {
  .thinking-shimmer.is-sweeping .thinking-shimmer-sweep,
  .thinking-shimmer.is-sweeping .thinking-shimmer-highlight {
    animation: none;
  }
}

@media (forced-colors: active) {
  .thinking-shimmer,
  .thinking-shimmer-text,
  .thinking-shimmer-highlight {
    color: CanvasText;
    -webkit-text-fill-color: CanvasText;
  }

  .thinking-shimmer-sweep {
    display: none;
    -webkit-mask-image: none;
    mask-image: none;
  }
}

@keyframes thinking-shimmer-sweep {
  from { transform: translateX(-50%); }
  to { transform: translateX(125%); }
}

@keyframes thinking-shimmer-highlight {
  from { transform: translateX(50%); }
  to { transform: translateX(-125%); }
}
</style>
