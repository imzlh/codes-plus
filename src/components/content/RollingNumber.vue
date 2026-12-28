<template>
  <span class="rolling-number" :aria-label="value">
    <span
      v-for="(digit, index) in value"
      :key="(value.length - index) + ':' + digit"
      class="rolling-place"
      :data-from="previousDigit(index)"
      aria-hidden="true"
    ><span class="rolling-digit">{{ digit }}</span></span>
  </span>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'

const props = defineProps<{ value: string }>()
const previous = ref(props.value)

watch(() => props.value, (_, before) => { previous.value = before })

// Match places from the right so crossing 9 → 10 keeps the units column.
function previousDigit(index: number) {
  const from = previous.value.at(index - props.value.length) ?? ''
  return from === props.value[index] ? undefined : from
}
</script>

<style scoped>
.rolling-number, .rolling-place, .rolling-digit { display: inline-block; }
.rolling-number { white-space: nowrap; font-variant-numeric: tabular-nums; }
.rolling-place { position: relative; }

@media (prefers-reduced-motion: no-preference) {
  .rolling-place[data-from] { animation: rolling-digit-soften 200ms ease-in-out; }
  .rolling-place[data-from] .rolling-digit { animation: rolling-digit-enter 300ms ease-out; }
  .rolling-place[data-from]::before {
    content: attr(data-from);
    position: absolute;
    inset-inline-start: 0;
    opacity: 0;
    animation: rolling-digit-leave 150ms ease-in-out;
  }
}

@keyframes rolling-digit-enter {
  from { opacity: 0; translate: 0 .46em; }
  65% { opacity: 1; translate: 0 -.055em; }
}
@keyframes rolling-digit-leave {
  from { opacity: 1; }
  to { translate: 0 -.37em; scale: .7; }
}
@keyframes rolling-digit-soften {
  40% { filter: blur(.105em); }
}
</style>
