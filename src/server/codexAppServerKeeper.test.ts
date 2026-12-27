import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CODEX_RESTART_BUSY_MESSAGE,
  getCodeSAppServerKeeperKey,
  getCodeSAppServerSocketPath,
} from './codexAppServerKeeper'

type Frame = Record<string, unknown>

const keeperPath = fileURLToPath(new URL('./codexAppServerKeeper.ts', import.meta.url))
const fixture = new URL('./fixtures/keeperAppServer.mjs', import.meta.url)
const proxies: ChildProcessWithoutNullStreams[] = []
const keeperPids = new Set<number>()
let codexHome: string
let codexCommand: string

function config(version = '0.179.0') {
  const options = {
    codexCommand,
    clientInfo: { name: 'codes-keeper-test', version },
    appServerArgs: ['app-server', '-c', 'fixture_version=' + version],
  }
  return {
    ...options,
    socketPath: getCodeSAppServerSocketPath(codexHome, codexHome),
    keeperKey: getCodeSAppServerKeeperKey(options),
  }
}

function spawnProxy(options = config()) {
  const child = spawn('bun', [keeperPath, '--proxy', JSON.stringify(options)], {
    cwd: codexHome,
    env: { PATH: process.env.PATH, HOME: codexHome, CODEX_HOME: codexHome, CODES_CODEX_COMMAND: codexCommand },
  })
  proxies.push(child)
  const closed = once(child, 'close')
  const frames: Frame[] = []
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
  createInterface({ input: child.stdout }).on('line', (line) => {
    const frame = JSON.parse(line) as Frame
    frames.push(frame)
    if (frame.codesKeeper === 'ready' && typeof frame.keeperPid === 'number') {
      keeperPids.add(frame.keeperPid)
    }
  })

  function send(frame: Frame) {
    child.stdin.write(JSON.stringify(frame) + '\n')
  }

  function waitFor(fields: Frame) {
    return vi.waitFor(() => {
      const frame = frames.find((row) => Object.entries(fields).every(([key, value]) => row[key] === value))
      if (!frame) {
        throw new Error(`Missing ${JSON.stringify(fields)} among ${JSON.stringify(frames)}; stderr: ${stderr}`)
      }
      return frame
    }, { interval: 10, timeout: 7_000 })
  }

  async function initialize() {
    const ready = await waitFor({ codesKeeper: 'ready' })
    const params = { clientInfo: options.clientInfo, capabilities: { experimentalApi: true } }
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params })
    expect(await waitFor({ id: 1 })).toMatchObject({ result: { userAgent: 'fake-codex' } })
    send({ jsonrpc: '2.0', method: 'initialized' })
    return ready
  }

  async function disconnect() {
    child.kill('SIGTERM')
    await closed
  }

  return { frames, send, waitFor, initialize, disconnect, closed }
}

function calls(): Frame[] {
  return readFileSync(join(codexHome, 'calls.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
}

function signal(pid: number, value: NodeJS.Signals | 0): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) throw new Error('Invalid fixture PID')
  try {
    process.kill(pid, value)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false
    throw error
  }
}

beforeEach(() => {
  codexHome = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'codes-keeper-'))
  codexCommand = join(codexHome, 'fake-codex.mjs')
  copyFileSync(fixture, codexCommand)
  chmodSync(codexCommand, 0o700)
})

afterEach(async () => {
  try {
    for (const child of proxies.splice(0)) {
      if (child.exitCode !== null || child.signalCode !== null) continue
      const closed = once(child, 'close')
      child.kill('SIGKILL')
      await closed
    }
    for (const pid of keeperPids) {
      if (signal(pid, 'SIGTERM')) await expect.poll(() => signal(pid, 0), { timeout: 3_000 }).toBe(false)
    }
  } finally {
    keeperPids.clear()
    rmSync(codexHome, { recursive: true, force: true })
  }
})

describe.skipIf(process.platform === 'win32')('owned app-server keeper', { timeout: 20_000 }, () => {
  it('rejects a duplicate Web process without displacing its owner', async () => {
    const owner = spawnProxy()
    const ready = await owner.initialize()
    const duplicate = spawnProxy()

    expect(await duplicate.waitFor({ codesKeeper: 'exited' })).toMatchObject({
      error: expect.stringContaining('already has a connected Web process'),
    })
    expect(await duplicate.closed).toEqual([1, null])
    expect(duplicate.frames.some((frame) => frame.codesKeeper === 'ready')).toBe(false)

    owner.send({ jsonrpc: '2.0', id: 2, method: 'fixture/pid' })
    expect(await owner.waitFor({ id: 2 })).toMatchObject({ result: ready.codexPid })
  })

  it('drops a late RPC response when a new Web process reuses its local ID', async () => {
    const first = spawnProxy()
    const original = await first.initialize()
    first.send({ jsonrpc: '2.0', id: 2, method: 'fixture/hold' })
    await first.waitFor({ method: 'fixture/held' })
    await first.disconnect()

    const second = spawnProxy()
    expect(await second.initialize()).toMatchObject({ runtimeId: original.runtimeId })
    second.send({ codesKeeper: 'restart', seq: 1 })
    expect(await second.waitFor({ codesKeeper: 'ack', seq: 1 })).toMatchObject({ error: CODEX_RESTART_BUSY_MESSAGE })
    second.send({ jsonrpc: '2.0', id: 2, method: 'fixture/release' })
    await second.waitFor({ method: 'fixture/released' })
    expect(second.frames.filter((frame) => frame.id === 2)).toEqual([
      { jsonrpc: '2.0', id: 2, result: 'new' },
    ])
  })

  it('releases abandoned title turns without exposing them on reconnect or interrupting the conversation', async () => {
    const first = spawnProxy()
    const ready = await first.initialize()
    const threadId = 'title-thread'
    const turnId = 'title-turn'
    const main = { threadId: 'main-thread', turnId: 'main-turn' }
    first.send({ id: 2, method: 'thread/start', params: { ephemeral: true }, codesKeeper: 'title' })
    await first.waitFor({ id: 2 })
    expect(calls().find(call => call.method === 'thread/start')).not.toHaveProperty('codesKeeper')
    const titleDelta = { method: 'item/agentMessage/delta', params: { threadId, turnId, delta: 'private' } }
    const mainDelta = { method: 'item/agentMessage/delta', params: { ...main, delta: 'public' } }
    first.send({ id: 3, method: 'fixture/events', params: {
      online: [
        { method: 'turn/started', params: { threadId: main.threadId, turn: { id: main.turnId } } },
        { method: 'turn/started', params: { threadId, turn: { id: turnId } } },
        titleDelta,
      ],
      offline: [titleDelta, mainDelta],
    } })
    await first.waitFor({ id: 3 })
    expect(first.frames).toContainEqual(expect.objectContaining(titleDelta))
    await first.disconnect()
    await vi.waitFor(() => expect(calls()).toContainEqual(expect.objectContaining({ method: 'thread/unsubscribe' })))
    expect(calls().filter(call => call.method === 'turn/interrupt' || call.method === 'thread/unsubscribe')).toMatchObject([
      { method: 'turn/interrupt', params: { threadId, turnId } },
      { method: 'thread/unsubscribe', params: { threadId } },
    ])
    expect(signal(Number(ready.codexPid), 'SIGUSR2')).toBe(true)
    await vi.waitFor(() => expect(calls()).toContainEqual({ offlineSent: true }))
    const second = spawnProxy()
    expect(await second.initialize()).toMatchObject({ runtimeId: ready.runtimeId, activeTurns: [main], activeTools: [] })
    second.send({ id: 2, method: 'fixture/events', params: { online: [
      titleDelta,
      { method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'interrupted' } } },
      { method: 'thread/closed', params: { threadId } },
    ] } })
    await second.waitFor({ id: 2 })
    expect(second.frames.filter(frame => frame.method)).toMatchObject([mainDelta])
  })

  it('releases a title created after the requesting Web process disconnected', async () => {
    const first = spawnProxy()
    const ready = await first.initialize()
    first.send({ id: 2, method: 'thread/start', params: { ephemeral: true, hold: true }, codesKeeper: 'title' })
    await first.waitFor({ method: 'thread/started' })
    await first.disconnect()
    const second = spawnProxy()
    expect(await second.initialize()).toMatchObject({ runtimeId: ready.runtimeId })
    expect(signal(Number(ready.codexPid), 'SIGUSR2')).toBe(true)
    await vi.waitFor(() => expect(calls()).toContainEqual(expect.objectContaining({
      method: 'thread/unsubscribe', params: { threadId: 'title-thread' },
    })))
    second.send({ id: 2, method: 'fixture/pid' })
    expect(await second.waitFor({ id: 2 })).toMatchObject({ result: ready.codexPid })
    expect(second.frames.some(frame => frame.method)).toBe(false)
    expect(calls().some(call => call.method === 'turn/interrupt')).toBe(false)
  })

  it('restores only missing running tool descriptions and replays offline starts exactly once', async () => {
    const first = spawnProxy()
    const ready = await first.initialize()
    const threadId = 'live'
    const turnId = 'turn'
    const started = { method: 'turn/started', params: { threadId, turn: { id: turnId } } }
    const command = { id: 'cmd', type: 'commandExecution', status: 'inProgress', command: 'sleep 1', startedAtMs: 23 }
    const tool = { id: 'offline', type: 'mcpToolCall', status: 'inProgress', server: 'docs', tool: 'list' }
    const start = (item: Frame) => ({ method: 'item/started', params: { threadId, turnId, item } })
    const complete = (id: string) => ({ method: 'item/completed', params: { threadId, turnId, item: { id, type: 'commandExecution', status: 'completed' } } })
    first.send({ id: 2, method: 'fixture/events', params: {
      online: [started, start({ ...command, aggregatedOutput: 'private', commandActions: [{ command: 'private' }] }),
        start({ ...command, id: 'done' }), start({ id: 'message', type: 'userMessage', content: ['private'] }),
        { method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId: 'cmd', delta: 'private' } }],
      offline: [complete('done'), start({ ...tool, arguments: { input: 'private' } })],
    } })
    await first.waitFor({ id: 2 })
    await first.disconnect()
    expect(signal(Number(ready.codexPid), 'SIGUSR2')).toBe(true)
    await vi.waitFor(() => expect(calls()).toContainEqual({ offlineSent: true }))

    const second = spawnProxy()
    const resumed = await second.initialize()
    expect(resumed.codexPid).toBe(ready.codexPid)
    expect(resumed.activeTools).toEqual([{ threadId, turnId, item: command }])
    expect(second.frames.filter(frame => frame.method === 'item/started')).toMatchObject([start(tool)])
    second.send({ id: 2, method: 'fixture/events', params: { online: [complete('cmd')] } })
    await second.waitFor({ id: 2 })
    await second.disconnect()

    const third = spawnProxy()
    expect((await third.initialize()).activeTools).toEqual([{ threadId, turnId, item: tool }])
    expect(third.frames.some(frame => frame.method === 'item/started')).toBe(false)
    third.send({ id: 2, method: 'fixture/events', params: { online: [{ method: 'thread/reverted', params: { threadId } }] } })
    await third.waitFor({ id: 2 })
    await third.disconnect()
    const last = spawnProxy()
    const cleared = await last.initialize()
    expect(cleared.activeTools).toEqual([])
    expect(cleared.activeTurns).toEqual([])
    expect(calls().filter(call => call.method).map(call => call.method)).toEqual([
      'initialize', 'initialized', 'fixture/events', 'fixture/events', 'fixture/events',
    ])
  })

  it('restores a bounded compaction marker until completion, failure or interruption', async () => {
    const first = spawnProxy()
    await first.initialize()
    const item = { type: 'contextCompaction', id: 'compact', startedAtMs: 100, completedAtMs: null }
    const active = { threadId: 'live', turnId: 'turn' }
    const online = ['live', 'done', 'failed', 'interrupted'].flatMap(threadId => [
      { method: 'turn/started', params: { threadId, turn: { id: 'turn' } } },
      { method: 'item/started', params: { threadId, turnId: 'turn', item: { ...item, summary: 'private' } } },
    ])
    first.send({ id: 2, method: 'fixture/events', params: { online: [
      ...online,
      { method: 'error', params: { ...active, willRetry: true } },
      { method: 'item/completed', params: { ...active, threadId: 'done', item: { ...item, completedAtMs: 110 } } },
      { method: 'error', params: { ...active, threadId: 'failed', willRetry: false } },
      { method: 'turn/completed', params: { threadId: 'interrupted', turn: { id: 'turn', status: 'interrupted' } } },
    ] } })
    await first.waitFor({ id: 2 })
    await first.disconnect()

    const second = spawnProxy()
    expect((await second.initialize()).activeTools).toEqual([{ ...active, item }])
    expect(second.frames.some(frame => frame.method === 'item/started')).toBe(false)
  })

  it('restores only running image generation markers without prompts or previews', async () => {
    const first = spawnProxy()
    const ready = await first.initialize()
    const turnId = 'turn'
    const active = { threadId: 'live', turnId }
    const image = { type: 'imageGeneration', id: 'draw', result: 'preview', revisedPrompt: 'private', savedPath: '/private' }
    const start = (threadId: string, fields: Frame = {}) => ({
      method: 'item/started', params: { threadId, turnId, startedAtMs: 20, item: { ...image, ...fields } },
    })
    const online = ['live', 'done', 'failed', 'idle', 'systemError', 'interrupted'].flatMap(threadId => [
      { method: 'turn/started', params: { threadId, turn: { id: turnId } } },
      start(threadId),
    ])
    const completed = { method: 'item/completed', params: { threadId: 'done', turnId, item: { ...image, status: 'completed', result: 'final' } } }
    const offline = [start('live', { id: 'offline', type: 'image_generation' }), completed]
    first.send({ id: 2, method: 'fixture/events', params: { offline, online: [
      ...online,
      start('live', { id: 'variant', status: 'in_progress', startedAtMs: 30 }),
      start('live', { id: 'pending', status: 'generating' }),
      start('live', { id: 'failed', status: 'inProgress', failure: { type: 'usageLimitExceeded' } }),
      start('live', { id: 'ended', completedAtMs: 40 }),
      start('live', { id: 'completed', status: 'completed' }),
      { method: 'error', params: { ...active, willRetry: true } },
      { method: 'thread/compacted', params: active },
      { method: 'error', params: { threadId: 'failed', turnId, willRetry: false } },
      { method: 'thread/status/changed', params: { threadId: 'idle', status: { type: 'idle' } } },
      { method: 'thread/status/changed', params: { threadId: 'systemError', status: { type: 'systemError' } } },
      { method: 'turn/completed', params: { threadId: 'interrupted', turn: { id: turnId, status: 'interrupted' } } },
    ] } })
    await first.waitFor({ id: 2 })
    await first.disconnect()
    expect(signal(Number(ready.codexPid), 'SIGUSR2')).toBe(true)
    await vi.waitFor(() => expect(calls()).toContainEqual({ offlineSent: true }))

    const second = spawnProxy()
    const marker = { type: 'imageGeneration', status: 'inProgress', startedAtMs: 20 }
    expect((await second.initialize()).activeTools).toEqual([
      { ...active, item: { ...marker, id: 'draw' } },
      { ...active, item: { ...marker, id: 'variant', startedAtMs: 30 } },
      { ...active, item: { ...marker, id: 'pending' } },
    ])
    expect(second.frames.filter(frame => frame.method === 'item/started').map(frame => frame.params)).toEqual([
      { ...active, startedAtMs: 20, item: { ...marker, id: 'offline' } },
    ])
    expect(await second.waitFor({ method: 'item/completed' })).toMatchObject(completed)
  })

  it('bounds active tool descriptions and clears turns from turn and thread lifecycle events', async () => {
    const first = spawnProxy()
    await first.initialize()
    const threadId = 'live'
    const turnId = 'turn'
    const start = (item: Frame, id = turnId) => ({ method: 'item/started', params: { threadId, turnId: id, item } })
    const turnStarted = (id = turnId) => ({ method: 'turn/started', params: { threadId, turn: { id } } })
    const tools = Array.from({ length: 40 }, (_, index) => start({
      id: 'tool-' + index, type: 'commandExecution', status: 'inProgress', command: 'run', aggregatedOutput: 'private',
    }))
    first.send({ id: 2, method: 'fixture/events', params: {
      online: [turnStarted(), ...tools, start({
        id: 'oversized', type: 'commandExecution', status: 'inProgress', command: '🧪'.repeat(512),
      })],
    } })
    await first.waitFor({ id: 2 })
    await first.disconnect()

    const second = spawnProxy()
    const ready = await second.initialize()
    expect(ready.activeTools).toHaveLength(32)
    expect((ready.activeTools as Frame[]).every((active) => Buffer.byteLength(JSON.stringify(active.item)) <= 1024)).toBe(true)
    expect((ready.activeTools as Frame[]).find((active) => (active.item as Frame)?.id === 'oversized')?.item).toEqual({
      id: 'oversized', type: 'commandExecution', status: 'inProgress',
    })
    second.send({ id: 2, method: 'fixture/events', params: { online: [
      { method: 'turn/completed', params: { threadId, turn: { id: turnId } } },
      turnStarted('closed-turn'), start({ id: 'closed-tool', type: 'commandExecution', status: 'inProgress' }, 'closed-turn'),
      { method: 'thread/closed', params: { threadId } },
      turnStarted('deleted-turn'), start({ id: 'deleted-tool', type: 'commandExecution', status: 'inProgress' }, 'deleted-turn'),
      { method: 'thread/deleted', params: { threadId } },
    ] } })
    await second.waitFor({ id: 2 })
    await second.disconnect()

    const third = spawnProxy()
    const cleared = await third.initialize()
    expect(cleared.activeTurns).toEqual([])
    expect(cleared.activeTools).toEqual([])
  })

  it('replays an approval across a configuration change, refusing restart until the turn ends', async () => {
    const first = spawnProxy()
    const original = await first.initialize()
    const approval = { method: 'item/commandExecution/requestApproval', id: 0 }
    first.send({ jsonrpc: '2.0', id: 2, method: 'turn/start', params: { threadId: 'thread-keeper', input: [] } })
    const pending = await first.waitFor(approval)
    await first.disconnect()

    const updated = config('0.180.0')
    expect(updated.keeperKey).not.toBe(original.keeperKey)
    const second = spawnProxy(updated)
    expect(await second.initialize()).toMatchObject({
      keeperPid: original.keeperPid,
      codexPid: original.codexPid,
      runtimeId: original.runtimeId,
      keeperKey: original.keeperKey,
    })
    expect(await second.waitFor(approval)).toEqual(pending)
    second.send({ codesKeeper: 'restart', seq: 1 })
    expect(await second.waitFor({ codesKeeper: 'ack', seq: 1 })).toMatchObject({ error: CODEX_RESTART_BUSY_MESSAGE })

    const reply = { jsonrpc: '2.0', id: pending.id, result: { decision: 'accept' } }
    second.send({ codesKeeper: 'reply', seq: 2, reply })
    expect(await second.waitFor({ codesKeeper: 'ack', seq: 2 })).not.toHaveProperty('error')
    expect(await second.waitFor({ method: 'item/agentMessage/delta' })).toMatchObject({
      params: { threadId: 'thread-keeper', turnId: 'turn-keeper', delta: 'continued' },
    })

    second.send({ codesKeeper: 'reply', seq: 3, reply })
    expect(await second.waitFor({ codesKeeper: 'ack', seq: 3 })).toMatchObject({
      error: expect.stringContaining('no longer pending'),
    })
    second.send({ codesKeeper: 'restart', seq: 4 })
    expect(await second.waitFor({ codesKeeper: 'ack', seq: 4 })).toMatchObject({ error: CODEX_RESTART_BUSY_MESSAGE })
    second.send({ jsonrpc: '2.0', method: 'fixture/finish' })
    expect(await second.waitFor({ method: 'turn/completed' })).toMatchObject({
      params: { threadId: 'thread-keeper', turn: { id: 'turn-keeper', status: 'completed' } },
    })
    const recorded = calls()
    expect(recorded.filter((call) => call.method).map((call) => call.method)).toEqual([
      'initialize', 'initialized', 'turn/start', 'fixture/finish',
    ])
    expect(recorded.filter((call) => call.id === 0)).toEqual([reply])
  })

  it('stops the idle CLI before acknowledging restart and applies the new launch configuration', async () => {
    const first = spawnProxy()
    const original = await first.initialize()
    await first.disconnect()
    const updated = config('0.180.0')
    const second = spawnProxy(updated)
    expect(await second.initialize()).toMatchObject({ codexPid: original.codexPid })

    second.send({ codesKeeper: 'restart', seq: 1 })
    expect(await second.waitFor({ codesKeeper: 'ack', seq: 1 })).not.toHaveProperty('error')
    expect(signal(Number(original.codexPid), 0)).toBe(false)
    expect(await second.closed).toEqual([0, null])

    const replacement = spawnProxy(updated)
    const ready = await replacement.initialize()
    expect(ready.runtimeId).not.toBe(original.runtimeId)
    expect(ready.codexPid).not.toBe(original.codexPid)
    expect(ready.keeperKey).toBe(updated.keeperKey)
    const recorded = calls()
    expect(recorded.filter((call) => call.args)).toEqual([
      { keeperPid: original.keeperPid, codexPid: original.codexPid, args: config().appServerArgs },
      { keeperPid: ready.keeperPid, codexPid: ready.codexPid, args: updated.appServerArgs },
    ])
    expect(recorded.filter((call) => call.method === 'initialize')).toMatchObject([
      { params: { clientInfo: config().clientInfo } },
      { params: { clientInfo: updated.clientInfo } },
    ])
  })
})
