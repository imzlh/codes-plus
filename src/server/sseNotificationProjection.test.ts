import { describe, expect, it } from 'vitest'
import { createSseNotificationDecoder } from '../api/sseNotificationProjection'
import { createSseNotificationProjection } from './sseNotificationProjection'

const ids = { threadId: 'thread', turnId: 'turn' }
const large = 'x'.repeat(128 * 1024)

function notification(method: string, params: unknown) {
  return { method, params, atIso: '2026-12-25T00:00:00.000Z' }
}

function turnDiff(diff: string, key = ids) {
  return notification('turn/diff/updated', { ...key, diff })
}

function connection() {
  const project = createSseNotificationProjection()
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
