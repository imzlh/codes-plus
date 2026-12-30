import { createApp, h, reactive } from 'vue'
import '../src/style.css'
import ThreadHistoryMessageEditor from '../src/components/content/ThreadHistoryMessageEditor.vue'
import type { ComposerDraftSnapshot } from '../src/components/content/threadComposerDraft'
import { setUiLanguage } from '../src/composables/useUiLanguage'

setUiLanguage('en')
const emptyDraft = (): ComposerDraftSnapshot => ({
  text: 'Keep this draft while uploading.', imageUrls: [], fileAttachments: [], skills: [],
})
const state = reactive({ visible: true, generation: 0, draft: emptyDraft(), submitted: null as unknown })

createApp({
  setup() {
    return () => h('main', { class: 'upload-bandwidth-fixture' }, [
      h('h1', 'Image upload'),
      h('div', { class: 'fixture-controls' }, [
        h('button', { id: 'close-editor', onClick: () => { state.visible = false } }, 'Close editor'),
        h('button', { id: 'new-editor', onClick: () => {
          state.draft = emptyDraft()
          state.submitted = null
          state.generation++
          state.visible = true
        } }, 'New editor'),
      ]),
      state.visible ? h(ThreadHistoryMessageEditor, {
        key: state.generation, draft: state.draft, disabled: false, canSend: true, sendWithEnter: false,
        onChange: (draft: ComposerDraftSnapshot) => { state.draft = draft },
        onSubmit: (draft: unknown) => { state.submitted = draft },
        onCancel: () => { state.visible = false },
      }) : h('p', { id: 'closed-editor' }, 'Editor closed'),
      h('output', { id: 'upload-draft-state' }, JSON.stringify({
        visible: state.visible, draft: state.draft, submitted: state.submitted,
      })),
      h('style', `
        body { margin: 0; padding: 40px 24px; background: var(--codex-app-bg); color: var(--codex-text); font: 14px/1.5 system-ui, sans-serif; }
        .upload-bandwidth-fixture { max-width: 760px; margin: auto; }
        h1 { margin: 0 0 20px; font-size: 18px; font-weight: 500; }
        .fixture-controls { display: flex; gap: 12px; margin-bottom: 20px; }
        .history-message-editor { box-shadow: 0 0 0 1px var(--codex-border); }
        #upload-draft-state { display: block; margin-top: 24px; overflow-wrap: anywhere; color: var(--codex-muted-text); font: 12px/1.5 ui-monospace, monospace; }
      `),
    ])
  },
}).mount('#app')
