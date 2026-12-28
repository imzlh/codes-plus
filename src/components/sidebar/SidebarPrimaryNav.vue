<template>
  <nav ref="navRef" class="sidebar-primary-nav" @keydown="onKeydown" @focusout="onFocusOut">
    <div class="sidebar-brand-row">
      <button
        ref="brandRef"
        class="sidebar-brand"
        type="button"
        aria-label="Codex"
        :aria-expanded="menu === 'brand'"
        @click="toggleMenu('brand')"
      >
        <SidebarNavIcon name="wordmark" class="sidebar-brand-title" />
        <SidebarNavIcon name="chevron" class="sidebar-brand-chevron" />
      </button>
      <button
        type="button"
        class="sidebar-nav-action sidebar-activity-toggle"
        :aria-label="hasAttention && !isActivityView ? t('View activity, needs attention') : activityLabel"
        :aria-keyshortcuts="activityKeys"
        :data-tooltip="activityLabel"
        :data-tooltip-shortcut="activityShortcut"
        data-tooltip-side="bottom"
        :aria-pressed="isActivityView"
        @click="menu = null; $emit('toggle-activity-view')"
      >
        <SidebarNavIcon :name="hasAttention ? 'unread' : 'notifications'" />
      </button>
      <button
        type="button"
        class="sidebar-nav-action"
        :data-tooltip="t('Search')"
        :data-tooltip-shortcut="searchShortcut"
        data-tooltip-side="bottom"
        :aria-label="t('Search')"
        :aria-pressed="isSearchVisible"
        @click="menu = null; $emit('toggle-search')"
      >
        <SidebarNavIcon name="search" />
      </button>
    </div>
    <button
      class="sidebar-primary-link"
      type="button"
      :aria-current="isHomeActive ? 'page' : undefined"
      @click="menu = null; $emit('start-new-thread-toolbar')"
    >
      <SidebarNavIcon name="compose" />
      {{ t('New chat') }}
    </button>
    <SidebarDestinations
      :is-plugins-active="isPluginsActive"
      :is-skills-active="isSkillsActive"
      :disabled-hover="menu !== null"
      @open="menu = null"
      @navigate-plugins="menu = null; $emit('navigate-plugins')"
      @navigate-skills="menu = null; $emit('navigate-skills')"
      @open-automations="menu = null; $emit('open-automations')"
    />
    <OverlayTransition kind="menu" inline>
      <div v-if="menu" ref="panelRef" class="sidebar-nav-menu" :data-menu="menu" @click="menu = null">
        <template v-if="menu === 'brand'">
          <button type="button" @click="$emit('start-new-thread-toolbar')">
            <SidebarNavIcon name="compose" />{{ t('New chat') }}
          </button>
          <button type="button" @click="focusBrand(); $emit('add-project')">
            <IconCodexFolder />{{ t('Add project') }}
          </button>
          <button type="button" :aria-current="isSkillsActive ? 'page' : undefined" @click="$emit('navigate-skills')">
            <IconCodexSkills />{{ t('Skills') }}
          </button>
          <button type="button" @click="$emit('open-archived')">
            <IconCodexArchive />{{ t('Archived') }}
          </button>
          <button type="button" @click="$emit('collapse-sidebar')">
            <IconLayoutSidebar />{{ t('Collapse sidebar') }}
          </button>
        </template>
      </div>
    </OverlayTransition>
  </nav>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { IconLayoutSidebar } from '@tabler/icons-vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import type { UiProjectGroup } from '../../types/codex'
import { detectShortcutPlatform, formatCodexShortcut } from '../../utils/shortcuts'
import { IconCodexArchive, IconCodexFolder, IconCodexSkills } from '../icons/codex'
import SidebarDestinations from './SidebarDestinations.vue'
import SidebarNavIcon from './SidebarNavIcon.vue'
import { needsAttention } from './sidebarActivity'

const props = defineProps<{
  groups: UiProjectGroup[]
  isHomeActive?: boolean
  isPluginsActive?: boolean
  isSkillsActive?: boolean
  isSearchVisible: boolean
  isActivityView: boolean
}>()

defineEmits<{
  'collapse-sidebar': []
  'start-new-thread-toolbar': []
  'navigate-plugins': []
  'navigate-skills': []
  'open-automations': []
  'open-archived': []
  'add-project': []
  'toggle-search': []
  'toggle-activity-view': []
}>()

const { t } = useUiLanguage()
const navRef = ref<HTMLElement | null>(null)
const brandRef = ref<HTMLButtonElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)
type Menu = 'brand'
const menu = ref<Menu | null>(null)
const hasAttention = computed(() => props.groups.some(group => group.threads.some(thread => !thread.parentThreadId && needsAttention(thread))))
const activityLabel = computed(() => props.isActivityView ? t('Turn off activity view') : t('View activity'))
const activityKeys = detectShortcutPlatform() === 'mac' ? 'Meta+Alt+U' : 'Control+Alt+U'
const activityShortcut = formatCodexShortcut('toggleActivityView').replaceAll(' ', '')
const searchShortcut = formatCodexShortcut('focusSearch').replaceAll(' ', '')

watch(menu, (active, _, onCleanup) => {
  if (!active) return
  const dismiss = (event: PointerEvent) => {
    if (event.target instanceof Node && !navRef.value?.contains(event.target)) menu.value = null
  }
  document.addEventListener('pointerdown', dismiss, true)
  onCleanup(() => document.removeEventListener('pointerdown', dismiss, true))
})
watch([() => props.isSearchVisible, () => props.isActivityView], () => { menu.value = null })

function onFocusOut(event: FocusEvent): void {
  if (event.relatedTarget instanceof Node && !navRef.value?.contains(event.relatedTarget)) menu.value = null
}

function toggleMenu(next: Menu): void {
  menu.value = menu.value === next ? null : next
  if (menu.value) void nextTick(() => panelRef.value?.querySelector('button')?.focus())
}

// The menu item disappears before the folder dialog can restore focus to it.
function focusBrand(): void {
  brandRef.value?.focus({ preventScroll: true })
}

function onKeydown(event: KeyboardEvent): void {
  if (!menu.value || event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    focusBrand()
    menu.value = null
    return
  }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
  const buttons = Array.from(panelRef.value?.querySelectorAll('button') ?? [])
  if (!buttons.length) return
  event.preventDefault()
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const delta = event.key === 'ArrowDown' ? 1 : -1
  buttons[(index + delta + buttons.length) % buttons.length]?.focus()
}
</script>

<style scoped>
@reference "tailwindcss";

.sidebar-primary-nav {
  @apply relative flex flex-col;
}

.sidebar-primary-nav :deep(button) {
  @apply flex min-w-0 cursor-pointer items-center rounded-[10px] border-0 bg-transparent text-left transition-colors;
  color: var(--codex-muted-text);
}

.sidebar-primary-nav :deep(button:is(:hover, :focus-visible, .is-active, [aria-current], [aria-pressed='true'], [aria-expanded='true'])) {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.sidebar-brand-row {
  @apply mb-2 flex h-[42px] items-center gap-1.5 pb-0.5;
}

.sidebar-brand {
  @apply mr-auto h-8 gap-2 px-2;
}

.sidebar-brand-title {
  @apply h-3.5 w-[56.35px];
}

.sidebar-brand-chevron {
  @apply size-3.5;
  color: var(--codex-activity-text);
}

.sidebar-brand-row .sidebar-nav-action {
  @apply size-7 justify-center rounded-full text-base;
  color: var(--codex-activity-text);
}

.sidebar-primary-nav :deep(.sidebar-primary-link) {
  @apply h-8 w-full gap-2 px-2 text-sm leading-5;
}

.sidebar-primary-nav :deep(.sidebar-primary-link svg),
.sidebar-nav-menu button > svg {
  @apply size-4 shrink-0;
}

.sidebar-nav-menu {
  @apply absolute left-0 top-[50px] z-30 flex w-52 flex-col overflow-y-auto rounded-xl p-1 text-sm;
  max-height: min(360px, 100dvh - 64px);
  max-width: 100%;
  color: var(--codex-text);
  background-color: var(--codex-popover-surface);
  box-shadow: 0 0 0 1px var(--codex-border), 0 8px 24px #0002;
}

.sidebar-nav-menu button {
  @apply min-h-8 shrink-0 gap-2 rounded-lg px-2 py-1;
  color: var(--codex-text);
}

.sidebar-brand-row .sidebar-activity-toggle[aria-pressed='true'] {
  color: light-dark(#006ddd, #249cff);
  background-color: light-dark(#e3f0ff, #10304b);
}

.sidebar-activity-toggle:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
}
</style>
