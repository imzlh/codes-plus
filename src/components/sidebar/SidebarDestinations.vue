<template>
  <div ref="anchor" class="sidebar-destinations">
    <button
      v-for="item in pinned"
      :key="item.id"
      type="button"
      class="sidebar-primary-link"
      :aria-current="isActive(item.id) ? 'page' : undefined"
      @click="select(item.id)"
    >
      <SidebarDestinationIcon :id="item.id" />
      {{ t(destinationLabels[item.id]) }}
    </button>
    <button
      ref="trigger"
      type="button"
      class="sidebar-primary-link"
      aria-haspopup="menu"
      :class="{ 'is-active': more.some(item => isActive(item.id)) }"
      :aria-expanded="showMenu"
      :aria-controls="showMenu ? menuId : undefined"
      @click="mode === 'pinned' ? close() : openMenu()"
      @pointerenter="onTriggerEnter"
      @pointerleave="onLeave"
      @keydown="onTriggerKeydown"
    >
      <SidebarNavIcon name="more" />
      {{ t('More') }}
    </button>
    <OverlayTransition kind="menu">
      <div
        v-if="showMenu"
        :id="menuId"
        ref="panel"
        class="sidebar-nav-menu"
        data-menu="more"
        :data-side="isMobile ? 'bottom' : 'right'"
        role="menu"
        :aria-label="t('More')"
        :style="floatingStyles"
        @pointerenter="cancelHover"
        @pointerleave="onLeave"
        @keydown="onMenuKeydown"
      >
        <button
          v-for="item in more"
          :key="item.id"
          type="button"
          role="menuitem"
          tabindex="-1"
          :aria-current="isActive(item.id) ? 'page' : undefined"
          @click="select(item.id)"
        >
          <SidebarDestinationIcon :id="item.id" />{{ t(destinationLabels[item.id]) }}
        </button>
        <div v-if="more.length" role="separator" class="sidebar-more-separator" />
        <button type="button" role="menuitem" tabindex="-1" aria-haspopup="dialog" @click="mode = 'customize'">
          <SidebarNavIcon name="organize" />{{ t('Customize sidebar') }}
        </button>
      </div>
    </OverlayTransition>
    <OverlayTransition kind="menu">
      <SidebarCustomization
        v-if="mode === 'customize' && anchor"
        v-model="destinations"
        :anchor="anchor"
        @close="close(true)"
      />
    </OverlayTransition>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { autoUpdate, offset, shift, size, useFloating } from '@floating-ui/vue'
import { useMobile } from '../../composables/useMobile'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import { isImeComposingKeydown } from '../../utils/keyboard'
import SidebarCustomization from './SidebarCustomization.vue'
import SidebarDestinationIcon from './SidebarDestinationIcon.vue'
import SidebarNavIcon from './SidebarNavIcon.vue'
import { destinationLabels, sidebarDestinations, type Destination } from './sidebarDestinations'

const props = defineProps<{ isPluginsActive?: boolean; isSkillsActive?: boolean; disabledHover: boolean }>()
const emit = defineEmits<{ open: []; 'navigate-plugins': []; 'navigate-skills': []; 'open-automations': [] }>()
const { t } = useUiLanguage()
const { isMobile } = useMobile()
const menuId = useId()
const anchor = ref<HTMLElement | null>(null)
const trigger = ref<HTMLButtonElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const mode = ref<'hover' | 'pinned' | 'customize' | null>(null)
const showMenu = computed(() => mode.value === 'hover' || mode.value === 'pinned')
const storageKey = 'codes.sidebar.destinations.v1'
const destinations = ref(loadDestinations())
const pinned = computed(() => destinations.value.filter(item => item.pinned))
const more = computed(() => destinations.value.filter(item => !item.pinned && item.id !== 'skills'))

function loadDestinations() {
  if (typeof window === 'undefined') return sidebarDestinations()
  try {
    return sidebarDestinations(JSON.parse(window.localStorage.getItem(storageKey) ?? 'null'))
  } catch {
    return sidebarDestinations()
  }
}

watch(destinations, items => {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(storageKey, JSON.stringify(items))
})

const { floatingStyles } = useFloating(trigger, panel, {
  strategy: 'fixed',
  placement: () => isMobile.value ? 'bottom-start' : 'right-start',
  whileElementsMounted: autoUpdate,
  middleware: [
    offset(() => isMobile.value ? 4 : { mainAxis: 5, crossAxis: -5 }),
    shift({ padding: 5, crossAxis: true }),
    size({
      apply({ rects, elements }) {
        elements.floating.style.width = isMobile.value ? rects.reference.width + 'px' : ''
      },
    }),
  ],
})

function isActive(id: Destination): boolean {
  return (id === 'plugins' && !!props.isPluginsActive) || (id === 'skills' && !!props.isSkillsActive)
}

function select(id: Destination): void {
  if (showMenu.value) close(true)
  if (id === 'plugins') emit('navigate-plugins')
  else if (id === 'skills') emit('navigate-skills')
  else emit('open-automations')
}

let hoverTimer: number | undefined

function cancelHover(): void {
  window.clearTimeout(hoverTimer)
}

onBeforeUnmount(cancelHover)

function onTriggerEnter(event: PointerEvent): void {
  cancelHover()
  if (event.pointerType !== 'mouse' || isMobile.value || mode.value || props.disabledHover) return
  hoverTimer = window.setTimeout(() => {
    if (!mode.value && !props.disabledHover) mode.value = 'hover'
  }, 200)
}

function onLeave(): void {
  cancelHover()
  if (mode.value === 'hover') hoverTimer = window.setTimeout(() => close(), 100)
}

function close(restoreFocus = false): void {
  cancelHover()
  mode.value = null
  if (restoreFocus) void nextTick(() => trigger.value?.focus({ preventScroll: true }))
}

function openMenu(last = false): void {
  cancelHover()
  emit('open')
  mode.value = 'pinned'
  void nextTick(() => {
    panel.value?.querySelector<HTMLButtonElement>(last ? 'button:last-child' : 'button')?.focus({ preventScroll: true })
  })
}

function onTriggerKeydown(event: KeyboardEvent): void {
  if (isImeComposingKeydown(event) || event.ctrlKey || event.altKey || event.metaKey) return
  if (!['ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  openMenu(event.key === 'ArrowUp')
}

function onMenuKeydown(event: KeyboardEvent): void {
  if (isImeComposingKeydown(event) || event.ctrlKey || event.altKey || event.metaKey) return
  if (event.key === 'Tab' || event.key === 'ArrowLeft') {
    if (event.key === 'ArrowLeft') event.preventDefault()
    event.stopPropagation()
    close(true)
    return
  }
  const buttons = Array.from(panel.value?.querySelectorAll('button') ?? [])
  const index = buttons.findIndex(button => button === document.activeElement)
  let next: number
  switch (event.key) {
    case 'Home': next = 0; break
    case 'End': next = buttons.length - 1; break
    case 'ArrowDown': next = (index + 1) % buttons.length; break
    case 'ArrowUp': next = (index - 1 + buttons.length) % buttons.length; break
    default: return
  }
  event.preventDefault()
  event.stopPropagation()
  buttons[next]?.focus()
}

watch(showMenu, (open, _, onCleanup) => {
  if (!open) return
  const dismiss = (event: Event) => {
    const target = event.target
    if (target instanceof Node && !trigger.value?.contains(target) && !panel.value?.contains(target)) close()
  }
  const listeners = new AbortController()
  const options = { capture: true, signal: listeners.signal }
  window.addEventListener('pointerdown', dismiss, options)
  window.addEventListener('focusin', dismiss, options)
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || isImeComposingKeydown(event)) return
    event.preventDefault()
    event.stopPropagation()
    close(mode.value === 'pinned')
  }, options)
  window.addEventListener('blur', () => close(), { signal: listeners.signal })
  onCleanup(() => listeners.abort())
})

watch(() => props.disabledHover, disabled => {
  if (disabled) close()
})
</script>

<style scoped>
@reference "tailwindcss";

.sidebar-destinations {
  @apply relative flex flex-col;
}

.sidebar-nav-menu {
  @apply z-[80] flex w-max flex-col overflow-y-auto rounded-2xl p-1.5 shadow-lg;
  min-width: min(172px, calc(100vw - 10px));
  max-height: calc(100dvh - 10px);
  color: var(--codex-text);
  background: light-dark(var(--codex-popover-surface), #292929);
  outline: 0.5px solid var(--codex-border-light);
}

.sidebar-nav-menu[data-side='right'] { --menu-offset: -4px 0; }

.sidebar-nav-menu button {
  @apply flex min-h-[30px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-2 py-[5px] text-left text-[13px] leading-5;
}

.sidebar-nav-menu button:is(:hover, :focus-visible, [aria-current]) {
  background-color: var(--codex-control-hover);
  outline: none;
}

.sidebar-nav-menu button svg {
  @apply size-4 shrink-0 opacity-75;
}

.sidebar-nav-menu button:is(:hover, :focus-visible) svg {
  @apply opacity-100;
}

.sidebar-more-separator {
  @apply -mx-1.5 my-1 h-px shrink-0;
  background-color: var(--codex-border);
}
</style>
