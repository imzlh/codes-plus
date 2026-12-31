import { describe, expect, it } from 'vitest'
import type { UiToolCallData } from '../types/codex'
import { webPageLink } from './webPageLink'

const url = 'https://docs.example.test:8443/guide%20page?q=one%23two&lang=zh#section'
const page: UiToolCallData = { kind: 'webSearch', name: 'Open page', action: 'openPage', status: 'completed', url }

describe('web action destinations', () => {
  it('keeps the complete page destination separate from the in-page pattern', () => {
    expect(webPageLink(page)).toBe(url)
    expect(webPageLink({ ...page, action: 'findInPage', pattern: 'search term' })).toBe(url)
    expect(webPageLink({ ...page, url: '  HTTP://example.test/path  ' })).toBe('http://example.test/path')
  })

  it('does not promote an address in a search term or another tool to a link', () => {
    expect(webPageLink({ ...page, action: 'search', query: url })).toBe('')
    expect(webPageLink({ ...page, action: 'other' })).toBe('')
    expect(webPageLink({ ...page, kind: 'generic' })).toBe('')
    expect(webPageLink({ ...page, action: 'findInPage', url: undefined, pattern: url })).toBe('')
  })

  it('leaves relative, malformed, non-web addresses and URLs with user info as plain text', () => {
    for (const address of [
      '//docs.example.test/page', '/local/path', 'https:example.test', 'https:///example.test',
      'https://foo bar', 'https://example.test:99999', 'https://example.\ntest/', 'https://user@example.test/',
      'javascript:alert(1)', 'file:///docs', 'data:text/plain,hello',
    ]) expect(webPageLink({ ...page, url: address }), address).toBe('')
  })
})
