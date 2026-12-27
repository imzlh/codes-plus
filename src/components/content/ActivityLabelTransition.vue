<template>
  <span class="activity-label-transition" :class="{ 'is-changing': !!outgoing }">
    <ThinkingShimmer
      v-if="outgoing"
      class="activity-label-transition-outgoing"
      variant="activity"
      :message="outgoing"
      :active="false"
      aria-hidden="true"
      inert
    />
    <span class="activity-label-transition-current">
      <ThinkingShimmer
        v-if="active"
        :key="version"
        variant="activity"
        start-with-sweep
        :message="message"
        :active="textAnimationsEnabled"
      />
      <span v-else>{{ message }}</span>
    </span>
  </span>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import ThinkingShimmer from './ThinkingShimmer.vue'

const props = withDefaults(defineProps<{
  message: string
  active?: boolean
  textAnimationsEnabled?: boolean
}>(), { active: true, textAnimationsEnabled: true })

const outgoing = ref('')
const version = ref(0)
const reducedMotion = ref(false)
let clearTimer: ReturnType<typeof setTimeout> | undefined
let reducedMotionQuery: MediaQueryList | undefined

function clearOutgoing(): void {
  if (clearTimer !== undefined) clearTimeout(clearTimer)
  clearTimer = undefined
  outgoing.value = ''
}

function syncReducedMotion(event?: MediaQueryListEvent): void {
  reducedMotion.value = event?.matches ?? reducedMotionQuery?.matches ?? false
  if (reducedMotion.value) clearOutgoing()
}

watch(() => props.message, (next, previous) => {
  if (!props.textAnimationsEnabled || reducedMotion.value || !previous || next === previous) return
  if (clearTimer !== undefined) clearTimeout(clearTimer)
  outgoing.value = previous
  version.value += 1
  clearTimer = setTimeout(() => {
    outgoing.value = ''
    clearTimer = undefined
  }, 180)
})

watch(() => props.textAnimationsEnabled, enabled => {
  if (!enabled) clearOutgoing()
})

onMounted(() => {
  reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
  syncReducedMotion()
  reducedMotionQuery.addEventListener?.('change', syncReducedMotion)
})

onBeforeUnmount(() => {
  clearOutgoing()
  reducedMotionQuery?.removeEventListener?.('change', syncReducedMotion)
})
</script>

<style scoped>
@reference "tailwindcss";

.activity-label-transition {
  @apply relative inline-grid min-w-0 max-w-full align-top;
  overflow: hidden;
}

.activity-label-transition-outgoing,
.activity-label-transition-current {
  grid-area: 1 / 1;
  min-width: 0;
  max-width: 100%;
}

.activity-label-transition-outgoing {
  pointer-events: none;
  opacity: 0;
  animation: activity-label-leave 180ms ease-out both;
}

.activity-label-transition-current {
  min-width: 0;
}

.activity-label-transition.is-changing .activity-label-transition-current {
  animation: activity-label-enter 180ms ease-out both;
}

.activity-label-transition-current :deep(.thinking-shimmer),
.activity-label-transition-current > span {
  @apply min-w-0 max-w-full truncate;
}

@media (prefers-reduced-motion: reduce) {
  .activity-label-transition-outgoing,
  .activity-label-transition.is-changing .activity-label-transition-current {
    animation: none;
  }
}

@keyframes activity-label-leave {
  from { opacity: .72; transform: translateY(0); }
  to { opacity: 0; transform: translateY(-2px); }
}

@keyframes activity-label-enter {
  from { opacity: .2; transform: translateY(2px); }
  to { opacity: 1; transform: translateY(0); }
}
</style>
