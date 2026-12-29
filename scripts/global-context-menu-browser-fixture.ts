import { createApp, h, onBeforeUnmount, onMounted, ref } from 'vue'
import ContextActionMenu from '../src/components/common/ContextActionMenu.vue'
import { hasEnabledContextMenuActions } from '../src/components/common/contextActionMenu'
import {
  buildGlobalContextMenuItems,
  createGlobalContextMenuDetails,
  dispatchGlobalContextMenu,
  runGlobalEditableContextAction,
  type GlobalContextMenuDetails,
} from '../src/components/common/globalContextMenu'
import ThreadConversation from '../src/components/content/ThreadConversation.vue'

type MenuState = { details: GlobalContextMenuDetails; items: ReturnType<typeof buildGlobalContextMenuItems> } | null
type FixtureState = { handled: boolean; defaultPrevented: boolean; target: string; action: string; actionSucceeded: boolean }

declare global {
  interface Window {
    __contextMenuFixture: FixtureState
    __contextClipboardCommands: string[]
  }
}

const app = createApp({
  setup() {
    const menu = ref<MenuState>(null)
    const state = ref<FixtureState>({ handled: false, defaultPrevented: false, target: '', action: '', actionSucceeded: false })
    const onGlobalContextMenu = (event: MouseEvent) => {
      const handled = dispatchGlobalContextMenu(event, current => {
        const details = createGlobalContextMenuDetails(current)
        if (!details) {
          menu.value = null
          return
        }
        const items = buildGlobalContextMenuItems(details, {
          cutSupported: true,
          copySupported: true,
          pasteAllowed: true,
        }, key => key)
        menu.value = hasEnabledContextMenuActions(items) ? { details, items } : null
      })
      state.value = {
        handled,
        defaultPrevented: event.defaultPrevented,
        target: event.target instanceof Element ? event.target.id || event.target.className.toString() : '',
        action: '',
        actionSucceeded: false,
      }
    }
    const closeMenu = () => { menu.value = null }
    const selectMenuAction = async (action: string) => {
      const details = menu.value?.details
      const actionSucceeded = details?.editable
        ? await runGlobalEditableContextAction(details.editable, action)
        : false
      state.value = { ...state.value, action, actionSucceeded }
      menu.value = null
    }
    onMounted(() => window.addEventListener('contextmenu', onGlobalContextMenu, true))
    onBeforeUnmount(() => window.removeEventListener('contextmenu', onGlobalContextMenu, true))
    return () => h('main', { class: 'fixture', 'data-testid': 'fixture' }, [
      h('section', { id: 'blank', class: 'fixture-blank' }, 'Blank application surface'),
      h('p', { id: 'selectable' }, 'Select only this text'),
      h('textarea', { id: 'editable' }),
      h(ThreadConversation, {
        activeThreadId: 'thread-1',
        cwd: '/work',
        isLoading: false,
        pendingRequests: [],
        turnRunning: false,
        liveOverlay: null,
        messages: [{
          id: 'prompt-1', turnId: 'turn-1', turnIndex: 0, role: 'user', messageType: 'userMessage', text: 'Conversation prompt',
        }],
      }),
      menu.value ? h(ContextActionMenu, {
        anchor: menu.value.details.anchor,
        items: menu.value.items,
        onClose: closeMenu,
        onSelect: selectMenuAction,
      }) : null,
      h('output', { id: 'context-state', 'data-handled': state.value.handled, 'data-prevented': state.value.defaultPrevented }, JSON.stringify(state.value)),
    ])
  },
})

app.mount('#app')
