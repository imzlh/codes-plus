import { describe, expect, it } from 'vitest'
import { MAX_SSE_DELTA_BYTES, createSseNotificationBatch } from './sseNotificationBatch'

const ids = { threadId: 'thread', turnId: 'turn', itemId: 'item' }
const message = (delta: string) => ({ method: 'item/agentMessage/delta', params: { ...ids, delta }, atIso: '' })

function capture() {
  const sent: Array<{ method: string; params: { delta?: string; outputDeferred?: boolean }; atIso: string }> = []
  const batch = createSseNotificationBatch((event) => sent.push(event as typeof sent[number]))
  return { batch, sent }
}

describe('SSE delta batching', () => {
  it('counts escaped bytes across merged messages and flushes a full batch immediately', () => {
    const { batch, sent } = capture()
    const start = 'x'.repeat(MAX_SSE_DELTA_BYTES - 2)
    batch.enqueue(message(start))
    expect(sent).toHaveLength(0)
    batch.enqueue(message('\n'))
    expect(sent).toEqual([message(start + '\n')])
  })

  it.each([
    ['multibyte text and emoji', '界'.repeat(1023) + '🧪'.repeat(4096)],
    ['JSON escapes', '\n\t\0\b\f\r"\\\x1f'.repeat(4096)],
    ['raw text smaller than the limit', '\n'.repeat(1600)],
    ['lone surrogates', 'A\ud83c雪\udf42'.repeat(1000)],
  ])('bounds each JSON payload without losing %s', (_, delta) => {
    const { batch, sent } = capture()
    batch.enqueue(message(delta))
    batch.flush()

    const parts = sent.map((event) => event.params.delta ?? '')
    expect(parts.length).toBeGreaterThan(1)
    expect(parts.join('')).toBe(delta)
    expect(parts.every(part => part.length > 0 && Buffer.byteLength(JSON.stringify(part)) - 2 <= MAX_SSE_DELTA_BYTES)).toBe(true)
    expect(parts.some(part => /[\ud800-\udbff]$/u.test(part) || /^[\udc00-\udfff]/u.test(part))).toBe(false)
  })

  it('marks only the final tool output fragment as deferred and flushes it immediately', () => {
    const { batch, sent } = capture()
    const delta = 'x'.repeat(MAX_SSE_DELTA_BYTES * 2 + 1)
    const params = { ...ids, stream: 'stderr' }
    const method = 'item/commandExecution/outputDelta'
    batch.enqueue({ method, params: { ...params, delta, outputDeferred: true }, atIso: 'first' })

    expect(sent).toHaveLength(3)
    expect(sent.map((event) => event.params.delta).join('')).toBe(delta)
    expect(sent.map((event) => event.params.outputDeferred)).toEqual([undefined, undefined, true])
    for (const event of sent) expect(event).toMatchObject({ method, params, atIso: 'first' })
  })

  it('delivers a pending tail before approval without merging the next answer into it', () => {
    const { batch, sent } = capture()
    const delta = 'x'.repeat(MAX_SSE_DELTA_BYTES) + 'tail'
    const approval = { method: 'server/request', params: { id: 123 }, atIso: '' }
    batch.enqueue(message(delta))
    batch.enqueue(approval)
    expect(sent).toEqual([message('x'.repeat(MAX_SSE_DELTA_BYTES)), message('tail'), approval])
    batch.enqueue(message('next'))
    batch.flush()
    expect(sent.at(-1)).toEqual(message('next'))
  })

  it('stops when the stream closes while writing a large delta', () => {
    let frames = 0
    const batch = createSseNotificationBatch(() => {
      frames++
      batch.close()
    })
    batch.enqueue(message('x'.repeat(MAX_SSE_DELTA_BYTES * 100)))
    batch.enqueue(message('next'))
    batch.flush()
    expect(frames).toBe(1)
  })
})
