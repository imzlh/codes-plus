import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { createDrainingHttpServer } from '../cli/signalLifecycle'
import { createAuthSession } from './authMiddleware'
import { createRpcWebSocket } from './rpcWs'

const cleanups: Array<() => void | Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.unstubAllEnvs()
})

async function listen(
  dispatch: Parameters<typeof createRpcWebSocket>[0],
  drainMs = 1_000,
  trafficOptions: Parameters<typeof createRpcWebSocket>[2] = {},
) {
  const codexHome = mkdtempSync(join(tmpdir(), 'codes-ws-'))
  cleanups.push(() => rmSync(codexHome, { recursive: true, force: true }))
  vi.stubEnv('CODEX_HOME', codexHome)
  const auth = createAuthSession('test-pass')
  const app = express()
  app.use(auth.middleware)
  const dispose = vi.fn()
  const runtime = createDrainingHttpServer(app, {
    rpc: createRpcWebSocket(dispatch, auth.isRequestAuthorized, trafficOptions),
    closeEventStreams: () => {}, dispose, drainMs,
  })
  cleanups.push(runtime.shutdown)
  runtime.server.listen(0, '127.0.0.1')
  await once(runtime.server, 'listening')
  const address = runtime.server.address()
  if (!address || typeof address === 'string') throw new Error('test server did not bind')
  const origin = 'http://127.0.0.1:' + address.port
  const remoteHost = 'portal.test:' + address.port
  const login = request(origin + '/auth/login', { method: 'POST', headers: { Host: remoteHost } })
  login.end(JSON.stringify({ password: 'test-pass' }))
  const [response] = await once(login, 'response')
  response.resume()
  const cookie = response.headers['set-cookie']?.[0]?.split(';')[0]
  expect(cookie).toMatch(/^portal_session=/)
  const headers = { Host: remoteHost, Origin: 'http://' + remoteHost, Cookie: cookie }
  async function connect(overrides: Partial<typeof headers> = {}) {
    const client = new WebSocket(origin.replace('http:', 'ws:') + '/codex-api/rpc', {
      headers: { ...headers, ...overrides },
    })
    await once(client, 'open')
    cleanups.push(() => client.terminate())
    return client
  }
  return { connect, dispose, shutdown: runtime.shutdown, origin, localHost: '127.0.0.1:' + address.port }
}

async function response(client: WebSocket) {
  const [data] = await once(client, 'message')
  return JSON.parse(data.toString())
}

describe('WebSocket JSON-RPC', () => {
  it('requires the HTTP session and matching browser origin before upgrading', async () => {
    const { connect, origin, localHost } = await listen(vi.fn())
    await expect(connect({ Cookie: '' })).rejects.toThrow(/401/)
    await expect(connect({ Origin: 'https://elsewhere.test' })).rejects.toThrow(/403/)
    await expect(connect({ Origin: 'null' })).rejects.toThrow(/403/)
    await expect(connect({ Host: localHost, Origin: 'https://elsewhere.test', Cookie: '' })).rejects.toThrow(/403/)
    await connect({ Host: localHost, Origin: origin, Cookie: '' })
    await connect()
  })

  it('matches batch IDs, suppresses notification replies and survives malformed frames', async () => {
    const dispatch = vi.fn(async (payload: unknown) => ({ status: 200 as const, body: { result: payload } }))
    const { connect } = await listen(dispatch)
    const client = await connect()
    client.send('{')
    expect(await response(client)).toMatchObject({ id: null, error: { code: -32700 } })
    client.send(JSON.stringify(Array(65).fill({ jsonrpc: '2.0', method: 'oversize' })))
    expect(await response(client)).toMatchObject({ id: null, error: { code: -32600 } })
    client.send(JSON.stringify([
      { jsonrpc: '2.0', method: 'notify' },
      { jsonrpc: '2.0', id: 0, method: 'read', params: { threadId: 'live' } },
      { jsonrpc: '2.0', id: 'bad', method: 'write', params: false },
      null,
    ]))
    expect(await response(client)).toMatchObject([
      { jsonrpc: '2.0', id: 0, result: { method: 'read', params: { threadId: 'live' } } },
      { jsonrpc: '2.0', id: 'bad', error: { code: -32602, data: { status: 400 } } },
      { jsonrpc: '2.0', id: null, error: { code: -32600 } },
    ])
    expect(dispatch).toHaveBeenCalledTimes(2)
  })

  it('finishes admitted work once, rejects late calls and closes before disposal', async () => {
    let admit!: () => void
    const admitted = new Promise<void>((resolve) => { admit = resolve })
    let finish!: () => void
    const release = new Promise<void>((resolve) => { finish = resolve })
    const dispatch = vi.fn(async () => {
      admit()
      await release
      return { status: 200 as const, body: { result: 'accepted' } }
    })
    const { connect, dispose, shutdown } = await listen(dispatch)
    const client = await connect()
    const closed = once(client, 'close')
    client.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'submit' }))
    await admitted
    const drained = shutdown()
    client.send(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'submit' }))
    expect(await response(client)).toMatchObject({ id: 2, error: { data: { status: 503 } } })
    expect(dispose).not.toHaveBeenCalled()
    finish()
    expect(await response(client)).toEqual({ jsonrpc: '2.0', id: 1, result: 'accepted' })
    expect((await closed)[0]).toBe(1001)
    await drained
    expect(dispatch).toHaveBeenCalledOnce()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('keeps WebSocket traffic diagnostics disabled by default', async () => {
    const log = vi.fn()
    const { connect } = await listen(async () => ({ status: 200, body: { result: { data: [] } } }), 1_000, { log })
    const client = await connect()
    client.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'thread/read', params: { secret: 'payload-must-not-log' } }))
    await response(client)
    const closed = once(client, 'close')
    client.close()
    await closed

    expect(log).not.toHaveBeenCalled()
  })

  it('logs bounded application byte totals by known RPC method without payload or IDs', async () => {
    const log = vi.fn()
    const dispatch = vi.fn(async (payload: unknown) => ({
      status: 200 as const,
      body: { result: { echoed: payload, marker: 'result-must-not-log'.repeat(64) } },
    }))
    const { connect } = await listen(dispatch, 1_000, { enabled: true, log })
    const client = await connect()
    const privateId = 'private-id-' + 'I'.repeat(10_000)
    const privateValue = 'private-prompt-' + 'P'.repeat(10_000)
    const frame = [
      { jsonrpc: '2.0', id: privateId, method: 'thread/read', params: { threadId: 'real-thread-secret', query: privateValue } },
      { jsonrpc: '2.0', id: 2, method: 'thread/read/secret-user-path', params: { path: '/private/user/path' } },
    ]
    const inboundText = JSON.stringify(frame)
    client.send(inboundText)
    const reply = await response(client)
    const closed = once(client, 'close')
    client.close()
    await closed

    expect(log).toHaveBeenCalledTimes(1)
    const summary = String(log.mock.calls[0]?.[0])
    expect(summary).toContain('rpc-ws applicationBytesIn=')
    expect(summary).toContain(`applicationBytesIn=${Buffer.byteLength(inboundText)}`)
    expect(summary).toContain('framesIn=1')
    expect(summary).toContain('thread/read:in=1')
    expect(summary).toContain('other:in=1')
    expect(summary).toContain(`applicationBytesOut=${Buffer.byteLength(JSON.stringify(reply))}`)
    expect(summary).not.toContain(privateId)
    expect(summary).not.toContain(privateValue)
    expect(summary).not.toContain('real-thread-secret')
    expect(summary).not.toContain('/private/user/path')
    expect(summary).not.toContain('result-must-not-log')
  })

  it('attributes a known CodeS custom RPC method and keeps unknown methods in other', async () => {
    const log = vi.fn()
    const { connect } = await listen(async (payload) => ({ status: 200, body: { result: payload } }), 1_000, { enabled: true, log })
    const client = await connect()
    const requests = [
      { jsonrpc: '2.0', id: 10, method: 'thread/turn-page', params: { threadId: 'thread-secret', beforeTurnId: 'turn-secret' } },
      { jsonrpc: '2.0', id: 12, method: 'turn/settings/update', params: { threadId: 'thread-secret', turnId: 'turn-secret', model: 'private-model' } },
      { jsonrpc: '2.0', id: 11, method: 'not/a/real/method', params: { content: 'private' } },
    ]
    const requestText = JSON.stringify(requests)
    client.send(requestText)
    const reply = await response(client)
    const closed = once(client, 'close')
    client.close()
    await closed

    expect(log).toHaveBeenCalledOnce()
    const summary = String(log.mock.calls[0]?.[0])
    expect(summary).toContain(`applicationBytesIn=${Buffer.byteLength(requestText)}`)
    expect(summary).toContain(`applicationBytesOut=${Buffer.byteLength(JSON.stringify(reply))}`)
    expect(summary).toContain('thread/turn-page:in=1')
    expect(summary).toContain('turn/settings/update:in=1')
    expect(summary).toContain('other:in=1')
    expect(summary).not.toContain('not/a/real/method')
    expect(summary).not.toContain('thread-secret')
    expect(summary).not.toContain('turn-secret')
    expect(summary).not.toContain('private')
  })
})
