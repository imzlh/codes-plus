type Row = Record<string, unknown>
type Rpc = (method: string, params: unknown) => Promise<unknown>

const HEADER_BATCH_SIZE = 100
const MAX_HEADER_PAGES = 256
const ITEM_BATCH_SIZE = 100
const MAX_ITEM_PAGES = 256
const DEFER_OUTPUT = { commandExecution: true, mcpToolCall: true }
const MAX_CACHED_THREADS = 16
export const THREAD_TURN_PAGE_LIMIT = 10

class HistoryChanged extends Error {}

function record(value: unknown): Row | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : null
}

function nonempty(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function rpcErrorCode(error: unknown): number | null {
  const code = record(error)?.code
  return typeof code === 'number' ? code : null
}

function isNewThread(error: unknown): boolean {
  return error instanceof Error && /\bnot materialized yet\b/i.test(error.message)
}

function isUnsupported(error: unknown): boolean {
  return rpcErrorCode(error) === -32601
    || (error instanceof Error && /not supported yet|method not found|unknown method/i.test(error.message))
}

type Turn = Row & { id: string; items: unknown[] }
type TurnItem = Row & { id: string }
type TurnChanges = { items: TurnItem[]; lastItemId: string }
type TurnPage = { data: Turn[]; nextCursor: string | null; revision: string | null }
type HeaderPage = { offset: number; count: number; cursor: string | null }
type TurnIndex = { ids: string[]; pages: HeaderPage[]; revision: string | null }
type IndexedHeaders = TurnIndex & { headers: Turn[] }

function checkedItem(value: unknown, threadId: string, turnId: string, method: string): TurnItem {
  const item = record(value)
  const id = nonempty(item?.id)
  if (!item || !id || id.trim() !== id || (item.threadId !== undefined && item.threadId !== threadId)
    || (item.turnId !== undefined && item.turnId !== turnId)) {
    throw new Error(method + ' returned an invalid entry')
  }
  return item as TurnItem
}

function itemPage(value: unknown, threadId: string, turnId: string, method: string) {
  const page = record(value)
  if (!Array.isArray(page?.data) || page.data.length > ITEM_BATCH_SIZE
    || (page.threadId !== undefined && page.threadId !== threadId)
    || (page.turnId !== undefined && page.turnId !== turnId)
    || (page.nextCursor != null && !nonempty(page.nextCursor))) {
    throw new Error(method + ' returned an invalid page')
  }
  const items = page.data.map((entry: unknown): TurnItem => {
    const row = record(entry)
    if (row?.turnId !== turnId || (row.threadId !== undefined && row.threadId !== threadId)) {
      throw new Error(method + ' returned an invalid entry')
    }
    const item = checkedItem(row.item, threadId, turnId, method)
    return {
      ...item,
      ...(item.startedAtMs === undefined && row.startedAtMs !== undefined ? { startedAtMs: row.startedAtMs } : {}),
      ...(item.completedAtMs === undefined && row.completedAtMs !== undefined ? { completedAtMs: row.completedAtMs } : {}),
      ...(row.outputDeferred === true ? { outputDeferred: true } : {}),
    }
  })
  return { items, nextCursor: nonempty(page.nextCursor) }
}

/** Read turn headers to locate absolute indices; fetch item bodies only for the selected range. */
export class ThreadHistoryReader {
  private readonly indices = new Map<string, TurnIndex>()
  // A single CLI can serve both legacy rollouts and paginated histories.
  private readonly unsupported = new Map<string, Set<'list' | 'read'>>()

  constructor(private readonly rpc: Rpc) {}

  invalidate(threadId?: string): void {
    if (threadId) {
      this.indices.delete(threadId)
      this.unsupported.delete(threadId)
    } else {
      this.indices.clear()
      this.unsupported.clear()
    }
  }

  private markUnsupported(threadId: string, method: 'list' | 'read'): void {
    const methods = this.unsupported.get(threadId) ?? new Set<'list' | 'read'>()
    this.unsupported.set(threadId, methods.add(method))
    if (this.unsupported.size > MAX_CACHED_THREADS) {
      const oldest = this.unsupported.keys().next().value
      if (oldest !== undefined) this.unsupported.delete(oldest)
    }
  }

  private async page(threadId: string, limit: number, itemsView: 'notLoaded' | 'full', cursor: string | null): Promise<TurnPage> {
    const payload = record(await this.rpc('thread/turns/list', {
      threadId, limit, itemsView, cursor, sortDirection: 'desc',
    }))
    if (!payload || !Array.isArray(payload.data) || payload.data.length > limit
      || (payload.threadId !== undefined && payload.threadId !== threadId)) {
      throw new Error('thread/turns/list returned an invalid page')
    }
    const data = payload.data.map((turn: unknown): Turn => {
      const row = record(turn)
      const id = nonempty(row?.id)
      if (!row || !id || !Array.isArray(row.items) || (row.itemsView && row.itemsView !== itemsView)
        || (row.threadId !== undefined && row.threadId !== threadId)) {
        throw new Error('thread/turns/list returned an invalid turn')
      }
      return { ...row, id, items: row.items }
    })
    return { data, nextCursor: nonempty(payload.nextCursor), revision: nonempty(payload.itemsRevision) }
  }

  private async readIndex(threadId: string): Promise<IndexedHeaders> {
    let page: TurnPage
    try {
      page = await this.page(threadId, HEADER_BATCH_SIZE, 'notLoaded', null)
    } catch (error) {
      if (isNewThread(error)) return { ids: [], pages: [], revision: null, headers: [] }
      throw error
    }
    const cached = this.indices.get(threadId)
    const revision = page.revision
    if (revision && cached?.revision === revision && cached.pages[0]?.count === page.data.length
      && page.data.every((turn, index) => cached.ids[index] === turn.id)) {
      return { ...cached, headers: page.data }
    }

    const ids: string[] = []
    const headers: Turn[] = []
    const seenIds = new Set<string>()
    const seenCursors = new Set<string>()
    const pages: HeaderPage[] = []
    let cursor: string | null = null
    do {
      if (page.revision && revision && page.revision !== revision) throw new HistoryChanged('Thread history changed while indexing')
      pages.push({ offset: ids.length, count: page.data.length, cursor })
      headers.push(...page.data)
      for (const { id } of page.data) {
        if (seenIds.has(id)) throw new HistoryChanged('Thread history returned a duplicate turn')
        seenIds.add(id)
        ids.push(id)
      }
      cursor = page.nextCursor
      if (!cursor) break
      if (seenCursors.has(cursor) || !page.data.length || pages.length >= MAX_HEADER_PAGES) {
        throw new Error('Could not finish reading thread history headers')
      }
      seenCursors.add(cursor)
      page = await this.page(threadId, HEADER_BATCH_SIZE, 'notLoaded', cursor)
    } while (true)

    const index = { ids, pages, revision }
    if (revision) {
      this.indices.delete(threadId)
      this.indices.set(threadId, index)
      if (this.indices.size > MAX_CACHED_THREADS) {
        const oldest = this.indices.keys().next().value
        if (oldest !== undefined) this.indices.delete(oldest)
      }
    }
    // Turn status can change without an item revision. Only reuse headers
    // fetched during this request; the cache stores IDs and cursors alone.
    return { ...index, headers }
  }

  private async cursorAt(threadId: string, index: TurnIndex, offset: number): Promise<string | null> {
    let start: HeaderPage | null = null
    for (const page of index.pages) {
      if (page.offset <= offset) start = page
      else break
    }
    if (!start || offset >= start.offset + start.count) throw new HistoryChanged('Thread history page moved')
    if (offset === start.offset) return start.cursor
    // Ask for the same header range but stop immediately before the desired
    // turn; the continuation then points at the exact page boundary.
    const prefix = await this.page(threadId, offset - start.offset, 'notLoaded', start.cursor)
    if (!prefix.nextCursor || prefix.data.length !== offset - start.offset
      || (index.revision && prefix.revision && index.revision !== prefix.revision)
      || prefix.data.some((turn, position) => turn.id !== index.ids[start.offset + position])) {
      throw new HistoryChanged('Thread history changed while locating a turn')
    }
    return prefix.nextCursor
  }

  private async readRange(threadId: string, index: IndexedHeaders, offset: number, count: number, itemsView: 'notLoaded' | 'full'): Promise<Turn[]> {
    if (!count) return []
    if (itemsView === 'notLoaded' && index.headers.length >= offset + count) {
      return index.headers.slice(offset, offset + count).reverse()
    }
    const cursor = await this.cursorAt(threadId, index, offset)
    const page = await this.page(threadId, count, itemsView, cursor)
    if (page.data.length !== count || (index.revision && page.revision && index.revision !== page.revision)
      || page.data.some((turn, position) => turn.id !== index.ids[offset + position])) {
      throw new HistoryChanged('Thread history changed while reading a turn')
    }
    return page.data.reverse()
  }

  private async listTurnItems(threadId: string, turnId: string, afterItemId = ''): Promise<TurnItem[]> {
    const items: TurnItem[] = []
    const seenIds = new Set<string>([afterItemId])
    const cursors = new Set<string>()
    let cursor: string | { type: 'item'; itemId: string } | null = afterItemId ? { type: 'item', itemId: afterItemId } : null
    do {
      const method = 'thread/items/list'
      const page = itemPage(await this.rpc(method, {
        threadId, turnId, cursor, limit: ITEM_BATCH_SIZE, sortDirection: 'asc', deferOutput: DEFER_OUTPUT, deferImages: true,
      }), threadId, turnId, method)
      for (const item of page.items) {
        if (seenIds.has(item.id)) throw new HistoryChanged('Thread history returned a duplicate item')
        seenIds.add(item.id)
        items.push(item)
      }
      cursor = page.nextCursor
      if (!cursor) break
      if (cursors.has(cursor) || !page.items.length || cursors.size + 1 >= MAX_ITEM_PAGES) {
        throw new Error('Could not finish reading thread items')
      }
      cursors.add(cursor)
    } while (true)
    return items
  }

  private async readPageTurns(threadId: string, index: IndexedHeaders, offset: number, count: number, legacy: boolean): Promise<Turn[]> {
    if (!count) return []
    if (!legacy && !this.unsupported.get(threadId)?.has('list')) {
      const [first, ...others] = await this.readRange(threadId, index, offset, count, 'notLoaded')
      const load = async (turn: Turn) => ({ ...turn, itemsView: 'full', items: await this.listTurnItems(threadId, turn.id) })
      try {
        // Probe a single turn first so older servers only see one unsupported call.
        const initial = await load(first)
        return [initial, ...await Promise.all(others.map(load))]
      } catch (error) {
        if (!isUnsupported(error)) throw error
        this.markUnsupported(threadId, 'list')
      }
    }
    return this.readRange(threadId, index, offset, count, 'full')
  }

  private async retryHistoryChange<T>(threadId: string, task: () => Promise<T>): Promise<T> {
    try {
      return await task()
    } catch (error) {
      if (!(error instanceof HistoryChanged)) throw error
      this.invalidate(threadId)
      return task()
    }
  }

  async readPage(threadId: string, limit: number, beforeTurnId: string, reviewOnly = false): Promise<Row> {
    const metadata = record(await this.rpc('thread/read', { threadId, includeTurns: false }))
    const thread = record(metadata?.thread)
    if (!metadata || thread?.id !== threadId) throw new Error('thread/read returned an invalid thread response')
    if (thread.historyMode === 'legacy') {
      this.markUnsupported(threadId, 'list')
      this.markUnsupported(threadId, 'read')
    }

    const maxTurns = Math.max(1, Math.min(THREAD_TURN_PAGE_LIMIT, Math.floor(limit) || THREAD_TURN_PAGE_LIMIT))
    return this.retryHistoryChange(threadId, async () => {
      const index = await this.readIndex(threadId)
      const beforeOffset = beforeTurnId ? index.ids.indexOf(beforeTurnId) : -1
      const startOffset = beforeTurnId && beforeOffset < 0 ? index.ids.length : beforeOffset + 1
      const count = Math.min(maxTurns, index.ids.length - startOffset)
      const startIndex = index.ids.length - startOffset - count
      let turns = await this.readPageTurns(threadId, index, startOffset, count, thread.historyMode === 'legacy')
      if (reviewOnly) turns = turns.map((turn) => ({
        ...turn,
        items: turn.items.filter((item) => {
          const type = record(item)?.type
          return type === 'enteredReviewMode' || type === 'exitedReviewMode'
        }),
      }))
      return {
        ...metadata,
        thread: { ...thread, turns },
        threadTurnStartIndex: startIndex,
        hasMoreOlder: startIndex > 0,
      }
    })
  }

  private async refreshTurnItems(threadId: string, turnId: string, wanted: Set<string>): Promise<TurnItem[]> {
    if (!wanted.size) return []
    const itemIds = [...wanted]
    const method = 'thread/items/read'
    const page = itemPage(await this.rpc(method, {
      threadId, turnId, itemIds, deferOutput: DEFER_OUTPUT, deferImages: true,
    }), threadId, turnId, method)
    const refreshed = new Map<string, TurnItem>()
    for (const item of page.items) {
      if (!wanted.has(item.id) || refreshed.has(item.id)) throw new Error(method + ' returned an unexpected item')
      refreshed.set(item.id, item)
    }
    return itemIds.flatMap((id) => refreshed.get(id) ?? [])
  }

  /** Read only items named by an external rollout append, with outputs deferred. */
  async readChangedItems(threadId: string, turnId: string, itemIds: string[]): Promise<TurnItem[]> {
    if (!threadId || !turnId || itemIds.length === 0) return []
    if (itemIds.length > ITEM_BATCH_SIZE || itemIds.some(id => !id || id.trim() !== id)) {
      throw new Error('Too many external turn items to refresh')
    }
    return this.refreshTurnItems(threadId, turnId, new Set(itemIds))
  }

  async readTurnChanges(threadId: string, turnId: string, afterItemId: string, refreshItemIds: string[]): Promise<TurnChanges> {
    if (!threadId || !turnId) throw new Error('Missing thread or turn ID')
    const empty = { items: [], lastItemId: afterItemId }
    const refresh = new Set(refreshItemIds.filter(Boolean))
    if (refresh.size > ITEM_BATCH_SIZE) throw new Error('Too many items to refresh')
    if (!this.unsupported.get(threadId)?.has('list')) {
      try {
        const added = await this.listTurnItems(threadId, turnId, afterItemId)
        for (const item of added) refresh.delete(item.id)
        const updated = afterItemId ? await this.refreshTurnItems(threadId, turnId, refresh) : []
        return { items: [...updated, ...added], lastItemId: added.at(-1)?.id ?? afterItemId }
      } catch (error) {
        if (isNewThread(error)) return empty
        if (!isUnsupported(error)) throw error
        this.markUnsupported(threadId, 'list')
        this.markUnsupported(threadId, 'read')
      }
    }

    let page: TurnPage
    try {
      page = await this.page(threadId, 1, 'full', null)
    } catch (error) {
      if (isNewThread(error)) return empty
      throw error
    }
    const turn = page.data[0]
    if (turn?.id !== turnId) return empty
    if (turn.items.length > ITEM_BATCH_SIZE * MAX_ITEM_PAGES) throw new Error('Too many items in turn')
    const seen = new Set<string>()
    const items: TurnItem[] = []
    let pastAnchor = !afterItemId
    let lastItemId = afterItemId
    for (const value of turn.items) {
      const item = checkedItem(value, threadId, turnId, 'thread/turns/list')
      if (seen.has(item.id)) throw new HistoryChanged('Thread history returned a duplicate item')
      seen.add(item.id)
      if (pastAnchor || refresh.has(item.id)) items.push(item)
      if (pastAnchor) lastItemId = item.id
      if (item.id === afterItemId) pastAnchor = true
    }
    return pastAnchor ? { items, lastItemId } : empty
  }

  async readItems(threadId: string, turnId: string, itemIds: string[], deferImages: boolean): Promise<Row> {
    const wanted = new Set(itemIds)
    if (!this.unsupported.get(threadId)?.has('read')) {
      try {
        const result = record(await this.rpc('thread/items/read', { threadId, turnId, itemIds, deferImages }))
        if (!Array.isArray(result?.data) || (result.threadId !== undefined && result.threadId !== threadId)
          || (result.turnId !== undefined && result.turnId !== turnId)) {
          throw new Error('thread/items/read returned an invalid response')
        }
        const data = result.data.filter((entry: unknown) => {
          const row = record(entry)
          if (row?.turnId !== turnId || (row.threadId !== undefined && row.threadId !== threadId)) return false
          const item = checkedItem(row.item, threadId, turnId, 'thread/items/read')
          return row.outputDeferred !== true && item.outputDeferred !== true && wanted.delete(item.id)
        })
        return { threadId, data }
      } catch (error) {
        if (!isUnsupported(error)) throw error
        this.markUnsupported(threadId, 'read')
      }
    }
    // Some app-server versions advertise item reads but have not enabled
    // them. Read only the owning turn, and return only the requested items.
    return this.retryHistoryChange(threadId, async () => {
      const index = await this.readIndex(threadId)
      const offset = index.ids.indexOf(turnId)
      if (offset < 0) return { threadId, data: [] }
      const [turn] = await this.readRange(threadId, index, offset, 1, 'full')
      return {
        threadId,
        data: turn.items.flatMap((item) => {
          // A full turn can include unrelated records without an item ID.
          const id = record(item)?.id
          if (typeof id !== 'string' || !wanted.delete(id)) return []
          return [{ turnId, item: checkedItem(item, threadId, turnId, 'thread/turns/list') }]
        }),
      }
    })
  }
}
