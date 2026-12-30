import { createApp, h, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import '../src/style.css'
import { buildGlobalContextMenuItems, createGlobalContextMenuDetails, dispatchGlobalContextMenu, globalEditableHistoryCapabilities, isGlobalContextMenuKey, runGlobalEditableContextAction, type GlobalContextMenuDetails } from '../src/components/common/globalContextMenu'
import ContextActionMenu from '../src/components/common/ContextActionMenu.vue'
import ThreadHistoryMessageEditor from '../src/components/content/ThreadHistoryMessageEditor.vue'
import type { ComposerDraftSnapshot } from '../src/components/content/threadComposerDraft'
import { t } from '../src/composables/useUiLanguage'
import type { ContextMenuItem } from '../src/components/common/contextActionMenu'

type OpenMenu = { details: GlobalContextMenuDetails; items: ContextMenuItem[] } | null
const state = reactive({
  draft: {
    text: 'original draft', imageUrls: [],
    fileAttachments: [{ label: 'notes.txt', path: '/notes.txt', fsPath: '/work/notes.txt' }],
    skills: [{ name: 'review', path: '/work/.agents/skills/review/SKILL.md' }],
  } as ComposerDraftSnapshot,
  disabled: false,
  editorVisible: true,
  pasteResult: null as boolean | null,
  submitted: null as unknown,
  cancelled: 0,
})
const menu = ref<OpenMenu>(null)

declare global {
  interface Window {
    __historyPasteState: typeof state
    __historyPasteHide: () => void
  }
}
window.__historyPasteState = state
window.__historyPasteHide = () => { state.editorVisible = false }

function onGlobalContextMenu(event: MouseEvent | KeyboardEvent): void {
  dispatchGlobalContextMenu(event, current => {
    const details = createGlobalContextMenuDetails(current)
    if (!details) { menu.value = null; return }
    const items = buildGlobalContextMenuItems(details, {
      cutSupported: true,
      copySupported: true,
      pasteAllowed: true,
      ...globalEditableHistoryCapabilities(details.editable),
    }, t)
    menu.value = { details, items }
  })
}

function onGlobalKeydown(event: KeyboardEvent): void {
  if (isGlobalContextMenuKey(event)) onGlobalContextMenu(event)
}

async function selectAction(id: string): Promise<void> {
  const details = menu.value?.details
  menu.value = null
  if (!details?.editable) return
  state.pasteResult = await runGlobalEditableContextAction(details.editable, id)
}

createApp({
  setup() {
    onMounted(() => {
      window.addEventListener('contextmenu', onGlobalContextMenu, true)
      window.addEventListener('keydown', onGlobalKeydown, true)
    })
    onBeforeUnmount(() => {
      window.removeEventListener('contextmenu', onGlobalContextMenu, true)
      window.removeEventListener('keydown', onGlobalKeydown, true)
    })
    return () => h('main', { class: 'history-paste-fixture' }, [
      h('h1', 'History message edit'),
      state.editorVisible ? h(ThreadHistoryMessageEditor, {
        key: 'history-editor',
        draft: state.draft,
        disabled: state.disabled,
        canSend: true,
        sendWithEnter: false,
        onChange: (draft: ComposerDraftSnapshot) => { state.draft = draft },
        onSubmit: (draft: unknown) => { state.submitted = draft; state.editorVisible = false },
        onCancel: () => { state.cancelled++; state.editorVisible = false },
      }) : h('button', { id: 'editor-closed-focus', type: 'button' }, 'Editor closed'),
      h('output', { id: 'paste-state', 'aria-live': 'polite' }, JSON.stringify({
        pasteResult: state.pasteResult, draft: state.draft, submitted: state.submitted,
        cancelled: state.cancelled, editorVisible: state.editorVisible,
      })),
      menu.value ? h(ContextActionMenu, {
        anchor: menu.value.details.anchor,
        items: menu.value.items,
        onSelect: selectAction,
        onClose: () => { menu.value = null },
      }) : null,
      h('style', `
        html, body, #app { min-height: 100%; }
        body { margin: 0; padding: 24px; background: var(--codex-app-bg); color: var(--codex-text); font: 14px/1.5 system-ui, sans-serif; }
        .history-paste-fixture { max-width: 760px; margin: 48px auto; }
        .history-paste-fixture h1 { margin: 0 0 18px; font-size: 17px; font-weight: 500; }
        .history-message-editor { box-shadow: 0 0 0 1px var(--codex-border); }
        #paste-state { display: block; margin-top: 20px; color: var(--codex-muted-text); font: 11px/1.5 ui-monospace, monospace; white-space: pre-wrap; }
      `),
    ])
  },
}).mount('#app')
