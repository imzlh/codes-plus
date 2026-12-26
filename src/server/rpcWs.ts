import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import type { CodexBridgeMiddleware } from './codexAppServerBridge.js'

type Dispatch = CodexBridgeMiddleware['dispatchRpc']
type RpcId = string | number | null
type UpgradeHandler = (request: IncomingMessage, socket: Duplex, head: Buffer) => boolean

const MAX_BATCH_SIZE = 64
const MAX_PENDING_PER_CLIENT = 128

function rpcError(id: RpcId, code: number, message: string, status?: number) {
  return { jsonrpc: '2.0', id, error: { code, message, ...(status ? { data: { status } } : {}) } }
}

async function handleRequest(value: unknown, dispatch: Dispatch, available: boolean) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return rpcError(null, -32600, 'Invalid Request')
  const { jsonrpc, id, method, params } = value as Record<string, unknown>
  if (id !== undefined && id !== null && typeof id !== 'string' && !(typeof id === 'number' && Number.isFinite(id))) {
    return rpcError(null, -32600, 'Invalid Request')
  }
  if (jsonrpc !== '2.0' || typeof method !== 'string' || !method.trim()) {
    return rpcError(id ?? null, -32600, 'Invalid Request')
  }
  if (params !== undefined && (!params || typeof params !== 'object')) {
    return id === undefined ? undefined : rpcError(id, -32602, 'Invalid params', 400)
  }
  if (!available) {
    return id === undefined ? undefined : rpcError(id, -32000, 'CodeS is shutting down', 503)
  }
  try {
    const response = await dispatch({ method, params })
    if (id === undefined) return
    return response.status === 200
      ? { jsonrpc: '2.0', id, result: response.body.result ?? null }
      : rpcError(id, response.code, response.body.error, response.status)
  } catch {
    return id === undefined ? undefined : rpcError(id, -32603, 'Internal error', 500)
  }
}

async function handleFrame(value: unknown, dispatch: Dispatch, available: boolean) {
  if (!Array.isArray(value)) return handleRequest(value, dispatch, available)
  const replies = await Promise.all(value.map((item) => handleRequest(item, dispatch, available)))
  const responses = replies.filter((reply) => reply !== undefined)
  return responses.length ? responses : undefined
}

function isSameOrigin(request: IncomingMessage): boolean {
  const { origin, host } = request.headers
  if (!origin || !host) return false
  const secure = ('encrypted' in request.socket && request.socket.encrypted) || request.headers['x-forwarded-proto'] === 'https'
  const protocol = secure ? 'https:' : 'http:'
  try {
    const source = new URL(origin)
    return source.protocol === protocol && source.origin === origin && source.host === host.toLowerCase()
  } catch {
    return false
  }
}

export function createRpcWebSocket(dispatch: Dispatch, isAuthorized?: (request: IncomingMessage) => boolean) {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024 * 1024,
    perMessageDeflate: { threshold: 1024, serverNoContextTakeover: true },
  })
  const pending = new Set<Promise<void>>()
  let accepting = true
  let shutdown: Promise<void> | undefined

  function onConnection(client: WebSocket, request: IncomingMessage) {
    let alive = true
    let inFlight = 0
    const heartbeat = setInterval(() => {
      if (!alive) return client.terminate()
      alive = false
      client.ping()
    }, 30_000)
    heartbeat.unref()
    client.on('pong', () => { alive = true })
    client.once('close', () => clearInterval(heartbeat))
    client.on('error', () => client.terminate())
    client.on('message', (data, binary) => {
      if (client.readyState !== WebSocket.OPEN) return
      if (binary) return client.close(1003, 'JSON text required')
      if (isAuthorized && !isAuthorized(request)) return client.close(1008, 'Unauthorized')
      let value: unknown
      try {
        value = JSON.parse(data.toString())
      } catch {
        return client.send(JSON.stringify(rpcError(null, -32700, 'Parse error')))
      }
      const count = Array.isArray(value) ? value.length : 1
      if (!count || count > MAX_BATCH_SIZE) return client.send(JSON.stringify(rpcError(null, -32600, 'Invalid Request')))
      if (inFlight + count > MAX_PENDING_PER_CLIENT) return client.close(1013, 'Too many requests')
      inFlight += count
      const task = handleFrame(value, dispatch, accepting)
        .then((reply) => {
          if (reply !== undefined && client.readyState === WebSocket.OPEN) client.send(JSON.stringify(reply))
        })
        .catch(() => client.terminate())
        .finally(() => {
          pending.delete(task)
          inFlight -= count
        })
      pending.add(task)
    })
  }

  const upgrade: UpgradeHandler = (request, socket, head) => {
    if (request.url?.split('?', 1)[0] !== '/codex-api/rpc') return false
    const refused = !accepting ? '503 Service Unavailable'
      : !isSameOrigin(request) ? '403 Forbidden'
      : isAuthorized && !isAuthorized(request) ? '401 Unauthorized' : null
    if (refused) {
      socket.end('HTTP/1.1 ' + refused + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return true
    }
    sockets.handleUpgrade(request, socket, head, onConnection)
    return true
  }

  function drain(drainMs = 5_000): Promise<void> {
    if (shutdown) return shutdown
    accepting = false
    shutdown = new Promise<void>((resolve) => {
      const deadline = setTimeout(() => {
        for (const client of sockets.clients) client.terminate()
        resolve()
      }, drainMs)
      void Promise.all(pending).then(() => {
        sockets.close(() => {
          clearTimeout(deadline)
          resolve()
        })
        for (const client of sockets.clients) client.close(1001, 'CodeS is shutting down')
      })
    })
    return shutdown
  }

  return { upgrade, drain }
}
