<template>
  <div
    class="persistent-turn-status-pill"
    :data-sleeping="status.isSleeping"
    :data-document-hidden="documentVisibility !== 'visible' || undefined"
    role="timer"
    aria-live="off"
  >
    <span
      class="persistent-turn-status-icon"
      :class="{ 'persistent-turn-status-icon--paused': tracePaused }"
      aria-hidden="true"
    >
      <svg
        class="persistent-turn-status-outline"
        :class="{ 'persistent-turn-status-outline--traced': showTrace }"
        xmlns="http://www.w3.org/2000/svg"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
        stroke-linecap="round"
        aria-hidden="true"
      >
        <path
          pathLength="100"
          d="M8 8C6.5 6.35 5.55 5.15 3.6 5.15A2.85 2.85 0 1 0 3.6 10.85C5.55 10.85 6.5 9.65 8 8S10.45 5.15 12.4 5.15A2.85 2.85 0 1 1 12.4 10.85C10.45 10.85 9.5 9.65 8 8Z"
        />
      </svg>
      <span
        v-if="showTrace"
        class="persistent-turn-status-trace"
        dir="ltr"
        aria-hidden="true"
      >
        <svg
          v-for="frame in traceFrames"
          :key="frame"
          xmlns="http://www.w3.org/2000/svg"
          width="16"
          height="16"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          stroke-width="1.4"
          stroke-linecap="round"
          :style="{ strokeDashoffset: -100 * frame / TRACE_FRAME_COUNT }"
          aria-hidden="true"
        >
          <path
            pathLength="100"
            d="M8 8C6.5 6.35 5.55 5.15 3.6 5.15A2.85 2.85 0 1 0 3.6 10.85C5.55 10.85 6.5 9.65 8 8S10.45 5.15 12.4 5.15A2.85 2.85 0 1 1 12.4 10.85C10.45 10.85 9.5 9.65 8 8Z"
          />
        </svg>
      </span>
    </span>
    <span>{{ statusLabel }}<span v-if="durationLabel" class="persistent-turn-status-duration">{{ ` ${durationLabel}` }}</span></span>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type { UiPersistentTurnStatus } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { formatPersistentDuration, persistentElapsedMs, persistentRemainingMs } from './persistentTurnStatus'

const props = defineProps<{ status: UiPersistentTurnStatus }>()
const { t, uiLanguage } = useUiLanguage()
const nowMs = ref(Date.now())
const documentVisibility = ref<DocumentVisibilityState>(
  typeof document === 'undefined' ? 'visible' : document.visibilityState,
)
const reducedMotion = ref(
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
)
let timer: ReturnType<typeof setInterval> | undefined
let reducedMotionQuery: MediaQueryList | undefined

const TRACE_FRAME_COUNT = 60
const traceFrames = Array.from({ length: TRACE_FRAME_COUNT }, (_, index) => index)

function syncDocumentVisibility(): void {
  documentVisibility.value = typeof document === 'undefined' ? 'visible' : document.visibilityState
}

function syncReducedMotion(event?: MediaQueryListEvent): void {
  reducedMotion.value = event?.matches ?? reducedMotionQuery?.matches ?? false
}

const showTrace = computed(() => !props.status.isSleeping && !reducedMotion.value)
const tracePaused = computed(() => documentVisibility.value !== 'visible')

const statusLabel = computed(() => t(props.status.isSleeping ? 'Sleeping' : 'Working'))
const durationLabel = computed(() => {
  const duration = props.status.isSleeping
    ? persistentRemainingMs(props.status.startedAtMs, props.status.durationMs, nowMs.value)
    : persistentElapsedMs(props.status.startedAtMs, nowMs.value)
  return duration === null ? '' : formatPersistentDuration(duration, uiLanguage.value)
})

onMounted(() => {
  syncDocumentVisibility()
  document.addEventListener('visibilitychange', syncDocumentVisibility)

  reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  syncReducedMotion()
  reducedMotionQuery.addEventListener?.('change', syncReducedMotion)

  timer = window.setInterval(() => { nowMs.value = Date.now() }, 1000)
})
onBeforeUnmount(() => {
  if (timer !== undefined) clearInterval(timer)
  document.removeEventListener('visibilitychange', syncDocumentVisibility)
  reducedMotionQuery?.removeEventListener?.('change', syncReducedMotion)
})
</script>

<style scoped>
@reference "tailwindcss";

.persistent-turn-status-pill {
  @apply mx-auto mb-2 flex w-max max-w-full items-center gap-2 text-sm leading-5 whitespace-nowrap select-none;
  color: var(--codex-text);
}

.persistent-turn-status-duration {
  @apply tabular-nums;
  color: var(--codex-muted-text);
}

.persistent-turn-status-icon {
  @apply relative block size-4 shrink-0 overflow-hidden;
  color: var(--codex-persistent, #532d8d);
}

.persistent-turn-status-pill[data-sleeping='true'] .persistent-turn-status-icon {
  color: var(--codex-muted-text);
}

.persistent-turn-status-outline {
  @apply relative block size-4;
}

.persistent-turn-status-outline--traced {
  opacity: .48;
}

.persistent-turn-status-trace {
  --persistent-frame-count: 60;
  stroke-dasharray: 22 78;
  width: calc(100% * var(--persistent-frame-count));
  display: flex;
  position: absolute;
  inset: 0 auto 0 0;
  animation: persistent-status-trace 2s steps(var(--persistent-frame-count), end) infinite;
  animation-play-state: running;
}

.persistent-turn-status-trace > svg {
  @apply h-full shrink-0;
  width: calc(100% / var(--persistent-frame-count));
}

.persistent-turn-status-icon--paused .persistent-turn-status-trace {
  animation-play-state: paused;
}

:global([data-document-hidden]) .persistent-turn-status-trace {
  animation-play-state: paused;
}

:global(.dark) .persistent-turn-status-icon {
  --codex-persistent: #be95fa;
}

@keyframes persistent-status-trace {
  to { transform: translateX(-100%); }
}

@media (prefers-reduced-motion: reduce) {
  .persistent-turn-status-trace { display: none; }
}
</style>
