import { afterEach, describe, expect, it, vi } from 'vitest'
import { rpcCall } from './codexRpcClient'
import {
  createThreadSection,
  deleteThreadSection,
  listThreadSections,
  moveThreadToSection,
  updateThreadSection,
} from './threadSections'

vi.mock('./codexRpcClient')
const rpc = vi.mocked(rpcCall)

const section = (id: string, name = id) => ({ id, name, appearance: null })

describe('thread sections app-server helpers', () => {
  afterEach(() => vi.resetAllMocks())

  it('loads all pages, preserves server order, and deduplicates repeated rows', async () => {
    rpc.mockResolvedValueOnce({ data: [section('one'), section('two')], nextCursor: 'next' })
      .mockResolvedValueOnce({ data: [section('two', 'updated'), section('three')], nextCursor: null })

    await expect(listThreadSections()).resolves.toEqual([
      section('one'), section('two'), section('three'),
    ])
    expect(rpc.mock.calls).toEqual([
      ['threadSection/list', { limit: 100 }],
      ['threadSection/list', { limit: 100, cursor: 'next' }],
    ])
  })

  it('rejects a repeated pagination cursor instead of looping forever', async () => {
    rpc.mockResolvedValue({ data: [], nextCursor: 'same' })
    await expect(listThreadSections()).rejects.toThrow('Invalid or repeated threadSection/list cursor')
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('creates and renames sections while preserving appearance omission and explicit clearing', async () => {
    rpc.mockResolvedValueOnce({ section: section('new', 'Engineering') })
      .mockResolvedValueOnce({ section: { ...section('new', 'Code'), appearance: { icon: 'code', color: null } } })
      .mockResolvedValueOnce({ section: section('new', 'Code') })

    await expect(createThreadSection('  Engineering  ')).resolves.toEqual(section('new', 'Engineering'))
    await expect(updateThreadSection('new', ' Code ', { icon: 'code', color: null })).resolves.toEqual({
      ...section('new', 'Code'), appearance: { icon: 'code', color: null },
    })
    await updateThreadSection('new', 'Code', null)
    expect(rpc.mock.calls).toEqual([
      ['threadSection/create', { name: 'Engineering' }],
      ['threadSection/update', { sectionId: 'new', name: 'Code', appearance: { icon: 'code', color: null } }],
      ['threadSection/update', { sectionId: 'new', name: 'Code', appearance: null }],
    ])
  })

  it('deletes a section and moves threads into, within, or out of a section', async () => {
    rpc.mockResolvedValue({})
    await deleteThreadSection(' section-a ')
    await moveThreadToSection('thread-a', 'section-a')
    await moveThreadToSection('thread-b', 'section-a', 'thread-a')
    await moveThreadToSection('thread-c', null)
    await moveThreadToSection('thread-d', null, null)

    expect(rpc.mock.calls).toEqual([
      ['threadSection/delete', { sectionId: 'section-a' }],
      ['thread/section/move', { threadId: 'thread-a', sectionId: 'section-a' }],
      ['thread/section/move', { threadId: 'thread-b', sectionId: 'section-a', beforeThreadId: 'thread-a' }],
      ['thread/section/move', { threadId: 'thread-c', sectionId: null }],
      ['thread/section/move', { threadId: 'thread-d', sectionId: null, beforeThreadId: null }],
    ])
  })

  it('rejects blank names and IDs before sending RPC', async () => {
    await expect(createThreadSection('  ')).rejects.toThrow('Thread section name is required')
    await expect(updateThreadSection('', 'Valid')).rejects.toThrow('Thread section ID is required')
    await expect(deleteThreadSection(' ')).rejects.toThrow('Thread section ID is required')
    await expect(moveThreadToSection('', null)).rejects.toThrow('Thread ID is required')
    expect(rpc).not.toHaveBeenCalled()
  })
})
