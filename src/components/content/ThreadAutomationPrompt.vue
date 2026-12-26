<template>
  <article class="automation-prompt">
    <div class="automation-prompt-heading">
      <span class="automation-prompt-icon" aria-hidden="true">↻</span>
      <span>Sent via automation</span>
      <code>{{ shortId(prompt.automationId) }}</code>
    </div>
    <p>{{ prompt.instructions }}</p>
  </article>
</template>

<script setup lang="ts">
import type { UiAutomationPrompt } from '../../types/codex'
defineProps<{ prompt: UiAutomationPrompt }>()
function shortId(value: string): string { return value.length > 16 ? `${value.slice(0, 8)}…${value.slice(-5)}` : value }
</script>

<style scoped>
.automation-prompt { margin: .25rem 0; padding: .7rem .8rem; border: 1px solid var(--codex-border); border-radius: var(--codex-radius-md); background: var(--codex-muted-surface); color: var(--codex-text); }
.automation-prompt-heading { display: flex; align-items: center; gap: .45rem; color: var(--codex-muted-text); font-size: .72rem; font-weight: 600; }
.automation-prompt-icon { display: inline-grid; width: 1.25rem; height: 1.25rem; place-items: center; border-radius: 50%; background: var(--codex-control-bg); color: var(--codex-primary); }
.automation-prompt code { margin-left: auto; font-size: .65rem; font-weight: 400; }
.automation-prompt p { margin: .45rem 0 0; white-space: pre-wrap; font-size: .82rem; line-height: 1.45; }
</style>
