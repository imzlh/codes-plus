import type { RpcMethodCatalog } from '../types/codex'
import { CodexApiError } from './codexErrors'
import { createSseNotificationDecoder } from './sseNotificationProjection'

export type RpcNotification = {
  method: string
  params: unknown
  atIso: string
}

type ServerRequestReplyBody = {
  id: number
  runtimeId?: string
  result?: unknown
  error?: {
    code?: number
    message: string
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

class RpcError extends CodexApiError {
  constructor(method: string, message: string, readonly rpcCode: number, readonly data: unknown) {
    const status = asRecord(data)?.status
    super(message, { code: 'rpc_error', method, status: typeof status === 'number' ? status : undefined })
  }
}

type PendingRpc = {
  method: string
  frame: string
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  cleanup: () => void
}

let nextId = 1
let activeConnection: RpcConnection | null = null

class RpcConnection {
  private readonly socket: WebSocket
  private readonly pending = new Map<number, PendingRpc>()
  private readonly handshakeTimer: ReturnType<typeof setTimeout>

  constructor() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    this.socket = new WebSocket(`${protocol}//${window.location.host}/codex-api/rpc`)
    this.handshakeTimer = setTimeout(() => this.disconnect('RPC connection timed out'), 15_000)
    this.socket.onopen = () => {
      clearTimeout(this.handshakeTimer)
      for (const request of this.pending.values()) this.send(request)
    }
    this.socket.onmessage = (event) => this.receive(parseEvent(event))
    this.socket.onerror = () => this.disconnect('RPC connection failed')
    this.socket.onclose = () => this.disconnect('RPC connection closed')
  }

  get closing(): boolean {
    return this.socket.readyState >= WebSocket.CLOSING
  }

  private take(id: number): PendingRpc | undefined {
    const request = this.pending.get(id)
    this.pending.delete(id)
    request?.cleanup()
    return request
  }

  disconnect(message: string, code: 'network_error' | 'invalid_response' = 'network_error'): void {
    if (activeConnection !== this) return
    activeConnection = null
    clearTimeout(this.handshakeTimer)
    for (const [id, request] of this.pending) {
      this.take(id)
      request.reject(new CodexApiError(message, { code, method: request.method }))
    }
    if (!this.closing) this.socket.close()
  }

  private receive(payload: unknown): void {
    const reply = asRecord(payload)
    if (typeof reply?.id !== 'number') {
      if (typeof reply?.method === 'string' && !('id' in reply)) return
      this.disconnect('Malformed RPC response', 'invalid_response')
      return
    }
    const request = this.take(reply.id)
    if (!request) return
    const { method } = request
    if (reply.jsonrpc === '2.0' && ('result' in reply) !== ('error' in reply)) {
      if ('result' in reply) {
        request.resolve(reply.result)
        return
      }
      const error = asRecord(reply.error)
      if (typeof error?.code === 'number' && Number.isInteger(error.code) && typeof error.message === 'string') {
        request.reject(new RpcError(method, error.message, error.code, error.data))
        return
      }
    }
    request.reject(new CodexApiError(`RPC ${method} returned malformed envelope`, { code: 'invalid_response', method }))
  }

  private send(request: PendingRpc): void {
    if (!request.frame) return
    try {
      this.socket.send(request.frame)
      request.frame = ''
    } catch {
      this.disconnect('RPC send failed')
    }
  }

  call<T>(method: string, params?: unknown, signal?: AbortSignal): Promise<T> {
    const id = nextId++
    const frame = JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? undefined })
    return new Promise<T>((resolve, reject) => {
      const abort = () => this.take(id)?.reject(signal?.reason)
      const timer = setTimeout(() => {
        this.take(id)?.reject(new CodexApiError(`RPC ${method} timed out`, { code: 'network_error', method }))
      }, 300_000)
      const request: PendingRpc = {
        method,
        frame,
        resolve: (value) => resolve(value as T),
        reject,
        cleanup: () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
        },
      }
      this.pending.set(id, request)
      signal?.addEventListener('abort', abort, { once: true })
      if (this.socket.readyState === WebSocket.OPEN) this.send(request)
    })
  }
}

export async function rpcCall<T>(method: string, params?: unknown, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted()
  if (activeConnection?.closing) activeConnection.disconnect('RPC connection closed')
  try {
    activeConnection ??= new RpcConnection()
    return activeConnection.call<T>(method, params, signal)
  } catch (error) {
    throw new CodexApiError(error instanceof Error ? error.message : 'RPC connection failed', { code: 'network_error', method })
  }
}

export async function fetchRpcMethodCatalog(): Promise<string[]> {
  const catalog = await rpcCall<RpcMethodCatalog>('codes/meta/methods')
  return Array.isArray(catalog?.data) ? catalog.data : []
}

export async function fetchRpcNotificationCatalog(): Promise<string[]> {
  const catalog = await rpcCall<RpcMethodCatalog>('codes/meta/notifications')
  return Array.isArray(catalog?.data) ? catalog.data : []
}

function toNotification(value: unknown): RpcNotification | null {
  const record = asRecord(value)
  if (!record) return null
  if (typeof record.method !== 'string' || record.method.length === 0) return null

  const atIso = typeof record.atIso === 'string' && record.atIso.length > 0
    ? record.atIso
    : new Date().toISOString()

  return {
    method: record.method,
    params: record.params ?? null,
    atIso,
  }
}

type NotificationListener = (value: RpcNotification) => void

// EventSource has a low per-origin connection limit over HTTP/1.1. The shell,
// review pane and settings panels all consume the same stream of events.
const listeners = new Set<NotificationListener>()
let stopStream: (() => void) | null = null
let currentReady: RpcNotification | null = null

function broadcast(notification: RpcNotification): void {
  for (const listener of [...listeners]) {
    try {
      listener(notification)
    } catch (error) {
      // A failed panel must not prevent other subscribers receiving deltas.
      console.error('Notification handler failed', error)
    }
  }
}

function parseEvent(event: MessageEvent<string>): unknown {
  try {
    return JSON.parse(event.data)
  } catch {
    return null
  }
}

function openNotificationStream(): () => void {
  let source: EventSource | null = null
  let timer: number | undefined
  let retryDelay = 1000
  // The bridge sends a heartbeat every 20s, even for an idle conversation.
  const staleAfterMs = 65_000

  function disconnect(): void {
    window.clearTimeout(timer)
    currentReady = null
    const previous = source
    source = null
    previous?.close()
  }

  function retry(): void {
    // Own retries rather than racing the browser's automatic reconnection.
    disconnect()
    timer = window.setTimeout(connect, retryDelay)
    retryDelay = Math.min(retryDelay * 2, 10_000)
  }

  function connect(): void {
    window.clearTimeout(timer)
    let stream: EventSource
    try {
      stream = new EventSource('/codex-api/events?projection=1&deferDiff=1&reuseText=1')
    } catch {
      retry()
      return
    }
    source = stream
    const decode = createSseNotificationDecoder()
    let lastActivity = Date.now()
    function checkActivity(): void {
      if (source !== stream) return
      const remaining = staleAfterMs - (Date.now() - lastActivity)
      if (!currentReady || remaining <= 0) retry()
      else timer = window.setTimeout(checkActivity, remaining)
    }
    // Catch a proxy that accepts the request but never flushes the handshake.
    timer = window.setTimeout(checkActivity, 15_000)

    stream.addEventListener('ready', (event: MessageEvent<string>) => {
      if (source !== stream || currentReady) return
      const params = asRecord(parseEvent(event))
      if (params?.ok !== true || typeof params.runtimeId !== 'string' || !params.runtimeId) {
        retry()
        return
      }
      lastActivity = Date.now()
      retryDelay = 1000
      currentReady = { method: 'ready', params, atIso: new Date().toISOString() }
      broadcast(currentReady)
    })
    stream.addEventListener('heartbeat', () => { lastActivity = Date.now() })
    stream.onmessage = (event) => {
      if (source !== stream || !currentReady) return
      lastActivity = Date.now()
      const incoming = toNotification(parseEvent(event))
      if (!incoming) return
      const notification = decode(incoming)
      if (!notification) {
        retry()
        return
      }
      if (notification.method === 'codes/appServer/restarted') {
        const runtimeId = asRecord(notification.params)?.runtimeId
        if (typeof runtimeId === 'string') currentReady = { ...currentReady, params: { ok: true, runtimeId } }
      }
      broadcast(notification)
    }
    stream.onerror = () => {
      if (source === stream) retry()
    }
  }

  function onOnline(): void {
    if (!source) connect()
  }
  window.addEventListener('online', onOnline)
  connect()
  return () => {
    window.removeEventListener('online', onOnline)
    disconnect()
  }
}

export function subscribeRpcNotifications(onNotification: NotificationListener): () => void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') return () => {}

  // Treat two subscriptions to the same callback as independent lifetimes.
  const listener: NotificationListener = (notification) => onNotification(notification)
  listeners.add(listener)
  stopStream ??= openNotificationStream()
  if (currentReady) listener(currentReady)
  return () => {
    if (listeners.delete(listener) && !listeners.size) {
      stopStream?.()
      stopStream = null
    }
  }
}

export async function respondServerRequest(body: ServerRequestReplyBody): Promise<void> {
  await rpcCall('codes/serverRequests/respond', body)
}

export async function fetchPendingServerRequests(): Promise<unknown[]> {
  const payload = await rpcCall<{ data: unknown[] }>('codes/serverRequests/pending')
  return Array.isArray(payload?.data) ? payload.data : []
}
