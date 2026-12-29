import { describe, expect, it } from 'vitest'
import { threadContextLink } from './sidebarContextMenu'

describe('sidebar thread links', () => {
  it('targets the clicked thread while retaining the deployment path', () => {
    expect(threadContextLink('thread-other', 'https://codes.example/app/?view=settings#/thread/current'))
      .toBe('https://codes.example/app/#/thread/thread-other')
  })

  it('encodes a thread ID as one route segment', () => {
    expect(threadContextLink('thread/id with spaces', 'http://localhost:8000/#/'))
      .toBe('http://localhost:8000/#/thread/thread%2Fid%20with%20spaces')
  })
})
