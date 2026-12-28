import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { createHash } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import type { CodexBridgeMiddleware } from './codexAppServerBridge.js'

type Dispatch = CodexBridgeMiddleware['dispatchRpc']
type RpcId = string | number | null
type UpgradeHandler = (request: IncomingMessage, socket: Duplex, head: Buffer) => boolean
type RpcTrafficDirection = 'in' | 'out'
type RpcMethodTraffic = { framesIn: number; applicationBytesIn: number; framesOut: number; applicationBytesOut: number }

export type RpcTrafficDiagnosticsOptions = {
  enabled?: boolean
  intervalMs?: number
  log?: (line: string) => void
}

const MAX_BATCH_SIZE = 64
const MAX_PENDING_PER_CLIENT = 128
const MAX_RPC_TRAFFIC_METHOD_BUCKETS = 32
const MAX_RPC_TRAFFIC_METHOD_LENGTH = 64
const SAFE_TRAFFIC_METHODS = new Set([
  'thread/start', 'thread/resume', 'thread/fork', 'thread/read', 'thread/list', 'thread/loaded/list',
  'thread/name/set', 'thread/archive', 'thread/unarchive', 'thread/delete', 'thread/turns/list',
  'thread/items/list', 'thread/items/read', 'thread/images/read', 'thread/search', 'thread/searchOccurrences',
  'thread/goal/get', 'thread/goal/set', 'thread/goal/clear', 'thread/queue/add', 'thread/queue/list',
  'thread/queue/update', 'thread/queue/delete', 'thread/queue/reorder', 'thread/queue/start',
  'thread/attachment/add', 'thread/attachment/list', 'thread/attachment/remove', 'thread/section/move',
  'thread/settings/update', 'thread/revert', 'thread/compact/start', 'turn/start', 'turn/settings/update', 'turn/steer', 'turn/interrupt',
  'thread/turn-page', 'thread/undo-turn-files', 'thread/reapply-turn-files',
  'project/list', 'project/read', 'project/create', 'project/import', 'project/update', 'project/move', 'project/delete',
  'threadSection/list', 'threadSection/create', 'threadSection/update', 'threadSection/delete',
  'model/list', 'modelProvider/list', 'modelProvider/default/set', 'config/read', 'config/value/write',
  'config/batchWrite', 'configRequirements/read', 'account/read', 'account/login/start', 'account/logout',
  'account/rateLimits/read', 'account/usage/read', 'account/securitySetup/read', 'skills/list', 'hooks/list',
  'permissionProfile/list', 'collaborationMode/list', 'experimentalFeature/list', 'fs/readFile',
  'fs/writeFile', 'fs/readDirectory', 'fs/createDirectory', 'fs/remove', 'fs/copy', 'fs/watch', 'fs/unwatch',
  'command/exec', 'command/exec/write', 'command/exec/terminate', 'process/spawn', 'process/writeStdin',
  'process/kill', 'process/resizePty', 'mcpServerStatus/list', 'mcpServer/tool/call', 'plugin/list',
  'plugin/install', 'plugin/uninstall', 'review/start', 'thread/timeline/list', 'thread/realtime/list',
  'thread/realtime/start', 'thread/realtime/stop', 'account/voiceSettings/read', 'account/voiceSettings/write',
  'codes/appServer/restart', 'codes/serverRequests/pending', 'codes/serverRequests/respond',
  'codes/diff/read', 'codes/meta/methods', 'codes/meta/notifications', 'codes/queue/add', 'codes/queue/remove',
  'codes/queue/reorder', 'codes/queue/steer', 'codes/thread/turnChanges', 'generate-thread-title',
  'setDefaultModel', 'config/mcpServer/reload', 'mcpServer/oauth/login', 'app/list',
  'experimentalFeature/enablement/set', 'plugin/installed', 'plugin/read', 'skills/config/write',
  'thread/readState/update',
])

function safeTrafficMethod(value: unknown): string {
  return typeof value === 'string' && value.length <= MAX_RPC_TRAFFIC_METHOD_LENGTH && SAFE_TRAFFIC_METHODS.has(value)
    ? value
    : 'other'
}

function rpcIdKey(value: unknown): string | null {
  if (value === null) return 'null'
  if (typeof value === 'string') {
    if (value.length > 256) return null
    return `s:${createHash('sha256').update(value).digest('hex').slice(0, 24)}`
  }
  if (typeof value === 'number' && Number.isFinite(value)) return `n:${String(value)}`
  return null
}

function getRawDataBuffer(data: Buffer | ArrayBuffer | Buffer[]): Buffer {
  if (Buffer.isBuffer(data)) return data
  if (Array.isArray(data)) return Buffer.concat(data)
  return Buffer.from(data)
}

function createRpcTrafficWindow(options: RpcTrafficDiagnosticsOptions) {
  const log = options.log ?? ((line: string) => console.info(line))
  let windowStartedAt = Date.now()
  let framesIn = 0
  let applicationBytesIn = 0
  let framesOut = 0
  let applicationBytesOut = 0
  let methods = new Map<string, RpcMethodTraffic>()
  let closed = false

  const getMethodTraffic = (method: unknown): RpcMethodTraffic => {
    let key = safeTrafficMethod(method)
    if (key !== 'other' && !methods.has(key) && methods.size >= MAX_RPC_TRAFFIC_METHOD_BUCKETS - 1) key = 'other'
    const existing = methods.get(key)
    if (existing) return existing
    const next = { framesIn: 0, applicationBytesIn: 0, framesOut: 0, applicationBytesOut: 0 }
    methods.set(key, next)
    return next
  }

  function recordFrame(direction: RpcTrafficDirection, bytes: number, methodSizes: Array<{ method: unknown; bytes: number; frames?: number }>): void {
    if (direction === 'in') {
      framesIn++
      applicationBytesIn += bytes
    } else {
      framesOut++
      applicationBytesOut += bytes
    }
    for (const { method, bytes: methodBytes, frames } of methodSizes) {
      const item = getMethodTraffic(method)
      if (direction === 'in') {
        item.framesIn += frames ?? 1
        item.applicationBytesIn += methodBytes
      } else {
        item.framesOut += frames ?? 1
        item.applicationBytesOut += methodBytes
      }
    }
  }

  function flush(): void {
    if (closed || (framesIn === 0 && framesOut === 0)) return
    const topMethods = [...methods.entries()]
      .map(([method, traffic]) => ({ method, ...traffic, total: traffic.applicationBytesIn + traffic.applicationBytesOut }))
      .sort((first, second) => second.total - first.total)
      .slice(0, 8)
      .map(({ method, framesIn: methodFramesIn, applicationBytesIn: bytesIn, framesOut: methodFramesOut, applicationBytesOut: bytesOut }) =>
        `${method}:in=${methodFramesIn}/${bytesIn},out=${methodFramesOut}/${bytesOut}`)
      .join(';')
    const windowMs = Date.now() - windowStartedAt
    log(`[codex-api-perf] rpc-ws applicationBytesIn=${applicationBytesIn} framesIn=${framesIn} applicationBytesOut=${applicationBytesOut} framesOut=${framesOut} windowMs=${windowMs} methods=${topMethods || 'other'}`)
    framesIn = 0
    applicationBytesIn = 0
    framesOut = 0
    applicationBytesOut = 0
    methods = new Map()
    windowStartedAt = Date.now()
  }

  const timer = setInterval(flush, Math.max(1_000, options.intervalMs ?? 60_000))
  timer.unref()
  return {
    recordFrame,
    close() {
      if (closed) return
      flush()
      closed = true
      clearInterval(timer)
    },
  }
}

function readRpcItems(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value]
}

function getMethodByteShares(bytes: number, items: unknown[], methods: unknown[]): Array<{ method: unknown; bytes: number; frames: number }> {
  if (items.length === 0) return [{ method: 'other', bytes, frames: 0 }]
  const shares = items.map((item, index) => ({
    method: methods[index] ?? 'other',
    bytes: Buffer.byteLength(JSON.stringify(item) ?? ''),
    frames: 1,
  }))
  const remainder = bytes - shares.reduce((total, share) => total + share.bytes, 0)
  if (remainder > 0) shares.push({ method: 'other', bytes: remainder, frames: 0 })
  return shares
}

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

export function createRpcWebSocket(
  dispatch: Dispatch,
  isAuthorized?: (request: IncomingMessage) => boolean,
  trafficOptions: RpcTrafficDiagnosticsOptions = {},
) {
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
    const traffic = trafficOptions.enabled ? createRpcTrafficWindow(trafficOptions) : null
    const methodByPendingId = traffic ? new Map<string, string>() : null

    function sendReply(reply: unknown): void {
      if (reply === undefined || client.readyState !== WebSocket.OPEN) return
      const text = JSON.stringify(reply)
      if (traffic) {
        const bytes = Buffer.byteLength(text)
        const items = readRpcItems(reply)
        const methods = items.map((item) => {
          const record = item && typeof item === 'object' ? item as Record<string, unknown> : null
          const key = rpcIdKey(record?.id)
          const method = key ? methodByPendingId?.get(key) ?? 'other' : 'other'
          if (key) methodByPendingId?.delete(key)
          return method
        })
        traffic.recordFrame('out', bytes, getMethodByteShares(bytes, items, methods))
      }
      client.send(text)
    }

    const heartbeat = setInterval(() => {
      if (!alive) return client.terminate()
      alive = false
      client.ping()
    }, 30_000)
    heartbeat.unref()
    client.on('pong', () => { alive = true })
    client.once('close', () => {
      clearInterval(heartbeat)
      traffic?.close()
      methodByPendingId?.clear()
    })
    client.on('error', () => client.terminate())
    client.on('message', (data, binary) => {
      if (client.readyState !== WebSocket.OPEN) return
      let messageBytes = 0
      let messageText = ''
      if (traffic) {
        const messageBuffer = getRawDataBuffer(data)
        messageBytes = messageBuffer.byteLength
        if (binary) traffic.recordFrame('in', messageBytes, [{ method: 'other', bytes: messageBytes }])
        else messageText = messageBuffer.toString()
      } else if (!binary) {
        // Keep the default-off path allocation profile unchanged.
        messageText = data.toString()
      }
      if (binary) return client.close(1003, 'JSON text required')
      if (isAuthorized && !isAuthorized(request)) return client.close(1008, 'Unauthorized')
      let value: unknown
      try {
        value = JSON.parse(messageText)
      } catch {
        if (traffic) {
          traffic.recordFrame('in', messageBytes, [{ method: 'other', bytes: messageBytes }])
        }
        return sendReply(rpcError(null, -32700, 'Parse error'))
      }
      const count = Array.isArray(value) ? value.length : 1
      if (!count || count > MAX_BATCH_SIZE) {
        if (traffic) traffic.recordFrame('in', messageBytes, [{ method: 'other', bytes: messageBytes }])
        return sendReply(rpcError(null, -32600, 'Invalid Request'))
      }
      if (inFlight + count > MAX_PENDING_PER_CLIENT) {
        if (traffic) traffic.recordFrame('in', messageBytes, [{ method: 'other', bytes: messageBytes }])
        return client.close(1013, 'Too many requests')
      }
      if (traffic) {
        const requests = readRpcItems(value)
        const methods = requests.map((item) => {
          const record = item && typeof item === 'object' ? item as Record<string, unknown> : null
          const method = typeof record?.method === 'string' ? safeTrafficMethod(record.method) : 'other'
          const key = rpcIdKey(record?.id)
          if (key) methodByPendingId?.set(key, method)
          return method
        })
        traffic.recordFrame('in', messageBytes, getMethodByteShares(messageBytes, requests, methods))
      }
      inFlight += count
      const task = handleFrame(value, dispatch, accepting)
        .then((reply) => {
          sendReply(reply)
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
