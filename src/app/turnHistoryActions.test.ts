import { describe, expect, it, vi } from 'vitest'
import type { UiMessage } from '../types/codex'
import {
  cloneTurnDraft,
  draftFromUserMessage,
  findFinalAssistantResponse,
  findLatestUserTurn,
  isFinalAssistantResponse,
  historyBeforeTurn,
  resolveTurnDraftPath,
} from './turnHistoryActions'

function message(overrides: Partial<UiMessage> = {}): UiMessage {
  return { id: 'message', role: 'assistant', text: '', ...overrides }
}

describe('turn history actions', () => {
  it('keeps the loaded prefix before the reverted turn without counting turns or clearing unrelated history', () => {
    const messages = [
      message({ id: 'earlier', turnId: 'turn-earlier', turnIndex: 4 }),
      message({ id: 'selected-user', role: 'user', turnId: 'turn-selected', turnIndex: 9 }),
      message({ id: 'selected-answer', turnId: 'turn-selected', turnIndex: 9 }),
      message({ id: 'later', turnId: 'turn-later', turnIndex: 15 }),
    ]
    expect(historyBeforeTurn(messages, 'turn-selected')).toEqual([messages[0]])
    expect(historyBeforeTurn(messages, 'not-loaded')).toBe(messages)
  })

  it('finds the final assistant response while skipping reasoning, plans, and live items', () => {
    const messages = [
      message({ id: 'reasoning', text: 'thinking', messageType: 'reasoning' }),
      message({ id: 'plan', text: 'plan', messageType: 'plan' }),
      message({ id: 'live', text: 'partial', messageType: 'agentMessage.live' }),
      message({ id: 'answer', text: 'final answer', messageType: 'agentMessage' }),
    ]
    expect(findFinalAssistantResponse(messages)?.id).toBe('answer')
    expect(isFinalAssistantResponse(messages[0])).toBe(false)
    expect(isFinalAssistantResponse(messages[1])).toBe(false)
    expect(isFinalAssistantResponse(messages[2])).toBe(false)
    expect(isFinalAssistantResponse(messages[3])).toBe(true)
  })

  it('keeps copying the known final response when a newer assistant type is present', () => {
    const final = message({ id: 'answer', text: 'final answer', messageType: 'agentMessage' })
    const newerUnknown = message({ id: 'future', text: 'internal status', messageType: 'futureAssistantCard' })
    expect(findFinalAssistantResponse([final, newerUnknown])).toBe(final)
  })

  it('captures all user turn content for redo and clones it without shared arrays', async () => {
    const user = message({
      id: 'user',
      role: 'user',
      text: 'ship it',
      turnId: 'turn-1',
      images: ['file:///tmp/image.png'],
      skills: [{ name: 'review', path: '/skills/review' }],
      fileAttachments: [{ label: 'README', path: '/tmp/README.md' }],
    })
    const readImage = vi.fn()
    const draft = await draftFromUserMessage(user, '', readImage)
    expect(readImage).not.toHaveBeenCalled()
    const clone = cloneTurnDraft(draft)
    expect(clone).toEqual({
      text: 'ship it',
      imageUrls: ['file:///tmp/image.png'],
      skills: [{ name: 'review', path: '/skills/review' }],
      fileAttachments: [{ label: 'README', path: '/tmp/README.md', fsPath: '/tmp/README.md' }],
    })
    expect(clone.imageUrls).not.toBe(draft.imageUrls)
    expect(clone.skills).not.toBe(draft.skills)
    expect(clone.fileAttachments).not.toBe(draft.fileAttachments)
    expect(findLatestUserTurn([user])).toBe(user)
  })

  it('preserves direct images, remote references and file IDs in attachment order before reverting', async () => {
    const first = { index: 2, sourceKey: 'first-image' }
    const last = { index: 7 }
    const user = message({ role: 'user', turnId: 'turn', images: [
      '/codex-local-image?path=first', first, { index: 4, fileId: 'one' }, { index: 5, fileId: 'two' }, last,
    ] })
    let finish!: (url: string) => void
    const delayed = new Promise<string>(resolve => { finish = resolve })
    const readImage = vi.fn().mockReturnValueOnce(delayed).mockResolvedValueOnce('/codex-local-image?path=last')
    const pending = draftFromUserMessage(user, '', readImage)
    expect(readImage.mock.calls).toEqual([[first], [last]])
    finish('/codex-local-image?path=second')
    const draft = await pending
    expect(draft.imageUrls).toEqual(['/codex-local-image?path=first', '/codex-local-image?path=second', '/codex-local-image?path=last'])
    expect(draft.imageFiles).toEqual([{ index: 2, fileId: 'one' }, { index: 3, fileId: 'two' }])
    const clone = cloneTurnDraft(draft)
    clone.imageFiles![0].index = 0
    expect(draft.imageFiles![0].index).toBe(2)
    expect(user.images?.[1]).toBe(first)
  })

  it('rejects a partial image draft instead of discarding the unreadable image', async () => {
    const user = message({ role: 'user', turnId: 'turn', images: ['direct', { index: 3, sourceKey: 'key' }] })
    const readImage = vi.fn().mockRejectedValue(new Error('image is unavailable'))
    await expect(draftFromUserMessage(user, '', readImage)).rejects.toThrow('image is unavailable')
    expect(readImage).toHaveBeenCalledExactlyOnceWith({ index: 3, sourceKey: 'key' })
    expect(user.images).toHaveLength(2)
  })

  it('does not start a history mutation with a remote-only image that turn/start would refuse', async () => {
    const user = message({ role: 'user', turnId: 'turn', images: [{ index: 1 }] })
    await expect(draftFromUserMessage(user, '', async () => 'https://example.test/image.png')).rejects.toThrow('Image failed to load')
  })

  it('retains a file-only message for redo without depending on a preview', async () => {
    const user = message({ role: 'user', turnId: 'turn', images: [{ index: 3, fileId: 'opaque-id' }] })
    const readImage = vi.fn()
    expect(findLatestUserTurn([user])).toBe(user)
    expect(await draftFromUserMessage(user, '', readImage)).toMatchObject({ imageUrls: [], imageFiles: [{ index: 0, fileId: 'opaque-id' }] })
    expect(readImage).not.toHaveBeenCalled()
  })

  it('does not treat a user message without a turn id as an undo candidate', () => {
    expect(findLatestUserTurn([message({ role: 'user', text: 'draft' })])).toBeNull()
  })

  it('skips trailing unknown user content and keeps the primary user turn', () => {
    const primary = message({
      id: 'user-primary',
      role: 'user',
      text: 'review this',
      turnId: 'turn-2',
      messageType: 'userMessage',
      images: ['file:///tmp/diagram.png'],
    })
    const unknownBlock = message({
      id: 'user-unknown',
      role: 'user',
      text: '',
      turnId: 'turn-2',
      messageType: 'userContent.mention',
      isUnhandled: true,
    })
    expect(findLatestUserTurn([primary, unknownBlock])).toBe(primary)
  })

  it('resolves relative attachment paths against the thread cwd', () => {
    expect(resolveTurnDraftPath('docs/README.md', '/workspace/project')).toBe('/workspace/project/docs/README.md')
    expect(resolveTurnDraftPath('/tmp/README.md', '/workspace/project')).toBe('/tmp/README.md')
    const windowsAbsolute = String.raw`C:\repo\README.md`
    const windowsCwd = String.raw`C:\repo`
    expect(resolveTurnDraftPath(windowsAbsolute, '/workspace/project')).toBe(windowsAbsolute)
    expect(resolveTurnDraftPath(String.raw`docs\README.md`, windowsCwd)).toBe(String.raw`C:\repo\docs\README.md`)
  })
})
