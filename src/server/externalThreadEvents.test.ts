import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { watchExternalThreadEvents } from './externalThreadEvents'

vi.mock('node:fs/promises', { spy: true })

let home: string
let directory: string
let rollout: string
let stop: () => void
const emit = vi.fn()
const changed = vi.fn()
const inputReceived = vi.fn()
const threadId = '018d2fa2-1e57-7116-8f71-fe5c54d43ffd'
const event = 'codes/thread/activity'

function row(type: string, payload: unknown) {
  return JSON.stringify({ type, payload }) + '\n'
}

function lifecycle(type: string, turnId = 'turn-1') {
  return row('event_msg', { type, turn_id: turnId, started_at: 1798027200, last_agent_message: 'private' })
}

async function expectCount(count: number) {
  await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(count), { timeout: 3000 })
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'codes-external-'))
  directory = join(home, 'sessions', '2026', '12', '23')
  rollout = join(directory, 'rollout-2026-12-23T12-00-00-' + threadId + '.jsonl')
  emit.mockClear()
  changed.mockClear()
  inputReceived.mockClear()
})

afterEach(() => {
  stop?.()
  rmSync(home, { recursive: true, force: true })
})

it('discovers a new day and emits just public lifecycle fields, without deltas or duplicate finishes', async () => {
  stop = watchExternalThreadEvents(home, emit)
  mkdirSync(directory, { recursive: true })
  writeFileSync(rollout, row('session_meta', { id: threadId, cwd: '/private' })
    + lifecycle('task_started')
    + row('turn_context', { turn_id: 'turn-1', effort: 'high', developer_instructions: 'private' })
    + row('response_item', { image_url: 'a'.repeat(1_800_000) }))
  await expectCount(1)
  expect(emit).toHaveBeenLastCalledWith(event, {
    threadId, turnId: 'turn-1', status: { type: 'active' }, newThread: true,
    activeTurnReasoningEffort: 'high', activeTurnStartedAtMs: 1798027200000,
  })
  appendFileSync(rollout, row('event_msg', { type: 'agent_message_delta', delta: 'private' }).repeat(100))
  await delay(250)
  expect(emit).toHaveBeenCalledTimes(1)
  appendFileSync(rollout, lifecycle('task_complete'))
  await expectCount(2)
  expect(emit).toHaveBeenLastCalledWith(event, { threadId, turnId: 'turn-1', status: { type: 'idle' } })
  appendFileSync(rollout, lifecycle('task_complete'))
  await delay(250)
  expect(emit).toHaveBeenCalledTimes(2)
})

it.each([
  { kind: 'child', metadata: { parent_thread_id: 'parent' }, listed: false },
  { kind: 'spawned agent', metadata: { source: { subagent: { thread_spawn: { parent_thread_id: 'parent' } } } }, listed: false },
  { kind: 'fork', metadata: { forked_from_id: 'original' }, listed: true },
])('keeps external $kind activity and only announces top-level conversations to the sidebar', async ({ metadata, listed }) => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  writeFileSync(rollout, row('session_meta', { id: threadId, ...metadata }))
  await expectCount(1)
  expect(emit).toHaveBeenLastCalledWith(event, {
    threadId, turnId: '', status: { type: 'idle' }, ...(listed ? { newThread: true } : {}),
  })
  appendFileSync(rollout, lifecycle('task_started') + row('event_msg', { type: 'agent_message', message: 'progress' }))
  await expectCount(2)
  expect(emit).toHaveBeenLastCalledWith(event, {
    threadId, turnId: 'turn-1', status: { type: 'active' }, activeTurnStartedAtMs: 1798027200000,
  })
  expect(changed.mock.calls).toEqual([[threadId, 'turn-1', []]])
})

it('reports a task_complete error as a system error instead of an idle completion', async () => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit)
  writeFileSync(rollout, lifecycle('task_started'))
  await expectCount(1)
  appendFileSync(rollout, row('event_msg', {
    type: 'task_complete', turn_id: 'turn-1', completed_at: 1798027201,
    error: { message: 'provider capacity', codex_error_info: 'other' },
  }))
  await expectCount(2)
  expect(emit).toHaveBeenLastCalledWith(event, {
    threadId, turnId: 'turn-1', status: { type: 'systemError' },
  })
})

it('does not replay history when an old thread resumes, even across split writes and large messages', async () => {
  mkdirSync(directory, { recursive: true })
  writeFileSync(rollout, lifecycle('task_started', 'old') + lifecycle('task_complete', 'old')
    + row('response_item', { text: 'a'.repeat(4_500_000) }))
  stop = watchExternalThreadEvents(home, emit)
  await delay(250)
  expect(emit).not.toHaveBeenCalled()
  const start = lifecycle('task_started')
  appendFileSync(rollout, start.slice(0, 60))
  await delay(250)
  expect(emit).not.toHaveBeenCalled()
  appendFileSync(rollout, start.slice(60))
  await expectCount(1)
  expect(emit).toHaveBeenLastCalledWith(event, {
    threadId, turnId: 'turn-1', status: { type: 'active' }, activeTurnStartedAtMs: 1798027200000,
  })
  appendFileSync(rollout, row('response_item', { text: 'b'.repeat(650_000) }) + lifecycle('turn_aborted'))
  await expectCount(2)
  expect(emit).toHaveBeenLastCalledWith(event, { threadId, turnId: 'turn-1', status: { type: 'idle' } })
})

it('ignores locally owned turns through completion and releases all pending work', async () => {
  mkdirSync(directory, { recursive: true })
  const local = vi.fn(() => true)
  stop = watchExternalThreadEvents(home, emit, local, changed)
  writeFileSync(rollout, lifecycle('task_started') + row('event_msg', { type: 'user_message', message: 'local' }))
  await vi.waitFor(() => expect(local).toHaveBeenCalledWith(threadId, 'turn-1'))
  local.mockReturnValue(false)
  appendFileSync(rollout, row('event_msg', { type: 'agent_message', message: 'local' }))
  await delay(250)
  appendFileSync(rollout, lifecycle('task_complete'))
  await delay(250)
  expect(emit).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
  appendFileSync(rollout, lifecycle('task_started', 'external'))
  await expectCount(1)
  expect(emit).toHaveBeenLastCalledWith(event, {
    threadId, turnId: 'external', status: { type: 'active' }, activeTurnStartedAtMs: 1798027200000,
  })
  appendFileSync(rollout, row('event_msg', { type: 'agent_message', message: 'pending' }))
  stop()
  appendFileSync(rollout, lifecycle('task_started', 'after-close'))
  await delay(250)
  expect(emit).toHaveBeenCalledTimes(1)
  expect(changed).not.toHaveBeenCalled()
})

it('signals native mail from the existing local tail once without replaying its transcript', async () => {
  mkdirSync(directory, { recursive: true })
  const local = vi.fn(() => true)
  stop = watchExternalThreadEvents(home, emit, local, changed, inputReceived)
  writeFileSync(rollout, lifecycle('task_started', 'retry-B') + row('response_item', {
    type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Synthetic Goal context.' }],
    internal_chat_message_metadata_passthrough: { turn_id: 'retry-B', content_item_kinds: ['goal.internal_context'] },
  }))
  await vi.waitFor(() => expect(local).toHaveBeenCalledWith(threadId, 'retry-B'))
  expect(inputReceived).not.toHaveBeenCalled()

  appendFileSync(rollout, row('inter_agent_communication_metadata', { trigger_turn: false })
    + row('response_item', { type: 'agent_message', author: 'child', recipient: 'root', content: [] }))
  await vi.waitFor(() => expect(inputReceived.mock.calls).toEqual([[threadId, 'retry-B']]))
  appendFileSync(rollout, row('inter_agent_communication_metadata', { trigger_turn: false })
    + row('response_item', { type: 'agent_message', content: 'Synthetic second delivery.' })
    + row('event_msg', { type: 'agent_message', message: 'Normal assistant output.' }))
  await delay(250)
  expect(inputReceived).toHaveBeenCalledOnce()
  expect(emit).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
  expect(JSON.stringify(inputReceived.mock.calls)).not.toContain('Synthetic')
})

it.each([
  ['native metadata', 'inter_agent_communication_metadata', { trigger_turn: true }],
  ['legacy communication', 'inter_agent_communication', { sender: 'child', message: 'Synthetic mail.' }],
  ['standalone mail', 'response_item', { type: 'agent_message', content: [] }],
  ['classified mail', 'response_item', { type: 'message', role: 'assistant', content: [],
    internal_chat_message_metadata_passthrough: { turn_id: 'turn-1', content_item_kinds: ['multi_agent.inter_agent_message'] } }],
  ['ordinary input', 'response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Synthetic steer.' }] }],
  ['native user event', 'event_msg', { type: 'user_message', message: 'Synthetic steer.' }],
])('signals fresh %s with exact active ownership even without public activity changes', async (_name, type, payload) => {
  mkdirSync(directory, { recursive: true })
  const local = vi.fn(() => true)
  stop = watchExternalThreadEvents(home, emit, local, undefined, inputReceived)
  writeFileSync(rollout, lifecycle('task_started'))
  // The existing tail must have consumed the start before an undated append
  // can be distinguished from old prefill in an existing file.
  await vi.waitFor(() => expect(local).toHaveBeenCalledWith(threadId, 'turn-1'))
  appendFileSync(rollout, row(type, payload))
  await vi.waitFor(() => expect(inputReceived.mock.calls).toEqual([[threadId, 'turn-1']]))
  expect(emit).not.toHaveBeenCalled()
})

it('does not mistake Goal setup, assistant output, hidden records or foreign input for fresh mail', async () => {
  mkdirSync(directory, { recursive: true })
  const local = vi.fn(() => true)
  stop = watchExternalThreadEvents(home, emit, local, changed, inputReceived)
  writeFileSync(rollout, lifecycle('task_started'))
  await vi.waitFor(() => expect(local).toHaveBeenCalled())
  const classified = (kind: string) => row('response_item', { type: 'message', role: 'user',
    content: [{ type: 'input_text', text: 'Synthetic setup.' }],
    internal_chat_message_metadata_passthrough: { turn_id: 'turn-1', content_item_kinds: [kind] },
  })
  appendFileSync(rollout, ['goal.internal_context', 'agents_md.instructions', 'environments.environment_context'].map(classified).join('')
    + row('event_msg', { type: 'agent_message', message: 'Normal assistant output.' })
    + row('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Normal output.' }] })
    + row('inter_agent_communication_metadata', { trigger_turn: false, hidden: true })
    + row('inter_agent_communication_metadata', { trigger_turn: false, ephemeral: true })
    + row('inter_agent_communication_metadata', { trigger_turn: false, thread_id: 'other' })
    + row('inter_agent_communication_metadata', { trigger_turn: false, turn_id: 'other' })
    + row('response_item', { type: 'agent_message', hidden: true, content: [] })
    + row('response_item', { type: 'agent_message', content: [], internal_chat_message_metadata_passthrough: { turn_id: 'other' } })
    + row('inter_agent_communication_metadata', { trigger_turn: 'malformed' })
    + row('inter_agent_communication_metadata', null)
    + '{malformed input}\n')
  await delay(250)
  expect(inputReceived).not.toHaveBeenCalled()
  appendFileSync(rollout, row('inter_agent_communication_metadata', { trigger_turn: false }))
  await vi.waitFor(() => expect(inputReceived).toHaveBeenCalledExactlyOnceWith(threadId, 'turn-1'))
  expect(emit).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
})

it('does not replay initial historical mail and ignores input without a running turn', async () => {
  mkdirSync(directory, { recursive: true })
  const oldTimestamp = new Date(Date.now() - 60_000).toISOString()
  writeFileSync(rollout, lifecycle('task_started')
    + JSON.stringify({ type: 'inter_agent_communication_metadata', timestamp: oldTimestamp, payload: { trigger_turn: false } }) + '\n'
    + row('response_item', { type: 'agent_message', content: [] }))
  const local = vi.fn(() => true)
  stop = watchExternalThreadEvents(home, emit, local, changed, inputReceived)
  appendFileSync(rollout, JSON.stringify({ type: 'event_msg', timestamp: new Date().toISOString(),
    payload: { type: 'agent_message', message: 'Current public output settles the existing tail.' },
  }) + '\n')
  await vi.waitFor(() => expect(local).toHaveBeenCalled())
  expect(inputReceived).not.toHaveBeenCalled()
  appendFileSync(rollout, lifecycle('task_complete')
    + row('inter_agent_communication_metadata', { trigger_turn: false })
    + row('response_item', { type: 'agent_message', content: [] }))
  await delay(250)
  expect(inputReceived).not.toHaveBeenCalled()
  appendFileSync(rollout, lifecycle('task_started', 'next')
    + JSON.stringify({ type: 'inter_agent_communication_metadata', timestamp: oldTimestamp, payload: { trigger_turn: false } }) + '\n')
  await vi.waitFor(() => expect(local).toHaveBeenCalledWith(threadId, 'next'))
  expect(inputReceived).not.toHaveBeenCalled()
  appendFileSync(rollout, row('inter_agent_communication_metadata', { trigger_turn: false }))
  await vi.waitFor(() => expect(inputReceived).toHaveBeenCalledExactlyOnceWith(threadId, 'next'))
})

it('keeps competing input IDs for each owning turn in a single append and cancels queued delivery on stop', async () => {
  mkdirSync(directory, { recursive: true })
  const local = vi.fn(() => true)
  stop = watchExternalThreadEvents(home, emit, local, undefined, inputReceived)
  writeFileSync(rollout, lifecycle('task_started', 'B'))
  await vi.waitFor(() => expect(local).toHaveBeenCalledWith(threadId, 'B'))
  appendFileSync(rollout, row('inter_agent_communication_metadata', { trigger_turn: false })
    + lifecycle('task_complete', 'B') + lifecycle('task_started', 'C')
    + row('response_item', { type: 'agent_message', content: [] }))
  await vi.waitFor(() => expect(inputReceived.mock.calls).toEqual([[threadId, 'B'], [threadId, 'C']]))
  appendFileSync(rollout, lifecycle('task_started', 'after-stop')
    + row('inter_agent_communication_metadata', { trigger_turn: false }))
  stop()
  await delay(250)
  expect(inputReceived).toHaveBeenCalledTimes(2)
  expect(emit).not.toHaveBeenCalled()
})

it('reuses the one append read for mail notification without retaining or rereading message bodies', async () => {
  mkdirSync(directory, { recursive: true })
  const local = vi.fn(() => true)
  stop = watchExternalThreadEvents(home, emit, local, changed, inputReceived)
  writeFileSync(rollout, lifecycle('task_started'))
  await vi.waitFor(() => expect(local).toHaveBeenCalled())
  const file = await open(rollout, 'r')
  const read = vi.spyOn(file, 'read')
  const close = vi.spyOn(file, 'close')
  vi.mocked(open).mockResolvedValueOnce(file)
  const mail = row('inter_agent_communication_metadata', { trigger_turn: false })
    + row('response_item', { type: 'agent_message', content: 'Synthetic private mail body.' })
  appendFileSync(rollout, mail + row('event_msg', { type: 'agent_message_delta', delta: 'Synthetic output.' }).repeat(100))
  await vi.waitFor(() => expect(inputReceived).toHaveBeenCalledExactlyOnceWith(threadId, 'turn-1'))
  expect(read).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  await delay(200)
  expect(read).toHaveBeenCalledOnce()
  expect(emit).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
  expect(inputReceived.mock.calls[0]).toEqual([threadId, 'turn-1'])
})

it('signals committed public rows once per active batch, separately from lifecycle status', async () => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  writeFileSync(rollout, lifecycle('task_started')
    + row('event_msg', { type: 'user_message', message: 'private input' })
    + row('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'private reply' }] }))
  await expectCount(1)
  expect(changed.mock.calls).toEqual([[threadId, 'turn-1', []]])
  appendFileSync(rollout, row('event_msg', { type: 'agent_message_delta', delta: 'private' }).repeat(100)
    + row('event_msg', { type: 'agent_reasoning', text: 'private' })
    + row('event_msg', { type: 'exec_command_output_delta', delta: 'private' })
    + row('event_msg', { type: 'token_count' })
    + row('response_item', { type: 'reasoning', summary: ['private'] })
    + row('response_item', { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'private' }] })
    + row('event_msg', { type: 'agent_message', turn_id: 'old', message: 'stale' })
    + lifecycle('task_complete', 'old'))
  await delay(250)
  expect(changed).toHaveBeenCalledTimes(1)
  expect(emit).toHaveBeenCalledTimes(1)
  const output = Buffer.from(row('response_item', { type: 'function_call_output', call_id: 'call', output: '跨行' }))
  appendFileSync(rollout, output.subarray(0, output.indexOf('跨') + 1))
  await delay(250)
  expect(changed).toHaveBeenCalledTimes(1)
  appendFileSync(rollout, output.subarray(output.indexOf('跨') + 1))
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2))
  appendFileSync(rollout, row('event_msg', { type: 'mcp_tool_call_end', call_id: 'tool', result: 'private' }).repeat(20))
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(3))
  expect(changed.mock.calls).toEqual([
    [threadId, 'turn-1', []], [threadId, 'turn-1', ['call']], [threadId, 'turn-1', ['tool']],
  ])
  expect(emit).toHaveBeenCalledTimes(1)
  appendFileSync(rollout, row('event_msg', { type: 'agent_message', message: 'final' }) + lifecycle('task_complete'))
  await expectCount(2)
  expect(changed).toHaveBeenCalledTimes(3)
  expect(emit).toHaveBeenLastCalledWith(event, { threadId, turnId: 'turn-1', status: { type: 'idle' } })
})

it('streams identified public deltas in rollout order without scheduling reads for them', async () => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  writeFileSync(rollout, lifecycle('task_started')
    + row('event_msg', {
      type: 'agent_message_delta', turn_id: 'turn-1', item_id: 'answer', delta: 'Hel',
    }))
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1))
  expect(changed).toHaveBeenLastCalledWith(
    threadId,
    'turn-1',
    [{
      method: 'item/agentMessage/delta',
      params: { threadId, turnId: 'turn-1', itemId: 'answer', delta: 'Hel' },
    }],
  )

  appendFileSync(rollout,
    row('event_msg', { type: 'agent_message_delta', item_id: 'invalid id', delta: 'secret' })
    + row('event_msg', { type: 'agent_message_delta', item_id: 'other', delta: 'secret', hidden: true })
    + row('event_msg', { type: 'agent_message_delta', item_id: 'other', delta: 'secret', moderation: { display: { mode: 'hide' } } })
    + row('event_msg', { type: 'agent_message_delta', item_id: 'partial', delta: 'Part one', phase: 'partial_answer' })
    + row('event_msg', { type: 'agent_message_delta', item_id: 'unknown', delta: 'Text', phase: 'unrecognized' })
    + row('event_msg', {
      type: 'agent_message_delta', turn_id: 'turn-1', item_id: 'answer', delta: 'lo', phase: 'final_answer',
    })
    + row('event_msg', {
      type: 'exec_command_output_delta', turn_id: 'turn-1', call_id: 'command', delta: 'out',
    }))
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2))
  expect(changed).toHaveBeenLastCalledWith(
    threadId,
    'turn-1',
    [
      {
        method: 'item/agentMessage/delta',
        params: { threadId, turnId: 'turn-1', itemId: 'partial', delta: 'Part one', phase: 'partial_answer' },
      },
      {
        method: 'item/agentMessage/delta',
        params: { threadId, turnId: 'turn-1', itemId: 'unknown', delta: 'Text' },
      },
      {
        method: 'item/agentMessage/delta',
        params: { threadId, turnId: 'turn-1', itemId: 'answer', delta: 'lo', phase: 'final_answer' },
      },
      {
        method: 'item/commandExecution/outputDelta',
        params: { threadId, turnId: 'turn-1', itemId: 'command', delta: 'out' },
      },
    ],
  )
})

it('keeps transcript changes for consecutive turns in one append', async () => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  writeFileSync(rollout, lifecycle('task_started', 'turn-1'))
  await expectCount(1)

  appendFileSync(rollout,
    row('response_item', { type: 'function_call_output', turn_id: 'turn-1', call_id: 'first', output: 'one' })
    + lifecycle('task_complete', 'turn-1')
    + lifecycle('task_started', 'turn-2')
    + row('response_item', { type: 'function_call_output', turn_id: 'turn-2', call_id: 'second', output: 'two' }),
  )

  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2))
  expect(changed.mock.calls).toEqual([
    [threadId, 'turn-1', ['first']],
    [threadId, 'turn-2', ['second']],
  ])
  expect(emit).toHaveBeenLastCalledWith(event, {
    threadId, turnId: 'turn-2', status: { type: 'active' }, activeTurnStartedAtMs: 1798027200000,
  })
})

it('recognizes paginated command completions without exec events and coalesces a matching output', async () => {
  mkdirSync(directory, { recursive: true })
  const turnId = 'turn-1'
  const completed = (type: string, owner = threadId) => JSON.stringify({
    timestamp: new Date().toISOString(), ordinal: 13, type: 'event_msg',
    payload: {
      type: 'item_completed', thread_id: owner, turn_id: turnId,
      item: { type, id: 'call_fixture_exec', status: 'completed', aggregated_output: 'private result' },
      started_at_ms: Date.now(), completed_at_ms: Date.now(),
    },
  }) + '\n'
  const output = (id: string) => row('response_item', {
    type: 'function_call_output', call_id: 'call_fixture_exec', output: 'private result',
    internal_chat_message_metadata_passthrough: { turn_id: id },
  })
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  writeFileSync(rollout, lifecycle('task_started') + completed('CommandExecution'))
  await expectCount(1)
  expect(changed.mock.calls).toEqual([[threadId, turnId, ['call_fixture_exec']]])
  appendFileSync(rollout, completed('Reasoning') + completed('AgentMessage', 'different-thread') + output('different-turn')
    + row('event_msg', { type: 'task_complete', thread_id: 'different-thread', turn_id: turnId }))
  await delay(250)
  expect(changed).toHaveBeenCalledTimes(1)
  expect(emit).toHaveBeenCalledTimes(1)
  appendFileSync(rollout, completed('CommandExecution') + output(turnId))
  await vi.waitFor(() => expect(changed.mock.calls).toEqual(Array(2).fill([threadId, turnId, ['call_fixture_exec']])))
  appendFileSync(rollout, completed('AgentMessage') + lifecycle('task_complete'))
  await expectCount(2)
  expect(emit).toHaveBeenLastCalledWith(event, { threadId, turnId, status: { type: 'idle' } })
  expect(changed).toHaveBeenCalledTimes(2)
})

it('notifies only the owning external turn when a generated image item is committed', async () => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  const image = (turnId: string, owner = threadId) => row('event_msg', {
    type: 'item_completed', thread_id: owner, turn_id: turnId,
    item: { type: 'ImageGeneration', id: 'image-1', status: 'completed', saved_path: '/synthetic/only.png' },
  })
  writeFileSync(rollout, lifecycle('task_started') + image('old') + image('turn-1', 'other'))
  await expectCount(1)
  expect(changed).not.toHaveBeenCalled()
  appendFileSync(rollout, image('turn-1'))
  await vi.waitFor(() => expect(changed.mock.calls).toEqual([[threadId, 'turn-1', ['image-1']]]))
  appendFileSync(rollout, image('turn-1') + lifecycle('task_complete'))
  await expectCount(2)
  expect(changed).toHaveBeenCalledTimes(1)
})

it('refreshes the active turn when an image generation ends without explicit turn metadata', async () => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  writeFileSync(rollout, lifecycle('task_started') + row('event_msg', { type: 'image_generation_begin', call_id: 'failed' }))
  await expectCount(1)
  expect(changed).not.toHaveBeenCalled()
  appendFileSync(rollout, row('event_msg', {
    type: 'image_generation_end', call_id: 'failed', status: 'failed', result: '',
  }))
  await vi.waitFor(() => expect(changed.mock.calls).toEqual([[threadId, 'turn-1', ['failed']]]))
  appendFileSync(rollout, row('event_msg', {
    type: 'image_generation_end', call_id: 'generated', status: 'completed', result: 'x'.repeat(4_800_000),
    saved_path: '/fixture/output.png',
  }))
  await vi.waitFor(() => expect(changed.mock.calls).toEqual([
    [threadId, 'turn-1', ['failed']], [threadId, 'turn-1', ['generated']],
  ]))
  expect(emit).toHaveBeenCalledTimes(1)
})

it('keeps attribution after a multi-block image result and waits for a complete line', async () => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  writeFileSync(rollout, lifecycle('task_started'))
  await expectCount(1)
  const image = (turnId: string) => row('response_item', {
    type: 'image_generation_call', id: 'image-1', status: 'completed', result: 'x'.repeat(4_800_000),
    internal_chat_message_metadata_passthrough: { turn_id: turnId },
  })
  const complete = image('turn-1')
  appendFileSync(rollout, image('old') + complete.slice(0, -1))
  await delay(350)
  expect(changed).not.toHaveBeenCalled()
  appendFileSync(rollout, '\n' + row('event_msg', { type: 'token_count' }))
  await vi.waitFor(() => expect(changed.mock.calls).toEqual([[threadId, 'turn-1', ['image-1']]]))
  expect(emit).toHaveBeenCalledTimes(1)
})

it('waits for the owning tool image row to finish across appends and ignores private or unrelated data', async () => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  writeFileSync(rollout, lifecycle('task_started'))
  await expectCount(1)
  const image = { type: 'input_image', image_url: 'data:image/png;base64,' + 'A'.repeat(4_500_000) }
  const output = (turnId: string, block = image) => row('response_item', {
    type: 'function_call_output', call_id: 'call', output: [block],
    internal_chat_message_metadata_passthrough: { turn_id: turnId },
  })
  const complete = output('turn-1')
  appendFileSync(rollout, output('stale') + output('turn-1', { ...image, type: 'reasoning' })
    + row('response_item', { type: 'reasoning', output: [image] })
    + row('event_msg', { type: 'item_completed', item: { type: 'FunctionCallOutput', hidden: true, output: [image] } })
    + complete.slice(0, -50_000))
  await delay(350)
  expect(changed).not.toHaveBeenCalled()
  appendFileSync(rollout, complete.slice(-50_000, -1))
  await delay(250)
  expect(changed).not.toHaveBeenCalled()
  appendFileSync(rollout, '\n' + row('event_msg', { type: 'token_count' }))
  await vi.waitFor(() => expect(changed.mock.calls).toEqual([[threadId, 'turn-1', ['call']]]))
  expect(emit).toHaveBeenCalledTimes(1)
})

it('signals committed oversized dynamic, function and MCP images without emitting the content', async () => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  writeFileSync(rollout, lifecycle('task_started'))
  await expectCount(1)
  const data = 'A'.repeat(4_500_000)
  const imageUrl = 'data:image/webp;base64,' + data
  const result = { content: [{ type: 'image', data, mimeType: 'image/webp' }] }
  const completed = (item: unknown, owner = threadId) => row('event_msg', {
    type: 'item_completed', turn_id: 'turn-1', item, thread_id: owner,
  })
  const dynamic = { type: 'DynamicToolCall', tool: 'imagegen', contentItems: [{ type: 'inputImage', imageUrl }] }
  appendFileSync(rollout, completed(dynamic, 'other') + completed({ type: 'Unknown', result })
    + completed({ type: 'McpToolCall', result: { content: [{ type: 'audio', data, mimeType: 'audio/wav' }] } }))
  await delay(300)
  expect(changed).not.toHaveBeenCalled()
  const records = [
    completed(dynamic),
    completed({ type: 'FunctionCallOutput', name: 'imagegen', output: [{ type: 'input_image', image_url: imageUrl }] }),
    completed({ type: 'McpToolCall', tool: 'generate_image', result }),
    row('event_msg', { type: 'mcp_tool_call_end', result: { Ok: { content: [
      { type: 'image', mimeType: 'image/png', data: data.slice(0, 2_350_000) },
      ...result.content,
    ] } } }),
  ]
  for (const [index, line] of records.entries()) {
    appendFileSync(rollout, line)
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(index + 1))
  }
  expect(changed.mock.calls).toEqual(Array(records.length).fill([threadId, 'turn-1', []]))
  expect(emit).toHaveBeenCalledTimes(1)
})

it('uses an existing running turn on the first append without replaying previous content', async () => {
  mkdirSync(directory, { recursive: true })
  const running = row('event_msg', { type: 'task_started', turn_id: 'running', started_at: Date.now() - 60_000 })
  const previous = row('event_msg', { type: 'agent_message', message: 'already present' })
  writeFileSync(rollout, running + previous)
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  appendFileSync(rollout, row('event_msg', { type: 'token_count' }))
  await delay(250)
  expect(changed).not.toHaveBeenCalled()
  stop()
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  appendFileSync(rollout, row('response_item', { type: 'function_call', name: 'exec_command', call_id: 'new' }))
  await vi.waitFor(() => expect(changed.mock.calls).toEqual([[threadId, 'running', ['new']]]))
})

it('recognizes fresh timestamped text before metadata and discards changes on turn switch or truncation', async () => {
  mkdirSync(directory, { recursive: true })
  writeFileSync(rollout, row('event_msg', { type: 'task_started', turn_id: 'running' }))
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  const payload = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'recent' }] }
  appendFileSync(rollout, JSON.stringify({ type: 'response_item', timestamp: new Date().toISOString(), payload })
    + '\n' + row('event_msg', { type: 'token_count' }))
  await expectCount(1)
  expect(changed.mock.calls).toEqual([[threadId, 'running', []]])
  appendFileSync(rollout, row('response_item', payload) + lifecycle('task_complete', 'running') + lifecycle('task_started', 'next'))
  await expectCount(2)
  expect(emit.mock.lastCall?.[1]).toMatchObject({ turnId: 'next', status: { type: 'active' } })
  expect(changed).toHaveBeenCalledTimes(1)
  writeFileSync(rollout, row('response_item', payload))
  await delay(250)
  expect(changed).toHaveBeenCalledTimes(1)
  appendFileSync(rollout, lifecycle('task_started', 'another') + row('response_item', payload))
  await expectCount(3)
  expect(changed).toHaveBeenLastCalledWith(threadId, 'another', [])
})

it('uses a bounded tail context for a running turn whose start is outside the initial window', async () => {
  mkdirSync(directory, { recursive: true })
  const timestamp = Date.now() - 60_000
  writeFileSync(rollout, row('event_msg', { type: 'turn_started', turn_id: 'running', started_at: timestamp })
    + row('response_item', { type: 'reasoning', content: 'x'.repeat(5_000_000) })
    + row('turn_context', { turn_id: 'running' })
    + row('event_msg', { type: 'agent_message', message: 'previous' }))
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  const payload = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'recent' }] }
  appendFileSync(rollout, JSON.stringify({ type: 'response_item', timestamp: new Date().toISOString(), payload })
    + '\n' + row('event_msg', { type: 'token_count' }))
  await vi.waitFor(() => expect(changed.mock.calls).toEqual([[threadId, 'running', []]]))
  expect(emit).not.toHaveBeenCalled()
  appendFileSync(rollout, row('event_msg', { type: 'agent_message', turn_id: 'other', message: 'late' }))
  await delay(250)
  expect(changed).toHaveBeenCalledTimes(1)
  appendFileSync(rollout, row('response_item', { type: 'function_call_output', call_id: 'call', output: 'complete' }))
  await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2))
  appendFileSync(rollout, row('response_item', payload) + lifecycle('task_complete', 'running'))
  await expectCount(1)
  expect(emit).toHaveBeenLastCalledWith(event, { threadId, turnId: 'running', status: { type: 'idle' } })
  expect(changed).toHaveBeenCalledTimes(2)
})

it('requires a trustworthy turn id when the initial window contains no start or context', async () => {
  mkdirSync(directory, { recursive: true })
  writeFileSync(rollout, lifecycle('task_started', 'earlier')
    + row('response_item', { type: 'reasoning', content: 'x'.repeat(5_000_000) }))
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  appendFileSync(rollout, row('event_msg', { type: 'agent_message', message: 'unattributed' }))
  await delay(250)
  expect(changed).not.toHaveBeenCalled()
  appendFileSync(rollout, row('event_msg', { type: 'exec_command_end', turn_id: 'running', call_id: 'command' }))
  await vi.waitFor(() => expect(changed.mock.calls).toEqual([[threadId, 'running', ['command']]]))
  expect(emit).not.toHaveBeenCalled()
  appendFileSync(rollout, lifecycle('turn_aborted', 'running')
    + row('event_msg', { type: 'exec_command_end', turn_id: 'running', call_id: 'late' }))
  await expectCount(1)
  expect(changed).toHaveBeenCalledTimes(1)
})

it('signals 0.179 public responses and collaboration events, without sending raw records or reviving stale status', async () => {
  mkdirSync(directory, { recursive: true })
  const started = Date.now() - 7 * 60 * 60 * 1000
  writeFileSync(rollout, row('event_msg', { type: 'task_started', turn_id: 'long', started_at: started }))
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  appendFileSync(rollout, row('response_item', { type: 'configuration_update', reasoning: 'private' })
    + row('response_item', { type: 'additional_tools', tools: ['private'] })
    + row('response_item', { type: 'compaction', encrypted_content: 'private' })
    + row('event_msg', { type: 'item_completed', item: { type: 'Reasoning', content: 'private' } }))
  await delay(250)
  expect(changed).not.toHaveBeenCalled()
  const records = [
    ...['tool_search_call', 'tool_search_output', 'image_generation_call', 'agent_message', 'context_compaction']
      .map(type => row('response_item', { type, id: 'item' })),
    row('event_msg', { type: 'collab_agent_spawn_end', call_id: 'tool' }),
    row('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', text: 'private' } }),
  ]
  for (const [index, record] of records.entries()) {
    appendFileSync(rollout, record)
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(index + 1))
  }
  expect(changed.mock.calls).toEqual([
    ...Array(5).fill([threadId, 'long', ['item']]), [threadId, 'long', ['tool']], [threadId, 'long', []],
  ])
  expect(emit).not.toHaveBeenCalled()
})

it('ignores old completions without timestamps and old timestamped public lines on a first read', async () => {
  mkdirSync(directory, { recursive: true })
  writeFileSync(rollout, lifecycle('task_complete', 'old'))
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  appendFileSync(rollout, row('event_msg', { type: 'token_count' }))
  await delay(250)
  expect(emit).not.toHaveBeenCalled()
  stop()
  writeFileSync(rollout, row('event_msg', { type: 'task_started', turn_id: 'running' }))
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  const payload = { type: 'agent_message', message: 'history' }
  appendFileSync(rollout, JSON.stringify({ type: 'event_msg', timestamp: Date.now() - 60_000, payload }) + '\n')
  await delay(250)
  expect(changed).not.toHaveBeenCalled()
})

it('observes a terminal record between large rows and skips the incomplete oversized line', async () => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  writeFileSync(rollout, lifecycle('task_started'))
  await expectCount(1)
  const large = row('response_item', { type: 'reasoning', content: 'x'.repeat(600_000) })
  appendFileSync(rollout, large + row('event_msg', { type: 'agent_message', message: 'final' })
    + lifecycle('task_complete') + large + 'x'.repeat(4_500_000))
  await expectCount(2)
  expect(emit).toHaveBeenLastCalledWith(event, { threadId, turnId: 'turn-1', status: { type: 'idle' } })
  expect(changed).not.toHaveBeenCalled()
  appendFileSync(rollout, lifecycle('task_started', 'not-a-line') + lifecycle('task_started', 'next')
    + row('response_item', { type: 'custom_tool_call', name: 'apply_patch', call_id: 'new' }))
  await expectCount(3)
  expect(changed.mock.calls).toEqual([[threadId, 'next', ['new']]])
})

it('reads valid public rows after more than 4 MiB in a single append', async () => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit, undefined, changed)
  writeFileSync(rollout, lifecycle('task_started'))
  await expectCount(1)

  const oversizedNonPublic = row('response_item', { type: 'reasoning', content: 'x'.repeat(4 * 1024 * 1024 + 128 * 1024) })
  appendFileSync(rollout,
    oversizedNonPublic
    + row('event_msg', {
      type: 'item_completed', turn_id: 'turn-1',
      item: { type: 'CommandExecution', id: 'after-large-row', status: 'completed' },
    }),
  )

  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(threadId, 'turn-1', ['after-large-row']))
  expect(emit).toHaveBeenCalledTimes(1)
})

it('stops after the in-flight block, closes the file and suppresses pending notifications', async () => {
  mkdirSync(directory, { recursive: true })
  writeFileSync(rollout, '')
  const file = await open(rollout, 'r')
  const original = file.read.bind(file)
  const read = vi.spyOn(file, 'read').mockImplementationOnce(async (...args) => {
    const result = await original(...args)
    stop()
    return result
  })
  const close = vi.spyOn(file, 'close')
  vi.mocked(open).mockResolvedValueOnce(file)
  stop = watchExternalThreadEvents(home, emit, undefined, changed, inputReceived)
  appendFileSync(rollout, row('event_msg', { type: 'task_started', turn_id: 'running' })
    + row('inter_agent_communication_metadata', { trigger_turn: false })
    + row('event_msg', { type: 'agent_message', message: 'ready' })
    + row('response_item', { type: 'reasoning', content: 'x'.repeat(2_000_000) }))
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(read).toHaveBeenCalledOnce()
  expect(emit).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
  expect(inputReceived).not.toHaveBeenCalled()
})

it('ignores historical completions when unrelated metadata changes, then publishes the next external turn', async () => {
  mkdirSync(directory, { recursive: true })
  writeFileSync(rollout, row('event_msg', { type: 'task_complete', turn_id: 'old', completed_at: 123 }))
  stop = watchExternalThreadEvents(home, emit)
  appendFileSync(rollout, row('event_msg', { type: 'token_count' }))
  await delay(250)
  expect(emit).not.toHaveBeenCalled()
  appendFileSync(rollout, lifecycle('task_started'))
  await expectCount(1)
  appendFileSync(rollout, row('turn_context', { turn_id: 'turn-1', effort: 'persistent' }))
  await expectCount(2)
  expect(emit).toHaveBeenLastCalledWith(event, {
    threadId, turnId: 'turn-1', status: { type: 'active' },
    activeTurnStartedAtMs: 1798027200000, activeTurnReasoningEffort: 'persistent',
  })
  appendFileSync(rollout, lifecycle('task_failed'))
  await expectCount(3)
  expect(emit).toHaveBeenLastCalledWith(event, { threadId, turnId: 'turn-1', status: { type: 'systemError' } })
})

it('does not inspect unrelated folders or follow symlinked rollouts', async () => {
  mkdirSync(directory, { recursive: true })
  stop = watchExternalThreadEvents(home, emit)
  const unrelated = join(home, 'rollout-elsewhere.jsonl')
  writeFileSync(unrelated, lifecycle('task_started'))
  writeFileSync(join(directory, 'not-a-rollout.jsonl'), lifecycle('task_started'))
  if (process.platform !== 'win32') symlinkSync(unrelated, rollout)
  await delay(250)
  expect(emit).not.toHaveBeenCalled()
})
