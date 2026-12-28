import { describe, expect, it } from 'vitest'
import { ThreadHistoryReader } from './threadHistory.js'

function fakeServer(turnCount = 23, historyMode = 'legacy') {
  const ids = Array.from({ length: turnCount }, (_, index) => 'turn-' + index)
  const calls: Array<{ method: string; params: Record<string, unknown> }> = []
  const rpc = async (method: string, raw: unknown): Promise<unknown> => {
    const params = raw as Record<string, unknown>
    calls.push({ method, params })
    if (method === 'thread/read') return { thread: { id: params.threadId, historyMode, path: null, turns: [] } }
    if (method === 'thread/items/list') throw Object.assign(new Error('unsupported'), { code: -32601 })
    if (method === 'thread/items/read') throw new Error('thread/items/read is not supported yet')
    if (method !== 'thread/turns/list') throw new Error('unexpected ' + method)
    const offset = params.cursor ? Number(params.cursor) : 0
    const limit = Number(params.limit)
    const descending = ids.slice().reverse()
    const pageIds = descending.slice(offset, offset + limit)
    const itemsView = params.itemsView
    return {
      data: pageIds.map((id) => ({
        id,
        items: itemsView === 'full' ? [{ type: 'commandExecution', id: id + '-item', aggregatedOutput: 'full' }] : [],
        itemsView,
        status: 'completed',
      })),
      itemsRevision: itemsView === 'full' ? null : 'revision-1',
      nextCursor: offset + pageIds.length < descending.length ? String(offset + pageIds.length) : null,
      backwardsCursor: pageIds.length ? String(offset) : null,
    }
  }
  return { rpc, calls }
}

describe('ThreadHistoryReader', () => {
  it('indexes lightweight headers and returns the latest complete turns in chronological order', async () => {
    const server = fakeServer()
    const reader = new ThreadHistoryReader(server.rpc)
    const result = await reader.readPage('thread', 10, '')
    expect((result.thread as Record<string, unknown>).turns).toEqual(
      Array.from({ length: 10 }, (_, index) => expect.objectContaining({ id: 'turn-' + (index + 13) })),
    )
    expect(result.threadTurnStartIndex).toBe(13)
    expect(result.hasMoreOlder).toBe(true)
    expect(server.calls.map((call) => [call.method, call.params.itemsView, call.params.limit])).toEqual([
      ['thread/read', undefined, undefined],
      ['thread/turns/list', 'notLoaded', 100],
      ['thread/turns/list', 'full', 10],
    ])
  })

  it('uses the opaque header cursor to fetch the page before an anchor', async () => {
    const server = fakeServer()
    const reader = new ThreadHistoryReader(server.rpc)
    const result = await reader.readPage('thread', 10, 'turn-13')
    expect((result.thread as Record<string, unknown>).turns).toEqual(
      Array.from({ length: 10 }, (_, index) => expect.objectContaining({ id: 'turn-' + (index + 3) })),
    )
    expect(result.threadTurnStartIndex).toBe(3)
    expect(server.calls.at(-1)?.params).toMatchObject({ itemsView: 'full', cursor: '10', limit: 10 })
  })

  it('keeps item order and timestamps while deferring saved images and command/MCP output', async () => {
    const server = fakeServer(3, 'paginated')
    const output = 'x'.repeat(5 * 1024 * 1024)
    const itemCalls: Array<Record<string, unknown>> = []
    const expanded = { type: 'commandExecution', id: 'cmd', aggregatedOutput: output }
    let bytes = 0
    const reader = new ThreadHistoryReader(async (method, raw) => {
      const params = raw as Record<string, unknown>
      const { turnId } = params
      let reply: unknown
      if (method === 'thread/items/list') {
        itemCalls.push(params)
        const defer = params.deferOutput as Record<string, unknown> | undefined
        if (!params.cursor) {
          reply = {
            data: [
              { turnId, item: { type: 'userMessage', id: 'prompt', content: [
                params.deferImages ? { type: 'image', imageRef: { turnId, itemId: 'prompt', index: 0 } }
                  : { type: 'image', url: 'data:image/png;base64,' + output },
              ] } },
              { turnId, item: { type: 'reasoning', id: 'reason', summary: ['one'] } },
              {
                turnId, item: defer?.commandExecution ? { ...expanded, aggregatedOutput: null } : expanded,
                startedAtMs: 12345, completedAtMs: 12456, outputDeferred: defer?.commandExecution,
              },
            ],
            nextCursor: 'opaque:' + String(turnId),
          }
        } else {
          expect(params.cursor).toBe('opaque:' + String(turnId))
          reply = {
            data: [
              {
                turnId, outputDeferred: defer?.mcpToolCall,
                item: { type: 'mcpToolCall', id: 'tool', result: { content: defer?.mcpToolCall ? [] : [{ text: output }] } },
              },
              { turnId, item: { type: 'functionCallOutput', id: 'fn', output: 'result' } },
              { turnId, item: { type: 'agentMessage', id: 'answer', text: 'done', startedAtMs: 13000 } },
            ],
            nextCursor: null,
          }
        }
      } else if (method === 'thread/items/read') {
        expect(params).toEqual({ threadId: 'thread', turnId: 'turn-2', itemIds: ['cmd'], deferImages: true })
        reply = { data: [{ turnId, item: expanded }] }
      } else {
        reply = await server.rpc(method, params)
      }
      bytes += Buffer.byteLength(JSON.stringify(reply))
      return reply
    })
    const first = await reader.readPage('thread', 2, '')
    const older = await reader.readPage('thread', 2, 'turn-1')
    expect(first).toMatchObject({
      threadTurnStartIndex: 1, hasMoreOlder: true,
      thread: { turns: [{ id: 'turn-1' }, { id: 'turn-2', status: 'completed', itemsView: 'full', items: [
        { id: 'prompt', content: [{ type: 'image', imageRef: { turnId: 'turn-2', itemId: 'prompt', index: 0 } }] },
        { id: 'reason' },
        { id: 'cmd', aggregatedOutput: null, outputDeferred: true, startedAtMs: 12345, completedAtMs: 12456 },
        { id: 'tool', result: { content: [] }, outputDeferred: true },
        { id: 'fn', output: 'result' },
        { id: 'answer', text: 'done', startedAtMs: 13000 },
      ] }] },
    })
    expect(older).toMatchObject({ threadTurnStartIndex: 0, hasMoreOlder: false, thread: { turns: [{ id: 'turn-0' }] } })
    expect(itemCalls).toHaveLength(6)
    expect(itemCalls.every((params) => params.sortDirection === 'asc' && params.limit === 100 && params.deferImages === true)).toBe(true)
    expect(server.calls.some(({ params }) => params.itemsView === 'full' || params.includeTurns === true)).toBe(false)
    expect(bytes).toBeLessThan(16 * 1024)

    const result = await reader.readItems('thread', 'turn-2', ['cmd'], true)
    expect(result).toEqual({ threadId: 'thread', data: [{ turnId: 'turn-2', item: expanded }] })
    expect(bytes).toBeGreaterThan(output.length)
  })

  it('scopes unsupported item methods to one thread and uses the legacy page once per request', async () => {
    const server = fakeServer(15, '')
    const nativeCalls: string[] = []
    const reader = new ThreadHistoryReader(async (method, raw) => {
      const params = raw as Record<string, unknown>
      if (params.threadId === 'native' && method.startsWith('thread/items/')) {
        nativeCalls.push(method)
        return { data: [{ turnId: params.turnId, item: { type: 'agentMessage', id: 'reply', text: 'ok' } }] }
      }
      return server.rpc(method, params)
    })
    await reader.readPage('legacy', 10, '')
    await reader.readPage('legacy', 10, 'turn-5')
    expect(server.calls.filter((call) => call.method === 'thread/items/list')).toHaveLength(1)
    expect(server.calls.filter((call) => call.params.itemsView === 'full').map((call) => call.params.limit)).toEqual([10, 5])
    await reader.readItems('legacy', 'turn-1', ['turn-1-item'], true)
    await reader.readItems('legacy', 'turn-2', ['turn-2-item'], true)
    expect(server.calls.filter((call) => call.method === 'thread/items/read')).toHaveLength(1)
    const native = await reader.readPage('native', 1, '')
    expect(native.thread).toMatchObject({ turns: [{ id: 'turn-14', items: [{ id: 'reply' }] }] })
    await reader.readItems('native', 'turn-14', ['reply'], true)
    expect(nativeCalls).toEqual(['thread/items/list', 'thread/items/read'])
  })

  it('rejects non-progressing item cursors and out-of-scope rows without falling back to large full pages', async () => {
    const server = fakeServer(1, 'paginated')
    let count = 0
    const reader = new ThreadHistoryReader(async (method, params) => {
      if (method !== 'thread/items/list') return server.rpc(method, params)
      const turnId = ++count > 2 ? 'other-turn' : 'turn-0'
      return { data: [{ turnId, item: { id: 'item-' + count } }], nextCursor: 'loop' }
    })
    await expect(reader.readPage('thread', 1, '')).rejects.toThrow('Could not finish reading thread items')
    await expect(reader.readPage('thread', 1, '')).rejects.toThrow('invalid entry')
    expect(server.calls.some(({ params }) => params.itemsView === 'full')).toBe(false)
  })

  it('falls back to one full turn when the item RPC is unavailable', async () => {
    const server = fakeServer()
    const reader = new ThreadHistoryReader(server.rpc)
    const result = await reader.readItems('thread', 'turn-7', ['turn-7-item'], true)
    expect(result).toEqual({
      threadId: 'thread',
      data: [{ turnId: 'turn-7', item: { type: 'commandExecution', id: 'turn-7-item', aggregatedOutput: 'full' } }],
    })
    expect(server.calls.map((call) => call.method)).toEqual([
      'thread/items/read', 'thread/turns/list', 'thread/turns/list', 'thread/turns/list',
    ])
    expect(server.calls.at(-1)?.params).toMatchObject({ itemsView: 'full', limit: 1, cursor: '15' })
  })

  it('rejects an exact image read with a conflicting item owner, even if the row and item ID match', async () => {
    const reader = new ThreadHistoryReader(async () => ({ data: [{
      turnId: 'current',
      item: { turnId: 'earlier', id: 'reused', type: 'userMessage', content: [{ type: 'image', fileId: 'other' }] },
    }] }))
    await expect(reader.readItems('thread', 'current', ['reused'], true)).rejects.toThrow('invalid entry')
  })

  it('reads an exact output alongside unaddressable history rows and still validates the requested owner', async () => {
    const server = fakeServer(1)
    const command = { id: 'command', type: 'commandExecution', aggregatedOutput: 'full' }
    const reader = new ThreadHistoryReader(async (method, raw) => {
      if (method !== 'thread/turns/list' || (raw as Record<string, unknown>).itemsView !== 'full') return server.rpc(method, raw)
      return { data: [{ id: 'turn-0', items: [
        { type: 'contextCompaction' }, command, { ...command, id: 'wrong', turnId: 'turn-1' },
      ] }] }
    })
    await reader.readPage('thread', 1, '')
    await expect(reader.readItems('thread', 'turn-0', ['command'], true)).resolves.toMatchObject({
      data: [{ turnId: 'turn-0', item: command }],
    })
    await expect(reader.readItems('thread', 'turn-0', ['wrong'], true)).rejects.toThrow('invalid entry')
  })

  it('returns an empty page for a thread that has not materialized', async () => {
    const rpc = async (method: string, raw: unknown): Promise<unknown> => {
      const params = raw as Record<string, unknown>
      if (method === 'thread/read') return { thread: { id: params.threadId, turns: [] } }
      throw new Error('thread/turns/list: not materialized yet')
    }
    const result = await new ThreadHistoryReader(rpc).readPage('thread', 10, '')
    expect(result.threadTurnStartIndex).toBe(0)
    expect(result.hasMoreOlder).toBe(false)
    expect((result.thread as Record<string, unknown>).turns).toEqual([])
  })
})

describe('ThreadHistoryReader paginated turn changes', () => {
  it('reads only distinct changed rollout IDs, restores their order and defers tool output and images', async () => {
    const requests: unknown[] = []
    const reader = new ThreadHistoryReader(async (method, params) => {
      requests.push([method, params])
      return { data: [
        { turnId: 'turn', item: { id: 'cmd', type: 'commandExecution' }, outputDeferred: true },
        { turnId: 'turn', item: { id: 'note', type: 'agentMessage', text: 'Hi' }, completedAtMs: 12 },
      ] }
    })
    const read = (itemIds: string[]) => reader.readChangedItems('thread', 'turn', itemIds)
    expect(await read([])).toEqual([])
    expect(await read(['note', 'cmd', 'cmd'])).toEqual([
      { id: 'note', type: 'agentMessage', text: 'Hi', completedAtMs: 12 },
      { id: 'cmd', type: 'commandExecution', outputDeferred: true },
    ])
    await expect(read(Array.from({ length: 101 }, (_, i) => 'item-' + i))).rejects.toThrow('Too many')
    expect(requests).toEqual([['thread/items/read', {
      threadId: 'thread', turnId: 'turn', itemIds: ['note', 'cmd'],
      deferOutput: { commandExecution: true, mcpToolCall: true }, deferImages: true,
    }]])
  })

  it('continues from an exclusive anchor and joins refreshed tools before new items without expanding output', async () => {
    const common = { threadId: 'thread', turnId: 'turn', deferImages: true, deferOutput: { commandExecution: true, mcpToolCall: true } }
    const list = { ...common, limit: 100, sortDirection: 'asc' }
    const calls: unknown[] = []
    const reader = new ThreadHistoryReader(async (method, raw) => {
      calls.push([method, raw])
      const { cursor } = raw as Record<string, unknown>
      if (method === 'thread/items/read') return { data: [
        { turnId: 'turn', item: { id: 'anchor', type: 'agentMessage', text: 'done' }, completedAtMs: 12 },
        { turnId: 'turn', item: { id: 'cmd', type: 'commandExecution', status: 'completed' }, outputDeferred: true },
      ] }
      if (method !== 'thread/items/list') throw new Error('unexpected ' + method)
      if (cursor === 'opaque') return { data: [
        { turnId: 'turn', item: { type: 'reasoning', id: 'hidden' } },
      ], nextCursor: null }
      return { data: [
        { turnId: 'turn', item: { id: 'mcp', type: 'mcpToolCall' }, outputDeferred: true, startedAtMs: 13 },
      ], nextCursor: 'opaque' }
    })
    const result = await reader.readTurnChanges('thread', 'turn', 'anchor', ['cmd', 'anchor', 'cmd', 'mcp'])
    expect(calls).toEqual([
      ['thread/items/list', { ...list, cursor: { type: 'item', itemId: 'anchor' } }],
      ['thread/items/list', { ...list, cursor: 'opaque' }],
      ['thread/items/read', { ...common, itemIds: ['cmd', 'anchor'] }],
    ])
    expect(result).toEqual({ lastItemId: 'hidden', items: [
      { id: 'cmd', type: 'commandExecution', status: 'completed', outputDeferred: true },
      { id: 'anchor', type: 'agentMessage', text: 'done', completedAtMs: 12 },
      { id: 'mcp', type: 'mcpToolCall', outputDeferred: true, startedAtMs: 13 },
      { id: 'hidden', type: 'reasoning' },
    ] })
  })

  it('keeps the original anchor when only older items change and limits refreshes to a single batch', async () => {
    const refresh = Array.from({ length: 100 }, (_, index) => 'cmd-' + index)
    const batches: number[] = []
    const reader = new ThreadHistoryReader(async (method, raw) => {
      if (method === 'thread/items/list') return { data: [], nextCursor: null }
      if (method !== 'thread/items/read') throw new Error('unexpected ' + method)
      const { itemIds } = raw as { itemIds: string[] }
      batches.push(itemIds.length)
      return { data: itemIds.map(id => ({ turnId: 'turn', item: { id, type: 'commandExecution' } })) }
    })
    const result = await reader.readTurnChanges('thread', 'turn', 'anchor', refresh)
    expect(result.lastItemId).toBe('anchor')
    expect(result.items.map(item => item.id)).toEqual(refresh)
    await expect(reader.readTurnChanges('thread', 'turn', 'anchor', [...refresh, 'extra'])).rejects.toThrow('Too many items')
    expect(batches).toEqual([100])
  })

  it('preserves empty cursors and propagates invalid anchors without replaying a full turn', async () => {
    const cursors: unknown[] = []
    const reader = new ThreadHistoryReader(async (method, raw) => {
      if (method !== 'thread/items/list') throw new Error('unexpected ' + method)
      const { cursor } = raw as Record<string, unknown>
      cursors.push(cursor)
      if (cursor) throw Object.assign(new Error('invalid item anchor'), { code: -32602 })
      return { data: [], nextCursor: null }
    })
    expect(await reader.readTurnChanges('thread', 'turn', '', ['pending'])).toEqual({ items: [], lastItemId: '' })
    await expect(reader.readTurnChanges('thread', 'turn', 'stale', [])).rejects.toMatchObject({ code: -32602 })
    expect(cursors).toEqual([null, { type: 'item', itemId: 'stale' }])
  })

  it.each([
    { reason: 'inclusive anchor', data: [{ turnId: 'turn', item: { id: 'anchor' } }], error: 'duplicate item' },
    { reason: 'wrong turn', data: [{ turnId: 'other', item: { id: 'new' } }], error: 'invalid entry' },
  ])('rejects a list with $reason', async ({ data, error }) => {
    const reader = new ThreadHistoryReader(async () => ({ data }))
    await expect(reader.readTurnChanges('thread', 'turn', 'anchor', [])).rejects.toThrow(error)
  })

  it.each([
    { reason: 'wrong thread', entry: { threadId: 'other', turnId: 'turn', item: { id: 'cmd' } }, error: 'invalid entry' },
    { reason: 'unrequested ID', entry: { turnId: 'turn', item: { id: 'other' } }, error: 'unexpected item' },
  ])('rejects a refresh with $reason', async ({ entry, error }) => {
    const reader = new ThreadHistoryReader(async method => ({ data: method === 'thread/items/list' ? [] : [entry] }))
    await expect(reader.readTurnChanges('thread', 'turn', 'anchor', ['cmd'])).rejects.toThrow(error)
  })
})

describe('ThreadHistoryReader legacy turn changes', () => {
  it('reads only the latest turn and returns refreshed and new items once in transcript order', async () => {
    const server = fakeServer(2)
    const command = { id: 'cmd', type: 'commandExecution', status: 'completed' }
    const anchor = { id: 'anchor', type: 'mcpToolCall', status: 'completed' }
    const reply = { id: 'reply', type: 'agentMessage', text: 'done' }
    const reader = new ThreadHistoryReader(async (method, raw) => {
      const result = await server.rpc(method, raw)
      if (method !== 'thread/turns/list' || (raw as Record<string, unknown>).itemsView !== 'full') return result
      return { data: [{ id: 'turn-1', items: [{ id: 'prompt' }, command, anchor, reply] }], nextCursor: 'older' }
    })
    await reader.readPage('thread', 1, '')
    server.calls.length = 0
    const changes = await reader.readTurnChanges('thread', 'turn-1', 'anchor', ['anchor', 'cmd', 'cmd', 'reply'])
    expect(changes).toEqual({ items: [command, anchor, reply], lastItemId: 'reply' })
    expect(server.calls).toEqual([{
      method: 'thread/turns/list',
      params: { threadId: 'thread', sortDirection: 'desc', cursor: null, limit: 1, itemsView: 'full' },
    }])
    expect(await reader.readTurnChanges('thread', 'turn-1', 'reply', ['cmd'])).toEqual({
      items: [command], lastItemId: 'reply',
    })
  })

  it.each([
    { turnCount: 2, anchor: 'turn-1-item', reason: 'another turn is latest' },
    { turnCount: 1, anchor: 'missing', reason: 'the anchor is missing' },
    { turnCount: 0, anchor: 'missing', reason: 'the page is empty' },
  ])('keeps the anchor without replaying items when $reason', async ({ turnCount, anchor }) => {
    const server = fakeServer(turnCount)
    const reader = new ThreadHistoryReader(server.rpc)
    await reader.readPage('thread', 1, '')
    const changes = await reader.readTurnChanges('thread', 'turn-0', anchor, ['turn-0-item', 'turn-1-item'])
    expect(changes).toEqual({ items: [], lastItemId: anchor })
  })

  it('remembers an unsupported item list per thread and can refresh the anchor alone', async () => {
    const server = fakeServer(1)
    const reader = new ThreadHistoryReader(server.rpc)
    const first = await reader.readTurnChanges('thread', 'turn-0', '', [])
    expect(first).toMatchObject({ items: [{ id: 'turn-0-item' }], lastItemId: 'turn-0-item' })
    expect(await reader.readTurnChanges('thread', 'turn-0', first.lastItemId, [first.lastItemId])).toEqual(first)
    await reader.readTurnChanges('another', 'turn-0', '', [])
    expect(server.calls.map(({ method, params }) => [method, params.threadId])).toEqual([
      ['thread/items/list', 'thread'], ['thread/turns/list', 'thread'],
      ['thread/turns/list', 'thread'],
      ['thread/items/list', 'another'], ['thread/turns/list', 'another'],
    ])
  })
})
