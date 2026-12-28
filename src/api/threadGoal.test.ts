import { afterEach, describe, expect, it, vi } from 'vitest'
import { rpcCall } from './codexRpcClient'
import {
  clearThreadGoal,
  goalBudgetResumeMinimum,
  goalCommandAction,
  getThreadGoal,
  parseThreadGoalNotification,
  setThreadGoal,
  validateGoalBudgetResume,
  withGoalMessage,
  type ThreadGoalDisplay,
  type ThreadGoal,
} from './threadGoal'

vi.mock('./codexRpcClient')
const rpc = vi.mocked(rpcCall)

const goal: ThreadGoal = {
  threadId: 'thread-a', objective: 'Check mobile layout', status: 'active', tokenBudget: null,
  tokensUsed: 123, timeUsedSeconds: 1800, createdAt: 1_798_000_000, updatedAt: 1_798_001_800,
}

describe('goal commands', () => {
  it('starts a new goal after completion even if the wording is reused', () => {
    const done = { ...goal, status: 'complete' as const }
    expect(goalCommandAction(null, 'New task')).toBe('create')
    expect(goalCommandAction(done, 'New task')).toBe('create')
    expect(goalCommandAction(done, goal.objective)).toBe('create')
  })

  it.each(['active', 'paused', 'blocked', 'usageLimited', 'budgetLimited'] as const)(
    'asks before replacing a %s goal but reuses its budget for the same objective', status => {
      const current = { ...goal, status }
      expect(goalCommandAction(current, 'Other work')).toBe('replace')
      expect(goalCommandAction(current, '  ' + goal.objective + '  ')).toBe('resume')
    },
  )
})

describe('thread goal transport', () => {
  afterEach(() => vi.resetAllMocks())

  it('requires removing an exhausted budget or raising it above both the old cap and consumed tokens', () => {
    const limited = { ...goal, status: 'budgetLimited' as const, tokenBudget: 12_000, tokensUsed: 2_100_000 }
    expect(goalBudgetResumeMinimum(limited)).toBe(2_100_001)
    expect(() => validateGoalBudgetResume(limited, undefined)).toThrow('budget is still exhausted')
    expect(() => validateGoalBudgetResume(limited, 12_001)).toThrow('budget is still exhausted')
    expect(() => validateGoalBudgetResume(limited, 2_100_000)).toThrow('budget is still exhausted')
    expect(() => validateGoalBudgetResume(limited, 2_100_001.5)).toThrow('budget is still exhausted')
    expect(() => validateGoalBudgetResume(limited, 2_100_001)).not.toThrow()
    expect(() => validateGoalBudgetResume(limited, null)).not.toThrow()
  })

  it('reads external goals without resuming a thread and distinguishes an absent goal from an invalid snapshot', async () => {
    rpc.mockResolvedValueOnce({ goal }).mockResolvedValueOnce({ goal: null }).mockResolvedValueOnce({ goal }).mockResolvedValueOnce({})
    await expect(getThreadGoal('thread-a')).resolves.toEqual(goal)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('thread/goal/get', { threadId: 'thread-a' })
    await expect(getThreadGoal('thread-b')).resolves.toBeNull()
    await expect(getThreadGoal('thread-b')).rejects.toMatchObject({ code: 'invalid_response' })
    await expect(getThreadGoal('thread-a')).rejects.toMatchObject({ code: 'invalid_response' })
  })

  it('sends explicit actions without resetting omitted fields and uses the server result', async () => {
    const paused = { ...goal, status: 'paused', timeUsedSeconds: 1842 }
    const edited = { ...goal, objective: 'Check narrow layout' }
    rpc.mockResolvedValueOnce({ goal: paused }).mockResolvedValueOnce({ goal: edited }).mockResolvedValueOnce({ cleared: false })
    await expect(setThreadGoal('thread-a', { status: 'paused' })).resolves.toEqual(paused)
    await expect(setThreadGoal('thread-a', { objective: edited.objective, status: 'active', tokenBudget: null }))
      .resolves.toEqual(edited)
    await expect(clearThreadGoal('thread-a')).resolves.toBe(false)
    expect(rpc.mock.calls).toEqual([
      ['thread/goal/set', { threadId: 'thread-a', origin: 'user', status: 'paused' }],
      ['thread/goal/set', {
        threadId: 'thread-a', origin: 'user', objective: edited.objective, status: 'active', tokenBudget: null,
      }],
      ['thread/goal/clear', { threadId: 'thread-a', origin: 'user' }],
    ])
  })

  it('uses automatic origin without resending an objective or budget', async () => {
    rpc.mockResolvedValueOnce({ goal })
    await setThreadGoal('thread-a', { status: 'active' }, 'automatic')
    expect(rpc).toHaveBeenCalledExactlyOnceWith('thread/goal/set', {
      threadId: 'thread-a', origin: 'automatic', status: 'active',
    })
  })

  it('sends only a deliberate budget adjustment when resuming an exhausted goal', async () => {
    const active = { ...goal, status: 'active' as const, tokenBudget: 2_200_000 }
    rpc.mockResolvedValueOnce({ goal: active }).mockResolvedValueOnce({ goal: { ...active, tokenBudget: null } })
    await expect(setThreadGoal('thread-a', { status: 'active', tokenBudget: 2_200_000 })).resolves.toEqual(active)
    await expect(setThreadGoal('thread-a', { status: 'active', tokenBudget: null })).resolves.toMatchObject({
      threadId: 'thread-a', status: 'active', tokenBudget: null,
    })
    expect(rpc.mock.calls).toEqual([
      ['thread/goal/set', { threadId: 'thread-a', origin: 'user', status: 'active', tokenBudget: 2_200_000 }],
      ['thread/goal/set', { threadId: 'thread-a', origin: 'user', status: 'active', tokenBudget: null }],
    ])
  })

  it('rejects unsafe explicit budget values before RPC', async () => {
    for (const tokenBudget of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(setThreadGoal('thread-a', { tokenBudget })).rejects.toThrow('positive whole number')
    }
    expect(rpc).not.toHaveBeenCalled()
  })

  it('counts Unicode code points at the CLI limit and rejects invalid objectives before RPC', async () => {
    const objective = '🧭'.repeat(4000)
    rpc.mockResolvedValueOnce({ goal: { ...goal, objective } })
    await expect(setThreadGoal('thread-a', { objective: objective + '字' })).rejects.toThrow('4000')
    await expect(setThreadGoal('thread-a', { objective: '   ' })).rejects.toThrow('Enter a goal')
    expect(rpc).not.toHaveBeenCalled()
    await expect(setThreadGoal('thread-a', { objective: '  ' + objective + ' ' })).resolves.toMatchObject({ objective })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('thread/goal/set', { threadId: 'thread-a', origin: 'user', objective })
  })

  it('keeps goal updates tied to their thread, including limits, null turn IDs and explicit clears', () => {
    const method = 'thread/goal/updated'
    const params = { threadId: goal.threadId, turnId: 'turn-2', goal }
    expect(parseThreadGoalNotification({ method, params })).toEqual(params)
    const limited = { ...params, turnId: null, goal: { ...goal, status: 'budgetLimited', tokenBudget: 120 } }
    expect(parseThreadGoalNotification({ method, params: limited })).toEqual(limited)
    expect(parseThreadGoalNotification({ method, params: { ...params, goal: null } })).toBeNull()
    expect(parseThreadGoalNotification({ method, params: { ...params, threadId: 'thread-b' } })).toBeNull()
    expect(parseThreadGoalNotification({ method: 'thread/goal/cleared', params: { threadId: goal.threadId } }))
      .toEqual({ threadId: goal.threadId, turnId: null, goal: null })
  })

  it('inserts only the render-only synthetic goal row at its requested anchor', () => {
    const messages = [
      { id: 'u', role: 'user' as const, text: 'Earlier' },
      { id: 'a', role: 'assistant' as const, text: 'Answer' },
    ]
    const display: ThreadGoalDisplay = {
      userMessageKey: null,
      answerMessageKey: null,
      timeUsedSeconds: 4,
      synthetic: {
        message: { id: 'goal-user:t:1', role: 'user', text: 'Goal', messageType: 'threadGoal.synthetic' },
        index: 1,
      },
    }
    expect(withGoalMessage(messages, display).map((message) => message.id)).toEqual(['u', 'goal-user:t:1', 'a'])
    expect(withGoalMessage(messages, display)).not.toBe(messages)
    expect(withGoalMessage(messages, null)).toBe(messages)
  })
})
