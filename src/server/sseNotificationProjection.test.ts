import { describe, expect, it } from 'vitest'
import { createSseNotificationDecoder } from '../api/sseNotificationProjection'
import { createSseNotificationBatch } from './sseNotificationBatch'
import { createSseNotificationProjection, createSseSnapshotEncoder } from './sseNotificationProjection'

const ids = { threadId: 'thread', turnId: 'turn' }
const large = 'x'.repeat(128 * 1024)

function notification(method: string, params: unknown) {
  return { method, params, atIso: '2026-12-25T00:00:00.000Z' }
}

function turnDiff(diff: string, key = ids) {
  return notification('turn/diff/updated', { ...key, diff })
}

function connection(reuseText = false, reuseChangedText = false) {
  const project = createSseNotificationProjection({ reuseText, reuseChangedText })
  const decode = createSseNotificationDecoder()
  let bytes = 0
  function encode(event: ReturnType<typeof notification>) {
    const wire = project(event)
    if (!wire) throw new Error('Unexpected suppression of ' + event.method)
    const data = JSON.stringify(wire)
    bytes += Buffer.byteLength('data: ' + data + '\n\n')
    return JSON.parse(data) as typeof event
  }
  function roundTrip(event: ReturnType<typeof notification>) {
    expect(decode(encode(event))).toStrictEqual(event)
  }
  return { project, decode, encode, roundTrip, get bytes() { return bytes } }
}

describe('streamed assistant text on completion', () => {
  const item = { type: 'agentMessage', id: 'reply', phase: 'commentary' }
  const start = (text = '', key = ids) => notification('item/started', { ...key, item: { ...item, text } })
  const delta = (value: string, key = ids) => notification('item/agentMessage/delta', { ...key, itemId: item.id, delta: value })
  const complete = (text: string, key = ids) => notification('item/completed', {
    ...key, item: { ...item, text, phase: 'final_answer', citations: [{ index: 3 }] }, completedAtMs: 456,
  })

  it('sends the body only once across merged tokens, split Unicode deltas and a pending tail', () => {
    const project = createSseNotificationProjection({ reuseText: true })
    const decode = createSseNotificationDecoder()
    const received: ReturnType<typeof decode>[] = []
    const frames: string[] = []
    const batch = createSseNotificationBatch((event) => {
      const wire = JSON.stringify(event)
      frames.push(wire)
      received.push(decode(JSON.parse(wire)))
    })
    const prefix = '开始：'
    const fragments = ['字'.repeat(1024), '🧪雪"'.repeat(16384), '末尾']
    const done = complete(prefix + fragments.join(''))
    for (const event of [start(prefix), ...fragments.map(part => delta(part)), done]) {
      batch.enqueue(project(event)!)
    }
    expect(received[0]).toStrictEqual(start(prefix))
    expect(received.at(-1)).toStrictEqual(done)
    const delivered = received.slice(1, -1).map(event => (event?.params as { delta: string }).delta)
    expect(delivered.join('')).toBe(fragments.join(''))
    expect(Buffer.byteLength(frames.at(-1)!)).toBeLessThan(512)
  })

  it('keeps 262,144 one-character deltas bounded and reuses their exact merged completion', () => {
    const encode = createSseSnapshotEncoder({ reuseText: true })
    const decode = createSseNotificationDecoder()
    const frames: string[] = []
    let decodedCompletion: ReturnType<typeof decode> = null
    const batch = createSseNotificationBatch(event => {
      const frame = JSON.stringify(event)
      frames.push(frame)
      const decoded = decode(JSON.parse(frame))
      if (decoded?.method === 'item/completed') decodedCompletion = decoded
    })
    const text = 'x'.repeat(262_144)
    batch.enqueue(encode(start())!)
    const began = performance.now()
    for (let i = 0; i < text.length; i++) batch.enqueue(encode(delta('x'))!)
    const completion = encode(complete(text))!
    const elapsedMs = performance.now() - began
    expect(completion.method).toBe('codes/snapshot')
    expect(JSON.stringify(completion).length).toBeLessThan(512)
    batch.enqueue(completion)
    batch.flush()
    expect(frames.length).toBeGreaterThan(80)
    expect(frames.length).toBeLessThan(100)
    expect(decodedCompletion).toStrictEqual(complete(text))
    expect(elapsedMs).toBeLessThan(3000)
  })

  it('retains a 1 MiB streamed answer under the aggregate budget and reuses the completion text', () => {
    const stream = connection(true)
    const text = 'z'.repeat(1024 * 1024)
    stream.roundTrip(start())
    for (let offset = 0; offset < text.length; offset += 4096) {
      stream.roundTrip(delta(text.slice(offset, offset + 4096)))
    }
    const beforeCompletion = stream.bytes
    stream.roundTrip(complete(text))
    expect(stream.bytes - beforeCompletion).toBeLessThan(1024)
  })

  it('encodes a changed final answer as a validated patch over streamed text', () => {
    const stream = connection(true, true)
    const text = 'x'.repeat(128 * 1024)
    const corrected = text.slice(0, -1) + 'y'
    stream.roundTrip(start())
    stream.roundTrip(delta(text))
    const beforeCompletion = stream.bytes
    stream.roundTrip(complete(corrected))
    expect(stream.bytes - beforeCompletion).toBeLessThan(1024)

    // A peer whose accumulated text differs must reject the compact patch,
    // rather than reconstructing a plausible but incorrect final answer.
    const encode = createSseNotificationProjection({ reuseText: true, reuseChangedText: true })
    const receiver = createSseNotificationDecoder()
    const initial = encode(start())!
    receiver(initial)
    const transmittedDelta = delta(text)
    receiver(encode(transmittedDelta)!)
    const compactFinal = encode(complete(corrected))!

    const staleReceiver = createSseNotificationDecoder()
    staleReceiver(initial)
    staleReceiver(delta('q'.repeat(text.length)))
    expect(staleReceiver(compactFinal)).toBeNull()
  })

  it('keeps changed-final wire format self-contained for clients without patch reuse negotiation', () => {
    const stream = connection(true)
    const text = 'x'.repeat(128 * 1024)
    stream.roundTrip(start())
    stream.roundTrip(delta(text))
    const beforeCompletion = stream.bytes
    stream.roundTrip(complete(text.slice(0, -1) + 'y'))
    expect(stream.bytes - beforeCompletion).toBeGreaterThan(text.length)
  })

  it('isolates interleaved conversations and revisions even when item IDs match', () => {
    const stream = connection(true)
    const keys = [ids, { ...ids, threadId: 'other' }, { ...ids, turnId: 'other' }]
    const bodies = keys.map((_, i) => String(i).repeat(4096))
    for (const key of keys) stream.roundTrip(start('', key))
    keys.forEach((key, i) => stream.roundTrip(delta(bodies[i], key)))
    stream.roundTrip(turnDiff(large))
    const before = stream.bytes
    keys.forEach((key, i) => stream.roundTrip(complete(bodies[i], key)))
    stream.roundTrip(turnDiff(large + 'tail'))
    expect(stream.bytes - before).toBeLessThan(2048)
  })

  it('preserves an equal-length edit and a final version after a mid-stream reconnect', () => {
    const stream = connection(true)
    stream.roundTrip(start())
    stream.roundTrip(delta(large))
    const corrected = complete(large.slice(0, -1) + 'y')
    stream.roundTrip(corrected)
    const resumed = connection(true)
    resumed.roundTrip(delta('y'))
    expect(resumed.encode(corrected)).toStrictEqual(corrected)
  })

  it('sends the full text after eviction, on revert and above the per-item space limit', () => {
    const stream = connection(true)
    stream.roundTrip(start())
    stream.roundTrip(delta(large))
    for (let i = 0; i < 40; i++) stream.roundTrip(turnDiff('body', { ...ids, threadId: String(i) }))
    expect(stream.encode(complete(large))).toStrictEqual(complete(large))
    for (const text of [large, 'z'.repeat(4 * 1024 * 1024 + 1)]) {
      stream.roundTrip(start())
      stream.roundTrip(delta(text))
      if (text === large) stream.roundTrip(notification('thread/reverted', { threadId: ids.threadId }))
      const before = stream.bytes
      stream.roundTrip(complete(text))
      expect(stream.bytes - before).toBeGreaterThan(text.length)
    }
  })

  it('evicts old accumulators before the per-connection text budget grows without bound', () => {
    const project = createSseNotificationProjection({ reuseText: true })
    const decode = createSseNotificationDecoder()
    const body = 'z'.repeat(512 * 1024)
    const keys = Array.from({ length: 9 }, (_, i) => ({ threadId: 'thread-' + i, turnId: 'turn-' + i }))
    for (const key of keys) {
      const initial = project(start(body, key))!
      expect(initial.method).toBe('codes/snapshot')
      decode(initial)
    }
    const latest = complete(body, keys.at(-1)!)
    const early = complete(body, keys[0])
    const fallback = project(early)
    expect((fallback?.params as Record<string, unknown>)?.reuse).toBeUndefined()
    expect(decode(fallback!)).toStrictEqual(early)
    const reusable = project(latest)
    expect(reusable).toMatchObject({ method: 'codes/snapshot', params: { reuse: expect.objectContaining({ length: body.length }) } })
    expect(decode(reusable!)).toStrictEqual(latest)
  })

  it('rejects a missing or mismatched body and keeps the unnegotiated wire format complete', () => {
    const stream = connection(true)
    const first = stream.encode(start())
    stream.encode(delta(large))
    const done = stream.encode(complete(large))
    for (const wrong of ['', 'x'.repeat(200), 'y'.repeat(large.length)]) {
      const decode = createSseNotificationDecoder()
      decode(first)
      if (wrong) decode(delta(wrong))
      expect(decode(done)).toBeNull()
    }
    const ordinary = connection()
    ordinary.roundTrip(start())
    ordinary.roundTrip(delta(large))
    const before = ordinary.bytes
    ordinary.roundTrip(complete(large))
    expect(ordinary.bytes - before).toBeGreaterThan(large.length)
  })
})

describe('browser SSE projection', () => {
  it('sends growth rather than the whole patch when hunk headers and tails both change', () => {
    const stream = connection()
    let body = ''
    for (let count = 1; count <= 128; count++) {
      body += '+' + String(count).padEnd(1022, 'x') + '\n'
      const header = 'diff --git a/file b/file\n--- a/file\n+++ b/file\n@@ -0,0 +1,' + count + ' @@\n'
      stream.roundTrip(turnDiff(header + body))
    }
    expect(stream.bytes).toBeLessThan(400 * 1024)
  })

  it('suppresses identical snapshots but delivers replacements, deletions and an empty patch', () => {
    const stream = connection()
    const prefix = '+雪🧪\n'.repeat(2048)
    const first = turnDiff(prefix + '+🐱\n+second\n')
    stream.roundTrip(first)
    expect(stream.project({ ...first, atIso: '2026-12-25T00:00:00.100Z' })).toBeNull()
    stream.roundTrip(turnDiff(prefix + '+🐶\n+second\n'))
    stream.roundTrip(turnDiff(prefix + '+second\n'))
    stream.roundTrip(turnDiff('+新しいファイル\n'))
    stream.roundTrip(turnDiff(''))
    stream.roundTrip(first)
  })

  it('tracks interleaved threads and turns independently', () => {
    const stream = connection()
    const keys = [ids, { ...ids, threadId: 'other' }, { ...ids, turnId: 'other' }]
    for (const key of keys) stream.roundTrip(turnDiff(large, key))
    const initialBytes = stream.bytes
    for (const key of keys) stream.roundTrip(turnDiff(large + key.threadId + key.turnId, key))
    expect(stream.bytes - initialBytes).toBeLessThan(4096)
  })

  it.each(['completed', 'failed', 'declined'])('keeps the %s lifecycle event for unchanged file patches', (status) => {
    const stream = connection()
    const changes = [
      { path: 'src/a.ts', kind: { type: 'update', move_path: null }, diff: large },
      { path: 'src/b.ts', kind: { type: 'delete' }, diff: '-old\n' },
    ]
    const patch = notification('item/fileChange/patchUpdated', { ...ids, itemId: 'file', changes })
    stream.roundTrip(patch)
    expect(stream.project(patch)).toBeNull()
    stream.roundTrip(notification('item/completed', { ...ids, item: { type: 'fileChange', id: 'file', changes, status } }))
    expect(stream.bytes).toBeLessThan(large.length + 4096)
  })

  it.each([
    { type: 'userMessage', id: 'user', content: [{ type: 'image', url: 'data:image/png;base64,' + large }] },
    { type: 'mcpToolCall', id: 'tool', server: 'local', tool: 'run', arguments: { input: large } },
  ])('sends repeated $type data once and decodes both lifecycle events', (item) => {
    const stream = connection()
    stream.roundTrip(notification('item/started', { ...ids, item }))
    stream.roundTrip(notification('item/completed', { ...ids, item }))
    expect(stream.bytes).toBeLessThan(large.length + 4096)
  })

  it('sends a long command once without dropping independent actions or rewriting approval data', () => {
    const stream = connection()
    const command = 'bun -e ' + large
    const child = { type: 'unknown', command: 'rg -n needle' }
    const read = { type: 'read', name: 'a.ts', path: 'src/a.ts' }
    const commandActions = [{ type: 'unknown', command }, child, { ...read, command }]
    const item = { id: 'cmd', type: 'commandExecution', command, commandActions }
    const compact = { ...item, commandActions: [{ type: 'unknown' }, child, read] }
    for (const [method, status] of [['item/started', 'inProgress'], ['item/completed', 'completed']]) {
      const event = notification(method, { ...ids, item: { ...item, status } })
      const expected = notification(method, { ...ids, item: { ...compact, status } })
      expect(stream.decode(stream.encode(event))).toStrictEqual(expected)
      if (method === 'item/completed') {
        const reopened = connection()
        expect(reopened.decode(reopened.encode(event))).toStrictEqual(expected)
      }
    }
    expect(stream.bytes).toBeLessThan(large.length + 2048)
    expect(commandActions.map(action => action.command)).toEqual([command, child.command, command])
    stream.roundTrip(notification('server/request', {
      id: 8, method: 'item/commandExecution/requestApproval', params: { ...ids, command, commandActions },
    }))
  })

  it('keeps exit status and hook descriptions without transmitting their buffered logs', () => {
    const stream = connection()
    const exit = { processHandle: 'task', exitCode: 1, stdoutCapReached: true, stderrCapReached: false }
    const process = { ...exit, stdout: large, stderr: large }
    expect(stream.decode(stream.encode(notification('process/exited', process)))).toStrictEqual(
      notification('process/exited', { ...exit, stdout: '', stderr: '' }),
    )
    expect(process.stdout).toBe(large)
    const run = { eventName: 'stop', handlerType: 'command', statusMessage: 'checking', entries: [{ text: large }] }
    for (const method of ['hook/started', 'hook/completed']) {
      expect(stream.decode(stream.encode(notification(method, { ...ids, run })))).toStrictEqual(
        notification(method, { ...ids, run: { ...run, entries: [] } }),
      )
    }
    expect(run.entries).toHaveLength(1)
    expect(stream.bytes).toBeLessThan(2048)
    stream.roundTrip(notification('item/commandExecution/outputDelta', { ...ids, itemId: 'cmd', delta: 'stdout' }))
  })

  it('excludes private item snapshots while preserving the public lifecycle and tool arguments', () => {
    const stream = connection()
    const reply = { id: 'a', type: 'agentMessage', text: 'Answer', phase: 'final_answer' }
    for (const method of ['item/started', 'item/completed']) {
      for (const item of [{ ...reply, hidden: true }, { ...reply, moderation: { display: { mode: 'hide' } } },
        { type: 'rawResponseItem', id: 'raw', text: large }]) {
        expect(stream.project(notification(method, { ...ids, item }))).toBeNull()
      }
      const event = notification(method, { ...ids, item: { ...reply, rawReasoning: large, raw_response: large } })
      expect(stream.decode(stream.encode(event))).toStrictEqual(notification(method, { ...ids, item: reply }))
    }
    expect(stream.bytes).toBeLessThan(2048)
    stream.roundTrip(notification('item/completed', { ...ids, item: {
      id: 'tool', type: 'mcpToolCall', arguments: { rawResponse: 'part of the user input' },
    } }))
  })

  it('requires a matching base and sends a standalone snapshot on a new connection', () => {
    const stream = connection()
    stream.roundTrip(turnDiff(large))
    stream.encode(turnDiff(large.slice(0, -1) + 'y'))
    const next = turnDiff(large.slice(0, -1) + 'y+new\n')
    const update = stream.encode(next)
    const emptyDecoder = createSseNotificationDecoder()
    expect(emptyDecoder(update)).toBeNull()
    expect(stream.decode(update)).toBeNull()
    const reconnected = connection()
    reconnected.roundTrip(next)
  })

  it('rejects a skipped full frame before a later update can use the wrong thread', () => {
    const stream = connection()
    stream.encode(turnDiff(large))
    const other = stream.encode(turnDiff('b'.repeat(large.length), { ...ids, threadId: 'second' }))
    expect(stream.decode(other)).toBeNull()
  })

  it('falls back to a full replacement when escaped literals cost more than the patch', () => {
    const stream = connection()
    const first = 'a'.repeat(256)
    const replacement = first + '"'.repeat(8000)
    stream.roundTrip(turnDiff(first))
    const event = turnDiff(replacement)
    const encoded = stream.encode(event)
    expect(JSON.stringify(encoded).length).toBeLessThan(JSON.stringify(event).length + 128)
    expect(stream.decode(encoded)).toStrictEqual(event)
    stream.roundTrip(turnDiff(replacement + 'tail'))
  })

  it('sends standalone updates after eviction and discards completed turn state', () => {
    const stream = connection()
    const first = turnDiff(large)
    stream.roundTrip(first)
    for (let index = 0; index < 40; index++) {
      stream.roundTrip(turnDiff('new', { ...ids, threadId: 'thread-' + index }))
    }
    stream.roundTrip(first)
    stream.roundTrip(notification('turn/completed', { threadId: ids.threadId, turn: { id: ids.turnId } }))
    stream.roundTrip(first)
  })

  it('rejects invalid copy ranges and oversized reconstructed lengths', () => {
    const stream = connection()
    stream.roundTrip(turnDiff(large))
    const delta = stream.encode(turnDiff(large + 'more'))
    const frame = delta.params as Record<string, unknown>
    for (const invalid of [{ parts: [[-1, 8]] }, { parts: [[0, 20_000_000]] }, { length: 20_000_000 }]) {
      expect(stream.decode({ ...delta, params: { ...frame, ...invalid } })).toBeNull()
    }
  })

  it('keeps turn metadata and sidebar status without resending transcript contents', () => {
    const stream = connection()
    const items = [{ id: 'answer', type: 'agentMessage', text: large }]
    const turn = { id: ids.turnId, status: 'failed', durationMs: 351, error: { message: 'failed' }, items }
    const thread = { id: ids.threadId, cwd: '/code', preview: 'hello', turns: [turn] }
    const started = stream.encode(notification('thread/started', { thread }))
    expect(stream.decode(started)).toMatchObject({ params: { thread: { ...thread, turns: [], turnStatus: 'failed' } } })
    const ended = stream.encode(notification('turn/completed', { threadId: ids.threadId, turn }))
    expect(stream.decode(ended)).toMatchObject({ params: { turn: { ...turn, items: [] } } })
    expect(stream.bytes).toBeLessThan(2048)
  })

  it('drops private and duplicate channels while preserving public summaries and approval data', () => {
    const stream = connection()
    const params = { ...ids, itemId: 'reason', delta: 'status' }
    for (const method of ['item/reasoning/textDelta', 'codex/event/agent_message_delta', 'rawResponseItem/completed']) {
      expect(stream.project(notification(method, params))).toBeNull()
    }
    stream.roundTrip(notification('item/reasoning/summaryTextDelta', { ...params, summaryIndex: 1 }))
    stream.roundTrip(notification('server/request', {
      id: 123, runtimeId: 'runtime', method: 'item/commandExecution/requestApproval', params: { ...ids, command: 'ls' },
    }))
  })
})
