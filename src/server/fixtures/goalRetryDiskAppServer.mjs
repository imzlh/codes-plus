#!/usr/bin/env bun
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'

if (process.argv.includes('--version')) {
  process.stdout.write('codex-cli 0.179.0\n')
  process.exit(0)
}

const threadId = 'retry-disk-thread'
const variant = process.env.CODES_GOAL_RETRY_FIXTURE_VARIANT || 'goal'
const sessionPath = join(process.env.CODEX_HOME, 'sessions', '2026', '12', '30', `rollout-${threadId}.jsonl`)
if (variant !== 'missing-provenance') {
  mkdirSync(dirname(sessionPath), { recursive: true })
  if (process.env.CODES_GOAL_RETRY_FIXTURE_RUN !== 'read') {
    writeFileSync(sessionPath, JSON.stringify({ type: 'session_meta', payload: { id: threadId } }) + '\n')
  }
}
function persist(...records) {
  if (variant !== 'missing-provenance') appendFileSync(sessionPath, records.map(value => JSON.stringify(value) + '\n').join(''))
}
const capacityError = { message: 'Model capacity unavailable', codexErrorInfo: 'serverOverloaded' }
const independentError = { message: 'A separate task failed', codexErrorInfo: 'other' }
const goal = (status, updatedAt) => ({
  threadId, objective: 'Finish the isolated fixture', status, updatedAt, createdAt: 1,
  tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0,
})
const sourceItems = [
  { id: 'A-commentary', type: 'agentMessage', phase: 'commentary', text: 'Checking the fixture.' },
  { id: 'A-tool', type: 'commandExecution', command: 'fixture check', status: 'completed', aggregatedOutput: 'checked' },
]
const answer = { id: 'B-answer', type: 'agentMessage', phase: 'final_answer', text: 'The retry succeeded.' }
const turn = (id, status) => ({
  id, status, rootTurnId: id === 'B' && variant === 'inherited-root' ? 'A' : id, clientTurnId: null,
  items: id === 'A' ? sourceItems : id === 'B' && status === 'completed' ? [answer] : [],
  ...(status === 'failed' ? { error: id === 'independent' ? independentError : capacityError } : {}),
})
const publicTurn = (id, status) => ({
  ...turn(id, status),
  items: id === 'B' && status === 'completed' ? [answer] : [],
  itemsView: id === 'B' && status === 'completed' ? 'summary' : 'notLoaded',
})
const history = [turn('independent', 'failed'), turn('B', 'completed'), turn('A', 'failed')]
const send = value => process.stdout.write(JSON.stringify(value) + '\n')
const notify = (method, params) => send({ method, params: { threadId, ...params } })

function persistCandidate() {
  const attribution = {
    turn_id: 'B', turn_trigger: 'goal', root_turn_id: variant === 'inherited-root' ? 'A' : 'B',
    parent_turn_id: variant === 'parent-turn' ? 'A' : null,
    initiating_agent_path: variant === 'initiating-agent' ? ['child'] : null,
  }
  const kind = variant === 'native-mail' ? 'multi_agent.inter_agent_message' : 'goal.internal_context'
  const message = {
    type: 'message', role: variant === 'native-mail' ? 'assistant' : 'user',
    content: [{ type: 'input_text', text: 'Synthetic Goal continuation context.' }],
    internal_chat_message_metadata_passthrough: {
      turn_id: 'B', content_item_kinds: [kind], content_item_metadata: [{ provenance: { type: 'harness', hook: false } }],
    },
  }
  if (variant === 'ordinary-input') delete message.internal_chat_message_metadata_passthrough
  persist(
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'B', root_turn_id: attribution.root_turn_id, turn_attribution: attribution } },
    { type: 'turn_context', payload: { turn_id: 'B', cwd: process.env.CODEX_HOME } },
    { type: 'response_item', payload: message },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer.text }] } },
    { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'B', last_agent_message: answer.text } },
  )
}

createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line)
  const { id, method, params = {} } = request
  appendFileSync(process.env.CODES_GOAL_RETRY_FIXTURE_LOG, JSON.stringify({
    run: process.env.CODES_GOAL_RETRY_FIXTURE_RUN, pid: process.pid, method, params,
  }) + '\n')
  if (method === 'initialized') return
  let result
  if (method === 'initialize') result = { userAgent: 'goal-retry-disk-fixture' }
  else if (method === 'thread/resume') result = { thread: {
    id: threadId, path: sessionPath, turns: [], ephemeral: false, canAcceptDirectInput: true, attachedToThreadId: null, status: { type: 'idle' },
  } }
  else if (method === 'fixture/seedFailure') {
    persist(
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'A', root_turn_id: 'A', turn_attribution: {
        turn_id: 'A', turn_trigger: 'user', root_turn_id: 'A', parent_turn_id: null, initiating_agent_path: null,
      } } },
      { type: 'event_msg', payload: { type: 'agent_message', message: sourceItems[0].text, phase: 'commentary' } },
      { type: 'event_msg', payload: { type: 'task_complete', turn_id: 'A', root_turn_id: 'A', last_agent_message: null, error: capacityError } },
    )
    notify('thread/goal/updated', { goal: goal('active', 1) })
    notify('turn/started', { turn: publicTurn('A', 'inProgress') })
    for (const item of sourceItems) notify('item/completed', { turnId: 'A', item })
    notify('turn/completed', { turn: publicTurn('A', 'failed') })
    notify('thread/goal/updated', { goal: goal('blocked', 2), turnId: 'A' })
    result = {}
  } else if (method === 'thread/goal/set') {
    // Real native notifications can arrive before the activation receipt.
    persistCandidate()
    notify('turn/started', { turn: publicTurn('B', 'inProgress') })
    notify('item/completed', { turnId: 'B', item: answer })
    notify('thread/goal/updated', { goal: goal('complete', 4), turnId: 'B' })
    notify('turn/completed', { turn: publicTurn('B', 'completed') })
    result = { goal: goal('active', 3) }
  } else if (method === 'thread/read') result = { thread: { id: threadId, path: sessionPath, turns: [] } }
  else if (method === 'thread/turns/list') {
    const offset = params.cursor ? Number(params.cursor) : 0
    const selected = history.slice(offset, offset + params.limit)
    result = {
      data: selected.map(value => ({ ...value, itemsView: params.itemsView, items: params.itemsView === 'full' ? value.items : [] })),
      nextCursor: offset + selected.length < history.length ? String(offset + selected.length) : null,
    }
  } else if (method === 'thread/items/list') {
    const selected = history.find(value => value.id === params.turnId)
    result = { data: (selected?.items ?? []).map(item => ({ threadId, turnId: params.turnId, item })), nextCursor: null }
  } else {
    send({ id, error: { code: -32601, message: 'Unexpected isolated fixture method: ' + method } })
    return
  }
  send({ id, result })
})
