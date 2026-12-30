import { appendFile, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { captureNativeGoalRetryCheckpoint, hasNativeGoalRetryStarted, isNativeGoalRetryTurn } from './goalRetryTurnAttribution'

type Row = Record<string, any>
const homes: string[] = []
const threadId = 'synthetic-thread'
const turnId = 'B'
const header = () => ({ type: 'session_meta', payload: { id: threadId } })
const start = (): Row => ({ type: 'event_msg', payload: {
  type: 'task_started', turn_id: turnId, root_turn_id: turnId,
  turn_attribution: { turn_id: turnId, turn_trigger: 'goal', root_turn_id: turnId, parent_turn_id: null, initiating_agent_path: null },
} })
const goal = (): Row => ({ type: 'response_item', payload: {
  type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Synthetic context body, never returned.' }],
  internal_chat_message_metadata_passthrough: {
    turn_id: turnId, content_item_kinds: ['goal.internal_context'],
    content_item_metadata: [{ provenance: { type: 'harness', hook: false } }],
  },
} })
const output = () => ({ type: 'response_item', payload: {
  type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Synthetic answer.' }],
} })
const terminal = (): Row => ({ type: 'event_msg', payload: { type: 'task_complete', turn_id: turnId, root_turn_id: turnId } })
const complete = () => [start(), goal(), output(), terminal()]
const encoded = (rows: unknown[]) => rows.map(value => JSON.stringify(value) + '\n').join('')
async function fixture(rows = complete()): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'codes-native-goal-reader-'))
  homes.push(home)
  const path = join(home, 'rollout.jsonl')
  await writeFile(path, encoded([header(), ...rows]))
  return path
}
afterEach(async () => { await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true }))) })

describe('native Goal turn provenance', () => {
  it('confirms a completed native continuation using structured attribution without reading context text', async () => {
    const path = await fixture()
    expect(await isNativeGoalRetryTurn(path, threadId, turnId)).toBe(true)
    expect(await isNativeGoalRetryTurn(path, threadId, 'different')).toBe(false)
  })

  it('accepts a failed retry completion and an omitted inner root', async () => {
    const rows = complete()
    rows[0]!.payload.turn_attribution.root_turn_id = null
    rows[3]!.payload.error = { message: 'Synthetic capacity failure' }
    expect(await isNativeGoalRetryTurn(await fixture(rows), threadId, turnId)).toBe(true)
  })

  it('accepts native wire aliases and unrelated earlier history', async () => {
    const rows = complete()
    rows[0]!.payload.type = 'turn_started'
    rows[3]!.payload.type = 'turn_complete'
    const previous = { type: 'event_msg', payload: { type: 'task_started', turn_id: 'A' } }
    expect(await isNativeGoalRetryTurn(await fixture([previous, ...rows]), threadId, turnId)).toBe(true)
  })

  it('permits exact classified AGENTS/environment setup and developer setup before the Goal input', async () => {
    const setup = goal()
    setup.payload.content = [{ type: 'input_text', text: 'Synthetic instructions.' }, { type: 'input_text', text: 'Synthetic environment.' }]
    setup.payload.internal_chat_message_metadata_passthrough.content_item_kinds = ['agents_md.instructions', 'environments.environment_context']
    setup.payload.internal_chat_message_metadata_passthrough.content_item_metadata = [
      { provenance: { type: 'agents_md' } }, { provenance: { type: 'harness', hook: false } },
    ]
    const developer = goal()
    developer.payload.role = 'developer'
    developer.payload.internal_chat_message_metadata_passthrough.content_item_kinds = ['developer_instructions.instructions']
    developer.payload.internal_chat_message_metadata_passthrough.content_item_metadata = [{ provenance: { type: 'developer_instructions', from_additional_requirements: false } }]
    expect(await isNativeGoalRetryTurn(await fixture([
      start(), { type: 'world_state', payload: { synthetic: true } },
      { type: 'turn_context', payload: { turn_id: turnId } }, developer, setup, goal(), terminal(),
    ]), threadId, turnId)).toBe(true)
  })

  const mutations: Array<[string, (rows: Row[]) => void]> = [
    ['composer trigger', rows => { rows[0]!.payload.turn_attribution.turn_trigger = 'composer' }],
    ['missing native attribution', rows => { delete rows[0]!.payload.turn_attribution }],
    ['wrong attribution turn', rows => { rows[0]!.payload.turn_attribution.turn_id = 'A' }],
    ['inherited outer root', rows => { rows[0]!.payload.root_turn_id = 'A' }],
    ['missing outer root', rows => { delete rows[0]!.payload.root_turn_id }],
    ['inherited inner root', rows => { rows[0]!.payload.turn_attribution.root_turn_id = 'A' }],
    ['parent turn lineage', rows => { rows[0]!.payload.turn_attribution.parent_turn_id = 'A' }],
    ['agent wake lineage', rows => { rows[0]!.payload.turn_attribution.initiating_agent_path = ['child'] }],
    ['client request lineage', rows => { rows[0]!.payload.client_turn_id = 'client' }],
    ['spoofed user wrapper', rows => { delete rows[1]!.payload.internal_chat_message_metadata_passthrough }],
    ['wrong input turn', rows => { rows[1]!.payload.internal_chat_message_metadata_passthrough.turn_id = 'A' }],
    ['ordinary user provenance', rows => { rows[1]!.payload.internal_chat_message_metadata_passthrough.content_item_metadata[0].provenance.type = 'user' }],
    ['hook provenance', rows => { rows[1]!.payload.internal_chat_message_metadata_passthrough.content_item_metadata[0].provenance.hook = true }],
    ['incomplete harness source', rows => { delete rows[1]!.payload.internal_chat_message_metadata_passthrough.content_item_metadata[0].provenance.hook }],
    ['unaligned kinds', rows => { rows[1]!.payload.internal_chat_message_metadata_passthrough.content_item_kinds.push('goal.internal_context') }],
    ['unaligned provenance', rows => { rows[1]!.payload.internal_chat_message_metadata_passthrough.content_item_metadata = [] }],
    ['empty input', rows => { rows[1]!.payload.content = [] }],
    ['unknown starting input', rows => { rows[1]!.payload.internal_chat_message_metadata_passthrough.content_item_kinds[0] = 'unknown' }],
    ['mail inheriting goal trigger', rows => { rows[1]!.payload.role = 'assistant'; rows[1]!.payload.internal_chat_message_metadata_passthrough.content_item_kinds[0] = 'multi_agent.inter_agent_message' }],
    ['raw agent mail', rows => { rows[1] = { type: 'response_item', payload: { type: 'agent_message', author: 'child', recipient: 'root', content: [] } } }],
    ['public user event', rows => { rows.splice(2, 0, { type: 'event_msg', payload: { type: 'user_message', message: 'Synthetic steer' } }) }],
    ['mail record', rows => { rows.splice(2, 0, { type: 'inter_agent_communication', payload: { synthetic: true } }) }],
    ['unknown in-turn record', rows => { rows.splice(2, 0, { type: 'unknown', payload: {} }) }],
    ['output preceding initial Goal input', rows => { rows.splice(1, 0, output()) }],
    ['duplicated goal input', rows => { rows.splice(2, 0, goal()) }],
    ['duplicated start', rows => { rows.splice(2, 0, start()) }],
    ['competing native start', rows => { rows.splice(2, 0, { type: 'event_msg', payload: { type: 'task_started', turn_id: 'C' } }) }],
    ['wrong completion turn', rows => { rows[3]!.payload.turn_id = 'C' }],
    ['wrong completion root', rows => { rows[3]!.payload.root_turn_id = 'A' }],
    ['missing completion', rows => { rows.pop() }],
    ['aborted turn', rows => { rows[3]!.payload.type = 'turn_aborted' }],
    ['hidden input', rows => { rows[1]!.hidden = true }],
    ['ephemeral start', rows => { rows[0]!.payload.ephemeral = true }],
  ]
  it.each(mutations)('keeps errors visible for %s', async (_name, mutate) => {
    const rows = complete()
    mutate(rows)
    expect(await isNativeGoalRetryTurn(await fixture(rows), threadId, turnId)).toBe(false)
  })

  it('rejects malformed/incomplete rows, unrelated sessions and nonlocal paths', async () => {
    const path = await fixture()
    expect(await isNativeGoalRetryTurn(path, 'different-thread', turnId)).toBe(false)
    expect(await isNativeGoalRetryTurn('relative.jsonl', threadId, turnId)).toBe(false)
    expect(await isNativeGoalRetryTurn(path, threadId, '../turn')).toBe(false)
    await appendFile(path, '{')
    expect(await isNativeGoalRetryTurn(path, threadId, turnId)).toBe(false)
    await writeFile(path, encoded([header(), start()]) + '{broken}\n' + encoded([goal(), terminal()]))
    expect(await isNativeGoalRetryTurn(path, threadId, turnId)).toBe(false)
  })

  it('rejects symlinks, missing paths and invalid session headers', async () => {
    const path = await fixture()
    const link = path.replace('rollout.jsonl', 'link.jsonl')
    await symlink(path, link)
    expect(await captureNativeGoalRetryCheckpoint(link, threadId)).toBeUndefined()
    expect(await isNativeGoalRetryTurn(link, threadId, turnId)).toBe(false)
    expect(await isNativeGoalRetryTurn(path + '.missing.jsonl', threadId, turnId)).toBe(false)
    await writeFile(path, encoded([{ type: 'session_meta', payload: { id: threadId }, hidden: true }, ...complete()]))
    expect(await isNativeGoalRetryTurn(path, threadId, turnId)).toBe(false)
  })

  it('captures a pre-activation boundary and confirms a short complete append', async () => {
    const path = await fixture([])
    const checkpoint = await captureNativeGoalRetryCheckpoint(path, threadId)
    expect(checkpoint).toMatchObject({ path, threadId })
    await appendFile(path, encoded(complete()))
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, checkpoint)).toBe(true)
  })

  it('retains completed B provenance when native C has already started', async () => {
    const continuation = { type: 'event_msg', payload: { type: 'task_started', turn_id: 'C' } }
    const path = await fixture([...complete(), continuation])
    expect(await isNativeGoalRetryTurn(path, threadId, turnId)).toBe(true)
    await writeFile(path, encoded([header()]))
    const checkpoint = await captureNativeGoalRetryCheckpoint(path, threadId)
    await appendFile(path, encoded([...complete(), continuation]))
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, checkpoint)).toBe(true)
    expect(await isNativeGoalRetryTurn(path, threadId, 'C', checkpoint)).toBe(false)
  })

  it.each([
    { type: 'CollabAgentToolCall' }, { type: 'SubAgentActivity' },
    { type: 'Extension', kind: 'clock.sleep' }, { type: 'Extension', kind: 'image_gen.generation' },
    { type: 'Extension', kind: 'web.search' },
  ])('permits sourced native output tool kind $type $kind', async item => {
    const path = await fixture([start(), goal(), { type: 'event_msg', payload: {
      type: 'item_completed', turn_id: turnId, thread_id: threadId, item,
    } }, terminal()])
    expect(await isNativeGoalRetryTurn(path, threadId, turnId)).toBe(true)
  })

  it.each([{ type: 'UserMessage' }, { type: 'HookPrompt' }, { type: 'Extension', kind: 'unknown.input' }])(
    'rejects non-output public item $type $kind', async item => {
      const path = await fixture([start(), goal(), { type: 'event_msg', payload: {
        type: 'item_completed', turn_id: turnId, thread_id: threadId, item,
      } }, terminal()])
      expect(await isNativeGoalRetryTurn(path, threadId, turnId)).toBe(false)
    },
  )

  it('uses bounded checkpoint windows for a long turn with large tool output', async () => {
    const path = await fixture([])
    const checkpoint = await captureNativeGoalRetryCheckpoint(path, threadId)
    expect(checkpoint).toBeDefined()
    const chunks = Array.from({ length: 48 }, () => ({ type: 'event_msg', payload: {
      type: 'exec_command_output_delta', turn_id: turnId, delta: 'x'.repeat(64 * 1024),
    } }))
    await appendFile(path, encoded([start(), goal(), ...chunks, terminal()]))
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, checkpoint)).toBe(true)
    expect(await isNativeGoalRetryTurn(path, threadId, turnId)).toBe(false)
    await appendFile(path, encoded([{ type: 'event_msg', payload: { type: 'task_started', turn_id: 'C' } }]))
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, checkpoint)).toBe(true)
  })

  it('does not mistake a large startup context or missing long terminal for a proven input', async () => {
    const path = await fixture([])
    const checkpoint = await captureNativeGoalRetryCheckpoint(path, threadId)
    await appendFile(path, encoded([start(), { type: 'turn_context', payload: { synthetic: 'x'.repeat(3 * 1024 * 1024) } }, goal(), terminal()]))
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, checkpoint)).toBe(false)
    await writeFile(path, encoded([header()]))
    const next = await captureNativeGoalRetryCheckpoint(path, threadId)
    await appendFile(path, encoded([start(), goal(), { type: 'response_item', payload: { type: 'function_call_output', output: 'x'.repeat(3 * 1024 * 1024) } }]))
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, next)).toBe(false)
  })

  it('rejects replaced/truncated files and checkpoint identity mismatches', async () => {
    const path = await fixture([])
    const checkpoint = await captureNativeGoalRetryCheckpoint(path, threadId)
    expect(checkpoint).toBeDefined()
    await appendFile(path, encoded(complete()))
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, { ...checkpoint!, threadId: 'other' })).toBe(false)
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, { ...checkpoint!, offset: 2 })).toBe(false)
    await rename(path, path + '.old')
    await writeFile(path, encoded([header(), ...complete()]))
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, checkpoint)).toBe(false)
    await writeFile(path, encoded([header()]))
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, checkpoint)).toBe(false)
  })
})

describe('temporary native Goal startup evidence', () => {
  async function activeFixture(records: Row[]) {
    const path = await fixture([])
    const checkpoint = await captureNativeGoalRetryCheckpoint(path, threadId)
    await appendFile(path, encoded(records))
    return { path, checkpoint }
  }

  it('confirms exact in-progress native startup without claiming final recovery', async () => {
    const { path, checkpoint } = await activeFixture([start(), goal()])
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint)).toBe(true)
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, checkpoint)).toBe(false)
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, undefined)).toBe(false)
  })

  it('does not require model output for immediate provider failure', async () => {
    const { path, checkpoint } = await activeFixture([start(), goal(), { type: 'event_msg', payload: {
      type: 'error', message: 'Synthetic provider capacity error.',
    } }])
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint)).toBe(true)
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, checkpoint)).toBe(false)
  })

  it('waits for the Goal input and safely ignores only an unfinished trailing append', async () => {
    const { path, checkpoint } = await activeFixture([start()])
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint)).toBe(false)
    const text = JSON.stringify(goal())
    await appendFile(path, text.slice(0, -1))
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint)).toBe(false)
    await appendFile(path, '}\n')
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint)).toBe(true)
    await appendFile(path, '{unfinished')
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint)).toBe(true)
    expect(await isNativeGoalRetryTurn(path, threadId, turnId, checkpoint)).toBe(false)
    await appendFile(path, '}\n')
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint)).toBe(false)
  })

  it('permits only explicitly sourced startup context before native Goal input', async () => {
    const environment = goal()
    environment.payload.internal_chat_message_metadata_passthrough.content_item_kinds = ['environments.environment_context']
    const { path, checkpoint } = await activeFixture([
      start(), { type: 'turn_context', payload: { turn_id: turnId } }, environment, goal(),
    ])
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint)).toBe(true)
  })

  it.each([
    ['ordinary user input', (records: Row[]) => { records.push({ type: 'event_msg', payload: { type: 'user_message', message: 'Synthetic steer' } }) }],
    ['mail inheriting goal trigger', (records: Row[]) => { records[1]!.payload.role = 'assistant'; records[1]!.payload.internal_chat_message_metadata_passthrough.content_item_kinds = ['multi_agent.inter_agent_message'] }],
    ['mail record after startup', (records: Row[]) => { records.push({ type: 'inter_agent_communication', payload: { synthetic: true } }) }],
    ['inherited root', (records: Row[]) => { records[0]!.payload.turn_attribution.root_turn_id = 'A' }],
    ['parent lineage', (records: Row[]) => { records[0]!.payload.turn_attribution.parent_turn_id = 'A' }],
    ['initiating agent', (records: Row[]) => { records[0]!.payload.turn_attribution.initiating_agent_path = ['child'] }],
    ['wrong input turn', (records: Row[]) => { records[1]!.payload.internal_chat_message_metadata_passthrough.turn_id = 'A' }],
    ['user-provided Goal wrapper', (records: Row[]) => { records[1]!.payload.internal_chat_message_metadata_passthrough.content_item_metadata[0].provenance.type = 'user' }],
    ['competing earlier turn', (records: Row[]) => { records.unshift({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'C' } }) }],
  ] as const)('refuses temporary coverage for %s', async (_name, mutate) => {
    const records = [start(), goal()]
    mutate(records)
    const { path, checkpoint } = await activeFixture(records)
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint)).toBe(false)
  })

  it('rejects mismatched checkpoint/session/file identity and truncation', async () => {
    const { path, checkpoint } = await activeFixture([start(), goal()])
    expect(checkpoint).toBeDefined()
    expect(await hasNativeGoalRetryStarted(path, 'another-thread', turnId, checkpoint)).toBe(false)
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, { ...checkpoint!, offset: 2 })).toBe(false)
    await rename(path, path + '.old')
    await writeFile(path, encoded([header(), start(), goal()]))
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint)).toBe(false)
    await writeFile(path, encoded([header()]))
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint)).toBe(false)
  })

  it('bounds initial provenance reading without accepting an incomplete oversized input', async () => {
    const largeGoal = goal()
    largeGoal.payload.content[0].text = 'x'.repeat(2 * 1024 * 1024)
    const { path, checkpoint } = await activeFixture([start(), largeGoal])
    expect(await hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint)).toBe(false)
  })
})
