<template>
  <section class="account-limits" aria-live="polite" aria-labelledby="account-limits-title">
    <h4 id="account-limits-title">{{ t('Plan limits') }}</h4>
    <p v-if="loading && !snapshots.length" class="account-limits-state" role="status">
      <IconLoader2 class="account-limits-spinner" aria-hidden="true" />
      {{ t('Loading quota…') }}
    </p>
    <p v-else-if="error && !snapshots.length" class="account-limits-state account-limits-error" role="status">{{ error }}</p>
    <p v-else-if="!snapshots.length" class="account-limits-state">{{ t('Quota unavailable') }}</p>
    <p v-if="error && snapshots.length" class="account-limits-refresh-error" role="status">{{ error }}</p>
    <div v-for="snapshot in snapshots" :key="snapshot.limitId || snapshot.limitName || 'default'">
      <h5 v-if="snapshots.length > 1">{{ snapshot.limitName || snapshot.limitId }}</h5>
      <div v-for="metric in limits(snapshot)" :key="metric.label" class="account-limit">
        <div class="account-limit-description">
          <span>{{ metric.label }}</span>
          <span class="account-limit-reset">{{ metric.reset }}</span>
        </div>
        <progress :value="metric.remaining" max="100" :aria-label="metric.label" :class="{ 'is-low': metric.remaining <= 10 }" />
        <span class="account-limit-value">{{ t('{remaining}% left', { remaining: metric.remaining }) }}</span>
      </div>
      <div v-if="creditText(snapshot)" class="account-limit">
        <span>{{ t('Credits') }}</span>
        <span class="account-limit-value">{{ creditText(snapshot) }}</span>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import type { UiRateLimitSnapshot, UiRateLimitWindow } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconLoader2 } from '@tabler/icons-vue'

defineProps<{ snapshots: UiRateLimitSnapshot[]; loading?: boolean; error?: string | null }>()
const { t, uiLanguage } = useUiLanguage()

function limitLabel(window: UiRateLimitWindow): string {
  const minutes = window.windowDurationMins ?? window.windowMinutes
  if (!minutes || minutes <= 0) return t('Usage limit')
  if (minutes === 7 * 24 * 60) return t('Weekly limit')
  if (minutes === 24 * 60) return t('Daily limit')
  if (minutes % 60 === 0) return t('{hours} hour limit', { hours: minutes / 60 })
  return t('{minutes} minute limit', { minutes })
}

function resetLabel(at: number | null): string {
  if (!at) return t('Reset time unavailable')
  const date = new Date(at * 1000)
  const today = date.toDateString() === new Date().toDateString()
  const time = new Intl.DateTimeFormat(uiLanguage.value, {
    ...(today ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit',
  }).format(date)
  return t('Resets {time}', { time })
}

function limits(snapshot: UiRateLimitSnapshot) {
  return [snapshot.primary, snapshot.secondary]
    .filter((window): window is UiRateLimitWindow => window !== null)
    .map(window => ({
      label: limitLabel(window),
      reset: resetLabel(window.resetsAt),
      remaining: Math.max(0, Math.min(100, Math.round(100 - window.usedPercent))),
    }))
}

function creditText({ credits }: UiRateLimitSnapshot): string {
  if (!credits) return ''
  if (credits.unlimited) return t('Unlimited credits')
  if (credits.balance) return credits.balance
  return credits.hasCredits ? t('Credits available') : ''
}
</script>

<style scoped>
@reference "tailwindcss";

.account-limits {
  @apply mt-6 min-w-0 border-t pt-5 text-sm;
  border-color: var(--codex-border);
  container-type: inline-size;
}
.account-limits h4 { @apply m-0 pb-2 text-sm font-medium; }
.account-limits h5 { @apply my-2 font-medium; }
.account-limits-state,
.account-limits-refresh-error {
  @apply my-1 flex min-w-0 items-center gap-2 text-[13px] leading-5;
  color: var(--codex-muted-text);
  overflow-wrap: anywhere;
}
.account-limits-error,
.account-limits-refresh-error { color: var(--color-red-600); }
:global(.dark) .account-limits-error,
:global(.dark) .account-limits-refresh-error { color: var(--color-red-400); }
.account-limits-spinner { @apply size-4 shrink-0 motion-safe:animate-spin; }
.account-limit {
  @apply flex items-center gap-2 py-3;
  border-bottom: 1px solid var(--codex-border);
}
.account-limit:last-child { border-bottom: none; }
.account-limit-description { @apply mr-auto flex min-w-0 flex-col gap-0.5; }
.account-limit-reset,
.account-limit-value {
  @apply ml-auto min-w-[72px] whitespace-nowrap text-right text-[13px] tabular-nums;
  color: var(--codex-muted-text);
}
.account-limit progress + .account-limit-value { margin-left: 0; }
.account-limit progress {
  --fill: var(--codex-text);
  --track: color-mix(in srgb, var(--codex-text) 10%, transparent);
  @apply h-1.5 w-24 shrink-0 appearance-none overflow-hidden rounded-full border-0;
  background: var(--track);
}
.account-limit progress.is-low { --fill: #e67a2e; }
.account-limit progress::-webkit-progress-bar { background: var(--track); }
.account-limit progress::-webkit-progress-value { border-radius: 6px; background: var(--fill); }
.account-limit progress::-moz-progress-bar { border-radius: 6px; background: var(--fill); }
@container (max-width: 415px) {
  .account-limit { flex-wrap: wrap; row-gap: 6px; align-items: flex-end; }
  .account-limit progress { order: 1; width: 100%; }
}
</style>
