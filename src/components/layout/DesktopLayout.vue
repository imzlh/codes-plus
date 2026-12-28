<template>
  <div class="desktop-layout" :class="{ 'is-mobile': isMobile }" :style="layoutStyle">
    <Teleport v-if="isMobile" to="body">
      <Transition name="drawer" @before-leave="onDrawerLeave">
        <div v-if="isDrawerOpen" class="mobile-drawer-backdrop" @click.self="$emit('close-sidebar')">
          <aside
            ref="drawer"
            class="mobile-drawer"
            role="dialog"
            aria-modal="true"
            :aria-label="t('Chats')"
            tabindex="-1"
            @keydown.tab="onDrawerTab"
          >
            <slot name="sidebar" />
          </aside>
        </div>
      </Transition>
    </Teleport>

    <template v-if="!isMobile">
      <aside v-if="!isSidebarCollapsed" class="desktop-sidebar">
        <slot name="sidebar" />
      </aside>
      <button
        v-if="!isSidebarCollapsed"
        class="desktop-resize-handle"
        type="button"
        :aria-label="t('Resize sidebar')"
        :aria-description="t('Use arrow keys to resize the sidebar. Home and End set the limits; Enter resets the width.')"
        aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown Home End Enter"
        :aria-valuemin="MIN_SIDEBAR_WIDTH"
        :aria-valuemax="MAX_SIDEBAR_WIDTH"
        :aria-valuenow="sidebarWidth"
        @mousedown="onResizeHandleMouseDown"
        @keydown="onResizeHandleKeyDown"
      />
    </template>

    <section class="desktop-main" :inert="isDrawerOpen">
      <slot name="content" />
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useMobile } from '../../composables/useMobile'
import { t } from '../../composables/useUiLanguage'
import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  clampSidebarWidth,
  resizeSidebarWidthForKey,
} from './sidebarResizeController'

const props = withDefaults(
  defineProps<{
    isSidebarCollapsed?: boolean
  }>(),
  {
    isSidebarCollapsed: false,
  },
)

defineEmits<{
  'close-sidebar': []
}>()

const { isMobile } = useMobile()
const isDrawerOpen = computed(() => isMobile.value && !props.isSidebarCollapsed)
const drawer = ref<HTMLElement | null>(null)
let drawerTrigger: HTMLElement | null = null

watch(isDrawerOpen, (open) => {
  if (open) {
    const active = document.activeElement
    drawerTrigger = active instanceof HTMLElement && active !== document.body
      ? active
      : document.querySelector('.sidebar-thread-controls-header-host button')
    void nextTick(() => {
      const panel = drawer.value
      if (!panel || panel.contains(document.activeElement)) return
      const firstButton = panel.querySelector<HTMLButtonElement>('button:not(:disabled)')
      const target = firstButton ?? panel
      target.focus({ preventScroll: true })
    })
    return
  }
  const trigger = drawerTrigger
  drawerTrigger = null
  void nextTick(() => {
    if (trigger?.isConnected && !isDrawerOpen.value) trigger.focus({ preventScroll: true })
  })
})

function onDrawerLeave(element: Element): void {
  element.setAttribute('inert', '')
}

function onDrawerTab(event: KeyboardEvent): void {
  const panel = drawer.value
  if (!panel || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return
  const controls = Array.from(panel.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]'))
    .filter(control => control.tabIndex >= 0 && !control.matches(':disabled, [inert] *') && control.getClientRects().length)
  const first = controls[0] ?? panel
  const last = controls.at(-1) ?? panel
  if (event.target !== panel && event.target !== (event.shiftKey ? first : last)) return
  event.preventDefault()
  const target = event.shiftKey ? last : first
  target.focus()
}

const SIDEBAR_WIDTH_KEY = 'codex-web-local.sidebar-width.v1'

function loadSidebarWidth(): number {
  if (typeof window === 'undefined') return DEFAULT_SIDEBAR_WIDTH
  const raw = window.localStorage.getItem(SIDEBAR_WIDTH_KEY)
  if (raw == null) return DEFAULT_SIDEBAR_WIDTH
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return DEFAULT_SIDEBAR_WIDTH
  return clampSidebarWidth(parsed)
}

const sidebarWidth = ref(loadSidebarWidth())

const layoutStyle = computed(() => {
  if (isMobile.value || props.isSidebarCollapsed) {
    return {
      '--sidebar-width': '0px',
      '--layout-columns': 'minmax(0, 1fr)',
    }
  }
  return {
    '--sidebar-width': `${sidebarWidth.value}px`,
    '--layout-columns': 'var(--sidebar-width) 1px minmax(0, 1fr)',
  }
})

function saveSidebarWidth(value: number): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(value))
}

function onResizeHandleMouseDown(event: MouseEvent): void {
  event.preventDefault()
  const startX = event.clientX
  const startWidth = sidebarWidth.value

  const onMouseMove = (moveEvent: MouseEvent) => {
    const delta = moveEvent.clientX - startX
    sidebarWidth.value = clampSidebarWidth(startWidth + delta)
  }

  const onMouseUp = () => {
    saveSidebarWidth(sidebarWidth.value)
    window.removeEventListener('mousemove', onMouseMove)
    window.removeEventListener('mouseup', onMouseUp)
  }

  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', onMouseUp)
}

function onResizeHandleKeyDown(event: KeyboardEvent): void {
  const nextWidth = resizeSidebarWidthForKey(sidebarWidth.value, event)
  if (nextWidth == null) return
  event.preventDefault()
  event.stopPropagation()
  sidebarWidth.value = nextWidth
  saveSidebarWidth(nextWidth)
}
</script>

<style scoped>
@reference "tailwindcss";

.desktop-layout {
  @apply grid overflow-hidden transition-colors;
  background-color: var(--codex-surface-under);
  color: var(--codex-text);
  height: 100vh;
  height: 100dvh;
  grid-template-columns: var(--layout-columns);
}

.desktop-sidebar {
  @apply min-h-0 overflow-hidden transition-colors;
  background-color: var(--codex-sidebar-glass-bg);
  -webkit-backdrop-filter: var(--codex-sidebar-glass-filter);
  backdrop-filter: var(--codex-sidebar-glass-filter);
}

.desktop-resize-handle {
  @apply relative z-10 w-px cursor-col-resize bg-transparent transition-colors;
}

.desktop-resize-handle:hover,
.desktop-resize-handle:focus-visible {
  background-color: var(--codex-border-heavy);
  outline: none;
}

.desktop-resize-handle::before {
  content: '';
  @apply absolute -left-2 -right-2 top-0 bottom-0;
}

.desktop-main {
  @apply relative z-[1] min-h-0 overflow-hidden transition-colors;
  background-color: var(--codex-bg);
}

.desktop-sidebar ~ .desktop-main {
  margin-top: 5px;
  border-radius: 14px 0 0 14px;
  box-shadow: 0 0 0 1px var(--codex-border-light);
}

.mobile-drawer-backdrop {
  @apply fixed inset-0 z-40 bg-black/40;
}

.mobile-drawer {
  @apply absolute top-0 left-0 bottom-0 w-[85vw] max-w-80 overflow-hidden shadow-2xl transition-colors;
  background-color: var(--codex-sidebar-glass-bg);
  -webkit-backdrop-filter: var(--codex-sidebar-glass-filter);
  backdrop-filter: var(--codex-sidebar-glass-filter);
}

@media (prefers-reduced-motion: no-preference) {
  .drawer-enter-active,
  .drawer-leave-active {
    @apply transition-opacity duration-200;
  }

  .drawer-enter-active .mobile-drawer,
  .drawer-leave-active .mobile-drawer {
    transition: transform 200ms ease;
  }

  .drawer-enter-from {
    @apply opacity-0;
  }

  .drawer-enter-from .mobile-drawer {
    transform: translateX(-100%);
  }

  .drawer-leave-to {
    @apply opacity-0;
  }

  .drawer-leave-to .mobile-drawer {
    transform: translateX(-100%);
  }
}
</style>
