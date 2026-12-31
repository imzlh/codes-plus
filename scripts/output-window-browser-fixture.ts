import { computed, createApp, h, nextTick, reactive } from 'vue'
import '../src/style.css'
import ThreadCommandExecution from '../src/components/content/ThreadCommandExecution.vue'
import ThreadToolOutputPreview from '../src/components/content/ThreadToolOutputPreview.vue'
import { useThreadDisclosures } from '../src/components/content/threadDisclosureState'
import type { ConversationEntry, WorkedActivityGroup } from '../src/components/content/threadWorkedGrouping'
import type { UiMessage } from '../src/types/codex'

type Scenario = {
  threadId?: string
  turnId?: string
  itemId?: string
  status?: 'inProgress' | 'completed'
  output?: string
  deferred?: boolean
  origin?: 'prefix' | 'suffix'
}

function messageFor(options: Scenario): UiMessage {
  const status = options.status ?? 'completed'
  return {
    id: options.itemId ?? 'output-command',
    turnId: options.turnId ?? 'output-turn',
    turnIndex: 0,
    role: 'system',
    messageType: 'commandExecution',
    text: 'bun output-window-fixture',
    outputDeferred: options.deferred ?? true,
    outputPreviewOrigin: options.origin ?? 'prefix',
    commandExecution: {
      command: 'bun output-window-fixture',
      cwd: '/fixture',
      status,
      aggregatedOutput: options.output ?? 'Saved preview.',
      exitCode: status === 'completed' ? 0 : null,
    },
  }
}

const state = reactive({
  threadId: 'output-initial',
  message: messageFor({}),
  mounted: true,
  instance: 0,
  previewOpen: false,
})

function messageKey(message: UiMessage): string {
  return JSON.stringify([state.threadId, message.turnId, message.id])
}

const disclosures = computed(() => useThreadDisclosures(messageKey, () => {}, 'output-window-fixture:' + state.threadId))
const group = computed<WorkedActivityGroup>(() => ({
  id: 'activity:' + state.message.id,
  kind: 'activity',
  messages: [state.message],
  sourceIndex: 0,
  collapsible: false,
}))
const entry = computed<ConversationEntry>(() => ({ id: 'entry:' + state.message.id, groups: [group.value] }))

const fixture = {
  async flush() { await nextTick() },
  async reset(options: Scenario) {
    state.previewOpen = false
    state.mounted = false
    await nextTick()
    state.threadId = options.threadId ?? 'output-thread'
    state.message = messageFor(options)
    state.instance++
    state.mounted = true
    await nextTick()
  },
  async switchScope(options: Scenario) {
    state.previewOpen = false
    state.threadId = options.threadId ?? state.threadId
    state.message = messageFor(options)
    await nextTick()
  },
  async replaceOutput(value: string) {
    state.message = {
      ...state.message,
      commandExecution: { ...state.message.commandExecution!, aggregatedOutput: value },
    }
    await nextTick()
  },
  async replaceOrigin(origin: 'prefix' | 'suffix') {
    state.message = { ...state.message, outputPreviewOrigin: origin }
    await nextTick()
  },
  async complete(output: string, deferred: boolean) {
    state.message = {
      ...state.message,
      outputDeferred: deferred,
      commandExecution: { ...state.message.commandExecution!, status: 'completed', aggregatedOutput: output, exitCode: 0 },
    }
    await nextTick()
  },
  async completeAndRemount(output: string, deferred: boolean) {
    state.message = {
      ...state.message,
      outputDeferred: deferred,
      commandExecution: { ...state.message.commandExecution!, status: 'completed', aggregatedOutput: output, exitCode: 0 },
    }
    state.instance++
    await nextTick()
  },
  async setMounted(value: boolean) {
    state.previewOpen = false
    state.mounted = value
    await nextTick()
  },
  async remount() {
    state.instance++
    await nextTick()
  },
  bookmark() {
    const saved = disclosures.value.itemDisclosure(state.message)
    return saved ? JSON.parse(JSON.stringify(saved)) : null
  },
}

declare global {
  interface Window {
    __outputWindowFixture: typeof fixture
  }
}
window.__outputWindowFixture = fixture

createApp({
  setup() {
    return () => h('main', { class: 'output-window-fixture' }, [
      h('h1', 'Command output acceptance fixture'),
      h('p', { id: 'scope' }, JSON.stringify([state.threadId, state.message.turnId, state.message.id])),
      h('button', { id: 'open-preview', type: 'button', onClick: () => { state.previewOpen = true } }, 'Open output preview'),
      h('section', { id: 'command-host', 'aria-label': 'Command fixture' }, state.mounted ? [
        h(ThreadCommandExecution, {
          key: state.instance,
          message: state.message,
          threadId: state.threadId,
          live: state.message.commandExecution?.status === 'inProgress',
          textAnimationsEnabled: false,
          disclosure: disclosures.value.itemDisclosure(state.message),
          onToggle: () => disclosures.value.toggleItem(entry.value, group.value, state.message),
        }),
      ] : []),
      state.previewOpen ? h(ThreadToolOutputPreview, {
        threadId: state.threadId,
        message: state.message,
        onClose: () => { state.previewOpen = false },
      }) : null,
    ])
  },
}).mount('#app')

const style = document.createElement('style')
style.textContent = [
  'html, body, #app { width: 100%; min-height: 100%; margin: 0; }',
  '.output-window-fixture { width: min(760px, calc(100% - 48px)); margin: 24px auto; }',
  '.output-window-fixture h1 { margin: 0 0 8px; font: 500 16px/1.5 sans-serif; }',
  '#scope { margin: 0 0 8px; font: 12px/1.5 monospace; }',
  '#open-preview { margin: 0 0 20px; font: 12px/1.5 sans-serif; }',
].join('\n')
document.head.append(style)
