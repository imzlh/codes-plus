<template>
  <OverlayTransition kind="menu">
    <div
      v-if="isOpen"
      :id="menuId"
      ref="menuRef"
      class="search-dropdown-menu-wrap"
      :class="{ 'is-submenu': slashAnchor }"
      :style="floatingStyles"
      role="dialog"
      :aria-label="t('Skills and prompts')"
      @keydown.stop="onMenuKeydown"
    >
      <div class="search-dropdown-search-wrap">
        <div class="search-dropdown-search-row">
          <input
            ref="searchRef"
            v-model="searchQuery"
            class="search-dropdown-search"
            type="text"
            :placeholder="searchPlaceholder"
            :aria-label="searchPlaceholder"
            @keydown="onSearchKeydown"
          />
          <button
            v-if="createLabel"
            class="search-dropdown-create-icon"
            type="button"
            :aria-label="createLabel"
            :data-tooltip="createLabel"
            @click="emit('create')"
          >
            +
          </button>
        </div>
      </div>
      <ul v-if="filtered.length > 0" class="search-dropdown-list" role="listbox">
        <li v-for="(opt, idx) in filtered" :key="opt.value">
          <div
            class="search-dropdown-option"
            :class="{
              'is-selected': selected.has(opt.value),
              'is-highlighted': idx === highlightIdx,
            }"
            @pointerenter="highlightIdx = idx"
          >
            <button
              class="search-dropdown-option-main"
              type="button"
              @click="onSelect(opt)"
            >
              <span class="search-dropdown-option-check">{{ selected.has(opt.value) ? '✓' : '' }}</span>
              <span
                v-if="opt.badge"
                class="search-dropdown-option-badge"
                :class="opt.badgeTone ? `is-${opt.badgeTone}` : ''"
                :data-tooltip="opt.badgeLabel || opt.badge"
                aria-hidden="true"
              >
                {{ opt.badge }}
              </span>
              <span class="search-dropdown-option-copy">
                <span class="search-dropdown-option-label-row">
                  <span class="search-dropdown-option-label">{{ opt.label }}</span>
                  <span v-if="opt.badgeLabel" class="search-dropdown-option-type">{{ opt.badgeLabel }}</span>
                </span>
                <span v-if="opt.description" class="search-dropdown-option-desc">{{ opt.description }}</span>
              </span>
            </button>
            <button
              v-if="allowRemove && opt.removable"
              class="search-dropdown-option-remove"
              type="button"
              :aria-label="`${removeLabel} ${opt.label}`"
              :data-tooltip="`${removeLabel} ${opt.label}`"
              @click.stop="emit('remove', opt.value)"
            >
              ×
            </button>
          </div>
        </li>
      </ul>
      <div v-else class="search-dropdown-empty">{{ t('No results') }}</div>
    </div>
  </OverlayTransition>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import type { Placement } from '@floating-ui/vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import { useComposerPopover } from './useComposerPopover'
import { isImeComposingKeydown } from '../../utils/keyboard'

export type SearchDropdownOption = {
  value: string
  label: string
  description?: string
  badge?: string
  badgeLabel?: string
  badgeTone?: 'repo' | 'system' | 'plugin' | 'user' | 'prompt'
  removable?: boolean
}

const props = defineProps<{
  options: SearchDropdownOption[]
  selectedValues: string[]
  anchor: HTMLElement | null
  searchPlaceholder?: string
  disabled?: boolean
  createLabel?: string
  allowRemove?: boolean
  removeLabel?: string
}>()

const emit = defineEmits<{
  toggle: [value: string, checked: boolean]
  create: []
  close: []
  parentDismiss: []
  parentReturn: []
  remove: [value: string]
}>()

const menuRef = ref<HTMLElement | null>(null)
const menuId = useId()
const slashAnchor = ref<HTMLButtonElement | null>(null)
const searchRef = ref<HTMLInputElement | null>(null)
const isOpen = ref(false)
const searchQuery = ref('')
const highlightIdx = ref(0)
const anchor = computed(() => slashAnchor.value ?? props.anchor)
const placement = computed<Placement>(() => slashAnchor.value ? 'right-start' : 'top-start')
const { floatingStyles } = useComposerPopover(anchor, menuRef, placement)
const { t } = useUiLanguage()

const selected = computed(() => new Set(props.selectedValues))

const filtered = computed(() => {
  const q = searchQuery.value.toLowerCase().trim()
  if (!q) return props.options
  return props.options.filter(
    (o) =>
      o.label.toLowerCase().includes(q) ||
      (o.description?.toLowerCase().includes(q) ?? false),
  )
})

function open(trigger?: HTMLButtonElement): void {
  if (props.disabled) return
  slashAnchor.value = trigger ?? null
  isOpen.value = true
  searchQuery.value = ''
  highlightIdx.value = 0
  void nextTick(() => searchRef.value?.focus())
}

function close(): void {
  isOpen.value = false
  slashAnchor.value = null
}

defineExpose({ open, close, menuId })

function onSelect(opt: SearchDropdownOption): void {
  emit('toggle', opt.value, !selected.value.has(opt.value))
  close()
  emit('close')
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || isImeComposingKeydown(event)) return
  const trigger = slashAnchor.value
  const goBack = trigger && event.key === 'ArrowLeft' && event.target !== searchRef.value
  if (event.key !== 'Escape' && !goBack) return
  event.preventDefault()
  if (trigger && event.key === 'Escape' && searchQuery.value) {
    searchQuery.value = ''
    searchRef.value?.focus({ preventScroll: true })
    return
  }
  close()
  if (trigger) {
    emit('parentReturn')
    trigger.focus({ preventScroll: true })
  } else emit('close')
}

function moveHighlight(delta: number): void {
  if (filtered.value.length === 0) return
  highlightIdx.value = (highlightIdx.value + delta + filtered.value.length) % filtered.value.length
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (isImeComposingKeydown(event)) {
    event.stopPropagation()
    return
  }

  if (event.key === 'Enter') {
    event.preventDefault()
    selectHighlighted()
    return
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    moveHighlight(1)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    moveHighlight(-1)
  }
}

function selectHighlighted(): void {
  const opt = filtered.value[highlightIdx.value]
  if (opt) onSelect(opt)
}

function dismissOutside(event: Event): void {
  if (!isOpen.value) return
  const target = event.target
  if (!(target instanceof Node) || menuRef.value?.contains(target)) return
  const parent = slashAnchor.value?.closest('.thread-composer-slash-menu')
  close()
  if (parent?.contains(target)) emit('parentReturn')
  else if (parent) emit('parentDismiss')
}

watch(searchQuery, () => { highlightIdx.value = 0 })
watch(() => props.disabled, disabled => { if (disabled) close() })
watch(highlightIdx, () => {
  void nextTick(() => menuRef.value?.querySelector('.is-highlighted')?.scrollIntoView({ block: 'nearest' }))
})

watch(isOpen, (active, _, onCleanup) => {
  if (!active) return
  document.addEventListener('pointerdown', dismissOutside, true)
  document.addEventListener('focusin', dismissOutside, true)
  onCleanup(() => {
    document.removeEventListener('pointerdown', dismissOutside, true)
    document.removeEventListener('focusin', dismissOutside, true)
  })
})
</script>

<style scoped>
@reference "tailwindcss";

.search-dropdown-menu-wrap {
  --menu-offset: 0 3px;
  @apply z-[120] flex flex-col overflow-hidden rounded-2xl border;
  border-color: var(--codex-border);
  background-color: var(--codex-popover-surface);
  color: var(--codex-text);
  box-shadow: var(--codex-shadow);
}

.search-dropdown-menu-wrap.is-submenu { width: 304px; }

.search-dropdown-search-wrap {
  @apply p-2 border-b;
  border-color: var(--codex-border);
}

.search-dropdown-search-row {
  @apply flex items-center gap-2;
}

.search-dropdown-create-icon {
  @apply inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border text-lg leading-none transition;
  border-color: var(--codex-border);
  background-color: var(--codex-surface);
  color: var(--codex-text);
}

.search-dropdown-create-icon:hover {
  background-color: var(--codex-control-hover);
}

.search-dropdown-search {
  @apply min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-sm outline-none transition;
  border-color: var(--codex-border);
  background-color: var(--codex-control-bg);
  color: var(--codex-text);
}

.search-dropdown-list {
  @apply m-0 max-h-64 list-none overflow-y-auto p-1;
}

.search-dropdown-option {
  @apply relative flex min-w-0 items-start gap-1 rounded-lg transition;
  color: var(--codex-text);
}

.search-dropdown-option.is-highlighted {
  background-color: var(--codex-control-hover);
}

.search-dropdown-option.is-selected {
  color: var(--codex-text);
}

.search-dropdown-option-main {
  @apply flex min-w-0 flex-1 items-start gap-2 rounded-lg border-0 bg-transparent px-2.5 py-1.5 pr-8 text-left;
}

.search-dropdown-option-main:hover {
  background-color: var(--codex-control-hover);
}

.search-dropdown-option-check {
  @apply mt-0.5 w-4 shrink-0 text-center text-[10px] leading-4;
  color: var(--codex-primary);
}

.search-dropdown-option-badge {
  @apply mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[9px] font-semibold leading-none;
  border-color: var(--codex-source-badge-border);
  background-color: var(--codex-source-badge-bg);
  color: var(--codex-source-badge-fg);
}

.search-dropdown-option-badge.is-repo {
  border-color: var(--codex-source-badge-repo-border);
  background-color: var(--codex-source-badge-repo-bg);
  color: var(--codex-source-badge-repo-fg);
}

.search-dropdown-option-badge.is-system {
  border-color: var(--codex-source-badge-system-border);
  background-color: var(--codex-source-badge-system-bg);
  color: var(--codex-source-badge-system-fg);
}

.search-dropdown-option-badge.is-plugin {
  border-color: var(--codex-source-badge-plugin-border);
  background-color: var(--codex-source-badge-plugin-bg);
  color: var(--codex-source-badge-plugin-fg);
}

.search-dropdown-option-badge.is-user {
  border-color: var(--codex-selected-border);
  background-color: var(--codex-primary-subtle-bg);
  color: var(--codex-primary-subtle-fg);
}

.search-dropdown-option-badge.is-prompt {
  border-color: var(--codex-source-badge-prompt-border);
  background-color: var(--codex-source-badge-prompt-bg);
  color: var(--codex-source-badge-prompt-fg);
}

.search-dropdown-option-copy {
  @apply flex min-w-0 flex-1 flex-col overflow-hidden pr-1;
}

.search-dropdown-option-label-row {
  @apply flex min-w-0 items-center gap-2;
}

.search-dropdown-option-label {
  @apply block min-w-0 truncate text-sm font-medium;
  color: var(--codex-text);
}

.search-dropdown-option-type {
  @apply shrink-0 text-[10px] font-medium uppercase tracking-wide;
  color: var(--codex-muted-text);
}

.search-dropdown-option-desc {
  @apply mt-0.5 block min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-xs;
  color: var(--codex-muted-text);
}

.search-dropdown-option-remove {
  @apply absolute right-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-md border-0 bg-transparent text-lg font-medium leading-none transition;
  color: var(--codex-muted-text);
}

.search-dropdown-option-remove:hover {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.search-dropdown-empty {
  @apply p-3 text-center text-sm;
  color: var(--codex-muted-text);
}

</style>
