import { afterEach, describe, expect, it, vi } from 'vitest'
import { rpcCall } from './codexRpcClient'
import { getThreadTitleCache, searchThreads, updateThreadReadState } from './codexGateway'
import { CodexApiError } from './codexErrors'
import { normalizeThreadItemV2 } from './normalizers/v2'
import type { UserInput } from './appServerDtos'
import { deleteProjectSessions, deleteThreadSession, forkThread, getEffectiveModelCatalog, getThreadDetail, pickCodexRateLimitSnapshot, restartCodexCli, resumeThread, revertThread, runProjectAutomation, saveModelCatalogConfig, startThread, startThreadTurn } from './codexGateway'
import { addQueuedThreadMessage, getThreadQueueState, getWebSearchMode, listLoadedThreads, removeQueuedThreadMessage, reorderQueuedThreadMessage, setCodexSpeedMode, setWebSearchMode, steerThreadTurn } from './codexGateway'
import { fetchThreadGeneratedImage, invalidateThreadGeneratedImage, fetchThreadUserImage, invalidateThreadUserImage, getArchivedThreadGroupsPage, getOlderThreadMessages, getThreadGroupsPage, getThreadItem, getThreadMessages, getThreadReviewResult, getThreadSummary, getThreadTurnChanges, updateThreadGoalSettings, updateThreadRunSettings, updateTurnRunSettings } from './codexGateway'

vi.mock('./codexRpcClient')

const rpc = vi.mocked(rpcCall)

function rpcRequests() {
  return rpc.mock.calls.map(([method, params]) => ({ method, params: params as Record<string, unknown> }))
}

afterEach(() => {
  rpc.mockReset()
  vi.unstubAllGlobals()
})

describe('workspace directories', () => {
  afterEach(() => {
    vi.resetModules()
  })

  it('keeps directory checks out of saved state and refreshes them after a reorder', async () => {
    const { getWorkspaceRootsState, setWorkspaceRootsState } = await import('./codexGateway')
    const project = 'C:\\project'
    const missing = 'C:\\old\\project'
    const alias = 'C:\\alias'
    const roots = { order: [project, missing], active: [project], labels: {}, projectOrder: [project, missing, alias] }
    const rootRealPaths = { ['\\\\?\\' + alias]: '\\\\?\\' + project, [missing]: null }
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ data: { ...roots, rootRealPaths } }))
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(Response.json({ data: { ...roots, rootRealPaths: { [missing]: missing } } }))
    vi.stubGlobal('fetch', fetch)

    const state = await getWorkspaceRootsState()
    expect(state).toMatchObject(roots)
    expect(state.rootRealPaths).toEqual({ [alias]: project, [missing]: null })
    state.rootRealPaths![missing] = missing
    expect((await getWorkspaceRootsState()).rootRealPaths?.[missing]).toBeNull()
    const projectOrder = [alias, project, missing]
    await setWorkspaceRootsState({ ...state, projectOrder })
    const saved = JSON.parse(fetch.mock.calls[1][1].body)
    expect(saved).toMatchObject({ ...roots, projectOrder })
    expect(saved).not.toHaveProperty('rootRealPaths')
    expect((await getWorkspaceRootsState()).rootRealPaths?.[missing]).toBe(missing)
  })

  it('does not let an older directory check replace a newly opened workspace', async () => {
    const { getWorkspaceRootsState, openProjectRoot } = await import('./codexGateway')
    let finishOldRequest!: (response: Response) => void
    const oldResponse = new Promise<Response>((resolve) => { finishOldRequest = resolve })
    const fetch = vi.fn()
      .mockReturnValueOnce(oldResponse)
      .mockResolvedValueOnce(Response.json({ data: { path: '/new' } }))
      .mockResolvedValueOnce(Response.json({ data: { order: ['/new', '/old'] } }))
    vi.stubGlobal('fetch', fetch)
    const previous = getWorkspaceRootsState()
    await openProjectRoot('/new')
    const current = getWorkspaceRootsState()
    finishOldRequest(Response.json({ data: { order: ['/old'] } }))
    expect((await previous).order).toEqual(['/old'])
    expect((await current).order).toEqual(['/new', '/old'])
    expect((await getWorkspaceRootsState()).order).toEqual(['/new', '/old'])
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})

describe('thread title cache', () => {
  it('distinguishes an empty cache from an unavailable title snapshot', async () => {
    const empty = { titles: {}, order: [] }
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ error: 'no snapshot' }))
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(Response.json({ data: empty })))

    await expect(getThreadTitleCache()).rejects.toThrow()
    await expect(getThreadTitleCache()).rejects.toThrow()
    await expect(getThreadTitleCache()).rejects.toThrow('offline')
    await expect(getThreadTitleCache()).resolves.toEqual(empty)
  })
})

describe('thread list ordering', () => {
  it('uses the app-server recency clock rather than metadata timestamps or creation time', async () => {
    const common = { cwd: '/repo', preview: '', turns: [] }
    rpc.mockResolvedValue({ data: [
      { ...common, id: 'renamed', createdAt: 3, updatedAt: 9, recencyAt: 4 },
      { ...common, id: 'active', createdAt: 1, updatedAt: 8, recencyAt: 8 },
      { ...common, id: 'new', createdAt: 5, updatedAt: 5, recencyAt: null },
    ], nextCursor: null })
    const updated = await getThreadGroupsPage()
    const created = await getThreadGroupsPage(null, 50, 'created')
    expect(rpcRequests()).toMatchObject([
      { method: 'thread/list', params: { sortKey: 'recency_at' } },
      { method: 'thread/list', params: { sortKey: 'created_at' } },
    ])
    expect(updated.groups[0]?.threads.map((row) => row.id)).toEqual(['active', 'new', 'renamed'])
    expect(created.groups[0]?.threads.map((row) => row.id)).toEqual(['new', 'renamed', 'active'])
    expect(updated.groups[0]?.threads.at(-1)?.updatedAtIso).toBe('1970-01-01T00:00:09.000Z')
  })
})

describe('thread read state', () => {
  const thread = { id: 'chat', cwd: '/repo', preview: 'hello', createdAt: 1, updatedAt: 2, turns: [] }
  const unread = { firstUnread: { type: 'turn', turnId: 'turn-2' }, revision: ' r1+/= ' }
  const read = { firstUnread: null, revision: 'r2' }
  const marked = { firstUnread: { type: 'threadStart' }, revision: 'r3' }

  it('attaches receipts by id before sorting and reads the latest receipt from metadata', async () => {
    rpc.mockResolvedValueOnce({
      data: [thread, { ...thread, id: 'other', updatedAt: 3 }, { ...thread, id: 'missing', updatedAt: 4 }],
      readStates: { other: read, chat: unread },
      nextCursor: null,
    }).mockResolvedValueOnce({ thread, readState: marked })

    const rows = (await getThreadGroupsPage()).groups[0]!.threads
    expect(rows.map(({ id, unread, readState }) => [id, unread, readState])).toEqual([
      ['missing', false, undefined], ['other', false, read], ['chat', true, unread],
    ])
    await expect(getThreadSummary('chat')).resolves.toMatchObject({ id: 'chat', unread: true, readState: marked })
  })

  it('keeps sidebar receipts for search-only threads without a follow-up read', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ data: {
      threadIds: ['chat', 'missing', 'other'],
      threads: [thread, { ...thread, id: 'missing' }, { ...thread, id: 'other' }],
      readStates: { other: read, chat: unread, missing: { revision: 'bad' } },
      indexedThreadCount: 3,
    } }))
    vi.stubGlobal('fetch', fetch)
    const { threads } = await searchThreads('hello')
    expect(threads.map(row => [row.id, row.unread, row.readState])).toEqual([
      ['chat', true, unread], ['missing', false, undefined], ['other', false, read],
    ])
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('ignores unavailable or malformed receipts without treating them as read', async () => {
    rpc.mockResolvedValueOnce({ data: [thread], readStates: null, nextCursor: null })
    expect((await getThreadGroupsPage()).groups[0]!.threads[0]).not.toHaveProperty('readState')
    for (const readState of [null, {}, { revision: 'r1' }, { ...read, revision: ' ' }, { ...read, revision: 1 },
      { ...unread, firstUnread: { type: 'turn', turnId: '' } }, { ...unread, firstUnread: { type: 'unknown' } }]) {
      rpc.mockResolvedValueOnce({ thread, readState })
      await expect(getThreadSummary('chat')).resolves.not.toHaveProperty('readState')
    }
  })

  it('sends exactly the revision seen for each read and unread action', async () => {
    rpc.mockResolvedValueOnce({ readState: read }).mockResolvedValueOnce({ readState: marked })
    await expect(updateThreadReadState('chat', 'read', unread.revision)).resolves.toEqual(read)
    await expect(updateThreadReadState('chat', 'unread', read.revision)).resolves.toEqual(marked)
    expect(rpcRequests()).toEqual([
      { method: 'thread/readState/update', params: { threadId: 'chat', operation: { type: 'read' }, expectedRevision: unread.revision } },
      { method: 'thread/readState/update', params: { threadId: 'chat', operation: { type: 'unread' }, expectedRevision: read.revision } },
    ])
  })

  it('refuses an unknown revision and propagates conflicts without retrying', async () => {
    await expect(updateThreadReadState('chat', 'read', ' ')).rejects.toThrow()
    expect(rpc).not.toHaveBeenCalled()
    const conflict = new CodexApiError('Read state conflict', { method: 'thread/readState/update', code: 'rpc_error' })
    rpc.mockRejectedValueOnce(conflict)
    await expect(updateThreadReadState('chat', 'read', unread.revision)).rejects.toBe(conflict)
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('rejects incomplete or contradictory acknowledgements', async () => {
    for (const readState of [null, { firstUnread: null }, { revision: 'r2' }, unread]) {
      rpc.mockResolvedValueOnce({ readState })
      await expect(updateThreadReadState('chat', 'read', unread.revision)).rejects.toMatchObject({
        method: 'thread/readState/update', code: 'invalid_response',
      })
    }
  })
})

describe('archived thread pages', () => {
  it('loads only the requested archive page and forwards the opaque cursor unchanged', async () => {
    const cursor = 'archive:older+/page=='
    const common = { cwd: '/repo', preview: '', createdAt: 1, updatedAt: 2, turns: [] }
    rpc.mockResolvedValueOnce({ data: [{ ...common, id: 'recent' }], nextCursor: cursor })
      .mockResolvedValueOnce({ data: [{ ...common, id: 'older' }], nextCursor: null })

    const first = await getArchivedThreadGroupsPage()
    expect(first).toMatchObject({ groups: [{ threads: [{ id: 'recent' }] }], nextCursor: cursor })
    expect(rpc).toHaveBeenCalledTimes(1)

    const second = await getArchivedThreadGroupsPage(first.nextCursor)
    expect(second).toMatchObject({ groups: [{ threads: [{ id: 'older' }] }], nextCursor: null })
    expect(rpcRequests()).toMatchObject([
      { method: 'thread/list', params: { archived: true, limit: 50, cursor: null } },
      { method: 'thread/list', params: { archived: true, limit: 50, cursor } },
    ])
  })

  it('propagates a failed archive page instead of reporting the end of the list', async () => {
    const failure = new CodexApiError('Archive unavailable', { method: 'thread/list', code: 'rpc_error', status: 503 })
    rpc.mockRejectedValueOnce(failure)
    await expect(getArchivedThreadGroupsPage('older')).rejects.toBe(failure)
  })
})

describe('thread generated image reads', () => {
  it('reads by exact persisted IDs and returns an HTTPS image URL', async () => {
    const controller = new AbortController()
    rpc.mockResolvedValueOnce({ url: 'https://images.example.test/generated.png' })

    await expect(fetchThreadGeneratedImage('thread opaque', 'turn/opaque', 'item + opaque', controller.signal))
      .resolves.toBe('https://images.example.test/generated.png')
    expect(rpcRequests()).toEqual([{
      method: 'thread/images/read',
      params: { threadId: 'thread opaque', turnId: 'turn/opaque', itemId: 'item + opaque', index: 0 },
    }])
    expect(rpc.mock.calls[0]?.[2]).toBeInstanceOf(AbortSignal)
    expect(rpc.mock.calls[0]?.[2]?.aborted).toBe(false)
  })

  it('accepts local results and wraps bare base64 results as PNG data URLs', async () => {
    rpc.mockResolvedValueOnce({ result: '/codex-local-image?path=%2Ffixture%2Fimage.png' })
      .mockResolvedValueOnce({ result: 'aGVsbG8=' })

    await expect(fetchThreadGeneratedImage('thread-local', 'turn-local', 'item-local'))
      .resolves.toBe('/codex-local-image?path=%2Ffixture%2Fimage.png')
    await expect(fetchThreadGeneratedImage('thread-base64', 'turn-base64', 'item-base64'))
      .resolves.toBe('data:image/png;base64,aGVsbG8=')
  })

  it('distinguishes line-wrapped JPEG data from absolute file paths', async () => {
    const jpeg = '/9j/4AAQSkZJRgABAQAAAQABAAD/2Q=='
    rpc.mockResolvedValueOnce({ result: jpeg.slice(0, 12) + '\r\n' + jpeg.slice(12) })
      .mockResolvedValueOnce({ result: '/tmp/finished image.jpg' })
    await expect(fetchThreadGeneratedImage('chat', 'turn', 'jpeg')).resolves.toBe('data:image/jpeg;base64,' + jpeg)
    await expect(fetchThreadGeneratedImage('chat', 'turn', 'path')).resolves.toBe('/codex-local-image?path=%2Ftmp%2Ffinished%20image.jpg')
  })

  it.each(['not an image', 'failed', 'pending', 'error 400', 'data:image/png;base64,not an image'])(
    'rejects a textual image response (%s)', async value => {
      rpc.mockResolvedValueOnce({ result: value })
      await expect(fetchThreadGeneratedImage('chat', 'turn', 'unreadable')).rejects.toMatchObject({
        method: 'thread/images/read', code: 'invalid_response',
      })
      expect(rpc).toHaveBeenCalledOnce()
    },
  )

  it('does not retain large inline images in the preview URL cache', async () => {
    const image = 'data:image/png;base64,iVBORw0KGgoA' + 'AAAA'.repeat(64 * 1024)
    const proxy = '/codex-local-image?path=%2Ffixture%2Ffallback.png'
    rpc.mockResolvedValueOnce({ url: image }).mockResolvedValueOnce({ result: proxy })
    await expect(fetchThreadGeneratedImage('chat', 'turn', 'fallback')).resolves.toBe(image)
    const next = await fetchThreadGeneratedImage('chat', 'turn', 'fallback')
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(next).toBe(proxy)
  })

  it.each(['turn', 'other-turn'])('checks the deferred image owner (%s) in single and incremental reads', async refTurn => {
    const item = { type: 'imageGeneration', id: 'draw', status: 'completed', imageRef: { turnId: refTurn, itemId: 'draw', index: 0 } }
    rpc.mockResolvedValueOnce({ data: [{ turnId: 'turn', item }] })
      .mockResolvedValueOnce({ threadId: 'chat', turnId: 'turn', lastItemId: 'draw', items: [item] })
    const single = await getThreadItem('chat', 'turn', 'draw')
    const delta = await getThreadTurnChanges('chat', 'turn', '', [])
    for (const message of [single, delta.messages[0]]) {
      expect(message.turnId).toBe('turn')
      expect(message.generatedImageRef).toBe(refTurn === 'turn' ? true : undefined)
    }
  })

  it('shares concurrent reads and caches the successful result for history reloads', async () => {
    let finishRead!: (value: unknown) => void
    rpc.mockReturnValueOnce(new Promise((resolve) => { finishRead = resolve }))

    const first = fetchThreadGeneratedImage('thread-cache', 'turn-cache', 'item-cache')
    const second = fetchThreadGeneratedImage('thread-cache', 'turn-cache', 'item-cache')
    expect(rpc).toHaveBeenCalledTimes(1)
    finishRead({ url: 'https://images.example.test/cached.png' })

    await expect(Promise.all([first, second])).resolves.toEqual([
      'https://images.example.test/cached.png', 'https://images.example.test/cached.png',
    ])
    await expect(fetchThreadGeneratedImage('thread-cache', 'turn-cache', 'item-cache'))
      .resolves.toBe('https://images.example.test/cached.png')
    expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('cancels the underlying read when its last consumer aborts', async () => {
    const controller = new AbortController()
    let rpcSignal: AbortSignal | undefined
    rpc.mockImplementation((_method, _params, signal) => new Promise((_resolve, reject) => {
      rpcSignal = signal
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))

    const pending = fetchThreadGeneratedImage('thread-abort', 'turn-abort', 'item-abort', controller.signal)
    controller.abort()
    await expect(pending).rejects.toBe(controller.signal.reason)
    expect(rpcSignal?.aborted).toBe(true)
  })

  it('rejects unreadable responses and lets a later retry issue a new request', async () => {
    rpc.mockResolvedValueOnce({ fileId: 'opaque-file' })
      .mockResolvedValueOnce({ result: 'data:image/png;base64,not base64!' })
      .mockResolvedValueOnce({ result: 'aGVsbG8=' })

    await expect(fetchThreadGeneratedImage('thread-retry', 'turn-retry', 'item-retry')).rejects.toMatchObject({
      method: 'thread/images/read', code: 'invalid_response',
    })
    await expect(fetchThreadGeneratedImage('thread-retry', 'turn-retry', 'item-retry')).rejects.toMatchObject({
      method: 'thread/images/read', code: 'invalid_response',
    })
    await expect(fetchThreadGeneratedImage('thread-retry', 'turn-retry', 'item-retry'))
      .resolves.toBe('data:image/png;base64,aGVsbG8=')
    expect(rpc).toHaveBeenCalledTimes(3)
  })

  it('renews an expired generated result at index zero without invalidating other owners', async () => {
    const old = '/codex-local-image?path=%2Ffixture%2Fold-generated.png'
    const fresh = '/codex-local-image?path=%2Ffixture%2Fnew-generated.png'
    rpc.mockResolvedValueOnce({ result: old }).mockResolvedValueOnce({ url: fresh }).mockResolvedValueOnce({ url: fresh })

    await expect(fetchThreadGeneratedImage('thread', 'turn-a', 'draw')).resolves.toBe(old)
    await expect(fetchThreadGeneratedImage('thread', 'turn-b', 'draw')).resolves.toBe(fresh)
    invalidateThreadGeneratedImage('thread', 'turn-a', 'draw', old)
    await expect(fetchThreadGeneratedImage('thread', 'turn-a', 'draw')).resolves.toBe(fresh)
    invalidateThreadGeneratedImage('thread', 'turn-a', 'draw', old)
    await expect(fetchThreadGeneratedImage('thread', 'turn-a', 'draw')).resolves.toBe(fresh)
    expect(rpcRequests().map(request => request.params)).toEqual([
      { threadId: 'thread', turnId: 'turn-a', itemId: 'draw', index: 0 },
      { threadId: 'thread', turnId: 'turn-b', itemId: 'draw', index: 0 },
      { threadId: 'thread', turnId: 'turn-a', itemId: 'draw', index: 0 },
    ])
  })
})

describe('user image attachments', () => {
  const ids = { threadId: 'album', turnId: 'turn', itemId: 'prompt' }
  const image = '/codex-local-image?path=%2Ffixture%2Fattachment.png'

  it('keeps only matching user references on incremental and exact reads without loading bytes', async () => {
    const { threadId, turnId, itemId } = ids
    const ref = { turnId, itemId, index: 1, sourceKey: 'prompt:0' }
    const item = { type: 'userMessage', id: itemId, content: [
      { type: 'text', text: 'Compare' }, { type: 'image', imageRef: ref },
      { type: 'image', imageRef: { ...ref, index: 2, turnId: 'other' } },
      { type: 'image', fileId: 'opaque' },
    ] }
    rpc.mockResolvedValueOnce({ data: [{ turnId, item }] })
      .mockResolvedValueOnce({ threadId, turnId, lastItemId: itemId, items: [item] })
    const single = await getThreadItem(threadId, turnId, itemId)
    const changes = await getThreadTurnChanges(threadId, turnId, '', [])
    for (const message of [single, ...changes.messages]) {
      expect(message).toMatchObject({ id: itemId, turnId, text: 'Compare' })
      expect(message.images).toEqual([{ index: 1, sourceKey: 'prompt:0' }, { index: 3, fileId: 'opaque' }])
    }
    expect(changes.messages).toHaveLength(1)
    expect(rpcRequests().map(call => call.method)).toEqual(['thread/items/read', 'codes/thread/turnChanges'])
  })

  it('separates original content positions, source identities and generation results in the image cache', async () => {
    const sources = [{ index: 0 }, { index: 3, sourceKey: 'a+/=:1' }, { index: 3, sourceKey: 'b:1' },
      { index: 3, fileId: 'file-a' }, { index: 3, fileId: 'file-b' }]
    rpc.mockResolvedValueOnce({ result: 'aGVsbG8=' })
    await fetchThreadGeneratedImage('album', 'turn', 'prompt')
    const urls = sources.map((_, n) => image + n)
    for (const url of urls) rpc.mockResolvedValueOnce({ url })
    const fetchAll = () => Promise.all(sources.map(ref => fetchThreadUserImage('album', 'turn', 'prompt', ref)))
    expect(await fetchAll()).toEqual(urls)
    expect(await fetchAll()).toEqual(urls)
    expect(rpcRequests().slice(1)).toEqual(sources.map(({ index, sourceKey }) => ({
      method: 'thread/images/read', params: { ...ids, index, ...(sourceKey ? { sourceKey } : {}) },
    })))
  })

  it('shares a pending thumbnail with the editor and never drops the source key on retry', async () => {
    const ref = { index: 2, sourceKey: 'original:0' }
    const controller = new AbortController()
    const read = (signal?: AbortSignal) => fetchThreadUserImage('album', 'turn', 'prompt', ref, signal)
    const unavailable = new Error('image is unavailable')
    rpc.mockRejectedValueOnce(unavailable).mockResolvedValueOnce({ url: image })
    const preview = read(controller.signal)
    const edit = read()
    controller.abort()
    await expect(preview).rejects.toBe(controller.signal.reason)
    expect(rpc.mock.calls[0][2]?.aborted).toBe(false)
    await expect(edit).rejects.toBe(unavailable)
    expect(rpc).toHaveBeenCalledOnce()
    await expect(read()).resolves.toBe(image)
    expect(rpcRequests().map(call => call.params)).toEqual([{ ...ids, ...ref }, { ...ids, ...ref }])
  })

  it('does not read invalid slots or silently use a generated image for a user attachment', async () => {
    for (const ref of [{ index: -1 }, { index: 0.5 }, { index: 2 ** 32 }, { index: 2, sourceKey: '' }]) {
      await expect(fetchThreadUserImage('album', 'turn', 'bad', ref)).rejects.toMatchObject({ code: 'invalid_response' })
    }
    expect(rpc).not.toHaveBeenCalled()
    rpc.mockResolvedValueOnce({ result: image })
    await expect(fetchThreadUserImage('album', 'turn', 'bad', { index: 0 })).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('renews an expired attachment URL without evicting a fresh replacement on a delayed load error', async () => {
    const args = ['album', 'turn', 'expired', { index: 2, sourceKey: 'client:1' }] as const
    const fresh = '/codex-local-image?path=%2Ffixture%2Frenewed.png'
    rpc.mockResolvedValueOnce({ url: image }).mockResolvedValueOnce({ url: fresh })
    await expect(fetchThreadUserImage(...args)).resolves.toBe(image)
    invalidateThreadUserImage(...args, image)
    await expect(fetchThreadUserImage(...args)).resolves.toBe(fresh)
    invalidateThreadUserImage(...args, image)
    await expect(fetchThreadUserImage(...args)).resolves.toBe(fresh)
    expect(rpc).toHaveBeenCalledTimes(2)
  })
})

describe('active turn changes', () => {
  const request = { threadId: 'chat', turnId: 'turn' }
  const answer = { type: 'agentMessage', id: 'answer', text: 'First words' }
  const writing = { ...answer, startedAtMs: 1700000000000, completedAtMs: null }

  it('anchors on the last raw item of the active turn, including invisible or expanded items', async () => {
    const load = (items: object[], status = 'inProgress') => {
      rpc.mockResolvedValueOnce({
        thread: { id: 'chat', turns: [
          { id: 'old', status: 'completed', items: [answer] },
          { id: 'turn', status, items, diff: '' },
        ] },
        threadTurnStartIndex: 0, hasMoreOlder: false,
      })
      return getThreadDetail('chat')
    }
    const user = { type: 'userMessage', id: 'user', content: [{ type: 'futureInput' }] }
    const projected = await load([user])
    expect(projected.messages.map(message => message.id)).toEqual(['answer', 'user:user-content:0', 'turn:diff'])
    expect(projected.activeTurnLastItemId).toBe('user')
    await expect(load([user, { type: 'reasoning', id: 'hidden' }])).resolves.toMatchObject({ activeTurnLastItemId: 'hidden' })
    await expect(load([writing])).resolves.toMatchObject({
      activeTurnLastItemId: 'answer', refreshTextItemId: 'answer',
    })
    await expect(load([answer])).resolves.not.toHaveProperty('refreshTextItemId')
    await expect(load([])).resolves.not.toHaveProperty('activeTurnLastItemId')
    await expect(load([answer], 'completed')).resolves.not.toHaveProperty('activeTurnLastItemId')
  })

  it('uses the bridge cursor even if the last item or the entire turn was filtered', async () => {
    const load = (items: object[], status = 'inProgress', lastItemId = 'hidden') => {
      const turn = { id: 'turn', status, completedAt: null, items, lastItemId }
      rpc.mockResolvedValueOnce({ thread: { id: 'chat', turns: [turn] }, threadTurnStartIndex: 0, hasMoreOlder: false })
      return getThreadDetail('chat')
    }
    for (const items of [[writing], []]) {
      const active = await load(items)
      expect(active.activeTurnLastItemId).toBe('hidden')
      expect(active).not.toHaveProperty('refreshTextItemId')
      const interrupted = await load(items, 'interrupted')
      expect(interrupted.interruptedTurnCursor).toEqual({ turnId: 'turn', lastItemId: 'hidden' })
    }
    await expect(load([writing], 'inProgress', 'answer')).resolves.toMatchObject({ refreshTextItemId: 'answer' })
    await expect(load([answer], 'inProgress', 'turn:diff')).resolves.toMatchObject({ activeTurnLastItemId: 'answer' })
    await expect(load([], 'inProgress', 'turn-summary:turn')).resolves.not.toHaveProperty('activeTurnLastItemId')
  })

  it.each(['completed', 'failed', 'interrupted'])('preserves a raw notLoaded shell beside the normalized %s outcome', async status => {
    rpc.mockResolvedValueOnce({
      thread: {
        id: 'chat',
        status: { type: 'notLoaded' },
        turns: [{ id: 'turn', status, completedAt: status === 'completed' ? 1700000001 : null, items: [answer] }],
      },
      threadTurnStartIndex: 0, hasMoreOlder: false,
    })

    const snapshot = await getThreadDetail('chat')
    expect(snapshot.unloaded).toBe(true)
    expect(snapshot.messages).toEqual(status === 'interrupted'
      ? [
          expect.objectContaining({ id: 'answer' }),
          expect.objectContaining({ id: 'turn-summary:turn', messageType: 'worked', text: 'You stopped' }),
        ]
      : [expect.objectContaining({ id: 'answer' })])
  })

  it('does not mark loaded or idle shells as unloaded', async () => {
    for (const status of [{ type: 'idle' }, { type: 'active', activeFlags: [] }]) {
      rpc.mockResolvedValueOnce({
        thread: { id: 'chat', status, turns: [{ id: 'turn', status: 'completed', items: [answer] }] },
        threadTurnStartIndex: 0, hasMoreOlder: false,
      })
      const snapshot = await getThreadDetail('chat')
      expect(snapshot).not.toHaveProperty('unloaded')
    }
  })

  it('keeps an undated interrupted cursor separate from active state until the same external turn is confirmed', async () => {
    const load = (completedAt: number | null, interruptedByRestartTurnId?: string) => {
      const items = [writing]
      const turn = { id: 'legacy', status: 'interrupted', completedAt, items }
      rpc.mockResolvedValueOnce({
        thread: { id: 'chat', status: { type: 'notLoaded' }, interruptedByRestartTurnId, turns: [turn] },
        threadTurnStartIndex: 0, hasMoreOlder: false,
      })
      return getThreadDetail('chat')
    }
    const snapshot = await load(null)
    expect(snapshot).toMatchObject({
      activeTurnId: '', inProgress: false,
      interruptedTurnCursor: { turnId: 'legacy', lastItemId: 'answer', refreshTextItemId: 'answer' },
    })
    expect(snapshot).not.toHaveProperty('activeTurnLastItemId')
    expect(snapshot).not.toHaveProperty('refreshTextItemId')
    await expect(load(1700000001)).resolves.not.toHaveProperty('interruptedTurnCursor')
    await expect(load(null, 'legacy')).resolves.not.toHaveProperty('interruptedTurnCursor')
  })

  it('preserves order, time, deferred output and ungrouped collaboration rows across a hidden cursor', async () => {
    const controller = new AbortController()
    const collab = { type: 'collabAgentToolCall', receiverThreadIds: ['worker'], status: 'completed' }
    rpc.mockResolvedValueOnce({ ...request, lastItemId: 'hidden', items: [
      { id: 'cmd', type: 'commandExecution', command: 'pwd', status: 'completed', aggregatedOutput: null, outputDeferred: true },
      { ...collab, id: 'spawn', tool: 'spawnAgent' },
      { ...collab, id: 'wait', tool: 'wait' },
      writing,
    ] })
    const changes = await getThreadTurnChanges('chat', 'turn', 'cmd', ['cmd'], controller.signal)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('codes/thread/turnChanges', {
      ...request, afterItemId: 'cmd', refreshItemIds: ['cmd'],
    }, controller.signal)
    expect(changes.lastItemId).toBe('hidden')
    expect(changes).not.toHaveProperty('refreshTextItemId')
    expect(changes.messages).toMatchObject([
      { id: 'cmd', turnId: 'turn', outputDeferred: true, commandExecution: { status: 'completed', aggregatedOutput: '' } },
      { id: 'spawn', turnId: 'turn', toolCall: { action: 'spawnAgent' } },
      { id: 'wait', turnId: 'turn', toolCall: { action: 'wait' } },
      { id: 'answer', turnId: 'turn', sentAtIso: '2023-11-14T22:13:20.000Z', text: 'First words' },
    ])
  })

  it('accepts an empty first page, unchanged anchors and a cursor advancing past filtered items', async () => {
    for (const [before, after] of [['', ''], ['answer', 'answer'], ['answer', 'hidden']]) {
      rpc.mockResolvedValueOnce({ ...request, lastItemId: after, items: [] })
      await expect(getThreadTurnChanges('chat', 'turn', before, [])).resolves.toEqual({ lastItemId: after, messages: [] })
    }
  })

  it('keeps a legacy 2 MiB answer as a cursor without requesting its text again', async () => {
    const item = { ...answer, text: 'x'.repeat(2 * 1024 * 1024), startedAtMs: null, completedAtMs: null }
    for (const status of ['inProgress', 'interrupted']) {
      const turn = { id: 'turn', status, completedAt: null, items: [item] }
      rpc.mockResolvedValueOnce({ thread: { id: 'chat', turns: [turn] }, threadTurnStartIndex: 0, hasMoreOlder: false })
      const snapshot = await getThreadDetail('chat')
      expect(snapshot).not.toHaveProperty('refreshTextItemId')
      if (status === 'inProgress') expect(snapshot.activeTurnLastItemId).toBe('answer')
      else expect(snapshot.interruptedTurnCursor).toEqual({ turnId: 'turn', lastItemId: 'answer' })
    }
    rpc.mockResolvedValueOnce({ ...request, lastItemId: 'answer', items: [item] })
    const changes = await getThreadTurnChanges('chat', 'turn', '', [])
    expect(changes.lastItemId).toBe('answer')
    expect(changes).not.toHaveProperty('refreshTextItemId')
  })

  it('refreshes only an explicitly unfinished text tail and clears it when the same item completes', async () => {
    for (const item of [writing, { ...answer, type: 'plan', status: 'inProgress' }]) {
      rpc.mockResolvedValueOnce({ ...request, lastItemId: 'answer', items: [item] })
      await expect(getThreadTurnChanges('chat', 'turn', '', [])).resolves.toMatchObject({ refreshTextItemId: 'answer' })
    }
    for (const item of [
      { ...answer, completedAtMs: null }, { ...writing, startedAtMs: 0 }, { ...writing, startedAtMs: -1 },
      { ...writing, completedAtMs: 1700000001000 }, { ...writing, status: 'completed' }, { ...writing, status: 'interrupted' },
      { ...writing, status: 'inProgress', completedAt: 1700000001 }, { ...writing, startedAtMs: Number.MAX_VALUE },
    ]) {
      rpc.mockResolvedValueOnce({ ...request, lastItemId: 'answer', items: [item] })
      await expect(getThreadTurnChanges('chat', 'turn', 'answer', ['answer'])).resolves.not.toHaveProperty('refreshTextItemId')
    }
  })

  it('rejects mismatched origins, malformed items and synthetic ids before advancing the cursor', async () => {
    const valid = { ...request, lastItemId: 'answer', items: [answer] }
    for (const invalid of [
      { threadId: 'other' }, { turnId: 'other' }, { items: null }, { items: [null] },
      { items: [answer, answer] }, { items: [{ ...answer, turnId: 'other' }] },
      { items: [{ ...answer, id: '  ' }] }, { items: [{ ...answer, type: 17 }] }, { items: [{ ...answer, text: null }] },
      { items: [{ ...answer, outputDeferred: 'false' }] }, { items: [{ ...answer, id: 'turn:diff' }] },
      { lastItemId: undefined }, { lastItemId: '' }, { lastItemId: ' ' },
      { lastItemId: 'turn-summary:turn' }, { lastItemId: 'input:user-content:1' },
    ]) {
      rpc.mockResolvedValueOnce({ ...valid, ...invalid })
      await expect(getThreadTurnChanges('chat', 'turn', 'before', [])).rejects.toMatchObject({
        method: 'codes/thread/turnChanges', code: 'invalid_response',
      })
    }
  })
})

describe('thread history RPC', () => {
  it('carries trusted retry links through detail and older pages without loading other turns', async () => {
    const links = [
      { failedTurnId: 'retry-b', resumedTurnId: 'retry-c' },
      { failedTurnId: 'retry-a', resumedTurnId: 'retry-b' },
    ]
    rpc.mockImplementation(async (_method, params) => {
      const older = (params as Record<string, unknown>).beforeTurnId === 'retry-c'
      return {
        thread: { id: 'chat', turns: [{ id: older ? 'retry-a' : 'retry-c', status: 'completed', items: [] }] },
        threadTurnStartIndex: older ? 0 : 2, hasMoreOlder: !older, codesGoalRetryLinks: links,
      }
    })
    const expected = [links[1], links[0]]
    await expect(getThreadDetail('chat')).resolves.toMatchObject({ goalRetryLinks: expected, turnIndexByTurnId: { 'retry-c': 2 } })
    await expect(getOlderThreadMessages('chat', 'retry-c')).resolves.toMatchObject({ goalRetryLinks: expected, turnIndexByTurnId: { 'retry-a': 0 } })
    expect(rpcRequests()).toEqual([
      { method: 'thread/turn-page', params: { threadId: 'chat', limit: 10, deferDiff: true } },
      { method: 'thread/turn-page', params: { threadId: 'chat', beforeTurnId: 'retry-c', limit: 10, deferDiff: true } },
    ])
  })

  it('keeps history readable when retry metadata is absent or unsafe', async () => {
    const page = {
      thread: { id: 'chat', turns: [{ id: 'latest', status: 'completed', items: [] }] },
      threadTurnStartIndex: 0, hasMoreOlder: false,
    }
    for (const codesGoalRetryLinks of [undefined, null, [
      { failedTurnId: 'a', resumedTurnId: 'b' }, { failedTurnId: 'b', resumedTurnId: 'a' },
    ], [{ failedTurnId: 'a', resumedTurnId: 'b/unsafe' }]]) {
      rpc.mockResolvedValueOnce({ ...page, codesGoalRetryLinks })
      const detail = await getThreadDetail('chat')
      expect(detail).not.toHaveProperty('goalRetryLinks')
      expect(detail.turnIndexByTurnId).toEqual({ latest: 0 })
    }
    rpc.mockResolvedValueOnce({ ...page, codesGoalRetryLinks: [] })
    await expect(getThreadDetail('chat')).resolves.toHaveProperty('goalRetryLinks', [])
    expect(rpc).toHaveBeenCalledTimes(5)
  })

  it('normalizes a current activity snapshot without extra history requests or retained transport fields', async () => {
    const activity = { failedTurnId: 'retry-a', resumedTurnId: 'retry-b' }
    rpc.mockResolvedValueOnce({
      thread: { id: 'chat', turns: [{ id: 'retry-b', status: 'inProgress', items: [] }] },
      threadTurnStartIndex: 1, hasMoreOlder: true,
      codesGoalRetryActivity: { ...activity, threadId: 'chat', active: true, text: 'Do not retain this' },
    })
    const detail = await getThreadDetail('chat')
    expect(detail.goalRetryActivity).toEqual(activity)
    expect(detail.goalRetryActivity).not.toHaveProperty('text')
    expect(detail.turnIndexByTurnId).toEqual({ 'retry-b': 1 })
    expect(rpcRequests()).toEqual([{
      method: 'thread/turn-page', params: { threadId: 'chat', limit: 10, deferDiff: true },
    }])
  })

  it('distinguishes an explicit activity clear from absent or malformed snapshots', async () => {
    const page = {
      thread: { id: 'chat', turns: [{ id: 'latest', status: 'completed', items: [] }] },
      threadTurnStartIndex: 0, hasMoreOlder: false,
    }
    for (const codesGoalRetryActivity of [undefined, false, [], {},
      { failedTurnId: 'a', resumedTurnId: 'a' }, { failedTurnId: 'a', resumedTurnId: 'b/unsafe' }]) {
      rpc.mockResolvedValueOnce({ ...page, codesGoalRetryActivity })
      const detail = await getThreadDetail('chat')
      expect(detail).not.toHaveProperty('goalRetryActivity')
      expect(detail.turnIndexByTurnId).toEqual({ latest: 0 })
    }
    rpc.mockResolvedValueOnce({ ...page, codesGoalRetryActivity: null })
    await expect(getThreadDetail('chat')).resolves.toHaveProperty('goalRetryActivity', null)
    expect(rpc).toHaveBeenCalledTimes(7)
  })

  it('does not expose retry display metadata in a review result', async () => {
    rpc.mockResolvedValueOnce({
      thread: { id: 'chat', turns: [] }, threadTurnStartIndex: 0, hasMoreOlder: false,
      codesGoalRetryLinks: [{ failedTurnId: 'a', resumedTurnId: 'b' }],
      codesGoalRetryActivity: { failedTurnId: 'a', resumedTurnId: 'b' },
    })
    await expect(getThreadReviewResult('chat')).resolves.toEqual({ enteredReviewLabel: null, result: null })
    expect(rpcRequests()).toEqual([{
      method: 'thread/turn-page', params: { threadId: 'chat', mode: 'review', limit: 10, deferDiff: true },
    }])
  })

  it('keeps unfinished compaction in the live status, including a restored page, never in completed history', async () => {
    const page = (status: string, items: object[]) => ({
      thread: { id: 'chat', turns: [{ id: 'turn', status, items }] },
      threadTurnStartIndex: 7, hasMoreOlder: false,
    })
    const item = { type: 'contextCompaction', id: 'compact' }
    rpc.mockResolvedValueOnce(page('inProgress', [{ ...item, startedAtMs: 1_798_208_755_300, completedAtMs: null }]))
    await expect(getThreadDetail('chat')).resolves.toMatchObject({
      inProgress: true, activeTurnId: 'turn', activeTurnCompactionId: 'compact', messages: [],
    })
    for (const status of ['failed', 'interrupted']) {
      rpc.mockResolvedValueOnce(page(status, [item]))
      await expect(getThreadDetail('chat')).resolves.toMatchObject({ inProgress: false, messages: [] })
    }
    // An automatic compaction can finish while the main prompt is still running.
    rpc.mockResolvedValueOnce(page('inProgress', [{ ...item, completedAtMs: 1_798_208_766_020 }]))
    const result = await getThreadDetail('chat')
    expect(result.activeTurnCompactionId).toBeUndefined()
    expect(result.messages).toMatchObject([{ id: 'compact', toolCall: { status: 'completed' } }])
  })

  it('returns normalized start, completion and status metadata for each visible turn', async () => {
    rpc.mockResolvedValue({
      thread: { id: 'chat', turns: [
        { id: 'turn', status: 'completed', startedAt: 1_798_000_020, completedAt: '2026-12-25T00:00:30.000Z', items: [] },
      ] },
      threadTurnStartIndex: 7,
      hasMoreOlder: true,
    })
    await expect(getThreadDetail('chat')).resolves.toMatchObject({
      turnTimingById: {
        turn: { startedAt: 1_798_000_020, completedAt: Math.floor(Date.parse('2026-12-25T00:00:30.000Z') / 1000), status: 'completed' },
      },
    })
  })

  it('pages detail, transcript and review reads while keeping thread/read metadata only', async () => {
    const thread = { id: 'chat', preview: 'Hello', cwd: '/project', createdAt: 10, updatedAt: 20, turns: [] }
    const last = { totalTokens: 7000, inputTokens: 6000, cachedInputTokens: 100, outputTokens: 1000, reasoningOutputTokens: 0 }
    const tokenUsage = { last, total: { ...last, totalTokens: 32000 }, modelContextWindow: 100000 }
    rpc.mockImplementation(async (method, params) => {
      if (method === 'thread/read') return { thread }
      const { beforeTurnId, mode } = params as Record<string, unknown>
      const older = beforeTurnId === 'latest'
      const items = mode === 'review'
        ? [{ type: 'enteredReviewMode', review: 'Changes' }, { type: 'exitedReviewMode', review: 'No issues.' }]
        : [{ id: 'message', type: 'agentMessage', text: 'Hello' }]
      const turn = { id: older ? 'older' : 'latest', status: 'completed', items }
      return {
        thread: { ...thread, turns: [turn] }, threadTurnStartIndex: older ? 9 : 10, hasMoreOlder: !older,
        tokenUsage: older || mode ? undefined : tokenUsage,
      }
    })

    await expect(getThreadDetail('chat')).resolves.toMatchObject({
      messages: [{ id: 'message', turnIndex: 10 }], startTurnIndex: 10, turnIndexByTurnId: { latest: 10 }, hasMoreOlder: true,
      tokenUsage,
    })
    await expect(getOlderThreadMessages('chat', 'latest')).resolves.toMatchObject({
      messages: [{ id: 'message', turnIndex: 9 }], startTurnIndex: 9, turnIndexByTurnId: { older: 9 }, hasMoreOlder: false,
    })
    await expect(getThreadMessages('chat')).resolves.toMatchObject([{ id: 'message', turnIndex: 10 }])
    await expect(getThreadReviewResult('chat')).resolves.toMatchObject({ enteredReviewLabel: 'Changes', result: { reviewText: 'No issues.' } })
    await expect(getThreadSummary('chat')).resolves.toMatchObject({ id: 'chat' })
    expect(rpcRequests()).toEqual([
      { method: 'thread/turn-page', params: { threadId: 'chat', limit: 10, deferDiff: true } },
      { method: 'thread/turn-page', params: { threadId: 'chat', beforeTurnId: 'latest', limit: 10, deferDiff: true } },
      { method: 'thread/turn-page', params: { threadId: 'chat', limit: 10, deferDiff: true } },
      { method: 'thread/turn-page', params: { threadId: 'chat', mode: 'review', limit: 10, deferDiff: true } },
      { method: 'thread/read', params: { threadId: 'chat', includeTurns: false } },
    ])
  })

  it('rejects invalid pagination metadata without falling back to a full history read', async () => {
    rpc.mockResolvedValue({
      thread: { id: 'chat', turns: [] }, threadTurnStartIndex: -1, hasMoreOlder: false,
    })
    await expect(getOlderThreadMessages('chat', 'anchor')).rejects.toMatchObject({ method: 'thread/turn-page', code: 'invalid_response' })
    expect(rpc).toHaveBeenCalledOnce()
  })

  it('retrieves the full output of one saved item using its turn and item ids', async () => {
    const output = 'output\n'.repeat(20_000)
    const item = { id: 'cmd', type: 'commandExecution', command: 'pwd', status: 'completed', aggregatedOutput: output }
    rpc.mockResolvedValue({ data: [{ turnId: 'turn', item }] })
    await expect(getThreadItem('chat', 'turn', 'cmd')).resolves.toMatchObject({
      id: 'cmd', turnId: 'turn', commandExecution: { command: 'pwd', aggregatedOutput: output },
    })
    expect(rpcRequests()).toEqual([{
      method: 'thread/items/read', params: { threadId: 'chat', turnId: 'turn', itemIds: ['cmd'], deferImages: true },
    }])
  })

  it('never replaces a placeholder with another turn, another item or a second placeholder', async () => {
    const item = { id: 'cmd', type: 'commandExecution', command: 'pwd' }
    for (const data of [
      [],
      [{ threadId: 'different', turnId: 'turn', item }],
      [{ turnId: 'different', item }],
      [{ turnId: 'turn', item: { ...item, threadId: 'different' } }],
      [{ turnId: 'turn', item: { ...item, turnId: 'different' } }],
      [{ turnId: 'turn', item: { ...item, id: 'different' } }],
      [{ turnId: 'turn', item, outputDeferred: true }],
      [{ turnId: 'turn', item: { ...item, outputDeferred: true } }],
    ]) {
      rpc.mockResolvedValueOnce({ data })
      await expect(getThreadItem('chat', 'turn', 'cmd')).rejects.toMatchObject({ code: 'invalid_response', method: 'thread/items/read' })
    }
  })

  it('passes the abort signal to the item RPC when its tool card closes', async () => {
    const controller = new AbortController()
    rpc.mockImplementation((_method, _params, signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(signal.reason))
    }))
    const pending = getThreadItem('chat', 'turn', 'cmd', controller.signal)
    expect(rpc.mock.calls[0][2]).toBe(controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('loaded thread checks for goal continuation', () => {
  it('uses explicit goal settings on the initial resume and inherits the original settings for automatic recovery', async () => {
    rpc.mockResolvedValue({ thread: { id: 'goal', turns: [] } })
    await resumeThread('goal')
    await resumeThread('goal', {
      modelId: 'gpt-5.4', reasoningEffort: 'high', serviceTier: null,
      permissionOverrides: { permissions: ':read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user' },
    })
    await resumeThread('goal', {
      modelId: '', reasoningEffort: '', permissionOverrides: { sandboxPolicy: {
        type: 'workspaceWrite', writableRoots: ['/tmp/project'], networkAccess: false, excludeSlashTmp: true, excludeTmpdirEnvVar: true,
      } },
    })
    await expect(resumeThread('goal', {
      modelId: '', reasoningEffort: '', permissionOverrides: { sandboxPolicy: { type: 'externalSandbox', networkAccess: 'restricted' } },
    })).rejects.toThrow('selected permissions')
    await expect(resumeThread('goal', {
      modelId: '', reasoningEffort: '', permissionOverrides: { permissions: ':read-only', sandboxPolicy: { type: 'dangerFullAccess' } },
    })).rejects.toThrow('selected permissions')
    expect(rpcRequests()).toEqual([
      { method: 'thread/resume', params: { threadId: 'goal', excludeTurns: true, persistExtendedHistory: true } },
      { method: 'thread/resume', params: {
        threadId: 'goal', excludeTurns: true, persistExtendedHistory: true, model: 'gpt-5.4', serviceTier: null, config: { model_reasoning_effort: 'high' },
        permissions: ':read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user',
      } },
      { method: 'thread/resume', params: {
        threadId: 'goal', excludeTurns: true, persistExtendedHistory: true, sandbox: 'workspace-write', config: { sandbox_workspace_write: {
          writable_roots: ['/tmp/project'], network_access: false, exclude_slash_tmp: true, exclude_tmpdir_env_var: true,
        } },
      } },
    ])
  })

  it('applies the selected execution settings to subsequent goal turns without injecting a prompt', async () => {
    rpc.mockResolvedValue({})
    await updateThreadGoalSettings('existing', 'gpt-5.4', 'high', { permissions: ':read-only', serviceTier: null })
    expect(rpcRequests()).toEqual([{
      method: 'thread/settings/update',
      params: {
        threadId: 'existing', model: 'gpt-5.4', effort: 'high', permissions: ':read-only', serviceTier: null,
        collaborationMode: { mode: 'default', settings: { model: 'gpt-5.4', reasoning_effort: 'high', developer_instructions: null } },
      },
    }])
  })

  it('checks later pages and never treats a partial response as an empty list', async () => {
    rpc.mockResolvedValueOnce({ data: [], nextCursor: 'next' })
      .mockResolvedValueOnce({ data: ['active'], nextCursor: null })
    expect(await listLoadedThreads()).toEqual(['active'])
    expect(rpcRequests()).toEqual([
      { method: 'thread/loaded/list', params: {} },
      { method: 'thread/loaded/list', params: { cursor: 'next' } },
    ])
    rpc.mockResolvedValue({})
    await expect(listLoadedThreads()).rejects.toThrow('Invalid thread/loaded/list response')
  })
})

describe('run settings updates', () => {
  it('updates future thread settings with only selected run fields', async () => {
    rpc.mockResolvedValue({})

    await updateThreadRunSettings(' thread ', {
      modelId: ' gpt-5.4 ',
      reasoningEffort: 'high',
      serviceTier: null,
      collaborationMode: 'plan',
    })

    expect(rpcRequests()).toEqual([{
      method: 'thread/settings/update',
      params: {
        threadId: 'thread',
        model: 'gpt-5.4',
        effort: 'high',
        serviceTier: null,
        collaborationMode: {
          mode: 'plan',
          settings: { model: 'gpt-5.4', reasoning_effort: 'high', developer_instructions: null },
        },
      },
    }])
  })

  it('omits absent optional fields without clearing other thread settings', async () => {
    rpc.mockResolvedValue({})

    await updateThreadRunSettings('thread', { modelId: 'gpt-5.4' })

    expect(rpcRequests()).toEqual([{
      method: 'thread/settings/update',
      params: { threadId: 'thread', model: 'gpt-5.4' },
    }])
  })

  it('updates a running turn and preserves an explicit standard service tier', async () => {
    rpc.mockResolvedValue({ status: 'applied' })

    await updateTurnRunSettings(' thread ', ' turn ', {
      modelId: 'gpt-5.4',
      reasoningEffort: 'medium',
      serviceTier: null,
    })

    expect(rpcRequests()).toEqual([{
      method: 'turn/settings/update',
      params: { threadId: 'thread', turnId: 'turn', model: 'gpt-5.4', effort: 'medium', serviceTier: null },
    }])
  })

  it('rejects a targetUnavailable turn update so callers cannot continue with stale settings', async () => {
    rpc.mockResolvedValue({ status: 'targetUnavailable' })

    await expect(updateTurnRunSettings('thread', 'turn', { modelId: 'gpt-5.4' }))
      .rejects.toMatchObject({ code: 'invalid_response', method: 'turn/settings/update' })
    expect(rpcRequests()).toEqual([{
      method: 'turn/settings/update',
      params: { threadId: 'thread', turnId: 'turn', model: 'gpt-5.4' },
    }])
  })
})

describe('startThreadTurn collaboration mode payloads', () => {
  it('keeps the initial snapshot read-only and sends only the affected item or ids in queue operations', async () => {
    const messages = ['persistent', ''].map((reasoningEffort, index) => ({
      id: String(index), text: 'work', imageUrls: [], skills: [], fileAttachments: [],
      collaborationMode: 'plan' as const, modelId: 'submitted-model', reasoningEffort,
      serviceTier: index === 0 ? 'fast' as const : null,
      permissionOverrides: { permissions: ':workspace', approvalsReviewer: 'user' as const },
    }))
    const fetch = vi.fn().mockResolvedValue(Response.json({ data: { thread: messages } }))
    vi.stubGlobal('fetch', fetch)
    rpc.mockResolvedValue({ ok: true })
    expect(await getThreadQueueState()).toEqual({ thread: messages })
    await addQueuedThreadMessage('thread', messages[0])
    await addQueuedThreadMessage('thread', messages[1], 0)
    await reorderQueuedThreadMessage('thread', '1', '0')
    rpc.mockResolvedValueOnce({ message: messages[1], index: 1 })
    await expect(removeQueuedThreadMessage('thread', '1')).resolves.toEqual({ message: messages[1], index: 1 })
    expect(fetch).toHaveBeenCalledExactlyOnceWith('/codex-api/thread-queue-state')
    expect(rpcRequests()).toStrictEqual([
      { method: 'codes/queue/add', params: { threadId: 'thread', message: messages[0] } },
      { method: 'codes/queue/add', params: { threadId: 'thread', message: messages[1], index: 0 } },
      { method: 'codes/queue/reorder', params: { threadId: 'thread', queueId: '1', targetId: '0' } },
      { method: 'codes/queue/remove', params: { threadId: 'thread', queueId: '1' } },
    ])
  })

  it('rejects missing queue acknowledgements and never accepts a different image for editing', async () => {
    const message = { id: 'other', text: '', imageUrls: ['data:image/png;base64,AA=='], skills: [], fileAttachments: [], collaborationMode: 'default' as const }
    rpc.mockResolvedValueOnce({ message, index: 0 }).mockResolvedValue({})
    await expect(removeQueuedThreadMessage('thread', 'selected')).rejects.toMatchObject({ code: 'invalid_response' })
    await expect(addQueuedThreadMessage('thread', message)).rejects.toMatchObject({ code: 'invalid_response' })
    await expect(reorderQueuedThreadMessage('thread', 'selected', 'other')).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('distinguishes the persisted default speed from explicit per-thread and per-turn overrides', async () => {
    rpc.mockImplementation(async (_method, params) => ({
      thread: { id: 'created' }, serviceTier: (params as Record<string, unknown>).serviceTier ?? null,
    }))
    await setCodexSpeedMode('standard')
    expect(rpcRequests()[0]).toMatchObject({ method: 'config/batchWrite', params: {
      edits: [{ keyPath: 'service_tier', value: 'default', mergeStrategy: 'upsert' }], reloadUserConfig: true,
    } })
    for (const serviceTier of ['fast', null, undefined] as const) {
      const thread = await startThread('/project', 'model', serviceTier)
      expect(thread.speedMode).toBe(serviceTier === 'fast' ? 'fast' : 'standard')
      await startThreadTurn(thread.threadId, 'work', [], 'model', 'xhigh', undefined, [], 'plan', { permissions: ':workspace', serviceTier })
      const [start, turn] = rpcRequests().slice(-2)
      expect(start.params.serviceTier).toBe(serviceTier)
      expect(turn.params.serviceTier).toBe(serviceTier)
      expect(turn.params).toMatchObject({ permissions: ':workspace', effort: 'xhigh' })
    }
  })

  it.each(['default', 'plan'] as const)('submits the slider value consistently in %s mode', async (mode) => {
    rpc.mockResolvedValue({ turn: { id: 'turn' } })
    await startThreadTurn('thread', 'run', [], 'long', 'persistent', undefined, [], mode)
    await startThreadTurn('thread', 'run', [], 'fixed', undefined, undefined, [], mode)
    const requests = rpcRequests()
    expect(requests[0].params).toMatchObject({
      model: 'long', effort: 'persistent',
      collaborationMode: { mode, settings: { model: 'long', reasoning_effort: 'persistent' } },
    })
    expect(requests[1].params).not.toHaveProperty('effort')
    expect(requests[1].params.collaborationMode).toMatchObject({ mode, settings: { model: 'fixed', reasoning_effort: null } })
  })

  it('sends default collaboration mode explicitly after a plan turn', async () => {
    rpc.mockResolvedValue({ turn: { id: 'turn' } })

    await startThreadTurn('thread-1', 'make a plan', [], 'gpt-5.4', 'medium', undefined, [], 'plan')
    await startThreadTurn('thread-1', 'implement it', [], 'gpt-5.4', 'medium', undefined, [], 'default')

    const requests = rpcRequests()
    expect(requests).toHaveLength(2)
    expect(requests[0].method).toBe('turn/start')
    expect(requests[0].params.collaborationMode).toEqual({
      mode: 'plan',
      settings: {
        model: 'gpt-5.4',
        reasoning_effort: 'medium',
        developer_instructions: null,
      },
    })
    expect(requests[1].method).toBe('turn/start')
    expect(requests[1].params.collaborationMode).toEqual({
      mode: 'default',
      settings: {
        model: 'gpt-5.4',
        reasoning_effort: 'medium',
        developer_instructions: null,
      },
    })
  })
})

describe('steerThreadTurn', () => {
  it('resends stored images in their selected slots without placing IDs in the prompt, attachments or settings', async () => {
    const imageFiles = [{ index: 2, fileId: 'file-b' }, { index: 0, fileId: 'file-a' }]
    const imageUrls = ['/codex-local-image?path=%2Ftmp%2Fsample.png', 'data:image/png;base64,aGVsbG8=']
    rpc.mockResolvedValueOnce({ turn: { id: 'active' } }).mockResolvedValueOnce({ turnId: 'active' })
    await startThreadTurn('thread', 'draw', imageUrls, 'model', undefined, [], [], undefined, { imageFiles, permissions: ':workspace' })
    await steerThreadTurn('thread', 'active', { text: 'draw', imageUrls, imageFiles })
    const input = [
      { type: 'text', text: '# Files mentioned by the user:\n\n## sample.png: /tmp/sample.png\n\n## My request for Codex:\n\ndraw\n', text_elements: [] },
      { type: 'image', fileId: 'file-a' }, { type: 'localImage', path: '/tmp/sample.png' },
      { type: 'image', fileId: 'file-b' }, { type: 'image', url: imageUrls[1] },
    ]
    expect(rpcRequests()).toStrictEqual([
      { method: 'turn/start', params: { threadId: 'thread', input, model: 'model', permissions: ':workspace',
        attachments: [{ label: 'sample.png', path: '/tmp/sample.png', fsPath: '/tmp/sample.png' }] } },
      { method: 'turn/steer', params: { threadId: 'thread', expectedTurnId: 'active', input } },
    ])
  })

  it('rejects invalid stored-image order rather than silently dropping or moving an attachment', async () => {
    const first = { index: 0, fileId: 'image-id' }
    for (const imageFiles of [[{ ...first, index: 1 }], [first, first], [{ ...first, fileId: ' ' }]]) {
      await expect(steerThreadTurn('thread', 'active', { text: '', imageFiles })).rejects.toThrow('Invalid saved image')
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('steers the active turn with the same mixed input as a new turn, without resending turn settings', async () => {
    const message = {
      text: 'check these',
      imageUrls: ['/codex-local-image?path=%2Ftmp%2Fscreen%20shot.png', 'data:image/png;base64,aGVsbG8='],
      skills: [{ name: 'review', path: '/skills/review/SKILL.md' }],
      fileAttachments: [{ label: 'notes.md', path: '/project/notes.md', fsPath: '/project/notes.md' }],
      modelId: 'other',
      permissionOverrides: { permissions: ':workspace' },
    }
    rpc.mockResolvedValueOnce({ turn: { id: 'active' } }).mockResolvedValueOnce({ turnId: 'active' })
    await startThreadTurn('thread', message.text, message.imageUrls, 'model', 'high', message.skills, message.fileAttachments)
    await expect(steerThreadTurn('thread', 'active', message)).resolves.toBe('active')
    const [start, steer] = rpcRequests()
    expect(steer).toEqual({ method: 'turn/steer', params: { threadId: 'thread', expectedTurnId: 'active', input: start.params.input } })
    const content = steer.params.input as UserInput[]
    expect(content).toMatchObject([
      { type: 'text', text: expect.stringContaining('## notes.md: /project/notes.md'), text_elements: [] },
      { type: 'localImage', path: '/tmp/screen shot.png' },
      { type: 'image', url: message.imageUrls[1] },
      { type: 'skill', ...message.skills[0] },
    ])
    expect(normalizeThreadItemV2({ id: 'steered', type: 'userMessage', content })).toMatchObject([{
      text: message.text, images: message.imageUrls, skills: message.skills,
      fileAttachments: [{ label: 'notes.md', path: '/project/notes.md' }],
    }])
  })

  it('passes distinct client IDs for identical direct and queued steers, separate from the queue ID', async () => {
    rpc.mockResolvedValue({ turnId: 'active' })
    await steerThreadTurn('thread', 'active', { text: 'again', clientUserMessageId: 'local-1' })
    await steerThreadTurn('thread', 'active', { text: 'again', clientUserMessageId: 'local-2' }, 'q2')
    const common = { threadId: 'thread', expectedTurnId: 'active', input: [{ type: 'text', text: 'again', text_elements: [] }] }
    expect(rpcRequests()).toEqual([
      { method: 'turn/steer', params: { ...common, clientUserMessageId: 'local-1' } },
      { method: 'codes/queue/steer', params: { ...common, clientUserMessageId: 'local-2', queueId: 'q2' } },
    ])
  })

  it('claims a queued steer once and never falls back to another send on a conflict', async () => {
    const conflict = new CodexApiError('Already claimed', { method: 'codes/queue/steer', code: 'rpc_error', status: 409 })
    rpc.mockRejectedValue(conflict)
    await expect(steerThreadTurn('thread', 'active', { text: 'queued' }, 'q1')).rejects.toBe(conflict)
    expect(rpcRequests()).toEqual([{ method: 'codes/queue/steer', params: {
      threadId: 'thread', expectedTurnId: 'active', queueId: 'q1', input: [{ type: 'text', text: 'queued', text_elements: [] }],
    } }])
  })

  it('never steers without an active turn or with a blank queue ID', async () => {
    await expect(steerThreadTurn('thread', '  ', { text: 'draft' })).rejects.toThrow('expectedTurnId')
    await expect(steerThreadTurn('thread', 'active', { text: 'draft' }, '  ')).rejects.toThrow('queueId')
    expect(rpc).not.toHaveBeenCalled()
  })

  it.each([{}, { turnId: 'other' }, { turn: { id: 'active' } }])('rejects a missing or different turn ID: %j', async (response) => {
    rpc.mockResolvedValue(response)
    await expect(steerThreadTurn('thread', 'active', { text: 'draft' })).rejects.toMatchObject({
      code: 'invalid_response', method: 'turn/steer',
    })
    expect(rpc).toHaveBeenCalledTimes(1)
  })
})

describe('destructive session deletion endpoints', () => {
  it('deletes a single thread session through the local bridge', async () => {
    rpc.mockResolvedValue({})

    await expect(deleteThreadSession('thread-1')).resolves.toEqual({ deletedThreadIds: ['thread-1'] })
    expect(rpcRequests()).toEqual([{ method: 'thread/delete', params: { threadId: 'thread-1' } }])
  })

  it('deletes project sessions by exact cwd through the local bridge', async () => {
    const requests: Array<{ url: string; method: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), method: init?.method ?? 'GET' })
      return new Response(JSON.stringify({ data: { deletedThreadIds: ['thread-1', 'thread-2'] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await expect(deleteProjectSessions('/tmp/project one')).resolves.toEqual({ deletedThreadIds: ['thread-1', 'thread-2'] })
    expect(requests).toEqual([
      { url: '/codex-api/project-sessions?cwd=%2Ftmp%2Fproject+one', method: 'DELETE' },
    ])
  })
})

describe('model catalog endpoints', () => {
  it('distinguishes explicit empty and single-stop capabilities without inventing slider values', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [
      { id: 'fixed', reasoningEfforts: [], defaultReasoningEffort: 'medium', supportsFastMode: false },
      { id: 'single', reasoningEfforts: ['max', 'max'], defaultReasoningEffort: 'high', supportsFastMode: true },
      { id: 'no-metadata' },
    ] }))))
    const { options } = await getEffectiveModelCatalog()
    expect(options[0]).toMatchObject({ reasoningEfforts: [], defaultReasoningEffort: '', supportsFastMode: false })
    expect(options[1]).toMatchObject({ reasoningEfforts: ['max'], defaultReasoningEffort: 'max', supportsFastMode: true })
    expect(options[2]).not.toHaveProperty('supportsFastMode')
  })

  it('loads and normalizes the effective model catalog', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data: [
        {
          id: 'gpt-5.4',
          label: 'GPT 5.4',
          source: 'provider',
          isHidden: false,
          isSelectable: true,
          reasoningEfforts: ['high', 'max', 'ultra'],
          defaultReasoningEffort: 'ultra',
        },
      ],
      defaultModel: 'gpt-5.4',
      defaultReasoningEffort: 'max',
      configuredModelIds: ['gpt-5.4'],
      configText: '{}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: null,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })))

    await expect(getEffectiveModelCatalog()).resolves.toEqual({
      options: [
        {
          id: 'gpt-5.4',
          label: 'GPT 5.4',
          source: 'provider',
          isHidden: false,
          isSelectable: true,
          reasoningEfforts: ['high', 'max', 'ultra'],
          defaultReasoningEffort: 'ultra',
        },
      ],
      defaultModel: 'gpt-5.4',
      defaultReasoningEffort: 'max',
      configuredModelIds: ['gpt-5.4'],
      configText: '{}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })
  })

  it('sends catalog config text and surfaces validation errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      error: 'models[0].id is required',
    }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    })))

    await expect(saveModelCatalogConfig('{ "models": [{}] }')).rejects.toThrow('models[0].id is required')
  })

  it('normalizes the resume reasoning effort from the bridge response', async () => {
    rpc.mockResolvedValue({ model: 'gpt-5.4', reasoningEffort: 'max', thread: { turns: [] } })

    await expect(resumeThread('thread-1')).resolves.toMatchObject({
      model: 'gpt-5.4',
      reasoningEffort: 'max',
    })
  })

  it('accepts thread settings in the read envelope when fields are absent from the thread', async () => {
    rpc.mockResolvedValue({
      model: 'configured-model', reasoningEffort: 'xhigh', serviceTier: 'fast', thread: { id: 'thread', turns: [] },
      threadTurnStartIndex: 0, hasMoreOlder: false,
    })
    await expect(getThreadDetail('thread')).resolves.toMatchObject({
      context: { model: 'configured-model', effort: 'xhigh' }, speedMode: 'fast',
    })
  })

  it('verifies the last interrupted turn against the requested thread on read and resume', async () => {
    const thread = { id: 'chat', status: { type: 'idle' }, turns: [{ id: 'lost', status: 'interrupted', items: [] }] }
    rpc.mockResolvedValue({ thread, threadTurnStartIndex: 0, hasMoreOlder: false })
    expect((await getThreadDetail('chat')).lastInterruptedTurnId).toBe('lost')
    expect((await resumeThread('chat')).lastInterruptedTurnId).toBe('lost')
    await expect(getThreadDetail('other')).rejects.toMatchObject({ code: 'invalid_response' })
    expect((await resumeThread('other')).lastInterruptedTurnId).toBeUndefined()
    thread.status.type = 'active'
    expect((await getThreadDetail('chat')).lastInterruptedTurnId).toBeUndefined()
    thread.status.type = 'idle'
    thread.turns.push({ id: 'later', status: 'completed', items: [] })
    expect((await resumeThread('chat')).lastInterruptedTurnId).toBeUndefined()
  })

  it('reads the running turn effort and timestamp separately from future composer settings', async () => {
    const thread = {
      id: 'thread-tui', model: 'thread-model', serviceTier: null,
      status: { type: 'active' }, activeTurnId: 'turn-tui', reasoningEffort: 'high',
      activeTurnReasoningEffort: 'persistent', activeTurnStartedAtMs: 1798106400000,
      turns: [{ id: 'turn-tui', status: 'inProgress', startedAt: 1798106300, items: [] }],
    }
    rpc.mockResolvedValue({
      model: 'other-model', reasoningEffort: 'medium', serviceTier: 'fast',
      threadTurnStartIndex: 0, hasMoreOlder: false, thread,
    })
    await expect(getThreadDetail('thread-tui')).resolves.toMatchObject({
      context: { model: 'thread-model', effort: 'high' }, speedMode: 'standard',
      activeTurnId: 'turn-tui', activeTurnReasoningEffort: 'persistent', activeTurnStartedAtMs: 1798106400000,
    })

    delete (thread as Record<string, unknown>).activeTurnReasoningEffort
    delete (thread as Record<string, unknown>).activeTurnStartedAtMs
    await expect(getThreadDetail('thread-tui')).resolves.toMatchObject({
      activeTurnId: 'turn-tui', activeTurnReasoningEffort: 'high', activeTurnStartedAtMs: 1798106300000,
    })
    Object.assign(thread.turns[0], { effort: 'persistent' })
    await expect(getThreadDetail('thread-tui')).resolves.toMatchObject({ activeTurnReasoningEffort: 'persistent' })
    await expect(resumeThread('thread-tui')).resolves.toMatchObject({ activeTurnReasoningEffort: 'persistent' })
  })

  it('recovers the latest public reasoning summary on thread read and resume', async () => {
    rpc.mockResolvedValue({
      threadTurnStartIndex: 0, hasMoreOlder: false,
      thread: {
        id: 'thread-tui', status: { type: 'active' }, activeTurnId: 'turn-tui',
        turns: [{
          id: 'turn-tui', status: 'inProgress',
          items: [{ type: 'reasoning', id: 'reasoning-tui', summary: ['Old summary', '**Checking tool groups**'], content: ['private'] }],
        }],
      },
    })

    for (const result of [await getThreadDetail('thread-tui'), await resumeThread('thread-tui')]) {
      expect(result.activeTurnReasoningSummary).toBe('Checking tool groups')
      expect(result.messages).toEqual([])
    }
  })

  it('keeps extended persistence but excludes transcript payloads on resume and fork', async () => {
    rpc.mockResolvedValue({
      model: 'gpt-5.4',
      serviceTier: 'fast',
      thread: { id: 'thread-result', cwd: '/tmp/project', turns: [{ id: 'stale', items: [{ type: 'agentMessage', id: 'old', text: 'Old' }] }] },
    })

    await expect(startThread('/tmp/project', 'gpt-5.4')).resolves.toMatchObject({ speedMode: 'fast' })
    const metadata = { speedMode: 'fast', historyExcluded: true, messages: [] }
    await expect(resumeThread('thread-1')).resolves.toMatchObject({ ...metadata, turnIndexByTurnId: {} })
    await expect(forkThread('thread-1', '/tmp/forked', 'gpt-5.4')).resolves.toMatchObject(metadata)
    await expect(forkThread('thread-1', { lastTurnId: 'turn-kept' })).resolves.toMatchObject(metadata)

    const requests = rpcRequests()
    expect(requests.map(({ method, params }) => ({ method, persistExtendedHistory: params.persistExtendedHistory }))).toEqual([
      { method: 'thread/start', persistExtendedHistory: true },
      { method: 'thread/resume', persistExtendedHistory: true },
      { method: 'thread/fork', persistExtendedHistory: undefined },
      { method: 'thread/fork', persistExtendedHistory: undefined },
    ])
    expect(requests[1]?.params).toMatchObject({ threadId: 'thread-1', excludeTurns: true })
    expect(requests[2]?.params).toMatchObject({ threadId: 'thread-1', excludeTurns: true, cwd: '/tmp/forked', model: 'gpt-5.4' })
    expect(requests[3]?.params).toEqual({ threadId: 'thread-1', excludeTurns: true, lastTurnId: 'turn-kept' })
  })

  it('uses current thread/revert beforeTurnId semantics and accepts the empty-history response shape', async () => {
    rpc.mockResolvedValue({ thread: { id: 'thread-1', turns: [] }, turnsBackwardsCursor: null, itemsBackwardsCursor: null })

    await expect(revertThread('thread-1', 'turn-2')).resolves.toBeUndefined()
    expect(rpcRequests()).toEqual([{ method: 'thread/revert', params: { threadId: 'thread-1', beforeTurnId: 'turn-2' } }])
  })
})

describe('Codex CLI restart RPC', () => {
  it('restarts Codex CLI through the local bridge', async () => {
    rpc.mockResolvedValue({ ok: true, restartedAtIso: '2026-12-25T00:00:00.000Z' })

    await expect(restartCodexCli()).resolves.toBeUndefined()
    expect(rpcRequests()).toEqual([{ method: 'codes/appServer/restart', params: undefined }])
  })

  it('surfaces restart errors from the local bridge', async () => {
    rpc.mockRejectedValue(new Error('Codex CLI is not available'))

    await expect(restartCodexCli()).rejects.toThrow('Codex CLI is not available')
  })
})

describe('project automation run endpoint', () => {
  it('posts the project cwd and automation id and returns queued threads', async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), method: init?.method ?? 'GET', body: JSON.parse(String(init?.body)) })
      return new Response(JSON.stringify({ queuedThreadIds: ['thread-project-1'] }), { status: 200 })
    }))
    await expect(runProjectAutomation('/tmp/project', 'review-project')).resolves.toEqual({ queuedThreadIds: ['thread-project-1'] })
    expect(requests).toEqual([{ url: '/codex-api/project-automation/run', method: 'POST', body: { cwd: '/tmp/project', automationId: 'review-project' } }])
  })
})

describe('web search config endpoints', () => {
  it('reads the effective web search mode for a working directory', async () => {
    rpc.mockResolvedValue({ config: { web_search: 'cached' }, origins: {}, layers: null })

    await expect(getWebSearchMode('/tmp/project')).resolves.toBe('cached')
    expect(rpcRequests()).toEqual([{
      method: 'config/read',
      params: { cwd: '/tmp/project', includeLayers: false },
    }])
  })

  it('writes a schema-backed web search value and supports restoring the default', async () => {
    rpc.mockResolvedValue({ status: 'ok', version: 'v2', filePath: '/tmp/config.toml', overriddenMetadata: null })

    await expect(setWebSearchMode('live')).resolves.toMatchObject({ status: 'ok' })
    await expect(setWebSearchMode(null)).resolves.toMatchObject({ status: 'ok' })
    expect(rpcRequests()).toEqual([
      {
        method: 'config/value/write',
        params: { keyPath: 'web_search', value: 'live', mergeStrategy: 'upsert', filePath: null, expectedVersion: null },
      },
      {
        method: 'config/value/write',
        params: { keyPath: 'web_search', value: null, mergeStrategy: 'replace', filePath: null, expectedVersion: null },
      },
    ])
  })
})

describe('account usage windows', () => {
  it('preserves desktop-persisted windowMinutes so the UI can label 5-hour and weekly limits', () => {
    const snapshot = pickCodexRateLimitSnapshot({
      rateLimitsByLimitId: {
        codex: {
          primary: { usedPercent: 24, windowMinutes: 300, resetsAt: 1_766_000_000 },
          secondary: { usedPercent: 57, windowMinutes: 10_080, resetsAt: 1_766_500_000 },
        },
      },
    })

    expect(snapshot?.primary?.windowDurationMins).toBe(300)
    expect(snapshot?.secondary?.windowDurationMins).toBe(10_080)
  })
})
