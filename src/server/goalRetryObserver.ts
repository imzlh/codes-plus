import { isGoalAutoRetryableError } from '../api/goalAutoRetryErrors.js'
import { normalizeTurnError } from '../api/threadErrors.js'
import { isGoalRetryId, type GoalRetryLink } from '../types/goalRetryLinks.js'

type Row = Record<string, unknown>
type GoalIdentity = { createdAt: number; objective: string; tokenBudget: number | null }
type Goal = GoalIdentity & { status: string; updatedAt: number }
type FailedTurn = { id: string; goal: GoalIdentity }
type Candidate = { id: string; complete: boolean; workObserved?: boolean; goalInputObserved?: boolean; activityAttempt?: number; activityInFlight?: boolean }
export type GoalRetryStartWatch = (onStarted: (turnId: string) => void) => () => void
type Intent = {
  source: FailedTurn
  accepted: boolean
  candidate?: Candidate
  associatedTurnId?: string
  createdAt: number
  verifyNativeTurn: (turnId: string) => Promise<boolean>
  verifyNativeStart?: (turnId: string) => Promise<boolean>
  watchingNativeStart?: boolean
  nativeStartTurnId?: string
  stopNativeStartWatch?: () => void
  nativeStartWatchStopped?: boolean
  activityCancelled?: boolean
}
type ThreadState = {
  threadId: string
  owned: boolean
  goal?: Goal
  blockedTurnId?: string
  failed?: FailedTurn
  activeId?: string
  seen: Set<string>
  settledIds: Set<string>
  intent?: Intent
  completedIntents: Map<Intent, Readonly<GoalRetryLink>>
  attachRevision: number
  evidenceRevision: number
  answeredIds: Set<string>
  activity?: { link: Readonly<GoalRetryLink>; intent: Intent }
  activityRevision: number
}

export type GoalRetryPersistence = {
  list(threadId: string): Promise<GoalRetryLink[]>
  record(threadId: string, failedTurnId: string, resumedTurnId: string): Promise<boolean>
  clear(threadId: string): Promise<void>
}
export type GoalRetryTurnVerifier = (threadId: string, turnId: string) => Promise<boolean>

const observedMethods = new Set([
  'turn/started', 'turn/completed', 'item/started', 'item/completed',
  'thread/goal/updated', 'thread/goal/cleared', 'thread/status/changed',
  'thread/closed', 'thread/deleted', 'thread/reverted',
  'error', 'rawResponseItem/completed',
])
const activityInputMethods = new Set(['codes/queue/add', 'codes/queue/steer', 'thread/queue/add', 'thread/queue/start'])
const competingMethods = new Set([
  'turn/start', 'turn/steer', 'turn/interrupt', 'review/start', 'thread/shellCommand',
  'thread/realtime/start', 'thread/realtime/appendText', 'thread/realtime/appendAudio',
  'thread/realtime/appendSpeech', 'thread/compact/start', 'thread/sample',
  'thread/revert', 'thread/delete', 'thread/unsubscribe', 'thread/resume', 'thread/fork',
])
const maximumThreads = 128
const maximumSeenTurns = 64
const intentLifetimeMs = 2 * 60 * 60 * 1000
const inputFreeItems = new Set([
  'agentMessage', 'reasoning', 'plan', 'commandExecution', 'fileChange', 'mcpToolCall',
  'dynamicToolCall', 'webSearch', 'imageView', 'imageGeneration', 'contextCompaction',
  'enteredReviewMode', 'exitedReviewMode', 'collabAgentToolCall', 'subAgentActivity', 'sleep',
])
const nativeOutputItems = new Set([
  'reasoning', 'local_shell_call', 'function_call', 'tool_search_call', 'function_call_output',
  'tool_search_output', 'custom_tool_call', 'custom_tool_call_output', 'web_search_call',
  'image_generation_call', 'configuration_update', 'additional_tools',
])

function row(value: unknown): Row | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined
}
function id(value: unknown): string | undefined { return isGoalRetryId(value) ? value : undefined }
function hidden(value: Row): boolean { return value.hidden === true || value.ephemeral === true }
function sameGoal(first: GoalIdentity, second: GoalIdentity): boolean {
  return first.createdAt === second.createdAt && first.objective === second.objective
    && first.tokenBudget === second.tokenBudget
}
function goal(value: unknown, threadId: string): Goal | undefined {
  const valueRow = row(value)
  if (!valueRow || valueRow.threadId !== threadId || typeof valueRow.objective !== 'string'
    || !valueRow.objective.trim() || valueRow.objective.length > 4000
    || !Number.isSafeInteger(valueRow.createdAt) || (valueRow.createdAt as number) < 0
    || !Number.isSafeInteger(valueRow.updatedAt) || (valueRow.updatedAt as number) < 0
    || (valueRow.tokenBudget != null && (!Number.isSafeInteger(valueRow.tokenBudget) || (valueRow.tokenBudget as number) <= 0))
    || !['active', 'blocked', 'complete', 'paused', 'usageLimited', 'budgetLimited'].includes(String(valueRow.status))) return
  return {
    createdAt: valueRow.createdAt as number, objective: valueRow.objective,
    tokenBudget: valueRow.tokenBudget == null ? null : valueRow.tokenBudget as number,
    status: valueRow.status as string, updatedAt: valueRow.updatedAt as number,
  }
}
function inputItem(value: unknown): boolean {
  const item = row(value)
  return !item || typeof item.type !== 'string' || item.hidden === true || item.ephemeral === true
    || !inputFreeItems.has(item.type)
}
function noCompetingItems(items: unknown[]): boolean {
  return !items.some(inputItem)
}
function nativeInputKind(value: unknown, turnId: string): 'goal' | 'context' | 'output' | undefined {
  const item = row(value)
  if (!item || hidden(item)) return
  const metadata = row(item.internal_chat_message_metadata_passthrough)
  const kinds = metadata?.content_item_kinds
  if (metadata?.turn_id != null && metadata.turn_id !== turnId
    || Array.isArray(kinds) && kinds.some(kind => typeof kind === 'string' && kind.startsWith('multi_agent.'))) return
  // Native agent mail also has its own ResponseItem variant. It is input,
  // even when it carries no legacy message classifications.
  if (item.type !== 'message') return nativeOutputItems.has(String(item.type)) ? 'output' : undefined
  if (item.role === 'assistant') return 'output'
  const content = item.content
  const sources = metadata?.content_item_metadata
  if (!['user', 'developer'].includes(String(item.role)) || metadata?.turn_id !== turnId
    || !Array.isArray(content) || !content.length || content.some(part => row(part)?.type !== 'input_text')
    || !Array.isArray(kinds) || kinds.length !== content.length
    || !Array.isArray(sources) || sources.length !== content.length) return
  let goal = true
  for (let index = 0; index < content.length; index += 1) {
    const kind = kinds[index]
    const provenance = row(row(sources[index])?.provenance)
    const harness = provenance?.type === 'harness' && provenance.hook === false
    if (item.role === 'user' && kind === 'goal.internal_context' && harness) continue
    goal = false
    if (item.role === 'user') {
      if (kind === 'agents_md.instructions' && provenance?.type === 'agents_md') continue
      if (kind === 'environments.environment_context' && harness) continue
      return
    }
    if (typeof kind !== 'string' || !/^[a-z][a-z0-9_.-]{0,127}$/u.test(kind)
      || kind.startsWith('user.') || kind.startsWith('goal.') || kind.startsWith('multi_agent.')
      || !provenance || !['developer_instructions', 'skills', 'agents_md', 'harness'].includes(String(provenance.type))
      || provenance.type === 'harness' && !harness) return
  }
  if (kinds.includes('goal.internal_context') && !goal) return
  return goal ? 'goal' : 'context'
}
function visibleItems(turn: Row): unknown[] | undefined {
  // Current native notifications contain notLoaded/summary snapshots. The raw
  // initial-input provenance is verified separately; requesting full history
  // here would make every ordinary retry expensive and race its live events.
  return Array.isArray(turn.items) && (turn.itemsView == null
    || ['full', 'summary', 'notLoaded'].includes(String(turn.itemsView))) ? turn.items : undefined
}
function isFinalAnswer(value: unknown): boolean {
  const item = row(value)
  return item?.type === 'agentMessage' && item.phase !== 'commentary' && item.phase !== 'partial_answer'
    && typeof item.text === 'string' && item.text.trim().length > 0
}

/** Captures display metadata prospectively; loading history never creates a
 * retry, schedules work, or infers that an arbitrary later turn was a retry.
 *
 * Native Goal responses carry no mutation/turn correlation, and a native
 * writer attachment does not exclude remote-control or agent-mail wakes.
 * Persist only after same-Goal activation, its completed successor, and an
 * independent native initial-input provenance check have all been confirmed.
 * The verifier reads bounded local metadata and cannot schedule any work.
 */
export class GoalRetryObserver {
  private readonly threads = new Map<string, ThreadState>()
  private readonly writes = new Map<string, Promise<unknown>>()
  private readonly revisions = new Map<string, number>()
  private readonly pendingVerifications = new Map<string, Set<string>>()
  private generation = 0

  constructor(
    private readonly store: GoalRetryPersistence,
    private readonly publish: (threadId: string, link: GoalRetryLink) => void,
    private readonly verifyNativeTurn?: GoalRetryTurnVerifier,
    private readonly publishActivity?: (threadId: string, link: GoalRetryLink, active: boolean) => void,
  ) {}

  private state(threadId: string): ThreadState {
    let state = this.threads.get(threadId)
    if (!state) {
      state = { threadId, owned: false, seen: new Set(), settledIds: new Set(), answeredIds: new Set(),
        completedIntents: new Map(), attachRevision: 0, evidenceRevision: 0, activityRevision: 0 }
      this.threads.set(threadId, state)
      if (this.threads.size > maximumThreads) {
        const oldest = this.threads.keys().next().value!
        this.cancel(this.threads.get(oldest)!, true)
        this.threads.delete(oldest)
      }
    }
    if (state.intent && Date.now() - state.intent.createdAt > intentLifetimeMs) this.cancel(state)
    for (const intent of state.completedIntents.keys()) {
      if (Date.now() - intent.createdAt > intentLifetimeMs) {
        this.clearActivity(state, intent)
        state.completedIntents.delete(intent)
      }
    }
    return state
  }

  private cancel(state: ThreadState, release = false, invalidateCompleted = false): void {
    if (state.intent) this.stopStartWatch(state.intent)
    this.clearActivity(state)
    state.intent = undefined
    if (release || invalidateCompleted) {
      for (const intent of state.completedIntents.keys()) this.stopStartWatch(intent)
      state.completedIntents.clear()
      state.evidenceRevision += 1
    }
    if (release) {
      state.attachRevision += 1
      state.owned = false
      state.failed = undefined
      state.blockedTurnId = undefined
    }
  }

  private clearActivity(state: ThreadState, intent?: Intent): void {
    if (intent && state.activity?.intent !== intent) return
    state.activityRevision += 1
    const activity = state.activity
    state.activity = undefined
    if (activity) this.publishActivity?.(state.threadId, activity.link, false)
  }

  private endActivity(state: ThreadState): void {
    if (state.activity) {
      state.activity.intent.activityCancelled = true
      this.stopStartWatch(state.activity.intent)
    }
    this.clearActivity(state)
  }

  /** Input changes display ownership without retry accounting. Native tail
   * signals are scoped so a late old-turn append cannot revoke a newer retry. */
  invalidateActivity(threadId: string, turnId?: string): void {
    const state = this.threads.get(threadId)
    if (!state) return
    if (turnId !== undefined && !id(turnId)) return
    const intent = state.intent
    const matchesIntent = !!intent && (turnId === undefined
      || intent.candidate?.id === turnId || intent.nativeStartTurnId === turnId)
    const matchesActivity = !!state.activity && (turnId === undefined || state.activity.link.resumedTurnId === turnId)
    if (!matchesIntent && !matchesActivity) return
    if (matchesIntent) {
      intent.activityCancelled = true
      this.stopStartWatch(intent)
    }
    if (matchesActivity) this.endActivity(state)
    else state.activityRevision += 1
  }

  activity(threadId: string): GoalRetryLink | null {
    const state = this.threads.get(threadId)
    if (state?.activity && Date.now() - state.activity.intent.createdAt > intentLifetimeMs) this.endActivity(state)
    return state?.activity?.link ?? null
  }

  private stopStartWatch(intent: Intent): void {
    intent.nativeStartWatchStopped = true
    const stop = intent.stopNativeStartWatch
    intent.stopNativeStartWatch = undefined
    try { stop?.() } catch { /* Source observation cannot change execution. */ }
  }

  private startWatch(state: ThreadState, intent: Intent, watchStart: GoalRetryStartWatch): void {
    intent.watchingNativeStart = true
    const generation = this.generation
    try {
      const stop = watchStart(turnId => {
        if (generation !== this.generation || this.threads.get(state.threadId) !== state
          || state.intent !== intent || intent.activityCancelled || intent.nativeStartWatchStopped
          || !state.owned || !state.goal || !sameGoal(state.goal, intent.source.goal)
          || !['active', 'blocked', 'complete'].includes(state.goal.status)) return
        if (!id(turnId) || turnId === intent.source.id
          || intent.candidate && intent.candidate.id !== turnId
          || state.activeId && state.activeId !== turnId
          || !intent.candidate && state.seen.has(turnId)) {
          this.invalidateActivity(state.threadId)
          return
        }
        intent.nativeStartTurnId = turnId
        if (intent.candidate) intent.candidate.goalInputObserved = true
        this.stopStartWatch(intent)
        this.observeActivity(state, intent)
      })
      // A test source or an already-complete local append may notify while
      // installing. Its cleanup must still run exactly once.
      if (intent.nativeStartWatchStopped) { try { stop() } catch { /* Fail closed. */ } }
      else intent.stopNativeStartWatch = stop
    } catch {
      this.stopStartWatch(intent)
    }
  }

  private observeActivity(state: ThreadState, intent = state.intent): void {
    const candidate = intent?.candidate
    const attempts = intent?.watchingNativeStart
      ? Number(intent.nativeStartTurnId === candidate?.id)
      : candidate?.goalInputObserved ? 3 : candidate?.workObserved ? 2 : 1
    if (!intent || !candidate || !intent.verifyNativeStart || intent.activityCancelled || candidate.complete
      || !intent.accepted || !state.owned || !state.goal || !sameGoal(state.goal, intent.source.goal)
      || !['active', 'blocked', 'complete'].includes(state.goal.status)
      || state.intent !== intent || state.activeId !== candidate.id || state.activity?.intent === intent
      || candidate.activityInFlight || (candidate.activityAttempt ?? 0) >= attempts) return
    const attempt = attempts
    candidate.activityAttempt = attempt
    candidate.activityInFlight = true
    const generation = this.generation
    const revision = state.activityRevision
    void intent.verifyNativeStart(candidate.id).catch(() => false).then(confirmed => {
      candidate.activityInFlight = false
      if (generation !== this.generation || this.threads.get(state.threadId) !== state
        || revision !== state.activityRevision || state.intent !== intent || intent.activityCancelled
        || candidate.complete || state.activeId !== candidate.id || !state.owned || !state.goal
        || !sameGoal(state.goal, intent.source.goal)
        || !['active', 'blocked', 'complete'].includes(state.goal.status)) return
      if (confirmed) {
        this.stopStartWatch(intent)
        const link = Object.freeze({ failedTurnId: intent.source.id, resumedTurnId: candidate.id })
        state.activity = { link, intent }
        this.publishActivity?.(state.threadId, link, true)
      } else this.observeActivity(state, intent)
    })
  }

  /** The bridge calls this for watcher activity that bypasses native events. */
  external(threadId: string): void {
    const state = this.threads.get(threadId)
    if (state) this.cancel(state, true)
  }

  /** Arm before writing upstream: native events can beat the RPC receipt. */
  beforeRpc(method: string, params: unknown, preparedVerifier?: (turnId: string) => Promise<boolean>,
    preparedStartVerifier?: (turnId: string) => Promise<boolean>,
    preparedStartWatch?: GoalRetryStartWatch): ((result: unknown, failed?: boolean) => void) | undefined {
    const request = row(params)
    const threadId = id(request?.threadId)
    const acquisition = method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork'
    if (acquisition) {
      const generation = this.generation
      const previous = threadId ? this.state(threadId) : undefined
      if (previous) {
        this.cancel(previous)
        previous.failed = undefined
        previous.blockedTurnId = undefined
      }
      const attachRevision = previous?.attachRevision
      return (result, failed) => {
        if (failed || generation !== this.generation || (previous && (previous.attachRevision !== attachRevision
          || this.threads.get(threadId!) !== previous))) return
        const response = row(result)
        const thread = row(response?.thread)
        const attachedId = id(thread?.id)
        if (!attachedId || !thread || hidden(thread) || request?.ephemeral === true
          || thread.parentThreadId != null || thread.attachedToThreadId != null
          || typeof thread.source === 'object' || thread.canAcceptDirectInput === false) return
        const state = this.state(attachedId)
        state.owned = true
        const activeTurnId = id(thread.activeTurnId)
        if (activeTurnId) state.activeId = activeTurnId
      }
    }
    if (!threadId) return
    const state = this.state(threadId)
    if (activityInputMethods.has(method)) this.invalidateActivity(threadId)
    if (method === 'thread/goal/set') {
      const source = state.failed
      const previous = state.goal
      const automaticResume = request?.origin === 'automatic' && request.status === 'active'
        && request.objective === undefined && request.tokenBudget === undefined
      if (!automaticResume || (!this.verifyNativeTurn && !preparedVerifier) || !state.owned || !source || !previous || previous.status !== 'blocked'
        || state.blockedTurnId !== source.id || state.activeId || state.intent || !sameGoal(previous, source.goal)) {
        const hadIntent = !!state.intent
        this.cancel(state)
        if (hadIntent || !automaticResume) {
          state.failed = undefined
          state.blockedTurnId = undefined
        }
        return (result, failed) => {
          if (failed) return
          const received = goal(row(result)?.goal, threadId)
          if (received) state.goal = received
        }
      }
      const verifyNativeTurn = preparedVerifier
        ?? ((turnId: string) => this.verifyNativeTurn?.(threadId, turnId) ?? Promise.resolve(false))
      const intent: Intent = { source, accepted: false, createdAt: Date.now(), verifyNativeTurn, verifyNativeStart: preparedStartVerifier }
      state.intent = intent
      if (preparedStartWatch && preparedStartVerifier) this.startWatch(state, intent, preparedStartWatch)
      return (result, failed) => {
        const live = state.intent === intent
        if (this.threads.get(threadId) !== state || (!live && !state.completedIntents.has(intent))) return
        if (Date.now() - intent.createdAt > intentLifetimeMs) {
          if (live) this.cancel(state)
          else { this.clearActivity(state, intent); state.completedIntents.delete(intent) }
          return
        }
        const received = !failed && goal(row(result)?.goal, threadId)
        if (!received || received.status !== 'active' || !sameGoal(received, intent.source.goal)) {
          if (live) this.cancel(state)
          else { this.clearActivity(state, intent); state.completedIntents.delete(intent) }
          return
        }
        intent.accepted = true
        // An earlier Goal receipt must not replace a newer blocked/complete
        // notification emitted by a successor that already finished.
        if (live && (!state.goal || received.updatedAt > state.goal.updatedAt)) state.goal = received
        this.confirm(threadId, state, intent)
        this.observeActivity(state, intent)
      }
    }
    if (method === 'thread/goal/clear') {
      this.cancel(state, false, true)
      state.goal = undefined
      state.failed = undefined
      state.blockedTurnId = undefined
    }
    if (competingMethods.has(method) || method.startsWith('thread/realtime/')) {
      this.cancel(state, method === 'thread/unsubscribe' || method === 'thread/delete', method === 'thread/revert')
      state.failed = undefined
      state.blockedTurnId = undefined
    }
    if (method === 'thread/goal/get') {
      const generation = this.generation
      const previous = state.goal
      return (result, failed) => {
        if (failed || generation !== this.generation || this.threads.get(threadId) !== state) return
        const response = row(result)
        const received = goal(response?.goal, threadId)
        if (received && (!state.goal || received.updatedAt > state.goal.updatedAt)) {
          const source = state.intent?.source.goal ?? state.activity?.intent.source.goal
          if (source && (!sameGoal(received, source) || !['active', 'blocked', 'complete'].includes(received.status))) {
            this.invalidateActivity(threadId)
          }
          state.goal = received
        } else if (response?.goal === null && state.goal === previous) {
          this.invalidateActivity(threadId)
          state.goal = undefined
        }
      }
    }
    return
  }

  notification(method: string, params: unknown): void {
    if (!observedMethods.has(method)) return
    const event = row(params)
    const threadId = id(event?.threadId)
    if (!threadId || !event || hidden(event)) return
    const state = this.state(threadId)
    if (method === 'thread/deleted' || method === 'thread/reverted') {
      void this.clear(threadId)
      return
    }
    if (method === 'thread/closed'
      || (method === 'thread/status/changed' && row(event.status)?.type === 'notLoaded')) {
      this.cancel(state, true)
      return
    }
    if (method === 'thread/goal/cleared') {
      this.cancel(state, false, true)
      state.goal = undefined
      state.blockedTurnId = undefined
      return
    }
    if (method === 'thread/goal/updated') {
      const received = goal(event.goal, threadId)
      if (!received) { this.cancel(state); return }
      const turnId = id(event.turnId)
      const activity = state.activity
      if (activity && (!sameGoal(received, activity.intent.source.goal)
        || !['active', 'blocked', 'complete'].includes(received.status)
        || turnId != null && turnId !== activity.link.resumedTurnId && turnId !== activity.link.failedTurnId)) {
        this.endActivity(state)
      }
      // A completed successor can outpace its activation receipt and the
      // Goal usage update. Later native turns cannot change that snapshot.
      for (const [completed, link] of state.completedIntents) {
        if (turnId === link.resumedTurnId && sameGoal(received, completed.source.goal)
          && ['active', 'blocked', 'complete'].includes(received.status)) {
          completed.associatedTurnId = turnId
          this.confirm(threadId, state, completed)
        }
      }
      if (state.goal && sameGoal(state.goal, received) && received.updatedAt < state.goal.updatedAt) return
      const intent = state.intent
      if (intent) {
        if (!sameGoal(received, intent.source.goal) || !['active', 'blocked', 'complete'].includes(received.status)) {
          this.cancel(state)
        } else if (turnId && turnId !== intent.source.id) {
          if ((intent.associatedTurnId && intent.associatedTurnId !== turnId)
            || (intent.candidate && intent.candidate.id !== turnId) || state.seen.has(turnId) && !intent.candidate) this.cancel(state)
          else intent.associatedTurnId = turnId
        }
      }
      if (state.goal && !sameGoal(state.goal, received)) {
        this.cancel(state)
        state.failed = undefined
      }
      state.goal = received
      state.blockedTurnId = received.status === 'blocked' ? turnId : undefined
      this.confirm(threadId, state)
      this.observeActivity(state)
      return
    }
    const turn = row(event.turn)
    const turnId = id(turn?.id ?? event.turnId)
    if (method === 'rawResponseItem/completed') {
      if (!turnId) return
      const kind = nativeInputKind(event.item, turnId)
      const completedInput = this.pendingVerifications.get(threadId)?.has(turnId) === true
        || [...state.completedIntents.values()].some(link => link.resumedTurnId === turnId)
      if (kind === undefined) {
        if (state.intent || completedInput) this.cancel(state, false, completedInput)
        else if (state.activity?.link.resumedTurnId === turnId) this.endActivity(state)
      } else if (kind === 'goal' && state.intent?.candidate?.id === turnId) {
        // Native emits this only after recording and flushing the queued Goal
        // fragment. Earlier start/preparation checks must not consume its one
        // independent attempt. Retain only this barrier flag, never its body.
        state.intent.candidate.goalInputObserved = true
        this.observeActivity(state)
      }
      return
    }
    if (method === 'error') {
      const owner = state.intent?.candidate?.id ?? state.activity?.link.resumedTurnId
      if (!turnId || owner && owner !== turnId && !state.settledIds.has(turnId)) this.invalidateActivity(threadId)
      if (turnId && state.intent?.candidate?.id === turnId) {
        state.intent.candidate.workObserved = true
        this.observeActivity(state)
      }
      return
    }
    if (!turnId) return
    if (method === 'item/started' || method === 'item/completed') {
      const completedInput = this.pendingVerifications.get(threadId)?.has(turnId) === true
        || [...state.completedIntents.values()].some(link => link.resumedTurnId === turnId)
      if (!noCompetingItems([event.item]) && (state.intent != null || completedInput)) {
        this.cancel(state, false, completedInput)
      }
      const item = row(event.item)
      if (state.intent?.candidate?.id === turnId && item && id(item.id) && noCompetingItems([item]) && item.type !== 'reasoning') {
        state.intent.candidate.workObserved = true
        this.observeActivity(state)
      }
      if (state.activity && state.activity.link.resumedTurnId !== turnId && !noCompetingItems([event.item])) this.invalidateActivity(threadId)
      if (isFinalAnswer(item)) {
        state.answeredIds.add(turnId)
        if (state.answeredIds.size > maximumSeenTurns) state.answeredIds.delete(state.answeredIds.values().next().value!)
      }
      return
    }
    if (!turn || hidden(turn)) { this.cancel(state); return }
    const intent = state.intent
    if (method === 'turn/started') {
      if (state.seen.has(turnId)) return
      if (state.activity && state.activity.link.resumedTurnId !== turnId) this.endActivity(state)
      state.seen.add(turnId)
      if (state.seen.size > maximumSeenTurns) state.seen.delete(state.seen.values().next().value!)
      if (intent) {
        const items = visibleItems(turn)
        const rootId = id(turn.rootTurnId)
        if (!state.owned || state.activeId || turnId === intent.source.id || intent.candidate
          || turn.clientTurnId != null || !items || !noCompetingItems(items)
          || (rootId && rootId !== turnId)
          || (intent.nativeStartTurnId && intent.nativeStartTurnId !== turnId)
          || (intent.associatedTurnId && intent.associatedTurnId !== turnId)) this.cancel(state)
        else intent.candidate = { id: turnId, complete: false, goalInputObserved: intent.nativeStartTurnId === turnId }
      }
      state.activeId = turnId
      state.failed = undefined
      this.observeActivity(state)
      return
    }
    if (method !== 'turn/completed' || state.activeId !== turnId) return
    state.activeId = undefined
    const settled = turn.status === 'completed' || turn.status === 'failed' || turn.status === 'interrupted'
    if (settled) {
      state.settledIds.add(turnId)
      if (state.settledIds.size > maximumSeenTurns) state.settledIds.delete(state.settledIds.values().next().value!)
    }
    const items = visibleItems(turn)
    if (intent?.candidate?.id === turnId) {
      this.stopStartWatch(intent)
      const rootId = id(turn.rootTurnId)
      if (!state.owned || turn.clientTurnId != null || !items || !noCompetingItems(items)
        || (rootId && rootId !== turnId)
        || !settled) this.cancel(state)
      else intent.candidate.complete = true
    }
    const failure = turn.status === 'failed' && normalizeTurnError(turn.error, { turnId })
    if (failure && state.goal && items && !items.some(isFinalAnswer) && !state.answeredIds.has(turnId)
      && isGoalAutoRetryableError(failure)) {
      state.failed = { id: turnId, goal: state.goal }
    }
    this.confirm(threadId, state)
  }

  private confirm(threadId: string, state: ThreadState, intent = state.intent): void {
    if (this.threads.get(threadId) !== state) return
    if (!intent) return
    let link = state.completedIntents.get(intent)
    if (!link && state.intent === intent && intent.candidate?.complete) {
      link = Object.freeze({ failedTurnId: intent.source.id, resumedTurnId: intent.candidate.id })
      state.intent = undefined
      state.completedIntents.set(intent, link)
      if (state.completedIntents.size > maximumSeenTurns) {
        state.completedIntents.delete(state.completedIntents.keys().next().value!)
      }
    }
    if (!link) return
    if (!intent.accepted || intent.associatedTurnId !== link.resumedTurnId) {
      // An unconfirmed terminal cannot leave a temporary cover indefinitely.
      // Keep its immutable completed snapshot for a late receipt/Goal update;
      // only display ownership is released at this uncertain boundary.
      this.clearActivity(state, intent)
      return
    }
    state.completedIntents.delete(intent)
    const revision = this.revisions.get(threadId)
    const generation = this.generation
    const evidenceRevision = state.evidenceRevision
    const current = () => generation === this.generation && revision === this.revisions.get(threadId)
      && this.threads.get(threadId) === state && evidenceRevision === state.evidenceRevision
    const pending = this.pendingVerifications.get(threadId) ?? new Set<string>()
    pending.add(link.resumedTurnId)
    this.pendingVerifications.set(threadId, pending)
    void this.enqueue(threadId, async () => {
      try {
        if (!current()) return
        const confirmed = await intent.verifyNativeTurn(link.resumedTurnId).catch(() => false)
        if (!confirmed || !current()) return
        const stored = await this.store.record(threadId, link.failedTurnId, link.resumedTurnId).catch(() => false)
        if (stored && current()) this.publish(threadId, link)
      } finally {
        this.clearActivity(state, intent)
      }
    }).finally(() => {
      pending.delete(link.resumedTurnId)
      if (pending.size === 0 && this.pendingVerifications.get(threadId) === pending) this.pendingVerifications.delete(threadId)
    })
  }

  private enqueue<T>(threadId: string, work: () => Promise<T>): Promise<T | undefined> {
    const previous = this.writes.get(threadId) ?? Promise.resolve()
    const next = previous.catch(() => {}).then(work).catch(() => undefined)
    this.writes.set(threadId, next)
    void next.finally(() => { if (this.writes.get(threadId) === next) this.writes.delete(threadId) })
    return next
  }

  async list(threadId: string): Promise<GoalRetryLink[]> {
    const revision = this.revisions.get(threadId)
    await this.writes.get(threadId)
    const links = await this.store.list(threadId).catch(() => [])
    return revision === this.revisions.get(threadId) ? links : []
  }

  /** Clear and record share a per-thread queue. A queued old confirmation can
   * neither be published nor recreate a link after deletion/revert finishes. */
  async clear(threadId: string): Promise<void> {
    const state = this.threads.get(threadId)
    if (state) this.cancel(state, true)
    this.revisions.set(threadId, (this.revisions.get(threadId) ?? 0) + 1)
    await this.enqueue(threadId, () => this.store.clear(threadId))
  }

  reset(): void {
    this.generation += 1
    for (const state of this.threads.values()) this.cancel(state, true)
    this.threads.clear()
    this.pendingVerifications.clear()
    for (const threadId of this.writes.keys()) this.revisions.set(threadId, (this.revisions.get(threadId) ?? 0) + 1)
  }
}
