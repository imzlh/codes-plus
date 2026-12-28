import { CodexApiError } from './codexErrors'
import { rpcCall, type RpcNotification } from './codexRpcClient'
import type { UiMessage } from '../types/codex'
import { transcriptItemKey } from '../utils/turnActivity'

// The checked-in protocol bindings predate the thread/goal methods.
const goalStatuses = ['active', 'paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete'] as const
export type ThreadGoalStatus = typeof goalStatuses[number]

export type ThreadGoal = {
  threadId: string
  objective: string
  status: ThreadGoalStatus
  tokenBudget: number | null
  tokensUsed: number
  timeUsedSeconds: number
  /** Unix timestamps in seconds, not milliseconds. */
  createdAt: number
  updatedAt: number
}

export type ThreadGoalPatch = Partial<Pick<ThreadGoal, 'objective' | 'status' | 'tokenBudget'>>

/** A completed goal is historical; a new /goal always starts a fresh objective. */
export function goalCommandAction(goal: ThreadGoal | null, objective: string): 'create' | 'resume' | 'replace' {
  if (!goal || goal.status === 'complete') return 'create'
  return goal.objective.trim() === objective.trim() ? 'resume' : 'replace'
}

export const GOAL_BUDGET_REACHED_ERROR = 'The goal budget is still exhausted. Increase the budget or remove its limit.'
export const GOAL_BUDGET_NOT_UPDATED_ERROR = 'Codex did not resume the goal with the selected budget.'
export const GOAL_USAGE_LIMITED_ERROR = 'The goal is limited by account usage. Try again when usage is available.'
export const INVALID_GOAL_BUDGET_ERROR = 'The goal budget must be a positive whole number.'

/** Lowest whole-token limit which can resume this budget-limited goal. */
export function goalBudgetResumeMinimum(goal: Pick<ThreadGoal, 'tokenBudget' | 'tokensUsed'>): number {
  return Math.floor(Math.max(goal.tokenBudget ?? 0, goal.tokensUsed)) + 1
}

/** Require a deliberate, viable budget change before resuming an exhausted goal. */
export function validateGoalBudgetResume(goal: ThreadGoal, tokenBudget: number | null | undefined): asserts tokenBudget is number | null {
  if (goal.status !== 'budgetLimited') throw new Error(GOAL_BUDGET_NOT_UPDATED_ERROR)
  if (tokenBudget === null) return
  if (typeof tokenBudget !== 'number' || !Number.isSafeInteger(tokenBudget)
    || tokenBudget < goalBudgetResumeMinimum(goal)) {
    throw new Error(GOAL_BUDGET_REACHED_ERROR)
  }
}

export type ThreadGoalEdit = { expected: ThreadGoal | null; onPaused?: (goal: ThreadGoal) => void; appendTranscriptItem?: boolean }
export type ThreadGoalNotification = { threadId: string; turnId: string | null; goal: ThreadGoal | null }
export type ThreadGoalDisplay = {
  userMessageKey: string | null
  answerMessageKey: string | null
  timeUsedSeconds: number
  synthetic?: { message: UiMessage; index: number }
}

export function withGoalMessage(messages: UiMessage[], goalDisplay?: ThreadGoalDisplay | null): UiMessage[] {
  const synthetic = goalDisplay?.synthetic
  if (!synthetic || messages.some((message) => message.id === synthetic.message.id
    && transcriptItemKey(message) === transcriptItemKey(synthetic.message))) return messages
  const visible = messages.slice()
  visible.splice(synthetic.index, 0, synthetic.message)
  return visible
}

export function goalObjectiveError(objective?: string): string {
  if (objective === undefined) return ''
  const text = objective.trim()
  if (!text) return 'Enter a goal.'
  if (text.length > 4000 && Array.from(text).length > 4000) return 'Goals can contain at most 4000 characters.'
  return ''
}

export function validateGoalObjective(objective?: string): void {
  const error = goalObjectiveError(objective)
  if (error) throw new Error(error)
}

function isCounter(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function isThreadGoal(value: unknown, threadId: string): value is ThreadGoal {
  if (!value || typeof value !== 'object') return false
  const goal = value as Partial<ThreadGoal>
  return goal.threadId === threadId && typeof goal.objective === 'string' && !!goal.objective.trim()
    && goal.status !== undefined && goalStatuses.includes(goal.status)
    && (goal.tokenBudget === null || isCounter(goal.tokenBudget))
    && isCounter(goal.tokensUsed) && isCounter(goal.timeUsedSeconds)
    && isCounter(goal.createdAt) && isCounter(goal.updatedAt)
}

function invalidResponse(method: string): CodexApiError {
  return new CodexApiError('Invalid response from ' + method, { code: 'invalid_response', method })
}

/** Only a confirmed null goal clears the last snapshot; a failed read stays an error. */
export async function getThreadGoal(threadId: string): Promise<ThreadGoal | null> {
  const response = await rpcCall<{ goal: unknown }>('thread/goal/get', { threadId })
  if (response?.goal === null) return null
  if (!isThreadGoal(response?.goal, threadId)) throw invalidResponse('thread/goal/get')
  return response.goal
}

/** Background refreshes never mutate a goal. Automatic origin is reserved for a same-goal retry. */
export async function setThreadGoal(
  threadId: string,
  patch: ThreadGoalPatch,
  origin: 'user' | 'automatic' = 'user',
): Promise<ThreadGoal> {
  const { objective, status, tokenBudget } = patch
  validateGoalObjective(objective)
  if (tokenBudget !== undefined && tokenBudget !== null
    && (!Number.isSafeInteger(tokenBudget) || tokenBudget <= 0)) {
    throw new Error(INVALID_GOAL_BUDGET_ERROR)
  }
  const response = await rpcCall<{ goal: unknown }>('thread/goal/set', {
    threadId, origin, objective: objective?.trim(), status, tokenBudget,
  })
  if (!isThreadGoal(response?.goal, threadId)) throw invalidResponse('thread/goal/set')
  return response.goal
}

export async function clearThreadGoal(threadId: string): Promise<boolean> {
  const response = await rpcCall<{ cleared: unknown }>('thread/goal/clear', { threadId, origin: 'user' })
  if (typeof response?.cleared !== 'boolean') throw invalidResponse('thread/goal/clear')
  return response.cleared
}

export function parseThreadGoalNotification(
  { method, params }: Pick<RpcNotification, 'method' | 'params'>,
): ThreadGoalNotification | null {
  if (method !== 'thread/goal/updated' && method !== 'thread/goal/cleared') return null
  if (!params || typeof params !== 'object') return null
  const { threadId, turnId, goal } = params as Record<string, unknown>
  if (typeof threadId !== 'string' || !threadId.trim()) return null
  if (method === 'thread/goal/cleared') return { threadId, turnId: null, goal: null }
  if (!isThreadGoal(goal, threadId)) return null
  return { threadId, turnId: typeof turnId === 'string' ? turnId : null, goal }
}
