<template>
  <div
    :id="id"
    ref="menuRef"
    class="composer-suggestion-list thread-composer-attach-menu"
    :style="floatingStyles"
    role="listbox"
    :aria-label="t('Add')"
    @mousedown.prevent
  >
    <div v-if="!search" class="composer-suggestion-heading">{{ t('Add') }}</div>
    <div v-for="(item, index) in items" :key="item.action + ':' + (item.path ?? '')" class="add-row">
      <button
        :id="id + '-' + index"
        type="button"
        class="composer-suggestion-item thread-composer-attach-item"
        :class="{ 'is-active': highlighted === index && !folderSelected }"
        role="option"
        tabindex="-1"
        :aria-selected="highlighted === index && !folderSelected"
        :data-tooltip="item.path"
        @pointermove="highlight(index)"
        @click="select(item)"
      >
        <IconCodexEdit v-if="item.action === 'mention'" class="composer-suggestion-icon" />
        <IconCodexArrowUp v-else-if="item.action === 'mode'" class="composer-suggestion-icon" />
        <IconCodexSkills v-else-if="item.action === 'skills'" class="composer-suggestion-icon" />
        <ComposerActionIcon v-else :name="item.action" class="composer-suggestion-icon" />
        <span class="composer-suggestion-title">{{ item.label }}</span>
        <span v-if="item.detail" class="composer-suggestion-description">{{ item.detail }}</span>
        <kbd v-if="item.action === 'files' && !mobile" class="add-shortcut">{{ shortcut }}</kbd>
      </button>
      <button
        v-if="item.action === 'files'"
        :id="id + '-folder'"
        class="composer-suggestion-item add-folder"
        :class="{ 'is-active': folderSelected }"
        type="button"
        role="option"
        tabindex="-1"
        :aria-label="t('Add folder')"
        :data-tooltip="t('Add folder')"
        :aria-selected="folderSelected"
        @pointermove="highlight(index, true)"
        @click="emit('select', 'folder')"
      >
        <IconCodexFolder class="composer-suggestion-icon" />
      </button>
    </div>
    <template v-if="!search && cwd">
      <div class="composer-suggestion-heading">{{ t('Files') }}</div>
      <div class="add-status">{{ t('Type to search for files') }}</div>
    </template>
    <div v-else-if="!items.length" class="add-status" role="status">
      {{ busy ? t('Searching files…') : failed ? t('Unable to search files') : t('No results') }}
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, toRef, watch } from 'vue'
import { searchComposerFiles, type ComposerFileSuggestion } from '../../api/codexGateway'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexArrowUp, IconCodexEdit, IconCodexFolder, IconCodexSkills } from '../icons/codex'
import ComposerActionIcon from './ComposerActionIcon.vue'
import { moveMenuIndex } from './modelMenuKeyboard'
import { useComposerPopover } from './useComposerPopover'

export type AddAction = 'files' | 'folder' | 'camera' | 'goal' | 'plan' | 'sketch' | 'skills' | 'mode' | 'mention'
type AddItem = {
  action: Exclude<AddAction, 'folder'>
  label: string
  detail?: string
  aliases?: string[]
  path?: string
}

const props = defineProps<{
  id: string
  anchor: HTMLElement | null
  trigger: HTMLButtonElement | null
  editor: HTMLTextAreaElement | null
  cwd?: string
  query: string
  mobile: boolean
  allowGoal: boolean
  planMode: boolean
  sendMode?: 'queue' | 'steer'
}>()
const emit = defineEmits<{
  select: [action: AddAction, path?: string]
  close: []
}>()
const { t } = useUiLanguage()
const menuRef = ref<HTMLElement | null>(null)
// The add menu is a compact action popover. It must not inherit the
// composer-width matching used by the slash/file search surface.
const { floatingStyles } = useComposerPopover(toRef(props, 'anchor'), menuRef, 'top-start', false)
const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘U' : 'Ctrl+U'
const search = computed(() => props.query.trim().toLowerCase())
const files = ref<ComposerFileSuggestion[]>([])
const busy = ref(false)
const failed = ref(false)
const highlighted = ref(0)
const folderSelected = ref(false)
const items = computed(() => {
  const actions: AddItem[] = [
    { action: 'files', label: t('Files and folders'), aliases: ['file', 'folder', 'attach', 'upload', '上传'] },
  ]
  if (props.mobile) actions.push({ action: 'camera', label: t('Take photo'), aliases: ['photo'] })
  if (props.allowGoal) actions.push({ action: 'goal', label: t('Goal'), detail: t('Set a goal to keep pursuing.') })
  actions.push(
    { action: 'plan', label: t('Plan mode'), detail: props.planMode ? t('Turn plan mode off') : t('Turn plan mode on') },
    { action: 'sketch', label: t('Sketch'), detail: t('Draw a sketch'), aliases: ['draw', 'drawing', '草图'] },
    { action: 'skills', label: t('Skills and prompts'), aliases: ['skill', 'prompt'] },
  )
  if (props.sendMode) actions.push({
    action: 'mode', label: t('In-progress send'),
    detail: props.sendMode === 'steer' ? t('Switch to queue') : t('Switch to steer'),
  })
  if (!search.value) return actions
  const matches = actions.filter(item => [item.action, item.label, ...item.aliases ?? []]
    .some(term => term.toLowerCase().includes(search.value)))
  for (const { path } of files.value) {
    const split = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
    matches.push({ action: 'mention', path, label: path.slice(split + 1), detail: split > 0 ? path.slice(0, split) : '' })
  }
  return matches.slice(0, 8)
})

watch([search, () => props.cwd], ([query, cwd], _, onCleanup) => {
  highlight(0)
  files.value = []
  failed.value = false
  busy.value = Boolean(query && cwd)
  if (!query || !cwd) return
  let stale = false
  const timer = setTimeout(async () => {
    try {
      const matches = await searchComposerFiles(cwd, query, 8)
      if (!stale) files.value = matches
    } catch {
      if (!stale) failed.value = true
    } finally {
      if (!stale) busy.value = false
    }
  }, 120)
  onCleanup(() => {
    stale = true
    clearTimeout(timer)
  })
}, { immediate: true })

const selected = computed(() => items.value[highlighted.value])
const activeId = computed(() => selected.value ? props.id + '-' + (folderSelected.value ? 'folder' : highlighted.value) : undefined)

function highlight(index: number, folder = false): void {
  highlighted.value = index
  folderSelected.value = folder
}

function select(item: AddItem): void {
  emit('select', item.action, item.path)
}

function handleKey(event: KeyboardEvent): boolean {
  if (event.key === 'Escape') emit('close')
  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (items.value.length) {
      highlight(moveMenuIndex(highlighted.value, event.key === 'ArrowDown' ? 1 : -1, items.value.length))
      void nextTick(() => menuRef.value?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }))
    }
  } else if (!search.value && selected.value?.action === 'files'
    && ((!folderSelected.value && event.key === 'ArrowRight') || (folderSelected.value && event.key === 'ArrowLeft'))) {
    folderSelected.value = !folderSelected.value
  } else if (!event.shiftKey && (event.key === 'Enter' || event.key === 'Tab')) {
    if (folderSelected.value) emit('select', 'folder')
    else if (selected.value) select(selected.value)
    else if (!busy.value) emit('close')
  } else return false
  event.preventDefault()
  event.stopPropagation()
  return true
}

function dismissOutside(event: Event): void {
  const target = event.target
  if (!(target instanceof Node)) return
  if (target === props.editor || props.trigger?.contains(target) || menuRef.value?.contains(target)) return
  emit('close')
}

onMounted(() => {
  document.addEventListener('pointerdown', dismissOutside, true)
  document.addEventListener('focusin', dismissOutside)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', dismissOutside, true)
  document.removeEventListener('focusin', dismissOutside)
})
defineExpose({ activeId, handleKey })
</script>

<style scoped src="./composerSuggestions.css"></style>
<style scoped>
.add-row {
  display: flex;
  align-items: stretch;
  gap: 2px;
}
.add-row > .composer-suggestion-item { min-width: 0; }
.add-row > .add-folder {
  flex: none;
  width: auto;
  justify-content: center;
  color: var(--codex-muted-text);
}
.add-shortcut {
  margin-inline-start: auto;
  font: inherit;
  color: var(--codex-muted-text);
}
.add-status {
  padding: 4px 8px;
  color: var(--codex-muted-text);
}
</style>
