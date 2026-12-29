import { createApp, h, reactive } from 'vue'
import ComposerModelPicker from '../src/components/content/ComposerModelPicker.vue'
import type { UiModelOption } from '../src/types/codex'
import type { SpeedMode } from '../src/types/codex'

const models: UiModelOption[] = [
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

const state = reactive({ model: 'gpt-5.6-codex', effort: 'medium', speed: 'standard' as SpeedMode, events: [] as string[] })

declare global {
  interface Window {
    __modelPickerState: typeof state
  }
}
window.__modelPickerState = state

createApp({
  setup() {
    return () => h('div', { class: 'fixture-shell' }, [
      h(ComposerModelPicker, {
        models,
        selectedModel: state.model,
        selectedReasoningEffort: state.effort,
        selectedSpeedMode: state.speed,
        onModel: (value: string) => {
          state.model = value
          const next = models.find(model => model.id === value)
          if (next && !next.reasoningEfforts.includes(state.effort)) state.effort = next.defaultReasoningEffort
          state.events.push('model:' + value)
        },
        onEffort: (value: string) => { state.effort = value; state.events.push('effort:' + value) },
        onSpeed: (value: SpeedMode) => { state.speed = value; state.events.push('speed:' + value) },
      }),
      h('button', { id: 'outside', type: 'button' }, 'Outside control'),
      h('output', { id: 'state' }, `${state.model}|${state.effort}|${state.speed}`),
    ])
  },
}).mount('#app')
