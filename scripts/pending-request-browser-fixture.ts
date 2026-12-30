import { createApp, h, reactive } from 'vue'
import '../src/style.css'
import ThreadPendingRequestPanel from '../src/components/content/ThreadPendingRequestPanel.vue'
import { setUiLanguage } from '../src/composables/useUiLanguage'
import type { UiServerRequest, UiServerRequestReply } from '../src/types/codex'

setUiLanguage('en')
const params = new URLSearchParams(location.search)
document.documentElement.classList.toggle('dark', params.get('theme') === 'dark')
document.documentElement.style.colorScheme = params.get('theme') === 'dark' ? 'dark' : 'light'
const common = { runtimeId: 'pending-fixture-runtime', threadId: 'thread', turnId: 'turn', itemId: 'item', receivedAtIso: new Date(0).toISOString() }
const requests: Record<string, Omit<UiServerRequest, 'id'>> = {
  approval: { ...common, method: 'item/commandExecution/requestApproval', params: {
    command: 'bun run test:unit', reason: 'Run the unit suite to verify the requested changes.',
    availableDecisions: ['accept', 'acceptForSession', 'decline'],
  } },
  restricted: { ...common, method: 'item/commandExecution/requestApproval', params: {
    command: 'bun run review', availableDecisions: ['decline'],
  } },
  questions: { ...common, method: 'item/tool/requestUserInput', params: { questions: [
    { id: 'verification', header: 'Verification', question: 'How should the change be verified?', options: [
      { label: 'Focused checks', description: 'Run the relevant regression scenarios.' },
      { label: 'Full suite', description: 'Run the whole repository test suite.' },
    ], isOther: true },
  ] } },
  mcp: { ...common, method: 'mcpServer/elicitation/request', params: {
    mode: 'form', serverName: 'Fixture', message: 'Choose the workspace configuration.',
    requestedSchema: { type: 'object', properties: {
      name: { type: 'string', title: 'Workspace name', description: 'A name used only in this synthetic fixture.' },
      mode: { type: 'string', enum: ['review', 'edit'], title: 'Mode' },
    }, required: ['name'] },
  } },
}
const controls = reactive({ kind: 'approval', requestId: 1, stacked: false, replies: [] as UiServerRequestReply[] })
Object.assign(window, { pendingRequestFixture: controls })
createApp({ setup: () => () => h('main', { style: 'max-width:760px;margin:24px auto;padding:16px' }, [
  h('h1', { style: 'font-size:18px;margin:0 0 20px;font-weight:500' }, 'Conversation fixture'),
  h('p', { style: 'margin-bottom:20px' }, 'Public assistant text remains above the pending request.'),
  h(ThreadPendingRequestPanel, {
    request: { ...requests[controls.kind], id: controls.requestId }, hasQueueAbove: controls.stacked,
    onRespondServerRequest: (reply: UiServerRequestReply) => { controls.replies.push(reply) },
  }),
  h('output', { id: 'pending-request-replies', style: 'display:none' }, JSON.stringify(controls.replies)),
]) }).mount('#app')
