import { createApp, h, reactive } from 'vue'
import '../src/style.css'
import ThreadConversation from '../src/components/content/ThreadConversation.vue'
import type { UiLiveOverlay, UiMessage } from '../src/types/codex'

const controls = reactive({
  threadId: 'group-scroll-a',
  turnRunning: true,
  liveOverlay: { turnId: 'group-scroll-turn-a', activityLabel: 'Running command', errorText: '' } as UiLiveOverlay | null,
  messages: [] as UiMessage[],
})

function makeOutput(lineCount: number, label: string): string {
  return Array.from({ length: lineCount }, (_, index) => label + ' line ' + index).join('\n')
}

function prompt(id: string, turnId: string, text: string): UiMessage {
  return { id, turnId, turnIndex: 0, role: 'user', messageType: 'userMessage', text }
}

function command(id: string, turnId: string, lineCount: number, status: 'inProgress' | 'completed'): UiMessage {
  return {
    id, turnId, turnIndex: 0, role: 'system', messageType: 'commandExecution', text: 'bun scroll-fixture',
    commandExecution: {
      command: 'bun scroll-fixture', cwd: '/fixture', status, aggregatedOutput: makeOutput(lineCount, id), exitCode: status === 'completed' ? 0 : null,
    },
  }
}

controls.messages = [
  prompt('prompt-a', 'group-scroll-turn-a', 'Read this running output.'),
  command('command-a', 'group-scroll-turn-a', 200, 'inProgress'),
]

declare global {
  interface Window {
    __groupScrollControls: typeof controls
    __groupScrollMakeOutput: (lineCount: number, label: string) => string
  }
}

window.__groupScrollControls = controls
window.__groupScrollMakeOutput = makeOutput

createApp({
  setup() {
    return () => h('main', { class: 'fixture' }, [
      h(ThreadConversation, {
        activeThreadId: controls.threadId,
        readOnly: false,
        cwd: '/fixture',
        isLoading: false,
        pendingRequests: [],
        turnRunning: controls.turnRunning,
        liveOverlay: controls.liveOverlay,
        textAnimationsEnabled: false,
        messages: controls.messages,
      }),
    ])
  },
}).mount('#app')

const style = document.createElement('style')
style.textContent = [
  'html, body, #app { width: 100%; height: 100%; margin: 0; }',
  '.fixture { width: min(960px, 100%); height: min(680px, 100vh); margin: 0 auto; }',
].join('\n')
document.head.append(style)
