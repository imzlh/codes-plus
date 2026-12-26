<template>
  <section
    class="composer-status"
    :aria-label="t('Status')"
    @keydown.esc.stop.prevent="emit('close')"
  >
    <header>
      <span>{{ t('Status') }}</span>
      <button type="button" @click="emit('close')">{{ t('Close') }}</button>
    </header>
    <dl>
      <template v-if="hasThread">
        <dt>{{ t('Session/Chat:') }}</dt>
        <dd dir="ltr" class="composer-status-id">{{ threadId }}</dd>
      </template>
      <template v-if="context">
        <dt>{{ t('Context:') }}</dt>
        <dd>
          {{ t('{remaining}% left', { remaining: context.remaining }) }}
          <span>{{ t('({used} used / {total})', context) }}</span>
        </dd>
      </template>
      <dt v-if="limits.length && quota?.limitName" class="composer-status-limit">
        {{ t('{modelName} limit:', { modelName: quota.limitName.replaceAll('_', '-') }) }}
      </dt>
      <template v-for="(limit, index) in limits" :key="index">
        <dt>{{ limit.label }}</dt>
        <dd>
          <div class="composer-status-reset">
            <span>{{ limit.reset }}</span>
            <span>{{ t('{remaining}% left', { remaining: limit.remaining }) }}</span>
          </div>
          <progress :aria-label="limit.label" :value="limit.remaining" max="100" :class="{ low: limit.remaining <= 10 }" />
        </dd>
      </template>
      <template v-if="!limits.length">
        <dt>{{ t('Rate limit:') }}</dt>
        <dd>{{ t('Unavailable') }}</dd>
      </template>
    </dl>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiRateLimitSnapshot, UiRateLimitWindow, UiThreadTokenUsage } from '../../types/codex'

const props = defineProps<{
  threadId: string
  quota?: UiRateLimitSnapshot | null
  usage?: UiThreadTokenUsage | null
}>()
const emit = defineEmits<{ close: [] }>()
const { t, uiLanguage } = useUiLanguage()
const hasThread = computed(() => Boolean(props.threadId && props.threadId !== '__new-thread__'))
const context = computed(() => {
  const windowSize = props.usage?.modelContextWindow
  const tokens = props.usage?.last.totalTokens
  if (!hasThread.value || !windowSize || windowSize < 0 || tokens == null || tokens < 0) return null
  const used = Math.min(tokens, windowSize)
  const thousands = Math.round(windowSize / 1000)
  return {
    remaining: 100 - Math.round(used / windowSize * 100),
    used: used.toLocaleString(uiLanguage.value),
    total: thousands ? thousands.toLocaleString(uiLanguage.value) + 'K' : windowSize.toLocaleString(uiLanguage.value),
  }
})

function limitLabel(minutes: number | null): string {
  if (!minutes || minutes <= 0) return t('Rate limit:')
  if (Math.abs(minutes - 300) <= 1) return t('5 hour limit:')
  if (Math.abs(minutes - 10080) <= 1) return t('Weekly limit:')
  const unit = minutes % 1440 === 0 ? 'day' : minutes % 60 === 0 ? 'hour' : 'minute'
  const length = minutes / ({ day: 1440, hour: 60, minute: 1 })[unit]
  const duration = new Intl.NumberFormat(uiLanguage.value, { style: 'unit', unit }).format(length)
  return t('{window} usage limit:', { window: duration })
}

function resetTime(seconds: number | null): string {
  if (!seconds || seconds < 0) return t('Reset time unavailable')
  const reset = new Date(seconds * 1000)
  const today = reset.toDateString() === new Date().toDateString()
  const time = reset.toLocaleString(uiLanguage.value, {
    ...(!today && { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit',
  })
  return t('Resets {time}', { time })
}

const limits = computed(() => [props.quota?.primary, props.quota?.secondary]
  .filter((row): row is UiRateLimitWindow => row != null && Number.isFinite(row.usedPercent))
  .map(row => ({
    label: limitLabel(row.windowDurationMins ?? row.windowMinutes),
    remaining: Math.min(100, Math.max(0, Math.round(100 - row.usedPercent))),
    reset: resetTime(row.resetsAt),
  })))
</script>

<style scoped>
.composer-status {
  container-type: inline-size;
  max-height: 40dvh;
  overflow: auto;
  padding: 2px 10px 8px;
  border: 1px solid var(--codex-border);
  border-bottom: none;
  border-radius: 16px 16px 0 0;
  background: var(--codex-subtle-surface);
  color: var(--codex-text);
}

header, .composer-status-reset {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  color: var(--codex-muted-text);
}

header { font-size: var(--codex-chat-font-size); }
button { margin-inline-start: auto; padding: 4px 8px; border-radius: 8px; color: var(--codex-text); }
button:hover { background: var(--codex-control-hover); }

dl {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 4px 16px;
  margin: 4px 0 0;
  font: 12px/1.625 var(--codex-code-font-family);
}

dt, dd span { color: var(--codex-muted-text); }
dd { margin: 0; min-width: 0; }
.composer-status-id { user-select: text; overflow-wrap: anywhere; }
.composer-status-limit { grid-column: 1 / -1; font-weight: 500; color: var(--codex-text); }
.composer-status-reset { flex-wrap: wrap; line-height: 16px; }
.composer-status-reset span:last-child { margin-inline-start: auto; }
progress {
  display: block;
  appearance: none;
  width: 100%;
  height: 6px;
  margin-top: 5px;
  border: none;
  border-radius: 3px;
  overflow: hidden;
  background: color-mix(in srgb, var(--codex-text) 10%, transparent);
  color: var(--codex-text);
}
progress.low { color: var(--color-amber-500, #e29c24); }
progress::-webkit-progress-bar { background: transparent; }
progress::-webkit-progress-value { background: currentColor; }
progress::-moz-progress-bar { background: currentColor; }
@container (max-width: 383px) {
  dl { grid-template-columns: minmax(0, 1fr); }
}
@container (max-width: 220px) {
  header span { display: none; }
}
</style>
