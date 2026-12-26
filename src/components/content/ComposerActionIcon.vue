<template>
  <IconCodexGoal v-if="name === 'goal'" />
  <svg v-else viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor"
    stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path v-if="name === 'files'" d="m7.2 4-4.5 4.5a3.55 3.55 0 0 0 5 5l6.1-6.1a2.6 2.6 0 0 0-3.7-3.7L4.5 9.3a1.55 1.55 0 0 0 2.2 2.2L12 6.2" />
    <g v-else-if="name === 'plan'">
      <path d="M6.1 12.4c0-2-2.15-2.42-2.15-5a4.05 4.05 0 0 1 8.1 0c0 2.58-2.15 3-2.15 5zM6.85 14.5h2.3M8 1.6V.7M3.85 3.25 3 2.4M12.15 3.25 13 2.4M2 7.4H.9m14.2 0H14" />
    </g>
    <path v-else-if="name === 'sketch'" stroke="#04bb9f" stroke-width="1.75"
      d="m2 6.65 4.3-3.9c.8-.65 1.53-.13 1.02.95l-3.6 7.18c-.55 1.12.14 1.74 1.15.83L11.82 5c.79-.75 1.44-.05.85 1.07l-3.76 6.3c-.65 1.14.07 1.52 1.07.83l4.02-3.1" />
    <g v-else-if="name === 'camera'">
      <path d="M2.75 4.5h1.8l1.3-1.9h4.3l1.3 1.9h1.8a1.6 1.6 0 0 1 1.6 1.6v5.65a1.6 1.6 0 0 1-1.6 1.6H2.75a1.6 1.6 0 0 1-1.6-1.6V6.1a1.6 1.6 0 0 1 1.6-1.6Z" />
      <circle cx="8" cy="8.9" r="2.6" />
    </g>
  </svg>
</template>

<script setup lang="ts">
import IconCodexGoal from '../icons/codex/IconCodexGoal.vue'

defineProps<{ name: 'files' | 'goal' | 'plan' | 'sketch' | 'camera' }>()
</script>
