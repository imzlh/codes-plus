import { describe, expect, it } from 'vitest'
import {
  projectHistoryToolItems,
  projectThreadToolItems,
  projectToolItem,
  ToolNotificationPreview,
} from './toolOutputProjection'

const output = 'x'.repeat(5 * 1024 * 1024) + '[fixture-end]'
const previewByteLimit = 4 * 1024

const jsonBytes = (value: string) => Buffer.byteLength(JSON.stringify(value))

function projectCommandDelta(preview: ToolNotificationPreview, delta: string, threadId = 'thread', turnId = 'turn', itemId = 'item') {
  return preview.project({
    method: 'item/commandExecution/outputDelta',
    params: { threadId, turnId, itemId, delta },
  }, threadId)
}

describe('tool output projection', () => {
  it('compacts repeated shell wrapper commands from command actions', () => {
    const command = {
      type: 'commandExecution',
      id: 'shell-command',
      command: "/bin/bash -lc 'rg TODO src && git status --short'",
      commandActions: [
        { type: 'search', command: 'rg TODO src && git status --short', query: 'TODO' },
        { type: 'unknown', command: "/bin/bash -lc 'rg TODO src && git status --short'" },
        { type: 'listFiles', command: 'git status --short', path: '.' },
      ],
    }
    expect(projectHistoryToolItems({ thread: { id: 'thread', turns: [{ id: 'turn', items: [command] }] } })).toEqual({
      thread: { id: 'thread', turns: [{ id: 'turn', items: [{
        ...command,
        commandActions: [
          { type: 'search', query: 'TODO' },
          { type: 'unknown' },
          { type: 'listFiles', command: 'git status --short', path: '.' },
        ],
      }] }] },
    })
  })

  it('keeps history activity markers, current progress and distinct commands while dropping redundant text', () => {
    const earlier = { type: 'reasoning', id: 'past', startedAtMs: 1, summary: ['earlier progress'] }
    const tail = { type: 'reasoning', id: 'tail', summary: ['current progress'] }
    const command = { type: 'commandExecution', id: 'tool', status: 'completed', command: 'cat file && ls', commandActions: [
      { type: 'unknown', command: 'cat file && ls' }, { type: 'unknown', command: 'cat file' }, { type: 'listFiles', command: 'ls', path: '.' },
    ] }
    const page = { thread: { id: 'thread', turns: [{ id: 'turn', items: [earlier, command, tail] }] } }
    const original = structuredClone(page)
    expect(projectHistoryToolItems(page)).toEqual({ thread: { id: 'thread', turns: [{ id: 'turn', items: [
      { ...earlier, summary: [] },
      { ...command, commandActions: [{ type: 'unknown' }, ...command.commandActions.slice(1)] },
      tail,
    ] }] } })
    expect(page).toEqual(original)
    expect(projectThreadToolItems(page)).toEqual(original)
  })

  it('bounds history output previews across turns, giving newer results priority without trimming the transcript', () => {
    const text = '调试结果🧪'.repeat(512)
    const entries = Array.from({ length: 20 }, (_, i) => ({ type: 'functionCallOutput', id: 'history-' + i, output: text }))
    const command = { type: 'commandExecution', id: 'failed', status: 'failed', exitCode: 1, command: 'bun test', aggregatedOutput: 'failed' }
    const answer = { type: 'agentMessage', id: 'answer', text }
    const page = { thread: { id: 'thread', turns: [
      { id: 'one', items: [command, ...entries.slice(0, 10), answer] },
      { id: 'two', items: entries.slice(10) },
    ] } }
    const projected = projectHistoryToolItems(page) as { thread: { turns: { items: Record<string, unknown>[] }[] } }
    const items = projected.thread.turns.flatMap(turn => turn.items)
    expect(items.map(item => item.id)).toEqual(page.thread.turns.flatMap(turn => turn.items.map(item => item.id)))
    expect(items[0]).toEqual({ ...command, aggregatedOutput: '', outputDeferred: true })
    expect(items[11]).toEqual(answer)
    const outputs = items.filter(item => item.type === 'functionCallOutput')
    expect(outputs.every(item => item.outputDeferred && text.startsWith(String(item.output)))).toBe(true)
    expect(outputs.at(-1)?.output).toBeTruthy()
    expect(outputs.reduce((sum, item) => item.output ? sum + jsonBytes(String(item.output)) : sum, 0)).toBeLessThanOrEqual(64 * 1024)
    expect(page.thread.turns[0].items[0]).toMatchObject({ aggregatedOutput: 'failed' })
    expect(entries[0].output).toEqual(text)
  })

  it('keeps running output, generated image captions and unaddressable items when previews fill the page', () => {
    const command = { type: 'commandExecution', id: 'running', status: 'inProgress', aggregatedOutput: 'still processing' }
    const image = { type: 'functionCallOutput', id: 'paint', name: 'generate_image', output: 'Caption' }
    const missingId = { type: 'functionCallOutput', output: 'not reloadable' }
    const mcp = { type: 'mcpToolCall', id: 'mcp', status: 'completed', result: { content: [{ text: 'value' }] } }
    const dynamic = { type: 'dynamicToolCall', id: 'dynamic', status: 'completed', contentItems: [{ text: 'result' }] }
    const entries = Array.from({ length: 20 }, (_, i) => ({ type: 'functionCallOutput', id: 'old-' + i, output: 'x'.repeat(4095) }))
    const page = { thread: { id: 'thread', turns: [{ id: 'turn', items: [command, image, missingId, mcp, dynamic, ...entries] }] } }
    const projected = projectHistoryToolItems(page) as { thread: { turns: { items: Record<string, unknown>[] }[] } }
    const items = projected.thread.turns[0].items
    expect(items.slice(0, 3)).toEqual([command, { ...image, status: 'completed' }, missingId])
    expect(items[3]).toMatchObject({ result: null, outputDeferred: true })
    expect(items[4]).toMatchObject({ contentItems: [], outputDeferred: true })
    expect(projectThreadToolItems(page)).toMatchObject({ thread: { turns: [{ items: expect.arrayContaining([mcp, dynamic]) }] } })
  })

  it('projects large nested turn items while retaining a deferred marker', () => {
    const projected = projectThreadToolItems({
      thread: {
        id: 'thread',
        turns: [{
          id: 'turn',
          items: [{ type: 'commandExecution', id: 'item', aggregatedOutput: output }],
        }],
      },
    }) as any
    const item = projected.thread.turns[0].items[0]
    expect(item.outputDeferred).toBe(true)
    expect(jsonBytes(item.aggregatedOutput)).toBeLessThanOrEqual(previewByteLimit)
    expect(item.aggregatedOutput).not.toContain('[fixture-end]')
    expect(projectToolItem({ type: 'agentMessage', id: 'answer', text: output })).toEqual({
      type: 'agentMessage', id: 'answer', text: output,
    })
  })

  it('propagates a truncated delta marker without repeating output in completion payloads', () => {
    const preview = new ToolNotificationPreview()
    const project = (method: string, params: Record<string, unknown>) => preview.project({ method, params }, 'thread')
    expect(project('item/started', {
      threadId: 'thread', turnId: 'turn', item: { type: 'commandExecution', id: 'item', aggregatedOutput: null },
    })).toMatchObject({ method: 'item/started' })
    const delta = projectCommandDelta(preview, output) as any
    expect(delta.params.outputDeferred).toBe(true)
    expect(jsonBytes(delta.params.delta)).toBeLessThanOrEqual(previewByteLimit)
    expect(delta.params.delta).not.toContain('[fixture-end]')
    expect(projectCommandDelta(preview, output)).toBeNull()
    const completed = project('item/completed', {
      threadId: 'thread', turnId: 'turn', item: {
        type: 'commandExecution', id: 'item', status: 'completed', aggregatedOutput: output,
      },
    }) as any
    expect(completed.params.item.outputDeferred).toBe(true)
    expect(completed.params.item.aggregatedOutput).toBe('')
    const turn = project('turn/completed', {
      threadId: 'thread', turn: {
        id: 'turn', status: 'completed', items: [{ type: 'commandExecution', id: 'item', aggregatedOutput: output }],
      },
    }) as any
    expect(turn.params.turn.items[0].outputDeferred).toBe(true)
    expect(turn.params.turn.items[0].aggregatedOutput).toBe('')
  })

  it('shares one byte budget across deltas and both completion payloads', () => {
    const preview = new ToolNotificationPreview()
    const chunks = ['a'.repeat(256), 'b'.repeat(512)]
    const deltas = chunks.map((chunk) => projectCommandDelta(preview, chunk)?.params as { delta: string })
    expect(deltas.map(({ delta }) => delta)).toEqual(chunks)

    const item = { type: 'commandExecution', id: 'item', status: 'completed', aggregatedOutput: chunks.join('') + 'c'.repeat(1024) }
    type CommandPreview = typeof item & { outputDeferred?: boolean }
    const completed = preview.project({
      method: 'item/completed',
      params: { threadId: 'thread', turnId: 'turn', item },
    }, 'thread')?.params as { item: CommandPreview }
    expect(completed.item).toStrictEqual(item)

    const turn = preview.project({
      method: 'turn/completed',
      params: { threadId: 'thread', turn: { id: 'turn', status: 'completed', items: [item] } },
    }, 'thread')?.params as { turn: { items: CommandPreview[] } }
    const nested = turn.turn.items[0]
    const bytesBeforeTurn = deltas.reduce((total, { delta }) => total + jsonBytes(delta), jsonBytes(completed.item.aggregatedOutput))
    expect(nested).toMatchObject({
      outputDeferred: true,
      aggregatedOutput: item.aggregatedOutput.slice(0, previewByteLimit - bytesBeforeTurn - 2),
    })
    expect(nested.aggregatedOutput.length).toBeGreaterThan(0)
    expect(bytesBeforeTurn + jsonBytes(nested.aggregatedOutput)).toBe(previewByteLimit)
  })

  it('counts JSON escapes and UTF-8 bytes without cutting a surrogate pair', () => {
    const escaped = '\\"\n\t\u0000\ud800é雪'
    const emoji = '🧪'
    const prefix = escaped + 'x'.repeat(previewByteLimit - jsonBytes(escaped + emoji))

    const fits = projectCommandDelta(new ToolNotificationPreview(), prefix + emoji + 'tail')?.params as { delta: string }
    expect(fits).toMatchObject({ delta: prefix + emoji, outputDeferred: true })
    expect(jsonBytes(fits.delta)).toBe(previewByteLimit)

    const partialPrefix = prefix + 'x'
    const partial = projectCommandDelta(new ToolNotificationPreview(), partialPrefix + emoji + 'tail')?.params as { delta: string }
    expect(partial).toMatchObject({ delta: partialPrefix, outputDeferred: true })
    expect(jsonBytes(partial.delta)).toBe(previewByteLimit - 3)
  })

  it('keeps budgets independent across thread, turn, and item ids', () => {
    const preview = new ToolNotificationPreview()
    expect(projectCommandDelta(preview, output)?.params).toMatchObject({ outputDeferred: true })
    expect(projectCommandDelta(preview, 'more')).toBeNull()

    for (const [threadId, turnId, itemId] of [
      ['other-thread', 'turn', 'item'],
      ['thread', 'other-turn', 'item'],
      ['thread', 'turn', 'other-item'],
    ]) {
      expect(projectCommandDelta(preview, 'more', threadId, turnId, itemId)?.params).toStrictEqual({
        threadId, turnId, itemId, delta: 'more',
      })
    }
    expect(projectCommandDelta(preview, 'more')).toBeNull()
  })

  it('does not project ordinary text deltas', () => {
    const preview = new ToolNotificationPreview()
    const notification = { method: 'item/agentMessage/delta', params: { threadId: 'thread', turnId: 'turn', itemId: 'item', delta: output } }
    expect(preview.project(notification, 'thread')).toEqual(notification)
  })

  it('marks summary tool items as deferred when the full output is omitted', () => {
    const projected = projectThreadToolItems({
      thread: {
        turns: [{
          id: 'turn', itemsView: 'summary', items: [
            { type: 'commandExecution', id: 'command', aggregatedOutput: null },
            { type: 'commandExecution', id: 'command-without-output' },
            { type: 'mcpToolCall', id: 'tool', result: null, error: null },
            { type: 'mcpToolCall', id: 'tool-without-result', error: null },
            { type: 'mcpToolCall', id: 'complete-tool', result: { content: [{ text: 'done' }] }, error: null },
            { type: 'agentMessage', id: 'answer', text: 'done' },
          ],
        }],
      },
    }) as { thread: { turns: { items: { outputDeferred?: boolean }[] }[] } }
    expect(projected.thread.turns[0].items.map(({ outputDeferred }) => outputDeferred)).toEqual([
      true, true, true, true, undefined, undefined,
    ])
  })

  it('preserves unmarked null output outside summary views', () => {
    const command = { type: 'commandExecution', id: 'command', aggregatedOutput: null }
    const tool = { type: 'mcpToolCall', id: 'tool', result: null, error: null }
    const projected = projectThreadToolItems({
      thread: {
        turns: [
          { id: 'full', itemsView: 'full', items: [{ ...command }, { ...tool }] },
          { id: 'unspecified', items: [{ ...command }, { ...tool }] },
        ],
      },
    }) as { thread: { turns: { items: unknown[] }[] } }
    for (const turn of projected.thread.turns) {
      expect(turn.items).toStrictEqual([command, tool])
    }
  })
})
