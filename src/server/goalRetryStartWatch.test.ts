import { appendFile, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureNativeGoalRetryCheckpoint, type NativeGoalRetryCheckpoint } from './goalRetryTurnAttribution'
import { watchNativeGoalRetryStart } from './goalRetryStartWatch'

vi.mock('node:fs/promises', { spy: true })

type Row = Record<string, any>
const threadId = 'watch-thread'
const turnId = 'B'
const homes: string[] = []
const header: Row = { type: 'session_meta', payload: { id: threadId } }
const start = (id = turnId): Row => ({ type: 'event_msg', payload: {
  type: 'task_started', turn_id: id, root_turn_id: id,
  turn_attribution: { turn_id: id, turn_trigger: 'goal', root_turn_id: id, parent_turn_id: null,
    initiating_agent_path: null, client_turn_id: null },
} })
const goal = (id = turnId): Row => ({ type: 'response_item', payload: {
  type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Synthetic secret, never returned.' }],
  internal_chat_message_metadata_passthrough: {
    turn_id: id, content_item_kinds: ['goal.internal_context'],
    content_item_metadata: [{ provenance: { type: 'harness', hook: false } }],
  },
} })
const encoded = (rows: Row[]) => rows.map(row => JSON.stringify(row) + '\n').join('')
const settle = (duration = 40) => new Promise(resolve => setTimeout(resolve, duration))

async function fixture(): Promise<{ path: string; checkpoint: NativeGoalRetryCheckpoint }> {
  const home = await mkdtemp(join(tmpdir(), 'codes-native-goal-start-watch-'))
  homes.push(home)
  const path = join(home, 'rollout.jsonl')
  await writeFile(path, encoded([header]))
  const checkpoint = await captureNativeGoalRetryCheckpoint(path, threadId)
  if (!checkpoint) throw new Error('Could not capture the synthetic native rollout boundary')
  return { path, checkpoint }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })))
})

describe('event-driven native Goal startup observation', () => {
  it('detects an append made immediately after synchronous watcher installation', async () => {
    const f = await fixture()
    let resolved!: (id: string) => void
    const observed = new Promise<string>(resolve => { resolved = resolve })
    const stops: Array<() => void> = []
    stops.push(watchNativeGoalRetryStart(f.checkpoint, resolved, { timeoutMs: 800 }))
    await appendFile(f.path, encoded([start(), { type: 'turn_context', payload: { turn_id: turnId } }, goal()]))
    await expect(observed).resolves.toBe(turnId)
    for (const stop of stops) stop()
  })

  it('waits for a fragmented complete Goal row and ignores the unfinished line', async () => {
    const f = await fixture()
    let count = 0
    let resolve!: (id: string) => void
    const observed = new Promise<string>(accept => { resolve = accept })
    const stop = watchNativeGoalRetryStart(f.checkpoint, id => { count += 1; resolve(id) }, { timeoutMs: 800 })
    const initial = encoded([start()]) + JSON.stringify(goal()).slice(0, -1)
    await appendFile(f.path, initial)
    await settle()
    expect(count).toBe(0)
    await appendFile(f.path, '}\n')
    await expect(observed).resolves.toBe(turnId)
    await appendFile(f.path, encoded([{ type: 'event_msg', payload: { type: 'token_count', turn_id: turnId } }]))
    await settle()
    expect(count).toBe(1)
    stop()
  })

  it('reuses the source grammar for allowed startup setup without exposing context', async () => {
    const f = await fixture()
    const environment = goal()
    environment.payload.internal_chat_message_metadata_passthrough.content_item_kinds = ['environments.environment_context']
    let resolve!: (id: string) => void
    const observed = new Promise<string>(accept => { resolve = accept })
    const stop = watchNativeGoalRetryStart(f.checkpoint, resolve, { timeoutMs: 800 })
    await appendFile(f.path, encoded([
      { type: 'event_msg', payload: { type: 'thread_goal_updated' } }, start(),
      { type: 'turn_context', payload: { turn_id: turnId } }, environment, goal(),
    ]))
    await expect(observed).resolves.toBe(turnId)
    stop()
  })

  it('closes before callback and performs no more disk reads for subsequent output', async () => {
    const f = await fixture()
    const file = await open(f.path, 'r')
    const read = vi.spyOn(file, 'read')
    const close = vi.spyOn(file, 'close')
    vi.mocked(open).mockResolvedValueOnce(file)
    let resolve!: (id: string) => void
    const observed = new Promise<string>(accept => { resolve = accept })
    const stop = watchNativeGoalRetryStart(f.checkpoint, id => {
      expect(close).toHaveBeenCalledOnce()
      resolve(id)
    }, { timeoutMs: 800 })
    await appendFile(f.path, encoded([start(), goal()]))
    await expect(observed).resolves.toBe(turnId)
    const readsAtProof = read.mock.calls.length
    await appendFile(f.path, encoded(Array.from({ length: 100 }, () => ({ type: 'event_msg', payload: {
      type: 'agent_message_content_delta', turn_id: turnId, delta: 'Synthetic output',
    } }))))
    await settle()
    expect(read).toHaveBeenCalledTimes(readsAtProof)
    stop()
  })

  it('rejects ordinary input and native inter-agent messages before or after the Goal fragment', async () => {
    for (const rows of [
      [start(), { type: 'event_msg', payload: { type: 'user_message', turn_id: turnId, message: 'ordinary' } }, goal()],
      [start(), { type: 'response_item', payload: {
        type: 'agent_message', author: 'child', recipient: 'root', content: [],
      } }, goal()],
      [start(), goal(), { type: 'response_item', payload: {
        type: 'agent_message', author: 'child', recipient: 'root', content: [],
      } }],
      [start(), goal(), { type: 'response_item', payload: {
        type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ordinary' }],
        internal_chat_message_metadata_passthrough: {
          turn_id: turnId, content_item_kinds: ['user.text'], content_item_metadata: [{ provenance: { type: 'user' } }],
        },
      } }],
    ] as Row[][]) {
      const f = await fixture()
      let count = 0
      const stop = watchNativeGoalRetryStart(f.checkpoint, () => { count += 1 }, { timeoutMs: 150 })
      await appendFile(f.path, encoded(rows))
      await settle(190)
      expect(count).toBe(0)
      stop()
    }
  })

  it('rejects an inherited root and malformed pre-start rollout data', async () => {
    const inherited = await fixture()
    const badStart = start()
    badStart.payload.root_turn_id = 'A'
    let inheritedCount = 0
    const stopInherited = watchNativeGoalRetryStart(inherited.checkpoint, () => { inheritedCount += 1 }, { timeoutMs: 150 })
    await appendFile(inherited.path, encoded([badStart, goal()]))
    await settle(190)
    expect(inheritedCount).toBe(0)
    stopInherited()

    const malformed = await fixture()
    let malformedCount = 0
    const stopMalformed = watchNativeGoalRetryStart(malformed.checkpoint, () => { malformedCount += 1 }, { timeoutMs: 150 })
    await appendFile(malformed.path, '{not-json}\n' + encoded([start(), goal()]))
    await settle(190)
    expect(malformedCount).toBe(0)
    stopMalformed()
  })

  it('rejects replacement or truncation and never resumes on a new inode', async () => {
    const f = await fixture()
    let count = 0
    const stop = watchNativeGoalRetryStart(f.checkpoint, () => { count += 1 }, { timeoutMs: 600 })
    await rename(f.path, f.path + '.old')
    await writeFile(f.path, encoded([header, start(), goal()]))
    await settle()
    expect(count).toBe(0)
    stop()

    const truncated = await fixture()
    let truncatedCount = 0
    const stopTruncated = watchNativeGoalRetryStart(truncated.checkpoint, () => { truncatedCount += 1 }, { timeoutMs: 600 })
    await writeFile(truncated.path, '')
    await settle()
    await appendFile(truncated.path, encoded([header, start(), goal()]))
    await settle()
    expect(truncatedCount).toBe(0)
    stopTruncated()
  })

  it('fences a queued initial read on synchronous cancellation', async () => {
    const f = await fixture()
    let count = 0
    const stop = watchNativeGoalRetryStart(f.checkpoint, () => { count += 1 }, { timeoutMs: 800 })
    stop()
    await appendFile(f.path, encoded([start(), goal()]))
    await settle()
    expect(count).toBe(0)
  })

  it('discards a valid source read that completes after cancellation', async () => {
    const f = await fixture()
    const file = await open(f.path, 'r')
    const readOriginal = file.read.bind(file)
    let release!: () => void
    let reached!: () => void
    const blocked = new Promise<void>(resolve => { reached = resolve })
    const resumed = new Promise<void>(resolve => { release = resolve })
    vi.spyOn(file, 'read').mockImplementation(async (...args) => {
      const result = await readOriginal(...args)
      const positional: unknown[] = args
      if (typeof positional[3] === 'number' && positional[3] >= f.checkpoint.offset) { reached(); await resumed }
      return result
    })
    vi.mocked(open).mockResolvedValueOnce(file)
    let count = 0
    const stop = watchNativeGoalRetryStart(f.checkpoint, () => { count += 1 }, { timeoutMs: 800 })
    await appendFile(f.path, encoded([start(), goal()]))
    await blocked
    stop()
    release()
    await settle()
    expect(count).toBe(0)
  })

  it('stops on the byte cap and on one startup deadline', async () => {
    const large = await fixture()
    let largeCount = 0
    const stopLarge = watchNativeGoalRetryStart(large.checkpoint, () => { largeCount += 1 }, { timeoutMs: 800 })
    await appendFile(large.path, encoded([start(), { type: 'turn_context', payload: {
      turn_id: turnId, synthetic: 'x'.repeat(1024 * 1024),
    } }]))
    await settle()
    await appendFile(large.path, encoded([goal()]))
    await settle()
    expect(largeCount).toBe(0)
    stopLarge()

    const expired = await fixture()
    let expiredCount = 0
    const stopExpired = watchNativeGoalRetryStart(expired.checkpoint, () => { expiredCount += 1 }, { timeoutMs: 30 })
    await settle(60)
    await appendFile(expired.path, encoded([start(), goal()]))
    await settle()
    expect(expiredCount).toBe(0)
    stopExpired()
  })
})
