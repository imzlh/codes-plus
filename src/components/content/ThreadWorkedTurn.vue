<template>
  <template v-if="!message">
    <slot v-for="group in groups" :key="group.id" :group="group" />
  </template>
  <div v-else class="worked-separator-wrap">
    <button
      type="button"
      class="worked-separator"
      :data-turn-disclosure-button="groups[0].id"
      :aria-expanded="expanded"
      :aria-controls="controlledIds"
      @click="$emit('toggle-worked')"
    >
      <span class="worked-separator-text">{{ label }}</span>
      <IconCodexChevronRight class="worked-chevron" />
    </button>
    <template v-for="run in runs" :key="run.groups[0].id">
      <ThreadDisclosure
        v-if="run.collapsible"
        :id="run.id"
        class="worked-details"
        :expanded="expanded"
        :animate="animate"
      >
        <div class="worked-details-inner">
          <slot v-for="group in run.groups" :key="group.id" :group="group" />
        </div>
      </ThreadDisclosure>
      <div v-else class="worked-persistent">
        <slot v-for="group in run.groups" :key="group.id" :group="group" />
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiMessage } from '../../types/codex'
import { IconCodexChevronRight } from '../icons/codex'
import ThreadDisclosure from './ThreadDisclosure.vue'
import type { WorkedActivityGroup } from './threadWorkedGrouping'

const props = defineProps<{
  message?: UiMessage
  groups: WorkedActivityGroup[]
  expanded: boolean
  animate: boolean
}>()

defineEmits<{ 'toggle-worked': [] }>()

const { t, uiLanguage } = useUiLanguage()
const detailsId = useId()
// A plan, generated image or subagent can split one segment's process into
// multiple runs. Never put persistent content inside an inert region.
const runs = computed(() => {
  const result: { id: string; collapsible: boolean; groups: WorkedActivityGroup[] }[] = []
  for (const group of props.groups) {
    const previous = result.at(-1)
    if (previous?.collapsible === group.collapsible) previous.groups.push(group)
    else result.push({ id: detailsId + '-' + group.sourceIndex, collapsible: group.collapsible, groups: [group] })
  }
  return result
})
const controlledIds = computed(() => runs.value.filter((run) => run.collapsible).map((run) => run.id).join(' '))
const label = computed(() => {
  const text = props.message?.text.trim() || 'Worked'
  if (text === 'Worked') return t('Work details')
  const prefix = 'Worked for '
  if (!text.startsWith(prefix)) return t(text)
  const raw = text.slice(prefix.length)
  const seconds = parseDurationSeconds(raw)
  if (raw === '<1s' || seconds <= 0) return t('Work details')
  return t('Worked for {time}', { time: formatWorkedDuration(seconds, uiLanguage.value) })
})

function parseDurationSeconds(value: string): number {
  let seconds = 0
  const hours = value.match(/(\d+)h/)?.[1]
  const minutes = value.match(/(\d+)m/)?.[1]
  const secs = value.match(/(\d+)s/)?.[1]
  if (hours) seconds += Number(hours) * 3600
  if (minutes) seconds += Number(minutes) * 60
  if (secs) seconds += Number(secs)
  return seconds
}

function formatWorkedDuration(seconds: number, language: string): string {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const remainder = seconds % 60
  if (language.startsWith('zh')) {
    if (hours) return hours + '小时 ' + minutes + '分钟 ' + remainder + '秒'
    if (minutes) return minutes + '分钟 ' + remainder + '秒'
    return remainder + '秒'
  }
  if (hours) return hours + 'h ' + minutes + 'm ' + remainder + 's'
  if (minutes) return minutes + 'm ' + remainder + 's'
  return remainder + 's'
}
</script>

<style scoped>
@reference "tailwindcss";

.worked-separator-wrap {
  @apply flex w-full min-w-0 flex-col;
}

.worked-separator {
  @apply -mx-1 inline-flex max-w-full cursor-pointer items-center gap-1 self-start rounded-sm border-0 bg-transparent px-1 py-0 text-left;
  font-size: var(--codex-chat-font-size, 14px);
  line-height: calc(var(--codex-chat-font-size, 14px) + 8px);
  color: var(--codex-activity-text, var(--codex-muted-text));
}

.worked-separator:hover,
.worked-separator:focus-visible {
  color: var(--codex-text);
}

.worked-separator:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: 2px;
}

.worked-separator-text {
  @apply min-w-0 truncate;
  color: currentColor;
}

.worked-chevron {
  @apply size-4 shrink-0 transition-transform duration-150;
}

.worked-separator[aria-expanded='true'] .worked-chevron {
  transform: rotate(90deg);
}

.worked-details {
  margin-inline-start: -8px;
}

/* Keep spacing inside the animated track, so a closed disclosure has zero height. */
.worked-details-inner {
  @apply flex min-w-0 flex-col gap-4 ps-2 pt-4;
}

.worked-persistent {
  @apply flex min-w-0 flex-col gap-4 pt-4;
}

@media (prefers-reduced-motion: reduce) {
  .worked-chevron {
    transition: none;
  }
}
</style>
