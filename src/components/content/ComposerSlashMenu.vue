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
        :aria-haspopup="submenuFor(command) ? 'dialog' : undefined"
        :aria-expanded="openSubmenuId === command.id ? true : undefined"
        :aria-controls="openSubmenuId === command.id ? submenuId : undefined"
        @pointermove="onPointerMove($event, index)"
        @keydown="onCommandKeydown($event, command, index)"
        @click="activate(command, index, $event.currentTarget as HTMLButtonElement)"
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
          v-if="submenuFor(command)"
          class="slash-chevron"
        />
      </button>
    </template>
  </div>
</template>

<script setup lang="ts">
import { nextTick, ref, toRef, watch, type Component } from 'vue'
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
import { moveMenuIndex } from './modelMenuKeyboard'
import { slashSubmenuFor, slashSubmenuKeyAction, type SlashSubmenuRequest } from './slashSubmenu'

const props = defineProps<{
  anchor: HTMLElement | null
  commands: ComposerSlashCommand[]
  query: string
  contextUsedPercent?: number
  showPersistentModels: boolean
  highlighted: number
  openSubmenuId?: string
  submenuId?: string
}>()
const emit = defineEmits<{
  select: [command: ComposerSlashCommand]
  highlight: [index: number]
  openSubmenu: [command: ComposerSlashCommand, anchor: HTMLButtonElement, submenu: SlashSubmenuRequest]
  dismiss: []
  returnToEditor: []
}>()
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

function submenuFor(command: ComposerSlashCommand): SlashSubmenuRequest | null {
  return slashSubmenuFor(command.id, props.showPersistentModels)
}

function activate(command: ComposerSlashCommand, index: number, anchor: HTMLButtonElement): void {
  emit('highlight', index)
  const submenu = submenuFor(command)
  if (submenu) emit('openSubmenu', command, anchor, submenu)
  else emit('select', command)
}

function onCommandKeydown(event: KeyboardEvent, command: ComposerSlashCommand, index: number): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    const next = moveMenuIndex(index, event.key === 'ArrowDown' ? 1 : -1, props.commands.length)
    emit('highlight', next)
    void nextTick(() => {
      const target = props.commands[next]?.id
      if (target) getOptionElement(target)?.focus({ preventScroll: true })
    })
    return
  }
  const action = slashSubmenuKeyAction(event.key, submenuFor(command) !== null)
  if (action === 'none') return
  event.preventDefault()
  event.stopPropagation()
  if (action === 'open') {
    const anchor = event.currentTarget
    const submenu = submenuFor(command)
    if (anchor instanceof HTMLButtonElement && submenu) emit('openSubmenu', command, anchor, submenu)
    return
  }
  if (action === 'select') {
    if (event.key === ' ' && event.repeat) return
    emit('select', command)
  } else if (action === 'dismiss') emit('dismiss')
  else if (action === 'return-to-editor') emit('returnToEditor')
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
  if (!props.openSubmenuId && event.pointerType === 'mouse' && (event.movementX || event.movementY)) emit('highlight', index)
}

function getOptionElement(id: string): HTMLButtonElement | null {
  return Array.from(menu.value?.querySelectorAll<HTMLButtonElement>('[data-command]') ?? [])
    .find((candidate) => candidate.dataset.command === id) ?? null
}

function contains(target: EventTarget | null): boolean {
  return target instanceof Node && menu.value?.contains(target) === true
}

defineExpose({ contains, getOptionElement })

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
