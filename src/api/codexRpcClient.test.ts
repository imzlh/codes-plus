import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSseNotificationProjection } from '../server/sseNotificationProjection'
import {
  fetchPendingServerRequests, fetchRpcMethodCatalog, fetchRpcNotificationCatalog,
  respondServerRequest, rpcCall, subscribeRpcNotifications,
} from './codexRpcClient'

const sources: MockSource[] = []
const ready = { ok: true, runtimeId: 'current-runtime' }
const notification = { method: 'turn/started', params: { threadId: 'sample' } }
const unsubscribers: Array<() => void> = []
const sockets: MockSocket[] = []

class MockSocket {
  static OPEN = 1
  static CLOSING = 2
  readyState = 0
  onopen?: () => void
  onclose?: () => void
  onerror?: () => void
  onmessage?: (event: { data: string }) => void
  sent: Array<{ id: number; method: string; params?: unknown }> = []

  constructor(readonly url: string) {
    sockets.push(this)
  }

  open() {
    this.readyState = MockSocket.OPEN
    this.onopen?.()
  }

  send(frame: string) {
    this.sent.push(JSON.parse(frame))
  }

  reply(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) })
  }

  close() {
    this.readyState = 3
    this.onclose?.()
  }
}

class MockSource extends EventTarget {
  onerror?: () => void
  onmessage?: (event: { data: string }) => void
  close = vi.fn()

  constructor(readonly url: string) {
    super()
    sources.push(this)
  }

  send(name: string, value: unknown) {
    const data = JSON.stringify(value)
    if (name === 'message') this.onmessage?.({ data })
    else this.dispatchEvent(new MessageEvent(name, { data }))
  }
}

function subscribe(callback = vi.fn()) {
  const stop = subscribeRpcNotifications(callback)
  unsubscribers.push(stop)
  return { callback, stop }
}

describe('WebSocket JSON-RPC transport', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', { location: new URL('https://example.org:8080/#/thread/abc') })
    vi.stubGlobal('WebSocket', MockSocket)
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    sockets.splice(0).forEach((socket) => socket.close())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('multiplexes reads and writes, matches out-of-order replies and stays idle until another call', async () => {
    const read = rpcCall('thread/read', { threadId: 'sample' })
    const start = rpcCall('turn/start', { threadId: 'sample', input: [] })
    expect(sockets).toHaveLength(1)
    const socket = sockets[0]
    expect(socket.url).toBe('wss://example.org:8080/codex-api/rpc')
    expect(socket.sent).toHaveLength(0)
    socket.open()
    const [first, second] = socket.sent
    expect(first.id).not.toBe(second.id)
    expect(socket.sent).toEqual([
      { jsonrpc: '2.0', id: expect.any(Number), method: 'thread/read', params: { threadId: 'sample' } },
      { jsonrpc: '2.0', id: expect.any(Number), method: 'turn/start', params: { threadId: 'sample', input: [] } },
    ])
    socket.reply({ jsonrpc: '2.0', id: second.id, result: { turn: { id: 'active' } } })
    socket.reply({ jsonrpc: '2.0', id: first.id, result: null })
    await expect(start).resolves.toEqual({ turn: { id: 'active' } })
    await expect(read).resolves.toBeNull()
    vi.advanceTimersByTime(600_000)
    expect(socket.sent).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
    expect(fetch).not.toHaveBeenCalled()
    const pending = fetchPendingServerRequests()
    const third = socket.sent[2]
    expect(third).toEqual({ jsonrpc: '2.0', id: expect.any(Number), method: 'codes/serverRequests/pending' })
    socket.reply({ jsonrpc: '2.0', id: third.id, result: { data: [{ id: 23 }] } })
    await expect(pending).resolves.toEqual([{ id: 23 }])
  })

  it('keeps approval IDs separate and preserves upstream errors with the original method and status', async () => {
    const reply = { id: 42, runtimeId: 'runtime', result: { decision: 'accept' } }
    const response = respondServerRequest(reply)
    const methods = fetchRpcMethodCatalog()
    const notifications = fetchRpcNotificationCatalog()
    const socket = sockets[0]
    socket.open()
    const [answer, list, events] = socket.sent
    expect(answer).toMatchObject({ method: 'codes/serverRequests/respond', params: reply })
    expect(list.method).toBe('codes/meta/methods')
    expect(events.method).toBe('codes/meta/notifications')
    const error = { message: 'Expired approval', code: -32047, data: { status: 409 } }
    socket.reply({ jsonrpc: '2.0', id: answer.id, error })
    socket.reply({ jsonrpc: '2.0', id: list.id, result: { data: ['thread/read'] } })
    socket.reply({ jsonrpc: '2.0', id: events.id, result: { data: ['turn/completed'] } })
    await expect(response).rejects.toMatchObject({
      code: 'rpc_error', rpcCode: -32047, method: answer.method, message: error.message, status: 409,
    })
    await expect(methods).resolves.toEqual(['thread/read'])
    await expect(notifications).resolves.toEqual(['turn/completed'])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('rejects all unfinished requests, reconnects only on demand and never replays a turn', async () => {
    window.location.protocol = 'http:'
    const first = rpcCall('turn/start', { input: ['draft'] })
    const second = rpcCall('thread/list')
    const retired = sockets[0]
    expect(retired.url).toBe('ws://example.org:8080/codex-api/rpc')
    retired.open()
    expect(retired.sent).toHaveLength(2)
    retired.close()
    await expect(first).rejects.toMatchObject({ code: 'network_error', method: 'turn/start' })
    await expect(second).rejects.toMatchObject({ code: 'network_error', method: 'thread/list' })
    vi.advanceTimersByTime(600_000)
    expect(sockets).toHaveLength(1)
    const fresh = rpcCall('thread/read')
    const socket = sockets[1]
    socket.open()
    expect(socket.sent.map((frame) => frame.method)).toEqual(['thread/read'])
    const { id } = socket.sent[0]
    retired.reply({ jsonrpc: '2.0', id, result: 'stale' })
    retired.onerror?.()
    socket.reply({ jsonrpc: '2.0', id, result: 'fresh' })
    await expect(fresh).resolves.toBe('fresh')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('cancels one request before or after sending without closing the shared socket', async () => {
    const cancelled = new AbortController()
    cancelled.abort()
    await expect(rpcCall('thread/items/read', {}, cancelled.signal)).rejects.toBe(cancelled.signal.reason)
    expect(sockets).toHaveLength(0)
    const queued = new AbortController()
    const inFlight = new AbortController()
    const skipped = rpcCall('thread/items/read', { itemId: 'skip' }, queued.signal)
    const sent = rpcCall('thread/items/read', { itemId: 'sent' }, inFlight.signal)
    const current = rpcCall('thread/read')
    queued.abort()
    const socket = sockets[0]
    socket.open()
    expect(socket.sent.map((frame) => frame.params)).toEqual([{ itemId: 'sent' }, undefined])
    inFlight.abort()
    socket.reply({ jsonrpc: '2.0', id: socket.sent[0].id, result: 'late' })
    socket.reply({ jsonrpc: '2.0', id: socket.sent[1].id, result: 'current' })
    await expect(skipped).rejects.toBe(queued.signal.reason)
    await expect(sent).rejects.toBe(inFlight.signal.reason)
    await expect(current).resolves.toBe('current')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('fails only the matching request for an invalid envelope', async () => {
    const invalid = rpcCall('thread/list')
    const valid = rpcCall('thread/read')
    const socket = sockets[0]
    socket.open()
    socket.reply({ jsonrpc: '2.0', id: socket.sent[0].id, result: {}, error: { code: -1, message: 'bad' } })
    socket.reply({ jsonrpc: '2.0', id: socket.sent[1].id, result: false })
    await expect(invalid).rejects.toMatchObject({ code: 'invalid_response', method: 'thread/list' })
    await expect(valid).resolves.toBe(false)
  })

  it('does not send queued writes after a failed or stalled handshake', async () => {
    const failed = rpcCall('turn/start')
    sockets[0].onerror?.()
    await expect(failed).rejects.toMatchObject({ code: 'network_error' })
    const stalled = rpcCall('turn/start')
    vi.advanceTimersByTime(15_000)
    await expect(stalled).rejects.toMatchObject({ code: 'network_error' })
    for (const socket of sockets) {
      socket.open()
      expect(socket.sent).toHaveLength(0)
    }
    expect(vi.getTimerCount()).toBe(0)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('times out one stalled reply without replaying it or losing a later request', async () => {
    const stalled = rpcCall('turn/start')
    const socket = sockets[0]
    socket.open()
    vi.advanceTimersByTime(299_000)
    const read = rpcCall('thread/read')
    vi.advanceTimersByTime(1000)
    await expect(stalled).rejects.toMatchObject({ code: 'network_error', method: 'turn/start' })
    socket.reply({ jsonrpc: '2.0', id: socket.sent[0].id, result: 'late' })
    socket.reply({ jsonrpc: '2.0', id: socket.sent[1].id, result: 'current' })
    await expect(read).resolves.toBe('current')
    expect(socket.sent.map((frame) => frame.method)).toEqual(['turn/start', 'thread/read'])
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('SSE notification transport', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }))
    vi.stubGlobal('WebSocket', vi.fn())
    vi.stubGlobal('EventSource', MockSource)
  })

  afterEach(() => {
    unsubscribers.splice(0).forEach((stop) => stop())
    sources.length = 0
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('shares a single SSE connection between panels without opening an RPC socket', () => {
    vi.stubGlobal('fetch', vi.fn())
    const first = subscribe()
    expect(sources[0].url).toBe('/codex-api/events?projection=1&deferDiff=1&reuseText=2')
    sources[0].send('ready', ready)
    const second = subscribe()
    expect(sources).toHaveLength(1)
    expect(WebSocket).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(first.callback).toHaveBeenCalledOnce()
    expect(second.callback).toHaveBeenCalledWith(expect.objectContaining({ method: 'ready', params: ready }))
    first.stop()
    expect(sources[0].close).not.toHaveBeenCalled()
    sources[0].send('message', notification)
    expect(second.callback).toHaveBeenLastCalledWith(expect.objectContaining(notification))
    expect(first.callback).toHaveBeenCalledOnce()
    second.stop()
    expect(sources[0].close).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reconstructs a projected diff once for all listeners and discards the base on reconnect', () => {
    const first = subscribe()
    const second = subscribe()
    const project = createSseNotificationProjection()
    const base = {
      method: 'turn/diff/updated',
      params: { threadId: 'sample', turnId: 'current', diff: '+common line\n'.repeat(1000) },
      atIso: new Date().toISOString(),
    }
    const next = { ...base, params: { ...base.params, diff: base.params.diff + '+new line\n' } }
    sources[0].send('ready', ready)
    sources[0].send('message', project(base))
    const patch = project(next)
    expect(patch?.method).toBe('codes/snapshotDelta')
    sources[0].send('message', patch)
    expect(first.callback).toHaveBeenLastCalledWith(next)
    expect(second.callback).toHaveBeenLastCalledWith(next)
    const stale = project({ ...next, params: { ...next.params, diff: next.params.diff + '+stale line\n' } })
    sources[0].onerror?.()
    vi.advanceTimersByTime(1000)
    sources[1].send('ready', ready)
    sources[1].send('message', stale)
    expect(sources[1].close).toHaveBeenCalledOnce()
    expect(first.callback).toHaveBeenCalledTimes(4)
    vi.advanceTimersByTime(1000)
    sources[2].send('ready', ready)
    sources[2].send('message', next)
    expect(first.callback).toHaveBeenLastCalledWith(next)
    expect(WebSocket).not.toHaveBeenCalled()
  })

  it('backs off after failures, ignores retired events and resets backoff on a valid handshake', () => {
    const { callback, stop } = subscribe()
    sources[0].onerror?.()
    sources[0].onerror?.()
    for (const delay of [1000, 2000, 4000, 8000, 10_000, 10_000]) {
      const length = sources.length
      expect(sources[length - 1].close).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(delay - 1)
      expect(sources).toHaveLength(length)
      vi.advanceTimersByTime(1)
      expect(sources).toHaveLength(length + 1)
      if (sources.length < 7) sources.at(-1)?.onerror?.()
    }
    sources.at(-1)?.send('ready', ready)
    sources[0].send('ready', { ...ready, runtimeId: 'old-runtime' })
    sources[0].send('message', notification)
    sources[0].onerror?.()
    expect(callback).toHaveBeenCalledOnce()
    sources.at(-1)?.onerror?.()
    vi.advanceTimersByTime(1000)
    expect(sources).toHaveLength(8)
    const changed = { ...ready, runtimeId: 'new-runtime' }
    sources.at(-1)?.send('ready', changed)
    expect(callback).toHaveBeenLastCalledWith(expect.objectContaining({ method: 'ready', params: changed }))
    sources.at(-1)?.onerror?.()
    stop()
    window.dispatchEvent(new Event('online'))
    vi.advanceTimersByTime(20_000)
    expect(sources).toHaveLength(8)
  })

  it('recovers a stalled handshake or silent stream without polling idle conversations', () => {
    vi.stubGlobal('fetch', vi.fn())
    const { callback } = subscribe()
    vi.advanceTimersByTime(16_000)
    expect(sources[0].close).toHaveBeenCalledOnce()
    sources[1].send('ready', ready)
    for (let i = 0; i < 8; i++) {
      vi.advanceTimersByTime(20_000)
      sources[1].send('heartbeat', {})
    }
    expect(sources).toHaveLength(2)
    expect(callback).toHaveBeenCalledOnce()
    expect(fetch).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60_000)
    sources[1].send('message', notification)
    vi.advanceTimersByTime(64_999)
    expect(sources[1].close).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(sources[1].close).toHaveBeenCalledOnce()
    window.dispatchEvent(new Event('online'))
    expect(sources).toHaveLength(3)
    vi.advanceTimersByTime(1000)
    expect(sources).toHaveLength(3)
  })

  it('rejects invalid handshakes and ignores malformed messages without losing subsequent deltas', () => {
    const { callback } = subscribe()
    sources[0].send('message', notification)
    sources[0].send('ready', {})
    expect(sources[0].close).toHaveBeenCalledOnce()
    expect(callback).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    sources[1].send('ready', ready)
    sources[1].onmessage?.({ data: '{' })
    sources[1].send('message', { method: null })
    sources[1].send('message', notification)
    expect(callback).toHaveBeenCalledTimes(2)
    expect(callback).toHaveBeenLastCalledWith(expect.objectContaining(notification))
  })
})
