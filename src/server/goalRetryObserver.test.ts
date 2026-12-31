import { describe, expect, it, vi } from 'vitest'
import { GoalRetryObserver, type GoalRetryStartWatch } from './goalRetryObserver'
import type { GoalRetryLink } from '../types/goalRetryLinks'

const threadId = 'thread'
const failure = { message: 'Model capacity unavailable', codexErrorInfo: 'serverOverloaded' }
const goal = (status = 'active', updatedAt = 1) => ({
  threadId, objective: 'Keep working', createdAt: 1, updatedAt, status, tokenBudget: null,
  tokensUsed: 0, timeUsedSeconds: 0,
})
const turn = (id: string, status = 'inProgress', extras: Record<string, unknown> = {}) => ({
  id, status, items: [], clientTurnId: null, rootTurnId: null, ...extras,
})

function fixture(sourceVerified: boolean | undefined = true, observeActivity = false) {
  const links = new Map<string, GoalRetryLink[]>()
  const store = {
    list: vi.fn(async (thread: string) => links.get(thread) ?? []),
    record: vi.fn(async (thread: string, failedTurnId: string, resumedTurnId: string) => {
      links.set(thread, [...(links.get(thread) ?? []), { failedTurnId, resumedTurnId }])
      return true
    }),
    clear: vi.fn(async (thread: string) => { links.delete(thread) }),
  }
  const publish = vi.fn()
  const verify = vi.fn(async (_thread: string, _turnId: string) => sourceVerified === true)
  const publishActivity = vi.fn()
  const early = vi.fn(async (_turnId: string) => true)
  const observer = new GoalRetryObserver(store, publish, sourceVerified === undefined ? undefined : verify, observeActivity ? publishActivity : undefined)
  const event = (method: string, payload: Record<string, unknown>) => observer.notification(method, { threadId, ...payload })
  const attach = () => observer.beforeRpc('thread/resume', { threadId })?.({ thread: { id: threadId } })
  const source = (id = 'A') => {
    event('thread/goal/updated', { goal: goal() })
    event('turn/started', { turn: turn(id) })
    event('turn/completed', { turn: turn(id, 'failed', { error: failure }) })
    event('thread/goal/updated', { goal: goal('blocked', 2), turnId: id })
  }
  const activate = (watchStart?: GoalRetryStartWatch) => observer.beforeRpc('thread/goal/set', { threadId, origin: 'automatic', status: 'active' }, undefined, observeActivity ? early : undefined, watchStart)
  const successor = (id = 'B', status = 'completed') => {
    event('turn/started', { turn: turn(id) })
    event('thread/goal/updated', { goal: goal(status === 'failed' ? 'blocked' : 'complete', 4), turnId: id })
    event('turn/completed', { turn: turn(id, status, status === 'failed' ? { error: failure } : {}) })
  }
  return { observer, store, publish, verify, early, publishActivity, links, event, attach, source, activate, successor }
}

describe('prospective native Goal retry display associations', () => {
  it('persists an acknowledged owned same-Goal continuation and publishes once after disk', async () => {
    const f = fixture()
    f.attach(); f.source()
    f.activate()?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    f.event('thread/goal/updated', { goal: goal('complete', 4), turnId: 'B' })
    expect(f.store.record).not.toHaveBeenCalled()
    f.event('turn/completed', { turn: turn('B', 'completed') })
    expect(f.publish).not.toHaveBeenCalled()
    expect(await f.observer.list(threadId)).toEqual([{ failedTurnId: 'A', resumedTurnId: 'B' }])
    expect(f.publish).toHaveBeenCalledExactlyOnceWith(threadId, { failedTurnId: 'A', resumedTurnId: 'B' })
    f.event('turn/completed', { turn: turn('B', 'completed') })
    await f.observer.list(threadId)
    expect(f.store.record).toHaveBeenCalledOnce()
  })

  it('accepts complete native events before the successful activation receipt', async () => {
    const f = fixture()
    f.attach(); f.source()
    const receipt = f.activate()
    f.successor()
    expect(await f.observer.list(threadId)).toEqual([])
    receipt?.({ goal: goal('active', 3) })
    expect(await f.observer.list(threadId)).toEqual([{ failedTurnId: 'A', resumedTurnId: 'B' }])
  })

  it.each(['start', 'goal-update', 'start-and-goal-update', 'explicit-start', 'independent-failure'])(
    'retains completed B through later C %s before the activation receipt', async following => {
      const f = fixture()
      f.attach(); f.source()
      const receipt = f.activate()
      f.successor()
      expect(await f.observer.list(threadId)).toEqual([])
      if (following === 'explicit-start') f.observer.beforeRpc('turn/start', { threadId, input: [{ type: 'text', text: 'Independent task' }] })
      if (following !== 'goal-update') f.event('turn/started', { turn: turn('C') })
      if (following !== 'start') f.event('thread/goal/updated', { goal: goal('active', 5), turnId: 'C' })
      if (following === 'explicit-start') f.event('item/completed', { turnId: 'C', item: { type: 'userMessage', id: 'independent-input', content: [] } })
      if (following === 'independent-failure') {
        f.event('turn/completed', { turn: turn('C', 'failed', { error: { message: 'Independent failure', codexErrorInfo: 'other' } }) })
        f.event('thread/goal/updated', { goal: goal('blocked', 6), turnId: 'C' })
      }
      receipt?.({ goal: goal('active', 3) })
      expect(await f.observer.list(threadId)).toEqual([{ failedTurnId: 'A', resumedTurnId: 'B' }])
      expect(f.verify).toHaveBeenCalledExactlyOnceWith(threadId, 'B')
      expect(f.publish).toHaveBeenCalledExactlyOnceWith(threadId, { failedTurnId: 'A', resumedTurnId: 'B' })
    },
  )

  it.each(['before-receipt', 'after-receipt'])(
    'accepts the exact completed B Goal update %s after C starts', async timing => {
      const f = fixture()
      f.attach(); f.source()
      const receipt = f.activate()
      f.event('turn/started', { turn: turn('B') })
      f.event('turn/completed', { turn: turn('B', 'completed') })
      f.event('turn/started', { turn: turn('C') })
      f.event('thread/goal/updated', { goal: goal('active', 5), turnId: 'C' })
      if (timing === 'after-receipt') receipt?.({ goal: goal('active', 3) })
      f.event('thread/goal/updated', { goal: goal('complete', 4), turnId: 'B' })
      if (timing === 'before-receipt') receipt?.({ goal: goal('active', 3) })
      expect(await f.observer.list(threadId)).toEqual([{ failedTurnId: 'A', resumedTurnId: 'B' }])
    },
  )

  it.each(['missing', 'rejected', 'wrong-goal', 'no-B-goal-update', 'unverified'])(
    'does not confirm completed B after C for %s evidence', async missing => {
      const f = fixture(missing !== 'unverified')
      f.attach(); f.source()
      const receipt = f.activate()
      f.event('turn/started', { turn: turn('B') })
      if (missing !== 'no-B-goal-update') f.event('thread/goal/updated', { goal: goal('complete', 4), turnId: 'B' })
      f.event('turn/completed', { turn: turn('B', 'completed') })
      f.event('turn/started', { turn: turn('C') })
      f.event('thread/goal/updated', { goal: goal('active', 5), turnId: 'C' })
      if (missing === 'rejected') receipt?.(undefined, true)
      else if (missing !== 'missing') receipt?.({ goal: { ...goal('active', 3), ...(missing === 'wrong-goal' ? { objective: 'Different' } : {}) } })
      expect(await f.observer.list(threadId)).toEqual([])
      expect(f.store.record).not.toHaveBeenCalled()
      expect(f.publish).not.toHaveBeenCalled()
    },
  )

  it.each(['reset', 'clear', 'revert', 'delete', 'unsubscribe', 'closed', 'unloaded', 'external', 'goal-clear', 'late-B-input'])(
    'revokes completed B before a late receipt on %s', async action => {
      const f = fixture()
      f.attach(); f.source()
      const receipt = f.activate()
      f.successor()
      f.event('turn/started', { turn: turn('C') })
      if (action === 'reset') f.observer.reset()
      if (action === 'clear') await f.observer.clear(threadId)
      if (action === 'revert') f.observer.beforeRpc('thread/revert', { threadId })
      if (action === 'delete') f.observer.beforeRpc('thread/delete', { threadId })
      if (action === 'unsubscribe') f.observer.beforeRpc('thread/unsubscribe', { threadId })
      if (action === 'closed') f.event('thread/closed', {})
      if (action === 'unloaded') f.event('thread/status/changed', { status: { type: 'notLoaded' } })
      if (action === 'external') f.observer.external(threadId)
      if (action === 'goal-clear') f.event('thread/goal/cleared', {})
      if (action === 'late-B-input') f.event('item/completed', { turnId: 'B', item: { type: 'userMessage', id: 'late-B-input', content: [] } })
      receipt?.({ goal: goal('active', 3) })
      expect(await f.observer.list(threadId)).toEqual([])
      expect(f.verify).not.toHaveBeenCalled()
      expect(f.store.record).not.toHaveBeenCalled()
      expect(f.publish).not.toHaveBeenCalled()
    },
  )

  it('does not let a rejected completed activation cancel a later retry intent', async () => {
    const f = fixture()
    f.attach(); f.source()
    const first = f.activate()
    f.successor('B', 'failed')
    const second = f.activate()
    f.event('turn/started', { turn: turn('C') })
    first?.(undefined, true)
    f.event('thread/goal/updated', { goal: goal('complete', 6), turnId: 'C' })
    f.event('turn/completed', { turn: turn('C', 'completed') })
    second?.({ goal: goal('active', 5) })
    expect(await f.observer.list(threadId)).toEqual([{ failedTurnId: 'B', resumedTurnId: 'C' }])
    expect(f.verify).toHaveBeenCalledExactlyOnceWith(threadId, 'C')
  })

  it('does not infer source attribution from native writer ownership alone', async () => {
    const f = fixture(false)
    f.attach(); f.source()
    f.activate()?.({ goal: goal('active', 3) })
    f.successor()
    expect(await f.observer.list(threadId)).toEqual([])
    expect(f.store.record).not.toHaveBeenCalled()
  })

  it('retains a chain when the successor itself fails before its receipt', async () => {
    const f = fixture()
    f.attach(); f.source()
    const first = f.activate()
    f.successor('B', 'failed')
    first?.({ goal: goal('active', 3) })
    f.activate()?.({ goal: goal('active', 5) })
    f.event('turn/started', { turn: turn('C') })
    f.event('thread/goal/updated', { goal: goal('complete', 6), turnId: 'C' })
    f.event('turn/completed', { turn: turn('C', 'completed') })
    expect(await f.observer.list(threadId)).toEqual([
      { failedTurnId: 'A', resumedTurnId: 'B' }, { failedTurnId: 'B', resumedTurnId: 'C' },
    ])
  })

  it.each(['rejected', 'no-successor', 'no-goal-turn', 'no-completion', 'unowned'])('keeps failures for %s evidence', async kind => {
    const f = fixture()
    if (kind !== 'unowned') f.attach()
    f.source()
    const receipt = f.activate()
    if (kind === 'rejected') receipt?.(undefined, true)
    else receipt?.({ goal: goal('active', 3) })
    if (kind === 'no-goal-turn' || kind === 'no-completion') f.event('turn/started', { turn: turn('B') })
    if (kind === 'no-goal-turn') f.event('turn/completed', { turn: turn('B', 'completed') })
    if (kind === 'no-completion') f.event('thread/goal/updated', { goal: goal('complete', 4), turnId: 'B' })
    if (kind === 'unowned' || kind === 'rejected') f.successor()
    expect(await f.observer.list(threadId)).toEqual([])
    expect(f.publish).not.toHaveBeenCalled()
  })

  it.each(['turn/start', 'turn/steer', 'turn/interrupt', 'review/start', 'thread/shellCommand',
    'thread/realtime/start', 'thread/realtime/appendText', 'thread/compact/start', 'thread/goal/clear',
    'thread/unsubscribe', 'thread/resume', 'thread/fork', 'thread/revert', 'thread/delete'])('cancels on competing %s', async method => {
    const f = fixture()
    f.attach(); f.source()
    f.activate()?.({ goal: goal('active', 3) })
    f.observer.beforeRpc(method, { threadId })
    f.successor()
    expect(await f.observer.list(threadId)).toEqual([])
  })

  it('invalidates a blocked source before a competing empty-input start is acknowledged', async () => {
    const f = fixture()
    f.attach(); f.source()
    f.observer.beforeRpc('turn/start', { threadId, input: [], turnTrigger: 'reconnect' })
    f.activate()?.({ goal: goal('active', 3) })
    f.successor()
    expect(await f.observer.list(threadId)).toEqual([])
  })

  it('does not let an evicted state confirm through its late activation receipt', async () => {
    const f = fixture()
    f.attach(); f.source()
    const receipt = f.activate()
    f.successor()
    for (let i = 0; i < 128; i++) f.observer.notification('thread/status/changed', { threadId: 'other-' + i, status: { type: 'idle' } })
    f.observer.external(threadId)
    receipt?.({ goal: goal('active', 3) })
    expect(await f.observer.list(threadId)).toEqual([])
  })

  it('cannot revive an attachment receipt after external activity or reset', async () => {
    for (const release of ['external', 'reset']) {
      const f = fixture()
      const receipt = f.observer.beforeRpc('thread/resume', { threadId })
      if (release === 'external') f.observer.external(threadId)
      else f.observer.reset()
      receipt?.({ thread: { id: threadId } })
      f.source(); f.activate()?.({ goal: goal('active', 3) }); f.successor()
      expect(await f.observer.list(threadId)).toEqual([])
    }
  })

  it.each(['user-item', 'client-id', 'different-root', 'unknown-items-view', 'other-goal', 'other-turn',
    'pause', 'clear', 'unload', 'external', 'reset', 'completion-without-start', 'replayed-start'])('rejects %s successors', async kind => {
    const f = fixture()
    f.attach(); f.source()
    f.activate()?.({ goal: goal('active', 3) })
    if (kind === 'external') f.observer.external(threadId)
    if (kind === 'reset') f.observer.reset()
    if (kind === 'unload') f.event('thread/status/changed', { status: { type: 'notLoaded' } })
    if (kind === 'clear') f.event('thread/goal/cleared', {})
    if (kind === 'pause') f.event('thread/goal/updated', { goal: goal('paused', 4) })
    const extras = kind === 'client-id' ? { clientTurnId: 'client' }
      : kind === 'different-root' ? { rootTurnId: 'independent' }
      : kind === 'unknown-items-view' ? { itemsView: 'unknown' } : {}
    const nextId = kind === 'replayed-start' ? 'A' : 'B'
    if (kind !== 'completion-without-start') f.event('turn/started', { turn: turn(nextId, 'inProgress', extras) })
    if (kind === 'other-turn') f.event('turn/started', { turn: turn('C') })
    if (kind === 'user-item') f.event('item/completed', { turnId: 'B', item: { id: 'user', type: 'userMessage', content: [] } })
    f.event('thread/goal/updated', {
      goal: { ...goal('complete', 5), ...(kind === 'other-goal' ? { objective: 'Different' } : {}) }, turnId: nextId,
    })
    f.event('turn/completed', { turn: turn(nextId, 'completed', extras) })
    expect(await f.observer.list(threadId)).toEqual([])
  })

  it.each(['user', 'budget', 'objective'])('does not use a %s activation', async kind => {
    const f = fixture()
    f.attach(); f.source()
    const request = { threadId, status: 'active', origin: kind === 'user' ? 'user' : 'automatic',
      ...(kind === 'budget' ? { tokenBudget: null } : kind === 'objective' ? { objective: 'Keep working' } : {}) }
    f.observer.beforeRpc('thread/goal/set', request)?.({ goal: goal('active', 3) })
    f.successor()
    expect(await f.observer.list(threadId)).toEqual([])
  })

  it('keeps final answered turns and nonrecoverable failures outside retry links', async () => {
    for (const extras of [
      { error: { message: 'Insufficient credits', codexErrorInfo: 'rateLimitExceeded' } },
      { error: failure, items: [{ id: 'answer', type: 'agentMessage', text: 'Done', phase: 'final_answer' }] },
    ]) {
      const f = fixture()
      f.attach()
      f.event('thread/goal/updated', { goal: goal() })
      f.event('turn/started', { turn: turn('A') })
      f.event('turn/completed', { turn: turn('A', 'failed', extras) })
      f.event('thread/goal/updated', { goal: goal('blocked', 2), turnId: 'A' })
      f.activate()?.({ goal: goal('active', 3) })
      f.successor()
      expect(await f.observer.list(threadId)).toEqual([])
    }
  })

  it('preserves unrelated stored links across runtime reset and reads without creating work', async () => {
    const f = fixture()
    const stored = [{ failedTurnId: 'old', resumedTurnId: 'recovered' }]
    f.links.set(threadId, stored)
    f.observer.reset()
    expect(await f.observer.list(threadId)).toEqual(stored)
    expect(await f.observer.list('fork')).toEqual([])
    expect(f.store.record).not.toHaveBeenCalled()
    expect(f.publish).not.toHaveBeenCalled()
  })

  it('serializes deletion after an already-running write and suppresses its late event', async () => {
    const f = fixture()
    let finish!: (value: boolean) => void
    const record = f.store.record.getMockImplementation()!
    f.store.record.mockImplementationOnce(async (...args) => {
      await new Promise<boolean>(resolve => { finish = resolve })
      return record(...args)
    })
    f.attach(); f.source()
    f.activate()?.({ goal: goal('active', 3) })
    f.successor()
    await vi.waitFor(() => expect(f.store.record).toHaveBeenCalledOnce())
    const cleared = f.observer.clear(threadId)
    finish(true)
    await cleared
    expect(await f.observer.list(threadId)).toEqual([])
    expect(f.store.clear).toHaveBeenCalledOnce()
    expect(f.publish).not.toHaveBeenCalled()
  })

  it('does not publish failed persistence and does not let storage break native flow', async () => {
    const f = fixture()
    f.store.record.mockRejectedValueOnce(new Error('disk'))
    f.attach(); f.source()
    f.activate()?.({ goal: goal('active', 3) })
    f.successor()
    expect(await f.observer.list(threadId)).toEqual([])
    expect(f.publish).not.toHaveBeenCalled()
  })

  it('accepts current native notLoaded starts and summary completions with independently confirmed provenance', async () => {
    const f = fixture()
    f.attach()
    f.event('thread/goal/updated', { goal: goal() })
    f.event('turn/started', { turn: turn('A', 'inProgress', { itemsView: 'notLoaded', rootTurnId: 'A' }) })
    f.event('turn/completed', { turn: turn('A', 'failed', { itemsView: 'notLoaded', rootTurnId: 'A', error: failure }) })
    f.event('thread/goal/updated', { goal: goal('blocked', 2), turnId: 'A' })
    f.activate()?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B', 'inProgress', { itemsView: 'notLoaded', rootTurnId: 'B' }) })
    f.event('thread/goal/updated', { goal: goal('complete', 4), turnId: 'B' })
    f.event('turn/completed', { turn: turn('B', 'completed', { itemsView: 'summary', rootTurnId: 'B',
      items: [{ id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Recovered' }] }) })
    expect(await f.observer.list(threadId)).toEqual([{ failedTurnId: 'A', resumedTurnId: 'B' }])
    expect(f.verify).toHaveBeenCalledExactlyOnceWith(threadId, 'B')
  })

  it('retains normal multi-agent work within a proven native Goal retry', async () => {
    const f = fixture()
    f.attach(); f.source(); f.activate()?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    for (const type of ['collabAgentToolCall', 'subAgentActivity', 'sleep']) {
      f.event('item/started', { turnId: 'B', item: { id: type, type } })
      f.event('item/completed', { turnId: 'B', item: { id: type, type } })
    }
    f.event('thread/goal/updated', { goal: goal('complete', 4), turnId: 'B' })
    f.event('turn/completed', { turn: turn('B', 'completed') })
    expect(await f.observer.list(threadId)).toEqual([{ failedTurnId: 'A', resumedTurnId: 'B' }])
  })

  it('does not hide failures when provenance verification rejects or throws', async () => {
    for (const rejected of [false, true]) {
      const f = fixture()
      if (rejected) f.verify.mockRejectedValueOnce(new Error('source unavailable'))
      else f.verify.mockResolvedValueOnce(false)
      f.attach(); f.source(); f.activate()?.({ goal: goal('active', 3) }); f.successor()
      expect(await f.observer.list(threadId)).toEqual([])
      expect(f.store.record).not.toHaveBeenCalled()
      expect(f.publish).not.toHaveBeenCalled()
    }
  })

  it.each(['external', 'reset', 'clear', 'goal-clear', 'input'])('invalidates delayed provenance on %s', async action => {
    const f = fixture()
    let finish!: (value: boolean) => void
    f.verify.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    f.attach(); f.source(); f.activate()?.({ goal: goal('active', 3) }); f.successor()
    await vi.waitFor(() => expect(f.verify).toHaveBeenCalledOnce())
    let clearing: Promise<void> | undefined
    if (action === 'external') f.observer.external(threadId)
    if (action === 'reset') f.observer.reset()
    if (action === 'clear') clearing = f.observer.clear(threadId)
    if (action === 'goal-clear') f.event('thread/goal/cleared', {})
    if (action === 'input') f.event('item/completed', { turnId: 'B', item: { type: 'userMessage', id: 'manual', content: [] } })
    finish(true)
    await clearing
    expect(await f.observer.list(threadId)).toEqual([])
    expect(f.store.record).not.toHaveBeenCalled()
    expect(f.publish).not.toHaveBeenCalled()
  })

  it.each([false, true])('can confirm a completed retry after a later turn starts (explicit=%s)', async explicit => {
    const f = fixture()
    let finish!: (value: boolean) => void
    f.verify.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    f.attach(); f.source(); f.activate()?.({ goal: goal('active', 3) }); f.successor()
    if (explicit) f.observer.beforeRpc('turn/start', { threadId, input: [{ type: 'text', text: 'A new task' }] })
    f.event('turn/started', { turn: turn('C', 'inProgress', { rootTurnId: 'C', itemsView: 'notLoaded' }) })
    f.event('thread/goal/updated', { goal: goal('active', 5), turnId: 'C' })
    f.event('item/completed', { turnId: 'C', item: { type: 'userMessage', id: 'other-input', content: [] } })
    await vi.waitFor(() => expect(f.verify).toHaveBeenCalledOnce())
    finish(true)
    expect(await f.observer.list(threadId)).toEqual([{ failedTurnId: 'A', resumedTurnId: 'B' }])
    expect(f.publish).toHaveBeenCalledOnce()
  })

  it('captures a separate provenance verifier before each automatic native activation', async () => {
    const f = fixture()
    const verifiers: Array<ReturnType<typeof vi.fn<(id: string) => Promise<boolean>>>> = []
    const prepare = vi.fn((_threadId: string) => {
      const verify = vi.fn(async (_turnId: string) => true)
      verifiers.push(verify)
      return verify
    })
    const observer = new GoalRetryObserver(f.store, f.publish)
    const event = (method: string, payload: Record<string, unknown>) => observer.notification(method, { threadId, ...payload })
    observer.beforeRpc('thread/resume', { threadId })?.({ thread: { id: threadId } })
    event('thread/goal/updated', { goal: goal() })
    event('turn/started', { turn: turn('A') })
    event('turn/completed', { turn: turn('A', 'failed', { error: failure }) })
    event('thread/goal/updated', { goal: goal('blocked', 2), turnId: 'A' })
    const activate = () => observer.beforeRpc('thread/goal/set', { threadId, status: 'active', origin: 'automatic' }, prepare(threadId))
    const first = activate()
    expect(prepare).toHaveBeenCalledExactlyOnceWith(threadId)
    event('turn/started', { turn: turn('B') })
    event('thread/goal/updated', { goal: goal('blocked', 4), turnId: 'B' })
    event('turn/completed', { turn: turn('B', 'failed', { error: failure }) })
    first?.({ goal: goal('active', 3) })
    const second = activate()
    expect(prepare).toHaveBeenCalledTimes(2)
    event('turn/started', { turn: turn('C') })
    event('thread/goal/updated', { goal: goal('complete', 6), turnId: 'C' })
    event('turn/completed', { turn: turn('C', 'completed') })
    second?.({ goal: goal('active', 5) })
    expect(await observer.list(threadId)).toEqual([
      { failedTurnId: 'A', resumedTurnId: 'B' }, { failedTurnId: 'B', resumedTurnId: 'C' },
    ])
    expect(verifiers[0]).toHaveBeenCalledExactlyOnceWith('B')
    expect(verifiers[1]).toHaveBeenCalledExactlyOnceWith('C')
  })
})

describe('temporary proven Goal retry activity', () => {
  const link = { failedTurnId: 'A', resumedTurnId: 'B' }
  const rawGoal = () => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Synthetic fixture Goal input.' }],
    internal_chat_message_metadata_passthrough: { turn_id: 'B', content_item_kinds: ['goal.internal_context'],
      content_item_metadata: [{ provenance: { type: 'harness', hook: false } }] } })
  function start(f: ReturnType<typeof fixture>, accepted = true) {
    f.attach(); f.source()
    const receipt = f.activate()
    if (accepted) receipt?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    f.event('thread/goal/updated', { goal: goal('active', 4), turnId: 'B' })
    return receipt
  }

  function startAfterReply(method: string, phase?: string) {
    const session = fixture(true, true)
    session.attach()
    session.event('thread/goal/updated', { goal: goal() })
    session.event('turn/started', { turn: turn('A') })
    const item = { id: 'reply', type: 'agentMessage', text: 'Progress', ...(phase ? { phase } : {}) }
    if (method !== 'turn/completed') session.event(method, { turnId: 'A', item })
    const items = method === 'turn/completed' ? [item] : []
    session.event('turn/completed', { turn: turn('A', 'failed', { error: failure, items }) })
    session.event('thread/goal/updated', { goal: goal('blocked', 2), turnId: 'A' })
    session.activate()?.({ goal: goal('active', 3) })
    session.event('turn/started', { turn: turn('B') })
    return session
  }

  it.each(['item/started', 'item/completed', 'turn/completed'])(
    'allows a verified Goal retry after partial_answer in %s', async method => {
      const session = startAfterReply(method, 'partial_answer')
      expect(session.observer.activity(threadId)).toBeNull()
      await vi.waitFor(() => expect(session.observer.activity(threadId)).toEqual(link))
      expect(session.early).toHaveBeenCalledExactlyOnceWith('B')
      expect(session.store.record).not.toHaveBeenCalled()
      session.event('thread/goal/updated', { goal: goal('complete', 4), turnId: 'B' })
      session.event('turn/completed', { turn: turn('B', 'completed') })
      expect(await session.observer.list(threadId)).toEqual([link])
      expect(session.verify).toHaveBeenCalledExactlyOnceWith(threadId, 'B')
      expect(session.observer.activity(threadId)).toBeNull()
    },
  )

  it.each(['item/completed', 'turn/completed'])(
    'keeps final and unclassified answers in %s outside Goal retries', async method => {
      for (const phase of ['final_answer', undefined, 'unknown']) {
        const session = startAfterReply(method, phase)
        session.event('thread/goal/updated', { goal: goal('complete', 4), turnId: 'B' })
        session.event('turn/completed', { turn: turn('B', 'completed') })
        expect(await session.observer.list(threadId)).toEqual([])
        expect(session.early).not.toHaveBeenCalled()
        expect(session.verify).not.toHaveBeenCalled()
      }
    },
  )

  it('publishes an exact ephemeral pair only after activation and native startup are proved', async () => {
    const f = fixture(true, true)
    const receipt = start(f, false)
    expect(f.observer.activity(threadId)).toBeNull()
    expect(f.early).not.toHaveBeenCalled()
    receipt?.({ goal: goal('active', 3) })
    await vi.waitFor(() => expect(f.publishActivity).toHaveBeenCalledExactlyOnceWith(threadId, link, true))
    expect(f.observer.activity(threadId)).toEqual(link)
    expect(await f.observer.list(threadId)).toEqual([])
    expect(f.store.record).not.toHaveBeenCalled()
  })

  it.each(['before', 'after'])('uses the flushed Goal barrier %s receipt without a turn-specific Goal update', async timing => {
    const f = fixture(true, true)
    f.attach(); f.source()
    const receipt = f.activate()
    if (timing === 'before') receipt?.({ goal: goal('active', 3) })
    if (timing === 'before') f.early.mockResolvedValueOnce(false)
    f.event('turn/started', { turn: turn('B') })
    if (timing === 'before') await vi.waitFor(() => expect(f.early).toHaveBeenCalledOnce())
    f.event('rawResponseItem/completed', { turnId: 'B', item: rawGoal() })
    if (timing === 'after') receipt?.({ goal: goal('active', 3) })
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    expect(f.early).toHaveBeenCalledTimes(timing === 'before' ? 2 : 1)
    expect(f.verify).not.toHaveBeenCalled()
    expect(f.store.record).not.toHaveBeenCalled()
  })

  it('remembers a flushed Goal barrier before the activation receipt', async () => {
    const f = fixture(true, true)
    f.attach(); f.source()
    const receipt = f.activate()
    f.event('turn/started', { turn: turn('B') })
    f.event('rawResponseItem/completed', { turnId: 'B', item: rawGoal() })
    expect(f.early).not.toHaveBeenCalled()
    receipt?.({ goal: goal('active', 3) })
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    expect(f.early).toHaveBeenCalledOnce()
  })

  it('does not spend the Goal barrier check on pre-input preparation or context', async () => {
    const f = fixture(true, true)
    f.early.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
    f.attach(); f.source(); f.activate()?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    await vi.waitFor(() => expect(f.early).toHaveBeenCalledTimes(1))
    f.event('item/started', { turnId: 'B', item: { id: 'prepare', type: 'contextCompaction' } })
    await vi.waitFor(() => expect(f.early).toHaveBeenCalledTimes(2))
    const context = rawGoal()
    context.internal_chat_message_metadata_passthrough.content_item_kinds = ['environments.environment_context']
    f.event('rawResponseItem/completed', { turnId: 'B', item: context })
    expect(f.early).toHaveBeenCalledTimes(2)
    f.event('rawResponseItem/completed', { turnId: 'B', item: rawGoal() })
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    for (let i = 0; i < 10; i++) {
      f.event('rawResponseItem/completed', { turnId: 'B', item: rawGoal() })
      f.event('item/agentMessage/delta', { turnId: 'B', delta: 'token' })
    }
    expect(f.early).toHaveBeenCalledTimes(3)
  })

  it('keeps a Goal barrier that arrives while a pre-input read is pending', async () => {
    const f = fixture(true, true)
    let finish!: (confirmed: boolean) => void
    f.early.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    f.attach(); f.source(); f.activate()?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    f.event('rawResponseItem/completed', { turnId: 'B', item: rawGoal() })
    finish(false)
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    expect(f.early).toHaveBeenCalledTimes(2)
  })

  it.each(['mail', 'ordinary', 'mixed', 'wrong-turn', 'agent-item', 'foreign-output', 'unknown-item'])('revokes activity on competing raw %s input', async kind => {
    const f = fixture(true, true)
    start(f)
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    const item: Record<string, any> = rawGoal()
    if (kind === 'mail') { item.role = 'assistant'; item.internal_chat_message_metadata_passthrough.content_item_kinds = ['multi_agent.inter_agent_message'] }
    if (kind === 'ordinary') item.internal_chat_message_metadata_passthrough.content_item_kinds = ['user.input']
    if (kind === 'wrong-turn') item.internal_chat_message_metadata_passthrough.turn_id = 'C'
    if (kind === 'agent-item') { item.type = 'agent_message'; delete item.internal_chat_message_metadata_passthrough }
    if (kind === 'foreign-output') { item.type = 'function_call'; item.internal_chat_message_metadata_passthrough.turn_id = 'C' }
    if (kind === 'unknown-item') { item.type = 'unknown'; delete item.internal_chat_message_metadata_passthrough }
    if (kind === 'mixed') {
      item.content.push({ type: 'input_text', text: 'Synthetic user input' })
      item.internal_chat_message_metadata_passthrough.content_item_kinds.push('user.input')
      item.internal_chat_message_metadata_passthrough.content_item_metadata.push({ provenance: { type: 'harness', hook: false } })
    }
    f.event('rawResponseItem/completed', { turnId: 'B', item })
    expect(f.observer.activity(threadId)).toBeNull()
    f.event('rawResponseItem/completed', { turnId: 'B', item: rawGoal() })
    expect(f.publishActivity).toHaveBeenCalledTimes(2)
    expect(f.publishActivity).toHaveBeenLastCalledWith(threadId, link, false)
  })

  it('revokes an in-flight proof when standalone native Agent mail arrives', async () => {
    const f = fixture(true, true)
    let finish!: (confirmed: boolean) => void
    f.early.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    start(f)
    f.event('rawResponseItem/completed', { turnId: 'B', item: { type: 'agent_message', message: 'Synthetic agent mail' } })
    finish(true)
    await Promise.resolve(); await Promise.resolve()
    expect(f.observer.activity(threadId)).toBeNull()
    expect(f.publishActivity).not.toHaveBeenCalled()
  })

  it.each(['pending', 'active'])('keeps %s B activity through replayed errors from settled A and X', async timing => {
    const session = fixture(true, true)
    session.attach()
    session.event('turn/started', { turn: turn('X') })
    session.event('turn/completed', { turn: turn('X', 'failed', { error: failure }) })
    session.source()
    session.activate()?.({ goal: goal('active', 3) })
    session.event('turn/started', { turn: turn('B') })
    if (timing === 'active') await vi.waitFor(() => expect(session.observer.activity(threadId)).toEqual(link))
    for (const turnId of ['X', 'A']) {
      session.event('error', { turnId, willRetry: true, error: failure })
      session.event('error', { turnId, willRetry: false, error: failure })
    }
    await Promise.resolve(); await Promise.resolve()
    expect(session.observer.activity(threadId)).toEqual(link)
    expect(session.publishActivity).toHaveBeenCalledExactlyOnceWith(threadId, link, true)
    expect(session.early).toHaveBeenCalledExactlyOnceWith('B')
    expect(session.store.record).not.toHaveBeenCalled()
  })

  it('does not treat a prior start alone as proof an error is stale', async () => {
    const session = fixture(true, true)
    session.event('turn/started', { turn: turn('X') })
    start(session)
    await vi.waitFor(() => expect(session.observer.activity(threadId)).toEqual(link))
    session.event('error', { turnId: 'X', willRetry: true, error: failure })
    expect(session.observer.activity(threadId)).toBeNull()
    expect(session.publishActivity).toHaveBeenLastCalledWith(threadId, link, false)
  })

  it('does not publish a pending source proof after an unrelated terminal error', async () => {
    const f = fixture(true, true)
    let finish!: (confirmed: boolean) => void
    f.early.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    start(f)
    f.event('error', { turnId: 'C', willRetry: false, error: failure })
    finish(true)
    await Promise.resolve(); await Promise.resolve()
    expect(f.observer.activity(threadId)).toBeNull()
    expect(f.publishActivity).not.toHaveBeenCalled()
  })

  it('releases terminal activity without a final association but accepts the later durable proof', async () => {
    const f = fixture(true, true)
    f.attach(); f.source(); f.activate()?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    f.event('rawResponseItem/completed', { turnId: 'B', item: rawGoal() })
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    f.event('turn/completed', { turn: turn('B', 'completed') })
    expect(f.observer.activity(threadId)).toBeNull()
    expect(await f.observer.list(threadId)).toEqual([])
    f.event('thread/goal/updated', { goal: goal('complete', 4), turnId: 'B' })
    expect(await f.observer.list(threadId)).toEqual([link])
    expect(f.publish).toHaveBeenCalledExactlyOnceWith(threadId, link)
    expect(f.publishActivity).toHaveBeenCalledTimes(2)
  })

  it.each(['item', 'error'])('tries once more on the first %s when startup was not yet flushed', async following => {
    const f = fixture(true, true)
    f.early.mockResolvedValueOnce(false)
    start(f)
    await vi.waitFor(() => expect(f.early).toHaveBeenCalledTimes(1))
    expect(f.observer.activity(threadId)).toBeNull()
    if (following === 'item') f.event('item/started', { turnId: 'B', item: { id: 'command', type: 'commandExecution' } })
    else f.event('error', { turnId: 'B', willRetry: true, error: failure })
    await vi.waitFor(() => expect(f.publishActivity).toHaveBeenCalledWith(threadId, link, true))
    for (let i = 0; i < 10; i++) {
      f.event('item/completed', { turnId: 'B', item: { id: 'command-' + i, type: 'commandExecution' } })
      f.event('error', { turnId: 'B', willRetry: true, error: failure })
    }
    await Promise.resolve()
    expect(f.early).toHaveBeenCalledTimes(2)
  })

  it('retries at most once if work arrives while the first startup read is pending', async () => {
    const f = fixture(true, true)
    let finish!: (value: boolean) => void
    f.early.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    start(f)
    for (let i = 0; i < 5; i++) f.event('item/started', { turnId: 'B', item: { id: 'command-' + i, type: 'commandExecution' } })
    expect(f.early).toHaveBeenCalledTimes(1)
    finish(false)
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    expect(f.early).toHaveBeenCalledTimes(2)
  })

  it.each([false, true])('never publishes stale startup after completion or cancellation (cancel=%s)', async cancel => {
    const f = fixture(true, true)
    let finish!: (value: boolean) => void
    f.early.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    start(f)
    if (cancel) f.observer.beforeRpc('turn/interrupt', { threadId })
    else f.event('turn/completed', { turn: turn('B', 'completed') })
    finish(true)
    await f.observer.list(threadId)
    expect(f.publishActivity).not.toHaveBeenCalled()
    expect(f.observer.activity(threadId)).toBeNull()
  })

  it('retains activity through final verification and publishes durability before clearing', async () => {
    const f = fixture(true, true)
    let finish!: (value: boolean) => void
    f.verify.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    start(f)
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    f.event('turn/completed', { turn: turn('B', 'completed') })
    await vi.waitFor(() => expect(f.verify).toHaveBeenCalledOnce())
    expect(f.observer.activity(threadId)).toEqual(link)
    finish(true)
    expect(await f.observer.list(threadId)).toEqual([link])
    expect(f.observer.activity(threadId)).toBeNull()
    expect(f.publishActivity).toHaveBeenLastCalledWith(threadId, link, false)
    expect(f.publish.mock.invocationCallOrder[0]).toBeLessThan(f.publishActivity.mock.invocationCallOrder[1]!)
  })

  it.each(['verification', 'store'])('restores the source after final %s rejects', async rejected => {
    const f = fixture(true, true)
    start(f)
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    if (rejected === 'verification') f.verify.mockResolvedValueOnce(false)
    else f.store.record.mockResolvedValueOnce(false)
    f.event('turn/completed', { turn: turn('B', 'completed') })
    expect(await f.observer.list(threadId)).toEqual([])
    expect(f.observer.activity(threadId)).toBeNull()
    expect(f.publishActivity).toHaveBeenLastCalledWith(threadId, link, false)
  })

  it.each(['steer', 'queue', 'clear', 'reset', 'revert', 'external', 'new-turn', 'goal', 'unscoped-error'])(
    'clears temporary activity immediately on %s', async action => {
      const f = fixture(true, true)
      start(f)
      await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
      if (action === 'steer') f.observer.beforeRpc('turn/steer', { threadId })
      if (action === 'queue') f.observer.beforeRpc('codes/queue/add', { threadId })
      if (action === 'clear') await f.observer.clear(threadId)
      if (action === 'reset') f.observer.reset()
      if (action === 'revert') f.observer.beforeRpc('thread/revert', { threadId })
      if (action === 'external') f.observer.external(threadId)
      if (action === 'new-turn') f.event('turn/started', { turn: turn('C') })
      if (action === 'goal') f.event('thread/goal/updated', { goal: { ...goal('active', 5), objective: 'Different' }, turnId: 'B' })
      if (action === 'unscoped-error') f.event('error', { error: failure, willRetry: false })
      expect(f.observer.activity(threadId)).toBeNull()
      expect(f.publishActivity).toHaveBeenLastCalledWith(threadId, link, false)
      expect(f.early).toHaveBeenCalledOnce()
    },
  )

  it('does not let a delayed old handoff clear a newer proven retry pair', async () => {
    const f = fixture(true, true)
    let finish!: (value: boolean) => void
    f.verify.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    start(f)
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    f.event('thread/goal/updated', { goal: goal('blocked', 5), turnId: 'B' })
    f.event('turn/completed', { turn: turn('B', 'failed', { error: failure }) })
    await vi.waitFor(() => expect(f.verify).toHaveBeenCalledOnce())
    f.activate()?.({ goal: goal('active', 6) })
    f.event('turn/started', { turn: turn('C') })
    f.event('thread/goal/updated', { goal: goal('active', 7), turnId: 'C' })
    const next = { failedTurnId: 'B', resumedTurnId: 'C' }
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(next))
    finish(true)
    expect(await f.observer.list(threadId)).toEqual([link])
    expect(f.observer.activity(threadId)).toEqual(next)
    expect(f.publishActivity.mock.calls.filter(call => call[2] === false)).toEqual([[threadId, link, false]])
  })
})

describe('scoped native Goal startup observation', () => {
  const link = { failedTurnId: 'A', resumedTurnId: 'B' }
  function watched() {
    const f = fixture(true, true)
    let notify!: (turnId: string) => void
    const stop = vi.fn()
    const watch = vi.fn((onStarted: (turnId: string) => void) => { notify = onStarted; return stop })
    f.attach(); f.source()
    const receipt = f.activate(watch)
    return { ...f, receipt, watch, stop, notify: (turnId = 'B') => notify(turnId) }
  }

  it.each(['source-start-receipt', 'source-receipt-start', 'start-source-receipt', 'receipt-start-source'])(
    'accepts exact append source with %s order before any model work', async order => {
      const f = watched()
      expect(f.watch).toHaveBeenCalledOnce()
      for (const phase of order.split('-')) {
        if (phase === 'source') f.notify()
        if (phase === 'start') f.event('turn/started', { turn: turn('B') })
        if (phase === 'receipt') f.receipt?.({ goal: goal('active', 3) })
      }
      await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
      expect(f.stop).toHaveBeenCalledOnce()
      expect(f.early).toHaveBeenCalledExactlyOnceWith('B')
      expect(f.publishActivity).toHaveBeenCalledExactlyOnceWith(threadId, link, true)
      expect(await f.observer.list(threadId)).toEqual([])
      expect(f.verify).not.toHaveBeenCalled()
      for (let index = 0; index < 20; index++) {
        f.event('item/started', { turnId: 'B', item: { id: 'command-' + index, type: 'commandExecution' } })
        f.event('item/agentMessage/delta', { turnId: 'B', delta: 'token' })
        f.notify()
      }
      expect(f.early).toHaveBeenCalledOnce()
      expect(f.stop).toHaveBeenCalledOnce()
    },
  )

  it('does not spend reads on public start or preparation while the source watch is pending', async () => {
    const f = watched()
    f.receipt?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    for (let index = 0; index < 10; index++) {
      f.event('item/started', { turnId: 'B', item: { id: 'prepare-' + index, type: 'contextCompaction' } })
      f.event('error', { turnId: 'B', error: failure, willRetry: true })
    }
    await Promise.resolve()
    expect(f.early).not.toHaveBeenCalled()
    expect(f.stop).not.toHaveBeenCalled()
    f.notify()
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    expect(f.early).toHaveBeenCalledOnce()
  })

  it('revokes a matching existing-tail native input while early source verification is pending', async () => {
    const f = watched()
    let finish!: (confirmed: boolean) => void
    f.early.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    f.receipt?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    f.notify()
    f.observer.invalidateActivity(threadId, 'B')
    finish(true)
    await Promise.resolve(); await Promise.resolve()
    expect(f.stop).toHaveBeenCalledOnce()
    expect(f.observer.activity(threadId)).toBeNull()
    expect(f.publishActivity).not.toHaveBeenCalled()
  })

  it('revokes an exact source ID latched before public start without accepting its late receipt', async () => {
    const f = watched()
    f.notify()
    f.observer.invalidateActivity(threadId, 'B')
    f.event('turn/started', { turn: turn('B') })
    f.receipt?.({ goal: goal('active', 3) })
    await Promise.resolve()
    expect(f.stop).toHaveBeenCalledOnce()
    expect(f.early).not.toHaveBeenCalled()
    expect(f.publishActivity).not.toHaveBeenCalled()
  })

  it('ignores stale input from A and invalid input scope while exact B activity is current', async () => {
    const f = watched()
    f.receipt?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    f.notify()
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    f.observer.invalidateActivity(threadId, 'A')
    f.observer.invalidateActivity(threadId, '')
    f.observer.invalidateActivity(threadId, 'unknown input turn with spaces')
    expect(f.observer.activity(threadId)).toEqual(link)
    expect(f.publishActivity).toHaveBeenCalledOnce()
    f.observer.invalidateActivity(threadId, 'B')
    expect(f.observer.activity(threadId)).toBeNull()
    expect(f.publishActivity).toHaveBeenLastCalledWith(threadId, link, false)
  })

  it('does not let a late B input cancel a newer exact B to C activity', async () => {
    const f = fixture(true, true)
    f.attach(); f.source()
    f.activate()?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    f.event('thread/goal/updated', { goal: goal('active', 4), turnId: 'B' })
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    f.event('thread/goal/updated', { goal: goal('blocked', 5), turnId: 'B' })
    f.event('turn/completed', { turn: turn('B', 'failed', { error: failure }) })
    await f.observer.list(threadId)
    f.activate()?.({ goal: goal('active', 6) })
    f.event('turn/started', { turn: turn('C') })
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual({ failedTurnId: 'B', resumedTurnId: 'C' }))
    const calls = f.publishActivity.mock.calls.length
    f.observer.invalidateActivity(threadId, 'B')
    expect(f.observer.activity(threadId)).toEqual({ failedTurnId: 'B', resumedTurnId: 'C' })
    expect(f.publishActivity).toHaveBeenCalledTimes(calls)
    f.observer.invalidateActivity(threadId, 'C')
    expect(f.observer.activity(threadId)).toBeNull()
    expect(await f.observer.list(threadId)).toEqual([link])
  })

  it('does not let an older completed handoff invalidate a newer startup watch', async () => {
    const f = watched()
    let finish!: (confirmed: boolean) => void
    f.verify.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    f.receipt?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    f.notify()
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    f.event('thread/goal/updated', { goal: goal('blocked', 5), turnId: 'B' })
    f.event('turn/completed', { turn: turn('B', 'failed', { error: failure }) })
    await vi.waitFor(() => expect(f.verify).toHaveBeenCalledOnce())
    let nextSource!: (turnId: string) => void
    const stop = vi.fn()
    f.activate(notify => { nextSource = notify; return stop })?.({ goal: goal('active', 6) })
    f.event('turn/started', { turn: turn('C') })
    // Starting C releases A/B display ownership. Its unrelated revision must
    // not discard the watch already armed for exact C.
    nextSource('C')
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual({ failedTurnId: 'B', resumedTurnId: 'C' }))
    finish(true)
    expect(await f.observer.list(threadId)).toEqual([link])
    expect(f.observer.activity(threadId)).toEqual({ failedTurnId: 'B', resumedTurnId: 'C' })
    expect(stop).toHaveBeenCalledOnce()
  })

  it.each(['rejected', 'wrong-goal', 'interrupt', 'queue', 'clear', 'reset', 'external', 'new-turn', 'complete'])(
    'disposes a pending startup watch on %s and rejects a late source callback', async action => {
      const f = watched()
      f.event('turn/started', { turn: turn('B') })
      if (action === 'rejected') f.receipt?.(undefined, true)
      else if (action === 'wrong-goal') f.receipt?.({ goal: { ...goal('active', 3), objective: 'Different' } })
      else {
        f.receipt?.({ goal: goal('active', 3) })
        if (action === 'interrupt') f.observer.beforeRpc('turn/interrupt', { threadId })
        if (action === 'queue') f.observer.beforeRpc('codes/queue/add', { threadId })
        if (action === 'clear') await f.observer.clear(threadId)
        if (action === 'reset') f.observer.reset()
        if (action === 'external') f.observer.external(threadId)
        if (action === 'new-turn') f.event('turn/started', { turn: turn('C') })
        if (action === 'complete') f.event('turn/completed', { turn: turn('B', 'completed') })
      }
      expect(f.stop).toHaveBeenCalledOnce()
      f.notify()
      await Promise.resolve(); await Promise.resolve()
      expect(f.early).not.toHaveBeenCalled()
      expect(f.publishActivity).not.toHaveBeenCalled()
      expect(f.observer.activity(threadId)).toBeNull()
    },
  )

  it('does not revive a cover if a delayed verifier finishes after reset', async () => {
    const f = watched()
    let finish!: (confirmed: boolean) => void
    f.early.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    f.receipt?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    f.notify()
    expect(f.early).toHaveBeenCalledOnce()
    f.observer.reset()
    finish(true)
    await Promise.resolve(); await Promise.resolve()
    expect(f.stop).toHaveBeenCalledOnce()
    expect(f.observer.activity(threadId)).toBeNull()
    expect(f.publishActivity).not.toHaveBeenCalled()
  })

  it('handles a synchronous source during installation and releases its cleanup exactly once', async () => {
    const f = fixture(true, true)
    f.attach(); f.source()
    const stop = vi.fn()
    const receipt = f.activate(notify => { notify('B'); return stop })
    expect(stop).toHaveBeenCalledOnce()
    receipt?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    f.observer.reset()
    expect(stop).toHaveBeenCalledOnce()
  })

  it('does not arm a source watcher without an eligible owned automatic Goal failure', () => {
    const f = fixture(true, true)
    const watch = vi.fn(() => vi.fn())
    f.activate(watch)
    f.attach(); f.source()
    f.observer.beforeRpc('thread/goal/set', { threadId, status: 'active', origin: 'user' }, undefined, f.early, watch)
    expect(watch).not.toHaveBeenCalled()
  })

  it('does not associate a proven source with a different public candidate', async () => {
    const f = watched()
    f.notify()
    f.event('turn/started', { turn: turn('C') })
    f.receipt?.({ goal: goal('active', 3) })
    await Promise.resolve()
    expect(f.stop).toHaveBeenCalledOnce()
    expect(f.early).not.toHaveBeenCalled()
    expect(f.publishActivity).not.toHaveBeenCalled()
  })

  it.each(['paused', 'different', 'cleared'])(
    'revokes pending source verification after an authoritative Goal getter is %s', async change => {
      const f = watched()
      let finish!: (confirmed: boolean) => void
      f.early.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      f.receipt?.({ goal: goal('active', 3) })
      f.event('turn/started', { turn: turn('B') })
      f.notify()
      const received = change === 'cleared' ? null : { ...goal(change === 'paused' ? 'paused' : 'active', 5),
        ...(change === 'different' ? { objective: 'A different Goal' } : {}) }
      f.observer.beforeRpc('thread/goal/get', { threadId })?.({ goal: received })
      finish(true)
      await Promise.resolve(); await Promise.resolve()
      expect(f.observer.activity(threadId)).toBeNull()
      expect(f.publishActivity).not.toHaveBeenCalled()
      expect(f.stop).toHaveBeenCalledOnce()
    },
  )

  it.each(['paused', 'different', 'cleared'])(
    'releases published activity after authoritative Goal getter is %s without corrupting completed durability', async change => {
      const f = watched()
      f.receipt?.({ goal: goal('active', 3) })
      f.event('turn/started', { turn: turn('B') })
      f.notify()
      await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
      const received = change === 'cleared' ? null : { ...goal(change === 'paused' ? 'paused' : 'active', 5),
        ...(change === 'different' ? { objective: 'A different Goal' } : {}) }
      f.observer.beforeRpc('thread/goal/get', { threadId })?.({ goal: received })
      expect(f.observer.activity(threadId)).toBeNull()
      expect(f.publishActivity).toHaveBeenLastCalledWith(threadId, link, false)
      expect(f.stop).toHaveBeenCalledOnce()
      expect(f.store.record).not.toHaveBeenCalled()
    },
  )

  it('ignores an older Goal getter and does not clear newer native Goal evidence with an old null response', async () => {
    const f = watched()
    f.receipt?.({ goal: goal('active', 3) })
    f.event('turn/started', { turn: turn('B') })
    f.notify()
    await vi.waitFor(() => expect(f.observer.activity(threadId)).toEqual(link))
    f.observer.beforeRpc('thread/goal/get', { threadId })?.({ goal: goal('paused', 2) })
    expect(f.observer.activity(threadId)).toEqual(link)
    const oldRead = f.observer.beforeRpc('thread/goal/get', { threadId })
    f.event('thread/goal/updated', { goal: goal('active', 6), turnId: 'B' })
    oldRead?.({ goal: null })
    expect(f.observer.activity(threadId)).toEqual(link)
    f.event('thread/goal/updated', { goal: goal('complete', 7), turnId: 'B' })
    f.event('turn/completed', { turn: turn('B', 'completed') })
    expect(await f.observer.list(threadId)).toEqual([link])
  })
})
