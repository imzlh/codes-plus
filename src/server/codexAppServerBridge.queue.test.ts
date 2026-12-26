import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackendQueueProcessor } from './codexAppServerBridge'

// Keep the desktop user's global state and running app-server out of the test.
const storage = vi.hoisted(() => ({ json: '{}' }))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:fs/promises')>(),
  readFile: async () => storage.json,
  writeFile: async (_path: unknown, contents: string) => { storage.json = contents },
}))

afterEach(() => {
  storage.json = '{}'
  vi.useRealTimers()
})

type Notification = { method: string; params: unknown }
type ActivityListener = (method: string, params: { threadId: string; status: { type: string } }) => void

function queuedThread(...ids: string[]) {
  const thread = ids.map(id => ({ id, text: id, modelId: 'submitted-model' }))
  storage.json = JSON.stringify({ 'thread-queue-state': { thread } })
  let notify: (notification: Notification) => void = () => {}
  let activity: ActivityListener | undefined
  const stopExternalActivity = vi.fn(() => { activity = undefined })
  const state = { status: { type: 'active', activeFlags: [] as string[] }, path: '' }
  const rpc = vi.fn(async (method: string, _params: Record<string, unknown>): Promise<unknown> => {
    if (method === 'thread/read') return { thread: state }
    if (method === 'turn/start') state.status.type = 'active'
    return {}
  })
  const processor = new BackendQueueProcessor({
    rpc,
    runtimeTurns: { hasExited: () => false },
    onNotification(listener: typeof notify) {
      notify = listener
      return () => { notify = () => {} }
    },
    onExternalThreadActivity(listener: ActivityListener) {
      activity = listener
      return stopExternalActivity
    },
  } as never)
  return {
    processor, rpc, state, stopExternalActivity,
    notify: (method: string) => notify({ method, params: { threadId: 'thread', status: state.status } }),
    external: (threadId: string, type: string) => activity?.('codes/thread/activity', { threadId, status: { type } }),
    reads: () => rpc.mock.calls.filter(([method]) => method === 'thread/read'),
    starts: () => rpc.mock.calls.filter(([method]) => method === 'turn/start').map(([, params]) => params.input),
  }
}

function steerParams(queueId: string) {
  const input = [{ type: 'text', text: queueId, text_elements: [] }]
  return { threadId: 'thread', expectedTurnId: 'active', input, queueId }
}

function heldRpc(queue: ReturnType<typeof queuedThread>, held: string) {
  const original = queue.rpc.getMockImplementation()!
  let sent!: () => void
  let accept!: (result: unknown) => void
  let refuse!: (reason: Error) => void
  const dispatched = new Promise<void>(resolve => { sent = resolve })
  const response = new Promise<unknown>((resolve, reject) => { accept = resolve; refuse = reject })
  queue.rpc.mockImplementation(async (method, params) => {
    if (method !== held) return original(method, params)
    sent()
    return response
  })
  return { dispatched, accept, refuse }
}

function queuedIds(): string[] {
  return (JSON.parse(storage.json)['thread-queue-state']?.thread ?? []).map((item: { id: string }) => item.id)
}

describe('queued steer and automatic drain share the same claim', () => {
  beforeEach(() => { vi.useFakeTimers() })

  it('only starts the next item after removal wins against an in-flight idle check', async () => {
    const queue = queuedThread('old', 'next')
    try {
      const probe = heldRpc(queue, 'thread/read')
      const drain = queue.processor.processThreadQueue('thread')
      await probe.dispatched
      const ids = { threadId: 'thread', queueId: 'old' }
      await expect(queue.processor.removeQueuedMessage(ids)).resolves.toMatchObject({ message: { id: 'old' } })
      await expect(queue.processor.removeQueuedMessage(ids)).rejects.toThrow(/no longer queued/)
      probe.accept({ thread: { status: { type: 'idle' } } })
      await drain
      expect(queue.starts()).toEqual([[{ type: 'text', text: 'next' }]])
      expect(queuedIds()).toEqual([])
    } finally {
      queue.processor.dispose()
    }
  })

  it('does not send the steered item again if a completion races its acknowledgment', async () => {
    const queue = queuedThread('first', 'next')
    try {
      const steer = heldRpc(queue, 'turn/steer')
      const pending = queue.processor.steerQueuedMessage(steerParams('first'))
      await steer.dispatched
      expect(queue.rpc.mock.calls[0]).toEqual(['turn/steer', {
        threadId: 'thread', expectedTurnId: 'active', input: steerParams('first').input,
      }])
      expect(queuedIds()).toEqual(['next'])
      await expect(queue.processor.steerQueuedMessage(steerParams('first'))).rejects.toThrow(/in progress/)
      queue.state.status.type = 'idle'
      queue.notify('turn/completed')
      queue.notify('thread/status/changed')
      await vi.advanceTimersByTimeAsync(5000)
      expect(queue.starts()).toEqual([])
      steer.accept({ turnId: 'active' })
      await expect(pending).resolves.toEqual({ turnId: 'active' })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.starts()).toEqual([[{ type: 'text', text: 'next' }]])
      expect(queue.rpc.mock.calls.filter(([method]) => method === 'turn/steer')).toHaveLength(1)
      expect(queuedIds()).toEqual([])
    } finally {
      queue.processor.dispose()
    }
  })

  it('refuses a late steer or edit when the automatic drain has claimed the item', async () => {
    const queue = queuedThread('first', 'second')
    try {
      queue.state.status.type = 'idle'
      const start = heldRpc(queue, 'turn/start')
      const pending = queue.processor.processThreadQueue('thread')
      await start.dispatched
      await expect(queue.processor.removeQueuedMessage({ threadId: 'thread', queueId: 'first' })).rejects.toThrow(/no longer queued/)
      await expect(queue.processor.steerQueuedMessage(steerParams('first'))).rejects.toThrow(/no longer queued/)
      start.accept({ turn: { id: 'new-turn' } })
      await pending
      expect(queuedIds()).toEqual(['second'])
      expect(queue.rpc.mock.calls.map(([method]) => method)).toEqual(['thread/read', 'thread/resume', 'turn/start'])
    } finally {
      queue.processor.dispose()
    }
  })

  it('restores a rejected steer in its original position and lets the user retry it', async () => {
    const queue = queuedThread('before', 'middle', 'after')
    try {
      const error = Object.assign(new Error('expected a different turn'), { code: -32602 })
      queue.rpc.mockRejectedValueOnce(error)
      await expect(queue.processor.steerQueuedMessage(steerParams('middle'))).rejects.toBe(error)
      expect(queuedIds()).toEqual(['before', 'middle', 'after'])
      queue.rpc.mockResolvedValueOnce({ turnId: 'active' })
      await queue.processor.steerQueuedMessage(steerParams('middle'))
      expect(queuedIds()).toEqual(['before', 'after'])
      expect(queue.starts()).toHaveLength(0)
    } finally {
      queue.processor.dispose()
    }
  })

  it('preserves a completion already scheduled when the last queued message is rejected', async () => {
    const queue = queuedThread('last')
    try {
      await vi.advanceTimersByTimeAsync(5000)
      queue.state.status.type = 'idle'
      queue.notify('turn/completed')
      queue.rpc.mockRejectedValueOnce(new Error('turn already completed'))
      await expect(queue.processor.steerQueuedMessage(steerParams('last'))).rejects.toThrow(/completed/)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.starts()).toEqual([[{ type: 'text', text: 'last' }]])
      expect(queuedIds()).toEqual([])
    } finally {
      queue.processor.dispose()
    }
  })

  it('holds a drain already awaiting thread/read until a rejected head is restored', async () => {
    const queue = queuedThread('first', 'second')
    try {
      const probe = heldRpc(queue, 'thread/read')
      const drain = queue.processor.processThreadQueue('thread')
      await probe.dispatched
      const steer = heldRpc(queue, 'turn/steer')
      const pending = queue.processor.steerQueuedMessage(steerParams('first'))
      await steer.dispatched
      queue.state.status.type = 'idle'
      probe.accept({ thread: queue.state })
      await drain
      expect(queue.starts()).toHaveLength(0)
      steer.refuse(new Error('turn has completed'))
      await expect(pending).rejects.toThrow(/completed/)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.starts()).toEqual([[{ type: 'text', text: 'first' }]])
      expect(queuedIds()).toEqual(['second'])
    } finally {
      queue.processor.dispose()
    }
  })

  it('cannot restore a deleted thread if an in-flight steer is refused', async () => {
    const queue = queuedThread('first')
    try {
      const steer = heldRpc(queue, 'turn/steer')
      const pending = queue.processor.steerQueuedMessage(steerParams('first'))
      await steer.dispatched
      queue.notify('turn/completed')
      queue.processor.cancelThread('thread')
      steer.refuse(new Error('thread deleted'))
      await expect(pending).rejects.toThrow(/deleted/)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queuedIds()).toEqual([])
      expect(queue.reads()).toHaveLength(0)
    } finally {
      queue.processor.dispose()
    }
  })
})

describe('event-driven queue draining', () => {
  beforeEach(() => { vi.useFakeTimers() })

  it.each(['waitingOnUserInput', 'waitingOnApproval'])('waits for completion without polling during %s', async flag => {
    const queue = queuedThread('first', 'second')
    try {
      queue.state.status.activeFlags.push(flag)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.reads()).toHaveLength(1)
      expect(queue.starts()).toEqual([])
      queue.state.status.type = 'idle'
      queue.notify('turn/completed')
      queue.notify('thread/status/changed')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.reads()).toHaveLength(2)
      expect(queue.starts()).toEqual([[{ type: 'text', text: 'first' }]])
      queue.state.status.type = 'idle'
      queue.notify('thread/status/changed')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.reads()).toHaveLength(3)
      expect(queue.starts().at(-1)).toEqual([{ type: 'text', text: 'second' }])
    } finally {
      queue.processor.dispose()
    }
  })

  it.each(['turn/completed', 'thread/status/changed'])('preserves %s racing a busy probe', async method => {
    const queue = queuedThread('first')
    try {
      queue.rpc.mockImplementationOnce(async () => {
        queue.state.status.type = 'idle'
        queue.notify(method)
        return { thread: { status: { type: 'active' } } }
      })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.reads()).toHaveLength(2)
      expect(queue.starts()).toHaveLength(1)
    } finally {
      queue.processor.dispose()
    }
  })

  it.each(['thread/read', 'turn/start'])('only retries a failing %s once until runtime recovery', async failingMethod => {
    const queue = queuedThread('first')
    try {
      queue.state.status.type = 'idle'
      const rpc = queue.rpc.getMockImplementation()!
      queue.rpc.mockImplementation(async (method, params) => {
        if (method === failingMethod) throw new Error('offline')
        return rpc(method, params)
      })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.reads()).toHaveLength(2)
      expect(JSON.parse(storage.json)['thread-queue-state'].thread).toMatchObject([{ id: 'first' }])
      queue.rpc.mockImplementation(rpc)
      queue.notify('codes/appServer/restarted')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.reads()).toHaveLength(3)
      expect(queue.starts().at(-1)).toEqual([{ type: 'text', text: 'first' }])
      expect(JSON.parse(storage.json)).not.toHaveProperty('thread-queue-state')
    } finally {
      queue.processor.dispose()
    }
  })

  it('does not reset the retry budget when each read disconnects the runtime', async () => {
    const queue = queuedThread('first')
    try {
      queue.rpc.mockImplementation(async () => {
        queue.notify('codes/appServer/exited')
        throw new Error('disconnected')
      })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.reads()).toHaveLength(2)
      expect(queue.starts()).toEqual([])
    } finally {
      queue.processor.dispose()
    }
  })

  it('does not send after cancellation during a read or retry a cancelled message', async () => {
    const queue = queuedThread('cancelled')
    try {
      queue.rpc.mockImplementationOnce(async () => {
        queue.processor.cancelThread('thread')
        return { thread: { status: { type: 'idle' } } }
      })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.reads()).toHaveLength(1)
      expect(queue.starts()).toEqual([])
    } finally {
      queue.processor.dispose()
    }
  })

  it('defers a TUI-owned turn until that rollout finishes without a connected browser', async () => {
    const queue = queuedThread('first')
    const directory = mkdtempSync(join(tmpdir(), 'codes-queued-'))
    const path = join(directory, 'rollout-thread.jsonl')
    const marker = (type: string) => JSON.stringify({ type: 'event_msg', payload: { type, turn_id: 'tui' } }) + '\n'
    try {
      writeFileSync(path, marker('task_started'))
      queue.state.status.type = 'notLoaded'
      queue.state.path = path
      await queue.processor.processThreadQueue('thread')
      queue.external('other-thread', 'idle')
      queue.external('thread', 'active')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.reads()).toHaveLength(1)
      expect(queue.starts()).toEqual([])
      appendFileSync(path, marker('task_complete'))
      queue.external('thread', 'idle')
      await vi.waitFor(() => expect(queue.starts()).toHaveLength(1))
      expect(queue.stopExternalActivity).toHaveBeenCalled()
    } finally {
      queue.processor.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

async function drainMessage(settings: Record<string, unknown>, fail = false) {
  const message = { id: 'queued', text: 'do the work', ...settings }
  storage.json = JSON.stringify({ 'thread-queue-state': { thread: [message] } })
  const rpc = vi.fn(async (method: string, _params: Record<string, unknown>) => {
    if (method === 'thread/read') return { thread: { turns: [], status: { type: 'idle' } } }
    if (method === 'config/read') return { config: { model: 'other-model', model_reasoning_effort: 'medium' } }
    if (fail && method === 'turn/start') throw new Error('temporary outage')
    return {}
  })
  const processor = new BackendQueueProcessor({ rpc, onNotification: () => () => undefined } as never)
  try {
    await processor.processThreadQueue('thread')
    return rpc.mock.calls.find(([method]) => method === 'turn/start')?.[1]
  } finally {
    processor.dispose()
  }
}

describe('queued turn settings', () => {
  it('does not probe the upstream thread after a completion with no local queue', async () => {
    vi.useFakeTimers()
    const queue = queuedThread()
    try {
      queue.notify('turn/completed')
      await vi.advanceTimersByTimeAsync(60_000)
      expect(queue.rpc).not.toHaveBeenCalled()
    } finally {
      queue.processor.dispose()
    }
  })

  it('resumes queued work without hydrating the complete thread history', async () => {
    storage.json = JSON.stringify({
      'thread-queue-state': { thread: [{ id: 'queued', text: 'do the work', collaborationMode: 'default' }] },
    })
    const rpc = vi.fn(async (method: string, _params: Record<string, unknown>) => {
      if (method === 'thread/read') return { thread: { turns: [], status: { type: 'idle' } } }
      if (method === 'config/read') return { config: { model: 'other-model', model_reasoning_effort: 'medium' } }
      return {}
    })
    const processor = new BackendQueueProcessor({ rpc, onNotification: () => () => undefined } as never)
    try {
      await processor.processThreadQueue('thread')
      expect(rpc.mock.calls.find(([method]) => method === 'thread/read')?.[1]).toEqual({
        threadId: 'thread', includeTurns: false,
      })
      expect(rpc.mock.calls.find(([method]) => method === 'thread/resume')?.[1]).toMatchObject({
        threadId: 'thread', persistExtendedHistory: true, excludeTurns: true,
      })
    } finally {
      processor.dispose()
    }
  })

  it.each(['persistent', ''])('keeps the submitted effort "%s" through queue persistence and drain', async (reasoningEffort) => {
    const params = await drainMessage({ collaborationMode: 'plan', modelId: 'submitted-model', reasoningEffort })
    expect(params).toMatchObject({
      model: 'submitted-model',
      collaborationMode: { mode: 'plan', settings: { model: 'submitted-model', reasoning_effort: reasoningEffort || null } },
    })
    expect(params?.effort).toBe(reasoningEffort || undefined)
    expect(JSON.parse(storage.json)).not.toHaveProperty('thread-queue-state')
  })

  it.each(['fast', null])('keeps permissions and explicit tier %s through a failed start and retry', async (serviceTier) => {
    const permissionOverrides = { permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: 'auto_review' }
    await drainMessage({
      modelId: 'submitted-model', serviceTier,
      permissionOverrides: { ...permissionOverrides, serviceTier: 'other', model: 'other', threadId: 'other', input: [] },
    }, true)
    const [restored] = JSON.parse(storage.json)['thread-queue-state'].thread
    expect(restored.permissionOverrides).toEqual(permissionOverrides)
    const params = await drainMessage(restored)
    expect(params).toMatchObject({
      threadId: 'thread', model: 'submitted-model', input: [{ text: 'do the work' }], serviceTier, ...permissionOverrides,
    })
    expect(params).not.toHaveProperty('permissionOverrides')
  })

  it('restores granular approval and custom sandbox fields only', async () => {
    const granular = { sandbox_approval: false, rules: false, skill_approval: false, request_permissions: true, mcp_elicitations: true }
    const sandboxPolicy = {
      type: 'workspaceWrite', writableRoots: ['/tmp/project'], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: true,
    }
    const params = await drainMessage({
      modelId: 'submitted-model',
      permissionOverrides: {
        approvalPolicy: { granular: { ...granular, unknown: true } },
        sandboxPolicy: { ...sandboxPolicy, unknown: true }, permissions: null,
      },
    })
    expect(params?.approvalPolicy).toEqual({ granular })
    expect(params?.sandboxPolicy).toEqual(sandboxPolicy)
    expect(params).not.toHaveProperty('permissions')
  })

  it.each([
    undefined,
    { approvalsReviewer: 'unknown', approvalPolicy: 'never' },
    { permissions: ':workspace', sandboxPolicy: { type: 'dangerFullAccess' } },
  ])('inherits settings for automated messages or invalid snapshots: %j', async (permissionOverrides) => {
    const params = await drainMessage({ permissionOverrides })
    expect(params).toEqual({
      threadId: 'thread', input: [{ type: 'text', text: 'do the work' }], effort: 'medium',
      collaborationMode: { mode: 'default', settings: { model: 'other-model', reasoning_effort: 'medium', developer_instructions: null } },
    })
  })
})
