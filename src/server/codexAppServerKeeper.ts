import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { lstatSync, mkdirSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { connect, createServer, type Socket } from 'node:net'
import { homedir } from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getSpawnInvocation } from '../utils/commandInvocation.js'

const PROTOCOL_VERSION = 1
const MAX_BUFFERED_LINES = 4096
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024
const MAX_ACTIVE_TOOLS = 32
const MAX_READY_ACTIVE_TURNS = 64
const MAX_TOOL_BYTES = 1024
const MAX_READY_BYTES = 64 * 1024
const IDLE_REAP_MS = 30_000
export const CODEX_RESTART_BUSY_MESSAGE = 'Codex CLI is busy. Finish the running turns and pending requests before restarting.'

type Row = Record<string, unknown>
type TitleThread = { owner: number; turnId: string; released: boolean }
type KeeperConfig = {
  socketPath: string
  codexCommand: string
  appServerArgs: string[]
  clientInfo: { name: string; version: string }
  keeperKey: string
}

type KeeperLaunchConfig = Omit<KeeperConfig, 'socketPath'> & { socketPath?: string }

export function getCodeSAppServerKeeperKey(config: Pick<KeeperConfig, 'codexCommand' | 'appServerArgs' | 'clientInfo'>): string {
  return createHash('sha256')
    .update(JSON.stringify([config.codexCommand, config.appServerArgs, config.clientInfo]))
    .digest('hex')
    .slice(0, 32)
}

export function supportsAppServerKeeper(): boolean {
  return Boolean(process.versions.bun) && process.platform !== 'win32'
    && process.env.CODES_DISABLE_APP_SERVER_KEEPER !== '1'
}

export function getCodeSAppServerSocketPath(codexHome = process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'), cwd = process.cwd()): string {
  const key = createHash('sha256').update(cwd).digest('hex').slice(0, 20)
  return join(codexHome, `codes-app-server-${key}.sock`)
}

function asRow(value: unknown): Row | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : null
}

function parse(line: string): Row | null {
  try { return asRow(JSON.parse(line)) } catch { return null }
}

function encode(value: Row): string {
  return `${JSON.stringify(value)}\n`
}

function parseLines(buffer: string, onLine: (line: string) => void): string {
  let start = 0
  for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n', start)) {
    const line = buffer.slice(start, end).trim()
    start = end + 1
    if (line) onLine(line)
  }
  return buffer.slice(start)
}

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code
}

function socketAbsent(error: unknown): boolean {
  return errno(error) === 'ENOENT' || errno(error) === 'ECONNREFUSED'
}

function connectSocket(path: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    const timer = setTimeout(() => fail(new Error('CodeS app-server keeper connection timed out')), 500)
    function fail(error: Error): void {
      clearTimeout(timer)
      socket.destroy()
      reject(error)
    }
    socket.once('error', fail)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolve(socket)
    })
  })
}

class KeeperBusyError extends Error {
  constructor() { super('CodeS app-server keeper already has a connected Web process') }
}

function attach(socket: Socket): Promise<{ ready: Row; remainder: string }> {
  socket.setEncoding('utf8')
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => fail(new Error('CodeS app-server keeper did not send a ready frame')), 4000)
    function cleanup(): void {
      clearTimeout(timer)
      socket.off('data', onData)
      socket.off('close', onClose)
    }
    function fail(error: Error): void {
      cleanup()
      socket.destroy()
      reject(error)
    }
    function onClose(): void { fail(new Error('CodeS app-server keeper disconnected before attach')) }
    function onData(chunk: string): void {
      buffer += chunk
      const end = buffer.indexOf('\n')
      if (end < 0) {
        if (buffer.length > MAX_READY_BYTES) fail(new Error('Invalid CodeS app-server keeper handshake'))
        return
      }
      const frame = parse(buffer.slice(0, end))
      if (frame?.codesKeeper === 'busy') { fail(new KeeperBusyError()); return }
      if (frame?.codesKeeper !== 'ready' || frame.protocol !== PROTOCOL_VERSION) {
        fail(new Error('Incompatible CodeS app-server keeper handshake'))
        return
      }
      // Complete or partial frames may already follow READY in this chunk.
      socket.pause()
      cleanup()
      resolve({ ready: frame, remainder: buffer.slice(end + 1) })
    }
    socket.on('data', onData)
    socket.once('close', onClose)
    socket.write(encode({ codesKeeper: 'attach', protocol: PROTOCOL_VERSION }))
  })
}

function launchKeeper(config: KeeperConfig): void {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--keeper', JSON.stringify(config)], { detached: true, stdio: 'ignore' })
  child.once('error', () => {})
  child.unref()
}

async function connectKeeper(config: KeeperConfig): Promise<{ socket: Socket; ready: Row; remainder: string }> {
  const startupDeadline = Date.now() + 6000
  let busySince = 0
  let nextLaunch = 0
  for (;;) {
    try {
      const socket = await connectSocket(config.socketPath)
      return { socket, ...await attach(socket) }
    } catch (error) {
      if (error instanceof KeeperBusyError) {
        if (busySince === 0) busySince = Date.now()
        if (Date.now() - busySince > 300) throw error
      } else if (socketAbsent(error) && Date.now() < startupDeadline) {
        if (Date.now() >= nextLaunch) {
          mkdirSync(dirname(config.socketPath), { recursive: true, mode: 0o700 })
          launchKeeper(config)
          nextLaunch = Date.now() + 500
        }
      } else {
        throw error
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

async function runProxy(config: KeeperLaunchConfig): Promise<void> {
  const { socket, ready, remainder } = await connectKeeper({ ...config, socketPath: config.socketPath || getCodeSAppServerSocketPath() })
  process.stdout.write(encode(ready))
  const forward = (line: string): void => { process.stdout.write(`${line}\n`) }
  let socketBuffer = parseLines(remainder, forward)
  let inputBuffer = ''
  await new Promise<void>((resolve) => {
    socket.on('data', (chunk: string) => { socketBuffer = parseLines(socketBuffer + chunk, forward) })
    socket.once('close', () => {
      process.stdin.destroy()
      process.stdout.write('', () => resolve())
    })
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk: string) => {
      inputBuffer = parseLines(inputBuffer + chunk, (line) => { if (!socket.destroyed) socket.write(`${line}\n`) })
    })
    process.stdin.once('end', () => socket.end())
    process.stdin.once('error', () => socket.destroy())
    process.stdout.once('error', () => socket.destroy())
    socket.resume()
  })
}

type StartupLock = { exec(sql: string): unknown; close(): void }

function claimStartupLock(socketPath: string): StartupLock | null {
  // Keep the Bun dependency in the worker; Node can still import the bridge.
  const { Database } = createRequire(import.meta.url)('bun:sqlite') as {
    Database: new (path: string) => StartupLock
  }
  const oldUmask = process.umask(0o077)
  let lock: StartupLock
  try { lock = new Database(`${socketPath}.startup.sqlite`) } finally { process.umask(oldUmask) }
  try {
    // The kernel releases the lock even if the keeper is killed.
    lock.exec('BEGIN IMMEDIATE')
    return lock
  } catch (error) {
    lock.close()
    if (errno(error) === 'SQLITE_BUSY') return null
    throw error
  }
}

async function clearStaleSocket(socketPath: string): Promise<boolean> {
  let stat
  try { stat = lstatSync(socketPath) } catch (error) {
    if (errno(error) === 'ENOENT') return true
    throw error
  }
  if (!stat.isSocket() || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error('The CodeS app-server keeper path is not an owned socket')
  }
  try {
    const live = await connectSocket(socketPath)
    live.destroy()
    return false
  } catch (error) {
    if (!socketAbsent(error)) throw error
  }
  try { unlinkSync(socketPath) } catch (error) { if (errno(error) !== 'ENOENT') throw error }
  return true
}

function turnKey(params: Row | null): string {
  const threadId = params?.threadId ?? params?.thread_id
  const turnId = asRow(params?.turn)?.id ?? params?.turnId ?? params?.turn_id
  return validKeeperId(threadId) && validKeeperId(turnId) ? threadId + '\u0000' + turnId : ''
}

function validKeeperId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !value.includes('\u0000')
}

function isImageGeneration(item: Row): boolean {
  return item.type === 'imageGeneration' || item.type === 'image_generation'
    || (item.type === 'imageView' && item.generatedImage === true)
}

export function activeToolDescription(value: unknown, startedAtMs?: unknown): Row | undefined {
  const item = asRow(value)
  if (!item) return
  const { id, type } = item
  if (typeof id !== 'string' || id.length > 256 || !id.trim()) return
  const description: Row = { id, type }
  const started = item.startedAtMs ?? startedAtMs
  if (typeof started === 'number' && Number.isFinite(started)) description.startedAtMs = started
  // Never carry output, stdin, tool arguments, prompts or patches in READY.
  if (isImageGeneration(item)) {
    if (item.completedAtMs != null || item.failure != null) return
    const status = typeof item.status === 'string' ? item.status.trim().toLowerCase() : ''
    if (status && !['inprogress', 'in_progress', 'generating', 'pending', 'queued', 'running'].includes(status)) return
    description.type = 'imageGeneration'
    description.status = 'inProgress'
  } else if (type === 'contextCompaction') {
    if (item.completedAtMs != null || (item.status != null && item.status !== 'inProgress')) return
    description.completedAtMs = null
  } else if (type === 'commandExecution') {
    if (typeof item.command === 'string' && item.command.length <= 512 && !/[\r\n]/u.test(item.command)) description.command = item.command
  } else if (type === 'mcpToolCall' || type === 'dynamicToolCall' || type === 'collabAgentToolCall') {
    for (const key of ['server', 'namespace', 'tool']) {
      if (typeof item[key] === 'string' && item[key].length <= 128) description[key] = item[key]
    }
    if (type === 'collabAgentToolCall' && Array.isArray(item.receiverThreadIds)) {
      description.receiverThreadIds = item.receiverThreadIds.slice(0, 8).filter(id => typeof id === 'string' && id.length <= 128)
    }
  } else if (type === 'fileChange') {
    const path = Array.isArray(item.changes) && asRow(item.changes[0])?.path
    if (typeof path !== 'string' || path.length > 512) return
    description.changes = [{ path }]
  } else return
  if (description.type !== 'contextCompaction' && description.type !== 'imageGeneration') {
    if (item.status !== 'inProgress') return
    description.status = 'inProgress'
  }
  return Buffer.byteLength(JSON.stringify(description)) <= MAX_TOOL_BYTES ? description : undefined
}

export function endsContextCompaction(method: string, params: Row | null): boolean {
  if (method === 'error') return params?.willRetry === false
  if (method === 'thread/status/changed') {
    const status = asRow(params?.status)?.type
    return status === 'idle' || status === 'systemError'
  }
  return method === 'thread/compacted' || method === 'thread/closed' || method === 'thread/deleted'
}

async function runKeeper(config: KeeperConfig): Promise<void> {
  const lock = claimStartupLock(config.socketPath)
  if (!lock) return
  try {
    if (await clearStaleSocket(config.socketPath)) await serveKeeper(config)
  } finally {
    lock.close()
  }
}

async function serveKeeper(config: KeeperConfig): Promise<void> {
  const runtimeId = randomUUID()
  let client: Socket | null = null
  let attachment = 0
  let nextUpstreamId = 1
  let initializeResult: unknown
  let initialized = false
  let initializeId: number | undefined
  let codex: ChildProcessWithoutNullStreams
  let codexStopped = false
  let shuttingDown = false
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const peers = new Set<Socket>()
  const pendingRpcs = new Map<number, { id: number; owner: number; method: string; titleStart: boolean }>()
  const titles = new Map<string, TitleThread>()
  const pendingRequests = new Map<number, string>()
  const pendingReplies = new Set<number>()
  const initializeWaiters = new Map<number, number>()
  const activeTurns = new Set<string>()
  const activeTools = new Map<string, Map<string, Row>>()
  const buffered: { wire: string; bytes: number }[] = []
  let bufferedBytes = 0

  function hasWork(): boolean {
    for (const title of titles.values()) if (!title.released || title.turnId) return true
    return activeTurns.size > 0 || pendingRpcs.size > 0 || pendingRequests.size > 0 || pendingReplies.size > 0
  }
  function releaseTitle(threadId: string, title: TitleThread): void {
    if (title.turnId) {
      sendUpstream(encode({ jsonrpc: '2.0', id: nextUpstreamId++, method: 'turn/interrupt', params: { threadId, turnId: title.turnId } }))
    }
    if (!title.released) {
      title.released = true
      sendUpstream(encode({ jsonrpc: '2.0', id: nextUpstreamId++, method: 'thread/unsubscribe', params: { threadId } }))
    }
  }
  function clearActiveTools(threadId: string, turnId?: string): void {
    if (turnId) {
      activeTools.delete(threadId + '\u0000' + turnId)
      return
    }
    for (const key of activeTools.keys()) if (key.startsWith(threadId + '\u0000')) activeTools.delete(key)
  }
  function clearActiveTurns(threadId: string): void {
    for (const key of activeTurns) if (key.startsWith(threadId + '\u0000')) activeTurns.delete(key)
  }
  function activeToolCount(): number {
    let count = 0
    for (const items of activeTools.values()) count += items.size
    return count
  }
  function removeOldestActiveTool(): boolean {
    for (const [key, items] of activeTools) {
      const oldest = items.keys().next().value
      if (oldest === undefined) {
        activeTools.delete(key)
        continue
      }
      items.delete(oldest)
      if (items.size === 0) activeTools.delete(key)
      return true
    }
    return false
  }
  function observeActiveTool(method: string, params: Row | null): void {
    const threadId = typeof params?.threadId === 'string' ? params.threadId : typeof params?.thread_id === 'string' ? params.thread_id : ''
    if (!validKeeperId(threadId)) return
    if (method === 'thread/reverted' || method === 'thread/closed' || method === 'thread/deleted') {
      clearActiveTools(threadId)
      clearActiveTurns(threadId)
      return
    }
    const turnId = asRow(params?.turn)?.id ?? params?.turnId ?? params?.turn_id
    if (endsContextCompaction(method, params)) {
      for (const [key, items] of activeTools) {
        if (!key.startsWith(threadId + '\u0000') || (turnId && key !== threadId + '\u0000' + turnId)) continue
        for (const [id, item] of items) {
          if (item.type === 'contextCompaction' || (item.type === 'imageGeneration' && method !== 'thread/compacted')) items.delete(id)
        }
        if (!items.size) activeTools.delete(key)
      }
      return
    }
    if (!validKeeperId(turnId)) {
      if (method === 'turn/completed') clearActiveTools(threadId)
      return
    }
    const key = threadId + '\u0000' + turnId
    if (method === 'item/started') {
      if (!activeTurns.has(key)) return
      const description = activeToolDescription(params?.item, params?.startedAtMs)
      if (!description) return
      const items = activeTools.get(key) ?? new Map<string, Row>()
      const itemId = String(description.id)
      if (!items.has(itemId)) {
        while (activeToolCount() >= MAX_ACTIVE_TOOLS && removeOldestActiveTool()) {}
      }
      items.set(itemId, description)
      activeTools.set(key, items)
      return
    }
    if (method === 'item/completed') {
      const itemId = asRow(params?.item)?.id
      if (typeof itemId === 'string') activeTools.get(key)?.delete(itemId)
      if (activeTools.get(key)?.size === 0) activeTools.delete(key)
      return
    }
    if (method === 'turn/completed') clearActiveTools(threadId, turnId)
  }
  function readyActiveTools(): Row[] {
    const readyTurns = Array.from(activeTurns).slice(-MAX_READY_ACTIVE_TURNS)
    const readyTurnKeys = new Set(readyTurns)
    const bufferedStarts = new Set<string>()
    for (const entry of buffered) {
      const frame = parse(entry.wire)
      if (frame?.method !== 'item/started') continue
      const params = asRow(frame.params)
      const key = turnKey(params)
      const id = asRow(params?.item)?.id
      if (key && typeof id === 'string') bufferedStarts.add(key + '\u0000' + id)
    }
    const result: Row[] = []
    for (const [key, items] of activeTools) {
      if (!readyTurnKeys.has(key)) continue
      const [threadId, turnId] = key.split('\u0000')
      for (const [id, item] of items) {
        if (bufferedStarts.has(key + '\u0000' + id)) continue
        result.push({ threadId, turnId, item })
        if (result.length >= MAX_ACTIVE_TOOLS) return result
      }
    }
    return result
  }
  function clearIdleReap(): void {
    clearTimeout(idleTimer)
    idleTimer = undefined
  }
  function scheduleIdleReap(): void {
    if (idleTimer || client || hasWork() || shuttingDown) return
    idleTimer = setTimeout(() => {
      idleTimer = undefined
      if (!client && !hasWork()) void shutdown()
    }, IDLE_REAP_MS)
    idleTimer.unref()
  }
  function send(socket: Socket | null, wire: string): void {
    if (socket && !socket.destroyed && !socket.writableEnded) socket.write(wire)
  }
  function notify(wire: string, frame: Row): void {
    if (client && !client.destroyed && !client.writableEnded) {
      send(client, wire)
    } else {
      if (frame.method === 'item/started') {
        const params = asRow(frame.params)
        const item = asRow(params?.item)
        if (item && isImageGeneration(item)) {
          const marker = activeToolDescription(item, params?.startedAtMs)
          if (!marker) return
          wire = encode({ ...frame, params: { ...params, item: marker } })
        }
      }
      const bytes = Buffer.byteLength(wire)
      if (bytes > MAX_BUFFERED_BYTES) return
      buffered.push({ wire, bytes })
      bufferedBytes += bytes
      while (buffered.length > MAX_BUFFERED_LINES || bufferedBytes > MAX_BUFFERED_BYTES) {
        bufferedBytes -= buffered.shift()!.bytes
      }
    }
  }
  function ack(socket: Socket, seq: unknown, error?: string): void {
    if (typeof seq === 'number') send(socket, encode({ codesKeeper: 'ack', seq, ...(error ? { error } : {}) }))
  }
  function sendUpstream(wire: string, done?: (error?: Error | null) => void): void {
    try { codex.stdin.write(wire, done) } catch (error) {
      done?.(error instanceof Error ? error : new Error('Codex app-server stdin is unavailable'))
    }
  }
  function respond(socket: Socket, rawReply: unknown, seq?: unknown): void {
    const reply = asRow(rawReply)
    const id = reply?.id
    if (typeof id !== 'number' || !reply || (!('result' in reply) && !('error' in reply)) || 'method' in reply) {
      ack(socket, seq, 'Invalid Codex approval response')
      return
    }
    const pending = pendingRequests.get(id)
    if (!pending || pendingReplies.has(id)) {
      ack(socket, seq, 'This Codex request is no longer pending')
      return
    }
    pendingReplies.add(id)
    sendUpstream(encode(reply), (error) => {
      pendingReplies.delete(id)
      if (!error && pendingRequests.get(id) === pending) pendingRequests.delete(id)
      ack(socket, seq, error?.message)
      scheduleIdleReap()
    })
  }
  function upstream(line: string): void {
    const row = parse(line)
    if (!row) return
    const wire = `${line}\n`
    const { id, method } = row
    if (typeof method === 'string') {
      if (typeof id === 'number') {
        pendingRequests.set(id, wire)
        send(client, wire)
        return
      }
      const params = asRow(row.params)
      const thread = asRow(params?.thread)
      const threadId = params?.threadId ?? params?.thread_id ?? thread?.id
      if (validKeeperId(threadId)) {
        if (method === 'thread/started' && thread?.ephemeral === true && !titles.has(threadId)) {
          send(client, wire)
          return
        }
        const title = titles.get(threadId)
        if (title) {
          if (method === 'turn/started') {
            const turnId = asRow(params?.turn)?.id
            if (validKeeperId(turnId)) title.turnId = turnId
            if (title.owner !== attachment || !client) releaseTitle(threadId, title)
          }
          if (method === 'turn/completed') title.turnId = ''
          if (method === 'thread/closed' || method === 'thread/deleted') titles.delete(threadId)
          if (title.owner === attachment) send(client, wire)
          scheduleIdleReap()
          return
        }
      }
      const key = turnKey(params)
      if (key && method === 'turn/started') activeTurns.add(key)
      if (key && method === 'turn/completed') activeTurns.delete(key)
      observeActiveTool(method, params)
      if (method === 'serverRequest/resolved' || method === 'server/request/resolved') {
        const resolvedId = params?.requestId ?? params?.id
        if (typeof resolvedId === 'number') pendingRequests.delete(resolvedId)
      }
      notify(wire, row)
      scheduleIdleReap()
      return
    }
    if (typeof id !== 'number') return
    const route = pendingRpcs.get(id)
    if (!route) return
    pendingRpcs.delete(id)
    if (route.titleStart) {
      const result = asRow(row.result)
      const threadId = asRow(result?.thread)?.id ?? result?.threadId
      if (validKeeperId(threadId)) {
        const title = { owner: route.owner, turnId: '', released: false }
        titles.set(threadId, title)
        if (route.owner !== attachment || !client) releaseTitle(threadId, title)
      }
    }
    if (route.method === 'initialize') {
      initializeId = undefined
      if ('result' in row) initializeResult = row.result
      const waiter = initializeWaiters.get(attachment)
      if (waiter !== undefined) send(client, encode({ ...row, id: waiter }))
      initializeWaiters.clear()
    }
    if (route.owner === attachment) send(client, encode({ ...row, id: route.id }))
    scheduleIdleReap()
  }
  function receive(socket: Socket, line: string): void {
    const row = parse(line)
    if (!row || shuttingDown) return
    if (row.codesKeeper === 'attach') {
      if (row.protocol !== PROTOCOL_VERSION) { socket.end(encode({ codesKeeper: 'incompatible' })); return }
      if (client === socket) return
      if (client && !client.destroyed) { socket.end(encode({ codesKeeper: 'busy' })); return }
      client = socket
      attachment++
      clearIdleReap()
      send(socket, encode({
        codesKeeper: 'ready', protocol: PROTOCOL_VERSION, keeperKey: config.keeperKey, runtimeId,
        keeperPid: process.pid, codexPid: codex.pid ?? 0,
        activeTurns: Array.from(activeTurns).slice(-MAX_READY_ACTIVE_TURNS).map((key) => {
          const [threadId, turnId] = key.split('\u0000')
          return { threadId, turnId }
        }),
        activeTools: readyActiveTools(),
      }))
      for (const { wire } of buffered.splice(0)) send(socket, wire)
      bufferedBytes = 0
      for (const wire of pendingRequests.values()) send(socket, wire)
      return
    }
    if (client !== socket) { socket.destroy(); return }
    if (row.codesKeeper === 'restart') {
      if (hasWork()) { ack(socket, row.seq, CODEX_RESTART_BUSY_MESSAGE); return }
      void shutdown({ socket, seq: row.seq })
      return
    }
    if (row.codesKeeper === 'reply') { respond(socket, row.reply, row.seq); return }
    if (typeof row.method !== 'string') { respond(socket, row); return }
    if (row.method === 'initialized') {
      if (initialized) return
      initialized = true
    }
    if (typeof row.id !== 'number') { sendUpstream(`${line}\n`); return }
    if (row.method === 'initialize') {
      if (initializeResult !== undefined) { send(socket, encode({ jsonrpc: '2.0', id: row.id, result: initializeResult })); return }
      if (initializeId !== undefined) { initializeWaiters.set(attachment, row.id); return }
    }
    const id = nextUpstreamId++
    if (row.method === 'initialize') initializeId = id
    const requestId = row.id
    const owner = attachment
    const params = asRow(row.params)
    const titleStart = row.method === 'thread/start' && row.codesKeeper === 'title' && params?.ephemeral === true
    if (titleStart) delete row.codesKeeper
    if (row.method === 'thread/unsubscribe' && validKeeperId(params?.threadId)) {
      const title = titles.get(params.threadId)
      if (title) title.released = true
    }
    pendingRpcs.set(id, { id: requestId, owner, method: row.method, titleStart })
    sendUpstream(encode({ ...row, id }), (error) => {
      if (!error) return
      pendingRpcs.delete(id)
      if (initializeId === id) { initializeId = undefined; initializeWaiters.clear() }
      if (owner === attachment) send(client, encode({ jsonrpc: '2.0', id: requestId, error: { code: -32000, message: error.message } }))
      scheduleIdleReap()
    })
  }

  const server = createServer((socket) => {
    if (shuttingDown) { socket.destroy(); return }
    peers.add(socket)
    socket.setEncoding('utf8')
    let buffer = ''
    const attachTimer = setTimeout(() => { if (client !== socket) socket.destroy() }, 4000)
    attachTimer.unref()
    socket.on('data', (chunk: string) => { buffer = parseLines(buffer + chunk, (line) => receive(socket, line)) })
    socket.once('error', () => socket.destroy())
    socket.once('close', () => {
      clearTimeout(attachTimer)
      peers.delete(socket)
      if (client !== socket) return
      client = null
      for (const [threadId, title] of titles) if (title.owner === attachment) releaseTitle(threadId, title)
      initializeWaiters.delete(attachment)
      scheduleIdleReap()
    })
  })

  let stopped!: () => void
  const done = new Promise<void>((resolve) => { stopped = resolve })
  async function shutdown(restart?: { socket: Socket; seq: unknown }, upstreamError?: string): Promise<void> {
    if (shuttingDown) return
    shuttingDown = true
    clearIdleReap()
    const listenerClosed = new Promise<void>((resolve) => { server.close(() => resolve()) })
    for (const socket of peers) {
      if (socket === restart?.socket) continue
      if (socket === client && upstreamError && !socket.destroyed) socket.end(encode({ codesKeeper: 'exited', error: upstreamError }))
      else socket.destroy()
    }
    if (!codexStopped) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => { codex.kill('SIGKILL') }, 1500)
        codex.once('close', () => { clearTimeout(timer); resolve() })
        codex.stdin.end()
        codex.kill('SIGTERM')
      })
    }
    if (restart && !restart.socket.destroyed) restart.socket.end(encode({ codesKeeper: 'ack', seq: restart.seq }))
    await listenerClosed
    stopped()
  }

  const oldUmask = process.umask(0o077)
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(config.socketPath, resolve)
    })
  } finally { process.umask(oldUmask) }
  const invocation = getSpawnInvocation(config.codexCommand, config.appServerArgs)
  codex = spawn(invocation.command, invocation.args, { stdio: ['pipe', 'pipe', 'pipe'] })
  codex.stderr.resume()
  codex.stdin.on('error', () => {})
  codex.stdout.setEncoding('utf8')
  let buffer = ''
  codex.stdout.on('data', (chunk: string) => { buffer = parseLines(buffer + chunk, upstream) })
  codex.once('error', (error) => { codexStopped = true; void shutdown(undefined, error.message) })
  codex.once('close', () => { codexStopped = true; void shutdown(undefined, 'Codex app-server exited') })
  const onSignal = () => { void shutdown() }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)
  scheduleIdleReap()
  try { await done } finally { process.off('SIGINT', onSignal); process.off('SIGTERM', onSignal) }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const mode = process.argv[2]
  const raw = process.argv[3]
  if (!raw || (mode !== '--proxy' && mode !== '--keeper')) process.exit(2)
  const config = JSON.parse(raw) as KeeperLaunchConfig
  void (mode === '--proxy' ? runProxy(config) : runKeeper(config as KeeperConfig)).catch((error) => {
    const message = error instanceof Error ? error.message : String(error)
    if (mode === '--proxy') process.stdout.write(encode({ codesKeeper: 'exited', error: message }))
    console.error(message)
    process.exitCode = 1
  })
}
