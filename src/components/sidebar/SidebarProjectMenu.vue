<template>
  <ContextActionMenu
    :anchor="anchor"
    :items="items"
    :aria-label="t('Project actions')"
    @select="select"
    @close="emit('close')"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { IconFolderOpen, IconPin, IconPinFilled } from '@tabler/icons-vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import ContextActionMenu from '../common/ContextActionMenu.vue'
import type { ContextMenuAnchor, ContextMenuItem } from '../common/contextActionMenu'
import { IconCodexArchive, IconCodexCopy, IconCodexFolders, IconCodexPlus, IconCodexSettingsCog, IconCodexX } from '../icons/codex'

export type ProjectMenuAction = 'new-thread' | 'pin' | 'settings' | 'open' | 'copy-path' | 'collapse-all-projects' | 'archive' | 'remove'

const props = defineProps<{
  anchor: ContextMenuAnchor
  pinned: boolean
  archiveDisabled: boolean
  pathAvailable?: boolean
}>()
const emit = defineEmits<{ select: [action: ProjectMenuAction]; close: [] }>()
const { t } = useUiLanguage()

const items = computed<readonly (ContextMenuItem & { id: ProjectMenuAction })[]>(() => [
  { id: 'new-thread', label: t('New thread'), icon: IconCodexPlus },
  { id: 'pin', label: t(props.pinned ? 'Unpin project' : 'Pin project'), icon: props.pinned ? IconPinFilled : IconPin, shortcut: 'P' },
  { id: 'settings', label: t('Local project settings'), icon: IconCodexSettingsCog, shortcut: 'E' },
  { id: 'open', label: t('Browse files'), icon: IconFolderOpen, shortcut: 'O', dividerBefore: true, disabled: !props.pathAvailable },
  { id: 'copy-path', label: t('Copy project path'), icon: IconCodexCopy, disabled: !props.pathAvailable },
  { id: 'collapse-all-projects', label: t('Collapse all projects'), icon: IconCodexFolders, dividerBefore: true },
  { id: 'archive', label: t('Archive chats'), icon: IconCodexArchive, shortcut: 'A', dividerBefore: true, disabled: props.archiveDisabled },
  { id: 'remove', label: t('Remove project'), icon: IconCodexX, danger: true, dividerBefore: true },
])

function select(id: string): void {
  const item = items.value.find(item => item.id === id)
  if (item) emit('select', item.id)
}
</script>
