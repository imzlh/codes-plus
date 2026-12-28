<template>
  <dialog
    ref="dialog" class="folder-picker" :aria-labelledby="titleId" :closedby="writing ? 'none' : undefined"
    @cancel.prevent="dismiss" @click.self="dismiss" @keydown.stop="onKeydown"
  >
    <div class="picker-body">
      <header>
        <div class="heading-row">
          <h2 :id="titleId" ref="title" tabindex="-1" autofocus>{{ t('Select folder') }}</h2>
          <label class="hidden-toggle">
            <input type="checkbox" :checked="showHidden" :disabled="!canBrowse" @change="toggleHidden" />
            {{ t('Show hidden folders') }}
          </label>
        </div>
        <div class="toolbar">
          <button
            class="icon-button" type="button" :disabled="!parentPath || locked || loading"
            :aria-label="t('Up one level')" :data-tooltip="t('Up one level')" @click="browse(parentPath)"
          >
            <IconCodexArrowUp />
          </button>
          <div class="field path-field">
            <input
              ref="pathInput" v-model="pathDraft" type="text" autocomplete="off" autocapitalize="off" spellcheck="false"
              :aria-label="t('Current folder')" :placeholder="t('Current folder')" :disabled="locked"
              :aria-invalid="!targetPath" @input="actionError = ''"
            />
            <button
              v-if="pathEdited && targetPath" class="icon-button" type="button" :disabled="locked"
              :aria-label="t('Go to folder')" :data-tooltip="t('Go to folder')" @click="browse(targetPath)"
            >
              <IconCodexArrowUp class="rotate-90" />
            </button>
          </div>
          <div class="field search-field">
            <IconCodexSearch />
            <input
              ref="search" v-model="filter" type="text" autocomplete="off" spellcheck="false" :disabled="!canBrowse"
              :placeholder="t('Filter folders...')" :aria-label="t('Filter folders...')" @input="activeRow = 0"
            />
            <button
              v-if="filter" type="button" class="icon-button" :aria-label="t('Clear search')"
              :disabled="!canBrowse" @click="filter = ''; activeRow = 0; search?.focus()"
            >
              <IconCodexXCircleFilled />
            </button>
          </div>
        </div>
      </header>

      <div class="contents" :aria-busy="loading">
        <p v-if="!targetPath" role="status">{{ t('Enter an absolute folder path.') }}</p>
        <p v-else-if="loading" role="status">
          <IconLoader2 class="motion-safe:animate-spin" :size="18" aria-hidden="true" />
          {{ t('Loading folders…') }}
        </p>
        <div v-else-if="loadError" role="alert" class="load-error">
          <span>{{ t(loadError) }}</span>
          <button type="button" class="action" :disabled="locked" @click="browse(targetPath)">{{ t('Retry') }}</button>
        </div>
        <p v-else-if="!entries.length" role="status">
          <IconCodexFolder class="size-7 opacity-60" />
          {{ filter.trim() ? t('No folders match this filter.') : t('No subfolders found here.') }}
        </p>
        <ul v-else ref="list" :inert="!canBrowse">
          <li v-for="(entry, index) in entries" :key="entry.path" @focusin="activeRow = index">
            <button
              type="button" class="browse" :tabindex="activeRow === index ? 0 : -1"
              :data-tooltip="entry.path" @click="browse(entry.path, $event.detail === 0)"
            >
              <svg class="folder" viewBox="0 0 24 20" aria-hidden="true">
                <path fill="#298fea" d="M1 4a3 3 0 0 1 3-3h5l3 2h8a3 3 0 0 1 3 3v5H1Z" />
                <rect x="1" y="5" width="22" height="14" rx="3" fill="#66c3ff" />
              </svg>
              <span class="truncate">{{ entry.name }}</span>
            </button>
            <button
              type="button" class="quick-open" :tabindex="activeRow === index ? 0 : -1"
              :aria-label="t('Open {name}', { name: entry.name })" @click="open(entry.path)"
            >
              <span>{{ t('Open') }}</span><IconCodexArrowTopRight />
            </button>
          </li>
        </ul>
      </div>

      <footer>
        <p v-if="actionError || nameError" role="alert">{{ t(actionError || nameError) }}</p>
        <div class="actions">
          <div v-if="naming" class="field name-field">
            <input
              ref="nameInput" v-model="nameDraft" type="text" :disabled="writing" autocomplete="off" spellcheck="false"
              autocapitalize="off" :aria-label="t('Folder name')" :placeholder="t('Folder name')"
              :aria-invalid="!!nameError" @input="actionError = ''"
            />
          </div>
          <button v-else ref="newFolder" type="button" class="action new-folder" :disabled="!canBrowse" @click="startNaming">
            <IconFolderPlus :size="17" stroke="1.6" aria-hidden="true" />{{ t('New folder') }}
          </button>
          <button class="action" type="button" :disabled="writing" @click="dismiss">{{ t('Cancel') }}</button>
          <button v-if="naming" class="action primary" type="button" :disabled="!nameDraft.trim() || !!nameError || writing" @click="create">
            {{ writing ? t('Creating…') : t('Create') }}
          </button>
          <button v-else class="action primary" type="button" :disabled="!canOpen" @click="open(targetPath)">
            {{ writing ? t('Opening…') : t('Open') }}
          </button>
        </div>
      </footer>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId } from 'vue'
import { IconFolderPlus, IconLoader2 } from '@tabler/icons-vue'
import { createLocalDirectory, listLocalDirectories, type LocalDirectoryListing } from '../../api/codexGateway'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { isAbsoluteLikePath, normalizePathForUi } from '../../pathUtils'
import { isImeComposingKeydown } from '../../utils/keyboard'
import { joinPath } from '../../utils/pathHelpers'
import { IconCodexArrowTopRight, IconCodexArrowUp, IconCodexFolder, IconCodexSearch, IconCodexXCircleFilled } from '../icons/codex'

const props = defineProps<{ initialPath: string; openFolder: (path: string) => Promise<void> }>()
const showHidden = defineModel<boolean>('showHidden', { required: true })
const emit = defineEmits<{ close: [] }>()
const { t } = useUiLanguage()
const titleId = useId()
const dialog = ref<HTMLDialogElement>()
const title = ref<HTMLHeadingElement>()
const pathInput = ref<HTMLInputElement>()
const search = ref<HTMLInputElement>()
const list = ref<HTMLUListElement>()
const newFolder = ref<HTMLButtonElement>()
const nameInput = ref<HTMLInputElement>()
const listing = shallowRef<LocalDirectoryListing>()
const pathDraft = ref(props.initialPath)
const requestedPath = ref('')
const filter = ref('')
const activeRow = ref(0)
const loading = ref(false)
const loadError = ref('')
const writing = ref(false)
const actionError = ref('')
const naming = ref(false)
const nameDraft = ref('')
let requestId = 0

function absolutePath(value: string): string {
  const path = normalizePathForUi(value)
  if (!isAbsoluteLikePath(path)) return ''
  if (path.startsWith('\\\\') && !/^\\\\[^\\/]+[\\/][^\\/]+/u.test(path)) return ''
  return path
}

const targetPath = computed(() => absolutePath(pathDraft.value))
const pathEdited = computed(() => targetPath.value !== requestedPath.value)
const locked = computed(() => writing.value || naming.value)
const canOpen = computed(() => !locked.value && !!targetPath.value && (!loading.value || pathEdited.value))
const canBrowse = computed(() => canOpen.value && !pathEdited.value && !loadError.value && listing.value?.path === targetPath.value)
const parentPath = computed(() => {
  const current = listing.value
  if (!current) return ''
  if (loadError.value && current.path !== requestedPath.value) return current.path
  return current.path === current.parentPath ? '' : current.parentPath
})
const entries = computed(() => {
  const all = listing.value?.entries ?? []
  const term = filter.value.trim().toLowerCase()
  return term ? all.filter(entry => entry.name.toLowerCase().includes(term)) : all
})
const nameError = computed(() => {
  const name = nameDraft.value.trim()
  if (!naming.value || !name) return ''
  if (name === '.' || name === '..' || /[\\/]/u.test(name)) return 'Enter a single folder name.'
  if (listing.value?.entries.some(entry => entry.name === name)) return 'A folder with this name already exists.'
  return ''
})

function dismiss(): void {
  if (writing.value) return
  if (naming.value) {
    naming.value = false
    actionError.value = ''
    void nextTick(() => newFolder.value?.focus())
    return
  }
  emit('close')
}

async function browse(path: string, focusList = false, hidden = showHidden.value): Promise<void> {
  const target = absolutePath(path)
  if (!target || locked.value || (loading.value && requestedPath.value === target)) return
  const id = ++requestId
  if (requestedPath.value !== target) filter.value = ''
  activeRow.value = 0
  pathDraft.value = requestedPath.value = target
  actionError.value = loadError.value = ''
  loading.value = true
  try {
    const data = await listLocalDirectories(target, { showHidden: hidden })
    if (id !== requestId) return
    if (!absolutePath(data.path)) throw new Error('Failed to load local directories')
    listing.value = data
    if (!pathEdited.value) pathDraft.value = data.path
    requestedPath.value = data.path
  } catch (error) {
    if (id !== requestId) return
    loadError.value = error instanceof Error ? error.message : 'Failed to load local directories'
  } finally {
    if (id === requestId) loading.value = false
  }
  if (focusList && !pathEdited.value) await nextTick(() => focusRow(0))
}

function toggleHidden(event: Event): void {
  const hidden = (event.target as HTMLInputElement).checked
  showHidden.value = hidden
  void browse(requestedPath.value, false, hidden)
}

async function open(path: string): Promise<void> {
  const target = absolutePath(path)
  if (!canOpen.value || !target) return
  const id = ++requestId
  if (loading.value) {
    requestedPath.value = listing.value?.path ?? ''
    loading.value = false
  }
  writing.value = true
  title.value?.focus()
  actionError.value = ''
  try {
    await props.openFolder(target)
    if (id === requestId) emit('close')
  } catch (error) {
    if (id !== requestId) return
    writing.value = false
    pathDraft.value = target
    actionError.value = error instanceof Error ? error.message : 'Failed to open the selected folder.'
    await nextTick(() => pathInput.value?.focus())
  }
}

function startNaming(): void {
  if (!canBrowse.value) return
  actionError.value = nameDraft.value = ''
  naming.value = true
  void nextTick(() => nameInput.value?.focus())
}

async function create(): Promise<void> {
  if (writing.value || !naming.value || nameError.value || !nameDraft.value.trim() || !listing.value) return
  const target = joinPath(listing.value.path, nameDraft.value)
  if (!target) return
  const id = ++requestId
  writing.value = true
  title.value?.focus()
  actionError.value = ''
  try {
    const path = await createLocalDirectory(target)
    if (id !== requestId) return
    if (!absolutePath(path)) throw new Error('Failed to create the folder.')
    naming.value = false
    writing.value = false
    void browse(path, true)
  } catch (error) {
    if (id !== requestId) return
    writing.value = false
    actionError.value = error instanceof Error ? error.message : 'Failed to create the folder.'
    await nextTick(() => nameInput.value?.focus())
  }
}

function focusRow(index: number): void {
  const button = list.value?.children[index]?.querySelector('button')
  if (button && canBrowse.value) button.focus()
  else title.value?.focus()
}

function onKeydown(event: KeyboardEvent): void {
  if (isImeComposingKeydown(event)) {
    if (event.key === 'Escape') event.preventDefault()
    return
  }
  if (event.repeat && (event.key === 'Escape' || event.key === 'Enter')) {
    event.preventDefault()
    return
  }
  if (event.key === 'Escape') {
    // A repeated native close request can become non-cancelable after a veto.
    event.preventDefault()
    dismiss()
    return
  }
  if (event.key === 'Enter' && (event.target === pathInput.value || event.target === nameInput.value)) {
    event.preventDefault()
    if (naming.value) void create()
    else if (pathEdited.value || loadError.value) void browse(targetPath.value)
    else void open(targetPath.value)
    return
  }
  if (!canBrowse.value) return
  const onList = list.value?.contains(event.target as Node)
  if (event.key === 'ArrowDown' && (event.target === search.value || event.target === pathInput.value)) {
    event.preventDefault()
    if (entries.value.length) focusRow(0)
  } else if (onList && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault()
    const next = activeRow.value + (event.key === 'ArrowUp' ? -1 : 1)
    if (next < 0) search.value?.focus()
    else if (next < entries.value.length) focusRow(next)
  } else if (onList && event.key === 'ArrowLeft' && parentPath.value) {
    event.preventDefault()
    void browse(parentPath.value, true)
  }
}

onMounted(() => {
  dialog.value?.showModal()
  void browse(props.initialPath)
})
onBeforeUnmount(() => {
  requestId++
  dialog.value?.close()
})
</script>

<style scoped>
@reference "tailwindcss";
.folder-picker {
  @apply m-auto overflow-hidden border-0 p-0 outline-none;
  width: min(620px, calc(100vw - 28px));
  height: min(502px, calc(100dvh - 36px));
  max-width: none;
  max-height: none;
  border-radius: var(--codex-radius-3xl);
  background: var(--codex-popover-surface);
  color: var(--codex-text);
  font-size: var(--codex-ui-font-size);
  box-shadow: 0 0 0 1px var(--codex-border), 0 20px 64px rgb(0 0 0 / 18%), 0 3px 10px rgb(0 0 0 / 7%);
  --blue: light-dark(#0769d1, #2984e6);
}
.folder-picker::backdrop { background: rgb(0 0 0 / 22%); }
.picker-body { @apply flex h-full flex-col overflow-y-auto overscroll-contain; }
header, footer { @apply shrink-0; background: color-mix(in srgb, var(--codex-text) 2.2%, transparent); }
header { @apply px-4 pb-3 pt-4; border-bottom: 1px solid var(--codex-border); }
.heading-row { @apply mb-3 flex flex-wrap items-center justify-between gap-x-2 px-1; }
h2 { @apply m-0 text-base font-semibold leading-6 outline-none; }
.hidden-toggle { @apply flex cursor-pointer items-center gap-1.5 text-[13px]; color: var(--codex-muted-text); }
.hidden-toggle input { @apply size-3.5 cursor-pointer; accent-color: var(--blue); }
.toolbar { @apply grid items-center gap-2; grid-template-columns: auto minmax(0,1fr) 33%; }
.field {
  @apply flex min-w-0 items-center gap-1.5 px-2.5;
  height: 34px;
  border-radius: var(--codex-radius-lg);
  background: var(--codex-control-bg);
  color: var(--codex-muted-text);
}
.field input { @apply h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none; color: var(--codex-text); }
.field input::placeholder { color: var(--codex-muted-text); }
.field:focus-within, button:focus-visible, .hidden-toggle input:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--blue) 70%, transparent);
  outline-offset: 1px;
}
button { @apply inline-flex cursor-pointer items-center justify-center; border-radius: var(--codex-radius-md); }
button:disabled { @apply cursor-default opacity-40; }
.icon-button { @apply size-[34px] shrink-0; }
.field .icon-button { @apply -mr-1 size-6; }
.field svg, .icon-button svg { @apply size-[18px] shrink-0; }
.path-field .icon-button { color: var(--blue); }
.contents { @apply flex min-h-16 flex-1 flex-col; }
.contents > :is(p, .load-error) {
  @apply m-auto flex max-h-full flex-col items-center gap-2 overflow-y-auto px-6 py-2 text-center text-[13px] break-words;
  color: var(--codex-muted-text);
  overflow-wrap: anywhere;
}
ul { @apply m-0 min-h-0 list-none overflow-y-auto overscroll-contain px-2 py-1.5; scrollbar-width: thin; }
ul[inert] { opacity: .5; }
li { @apply flex items-center; border-radius: var(--codex-radius-md); }
li button { @apply h-9; outline-offset: -2px; }
.browse { @apply min-w-0 flex-1 justify-start gap-2.5 px-3 text-left; }
.folder { @apply h-[18px] w-[21px] shrink-0; }
.quick-open { @apply shrink-0 gap-1 px-3 text-[13px]; color: var(--codex-muted-text); }
.quick-open svg { @apply size-4; }
footer { @apply px-4 py-3.5; border-top: 1px solid var(--codex-border); }
footer p { @apply mb-2 max-h-20 overflow-auto px-1 text-[13px]; color: var(--codex-change-removed); overflow-wrap: anywhere; }
.actions { @apply flex items-center gap-2; }
.action { @apply h-[34px] shrink-0 gap-1.5 px-4 text-[13px] font-medium; background: var(--codex-control-bg); }
.new-folder { @apply mr-auto px-3; }
.name-field { @apply flex-1; }
.action.primary { min-width: 82px; color: #fff; background: var(--blue); }
li:focus-within { background: var(--codex-control-bg); }
@media (hover: hover) and (pointer: fine) {
  li:hover { background: var(--codex-control-bg); }
  .quick-open { opacity: 0; }
  li:is(:hover, :focus-within) .quick-open { opacity: 1; }
  .quick-open:hover { color: var(--blue); }
  .icon-button:enabled:hover, .action:enabled:not(.primary):hover { background: var(--codex-control-hover); }
  .primary:enabled:hover { filter: brightness(1.08); }
}
@media (pointer: coarse) {
  li button { @apply h-11; }
  .field, .action, .toolbar > .icon-button { height: 40px; }
  .field input { font-size: 16px; }
  .field input::placeholder { font-size: 14px; }
}
@media (max-width: 540px) {
  header, footer { @apply p-3; }
  .toolbar { grid-template-columns: auto minmax(0,1fr); }
  .search-field { grid-column: 1 / -1; }
  .action { @apply px-3; }
  .action.primary { min-width: 68px; }
  .actions { @apply flex-wrap; }
  .name-field { flex-basis: 100%; }
  .name-field + .action { margin-left: auto; }
  .quick-open { @apply px-2; }
}
@media (max-height: 440px) {
  header, footer { @apply py-2; }
  .heading-row { @apply mb-1.5; }
  .folder-picker { height: calc(100dvh - 20px); }
}
@media (prefers-reduced-motion: no-preference) {
  .folder-picker[open] { animation: picker-enter 145ms ease-out; }
  .action, .quick-open, .icon-button { transition: background-color .12s, opacity .12s, color .12s; }
  @keyframes picker-enter { from { opacity: 0; transform: translateY(4px) scale(.99); } }
}
</style>
