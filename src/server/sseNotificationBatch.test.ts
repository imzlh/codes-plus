import { describe, expect, it } from 'vitest'
import { MAX_SSE_DELTA_BYTES, createSseNotificationBatch } from './sseNotificationBatch'

const ids = { threadId: 'thread', turnId: 'turn', itemId: 'item' }

describe('SSE delta batching', () => {
  it('keeps each continuous delta batch below the 1 Mbps payload budget', () => {
    const sent: Array<{ params: { delta?: string } }> = []
    const batch = createSseNotificationBatch((event) => sent.push(event as typeof sent[number]))
    const chunk = 'x'.repeat(2048)

    batch.enqueue({ method: 'item/agentMessage/delta', params: { ...ids, delta: chunk }, atIso: '' })
    batch.enqueue({ method: 'item/agentMessage/delta', params: { ...ids, delta: chunk }, atIso: '' })
    batch.flush()

    expect(MAX_SSE_DELTA_BYTES).toBe(3 * 1024)
    expect(sent).toHaveLength(2)
    for (const event of sent) {
      expect(Buffer.byteLength(event.params.delta ?? '')).toBeLessThanOrEqual(MAX_SSE_DELTA_BYTES)
    }
  })

  it('splits an oversized upstream delta before sending it', () => {
    const sent: Array<{ params: { delta?: string } }> = []
    const batch = createSseNotificationBatch((event) => sent.push(event as typeof sent[number]))
    const delta = '🧪'.repeat(4096)

    batch.enqueue({ method: 'item/agentMessage/delta', params: { ...ids, delta }, atIso: '' })
    batch.flush()

    expect(sent.length).toBeGreaterThan(1)
    expect(sent.map((event) => event.params.delta).join('')).toBe(delta)
    expect(sent.every((event) => Buffer.byteLength(event.params.delta ?? '') <= MAX_SSE_DELTA_BYTES)).toBe(true)
  })

  it('budgets escaped JSON characters by their wire size', () => {
    const sent: Array<{ params: { delta?: string } }> = []
    const batch = createSseNotificationBatch((event) => sent.push(event as typeof sent[number]))
    const delta = '\\n\\t\\0'.repeat(4096)

    batch.enqueue({ method: 'item/agentMessage/delta', params: { ...ids, delta }, atIso: '' })
    batch.flush()

    expect(sent.map((event) => event.params.delta).join('')).toBe(delta)
    expect(sent.every((event) => Buffer.byteLength(JSON.stringify(event.params.delta ?? '')) - 2 <= MAX_SSE_DELTA_BYTES)).toBe(true)
  })

  it('splits escaped deltas even when their raw text fits the limit', () => {
    const sent: Array<{ params: { delta?: string } }> = []
    const batch = createSseNotificationBatch((event) => sent.push(event as typeof sent[number]))
    const delta = '\\n'.repeat(1500)

    batch.enqueue({ method: 'item/agentMessage/delta', params: { ...ids, delta }, atIso: '' })
    batch.flush()

    expect(sent.length).toBeGreaterThan(1)
    expect(sent.map((event) => event.params.delta).join('')).toBe(delta)
    expect(sent.every((event) => Buffer.byteLength(JSON.stringify(event.params.delta ?? '')) - 2 <= MAX_SSE_DELTA_BYTES)).toBe(true)
  })
})
