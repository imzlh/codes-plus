import { createApp, h, reactive, ref } from 'vue'
import ComposerModelPicker from '../src/components/content/ComposerModelPicker.vue'
import type { UiModelOption } from '../src/types/codex'
import type { SpeedMode } from '../src/types/codex'

const initialModels: UiModelOption[] = [
  {
    id: 'gpt-5.6-codex', label: 'GPT-5.6 Codex', source: 'codex', isHidden: false, isSelectable: true,
    reasoningEfforts: ['low', 'medium', 'high', 'ultra'], defaultReasoningEffort: 'medium',
  },
  {
    id: 'claude-3-7-sonnet', label: 'Claude 3.7 Sonnet', source: 'provider', isHidden: false, isSelectable: true,
    reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'high',
  },
  {
    id: 'unavailable-model', label: 'Unavailable model', source: 'provider', isHidden: false, isSelectable: false,
    reasoningEfforts: ['low', 'high'], defaultReasoningEffort: 'low',
  },
]
const models = ref(initialModels)

const state = reactive({ model: 'gpt-5.6-codex', effort: 'medium', speed: 'standard' as SpeedMode, events: [] as string[] })
const pickerRef = ref<InstanceType<typeof ComposerModelPicker> | null>(null)
const slashDismissCount = ref(0)

declare global {
  interface Window {
    __modelPickerState: typeof state
    __openModelPickerFromSlash: () => void
    __modelPickerSlashDismissCount: number
    __replaceModelPickerCatalog: (ids: string[]) => void
  }
}
window.__modelPickerState = state
window.__replaceModelPickerCatalog = ids => {
  models.value = ids.flatMap(id => {
    const model = initialModels.find(option => option.id === id)
    return model ? [{ ...model }] : []
  })
}
window.__openModelPickerFromSlash = () => {
  const anchor = document.querySelector<HTMLButtonElement>('#slash-model')
  if (anchor) pickerRef.value?.openFromSlash('models', anchor)
}
Object.defineProperty(window, '__modelPickerSlashDismissCount', {
  get: () => slashDismissCount.value,
})

createApp({
  setup() {
    return () => h('div', { class: 'fixture-shell' }, [
      h('div', { class: 'thread-composer-slash-menu', role: 'listbox', 'aria-label': 'Slash commands' }, [
        h('button', { id: 'slash-model', type: 'button', tabindex: -1, role: 'option' }, '/model'),
      ]),
      h('textarea', { id: 'composer-input', 'aria-label': 'Message' }),
      h('button', { id: 'plus', type: 'button' }, 'Add'),
      h('button', { id: 'permission', type: 'button' }, 'Permissions'),
      h(ComposerModelPicker, {
        ref: pickerRef,
        models: models.value,
        selectedModel: state.model,
        selectedReasoningEffort: state.effort,
        selectedSpeedMode: state.speed,
        onModel: (value: string) => {
          state.model = value
          const next = models.value.find(model => model.id === value)
          if (next && !next.reasoningEfforts.includes(state.effort)) state.effort = next.defaultReasoningEffort
          state.events.push('model:' + value)
        },
        onEffort: (value: string) => { state.effort = value; state.events.push('effort:' + value) },
        onSpeed: (value: SpeedMode) => { state.speed = value; state.events.push('speed:' + value) },
        onParentDismiss: () => { slashDismissCount.value++ },
      }),
      h('button', { id: 'outside', type: 'button' }, 'Send'),
      h('output', { id: 'state' }, `${state.model}|${state.effort}|${state.speed}`),
    ])
  },
}).mount('#app')
