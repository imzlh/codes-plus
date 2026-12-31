import { EventEmitter, once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createSseNotificationDecoder } from '../api/sseNotificationProjection'
import { createCodexBridgeMiddleware } from './codexAppServerBridge'
import { RuntimeTurns } from './runtimeTurns'
import { MAX_SSE_DELTA_BYTES } from './sseNotificationBatch'
import type { NativeGoalRetryCheckpoint } from './goalRetryTurnAttribution'

const keeperMode = vi.hoisted(() => ({ enabled: false }))
const titleGenerationControls = vi.hoisted(() => ({ deferCompletion: false, rejectNameForThreadId: '' }))
vi.mock('node:child_process', () => ({ spawn: () => new FakeCli() }))
const files = vi.hoisted(() => new Map<string, string>())
const fileAccess = vi.hoisted(() => vi.fn((_op: 'stat' | 'open' | 'close', _path: string) => {}))
const watchDirectory = vi.hoisted(() => vi.fn((_directory: string, _options: unknown, _notify: (event: string, name: string) => void) =>
  Object.assign(new EventEmitter(), { close: vi.fn() })))
const mediaDirectory = vi.hoisted(() => vi.fn(async () => {}))
const retryLinks = vi.hoisted(() => ({
  values: new Map<string, Array<{ failedTurnId: string; resumedTurnId: string }>>(),
  record: vi.fn(async (_threadId: string, _failedTurnId: string, _resumedTurnId: string) => true),
  clear: vi.fn(async (_threadId: string) => {}),
}))
const retryTurnProvenance = vi.hoisted(() => vi.fn(async (_path: string, _threadId: string, _turnId: string) => true))
const retryStartProvenance = vi.hoisted(() => vi.fn(async (_path: string, _threadId: string, _turnId: string) => false))
const retryStartCheckpoint = vi.hoisted(() => vi.fn(async (): Promise<NativeGoalRetryCheckpoint | undefined> => undefined))
const retryStartWatch = vi.hoisted(() => vi.fn((_checkpoint: NativeGoalRetryCheckpoint, _notify: (turnId: string) => void) => () => {}))
vi.mock('./goalRetryTurnAttribution', () => ({ isNativeGoalRetryTurn: retryTurnProvenance, hasNativeGoalRetryStarted: retryStartProvenance, captureNativeGoalRetryCheckpoint: retryStartCheckpoint }))
vi.mock('./goalRetryStartWatch', () => ({ watchNativeGoalRetryStart: retryStartWatch }))
vi.mock('./goalRetryLinksStore', () => ({
  GoalRetryLinksStore: class {
    async list(threadId: string) { return retryLinks.values.get(threadId) ?? [] }
    async record(threadId: string, failedTurnId: string, resumedTurnId: string) {
      if (!await retryLinks.record(threadId, failedTurnId, resumedTurnId)) return false
      retryLinks.values.set(threadId, [...(retryLinks.values.get(threadId) ?? []), { failedTurnId, resumedTurnId }])
      return true
    }
    async clear(threadId: string) {
      await retryLinks.clear(threadId)
      retryLinks.values.delete(threadId)
    }
  },
}))

const perf = vi.hoisted(() => ({ enabled: false, log: vi.fn(async (_line: string) => {}) }))
vi.mock(import('./apiPerfDiagnostics.js'), () => ({
  get API_PERF_LOGGING_ENABLED() { return perf.enabled },
  logApiPerf: perf.log,
}))

describe('SSE performance summary', () => {
  afterEach(() => {
    perf.enabled = false
    perf.log.mockClear()
  })

  it('does not schedule or log SSE summaries when diagnostics are disabled', async () => {
    const bridge = createBridge()
    const timers = vi.getTimerCount()
    await request(bridge, 'events')
    expect(vi.getTimerCount()).toBe(timers + 1) // heartbeat only
    vi.advanceTimersByTime(61_000)
    bridge.closeEventStreams()
    expect(perf.log).not.toHaveBeenCalled()
  })

  it('logs minute and final windows of encoded bytes under their original, allowlisted event types', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    perf.enabled = true
    const timers = vi.getTimerCount()
    const { chunks, response } = await request(bridge, 'events?projection=1&deferDiff=1')
    const ids = { threadId: 'private-thread', turnId: 'private-turn' }
    const command = { type: 'commandExecution', id: 'private-command', command: 'private'.repeat(200) }
    const emit = (method: string, item: unknown) => children[0].send({ method, params: { ...ids, item } })
    emit('item/started', { ...command, status: 'inProgress' })
    emit('item/completed', { ...command, status: 'completed', aggregatedOutput: '结果' })
    sendAgentDelta('🧪')
    sendAgentDelta('private')
    vi.advanceTimersByTime(32)
    expect(eventNotifications(chunks).map(event => event.method)).toEqual([
      'codes/snapshot', 'codes/snapshotDelta', 'item/agentMessage/delta',
    ])
    const bytes = (index: number) => Buffer.byteLength(chunks[index])
    const peak = Buffer.byteLength(chunks.join(''))
    vi.advanceTimersByTime(60_000 - 32)
    expect(perf.log).toHaveBeenCalledOnce()
    const first = perf.log.mock.calls[0][0]
    expect(first).toContain('windowMs=60000 reason=interval')
    expect(first).toContain('peakSecondBytes=' + peak)
    expect(first).toContain('ready:1/' + bytes(0))
    expect(first).toContain('item/started.commandExecution:1/' + bytes(1))
    expect(first).toContain('item/completed.commandExecution:1/' + bytes(2))
    expect(first).toContain('item/agentMessage/delta:1/' + bytes(3))
    expect(first).toContain('heartbeat:')
    emit('item/completed', { ...command, id: 'unknown', type: 'private-type' })
    emit('private-method', {})
    vi.advanceTimersByTime(250)
    bridge.closeEventStreams()
    response.emit('close')
    vi.advanceTimersByTime(60_000)
    expect(vi.getTimerCount()).toBe(timers)
    expect(perf.log).toHaveBeenCalledTimes(2)
    const last = perf.log.mock.calls[1][0]
    expect(last).toContain('windowMs=250 reason=server_close')
    expect(last).toContain('item/completed.other:1/')
    expect(last).toContain('other:1/' + bytes(chunks.length - 1))
    expect(last).not.toContain('commandExecution')
    expect(first + last).not.toMatch(/private|snapshot/u)
    const total = (field: string) => [first, last].reduce((sum, line) => sum + Number(line.split(field + '=')[1].split(' ')[0]), 0)
    expect(total('framesOut')).toBe(chunks.length)
    expect(total('scheduledFrames')).toBe(chunks.length)
    expect(total('applicationBytesOut')).toBe(Buffer.byteLength(chunks.join('')))
    expect(total('scheduledBytes')).toBe(Buffer.byteLength(chunks.join('')))
  })

  it('assigns blocked writes and later queued frames to their actual write windows', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    perf.enabled = true
    const writeResult = vi.fn(() => true).mockReturnValueOnce(false)
    const { chunks, response } = await request(bridge, 'events', undefined, { writeResult })
    sendAgentDelta('字')
    vi.advanceTimersByTime(60_001)
    expect(chunks).toHaveLength(1)
    const first = perf.log.mock.calls[0][0]
    expect(first).toContain('framesOut=1 applicationBytesOut=' + Buffer.byteLength(chunks[0]))
    expect(first).not.toContain('item/agentMessage/delta')
    response.emit('drain')
    response.emit('close')
    const last = perf.log.mock.calls[1][0]
    expect(last).toContain('framesOut=4 applicationBytesOut=' + Buffer.byteLength(chunks.slice(1).join('')))
    expect(last).toContain('item/agentMessage/delta:1/' + Buffer.byteLength(chunks[1]))
    expect(last).toContain('heartbeat:3/')
    expect(last).toContain('reason=client')
  })

  it('bounds the breakdown without losing bytes, independently for connections with different projections', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    perf.enabled = true
    const plain = await request(bridge, 'events')
    const projected = await request(bridge, 'events?projection=1')
    for (const method of ['item/started', 'item/completed']) {
      for (const type of ['agentMessage', 'reasoning', 'plan', 'commandExecution', 'fileChange', 'mcpToolCall',
        'dynamicToolCall', 'collabAgentToolCall', 'subAgentActivity', 'webSearch']) {
        const item = { type, id: type, text: 'private'.repeat(50) }
        children[0].send({ method, params: { threadId: 'live', turnId: 'turn', item } })
      }
    }
    plain.response.emit('close')
    sendAgentDelta('Still connected')
    vi.advanceTimersByTime(32)
    bridge.closeEventStreams()
    expect(perf.log).toHaveBeenCalledTimes(2)
    expect(plain.chunks).toHaveLength(21)
    expect(projected.chunks).toHaveLength(22)
    for (const [index, { chunks }] of [plain, projected].entries()) {
      const line = perf.log.mock.calls[index][0]
      expect(line).not.toMatch(/private|snapshot/u)
      const groups = line.split(' methods=')[1].split(',')
      expect(groups).toHaveLength(17)
      expect(groups.at(-1)).toMatch(/^remaining:/u)
      const parts = groups.map(group => group.split(':')[1].split('/').map(Number))
      expect(parts.reduce((sum, [frames]) => sum + frames, 0)).toBe(chunks.length)
      expect(parts.reduce((sum, [, bytes]) => sum + bytes, 0)).toBe(Buffer.byteLength(chunks.join('')))
    }
  })

  it('counts only admitted frames when a slow stream overflows', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    perf.enabled = true
    const { chunks, destroy } = await request(bridge, 'events', undefined, { writeResult: () => false })
    // Distinct items prevent batching. READY was written; only 256 more frames fit.
    for (let i = 0; i < 257; i++) sendAgentDelta('雪', String(i))
    vi.advanceTimersByTime(32)
    expect(destroy).toHaveBeenCalledOnce()
    expect(perf.log).toHaveBeenCalledOnce()
    const line = perf.log.mock.calls[0][0]
    expect(line).toContain('reason=frame_or_byte_limit')
    expect(line).toContain('framesOut=1 applicationBytesOut=' + Buffer.byteLength(chunks[0]))
    expect(line).toContain('queueOverflows=1')
    expect(line).toContain(' scheduledFrames=257 ')
  })
})

vi.mock('node:fs/promises', () => ({
  mkdir: mediaDirectory,
  readFile: async (path: string) => files.get(path) ?? '{}',
  writeFile: async (path: string, content: string) => { files.set(path, content) },
  stat: async (path: string) => {
    fileAccess('stat', path)
    return { size: Buffer.byteLength(files.get(path) ?? ''), mtimeMs: 1 }
  },
  open: async (path: string) => {
    fileAccess('open', path)
    return {
      stat: async () => ({ size: Buffer.byteLength(files.get(path) ?? ''), isFile: () => true }),
      read: async (buffer: Buffer, offset: number, length: number, start: number) => ({
        bytesRead: Buffer.from(files.get(path) ?? '').copy(buffer, offset, start, start + length),
      }),
      close: async () => { fileAccess('close', path) },
    }
  },
  readdir: async () => [],
}))
vi.mock('node:fs', () => ({
  readFileSync: () => '{}', existsSync: () => false,
  constants: { O_RDONLY: 0, O_NOFOLLOW: 1, O_NONBLOCK: 2 },
  lstatSync: () => ({ isDirectory: () => true }),
  readdirSync: (path: string) => path.endsWith('sessions') ? ['2026'] : path.endsWith('2026') ? ['12'] : ['26'],
  watch: watchDirectory,
}))
vi.mock('./codexClientInfo', () => ({
  resolveCodexTuiRuntime: () => ({ command: 'fake-cli', clientInfo: { name: 'test', version: '1' } }),
}))
vi.mock('./modelCatalog', () => ({ watchModelCatalogConfigFile: () => vi.fn(), handleModelCatalogRoutes: () => false }))
vi.mock('./telegramThreadBridge', () => ({ TelegramThreadBridge: class { stop = vi.fn() } }))
vi.mock(import('./codexAppServerKeeper.js'), async (importOriginal) => ({
  ...await importOriginal(),
  getCodeSAppServerSocketPath: () => '/tmp/codes-lifecycle-test.sock',
  supportsAppServerKeeper: () => keeperMode.enabled,
}))

type Bridge = ReturnType<typeof createCodexBridgeMiddleware>
const bridges: Bridge[] = []
const children: FakeCli[] = []

class FakeCli extends EventEmitter {
  pid = process.pid
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  kill = vi.fn()
  methods: string[] = []
  requests: Array<{ method: string; params?: unknown }> = []
  finishGeneratedTitle: (() => void) | null = null

  constructor() {
    super()
    children.push(this)
    this.stdin.on('data', (chunk) => {
      const { id, method, params } = JSON.parse(chunk.toString())
      this.methods.push(method)
      this.requests.push({ method, params })
      if (method === 'initialize') this.send({ id, result: { userAgent: 'test' } })
      if (method === 'thread/loaded/list') this.send({ id, result: { data: ['live'] } })
      if (method === 'thread/start') {
        if (!params?.ephemeral) {
          const { model, modelProvider } = params ?? {}
          this.send({ id, result: { thread: { id: 'new-chat', model, modelProvider }, model, modelProvider } })
          return
        }
        this.send({ method: 'thread/started', params: { threadId: 'title-thread', thread: { id: 'title-thread', ephemeral: true } } })
        this.send({ id, result: { thread: { id: 'title-thread', ephemeral: true }, isolatedDynamicTools: true } })
      }
      if (method === 'turn/start') {
        this.send({ id, result: { turn: { id: 'title-turn' } } })
        const finish = () => {
          const titleJson = '```json\n' + JSON.stringify({ title: 'Generated title' }) + '\n```'
          this.send({ method: 'item/agentMessage/delta', params: { threadId: 'title-thread', turnId: 'title-turn', itemId: 'title-item', delta: titleJson } })
          this.send({ method: 'item/completed', params: { threadId: 'title-thread', turnId: 'title-turn', item: { type: 'agentMessage', id: 'title-item', text: titleJson } } })
          this.send({ method: 'turn/completed', params: { threadId: 'title-thread', turn: { id: 'title-turn', status: 'completed' } } })
        }
        if (titleGenerationControls.deferCompletion) this.finishGeneratedTitle = finish
        else finish()
      }
      if (method === 'thread/name/set') {
        const targetId = params && typeof params === 'object' && !Array.isArray(params)
          ? (params as Record<string, unknown>).threadId : undefined
        if (targetId === titleGenerationControls.rejectNameForThreadId) {
          this.send({ id, error: { code: -32603, message: 'Could not set thread name' } })
        } else {
          this.send({ id, result: {} })
        }
      }
      if (method === 'turn/interrupt') this.send({ id, result: {} })
      if (method === 'thread/unsubscribe') this.send({ id, result: { status: 'unsubscribed' } })
      if (method === 'thread/delete') this.send(params?.threadId === 'title-thread'
        ? { id, error: { code: -32602, message: 'thread is not persisted and cannot be deleted' } }
        : { id, result: {} })
    })
  }

  send(value: unknown) {
    this.stdout.write(JSON.stringify(value) + '\n')
  }
}

function createBridge() {
  const bridge = createCodexBridgeMiddleware()
  bridges.push(bridge)
  return bridge
}

async function request(bridge: Bridge, path: string, rpcMethod?: string, options?: {
  method?: 'GET' | 'POST' | 'PUT'
  body?: unknown
  writeResult?: (chunk: string) => boolean
  deferTermination?: boolean
}) {
  const body = rpcMethod ? { method: rpcMethod } : options?.body
  const req = Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), {
    method: options?.method ?? (rpcMethod ? 'POST' : 'GET'), url: '/codex-api/' + path, headers: {},
  })
  const chunks: string[] = []
  const end = vi.fn((chunk?: string) => {
    if (chunk) chunks.push(chunk)
    response.writableEnded = true
    if (!options?.deferTermination) response.emit('finish')
  })
  const destroy = vi.fn(() => {
    response.destroyed = true
    if (!options?.deferTermination) response.emit('close')
  })
  const response = Object.assign(new EventEmitter(), {
    statusCode: 0,
    writableEnded: false,
    destroyed: false,
    setHeader: vi.fn(),
    write: (chunk: string) => {
      chunks.push(chunk)
      return options?.writeResult?.(chunk) ?? true
    },
    end,
    destroy,
  })
  await bridge(req as unknown as IncomingMessage, response as unknown as ServerResponse, () => { throw new Error('Unhandled route') })
  return { response, chunks, end, destroy }
}

function sendAgentDelta(delta: string, itemId = 'answer'): void {
  children[0].send({ method: 'item/agentMessage/delta', params: { threadId: 'live', turnId: 'turn', itemId, delta } })
}

function eventNotifications(chunks: string[]) {
  return chunks.filter((chunk) => chunk.startsWith('data: ')).map((chunk) => JSON.parse(chunk.slice('data: '.length)))
}

function eventDeltas(chunks: string[]): string[] {
  return eventNotifications(chunks)
    .map((notification) => notification.params?.delta)
    .filter((delta): delta is string => typeof delta === 'string')
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('__codexRemoteSharedBridge__', undefined)
  titleGenerationControls.deferCompletion = false
  titleGenerationControls.rejectNameForThreadId = ''
})

afterEach(() => {
  keeperMode.enabled = false
  for (const bridge of bridges.splice(0)) bridge.dispose()
  children.length = 0
  watchDirectory.mockClear()
  mediaDirectory.mockReset()
  retryLinks.record.mockClear()
  retryLinks.clear.mockClear()
  retryLinks.values.clear()
  retryTurnProvenance.mockReset().mockResolvedValue(true)
  retryStartProvenance.mockReset().mockResolvedValue(false)
  retryStartCheckpoint.mockReset().mockResolvedValue(undefined)
  retryStartWatch.mockReset().mockImplementation(() => () => {})
  files.clear()
  fileAccess.mockReset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('explicit app-server restarts', () => {
  beforeEach(() => {
    vi.stubEnv('CODES_DISABLE_APP_SERVER_KEEPER', '1')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  async function expectRestartBlocked(bridge: Bridge) {
    const runtimeId = bridge.getRuntimeId()
    const listener = vi.fn()
    bridge.subscribeNotifications(listener)
    const settings = await request(bridge, 'app-server/restart', undefined, { method: 'POST' })
    expect(settings.response.statusCode).toBe(409)
    expect(JSON.parse(settings.chunks[0]).error).toMatch(/busy/i)
    const refresh = await request(bridge, 'accounts/refresh', undefined, { method: 'POST' })
    expect(refresh.response.statusCode).toBe(409)
    expect(JSON.parse(refresh.chunks[0]).error).toBe('account_refresh_blocked')
    expect(bridge.getRuntimeId()).toBe(runtimeId)
    expect(children).toHaveLength(1)
    expect(children[0].kill).not.toHaveBeenCalled()
    expect(listener).not.toHaveBeenCalled()
  }

  it('blocks settings restart and account refresh during a running turn', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    children[0].send({ method: 'turn/started', params: { threadId: 'live', turn: { id: 'turn' } } })
    await expectRestartBlocked(bridge)
  })

  it('preserves pending approvals when settings restart and account refresh are blocked', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const approval = { id: 1000, method: 'item/commandExecution/requestApproval', params: { threadId: 'live' } }
    children[0].send(approval)
    await expectRestartBlocked(bridge)
    const pending = await request(bridge, 'server-requests/pending')
    expect(JSON.parse(pending.chunks[0]).data).toMatchObject([approval])
  })

  it('lets an outstanding RPC finish after rejecting settings restart and account refresh', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const started = once(children[0].stdin, 'data')
    const pending = request(bridge, 'rpc', 'config/read')
    const [chunk] = await started
    await expectRestartBlocked(bridge)
    children[0].send({ id: JSON.parse(chunk.toString()).id, result: { config: {} } })
    expect((await pending).response.statusCode).toBe(200)
  })

  it('restarts once from settings after the turn finishes and reports the new runtime', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const previousId = bridge.getRuntimeId()
    const params = { threadId: 'live', turn: { id: 'turn' } }
    children[0].send({ method: 'turn/started', params })
    children[0].send({ method: 'turn/completed', params })
    const listener = vi.fn()
    bridge.subscribeNotifications(listener)
    const restarted = await request(bridge, 'app-server/restart', undefined, { method: 'POST' })
    expect(restarted.response.statusCode).toBe(200)
    expect(children).toHaveLength(2)
    expect(children[0].kill).toHaveBeenCalledWith('SIGTERM')
    expect(children[1].methods).toEqual(['initialize', 'initialized'])
    expect(bridge.getRuntimeId()).not.toBe(previousId)
    expect(listener).toHaveBeenCalledOnce()
    expect(listener.mock.calls[0][0]).toMatchObject({
      method: 'codes/appServer/restarted', params: { runtimeId: bridge.getRuntimeId() },
    })
  })
})

describe('shared bridge RPC dispatch', () => {
  it('bounds concurrent list recovery, skips terminal rows and refreshes changed rollout tails', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const rows = Array.from({ length: 100 }, (_, index) => {
      const id = 'list-' + index
      const path = '/mock/' + id + '.jsonl'
      const type = ['idle', 'systemError', 'failed'][index] ?? 'notLoaded'
      files.set(path, [
        JSON.stringify({ type: 'session_meta', payload: { id } }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: id } }),
        JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', output: 'task_failed' } }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: id } }),
      ].join('\n'))
      return { id, path, status: { type }, turns: [] }
    })
    child.stdin.on('data', chunk => child.send({ id: JSON.parse(chunk.toString()).id, result: { data: rows } }))
    let peak = 0
    let open = 0
    fileAccess.mockImplementation((op, path) => {
      if (!path.startsWith('/mock/list-')) return
      if (op === 'open') peak = Math.max(peak, ++open)
      if (op === 'close') open--
    })
    const expected: Array<typeof rows[number] & { turnStatus?: string }> = rows.map(row =>
      row.status.type === 'notLoaded' ? { ...row, turnStatus: 'completed' } : row)
    const list = () => bridge.dispatchRpc({ method: 'thread/list' })
    expect(await list()).toEqual({ status: 200, body: { result: { data: expected } } })
    expect(peak).toBeGreaterThan(0)
    expect(peak).toBeLessThanOrEqual(4)
    expect(open).toBe(0)
    for (const row of rows.slice(0, 3)) expect(fileAccess).not.toHaveBeenCalledWith('stat', row.path)

    fileAccess.mockClear()
    const path = rows[8].path
    files.set(path, files.get(path) + '\n{"type":"event_msg","payload":{"type":"turn_\\u0061borted","turn_id":"list-8"}}')
    expected[8] = { ...rows[8], turnStatus: 'interrupted' }
    expect(await list()).toEqual({ status: 200, body: { result: { data: expected } } })
    expect(fileAccess.mock.calls.filter(([op, name]) => op === 'open' && name.startsWith('/mock/list-'))).toEqual([['open', path]])
  })

  it('restores only confirmed list outcomes from the runtime tail without fetching turns or changing ownership', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const event = (type: string, turn_id = 'last', extra = {}) => JSON.stringify({
      type: 'event_msg', payload: { type, turn_id, ...extra },
    }) + '\n'
    const start = event('task_started')
    const done = event('task_complete', 'last', { completed_at: 1798253912, last_agent_message: 'Private response' })
    const failure = event('task_complete', 'last', { completed_at: 1798253912, error: { message: 'Private failure' } })
    const row = (id: string, raw: string, patch = {}) => {
      const path = '/mock/rollout-' + id + '.jsonl'
      files.set(path, raw)
      return { id, path, status: { type: 'notLoaded' }, turns: [], ...patch }
    }
    const data = [
      row('ok', start + done), row('failed', start + failure), row('stopped', start + event('turn_aborted')),
      row('tail-only', done), row('new', start + done + event('task_started', 'live') + failure),
      row('waiting', start + done, { status: { type: 'active', activeFlags: ['waitingOnUserInput'] } }),
      row('other-active', start + done, { activeTurnId: 'live' }), row('busy', start + done, { inProgress: true }),
      row('known', start + done, { turnStatus: 'failed' }), row('error', start + done, { status: { type: 'systemError' } }),
      row('history', start + done, { turns: [{ id: 'other', status: 'interrupted' }] }),
      row('preview', '', { preview: 'Looks done' }), row('rolled-back', start + done + event('thread_rolled_back')),
      row('foreign', event('task_complete', 'last', { thread_id: 'other' })),
      row('unknown', start + done + JSON.stringify({ type: 'turn_context', payload: { turn_id: 'live' } })),
      row('unidentified', JSON.stringify({ type: 'turn_context', payload: { turn_id: 'live' } }) + '\n' + event('task_complete', '')),
      row('unrelated', JSON.stringify({ type: 'session_meta', payload: { id: 'different' } }) + '\n' + start + done),
      row('exited-idle', start, { status: { type: 'idle' }, turns: [{ id: 'last', status: 'interrupted' }] }),
    ]
    const exited = vi.spyOn(RuntimeTurns.prototype, 'hasExited').mockImplementation(id => id === 'exited-idle')
    onTestFinished(() => exited.mockRestore())
    child.stdin.on('data', chunk => {
      const { id, method } = JSON.parse(chunk.toString())
      child.send({ id, result: method === 'thread/list' ? { data, nextCursor: 'cursor' } : { thread: data[0] } })
    })
    const expected = [
      { ...data[0], turnStatus: 'completed' }, { ...data[1], turnStatus: 'failed' },
      { ...data[2], turnStatus: 'interrupted' }, { ...data[3], turnStatus: 'completed' },
      { ...data[4], status: { type: 'active', activeFlags: [] }, activeTurnId: 'live', inProgress: true },
      ...data.slice(5, -1), { ...data.at(-1), interruptedByRestartTurnId: 'last' },
    ]
    for (let i = 0; i < 2; i += 1) {
      const response = await bridge.dispatchRpc({ method: 'thread/list' })
      expect(response).toEqual({ status: 200, body: { result: { data: expected, nextCursor: 'cursor' } } })
    }
    expect(child.methods).toEqual(['initialize', 'initialized', 'thread/list', 'thread/list'])
    const detail = await bridge.dispatchRpc({ method: 'thread/read', params: { threadId: 'ok', includeTurns: false } })
    expect(detail).toEqual({ status: 200, body: { result: { thread: data[0] } } })
  })

  function queueActions(bridge: Bridge, threadId = 'live') {
    return {
      add: (message: unknown, index?: number) => bridge.dispatchRpc({ method: 'codes/queue/add', params: { threadId, message, index } }),
      remove: (queueId: string) => bridge.dispatchRpc({ method: 'codes/queue/remove', params: { threadId, queueId } }),
      reorder: (queueId: string, targetId: string) => bridge.dispatchRpc({ method: 'codes/queue/reorder', params: { threadId, queueId, targetId } }),
    }
  }

  it('shares external activity with the queue but sends repeated content hints only to observing bridges', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const ids = { threadId: 'live', turnId: 'external' }
    const start = JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: ids.turnId } }) + '\n'
    const message = JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'private text' } }) + '\n'
    const path = '/mock/external.jsonl'
    files.set(path, start)
    children[0].stdin.on('data', chunk => {
      const { id } = JSON.parse(chunk.toString())
      children[0].send({ id, result: { thread: { id: ids.threadId, path, status: { type: 'notLoaded' } } } })
    })
    const queue = queueActions(bridge)
    expect((await queue.add({ id: 'queued', text: 'later' })).status).toBe(200)
    await vi.advanceTimersByTimeAsync(1)
    const watchers = watchDirectory.mock.calls.length
    const [directory, , notify] = watchDirectory.mock.calls.at(-1)!
    const file = 'rollout-live.jsonl'
    const rollout = join(directory, file)
    const first = await request(bridge, 'events?projection=1')
    const second = await request(bridge, 'events')
    const observer = vi.fn()
    bridge.subscribeNotifications(observer)
    const other = vi.fn()
    createBridge().subscribeNotifications(other)
    expect(watchDirectory).toHaveBeenCalledTimes(watchers)
    files.set(rollout, start + message)
    notify('rename', file)
    await vi.advanceTimersByTimeAsync(150)
    files.set(rollout, start + message.repeat(2))
    notify('change', file)
    await vi.advanceTimersByTimeAsync(150)
    const signal = { method: 'codes/thread/itemsChanged', params: { ...ids, unresolved: true }, atIso: expect.any(String) }
    for (const stream of [first, second]) {
      const events = eventNotifications(stream.chunks)
      expect(events[0]).toMatchObject({ method: 'codes/thread/activity', params: { ...ids, status: { type: 'active' } } })
      expect(events.slice(1)).toEqual([signal, signal])
      expect(stream.chunks.join('')).not.toContain('private text')
      stream.response.emit('close')
    }
    files.set(rollout, start + message.repeat(3))
    notify('change', file)
    await vi.advanceTimersByTimeAsync(150)
    expect(observer).toHaveBeenCalledTimes(3)
    expect(other).not.toHaveBeenCalled()
    const buffer = await request(bridge, 'thread-stream-events?threadId=live')
    expect(JSON.parse(buffer.chunks[0])).toEqual({ events: [] })
    expect(children[0].methods).toEqual(['initialize', 'initialized', 'thread/read'])
    const watcher = watchDirectory.mock.results.at(-1)!.value
    expect(watcher.close).not.toHaveBeenCalled()
    expect((await queue.remove('queued')).status).toBe(200)
    expect(watcher.close).toHaveBeenCalledOnce()
  })

  it('never dispatches a deleted image from a stale queue snapshot', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const starts: unknown[] = []
    child.stdin.on('data', (chunk) => {
      const { id, method, params } = JSON.parse(chunk.toString())
      if (method === 'turn/start') starts.push(params.input)
      child.send({ id, result: method === 'thread/read' ? { thread: { status: { type: 'idle' } } } : {} })
    })
    const image = { id: 'old', text: 'with image', modelId: 'test', imageUrls: ['/codex-local-image?path=%2Ffixture%2Fimage.png'] }
    const fresh = { id: 'new', text: 'without image', modelId: 'test' }
    const a = queueActions(bridge)
    const b = queueActions(createBridge())
    expect(await a.add(image)).toEqual({ status: 200, body: { result: { ok: true } } })
    expect(await a.remove(image.id)).toMatchObject({ status: 200, body: { result: { message: image, index: 0 } } })
    // An old browser can no longer write an entire queue snapshot. New ones
    // cannot retry a deleted add or reorder a stale ID back into the queue.
    const stale = await request(bridge, 'thread-queue-state', undefined, { method: 'PUT', body: { live: [image, fresh] } })
    expect(stale.response.statusCode).toBe(405)
    expect((await b.add(image)).status).toBe(409)
    expect((await b.add(fresh)).status).toBe(200)
    expect((await b.reorder(image.id, fresh.id)).status).toBe(409)
    expect((await b.reorder(fresh.id, image.id)).status).toBe(409)
    expect((await b.remove(image.id)).status).toBe(409)
    await vi.advanceTimersByTimeAsync(5000)
    expect(starts).toEqual([[{ type: 'text', text: fresh.text }]])
  })

  it('merges concurrent tabs by queue ID and only broadcasts the affected thread after each change', async () => {
    const bridge = createBridge()
    const tabA = queueActions(bridge)
    const tabB = queueActions(createBridge())
    const unrelated = queueActions(bridge, 'other')
    const first = { id: '1', text: 'first' }
    const second = { id: '2', text: 'second' }
    const other = { id: '1', text: 'other thread' }
    const listener = vi.fn()
    bridge.subscribeNotifications(listener)
    const replies = await Promise.all([tabA.add(first), unrelated.add(other), tabB.add(second), tabA.add(first)])
    expect(replies.map(reply => reply.status)).toEqual([200, 200, 200, 200])
    expect((await tabB.add({ ...first, imageUrls: ['stale-image'] })).status).toBe(409)
    expect(await tabB.reorder('2', '1')).toEqual({ status: 200, body: { result: { ok: true } } })
    expect(await tabA.remove('1')).toMatchObject({ status: 200, body: { result: { message: first, index: 1 } } })
    const third = { id: '3', text: 'third' }
    const edited = { id: '4', text: 'edited' }
    expect((await tabB.add(third)).status).toBe(200)
    expect((await tabA.add(edited, 1)).status).toBe(200)
    const state = await request(bridge, 'thread-queue-state')
    expect(JSON.parse(state.chunks[0]).data).toMatchObject({ live: [second, edited, third], other: [other] })
    expect(listener.mock.calls.map(([event]) => event.params)).toMatchObject([
      { threadId: 'live', queue: [first] },
      { threadId: 'other', queue: [other] },
      { threadId: 'live', queue: [first, second] },
      { threadId: 'live', queue: [second, first] },
      { threadId: 'live', queue: [second] },
      { threadId: 'live', queue: [second, third] },
      { threadId: 'live', queue: [second, edited, third] },
    ])
    expect(children).toHaveLength(0)
  })

  it('rejects incomplete queue mutations before writing or initializing Codex', async () => {
    const bridge = createBridge()
    const queue = queueActions(bridge)
    const message = { id: 'id', text: 'message' }
    for (const reply of await Promise.all([
      queue.add({ id: 'id' }), queue.add({ text: 'no id' }), queue.add(message, -1), queue.add(message, 0.5),
      queue.remove(' '), queue.reorder('id', ''), queueActions(bridge, '').add(message),
    ])) expect(reply).toMatchObject({ status: 400, code: -32602 })
    expect(JSON.parse((await request(bridge, 'thread-queue-state')).chunks[0]).data).toEqual({})
    expect(children).toHaveLength(0)
  })

  it('does not acknowledge or broadcast a removal if committing it fails', async () => {
    const bridge = createBridge()
    const queue = queueActions(bridge)
    const image = { id: 'image', imageUrls: ['https://fixture.invalid/image.png'] }
    expect((await queue.add(image)).status).toBe(200)
    const listener = vi.fn()
    bridge.subscribeNotifications(listener)
    const write = vi.spyOn(files, 'set').mockImplementationOnce(() => { throw new Error('disk full') })
    try {
      expect(await queue.remove(image.id)).toMatchObject({ status: 502, body: { error: 'disk full' } })
    } finally {
      write.mockRestore()
    }
    expect(listener).not.toHaveBeenCalled()
    expect(await queue.remove(image.id)).toMatchObject({ status: 200, body: { result: { message: image, index: 0 } } })
    expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      method: 'thread/queue/changed', params: { threadId: 'live', queue: [] },
    }))
  })

  it('consumes one queued steer, broadcasts its removal and rejects duplicate delivery from another tab', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const calls: unknown[] = []
    child.stdin.on('data', (chunk) => {
      const { id, method, params } = JSON.parse(chunk.toString())
      calls.push({ method, params })
      child.send({ id, result: { turnId: 'turn' } })
    })
    const queued = { id: 'queued', text: 'same text' }
    const { add } = queueActions(bridge)
    expect((await add(queued)).status).toBe(200)
    const { chunks } = await request(bridge, 'events?projection=1')
    const input = [{ type: 'text', text: queued.text, text_elements: [] }]
    const params = { threadId: 'live', expectedTurnId: 'turn', input, clientUserMessageId: 'optimistic-id' }
    const steer = { method: 'codes/queue/steer', params: { ...params, queueId: queued.id } }
    expect(await bridge.dispatchRpc(steer)).toEqual({ status: 200, body: { result: { turnId: 'turn' } } })
    const empty = { method: 'thread/queue/changed', params: { threadId: 'live', queue: [] } }
    expect(eventNotifications(chunks).map(createSseNotificationDecoder())).toMatchObject([empty])

    expect((await add(queued)).status).toBe(409)
    expect(eventNotifications(chunks).map(createSseNotificationDecoder())).toMatchObject([empty])

    // Other tabs may still submit fresh work without reintroducing the old ID.
    const fresh = { ...queued, id: 'fresh' }
    expect((await add(fresh)).status).toBe(200)
    const snapshot = await request(bridge, 'thread-queue-state')
    expect(JSON.parse(snapshot.chunks[0])).toEqual({ data: { live: [expect.objectContaining(fresh)] } })
    expect(eventNotifications(chunks).map(createSseNotificationDecoder()).at(-1)).toMatchObject({
      method: 'thread/queue/changed', params: { threadId: 'live', queue: [fresh] },
    })
    const later = { ...queued, id: 'later' }
    expect((await add(later)).status).toBe(200)
    const reconciled = await request(bridge, 'thread-queue-state')
    expect(JSON.parse(reconciled.chunks[0]).data.live).toMatchObject([fresh, later])
    expect(await bridge.dispatchRpc(steer)).toMatchObject({ status: 409 })
    expect(calls).toEqual([{ method: 'turn/steer', params }])
  })

  it('rejects incomplete and unknown queued steers before forwarding them to Codex', async () => {
    const bridge = createBridge()
    const method = 'codes/queue/steer'
    const ids = { threadId: 'live', queueId: 'missing', expectedTurnId: 'turn' }
    const input = [{ type: 'text', text: 'prompt', text_elements: [] }]
    for (const params of [
      { queueId: ids.queueId, expectedTurnId: ids.expectedTurnId, input },
      { threadId: ids.threadId, expectedTurnId: ids.expectedTurnId, input },
      { threadId: ids.threadId, queueId: ids.queueId, input },
      { ...ids, input: [] },
    ]) {
      expect(await bridge.dispatchRpc({ method, params })).toMatchObject({ status: 400, code: -32602 })
    }
    expect(await bridge.dispatchRpc({ method, params: { ...ids, input } })).toMatchObject({ status: 409 })
    expect(children).toHaveLength(0)
  })

  it('does not replay a queued steer when Codex exits after receiving it but before acknowledging it', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const queued = { id: 'queued', text: 'steer' }
    expect((await queueActions(bridge).add(queued)).status).toBe(200)
    const sent = once(child.stdin, 'data')
    const reply = bridge.dispatchRpc({
      method: 'codes/queue/steer',
      params: {
        threadId: 'live', expectedTurnId: 'turn', queueId: queued.id,
        input: [{ type: 'text', text: queued.text, text_elements: [] }],
      },
    })
    const [chunk] = await sent
    expect(JSON.parse(chunk.toString()).method).toBe('turn/steer')
    child.emit('exit', 1)
    expect(await reply).toMatchObject({ status: 502 })
    const snapshot = await request(bridge, 'thread-queue-state')
    expect(JSON.parse(snapshot.chunks[0])).toEqual({ data: {} })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(children).toHaveLength(1)
  })

  it('handles local methods and rejects invalid input before initializing Codex', async () => {
    const bridge = createBridge()
    const notifications = vi.fn()
    bridge.subscribeNotifications(notifications)
    expect(await bridge.dispatchRpc(null)).toMatchObject({ status: 400, code: -32600 })
    expect(await bridge.dispatchRpc({ method: 'thread/read', params: { includeTurns: true } })).toEqual({
      status: 400, code: -32602, body: { error: 'Missing threadId' },
    })
    const title = await bridge.dispatchRpc({ method: 'generate-thread-title', params: { threadId: 'target-thread', prompt: 'Implement the dark mode settings panel', cwd: '/tmp/project' } })
    expect(title).toEqual({ status: 200, body: { result: { title: 'Generated title' } } })
    const turnRequest = children[0].requests.find(request => request.method === 'turn/start')
    const threadRequest = children[0].requests.find(request => request.method === 'thread/start')
    expect(threadRequest?.params).toMatchObject({
      cwd: '/tmp/project', ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only',
      config: { thread_unload_delay_secs: 0 },
      isolatedDynamicTools: true, dynamicTools: [], environments: [],
      baseInstructions: expect.any(String), developerInstructions: expect.any(String),
    })
    expect(turnRequest?.params).toMatchObject({
      threadId: 'title-thread',
      input: [{
        type: 'text',
        text: 'Implement the dark mode settings panel',
        text_elements: [],
      }],
      outputSchema: {
        type: 'object',
        properties: { title: { type: 'string', minLength: 1, maxLength: 80 } },
        required: ['title'],
        additionalProperties: false,
      },
    })
    const titleSet = children[0].requests.find(request => request.method === 'thread/name/set')
    expect(titleSet?.params).toEqual({ threadId: 'target-thread', name: 'Generated title' })
    expect(notifications.mock.calls.some(([event]) => event.params?.threadId === 'title-thread')).toBe(false)
    const http = await request(bridge, 'rpc', undefined, { method: 'POST', body: { method: 'generate-thread-title', params: { threadId: 'target-thread', prompt: 'Implement the dark mode settings panel', cwd: '/tmp/project' } } })
    expect(JSON.parse(http.chunks[0])).toEqual(title.body)
    expect(children[0].methods).toEqual([
      'initialize', 'initialized', 'thread/start', 'turn/start', 'thread/name/set', 'thread/unsubscribe',
      'thread/start', 'turn/start', 'thread/name/set', 'thread/unsubscribe',
    ])
  })

  it('keeps title events out of runtime tracking, replay and SSE even when closure follows unsubscribe', async () => {
    titleGenerationControls.deferCompletion = true
    const start = vi.spyOn(RuntimeTurns.prototype, 'start')
    const finish = vi.spyOn(RuntimeTurns.prototype, 'finish')
    try {
      const bridge = createBridge()
      const { chunks } = await request(bridge, 'events')
      const generation = bridge.dispatchRpc({ method: 'generate-thread-title', params: { threadId: 'live', prompt: '搜索设置' } })
      await vi.advanceTimersByTimeAsync(1)
      const child = children[0]
      const replay = async () => JSON.parse((await request(bridge, 'thread-stream-events?threadId=title-thread')).chunks[0]).events
      child.send({ method: 'turn/started', params: { threadId: 'title-thread', turn: { id: 'title-turn' } } })
      expect(await replay()).toEqual([])
      expect(await bridge.dispatchRpc({ method: 'codes/appServer/restart' })).toMatchObject({ status: 409 })
      child.finishGeneratedTitle?.()
      expect(await generation).toMatchObject({ body: { result: { title: 'Generated title' } } })
      expect(child.methods.at(-1)).toBe('thread/unsubscribe')
      await vi.advanceTimersByTimeAsync(60_000)
      child.send({ method: 'thread/status/changed', params: { threadId: 'title-thread', status: { type: 'notLoaded' } } })
      child.send({ method: 'thread/closed', params: { threadId: 'title-thread' } })
      const rename = { method: 'thread/name/updated', params: { threadId: 'live', threadName: 'Generated title' } }
      child.send(rename)
      expect(eventNotifications(chunks)).toMatchObject([rename])
      expect(await replay()).toEqual([])
      expect(start).not.toHaveBeenCalled()
      expect(finish).not.toHaveBeenCalled()
    } finally {
      start.mockRestore()
      finish.mockRestore()
    }
  })

  it.each([false, true])('uses the chat model and provider for an isolated title without reading history (turn override: %s)', async (override) => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'thread/start', params: { model: 'selected', modelProvider: 'custom' } })
    const child = children[0]
    if (override) child.send({ method: 'thread/settings/updated', params: {
      threadId: 'new-chat', threadSettings: { model: 'turn-model', modelProvider: 'custom' },
    } })
    await bridge.dispatchRpc({ method: 'generate-thread-title', params: { threadId: 'new-chat', prompt: '搜索设置' } })
    expect(child.requests.filter(request => request.method === 'thread/start').at(-1)?.params).toMatchObject({
      ephemeral: true, modelProvider: 'custom', model: override ? 'turn-model' : 'selected',
    })
    expect(child.methods).not.toContain('thread/read')
    expect(child.requests.at(-1)).toEqual({ method: 'thread/unsubscribe', params: { threadId: 'title-thread' } })
  })

  it('waits for a slow final answer instead of saving commentary or abandoning the title after 30 seconds', async () => {
    titleGenerationControls.deferCompletion = true
    const bridge = createBridge()
    const generation = bridge.dispatchRpc({ method: 'generate-thread-title', params: { threadId: 'live', prompt: '搜索设置' } })
    await vi.advanceTimersByTimeAsync(31_000)
    const child = children[0]
    child.send({ method: 'item/completed', params: { threadId: 'title-thread', turnId: 'title-turn',
      item: { type: 'agentMessage', id: 'preface', phase: 'commentary', text: '{"title":"Wrong"}' },
    } })
    child.finishGeneratedTitle?.()
    expect(await generation).toMatchObject({ body: { result: { title: 'Generated title' } } })
    expect(child.methods).not.toContain('turn/interrupt')
  })

  it.each([false, true])('settles abandoned titles immediately and leaves a replacement runtime alone (keeper: %s)', async (keeper) => {
    keeperMode.enabled = keeper
    titleGenerationControls.deferCompletion = true
    const bridge = createBridge()
    const generation = bridge.dispatchRpc({ method: 'generate-thread-title', params: { threadId: 'live', prompt: '搜索设置' } })
    await vi.advanceTimersByTimeAsync(1)
    expect(children[0].finishGeneratedTitle).toBeTypeOf('function')
    children[0].emit(keeper ? 'close' : 'exit', 1)
    await bridge.dispatchRpc({ method: 'thread/loaded/list' })
    expect(await generation).toMatchObject({ body: { result: { title: '' } } })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(children[1].methods).toEqual(['initialize', 'initialized', 'thread/loaded/list'])
  })

  it('drains the departing Web instance’s title without interrupting the conversation or another bridge', async () => {
    keeperMode.enabled = true
    titleGenerationControls.deferCompletion = true
    const bridge = createBridge()
    const other = createBridge()
    const generation = bridge.dispatchRpc({ method: 'generate-thread-title', params: { threadId: 'live', prompt: '搜索设置' } })
    await vi.advanceTimersByTimeAsync(1)
    const child = children[0]
    child.send({ method: 'turn/started', params: { threadId: 'live', turn: { id: 'real-turn' } } })
    other.closeEventStreams()
    await vi.advanceTimersByTimeAsync(1)
    expect(child.methods.at(-1)).toBe('turn/start')
    bridge.closeEventStreams()
    bridge.closeEventStreams()
    await vi.advanceTimersByTimeAsync(1)
    expect(child.requests.slice(-2)).toEqual([
      { method: 'turn/interrupt', params: { threadId: 'title-thread', turnId: 'title-turn' } },
      { method: 'thread/unsubscribe', params: { threadId: 'title-thread' } },
    ])
    expect(await generation).toMatchObject({ body: { result: { title: '' } } })
    expect(child.methods).not.toContain('thread/name/set')
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('on timeout cancels only the ephemeral title turn without saving partial JSON', async () => {
    titleGenerationControls.deferCompletion = true
    const bridge = createBridge()
    const generation = bridge.dispatchRpc({ method: 'generate-thread-title', params: { threadId: 'live', prompt: '搜索设置' } })
    await vi.advanceTimersByTimeAsync(1)
    const child = children[0]
    child.send({ method: 'item/agentMessage/delta', params: {
      threadId: 'title-thread', turnId: 'title-turn', itemId: 'partial', delta: '{"title":"Wrong"}',
    } })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(await generation).toMatchObject({ body: { result: { title: '' } } })
    expect(child.methods).not.toContain('thread/name/set')
    expect(child.requests.slice(-2)).toEqual([
      { method: 'turn/interrupt', params: { threadId: 'title-thread', turnId: 'title-turn' } },
      { method: 'thread/unsubscribe', params: { threadId: 'title-thread' } },
    ])
  })

  it('does not report a title as generated when Codex rejects thread/name/set', async () => {
    titleGenerationControls.rejectNameForThreadId = 'reject-title-name'
    const bridge = createBridge()
    const response = await bridge.dispatchRpc({
      method: 'generate-thread-title',
      params: { threadId: 'reject-title-name', prompt: 'Add a settings search field', cwd: '/tmp/project' },
    })

    expect(response).toEqual({ status: 200, body: { result: { title: '' } } })
    expect(children[0].requests.filter(request => request.method === 'thread/name/set')).toEqual([{
      method: 'thread/name/set', params: { threadId: 'reject-title-name', name: 'Generated title' },
    }])
    expect(children[0].methods.at(-1)).toBe('thread/unsubscribe')
  })

  it.each(['notification', 'acknowledgement'])('skips a delayed title request after a manual rename %s', async (source) => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'thread/start', params: { model: 'selected' } })
    const child = children[0]
    if (source === 'notification') {
      child.send({ method: 'thread/name/updated', params: { threadId: 'new-chat', threadName: 'Keep this' } })
    } else {
      await bridge.dispatchRpc({ method: 'thread/name/set', params: { threadId: 'new-chat', name: 'Keep this' } })
    }
    const before = child.methods.slice()
    const title = await bridge.dispatchRpc({ method: 'generate-thread-title', params: { threadId: 'new-chat', prompt: '搜索设置' } })
    expect(title).toMatchObject({ body: { result: { title: '' } } })
    expect(child.methods).toEqual(before)
  })

  it('keeps a manual rename when it arrives while automatic title generation is running', async () => {
    titleGenerationControls.deferCompletion = true
    const bridge = createBridge()
    const generation = bridge.dispatchRpc({
      method: 'generate-thread-title',
      params: { threadId: 'manually-renamed', prompt: 'Add a settings search field', cwd: '/tmp/project' },
    })
    for (let i = 0; i < 20 && !children[0]?.methods.includes('turn/start'); i++) await Promise.resolve()
    const child = children[0]
    expect(child.methods).toContain('turn/start')
    expect(child.finishGeneratedTitle).toBeTypeOf('function')

    const manualRename = bridge.dispatchRpc({
      method: 'thread/name/set', params: { threadId: 'manually-renamed', name: 'Manual title' },
    })
    expect(await manualRename).toMatchObject({ status: 200, body: { result: {} } })
    child.finishGeneratedTitle?.()

    expect(await generation).toEqual({ status: 200, body: { result: { title: '' } } })
    expect(child.requests.filter(request => request.method === 'thread/name/set')).toEqual([{
      method: 'thread/name/set', params: { threadId: 'manually-renamed', name: 'Manual title' },
    }])
  })

  it('retains the upstream error code while keeping the HTTP error body compatible', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'thread/loaded/list' })
    const child = children[0]
    child.stdin.on('data', (chunk) => {
      const { id } = JSON.parse(chunk.toString())
      child.send({ id, error: { code: -32601, message: 'Unknown method' } })
    })
    const dispatched = await bridge.dispatchRpc({ method: 'unknown' })
    expect(dispatched).toEqual({ status: 502, code: -32601, body: { error: 'Unknown method' } })
    const http = await request(bridge, 'rpc', 'unknown')
    expect(http.response.statusCode).toBe(dispatched.status)
    expect(JSON.parse(http.chunks[0])).toEqual(dispatched.body)
  })

  it('loads only one page of turn details for a full thread read', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const reads: unknown[] = []
    const turns = Array.from({ length: 30 }, (_, index) => ({ id: 'turn-' + (30 - index), items: [], status: 'completed' }))
    child.stdin.on('data', (chunk) => {
      const { id, method, params } = JSON.parse(chunk.toString())
      reads.push({ method, params })
      const result = method === 'thread/read'
        ? { thread: { id: 'live', historyMode: 'legacy', turns: [] } }
        : { data: turns.slice(0, params.limit), nextCursor: null }
      child.send({ id, result })
    })
    const reply = await bridge.dispatchRpc({ method: 'thread/read', params: { threadId: 'live', includeTurns: true } })
    expect(reply).toMatchObject({ status: 200, body: { result: { threadTurnStartIndex: 20, hasMoreOlder: true } } })
    expect(reads).toMatchObject([
      { method: 'thread/read', params: { includeTurns: false } },
      { method: 'thread/turns/list', params: { itemsView: 'notLoaded' } },
      { method: 'thread/turns/list', params: { itemsView: 'full', limit: 10 } },
    ])
  })

  it('shares pending approvals and restart protection with the HTTP bridge', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const runtimeId = bridge.getRuntimeId()
    const approval = { id: 0, method: 'item/commandExecution/requestApproval', params: { threadId: 'live' } }
    children[0].send(approval)
    const pending = await request(bridge, 'server-requests/pending')
    expect(await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })).toEqual({
      status: 200, body: { result: JSON.parse(pending.chunks[0]) },
    })
    expect(await bridge.dispatchRpc({ method: 'codes/appServer/restart' })).toMatchObject({ status: 409 })
    expect(bridge.getRuntimeId()).toBe(runtimeId)
    const invalid = await bridge.dispatchRpc({ method: 'codes/serverRequests/respond', params: {} })
    expect(invalid).toMatchObject({ status: 400, code: -32602 })
    const legacy = await request(bridge, 'server-requests/respond', 'invalid')
    expect(legacy.response.statusCode).toBe(502)
    expect(JSON.parse(legacy.chunks[0])).toEqual(invalid.body)
    const params = { id: 0, runtimeId, result: { decision: 'cancel' } }
    const reply = await bridge.dispatchRpc({ method: 'codes/serverRequests/respond', params })
    expect(reply).toEqual({ status: 200, body: { result: { ok: true } } })
    expect(JSON.parse((await request(bridge, 'server-requests/pending')).chunks[0])).toEqual({ data: [] })
    expect(await bridge.dispatchRpc({ method: 'codes/appServer/restart' })).toMatchObject({
      status: 200, body: { result: { ok: true, restartedAtIso: expect.any(String) } },
    })
    expect(bridge.getRuntimeId()).not.toBe(runtimeId)
  })
})

describe('durable Goal retry metadata on shared bridge', () => {
  const threadId = 'retry-thread'
  const error = { message: 'Model capacity unavailable', codexErrorInfo: 'serverOverloaded' }
  const goal = (status: string, updatedAt: number) => ({
    threadId, objective: 'Keep working', status, updatedAt, createdAt: 1,
    tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0,
  })
  const turn = (id: string, status: string) => ({
    id, status, rootTurnId: id, itemsView: 'notLoaded', items: [], ...(status === 'failed' ? { error } : {}),
  })

  async function setup(holdSuccessor = false) {
    const bridge = createBridge()
    const other = createBridge()
    await bridge.dispatchRpc({ method: 'thread/loaded/list' })
    const child = children[0]
    let rejectGoal = false
    const onGoalSet = vi.fn()
    child.stdin.on('data', chunk => {
      const { id, method, params } = JSON.parse(chunk.toString())
      if (method === 'thread/resume') child.send({ id, result: { thread: {
        id: threadId, path: join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions', 'retry.jsonl'), turns: [],
      } } })
      if (method === 'thread/fork') child.send({ id, result: { thread: { id: 'fork', turns: [] } } })
      if (method === 'thread/revert') child.send({ id, result: { thread: { id: threadId, turns: [] } } })
      if (method === 'thread/goal/set') {
        onGoalSet()
        if (rejectGoal) { child.send({ id, error: { code: -32603, message: 'resume rejected' } }); return }
        // Native work can run synchronously before its activation receipt.
        child.send({ method: 'turn/started', params: { threadId, turn: turn('B', 'inProgress') } })
        if (!holdSuccessor) child.send({ method: 'thread/goal/updated', params: { threadId, goal: goal('complete', 4), turnId: 'B' } })
        if (!holdSuccessor) child.send({ method: 'turn/completed', params: { threadId, turn: turn('B', 'completed') } })
        child.send({ id, result: { goal: goal('active', 3) } })
      }
      if (method === 'thread/read') child.send({ id, result: { thread: { id: params.threadId, turns: [], historyMode: 'legacy' } } })
      if (method === 'thread/turns/list') {
        const turns = params.threadId === 'fork' ? [] : [turn('B', 'completed'), turn('A', 'failed')]
          .map(value => ({ ...value, itemsView: params.itemsView ?? 'full' }))
        const offset = params.cursor === 'after-B' ? 1 : 0
        const data = turns.slice(offset, offset + params.limit)
        child.send({ id, result: { data, nextCursor: offset + data.length < turns.length ? 'after-B' : null } })
      }
    })
    await bridge.dispatchRpc({ method: 'thread/resume', params: { threadId } })
    const source = () => {
      child.send({ method: 'thread/goal/updated', params: { threadId, goal: goal('active', 1) } })
      child.send({ method: 'turn/started', params: { threadId, turn: turn('A', 'inProgress') } })
      child.send({ method: 'turn/completed', params: { threadId, turn: turn('A', 'failed') } })
      child.send({ method: 'thread/goal/updated', params: { threadId, goal: goal('blocked', 2), turnId: 'A' } })
    }
    const activate = () => bridge.dispatchRpc({ method: 'thread/goal/set', params: { threadId, origin: 'automatic', status: 'active' } })
    const page = (mode = '', method = 'thread/turn-page', selected = threadId) => bridge.dispatchRpc({
      method, params: { threadId: selected, ...(mode ? { mode } : {}), ...(method === 'thread/read' ? { includeTurns: true } : {}) },
    })
    return { bridge, other, child, source, activate, page, onGoalSet, reject: () => { rejectGoal = true } }
  }

  it('records once across clients, sends compact SSE after persistence, and decorates fresh pages', async () => {
    const f = await setup()
    const firstEvents = await request(f.bridge, 'events')
    const otherEvents = await request(f.other, 'events?projection=1')
    f.source()
    expect(await f.activate()).toMatchObject({ status: 200 })
    expect(await f.page()).toMatchObject({ status: 200, body: { result: {
      codesGoalRetryLinks: [{ failedTurnId: 'A', resumedTurnId: 'B' }],
    } } })
    expect(retryLinks.record).toHaveBeenCalledExactlyOnceWith(threadId, 'A', 'B')
    expect(retryTurnProvenance).toHaveBeenCalledExactlyOnceWith(
      join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions', 'retry.jsonl'), threadId, 'B',
      undefined,
    )
    for (const client of [firstEvents, otherEvents]) {
      const links = eventNotifications(client.chunks).filter(event => event.method === 'codes/thread/goalRetryLink')
      expect(links).toHaveLength(1)
      expect(links[0].params).toEqual({ threadId, failedTurnId: 'A', resumedTurnId: 'B' })
      expect(Buffer.byteLength(JSON.stringify(links[0]))).toBeLessThan(250)
    }
    const reads = f.child.methods.length
    const fresh = createBridge()
    expect(await fresh.dispatchRpc({ method: 'thread/turn-page', params: { threadId, beforeTurnId: 'B' } }))
      .toMatchObject({ status: 200, body: { result: { codesGoalRetryLinks: [{ failedTurnId: 'A', resumedTurnId: 'B' }] } } })
    expect(f.child.methods.slice(reads)).not.toContain('thread/goal/set')
    expect(f.child.methods.slice(reads)).not.toContain('turn/start')
  })

  it('shares proven active retry display and hands it to durability before clearing', async () => {
    retryStartProvenance.mockResolvedValue(true).mockResolvedValueOnce(false)
    const f = await setup(true)
    const first = await request(f.bridge, 'events')
    const second = await request(f.other, 'events?projection=1')
    f.source()
    expect(await f.activate()).toMatchObject({ status: 200 })
    const activity = { failedTurnId: 'A', resumedTurnId: 'B' }
    await vi.waitFor(() => expect(retryStartProvenance).toHaveBeenCalledOnce())
    expect(eventNotifications(first.chunks).filter(event => event.method === 'codes/thread/goalRetryActivity')).toEqual([])
    const rawInput = { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Synthetic private Goal fragment.' }],
      internal_chat_message_metadata_passthrough: { turn_id: 'B', content_item_kinds: ['goal.internal_context'],
        content_item_metadata: [{ provenance: { type: 'harness', hook: false } }] } }
    f.child.send({ method: 'rawResponseItem/completed', params: { threadId, turnId: 'B', item: rawInput } })
    await vi.waitFor(() => expect(eventNotifications(first.chunks).filter(event => event.method === 'codes/thread/goalRetryActivity'))
      .toMatchObject([{ params: { threadId, ...activity, active: true } }]))
    expect(retryStartProvenance).toHaveBeenCalledTimes(2)
    expect(eventNotifications(second.chunks).some(event => event.method === 'rawResponseItem/completed')).toBe(false)
    expect(second.chunks.join('')).not.toContain('Synthetic private Goal fragment.')
    expect(await f.page()).toMatchObject({ body: { result: { codesGoalRetryActivity: activity, codesGoalRetryLinks: [] } } })
    const fresh = createBridge()
    expect(await fresh.dispatchRpc({ method: 'thread/turn-page', params: { threadId } }))
      .toMatchObject({ body: { result: { codesGoalRetryActivity: activity } } })
    const methods = [...f.child.methods]
    f.child.send({ method: 'item/started', params: { threadId, turnId: 'B', item: { id: 'command', type: 'commandExecution' } } })
    await Promise.resolve()
    expect(f.child.methods).toEqual(methods)
    f.child.send({ method: 'thread/goal/updated', params: { threadId, goal: goal('complete', 4), turnId: 'B' } })
    f.child.send({ method: 'turn/completed', params: { threadId, turn: turn('B', 'completed') } })
    await f.page()
    for (const stream of [first, second]) {
      const transitions = eventNotifications(stream.chunks).filter(event => ['codes/thread/goalRetryActivity', 'codes/thread/goalRetryLink'].includes(event.method))
      expect(transitions.map(event => [event.method, (event.params as Record<string, unknown>).active])).toEqual([
        ['codes/thread/goalRetryActivity', true], ['codes/thread/goalRetryLink', undefined], ['codes/thread/goalRetryActivity', false],
      ])
    }
    expect(await f.page()).toMatchObject({ body: { result: { codesGoalRetryActivity: null, codesGoalRetryLinks: [activity] } } })
  })

  it('installs a scoped source watch before ordinary activation and confirms before any model output', async () => {
    const f = await setup(true)
    const path = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions', 'retry.jsonl')
    const checkpoint = { path, threadId, device: 1, inode: 2, offset: 300 }
    retryStartCheckpoint.mockResolvedValueOnce(checkpoint)
    retryStartProvenance.mockResolvedValueOnce(true)
    let source!: (turnId: string) => void
    const stop = vi.fn()
    retryStartWatch.mockImplementationOnce((captured, notify) => {
      expect(captured).toBe(checkpoint)
      expect(f.onGoalSet).not.toHaveBeenCalled()
      source = notify
      return stop
    })
    const browser = await request(f.bridge, 'events?projection=1')
    f.source()
    expect(await f.activate()).toMatchObject({ status: 200 })
    expect(retryStartWatch).toHaveBeenCalledExactlyOnceWith(checkpoint, expect.any(Function))
    expect(retryStartProvenance).not.toHaveBeenCalled()
    const pair = { failedTurnId: 'A', resumedTurnId: 'B' }
    expect(await f.page()).toMatchObject({ body: { result: { codesGoalRetryActivity: null, codesGoalRetryLinks: [] } } })
    source('B')
    await vi.waitFor(() => expect(eventNotifications(browser.chunks).filter(event => event.method === 'codes/thread/goalRetryActivity'))
      .toMatchObject([{ params: { threadId, ...pair, active: true } }]))
    expect(retryStartProvenance).toHaveBeenCalledExactlyOnceWith(path, threadId, 'B', checkpoint)
    expect(stop).toHaveBeenCalledOnce()
    expect(await f.page()).toMatchObject({ body: { result: { codesGoalRetryActivity: pair, codesGoalRetryLinks: [] } } })
    expect(f.child.methods).not.toContain('turn/start')
    const beforeOutput = eventNotifications(browser.chunks)
    expect(beforeOutput.some(event => event.method === 'rawResponseItem/completed')).toBe(false)
    expect(beforeOutput.some(event => event.method.startsWith('item/'))).toBe(false)
    f.child.send({ method: 'thread/goal/updated', params: { threadId, goal: goal('complete', 4), turnId: 'B' } })
    f.child.send({ method: 'turn/completed', params: { threadId, turn: turn('B', 'completed') } })
    await f.page()
    const transitions = eventNotifications(browser.chunks).filter(event => ['codes/thread/goalRetryActivity', 'codes/thread/goalRetryLink'].includes(event.method))
    expect(transitions.map(event => [event.method, (event.params as Record<string, unknown>).active])).toEqual([
      ['codes/thread/goalRetryActivity', true], ['codes/thread/goalRetryLink', undefined], ['codes/thread/goalRetryActivity', false],
    ])
    expect(stop).toHaveBeenCalledOnce()
  })

  it('keeps retry ownership on rollout discovery until an external turn starts', async () => {
    const fixture = await setup(true)
    retryStartProvenance.mockResolvedValue(true)
    const browser = await request(fixture.bridge, 'events')
    const [directory, , notify] = watchDirectory.mock.calls.at(-1)!
    const file = 'rollout-' + threadId + '.jsonl'
    const path = join(directory, file)
    const header = JSON.stringify({ type: 'session_meta', payload: { id: threadId } }) + '\n'
    files.set(path, header)
    notify('rename', file)
    await vi.advanceTimersByTimeAsync(160)
    expect(eventNotifications(browser.chunks)).toContainEqual(expect.objectContaining({
      method: 'codes/thread/activity', params: { threadId, turnId: '', status: { type: 'idle' }, newThread: true },
    }))

    fixture.source()
    expect(await fixture.activate()).toMatchObject({ status: 200 })
    const pair = { failedTurnId: 'A', resumedTurnId: 'B' }
    expect(await fixture.page()).toMatchObject({ body: { result: { codesGoalRetryActivity: pair } } })

    files.set(path, header + JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'external' } }) + '\n')
    notify('change', file)
    await vi.advanceTimersByTimeAsync(160)
    expect(eventNotifications(browser.chunks).filter(event => event.method === 'codes/thread/goalRetryActivity'))
      .toMatchObject([{ params: { ...pair, active: true } }, { params: { ...pair, active: false } }])
    expect(await fixture.page()).toMatchObject({ body: { result: { codesGoalRetryActivity: null, codesGoalRetryLinks: [] } } })
  })

  it('revokes a locally-owned active retry from existing tail mail without raw notifications or history RPC', async () => {
    const tracked = vi.spyOn(RuntimeTurns.prototype, 'isTracked').mockReturnValue(true)
    onTestFinished(() => tracked.mockRestore())
    const f = await setup(true)
    retryStartProvenance.mockResolvedValue(true)
    const browser = await request(f.bridge, 'events?projection=1')
    f.source()
    expect(await f.activate()).toMatchObject({ status: 200 })
    const pair = { failedTurnId: 'A', resumedTurnId: 'B' }
    await vi.waitFor(() => expect(eventNotifications(browser.chunks).filter(event => event.method === 'codes/thread/goalRetryActivity'))
      .toMatchObject([{ params: { threadId, ...pair, active: true } }]))
    const [directory, , notify] = watchDirectory.mock.calls.at(-1)!
    const file = 'rollout-' + threadId + '.jsonl'
    const path = join(directory, file)
    const start = JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'B' } }) + '\n'
    files.set(path, start)
    notify('rename', file)
    await vi.advanceTimersByTimeAsync(160)
    expect(await f.page()).toMatchObject({ body: { result: { codesGoalRetryActivity: pair } } })
    const before = [...f.child.methods]
    const mail = { type: 'response_item', payload: { type: 'agent_message',
      internal_chat_message_metadata_passthrough: { turn_id: 'B' },
      message: 'Synthetic private incoming Agent instruction.' } }
    files.set(path, start + JSON.stringify(mail) + '\n')
    notify('change', file)
    await vi.advanceTimersByTimeAsync(160)
    expect(f.child.methods).toEqual(before)
    expect(eventNotifications(browser.chunks).filter(event => event.method === 'codes/thread/goalRetryActivity'))
      .toMatchObject([{ params: { ...pair, active: true } }, { params: { ...pair, active: false } }])
    expect(browser.chunks.join('')).not.toContain('Synthetic private incoming Agent instruction.')
    expect(eventNotifications(browser.chunks).some(event => event.method === 'rawResponseItem/completed')).toBe(false)
    expect(await f.page()).toMatchObject({ body: { result: { codesGoalRetryActivity: null, codesGoalRetryLinks: [] } } })
  })

  it('does not decorate review/read snapshots or inherit metadata through forks', async () => {
    const f = await setup()
    f.source(); await f.activate(); await f.page()
    const normal = await f.page()
    expect(normal).toMatchObject({ body: { result: { codesGoalRetryLinks: expect.any(Array) } } })
    for (const reply of [await f.page('review'), await f.page('', 'thread/read')]) {
      expect(reply.status).toBe(200)
      if (reply.status === 200) expect(reply.body.result).not.toHaveProperty('codesGoalRetryLinks')
    }
    await f.bridge.dispatchRpc({ method: 'thread/fork', params: { threadId } })
    expect(await f.page('', 'thread/turn-page', 'fork')).toMatchObject({ body: { result: { codesGoalRetryLinks: [] } } })
  })

  it.each(['thread/revert', 'thread/delete'])('clears disk metadata after successful %s', async method => {
    const f = await setup()
    f.source(); await f.activate(); await f.page()
    expect(await f.bridge.dispatchRpc({ method, params: { threadId, turnId: 'B' } })).toMatchObject({ status: 200 })
    expect(retryLinks.clear).toHaveBeenCalledWith(threadId)
    expect(await f.page()).toMatchObject({ body: { result: { codesGoalRetryLinks: [] } } })
  })

  it('keeps original native failures when activation rejects', async () => {
    const f = await setup()
    f.source(); f.reject()
    expect(await f.activate()).toMatchObject({ status: 502 })
    expect(await f.page()).toMatchObject({ body: { result: { codesGoalRetryLinks: [] } } })
    expect(retryLinks.record).not.toHaveBeenCalled()
  })

  it('does not persist or publish a completed successor without confirmed native initial-input provenance', async () => {
    retryTurnProvenance.mockResolvedValueOnce(false)
    const f = await setup()
    const events = await request(f.bridge, 'events')
    f.source(); await f.activate()
    expect(await f.page()).toMatchObject({ body: { result: { codesGoalRetryLinks: [] } } })
    expect(retryTurnProvenance).toHaveBeenCalledOnce()
    expect(retryLinks.record).not.toHaveBeenCalled()
    expect(eventNotifications(events.chunks).filter(event => event.method === 'codes/thread/goalRetryLink')).toEqual([])
  })
})

describe('external turn changes', () => {
  const method = 'codes/thread/turnChanges'
  const ids = { threadId: 'live', turnId: 'current' }

  async function watchRollout() {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const stream = await request(bridge, 'events')
    const [directory, , notify] = watchDirectory.mock.calls.at(-1)!
    const file = 'rollout-live.jsonl'
    const path = join(directory, file)
    const append = async (...payloads: Record<string, unknown>[]) => {
      const rows = payloads.map(payload => JSON.stringify({ type: 'event_msg', payload }) + '\n')
      const previous = files.get(path)
      files.set(path, (previous ?? '') + rows.join(''))
      notify(previous === undefined ? 'rename' : 'change', file)
      await vi.advanceTimersByTimeAsync(160)
    }
    return { bridge, stream, append }
  }

  it('preserves delayed previous-turn items and drains external turn reads in order', async () => {
    const { bridge, stream, append } = await watchRollout()
    const projected = await request(bridge, 'events?projection=1&deferDiff=1&reuseText=2')
    const calls: Array<{ id: number; method: string; params: Record<string, unknown> }> = []
    children[0].stdin.on('data', chunk => calls.push(JSON.parse(chunk.toString())))
    const snapshot = { type: 'exec_command_begin', call_id: 'cmd' }
    await append({ type: 'task_started', turn_id: 'old' }, snapshot)
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    await append({ type: 'task_complete', turn_id: 'old' }, { type: 'task_started', turn_id: ids.turnId }, snapshot)
    expect(calls).toHaveLength(1)
    expect(calls[0].params).toMatchObject({ threadId: ids.threadId, turnId: 'old', itemIds: ['cmd'], deferImages: true, deferOutput: { commandExecution: true } })
    const item = { id: 'cmd', type: 'commandExecution', command: 'pwd', status: 'inProgress', rawReasoning: 'hidden' }
    children[0].send({ id: calls[0].id, result: { data: [{ threadId: ids.threadId, turnId: 'old', item: { ...item, command: 'old' } }] } })
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1].params).toMatchObject({ ...ids, itemIds: ['cmd'], deferImages: true, deferOutput: { commandExecution: true } })
    children[0].send({ id: calls[1].id, result: { data: [{ ...ids, item }] } })
    await vi.advanceTimersByTimeAsync(40)
    await append({ type: 'exec_command_output_delta', call_id: 'cmd', delta: 'x'.repeat(50_000) })
    expect(calls).toHaveLength(2)
    for (const client of [stream, projected]) {
      const events = eventNotifications(client.chunks).map(createSseNotificationDecoder())
      expect(events).not.toContain(null)
      const items = events.filter(event => event?.method.startsWith('item/'))
      expect(items[0]).toMatchObject({ method: 'item/started', params: { threadId: ids.threadId, turnId: 'old', item: { command: 'old' } } })
      expect(items[1]).toMatchObject({ method: 'item/started', params: { ...ids, item: { command: 'pwd' } } })
      for (const event of items.slice(2)) {
        expect(event).toMatchObject({ method: 'item/commandExecution/outputDelta', params: { ...ids, itemId: 'cmd' } })
      }
      expect(items.at(-1)).toMatchObject({ params: { outputDeferred: true } })
      expect(items.slice(1).map(event => (event?.params as { delta: string }).delta).join('')).toMatch(/^x{1,4096}$/u)
      expect(client.chunks.join('')).not.toMatch(/stale|hidden|itemsChanged/u)
    }
  })

  it('keeps consecutive external turn item reads queued when one append crosses turns', async () => {
    const { stream, append } = await watchRollout()
    const calls: Array<{ id: number; method: string; params: Record<string, unknown> }> = []
    children[0].stdin.on('data', chunk => calls.push(JSON.parse(chunk.toString())) )
    await append(
      { type: 'task_started', turn_id: 'turn-1' },
      { type: 'item_completed', turn_id: 'turn-1', item: { type: 'CommandExecution', id: 'first', status: 'completed' } },
    )
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    await append(
      { type: 'task_complete', turn_id: 'turn-1' },
      { type: 'task_started', turn_id: 'turn-2' },
      { type: 'item_completed', turn_id: 'turn-2', item: { type: 'CommandExecution', id: 'second', status: 'completed' } },
    )
    expect(calls).toHaveLength(1)
    expect(calls[0].params).toMatchObject({ threadId: ids.threadId, turnId: 'turn-1', itemIds: ['first'] })
    children[0].send({ id: calls[0].id, result: {
      data: [{ threadId: ids.threadId, turnId: 'turn-1', item: { id: 'first', type: 'commandExecution', status: 'completed' } }],
    } })
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1].params).toMatchObject({ threadId: ids.threadId, turnId: 'turn-2', itemIds: ['second'] })
    children[0].send({ id: calls[1].id, result: {
      data: [{ threadId: ids.threadId, turnId: 'turn-2', item: { id: 'second', type: 'commandExecution', status: 'completed' } }],
    } })
    await vi.advanceTimersByTimeAsync(100)
    const items = eventNotifications(stream.chunks).filter(event => event.method === 'item/completed')
    expect(items.map(event => [event.params.turnId, event.params.item.id])).toEqual([
      ['turn-1', 'first'], ['turn-2', 'second'],
    ])
  })

  it('does not replay streamed text when its next external snapshot arrives', async () => {
    const { stream, append } = await watchRollout()
    const snapshot = { type: 'agent_message', item_id: 'answer' }
    const answer = { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Hel', status: 'inProgress' }
    children[0].stdin.on('data', chunk => {
      const { id } = JSON.parse(chunk.toString())
      children[0].send({ id, result: { data: [{ ...ids, item: answer }] } })
    })
    await append({ type: 'task_started', turn_id: ids.turnId }, snapshot)
    answer.text += 'lo'
    await append({ type: 'agent_message_delta', item_id: answer.id, delta: 'lo' }, snapshot)
    answer.text += '!'
    await append(snapshot)
    answer.status = 'completed'
    await append(snapshot)
    expect(eventDeltas(stream.chunks)).toEqual(['lo', '!'])
    expect(eventNotifications(stream.chunks).map(event => event.method)).toEqual([
      'codes/thread/activity', 'item/started', 'item/agentMessage/delta', 'item/agentMessage/delta', 'item/completed',
    ])
    expect(eventNotifications(stream.chunks).at(-1)?.params.item).toEqual(answer)
  })

  it('orders external text around a delayed tool read across rollout appends', async () => {
    const { stream, append } = await watchRollout()
    const calls: number[] = []
    children[0].stdin.on('data', chunk => calls.push(JSON.parse(chunk.toString()).id))
    await append(
      { type: 'task_started', turn_id: ids.turnId },
      { type: 'agent_message_delta', item_id: 'before', delta: 'Checking' },
      { type: 'exec_command_begin', call_id: 'cmd' },
      { type: 'agent_message_delta', item_id: 'after', delta: 'Done' },
    )
    await append({ type: 'agent_message_delta', item_id: 'after', delta: '!' })
    expect(calls).toHaveLength(1)
    expect(eventDeltas(stream.chunks)).toEqual(['Checking'])
    const item = { id: 'cmd', type: 'commandExecution', command: 'pwd', status: 'inProgress' }
    children[0].send({ id: calls[0], result: { data: [{ ...ids, item }] } })
    await vi.advanceTimersByTimeAsync(100)
    const events = eventNotifications(stream.chunks).filter(event => event.method.startsWith('item/'))
    expect(events[0].params.delta).toBe('Checking')
    expect(events[1]).toMatchObject({ method: 'item/started', params: { ...ids, item } })
    expect(events.slice(2).map(event => event.params.delta).join('')).toBe('Done!')
  })

  it('retains queued text after a failed external read and reports only missing IDs from a partial response', async () => {
    const { stream, append } = await watchRollout()
    const calls: number[] = []
    children[0].stdin.on('data', chunk => calls.push(JSON.parse(chunk.toString()).id))
    await append({ type: 'task_started', turn_id: ids.turnId }, { type: 'exec_command_begin', call_id: 'missing' })
    await append(
      { type: 'agent_message_delta', item_id: 'answer', delta: 'Still here' },
      { type: 'exec_command_begin', call_id: 'present' },
      { type: 'exec_command_begin', call_id: 'delayed' },
    )
    children[0].send({ id: calls[0], error: { code: -32602, message: 'Item unavailable' } })
    await vi.advanceTimersByTimeAsync(100)
    expect(eventDeltas(stream.chunks)).toEqual(['Still here'])
    expect(calls).toHaveLength(2)
    const item = { id: 'present', type: 'commandExecution', command: 'pwd', status: 'inProgress' }
    children[0].send({ id: calls[1], result: { data: [{ ...ids, item }] } })
    await vi.advanceTimersByTimeAsync(100)
    const events = eventNotifications(stream.chunks)
    expect(events.filter(event => event.method === 'codes/thread/itemsChanged')).toMatchObject([
      { params: { ...ids, unresolved: true, itemIds: ['missing'] } },
      { params: { ...ids, unresolved: true, itemIds: ['delayed'] } },
    ])
    expect(events).toContainEqual(expect.objectContaining({ method: 'item/started', params: { ...ids, item } }))
  })

  it('rejects invalid requests before starting the CLI', async () => {
    const bridge = createBridge()
    for (const params of [
      undefined, {}, { ...ids, turnId: ' ' }, { ...ids, threadId: ' live' }, { ...ids, threadId: 42 }, { ...ids, afterItemId: null },
      { ...ids, refreshItemIds: 'call' }, { ...ids, refreshItemIds: ['call', 2] }, { ...ids, refreshItemIds: [' '] },
      { ...ids, refreshItemIds: Array.from({ length: 101 }, (_, index) => 'call-' + index) },
    ]) {
      expect(await bridge.dispatchRpc({ method, params })).toMatchObject({ status: 400, code: -32602 })
    }
    expect(children).toHaveLength(0)
  })

  it('projects only the refreshed and new public items in order, preserving the upstream cursor', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const calls: unknown[] = []
    const diff = '+hello\n'.repeat(34_000)
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
    const command = { type: 'commandExecution', id: 'older', status: 'completed', command: 'pwd', aggregatedOutput: null }
    const generation = { type: 'imageGeneration', id: 'draw', status: 'completed', fileId: 'opaque' }
    const answer = { type: 'agentMessage', id: 'text', text: 'Working', phase: 'commentary' }
    const hidden = { type: 'reasoning', text: 'private', content: ['private'], summary: ['private'] }
    const added = [
      { item: { id: 'user', type: 'userMessage', content: [
        hidden, { type: 'text', text: 'hello', rawResponseItem: hidden }, { type: 'image', url: png, reasoning: hidden },
      ] } },
      { item: { id: 'tool', type: 'commandExecution', aggregatedOutput: 'x'.repeat(10_000) } },
      { item: { ...generation, rawResponseItem: hidden } },
      { item: { id: 'raw', type: 'rawResponseItem', payload: 'private' } },
      { item: { id: 'edit', type: 'fileChange', changes: [{ path: 'file.ts', kind: { type: 'update' }, diff }] } },
      { item: { ...answer, id: 'internal', hidden: true, text: 'private' } },
      { item: { ...answer, rawReasoning: 'private' }, startedAtMs: 250, completedAtMs: null },
      { item: { ...answer, id: 'shown', text: 'Public', moderation: { moderated: true, display: { mode: 'show', version: 1 } } } },
      { item: { id: 'last', ...hidden } },
    ]
    children[0].stdin.on('data', chunk => {
      const call = JSON.parse(chunk.toString())
      calls.push(call)
      const rows = call.method === 'thread/items/list' ? added : [{ item: command, outputDeferred: true }]
      children[0].send({ id: call.id, result: { data: rows.map(row => ({ ...ids, ...row })) } })
    })
    const reply = await bridge.dispatchRpc({ method, params: { ...ids, afterItemId: 'anchor', refreshItemIds: ['older'] } })
    expect(calls).toMatchObject([
      { method: 'thread/items/list', params: { ...ids, cursor: { type: 'item', itemId: 'anchor' } } },
      { method: 'thread/items/read', params: { ...ids, itemIds: ['older'] } },
    ])
    if (reply.status !== 200) throw new Error(reply.body.error)
    expect(reply.body.result).toEqual({ ...ids, lastItemId: 'last', items: [
      { ...command, outputDeferred: true },
      { id: 'user', type: 'userMessage', content: [
        { type: 'text', text: 'hello' }, { type: 'image', url: expect.stringContaining('/codex-local-image?') },
      ] },
      { id: 'tool', type: 'commandExecution', aggregatedOutput: expect.stringMatching(/^x{1,4096}$/u), outputDeferred: true },
      generation,
      { id: 'edit', type: 'fileChange', changes: [expect.objectContaining({ diff: '', addedLineCount: 34_000, diffRef: expect.any(String) })] },
      { ...answer, startedAtMs: 250, completedAtMs: null },
      { ...answer, id: 'shown', text: 'Public' },
    ] })
  })

  it('projects only generated image references for the requested turn and owning item at index zero', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const image = (id: string) => ({ type: 'imageGeneration', id, status: 'completed' })
    const ref = { turnId: ids.turnId, itemId: 'draw', index: 0 }
    const items = [
      { ...image('draw'), imageRef: { ...ref, sourceKey: 'private', width: 800, extra: 'private' } },
      { ...image('another'), imageRef: ref },
      { ...image('stale'), imageRef: { ...ref, itemId: 'stale', turnId: 'older' } },
      { ...image('wrong-index'), imageRef: { ...ref, itemId: 'wrong-index', index: 1 } },
    ]
    children[0].stdin.on('data', chunk => {
      const call = JSON.parse(chunk.toString())
      children[0].send({ id: call.id, result: { data: items.map(item => ({ ...ids, item })) } })
    })
    const reply = await bridge.dispatchRpc({ method, params: ids })
    if (reply.status !== 200) throw new Error(reply.body.error)
    expect(reply.body.result).toEqual({ ...ids, lastItemId: 'wrong-index', items: [
      { ...image('draw'), imageRef: ref }, image('another'), image('stale'), image('wrong-index'),
    ] })
  })

  it('uses original user content positions and opaque source keys across pages, refreshes, exact reads and live events', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const ref = { turnId: ids.turnId, itemId: 'prompt', index: 3, sourceKey: 'client:1' }
    const text = { type: 'text', text: 'Compare' }
    const local = { type: 'localImage', path: '/fixture/local.png' }
    const item = { id: ref.itemId, type: 'userMessage', content: [
      local, text, { type: 'image', hidden: true, fileId: 'private' },
      { type: 'image', imageContentIndex: 71, imageRef: { ...ref, extra: 'private', width: 1 } },
      { type: 'reasoning', text: 'private' },
      { type: 'image', fileId: 'stored', imageContentIndex: 50 },
      { type: 'image', imageRef: { ...ref, index: 6, sourceKey: null } },
      { type: 'image', imageRef: { ...ref, index: 7, itemId: 'another' } },
      { type: 'image', imageRef: { ...ref, index: 8, turnId: 'older' }, fileId: 'private' },
      { type: 'image', imageRef: { ...ref, index: 97 }, imageContentIndex: 97 },
      { type: 'image', imageRef: { ...ref, index: 10, sourceKey: 1 } },
      { type: 'image', imageRef: null, fileId: 'private' },
    ] }
    const expected = { ...item, content: [
      local, text, { type: 'image', imageRef: ref, imageContentIndex: 3 },
      { type: 'image', fileId: 'stored', imageContentIndex: 5 },
      { type: 'image', imageRef: { turnId: ids.turnId, itemId: item.id, index: 6 }, imageContentIndex: 6 },
    ] }
    const calls: unknown[] = []
    child.stdin.on('data', chunk => {
      const { id, method, params } = JSON.parse(chunk.toString())
      calls.push({ method, params })
      const result = method === 'thread/read' ? { thread: { id: ids.threadId, historyMode: 'paginated' } }
        : method === 'thread/turns/list' ? { data: [{ id: ids.turnId, status: 'completed', itemsView: 'notLoaded', items: [] }] }
        : { data: params.cursor ? [] : [{ ...ids, item }] }
      child.send({ id, result })
    })
    const page = await bridge.dispatchRpc({ method: 'thread/turn-page', params: { threadId: ids.threadId } })
    const added = await bridge.dispatchRpc({ method, params: ids })
    const refreshed = await bridge.dispatchRpc({ method, params: { ...ids, afterItemId: 'anchor', refreshItemIds: [item.id] } })
    const exact = await bridge.dispatchRpc({ method: 'thread/items/read', params: { ...ids, itemIds: [item.id] } })
    const { chunks } = await request(bridge, 'events?projection=1')
    child.send({ method: 'item/completed', params: { ...ids, item } })
    await vi.advanceTimersByTimeAsync(100)
    const live = eventNotifications(chunks).map(createSseNotificationDecoder())
    expect(page).toMatchObject({ status: 200, body: { result: { thread: { turns: [{ items: [expected] }] } } } })
    for (const response of [added, refreshed]) expect(response).toMatchObject({ status: 200, body: { result: { items: [expected] } } })
    expect(exact).toMatchObject({ status: 200, body: { result: { data: [{ ...ids, item: expected }] } } })
    expect(live).toMatchObject([{ params: { item: expected } }])
    expect(JSON.stringify([page, added, refreshed, exact, live])).not.toMatch(/private|another|older|width|:97/)
    expect(calls).toMatchObject([
      { method: 'thread/read', params: { includeTurns: false } },
      { method: 'thread/turns/list', params: { itemsView: 'notLoaded' } },
      ...Array(3).fill({ method: 'thread/items/list', params: { deferImages: true } }),
      ...Array(2).fill({ method: 'thread/items/read', params: { deferImages: true, itemIds: [item.id] } }),
    ])
  })

  it('advances past a hidden tail without replacing the stored history snapshot', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const original = { thread: { id: ids.threadId, turns: [], status: { type: 'notLoaded' } } }
    const params = { threadId: ids.threadId, includeTurns: false }
    const read = { method: 'thread/read', params }
    let initial = true
    child.stdin.on('data', chunk => {
      const call = JSON.parse(chunk.toString())
      if (call.method === 'thread/read') {
        if (initial) child.send({ id: call.id, result: original })
        else child.send({ id: call.id, error: { message: 'Failed to read thread: rollout is empty' } })
        initial = false
        return
      }
      const data = ['hide', 'block'].map(mode => ({
        ...ids,
        item: { id: mode, type: 'agentMessage', text: 'private', moderation: { moderated: true, display: { mode, version: 1 } } },
      }))
      child.send({ id: call.id, result: { data: call.params.cursor ? [] : data } })
    })
    const before = await bridge.dispatchRpc(read)
    expect(before).toEqual({ status: 200, body: { result: original } })
    const empty = { status: 200, body: { result: { ...ids, items: [], lastItemId: 'block' } } }
    expect(await bridge.dispatchRpc({ method, params: ids })).toEqual(empty)
    expect(await bridge.dispatchRpc({ method, params: { ...ids, afterItemId: 'block' } })).toEqual(empty)
    expect(await bridge.dispatchRpc(read)).toEqual(before)
    expect(child.methods.slice(2)).toEqual(['thread/read', 'thread/items/list', 'thread/items/list', 'thread/read'])
  })
})

describe('subagent activity summary projection', () => {
  it('returns only latest-turn TUI counters and never forwards command output to the browser', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const calls: Array<{ method: string; params?: unknown }> = []
    child.stdin.on('data', (chunk) => {
      const request = JSON.parse(chunk.toString()) as { id: number; method: string; params?: unknown }
      calls.push({ method: request.method, params: request.params })
      if (request.method !== 'thread/turns/list') return
      child.send({
        id: request.id,
        result: { data: [{
          id: 'latest-child-turn',
          items: [
            { type: 'commandExecution', id: 'read', source: 'agent', status: 'completed', exitCode: 0,
              commandActions: [{ type: 'read', name: 'secrets.ts', path: '/private/secrets.ts' }],
              command: 'cat /private/secrets.ts', aggregatedOutput: 'SECRET_OUTPUT_MUST_NOT_ESCAPE' },
            { type: 'commandExecution', id: 'test', source: 'agent', status: 'completed', exitCode: 0,
              commandActions: [{ type: 'unknown', command: 'bun test' }],
              command: 'bun test', aggregatedOutput: 'RAW_TEST_OUTPUT_MUST_NOT_ESCAPE' },
            { type: 'commandExecution', id: 'failed', source: 'agent', status: 'failed', exitCode: 1,
              commandActions: [{ type: 'unknown', command: 'bun run' }] },
            { type: 'commandExecution', id: 'shell', source: 'userShell', status: 'completed', exitCode: 0,
              commandActions: [{ type: 'read', name: 'manual', path: '/manual' }] },
            { type: 'agentMessage', id: 'answer', text: 'PRIVATE_CHILD_ANSWER_MUST_NOT_ESCAPE' },
          ],
        }] },
      })
    })

    const reply = await bridge.dispatchRpc({
      method: 'codes/thread/subagentActivitySummary',
      params: { threadId: 'child-thread' },
    })
    expect(calls).toEqual([{
      method: 'thread/turns/list',
      params: {
        threadId: 'child-thread', limit: 1, sortDirection: 'desc', itemsView: 'summary', deferImages: true,
      },
    }])
    expect(reply).toEqual({ status: 200, body: { result: {
      turnId: 'latest-child-turn', callCount: 3, exploredCallCount: 1, ranCommandCount: 1,
    } } })
    expect(JSON.stringify(reply)).not.toMatch(/SECRET_OUTPUT|RAW_TEST_OUTPUT|PRIVATE_CHILD_ANSWER|secrets\.ts|bun test/u)
  })

  it('rejects invalid thread IDs before starting Codex', async () => {
    const bridge = createBridge()
    for (const params of [undefined, {}, { threadId: '' }, { threadId: ' child' }, { threadId: 4 }]) {
      expect(await bridge.dispatchRpc({ method: 'codes/thread/subagentActivitySummary', params }))
        .toMatchObject({ status: 400, code: -32602 })
    }
    expect(children).toHaveLength(0)
  })
})

describe('live tools in paged history', () => {
  async function openTurn(source: 'notification' | 'keeper' = 'notification') {
    keeperMode.enabled = source === 'keeper'
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const threadId = 'live'
    const turnId = 'current'
    const current = { id: turnId, items: [], status: 'inProgress', error: null as Record<string, unknown> | null, itemsView: 'notLoaded' }
    const older = { ...current, id: 'earlier', status: 'completed' }
    const rows: Array<{ item: Record<string, unknown>; outputDeferred?: boolean }> = [
      { item: { type: 'userMessage', id: 'question', content: [{ type: 'text', text: 'initial' }] } },
      { item: { type: 'agentMessage', id: 'before', phase: 'commentary', text: 'Checking.' } },
    ]
    const calls: unknown[] = []
    let deferItems: ((release: () => void) => void) | undefined
    child.stdin.on('data', chunk => {
      const { id, method, params } = JSON.parse(chunk.toString())
      calls.push({ method, params })
      const result = method === 'thread/read'
        ? { thread: { id: params.threadId, status: { type: 'active' }, historyMode: 'paginated', turns: [] } }
        : method === 'thread/turns/list'
          ? { data: [current, older], nextCursor: null }
          : method === 'thread/list'
            ? { data: [{ id: threadId, turns: [] }], nextCursor: null }
            : { data: params.turnId === turnId ? rows.map(row => ({ turnId, ...row })) : [], nextCursor: null }
      const send = () => child.send({ id, result })
      if (method === 'thread/items/list' && deferItems) {
        const hold = deferItems
        deferItems = undefined
        hold(send)
      } else send()
    })
    const emit = (method: string, item: Record<string, unknown>, source = turnId) =>
      child.send({ method, params: { threadId, turnId: source, item } })
    const turn = (method: string, id = turnId) => child.send({ method, params: { threadId, turn: { id } } })
    if (source === 'notification') turn('turn/started')
    async function pageTurn(options = {}) {
      const reply = await bridge.dispatchRpc({ method: 'thread/turn-page', params: { threadId, limit: 1, ...options } })
      if (reply.status !== 200) throw new Error(reply.body.error)
      const result = reply.body.result as { thread: { turns: {
        items: Record<string, unknown>[]
        error?: Record<string, unknown> | null
        codesRetryAttempts?: { atIso: string; error: { message: string } }[]
      }[] } }
      return result.thread.turns[0]
    }
    const page = async (options = {}) => (await pageTurn(options)).items
    const holdNextItems = () => new Promise<() => void>(resolve => { deferItems = resolve })
    return { bridge, calls, emit, page, pageTurn, rows, turn, current, holdNextItems }
  }

  const command = { type: 'commandExecution', id: 'call_0', command: 'sleep 1', status: 'inProgress', aggregatedOutput: null }
  const compaction = { type: 'contextCompaction', id: 'compact', startedAtMs: 100, completedAtMs: null }
  const generation = { type: 'imageGeneration', id: 'draw', status: 'inProgress', startedAtMs: 100 }

  it('replays same-millisecond retries once each with their SSE timestamps only on the settled conversation page', async () => {
    const { bridge, pageTurn, current, turn, calls, rows, emit } = await openTurn()
    const { chunks } = await request(bridge, 'events?projection=1')
    const times: string[] = []
    bridge.subscribeNotifications(event => { if (event.method === 'error') times.push(event.atIso) })
    const ids = { threadId: 'live', turnId: current.id }
    const error = { message: 'Reconnecting 1/5', additionalDetails: 'HTTP 503, request id xyz' }
    const nextError = { ...error, message: 'Reconnecting 2/5' }
    const atMs = Date.parse('2026-12-30T12:00:00.000Z')
    vi.setSystemTime(atMs)
    children[0].send({ method: 'error', params: { ...ids, willRetry: true, error } })
    children[0].send({ method: 'error', params: { ...ids, willRetry: true, error: nextError } })
    const causeTimes = [...times]
    children[0].send({ method: 'error', params: { ...ids, willRetry: true, error: { message: 'Reconnecting 3/5' } } })
    expect(times).toEqual([
      new Date(atMs).toISOString(),
      new Date(atMs + 1).toISOString(),
      new Date(atMs + 2).toISOString(),
    ])
    expect(eventNotifications(chunks).filter(event => event.method === 'error').map(event => event.atIso)).toEqual(times)
    expect(await pageTurn()).not.toHaveProperty('codesRetryAttempts')
    const steer = { type: 'userMessage', id: 'steer', content: [{ type: 'text', text: 'Continue' }] }
    emit('item/started', { ...steer, id: 'private', hidden: true })
    emit('item/started', steer)
    rows.push({ item: steer })
    current.status = 'completed'
    turn('turn/completed')
    calls.length = 0
    const page = await pageTurn({ deferDiff: true })
    expect(page.codesRetryAttempts).toEqual([
      { atIso: causeTimes[0], error, beforeItemId: steer.id },
      { atIso: causeTimes[1], error: nextError, beforeItemId: steer.id },
    ])
    expect(calls).toMatchObject([{ method: 'thread/read' }, { method: 'thread/turns/list' }, { method: 'thread/items/list' }])
    expect(await pageTurn()).toEqual(page)
    expect(await pageTurn({ mode: 'review' })).not.toHaveProperty('codesRetryAttempts')
    expect(await pageTurn({ beforeTurnId: current.id })).not.toHaveProperty('codesRetryAttempts')
    expect(await pageTurn({ threadId: 'other' })).not.toHaveProperty('codesRetryAttempts')
    const read = await bridge.dispatchRpc({ method: 'thread/read', params: { threadId: 'live', includeTurns: true } })
    expect(read.status).toBe(200)
    expect(JSON.stringify(read)).not.toContain('codesRetryAttempts')
    expect(await bridge.dispatchRpc({ method: 'thread/list' })).toEqual({
      status: 200, body: { result: { data: [{ id: 'live', turns: [] }], nextCursor: null } },
    })
  })

  it('replays only public retry causes on an older page, dropping them on revert and deletion', async () => {
    const { current, pageTurn } = await openTurn()
    const older = () => pageTurn({ beforeTurnId: current.id })
    const send = (error: object, extra = {}) => children[0].send({
      method: 'error', params: { threadId: 'live', turnId: 'earlier', willRetry: true, error, ...extra },
    })
    send({ message: 'Reconnecting 1/5' })
    send({ message: 'terminal' }, { willRetry: false })
    send({ message: 'private' }, { hidden: true })
    send({ message: 'private', hidden: true })
    send({ message: 'unrelated', threadId: 'other' })
    send({ message: 'no turn' }, { turnId: '' })
    const info = { responseStreamDisconnected: { httpStatusCode: 503 } }
    const retry = () => send({ message: 'disconnected', codexErrorInfo: info, rawResponse: 'private' })
    retry()
    expect((await older()).codesRetryAttempts).toEqual([{
      atIso: expect.any(String), error: { message: 'disconnected', codexErrorInfo: info },
    }])
    children[0].send({ method: 'thread/reverted', params: { threadId: 'live' } })
    expect(await older()).not.toHaveProperty('codesRetryAttempts')
    retry()
    expect((await older()).codesRetryAttempts).toHaveLength(1)
    children[0].send({ method: 'thread/deleted', params: { threadId: 'live' } })
    expect(await older()).not.toHaveProperty('codesRetryAttempts')
  })

  it('fills sparse failed turn details for a fresh paged-history reader', async () => {
    const { current, pageTurn } = await openTurn()
    const error = {
      message: 'Request failed',
      additionalDetails: 'HTTP 400, invalid_request_error, request id request-34',
      codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 400 } },
    }
    children[0].send({ method: 'error', params: { threadId: 'live', turnId: current.id, willRetry: false, error } })
    current.status = 'failed'
    current.error = { message: error.message }
    children[0].send({
      method: 'turn/completed',
      params: { threadId: 'live', turn: { id: current.id, status: 'failed', error: current.error, items: [] } },
    })

    const page = await pageTurn()
    expect(page.error).toEqual(error)
    expect(page).not.toHaveProperty('codesRetryAttempts')
  })

  it('bounds retry history by UTF-8 bytes while keeping the latest failure diagnostics', async () => {
    const { pageTurn, current, turn } = await openTurn()
    const details = '界'.repeat(3000)
    for (let i = 0; i < 40; i++) {
      const error = { message: 'failure ' + i, additionalDetails: details }
      children[0].send({ method: 'error', params: { threadId: 'live', turnId: current.id, willRetry: true, error } })
    }
    current.status = 'failed'
    turn('turn/completed')
    const { codesRetryAttempts } = await pageTurn()
    expect(codesRetryAttempts?.at(-1)?.error.message).toBe('failure 39')
    expect(Buffer.byteLength(JSON.stringify(codesRetryAttempts))).toBeLessThanOrEqual(32 * 1024)
  })

  it('reuses evicted reply bytes for a public partial answer on the same insertion', async () => {
    const { current, emit, page, rows } = await openTurn()
    emit('item/started', { id: 'old', type: 'agentMessage', phase: 'commentary', text: '字'.repeat(21845) })
    for (let i = 0; i < 159; i++) emit('item/started', { id: 'anchor-' + i, type: 'userMessage' })
    const reply = { id: 'recent', type: 'agentMessage', phase: 'partial_answer', text: '最新' }
    emit('item/started', { ...reply, rawReasoning: 'private' })
    emit('item/started', { ...reply, id: 'hidden', hidden: true })
    current.status = 'interrupted'
    children[0].send({ method: 'turn/completed', params: { threadId: 'live', turn: { id: current.id, status: current.status } } })
    expect(await page()).toEqual([...rows.map(row => row.item), reply])
  })

  it('never restores truncated replies or text after deletion, and keeps persisted moderation authoritative', async () => {
    const { current, emit, page, rows } = await openTurn()
    const ids = { threadId: 'live', turnId: 'current' }
    const send = (method: string, params: object) => children[0].send({ method, params: { ...ids, ...params } })
    const reply = { id: 'partial', type: 'agentMessage', phase: 'final_answer', text: 'Only public text' }
    emit('item/started', reply)
    emit('item/started', { ...reply, id: 'large', text: 'prefix' })
    send('item/agentMessage/delta', { itemId: 'large', delta: '字'.repeat(24000) })
    send('item/agentMessage/delta', { itemId: 'large', delta: 'suffix' })
    current.status = 'interrupted'
    send('turn/completed', { turn: { id: current.id, status: current.status } })
    const initial = rows.map(row => row.item)
    expect(await page()).toEqual([...initial, reply])
    rows.push({ item: { ...reply, hidden: true } })
    expect(await page()).toEqual(initial)
    rows.pop()
    send('thread/deleted', {})
    expect(await page()).toEqual(initial)
  })

  it.each([
    { deltas: [], result: 'Checking files' },
    { deltas: ['Check'], result: 'Checking files' },
    { deltas: ['Check', 'ing files!'], result: 'Checking files!' },
    { deltas: [' now'], result: 'Checking files now' },
    { deltas: ['Check', ' again'], result: 'Checking filesCheck again' },
  ])('restores the live text after a repeated start followed by $deltas', async ({ deltas, result }) => {
    const { current, emit, page } = await openTurn()
    const ids = { threadId: 'live', turnId: current.id }
    const reply = { id: 'partial', type: 'agentMessage', phase: 'commentary', text: '' }
    const send = (delta: string) => children[0].send({ method: 'item/agentMessage/delta', params: { ...ids, itemId: reply.id, delta } })
    emit('item/started', reply)
    send('Checking files')
    emit('item/started', reply)
    for (const delta of deltas) send(delta)
    current.status = 'interrupted'
    children[0].send({ method: 'turn/completed', params: { ...ids, turn: { id: current.id, status: current.status } } })
    expect((await page()).at(-1)).toEqual({ ...reply, text: result })
  })

  it('restores only missing public assistant text at its original position after an interrupted page reload', async () => {
    const { current, emit, page, rows, turn } = await openTurn()
    const ids = { threadId: 'live', turnId: 'current' }
    const send = (method: string, params: object) => children[0].send({ method, params: { ...ids, ...params } })
    const answer = { id: 'reply', type: 'agentMessage', phase: 'commentary', text: '' }
    const steer = { type: 'userMessage', id: 'steer', content: [{ type: 'text', text: 'Continue' }] }
    const initial = rows.map(row => row.item)
    const delta = (itemId: string, delta: string) => send('item/agentMessage/delta', { itemId, delta })
    emit('item/started', { ...answer, rawReasoning: 'private' })
    delta(answer.id, 'a'.repeat(42))
    emit('item/started', steer)
    rows.push({ item: steer })
    // Codex may restart this same item after steering. Keep its original
    // position, without concatenating a repeated stream onto itself.
    emit('item/started', answer)
    for (let i = 0; i < 420; i++) delta(answer.id, 'a')
    delta(answer.id, 'b')
    const after = { ...answer, id: 'after', phase: 'final_answer' }
    emit('item/started', after)
    delta(after.id, 'Next')
    for (const item of [{ hidden: true }, { moderation: { display: { mode: 'hide' } } }, { type: 'reasoning' }]) {
      emit('item/started', { ...answer, id: 'blocked', ...item })
      delta('blocked', 'private')
    }
    emit('item/started', { ...answer, id: 'finished' })
    delta('finished', 'private')
    emit('item/completed', { ...answer, id: 'finished', hidden: true })
    send('item/agentMessage/delta', { itemId: 'after', turnId: 'another', delta: 'private' })
    expect(await page()).toEqual([...initial, steer])
    current.status = 'interrupted'
    send('turn/completed', { turn: { id: current.id, status: current.status } })
    const expected = [...initial, { ...answer, text: 'a'.repeat(420) + 'b' }, steer, { ...after, text: 'Next' }]
    expect(await page()).toEqual(expected)
    expect(await page({ mode: 'review' })).toEqual([])
    turn('turn/started', 'subsequent')
    expect(await page()).toEqual(expected)
    rows.push({ item: { ...after, text: 'Authoritative' } })
    expect(await page()).toEqual([...expected.slice(0, -1), rows.at(-1)?.item])
    send('thread/reverted', {})
    expect(await page()).toEqual([...expected.slice(0, -1), rows.at(-1)?.item])
    current.id = 'a-different-interruption'
    expect(await page()).toEqual([])
    current.id = 'current'
    current.status = 'completed'
    expect(await page()).toEqual(rows.map(row => row.item))
  })

  it('saves an offline tool image once and restores it before the next user steer even if history still shows it running', async () => {
    const { bridge, emit, page, rows } = await openTurn()
    const start = { id: 'paint', type: 'dynamicToolCall', tool: 'imagegen', namespace: 'image_gen', status: 'inProgress' }
    const steer = { type: 'userMessage', id: 'steer', content: [{ type: 'text', text: 'New request' }] }
    const imageUrl = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='
    emit('item/started', start)
    emit('item/started', steer)
    emit('item/completed', { ...start, status: 'completed', contentItems: [{ type: 'inputImage', imageUrl }],
      extra: 'x'.repeat(1024 * 1024), arguments: { imageUrl }, rawResponse: imageUrl })
    await vi.advanceTimersByTimeAsync(1)
    expect(mediaDirectory).toHaveBeenCalledOnce()
    const replay = await request(bridge, 'thread-stream-events?threadId=live')
    const record = JSON.parse(replay.chunks[0]).events.at(-1).params.item
    expect(record).toMatchObject({ id: start.id, generatedImageUrls: [expect.stringContaining('generated-image-')] })
    expect(replay.chunks[0].length).toBeLessThan(2048)
    expect(replay.chunks[0]).not.toContain(imageUrl)
    rows.push({ item: { ...start, arguments: { imageUrl } } }, { item: steer })
    expect((await page()).slice(-2)).toEqual([record, steer])
    expect(mediaDirectory).toHaveBeenCalledOnce()
  })

  it('restores only the running image generation before a steer and defers to persisted images', async () => {
    const { emit, page, rows } = await openTurn()
    const follow = { type: 'userMessage', id: 'steer', startedAtMs: 200, content: [{ type: 'text', text: 'continue' }] }
    rows.splice(0, rows.length, { item: follow })
    const item = { type: 'imageGeneration', id: 'draw', status: 'in_progress', revisedPrompt: 'private', result: 'x'.repeat(150_000) }
    children[0].send({ method: 'item/started', params: { threadId: 'live', turnId: 'current', startedAtMs: 100, item } })
    emit('item/started', { ...item, id: 'other' }, 'earlier')
    expect(await page()).toEqual([generation, follow])
    expect(await page({ mode: 'review' })).toEqual([])
    const result = { type: 'imageView', id: 'draw', generatedImage: true, path: '/mock/dot.png' }
    rows.unshift({ item: result })
    expect(await page()).toEqual([result, follow])
    emit('item/completed', result)
    rows.shift()
    expect(await page()).toEqual([follow])
  })

  it('restores an image generation from keeper READY only while it is active', async () => {
    const { rows, page, emit, turn } = await openTurn('keeper')
    rows.length = 0
    const active = { threadId: 'live', turnId: 'current' }
    children[0].send({
      codesKeeper: 'ready', runtimeId: 'fixture-runtime', activeTurns: [active],
      activeTools: [
        { ...active, item: { ...generation, result: 'preview' } },
        { ...active, item: { ...generation, id: 'finished', status: 'completed' } },
        { ...active, turnId: 'other', item: { ...generation, id: 'stale' } },
      ],
    })
    expect(await page()).toEqual([generation])
    emit('item/completed', { ...generation, status: 'failed', failure: { message: 'stopped' } })
    expect(await page()).toEqual([])
    emit('item/started', { ...generation, id: 'second' })
    turn('turn/completed')
    expect(await page()).toEqual([])
  })

  it.each([
    ['error', { turnId: 'current', willRetry: false }],
    ['thread/status/changed', { status: { type: 'idle' } }],
    ['thread/status/changed', { status: { type: 'systemError' } }],
  ])('clears only pending generation on %s, tolerating retries and context compaction', async (method, params) => {
    const { emit, page, rows } = await openTurn()
    rows.length = 0
    emit('item/started', command)
    emit('item/started', generation)
    children[0].send({ method: 'error', params: { threadId: 'live', turnId: 'earlier', willRetry: false } })
    children[0].send({ method: 'error', params: { threadId: 'live', turnId: 'current', willRetry: true } })
    children[0].send({ method: 'thread/compacted', params: { threadId: 'live', turnId: 'current' } })
    expect(await page()).toEqual([command, generation])
    children[0].send({ method, params: { threadId: 'live', ...params } })
    expect(await page()).toEqual([command])
  })

  it('keeps public reasoning summaries and future tools but removes private history before sending a page', async () => {
    const { page, rows } = await openTurn()
    const initial = rows.map(row => row.item)
    const future = { type: 'futureTool', id: 'tool', result: { text: 'public result' } }
    const summary = { type: 'reasoning', id: 'progress', startedAtMs: 10, completedAtMs: null, summary: ['**Checking**'] }
    const publicText = { type: 'text', text: 'keep me', text_elements: [] }
    const user = { id: 'second-user', type: 'userMessage', content: [publicText] }
    const answer = { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'public answer' }
    const privateReason = { ...summary, content: ['private'], encryptedContent: 'private', summary: ['**Checking**', { text: 'private' }] }
    rows.push(
      { item: future },
      { item: { ...user, content: [{ ...publicText, rawResponseItem: 'private' }, privateReason] } },
      { item: { type: 'rawResponse', id: 'raw', payload: 'private' } },
      { item: { type: 'rawResponseItem', id: 'raw-item', item: 'private' } },
      { item: { ...answer, id: 'hidden', hidden: true, text: 'private' } },
      { item: { ...answer, rawReasoning: 'private' } },
      { item: privateReason },
    )
    expect(await page({ deferDiff: true })).toEqual([...initial, future, user, answer, summary])
  })

  it('retains a hidden tail cursor on initial, reconnected and completed pages without adding a reasoning marker', async () => {
    const { bridge, current, rows, turn } = await openTurn()
    const sleep = { type: 'sleep', id: 'wait', status: 'inProgress', completedAtMs: null }
    rows.splice(0, rows.length, { item: sleep })
    const payload = { method: 'thread/turn-page', params: { threadId: 'live', limit: 1, deferDiff: true } }
    for (const mode of ['hide', 'block']) {
      rows.push({ item: { type: 'agentMessage', id: mode, text: 'private', moderation: { display: { mode } } } })
      const reply = await bridge.dispatchRpc(payload)
      expect(reply).toMatchObject({ status: 200, body: { result: { thread: { turns: [{ items: [sleep], lastItemId: mode }] } } } })
      expect(JSON.stringify(reply)).not.toContain('private')
    }
    current.status = 'completed'
    turn('turn/completed')
    rows.shift()
    const expected = { thread: { turns: [{ id: 'current', status: 'completed', items: [], lastItemId: 'block' }] } }
    expect(await bridge.dispatchRpc(payload)).toMatchObject({ status: 200, body: { result: expected } })
    const http = await request(bridge, 'thread-turn-page?threadId=live&limit=1')
    expect(JSON.parse(http.chunks[0]).result).toMatchObject(expected)
  })

  it('negotiates deferred patches on history reads without changing raw pages or forwarding bridge flags', async () => {
    const { bridge, page, calls, rows } = await openTurn()
    const diff = '+file content\n'.repeat(24_000)
    const item = { type: 'fileChange', id: 'edit', status: 'completed', changes: [{ path: 'test.ts', kind: { type: 'update' }, diff }] }
    rows.push({ item })
    const deferred = await page({ deferDiff: true })
    const [change] = deferred.at(-1)?.changes as Array<{ diffRef: string }>
    expect(change).toMatchObject({ diff: '', diffRef: expect.any(String), addedLineCount: 24_000 })
    expect((await page()).at(-1)).toEqual(item)
    expect(JSON.stringify(calls)).not.toContain('deferDiff')

    const read = { method: 'codes/diff/read', params: { ref: change.diffRef, offset: diff.length - 13 } }
    expect(await bridge.dispatchRpc(read)).toMatchObject({ status: 200, body: { result: { text: diff.slice(-13), total: diff.length } } })
    expect(await bridge.dispatchRpc({ method: 'thread/delete', params: { threadId: 'live' } })).toMatchObject({ status: 200 })
    expect(await bridge.dispatchRpc(read)).toMatchObject({ status: 502, body: { error: expect.any(String) } })
    expect(children[0].methods).not.toContain('codes/diff/read')
  })

  it('keeps only the active compaction marker on refresh until its persisted result arrives', async () => {
    const { emit, page, rows, calls } = await openTurn()
    rows.length = 0
    emit('item/started', { ...compaction, summary: 'x'.repeat(150_000) })
    emit('item/started', { ...compaction, id: 'other' }, 'earlier')
    expect(await page()).toEqual([compaction])
    expect(calls).toHaveLength(3)
    expect(await page({ mode: 'review' })).toEqual([])
    expect(await page({ beforeTurnId: 'current' })).toEqual([])
    const completed = { ...compaction, completedAtMs: 150 }
    emit('item/completed', completed)
    expect(await page()).toEqual([])
    rows.push({ item: completed })
    expect(await page()).toEqual([completed])
  })

  it('restores a single active compaction from READY without a second start event', async () => {
    const { bridge, rows, page, calls, turn } = await openTurn('keeper')
    rows.length = 0
    const listener = vi.fn()
    bridge.subscribeNotifications(listener)
    const active = { threadId: 'live', turnId: 'current' }
    children[0].send({
      codesKeeper: 'ready', runtimeId: 'fixture-runtime', activeTurns: [active],
      activeTools: [
        { ...active, item: compaction },
        { ...active, item: { ...compaction, id: 'finished', completedAtMs: 150 } },
        { ...active, turnId: 'earlier', item: { ...compaction, id: 'wrong-turn' } },
      ],
    })
    expect(await page()).toEqual([compaction])
    expect(calls).toHaveLength(3)
    expect(listener).not.toHaveBeenCalled()
    turn('turn/completed')
    expect(await page()).toEqual([])
  })

  it.each([
    ['error', { turnId: 'current', willRetry: false }],
    ['thread/compacted', { turnId: 'current' }],
    ['thread/status/changed', { status: { type: 'idle' } }],
    ['thread/status/changed', { status: { type: 'systemError' } }],
  ])('clears a pending compaction on %s without removing unrelated tools', async (method, params) => {
    const { emit, page, rows } = await openTurn()
    rows.length = 0
    emit('item/started', command)
    emit('item/started', compaction)
    children[0].send({ method: 'error', params: { threadId: 'live', turnId: 'earlier', willRetry: false } })
    children[0].send({ method: 'error', params: { threadId: 'live', turnId: 'current', willRetry: true } })
    expect(await page()).toEqual([command, compaction])
    children[0].send({ method, params: { threadId: 'live', ...params } })
    expect(await page()).toEqual([command])
  })

  it('restores observed web actions on an active page without guessing the phase of other items', async () => {
    const { calls, emit, page, rows, turn } = await openTurn()
    const url = 'https://docs.example.test/guide?a=1#marker'
    const open = { id: 'open', type: 'webSearch', query: url, action: { type: 'openPage', url } }
    const find = { ...open, id: 'find', query: 'API', action: { type: 'findInPage', url, pattern: 'API' } }
    const search = { ...open, id: 'search', action: { type: 'search', query: url, queries: [url, 'other'] } }
    const follow = { type: 'userMessage', id: 'steer', content: [{ type: 'text', text: 'continue' }] }
    const sparse = { ...find, query: url, action: { type: 'findInPage', url: null, pattern: null } }
    rows.splice(0, rows.length, { item: sparse }, { item: { ...search, action: null } }, { item: follow },
      { item: { ...open, id: 'history-only' } })
    emit('item/started', { ...open, rawResponse: 'private', action: { ...open.action, extra: 'private' } })
    emit('item/started', find)
    emit('item/started', search)
    emit('item/started', follow)
    emit('item/completed', { ...search, action: { type: 'search', query: url, queries: null } })
    emit('item/started', search)
    expect(await page()).toEqual([
      { ...open, codesWebInProgress: true }, { ...find, query: url, codesWebInProgress: true }, search, follow, rows[3].item,
    ])
    expect(calls).toMatchObject([{ method: 'thread/read' }, { method: 'thread/turns/list' }, { method: 'thread/items/list' }])
    emit('item/completed', { ...open, action: null })
    emit('item/completed', sparse)
    expect(await page()).toEqual([open, { ...find, query: url }, search, follow, rows[3].item])
    // Both an explicit completion and a persisted correction can change the
    // action even when the search term is the exact same URL.
    emit('item/completed', { ...search, id: open.id })
    rows[0].item = { ...search, id: find.id }
    const shorter = { ...search, action: { ...search.action, queries: [url] } }
    emit('item/completed', shorter)
    expect((await page()).slice(0, 3)).toEqual([{ ...search, id: open.id }, rows[0].item, shorter])
    turn('turn/completed')
    expect(await page()).toEqual(rows.map(row => row.item))
  })

  it.each([
    { name: 'page URL', before: { type: 'openPage', url: 'https://example.test/a' },
      after: { type: 'openPage', url: 'https://example.test/b' } },
    { name: 'find URL and pattern', before: { type: 'findInPage', url: 'https://example.test/a', pattern: 'old' },
      after: { type: 'findInPage', url: 'https://example.test/b', pattern: 'new' } },
    { name: 'explicit URL search', before: { type: 'openPage', url: 'https://example.test/a' },
      after: { type: 'search', query: 'https://example.test/a', queries: null } },
  ])('retains a web completion correcting $name when an older explicit page returns late', async ({ before, after }) => {
    const { calls, emit, page, rows, holdNextItems } = await openTurn()
    const start = { id: 'web', type: 'webSearch', query: 'old display', action: before }
    const completed = { ...start, query: 'new display', action: after }
    rows.splice(0, rows.length, { item: start })
    emit('item/started', start)
    const held = holdNextItems()
    const pending = page()
    const release = await held
    emit('item/completed', completed)
    release()
    expect(await pending).toEqual([completed])
    // A newly opened reader still sees the lagging stored action after the
    // completion; knowing that action is superseded prevents another rollback.
    expect(await page()).toEqual([completed])
    expect(calls).toHaveLength(6)
    expect(JSON.stringify(await page())).not.toMatch(/supersededWebActions|webReadSequence/u)
    const corrected = { ...start, query: 'later saved display',
      action: { type: 'findInPage', url: 'https://example.test/c', pattern: 'saved correction' } }
    rows[0].item = corrected
    expect(await page()).toEqual([corrected])
    // Once a later authoritative read corrects the item, a storage replay of
    // the earlier SSE value is obsolete too.
    rows[0].item = completed
    expect(await page()).toEqual([corrected])
  })

  it.each([
    { name: 'missing find pattern',
      before: { type: 'findInPage', url: 'https://example.test/a', pattern: null },
      after: { type: 'findInPage', url: 'https://example.test/b', pattern: 'new match' } },
    { name: 'missing find URL',
      before: { type: 'findInPage', url: null, pattern: 'old match' },
      after: { type: 'findInPage', url: 'https://example.test/b', pattern: 'new match' } },
    { name: 'sparse search list',
      before: { type: 'search', query: 'old term', queries: null },
      after: { type: 'search', query: 'new term', queries: ['new term', 'new supplement'] } },
  ])('recognizes the raw superseded action with $name on the first read after completion', async ({ before, after }) => {
    const { calls, emit, page, rows } = await openTurn()
    const start = { id: 'web', type: 'webSearch', query: 'old display', action: before }
    const completed = { ...start, query: 'new display', action: after }
    rows.splice(0, rows.length, { item: start })
    emit('item/started', start)
    emit('item/completed', completed)
    // No read was started before completion: only obsolete-action evidence
    // can reject this saved sparse action, not the in-flight read guard.
    expect(await page()).toEqual([completed])
    expect(calls).toHaveLength(3)
    expect(await page()).toEqual([completed])
    const correction = { ...completed, query: 'later saved display',
      action: { type: 'findInPage', url: 'https://example.test/c', pattern: 'later saved match' } }
    rows[0].item = correction
    expect(await page()).toEqual([correction])
  })

  it('rejects an unseen saved action with an explicitly older completion on a fresh read', async () => {
    const { calls, emit, page, rows } = await openTurn()
    const old = { id: 'web', type: 'webSearch', query: 'old saved display', completedAtMs: 100,
      action: { type: 'openPage', url: 'https://example.test/a' } }
    const completed = { ...old, query: 'observed completion', completedAtMs: 200,
      action: { type: 'openPage', url: 'https://example.test/b' } }
    rows.splice(0, rows.length, { item: old })
    // Completion-only delivery: the old action was never captured or read.
    emit('item/completed', completed)
    expect(await page()).toEqual([completed])
    expect(calls).toHaveLength(3)
    expect(await page()).toEqual([completed])
    // A new completion timestamp can deliberately restore the old address.
    const corrected = { ...old, query: 'new saved correction', completedAtMs: 300 }
    rows[0].item = corrected
    expect(await page()).toEqual([corrected])
    rows[0].item = completed
    expect(await page()).toEqual([corrected])
  })

  it('keeps a completion over an in-flight saved target that was never observed in notifications', async () => {
    const { emit, page, rows, holdNextItems } = await openTurn()
    const initial = { id: 'web', type: 'webSearch', query: 'initial',
      action: { type: 'openPage', url: 'https://example.test/initial' } }
    const unobserved = { ...initial, query: 'stored',
      action: { type: 'findInPage', url: 'https://example.test/stored', pattern: 'stale' } }
    const completed = { ...initial, query: 'completed',
      action: { type: 'search', query: 'https://example.test/initial', queries: null } }
    rows.splice(0, rows.length, { item: unobserved })
    emit('item/started', initial)
    const held = holdNextItems()
    const pending = page()
    const release = await held
    emit('item/completed', completed)
    release()
    expect(await pending).toEqual([completed])
    expect(await page()).toEqual([completed])
  })

  it('uses read order for concurrent web snapshots and permits an explicitly newer saved completion', async () => {
    const { emit, page, rows, holdNextItems } = await openTurn()
    const initial = { id: 'web', type: 'webSearch', query: 'a', completedAtMs: 100,
      action: { type: 'openPage', url: 'https://example.test/a' } }
    rows.splice(0, rows.length, { item: initial })
    emit('item/completed', initial)
    const held = holdNextItems()
    const oldPage = page()
    const release = await held
    const corrected = { ...initial, query: 'b', completedAtMs: 200,
      action: { type: 'openPage', url: 'https://example.test/b' } }
    rows[0].item = corrected
    expect(await page()).toEqual([corrected])
    release()
    expect(await oldPage).toEqual([corrected])
    // Timestamp evidence can intentionally return to an old target; the
    // action fingerprint alone must not lock out a newer persisted completion.
    const returned = { ...initial, completedAtMs: 300 }
    rows[0].item = returned
    expect(await page()).toEqual([returned])
  })

  it('only replays bounded, visible web activity for the active turn', async () => {
    const { emit, page, rows, current } = await openTurn()
    const item = { type: 'webSearch', id: 'active', query: 'docs', action: null }
    rows.length = 0
    emit('item/started', { ...item, id: 'stale' }, 'earlier')
    emit('item/started', { ...item, id: 'hidden', hidden: true })
    emit('item/started', { ...item, id: 'foreign', threadId: 'other' })
    emit('item/started', { ...item, id: 'oversize', query: '字'.repeat(50_000) })
    emit('item/started', item)
    expect(await page()).toEqual([{ ...item, codesWebInProgress: true }])
    expect(await page({ mode: 'review' })).toEqual([])
    expect(await page({ beforeTurnId: current.id })).toEqual([])
    current.status = 'completed'
    expect(await page()).toEqual([])
    current.status = 'inProgress'
    children[0].send({ method: 'error', params: { threadId: 'live', turnId: current.id, willRetry: false } })
    expect(await page()).toEqual([])
  })

  it('retains a running command across a refresh and yields to its persisted deferred result before a steer', async () => {
    const { calls, emit, page, rows } = await openTurn()
    emit('item/started', command)
    expect(await page()).toEqual([rows[0].item, rows[1].item, command])
    expect(calls).toMatchObject([
      { method: 'thread/read', params: { includeTurns: false } },
      { method: 'thread/turns/list', params: { itemsView: 'notLoaded' } },
      { method: 'thread/items/list', params: { turnId: 'current', deferOutput: { commandExecution: true } } },
    ])
    const completed = { ...command, status: 'completed', exitCode: 0 }
    emit('item/completed', { ...completed, aggregatedOutput: 'x'.repeat(50_000) })
    emit('item/started', command)
    const updated = await page()
    expect(updated).toHaveLength(3)
    expect(updated[2]).toMatchObject({ id: command.id, status: 'completed', outputDeferred: true })
    expect(String(updated[2].aggregatedOutput).length).toBeLessThanOrEqual(4096)
    const follow = { type: 'userMessage', id: 'steer', content: [{ type: 'text', text: 'follow up' }] }
    rows.push({ item: completed, outputDeferred: true }, { item: follow })
    expect(await page()).toEqual([rows[0].item, rows[1].item, { ...completed, outputDeferred: true }, follow])
  })

  it('limits persisted results without dropping a live-only result before a steer, and can read an older result back', async () => {
    const { bridge, emit, page, rows } = await openTurn()
    const live = { ...command, status: 'completed', aggregatedOutput: 'not in history yet' }
    const steer = { type: 'userMessage', id: 'steer', content: [{ type: 'text', text: 'continue' }] }
    const first = { type: 'functionCallOutput', id: 'first', output: 'first complete output' }
    emit('item/completed', { ...live, rawResponse: 'private' })
    emit('item/started', steer)
    rows.push({ item: steer }, { item: first })
    for (let i = 0; i < 20; i++) rows.push({ item: { type: 'functionCallOutput', id: 'out-' + i, output: 'x'.repeat(4095) } })
    expect((await page()).slice(2, 5)).toEqual([live, steer, { ...first, output: '', outputDeferred: true }])
    const exact = await bridge.dispatchRpc({ method: 'thread/items/read', params: {
      threadId: 'live', turnId: 'current', itemIds: ['first'],
    } })
    expect(exact).toMatchObject({ status: 200, body: { result: { data: [{ turnId: 'current', item: first }] } } })
  })

  it('keeps parallel calls in start order while snapshots lag, without copying attachments or other turns', async () => {
    const { emit, page, rows, current, turn } = await openTurn()
    const parallel = { ...command, id: 'parallel' }
    emit('item/started', command)
    emit('item/started', parallel)
    emit('item/completed', { ...command, status: 'completed' })
    emit('item/started', { type: 'userMessage', id: 'file', content: [{ type: 'image', url: 'data:image/png;base64,xxx' }] })
    emit('item/started', { ...command, id: 'previous' }, 'earlier')
    const ids = async (options = {}) => (await page(options)).map(row => row.id)
    expect(await ids()).toEqual(['question', 'before', 'call_0', 'parallel'])
    rows.push({ item: { ...parallel, status: 'completed' } })
    expect(await ids()).toEqual(['question', 'before', 'call_0', 'parallel'])
    expect(await ids({ mode: 'review' })).toEqual([])
    expect(await ids({ beforeTurnId: 'current' })).toEqual([])
    current.status = 'interrupted'
    expect(await ids()).toEqual(['question', 'before', 'parallel'])
    current.status = 'inProgress'
    turn('turn/completed')
    expect(await ids()).toEqual(['question', 'before', 'parallel'])
  })

  it('updates a stale execution snapshot in place and anchors missing tools ahead of a newer steer', async () => {
    const { emit, rows, page } = await openTurn()
    const running = { ...command, startedAtMs: 20 }
    const tool = { id: 'mcp', type: 'mcpToolCall', server: 'local', tool: 'search', status: 'inProgress', startedAtMs: 21 }
    const follow = { type: 'userMessage', id: 'steer', startedAtMs: 25, content: [{ type: 'text', text: 'continue' }] }
    rows.push({ item: running }, { item: follow })
    emit('item/completed', { ...running, status: 'completed', exitCode: 0 }, 'earlier')
    emit('item/started', running)
    emit('item/started', tool)
    emit('item/started', { ...tool, id: 'large', arguments: { image: 'x'.repeat(140_000) } })
    const completed = { ...running, status: 'completed', exitCode: 0, aggregatedOutput: 'done' }
    emit('item/completed', completed)
    expect(await page()).toEqual([rows[0].item, rows[1].item, completed, tool, follow])

    // A revert event can beat an old in-flight history page back to the UI.
    children[0].send({ method: 'thread/reverted', params: { threadId: 'live' } })
    expect(await page()).toEqual(rows.map(row => row.item))
  })

  it('restores untimed tools between commentary and steering messages while item history lags', async () => {
    const { emit, page, rows } = await openTurn()
    const mcp = { type: 'mcpToolCall', id: 'inspect', server: 'local', tool: 'inspect', status: 'inProgress' }
    const failed = { ...mcp, status: 'failed', error: { message: 'Unavailable' } }
    const after = { type: 'agentMessage', id: 'after', phase: 'commentary', text: 'Trying another tool.' }
    const dynamic = { type: 'dynamicToolCall', id: 'check', tool: 'check', status: 'inProgress' }
    const follow = { type: 'userMessage', id: 'steer', content: [{ type: 'text', text: 'Continue' }] }
    emit('item/started', mcp)
    emit('item/started', { ...after, text: '' })
    emit('item/completed', failed)
    emit('item/completed', after)
    emit('item/started', dynamic)
    emit('item/started', follow)
    emit('item/completed', follow)

    const initial = rows.map(row => row.item)
    rows.push({ item: after }, { item: follow })
    expect(await page()).toEqual([...initial, failed, after, dynamic, follow])
    rows.splice(2, 0, { item: failed })
    expect(await page()).toEqual([...initial, failed, after, dynamic, follow])
  })
})

describe('keeper handoff before browser subscription', () => {
  beforeEach(() => { keeperMode.enabled = true })

  function attach(runtimeId = 'same-runtime') {
    children[0].send({ codesKeeper: 'ready', runtimeId, activeTurns: [
      { threadId: 'live', turnId: 'turn' }, { threadId: 'other', turnId: 'elsewhere' },
    ] })
  }

  it('retains only unfinished assistant deltas when a background RPC attaches before concurrent SSE clients', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    attach()
    const child = children[0]
    const ids = { threadId: 'live', turnId: 'turn' }
    child.send({ method: 'item/reasoning/textDelta', params: { ...ids, itemId: 'reasoning', delta: 'private' } })
    child.send({ method: 'item/agentMessage/delta', params: { ...ids, turnId: 'stale', itemId: 'answer', delta: 'stale' } })
    child.send({ method: 'item/commandExecution/outputDelta', params: { ...ids, itemId: 'cmd', delta: 'bulk output' } })
    child.send({ method: 'item/agentMessage/delta', params: { ...ids, itemId: 'before', delta: 'persisted' } })
    child.send({ method: 'item/completed', params: { ...ids, item: { id: 'before', type: 'agentMessage', text: 'persisted' } } })
    child.send({ method: 'item/agentMessage/delta', params: { ...ids, itemId: 'answer', phase: 'commentary', delta: 'kept', extra: 'not for replay' } })
    sendAgentDelta(' early')
    child.send({ id: 707, method: 'item/commandExecution/requestApproval', params: { ...ids, command: 'approval' } })
    const subscriptions = [request(bridge, 'events?projection=1'), request(bridge, 'events')]
    sendAgentDelta(' live')
    const streams = await Promise.all(subscriptions)
    vi.advanceTimersByTime(32)
    for (const { chunks } of streams) {
      expect(chunks[0]).toContain('event: ready')
      expect(chunks[0]).toContain('same-runtime')
      expect(eventDeltas(chunks).join('')).toBe('kept early live')
      expect(eventNotifications(chunks)[0].params).toEqual({ ...ids, itemId: 'answer', phase: 'commentary', delta: 'kept' })
      expect(chunks.join('')).not.toMatch(/private|persisted|stale|bulk output|approval|not for replay/u)
    }
    expect(await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })).toMatchObject({
      body: { result: { data: [{ id: 707, runtimeId: 'same-runtime' }] } },
    })
    const later = await request(bridge, 'events?projection=1')
    vi.advanceTimersByTime(32)
    expect(eventDeltas(later.chunks)).toEqual([])
    expect(child.methods).toEqual(['initialize', 'initialized'])
  })

  it('streams once when the SSE subscription itself attaches to the keeper', async () => {
    const bridge = createBridge()
    const opening = request(bridge, 'events?projection=1')
    attach()
    sendAgentDelta('in handshake')
    const first = await opening
    first.response.emit('close')
    const next = await request(bridge, 'events?projection=1')
    vi.advanceTimersByTime(32)
    expect(eventDeltas(first.chunks)).toEqual(['in handshake'])
    expect(eventDeltas(next.chunks)).toEqual([])
  })

  it('keeps the handoff ahead of live traffic if READY is backpressured', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    attach()
    sendAgentDelta('early')
    const writeResult = vi.fn(() => true).mockReturnValueOnce(false)
    const opening = request(bridge, 'events?projection=1', undefined, { writeResult })
    sendAgentDelta(' while opening')
    const { response, chunks } = await opening
    sendAgentDelta(' after ready')
    vi.advanceTimersByTime(32)
    expect(chunks).toHaveLength(1)
    response.emit('drain')
    expect(eventDeltas(chunks).join('')).toBe('early while opening after ready')
  })

  it('retries the handoff once if the connection closes before READY drains', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    attach()
    sendAgentDelta('early')
    const opening = request(bridge, 'events?projection=1', undefined, { writeResult: () => false })
    sendAgentDelta(' while opening')
    const first = await opening
    sendAgentDelta(' after ready')
    vi.advanceTimersByTime(32)
    expect(first.chunks).toHaveLength(1)
    expect(first.chunks[0]).toContain('event: ready')
    first.response.emit('close')

    const retry = await request(bridge, 'events?projection=1')
    vi.advanceTimersByTime(32)
    expect(eventDeltas(retry.chunks).join('')).toBe('early while opening after ready')
    retry.response.emit('close')
    const later = await request(bridge, 'events?projection=1')
    vi.advanceTimersByTime(32)
    expect(eventDeltas(later.chunks)).toEqual([])
  })

  it('drops an overflowing turn instead of joining a truncated suffix to previous text', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    attach()
    sendAgentDelta('prefix')
    sendAgentDelta('界'.repeat(22_000))
    sendAgentDelta('suffix')
    children[0].send({ method: 'item/agentMessage/delta', params: { threadId: 'other', turnId: 'elsewhere', itemId: 'answer', delta: 'unrelated' } })
    const { chunks } = await request(bridge, 'events?projection=1')
    vi.advanceTimersByTime(32)
    expect(eventDeltas(chunks)).toEqual(['unrelated'])
  })

  it('discards obsolete handoff text before forwarding the latest runtime and active items', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    attach('prior')
    sendAgentDelta('previous runtime')
    attach('latest')
    sendAgentDelta('obsolete')
    children[0].send({ method: 'turn/completed', params: { threadId: 'live', turn: { id: 'turn' } } })
    children[0].send({ method: 'item/agentMessage/delta', params: { threadId: 'other', turnId: 'elsewhere', itemId: 'answer', delta: 'kept' } })
    const { chunks } = await request(bridge, 'events?projection=1')
    vi.advanceTimersByTime(32)
    expect(eventDeltas(chunks)).toEqual(['kept'])
    expect(chunks[0]).toContain('latest')
  })
})

describe('keeper active tool recovery', () => {
  it('hydrates a matching READY tool into page merging without emitting or requesting extra RPCs', async () => {
    keeperMode.enabled = true
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const calls: string[] = []
    child.stdin.on('data', chunk => {
      const { id, method, params } = JSON.parse(chunk.toString())
      if (method === 'initialize' || method === 'initialized') return
      calls.push(method)
      if (method === 'thread/read') {
        child.send({ id, result: { thread: { id: 'live', historyMode: 'paginated', turns: [] } } })
      } else if (method === 'thread/turns/list') {
        child.send({ id, result: { data: [{ id: 'current', items: [], status: 'inProgress', itemsView: params.itemsView }], nextCursor: null } })
      } else if (method === 'thread/items/list') {
        child.send({ id, result: { threadId: 'live', data: [], nextCursor: null } })
      }
    })
    const listener = vi.fn()
    bridge.subscribeNotifications(listener)
    const tool = { id: 'restored-command', type: 'commandExecution', status: 'inProgress', command: 'sleep 1', startedAtMs: 42 }
    child.send({
      codesKeeper: 'ready', runtimeId: 'fixture-runtime',
      activeTurns: [{ threadId: 'live', turnId: 'current' }, { threadId: 'other', turnId: 'other-turn' }],
      activeTools: [
        { threadId: 'live', turnId: 'current', item: tool },
        { threadId: 'live', turnId: 'old-turn', item: { ...tool, id: 'wrong-turn' } },
        { threadId: 'other', turnId: 'other-turn', item: { ...tool, id: 'other-thread' } },
        { threadId: 'live', turnId: 'current', item: { ...tool, id: 'too-large', command: '🧪'.repeat(512) } },
      ],
    })

    const page = await bridge.dispatchRpc({ method: 'thread/turn-page', params: { threadId: 'live', limit: 1 } })
    expect(page).toMatchObject({ status: 200, body: { result: { thread: { turns: [{ items: [
      tool,
      { id: 'too-large', type: 'commandExecution', status: 'inProgress', startedAtMs: 42 },
    ] }] } } } })
    expect(calls).toEqual(['thread/read', 'thread/turns/list', 'thread/items/list'])
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('thread page token usage', () => {
  function tokenCount(last: number | null) {
    const breakdown = { input_tokens: 3, cached_input_tokens: 1, output_tokens: 2, reasoning_output_tokens: 1 }
    const info = last === null ? null : {
      model_context_window: 200_000,
      total_token_usage: { ...breakdown, total_tokens: 140_000 },
      last_token_usage: { ...breakdown, total_tokens: last },
    }
    return JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info } }) + '\n'
  }

  async function setupPages() {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const calls: unknown[] = []
    const turns = ['newer', 'older'].map(id => ({ id, items: [], status: 'completed' }))
    child.stdin.on('data', chunk => {
      const { id, method, params } = JSON.parse(chunk.toString())
      const threadId = params.threadId
      calls.push({ method, params })
      const start = Number(params.cursor) || 0
      const result = method === 'thread/read'
        ? {
            thread: { id: threadId, historyMode: 'legacy', path: '/' + threadId, turns: [] },
            ...(threadId === 'upstream' ? { tokenUsage: { modelContextWindow: 400_000 } } : {}),
          }
        : {
            data: turns.slice(start, start + params.limit),
            nextCursor: start + params.limit < turns.length ? String(start + params.limit) : null,
          }
      child.send({ id, result })
    })
    async function page(threadId: string, options = {}) {
      const reply = await bridge.dispatchRpc({ method: 'thread/turn-page', params: { threadId, limit: 1, ...options } })
      if (reply.status !== 200) throw new Error(reply.body.error)
      return reply.body.result
    }
    return { page, calls }
  }

  it('adds the latest valid count to the newest page without requesting extra RPCs or changing older pages', async () => {
    const { page, calls } = await setupPages()
    files.set('/latest', tokenCount(324) + tokenCount(14_000) + tokenCount(null) + '{"type":')
    expect(await page('latest')).toMatchObject({
      threadTurnStartIndex: 1, hasMoreOlder: true,
      tokenUsage: {
        modelContextWindow: 200_000,
        total: { totalTokens: 140_000 },
        last: { totalTokens: 14_000, inputTokens: 3, cachedInputTokens: 1, outputTokens: 2, reasoningOutputTokens: 1 },
      },
    })
    expect(calls).toMatchObject([
      { method: 'thread/read', params: { includeTurns: false } },
      { method: 'thread/turns/list', params: { itemsView: 'notLoaded' } },
      { method: 'thread/turns/list', params: { itemsView: 'full', limit: 1 } },
    ])
    const older = await page('latest', { beforeTurnId: 'newer' })
    expect(older).toMatchObject({ threadTurnStartIndex: 0, hasMoreOlder: false })
    expect(older).not.toHaveProperty('tokenUsage')
    expect(await page('latest', { mode: 'review' })).not.toHaveProperty('tokenUsage')
  })

  it('isolates cached usage by session and respects upstream values and rollbacks', async () => {
    const { page } = await setupPages()
    files.set('/first', tokenCount(810) + ' '.repeat(17_000) + '\n')
    files.set('/second', tokenCount(0))
    files.set('/empty', tokenCount(null))
    files.set('/upstream', tokenCount(920))
    expect(await page('first')).toMatchObject({ tokenUsage: { last: { totalTokens: 810 } } })
    expect(await page('second')).toMatchObject({ tokenUsage: { last: { totalTokens: 0 } } })
    expect(await page('empty')).not.toHaveProperty('tokenUsage')
    expect(await page('upstream')).toMatchObject({ tokenUsage: { modelContextWindow: 400_000 } })
    expect(await page('first')).toMatchObject({ tokenUsage: { last: { totalTokens: 810 } } })
    files.set('/first', files.get('/first') + tokenCount(null))
    expect(await page('first')).toMatchObject({ tokenUsage: { last: { totalTokens: 810 } } })
    files.set('/first', files.get('/first') + tokenCount(925))
    expect(await page('first')).toMatchObject({ tokenUsage: { last: { totalTokens: 925 } } })
    files.set('/first', files.get('/first') + '{"type":"event_msg","payload":{"type":"thread_rolled_back"}}\n')
    expect(await page('first')).toHaveProperty('tokenUsage', null)
  })
})

describe('app-server lifecycle', () => {
  it('awaits cold initialization before returning the pending request array', async () => {
    const bridge = createBridge()
    const { chunks, response } = await request(bridge, 'server-requests/pending')
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(chunks[0])).toEqual({ data: [] })
    expect(children[0].methods).toEqual(['initialize', 'initialized'])
  })

  it('keeps the same CLI through overlapping middleware during a dev server restart', async () => {
    const old = createBridge()
    await request(old, 'rpc', 'thread/loaded/list')
    const replacement = createBridge()
    old.dispose()
    old.dispose()
    expect(children[0].kill).not.toHaveBeenCalled()
    const { chunks } = await request(replacement, 'rpc', 'thread/loaded/list')
    expect(JSON.parse(chunks[0])).toEqual({ result: { data: ['live'] } })
    expect(children).toHaveLength(1)
    expect(children[0].methods).toEqual(['initialize', 'initialized', 'thread/loaded/list', 'thread/loaded/list'])
    replacement.dispose()
    expect(children[0].kill).toHaveBeenCalledWith('SIGTERM')
  })

  it('streams the runtime identity and notifications until the SSE client disconnects', async () => {
    const bridge = createBridge()
    const { response, chunks } = await request(bridge, 'events')
    expect(response.setHeader).toHaveBeenCalledWith('Content-Type', expect.stringContaining('text/event-stream'))
    expect(chunks[0]).toMatch(/^event: ready\ndata: /u)
    expect(JSON.parse(chunks[0].split('data: ')[1])).toEqual({ ok: true, runtimeId: bridge.getRuntimeId() })
    await request(bridge, 'rpc', 'thread/loaded/list')
    const update = { method: 'thread/status/changed', params: { threadId: 'live', status: { type: 'active' } } }
    children[0].send(update)
    expect(JSON.parse(chunks[1].slice('data: '.length))).toMatchObject(update)
    response.emit('close')
    children[0].send(update)
    vi.advanceTimersByTime(25000)
    expect(chunks).toHaveLength(2)
  })

  it('flushes a blocked SSE client in order across drains without delaying other clients', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const writeResult = vi.fn(() => true).mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(false)
    const slow = await request(bridge, 'events', undefined, { writeResult })
    const fast = await request(bridge, 'events')
    for (const delta of ['first', 'second', 'third']) {
      sendAgentDelta(delta)
      vi.advanceTimersByTime(32)
    }

    expect(eventDeltas(fast.chunks)).toEqual(['first', 'second', 'third'])
    expect(eventDeltas(slow.chunks)).toEqual(['first'])
    expect(slow.response.listenerCount('drain')).toBe(1)
    slow.response.emit('drain')
    expect(eventDeltas(slow.chunks)).toEqual(['first', 'second'])
    expect(slow.response.listenerCount('drain')).toBe(1)
    slow.response.emit('drain')
    expect(eventDeltas(slow.chunks)).toEqual(['first', 'second', 'third'])
    expect(slow.response.listenerCount('drain')).toBe(0)
  })

  it('keeps streaming under continuous input with a bounded one-second wire budget', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const { chunks } = await request(bridge, 'events')
    const token = '雪\n '
    for (let elapsed = 0; elapsed < 1000; elapsed += 1) {
      sendAgentDelta(token)
      vi.advanceTimersByTime(1)
      if (elapsed === 31) expect(eventDeltas(chunks)).toEqual([token.repeat(32)])
    }
    vi.advanceTimersByTime(32)
    expect(eventDeltas(chunks).join('')).toBe(token.repeat(1000))
    expect(Buffer.byteLength(chunks.join(''))).toBeLessThan(20_000)
  })

  it('applies the browser projection only to opted-in SSE subscribers', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const legacy = await request(bridge, 'events')
    const browser = await request(bridge, 'events?projection=1')
    const params = { threadId: 'live', turnId: 'turn', itemId: 'reason' }
    const raw = { method: 'item/reasoning/textDelta', params: { ...params, delta: 'private' } }
    const summary = { method: 'item/reasoning/summaryTextDelta', params: { ...params, summaryIndex: 0, delta: 'public' } }
    children[0].send(raw)
    children[0].send(summary)
    vi.advanceTimersByTime(32)
    expect(eventNotifications(legacy.chunks)).toMatchObject([raw, summary])
    expect(eventNotifications(browser.chunks)).toMatchObject([summary])
  })

  it('negotiates changed-final text reuse without making the legacy snapshot incomplete', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const legacy = await request(bridge, 'events?projection=1&reuseText=1')
    const current = await request(bridge, 'events?projection=1&reuseText=2')
    const threadId = 'live'
    const turnId = 'turn'
    const itemId = 'answer'
    const streamed = 'x'.repeat(128 * 1024)
    const final = streamed.slice(0, -1) + 'y'
    const started = {
      method: 'item/started',
      params: { threadId, turnId, item: { id: itemId, type: 'agentMessage', phase: 'final_answer', text: '' } },
    }
    const delta = { method: 'item/agentMessage/delta', params: { threadId, turnId, itemId, delta: streamed } }
    const completed = {
      method: 'item/completed',
      params: { threadId, turnId, item: { id: itemId, type: 'agentMessage', phase: 'final_answer', text: final }, completedAtMs: 10 },
    }
    for (const event of [started, delta, completed]) children[0].send(event)
    vi.advanceTimersByTime(32)

    const legacyCompletion = eventNotifications(legacy.chunks).at(-1)!
    const currentCompletion = eventNotifications(current.chunks).at(-1)!
    expect(legacyCompletion.method).toBe('codes/snapshot')
    expect(Buffer.byteLength(JSON.stringify(legacyCompletion))).toBeGreaterThan(final.length)
    expect(currentCompletion.method).toBe('codes/snapshot')
    expect(Buffer.byteLength(JSON.stringify(currentCompletion))).toBeLessThan(1024)

    for (const chunks of [legacy.chunks, current.chunks]) {
      const decoded = eventNotifications(chunks).map(createSseNotificationDecoder())
      expect(decoded.at(-1)).toMatchObject({
        method: 'item/completed', params: { item: { id: itemId, text: final } },
      })
    }
  })

  it('shares a deferred diff between opted-in streams and RPC while preserving the original notification', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const browsers = await Promise.all([request(bridge, 'events?projection=1&deferDiff=1'), request(bridge, 'events?projection=1&deferDiff=1')])
    const existing = await request(bridge, 'events?projection=1')
    const internal = vi.fn()
    bridge.subscribeNotifications(internal)
    const diff = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -0,0 +1,50000 @@\n' + '+hello\n'.repeat(50_000)
    const event = { method: 'turn/diff/updated', params: { threadId: 'live', turnId: 'turn', diff } }
    children[0].send(event)
    expect(internal).toHaveBeenCalledWith(expect.objectContaining(event))
    expect(eventNotifications(existing.chunks).map(createSseNotificationDecoder())).toMatchObject([event])
    const refs = browsers.map(({ chunks }) => {
      expect(chunks.join('').length).toBeLessThan(2048)
      const [decoded] = eventNotifications(chunks).map(createSseNotificationDecoder())
      expect(decoded).toMatchObject({ method: event.method, params: { diff: '', fileChanges: [{ path: 'a', addedLineCount: 50_000 }] } })
      return (decoded?.params as { fileChanges: Array<{ diffRef: string }> }).fileChanges[0].diffRef
    })
    expect(refs[0]).toBe(refs[1])
    const read = { method: 'codes/diff/read', params: { ref: refs[0], offset: 0 } }
    const replacement = createBridge()
    bridge.dispose()
    expect(await replacement.dispatchRpc(read)).toMatchObject({ status: 200, body: { result: { total: diff.length } } })
    expect(await replacement.dispatchRpc({ method: read.method, params: { ref: refs[0], offset: -1 } })).toMatchObject({ status: 400, code: -32602 })
    children[0].send({ method: 'thread/deleted', params: { threadId: 'live' } })
    expect(await replacement.dispatchRpc(read)).toMatchObject({ status: 502, body: { error: expect.any(String) } })
    expect(children[0].methods).not.toContain('codes/diff/read')
  })

  it('only merges adjacent deltas with the same stream, phase and summary index', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const { chunks } = await request(bridge, 'events')
    const emit = (delta: string, extra = {}, method = 'item/agentMessage/delta') => {
      children[0].send({ method, params: { threadId: 'live', turnId: 'turn', itemId: 'item', delta, ...extra } })
    }
    emit('first')
    emit(' ')
    emit('other', { threadId: 'other' })
    emit('back')
    emit('turn', { turnId: 'another' })
    emit('item', { turnId: 'another', itemId: 'second' })
    emit('phase', { turnId: 'another', itemId: 'second', phase: 'final_answer' })
    emit('one', { summaryIndex: 0 }, 'item/reasoning/summaryTextDelta')
    emit('!', { summaryIndex: 0 }, 'item/reasoning/summaryTextDelta')
    emit('two', { summaryIndex: 1 }, 'item/reasoning/summaryTextDelta')
    emit('no id', { itemId: '' })
    emit('no id', { itemId: '' })
    expect(eventDeltas(chunks)).toEqual(['first ', 'other', 'back', 'turn', 'item', 'phase', 'one!', 'two', 'no id', 'no id'])
  })

  it('counts escaped and UTF-8 bytes in merged deltas and cancels the timer on disconnect', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const timersBefore = vi.getTimerCount()
    const { chunks, response } = await request(bridge, 'events')
    const timersWhileIdle = vi.getTimerCount()
    // Two parts occupy 3,070 JSON bytes, leaving no room for a four-byte emoji.
    const part = '雪\n'.repeat(307)
    sendAgentDelta(part)
    sendAgentDelta(part)
    sendAgentDelta('🧪'.repeat(25))
    expect(eventDeltas(chunks)).toEqual([part + part])
    expect(vi.getTimerCount()).toBe(timersWhileIdle + 1)
    response.emit('close')
    expect(vi.getTimerCount()).toBe(timersBefore)
    vi.advanceTimersByTime(100)
    expect(eventDeltas(chunks)).toEqual([part + part])
  })

  it('delivers approvals, final text and lifecycle in order behind rapid deltas and 5 MiB tool output', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const writeResult = vi.fn(() => true).mockReturnValueOnce(false)
    const { chunks, response, destroy } = await request(bridge, 'events?projection=1', undefined, { writeResult })
    const threadId = 'live'
    const turnId = 'turn'
    const itemId = 'command'
    const child = children[0]
    const delta = 'x'.repeat(5 * 1024 * 1024)
    child.send({ method: 'turn/started', params: { threadId, turn: { id: turnId } } })
    child.send({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId, delta: 'stdout: ' } })
    child.send({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId, delta } })
    const tool = { id: itemId, type: 'commandExecution', status: 'completed', aggregatedOutput: delta }
    child.send({ method: 'item/completed', params: { threadId, turnId, item: tool } })
    for (let count = 0; count < 2000; count += 1) sendAgentDelta('a')
    const approval = { id: 71, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId } }
    child.send(approval)
    sendAgentDelta('after approval')
    child.send({ method: 'serverRequest/resolved', params: { requestId: approval.id } })
    const final = { id: 'answer', type: 'agentMessage', text: 'Authoritative final answer.' }
    child.send({ method: 'item/completed', params: { threadId, turnId, item: final } })
    child.send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, items: [tool, final] } } })

    expect(destroy).not.toHaveBeenCalled()
    expect(chunks).toHaveLength(1)
    response.emit('drain')
    const events = eventNotifications(chunks)
    const commandDeltas = events.filter((event) => event.method === 'item/commandExecution/outputDelta')
    const preview = commandDeltas.map((event) => event.params.delta).join('')
    expect(preview).toMatch(/^stdout: x+$/u)
    expect(Buffer.byteLength(preview)).toBe(4096 - 4) // Two JSON strings consume four quote bytes.
    for (const [index, { params }] of commandDeltas.entries()) {
      expect(Buffer.byteLength(JSON.stringify(params.delta)) - 2).toBeLessThanOrEqual(MAX_SSE_DELTA_BYTES)
      expect(params.outputDeferred === true).toBe(index === commandDeltas.length - 1)
    }
    const answer = { threadId, turnId, itemId: final.id }
    expect(events).toMatchObject([
      { method: 'turn/started', params: { threadId, turn: { id: turnId } } },
      ...commandDeltas.map(() => ({ method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId } })),
      { method: 'item/completed', params: { threadId, turnId, item: { id: itemId, status: 'completed', outputDeferred: true } } },
      { method: 'item/agentMessage/delta', params: { ...answer, delta: 'a'.repeat(2000) } },
      { method: 'server/request', params: approval },
      { method: 'item/agentMessage/delta', params: { ...answer, delta: 'after approval' } },
      { method: 'serverRequest/resolved', params: { requestId: approval.id } },
      { method: 'item/completed', params: { threadId, turnId, item: final } },
      { method: 'turn/completed', params: { threadId, turn: { id: turnId, items: [] } } },
    ])
    expect(Buffer.byteLength(chunks.join(''))).toBeLessThan(10_000)
  })

  it('keeps a three-minute mixed SSE stream intact at 1 Mbps with delayed drain', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const ids = { threadId: 'live', turnId: 'turn' }
    const tickMs = 100
    const bytesPerSecond = 125_000
    const budget = bytesPerSecond * tickMs / 1000
    const queue: Buffer[] = []
    let buffered = 0
    let delivered = 0
    let drains = 0
    const { response, destroy, end } = await request(bridge, 'events?projection=1&deferDiff=1&reuseText=2', undefined, {
      writeResult(chunk) {
        const bytes = Buffer.from(chunk)
        queue.push(bytes)
        buffered += bytes.length
        return buffered < 16 * 1024
      },
    })
    const decode = createSseNotificationDecoder()
    const utf8 = new TextDecoder('utf-8', { fatal: true })
    const lifecycle: string[] = []
    const received: string[] = []
    const expected: string[] = []
    const diffs: string[] = []
    const expectedDiffs: string[] = []
    let partial = ''
    let toolOutput = ''
    let deferred = false
    let maxLagMs = 0
    let finalText = ''
    const network = setInterval(() => {
      let remaining = budget
      while (remaining && queue.length) {
        const first = queue[0]
        const count = Math.min(first.length, remaining)
        partial += utf8.decode(first.subarray(0, count), { stream: true })
        if (count === first.length) queue.shift()
        else queue[0] = first.subarray(count)
        buffered -= count
        delivered += count
        remaining -= count
      }
      const frames = partial.split('\n\n')
      partial = frames.pop()!
      for (const frame of frames) {
        if (frame.startsWith('event: heartbeat')) continue
        if (frame.startsWith('event: ready')) {
          lifecycle.push('ready')
          continue
        }
        const event = decode(JSON.parse(frame.slice('data: '.length)))
        if (!event) throw new Error('Invalid SSE snapshot: client would have reconnected')
        const params = event.params as { delta: string; outputDeferred?: boolean; diff: string; item: { id: string; text: string } }
        if (event.method === 'item/agentMessage/delta') {
          received.push(params.delta)
          maxLagMs = Math.max(maxLagMs, Date.now() - Date.parse(event.atIso))
        } else if (event.method === 'item/commandExecution/outputDelta') {
          toolOutput += params.delta
          deferred ||= params.outputDeferred === true
        } else if (event.method === 'turn/diff/updated') {
          diffs.push(params.diff)
        } else if (event.method === 'item/completed') {
          if (params.item.id === 'answer') finalText = params.item.text
          lifecycle.push(event.method + ':' + params.item.id)
        } else if (event.method.startsWith('turn/')) lifecycle.push(event.method)
      }
      if (buffered === 0 && response.listenerCount('drain')) {
        setTimeout(() => {
          drains++
          response.emit('drain')
        }, 40)
      }
    }, tickMs)
    const send = (method: string, params: object) => children[0].send({ method, params: { ...ids, ...params } })
    const tool = { id: 'tool', type: 'commandExecution', command: 'build' }
    const answer = { id: 'answer', type: 'agentMessage', phase: 'final_answer' }
    send('turn/started', { turn: { id: ids.turnId } })
    send('item/started', { item: { ...tool, status: 'inProgress' } })
    send('item/started', { item: { ...answer, text: '' } })
    // Start with a burst larger than the socket buffer, then offer ~93 KB/s
    // before projection. Multi-byte characters can straddle network ticks.
    expected.push('突发'.repeat(5000))
    sendAgentDelta(expected[0])
    const output = 'o'.repeat(3000)
    for (let i = 0; i < 1800; i++) {
      const text = String(i) + '：' + '上下文'.repeat(700) + '🧪'
      expected.push(text)
      sendAgentDelta(text)
      send('item/commandExecution/outputDelta', { itemId: tool.id, delta: output })
      if (i % 10 === 0) {
        const diff = '--- a/app.js\n+++ b/app.js\n@@ -1 +1 @@\n-old\n+new-' + i + '\n'
        expectedDiffs.push(diff)
        send('turn/diff/updated', { diff })
      }
      await vi.advanceTimersByTimeAsync(tickMs)
    }
    const body = expected.join('')
    send('item/completed', { item: { ...tool, status: 'completed', outputDeferred: true } })
    send('item/completed', { item: { ...answer, text: body } })
    send('turn/completed', { turn: { id: ids.turnId, status: 'completed' } })
    await vi.advanceTimersByTimeAsync(1000)
    clearInterval(network)

    expect(destroy).not.toHaveBeenCalled()
    expect(end).not.toHaveBeenCalled()
    expect(drains).toBeGreaterThan(0)
    expect(buffered).toBe(0)
    expect(partial + utf8.decode()).toBe('')
    expect(lifecycle).toEqual(['ready', 'turn/started', 'item/completed:tool', 'item/completed:answer', 'turn/completed'])
    expect(received.join('') === body).toBe(true)
    expect(finalText === body).toBe(true)
    expect(toolOutput).toBe('o'.repeat(4096 - 4)) // Two preview strings include two pairs of JSON quotes.
    expect(deferred).toBe(true)
    expect(diffs).toEqual(expectedDiffs)
    expect(maxLagMs).toBeLessThan(1000)
    expect(delivered).toBeLessThan(bytesPerSecond * 180)
  }, 30_000)

  it.each(['frames', 'UTF-8 bytes'])('disconnects a blocked SSE client that exceeds the queued %s limit', async (limit) => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const timersBefore = vi.getTimerCount()
    const slow = await request(bridge, 'events', undefined, { writeResult: () => false, deferTermination: true })
    const delta = limit === 'frames' ? 'small' : '界'.repeat(90000)
    const queued = limit === 'frames' ? 256 : 1
    for (let index = 0; index < queued; index += 1) sendAgentDelta(delta, String(index))
    vi.advanceTimersByTime(32)
    expect(slow.destroy).not.toHaveBeenCalled()
    expect(slow.chunks).toHaveLength(1)

    sendAgentDelta(delta)
    vi.advanceTimersByTime(32)
    expect(slow.destroy).toHaveBeenCalledOnce()
    expect(slow.response.listenerCount('drain')).toBe(0)
    expect(vi.getTimerCount()).toBe(timersBefore)
    slow.response.emit('drain')
    sendAgentDelta('late')
    expect(slow.chunks).toHaveLength(1)
  })

  it('cleans up open and blocked SSE streams immediately during shutdown', async () => {
    const bridge = createBridge()
    await request(bridge, 'rpc', 'thread/loaded/list')
    const timersBefore = vi.getTimerCount()
    const open = await request(bridge, 'events', undefined, { deferTermination: true })
    const slow = await request(bridge, 'events', undefined, { writeResult: () => false, deferTermination: true })
    sendAgentDelta('during')
    expect(vi.getTimerCount()).toBeGreaterThan(timersBefore)

    bridge.closeEventStreams()
    bridge.closeEventStreams()
    expect(open.end).toHaveBeenCalledOnce()
    expect(slow.destroy).toHaveBeenCalledOnce()
    expect(slow.response.listenerCount('drain')).toBe(0)
    expect(vi.getTimerCount()).toBe(timersBefore)
    slow.response.emit('drain')
    sendAgentDelta('late')
    expect(eventDeltas(open.chunks)).toEqual(['during'])
    expect(slow.chunks).toHaveLength(1)
    expect((await request(bridge, 'events')).response.statusCode).toBe(503)
  })

  it.each(['exit', 'EPIPE'])('drops stale requests and reinitializes after %s', async (failure) => {
    const bridge = createBridge()
    const listener = vi.fn()
    bridge.subscribeNotifications(listener)
    await request(bridge, 'rpc', 'thread/loaded/list')
    const previousId = bridge.getRuntimeId()
    const child = children[0]
    child.send({ id: 1000, method: 'item/commandExecution/requestApproval', params: { threadId: 'live' } })
    expect(JSON.parse((await request(bridge, 'server-requests/pending')).chunks[0]).data).toHaveLength(1)
    const started = once(child.stdin, 'data')
    const pending = request(bridge, 'rpc', 'config/read')
    await started
    if (failure === 'exit') child.emit('exit', 1)
    else child.stdin.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' }))
    expect((await pending).response.statusCode).toBe(502)
    expect(JSON.parse((await request(bridge, 'server-requests/pending')).chunks[0]).data).toEqual([])
    expect(bridge.getRuntimeId()).not.toBe(previousId)
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({
      method: 'codes/appServer/exited', params: { runtimeId: bridge.getRuntimeId() },
    }))
    listener.mockClear()
    const { response } = await request(bridge, 'rpc', 'thread/loaded/list')
    expect(response.statusCode).toBe(200)
    expect(children[1].methods).toEqual(['initialize', 'initialized', 'thread/loaded/list'])
    child.send({ method: 'thread/closed', params: { threadId: 'live' } })
    child.emit('exit', 1)
    expect(listener).not.toHaveBeenCalled()
  })
})

describe('live browser media', () => {
  const ids = { threadId: 'live', turnId: 'turn' }
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
  const data = 'data:image/png;base64,' + png
  const media = { id: 'folder/item', type: 'imageGeneration', result: png, revisedPrompt: 'test' }
  const largePng = Buffer.concat([Buffer.from(png, 'base64'), Buffer.alloc(16_384)]).toString('base64')
  const largeImage = 'data:image/png;base64,' + largePng
  const remoteImage = 'https://images.example.test/two.png'
  const dynamic = {
    id: 'paint', type: 'dynamicToolCall', namespace: 'image_gen', tool: 'imagegen', status: 'completed', success: true,
    contentItems: [
      { type: 'inputImage', imageUrl: largeImage }, { type: 'inputText', text: 'Two paintings' },
      { type: 'inputImage', imageUrl: remoteImage }, { type: 'inputImage', imageUrl: data, hidden: true },
    ],
  }
  const localPng = expect.stringMatching(/^\/codex-local-image\?path=.*generated-image-[0-9a-f]+[.]png$/u)
  const user = { id: 'user', type: 'userMessage', content: [{ type: 'text', text: 'hello' }, { type: 'image', url: data, name: 'a.png' }] }
  const event = (item: unknown, method = 'item/completed') => children[0].send({ method, params: { ...ids, item } })
  const decode = (chunks: string[]) => eventNotifications(chunks).map(createSseNotificationDecoder())

  it('keeps large tool images outside the output budget and orders them ahead of later text on both SSE streams', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'thread/loaded/list' })
    const browsers = await Promise.all([request(bridge, 'events?projection=1&deferDiff=1'), request(bridge, 'events')])
    const started = { ...dynamic, status: 'inProgress', success: null, contentItems: null }
    event(started, 'item/started')
    event({ id: 'steer', type: 'userMessage', content: [{ type: 'text', text: 'Adjust' }] })
    let release!: () => void
    mediaDirectory.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve }))
    event({ ...dynamic, generatedImageUrls: ['https://untrusted.example.test/forged.png'], arguments: { input: largeImage } })
    sendAgentDelta('finished')
    children[0].send({ method: 'turn/completed', params: { ...ids, turn: { id: ids.turnId, items: [dynamic] } } })
    await vi.advanceTimersByTimeAsync(100)
    for (const { chunks } of browsers) expect(eventNotifications(chunks)).toHaveLength(2)
    release()
    await vi.advanceTimersByTimeAsync(100)
    expect(mediaDirectory).toHaveBeenCalledOnce()
    for (const { chunks } of browsers) {
      const notifications = decode(chunks)
      expect(notifications).toMatchObject([
        { method: 'item/started', params: { item: { id: dynamic.id, status: 'inProgress' } } },
        { params: { item: { id: 'steer' } } },
        { method: 'item/completed', params: { item: {
          id: dynamic.id, type: dynamic.type, namespace: dynamic.namespace, tool: dynamic.tool, status: 'completed',
          contentItems: [{ type: 'inputText', text: 'Two paintings' }], generatedImageUrls: [localPng, remoteImage],
        } } },
        { method: 'item/agentMessage/delta', params: { delta: 'finished' } },
        { method: 'turn/completed' },
      ])
      expect(chunks.join('')).not.toMatch(/data:image|iVBOR|forged|outputDeferred/u)
      expect(chunks.join('').length).toBeLessThan(4096)
    }
  })

  it('keeps a burst of generated images bounded and ordered on the SSE wire', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'thread/loaded/list' })
    const { chunks, response } = await request(bridge, 'events?projection=1&deferDiff=1', undefined, { deferTermination: true })
    const count = 64
    for (let index = 0; index < count; index += 1) {
      const bytes = Buffer.concat([Buffer.from(png, 'base64'), Buffer.from([index]), Buffer.alloc(16_384, index)])
      const image = `data:image/png;base64,${bytes.toString('base64')}`
      event({
        ...dynamic,
        id: `burst-${index}`,
        contentItems: [{ type: 'inputImage', imageUrl: image }, { type: 'inputText', text: `Burst ${index}` }],
      })
    }
    await vi.advanceTimersByTimeAsync(500)
    await Promise.resolve()
    await Promise.resolve()

    const wire = chunks.join('')
    const notifications = decode(chunks)
    const completed = notifications.flatMap(notification => {
      if (!notification || notification.method !== 'item/completed'
        || !notification.params || typeof notification.params !== 'object') return []
      const item = (notification.params as { item?: unknown }).item
      if (!item || typeof item !== 'object' || !('id' in item)) return []
      const id = (item as { id?: unknown }).id
      return typeof id === 'string' ? [id] : []
    })
    // A slow image store must close the stream at the media limit instead of
    // retaining an unbounded queue. Any rows already delivered stay ordered.
    expect(response.destroyed || response.writableEnded).toBe(true)
    const expectedPrefix = Array.from({ length: completed.length }, (_, index) => `burst-${index}`)
    expect(completed).toEqual(expectedPrefix)
    expect(completed.length).toBeLessThanOrEqual(8)
    expect(wire).not.toMatch(/data:image|iVBOR/u)
    expect(Buffer.byteLength(wire)).toBeLessThan(256 * 1024)
  })

  it('preserves structured tool images across page, incremental, and exact reads while deferring only the long caption', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const child = children[0]
    const text = 'Long caption'.repeat(1024)
    const items = [dynamic, {
      id: 'function', type: 'functionCallOutput', name: 'generate_image', output: [
        { type: 'input_image', image_url: data }, { type: 'input_text', text: 'Preview' }, { type: 'input_image', file_id: 'opaque' },
      ],
    }, {
      id: 'mcp', type: 'mcpToolCall', server: 'art', tool: 'generate_image', status: 'completed', result: {
        content: [{ type: 'text', text }, { type: 'image', mimeType: 'image/png', data: largePng }],
        structuredContent: { preview: largeImage },
      },
    }]
    child.stdin.on('data', chunk => {
      const { id, method, params } = JSON.parse(chunk.toString())
      const result = method === 'thread/read' ? { thread: { id: ids.threadId, historyMode: 'paginated' } }
        : method === 'thread/turns/list' ? { data: [{ id: ids.turnId, status: 'completed', itemsView: 'notLoaded', items: [] }] }
        : { data: items.filter(item => !params.itemIds || params.itemIds.includes(item.id)).map(item => ({ ...ids, item })) }
      child.send({ id, result })
    })
    const page = await bridge.dispatchRpc({ method: 'thread/turn-page', params: { threadId: ids.threadId } })
    const changes = await bridge.dispatchRpc({ method: 'codes/thread/turnChanges', params: ids })
    const exact = await bridge.dispatchRpc({ method: 'thread/items/read', params: { ...ids, itemIds: ['mcp'] } })
    const expected = [
      { id: 'paint', generatedImageUrls: [localPng, remoteImage], contentItems: [{ text: 'Two paintings' }] },
      { id: 'function', generatedImageUrls: [localPng], output: 'Preview' },
      { id: 'mcp', generatedImageUrls: [localPng], outputDeferred: true },
    ]
    expect(page).toMatchObject({ status: 200, body: { result: { thread: { turns: [{ items: expected }] } } } })
    expect(changes).toMatchObject({ status: 200, body: { result: { lastItemId: 'mcp', items: expected } } })
    expect(exact).toMatchObject({ status: 200, body: { result: { data: [{ ...ids, item: {
      id: 'mcp', generatedImageUrls: [localPng], result: { content: [{ text }] },
    } }] } } })
    expect(JSON.stringify([page, changes])).not.toContain(text)
    expect(JSON.stringify([page, changes, exact])).not.toMatch(/data:image|iVBOR|opaque/u)
    expect(child.methods.slice(2)).toEqual(['thread/read', 'thread/turns/list', 'thread/items/list', 'thread/items/list', 'thread/items/read'])
  })

  it('drops failed partial previews, never spills bytes after a storage failure, and leaves screenshot tools ordinary', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'thread/loaded/list' })
    const { chunks } = await request(bridge, 'events?projection=1')
    mediaDirectory.mockRejectedValueOnce(new Error('full'))
    event({ ...dynamic, id: 'failed', success: false })
    event({ ...dynamic, id: 'storage', contentItems: dynamic.contentItems.slice(0, 2) })
    event({ ...dynamic, id: 'ordinary', tool: 'screenshot', generatedImageUrls: [remoteImage] })
    await vi.advanceTimersByTimeAsync(100)
    expect(decode(chunks)).toMatchObject([
      { params: { item: { id: 'failed', status: 'failed', contentItems: [{ text: 'Two paintings' }] } } },
      { params: { item: { id: 'storage', contentItems: [{ text: 'Two paintings' }] } } },
      { params: { item: { id: 'ordinary', tool: 'screenshot', outputDeferred: true } } },
    ])
    expect(chunks.join('')).not.toMatch(/data:image|iVBOR|codex-local-image|example.test/u)
    expect(mediaDirectory).toHaveBeenCalledOnce()
  })

  it('does not advertise deferred captions for an image-only result after excessive progress or turn completion', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'thread/loaded/list' })
    const { chunks } = await request(bridge, 'events?projection=1')
    children[0].send({ method: 'item/mcpToolCall/progress', params: { ...ids, itemId: 'art', message: 'x'.repeat(8192) } })
    event({ type: 'mcpToolCall', status: 'completed', id: 'art', server: 'art', tool: 'generate_image', result: {
      content: [{ type: 'image', mimeType: 'image/png', data: png }],
    } })
    children[0].send({ method: 'turn/completed', params: { ...ids, turn: { id: ids.turnId, items: [] } } })
    event({ ...dynamic, contentItems: [dynamic.contentItems[0]] })
    await vi.advanceTimersByTimeAsync(100)
    const items = eventNotifications(chunks).filter(frame => frame.method === 'item/completed').map(frame => frame.params.item)
    expect(items).toMatchObject([
      { id: 'art', generatedImageUrls: [localPng] }, { id: dynamic.id, generatedImageUrls: [localPng] },
    ])
    expect(JSON.stringify(items)).not.toContain('outputDeferred')
  })

  it('reads an exact saved image and only replaces inline bytes after local storage succeeds', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'codes/serverRequests/pending' })
    const read = { method: 'thread/images/read', params: { ...ids, itemId: media.id, index: 0 } }
    const remote = { url: 'https://example.test/dot.png' }
    const replies = [{ result: png }, { url: data }, remote, { result: png }]
    const calls: unknown[] = []
    children[0].stdin.on('data', chunk => {
      const { id, method, params } = JSON.parse(chunk.toString())
      calls.push({ method, params })
      children[0].send({ id, result: replies.shift() })
    })
    for (const field of ['result', 'url']) {
      const reply = await bridge.dispatchRpc(read)
      expect(reply).toMatchObject({ status: 200, body: { result: { [field]: expect.stringContaining('/codex-local-image?') } } })
      expect(JSON.stringify(reply)).not.toContain(png)
    }
    expect(await bridge.dispatchRpc(read)).toEqual({ status: 200, body: { result: remote } })
    mediaDirectory.mockRejectedValueOnce(new Error('full'))
    expect(await bridge.dispatchRpc(read)).toEqual({ status: 200, body: { result: { result: png } } })
    expect(calls).toEqual([read, read, read, read])
  })

  it('keeps user and generated images ahead of later text and completion while sharing each write across browsers', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'thread/loaded/list' })
    const first = await request(bridge, 'events?projection=1&deferDiff=1')
    const second = await request(bridge, 'events?projection=1')
    const local = { ...user, content: [{ type: 'localImage', path: '/mock/local.png' }] }
    event(local)
    expect(decode(first.chunks)).toMatchObject([{ params: { item: local } }])
    expect(mediaDirectory).not.toHaveBeenCalled()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    mediaDirectory.mockReturnValueOnce(gate)
    event(user, 'item/started')
    // The user message first walks its nested content. Let it reach the
    // blocked write before emitting generated images with a direct result.
    await vi.advanceTimersByTimeAsync(0)
    expect(mediaDirectory).toHaveBeenCalledOnce()
    event(media, 'item/started')
    event(media)
    sendAgentDelta('after')
    children[0].send({ method: 'turn/completed', params: { ...ids, turn: { id: 'turn', items: [media, user] } } })
    await vi.advanceTimersByTimeAsync(100)
    expect(eventNotifications(first.chunks)).toHaveLength(1)
    release()
    await vi.advanceTimersByTimeAsync(100)
    expect(mediaDirectory).toHaveBeenCalledTimes(3)
    for (const { chunks } of [first, second]) {
      expect(chunks.join('')).not.toContain(png)
      expect(decode(chunks)).toMatchObject([
        { params: { item: local } },
        { method: 'item/started', params: { item: { id: 'user', content: [{ text: 'hello' }, { name: 'a.png', url: expect.stringContaining('inline-image-') }] } } },
        { method: 'item/started', params: { item: { type: 'imageGeneration', result: expect.stringContaining('/codex-local-image?') } } },
        { method: 'item/completed', params: { item: { id: media.id, type: 'imageView', generatedImage: true, path: expect.stringMatching(/generated-image-[0-9a-f]+[.]png$/), revisedPrompt: 'test' } } },
        { method: 'item/agentMessage/delta', params: { delta: 'after' } },
        { method: 'turn/completed', params: { turn: { items: [] } } },
      ])
    }
  })

  it('retains the original media when storage fails and stops delivery after disconnect', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'thread/loaded/list' })
    const { chunks } = await request(bridge, 'events?projection=1')
    const gone = await request(bridge, 'events?projection=1')
    mediaDirectory.mockRejectedValue(new Error('full'))
    event(media)
    event(user)
    const failed = { id: 'failed', type: 'imageGeneration', status: 'failed', failure: { message: 'stopped' } }
    event(failed)
    gone.response.emit('close')
    await vi.advanceTimersByTimeAsync(100)
    expect(decode(chunks)).toMatchObject([media, user, failed].map(item => ({ params: { item } })))
    expect(eventNotifications(gone.chunks)).toEqual([])
  })

  it('bounds events waiting behind an image and never emits a late suffix on overflow', async () => {
    const bridge = createBridge()
    await bridge.dispatchRpc({ method: 'thread/loaded/list' })
    const { chunks, end } = await request(bridge, 'events?projection=1')
    event(media)
    for (let i = 0; i < 260; i++) sendAgentDelta('x')
    expect(end).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(100)
    expect(eventNotifications(chunks)).toEqual([])
  })
})
