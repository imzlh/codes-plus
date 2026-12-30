import { createApp, h, reactive, ref } from 'vue'
import '../src/style.css'
import AgentPanel from '../src/components/content/AgentPanel.vue'
import { setUiLanguage } from '../src/composables/useUiLanguage'
import type { UiMessage, UiServerRequest, UiServerRequestReply } from '../src/types/codex'

setUiLanguage('en')
const controls = reactive({
  parentId: 'parent-fixture', selected: 'child-fixture-0', opened: false, failed: false,
  requestKind: 'none' as 'none' | 'input' | 'approval', questionCount: 10, agentCount: 45, removedAgent: '',
  longTranscript: false,
  replies: [] as UiServerRequestReply[], selections: [] as string[], closes: 0,
})
function parentMessages(): UiMessage[] {
  return [{ id: 'collab-fixture', role: 'system', text: 'Spawned helpers', messageType: 'collabToolCall', turnId: 'parent-turn',
    toolCall: { name: 'spawn_agent', kind: 'collab', status: 'completed', action: 'spawnAgent',
      subagentGroup: Array.from({ length: controls.agentCount }, (_, index) => ({ threadId: 'child-fixture-' + index, displayName: 'Reviewer ' + (index + 1), agentPath: '/root/reviewer_' + index, status: 'waiting' as const }))
        .filter(agent => agent.threadId !== controls.removedAgent) },
  }]
}
function childMessages(): UiMessage[] {
  return [
    { id: 'prompt', turnId: 'child-turn', role: 'user', messageType: 'userMessage', text: 'Review this change.' },
    { id: 'commentary', turnId: 'child-turn', role: 'assistant', messageType: 'agentMessage', phase: 'commentary', text: 'I need a few details before continuing.' },
    ...controls.longTranscript ? Array.from({ length: 45 }, (_, index): UiMessage => ({ id: 'reply-' + index, turnId: 'child-turn-' + index, role: 'assistant', messageType: 'agentMessage', phase: 'final_answer', text: 'Review detail ' + (index + 1) + '. Public content stays in the child transcript.\n\nAdditional review context for this section.' })) : [],
  ]
}
function pendingRequest(): UiServerRequest {
  const request: UiServerRequest = { id: 11, runtimeId: 'fixture-runtime', method: 'item/tool/requestUserInput', threadId: controls.selected, turnId: 'child-turn', itemId: 'input-fixture', receivedAtIso: new Date(0).toISOString(),
    params: { questions: Array.from({ length: controls.questionCount }, (_, index) => ({ id: 'question-' + index, header: 'Question ' + (index + 1), question: 'Select how the reviewer should handle detail ' + (index + 1) + '.', options: [{ label: 'Keep', description: 'Preserve the existing behavior.' }, { label: 'Change', description: 'Apply the requested adjustment.' }], isOther: true })) },
  }
  if (controls.requestKind === 'approval') return { ...request, method: 'item/commandExecution/requestApproval', params: { command: 'bun run ' + 'long-command-argument-'.repeat(40), reason: 'Allow this synthetic review command?', availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'] } }
  return request
}
Object.assign(window, { agentPanelFixture: controls })
createApp({ setup() {
  const draft = ref('Parent draft stays unchanged.\nSecond line.')
  return () => [
    h('main', { id: 'parent-content', style: 'padding:24px' }, [
      h('h1', 'Parent conversation'), h('p', 'Public parent output remains in its conversation.'),
      h('textarea', { id: 'parent-draft', value: draft.value, onInput: (event: Event) => { draft.value = (event.target as HTMLTextAreaElement).value } }),
      h('button', { id: 'open-agent', type: 'button', onClick: () => { controls.opened = true } }, 'Open child agent'),
    ]),
    controls.opened ? h(AgentPanel, {
      parentId: controls.parentId, parentMessages: parentMessages(), cwd: '/fixture', textAnimationsEnabled: false, pendingRequests: controls.requestKind === 'none' ? [] : [pendingRequest()],
      transcript: { id: controls.selected, parentThreadId: controls.parentId, context: undefined, messages: controls.selected ? childMessages() : [], liveOverlay: null, failed: controls.failed, loaded: true, hasMore: false, loadingMore: false },
      loadEarlierMessages: async () => {}, onSelect: (id: string) => { controls.selections.push(id); controls.selected = id },
      onClose: () => { controls.closes++; controls.opened = false },
      onRespondServerRequest: (reply: UiServerRequestReply) => { controls.replies.push(reply); controls.requestKind = 'none' },
    }) : null,
  ]
} }).mount('#app')
