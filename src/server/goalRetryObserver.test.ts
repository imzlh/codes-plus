import { describe, expect, it, vi } from 'vitest'
import { GoalRetryObserver } from './goalRetryObserver'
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

function fixture(sourceVerified: boolean | undefined = true) {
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
  const observer = new GoalRetryObserver(store, publish, sourceVerified === undefined ? undefined : verify)
  const event = (method: string, payload: Record<string, unknown>) => observer.notification(method, { threadId, ...payload })
  const attach = () => observer.beforeRpc('thread/resume', { threadId })?.({ thread: { id: threadId } })
  const source = (id = 'A') => {
    event('thread/goal/updated', { goal: goal() })
    event('turn/started', { turn: turn(id) })
    event('turn/completed', { turn: turn(id, 'failed', { error: failure }) })
    event('thread/goal/updated', { goal: goal('blocked', 2), turnId: id })
  }
  const activate = () => observer.beforeRpc('thread/goal/set', { threadId, origin: 'automatic', status: 'active' })
  const successor = (id = 'B', status = 'completed') => {
    event('turn/started', { turn: turn(id) })
    event('thread/goal/updated', { goal: goal(status === 'failed' ? 'blocked' : 'complete', 4), turnId: id })
    event('turn/completed', { turn: turn(id, status, status === 'failed' ? { error: failure } : {}) })
  }
  return { observer, store, publish, verify, links, event, attach, source, activate, successor }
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
