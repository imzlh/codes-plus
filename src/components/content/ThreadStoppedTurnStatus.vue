<template>
  <div class="stopped-turn-status" data-turn-status="stopped" role="status">
    {{ label }}
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiMessage } from '../../types/codex'

const props = defineProps<{ message: UiMessage }>()
const { t, uiLanguage } = useUiLanguage()

const label = computed(() => {
  const text = props.message.text.trim()
  if (text === 'You stopped') return t('You stopped')
  const prefix = 'You stopped after '
  if (!text.startsWith(prefix)) return t(text)
  const raw = text.slice(prefix.length)
  return t('You stopped after {time}', { time: raw === '<1s' ? raw : formatDuration(raw) })
})

function formatDuration(raw: string): string {
  let seconds = 0
  const hours = raw.match(/(\d+)h/u)?.[1]
  const minutes = raw.match(/(\d+)m/u)?.[1]
  const remainder = raw.match(/(\d+)s/u)?.[1]
  if (hours) seconds += Number(hours) * 3600
  if (minutes) seconds += Number(minutes) * 60
  if (remainder) seconds += Number(remainder)
  if (seconds <= 0) return raw

  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (uiLanguage.value.startsWith('zh')) {
    if (h) return h + '小时 ' + m + '分钟 ' + s + '秒'
    if (m) return m + '分钟 ' + s + '秒'
    return s + '秒'
  }
  if (h) return h + 'h ' + m + 'm ' + s + 's'
  if (m) return m + 'm ' + s + 's'
  return s + 's'
}
</script>

<style scoped>
@reference "tailwindcss";

.stopped-turn-status {
  @apply min-w-0 py-1 text-[13px] leading-5;
  color: var(--codex-muted-text);
}
</style>
