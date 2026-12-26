<template>
  <div
    ref="menu"
    id="thread-composer-slash-commands"
    class="composer-suggestion-list thread-composer-slash-menu"
    :style="floatingStyles"
    role="listbox"
    :aria-label="t('Slash commands')"
    @mousedown.prevent
  >
    <template v-for="(command, index) in commands" :key="command.id">
      <div
        v-if="command.group && command.group !== commands[index - 1]?.group"
        class="composer-suggestion-heading"
      >{{ t(command.group) }}</div>
      <button
        :id="'thread-composer-slash-command-' + index"
        class="composer-suggestion-item thread-composer-slash-option"
        :class="{ 'is-active': index === highlighted }"
        :data-command="command.id"
        :data-tooltip="command.name"
        type="button"
        role="option"
        tabindex="-1"
        :aria-selected="index === highlighted"
        @pointermove="onPointerMove($event, index)"
        @click="emit('select', command)"
      >
        <svg
          v-if="command.id === 'compact'"
          class="composer-suggestion-icon"
          viewBox="0 0 12 12"
          stroke="currentColor"
          stroke-width="2"
          fill="none"
          aria-hidden="true"
        >
          <circle cx="6" cy="6" r="5" opacity="0.16" />
          <circle
            v-if="contextUsedPercent"
            cx="6" cy="6" r="5"
            pathLength="100"
            stroke-dasharray="100"
            :stroke-dashoffset="100 - contextUsedPercent"
            stroke-linecap="round"
            transform="rotate(-90 6 6)"
          />
        </svg>
        <ComposerActionIcon
          v-else-if="command.id === 'plan' || command.id === 'goal' || command.id === 'sketch'"
          :name="command.id as 'plan' | 'goal' | 'sketch'"
          class="composer-suggestion-icon"
        />
        <component v-else :is="commandIcon(command)" class="composer-suggestion-icon" aria-hidden="true" />
        <span class="composer-suggestion-title">
          <template v-for="(part, key) in titleParts(command.title ?? command.label)" :key="key">
            <span v-if="part.muted" class="slash-dimmed">{{ part.text }}</span>
            <template v-else>{{ part.text }}</template>
          </template>
        </span>
        <span v-if="command.description" class="composer-suggestion-description">{{ command.description }}</span>
        <IconCodexChevronRight
          v-if="command.id === 'model' || command.id === 'reasoning' || command.id === 'prompt' || (command.id === 'persistent' && showPersistentModels)"
          class="slash-chevron"
        />
      </button>
    </template>
  </div>
</template>

<script setup lang="ts">
import { ref, toRef, watch, type Component } from 'vue'
import { IconBrain, IconInfinity, IconRotateClockwise, IconSlash } from '@tabler/icons-vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import {
  IconCodexArchive, IconCodexBranch, IconCodexChat,
  IconCodexChevronRight, IconCodexClock, IconCodexCode, IconCodexCompose,
  IconCodexCopy, IconCodexDownload, IconCodexEdit, IconCodexInfo,
  IconCodexLightningBolt, IconCodexMcp, IconCodexOpenaiBlossom, IconCodexPencil,
  IconCodexSettingsCog, IconCodexSkills, IconCodexSpeedometer, IconCodexTrash,
  IconCodexUndo,
} from '../icons/codex'
import ComposerActionIcon from './ComposerActionIcon.vue'
import type { ComposerSlashCommand } from './slashCommands'
import { useComposerPopover } from './useComposerPopover'

const props = defineProps<{
  anchor: HTMLElement | null
  commands: ComposerSlashCommand[]
  query: string
  contextUsedPercent?: number
  showPersistentModels: boolean
  highlighted: number
}>()
const emit = defineEmits<{ select: [command: ComposerSlashCommand]; highlight: [index: number] }>()
const { t } = useUiLanguage()
const menu = ref<HTMLElement | null>(null)
const { floatingStyles } = useComposerPopover(toRef(props, 'anchor'), menu)
const icons: Record<string, Component> = {
  archive: IconCodexArchive, fork: IconCodexBranch,
  delete: IconCodexTrash, rename: IconCodexPencil, new: IconCodexCompose,
  model: IconCodexOpenaiBlossom, reasoning: IconBrain, persistent: IconInfinity,
  fast: IconCodexLightningBolt, standard: IconCodexSpeedometer, review: IconCodexCode,
  default: IconCodexChat, mcp: IconCodexMcp, status: IconCodexInfo, settings: IconCodexSettingsCog,
  prompt: IconCodexEdit, skills: IconCodexSkills, automations: IconCodexClock,
  copy: IconCodexCopy, export: IconCodexDownload, undo: IconCodexUndo, redo: IconRotateClockwise,
}

function commandIcon(command: ComposerSlashCommand): Component {
  if (command.modelId) return IconCodexOpenaiBlossom
  if (command.promptPath) return IconCodexEdit
  return icons[command.id] ?? IconSlash
}

function titleParts(title: string) {
  const query = props.query.toLowerCase()
  const index = query ? title.toLowerCase().indexOf(query) : -1
  if (index < 0) return [{ text: title, muted: false }]
  const end = index + query.length
  return [
    { text: title.slice(0, index), muted: true },
    { text: title.slice(index, end), muted: false },
    { text: title.slice(end), muted: true },
  ].filter(part => part.text)
}

function onPointerMove(event: PointerEvent, index: number): void {
  if (event.pointerType === 'mouse' && (event.movementX || event.movementY)) emit('highlight', index)
}

watch(() => [props.highlighted, props.query], () => {
  const list = menu.value
  if (!list) return
  if (props.highlighted <= 0) list.scrollTop = 0
  else list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
}, { flush: 'post' })
</script>

<style scoped src="./composerSuggestions.css"></style>
<style scoped>
.dark .thread-composer-slash-menu {
  background: #2d2d2d;
  border-color: var(--codex-border-light);
}
.slash-dimmed { color: var(--codex-muted-text); }
.thread-composer-slash-option[data-command="compact"] .composer-suggestion-description {
  white-space: normal;
  text-wrap: balance;
}
@media (max-width: 359px) {
  .thread-composer-slash-option[data-command="compact"] { gap: 6px; padding-inline: 6px; }
  .thread-composer-slash-option[data-command="compact"] .composer-suggestion-description { font-size: 12px; }
}
.slash-chevron {
  margin-inline-start: auto;
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--codex-muted-text);
}
</style>
