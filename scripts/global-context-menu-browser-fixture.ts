import { createApp, h, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import '../src/style.css'
import ContextActionMenu from '../src/components/common/ContextActionMenu.vue'
import { hasEnabledContextMenuActions, type ContextMenuItem } from '../src/components/common/contextActionMenu'
import {
  buildGlobalContextMenuItems,
  createGlobalContextMenuDetails,
  dispatchGlobalContextMenu,
  isGlobalContextMenuKey,
  globalEditableHistoryCapabilities,
  runGlobalEditableContextAction,
  type GlobalContextMenuDetails,
} from '../src/components/common/globalContextMenu'
import ThreadConversation from '../src/components/content/ThreadConversation.vue'
import ThreadDiffViewer from '../src/components/content/ThreadDiffViewer.vue'
import type { TurnFileChangeSummary } from '../src/components/content/threadFileChanges'
import { copyText } from '../src/components/content/threadConversationContext'
import { setUiLanguage, t, type UiLanguagePreference } from '../src/composables/useUiLanguage'
import type { ThreadGoalDisplay } from '../src/api/threadGoal'
import type { UiLiveOverlay, UiMessage, UiServerRequest } from '../src/types/codex'

type MenuState = { details: GlobalContextMenuDetails; items: ReturnType<typeof buildGlobalContextMenuItems> } | null
type FixtureState = { handled: boolean; defaultPrevented: boolean; target: string; action: string; actionSucceeded: boolean }
const controls = reactive({
  readOnly: false,
  activeThreadId: 'context-fixture-thread',
  cwd: '/work',
  messages: [] as UiMessage[],
  pendingRequests: [] as UiServerRequest[],
  liveOverlay: null as UiLiveOverlay | null,
  turnRunning: false,
  textAnimationsEnabled: false,
  editingMessageId: '',
  editingMessageTurnId: '',
  retryHistoryEdit: false,
  historyDraft: '',
  implementDisabled: false,
  goalDisplay: null as ThreadGoalDisplay | null,
  diffOpen: false,
  events: [] as Array<{ action: string; payload: unknown }>,
  submenuActions: [] as string[],
  section: 'work',
  moveAvailability: 'available' as 'available' | 'disabled' | 'removed' | 'empty' | 'disabled-leaves',
  liveRootAvailability: 'available' as 'available' | 'disabled' | 'removed',
  liveChildAvailability: 'available' as 'available' | 'disabled' | 'removed',
  liveOnly: false,
})

function submenuFixtureItems(): ContextMenuItem[] {
  if (controls.liveOnly) return [{
    id: 'fixture-live-root', label: 'Only live root action', disabled: controls.liveRootAvailability === 'disabled',
  }]
  return [
    ...controls.moveAvailability === 'removed' ? [] : [{
      id: 'fixture-move', label: t('Move to section'), disabled: controls.moveAvailability === 'disabled',
      children: controls.moveAvailability === 'empty' ? [] : [
        { id: 'fixture-section-disabled', label: 'Unavailable section', disabled: true, checked: false },
        { id: 'fixture-section-none', label: t('No section'), checked: controls.section === 'none', disabled: controls.section === 'none' },
        { id: 'fixture-section-work', label: 'Work', checked: controls.section === 'work', disabled: controls.section === 'work' },
        { id: 'fixture-section-later', label: 'Later', checked: controls.section === 'later', disabled: controls.section === 'later' },
        ...controls.liveChildAvailability === 'removed' ? [] : [{
          id: 'fixture-live-child', label: 'Live child action', disabled: controls.liveChildAvailability === 'disabled',
        }],
      ].map(item => ({ ...item, disabled: controls.moveAvailability === 'disabled-leaves' || item.disabled })),
    }],
    {
      id: 'fixture-copy', label: t('Copy'), children: [
        { id: 'fixture-copy-link', label: t('Copy link') },
        { id: 'fixture-copy-path', label: t('Copy working directory') },
      ],
    },
    { id: 'fixture-direct', label: t('Fork from here'), dividerBefore: true },
    ...controls.liveRootAvailability === 'removed' ? [] : [{
      id: 'fixture-live-root', label: 'Live root action', dividerBefore: true,
      disabled: controls.liveRootAvailability === 'disabled',
    }],
  ]
}
const messages: UiMessage[] = [
  { id: 'prompt-1', turnId: 'turn-1', turnIndex: 0, role: 'user', messageType: 'userMessage', text: 'Conversation prompt' },
  {
    id: 'command-1', turnId: 'turn-1', turnIndex: 0, role: 'system', messageType: 'commandExecution', text: 'bun test ui',
    commandExecution: { command: 'bun test ui', cwd: '/work', status: 'completed', aggregatedOutput: 'First tool output\n2 tests passed\n', exitCode: 0, durationMs: 250 },
  },
  {
    id: 'tool-1', turnId: 'turn-1', turnIndex: 0, role: 'system', messageType: 'mcpToolCall', text: 'Read design tokens',
    toolCall: { kind: 'mcp', name: 'design.read_tokens', status: 'completed', detail: '{"file":"src/theme.css"}', output: '{"spacing":8,"radius":10}' },
  },
  {
    id: 'reply-1', turnId: 'turn-1', turnIndex: 0, role: 'assistant', messageType: 'agentMessage', phase: 'final_answer',
    text: 'First response with [external reference](https://example.test/reference) and [theme.css](/work/src/theme.css).\n\n```ts\nconst spacing = 8\nconsole.log(spacing)\n```',
  },
  { id: 'prompt-2', turnId: 'turn-2', turnIndex: 1, role: 'user', messageType: 'userMessage', text: 'Follow-up prompt' },
  { id: 'reply-2', turnId: 'turn-2', turnIndex: 1, role: 'assistant', messageType: 'agentMessage', phase: 'final_answer', text: 'Second response keeps the earlier actions attached to the correct turn.' },
]
controls.messages = messages
const diffSummary: TurnFileChangeSummary = {
  source: 'metadata',
  turnId: 'diff-fixture-turn',
  sourceMessageIds: ['diff-fixture-item'],
  changes: [
    { path: '/work/src/theme.css', operation: 'update', diff: '@@ -1 +1 @@\n-const theme = "old"\n+const theme = "new"', addedLineCount: 1, removedLineCount: 1 },
    { path: '/work/src/deleted.ts', operation: 'delete', diff: '@@ -1 +0,0 @@\n-export const obsolete = true', addedLineCount: 0, removedLineCount: 1 },
    { path: '/work/src/renamed.ts', movedToPath: '/work/src/menu.ts', operation: 'update', diff: '@@ -1 +1 @@\n-export const oldName = true\n+export const menu = true', addedLineCount: 1, removedLineCount: 1 },
  ],
}

declare global {
  interface Window {
    __contextMenuFixture: FixtureState
    __contextClipboardCommands: string[]
    __contextCopiedTexts: string[]
    __contextOpenedLinks: string[]
    __contextClipboardDenied: boolean
    __contextControls: typeof controls
    __contextEntryUpdates: Record<string, number>
    __setContextLanguage: (language: UiLanguagePreference) => void
  }
}
window.__contextControls = controls
window.__setContextLanguage = setUiLanguage
window.__contextEntryUpdates = {}

const app = createApp({
  setup() {
    const menu = ref<MenuState>(null)
    const state = ref<FixtureState>({ handled: false, defaultPrevented: false, target: '', action: '', actionSucceeded: false })
    const onGlobalContextMenu = (event: MouseEvent | KeyboardEvent) => {
      const handled = dispatchGlobalContextMenu(event, current => {
        const details = createGlobalContextMenuDetails(current)
        if (!details) {
          menu.value = null
          return
        }
        const fixtureTarget = details.target.closest('[data-submenu-fixture]')
        const items = fixtureTarget ? submenuFixtureItems() : buildGlobalContextMenuItems(details, {
          cutSupported: true,
          copySupported: true,
          pasteAllowed: true,
          ...globalEditableHistoryCapabilities(details.editable),
        }, t)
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
      let actionSucceeded = false
      if (action.startsWith('fixture-')) {
        controls.submenuActions.push(action)
        if (action.startsWith('fixture-section-')) controls.section = action.slice('fixture-section-'.length)
        actionSucceeded = true
      } else if (details?.editable) actionSucceeded = await runGlobalEditableContextAction(details.editable, action)
      else if (details && action === 'copy-selection') actionSucceeded = await copyText(details.selectionText)
      else if (details?.link && action === 'copy-link') actionSucceeded = await copyText(details.link.href)
      else if (details?.link && action === 'copy-path') actionSucceeded = await copyText(details.link.filePath)
      state.value = { ...state.value, action, actionSucceeded }
      menu.value = null
    }
    const onGlobalContextKeydown = (event: KeyboardEvent) => { if (isGlobalContextMenuKey(event)) onGlobalContextMenu(event) }
    onMounted(() => {
      window.addEventListener('contextmenu', onGlobalContextMenu, true)
      window.addEventListener('keydown', onGlobalContextKeydown, true)
    })
    onBeforeUnmount(() => {
      window.removeEventListener('contextmenu', onGlobalContextMenu, true)
      window.removeEventListener('keydown', onGlobalContextKeydown, true)
    })
    return () => h('main', { class: 'fixture', 'data-testid': 'fixture' }, [
      h('style', `
        html, body, #app { min-height: 100%; }
        body { margin: 0; }
        .fixture { width: min(980px, 100%); margin: auto; padding: 24px; }
        .fixture-blank { margin-bottom: 12px; min-height: 38px; color: var(--codex-muted-text); }
        .fixture-editor { width: 100%; min-height: 76px; padding: 12px; margin: 8px 0; border: 1px solid var(--codex-border-heavy); border-radius: 12px; background: var(--codex-surface); color: var(--codex-text); }
        .fixture .conversation-root { height: 540px; border-top: 1px solid var(--codex-border); margin-top: 18px; }
        .fixture-controls { display: flex; gap: 12px; align-items: center; }
        #outside { padding: 6px 12px; background: var(--codex-control-bg); border-radius: 8px; }
        #context-state { display: block; margin-top: 12px; overflow-wrap: anywhere; font: 11px monospace; color: var(--codex-muted-text); }
        #edge-target { position: fixed; right: 8px; bottom: 8px; padding: 6px 10px; background: var(--codex-surface); border-radius: 8px; }
        #submenu-target { padding: 6px 12px; background: var(--codex-control-bg); border-radius: 8px; }
        #submenu-edge-target { position: fixed; right: 8px; top: 8px; padding: 6px 10px; background: var(--codex-surface); border-radius: 8px; }
        @media (max-width: 600px) { .fixture { padding: 12px; } .fixture .conversation-root { height: 450px; } }
      `),
      h('section', { id: 'blank', class: 'fixture-blank' }, 'Blank application surface'),
      h('p', { id: 'selectable' }, 'Select only this text'),
      h('textarea', { id: 'editable', class: 'fixture-editor', 'aria-label': 'Message draft' }),
      h('div', { class: 'fixture-controls' }, [
        h('button', { id: 'outside', type: 'button' }, 'Outside control'),
        h('input', { id: 'readonly', readonly: true, value: 'Read-only text', 'aria-label': 'Read-only field' }),
        h('button', { id: 'submenu-target', type: 'button', 'data-submenu-fixture': true }, 'Thread actions fixture'),
        h('button', { id: 'open-diff-fixture', type: 'button', onClick: () => { controls.diffOpen = true } }, 'Open changes fixture'),
      ]),
      h('div', { id: 'contenteditable', contenteditable: true, class: 'fixture-editor', role: 'textbox', 'aria-label': 'Rich text draft', style: 'min-height: 36px' }, 'Rich text draft'),
      h(ThreadConversation, {
        activeThreadId: controls.activeThreadId,
        readOnly: controls.readOnly,
        cwd: controls.cwd,
        isLoading: false,
        pendingRequests: controls.pendingRequests,
        turnRunning: controls.turnRunning,
        liveOverlay: controls.liveOverlay,
        textAnimationsEnabled: controls.textAnimationsEnabled,
        editingMessageId: controls.editingMessageId,
        editingMessageTurnId: controls.editingMessageTurnId,
        retryHistoryEdit: controls.retryHistoryEdit,
        implementDisabled: controls.implementDisabled,
        goalDisplay: controls.goalDisplay,
        messages: controls.messages,
        onEditHistoryMessage: (payload: unknown) => controls.events.push({ action: 'edit', payload }),
        onForkThread: (payload: unknown) => controls.events.push({ action: 'fork', payload }),
        onQuoteText: (payload: unknown) => controls.events.push({ action: 'quote', payload }),
        onConversationAction: (payload: unknown) => controls.events.push({ action: 'conversation', payload }),
      }, {
        'history-editor': () => h('textarea', {
          'data-history-editor-fixture': true,
          'aria-label': 'History message draft',
          value: controls.historyDraft,
          onInput: (event: Event) => { controls.historyDraft = (event.target as HTMLTextAreaElement).value },
        }),
      }),
      controls.diffOpen ? h(ThreadDiffViewer, {
        summary: diffSummary,
        scopeLabel: 'Fixture changes',
        cwd: '/work',
        readOnly: controls.readOnly,
        onClose: () => { controls.diffOpen = false },
        onRequestChanges: (payload: string) => controls.events.push({ action: 'request-changes', payload }),
      }) : null,
      menu.value ? h(ContextActionMenu, {
        anchor: menu.value.details.anchor,
        items: menu.value.details.target.closest('[data-submenu-fixture]') ? submenuFixtureItems() : menu.value.items,
        onClose: closeMenu,
        onSelect: selectMenuAction,
      }) : null,
      h('output', { id: 'context-state', 'data-handled': state.value.handled, 'data-prevented': state.value.defaultPrevented }, JSON.stringify(state.value)),
      h('a', { id: 'edge-target', href: 'https://example.test/edge' }, 'Edge link'),
      h('button', { id: 'submenu-edge-target', type: 'button', 'data-submenu-fixture': true }, 'Edge thread actions'),
    ])
  },
})

// Test-only public Vue lifecycle instrumentation. No production component
// hooks or private component-instance fields are used to count row updates.
app.mixin({
  updated() {
    const entry = this.$props.entry as { id?: string; groups?: Array<{ messages?: UiMessage[] }> } | undefined
    const first = entry?.groups?.[0]?.messages?.[0]
    if (!entry?.id || !first) return
    const key = JSON.stringify([first.turnId ?? '', entry.id])
    window.__contextEntryUpdates[key] = (window.__contextEntryUpdates[key] ?? 0) + 1
  },
})
app.mount('#app')
