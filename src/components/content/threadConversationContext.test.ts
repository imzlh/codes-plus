import { describe, expect, it } from 'vitest'
import type { UiMessage, UiToolCallData } from '../../types/codex'
import { conversationAgentTargets, conversationLink, conversationQuoteText } from './threadConversationContext'

const currentHref = 'http://localhost:3000/#/thread/example'

describe('conversation context link actions', () => {
  it('decodes local file paths without losing encoded punctuation', () => {
    expect(conversationLink('/codex-local-browse/Users/a/source%20%23%20one.ts', currentHref)).toEqual({
      href: '/codex-local-browse/Users/a/source%20%23%20one.ts',
      path: '/Users/a/source # one.ts',
      editUrl: '/codex-local-edit/Users/a/source%20%23%20one.ts',
    })
  })

  it('keeps external web addresses intact and does not expose edit paths', () => {
    expect(conversationLink('https://example.test/a%20b?q=1#heading', currentHref)).toEqual({
      href: 'https://example.test/a%20b?q=1#heading',
      path: '',
      editUrl: '',
    })
  })

  it('rejects empty links, placeholders, and non-web protocols', () => {
    expect(conversationLink('', currentHref)).toBeNull()
    expect(conversationLink('#', currentHref)).toBeNull()
    expect(conversationLink('javascript:alert(1)', currentHref)).toBeNull()
  })
})

describe('conversation draft quotation', () => {
  const message: UiMessage = { id: 'public-answer', role: 'assistant', messageType: 'agentMessage', text: 'Visible answer\nsecond line' }

  it('uses only the chosen public prose and keeps multiline text', () => {
    expect(conversationQuoteText(message)).toBe('Visible answer\nsecond line')
    expect(conversationQuoteText(message, 'second line')).toBe('second line')
    expect(conversationQuoteText({ ...message, role: 'user' }, 'Visible')).toBe('Visible')
  })

  it('never turns internal or unsupported records into composer text', () => {
    for (const messageType of ['reasoning', 'reasoning.live', 'turnError', 'fileChange', 'imageView', 'threadGoal.synthetic']) {
      expect(conversationQuoteText({ ...message, messageType }, 'selected detail')).toBe('')
    }
    expect(conversationQuoteText({ ...message, role: 'system' }, 'selected detail')).toBe('')
    expect(conversationQuoteText({ ...message, isUnhandled: true }, 'selected detail')).toBe('')
    expect(conversationQuoteText({ ...message, toolCall: { kind: 'generic', name: 'tool', status: 'completed', detail: 'private input' } }, 'selected detail')).toBe('')
    expect(conversationQuoteText({ ...message, generatedImage: true, messageType: 'imageGeneration' }, 'selected detail')).toBe('')
    expect(conversationQuoteText({ ...message, automation: { automationId: 'auto', instructions: 'instructions' } })).toBe('')
  })
})

describe('merged collaboration context targets', () => {
  it('keeps all distinct visible agents, preferring their display labels', () => {
    const event = (toolCall: Partial<UiToolCallData>, hidden = false) => ({ id: 'event', hidden, toolCall: { kind: 'collab', name: 'agent', status: 'completed', ...toolCall } as UiToolCallData })
    const tool: UiToolCallData = { kind: 'collab', name: 'agents', status: 'completed', agentIds: ['{agent-a}', 'agent-b'], collabEvents: [
      event({ subagentGroup: [{ threadId: 'agent-b', displayName: 'Builder', agentPath: '/builder', status: 'done' }] }),
      event({ subagentGroup: [{ threadId: 'agent-c', displayName: 'Reviewer', agentPath: '/reviewer', status: 'done' }] }),
      event({ receiverThreadIds: ['hidden-agent'] }, true),
    ] }
    expect(conversationAgentTargets(tool)).toEqual([
      { threadId: 'agent-a', label: 'agent-a' },
      { threadId: 'agent-b', label: 'Builder' },
      { threadId: 'agent-c', label: 'Reviewer' },
    ])
  })
})
