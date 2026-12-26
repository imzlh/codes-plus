<template>
  <div class="writer-conflict-alert" role="alert" aria-live="polite">
    <IconCodexLock class="writer-conflict-alert-icon" aria-hidden="true" />
    <div class="writer-conflict-alert-copy">
      <p>{{ t('This is open in another app') }}</p>
      <p>{{ t('Close it there to continue here.') }}</p>
    </div>
    <div class="writer-conflict-alert-divider" aria-hidden="true" />
    <button type="button" class="writer-conflict-alert-retry" :disabled="retrying" @click="emit('retry')">
      {{ t('Retry') }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexLock } from '../icons/codex'

defineProps<{ retrying?: boolean }>()
const emit = defineEmits<{ retry: [] }>()
const { t } = useUiLanguage()
</script>

<style scoped>
.writer-conflict-alert {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  width: 100%;
  max-width: min(var(--chat-column-max, 72rem), 100%);
  margin-inline: auto;
  min-height: 70px;
  padding: 14px 16px 14px 20px;
  border: 1px solid var(--codex-border-heavy);
  border-radius: 20px;
  background: var(--codex-panel-surface);
  color: var(--codex-text);
  gap: 12px;
}
.writer-conflict-alert-icon { width: 18px; height: 18px; flex: 0 0 18px; color: var(--codex-muted-text); }
.writer-conflict-alert-copy { min-width: 0; flex: 1 1 auto; font-size: 14px; line-height: 20px; }
.writer-conflict-alert-copy p { margin: 0; }
.writer-conflict-alert-copy p:first-child { color: var(--codex-text); font-weight: 600; }
.writer-conflict-alert-copy p:last-child { color: var(--codex-muted-text); font-weight: 400; }
.writer-conflict-alert-divider { width: 1px; height: 24px; flex: 0 0 1px; background: var(--codex-border); }
.writer-conflict-alert-retry { flex: 0 0 auto; min-width: 52px; padding: 8px 0; border: 0; border-radius: 8px; background: transparent; color: var(--codex-text); font-size: 14px; font-weight: 500; line-height: 20px; cursor: pointer; }
.writer-conflict-alert-retry:hover:not(:disabled) { background: var(--codex-control-hover); }
.writer-conflict-alert-retry:disabled { cursor: default; opacity: 0.5; }
</style>
