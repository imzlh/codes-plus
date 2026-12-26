import { afterEach, expect, it, vi } from 'vitest'
import { createNotificationBatch } from './notificationBatch'

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps agent phase changes within a frame while coalescing adjacent text in each phase', () => {
  const requestAnimationFrame = vi.fn((_callback: FrameRequestCallback) => 1)
  vi.stubGlobal('window', { requestAnimationFrame })
  const received: unknown[] = []
  const batch = createNotificationBatch(event => received.push(event.params))
  const ids = { threadId: 'thread', turnId: 'turn', itemId: 'reply' }
  function emit(delta: string, phase?: string) {
    batch.enqueue({
      method: 'item/agentMessage/delta',
      params: { ...ids, delta, ...(phase ? { phase } : {}) },
      atIso: '2026-12-25T00:00:00.000Z',
    })
  }

  emit('Start')
  emit('ing')
  emit('Checking ', 'commentary')
  emit('files', 'commentary')
  emit('Done', 'final_answer')
  expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
  requestAnimationFrame.mock.calls[0]![0](0)
  expect(received).toEqual([
    { ...ids, delta: 'Starting' },
    { ...ids, delta: 'Checking files', phase: 'commentary' },
    { ...ids, delta: 'Done', phase: 'final_answer' },
  ])
})
