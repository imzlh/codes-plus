import { beforeEach, describe, expect, it, vi } from 'vitest'
import { turnErrorMessage } from '../api/threadErrors'
import { MAX_GOAL_RETRY_LINKS } from '../types/goalRetryLinks'
import type { UiMessage } from '../types/codex'
import { readThreadHistory } from './threadHistoryReader'

const readers = vi.hoisted(() => ({ detail: vi.fn(), older: vi.fn() }))
vi.mock('../api/codexGateway', () => ({ getThreadDetail: readers.detail, getOlderThreadMessages: readers.older }))

const message = (turnId: string, turnIndex: number, text: string): UiMessage => ({
  id: 'reply', role: 'assistant', text, turnId, turnIndex, messageType: 'agentMessage',
})
const link = (failedTurnId: string, resumedTurnId: string) => ({ failedTurnId, resumedTurnId })
const latest = { messages: [message('last', 2, 'current')], hasMoreOlder: true, turnIndexByTurnId: { last: 2 } }
const earlier = { messages: [message('first', 0, 'start')], hasMoreOlder: false, turnIndexByTurnId: { first: 0, middle: 1 } }

beforeEach(() => { vi.resetAllMocks() })

describe('full thread history', () => {
  it('hides only a verified earlier failure after joining pages, keeping a terminal retry and its preceding work', async () => {
    const failure = (turnId: string, index: number) => turnErrorMessage({ turnId, message: 'HTTP 429', willRetry: false }, index)
    const first = failure('first', 0)
    const end = failure('last', 2)
    const work = message('middle', 1, 'Visible progress')
    readers.detail.mockResolvedValue({ ...latest, messages: [end], goalRetryLinks: [link('middle', 'last')] })
    readers.older.mockResolvedValue({ ...earlier, messages: [first, work, failure('middle', 1)] })
    const { messages } = await readThreadHistory('chat')
    expect(messages).toMatchObject([first, work, end])
    expect(messages.at(-1)?.turnError?.previousAttempts).toEqual(['HTTP 429'])
  })

  it('keeps the original failure when an older page disagrees with the snapshot on its successor', async () => {
    const failure = turnErrorMessage({ turnId: 'first', message: 'Request failed', willRetry: false }, 0)
    readers.older.mockResolvedValue({ ...earlier, messages: [failure], turnIndexByTurnId: { first: 0, last: 1 },
      goalRetryLinks: [link('first', 'last')] })
    const history = await readThreadHistory('chat', { snapshot: latest })
    expect(history.messages).toEqual([failure, ...latest.messages])
    expect(history).not.toHaveProperty('goalRetryLinks')
  })

  it('preserves snapshot indices for empty turns, fills missing indices and never rereads the selected page', async () => {
    const snapshot = { ...structuredClone(latest), threadId: 'chat', turnIndexByTurnId: { empty: 1 } }
    readers.older.mockImplementationOnce(async () => {
      snapshot.turnIndexByTurnId.empty = 5
      snapshot.messages[0]!.text = 'later edit'
      return { ...earlier, turnIndexByTurnId: { first: 0 }, goalRetryLinks: [link('first', 'last')] }
    })
    const history = await readThreadHistory('chat', { snapshot })
    expect(readers.detail).not.toHaveBeenCalled()
    expect(readers.older).toHaveBeenCalledExactlyOnceWith('chat', 'empty')
    expect(history.messages.map(row => row.text)).toEqual(['start', 'current'])
    expect(history.turnIndexByTurnId).toEqual({ first: 0, empty: 1, last: 2 })
    expect(history.goalRetryLinks).toEqual([link('first', 'last')])
  })

  it('combines repeated retry provenance and turn metadata from overlapping pages', async () => {
    const after = link('middle', 'last')
    readers.detail.mockResolvedValue({ ...latest, goalRetryLinks: [{ ...after, diagnostic: 'ignore this' }] })
    readers.older.mockResolvedValue({
      ...earlier, messages: [...earlier.messages, message('last', 2, 'older replay')],
      goalRetryLinks: [link('first', 'middle'), after],
    })
    const history = await readThreadHistory('chat')
    expect(history.messages.map(row => row.text)).toEqual(['start', 'current'])
    expect(history.turnIndexByTurnId).toEqual({ first: 0, middle: 1, last: 2 })
    expect(history.goalRetryLinks).toEqual([link('first', 'middle'), after])
  })

  it('deduplicates repeated page metadata before applying the union limit', async () => {
    const links = Array.from({ length: MAX_GOAL_RETRY_LINKS }, (_, index) => link('turn-' + index, 'turn-' + (index + 1)))
    readers.detail.mockResolvedValue({ ...latest, goalRetryLinks: links })
    readers.older.mockResolvedValue({ ...earlier, goalRetryLinks: links })
    expect((await readThreadHistory('chat')).goalRetryLinks).toEqual(links)
  })

  it.each([
    link('middle', 'first'), link('first', 'last'), link('last', 'middle'), link('bad id', 'first'),
  ])('retains all messages but omits ambiguous retry provenance: %o', async conflicting => {
    readers.detail.mockResolvedValue({ ...latest, goalRetryLinks: [link('middle', 'last')] })
    readers.older.mockResolvedValue({ ...earlier, goalRetryLinks: [conflicting] })
    const history = await readThreadHistory('chat')
    expect(history).not.toHaveProperty('goalRetryLinks')
    expect(history.messages.map(row => row.text)).toEqual(['start', 'current'])
  })
})
