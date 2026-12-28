import { describe, expect, it } from 'vitest'
import { conversationLink } from './threadConversationContext'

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
