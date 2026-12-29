import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { UiMessage } from '../types/codex'

const readers = vi.hoisted(() => ({ detail: vi.fn(), older: vi.fn() }))
vi.mock('../api/codexGateway', () => ({ getThreadDetail: readers.detail, getOlderThreadMessages: readers.older }))

import { buildThreadClipboardMarkdown, readThreadClipboardMarkdown } from './threadClipboard'

const thread = { id: 'chat', title: 'Conversation' }
const message = (turn: number, id: string, text: string, role: UiMessage['role'] = 'assistant'): UiMessage => ({
  id, text, role, turnId: 'turn-' + turn, turnIndex: turn, messageType: role === 'user' ? 'userMessage' : 'agentMessage',
})
const page = (messages: UiMessage[], hasMoreOlder: boolean, turnIndexByTurnId = Object.fromEntries(
  messages.filter(item => item.turnId).map(item => [item.turnId!, item.turnIndex ?? 0]),
)) => ({ messages, hasMoreOlder, turnIndexByTurnId })

beforeEach(() => { vi.resetAllMocks() })

describe('copy conversation history', () => {
  it('reads only missing pages in order while preserving same-turn steering boundaries', async () => {
    readers.detail.mockResolvedValue(page([message(2, 'user', 'latest prompt', 'user'), message(2, 'answer', 'latest answer')], true))
    readers.older.mockResolvedValueOnce(page([
      message(1, 'user', 'earlier prompt', 'user'), message(1, 'commentary', 'visible process'),
      message(1, 'steer', 'steer this', 'user'), message(1, 'answer', 'steered answer'),
    ], true)).mockResolvedValueOnce(page([message(0, 'user', 'first prompt', 'user'), message(0, 'answer', 'first answer')], false))

    const markdown = await readThreadClipboardMarkdown(thread)

    expect(readers.detail).toHaveBeenCalledExactlyOnceWith('chat')
    expect(readers.older.mock.calls).toEqual([['chat', 'turn-2'], ['chat', 'turn-1']])
    expect(markdown).toMatch(/first prompt[\s\S]*first answer[\s\S]*earlier prompt[\s\S]*visible process[\s\S]*steer this[\s\S]*steered answer[\s\S]*latest prompt[\s\S]*latest answer/u)
  })

  it('reuses a selected snapshot and freezes text before awaiting older pages', async () => {
    const current = message(1, 'answer', 'snapshot reply')
    readers.older.mockImplementation(async () => { current.text = 'later live change'; return page([message(0, 'answer', 'old reply')], false) })

    const markdown = await readThreadClipboardMarkdown(thread, { snapshot: { threadId: 'chat', messages: [current], hasMoreOlder: true } })

    expect(readers.detail).not.toHaveBeenCalled()
    expect(readers.older).toHaveBeenCalledExactlyOnceWith('chat', 'turn-1')
    expect(markdown).toMatch(/old reply[\s\S]*snapshot reply/u)
    expect(markdown).not.toContain('later live change')
  })

  it('does not load complete snapshots or any image/tool payload', async () => {
    const markdown = await readThreadClipboardMarkdown(thread, { snapshot: {
      messages: [message(0, 'user', 'already loaded', 'user')], hasMoreOlder: false,
    } })

    expect(markdown).toContain('already loaded')
    expect(readers.detail).not.toHaveBeenCalled()
    expect(readers.older).not.toHaveBeenCalled()
  })

  it('updates duplicate identified rows at their original position and keeps anonymous records', async () => {
    readers.detail.mockResolvedValue(page([
      message(2, 'replay', 'new answer'), message(2, 'new', 'new turn continuation'),
    ], true))
    readers.older.mockResolvedValue(page([
      message(1, 'replay', 'same item ID in older turn'),
      message(1, '', 'anonymous one'), message(1, '', 'anonymous two'),
      message(2, 'replay', 'stale answer'), message(2, 'steer', 'intervening steer', 'user'),
    ], false))

    const markdown = await readThreadClipboardMarkdown(thread)

    expect(markdown).toMatch(/same item ID in older turn[\s\S]*anonymous one[\s\S]*anonymous two[\s\S]*new answer[\s\S]*intervening steer[\s\S]*new turn continuation/u)
    expect(markdown).not.toContain('stale answer')
  })

  it('can traverse a turn with no visible rows by using its page cursor metadata', async () => {
    readers.detail.mockResolvedValue(page([], true, { 'empty-turn': 10 }))
    readers.older.mockResolvedValue(page([message(0, 'answer', 'old visible message')], false))

    expect(await readThreadClipboardMarkdown(thread)).toContain('old visible message')
    expect(readers.older).toHaveBeenCalledExactlyOnceWith('chat', 'empty-turn')
  })

  it('rejects repeated cursors and empty continuation pages instead of copying partial history', async () => {
    readers.detail.mockResolvedValue(page([message(2, 'answer', 'incomplete')], true))
    readers.older.mockResolvedValueOnce(page([message(2, 'answer', 'repeated')], true))

    await expect(readThreadClipboardMarkdown(thread)).rejects.toThrow('full conversation history')
    expect(readers.older).toHaveBeenCalledOnce()

    readers.older.mockResolvedValueOnce(page([], true))
    await expect(readThreadClipboardMarkdown(thread)).rejects.toThrow('full conversation history')
    expect(readers.older).toHaveBeenCalledTimes(2)
  })

  it('rejects a page that does not move toward older turns even if its ID changes', async () => {
    readers.detail.mockResolvedValue(page([message(2, 'answer', 'current')], true))
    readers.older.mockResolvedValue(page([{ ...message(2, 'answer', 'wrong page'), turnId: 'different-turn' }], false))
    await expect(readThreadClipboardMarkdown(thread)).rejects.toThrow('full conversation history')
  })

  it('rejects a missing cursor returned as an empty terminal page after rollback', async () => {
    readers.detail.mockResolvedValue(page([message(2, 'answer', 'newer fragment')], true))
    readers.older.mockResolvedValue(page([], false))
    await expect(readThreadClipboardMarkdown(thread)).rejects.toThrow('full conversation history')
  })

  it('rejects a snapshot belonging to another conversation without scheduling a read', async () => {
    await expect(readThreadClipboardMarkdown(thread, { snapshot: { threadId: 'other', messages: [], hasMoreOlder: true } })).rejects.toThrow('no longer available')
    expect(readers.detail).not.toHaveBeenCalled()
    expect(readers.older).not.toHaveBeenCalled()
  })

  it('propagates page failure without producing incomplete Markdown', async () => {
    readers.detail.mockResolvedValue(page([message(2, 'answer', 'partial')], true))
    readers.older.mockRejectedValue(new Error('history unavailable'))
    await expect(readThreadClipboardMarkdown(thread)).rejects.toThrow('history unavailable')
  })

  it('cancels a pending read promptly and schedules no further pages', async () => {
    const controller = new AbortController()
    let finish: (value: ReturnType<typeof page>) => void = () => undefined
    readers.detail.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const pending = readThreadClipboardMarkdown(thread, { signal: controller.signal })
    await vi.waitFor(() => expect(readers.detail).toHaveBeenCalledOnce())
    controller.abort(new DOMException('Cancelled copy', 'AbortError'))
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    finish(page([message(2, 'answer', 'late response')], true))
    await Promise.resolve()
    expect(readers.older).not.toHaveBeenCalled()
  })

  it('does not start a read when already cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(readThreadClipboardMarkdown(thread, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(readers.detail).not.toHaveBeenCalled()
  })
})

describe('public conversation Markdown', () => {
  it('includes public prose, commentary and plans while excluding internal records and tool payloads', () => {
    const markdown = buildThreadClipboardMarkdown(thread, [
      message(0, 'u', 'user request', 'user'),
      { ...message(0, 'comment', 'public progress'), phase: 'commentary' },
      { ...message(0, 'reason', 'private reasoning'), messageType: 'reasoning' },
      { ...message(0, 'reason-live', 'private live reasoning'), messageType: 'reasoning.live' },
      { ...message(0, 'analysis', 'private analysis phase'), phase: 'analysis' },
      { ...message(0, 'system', 'private system record'), role: 'system' },
      { ...message(0, 'tool', 'private tool text'), toolCall: { name: 'Tool', kind: 'generic', status: 'completed', detail: 'private arguments', output: 'private result' } },
      { ...message(0, 'raw', 'unknown item'), isUnhandled: true, rawPayload: 'private raw JSON' },
      { ...message(0, 'plan', ''), messageType: 'plan', plan: { steps: [{ step: 'visible plan', status: 'pending' }] } },
      { ...message(0, 'dock-plan', 'hidden dock plan'), messageType: 'plan', plan: { presentation: 'dock', steps: [{ step: 'hidden', status: 'pending' }] } },
      message(0, 'a', 'final reply'),
    ])

    expect(markdown).toMatch(/user request[\s\S]*public progress[\s\S]*- \[ \] visible plan[\s\S]*final reply/u)
    expect(markdown).not.toMatch(/private|unknown item|hidden dock|rawPayload|Tool/u)
  })

  it('copies bounded image references and file names without embedded binary or internal identifiers', () => {
    const markdown = buildThreadClipboardMarkdown({ ...thread, title: '[Thread]*' }, [{
      ...message(0, 'user', '', 'user'), fileAttachments: [{ label: 'report.md', path: '/work/report.md' }],
      skills: [{ name: 'use skill', path: '/work/skill.md' }],
      images: ['/images/reference.webp', 'data:image/webp;base64,private-pixels', 'blob:private-blob', { index: 3, fileId: 'private-file-id', sourceKey: 'private-source-key' }],
    }, { ...message(0, 'generated', 'private generation tool label'), role: 'system', messageType: 'imageGeneration', generatedImageRef: true }])

    expect(markdown).toContain(String.raw`# \[Thread\]\*`)
    expect(markdown).toContain('report' + String.fromCharCode(92) + '.md: `/work/report.md`')
    expect(markdown).toContain('use skill: `/work/skill.md`')
    expect(markdown).toContain('`/images/reference.webp`')
    expect(markdown.match(/\[Image attachment\]/gu)).toHaveLength(3)
    expect(markdown).toContain('[Generated image]')
    expect(markdown).not.toMatch(/private-|fileId|sourceKey|base64|blob:/u)
  })

  it('keeps unusual paths in valid inline code without interpreting them as Markdown', () => {
    const markdown = buildThreadClipboardMarkdown(thread, [{ ...message(0, 'user', '', 'user'), fileAttachments: [{ label: '', path: '/work/`example`.md' }] }])
    expect(markdown).toContain('``/work/`example`.md``')
  })
})
