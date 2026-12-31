<template>
  <slot v-if="group.kind === 'message'" />
  <div v-else :class="plain ? 'activity-single' : 'activity-group'" :data-activity-group="group.id">
    <div v-if="!plain" class="activity-group-heading">
      <button
        class="activity-group-toggle"
        type="button"
        :data-tooltip="summary.label"
        :aria-controls="detailsId"
        :aria-expanded="expanded"
        @click="$emit('toggle')"
      >
        <svg
          v-if="summary.icon === 'read' || summary.icon === 'image'"
          class="activity-icon"
          viewBox="0 0 20 20"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          stroke-width="1.35"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <g v-if="summary.icon === 'read'">
            <path d="M10 6.6c2-1.5 4.7-2.3 7.5-2.2v11.7c-2.6-.1-5.2.5-7.5 1.8-2.2-1.3-4.9-1.9-7.5-1.8V4.4l2.9.15" />
            <path d="M10 17.9V6.6C9.3 4.9 7.7 3 5.4 1.9v11.8c2.1 1 3.8 2.7 4.6 4.2Z" />
          </g>
          <g v-else>
            <rect x="2.5" y="6.5" width="11" height="10.5" rx="2.5" transform="rotate(-15 8 12)" />
            <path d="M6.6 5.6V4a2.2 2.2 0 0 1 2.5-2.2l7.3 1a2.3 2.3 0 0 1 2 2.6l-.8 5.5a2.3 2.3 0 0 1-2.7 2l-1.2-.2M3.5 15.5l2.2-3.6a1.2 1.2 0 0 1 1.7-.4l5.3 3.7M10 9.3h.1" />
          </g>
        </svg>
        <component :is="icons[summary.icon]" v-else class="activity-icon" />
        <ActivityLabelTransition
          v-if="live"
          :message="summary.label"
          class="activity-group-label"
          :text-animations-enabled="textAnimationsEnabled"
        />
        <span v-else class="activity-group-label">{{ summary.label }}</span>
        <IconCodexChevronRight class="activity-chevron" />
      </button>
      <slot name="progress" />
    </div>
    <ThreadDisclosure :id="detailsId" class="activity-group-details" :expanded="plain || expanded">
      <div :class="{ 'activity-steps': !plain }">
        <slot />
      </div>
    </ThreadDisclosure>
  </div>
</template>

<script setup lang="ts">
import { computed, useId } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { WorkedActivityGroup } from './threadWorkedGrouping'
import {
  IconCodexChevronRight,
  IconCodexEdit,
  IconCodexFolder,
  IconCodexGlobe,
  IconCodexMcp,
  IconCodexSearch,
  IconCodexTerminal,
} from '../icons/codex'
import { activitySummary } from './activitySummary'
import ActivityLabelTransition from './ActivityLabelTransition.vue'
import ThreadDisclosure from './ThreadDisclosure.vue'

const props = withDefaults(defineProps<{
  group: WorkedActivityGroup
  expanded: boolean
  live?: boolean
  plain?: boolean
  textAnimationsEnabled?: boolean
}>(), { textAnimationsEnabled: true })

defineEmits<{ toggle: [] }>()

const detailsId = useId()
const { uiLanguage, t } = useUiLanguage()
const summary = computed(() => activitySummary(props.group.messages, props.live, uiLanguage.value, t, true))
const icons = {
  command: IconCodexTerminal,
  list: IconCodexFolder,
  tool: IconCodexMcp,
  search: IconCodexSearch,
  globe: IconCodexGlobe,
  edit: IconCodexEdit,
}
</script>

<style scoped>
@reference "tailwindcss";

.activity-single,
.activity-group {
  @apply flex w-full min-w-0 flex-col;
}

.activity-group-heading {
  @apply flex min-w-0 items-center;
}

.activity-group-toggle {
  @apply inline-flex max-w-full min-w-0 cursor-pointer items-center gap-1 self-start rounded-sm border-0 bg-transparent p-0 text-left;
  color: var(--codex-activity-text, color-mix(in srgb, var(--codex-text) 50%, transparent));
  font-size: var(--codex-chat-font-size, 14px);
  line-height: calc(var(--codex-chat-font-size, 14px) + 8px);
}

.activity-group-toggle:hover,
.activity-group-toggle:focus-visible {
  color: var(--codex-text);
}

.activity-group-toggle:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: 3px;
}

.activity-icon {
  @apply me-1 size-4 shrink-0;
}

.activity-group-label {
  @apply min-w-0 truncate;
}

.activity-chevron {
  @apply size-3 shrink-0 opacity-0;
  transition: transform 150ms ease, opacity 150ms ease;
}

.activity-group-toggle:hover .activity-chevron,
.activity-group-toggle:focus-visible .activity-chevron,
.activity-group-toggle[aria-expanded='true'] .activity-chevron {
  opacity: 1;
}

.activity-group-toggle[aria-expanded='true'] .activity-chevron {
  transform: rotate(90deg);
}

.activity-steps {
  @apply ms-2 mt-3 flex min-w-0 flex-col gap-1.5 ps-4;
}

@media (hover: none) {
  .activity-chevron {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .activity-chevron {
    transition: none;
  }
}
</style>
