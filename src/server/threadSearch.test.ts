import { describe, expect, it, vi } from 'vitest'
import { searchThreadSummaries } from './threadSearch.js'

const emptyTitles = async () => ({ titles: {}, order: [] })

describe('sidebar thread search', () => {
  it('merges a native phrase hit with renamed and cached titles in update order without fetching history', async () => {
    const phrase = '月色 White Rabbit'
    const body = { revision: ' opaque/9== ', firstUnread: { type: 'turn', turnId: 't1' } }
    const cached = { revision: 'cached', firstUnread: null }
    const rpc = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'thread/search') {
        return {
          data: [{ thread: { id: 'body', updatedAt: 2, preview: 'Intro', status: { type: 'active' } }, snippet: phrase }],
          nextCursor: 'do-not-rescan',
        }
      }
      if (params.includedThreadIds) return { data: [{ id: 'cached', updatedAt: 3 }], readStates: { cached } }
      return {
        data: [{ id: 'direct', name: phrase, updatedAt: 1 }, { id: 'body', updatedAt: 1 }],
        readStates: { body, direct: { revision: 'bad', firstUnread: { type: 'turn', turnId: '' } }, unrelated: cached },
      }
    })
    const readTitles = async () => ({
      titles: { cached: '月色 WHITE RABBIT', archived: phrase, unrelated: '月色 White green Rabbit' },
      order: ['cached', 'archived', 'unrelated'],
    })
    const result = await searchThreadSummaries(rpc, readTitles, '  ' + phrase + '  ', 1000)
    expect(result.threadIds).toEqual(['cached', 'body', 'direct'])
    expect(result.threads.map((row) => row.id)).toEqual(result.threadIds)
    expect(result.threads[0].name).toBe('月色 WHITE RABBIT')
    expect(result.threads[1]).toMatchObject({ status: { type: 'active' }, preview: 'Intro' })
    expect(result.readStates).toEqual({ body, cached })
    const common = { archived: false, sortKey: 'updated_at', sortDirection: 'desc', limit: 100 }
    expect(rpc.mock.calls).toEqual([
      ['thread/search', { ...common, searchTerm: phrase }],
      ['thread/list', { ...common, useStateDbOnly: true, modelProviders: [], searchTerm: phrase }],
      ['thread/list', { ...common, useStateDbOnly: true, modelProviders: [], includedThreadIds: ['cached', 'archived'] }],
    ])
  })

  it('sends only bounded sidebar summaries and applies the caller limit after merging', async () => {
    const large = 'large'.repeat(100_000)
    const recent = { revision: 'recent', firstUnread: { type: 'threadStart' } }
    const rpc = async (method: string) => method === 'thread/search'
      ? { data: [{ thread: { id: 'recent', updatedAt: 2, preview: large, turns: [large], extra: large }, snippet: large }] }
      : {
        data: [{ id: 'old', updatedAt: 1, name: 'large' }, { id: 'recent', updatedAt: 2 }],
        readStates: { old: { revision: 'old', firstUnread: null }, recent: { ...recent, extra: large } },
      }
    const result = await searchThreadSummaries(rpc, emptyTitles, 'large', 1)
    expect(result.threadIds).toEqual(['recent'])
    expect(result.readStates).toEqual({ recent })
    expect(JSON.stringify(result).length).toBeLessThan(1000)
  })

  it('skips blank queries and keeps title matches if native search fails', async () => {
    const rpc = vi.fn(async (method: string) => {
      if (method === 'thread/search') throw new Error('search failed')
      return { data: [{ id: 'title', name: '着' }] }
    })
    expect((await searchThreadSummaries(rpc, emptyTitles, '   ', 10)).threadIds).toEqual([])
    expect(rpc).not.toHaveBeenCalled()
    expect((await searchThreadSummaries(rpc, emptyTitles, '着', 10)).threadIds).toEqual(['title'])
    expect(rpc).toHaveBeenCalledTimes(2)
  })
})
