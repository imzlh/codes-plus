import { normalizeThreadReadState } from '../api/threadReadState.js'
import type { UiThreadReadState } from '../types/codex.js'

type Row = Record<string, unknown>
type SearchRpc = (method: 'thread/search' | 'thread/list', params: Row) => Promise<unknown>
type TitleCache = { titles: Record<string, string>; order: string[] }

const SEARCH_PAGE_SIZE = 100

function asRecord(value: unknown): Row | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : null
}

function summary(thread: Row, cachedTitle?: string) {
  return {
    id: thread.id as string,
    name: thread.name || cachedTitle,
    preview: typeof thread.preview === 'string' ? thread.preview.slice(0, 512) : '',
    path: thread.path,
    cwd: thread.cwd,
    createdAt: thread.createdAt,
    updatedAt: typeof thread.updatedAt === 'number' ? thread.updatedAt : 0,
    recencyAt: thread.recencyAt,
    parentThreadId: thread.parentThreadId,
    agentNickname: thread.agentNickname,
    source: thread.source,
    status: thread.status,
  }
}

export async function searchThreadSummaries(
  rpc: SearchRpc,
  readTitles: () => Promise<TitleCache>,
  query: string,
  requestedLimit: number,
) {
  const searchTerm = query.trim()
  if (!searchTerm) return { threadIds: [], threads: [], readStates: {}, indexedThreadCount: 0 }
  const limit = Math.min(SEARCH_PAGE_SIZE, Math.max(1, Math.floor(requestedLimit)))
  const common = { archived: false, sortKey: 'updated_at', sortDirection: 'desc', limit }
  const metadata = { ...common, modelProviders: [], useStateDbOnly: true }
  const [native, byTitle, cache] = await Promise.allSettled([
    rpc('thread/search', { ...common, searchTerm }),
    rpc('thread/list', { ...metadata, searchTerm }),
    readTitles(),
  ])
  if (native.status === 'rejected' && byTitle.status === 'rejected') throw native.reason

  const matches = new Map<string, ReturnType<typeof summary>>()
  const receipts = new Map<string, UiThreadReadState>()
  const titles = cache.status === 'fulfilled' ? cache.value.titles : {}
  function addPage(page: unknown, nativeSearch = false): void {
    const response = asRecord(page)
    const rows = response?.data
    if (!Array.isArray(rows)) return
    const readStates = asRecord(response?.readStates)
    for (const row of rows) {
      const thread = asRecord(nativeSearch ? asRecord(row)?.thread : row)
      if (!thread || typeof thread.id !== 'string' || !thread.id) continue
      const state = normalizeThreadReadState(readStates?.[thread.id])
      if (state) receipts.set(thread.id, state)
      if (!matches.has(thread.id)) matches.set(thread.id, summary(thread, titles[thread.id]))
    }
  }

  if (native.status === 'fulfilled') addPage(native.value, true)
  if (byTitle.status === 'fulfilled') addPage(byTitle.value)
  const folded = searchTerm.toLowerCase()
  const includedThreadIds = cache.status === 'fulfilled'
    ? cache.value.order.filter((id) => !matches.has(id) && titles[id]?.toLowerCase().includes(folded)).slice(0, SEARCH_PAGE_SIZE)
    : []
  if (includedThreadIds.length) {
    addPage(await rpc('thread/list', { ...metadata, includedThreadIds }).catch(() => null))
  }

  const threads = Array.from(matches.values()).sort((first, second) => second.updatedAt - first.updatedAt).slice(0, limit)
  const threadIds = threads.map(thread => thread.id)
  const readStates = Object.fromEntries(threadIds.filter(id => receipts.has(id)).map(id => [id, receipts.get(id)]))
  return { threadIds, threads, readStates, indexedThreadCount: matches.size }
}
