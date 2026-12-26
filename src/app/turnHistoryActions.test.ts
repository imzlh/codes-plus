import { describe, expect, it } from 'vitest'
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

  it('captures all user turn content for redo and clones it without shared arrays', () => {
    const user = message({
      id: 'user',
      role: 'user',
      text: 'ship it',
      turnId: 'turn-1',
      images: ['file:///tmp/image.png'],
      skills: [{ name: 'review', path: '/skills/review' }],
      fileAttachments: [{ label: 'README', path: '/tmp/README.md' }],
    })
    const draft = draftFromUserMessage(user)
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
