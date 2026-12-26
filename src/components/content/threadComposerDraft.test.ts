import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  assignProjectlessDraft, createDraftSubmissions, discardStoredDraft, getDraftStorageKey,
  hasComposerDraftContent, newThreadDraftId, persistDraftForThread,
} from './threadComposerDraft'

const empty = { text: '', imageUrls: [], fileAttachments: [], skills: [] }

function mockDraftStorage() {
  const store = new Map<string, string>()
  vi.stubGlobal('window', { localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: store.set.bind(store),
    removeItem: store.delete.bind(store),
  } })
  return (cwd: string) => JSON.parse(store.get(getDraftStorageKey(newThreadDraftId(cwd))) ?? 'null')
}

describe('new chat project drafts', () => {
  afterEach(() => vi.unstubAllGlobals())

  const draft = {
    ...empty, text: '  review this  ', goalMode: true, imageUrls: ['/fixture.png'],
    fileAttachments: [{ label: 'index', path: 'index.ts', fsPath: '/work/app/index.ts' }],
    skills: [{ name: 'review', path: '/skills/review' }],
  }

  it('a late first send clears only its project, including with identical names and contents', async () => {
    const read = mockDraftStorage()
    const submissions = createDraftSubmissions()
    const a = newThreadDraftId('/work/app')
    const b = newThreadDraftId('/test/app')
    persistDraftForThread(a, draft)
    let resolve!: (accepted: boolean) => void
    const sending = submissions.submit(a, () => new Promise<boolean>(done => { resolve = done }), () => discardStoredDraft(a, draft))
    persistDraftForThread(b, draft)
    persistDraftForThread(newThreadDraftId(''), draft)
    expect(submissions.isPending(b)).toBe(false)
    resolve(true)
    await sending
    expect(read('/work/app')).toBeNull()
    expect(read('/test/app')).toEqual(draft)
    expect(read('')).toEqual(draft)
  })

  it('binds a projectless draft to an empty folder only once', () => {
    const read = mockDraftStorage()
    persistDraftForThread(newThreadDraftId(''), draft)
    expect(assignProjectlessDraft('/work/app', draft)).toBe(true)
    expect(assignProjectlessDraft('/test/app', draft)).toBe(false)
    expect(read('/work/app')).toEqual(draft)
    expect(read('')).toBeNull()
    expect(read('/test/app')).toBeNull()
  })

  it('does not save a history image ID or replace a separate composer draft', () => {
    const read = mockDraftStorage()
    const history = { ...empty, imageFiles: [{ index: 0, fileId: 'private-image' }] }
    expect(hasComposerDraftContent(history)).toBe(true)
    persistDraftForThread(newThreadDraftId(''), draft)
    persistDraftForThread(newThreadDraftId(''), history)
    expect(assignProjectlessDraft('/work/app', history)).toBe(false)
    expect(read('')).toEqual(draft)
    expect(read('/work/app')).toBeNull()
  })

  it('does not overwrite the target or move a projectless draft edited in another tab', () => {
    const read = mockDraftStorage()
    const existing = { ...empty, text: 'unrelated project draft' }
    persistDraftForThread(newThreadDraftId(''), draft)
    persistDraftForThread(newThreadDraftId('/work/app'), existing)
    expect(assignProjectlessDraft('/work/app', draft)).toBe(false)
    expect(assignProjectlessDraft('/other/app', { ...draft, text: 'old' })).toBe(false)
    expect(read('/work/app')).toEqual(existing)
    expect(read('/other/app')).toBeNull()
    expect(read('')).toEqual(draft)
  })
})

describe('thread composer submitted draft guard', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps a declined or failed send editable, and allows a retry', async () => {
    const submissions = createDraftSubmissions()
    const clear = vi.fn()
    await submissions.submit('a', async () => false, clear)
    await expect(submissions.submit('a', async () => { throw new Error('send failed') }, clear)).rejects.toThrow('send failed')
    expect(clear).not.toHaveBeenCalled()
    expect(submissions.isPending('a')).toBe(false)
    await submissions.submit('a', async () => true, clear)
    expect(clear).toHaveBeenCalledTimes(1)
  })

  it('ignores repeat submits while preserving any edits made during a slow send', async () => {
    const submissions = createDraftSubmissions()
    const clearA = vi.fn()
    const clearB = vi.fn()
    let finish!: (sent: boolean) => void
    const send = vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve }))
    const first = submissions.submit('a', send, clearA)
    expect(submissions.isPending('a')).toBe(true)
    submissions.noteEdit('a')
    await submissions.submit('a', send, clearA)
    await submissions.submit('b', async () => true, clearB)
    finish(true)
    await first
    expect(send).toHaveBeenCalledTimes(1)
    expect(clearA).not.toHaveBeenCalled()
    expect(clearB).toHaveBeenCalledTimes(1)
  })

  it('clears only the original stored draft after navigation, including its exact whitespace', () => {
    const submitted = { ...empty, text: '  prompt with spaces\n' }
    const raw = JSON.stringify(submitted)
    const store = new Map([[getDraftStorageKey('__new-thread__'), raw], [getDraftStorageKey('b'), raw]])
    vi.stubGlobal('window', { localStorage: { getItem: store.get.bind(store), removeItem: store.delete.bind(store) } })
    discardStoredDraft('__new-thread__', submitted)
    expect(store.has(getDraftStorageKey('__new-thread__'))).toBe(false)
    expect(store.get(getDraftStorageKey('b'))).toBe(raw)
    const edited = JSON.stringify({ ...submitted, text: submitted.text.trim() })
    store.set(getDraftStorageKey('b'), edited)
    discardStoredDraft('b', submitted)
    expect(store.get(getDraftStorageKey('b'))).toBe(edited)
  })

  it('treats every attachment kind as draft content', () => {
    expect(hasComposerDraftContent({ ...empty, imageUrls: ['/tmp/image.png'] })).toBe(true)
    expect(hasComposerDraftContent({ ...empty, fileAttachments: [{ label: 'a', path: 'a', fsPath: 'a' }] })).toBe(true)
    expect(hasComposerDraftContent({ ...empty, skills: [{ name: 'review', path: '/skills/review' }] })).toBe(true)
  })

  it('keeps attachments after a goal only consumed the original text on another thread', () => {
    const submitted = {
      text: '/goal 继续推进开发',
      goalMode: true,
      imageUrls: ['/image.png'],
      fileAttachments: [{ label: 'report', path: 'report.txt', fsPath: '/report.txt' }],
      skills: [{ name: 'test', path: '/skill' }],
    }
    const key = getDraftStorageKey('thread')
    const store = new Map([[key, JSON.stringify(submitted)]])
    vi.stubGlobal('window', { localStorage: { getItem: store.get.bind(store), setItem: store.set.bind(store), removeItem: store.delete.bind(store) } })
    discardStoredDraft('thread', submitted, true)
    expect(JSON.parse(store.get(key)!)).toEqual({ ...submitted, text: '', goalMode: false })
    const edited = { ...submitted, text: '新的消息' }
    store.set(key, JSON.stringify(edited))
    discardStoredDraft('thread', submitted, true)
    expect(JSON.parse(store.get(key)!)).toEqual(edited)
  })

  it('clears goal mode with the submitted text when a goal consumes it on another thread', () => {
    const submitted = { ...empty, text: 'Ship the sidebar fix', goalMode: true }
    const key = getDraftStorageKey('thread')
    const store = new Map([[key, JSON.stringify(submitted)]])
    vi.stubGlobal('window', { localStorage: { getItem: store.get.bind(store), setItem: store.set.bind(store), removeItem: store.delete.bind(store) } })

    discardStoredDraft('thread', submitted, true)

    expect(JSON.parse(store.get(key)!)).toEqual({ ...submitted, text: '', goalMode: false })
    expect(hasComposerDraftContent(JSON.parse(store.get(key)!))).toBe(false)
  })
})
