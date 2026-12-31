import { computed, ref, shallowReactive, shallowRef } from 'vue'
import {

  archiveThread,
  compactThread,
  unarchiveThread,
  deleteProjectSessions,
  deleteThreadSession,
  forkThread,
  getAvailableCollaborationModes,
  getAccountRateLimits,
  renameThread,
  getAvailableModelIds,
  getEffectiveModelCatalog,
  getCurrentModelConfig,
  getPendingServerRequests,
  getSkillsList,
  getThreadDetail,
  getThreadSummary,
  getOlderThreadMessages,
  getThreadHistoryPageLimit,
  interruptThreadTurn,
  isStepModelSwitchingEnabled,
  pickCodexRateLimitSnapshot,
  replyToServerRequest,
  revertThreadFileChanges,
  revertThread,
  getThreadGroupsPage,
  getThreadQueueState,
  addQueuedThreadMessage,
  reorderQueuedThreadMessage,
  removeQueuedThreadMessage,
  getWorkspaceRootsState,
  setCodexSpeedMode,
  setWorkspaceRootsState,
  saveModelCatalogConfig,
  getThreadTitleCache,
  persistThreadTitle,
  generateThreadTitle,
  restartCodexCli,
  resumeThread,
  listLoadedThreads,
  startThread,
  subscribeCodexNotifications,
  startThreadTurn,
  steerThreadTurn,
  updateThreadRunSettings,
  updateTurnRunSettings,
  updateThreadGoalSettings,
  type RpcNotification,
  type ModelCatalogResult,
  type ResumedThread,
  type StartedThread,
  type SkillInfo,
  type StoredQueuedMessage as QueuedMessage,
  type ThreadQueueRemoval,
  type ThreadTurnPage,
  type WorkspaceRootsState,
} from '../api/codexGateway'
import { groupCollaborationMessages, isThreadRunning, normalizeThreadItemV2, normalizeThreadReadState, normalizeThreadStatus, normalizeThreadSummaryV2 } from '../api/normalizers/v2'
import type { Thread, ThreadItem } from '../api/appServerDtos'
import { lastThreadReply } from '../api/threadPreview'
import { projectSubagentProgress, subagentRuntimeStatus, subagentTargets, subagentTurnOutcome, type SubagentProgress } from '../components/content/subagentStatus'
import { appendMcpToolProgress } from './mcpToolProgress'
import { createNotificationBatch } from './notificationBatch'
import { createThreadReadState } from './threadReadState'
import { createGoalRetryHistory } from './goalRetryHistory'
import { createGoalRetryActivity } from './goalRetryActivity'
import { t } from './useUiLanguage'
import { readTurnDiffUpdate, toTurnDiffMessage, type TurnDiffUpdate } from './turnDiff'
import { findFinalAnswerIndex, findWorkedAnswerIndex, isFinalAnswer, normalizeCommandActions, publicReasoningSummary, transcriptItemKey } from '../utils/turnActivity'
import { formatTurnDuration, readTimestampMs } from '../utils/turnDuration'
import { isImageGenerationTool } from '../utils/toolImageGeneration'
import { webActivityStatus } from '../utils/webActivity'
import { consumeReplyReplay } from '../utils/replyReplay'
import { interruptPendingWorkMessage, resumeUnconfirmedWorkMessage } from '../utils/interruptedWork'
import type { ThreadGoal, ThreadGoalDisplay, ThreadGoalEdit, ThreadGoalPatch } from '../api/threadGoal'
import {
  GOAL_BUDGET_NOT_UPDATED_ERROR,
  GOAL_BUDGET_REACHED_ERROR,
  GOAL_USAGE_LIMITED_ERROR,
  goalCommandAction,
  clearThreadGoal,
  getThreadGoal,
  parseThreadGoalNotification,
  setThreadGoal,
  validateGoalBudgetResume,
  validateGoalObjective,
} from '../api/threadGoal'
import type {
  CollaborationModeKind,
  CollaborationModeOption,
  ComposerServiceTier,
  CommandExecutionData,
  HistoryImageFile,
  UiPendingRequestState,
  ReasoningEffort,
  SpeedMode,
  UiFileChange,
  UiLiveOverlay,
  UiMessage,
  UiMessageImage,
  UiPlanData,
  UiPlanPresentation,
  UiPlanStep,
  UiProjectGroup,
  UiPersistentTurnStatus,
  UiRateLimitSnapshot,
  UiServerRequest,
  UiServerRequestReply,
  UiThreadTokenUsage,
  UiTokenUsageBreakdown,
  UiThread,
  UiThreadRuntimeStatus,
  UiToolCallData,
  UiTurnError,
  UiModelOption,
} from '../types/codex'
import { getPathParent, isAbsoluteLikePath, isProjectlessChatPath, normalizePathForUi, toHistoryProjectName, toProjectName } from '../pathUtils.js'
import { isWorktreePath } from '../utils/pathHelpers'
import { DEFAULT_MODEL_REASONING_EFFORTS, normalizeReasoningEffort, resolveDefaultReasoningEffort } from '../reasoningEffort.js'
import { receiveThreadPermissionSettings, type ThreadPermissionOverrides } from '../api/threadPermissions'
import { isStepModelSwitchingDisabledError } from '../api/turnSettings'
import { historyBeforeTurn } from '../app/turnHistoryActions'
import { isCapacityTurnError, isRetryStatusMessage, normalizeTurnError, turnErrorAttemptMessage, turnErrorBrief, turnErrorMessage } from '../api/threadErrors'
import { retryAttemptCause, sameTurnErrorDiagnostic } from '../api/retryAttempt'
import { goalAutoRetryDelayMs, isGoalAutoRetryableError, startFailureForGoalAutoRetry } from '../api/goalAutoRetryErrors'
import { projectKey, sortThreads, threadTimestamp, visibleProjectRoots, type ProjectRootPaths, type ThreadSortMode } from '../utils/threadOrder'
import { loadGoalAutoRetryEnabledPref, loadGoalAutoRetryMaxAttemptsPref, normalizeGoalAutoRetryMaxAttempts } from '../app/preferences'

const TERMINAL_SUBAGENT_GROUP_STATUSES = new Set(['done', 'failed', 'interrupted', 'stopped', 'unavailable'])

function flattenThreads(groups: UiProjectGroup[]): UiThread[] {
  return groups.flatMap((group) => group.threads)
}

export function findAdjacentThreadId(threads: UiThread[], threadId: string): string {
  const targetIndex = threads.findIndex((thread) => thread.id === threadId)
  if (targetIndex < 0) return ''
  return threads[targetIndex + 1]?.id ?? threads[targetIndex - 1]?.id ?? ''
}

const READ_STATE_STORAGE_KEY = 'codex-web-local.thread-read-state.v1'
const UNREAD_CUTOFF_STORAGE_KEY = 'codex-web-local.thread-unread-cutoff.v1'
const THREAD_TOKEN_USAGE_STORAGE_KEY = 'codex-web-local.thread-token-usage.v1'
const SELECTED_THREAD_STORAGE_KEY = 'codex-web-local.selected-thread-id.v1'
const SELECTED_MODEL_BY_CONTEXT_STORAGE_KEY = 'codex-web-local.selected-model-by-context.v1'
const LEGACY_SELECTED_MODEL_STORAGE_KEY = 'codex-web-local.selected-model-id.v1'
const SELECTED_REASONING_EFFORT_BY_CONTEXT_STORAGE_KEY = 'codex-web-local.selected-reasoning-effort-by-context.v1'
const PROJECT_ORDER_STORAGE_KEY = 'codex-web-local.project-order.v1'
const THREAD_SORT_MODE_STORAGE_KEY = 'codex-web-local.sidebar-chat-sort-mode.v1'
const PROJECT_DISPLAY_NAME_STORAGE_KEY = 'codex-web-local.project-display-name.v1'
const COLLABORATION_MODE_STORAGE_KEY = 'codex-web-local.collaboration-mode-by-context.v1'
const LEGACY_COLLABORATION_MODE_STORAGE_KEY = 'codex-web-local.collaboration-mode.v1'
const LIVE_PLAN_MESSAGES_STORAGE_KEY = 'codex-web-local.live-plan-messages.v1'
const THREAD_GOAL_BINDING_STORAGE_KEY = 'codes.threadGoalBindings.v1'
const MANUAL_STOPS_STORAGE_KEY = 'codes.manualStops.v1'
const MANUAL_STOPS_LIMIT = 64
const NEW_THREAD_COLLABORATION_MODE_CONTEXT = '__new-thread__'
const EVENT_SYNC_DEBOUNCE_MS = 220
const TURN_COMPLETION_GRACE_MS = 500
const LIVE_COMMAND_OUTPUT_LIMIT = 12_000
const EARLY_COMMAND_LIMIT = 64
const RECENT_THREAD_MESSAGE_LOAD_REUSE_MS = 2000
const RECOVERED_RETRY_BUCKET_LIMIT = 32
const RECOVERED_RETRY_KEYS_PER_TURN = 32
const GLOBAL_SERVER_REQUEST_SCOPE = '__global__'
const MODEL_FALLBACK_ID = 'gpt-5.4-mini'
const CODEX_CLI_MISSING_MESSAGE = 'Codex CLI not found. Install @openai/codex or set CODES_CODEX_COMMAND.'
const MODEL_SELECTION_REQUIRED_MESSAGE = 'Selected model is hidden. Choose an available model before sending.'
const OPTIMISTIC_USER_MESSAGE_TYPE = 'userMessage.optimistic'
const OPTIMISTIC_USER_MESSAGE_META_PREFIX = 'optimistic-user:'

type ThreadGoalBinding = {
  objective: string
  goalCreatedAt?: number
  anchorMessageKey: string | null
  sourceTurnId: string | null
  knownGoalTurnId: string | null
  appendTranscriptItem: boolean
}

type ThreadGoalTurnTiming = { startedAt: number | null; completedAt: number | null; status: string }

type ManualStop = { turnId: string; accepted: boolean; interrupted: boolean }

type GoalAutoRetryStartOutcome = {
  requestId: string
  promise: Promise<boolean>
  resolve: (started: boolean) => void
  reject: (cause: unknown) => void
}

function readConfirmedStops(): Map<string, string> {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(MANUAL_STOPS_STORAGE_KEY) ?? '[]')
    return new Map<string, string>(saved.slice(-MANUAL_STOPS_LIMIT))
  } catch {
    return new Map()
  }
}

type ExternalTurn = {
  turnId: string
  active?: boolean
  correction?: 'pending' | 'requested'
}

function loadThreadGoalBindings(): Record<string, ThreadGoalBinding> {
  if (typeof window === 'undefined') return {}
  try {
    const value = JSON.parse(window.localStorage.getItem(THREAD_GOAL_BINDING_STORAGE_KEY) || '{}') as Record<string, unknown>
    const result: Record<string, ThreadGoalBinding> = {}
    for (const [threadId, raw] of Object.entries(value)) {
      if (!raw || typeof raw !== 'object') continue
      const row = raw as Record<string, unknown>
      if (typeof row.objective !== 'string') continue
      result[threadId] = {
        objective: row.objective,
        ...(typeof row.goalCreatedAt === 'number' ? { goalCreatedAt: row.goalCreatedAt } : {}),
        anchorMessageKey: typeof row.anchorMessageKey === 'string' ? row.anchorMessageKey : null,
        sourceTurnId: typeof row.sourceTurnId === 'string' ? row.sourceTurnId : null,
        knownGoalTurnId: typeof row.knownGoalTurnId === 'string' ? row.knownGoalTurnId : null,
        appendTranscriptItem: row.appendTranscriptItem === true,
      }
    }
    return result
  } catch {
    return {}
  }
}

function persistThreadGoalBindings(bindings: Record<string, ThreadGoalBinding>): void {
  if (typeof window === 'undefined') return
  try { window.localStorage.setItem(THREAD_GOAL_BINDING_STORAGE_KEY, JSON.stringify(bindings)) } catch { return }
}

export class ThreadGoalSubmissionError extends Error {
  constructor(readonly threadId: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : 'Failed to update goal', { cause })
  }
}

function sameGoal(first: ThreadGoal | null | undefined, second: ThreadGoal | null | undefined): boolean {
  if (!first || !second) return first === second
  return first.threadId === second.threadId && first.createdAt === second.createdAt
    && first.objective === second.objective && first.tokenBudget === second.tokenBudget && first.status === second.status
}

function localGoalKey(goal: ThreadGoal): string {
  const content = JSON.stringify([goal.threadId, goal.objective, goal.tokenBudget])
  let hash = 0xcbf29ce484222325n
  for (const byte of new TextEncoder().encode(content)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n)
  }
  return goal.createdAt + ':' + hash.toString(16)
}

function localGoalStatus(goal: ThreadGoal): 'active' | 'stopped' | 'different' | null {
  try {
    const value = window.localStorage.getItem('codes.activeGoal.' + goal.threadId)
    if (!value) return null
    const key = localGoalKey(goal)
    if (value === key) return 'active'
    if (value === 'stopped:' + key || value === 'stopped:' + goal.createdAt) return 'stopped'
    return 'different'
  } catch {
    return null
  }
}

function rememberLocalGoal(threadId: string, goal: ThreadGoal | null, stopped = false): void {
  const key = 'codes.activeGoal.' + threadId
  try {
    if (goal?.status === 'active') window.localStorage.setItem(key, (stopped ? 'stopped:' : '') + localGoalKey(goal))
    else window.localStorage.removeItem(key)
  } catch {
    return
  }
}

function isCodexCliMissingError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return message.includes('Codex CLI is not available')
}

function loadReadStateMap(): Record<string, string> {
  if (typeof window === 'undefined') return {}

  try {
    const raw = window.localStorage.getItem(READ_STATE_STORAGE_KEY)
    if (!raw) return {}

    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, string>
  } catch {
    return {}
  }
}

function saveReadStateMap(state: Record<string, string>): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(READ_STATE_STORAGE_KEY, JSON.stringify(state))
}

function loadUnreadCutoffIso(): string {
  if (typeof window === 'undefined') return ''

  const existing = window.localStorage.getItem(UNREAD_CUTOFF_STORAGE_KEY)
  if (existing) return existing

  const initialCutoff = new Date().toISOString()
  window.localStorage.setItem(UNREAD_CUTOFF_STORAGE_KEY, initialCutoff)
  return initialCutoff
}

function saveUnreadCutoffIso(cutoffIso: string): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(UNREAD_CUTOFF_STORAGE_KEY, cutoffIso)
}

function isThreadUpdatedAfterCutoff(updatedAtIso: string, cutoffIso: string): boolean {
  if (!updatedAtIso || !cutoffIso) return false
  const updatedAtMs = new Date(updatedAtIso).getTime()
  const cutoffMs = new Date(cutoffIso).getTime()
  if (!Number.isFinite(updatedAtMs) || !Number.isFinite(cutoffMs)) return false
  return updatedAtMs > cutoffMs
}

export function isThreadUnreadByLastRead(
  updatedAtIso: string,
  threadReadStateIso: string | undefined,
  unreadCutoffIso: string,
): boolean {
  const effectiveLastReadIso = threadReadStateIso ?? unreadCutoffIso
  return isThreadUpdatedAfterCutoff(updatedAtIso, effectiveLastReadIso)
}

function normalizeCollaborationMode(value: unknown): CollaborationModeKind {
  return value === 'plan' ? 'plan' : 'default'
}

function normalizeStoredModelId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function createFallbackModelOption(modelId: string, source: UiModelOption['source'] = 'codex'): UiModelOption | null {
  const id = modelId.trim()
  if (!id) return null
  return {
    id,
    label: id,
    source,
    isHidden: false,
    isSelectable: true,
    reasoningEfforts: [...DEFAULT_MODEL_REASONING_EFFORTS],
    defaultReasoningEffort: 'medium',
  }
}

function dedupeModelOptions(options: UiModelOption[]): UiModelOption[] {
  const seen = new Set<string>()
  const next: UiModelOption[] = []
  for (const option of options) {
    const id = option.id.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    next.push({ ...option, id })
  }
  return next
}

function selectableModelIds(options: UiModelOption[]): string[] {
  return options.filter((option) => option.isSelectable).map((option) => option.id)
}

function createStringKeyedRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

function cloneStringKeyedRecord<T>(record: Record<string, T>): Record<string, T> {
  const next = createStringKeyedRecord<T>()
  for (const [key, value] of Object.entries(record)) {
    next[key] = value
  }
  return next
}

function omitStringKeyedRecordKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record
  const next = createStringKeyedRecord<T>()
  for (const [entryKey, value] of Object.entries(record)) {
    if (entryKey !== key) {
      next[entryKey] = value
    }
  }
  return next
}

function pruneThreadContextStateMap<T>(
  stateMap: Record<string, T>,
  threadIds: Set<string>,
): Record<string, T> {
  let changed = false
  const next = createStringKeyedRecord<T>()
  for (const [contextId, value] of Object.entries(stateMap)) {
    if (
      contextId === NEW_THREAD_COLLABORATION_MODE_CONTEXT
      || threadIds.has(contextId)
    ) {
      next[contextId] = value
      continue
    }
    changed = true
  }
  return changed ? next : stateMap
}

function isNewThreadContextId(contextId: string): boolean {
  return contextId === NEW_THREAD_COLLABORATION_MODE_CONTEXT
}

function toThreadContextId(threadId: string): string {
  const normalizedThreadId = threadId.trim()
  return normalizedThreadId || NEW_THREAD_COLLABORATION_MODE_CONTEXT
}

function loadSelectedModelMap(): Record<string, string> {
  if (typeof window === 'undefined') return createStringKeyedRecord<string>()

  try {
    const raw = window.localStorage.getItem(SELECTED_MODEL_BY_CONTEXT_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return createStringKeyedRecord<string>()

      const next = createStringKeyedRecord<string>()
      let droppedTransientModel = false
      for (const [contextId, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof contextId !== 'string' || contextId.length === 0) continue
        if (isNewThreadContextId(contextId)) {
          droppedTransientModel = true
          continue
        }
        const normalizedModelId = normalizeStoredModelId(value)
        if (normalizedModelId) {
          next[contextId] = normalizedModelId
        }
      }
      if (droppedTransientModel || window.localStorage.getItem(LEGACY_SELECTED_MODEL_STORAGE_KEY) !== null) {
        saveSelectedModelMap(next)
      }
      return next
    }
  } catch {
    return createStringKeyedRecord<string>()
  }

  if (window.localStorage.getItem(LEGACY_SELECTED_MODEL_STORAGE_KEY) !== null) {
    saveSelectedModelMap(createStringKeyedRecord<string>())
  }
  return createStringKeyedRecord<string>()
}

function readSelectedModel(
  state: Record<string, string>,
  threadId: string,
  fallbackModelId = '',
): string {
  const contextId = toThreadContextId(threadId)
  const contextModelId = normalizeStoredModelId(state[contextId])
  if (contextModelId) return contextModelId
  return normalizeStoredModelId(fallbackModelId)
}

function saveSelectedModelMap(state: Record<string, string>): void {
  if (typeof window === 'undefined') return
  try {
    const persisted = createStringKeyedRecord<string>()
    for (const [contextId, modelId] of Object.entries(state)) {
      if (isNewThreadContextId(contextId)) continue
      const normalizedModelId = normalizeStoredModelId(modelId)
      if (normalizedModelId) persisted[contextId] = normalizedModelId
    }

    if (Object.keys(persisted).length === 0) {
      window.localStorage.removeItem(SELECTED_MODEL_BY_CONTEXT_STORAGE_KEY)
    } else {
      window.localStorage.setItem(SELECTED_MODEL_BY_CONTEXT_STORAGE_KEY, JSON.stringify(persisted))
    }
    window.localStorage.removeItem(LEGACY_SELECTED_MODEL_STORAGE_KEY)
  } catch {
    // Keep in-memory selection working even if localStorage writes fail.
  }
}

function loadSelectedReasoningEffortMap(): Record<string, ReasoningEffort> {
  if (typeof window === 'undefined') return createStringKeyedRecord<ReasoningEffort>()

  try {
    const raw = window.localStorage.getItem(SELECTED_REASONING_EFFORT_BY_CONTEXT_STORAGE_KEY)
    if (!raw) return createStringKeyedRecord<ReasoningEffort>()
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return createStringKeyedRecord<ReasoningEffort>()
    }

    const next = createStringKeyedRecord<ReasoningEffort>()
    for (const [contextId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!contextId || isNewThreadContextId(contextId)) continue
      const effort = normalizeReasoningEffort(value)
      if (effort) next[contextId] = effort
    }
    return next
  } catch {
    return createStringKeyedRecord<ReasoningEffort>()
  }
}

function saveSelectedReasoningEffortMap(state: Record<string, ReasoningEffort>): void {
  if (typeof window === 'undefined') return
  try {
    const persisted = createStringKeyedRecord<ReasoningEffort>()
    for (const [contextId, value] of Object.entries(state)) {
      if (isNewThreadContextId(contextId)) continue
      const effort = normalizeReasoningEffort(value)
      if (effort) persisted[contextId] = effort
    }
    if (Object.keys(persisted).length === 0) {
      window.localStorage.removeItem(SELECTED_REASONING_EFFORT_BY_CONTEXT_STORAGE_KEY)
    } else {
      window.localStorage.setItem(SELECTED_REASONING_EFFORT_BY_CONTEXT_STORAGE_KEY, JSON.stringify(persisted))
    }
  } catch {
    // 保留内存中的强度选择。
  }
}

function readSelectedReasoningEffort(
  state: Record<string, ReasoningEffort>,
  threadId: string,
): ReasoningEffort | '' {
  return normalizeReasoningEffort(state[toThreadContextId(threadId)])
}

function loadSelectedCollaborationModeMap(): Record<string, CollaborationModeKind> {
  if (typeof window === 'undefined') return createStringKeyedRecord<CollaborationModeKind>()

  try {
    const raw = window.localStorage.getItem(COLLABORATION_MODE_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return createStringKeyedRecord<CollaborationModeKind>()
      }

      const next = createStringKeyedRecord<CollaborationModeKind>()
      for (const [contextId, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof contextId !== 'string' || contextId.length === 0) continue
        const normalizedMode = normalizeCollaborationMode(value)
        if (normalizedMode === 'plan') {
          next[contextId] = normalizedMode
        }
      }
      return next
    }
  } catch {
    // Fall back to the legacy global preference below.
  }

  return createStringKeyedRecord<CollaborationModeKind>()
}

function readSelectedCollaborationMode(
  state: Record<string, CollaborationModeKind>,
  threadId: string,
): CollaborationModeKind {
  const contextId = toThreadContextId(threadId)
  return normalizeCollaborationMode(state[contextId])
}

function writeSelectedCollaborationModeForContext(
  state: Record<string, CollaborationModeKind>,
  threadId: string,
  mode: CollaborationModeKind,
): Record<string, CollaborationModeKind> {
  const contextId = toThreadContextId(threadId)
  if (isNewThreadContextId(contextId)) {
    return omitStringKeyedRecordKey(state, contextId)
  }
  if (mode === 'plan') {
    const next = cloneStringKeyedRecord(state)
    next[contextId] = 'plan'
    return next
  }
  return omitStringKeyedRecordKey(state, contextId)
}

function saveSelectedCollaborationModeMap(state: Record<string, CollaborationModeKind>): void {
  if (typeof window === 'undefined') return
  try {
    if (Object.keys(state).length === 0) {
      window.localStorage.removeItem(COLLABORATION_MODE_STORAGE_KEY)
    } else {
      window.localStorage.setItem(COLLABORATION_MODE_STORAGE_KEY, JSON.stringify(state))
    }
    window.localStorage.removeItem(LEGACY_COLLABORATION_MODE_STORAGE_KEY)
  } catch {
    // Keep in-memory mode selection working even if localStorage writes fail.
  }
}

function clamp(value: number, minValue: number, maxValue: number): number {
  return Math.min(Math.max(value, minValue), maxValue)
}

function normalizeStoredTokenCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value))
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.trunc(parsed))
    }
  }

  return null
}

function normalizeTokenUsageBreakdown(value: unknown): UiThreadTokenUsage['last'] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null

  const record = value as Record<string, unknown>
  return {
    totalTokens: normalizeStoredTokenCount(record.totalTokens) ?? 0,
    inputTokens: normalizeStoredTokenCount(record.inputTokens) ?? 0,
    cachedInputTokens: normalizeStoredTokenCount(record.cachedInputTokens) ?? 0,
    outputTokens: normalizeStoredTokenCount(record.outputTokens) ?? 0,
    reasoningOutputTokens: normalizeStoredTokenCount(record.reasoningOutputTokens) ?? 0,
  }
}

function normalizeThreadTokenUsage(value: unknown): UiThreadTokenUsage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null

  const record = value as Record<string, unknown>
  const total = normalizeTokenUsageBreakdown(record.total)
  const last = normalizeTokenUsageBreakdown(record.last)
  if (!total || !last) return null

  const modelContextWindow = normalizeStoredTokenCount(record.modelContextWindow)
  const currentContextTokens = last.totalTokens
  const remainingContextTokens = typeof modelContextWindow === 'number'
    ? Math.max(modelContextWindow - currentContextTokens, 0)
    : null
  const remainingContextPercent = typeof modelContextWindow === 'number' && modelContextWindow > 0
    ? clamp(Math.round((remainingContextTokens ?? 0) / modelContextWindow * 100), 0, 100)
    : null

  return {
    total,
    last,
    modelContextWindow,
    currentContextTokens,
    remainingContextTokens,
    remainingContextPercent,
  }
}

function loadThreadTokenUsageMap(): Record<string, UiThreadTokenUsage> {
  if (typeof window === 'undefined') return {}

  try {
    const raw = window.localStorage.getItem(THREAD_TOKEN_USAGE_STORAGE_KEY)
    if (!raw) return {}

    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}

    const normalizedMap: Record<string, UiThreadTokenUsage> = {}
    for (const [threadId, usage] of Object.entries(parsed as Record<string, unknown>)) {
      if (!threadId) continue
      const normalizedUsage = normalizeThreadTokenUsage(usage)
      if (normalizedUsage) {
        normalizedMap[threadId] = normalizedUsage
      }
    }
    return normalizedMap
  } catch {
    return {}
  }
}

function saveThreadTokenUsageMap(state: Record<string, UiThreadTokenUsage>): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(THREAD_TOKEN_USAGE_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // A full or disabled cache must not prevent the transcript from loading.
  }
}

function readStoredString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function readStoredRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function normalizeStoredPlanStatus(value: unknown): UiPlanStep['status'] {
  return value === 'completed' || value === 'inProgress' || value === 'pending' ? value : 'pending'
}

function normalizeStoredPlanPresentation(value: unknown): UiPlanPresentation | undefined {
  return value === 'inline' || value === 'dock' ? value : undefined
}

function normalizeStoredPlan(value: unknown): UiPlanData | undefined {
  const record = readStoredRecord(value)
  if (!record) return undefined
  const rawSteps = Array.isArray(record.steps) ? record.steps : []
  const steps = rawSteps
    .map((row) => readStoredRecord(row))
    .filter((row): row is Record<string, unknown> => Boolean(row))
    .map((row) => ({
      step: readStoredString(row.step).trim(),
      status: normalizeStoredPlanStatus(row.status),
    }))
    .filter((row) => row.step.length > 0)
  const explanation = readStoredString(record.explanation).trim()
  const presentation = normalizeStoredPlanPresentation(record.presentation)
  if (steps.length === 0 && !explanation && !presentation) return undefined
  return {
    ...(explanation ? { explanation } : {}),
    steps,
    isStreaming: record.isStreaming === true,
    ...(presentation ? { presentation } : {}),
  }
}

function normalizeStoredLivePlanMessage(value: unknown, fallbackPresentation?: UiPlanPresentation): UiMessage | null {
  const record = readStoredRecord(value)
  if (!record) return null
  const id = readStoredString(record.id).trim()
  const text = readStoredString(record.text)
  const messageType = readStoredString(record.messageType)
  if (!id || (messageType !== 'plan.live' && messageType !== 'plan')) return null
  const plan = normalizeStoredPlan(record.plan)
  const nextPlan = plan
    ? {
        ...plan,
        presentation: normalizeStoredPlanPresentation(plan.presentation) ?? fallbackPresentation,
      }
    : fallbackPresentation
      ? { steps: [], isStreaming: true, presentation: fallbackPresentation }
      : undefined
  const turnId = readStoredString(record.turnId).trim()
  const sentAtIso = readStoredString(record.sentAtIso).trim()
  return {
    id,
    role: 'assistant',
    text,
    messageType,
    ...(nextPlan ? { plan: nextPlan } : {}),
    ...(turnId ? { turnId } : {}),
    ...(sentAtIso ? { sentAtIso } : {}),
  }
}

function loadLivePlanMessagesMap(): Record<string, UiMessage[]> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.localStorage.getItem(LIVE_PLAN_MESSAGES_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    const record = readStoredRecord(parsed)
    if (!record) return {}
    const next: Record<string, UiMessage[]> = {}
    const selectedModes = loadSelectedCollaborationModeMap()
    for (const [threadId, value] of Object.entries(record)) {
      if (!Array.isArray(value)) continue
      const fallbackPresentation = readSelectedCollaborationMode(selectedModes, threadId) === 'plan' ? 'inline' : 'dock'
      const messages = value
        .map((row) => normalizeStoredLivePlanMessage(row, fallbackPresentation))
        .filter((row): row is UiMessage => Boolean(row))
        .slice(-3)
      if (messages.length > 0) next[threadId] = messages
    }
    return next
  } catch {
    return {}
  }
}

function saveLivePlanMessagesMap(state: Record<string, UiMessage[]>): void {
  if (typeof window === 'undefined') return
  const entries = Object.entries(state).filter(([, messages]) => messages.length > 0)
  if (entries.length === 0) {
    window.localStorage.removeItem(LIVE_PLAN_MESSAGES_STORAGE_KEY)
    return
  }
  window.localStorage.setItem(LIVE_PLAN_MESSAGES_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)))
}

function loadSelectedThreadId(): string {
  if (typeof window === 'undefined') return ''
  const raw = window.localStorage.getItem(SELECTED_THREAD_STORAGE_KEY)
  return raw ?? ''
}

function saveSelectedThreadId(threadId: string): void {
  if (typeof window === 'undefined') return
  if (!threadId) {
    window.localStorage.removeItem(SELECTED_THREAD_STORAGE_KEY)
    return
  }
  window.localStorage.setItem(SELECTED_THREAD_STORAGE_KEY, threadId)
}

function loadProjectOrder(): string[] {
  if (typeof window === 'undefined') return []

  try {
    const raw = window.localStorage.getItem(PROJECT_ORDER_STORAGE_KEY)
    if (!raw) return []

    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const order: string[] = []
    for (const item of parsed) {
      if (typeof item !== 'string' || item.length === 0) continue
      const normalizedItem = normalizePathForUi(item).trim()
      if (normalizedItem.length > 0 && !order.includes(normalizedItem)) {
        order.push(normalizedItem)
      }
    }
    return order
  } catch {
    return []
  }
}

function saveProjectOrder(order: string[]): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(PROJECT_ORDER_STORAGE_KEY, JSON.stringify(order))
}

function loadProjectDisplayNames(): Record<string, string> {
  if (typeof window === 'undefined') return {}

  try {
    const raw = window.localStorage.getItem(PROJECT_DISPLAY_NAME_STORAGE_KEY)
    if (!raw) return {}

    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}

    const displayNames: Record<string, string> = {}
    for (const [projectName, displayName] of Object.entries(parsed as Record<string, unknown>)) {
      const normalizedProjectName = typeof projectName === 'string' ? normalizePathForUi(projectName).trim() : ''
      if (normalizedProjectName.length > 0 && typeof displayName === 'string') {
        displayNames[normalizedProjectName] = displayName
      }
    }
    return displayNames
  } catch {
    return {}
  }
}

function saveProjectDisplayNames(displayNames: Record<string, string>): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(PROJECT_DISPLAY_NAME_STORAGE_KEY, JSON.stringify(displayNames))
}

function buildUniqueLeafProjectNameLookup(groups: UiProjectGroup[]): Map<string, string> {
  const projectNamesByLeaf = new Map<string, string[]>()
  for (const group of groups) {
    const leafName = toProjectName(group.projectName)
    if (!leafName) continue
    const rows = projectNamesByLeaf.get(leafName) ?? []
    rows.push(group.projectName)
    projectNamesByLeaf.set(leafName, rows)
  }

  const lookup = new Map<string, string>()
  for (const [leafName, projectNames] of projectNamesByLeaf.entries()) {
    const uniqueProjectNames = [...new Set(projectNames)]
    if (uniqueProjectNames.length === 1) {
      lookup.set(leafName, uniqueProjectNames[0])
    }
  }
  return lookup
}

function resolveProjectOrderName(orderName: string, incomingGroups: UiProjectGroup[], uniqueLeafLookup: Map<string, string>): string {
  if (incomingGroups.some((group) => group.projectName === orderName)) return orderName
  return uniqueLeafLookup.get(orderName) ?? orderName
}

function migrateProjectDisplayNamesForGroups(
  displayNames: Record<string, string>,
  groups: UiProjectGroup[],
): Record<string, string> {
  const uniqueLeafLookup = buildUniqueLeafProjectNameLookup(groups)
  let changed = false
  const next = { ...displayNames }

  for (const [name, displayName] of Object.entries(displayNames)) {
    if (groups.some((group) => group.projectName === name)) continue
    const resolvedName = uniqueLeafLookup.get(name)
    if (!resolvedName || next[resolvedName] !== undefined) continue
    next[resolvedName] = displayName
    changed = true
  }

  return changed ? next : displayNames
}

function mergeProjectOrder(previousOrder: string[], incomingGroups: UiProjectGroup[]): string[] {
  const nextOrder: string[] = []
  const uniqueLeafLookup = buildUniqueLeafProjectNameLookup(incomingGroups)

  for (const projectName of previousOrder) {
    const resolvedProjectName = resolveProjectOrderName(projectName, incomingGroups, uniqueLeafLookup)
    if (!nextOrder.includes(resolvedProjectName)) {
      nextOrder.push(resolvedProjectName)
    }
  }

  for (const group of incomingGroups) {
    if (!nextOrder.includes(group.projectName)) {
      nextOrder.push(group.projectName)
    }
  }

  return areStringArraysEqual(previousOrder, nextOrder) ? previousOrder : nextOrder
}

function areStringArraysEqual(first?: string[], second?: string[]): boolean {
  const left = Array.isArray(first) ? first : []
  const right = Array.isArray(second) ? second : []
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

function sameMessageImages(left: UiMessageImage[] = [], right: UiMessageImage[] = [], confirmedTurn = false): boolean {
  return left.length === right.length && left.every((image, index) => {
    const other = right[index]
    if (image === other) return true
    // The server can replace pasted URLs with local URLs or deferred references.
    // Only a confirmed optimistic turn can use this equivalence. File IDs survive
    // the round trip and must continue to match their original positions.
    if (confirmedTurn) {
      if (typeof image === 'string') return typeof other === 'string' || !other.fileId
      if (image.fileId) return typeof other !== 'string' && other.fileId === image.fileId
    }
    return typeof image !== 'string' && typeof other !== 'string'
      && image.index === other.index && image.sourceKey === other.sourceKey && image.fileId === other.fileId
  })
}

function areSkillArraysEqual(
  first?: Array<{ name: string; path: string }>,
  second?: Array<{ name: string; path: string }>,
): boolean {
  const left = Array.isArray(first) ? first : []
  const right = Array.isArray(second) ? second : []
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index]?.name !== right[index]?.name || left[index]?.path !== right[index]?.path) {
      return false
    }
  }
  return true
}

function areUiFileAttachmentsEqual(
  first?: Array<{ label: string; path: string }>,
  second?: Array<{ label: string; path: string }>,
): boolean {
  const left = Array.isArray(first) ? first : []
  const right = Array.isArray(second) ? second : []
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index]?.label !== right[index]?.label || left[index]?.path !== right[index]?.path) {
      return false
    }
  }
  return true
}

function extractLocalImagePathFromUrl(value: string): string {
  try {
    const parsed = new URL(value, 'http://localhost')
    if (parsed.pathname !== '/codex-local-image') return ''
    return parsed.searchParams.get('path')?.trim() ?? ''
  } catch {
    return ''
  }
}

function fileNameFromPath(pathValue: string): string {
  const normalized = pathValue.replace(/\\/g, '/')
  const segments = normalized.split('/').filter(Boolean)
  return segments.at(-1) ?? normalized
}

function fileAttachmentsWithLocalImages(
  fileAttachments: UiMessage['fileAttachments'],
  imageUrls: UiMessage['images'],
): UiMessage['fileAttachments'] {
  const next = Array.isArray(fileAttachments) ? [...fileAttachments] : []
  for (const imageUrl of Array.isArray(imageUrls) ? imageUrls : []) {
    if (typeof imageUrl !== 'string') continue
    const path = extractLocalImagePathFromUrl(imageUrl.trim())
    if (!path) continue
    if (next.some((attachment) => attachment.path === path)) continue
    next.push({ label: fileNameFromPath(path), path })
  }
  return next.length > 0 ? next : undefined
}

function areCommandExecutionsEqual(first?: CommandExecutionData, second?: CommandExecutionData): boolean {
  if (!first && !second) return true
  if (!first || !second) return false
  return first.command === second.command &&
    first.cwd === second.cwd &&
    JSON.stringify(first.actions ?? []) === JSON.stringify(second.actions ?? []) &&
    first.processId === second.processId &&
    first.status === second.status &&
    first.durationMs === second.durationMs &&
    first.aggregatedOutput === second.aggregatedOutput &&
    first.exitCode === second.exitCode &&
    JSON.stringify(first.terminalInteractions ?? []) === JSON.stringify(second.terminalInteractions ?? [])
}

function arePlanStepsEqual(first: UiPlanStep[] = [], second: UiPlanStep[] = []): boolean {
  if (first.length !== second.length) return false
  for (let index = 0; index < first.length; index += 1) {
    if (first[index]?.step !== second[index]?.step || first[index]?.status !== second[index]?.status) {
      return false
    }
  }
  return true
}

function arePlanDataEqual(first?: UiPlanData, second?: UiPlanData): boolean {
  if (!first && !second) return true
  if (!first || !second) return false
  return (
    first.explanation === second.explanation &&
    first.isStreaming === second.isStreaming &&
    arePlanStepsEqual(first.steps, second.steps)
  )
}

function isUnsupportedChatGptModelError(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const message = error.message.toLowerCase()
  return (
    message.includes('not supported when using codex with a chatgpt account') ||
    message.includes('model is not supported') ||
    message.includes('requires a newer version of codex')
  )
}

export function isActiveWriterError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /\balready has an active writer\b/iu.test(message)
}

export function expectedActiveTurnMismatch(error: unknown, sentExpectedTurnId?: string): { expected: string; actual: string } | null {
  const message = error instanceof Error ? error.message : String(error ?? '')
  const direct = /expected active turn id\s+`?([^`\s]+)`?\s+but found\s+`?([^`\s]+)`?/iu.exec(message)
  if (direct) {
    const expected = direct[1]?.trim()
    const actual = direct[2]?.trim()
    if (expected && actual) return { expected, actual }
  }
  const structured = /ExpectedTurnMismatch\s*\{([^}]*)\}/iu.exec(message)?.[1] ?? ''
  if (!structured) return null
  const expected = /\bexpected\s*:\s*["'`]?([^,"'`}\s]+)["'`]?/iu.exec(structured)?.[1]?.trim()
    || sentExpectedTurnId?.trim()
  const actual = /\bactual\s*:\s*["'`]?([^,"'`}\s]+)["'`]?/iu.exec(structured)?.[1]?.trim()
  return expected && actual ? { expected, actual } : null
}

function areMessageFieldsEqual(first: UiMessage, second: UiMessage): boolean {
  return (
    first.id === second.id &&
    first.clientId === second.clientId &&
    first.role === second.role &&
    first.text === second.text &&
    JSON.stringify(first.turnError) === JSON.stringify(second.turnError) &&
    sameMessageImages(first.images, second.images) &&
    areSkillArraysEqual(first.skills, second.skills) &&
    areUiFileAttachmentsEqual(first.fileAttachments, second.fileAttachments) &&
    areUiFileChangesEqual(first.fileChanges, second.fileChanges) &&
    first.fileChangeStatus === second.fileChangeStatus &&
    first.interruptedByTurn === second.interruptedByTurn &&
    first.messageType === second.messageType &&
    first.phase === second.phase &&
    first.generatedImage === second.generatedImage &&
    first.generatedImageRef === second.generatedImageRef &&
    first.outputDeferred === second.outputDeferred &&
    first.outputPreviewOrigin === second.outputPreviewOrigin &&
    first.rawPayload === second.rawPayload &&
    first.isUnhandled === second.isUnhandled &&
    areCommandExecutionsEqual(first.commandExecution, second.commandExecution) &&
    JSON.stringify(first.toolCall) === JSON.stringify(second.toolCall) &&
    JSON.stringify(first.automation) === JSON.stringify(second.automation) &&
    arePlanDataEqual(first.plan, second.plan) &&
    first.turnId === second.turnId &&
    first.turnIndex === second.turnIndex &&
    first.sentAtIso === second.sentAtIso
  )
}

function areMessageArraysEqual(first: UiMessage[], second: UiMessage[]): boolean {
  if (first.length !== second.length) return false
  for (let index = 0; index < first.length; index += 1) {
    if (first[index] !== second[index]) return false
  }
  return true
}

function sameTranscriptItem(message: UiMessage, target: Pick<UiMessage, 'id' | 'turnId' | 'turnIndex'>): boolean {
  return message.id === target.id && transcriptItemKey(message) === transcriptItemKey(target)
}

function joinStreamSuffix(prefix: string, suffix: string): string {
  if (prefix.startsWith(suffix) || prefix.endsWith(suffix)) return prefix
  if (suffix.startsWith(prefix)) return suffix
  const limit = Math.min(prefix.length, suffix.length)
  const fallback = new Uint32Array(limit)
  let matched = 0
  for (let index = 1; index < limit; index += 1) {
    while (matched && suffix[index] !== suffix[matched]) matched = fallback[matched - 1]
    if (suffix[index] === suffix[matched]) matched += 1
    fallback[index] = matched
  }
  matched = 0
  for (let index = prefix.length - limit; index < prefix.length; index += 1) {
    while (matched && prefix[index] !== suffix[matched]) matched = fallback[matched - 1]
    if (prefix[index] === suffix[matched]) matched += 1
  }
  return prefix + suffix.slice(matched)
}

function commandOutputOrigin(
  output: string,
  sourceOrigin: UiMessage['outputPreviewOrigin'] = 'prefix',
): NonNullable<UiMessage['outputPreviewOrigin']> {
  return output.length > LIVE_COMMAND_OUTPUT_LIMIT ? 'suffix' : sourceOrigin
}

function joinedCommandOutputOrigin(
  output: string,
  prefix: string,
  prefixOrigin: UiMessage['outputPreviewOrigin'],
  suffix: string,
  suffixOrigin: UiMessage['outputPreviewOrigin'],
): NonNullable<UiMessage['outputPreviewOrigin']> {
  // Match joinStreamSuffix's retained source before carrying its provenance.
  const origin = output === prefix ? prefixOrigin : output === suffix ? suffixOrigin
    : prefixOrigin === 'suffix' || suffixOrigin === 'suffix' ? 'suffix' : 'prefix'
  return commandOutputOrigin(output, origin)
}

function appendStreamDelta(current: string, delta: string, snapshot?: string): string {
  if (!snapshot || snapshot.length <= current.length || !snapshot.startsWith(current)) return current + delta
  const next = current + delta
  return snapshot.startsWith(next) || next.startsWith(snapshot) ? next : snapshot + delta
}

// A local optimistic ID precedes the server turn ID and stays stable until acknowledged.
function messageOrderKey(message: UiMessage, itemKey?: string): string {
  return message.messageType === OPTIMISTIC_USER_MESSAGE_TYPE ? message.id : itemKey ?? transcriptItemKey(message)
}

function preserveCollabEvent(previous: UiToolCallData, incoming: UiToolCallData): UiToolCallData {
  if (previous.status !== 'inProgress' && incoming.status === 'inProgress') return previous
  if (previous.status !== incoming.status || !previous.agents?.length || incoming.subAgentActivity) return incoming
  const agents = new Map(previous.agents.map(agent => [agent.threadId, agent]))
  for (const agent of incoming.agents ?? []) {
    const old = agents.get(agent.threadId)
    if (old && !['pendingInit', 'running', 'unknown'].includes(old.status)
      && ['pendingInit', 'running', 'unknown'].includes(agent.status)) continue
    agents.set(agent.threadId, agent)
  }
  return { ...incoming, agents: [...agents.values()] }
}

function expandCollabEvents(messages: UiMessage[]): UiMessage[] {
  if (!messages.some(message => message.toolCall?.collabEvents?.length)) return messages
  return messages.flatMap((message) => {
    const events = message.toolCall?.collabEvents
    if (!events?.length) return [message]
    return events.map(({ id, toolCall }) => id === message.id ? { ...message, toolCall } : {
      id, toolCall, role: 'system' as const, text: toolCall.name, turnId: message.turnId, turnIndex: message.turnIndex,
      messageType: toolCall.subAgentActivity ? 'subAgentActivity' : 'collabAgentToolCall',
    })
  })
}

function preserveUserImages(previous: UiMessage, incoming: UiMessage): UiMessage {
  const direct = previous.images
  const replay = incoming.images
  if (!direct?.length || !replay || replay.length !== direct.length
    || !incoming.turnId || !sameTranscriptItem(previous, incoming)
    || previous.clientId !== incoming.clientId || previous.text !== incoming.text) return incoming
  // A paginated snapshot may have deferred images that SSE already delivered.
  // Only reuse the same unkeyed slots: a keyed read must verify its source,
  // and a file-only input must keep its identity for history replay.
  let images: UiMessageImage[] | undefined
  for (const [index, image] of replay.entries()) {
    const source = direct[index]
    if (typeof image === 'string' || image.sourceKey || image.fileId || typeof source !== 'string') continue
    images ??= replay.slice()
    images[index] = source
  }
  return images ? { ...incoming, images } : incoming
}

function preserveWebTarget(previous: UiToolCallData, incoming: UiToolCallData): UiToolCallData {
  // A missing action is a display fallback, not an explicit search. A genuine
  // search for a URL must still be able to replace an earlier page action.
  if (incoming.implicitWebAction && !previous.implicitWebAction) return { ...previous, status: incoming.status }
  if (incoming.action !== previous.action) return incoming
  // The top-level display query may be the URL, the match, or just a
  // summary. It cannot replace a target supplied explicitly by the action.
  const preferTyped = incoming.implicitWebTarget && !previous.implicitWebTarget
  if (incoming.action === 'openPage' && previous.url && (!incoming.url || preferTyped)) {
    return { ...previous, status: incoming.status }
  }
  if (incoming.action === 'findInPage') {
    const url = incoming.url || previous.url
    const useOld = !!previous.pattern && (!incoming.pattern || preferTyped)
    const implicitWebTarget = useOld ? previous.implicitWebTarget : incoming.implicitWebTarget
    let pattern = useOld ? previous.pattern : incoming.pattern
    if (implicitWebTarget && pattern === url) pattern = undefined
    if (url !== incoming.url || pattern !== incoming.pattern || useOld) {
      return { ...incoming, url, pattern, implicitWebTarget, detail: [pattern, url].filter(Boolean).join('\n') }
    }
  }
  if (incoming.action === 'search' && previous.query && (preferTyped || !incoming.query
    || (previous.queries?.length && !incoming.queries && incoming.query === previous.query))) {
    return { ...incoming, query: previous.query, queries: previous.queries, detail: previous.detail, implicitWebTarget: previous.implicitWebTarget }
  }
  return incoming
}

/** A history page can have been captured before a live item reaches its terminal outcome. */
function preserveToolResult(previous: UiMessage | undefined, incoming: UiMessage, source: 'live' | 'history' = 'live'): UiMessage {
  // An interrupted turn's history may still contain its unfinished item.
  // That inferred stop must not replace a definitive result received later.
  if (previous && incoming.interruptedByTurn && !previous.interruptedByTurn
    && (previous.commandExecution && previous.commandExecution.status !== 'inProgress'
      || previous.fileChangeStatus && previous.fileChangeStatus !== 'inProgress'
      || previous.toolCall && previous.toolCall.status !== 'inProgress')) return previous
  // Image tools can transition between a progress row, a saved image and an
  // ordinary text-only tool result. An older page must not undo that transition.
  if (incoming.messageType === 'imageGeneration' && incoming.toolCall?.status === 'inProgress'
    && previous?.toolCall && previous.toolCall.status !== 'inProgress') return previous
  if ((incoming.messageType === 'imageGeneration' || incoming.toolCall?.status === 'completed') && !incoming.generatedImage
    && ((previous?.generatedImage && previous.images?.length) || (previous?.generatedImageRef && !incoming.generatedImageRef))) return previous
  if (!previous || previous.messageType !== incoming.messageType) return incoming
  if (incoming.messageType === 'userMessage') return preserveUserImages(previous, incoming)
  if (incoming.messageType === 'agentMessage' && previous.text.startsWith(incoming.text)
    && !(incoming.phase === 'final_answer' && previous.phase !== 'final_answer')) {
    return { ...incoming, text: previous.text, phase: incoming.phase ?? previous.phase }
  }
  if (incoming.fileChangeStatus === 'inProgress' && previous.fileChangeStatus
    && (previous.fileChangeStatus !== 'inProgress' || (!incoming.fileChanges?.length && previous.fileChanges?.length))) return previous
  const command = incoming.commandExecution
  const oldCommand = previous.commandExecution
  if (command && oldCommand && command.status === 'inProgress' && oldCommand.status !== 'inProgress') return previous
  if (command && oldCommand && (command.status === oldCommand.status || incoming.outputDeferred)
    && oldCommand.aggregatedOutput !== command.aggregatedOutput && oldCommand.aggregatedOutput.startsWith(command.aggregatedOutput)) {
    return { ...incoming, outputPreviewOrigin: previous.outputPreviewOrigin, commandExecution: { ...command, aggregatedOutput: oldCommand.aggregatedOutput } }
  }
  const oldCall = previous.toolCall
  const call = incoming.toolCall
  if (!oldCall || !call) return incoming
  if (call.kind === 'collab' && oldCall.kind === 'collab') return { ...incoming, toolCall: preserveCollabEvent(oldCall, call) }
  if (oldCall.status !== 'inProgress' && call.status === 'inProgress') return previous
  if (oldCall.kind === 'webSearch' && call.kind === 'webSearch') {
    const target = preserveWebTarget(oldCall, call)
    // History has no status for web items. Only a live completion can
    // supersede an observed interruption, even if history adds details.
    if (source === 'history' && previous.interruptedByTurn && oldCall.status === 'interrupted') {
      return { ...incoming, interruptedByTurn: true, text: target.detail || target.name, toolCall: { ...target, status: 'interrupted' } }
    }
    return target === call ? incoming : { ...incoming, text: target.detail || target.name, toolCall: target }
  }
  const output = oldCall.status === call.status && oldCall.output && oldCall.output.startsWith(call.output ?? '')
    ? oldCall.output : call.output
  const progress = oldCall.progress && (call.progress ?? []).every((line, index) => line === oldCall.progress?.[index])
    ? oldCall.progress : call.progress
  if (progress === call.progress && output === call.output) return incoming
  return { ...incoming, toolCall: { ...call, output, progress } }
}

function mergeMessages(
  previous: UiMessage[],
  incoming: UiMessage[],
  options: { preserveMissing?: boolean } = {},
): UiMessage[] {
  previous = expandCollabEvents(previous)
  incoming = expandCollabEvents(incoming)
  const previousById = new Map(previous.map((message) => [transcriptItemKey(message), message]))
  const incomingById = new Map<string, UiMessage>()
  for (const message of incoming) {
    const key = transcriptItemKey(message)
    incomingById.set(key, preserveToolResult(incomingById.get(key), message, 'history'))
  }
  const mergedIncoming = Array.from(incomingById, ([key, message]) => {
    const previousMessage = previousById.get(key)
    const incomingMessage = options.preserveMissing || message.interruptedByTurn || previousMessage?.interruptedByTurn
      ? preserveToolResult(previousMessage, message, 'history') : message
    if (previousMessage && areMessageFieldsEqual(previousMessage, incomingMessage)) {
      return previousMessage
    }
    return incomingMessage
  })

  if (options.preserveMissing !== true) {
    return areMessageArraysEqual(previous, mergedIncoming) ? previous : mergedIncoming
  }

  // The incoming snapshot owns the order of shared IDs. Retain an unloaded
  // prefix or a late local item beside its nearest shared anchor; appending
  // all new snapshot IDs to the old array puts Worked after the final answer.
  const allIncomingIds = messageKeys(mergedIncoming)
  const before = new Map<string, UiMessage[]>()
  let pending: UiMessage[] = []
  let noAnchor = true
  for (const [key, message] of previousById) {
    if (!incomingById.has(key)) {
      if (!allIncomingIds.has(key)) pending.push(message)
    } else {
      noAnchor = false
      if (pending.length) {
        before.set(key, pending)
        pending = []
      }
    }
  }
  // A completely disjoint previous page is older than the incoming one.
  const merged: UiMessage[] = noAnchor ? [...pending] : []
  for (const message of mergedIncoming) {
    const missing = before.get(transcriptItemKey(message))
    if (missing) merged.push(...missing)
    merged.push(message)
  }
  if (!noAnchor) merged.push(...pending)
  return areMessageArraysEqual(previous, merged) ? previous : merged
}

function optimisticUserMessageMatchesPersisted(optimistic: UiMessage, persisted: UiMessage): boolean {
  if (persisted.clientId || (optimistic.turnId && persisted.turnId && optimistic.turnId !== persisted.turnId)) return false
  const sameImageTurn = !!optimistic.turnId && optimistic.turnId === persisted.turnId
  return optimistic.role === 'user' &&
    persisted.role === 'user' &&
    optimistic.messageType === OPTIMISTIC_USER_MESSAGE_TYPE &&
    optimistic.text === persisted.text &&
    sameMessageImages(optimistic.images, persisted.images, sameImageTurn) &&
    areSkillArraysEqual(optimistic.skills, persisted.skills) &&
    (
      areUiFileAttachmentsEqual(optimistic.fileAttachments, persisted.fileAttachments) ||
      areUiFileAttachmentsEqual(
        fileAttachmentsWithLocalImages(optimistic.fileAttachments, optimistic.images),
        persisted.fileAttachments,
      )
    )
}

function readOptimisticUserMessageAnchorId(message: UiMessage): string {
  const rawPayload = message.rawPayload ?? ''
  return rawPayload.startsWith(OPTIMISTIC_USER_MESSAGE_META_PREFIX)
    ? rawPayload.slice(OPTIMISTIC_USER_MESSAGE_META_PREFIX.length)
    : ''
}

function findPersistedOptimisticUserMessageMatchIndex(
  optimistic: UiMessage,
  persisted: UiMessage[],
  consumedIndexes: Set<number>,
  order: Record<string, number>,
): number {
  const exact = persisted.findIndex((message) => message.role === 'user' && message.clientId === optimistic.id)
  if (exact >= 0) return exact
  const anchorId = readOptimisticUserMessageAnchorId(optimistic)
  const anchorIndex = anchorId
    ? persisted.findIndex((message) => transcriptItemKey(message) === anchorId)
    : -1
  if (anchorId && anchorIndex < 0) return -1

  const submittedOrder = order[optimistic.id]
  for (let index = anchorIndex + 1; index < persisted.length; index += 1) {
    if (consumedIndexes.has(index)) continue
    const persistedOrder = order[transcriptItemKey(persisted[index])]
    if (persistedOrder !== undefined && (optimistic.clientId || persistedOrder < submittedOrder)) continue
    if (optimisticUserMessageMatchesPersisted(optimistic, persisted[index])) {
      return index
    }
  }
  return -1
}

function removePersistedOptimisticUserMessages(
  optimistic: UiMessage[],
  persisted: UiMessage[],
  order: Record<string, number>,
  onMatch?: (localId: string, persistedId: string) => void,
): UiMessage[] {
  if (optimistic.length === 0 || persisted.length === 0) return optimistic

  const consumedIndexes = new Set<number>()
  const next: UiMessage[] = []
  let changed = false
  for (const optimisticMessage of optimistic) {
    const matchIndex = findPersistedOptimisticUserMessageMatchIndex(
      optimisticMessage,
      persisted,
      consumedIndexes,
      order,
    )
    if (matchIndex >= 0) {
      consumedIndexes.add(matchIndex)
      onMatch?.(optimisticMessage.id, transcriptItemKey(persisted[matchIndex]))
      changed = true
    } else {
      next.push(optimisticMessage)
    }
  }

  return changed ? next : optimistic
}

function areUiFileChangesEqual(first?: UiFileChange[], second?: UiFileChange[]): boolean {
  if (!first && !second) return true
  if (!first || !second) return false
  if (first.length !== second.length) return false
  for (let index = 0; index < first.length; index += 1) {
    const firstChange = first[index]
    const secondChange = second[index]
    if (
      firstChange.path !== secondChange.path ||
      firstChange.operation !== secondChange.operation ||
      firstChange.movedToPath !== secondChange.movedToPath ||
      firstChange.diff !== secondChange.diff ||
      firstChange.diffRef !== secondChange.diffRef ||
      firstChange.addedLineCount !== secondChange.addedLineCount ||
      firstChange.removedLineCount !== secondChange.removedLineCount
    ) {
      return false
    }
  }
  return true
}

function normalizeMessageText(value: string): string {
  return value.replace(/\s+/gu, ' ').trim()
}

function messageKeys(messages: readonly UiMessage[]): Set<string> {
  return new Set(messages.flatMap((message) => [
    transcriptItemKey(message),
    ...(message.messageType === 'plan' && message.turnId ? [transcriptItemKey({ turnId: message.turnId, id: message.turnId + ':plan' })] : []),
    ...(message.toolCall?.collabEvents ?? []).map((event) => transcriptItemKey({ turnId: message.turnId, turnIndex: message.turnIndex, id: event.id })),
  ]))
}

function removePersistedLiveMessages(previous: UiMessage[], incoming: UiMessage[]): UiMessage[] {
  const incomingIds = messageKeys(incoming)
  const next = previous.filter((message) => !incomingIds.has(transcriptItemKey(message))
    || (message.toolCall?.kind === 'webSearch' && message.toolCall.status === 'inProgress'))
  return next.length === previous.length ? previous : next
}

function upsertMessage(previous: UiMessage[], nextMessage: UiMessage, insertAt = previous.length): UiMessage[] {
  const existingIndex = previous.findIndex((message) => sameTranscriptItem(message, nextMessage))
  if (existingIndex < 0) {
    if (insertAt === previous.length) return [...previous, nextMessage]
    const next = previous.slice()
    next.splice(insertAt, 0, nextMessage)
    return next
  }

  const existing = previous[existingIndex]
  if (nextMessage.messageType === 'userMessage') nextMessage = preserveUserImages(existing, nextMessage)
  if (areMessageFieldsEqual(existing, nextMessage)) {
    return previous
  }

  const next = [...previous]
  next.splice(existingIndex, 1, nextMessage)
  return next
}

// Both late prompt receipts and recovered retry events belong ahead of
// the owning turn's answer and its disclosure, even after a later turn.
function finalAnswerBoundary(rows: UiMessage[], turnId: string): number {
  const answer = findFinalAnswerIndex(rows, turnId)
  const marker = rows[answer - 1]
  return marker?.turnId === turnId && marker.messageType === WORKED_MESSAGE_TYPE ? answer - 1 : answer
}

function latePromptPosition(rows: UiMessage[], turnId: string, turnIndex?: number): number {
  const start = rows.findIndex(row => row.turnId === turnId)
  if (start >= 0 && !rows.some(row => row.turnId === turnId && row.role === 'user')) return start
  const answer = finalAnswerBoundary(rows, turnId)
  if (answer >= 0) return answer
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]
    if (row.turnId === turnId) return row.messageType === 'turnError' ? index : index + 1
    if (turnIndex !== undefined && row.turnIndex !== undefined && row.turnIndex < turnIndex) return index + 1
  }
  return 0
}

function preserveTerminalInteractions(previous: UiMessage | undefined, incoming: UiMessage): UiMessage {
  const interactions = previous?.commandExecution?.terminalInteractions
  const actions = previous?.commandExecution?.actions
  if (!incoming.commandExecution) return incoming
  const missingInteractions = interactions?.length && !incoming.commandExecution.terminalInteractions?.length
  const missingActions = actions?.length && !incoming.commandExecution.actions?.length
  if (!missingInteractions && !missingActions) return incoming
  return {
    ...incoming,
    commandExecution: {
      ...incoming.commandExecution,
      processId: incoming.commandExecution.processId ?? previous?.commandExecution?.processId ?? null,
      ...(missingInteractions ? { terminalInteractions: interactions } : {}),
      ...(missingActions ? { actions } : {}),
    },
  }
}

type TurnSummaryState = {
  turnId: string
  durationMs: number | null
  cancelled?: boolean
  stopped?: boolean
}

type TurnSummariesByTurnIdState = Record<string, TurnSummaryState>

export type ThreadProjectionCacheKey = {
  persisted: UiMessage[]
  optimisticSource: UiMessage[]
  optimisticFiltered: UiMessage[]
  livePlanSource: UiMessage[]
  liveCommandsSource: UiMessage[]
  liveFileChangesSource: UiMessage[]
  liveTurnDiffSource: UiMessage[]
  liveAgentSource: UiMessage[]
  liveMessageOrder: Record<string, number>
  goalRetryHistoryRevision: number
  goalRetryHistoryVisible: UiMessage[]
  goalRetryActivityRevision: number
  goalRetryActivityVisible: UiMessage[]
  turnIndices: Record<string, number> | undefined
  parentThreadId: string | null | undefined
  summaries: TurnSummariesByTurnIdState
  closingTurn: string | undefined
  runtimeStatus: UiThreadRuntimeStatus | undefined
  selectedOrInspected: boolean
  completedItems: Set<string> | undefined
  projectionRevision: number
}

type ThreadProjectionCacheEntry = {
  key: ThreadProjectionCacheKey
  result: UiMessage[]
}

function sameThreadProjectionCacheKey(first: ThreadProjectionCacheKey, second: ThreadProjectionCacheKey): boolean {
  return first.persisted === second.persisted
    && first.optimisticSource === second.optimisticSource
    && first.optimisticFiltered === second.optimisticFiltered
    && first.livePlanSource === second.livePlanSource
    && first.liveCommandsSource === second.liveCommandsSource
    && first.liveFileChangesSource === second.liveFileChangesSource
    && first.liveTurnDiffSource === second.liveTurnDiffSource
    && first.liveAgentSource === second.liveAgentSource
    && first.liveMessageOrder === second.liveMessageOrder
    && first.goalRetryHistoryRevision === second.goalRetryHistoryRevision
    && first.goalRetryHistoryVisible === second.goalRetryHistoryVisible
    && first.goalRetryActivityRevision === second.goalRetryActivityRevision
    && first.goalRetryActivityVisible === second.goalRetryActivityVisible
    && first.turnIndices === second.turnIndices
    && first.parentThreadId === second.parentThreadId
    && first.summaries === second.summaries
    && first.closingTurn === second.closingTurn
    && first.runtimeStatus === second.runtimeStatus
    && first.selectedOrInspected === second.selectedOrInspected
    && first.completedItems === second.completedItems
    && first.projectionRevision === second.projectionRevision
}

export function createThreadProjectionCache() {
  const entries = new Map<string, ThreadProjectionCacheEntry>()

  return {
    get(threadId: string, key: ThreadProjectionCacheKey): UiMessage[] | undefined {
      const entry = entries.get(threadId)
      return entry && sameThreadProjectionCacheKey(entry.key, key) ? entry.result : undefined
    },
    set(threadId: string, key: ThreadProjectionCacheKey, result: UiMessage[]): UiMessage[] {
      entries.set(threadId, { key, result })
      return result
    },
    clear(threadId?: string): void {
      if (threadId === undefined) entries.clear()
      else entries.delete(threadId)
    },
    prune(threadIds: ReadonlySet<string>): void {
      for (const threadId of entries.keys()) {
        if (!threadIds.has(threadId)) entries.delete(threadId)
      }
    },
  }
}

const EMPTY_UI_MESSAGES: UiMessage[] = []
const EMPTY_LIVE_MESSAGE_ORDER: Record<string, number> = {}
const EMPTY_TURN_SUMMARIES: TurnSummariesByTurnIdState = {}

type TurnActivityState = {
  label: string
  details: string[]
  startedAtMs?: number
  replaceDetails?: boolean
}

type TurnErrorState = UiTurnError & {
  transient: boolean
  retryAtIso?: string
  retryOrder?: number
  retryObservedOrder?: number
}

type TurnStartedInfo = {
  threadId: string
  turnId: string
  startedAtMs: number
  reasoningEffort: ReasoningEffort | ''
  manualCompaction?: { receivedUsage: boolean }
}

type TurnCompletedInfo = {
  threadId: string
  turnId: string
  completedAtMs: number
  startedAtMs?: number
  confirmedSuccess: boolean
  cancelled: boolean
  failed: boolean
  interrupted: boolean
}

const WORKED_MESSAGE_TYPE = 'worked'
const CLOSED_REASONING_ITEM = '__closed_reasoning_item__'

function parseIsoTimestamp(value: string): number | null {
  if (!value) return null
  const ms = new Date(value).getTime()
  return Number.isNaN(ms) ? null : ms
}

function areTurnSummariesEqual(first?: TurnSummaryState, second?: TurnSummaryState): boolean {
  if (!first && !second) return true
  if (!first || !second) return false
  return first.turnId === second.turnId && first.durationMs === second.durationMs
    && first.cancelled === second.cancelled && first.stopped === second.stopped
}

function areTurnActivitiesEqual(first?: TurnActivityState, second?: TurnActivityState): boolean {
  if (!first && !second) return true
  if (!first || !second) return false
  if (first.label !== second.label) return false
  if (first.startedAtMs !== second.startedAtMs) return false
  if (first.details.length !== second.details.length) return false
  for (let index = 0; index < first.details.length; index += 1) {
    if (first.details[index] !== second.details[index]) return false
  }
  return true
}

function buildTurnSummaryMessage(summary: TurnSummaryState): UiMessage {
  return {
    id: `turn-summary:${summary.turnId}`,
    role: 'system',
    text: summary.stopped
      ? summary.durationMs === null ? 'You stopped' : `You stopped after ${formatTurnDuration(summary.durationMs)}`
      : summary.durationMs === null ? 'Worked' : `Worked for ${formatTurnDuration(summary.durationMs)}`,
    messageType: WORKED_MESSAGE_TYPE,
    turnId: summary.turnId,
  }
}

function readMessageTurnId(message: UiMessage): string {
  return message.turnId?.trim() ?? ''
}

function hasWorkedMessageForTurn(messages: UiMessage[], turnId: string): boolean {
  return messages.some((message) =>
    message.messageType === WORKED_MESSAGE_TYPE && readMessageTurnId(message) === turnId,
  )
}

export function insertTurnSummaryMessages(
  messages: UiMessage[],
  summaries: readonly TurnSummaryState[],
): UiMessage[] {
  const cancelledTurnIds = new Set(summaries.filter((summary) => summary.cancelled && !summary.stopped).map((summary) => summary.turnId))
  if (cancelledTurnIds.size > 0) {
    messages = messages.filter((message) => message.messageType !== WORKED_MESSAGE_TYPE || !cancelledTurnIds.has(readMessageTurnId(message)))
  }
  const entries = summaries
    .filter((summary) => {
      const turnId = summary.turnId.trim()
      return !!turnId && (!summary.cancelled || summary.stopped) && !hasWorkedMessageForTurn(messages, turnId)
    })
    .map((summary, order) => {
      let insertIndex = findWorkedAnswerIndex(messages, summary.turnId)
      if (summary.stopped) {
        insertIndex = -1
        for (let index = messages.length - 1; index >= 0; index--) {
          if (readMessageTurnId(messages[index]) === summary.turnId) {
            insertIndex = index + 1
            break
          }
        }
      }
      return { order, summary, insertIndex }
    })
    .filter((entry) => entry.insertIndex >= 0)

  if (entries.length === 0) return messages

  const next = [...messages]
  entries.sort((first, second) => {
    if (first.insertIndex !== second.insertIndex) return second.insertIndex - first.insertIndex
    return second.order - first.order
  })

  for (const entry of entries) {
    const summaryMessage = buildTurnSummaryMessage(entry.summary)
    next.splice(entry.insertIndex, 0, summaryMessage)
  }

  return next
}

function omitKey<TValue>(record: Record<string, TValue>, key: string): Record<string, TValue> {
  if (!(key in record)) return record
  const next = createStringKeyedRecord<TValue>()
  for (const [entryKey, value] of Object.entries(record)) next[entryKey] = value
  delete next[key]
  return next
}

function omitKeys<TValue>(record: Record<string, TValue>, keys: Set<string>): Record<string, TValue> {
  if (keys.size === 0) return record
  let changed = false
  const next = createStringKeyedRecord<TValue>()
  for (const [key, value] of Object.entries(record)) {
    if (keys.has(key)) {
      changed = true
      continue
    }
    next[key] = value
  }
  return changed ? next : record
}

function areThreadFieldsEqual(first: UiThread, second: UiThread): boolean {
  return (
    first.id === second.id &&
    first.title === second.title &&
    first.hasExplicitTitle === second.hasExplicitTitle &&
    first.projectName === second.projectName &&
    first.path === second.path &&
    first.cwd === second.cwd &&
    first.hasWorktree === second.hasWorktree &&
    first.sectionId === second.sectionId &&
    first.parentThreadId === second.parentThreadId &&
    first.createdAtIso === second.createdAtIso &&
    first.updatedAtIso === second.updatedAtIso &&
    first.recencyAtIso === second.recencyAtIso &&
    first.preview === second.preview &&
    first.unread === second.unread &&
    first.readState?.revision === second.readState?.revision &&
    first.readStatePending === second.readStatePending &&
    first.inProgress === second.inProgress &&
    first.runtimeStatus === second.runtimeStatus &&
    first.systemError === second.systemError &&
    first.pendingRequestState === second.pendingRequestState
  )
}

function areThreadArraysEqual(first: UiThread[], second: UiThread[]): boolean {
  if (first.length !== second.length) return false
  for (let index = 0; index < first.length; index += 1) {
    if (first[index] !== second[index]) return false
  }
  return true
}

function areGroupArraysEqual(first: UiProjectGroup[], second: UiProjectGroup[]): boolean {
  if (first.length !== second.length) return false
  for (let index = 0; index < first.length; index += 1) {
    if (first[index] !== second[index]) return false
  }
  return true
}

function pruneThreadStateMap<T>(stateMap: Record<string, T>, threadIds: Set<string>): Record<string, T> {
  const nextEntries = Object.entries(stateMap).filter(([threadId]) => threadIds.has(threadId))
  if (nextEntries.length === Object.keys(stateMap).length) {
    return stateMap
  }
  const next = createStringKeyedRecord<T>()
  for (const [threadId, value] of nextEntries) next[threadId] = value
  return next
}

function pruneMessageSnapshots(rows: Record<string, unknown>, keep?: ReadonlySet<string>): boolean {
  let removed = false
  for (const id of Object.keys(rows)) {
    if (keep?.has(id)) continue
    delete rows[id]
    removed = true
  }
  return removed
}

export function removeThreadFromGroups(groups: UiProjectGroup[], threadId: string): UiProjectGroup[] {
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId) return groups

  let changed = false
  const nextGroups: UiProjectGroup[] = []

  for (const group of groups) {
    const nextThreads = group.threads.filter((thread) => thread.id !== normalizedThreadId)
    const removedFromGroup = nextThreads.length !== group.threads.length
    if (removedFromGroup) {
      changed = true
    }
    if (nextThreads.length > 0) {
      nextGroups.push(removedFromGroup ? { ...group, threads: nextThreads } : group)
    } else if (group.threads.length === 0) {
      nextGroups.push(group)
    }
  }

  return changed ? nextGroups : groups
}

function mergeThreadGroups(
  previous: UiProjectGroup[],
  incoming: UiProjectGroup[],
): UiProjectGroup[] {
  const previousGroupsByName = new Map(previous.map((group) => [group.projectName, group]))
  const mergedGroups: UiProjectGroup[] = incoming.map((incomingGroup) => {
    const previousGroup = previousGroupsByName.get(incomingGroup.projectName)
    const previousThreadsById = new Map(previousGroup?.threads.map((thread) => [thread.id, thread]) ?? [])

    const mergedThreads = incomingGroup.threads.map((incomingThread) => {
      const previousThread = previousThreadsById.get(incomingThread.id)
      if (previousThread && areThreadFieldsEqual(previousThread, incomingThread)) {
        return previousThread
      }
      return incomingThread
    })

    if (
      previousGroup &&
      previousGroup.projectName === incomingGroup.projectName &&
      areThreadArraysEqual(previousGroup.threads, mergedThreads)
    ) {
      return previousGroup
    }

    return {
      projectName: incomingGroup.projectName,
      threads: mergedThreads,
    }
  })

  return areGroupArraysEqual(previous, mergedGroups) ? previous : mergedGroups
}

function mergeIncomingWithLocalInProgressThreads(
  previous: UiProjectGroup[],
  incoming: UiProjectGroup[],
  incomingThreadIds: Set<string>,
  runtimeById: Record<string, UiThreadRuntimeStatus>,
): UiProjectGroup[] {
  // Incoming groups were just assembled by cwd. Reuse their arrays; they
  // are sorted below and are not shared with an earlier snapshot.
  const byName = new Map(incoming.map(group => [group.projectName, group]))
  for (const group of previous) {
    for (const thread of group.threads) {
      if (incomingThreadIds.has(thread.id) || !isThreadRunning(runtimeById[thread.id])) continue
      let target = byName.get(group.projectName)
      if (!target) {
        target = { projectName: group.projectName, threads: [] }
        byName.set(group.projectName, target)
        incoming.push(target)
      }
      target.threads.push(thread)
      incomingThreadIds.add(thread.id)
    }
  }
  return incoming
}

function toProjectNameFromWorkspaceRoot(value: string): string {
  return toProjectName(value)
}

function getRemoteProjectHostLabel(hostId: string): string {
  const normalized = hostId.trim()
  if (!normalized) return ''
  const separatorIndex = normalized.lastIndexOf(':')
  return separatorIndex >= 0 ? normalized.slice(separatorIndex + 1) : normalized
}

function getRemoteProjectDisplayName(remoteProject: NonNullable<WorkspaceRootsState['remoteProjects']>[number]): string {
  const label = remoteProject.label || toProjectName(remoteProject.remotePath) || remoteProject.id
  const hostLabel = getRemoteProjectHostLabel(remoteProject.hostId)
  return hostLabel ? `${label} ${hostLabel}` : label
}

function getRemoteProjectById(rootsState: WorkspaceRootsState | null): Map<string, NonNullable<WorkspaceRootsState['remoteProjects']>[number]> {
  const remoteProjects = rootsState?.remoteProjects ?? []
  return new Map(remoteProjects.map((project) => [project.id, project]))
}

function getWorkspaceProjectOrderPaths(rootsState: WorkspaceRootsState | null): string[] {
  if (!rootsState) return []
  return [...new Set([...rootsState.projectOrder, ...rootsState.order])]
}

function resolveWorkspaceProjects(state: WorkspaceRootsState) {
  const paths = state.rootRealPaths ?? {}
  const roots = new Set(state.order)
  const remote = new Set(state.remoteProjects?.flatMap((project) => [project.id, project.remotePath]))
  const missing = state.order.filter((root) => paths[root] === null)
  const recoveredFrom = new Map<string, string>()
  const candidates = state.projectOrder.filter((root) => {
    if (roots.has(root) || !paths[root] || remote.has(root) || !isAbsoluteLikePath(root)) return false
    if (isProjectlessChatPath(root) || isWorktreePath(root)) return false
    if (state.active.includes(root) || state.labels[root]?.trim()) roots.add(root)
    return true
  })
  for (const oldRoot of missing) {
    const leaf = toProjectName(oldRoot)
    if (state.order.some((root) => root !== oldRoot && toProjectName(root) === leaf)) continue
    const matches = candidates.filter((root) => toProjectName(root) === leaf)
    const uniqueRoots = visibleProjectRoots(matches, paths)
    if (uniqueRoots.length !== 1) continue
    const [replacement] = uniqueRoots
    roots.add(replacement)
    recoveredFrom.set(replacement, oldRoot)
  }
  return { roots, recoveredFrom }
}

function getWorkspaceProjectOrderNames(rootsState: WorkspaceRootsState | null): string[] {
  const remoteProjectsById = getRemoteProjectById(rootsState)
  return getWorkspaceProjectOrderPaths(rootsState).map((rootPath) => {
    if (remoteProjectsById.has(rootPath)) return rootPath
    return toHistoryProjectName(rootPath)
  })
}

export function collectWorkspaceRootPathsForProjectRemoval(
  rootsState: WorkspaceRootsState,
  projectName: string,
): Set<string> {
  const { roots, recoveredFrom } = resolveWorkspaceProjects(rootsState)
  const paths = rootsState.rootRealPaths ?? {}
  const key = projectKey(projectName, paths)
  const removedRootPaths = new Set<string>()
  for (const root of [...roots, ...rootsState.projectOrder, ...rootsState.active, ...Object.keys(rootsState.labels)]) {
    if (root !== projectName && (!paths[root] || projectKey(root, paths) !== key)) continue
    removedRootPaths.add(root)
    const previous = recoveredFrom.get(root)
    if (previous) removedRootPaths.add(previous)
  }
  return removedRootPaths
}

export function buildWorkspaceRootsProjectOrderState(
  rootsState: WorkspaceRootsState,
  orderedProjectNames: string[],
  groups: UiProjectGroup[],
): Pick<WorkspaceRootsState, 'order' | 'active' | 'projectOrder'> {
  const originalItems = new Set(rootsState.projectOrder)
  const rootByProjectName = new Map<string, string>()
  for (const rootPath of rootsState.order) {
    rootByProjectName.set(rootPath, rootPath)
    const projectName = toProjectNameFromWorkspaceRoot(rootPath)
    if (!rootByProjectName.has(projectName)) {
      rootByProjectName.set(projectName, rootPath)
    }
  }
  for (const group of groups) {
    const cwd = group.threads[0]?.cwd?.trim() ?? ''
    if (!cwd || !rootsState.order.includes(cwd)) continue
    rootByProjectName.set(group.projectName, cwd)
  }

  const nextProjectOrder: string[] = []
  const pushProjectOrderItem = (item: string): void => {
    if (item && !nextProjectOrder.includes(item)) {
      nextProjectOrder.push(item)
    }
  }

  for (const projectName of orderedProjectNames) {
    if (originalItems.has(projectName)) {
      pushProjectOrderItem(projectName)
      continue
    }
    const rootPath = rootByProjectName.get(projectName)
    if (rootPath) {
      pushProjectOrderItem(rootPath)
    }
  }
  for (const item of getWorkspaceProjectOrderPaths(rootsState)) {
    pushProjectOrderItem(item)
  }

  const nextOrder = nextProjectOrder.filter((item) => rootsState.order.includes(item))
  for (const rootPath of rootsState.order) {
    if (!nextOrder.includes(rootPath)) {
      nextOrder.push(rootPath)
    }
  }

  return {
    order: nextOrder,
    active: [...rootsState.active],
    projectOrder: nextProjectOrder,
  }
}

function orderProjectGroups(groups: UiProjectGroup[], order: string[]): UiProjectGroup[] {
  if (order.length === 0) return groups
  const index = new Map(order.map((name, position) => [name, position]))
  const projects = groups.filter((group) => !isProjectlessGroup(group))
    .sort((first, second) => (index.get(first.projectName) ?? index.size) - (index.get(second.projectName) ?? index.size))
  let cursor = 0
  return groups.map((group) => isProjectlessGroup(group) ? group : projects[cursor++])
}

function disambiguateProjectGroupsByCwd(groups: UiProjectGroup[]): UiProjectGroup[] {
  const disambiguatedGroups: UiProjectGroup[] = []
  const groupsByProjectName = new Map<string, UiProjectGroup>()
  for (const group of groups) {
    for (const thread of group.threads) {
      // History keys are full paths, even when workspace leaf names coincide.
      const projectName = toHistoryProjectName(thread.cwd.trim() || group.projectName)
      const nextThread = thread.projectName === projectName ? thread : { ...thread, projectName }
      const existingGroup = groupsByProjectName.get(projectName)
      if (existingGroup) {
        existingGroup.threads.push(nextThread)
      } else {
        const nextGroup = { projectName, threads: [nextThread] }
        groupsByProjectName.set(projectName, nextGroup)
        disambiguatedGroups.push(nextGroup)
      }
    }
  }

  return disambiguatedGroups
}

function toOptimisticThreadTitle(message: string): string {
  const firstLine = message
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0)

  if (!firstLine) return 'Untitled thread'
  return firstLine.slice(0, 80)
}

function toForkedThreadTitle(title: string): string {
  const normalizedTitle = title.trim() || 'Untitled thread'
  return /^fork:\s+/iu.test(normalizedTitle) ? normalizedTitle : `Fork: ${normalizedTitle}`
}

function isProjectlessGroup(group: UiProjectGroup): boolean {
  return group.threads.some((thread) => thread.cwd.trim().length === 0 || isProjectlessChatPath(thread.cwd))
}

export function filterGroupsByWorkspaceRoots(
  groups: UiProjectGroup[],
  rootsState: WorkspaceRootsState | null,
): UiProjectGroup[] {
  const disambiguatedGroups = disambiguateProjectGroupsByCwd(groups)
  if (!rootsState || (rootsState.order.length === 0 && rootsState.projectOrder.length === 0)) return disambiguatedGroups
  return orderProjectGroups(disambiguatedGroups, getWorkspaceProjectOrderNames(rootsState))
}

export function useDesktopState(options: {
  onThreadsRemoved?: (ids: string[]) => void
  goalAutoRetryEnabled?: boolean
  goalAutoRetryMaxAttempts?: number
} = {}) {
  const { onThreadsRemoved } = options
  // Source and display rows share positions. Only publish immutable snapshots;
  // history may contain thousands of rows and doesn't need deep Vue proxies.
  const projectGroups = shallowRef<UiProjectGroup[]>([])
  const sourceGroups = shallowRef<UiProjectGroup[]>([])
  const threadPositions = new Map<string, { groupIndex: number; threadIndex: number }>()
  const selectedThreadId = ref(loadSelectedThreadId())
  // A subagent is a second, read-only view of a thread. Never replace the
  // primary selection (and its draft, writer, and run settings) to inspect it.
  const agentThreadId = ref('')
  const agentReadFailed = ref(false)
  const subagentProgress = ref(new Map<string, SubagentProgress>())
  const threadContextById = ref<Record<string, NonNullable<ResumedThread['context']>>>({})
  const optimisticUserMessagesByThreadId = ref<Record<string, UiMessage[]>>({})
  // Replace immutable message arrays by thread ID. A background reply or
  // command delta must not invalidate the selected conversation's transcript.
  const persistedMessagesByThreadId = shallowReactive(createStringKeyedRecord<UiMessage[]>())
  const livePlanMessagesByThreadId = shallowReactive(loadLivePlanMessagesMap())
  const liveAgentMessagesByThreadId = shallowReactive(createStringKeyedRecord<UiMessage[]>())
  const liveCommandsByThreadId = shallowReactive(createStringKeyedRecord<UiMessage[]>())
  const liveFileChangeMessagesByThreadId = shallowReactive(createStringKeyedRecord<UiMessage[]>())
  const liveTurnDiffByThreadId = shallowReactive(createStringKeyedRecord<UiMessage[]>())
  const liveMessageSources = [livePlanMessagesByThreadId, liveCommandsByThreadId, liveFileChangeMessagesByThreadId,
    liveTurnDiffByThreadId, liveAgentMessagesByThreadId]
  // Live notifications arrive through several independent protocol channels.
  // Keep their first-seen order so the conversation projection can put them
  // back into the order in which the app-server emitted them.
  const liveMessageOrderByThreadId = shallowReactive(createStringKeyedRecord<Record<string, number>>())
  const threadProjectionCache = createThreadProjectionCache()
  const threadProjectionRevisionById = shallowReactive(new Map<string, number>())
  const optimisticProjectionByThreadId = new Map<string, {
    source: UiMessage[]
    persisted: UiMessage[]
    order: Record<string, number>
    revision: number
    result: UiMessage[]
  }>()
  const goalRetryHistoryProjectionByThreadId = new Map<string, { visible: UiMessage[]; revision: number }>()
  let nextThreadProjectionRevision = 0
  let nextGoalRetryHistoryProjectionRevision = 0
  let nextLiveMessageOrder = 0
  const threadRuntimeById = ref<Record<string, UiThreadRuntimeStatus>>({})
  // A list failure can outlive its turn, including in paginated cache rows.
  // Keep its server version so a refresh can't reapply it after a retry.
  const listedFailures = new Map<string, { updatedAtIso: string; kind: 'systemError' | 'failed' | 'superseded' }>()
  // The start RPC acknowledges a request, not a completed compaction. A
  // manual request has no turn/item id until the corresponding SSE events.
  type Compaction = { turnId: string; itemId: string; manual: boolean; startedAtMs: number; acknowledged?: boolean }
  const compactions = ref<Record<string, Compaction>>({})
  const interruptedByRestartByThreadId = ref<Record<string, string>>({})
  const manualInterruptByThreadId = ref<Record<string, ManualStop>>({})
  const confirmedStops = readConfirmedStops()
  let supersededRestartByThreadId: Record<string, string> = {}
  const continuingThreads = ref(new Map<string, number>())
  const isContinuingInterruptedTurn = computed(() => continuingThreads.value.has(selectedThreadId.value))
  let continuationRevision = 0
  // Another client may own the thread even when it is between turns. An
  // unchanged idle snapshot is not evidence that ownership was released.
  type WriterLock = { reason: string; observedRunning: boolean; needsHistory: boolean; retry: 'idle' | 'checking' | 'failed' }
  const writerLocks = ref<Record<string, WriterLock>>({})
  const threadGoalById = ref<Record<string, ThreadGoal | null>>({})
  const threadGoalLoadingById = ref<Record<string, boolean>>({})
  const threadGoalErrorById = ref<Record<string, string>>({})
  const threadGoalRevisionById = new Map<string, number>()
  const threadGoalMutationRevisionById = new Map<string, number>()
  const threadGoalReadPromiseById = new Map<string, Promise<ThreadGoal | null | undefined>>()
  const threadGoalBindings = ref<Record<string, ThreadGoalBinding>>(loadThreadGoalBindings())
  const turnTimingByTurnIdByThreadId = ref<Record<string, Record<string, ThreadGoalTurnTiming>>>({})
  const goalContinuationResumeInFlight = new Set<string>()
  const goalResumeByThreadId = new Map<string, Promise<void>>()
  const goalAutoRetryByThreadId = shallowReactive(new Map<string, GoalAutoRetryState>())
  const goalRetryHistory = createGoalRetryHistory()
  const goalRetryActivity = createGoalRetryActivity()
  // A native Goal is eligible only after this tab explicitly activated it or
  // submitted its first Goal turn. Receiving an active Goal over SSE alone is
  // not ownership and must never start work in the background.
  const localGoalRuns = new Map<string, { goal: ThreadGoal; blockedTurnId?: string; handled?: boolean }>()
  const goalAutoRetryStartOutcomeByThreadId = new Map<string, GoalAutoRetryStartOutcome>()
  let nextThreadGoalRevision = 0
  type FileAttachment = { label: string; path: string; fsPath: string }
  type TurnRunConfig = {
    modelId: string
    reasoningEffort: ReasoningEffort | ''
    serviceTier?: ComposerServiceTier
    collaborationMode: CollaborationModeKind
    permissionOverrides?: ThreadPermissionOverrides
  }
  type KnownThreadRunSettings = {
    modelId: string
    reasoningEffort: ReasoningEffort | ''
    serviceTier?: ComposerServiceTier
    collaborationMode?: CollaborationModeKind
  }
  type SteerInput = Pick<QueuedMessage, 'text' | 'imageUrls' | 'skills' | 'fileAttachments'> & { imageFiles?: HistoryImageFile[] }
  type SteerOptions = Partial<TurnRunConfig> & { useCurrentTurnSettings?: boolean }
  type SendMessageToThreadOptions = SteerOptions & {
    mode?: 'steer' | 'queue'
    queueInsertIndex?: number
    imageFiles?: HistoryImageFile[]
  }
  type SendMessageToNewThreadOptions = Partial<TurnRunConfig> & {
    onThreadCreated?: (threadId: string) => void
    selectCreatedThread?: boolean
    awaitTurnStart?: boolean
    goalObjective?: string
  }
  type PendingTurnRequest = {
    requestId: string
    turnId?: string
    awaitingReceipt?: boolean
    earlyFailureTurnId?: string
    retryOfTurnId?: string
    modelId: string
    text: string
    imageUrls: string[]
    imageFiles?: HistoryImageFile[]
    skills: Array<{ name: string; path: string }>
    fileAttachments: FileAttachment[]
    effort: ReasoningEffort | ''
    serviceTier?: ComposerServiceTier
    collaborationMode: CollaborationModeKind
    permissionOverrides?: ThreadPermissionOverrides
    fallbackRetried: boolean
    continuation?: boolean
    goalRun?: boolean
  }
  type GoalAutoRetryState = {
    requestId: string
    failedTurnId: string
    pending?: PendingTurnRequest
    goal?: ThreadGoal
    failure: UiTurnError
    retryAtMs: number
    accepted: boolean
    awaitingNativeTurn?: boolean
    retries: number
    epoch: number
    timer: ReturnType<typeof setTimeout> | null
    startInFlight: boolean
    cancelAfterStart: boolean
  }
  const queuedMessagesByThreadId = ref<Record<string, QueuedMessage[]>>({})
  const queueErrors = ref(new Map<string, string>())
  const queueMutations = ref(new Set<string>())
  const pendingQueueAdds = new Map<string, { threadId: string; ownerTurnId: string }>()
  let pendingQueueReadChanges: Map<string, QueuedMessage[]> | null = null
  let pendingQueueRefresh = false
  let hasLoadedPersistedQueueState = false
  const eventUnreadByThreadId = ref<Record<string, boolean>>({})
  const receipts = createThreadReadState(refreshThreadFlags)
  let selectedTranscriptSeen = false
  const availableModelIds = ref<string[]>([])
  const availableCollaborationModes = ref<CollaborationModeOption[]>([
    { value: 'default', label: 'Default' },
    { value: 'plan', label: 'Plan' },
  ])
  const selectedCollaborationModeByContext = ref<Record<string, CollaborationModeKind>>(
    loadSelectedCollaborationModeMap(),
  )
  const selectedModelIdByContext = ref<Record<string, string>>(loadSelectedModelMap())
  const selectedReasoningEffortByContext = ref<Record<string, ReasoningEffort>>(
    loadSelectedReasoningEffortMap(),
  )
  const explicitEffortContexts = new Set(Object.keys(selectedReasoningEffortByContext.value))
  const codexDefaultModelId = ref('')
  const codexDefaultReasoningEffort = ref<ReasoningEffort | ''>('medium')
  const catalogDefaultModelId = ref('')
  const catalogDefaultReasoningEffort = ref<ReasoningEffort | ''>('')
  const catalogConfiguredModelIds = ref<string[]>([])
  const selectedCollaborationMode = ref<CollaborationModeKind>(
    readSelectedCollaborationMode(selectedCollaborationModeByContext.value, selectedThreadId.value),
  )
  const selectedModelId = computed(() => readModelIdForThread(selectedThreadId.value))
  const selectedReasoningEffort = computed(() => readReasoningEffortForThread(selectedThreadId.value))
  // The global default applies to new sessions only. Loaded sessions retain
  // their own tier until the user explicitly changes it in that composer.
  const defaultSpeedMode = ref<SpeedMode>('standard')
  const speedByContext = ref<Record<string, { observed?: SpeedMode; explicit?: SpeedMode }>>(createStringKeyedRecord())
  const selectedSpeedMode = computed(() => readSpeedModeForThread(selectedThreadId.value))
  const codexCliMissingError = ref('')
  const readStateByThreadId = shallowRef<Record<string, string>>(loadReadStateMap())
  const unreadCutoffIso = ref(loadUnreadCutoffIso())
  const projectOrder = ref<string[]>(loadProjectOrder())
  const localProjectRoots = ref<string[]>([])
  const projectRootRealPaths = ref<ProjectRootPaths>({})
  const configuredProjectRoots = computed(() => visibleProjectRoots(localProjectRoots.value, projectRootRealPaths.value))
  const threadSortMode = ref<ThreadSortMode>(typeof window !== 'undefined'
    && window.localStorage.getItem(THREAD_SORT_MODE_STORAGE_KEY) === 'created' ? 'created' : 'updated')
  let threadSortRevision = 0
  let projectOrderSave = Promise.resolve()
  const projectDisplayNameById = ref<Record<string, string>>(loadProjectDisplayNames())
  const loadedVersionByThreadId = ref<Record<string, string>>({})
  const loadedMessagesByThreadId = ref<Record<string, boolean>>({})
  const hasMoreOlderMessagesByThreadId = ref<Record<string, boolean>>({})
  const loadingOlderMessagesByThreadId = ref<Record<string, boolean>>({})
  const resumedThreadById = ref<Record<string, boolean>>({})
  // Thread snapshots and settings notifications are the local view of the
  // app-server's future-turn settings. Remember the last observed or applied
  // values so an action issued after a picker change updates them once and
  // later actions can reuse that acknowledgement.
  const knownThreadRunSettingsById = ref<Record<string, KnownThreadRunSettings>>({})
  const threadRunSettingsUpdateById = new Map<string, Promise<void>>()
  const knownTurnRunSettingsByThreadId = new Map<string, { turnId: string; settings: Omit<KnownThreadRunSettings, 'collaborationMode'> }>()
  const steerSelectionByThreadId = new Map<string, KnownThreadRunSettings & { pendingThreadSettings?: boolean }>()
  const steerConflict = ref<{
    target: { threadId: string; turnId: string; queueId?: string }
    input: SteerInput
    settings: TurnRunConfig
  } | null>(null)
  const steeringByThreadId = new Map<string, Promise<boolean>>()
  const turnIndexByTurnIdByThreadId = ref<Record<string, Record<string, number>>>(createStringKeyedRecord())
  const turnSummaryByThreadId = ref<Record<string, TurnSummariesByTurnIdState>>(createStringKeyedRecord())
  const turnActivityByThreadId = ref<Record<string, TurnActivityState>>(createStringKeyedRecord())
  const persistentSleepByThreadId = ref<Record<string, { itemId: string; turnId: string; startedAtMs: number; durationMs: number }>>({})
  // Public reasoning summaries arrive as arbitrary text fragments. Keep the
  // fragments keyed by the protocol identity so the live status line can show
  // the accumulated user-facing summary instead of whichever fragment arrived
  // last. Private item/reasoning/textDelta notifications never touch this map.
  const reasoningSummaryTextByKey = new Map<string, string>()
  const latestReasoningSummaryByTurn = new Map<string, string>()
  const latestReasoningSummaryIndexByTurn = new Map<string, number>()
  const latestReasoningSummaryItemByTurn = new Map<string, string>()
  const newThreadActivity = ref<TurnActivityState | null>(null)
  const turnErrorByThreadId = ref<Record<string, TurnErrorState>>(createStringKeyedRecord())
  // Keep a bounded identity tombstone after same-turn progress clears a
  // transient error. SSE replay may redeliver that exact attempt later; a
  // different error timestamp/diagnostic remains a genuinely new retry.
  const recoveredRetryAttemptKeys = new Map<string, string[]>()
  const activeTurnIdByThreadId = ref<Record<string, string>>(createStringKeyedRecord())
  const activeTurnReasoningEffortByThreadId = ref<Record<string, ReasoningEffort>>(createStringKeyedRecord())
  const activeTurnStartedAtMsByThreadId = ref<Record<string, number>>(createStringKeyedRecord())
  const snapshotReasoningSummaryByThreadId = ref<Record<string, { turnId: string; text: string }>>(createStringKeyedRecord())
  const interruptBlockedUntilPersistedByThreadId = ref<Record<string, boolean>>({})
  const threadListedByServerById = ref<Record<string, boolean>>({})
  const persistedUserMessageByThreadId = ref<Record<string, boolean>>({})
  const pendingServerRequestsByThreadId = ref<Record<string, UiServerRequest[]>>({})
  let pendingRequestsRevision = 0
  // Existing server requests are restored through one HTTP snapshot because
  // SSE only delivers changes. Keep request-id changes that arrive while that
  // snapshot is in flight and replay them over its response so a stale read
  // cannot hide a newly received request or resurrect one that was resolved.
  const pendingRequestSnapshotOverlay = new Map<string, UiServerRequest | null>()
  let pendingRequestSnapshotGeneration = 0
  let pendingRequestSnapshotInFlight = false
  const pendingTurnRequestByThreadId = ref<Record<string, PendingTurnRequest>>({})
  const codexRateLimit = ref<UiRateLimitSnapshot | null>(null)
  const threadTokenUsageByThreadId = ref<Record<string, UiThreadTokenUsage>>(loadThreadTokenUsageMap())
  const liveTokenUsageThreadIds = new Set<string>()

  const liveThreadTitles = new Map<string, string>()
  let titlesToReconcile = new Set<string>()
  let cachedThreadTitles: Record<string, string> = {}
  let threadTitleCacheLoaded = false
  let threadTitleCachePromise: Promise<void> | null = null

  const installedSkills = ref<SkillInfo[]>([])
  const accountRateLimitSnapshots = ref<UiRateLimitSnapshot[]>([])
  const availableModelOptions = ref<UiModelOption[]>([])
  const modelCatalogConfigText = ref('')
  const modelCatalogConfigPath = ref('')
  const modelCatalogConfigError = ref('')

  const isLoadingThreads = ref(false)
  const isLoadingMessages = ref(false)
  const isThreadListFullyLoaded = ref(false)
  const hasMoreThreadHistory = ref(false)
  const isLoadingMoreThreadHistory = ref(false)
  const isSendingMessage = ref(false)
  const isInterruptingTurn = ref(false)
  const isUpdatingSpeedMode = ref(false)
  const isModelCatalogSaving = ref(false)
  const isCodexCliRestartConfirming = ref(false)
  const isRestartingCodexCli = ref(false)
  const codexCliRestartMessage = ref('')
  const codexCliRestartError = ref('')
  const isRollingBack = ref(false)

  const error = ref('')
  const hasLoadedThreads = ref(false)

  let stopNotificationStream: (() => void) | null = null
  const realtimeBatch = createNotificationBatch(applyRealtimeUpdates)
  let runtimeStateEpoch = 0
  let nextThreadProgressRevision = 0
  const threadProgressRevisionById = new Map<string, number>()
  let eventSyncTimer: number | null = null
  let loadThreadsPromise: Promise<void> | null = null
  const pendingThreadReads = new Set<Set<string>>()
  const threadSummaryLoadById = new Map<string, Promise<boolean>>()
  const loadMessagePromiseByThreadId = new Map<string, Promise<void>>()
  const externalTurnDuringRead = new WeakMap<Promise<void>, string>()
  const externalTurns = new Map<string, ExternalTurn>()
  const earlyCommands = new Map<string, { order: number; output: string; outputDeferred: boolean; origin: NonNullable<UiMessage['outputPreviewOrigin']> }>()
  const pendingStreamDeltas = new WeakMap<Promise<void>, Set<string>>()
  type StreamSnapshot = { text: string; origin?: UiMessage['outputPreviewOrigin'] }
  const streamSnapshots = new WeakMap<UiMessage[], Map<string, StreamSnapshot>>()
  // null marks the first start. Only a second empty start for that same
  // unfinished reply can introduce a replay of the text already displayed.
  const replyReplayByTurn = new Map<string, Map<string, number | null>>()

  function rememberPendingStream(threadId: string, target: Pick<UiMessage, 'id' | 'turnId'>): void {
    const request = loadMessagePromiseByThreadId.get(threadId)
    if (!request) return
    const pending = pendingStreamDeltas.get(request) ?? new Set<string>()
    pending.add(transcriptItemKey(target))
    pendingStreamDeltas.set(request, pending)
  }

  function bufferEarlyCommand(threadId: string, target: Pick<UiMessage, 'id' | 'turnId'>, delta: string, deferred: boolean): void {
    const key = threadId + '\u0000' + transcriptItemKey(target)
    let entry = earlyCommands.get(key)
    if (!entry) {
      entry = { order: nextLiveMessageOrder++, output: '', outputDeferred: false, origin: 'prefix' }
      earlyCommands.set(key, entry)
      if (earlyCommands.size > EARLY_COMMAND_LIMIT) earlyCommands.delete(earlyCommands.keys().next().value!)
    }
    const output = entry.output + delta
    entry.origin = commandOutputOrigin(output, entry.origin)
    entry.output = output.slice(-LIVE_COMMAND_OUTPUT_LIMIT)
    entry.outputDeferred ||= deferred || output.length > LIVE_COMMAND_OUTPUT_LIMIT
  }

  function streamSnapshotEntry(threadId: string, message: UiMessage): StreamSnapshot | undefined {
    const persisted = persistedMessagesByThreadId[threadId]
    if (!persisted?.length) return
    let snapshots = streamSnapshots.get(persisted)
    if (!snapshots) {
      snapshots = new Map()
      for (const row of persisted) {
        if (row.messageType === 'agentMessage') snapshots.set(transcriptItemKey(row), { text: row.text })
        if (row.commandExecution?.status === 'inProgress') snapshots.set(transcriptItemKey(row), {
          text: row.commandExecution.aggregatedOutput, origin: row.outputPreviewOrigin,
        })
      }
      streamSnapshots.set(persisted, snapshots)
    }
    return snapshots.get(transcriptItemKey(message))
  }

  function streamSnapshot(threadId: string, message: UiMessage): string | undefined {
    return streamSnapshotEntry(threadId, message)?.text
  }
  let refreshSkillsPromise: Promise<void> | null = null
  let rateLimitRefreshPromise: Promise<void> | null = null
  let pendingThreadsRefresh = false
  const pendingThreadMessageRefresh = new Map<string, string>()
  const pendingIdleTurns = ref(new Map<string, { turnId: string; timer: number }>())
  const lastSettledTurnByThreadId = new Map<string, string>()
  const pendingThreadReplacementRefresh = new Set<string>()
  const lastMessageLoadAtByThreadId = new Map<string, number>()
  let threadListNextCursor: string | null = null
  let loadedThreadSortRevision = -1
  const loadedThreadListCursors = new Set<string>()
  let loadedThreadListGroups: UiProjectGroup[] = []
  let loadedThreadListRootsState: WorkspaceRootsState | null = null
  let hasHydratedWorkspaceRootsState = false
  let shouldAutoScrollOnNextAgentEvent = false
  const pendingTurnStartsById = new Map<string, TurnStartedInfo>()
  const completedItemIdsByTurn = new Map<string, Set<string>>()
  const unconfirmedImages = new Map<string, { turnId: string; ids: Set<string> }>()


  function getListedThread(threadId: string): UiThread | undefined {
    // Track the snapshot even when a linked conversation hasn't loaded yet.
    const groups = projectGroups.value
    const position = threadPositions.get(threadId)
    return position && groups[position.groupIndex].threads[position.threadIndex]
  }

  function bumpThreadProjectionRevision(threadId: string): void {
    if (!threadId) return
    threadProjectionRevisionById.set(threadId, ++nextThreadProjectionRevision)
  }

  function readThreadProjectionRevision(threadId: string): number {
    return threadProjectionRevisionById.get(threadId) ?? 0
  }

  function readOptimisticProjection(
    threadId: string,
    source: UiMessage[],
    persisted: UiMessage[],
    order: Record<string, number>,
  ): UiMessage[] {
    const revision = readThreadProjectionRevision(threadId)
    const previous = optimisticProjectionByThreadId.get(threadId)
    if (previous && previous.source === source && previous.persisted === persisted
      && previous.order === order && previous.revision === revision) return previous.result
    const result = removePersistedOptimisticUserMessages(source, persisted, order)
    optimisticProjectionByThreadId.set(threadId, { source, persisted, order, revision, result })
    return result
  }

  function readGoalRetryHistoryProjectionRevision(threadId: string, visible: UiMessage[]): number {
    const previous = goalRetryHistoryProjectionByThreadId.get(threadId)
    if (previous?.visible === visible) return previous.revision
    const revision = ++nextGoalRetryHistoryProjectionRevision
    goalRetryHistoryProjectionByThreadId.set(threadId, { visible, revision })
    return revision
  }

  function patchThreadRow(
    groups: UiProjectGroup[],
    original: UiProjectGroup[],
    position: { groupIndex: number; threadIndex: number },
    thread: UiThread,
  ): UiProjectGroup[] {
    const { groupIndex, threadIndex } = position
    if (groups === original) groups = original.slice()
    const group = groups[groupIndex]
    if (group === original[groupIndex]) groups[groupIndex] = { ...group, threads: group.threads.slice() }
    groups[groupIndex].threads[threadIndex] = thread
    return groups
  }

  // Backoff and a pending native wake-up are work in the sidebar, but do
  // not give the composer a running turn to steer or interrupt.
  const sidebarGroups = computed<UiProjectGroup[]>(() => {
    const original = projectGroups.value
    let groups = original
    for (const [id, retry] of goalAutoRetryByThreadId) {
      const position = threadPositions.get(id)
      if (!position || retry.cancelAfterStart) continue
      const thread = original[position.groupIndex].threads[position.threadIndex]
      if (thread.pendingRequestState || isThreadRunning(thread.runtimeStatus)) continue
      groups = patchThreadRow(groups, original, position, {
        ...thread, runtimeStatus: 'working', inProgress: true, systemError: undefined, unread: false,
      })
    }
    return groups
  })
  const selectedThread = computed(() => getListedThread(selectedThreadId.value) ?? null)
  const selectedThreadInProgress = computed(() => {
    const threadId = selectedThreadId.value
    return Boolean(threadId && (compactions.value[threadId] || isThreadRunning(threadRuntimeById.value[threadId])))
  })
  const selectedThreadCompactionPending = computed(() => {
    const threadId = selectedThreadId.value
    const turnId = activeTurnIdByThreadId.value[threadId]
    return Boolean(compactions.value[threadId] && (!turnId || turnId.endsWith(':unknown')))
  })
  const selectedWriterLock = computed(() => writerLocks.value[selectedThreadId.value])
  const selectedThreadWriterLocked = computed(() => Boolean(selectedWriterLock.value))
  const selectedThreadWriterLockReason = computed(() => selectedWriterLock.value?.reason ?? '')
  const selectedThreadGoal = computed<ThreadGoal | null>(() => {
    const threadId = selectedThreadId.value.trim()
    return threadId ? threadGoalById.value[threadId] ?? null : null
  })

  function setThreadGoalBinding(threadId: string, binding: ThreadGoalBinding | null): void {
    if (!binding && !threadGoalBindings.value[threadId]) return
    const next = { ...threadGoalBindings.value }
    if (binding) next[threadId] = binding
    else delete next[threadId]
    threadGoalBindings.value = next
    persistThreadGoalBindings(next)
  }

  function goalTurnForDisplay(threadId: string, goal: ThreadGoal, binding?: ThreadGoalBinding): string | null {
    const timings = turnTimingByTurnIdByThreadId.value[threadId] ?? {}
    const known = binding?.knownGoalTurnId
    if (known) return timings[known]?.status === 'completed' ? known : null
    // A completion can precede turn/completed. Pick the last eligible turn
    // first, then check its status so the badge never jumps to an older answer.
    const indices = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    let latest: string | null = null
    for (const [turnId, timing] of Object.entries(timings)) {
      if (timing.startedAt !== null && timing.startedAt > goal.updatedAt) continue
      if (timing.completedAt !== null && timing.completedAt < goal.createdAt) continue
      if (!latest || (indices[turnId] ?? -1) >= (indices[latest] ?? -1)) latest = turnId
    }
    return latest && timings[latest].status === 'completed' ? latest : null
  }

  const selectedThreadGoalDisplay = computed<ThreadGoalDisplay | null>(() => {
    const threadId = selectedThreadId.value.trim()
    const goal = threadId ? threadGoalById.value[threadId] : null
    if (!threadId || !goal) return null
    const saved = threadGoalBindings.value[threadId]
    const binding = saved?.goalCreatedAt === goal.createdAt && saved.objective === goal.objective ? saved : undefined
    if (!binding && goal.status !== 'complete') return null
    const transcript = messages.value
    const sourceUser = binding?.sourceTurnId
      ? transcript.find((message) => message.role === 'user'
        && message.turnId === binding.sourceTurnId && message.text === binding.objective)
      : undefined
    const answerTurnId = goal.status === 'complete' ? goalTurnForDisplay(threadId, goal, binding) : null
    const answerIndex = answerTurnId ? findFinalAnswerIndex(transcript, answerTurnId) : -1
    const anchorIndex = binding?.anchorMessageKey
      ? transcript.findIndex((message) => messageOrderKey(message) === binding.anchorMessageKey)
      : -1
    // A null anchor means an empty conversation at submission, not the end of
    // whichever page happens to be loaded after the first answer arrives.
    const synthetic = binding?.appendTranscriptItem && (anchorIndex >= 0 || !hasMoreOlderMessagesByThreadId.value[threadId])
      ? {
          message: {
            id: 'goal-user:' + threadId + ':' + goal.createdAt,
            role: 'user' as const,
            text: goal.objective,
            messageType: 'threadGoal.synthetic',
          },
          index: anchorIndex + 1,
        }
      : undefined
    return {
      userMessageKey: sourceUser ? transcriptItemKey(sourceUser) : null,
      answerMessageKey: answerIndex >= 0 ? transcriptItemKey(transcript[answerIndex]) : null,
      timeUsedSeconds: goal.timeUsedSeconds,
      ...(synthetic ? { synthetic } : {}),
    }
  })

  function createGoalBinding(threadId: string, objective: string, sourceTurnId: string | null, appendTranscriptItem: boolean): ThreadGoalBinding {
    const anchor = appendTranscriptItem ? messagesForThread(threadId).at(-1) : undefined
    return {
      objective,
      anchorMessageKey: anchor ? messageOrderKey(anchor) : null,
      sourceTurnId,
      knownGoalTurnId: null,
      appendTranscriptItem,
    }
  }
  const isSelectedThreadInterruptPending = computed(() => {
    const threadId = selectedThreadId.value
    if (!threadId) return false
    const interruption = manualInterruptByThreadId.value[threadId]
    return interruptBlockedUntilPersistedByThreadId.value[threadId] === true || !!interruption && !interruption.interrupted
  })
  const selectedThreadServerRequests = computed<UiServerRequest[]>(() => {
    const rows: UiServerRequest[] = []
    const selected = selectedThreadId.value
    if (selected && Array.isArray(pendingServerRequestsByThreadId.value[selected])) {
      rows.push(...pendingServerRequestsByThreadId.value[selected])
    }
    if (Array.isArray(pendingServerRequestsByThreadId.value[GLOBAL_SERVER_REQUEST_SCOPE])) {
      rows.push(...pendingServerRequestsByThreadId.value[GLOBAL_SERVER_REQUEST_SCOPE])
    }
    return rows.sort((first, second) => first.receivedAtIso.localeCompare(second.receivedAtIso))
  })
  const canContinueSelectedInterruption = computed(() => {
    const threadId = selectedThreadId.value
    return !!threadId && !selectedThreadInProgress.value && !activeTurnIdByThreadId.value[threadId]
      && !selectedThreadWriterLocked.value && threadGoalById.value[threadId] === null && !selectedThreadServerRequests.value.length
      && !selectedThread.value?.parentThreadId && !threadContextById.value[threadId]?.parentThreadId
  })
  const selectedInterruptedTurnId = computed(() => canContinueSelectedInterruption.value
    ? interruptedByRestartByThreadId.value[selectedThreadId.value] ?? '' : '')
  const selectedManualInterruptedTurnId = computed(() => {
    if (!canContinueSelectedInterruption.value || isInterruptingTurn.value) return ''
    const interruption = manualInterruptByThreadId.value[selectedThreadId.value]
    return interruption?.accepted && interruption.interrupted ? interruption.turnId : ''
  })
  function readLiveOverlay(threadId: string): UiLiveOverlay | null {
    if (!threadId) return null

    const isInProgress = isThreadRunning(threadRuntimeById.value[threadId])
    const compaction = compactions.value[threadId]
    const activity = compaction
      ? { label: 'Compacting context', details: [], startedAtMs: compaction.startedAtMs }
      : turnActivityByThreadId.value[threadId]
    const activeTurnId = activeTurnIdByThreadId.value[threadId] ?? ''
    const snapshotSummary = snapshotReasoningSummaryByThreadId.value[threadId]
    const publicSummary = snapshotSummary?.turnId === activeTurnId ? snapshotSummary.text : ''
    const currentErrorState = turnErrorByThreadId.value[threadId]
    const errorState = currentErrorState?.transient
      || (!currentErrorState?.turnId && !currentErrorState?.itemId)
      ? currentErrorState : undefined
    const errorText = (errorState?.message ?? '').trim()

    if (!isInProgress && !activity && !errorText) return null
    return {
      turnId: activeTurnIdByThreadId.value[threadId] || undefined,
      // Live notifications own the current state. A TUI-owned turn may have no
      // notification stream in this client, so recover only its public summary
      // from the selected turn snapshot as the fallback status line.
      activityLabel: publicSummary
        && (!activity || activity.label === 'Thinking' || activity.label === 'Working')
        ? publicSummary
        : activity?.label || 'Working',
      activityDetails: activity?.details ?? [],
      activityStartedAtMs: activity?.startedAtMs ?? null,
      errorText,
      ...(errorState ? {
        error: {
          message: errorState.message,
          ...(errorState.turnId ? { turnId: errorState.turnId } : {}),
          ...(errorState.itemId ? { itemId: errorState.itemId } : {}),
          willRetry: errorState.willRetry,
          ...(errorState.codexErrorInfo ? { codexErrorInfo: errorState.codexErrorInfo } : {}),
          ...(errorState.additionalDetails ? { additionalDetails: errorState.additionalDetails } : {}),
        },
      } : {}),
    }
  }
  const selectedLiveOverlay = computed(() => readLiveOverlay(selectedThreadId.value))
  const newThreadLiveOverlay = computed<UiLiveOverlay | null>(() => {
    const activity = newThreadActivity.value
    if (!activity) return null
    return {
      activityLabel: activity.label,
      activityDetails: activity.details,
      activityStartedAtMs: activity.startedAtMs ?? null,
      errorText: '',
    }
  })
  const selectedPersistentTurnStatus = computed<UiPersistentTurnStatus | null>(() => {
    const threadId = selectedThreadId.value
    if (!threadId || !isThreadRunning(threadRuntimeById.value[threadId])) return null
    // Composer selection configures the next turn. The running turn can have
    // been started by TUI (or the user may already have changed that selection),
    // so only its own resolved effort controls the Persist status.
    const effort = activeTurnReasoningEffortByThreadId.value[threadId] ?? ''
    if (effort.trim().toLowerCase() !== 'persistent') return null
    const turnId = activeTurnIdByThreadId.value[threadId] ?? ''
    const trackedSleep = persistentSleepByThreadId.value[threadId]
    const latestCurrentTurnMessage = [...messages.value].reverse().find((message) =>
      (!turnId || message.turnId === turnId) && message.messageType !== WORKED_MESSAGE_TYPE && message.messageType !== 'turnDiff',
    )
    if (trackedSleep && (!turnId || trackedSleep.turnId === turnId)
      && (!latestCurrentTurnMessage
        || (latestCurrentTurnMessage.id === trackedSleep.itemId && latestCurrentTurnMessage.toolCall?.status === 'inProgress'))) {
      return { isSleeping: true, startedAtMs: trackedSleep.startedAtMs, durationMs: trackedSleep.durationMs }
    }
    if (latestCurrentTurnMessage?.messageType === 'sleep' && latestCurrentTurnMessage.toolCall?.status === 'inProgress') {
      return {
        isSleeping: true,
        startedAtMs: latestCurrentTurnMessage.sleep?.startedAtMs ?? null,
        durationMs: latestCurrentTurnMessage.sleep?.durationMs ?? null,
      }
    }
    return {
      isSleeping: false,
      startedAtMs: activeTurnStartedAtMsByThreadId.value[threadId]
        ?? turnActivityByThreadId.value[threadId]?.startedAtMs
        ?? null,
      durationMs: null,
    }
  })
  const codexQuota = computed<UiRateLimitSnapshot | null>(() => codexRateLimit.value)
  const selectedThreadTokenUsage = computed<UiThreadTokenUsage | null>(() => {
    const threadId = selectedThreadId.value
    if (!threadId) return null
    return threadTokenUsageByThreadId.value[threadId] ?? null
  })

  function rememberLiveMessageOrder(threadId: string, key: string, localId?: string, reservedOrder?: number): void {
    if (!threadId || !key) return
    const earlyKey = threadId + '\u0000' + key
    const early = earlyCommands.get(earlyKey)
    if (early) earlyCommands.delete(earlyKey)
    const previous = liveMessageOrderByThreadId[threadId] ?? {}
    const submittedOrder = localId ? previous[localId] : undefined
    if (typeof previous[key] === 'number' && submittedOrder === undefined) return
    const next = { ...previous, [key]: submittedOrder ?? early?.order ?? reservedOrder ?? nextLiveMessageOrder++ }
    if (localId) delete next[localId]
    liveMessageOrderByThreadId[threadId] = next
    bumpThreadProjectionRevision(threadId)
  }

  function sortLiveMessagesByNotificationOrder(threadId: string, source: UiMessage[]): UiMessage[] {
    const order = liveMessageOrderByThreadId[threadId] ?? {}
    return source
      .map((message, index) => ({ message, index, order: order[messageOrderKey(message)] }))
      .sort((first, second) => {
        const firstOrder = first.order
        const secondOrder = second.order
        if (typeof firstOrder === 'number' && typeof secondOrder === 'number') {
          return firstOrder - secondOrder
        }
        if (typeof firstOrder === 'number') return -1
        if (typeof secondOrder === 'number') return 1
        return first.index - second.index
      })
      .map(({ message }) => message)
  }

  function liveMessagesForThread(threadId: string): UiMessage[] {
    return [
      ...(livePlanMessagesByThreadId[threadId] ?? []),
      ...(liveCommandsByThreadId[threadId] ?? []),
      ...(liveFileChangeMessagesByThreadId[threadId] ?? []),
      ...(liveTurnDiffByThreadId[threadId] ?? []),
      ...(liveAgentMessagesByThreadId[threadId] ?? []),
    ]
  }

  function pruneLiveMessageOrder(threadId: string): void {
    if (!liveMessageOrderByThreadId[threadId] || liveMessagesForThread(threadId).length
      || optimisticUserMessagesByThreadId.value[threadId]?.length) return
    delete liveMessageOrderByThreadId[threadId]
    bumpThreadProjectionRevision(threadId)
  }

  /** Match the live sequence to persisted neighbors without sorting history
   * by timestamp. Only an explicit final or Worked is a reliable boundary
   * while streaming: unphased replies may still be progress updates. */
  function mergeLiveMessagesIntoTranscript(
    threadId: string,
    persisted: UiMessage[],
    optimistic: UiMessage[],
    live: UiMessage[],
  ): UiMessage[] {
    const rows = [...persisted, ...optimistic]
    if (!live.length) return rows
    const order = liveMessageOrderByThreadId[threadId] ?? {}
    const liveIds = messageKeys(live)
    // Restoring missing user prompts from history needs the full sequence:
    // even an adjacent action in another turn can mark a prompt boundary.
    const liveTurns = live.some(item => item.role === 'user')
      ? null : new Set(live.map(item => item.turnId?.trim() || ''))
    const anchors: UiMessage[] = []
    const indexById = new Map<string, number>()
    const boundaryByTurn = new Map<string, number>()
    const boundaryBeforeUser = new Map<number, number>()
    const startByTurn = new Map<string, number>()
    const endByTurn = new Map<string, number>()
    rows.forEach((row, index) => {
      // Only an ordered user receipt can anchor work from a different turn.
      // Keep those anchors, but skip indexing the rest of the old history.
      const inLiveTurn = !liveTurns || liveTurns.has(row.turnId?.trim() || '')
      if (!inLiveTurn && row.role !== 'user') return
      const key = transcriptItemKey(row)
      const isAnchor = typeof order[messageOrderKey(row, key)] === 'number' && !liveIds.has(key)
      if (!inLiveTurn && !isAnchor) return
      indexById.set(key, index)
      if (row.messageType === 'plan' && row.turnId) indexById.set(transcriptItemKey({ turnId: row.turnId, id: row.turnId + ':plan' }), index)
      if (isAnchor) anchors.push(row)
      if (!row.turnId) return
      if (!startByTurn.has(row.turnId)) startByTurn.set(row.turnId, index)
      endByTurn.set(row.turnId, index + 1)
      const boundary = boundaryByTurn.get(row.turnId)
      const isTerminal = row.turnError?.willRetry === false || (row.phase === 'final_answer' && isFinalAnswer(row))
      if (row.role === 'user') {
        if (boundary !== undefined) boundaryBeforeUser.set(index, boundary)
        boundaryByTurn.delete(row.turnId)
      } else if (row.messageType === WORKED_MESSAGE_TYPE || (isTerminal
        && (boundary === undefined || rows[boundary].messageType !== WORKED_MESSAGE_TYPE))) {
        boundaryByTurn.set(row.turnId, index)
      }
    })

    const anchorByTurn = new Map<string, number>()
    let nextUser = rows.length
    const before = new Map<number, UiMessage[]>()
    const sequence = sortLiveMessagesByNotificationOrder(threadId, [...live, ...anchors])
    for (let index = sequence.length - 1; index >= 0; index -= 1) {
      const item = sequence[index]
      const turn = item.turnId ?? ''
      const anchor = indexById.get(transcriptItemKey(item))
      if (anchor !== undefined) {
        anchorByTurn.set(turn, anchor)
        if (item.role === 'user') {
          nextUser = anchor
          boundaryByTurn.set(turn, boundaryBeforeUser.get(anchor) ?? anchor)
        }
        const snapshot = rows[anchor]
        if (snapshot === item || (snapshot.messageType === 'plan' && item.messageType === 'plan.live')) continue
        // Feed a repeated collaboration event to the projection below. It
        // updates just that nested event without dropping sibling events.
        if (!snapshot.toolCall?.collabEvents || item.toolCall?.kind !== 'collab') {
          if (item.messageType === 'agentMessage.live' && snapshot.text.startsWith(item.text)) {
            rows[anchor] = { ...snapshot, phase: snapshot.phase ?? item.phase }
          } else if (snapshot.commandExecution && item.commandExecution?.status === 'inProgress'
            && snapshot.commandExecution.aggregatedOutput.startsWith(item.commandExecution.aggregatedOutput)) {
            rows[anchor] = preserveTerminalInteractions(item, snapshot)
          } else {
            rows[anchor] = preserveToolResult(snapshot, item)
          }
          continue
        }
      }
      const start = item.role === 'user' && sequence[index - 1]?.turnId !== turn ? startByTurn.get(turn) : undefined
      const nextAnchor = start !== undefined && rows[start].role !== 'user' ? start : (anchorByTurn.get(turn) ?? nextUser)
      const end = endByTurn.get(turn) ?? rows.length
      const boundary = item.role === 'user' || item.phase === 'final_answer' ? end : (boundaryByTurn.get(turn) ?? end)
      const destination = item.toolCall?.kind === 'collab' && anchor !== undefined
        ? anchor + 1 : Math.min(nextAnchor, boundary)
      const pending = before.get(destination) ?? []
      pending.push(item)
      before.set(destination, pending)
    }

    if (!before.size) return rows
    const tail = before.get(rows.length)
    if (before.size === 1 && tail) {
      rows.push(...tail.reverse())
      return rows
    }

    const merged: UiMessage[] = []
    for (let index = 0; index <= rows.length; index += 1) {
      const pending = before.get(index)
      if (pending) {
        pending.reverse()
        const closingTurn = rows[index - 1]?.turnId
        if (index < rows.length && closingTurn && endByTurn.get(closingTurn) === index) {
          const final = findFinalAnswerIndex(pending, closingTurn)
          if (final >= 0 && final < pending.length - 1 && pending[final].phase === 'final_answer') {
            pending.push(...pending.splice(final, 1))
          }
        }
        merged.push(...pending)
      }
      if (index < rows.length) merged.push(rows[index])
    }
    return merged
  }

  function messagesForThread(threadId: string, parentThreadId?: string | null): UiMessage[] {
    if (!threadId) return []

    const persisted = persistedMessagesByThreadId[threadId] ?? EMPTY_UI_MESSAGES
    const optimisticSource = optimisticUserMessagesByThreadId.value[threadId] ?? EMPTY_UI_MESSAGES
    const livePlanSource = livePlanMessagesByThreadId[threadId] ?? EMPTY_UI_MESSAGES
    const liveCommandsSource = liveCommandsByThreadId[threadId] ?? EMPTY_UI_MESSAGES
    const liveFileChangesSource = liveFileChangeMessagesByThreadId[threadId] ?? EMPTY_UI_MESSAGES
    const liveTurnDiffSource = liveTurnDiffByThreadId[threadId] ?? EMPTY_UI_MESSAGES
    const liveAgentSource = liveAgentMessagesByThreadId[threadId] ?? EMPTY_UI_MESSAGES
    const liveMessageOrder = liveMessageOrderByThreadId[threadId] ?? EMPTY_LIVE_MESSAGE_ORDER
    const optimisticUser = readOptimisticProjection(threadId, optimisticSource, persisted, liveMessageOrder)
    const turnIndices = turnIndexByTurnIdByThreadId.value[threadId]
    const goalRetryHistoryVisible = goalRetryHistory.messages(threadId, persisted, turnIndices)
    const goalRetryHistoryRevision = readGoalRetryHistoryProjectionRevision(threadId, goalRetryHistoryVisible)
    const goalRetryActivityVisible = goalRetryActivity.messages(threadId, goalRetryHistoryVisible, turnIndices,
      activeTurnIdByThreadId.value[threadId] ?? '')
    const goalRetryActivityRevision = goalRetryActivity.revision(threadId)
    const summaries = turnSummaryByThreadId.value[threadId] ?? EMPTY_TURN_SUMMARIES
    // Preserve the existing final-answer disclosure while waiting for its
    // duration. This marker is only for display, never committed to history.
    const closing = pendingIdleTurns.value.get(threadId)?.turnId
    const runtimeStatus = threadRuntimeById.value[threadId]
    const selectedOrInspected = threadId === selectedThreadId.value || threadId === agentThreadId.value
    const completedItems = closing ? completedItemIdsByTurn.get(turnStateKey(threadId, closing)) : undefined
    const key: ThreadProjectionCacheKey = {
      persisted,
      optimisticSource,
      optimisticFiltered: optimisticUser,
      livePlanSource,
      liveCommandsSource,
      liveFileChangesSource,
      liveTurnDiffSource,
      liveAgentSource,
      liveMessageOrder,
      goalRetryHistoryRevision,
      goalRetryHistoryVisible,
      goalRetryActivityRevision,
      goalRetryActivityVisible,
      turnIndices,
      parentThreadId,
      summaries,
      closingTurn: closing,
      runtimeStatus,
      selectedOrInspected,
      completedItems,
      projectionRevision: readThreadProjectionRevision(threadId),
    }
    const cached = threadProjectionCache.get(threadId, key)
    if (cached) return cached

    const liveMessages = [
      ...livePlanSource,
      ...liveCommandsSource,
      ...liveFileChangesSource,
      ...liveTurnDiffSource,
      ...liveAgentSource,
    ]
    const combined = mergeLiveMessagesIntoTranscript(
      threadId,
      goalRetryActivityVisible,
      optimisticUser.filter((message) => !message.clientId),
      liveMessages,
    )
    combined.push(...optimisticUser.filter((message) => message.clientId))
    const grouped = groupCollaborationMessages(combined, parentThreadId)

    const displaySummaries = Object.values(summaries)
    if (closing && runtimeStatus === 'ready'
      && liveMessages.some(item => item.turnId === closing && item.phase === 'final_answer' && isFinalAnswer(item))
      && canCommitCompletedTurnLocally(threadId, closing, false)) {
      displaySummaries.push({ turnId: closing, durationMs: null })
    }
    if (displaySummaries.length === 0) return threadProjectionCache.set(threadId, key, grouped)
    return threadProjectionCache.set(threadId, key, insertTurnSummaryMessages(grouped, displaySummaries))
  }

  function getThreadReply(threadId: string): string {
    return lastThreadReply(messagesForThread(threadId))
  }

  const parentMessages = computed(() => messagesForThread(selectedThreadId.value, selectedThread.value?.parentThreadId))
  const agentTargets = computed(() => subagentTargets(parentMessages.value, selectedThreadId.value))
  const messages = computed(() => projectSubagentProgress(parentMessages.value, selectedThreadId.value, agentTargets.value, subagentProgress.value))
  const agentTranscript = computed(() => {
    const id = agentThreadId.value
    const settings = threadContextById.value[id]
    const activeEffort = activeTurnReasoningEffortByThreadId.value[id]
    const context = settings && activeEffort ? { ...settings, effort: activeEffort } : settings
    const parentThreadId = context?.parentThreadId || selectedThreadId.value
    return {
      id, context, parentThreadId,
      messages: messagesForThread(id, parentThreadId),
      liveOverlay: readLiveOverlay(id),
      failed: agentReadFailed.value,
      loaded: loadedMessagesByThreadId.value[id] === true,
      hasMore: hasMoreOlderMessagesByThreadId.value[id] === true,
      loadingMore: loadingOlderMessagesByThreadId.value[id] === true,
    }
  })
  const hasMoreOlderMessages = computed(() => {
    const threadId = selectedThreadId.value
    return threadId ? hasMoreOlderMessagesByThreadId.value[threadId] === true : false
  })
  const isLoadingOlderMessages = computed(() => {
    const threadId = selectedThreadId.value
    return threadId ? loadingOlderMessagesByThreadId.value[threadId] === true : false
  })

  function getFirstPersistedTurnId(threadId: string): string {
    let firstId = ''
    let firstIndex = Infinity
    for (const [turnId, index] of Object.entries(turnIndexByTurnIdByThreadId.value[threadId] ?? {})) {
      if (index >= firstIndex) continue
      firstId = turnId
      firstIndex = index
    }
    if (firstId) return firstId
    const persisted = persistedMessagesByThreadId[threadId] ?? []
    for (const message of persisted) {
      const turnId = message.turnId?.trim() ?? ''
      if (turnId) return turnId
    }
    return ''
  }

  function latestTurnId(indices: Record<string, number>): string {
    return Object.keys(indices).reduce((latest, id) => !latest || indices[id] > indices[latest] ? id : latest, '')
  }

  function readModelIdForThread(threadId: string): string {
    const contextId = toThreadContextId(threadId)
    const fallbackModelId = isNewThreadContextId(contextId)
      ? catalogDefaultModelId.value || codexDefaultModelId.value
      : threadContextById.value[contextId]?.model || codexDefaultModelId.value
    return readSelectedModel(selectedModelIdByContext.value, threadId, fallbackModelId).trim()
  }

  function findModelOption(modelId: string): UiModelOption | null {
    const normalizedModelId = modelId.trim()
    if (!normalizedModelId) return null
    return availableModelOptions.value.find((option) => option.id === normalizedModelId) ?? null
  }

  function ensureAvailableModelOptions(...modelIds: string[]): void {
    const nextOptions = [...availableModelOptions.value]
    for (const modelId of modelIds) {
      const fallbackOption = createFallbackModelOption(modelId)
      if (fallbackOption && !nextOptions.some((option) => option.id === fallbackOption.id)) {
        nextOptions.push(fallbackOption)
      }
    }
    const dedupedOptions = dedupeModelOptions(nextOptions)
    const nextModelIds = selectableModelIds(dedupedOptions)
    if (!areStringArraysEqual(availableModelIds.value, nextModelIds)) {
      availableModelIds.value = nextModelIds
    }
    if (!areStringArraysEqual(availableModelOptions.value.map((option) => option.id), dedupedOptions.map((option) => option.id))) {
      availableModelOptions.value = dedupedOptions
    }
  }

  function readManualModelDefaultReasoningEffort(modelId: string): ReasoningEffort | '' {
    const option = findModelOption(modelId)
    const defaultEffort = codexDefaultReasoningEffort.value
    if (!option) return defaultEffort
    const isUnconfiguredCodexModel = option.source === 'codex'
      && !catalogConfiguredModelIds.value.includes(option.id)
    if (isUnconfiguredCodexModel && defaultEffort && option.reasoningEfforts.includes(defaultEffort)) {
      return defaultEffort
    }
    return resolveDefaultReasoningEffort(option.reasoningEfforts, option.defaultReasoningEffort)
  }

  function effortForModel(modelId: string, preferred: ReasoningEffort | ''): ReasoningEffort | '' {
    const option = findModelOption(modelId)
    if (preferred && (!option || option.reasoningEfforts.includes(preferred))) return preferred
    return readManualModelDefaultReasoningEffort(modelId)
  }

  function readNewThreadDefaultReasoningEffort(modelId: string): ReasoningEffort | '' {
    const option = findModelOption(modelId)
    const catalogEffort = catalogDefaultReasoningEffort.value
    if (catalogEffort && (!option || option.reasoningEfforts.includes(catalogEffort))) {
      return catalogEffort
    }
    return readManualModelDefaultReasoningEffort(modelId)
  }

  function readReasoningEffortForThread(threadId: string): ReasoningEffort | '' {
    const modelId = readModelIdForThread(threadId)
    const option = findModelOption(modelId)
    const localEffort = readSelectedReasoningEffort(selectedReasoningEffortByContext.value, threadId)
    if (localEffort && (!option || option.reasoningEfforts.includes(localEffort))) {
      return localEffort
    }
    const contextId = toThreadContextId(threadId)
    const settings = threadContextById.value[contextId]
    if (!(contextId in selectedReasoningEffortByContext.value) && settings?.effort && (!settings.model || settings.model === modelId)) {
      return effortForModel(modelId, settings.effort)
    }
    return isNewThreadContextId(contextId) && !selectedModelIdByContext.value[contextId]
      ? readNewThreadDefaultReasoningEffort(modelId)
      : readManualModelDefaultReasoningEffort(modelId)
  }

  function setThreadReasoningEffort(
    threadId: string,
    effort: ReasoningEffort | '',
    options: { preserveLocalSelection?: boolean } = {},
  ): void {
    const normalizedThreadId = toThreadContextId(threadId)
    const normalizedEffort = normalizeReasoningEffort(effort)
    if (!normalizedEffort) return

    const modelOption = findModelOption(readModelIdForThread(normalizedThreadId))
    if (modelOption && !modelOption.reasoningEfforts.includes(normalizedEffort)) return

    const existingEffort = readSelectedReasoningEffort(
      selectedReasoningEffortByContext.value,
      normalizedThreadId,
    )
    if (existingEffort === normalizedEffort || (options.preserveLocalSelection && normalizedThreadId in selectedReasoningEffortByContext.value)) return
    const nextEffortMap = cloneStringKeyedRecord(selectedReasoningEffortByContext.value)
    nextEffortMap[normalizedThreadId] = normalizedEffort
    selectedReasoningEffortByContext.value = nextEffortMap
    if (!isNewThreadContextId(normalizedThreadId)) saveSelectedReasoningEffortMap(nextEffortMap)
  }

  function resetNewThreadRunConfig(): void {
    explicitEffortContexts.delete(NEW_THREAD_COLLABORATION_MODE_CONTEXT)
    delete speedByContext.value[NEW_THREAD_COLLABORATION_MODE_CONTEXT]
    const nextModelMap = omitStringKeyedRecordKey(
      selectedModelIdByContext.value,
      NEW_THREAD_COLLABORATION_MODE_CONTEXT,
    )
    if (nextModelMap !== selectedModelIdByContext.value) {
      selectedModelIdByContext.value = nextModelMap
      saveSelectedModelMap(selectedModelIdByContext.value)
    }
    const nextEffortMap = omitStringKeyedRecordKey(
      selectedReasoningEffortByContext.value,
      NEW_THREAD_COLLABORATION_MODE_CONTEXT,
    )
    if (nextEffortMap !== selectedReasoningEffortByContext.value) {
      selectedReasoningEffortByContext.value = nextEffortMap
      saveSelectedReasoningEffortMap(nextEffortMap)
    }
  }

  function isModelSelectableForThread(threadId: string): boolean {
    const modelId = readModelIdForThread(threadId)
    if (!modelId) return true
    const option = findModelOption(modelId)
    return option?.isSelectable !== false
  }

  function readModelLabel(modelId: string): string {
    const normalizedModelId = modelId.trim()
    if (!normalizedModelId) return ''
    return findModelOption(normalizedModelId)?.label ?? normalizedModelId
  }

  function setAvailableModelOptions(options: UiModelOption[]): void {
    const nextOptions = dedupeModelOptions(options)
    const nextModelIds = selectableModelIds(nextOptions)
    availableModelOptions.value = nextOptions
    availableModelIds.value = nextModelIds
  }

  function setSelectedThreadId(nextThreadId: string): void {
    if (selectedThreadId.value === nextThreadId) return
    realtimeBatch.flush()
    dismissSteerConflict()
    continuationRevision += 1
    agentThreadId.value = ''
    const previousId = selectedThreadId.value
    selectedThreadId.value = nextThreadId
    selectedTranscriptSeen = false
    refreshThreadFlags(previousId, nextThreadId)
    saveSelectedThreadId(nextThreadId)
    ensureAvailableModelOptions(selectedModelId.value)
    selectedCollaborationMode.value = readSelectedCollaborationMode(
      selectedCollaborationModeByContext.value,
      nextThreadId,
    )
    shouldAutoScrollOnNextAgentEvent = false
  }

  function setSelectedModelIdForThread(threadId: string, modelId: string): void {
    const normalizedModelId = modelId.trim()
    const contextId = toThreadContextId(threadId)
    rememberSteerSelection(contextId)
    const previousEffort = readReasoningEffortForThread(contextId)
    const preserveEffort = explicitEffortContexts.has(contextId) || readModelIdForThread(contextId) === normalizedModelId
    setThreadModelId(contextId, normalizedModelId)
    const nextEffort = normalizedModelId ? effortForModel(normalizedModelId, preserveEffort ? previousEffort : '') : ''
    if (previousEffort !== nextEffort) explicitEffortContexts.delete(contextId)
    if (nextEffort) setThreadReasoningEffort(contextId, nextEffort)
    else setSelectedReasoningEffort('', contextId)
  }

  function setSelectedModelId(modelId: string): void {
    setSelectedModelIdForThread(selectedThreadId.value, modelId)
  }

  function setThreadModelId(
    threadId: string,
    modelId: string,
    options: { preserveLocalSelection?: boolean } = {},
  ): void {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return

    const contextId = toThreadContextId(normalizedThreadId)
    if (options.preserveLocalSelection && normalizeStoredModelId(selectedModelIdByContext.value[contextId])) {
      return
    }

    const normalizedModelId = modelId.trim()
    if (normalizedModelId) {
      const nextModelMap = cloneStringKeyedRecord(selectedModelIdByContext.value)
      nextModelMap[normalizedThreadId] = normalizedModelId
      selectedModelIdByContext.value = nextModelMap
    } else {
      selectedModelIdByContext.value = omitStringKeyedRecordKey(selectedModelIdByContext.value, normalizedThreadId)
    }
    ensureAvailableModelOptions(normalizedModelId)
    saveSelectedModelMap(selectedModelIdByContext.value)
  }

  function setThreadTokenUsage(threadId: string, usage: UiThreadTokenUsage | null): void {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return

    if (!usage) {
      liveTokenUsageThreadIds.delete(normalizedThreadId)
      if (!(normalizedThreadId in threadTokenUsageByThreadId.value)) return
      threadTokenUsageByThreadId.value = omitKey(threadTokenUsageByThreadId.value, normalizedThreadId)
      saveThreadTokenUsageMap(threadTokenUsageByThreadId.value)
      return
    }

    const current = threadTokenUsageByThreadId.value[normalizedThreadId]
    if (current && JSON.stringify(current) === JSON.stringify(usage)) return

    threadTokenUsageByThreadId.value = {
      ...threadTokenUsageByThreadId.value,
      [normalizedThreadId]: usage,
    }
    saveThreadTokenUsageMap(threadTokenUsageByThreadId.value)
  }

  function setSelectedCollaborationMode(mode: CollaborationModeKind): void {
    const nextMode: CollaborationModeKind = mode === 'plan' ? 'plan' : 'default'
    const contextId = toThreadContextId(selectedThreadId.value)
    const currentMode = readSelectedCollaborationMode(selectedCollaborationModeByContext.value, selectedThreadId.value)
    if (currentMode === nextMode && selectedCollaborationMode.value === nextMode) return
    selectedCollaborationMode.value = nextMode
    selectedCollaborationModeByContext.value = writeSelectedCollaborationModeForContext(
      selectedCollaborationModeByContext.value,
      contextId,
      nextMode,
    )
    saveSelectedCollaborationModeMap(selectedCollaborationModeByContext.value)
  }

  function setSelectedCollaborationModeForThread(threadId: string, mode: CollaborationModeKind): void {
    const nextMode = mode === 'plan' ? 'plan' : 'default'
    selectedCollaborationModeByContext.value = writeSelectedCollaborationModeForContext(
      selectedCollaborationModeByContext.value,
      threadId,
      nextMode,
    )
    if (threadId.trim() === selectedThreadId.value) {
      selectedCollaborationMode.value = nextMode
    }
    saveSelectedCollaborationModeMap(selectedCollaborationModeByContext.value)
  }

  function setCodexRateLimit(nextSnapshot: UiRateLimitSnapshot | null): void {
    codexRateLimit.value = nextSnapshot
    accountRateLimitSnapshots.value = nextSnapshot ? [nextSnapshot] : []
  }

  function applyFallbackModelSelection(threadId: string, modelId: string, effort: ReasoningEffort | ''): ReasoningEffort | '' {
    ensureAvailableModelOptions(MODEL_FALLBACK_ID)
    const fallbackEffort = effortForModel(MODEL_FALLBACK_ID, effort)
    if (readModelIdForThread(threadId) === modelId) {
      const previousEffort = readReasoningEffortForThread(threadId)
      setSelectedModelIdForThread(threadId, MODEL_FALLBACK_ID)
      if (previousEffort === effort && fallbackEffort) setThreadReasoningEffort(threadId, fallbackEffort)
    }
    return fallbackEffort
  }

  function setPendingTurnRequest(threadId: string, request: PendingTurnRequest): void {
    pendingTurnRequestByThreadId.value = {
      ...pendingTurnRequestByThreadId.value,
      [threadId]: request,
    }
  }

  function waitForGoalAutoRetryStart(threadId: string, requestId: string): Promise<boolean> {
    const existing = goalAutoRetryStartOutcomeByThreadId.get(threadId)
    if (existing?.requestId === requestId) return existing.promise
    let resolve!: (started: boolean) => void
    let reject!: (cause: unknown) => void
    const promise = new Promise<boolean>((resolvePromise, rejectPromise) => {
      resolve = resolvePromise
      reject = rejectPromise
    })
    goalAutoRetryStartOutcomeByThreadId.set(threadId, { requestId, promise, resolve, reject })
    return promise
  }

  function settleGoalAutoRetryStart(threadId: string, requestId: string, started: boolean): void {
    const outcome = goalAutoRetryStartOutcomeByThreadId.get(threadId)
    if (outcome?.requestId !== requestId) return
    goalAutoRetryStartOutcomeByThreadId.delete(threadId)
    outcome.resolve(started)
  }

  function failGoalAutoRetryStart(threadId: string, requestId: string, cause: unknown): void {
    const outcome = goalAutoRetryStartOutcomeByThreadId.get(threadId)
    if (outcome?.requestId !== requestId) return
    goalAutoRetryStartOutcomeByThreadId.delete(threadId)
    outcome.reject(cause)
  }

  function readGoalAutoRetryConfig(): { enabled: boolean; maxAttempts: number } {
    return {
      enabled: options.goalAutoRetryEnabled ?? loadGoalAutoRetryEnabledPref(),
      maxAttempts: options.goalAutoRetryMaxAttempts === undefined
        ? loadGoalAutoRetryMaxAttemptsPref() : normalizeGoalAutoRetryMaxAttempts(options.goalAutoRetryMaxAttempts),
    }
  }

  function reconcileGoalAutoRetrySettings(): void {
    const config = readGoalAutoRetryConfig()
    for (const [threadId, state] of goalAutoRetryByThreadId) {
      if (!config.enabled || state.retries > config.maxAttempts) cancelGoalAutoRetry(threadId)
    }
  }

  function hasGoalAutoRetryFinalAnswer(threadId: string, turnId: string): boolean {
    if (!turnId) return false
    const final = (message: UiMessage) => message.turnId === turnId && isFinalAnswer(message)
    return !!liveAgentMessagesByThreadId[threadId]?.some(final)
      || !!persistedMessagesByThreadId[threadId]?.some(final)
  }

  function invalidateGoalRetryActivity(threadId: string, ownerTurnId?: string): void {
    if (ownerTurnId !== undefined) goalRetryActivity.invalidateOwner(threadId, ownerTurnId.trim())
    else goalRetryActivity.invalidate(threadId, [activeTurnIdByThreadId.value[threadId] ?? ''])
  }

  function cancelGoalAutoRetry(
    threadId: string,
    clearPending = true,
    preserveAcceptedPrompt = false,
    acceptedTurnId = '',
  ): void {
    if (!preserveAcceptedPrompt) invalidateGoalRetryActivity(threadId)
    const state = goalAutoRetryByThreadId.get(threadId)
    if (state?.timer !== null && state?.timer !== undefined) clearTimeout(state.timer)
    const pending = state ? pendingTurnRequestByThreadId.value[threadId] : undefined
    const accepted = !!acceptedTurnId && (pending?.turnId === acceptedTurnId
      || activeTurnIdByThreadId.value[threadId] === acceptedTurnId)
    if (state?.startInFlight && !accepted) {
      state.cancelAfterStart = true
      return
    }
    goalAutoRetryByThreadId.delete(threadId)
    if (state) settleGoalAutoRetryStart(threadId, state.requestId, accepted)
    if (clearPending && state) {
      if (pending?.requestId === state.requestId
        && (state.failedTurnId ? pending.retryOfTurnId === state.failedTurnId : true)) {
        clearPendingTurnRequest(threadId, state.requestId)
      }
      const acceptedTurnId = pending?.turnId || activeTurnIdByThreadId.value[threadId]
      if (!state.failedTurnId && !preserveAcceptedPrompt && !acceptedTurnId) {
        removeOptimisticUserMessage(threadId, state.requestId)
      }
    }
  }

  function canRetryGoal(threadId: string, turnId: string): boolean {
    return !writerLocks.value[threadId] && !pendingServerRequestsByThreadId.value[threadId]?.length
      && !compactions.value[threadId] && !manualInterruptByThreadId.value[threadId]?.accepted
      && !turnId.endsWith(':unknown') && !hasGoalAutoRetryFinalAnswer(threadId, turnId)
  }

  function observeNativeGoalTurnProgress(
    threadId: string,
    turnId: string,
    goal = threadGoalById.value[threadId],
  ): boolean {
    const retry = goalAutoRetryByThreadId.get(threadId)
    if (!retry?.awaitingNativeTurn || !goal || !turnId || turnId.endsWith(':unknown')
      || turnId === retry.failedTurnId || isSupersededOutcome(threadId, turnId)) return false
    if (!retry.goal || retry.goal.threadId !== goal.threadId || retry.goal.createdAt !== goal.createdAt
      || retry.goal.objective !== goal.objective || retry.goal.tokenBudget !== goal.tokenBudget) return false
    const indices = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    const failedIndex = indices[retry.failedTurnId]
    const turnIndex = indices[turnId]
    if (failedIndex !== undefined && turnIndex !== undefined && turnIndex <= failedIndex) return false
    // Public output can end the activation wait if turn/started was missed.
    // It does not prove that this turn retries the failed one: only verified
    // bridge metadata may suppress a terminal diagnostic.
    if (turnIndex === undefined) setTurnIndexForThread(threadId, turnId, inferNextTurnIndex(threadId))
    retry.awaitingNativeTurn = false
    return true
  }

  function hasSubstantiveGoalRetryOutput(notification: RpcNotification): boolean {
    const params = asRecord(notification.params)
    if (!params) return false
    if (notification.method === 'item/agentMessage/delta') return readString(params.delta).length > 0
    if (notification.method === 'item/plan/delta') return readString(params.delta).trim().length > 0
    if (notification.method === 'item/started' || notification.method === 'item/completed') {
      const item = asRecord(params.item)
      return !!readString(item?.id) && !['reasoning', 'userMessage'].includes(readString(item?.type))
    }
    if (notification.method === 'item/fileChange/patchUpdated' || notification.method === 'item/fileChange/outputDelta'
      || notification.method === 'item/commandExecution/outputDelta' || notification.method === 'item/mcpToolCall/progress') {
      return !!readString(params.itemId) && !!readString(params.delta ?? params.message)
    }
    return false
  }

  function observeGoalRun(threadId: string, goal: ThreadGoal | null, turnId: string | null): void {
    const run = localGoalRuns.get(threadId)
    const retry = goalAutoRetryByThreadId.get(threadId)
    const previous = threadGoalById.value[threadId]
    const pending = pendingTurnRequestByThreadId.value[threadId]
    if (goal?.status === 'active') {
      if (run && sameGoal({ ...run.goal, status: 'active' }, goal)) {
        if (run.blockedTurnId) {
          if (retry && !retry.pending && retry.timer === null) retry.accepted = true
          else cancelGoalAutoRetry(threadId, true, true)
          localGoalRuns.set(threadId, { goal })
        }
      } else if (previous && !sameGoal(previous, goal)) {
        localGoalRuns.delete(threadId)
        cancelGoalAutoRetry(threadId, true, sameGoal({ ...previous, status: goal.status }, goal))
      }
      if (threadGoalMutationRevisionById.has(threadId)) localGoalRuns.set(threadId, { goal })
      return
    }
    if (goal?.status === 'blocked' && turnId && run?.blockedTurnId === turnId && sameGoal(run.goal, goal)) return
    const matchingRequest = pending && !pending.continuation && (pending.turnId === turnId
      || (pending.awaitingReceipt && activeTurnIdByThreadId.value[threadId] === turnId))
    if (goal?.status === 'blocked' && turnId && previous?.status === 'active'
      && sameGoal(previous, { ...goal, status: 'active' }) && localGoalStatus(previous) !== 'stopped'
      && (threadGoalMutationRevisionById.has(threadId) || (matchingRequest && pending.goalRun) || sameGoal(run?.goal, previous))) {
      localGoalRuns.set(threadId, { goal, blockedTurnId: turnId })
      return
    }
    localGoalRuns.delete(threadId)
    const naturalSettlement = !!goal && !!previous && sameGoal({ ...previous, status: goal.status }, goal)
      && (goal.status === 'complete' || goal.status === 'blocked')
    cancelGoalAutoRetry(threadId, true, naturalSettlement)
  }

  function scheduleGoalAutoRetry(
    threadId: string,
    turnId: string,
    failure: UiTurnError | null,
    startFailure = false,
  ): boolean {
    const goal = threadGoalById.value[threadId]
    const pending = pendingTurnRequestByThreadId.value[threadId]
    const current = goalAutoRetryByThreadId.get(threadId)
    const run = localGoalRuns.get(threadId)
    const native = !!turnId && goal?.status === 'blocked' && run?.blockedTurnId === turnId && sameGoal(run.goal, goal)
    if (native && run.handled && !startFailure) return current?.failedTurnId === turnId
    if (native) run.handled = true
    if (!native && (!pending || pending.continuation || (!turnId && !startFailure)
      || (pending.turnId && pending.turnId !== turnId && !pending.awaitingReceipt)
      || (goal ? goal.status !== 'active' : !pending.goalRun))) return false
    if (current?.cancelAfterStart || (goal && localGoalStatus(goal) === 'stopped')) return false
    const config = readGoalAutoRetryConfig()
    const retries = current?.retries ?? 0
    if (turnId && current?.failedTurnId === turnId && !startFailure) {
      // The first /goal turn can fail before its blocked update arrives. Keep
      // the existing delay and attempt, but let Codex resume it without revert.
      if (native && current.pending && current.timer !== null) {
        current.pending = undefined
        current.goal = goal
      }
      return true
    }
    if (!config.enabled || !failure || !isGoalAutoRetryableError(failure) || !canRetryGoal(threadId, turnId)
      || retries >= config.maxAttempts) {
      if (!turnId && current && failure) failGoalAutoRetryStart(threadId, current.requestId, new Error(failure.message))
      cancelGoalAutoRetry(threadId, true, !!turnId, turnId)
      return false
    }
    const requestId = current?.requestId || pending?.requestId || turnId
    // A failed turn is still an accepted prompt. SSE can settle that start
    // before its original RPC returns, including the very first home /goal.
    if (turnId) settleGoalAutoRetryStart(threadId, requestId, true)
    const retryAtMs = Date.now() + goalAutoRetryDelayMs(failure, retries)
    if (current?.timer != null) clearTimeout(current.timer)
    const state = shallowReactive<GoalAutoRetryState>({
      requestId, failedTurnId: turnId, retries: retries + 1, epoch: runtimeStateEpoch,
      goal: goal ?? undefined, failure, accepted: false,
      pending: native || !pending ? undefined : { ...pending, awaitingReceipt: false, retryOfTurnId: turnId || undefined },
      retryAtMs, timer: null,
      startInFlight: false, cancelAfterStart: false,
    })
    if (state.pending) setPendingTurnRequest(threadId, state.pending)
    if (!turnId && !activeTurnIdByThreadId.value[threadId]) {
      setThreadInProgress(threadId, false, { preserveLive: true })
      setTurnActivityForThread(threadId, null)
    }
    // A Retry-After delay can exceed the largest browser timer interval.
    function waitForRetry(): void {
      const remaining = state.retryAtMs - Date.now()
      if (remaining > 0) {
        state.timer = setTimeout(waitForRetry, Math.min(remaining, 2_147_483_647))
        return
      }
      state.timer = null
      void runGoalAutoRetry(threadId, state)
    }
    goalAutoRetryByThreadId.set(threadId, state)
    waitForRetry()
    return true
  }

  function scheduleGoalAutoRetryAfterStartFailure(threadId: string, cause: unknown): boolean {
    const failure = startFailureForGoalAutoRetry(cause)
    if (!failure) {
      const state = goalAutoRetryByThreadId.get(threadId)
      if (state) failGoalAutoRetryStart(threadId, state.requestId, cause)
      cancelGoalAutoRetry(threadId)
      return false
    }
    return scheduleGoalAutoRetry(threadId, '', failure, true)
  }

  async function runGoalAutoRetry(threadId: string, state: GoalAutoRetryState): Promise<void> {
    if (goalAutoRetryByThreadId.get(threadId) !== state) return
    const goal = threadGoalById.value[threadId]
    const ownsRetry = () => goalAutoRetryByThreadId.get(threadId) === state && runtimeStateEpoch === state.epoch
      && (pendingTurnRequestByThreadId.value[threadId]?.requestId ?? state.requestId) === state.requestId
    const canStart = () => {
      const config = readGoalAutoRetryConfig()
      return config.enabled && state.retries <= config.maxAttempts && canRetryGoal(threadId, state.failedTurnId)
        && !activeTurnIdByThreadId.value[threadId] && (!goal || localGoalStatus(goal) !== 'stopped')
    }
    if (!ownsRetry() || !canStart() || (goal ? !sameGoal(goal, state.goal) : !state.pending?.goalRun)) {
      cancelGoalAutoRetry(threadId)
      return
    }
    if (!state.pending) {
      if (goal?.status !== 'blocked') {
        cancelGoalAutoRetry(threadId)
        return
      }
      try {
        const latest = await getThreadGoal(threadId)
        if (!ownsRetry()) return
        if (!canStart() || !sameGoal(latest, goal)
          || !sameGoal(threadGoalById.value[threadId], goal)
          || localGoalRuns.get(threadId)?.blockedTurnId !== state.failedTurnId) {
          cancelGoalAutoRetry(threadId)
          return
        }
        state.awaitingNativeTurn = true
        const resumed = await setThreadGoal(threadId, { status: 'active' }, 'automatic')
        // SSE can already have started, even failed, the next attempt. Its
        // timer belongs to that turn and must survive an earlier RPC receipt.
        if (!ownsRetry()) return
        if (!sameGoal(resumed, { ...goal, status: 'active' })) {
          cancelGoalAutoRetry(threadId)
          return
        }
        state.accepted = true
        localGoalRuns.set(threadId, { goal: resumed })
        threadGoalById.value = { ...threadGoalById.value, [threadId]: resumed }
        rememberLocalGoal(threadId, resumed)
        return
      } catch (cause) {
        if (!ownsRetry() || state.accepted) return
        const failure = startFailureForGoalAutoRetry(cause)
        if (failure && canStart() && sameGoal(threadGoalById.value[threadId], goal)
          && localGoalRuns.get(threadId)?.blockedTurnId === state.failedTurnId
          && scheduleGoalAutoRetry(threadId, state.failedTurnId, failure, true)) return
        cancelGoalAutoRetry(threadId)
        handleTurnStartFailure(threadId, cause, 'error')
        return
      }
    }
    try {
      if (!pendingTurnRequestByThreadId.value[threadId]) setPendingTurnRequest(threadId, state.pending)
      if (state.failedTurnId) {
        try {
          await revertThread(threadId, state.failedTurnId)
        } catch (cause) {
          // A failed revert leaves the original turn in history. Do not
          // truncate it locally or send a duplicate prompt on top of it.
          if (ownsRetry()) {
            cancelGoalAutoRetry(threadId, true, true)
            handleTurnStartFailure(threadId, cause, 'error')
          }
          return
        }
        if (!ownsRetry()) return
        truncateThreadHistory(threadId, state.failedTurnId)
        markThreadNeedsResume(threadId)
      }
      setTurnErrorForThread(threadId, null)
      error.value = ''
      if (state.failedTurnId || resumedThreadById.value[threadId] !== true) {
        await ensureThreadResumedForHistoryMutation(threadId, state.requestId)
      }
      if (!ownsRetry()) return
      if (activeTurnIdByThreadId.value[threadId] || !canRetryGoal(threadId, state.failedTurnId)) {
        cancelGoalAutoRetry(threadId)
        return
      }
      const retryPending = pendingTurnRequestByThreadId.value[threadId] ?? state.pending
      if (retryPending.requestId !== state.requestId) return
      const retryRequest = { ...retryPending, turnId: undefined, awaitingReceipt: false, earlyFailureTurnId: undefined, retryOfTurnId: state.failedTurnId }
      setPendingTurnRequest(threadId, retryRequest)
      setTurnActivityForThread(threadId, { label: 'Thinking', details: [], replaceDetails: true })
      setThreadInProgress(threadId, true, { optimistic: true })
      const optimistic = optimisticUserMessagesByThreadId.value[threadId]?.find((message) => message.id === state.requestId) ?? null
      state.startInFlight = true
      const startedTurnId = await startPendingTurn(threadId, retryRequest)
      const ownsReceipt = ownsRetry()
      state.startInFlight = false
      if (!ownsReceipt) {
        if (goalAutoRetryByThreadId.get(threadId) === state) cancelGoalAutoRetry(threadId)
        else settleGoalAutoRetryStart(threadId, state.requestId, false)
        return
      }
      recordSubmittedTurn(threadId, startedTurnId, retryRequest, optimistic)
      state.accepted = true
      resumedThreadById.value = { ...resumedThreadById.value, [threadId]: true }
      if (state.cancelAfterStart) cancelGoalAutoRetry(threadId, true, true, startedTurnId)
      else settleGoalAutoRetryStart(threadId, state.requestId, true)
    } catch (cause) {
      const ownsFailure = ownsRetry()
      state.startInFlight = false
      if (!ownsFailure) {
        if (goalAutoRetryByThreadId.get(threadId) === state) cancelGoalAutoRetry(threadId)
        else settleGoalAutoRetryStart(threadId, state.requestId, false)
        return
      }
      const observedTurnId = activeTurnIdByThreadId.value[threadId]
      const observedPending = pendingTurnRequestByThreadId.value[threadId]
      if (observedPending?.requestId === state.requestId && observedTurnId
        && !observedTurnId.endsWith(':unknown') && isThreadRunning(threadRuntimeById.value[threadId])) {
        const optimistic = optimisticUserMessagesByThreadId.value[threadId]
          ?.find((message) => message.id === state.requestId) ?? null
        // SSE may confirm a started turn before the corresponding RPC rejects.
        // Treat that as an accepted attempt so a late 429/503 cannot duplicate it.
        recordSubmittedTurn(threadId, observedTurnId, observedPending, optimistic)
        state.accepted = true
        if (state.cancelAfterStart) cancelGoalAutoRetry(threadId, true, true, observedTurnId)
        else settleGoalAutoRetryStart(threadId, state.requestId, true)
        return
      }
      if (state.cancelAfterStart) {
        cancelGoalAutoRetry(threadId)
        return
      }
      if (scheduleGoalAutoRetryAfterStartFailure(threadId, cause)) return
      failGoalAutoRetryStart(threadId, state.requestId, cause)
      cancelGoalAutoRetry(threadId)
      clearPendingTurnRequest(threadId, state.requestId)
      removeOptimisticUserMessage(threadId, state.requestId)
      handleTurnStartFailure(threadId, cause, 'error')
    }
  }

  function clearPendingTurnRequest(threadId: string, requestId?: string): void {
    const pending = pendingTurnRequestByThreadId.value[threadId]
    if (!pending || (requestId && pending.requestId !== requestId)) return
    pendingTurnRequestByThreadId.value = omitKey(pendingTurnRequestByThreadId.value, threadId)
  }

  function markThreadNeedsResume(threadId: string): void {
    if (!threadId || resumedThreadById.value[threadId] !== true) return
    resumedThreadById.value = omitKey(resumedThreadById.value, threadId)
  }

  function setManualStop(threadId: string, stop?: ManualStop): void {
    if (stop) manualInterruptByThreadId.value[threadId] = stop
    else delete manualInterruptByThreadId.value[threadId]
    // Remember only the IDs after both the RPC and the terminal event. A
    // history row alone cannot distinguish our click from another writer's.
    const turnId = stop?.accepted && stop.interrupted ? stop.turnId : undefined
    if (confirmedStops.get(threadId) === turnId) return
    confirmedStops.delete(threadId)
    if (turnId) {
      confirmedStops.set(threadId, turnId)
      if (confirmedStops.size > MANUAL_STOPS_LIMIT) confirmedStops.delete(confirmedStops.keys().next().value!)
    }
    try {
      if (confirmedStops.size) window.sessionStorage.setItem(MANUAL_STOPS_STORAGE_KEY, JSON.stringify([...confirmedStops]))
      else window.sessionStorage.removeItem(MANUAL_STOPS_STORAGE_KEY)
    } catch { /* Private browsing may disable storage. The live stop still works. */ }
  }

  function updateActiveTurnMetadata(
    threadId: string,
    turnId: string,
    effort: ReasoningEffort | '',
    startedAtMs: number | null,
  ): void {
    const previousTurnId = activeTurnIdByThreadId.value[threadId] ?? ''
    const reconnectError = turnErrorByThreadId.value[threadId]
    if (isRetryingTurnError(reconnectError) && reconnectError?.turnId
      && previousTurnId === reconnectError.turnId
      && (!turnId || turnId !== reconnectError.turnId && !turnId.endsWith(':unknown'))) {
      clearTransientTurnErrorForThread(threadId, true)
    }
    const external = externalTurns.get(threadId)
    if (external && turnId && external.turnId !== turnId) externalTurns.delete(threadId)
    if (turnId) supersedeInterruptedTurn(threadId)
    const interruption = manualInterruptByThreadId.value[threadId]
    if (turnId && (turnId !== interruption?.turnId || interruption.interrupted)) {
      setManualStop(threadId)
    }
    // Sparse snapshots must not erase metadata reported for this same turn.
    // A new turn never inherits its predecessor's effort or timestamp.
    const sameTurn = !!turnId && turnId === activeTurnIdByThreadId.value[threadId]
    if (!sameTurn) {
      if (previousTurnId && !previousTurnId.endsWith(':unknown')) finishSteerTurn(threadId)
      if (steerConflict.value?.target.threadId === threadId) dismissSteerConflict()
      if (turnId) activeTurnIdByThreadId.value[threadId] = turnId
      else delete activeTurnIdByThreadId.value[threadId]
    }
    if (turnId && effort) {
      activeTurnReasoningEffortByThreadId.value[threadId] = effort
    } else if (!sameTurn) {
      delete activeTurnReasoningEffortByThreadId.value[threadId]
    }
    if (turnId && typeof startedAtMs === 'number' && Number.isFinite(startedAtMs)) {
      activeTurnStartedAtMsByThreadId.value[threadId] = startedAtMs
    } else if (!sameTurn) {
      delete activeTurnStartedAtMsByThreadId.value[threadId]
    }
  }

  function recordSubmittedTurn(
    threadId: string,
    turnId: string,
    request: PendingTurnRequest,
    optimistic: UiMessage | null,
  ): void {
    const pending = pendingTurnRequestByThreadId.value[threadId]
    if (!pending || pending.requestId !== request.requestId) return
    // SSE may have already closed this turn and scheduled its replacement.
    if (turnId && goalAutoRetryByThreadId.get(threadId)?.failedTurnId === turnId) return
    const activeTurnId = activeTurnIdByThreadId.value[threadId]
    if (!turnId || turnId.endsWith(':unknown') || (activeTurnId && activeTurnId !== turnId && !activeTurnId.endsWith(':unknown'))) {
      clearPendingTurnRequest(threadId, request.requestId)
      return
    }
    pending.turnId = turnId
    pending.awaitingReceipt = false
    recordKnownTurnRunSettings(threadId, turnId, {
      modelId: pending.modelId,
      reasoningEffort: pending.effort,
      serviceTier: pending.serviceTier,
      collaborationMode: pending.collaborationMode,
    })
    const interruption = manualInterruptByThreadId.value[threadId]
    if (interruption?.interrupted) setManualStop(threadId)
    if (optimistic) {
      const message = optimisticUserMessagesByThreadId.value[threadId]?.find((entry) => entry.id === optimistic.id)
      if (message) {
        message.turnId = turnId
        bumpThreadProjectionRevision(threadId)
      }
    }
    if (pending.earlyFailureTurnId === turnId) {
      void retryPendingTurnWithFallback(threadId, turnId)
      return
    }
    // turn/started may have beaten the RPC response with the resolved settings.
    if (turnId !== activeTurnId) updateActiveTurnMetadata(threadId, turnId, request.effort, Date.now())
    // The RPC can also be the first confirmation of an optimistic start.
    const status = threadRuntimeById.value[threadId]
    if (status && isThreadRunning(status)) setThreadRuntimeStatus(threadId, status)
    maybeUnblockInterruptForActiveTurn(threadId, turnId)
  }

  function allowsModelFallback(failure: UiTurnError | null): boolean {
    return !!failure && !failure.willRetry && !isCapacityTurnError(failure) && failure.codexErrorInfo !== 'modelNotFound'
      && isUnsupportedChatGptModelError(new Error(failure.message))
  }

  function canRetryPendingTurn(threadId: string, turnId: string, failure: UiTurnError | null): boolean {
    if (!turnId || turnId.endsWith(':unknown') || !allowsModelFallback(failure)) return false
    const pending = pendingTurnRequestByThreadId.value[threadId]
    return !!pending && !pending.continuation && !pending.fallbackRetried && pending.modelId !== MODEL_FALLBACK_ID
      && (pending.turnId === turnId || pending.awaitingReceipt === true)
  }

  function applyResumedThreadSnapshot(threadId: string, resumedThread: ResumedThread, submitted?: TurnRunConfig): void {
    if (resumedThread.speedMode) observeThreadSpeed(threadId, resumedThread.speedMode)
    setThreadModelId(threadId, submitted?.modelId || resumedThread.model, { preserveLocalSelection: true })
    setThreadReasoningEffort(threadId, submitted?.reasoningEffort ?? resumedThread.reasoningEffort, { preserveLocalSelection: true })
    if (typeof resumedThread.model === 'string' && resumedThread.model.trim()) {
      recordKnownThreadRunSettings(threadId, {
        modelId: resumedThread.model,
        reasoningEffort: resumedThread.reasoningEffort,
        ...(resumedThread.speedMode ? { serviceTier: resumedThread.speedMode === 'fast' ? 'fast' : null } : {}),
      })
      if (resumedThread.activeTurnId && resumedThread.inProgress) {
        recordKnownTurnRunSettings(threadId, resumedThread.activeTurnId, {
          modelId: resumedThread.model,
          reasoningEffort: resumedThread.activeTurnReasoningEffort || resumedThread.reasoningEffort,
          ...(resumedThread.speedMode ? { serviceTier: resumedThread.speedMode === 'fast' ? 'fast' : null } : {}),
          collaborationMode: readSelectedCollaborationMode(selectedCollaborationModeByContext.value, threadId),
        })
      }
    }
    if (resumedThread.historyExcluded || (!resumedThread.messages?.length && !Object.keys(resumedThread.turnIndexByTurnId ?? {}).length)) {
      // Goal wake can report activity on thread/resume before any SSE event.
      // An empty history must not replace the transcript or an existing turn.
      if (!resumedThread.inProgress || isThreadRunning(threadRuntimeById.value[threadId])
        || isSettledTurn(threadId, resumedThread.activeTurnId, true)) return
    } else {
      applyLatestThreadPage(threadId, resumedThread)
    }
    setThreadRuntimeStatus(threadId, resumedThread.runtimeStatus ?? (resumedThread.inProgress ? 'working' : 'idle'))
    setSnapshotReasoningSummary(threadId, resumedThread.activeTurnId, resumedThread.activeTurnReasoningSummary)
    updateActiveTurnMetadata(
      threadId, resumedThread.activeTurnId, resumedThread.activeTurnReasoningEffort, resumedThread.activeTurnStartedAtMs,
    )
  }

  async function ensureThreadResumedForHistoryMutation(threadId: string, requestId?: string): Promise<void> {
    if (!threadId || resumedThreadById.value[threadId] === true) return
    const resumedThread = await resumeThread(threadId)
    if (requestId && pendingTurnRequestByThreadId.value[threadId]?.requestId !== requestId) return
    assertThreadWritable(threadId)
    applyResumedThreadSnapshot(threadId, resumedThread)
    resumedThreadById.value = {
      ...resumedThreadById.value,
      [threadId]: true,
    }
  }

  function assertThreadWritable(threadId: string): void {
    const lock = writerLocks.value[threadId]
    if (lock) throw new Error(lock.reason)
  }

  function startPendingTurn(threadId: string, pending: PendingTurnRequest): Promise<string> {
    assertThreadWritable(threadId)
    pending.awaitingReceipt = true
    const args: Parameters<typeof startThreadTurn> = [
      threadId,
      pending.text,
      pending.imageUrls,
      pending.modelId || undefined,
      pending.effort || undefined,
      pending.skills.length > 0 ? pending.skills : undefined,
      pending.fileAttachments,
      pending.collaborationMode,
    ]
    const serviceTier = serviceTierForModel(pending.modelId, pending.serviceTier)
    if (serviceTier !== undefined || pending.permissionOverrides || pending.imageFiles) {
      args.push({
        ...pending.permissionOverrides,
        ...(serviceTier !== undefined ? { serviceTier } : {}),
        ...(pending.imageFiles ? { imageFiles: pending.imageFiles } : {}),
      })
    }
    return startThreadTurn(...args)
  }

  async function retryPendingTurnWithFallback(threadId: string, failedTurnId: string): Promise<void> {
    if (writerLocks.value[threadId]) return
    const pending = pendingTurnRequestByThreadId.value[threadId]
    if (!pending || pending.continuation || pending.fallbackRetried || !failedTurnId || failedTurnId.endsWith(':unknown')) return
    if (pending.awaitingReceipt) {
      pending.earlyFailureTurnId = failedTurnId
      return
    }
    if (pending.turnId !== failedTurnId) return

    const effort = applyFallbackModelSelection(threadId, pending.modelId, pending.effort)
    const retryRequest = {
      ...pending, turnId: undefined, earlyFailureTurnId: undefined, retryOfTurnId: failedTurnId,
      modelId: MODEL_FALLBACK_ID, effort, fallbackRetried: true,
    }
    setPendingTurnRequest(threadId, retryRequest)
    const ownsRetry = () => pendingTurnRequestByThreadId.value[threadId]?.requestId === retryRequest.requestId

    let retryOptimisticUserMessage: UiMessage | null = null

    try {
      // 回放到兜底模型前先移除失败用户轮次，避免真实消息重复。
      let removedFailedUserTurn = false
      try {
        await revertThread(threadId, failedTurnId)
        if (!ownsRetry()) return
        // A model rejection can arrive before the saved user item. Its
        // optimistic row belongs to the reverted turn, not the next attempt.
        removeOptimisticUserMessage(threadId, pending.requestId)
        truncateThreadHistory(threadId, failedTurnId)
        markThreadNeedsResume(threadId)
        removedFailedUserTurn = true
        clearLivePlansForThread(threadId)
        setLiveAgentMessagesForThread(threadId, [])
        if (liveCommandsByThreadId[threadId]) {
          delete liveCommandsByThreadId[threadId]
        }
      } catch (cause) {
        if (isActiveWriterError(cause)) throw cause
        // 回滚失败时保留原用户消息，继续尝试兜底重放。
      }
      if (!ownsRetry()) return
      setTurnErrorForThread(threadId, null)
      error.value = ''
      setTurnSummaryForThread(threadId, null)
      await ensureThreadResumedForHistoryMutation(threadId, retryRequest.requestId)

      if (!ownsRetry()) return
      if (activeTurnIdByThreadId.value[threadId]) {
        clearPendingTurnRequest(threadId, retryRequest.requestId)
        return
      }
      setTurnActivityForThread(threadId, { label: 'Thinking', details: [], replaceDetails: true })
      setThreadInProgress(threadId, true, { optimistic: true })
      if (removedFailedUserTurn) {
        retryOptimisticUserMessage = appendOptimisticUserMessage(
          threadId,
          pending.text,
          pending.imageUrls,
          pending.skills,
          pending.fileAttachments,
          pending.imageFiles,
        )
      }

      const startedTurnId = await startPendingTurn(threadId, retryRequest)
      if (!ownsRetry()) return
      recordSubmittedTurn(threadId, startedTurnId, retryRequest, retryOptimisticUserMessage)

      resumedThreadById.value = {
        ...resumedThreadById.value,
        [threadId]: true,
      }
    } catch (unknownError) {
      if (retryOptimisticUserMessage) {
        removeOptimisticUserMessage(threadId, retryOptimisticUserMessage.id)
      }
      if (!ownsRetry()) return
      clearPendingTurnRequest(threadId, retryRequest.requestId)
      handleTurnStartFailure(threadId, unknownError, 'error')
    }
  }

  function setSelectedReasoningEffort(effort: ReasoningEffort | '', threadId = selectedThreadId.value): void {
    const contextId = toThreadContextId(threadId)
    const option = findModelOption(readModelIdForThread(contextId))
    if (effort && option && !option.reasoningEfforts.includes(effort)) return
    rememberSteerSelection(contextId)
    if (effort) {
      explicitEffortContexts.add(contextId)
      setThreadReasoningEffort(contextId, effort)
    } else {
      explicitEffortContexts.delete(contextId)
      selectedReasoningEffortByContext.value[contextId] = ''
      saveSelectedReasoningEffortMap(selectedReasoningEffortByContext.value)
    }
  }

  function observeThreadSpeed(threadId: string, mode: SpeedMode): void {
    speedByContext.value[threadId] = { ...speedByContext.value[threadId], observed: mode }
  }

  function readSpeedModeForThread(threadId: string): SpeedMode {
    if (!findModelOption(readModelIdForThread(threadId))?.supportsFastMode) return 'standard'
    const contextId = toThreadContextId(threadId)
    const speed = speedByContext.value[contextId]
    return speed?.explicit ?? speed?.observed ?? (isNewThreadContextId(contextId) ? defaultSpeedMode.value : 'standard')
  }

  function readServiceTierForThread(threadId: string): ComposerServiceTier | undefined {
    const explicit = speedByContext.value[toThreadContextId(threadId)]?.explicit
    return explicit === 'standard' ? null : explicit
  }

  function serviceTierForModel(modelId: string, tier: ComposerServiceTier | undefined) {
    return tier === 'fast' && !findModelOption(modelId)?.supportsFastMode ? null : tier
  }

  function restoreQueuedServiceTier(threadId: string, tier: ComposerServiceTier | undefined): void {
    const contextId = toThreadContextId(threadId)
    rememberSteerSelection(contextId)
    speedByContext.value[contextId] = {
      observed: speedByContext.value[contextId]?.observed,
      explicit: tier === null ? 'standard' : tier,
    }
  }

  async function updateSelectedSpeedMode(mode: SpeedMode, threadId = selectedThreadId.value): Promise<void> {
    const contextId = toThreadContextId(threadId)
    if (isUpdatingSpeedMode.value || (mode === 'fast' && !findModelOption(readModelIdForThread(contextId))?.supportsFastMode)) return
    if (speedByContext.value[contextId]?.explicit === mode) return

    isUpdatingSpeedMode.value = true
    error.value = ''

    try {
      await setCodexSpeedMode(mode)
      rememberSteerSelection(contextId)
      defaultSpeedMode.value = mode
      speedByContext.value[contextId] = { ...speedByContext.value[contextId], explicit: mode }
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Failed to update Fast mode'
    } finally {
      isUpdatingSpeedMode.value = false
    }
  }

  async function refreshCollaborationModes(): Promise<void> {
    try {
      const modes = await getAvailableCollaborationModes()
      availableCollaborationModes.value = modes
      if (!modes.some((mode) => mode.value === selectedCollaborationMode.value)) {
        setSelectedCollaborationMode('default')
      }
    } catch {
      // Keep the last known collaboration mode choices on transient failures.
    }
  }

  function applyModelCatalogResult(result: ModelCatalogResult): void {
    modelCatalogConfigText.value = result.configText
    modelCatalogConfigPath.value = result.configPath
    modelCatalogConfigError.value = result.configError
    catalogDefaultModelId.value = result.defaultModel?.trim() ?? ''
    catalogDefaultReasoningEffort.value = normalizeReasoningEffort(result.defaultReasoningEffort)
    catalogConfiguredModelIds.value = [...(result.configuredModelIds ?? [])]
    setAvailableModelOptions(result.options)
  }

  async function readModelOptionsWithFallback(): Promise<UiModelOption[]> {
    try {
      const catalog = await getEffectiveModelCatalog()
      applyModelCatalogResult(catalog)
      return catalog.options
    } catch (unknownError) {
      const ids = await getAvailableModelIds({ includeProviderModels: true })
      return ids
        .map((id) => createFallbackModelOption(id))
        .filter((option): option is UiModelOption => option !== null)
    }
  }

  function chooseFallbackModelId(preferredModelIds: string[], selectableIds: string[]): string {
    for (const modelId of preferredModelIds) {
      if (modelId && selectableIds.includes(modelId)) return modelId
    }
    return selectableIds[0] ?? ''
  }

  async function refreshModelPreferences(): Promise<void> {
    codexCliMissingError.value = ''
    try {
      const currentConfig = await getCurrentModelConfig()
      const normalizedConfiguredModelId = currentConfig.model.trim()
      const configuredReasoningEffort = currentConfig.reasoningEffort || 'medium'
      codexDefaultModelId.value = normalizedConfiguredModelId
      codexDefaultReasoningEffort.value = configuredReasoningEffort
      const discoveredOptions = await readModelOptionsWithFallback()
      const nextModelOptions = [...discoveredOptions]
      if (normalizedConfiguredModelId && !nextModelOptions.some((option) => option.id === normalizedConfiguredModelId)) {
        const fallbackOption = createFallbackModelOption(normalizedConfiguredModelId)
        if (fallbackOption) nextModelOptions.push(fallbackOption)
      }
      setAvailableModelOptions(nextModelOptions)
      catalogDefaultModelId.value = chooseFallbackModelId(
        [catalogDefaultModelId.value, normalizedConfiguredModelId],
        availableModelIds.value,
      )

      const effectiveSelectedModelId = readModelIdForThread(selectedThreadId.value)
      const selectedOption = findModelOption(effectiveSelectedModelId)
      const selectedModelStillKnown = effectiveSelectedModelId && selectedOption !== null
      if (!effectiveSelectedModelId || !selectedModelStillKnown) {
        const fallbackModelId = chooseFallbackModelId(
          [catalogDefaultModelId.value, normalizedConfiguredModelId],
          availableModelIds.value,
        )
        setSelectedModelId(fallbackModelId)
      }
      defaultSpeedMode.value = currentConfig.speedMode
    } catch (unknownError) {
      if (isCodexCliMissingError(unknownError)) {
        codexCliMissingError.value = CODEX_CLI_MISSING_MESSAGE
      } else {
        codexCliMissingError.value = ''
      }
      // Keep chat UI usable even if model metadata is temporarily unavailable.
    }
  }

  function setModelCatalogConfigText(nextText: string): void {
    modelCatalogConfigText.value = nextText
  }

  async function saveModelCatalogConfigText(): Promise<void> {
    if (isModelCatalogSaving.value) return
    isModelCatalogSaving.value = true
    modelCatalogConfigError.value = ''
    try {
      const result = await saveModelCatalogConfig(modelCatalogConfigText.value)
      applyModelCatalogResult(result)
      await refreshModelPreferences()
    } catch (unknownError) {
      modelCatalogConfigError.value = unknownError instanceof Error ? unknownError.message : 'Failed to save model catalog config'
    } finally {
      isModelCatalogSaving.value = false
    }
  }

  async function restartCodexCliFromSettings(): Promise<void> {
    if (isRestartingCodexCli.value) return
    codexCliRestartMessage.value = ''
    codexCliRestartError.value = ''

    if (!isCodexCliRestartConfirming.value) {
      isCodexCliRestartConfirming.value = true
      codexCliRestartMessage.value = 'Click again to restart Codex CLI. Finish all running turns and pending requests first.'
      return
    }

    isCodexCliRestartConfirming.value = false
    isRestartingCodexCli.value = true

    try {
      await restartCodexCli()
      clearBridgeRuntimeState({ preserveWriterLocks: true })
      await refreshAll({
        includeSelectedThreadMessages: true,
        awaitAncillaryRefreshes: true,
      })
      if (error.value) {
        codexCliRestartError.value = error.value
      } else {
        await loadPendingServerRequestsFromBridge()
        if (selectedThreadId.value) await continueActiveGoalOnOpen(selectedThreadId.value)
        codexCliRestartMessage.value = 'Codex CLI restarted.'
      }
    } catch (unknownError) {
      codexCliRestartError.value = unknownError instanceof Error ? unknownError.message : 'Failed to restart Codex CLI'
    } finally {
      isRestartingCodexCli.value = false
    }
  }

  function refreshRateLimits(): Promise<void> {
    if (rateLimitRefreshPromise) return rateLimitRefreshPromise
    const request = getAccountRateLimits().then((snapshot) => {
      if (rateLimitRefreshPromise === request) setCodexRateLimit(snapshot)
    }).catch(() => {}).finally(() => {
      if (rateLimitRefreshPromise === request) rateLimitRefreshPromise = null
    })
    rateLimitRefreshPromise = request
    return request
  }

  function applyLiveThreadTitle(threadId: string, title: string): void {
    titlesToReconcile.delete(threadId)
    if (liveThreadTitles.get(threadId) === title) return
    liveThreadTitles.set(threadId, title)
    refreshThreadFlags(threadId)
    void persistThreadTitle(threadId, title)
  }

  function getThreadPendingRequests(threadId: string): UiServerRequest[] {
    if (!threadId) return []
    return Array.isArray(pendingServerRequestsByThreadId.value[threadId])
      ? pendingServerRequestsByThreadId.value[threadId]
      : []
  }

  function isApprovalRequestMethod(method: string): boolean {
    return (
      method === 'item/commandExecution/requestApproval' ||
      method === 'item/fileChange/requestApproval' ||
      method === 'item/permissions/requestApproval' ||
      method === 'execCommandApproval' ||
      method === 'applyPatchApproval'
    )
  }

  function readPendingRequestState(requests: UiServerRequest[]): UiPendingRequestState | null {
    if (requests.some((request) => isApprovalRequestMethod(request.method))) {
      return 'approval'
    }
    return requests.length > 0 ? 'response' : null
  }

  function threadWithFlags(thread: UiThread): UiThread {
    const runtimeStatus = threadRuntimeById.value[thread.id] ?? thread.runtimeStatus ?? (thread.inProgress ? 'working' : 'idle')
    const inProgress = isThreadRunning(runtimeStatus)
    const pendingRequestState = readPendingRequestState(getThreadPendingRequests(thread.id))
    const isSelected = selectedThreadId.value === thread.id
    const receipt = receipts.get(thread.id)
    const unread = !isSelected && !inProgress && (receipt?.state
      ? receipt.state.firstUnread !== null
      : eventUnreadByThreadId.value[thread.id] === true || isThreadUnreadByLastRead(
        thread.updatedAtIso, readStateByThreadId.value[thread.id], unreadCutoffIso.value,
      ))
    // Live renames can race a list response. The disk cache, however,
    // is only a fallback for threads without a name in Codex.
    const title = liveThreadTitles.get(thread.id)
      ?? (thread.hasExplicitTitle ? thread.title : cachedThreadTitles[thread.id] || thread.title)

    return {
      ...thread,
      title,
      runtimeStatus,
      systemError: listedFailures.get(thread.id)?.kind === 'systemError' || undefined,
      inProgress,
      unread,
      readState: receipt?.state,
      readStatePending: receipt?.pending,
      pendingRequestState,
    }
  }

  // Only a structural change (history pages, inserts, removals or reordering)
  // needs to rebuild positions. SSE flags keep all other groups and rows intact.
  function publishThreadGroups(): void {
    threadPositions.clear()
    const flaggedGroups = sourceGroups.value.map((group, groupIndex) => ({
      projectName: group.projectName,
      threads: group.threads.map((thread, threadIndex) => {
        threadPositions.set(thread.id, { groupIndex, threadIndex })
        return threadWithFlags(thread)
      }),
    }))
    projectGroups.value = mergeThreadGroups(projectGroups.value, flaggedGroups)
  }

  function refreshThreadFlags(...ids: string[]): void {
    const original = projectGroups.value
    let groups = original
    for (const id of ids) {
      const position = threadPositions.get(id)
      if (!position) continue
      const { groupIndex, threadIndex } = position
      const next = threadWithFlags(sourceGroups.value[groupIndex].threads[threadIndex])
      if (areThreadFieldsEqual(groups[groupIndex].threads[threadIndex], next)) continue
      groups = patchThreadRow(groups, original, position, next)
    }
    projectGroups.value = groups
  }

  function insertOptimisticThread(threadId: string, cwd: string, firstMessageText: string, confirmedFork = false): void {
    const nowIso = new Date().toISOString()
    const normalizedCwd = normalizePathForUi(cwd)
    const projectName = toHistoryProjectName(normalizedCwd)
    const nextThread: UiThread = {
      id: threadId,
      title: toOptimisticThreadTitle(firstMessageText),
      projectName,
      path: '',
      cwd: normalizedCwd,
      hasWorktree: normalizedCwd.includes('/.codex/worktrees/') || normalizedCwd.includes('/.git/worktrees/'),
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
      preview: firstMessageText,
      unread: false,
      inProgress: false,
    }
    // Forks are persisted by the RPC, but a list request may still predate it.
    if (confirmedFork) {
      loadedThreadListGroups = mergeThreadGroupPages(loadedThreadListGroups, [{ projectName, threads: [nextThread] }])
    }

    const existingGroupIndex = sourceGroups.value.findIndex((group) => group.projectName === projectName)
    if (existingGroupIndex >= 0) {
      const existingGroup = sourceGroups.value[existingGroupIndex]
      const remainingThreads = existingGroup.threads.filter((thread) => thread.id !== threadId)
      const nextGroup: UiProjectGroup = {
        projectName,
        threads: [nextThread, ...remainingThreads],
      }
      const nextGroups = [...sourceGroups.value]
      nextGroups.splice(existingGroupIndex, 1, nextGroup)
      sourceGroups.value = nextGroups
    } else {
      sourceGroups.value = [{ projectName, threads: [nextThread] }, ...sourceGroups.value]
    }

    sourceGroups.value = orderProjectGroups(sourceGroups.value, projectOrder.value)
    publishThreadGroups()
  }

  function pruneThreadScopedState(flatThreads: UiThread[]): void {
    const activeThreadIds = new Set(flatThreads.map((thread) => thread.id))
    for (const [id, progress] of subagentProgress.value) {
      if (!activeThreadIds.has(progress.parentId) && progress.parentId !== selectedThreadId.value) subagentProgress.value.delete(id)
    }
    if (agentThreadId.value) activeThreadIds.add(agentThreadId.value)
    const currentThreadId = selectedThreadId.value.trim()
    if (currentThreadId) {
      activeThreadIds.add(currentThreadId)
    }
    for (const id of externalTurns.keys()) {
      if (!activeThreadIds.has(id)) externalTurns.delete(id)
    }
    for (const id of unconfirmedImages.keys()) {
      if (!activeThreadIds.has(id)) unconfirmedImages.delete(id)
    }
    for (const id of listedFailures.keys()) {
      if (!activeThreadIds.has(id)) listedFailures.delete(id)
    }
    const nextSelectedModelMap = pruneThreadContextStateMap(selectedModelIdByContext.value, activeThreadIds)
    if (nextSelectedModelMap !== selectedModelIdByContext.value) {
      selectedModelIdByContext.value = nextSelectedModelMap
      ensureAvailableModelOptions(selectedModelId.value)
      saveSelectedModelMap(nextSelectedModelMap)
    }
    speedByContext.value = pruneThreadContextStateMap(speedByContext.value, activeThreadIds)
    const nextSelectedReasoningEffortMap = pruneThreadContextStateMap(
      selectedReasoningEffortByContext.value,
      activeThreadIds,
    )
    if (nextSelectedReasoningEffortMap !== selectedReasoningEffortByContext.value) {
      selectedReasoningEffortByContext.value = nextSelectedReasoningEffortMap
      for (const contextId of explicitEffortContexts) {
        if (!(contextId in nextSelectedReasoningEffortMap)) explicitEffortContexts.delete(contextId)
      }
      saveSelectedReasoningEffortMap(nextSelectedReasoningEffortMap)
    }
    const nextSelectedCollaborationModeMap = pruneThreadContextStateMap(
      selectedCollaborationModeByContext.value,
      activeThreadIds,
    )
    if (nextSelectedCollaborationModeMap !== selectedCollaborationModeByContext.value) {
      selectedCollaborationModeByContext.value = nextSelectedCollaborationModeMap
      selectedCollaborationMode.value = readSelectedCollaborationMode(
        nextSelectedCollaborationModeMap,
        selectedThreadId.value,
      )
      saveSelectedCollaborationModeMap(nextSelectedCollaborationModeMap)
    }
    const nextReadState = pruneThreadStateMap(readStateByThreadId.value, activeThreadIds)
    if (nextReadState !== readStateByThreadId.value) {
      readStateByThreadId.value = nextReadState
      saveReadStateMap(nextReadState)
    }
    threadContextById.value = pruneThreadStateMap(threadContextById.value, activeThreadIds)
    knownThreadRunSettingsById.value = pruneThreadStateMap(knownThreadRunSettingsById.value, activeThreadIds)
    for (const id of knownTurnRunSettingsByThreadId.keys()) {
      if (!activeThreadIds.has(id)) knownTurnRunSettingsByThreadId.delete(id)
    }
    for (const id of steerSelectionByThreadId.keys()) {
      if (!activeThreadIds.has(id)) steerSelectionByThreadId.delete(id)
    }
    loadedMessagesByThreadId.value = pruneThreadStateMap(loadedMessagesByThreadId.value, activeThreadIds)
    hasMoreOlderMessagesByThreadId.value = pruneThreadStateMap(hasMoreOlderMessagesByThreadId.value, activeThreadIds)
    loadedVersionByThreadId.value = pruneThreadStateMap(loadedVersionByThreadId.value, activeThreadIds)
    resumedThreadById.value = pruneThreadStateMap(resumedThreadById.value, activeThreadIds)
    compactions.value = pruneThreadStateMap(compactions.value, activeThreadIds)
    interruptedByRestartByThreadId.value = pruneThreadStateMap(interruptedByRestartByThreadId.value, activeThreadIds)
    manualInterruptByThreadId.value = pruneThreadStateMap(manualInterruptByThreadId.value, activeThreadIds)
    supersededRestartByThreadId = pruneThreadStateMap(supersededRestartByThreadId, activeThreadIds)
    writerLocks.value = pruneThreadStateMap(writerLocks.value, activeThreadIds)
    turnIndexByTurnIdByThreadId.value = pruneThreadStateMap(turnIndexByTurnIdByThreadId.value, activeThreadIds)
    pruneMessageSnapshots(persistedMessagesByThreadId, activeThreadIds)
    threadProjectionCache.prune(activeThreadIds)
    for (const id of threadProjectionRevisionById.keys()) {
      if (!activeThreadIds.has(id)) threadProjectionRevisionById.delete(id)
    }
    for (const id of optimisticProjectionByThreadId.keys()) {
      if (!activeThreadIds.has(id)) optimisticProjectionByThreadId.delete(id)
    }
    for (const id of goalRetryHistoryProjectionByThreadId.keys()) {
      if (!activeThreadIds.has(id)) goalRetryHistoryProjectionByThreadId.delete(id)
    }
    optimisticUserMessagesByThreadId.value = pruneThreadStateMap(optimisticUserMessagesByThreadId.value, activeThreadIds)
    for (const source of liveMessageSources) {
      if (pruneMessageSnapshots(source, activeThreadIds) && source === livePlanMessagesByThreadId) saveLivePlanMessagesMap(source)
    }
    pruneMessageSnapshots(liveMessageOrderByThreadId, activeThreadIds)
    turnSummaryByThreadId.value = pruneThreadStateMap(turnSummaryByThreadId.value, activeThreadIds)
    turnActivityByThreadId.value = pruneThreadStateMap(turnActivityByThreadId.value, activeThreadIds)
    persistentSleepByThreadId.value = pruneThreadStateMap(persistentSleepByThreadId.value, activeThreadIds)
    turnErrorByThreadId.value = pruneThreadStateMap(turnErrorByThreadId.value, activeThreadIds)
    activeTurnIdByThreadId.value = pruneThreadStateMap(activeTurnIdByThreadId.value, activeThreadIds)
    activeTurnReasoningEffortByThreadId.value = pruneThreadStateMap(activeTurnReasoningEffortByThreadId.value, activeThreadIds)
    activeTurnStartedAtMsByThreadId.value = pruneThreadStateMap(activeTurnStartedAtMsByThreadId.value, activeThreadIds)
    snapshotReasoningSummaryByThreadId.value = pruneThreadStateMap(snapshotReasoningSummaryByThreadId.value, activeThreadIds)
    for (const key of reasoningSummaryTextByKey.keys()) {
      const threadId = key.split('\u0000', 1)[0] ?? ''
      if (!activeThreadIds.has(threadId)) reasoningSummaryTextByKey.delete(key)
    }
    for (const map of [latestReasoningSummaryByTurn, latestReasoningSummaryIndexByTurn, latestReasoningSummaryItemByTurn]) {
      for (const key of map.keys()) {
        const threadId = key.split('\u0000', 1)[0] ?? ''
        if (!activeThreadIds.has(threadId)) map.delete(key)
      }
    }
    interruptBlockedUntilPersistedByThreadId.value = pruneThreadStateMap(
      interruptBlockedUntilPersistedByThreadId.value,
      activeThreadIds,
    )
    threadListedByServerById.value = pruneThreadStateMap(threadListedByServerById.value, activeThreadIds)
    persistedUserMessageByThreadId.value = pruneThreadStateMap(persistedUserMessageByThreadId.value, activeThreadIds)
    // Persisted queues can belong to threads outside the loaded sidebar pages.
    threadTokenUsageByThreadId.value = pruneThreadStateMap(threadTokenUsageByThreadId.value, activeThreadIds)
    for (const id of liveTokenUsageThreadIds) {
      if (!activeThreadIds.has(id)) liveTokenUsageThreadIds.delete(id)
    }
    eventUnreadByThreadId.value = pruneThreadStateMap(eventUnreadByThreadId.value, activeThreadIds)
    threadRuntimeById.value = pruneThreadStateMap(threadRuntimeById.value, activeThreadIds)
    threadGoalById.value = pruneThreadStateMap(threadGoalById.value, activeThreadIds)
    turnTimingByTurnIdByThreadId.value = pruneThreadStateMap(turnTimingByTurnIdByThreadId.value, activeThreadIds)
    threadGoalLoadingById.value = pruneThreadStateMap(threadGoalLoadingById.value, activeThreadIds)
    threadGoalErrorById.value = pruneThreadStateMap(threadGoalErrorById.value, activeThreadIds)
    for (const threadId of threadGoalRevisionById.keys()) {
      if (!activeThreadIds.has(threadId)) threadGoalRevisionById.delete(threadId)
    }
    for (const threadId of threadGoalMutationRevisionById.keys()) {
      if (!activeThreadIds.has(threadId)) threadGoalMutationRevisionById.delete(threadId)
    }
  }

  async function setThreadReadState(threadId: string, operation: 'read' | 'unread', expectedRevision: string): Promise<void> {
    const thread = getListedThread(threadId)
    if (!thread?.readState || thread.parentThreadId || threadContextById.value[threadId]?.parentThreadId) {
      throw new Error('Read state unavailable')
    }
    await receipts.update(threadId, operation, expectedRevision)
    if (operation === 'unread' && threadId === selectedThreadId.value) selectedTranscriptSeen = true
  }

  function openingReceipt(threadId: string): string | undefined {
    if (threadId === selectedThreadId.value && !selectedTranscriptSeen) return receipts.get(threadId)?.state?.revision
  }

  function hasOpeningTurn(threadId: string, openingRevision: string | undefined): boolean {
    const position = openingRevision && receipts.get(threadId)?.state?.firstUnread
    if (!position || position.type !== 'turn') return true
    // A turn/started index can exist before any of its content has arrived.
    const belongsToTurn = (message: UiMessage) => message.turnId === position.turnId
    return persistedMessagesByThreadId[threadId]?.some(belongsToTurn)
      || liveMessagesForThread(threadId).some(belongsToTurn)
  }

  function markThreadAsRead(threadId: string, openingRevision?: string): void {
    if (receipts.get(threadId)?.state) {
      if (openingRevision && threadId === selectedThreadId.value && !selectedTranscriptSeen && !parentOfThread(threadId)) {
        selectedTranscriptSeen = true
        if (hasOpeningTurn(threadId, openingRevision)) receipts.markSeen(threadId, openingRevision)
      }
      if (!openingRevision) refreshThreadFlags(threadId)
      return
    }

    const thread = getListedThread(threadId)
    if (!thread) return
    recordReadTimestamp(thread)
    refreshThreadFlags(threadId)
  }

  function recordReadTimestamp(thread: UiThread): void {
    if (readStateByThreadId.value[thread.id] !== thread.updatedAtIso) {
      readStateByThreadId.value[thread.id] = thread.updatedAtIso
      saveReadStateMap(readStateByThreadId.value)
    }
    delete eventUnreadByThreadId.value[thread.id]
  }

  function setTurnSummaryForThread(threadId: string, summary: TurnSummaryState | null): void {
    if (!threadId) return

    if (summary) {
      const turnId = summary.turnId.trim()
      if (!turnId) return
      const previousByTurnId = turnSummaryByThreadId.value[threadId] ?? {}
      const previous = previousByTurnId[turnId]
      if (areTurnSummariesEqual(previous, summary)) return
      turnSummaryByThreadId.value[threadId] = {
        ...previousByTurnId,
        [turnId]: { ...summary, turnId },
      }
      bumpThreadProjectionRevision(threadId)
    } else {
      const previous = turnSummaryByThreadId.value[threadId]
      if (previous) {
        delete turnSummaryByThreadId.value[threadId]
        bumpThreadProjectionRevision(threadId)
      }
    }
  }

  function prunePersistedTurnSummariesForThread(threadId: string, messages: UiMessage[]): void {
    const previousByTurnId = turnSummaryByThreadId.value[threadId]
    if (!previousByTurnId) return

    let changed = false
    const nextByTurnId: TurnSummariesByTurnIdState = {}
    for (const [turnId, summary] of Object.entries(previousByTurnId)) {
      if (!summary.cancelled && hasWorkedMessageForTurn(messages, turnId)) {
        changed = true
        continue
      }
      nextByTurnId[turnId] = summary
    }

    if (!changed) return
    if (Object.keys(nextByTurnId).length > 0) turnSummaryByThreadId.value[threadId] = nextByTurnId
    else delete turnSummaryByThreadId.value[threadId]
    bumpThreadProjectionRevision(threadId)
  }

  function setThreadInProgress(
    threadId: string,
    nextInProgress: boolean,
    options: { preserveLive?: boolean; optimistic?: boolean } = {},
  ): void {
    if (nextInProgress === isThreadRunning(threadRuntimeById.value[threadId])) return
    setThreadRuntimeStatus(threadId, nextInProgress ? 'working' : 'idle', options)
  }

  function supersedeListedFailure(threadId: string): boolean {
    const failure = listedFailures.get(threadId)
    if (!failure || failure.kind === 'superseded') return false
    failure.kind = 'superseded'
    return true
  }

  function confirmThreadActivity(threadId: string): boolean {
    if (!isThreadRunning(threadRuntimeById.value[threadId]) && !turnErrorByThreadId.value[threadId]?.transient) {
      setTurnErrorForThread(threadId, null)
    }
    return supersedeListedFailure(threadId)
  }

  function setThreadRuntimeStatus(
    threadId: string,
    status: UiThreadRuntimeStatus,
    options: { preserveLive?: boolean; optimistic?: boolean } = {},
  ): void {
    if (!threadId) return
    const previous = threadRuntimeById.value[threadId]
    const recovered = !options.optimistic && isThreadRunning(status) && confirmThreadActivity(threadId)
    if (previous === status && !recovered) return
    if (isThreadRunning(status)) finishPendingIdle(threadId)
    // A status notification invalidates this thread's older reads. Other
    // threads can continue loading while a sibling agent starts or finishes.
    threadProgressRevisionById.set(threadId, ++nextThreadProgressRevision)
    threadRuntimeById.value[threadId] = status
    bumpThreadProjectionRevision(threadId)
    const stopped = isThreadRunning(previous) && !isThreadRunning(status)
    if (stopped) {
      externalTurns.delete(threadId)
      if (!options.preserveLive) clearCompletedTurnLiveState(threadId)
      clearInterruptPersistenceGate(threadId)
    }
    refreshThreadFlags(threadId)
  }

  function lockThreadForActiveWriter(threadId: string, cause: unknown, firstReadFailed = false): boolean {
    if (!threadId || threadId === NEW_THREAD_COLLABORATION_MODE_CONTEXT || !isActiveWriterError(cause)) return false
    cancelGoalAutoRetry(threadId)
    setManualStop(threadId)
    delete compactions.value[threadId]
    const reason = cause instanceof Error ? cause.message : String(cause)
    const pending = pendingTurnRequestByThreadId.value[threadId]
    if (pending && !pending.turnId && !activeTurnIdByThreadId.value[threadId]) {
      setThreadInProgress(threadId, false, { preserveLive: true })
    }
    const observedRunning = isThreadRunning(threadRuntimeById.value[threadId])
    const needsHistory = firstReadFailed || writerLocks.value[threadId]?.needsHistory === true
    writerLocks.value[threadId] = { reason, observedRunning, needsHistory, retry: 'idle' }
    // Discard reads started before the conflict, even if progress didn't change.
    threadProgressRevisionById.set(threadId, ++nextThreadProgressRevision)
    markThreadNeedsResume(threadId)
    clearPendingTurnRequest(threadId)
    setTurnActivityForThread(threadId, null)
    setTurnErrorForThread(threadId, null)
    return true
  }

  function observeWriterProgress(threadId: string, running: boolean): void {
    const lock = writerLocks.value[threadId]
    if (!lock) return
    if (running) lock.observedRunning = true
    else if (lock.observedRunning && lock.retry !== 'checking') delete writerLocks.value[threadId]
  }

  // Only an explicit retry can resume a thread between turns. Never acquire a
  // writer or replay a rejected message after a connection is restored.
  async function retrySelectedWriterLock(): Promise<void> {
    const threadId = selectedThreadId.value
    const lock = writerLocks.value[threadId]
    if (!lock || lock.retry === 'checking') return
    lock.retry = 'checking'
    const revision = threadProgressRevisionById.get(threadId)
    const epoch = runtimeStateEpoch
    try {
      const resumed = await resumeThread(threadId)
      if (writerLocks.value[threadId] !== lock) return
      if (epoch !== runtimeStateEpoch) {
        lock.retry = 'failed'
        return
      }
      if (threadProgressRevisionById.get(threadId) === revision) {
        threadProgressRevisionById.set(threadId, ++nextThreadProgressRevision)
        applyResumedThreadSnapshot(threadId, resumed)
      }
      // thread/resume excludes turns. Restore the page blocked on entry before
      // showing the draft, without refreshing an already visible transcript.
      if (lock.needsHistory && !loadedMessagesByThreadId.value[threadId]) {
        await loadMessages(threadId, { silent: true })
        if (writerLocks.value[threadId] !== lock) return
        if (epoch !== runtimeStateEpoch || !loadedMessagesByThreadId.value[threadId]) {
          lock.retry = 'failed'
          return
        }
      }
      resumedThreadById.value[threadId] = true
      delete writerLocks.value[threadId]
    } catch (cause) {
      if (writerLocks.value[threadId] !== lock) return
      lock.retry = 'failed'
      if (isActiveWriterError(cause)) lock.reason = cause instanceof Error ? cause.message : String(cause)
    }
  }

  function clearInterruptPersistenceGate(threadId: string): void {
    if (!threadId) return
    if (interruptBlockedUntilPersistedByThreadId.value[threadId]) {
      interruptBlockedUntilPersistedByThreadId.value = omitKey(interruptBlockedUntilPersistedByThreadId.value, threadId)
    }
    if (threadListedByServerById.value[threadId]) {
      threadListedByServerById.value = omitKey(threadListedByServerById.value, threadId)
    }
    if (persistedUserMessageByThreadId.value[threadId]) {
      persistedUserMessageByThreadId.value = omitKey(persistedUserMessageByThreadId.value, threadId)
    }
  }

  function blockInterruptUntilThreadIsPersisted(threadId: string): void {
    if (!threadId) return
    interruptBlockedUntilPersistedByThreadId.value = {
      ...interruptBlockedUntilPersistedByThreadId.value,
      [threadId]: true,
    }
    if (threadListedByServerById.value[threadId]) {
      threadListedByServerById.value = omitKey(threadListedByServerById.value, threadId)
    }
    if (persistedUserMessageByThreadId.value[threadId]) {
      persistedUserMessageByThreadId.value = omitKey(persistedUserMessageByThreadId.value, threadId)
    }
  }

  function maybeUnblockInterruptForPersistedThread(threadId: string): void {
    if (!threadId) return
    if (interruptBlockedUntilPersistedByThreadId.value[threadId] !== true) return
    if (threadListedByServerById.value[threadId] !== true) return
    if (persistedUserMessageByThreadId.value[threadId] !== true) return
    clearInterruptPersistenceGate(threadId)
  }

  function maybeUnblockInterruptForActiveTurn(threadId: string, turnId: string): void {
    if (!threadId || !turnId) return
    if (interruptBlockedUntilPersistedByThreadId.value[threadId] !== true) return
    clearInterruptPersistenceGate(threadId)
  }

  function markServerListedThreads(serverThreadIds: Set<string>): void {
    const pendingThreadIds = Object.keys(interruptBlockedUntilPersistedByThreadId.value)
    if (pendingThreadIds.length === 0) return

    let nextListedState = threadListedByServerById.value
    let changed = false
    for (const threadId of pendingThreadIds) {
      if (!serverThreadIds.has(threadId) || nextListedState[threadId] === true) continue
      nextListedState = {
        ...nextListedState,
        [threadId]: true,
      }
      changed = true
    }

    if (!changed) return
    threadListedByServerById.value = nextListedState
    for (const threadId of pendingThreadIds) {
      maybeUnblockInterruptForPersistedThread(threadId)
    }
  }

  function markThreadMessagesPersisted(threadId: string, messages: UiMessage[]): void {
    if (!threadId) return
    if (interruptBlockedUntilPersistedByThreadId.value[threadId] !== true) return
    if (!messages.some((message) => message.role === 'user')) return
    if (persistedUserMessageByThreadId.value[threadId] !== true) {
      persistedUserMessageByThreadId.value = {
        ...persistedUserMessageByThreadId.value,
        [threadId]: true,
      }
    }
    maybeUnblockInterruptForPersistedThread(threadId)
  }

  function markThreadUnreadByEvent(threadId: string): void {
    if (!threadId || receipts.get(threadId)?.state) return
    if (threadId === selectedThreadId.value) return
    if (eventUnreadByThreadId.value[threadId] === true) return
    eventUnreadByThreadId.value[threadId] = true
    refreshThreadFlags(threadId)
  }

  function setTurnActivityForThread(threadId: string, activity: TurnActivityState | null): void {
    if (!threadId) return

    const previous = turnActivityByThreadId.value[threadId]
    if (!activity) {
      if (previous) {
        delete turnActivityByThreadId.value[threadId]
      }
      return
    }

    const nextActivity = normalizeTurnActivity(activity, previous)
    if (areTurnActivitiesEqual(previous, nextActivity)) return
    turnActivityByThreadId.value[threadId] = nextActivity
  }

  function setSnapshotReasoningSummary(threadId: string, turnId: string, summary: string | undefined): void {
    const text = summary?.trim() ?? ''
    if (!turnId || !text) {
      delete snapshotReasoningSummaryByThreadId.value[threadId]
      return
    }
    const previous = snapshotReasoningSummaryByThreadId.value[threadId]
    if (previous?.turnId === turnId && previous.text === text) return
    snapshotReasoningSummaryByThreadId.value[threadId] = { turnId, text }
  }

  function setNewThreadActivity(activity: TurnActivityState | null): void {
    const previous = newThreadActivity.value ?? undefined
    if (!activity) {
      if (newThreadActivity.value) {
        newThreadActivity.value = null
      }
      return
    }

    const nextActivity = normalizeTurnActivity(activity, previous)
    if (areTurnActivitiesEqual(previous, nextActivity)) return
    newThreadActivity.value = nextActivity
  }

  function refreshThreadGoal(threadId: string, options: { silent?: boolean } = {}): Promise<ThreadGoal | null | undefined> {
    const normalized = threadId.trim()
    if (!normalized || threadGoalMutationRevisionById.has(normalized)) return Promise.resolve(undefined)
    if (options.silent && goalContinuationResumeInFlight.has(normalized)) return Promise.resolve(undefined)
    const existingRead = threadGoalReadPromiseById.get(normalized)
    if (existingRead) return existingRead
    threadGoalLoadingById.value = { ...threadGoalLoadingById.value, [normalized]: true }
    // Give every request a unique generation. Per-thread revisions are pruned
    // with thread state, so a fresh request must not reuse an old request's 0.
    const revision = bumpThreadGoalRevision(normalized)
    const readPromise = (async () => {
      try {
        const goal = await getThreadGoal(normalized)
        if ((threadGoalRevisionById.get(normalized) ?? 0) !== revision) return
        goalRetryActivity.goal(normalized, goal)
        threadGoalById.value = { ...threadGoalById.value, [normalized]: goal }
        if (threadGoalErrorById.value[normalized]) {
          const next = { ...threadGoalErrorById.value }; delete next[normalized]; threadGoalErrorById.value = next
        }
        return goal
      } catch (unknownError) {
        // A transient read must not make an active goal disappear.
        if ((threadGoalRevisionById.get(normalized) ?? 0) === revision && !options.silent) {
          threadGoalErrorById.value = {
            ...threadGoalErrorById.value,
            [normalized]: unknownError instanceof Error ? unknownError.message : 'Failed to load goal',
          }
        }
      } finally {
        // A newer read may have started after a notification or mutation. Do not
        // let this stale request clear that request's loading indicator.
        if ((threadGoalRevisionById.get(normalized) ?? 0) === revision) {
          const next = { ...threadGoalLoadingById.value }; delete next[normalized]; threadGoalLoadingById.value = next
          // Only this read owns the in-flight entry while its revision is
          // current. A newer read or mutation bumps the revision first, so an
          // unchanged revision means no one replaced the entry.
          threadGoalReadPromiseById.delete(normalized)
        }
      }
    })()
    threadGoalReadPromiseById.set(normalized, readPromise)
    return readPromise
  }

  async function ensureThreadGoal(threadId: string): Promise<ThreadGoal | null | undefined> {
    const normalized = threadId.trim()
    if (!normalized || threadGoalMutationRevisionById.has(normalized)) return
    const pending = threadGoalReadPromiseById.get(normalized)
    if (pending) return pending
    if (Object.hasOwn(threadGoalById.value, normalized)) return threadGoalById.value[normalized]
    return refreshThreadGoal(normalized)
  }

  async function resumeForGoal(threadId: string, config?: TurnRunConfig): Promise<void> {
    if (resumedThreadById.value[threadId]) return
    const existing = goalResumeByThreadId.get(threadId)
    if (existing) return existing
    const epoch = runtimeStateEpoch
    const progressRevision = threadProgressRevisionById.get(threadId)
    const resume = (config ? resumeThread(threadId, config) : resumeThread(threadId)).then((resumed) => {
      if (epoch !== runtimeStateEpoch || writerLocks.value[threadId]) return
      if (threadProgressRevisionById.get(threadId) === progressRevision
        && (!isThreadRunning(threadRuntimeById.value[threadId]) || resumed.inProgress)) {
        applyResumedThreadSnapshot(threadId, resumed, config)
      }
      resumedThreadById.value[threadId] = true
    })
    goalResumeByThreadId.set(threadId, resume)
    try {
      await resume
    } finally {
      if (goalResumeByThreadId.get(threadId) === resume) goalResumeByThreadId.delete(threadId)
    }
  }

  function canResumeGoalThread(threadId: string): boolean {
    return threadId === selectedThreadId.value
      && !selectedThreadInProgress.value && !activeTurnIdByThreadId.value[threadId]
      && !pendingTurnRequestByThreadId.value[threadId] && !selectedThreadServerRequests.value.length
      && !resumedThreadById.value[threadId] && !writerLocks.value[threadId] && !isRestartingCodexCli.value
  }

  async function continueActiveGoalOnOpen(threadId: string): Promise<void> {
    const normalized = threadId.trim()
    if (!normalized || normalized !== selectedThreadId.value || goalContinuationResumeInFlight.has(normalized)) return
    const goal = await refreshThreadGoal(normalized, { silent: true })
    if (goal?.status !== 'active' || goalContinuationResumeInFlight.has(normalized)) return
    const revision = threadGoalRevisionById.get(normalized)
    const epoch = runtimeStateEpoch
    const canResume = () => canResumeGoalThread(normalized)
      && threadGoalRevisionById.get(normalized) === revision
      && threadGoalById.value[normalized]?.status === 'active'
      && !threadGoalMutationRevisionById.has(normalized)
    if (!canResume()) return
    goalContinuationResumeInFlight.add(normalized)
    try {
      if ((await listLoadedThreads()).includes(normalized) || !canResume()) return
      const progressRevision = threadProgressRevisionById.get(normalized)
      const detail = await getThreadDetail(normalized)
      if (detail.inProgress || detail.activeTurnId) return
      const localStatus = localGoalStatus(goal)
      if (localStatus === 'stopped' || localStatus === 'different') return
      if (detail.runtimeStatus === 'notLoaded' ? localStatus !== 'active' : !['idle', 'ready', 'interrupted'].includes(detail.runtimeStatus)) return
      if (!canResume() || threadProgressRevisionById.get(normalized) !== progressRevision) return
      await resumeForGoal(normalized)
    } catch (unknownError) {
      if (epoch === runtimeStateEpoch) lockThreadForActiveWriter(normalized, unknownError)
    } finally {
      if (epoch === runtimeStateEpoch) goalContinuationResumeInFlight.delete(normalized)
    }
  }

  // A budget update can return active without loading the thread. Only load
  // its writer after confirmation, using the snapshot we just received. A
  // running Persistent turn will continue on its own when that turn finishes.
  async function resumeAfterBudgetChange(goal: ThreadGoal, mutation: number, selection: number): Promise<void> {
    const { threadId } = goal
    const epoch = runtimeStateEpoch
    const progress = threadProgressRevisionById.get(threadId)
    const canResume = () => epoch === runtimeStateEpoch && selection === continuationRevision
      && threadGoalMutationRevisionById.get(threadId) === mutation
      && sameGoal(threadGoalById.value[threadId], goal)
      && threadProgressRevisionById.get(threadId) === progress
      && !!threadRuntimeById.value[threadId] && threadRuntimeById.value[threadId] !== 'error'
      && canResumeGoalThread(threadId)
    if (!canResume()) return
    try {
      if ((await listLoadedThreads()).includes(threadId) || !canResume()) return
      await resumeForGoal(threadId)
    } catch (cause) {
      if (epoch !== runtimeStateEpoch || selection !== continuationRevision) return
      if (isActiveWriterError(cause)) throw cause
      const reason = cause instanceof Error ? t(cause.message) : t('Failed to resume')
      throw new Error(t('The budget was updated, but the thread could not resume: {reason}', { reason }), { cause })
    }
  }

  function bumpThreadGoalRevision(threadId: string): number {
    nextThreadGoalRevision += 1
    threadGoalRevisionById.set(threadId, nextThreadGoalRevision)
    return nextThreadGoalRevision
  }

  function submitGoalCommand(
    threadId: string,
    objective: string,
    edit: ThreadGoalEdit,
    options?: Partial<TurnRunConfig>,
  ): Promise<ThreadGoal> {
    // Omission retains the previous cap. Only an unfinished goal can resume.
    const text = objective.trim()
    return updateThreadGoal(threadId, {
      objective: text, status: 'active',
      ...(goalCommandAction(edit.expected, text) === 'resume' ? {} : { tokenBudget: null }),
    }, options, edit)
  }

  async function updateThreadGoal(
    threadId: string,
    patch: ThreadGoalPatch,
    options?: Partial<TurnRunConfig>,
    edit?: ThreadGoalEdit,
  ): Promise<ThreadGoal> {
    validateGoalObjective(patch.objective)
    const normalized = threadId.trim()
    const lock = writerLocks.value[normalized]
    if (lock) throw new Error(lock.reason)
    // The first /goal turn starts before the new thread's objective is saved.
    // Saving that same objective must not reset its remaining retry budget.
    const pendingGoal = goalAutoRetryByThreadId.get(normalized)?.pending
    const persistingFirstGoal = pendingGoal?.goalRun && edit?.expected === null && !edit.appendTranscriptItem
      && patch.status === 'active' && patch.objective?.trim() === pendingGoal.text.trim()
    if (!persistingFirstGoal) cancelGoalAutoRetry(normalized)
    const selection = continuationRevision
    const changed = 'The goal has changed. Reopen the editor to review it.'
    const goalAtAction = edit ? edit.expected : threadGoalById.value[normalized]
    const resuming = patch.status === 'active' && (!patch.objective || patch.objective.trim() === goalAtAction?.objective.trim())
    const budgetLimitedResume = resuming && goalAtAction?.status === 'budgetLimited'
    const canWakeAfterBudgetChange = budgetLimitedResume && canResumeGoalThread(normalized)
    if (resuming && goalAtAction?.status === 'usageLimited') throw new Error(GOAL_USAGE_LIMITED_ERROR)
    if (budgetLimitedResume) {
      // Resuming an exhausted goal must be an explicit budget change from the
      // exact goal the user saw. A status-only toggle cannot clear exhaustion.
      if (!edit || !Object.hasOwn(patch, 'tokenBudget')) throw new Error(GOAL_BUDGET_REACHED_ERROR)
      const current = threadGoalById.value[normalized]
      if (current !== undefined && !sameGoal(current, goalAtAction)) throw new Error(changed)
      validateGoalBudgetResume(goalAtAction, patch.tokenBudget)
    }
    const revision = bumpThreadGoalRevision(normalized)
    threadGoalMutationRevisionById.set(normalized, revision)
    threadGoalReadPromiseById.delete(normalized)
    threadGoalLoadingById.value = omitKey(threadGoalLoadingById.value, normalized)
    let expected = goalAtAction ?? null
    const assertCurrent = () => {
      if (writerLocks.value[normalized]) throw new Error(writerLocks.value[normalized].reason)
      if (threadGoalMutationRevisionById.get(normalized) !== revision) throw new Error('Goal update canceled')
      if (threadGoalRevisionById.get(normalized) !== revision && !sameGoal(threadGoalById.value[normalized], expected)) {
        throw new Error(changed)
      }
    }
    let pausedForReplacement = false
    try {
      if (budgetLimitedResume) {
        // The budget changes the existing goal directly. Loading its writer or
        // reapplying composer settings could restart or disturb a Persistent
        // turn before the explicit new budget has reached app-server.
        const latest = await getThreadGoal(normalized)
        assertCurrent()
        const notified = threadGoalById.value[normalized]
        if (threadGoalRevisionById.get(normalized) === revision) {
          threadGoalById.value = { ...threadGoalById.value, [normalized]: latest }
        }
        if (!latest || !sameGoal(latest, goalAtAction)) throw new Error(changed)
        validateGoalBudgetResume(latest, patch.tokenBudget)
        if (notified && sameGoal(notified, goalAtAction)) validateGoalBudgetResume(notified, patch.tokenBudget)
      } else if (patch.status === 'active') {
        const config = options && resolveTurnRunConfig(normalized, options)
        if (config && findModelOption(config.modelId)?.isSelectable === false) throw new Error(MODEL_SELECTION_REQUIRED_MESSAGE)
        const loaded = resumedThreadById.value[normalized] || (await listLoadedThreads()).includes(normalized)
        if (!loaded || goalAtAction !== undefined) {
          const latest = await getThreadGoal(normalized)
          assertCurrent()
          if (!sameGoal(latest, expected)) {
            threadGoalById.value = { ...threadGoalById.value, [normalized]: latest }
            throw new Error(changed)
          }
        }
        if (!loaded) {
          if (expected?.status === 'active' && patch.objective && !resuming) {
            const paused = await setThreadGoal(normalized, { status: 'paused' })
            expected = { ...expected, status: 'paused' }
            assertCurrent()
            if (!sameGoal(paused, expected)) throw new Error(changed)
            pausedForReplacement = true
            threadGoalById.value = { ...threadGoalById.value, [normalized]: paused }
            rememberLocalGoal(normalized, paused)
            edit?.onPaused?.(paused)
          }
          await resumeForGoal(normalized, config)
          assertCurrent()
        }
        if (config) {
          await updateThreadGoalSettings(normalized, config.modelId, config.reasoningEffort || undefined, {
            ...config.permissionOverrides, serviceTier: config.serviceTier,
          })
          assertCurrent()
        }
      }
      const beforeSet = threadGoalRevisionById.get(normalized)
      // Capture the position before sending. Notifications for the next turn
      // can arrive before the RPC response. A retry from home already owns a
      // real user message and must not append a second, synthetic one.
      let binding = threadGoalBindings.value[normalized]
      if (edit?.appendTranscriptItem && patch.objective
        && !(binding?.objective === patch.objective.trim() && binding.goalCreatedAt === undefined && !binding.appendTranscriptItem)) {
        binding = createGoalBinding(normalized, patch.objective.trim(), null, true)
      }
      const goal = await setThreadGoal(normalized, patch)
      if (threadGoalMutationRevisionById.get(normalized) !== revision) {
        if (budgetLimitedResume) throw new Error(changed)
        return goal
      }
      if (threadGoalRevisionById.get(normalized) === beforeSet) {
        threadGoalById.value = { ...threadGoalById.value, [normalized]: goal }
      }
      if (budgetLimitedResume) {
        // A later notification may have replaced or exhausted the goal before
        // either RPC returns. Never overwrite that state with an earlier ACK.
        const confirmedBudgetChange = (): ThreadGoal => {
          const latest = threadGoalById.value[normalized]
          if (!latest || latest.threadId !== normalized || latest.createdAt !== goalAtAction.createdAt
            || latest.objective !== goalAtAction.objective) throw new Error(changed)
          if (latest.status === 'budgetLimited') throw new Error(GOAL_BUDGET_REACHED_ERROR)
          if (latest.status === 'usageLimited') throw new Error(GOAL_USAGE_LIMITED_ERROR)
          if (latest.tokenBudget !== patch.tokenBudget || (latest.status !== 'active' && latest.status !== 'complete')) {
            throw new Error(GOAL_BUDGET_NOT_UPDATED_ERROR)
          }
          return latest
        }
        const confirmed = confirmedBudgetChange()
        rememberLocalGoal(normalized, confirmed)
        if (confirmed.status === 'active') localGoalRuns.set(normalized, { goal: confirmed })
        if (!canWakeAfterBudgetChange || confirmed.status !== 'active') return confirmed
        await resumeAfterBudgetChange(confirmed, revision, selection)
        return confirmedBudgetChange()
      }
      const current = threadGoalById.value[normalized]
      if (current?.createdAt === goal.createdAt && current.objective === goal.objective && binding?.objective === goal.objective) {
        const notified = threadGoalBindings.value[normalized]
        setThreadGoalBinding(normalized, {
          ...binding,
          goalCreatedAt: goal.createdAt,
          knownGoalTurnId: current.status === 'complete' && notified?.goalCreatedAt === goal.createdAt ? notified.knownGoalTurnId : null,
        })
      }
      if (current && sameGoal(current, goal)) {
        rememberLocalGoal(normalized, current)
        if (current.status === 'active') localGoalRuns.set(normalized, { goal: current })
      }
      return goal
    } catch (cause) {
      lockThreadForActiveWriter(normalized, cause)
      if (pausedForReplacement) {
        const reason = cause instanceof Error ? t(cause.message) : t('Failed to update goal')
        throw new Error(t('The previous goal was paused. The replacement failed: {reason}', { reason }), { cause })
      }
      throw cause
    } finally {
      if (threadGoalMutationRevisionById.get(normalized) === revision) {
        threadGoalMutationRevisionById.delete(normalized)
      }
    }
  }

  function clearThreadGoalState(threadIds: Iterable<string>): void {
    const ids = [...threadIds].map((threadId) => threadId.trim()).filter(Boolean)
    if (ids.length === 0) return
    for (const threadId of ids) {
      cancelGoalAutoRetry(threadId)
      localGoalRuns.delete(threadId)
      goalRetryHistory.forget(threadId)
      // Invalidate a read that may finish after archive/delete.
      bumpThreadGoalRevision(threadId)
      rememberLocalGoal(threadId, null)
      threadGoalMutationRevisionById.delete(threadId)
      threadGoalReadPromiseById.delete(threadId)
      setThreadGoalBinding(threadId, null)
    }
    threadGoalById.value = omitKeys(threadGoalById.value, new Set(ids))
    turnTimingByTurnIdByThreadId.value = omitKeys(turnTimingByTurnIdByThreadId.value, new Set(ids))
    threadGoalLoadingById.value = omitKeys(threadGoalLoadingById.value, new Set(ids))
    threadGoalErrorById.value = omitKeys(threadGoalErrorById.value, new Set(ids))
  }

  async function clearThreadGoalForThread(threadId: string): Promise<boolean> {
    const normalized = threadId.trim()
    cancelGoalAutoRetry(normalized)
    if (writerLocks.value[normalized]) return false
    const revision = bumpThreadGoalRevision(normalized)
    threadGoalMutationRevisionById.set(normalized, revision)
    threadGoalReadPromiseById.delete(normalized)
    threadGoalLoadingById.value = omitKey(threadGoalLoadingById.value, normalized)
    try {
      const cleared = await clearThreadGoal(normalized)
      if (cleared && threadGoalRevisionById.get(normalized) === revision) {
        threadGoalById.value = { ...threadGoalById.value, [normalized]: null }
        localGoalRuns.delete(normalized)
        rememberLocalGoal(normalized, null)
        setThreadGoalBinding(normalized, null)
      }
      return cleared
    } catch (cause) {
      lockThreadForActiveWriter(normalized, cause)
      throw cause
    } finally {
      if (threadGoalMutationRevisionById.get(normalized) === revision) {
        threadGoalMutationRevisionById.delete(normalized)
      }
    }
  }

  function normalizeTurnActivity(activity: TurnActivityState, previous?: TurnActivityState): TurnActivityState {
    const normalizedLabel = sanitizeDisplayText(activity.label) || 'Thinking'
    const incomingDetails = activity.details
      .map((line) => sanitizeDisplayText(line))
      .filter((line) => line.length > 0 && line !== normalizedLabel)
    const mergedDetails = activity.replaceDetails || previous?.label !== normalizedLabel
      ? incomingDetails
      : Array.from(new Set([...(previous?.details ?? []), ...incomingDetails])).slice(-3)
    return {
      label: normalizedLabel,
      details: mergedDetails,
      startedAtMs: typeof activity.startedAtMs === 'number'
        ? activity.startedAtMs
        : previous?.startedAtMs ?? Date.now(),
    }
  }

  function setTurnErrorForThread(
    threadId: string,
    message: string | null,
    options: Partial<TurnErrorState> = {},
  ): void {
    if (!threadId) return

    const previous = turnErrorByThreadId.value[threadId]
    const normalizedMessage = message ? turnErrorBrief(message) : ''
    const willRetry = options.willRetry === true
    const transient = willRetry || options.transient === true
    const turnId = options.turnId?.trim()
    const itemId = options.itemId?.trim()
    const additionalDetails = options.additionalDetails?.trim()
    const detail = {
      message: normalizedMessage, willRetry,
      ...(turnId ? { turnId } : {}),
      ...(itemId ? { itemId } : {}),
      ...(options.codexErrorInfo ? { codexErrorInfo: options.codexErrorInfo } : {}),
      ...(additionalDetails ? { additionalDetails } : {}),
      ...(options.retryObservedOrder !== undefined ? { retryObservedOrder: options.retryObservedOrder } : {}),
    }
    if (previous?.retryAtIso && options.retryAtIso && previous.turnId === turnId && previous.retryAtIso > options.retryAtIso) {
      if (willRetry && isRetryStatusMessage(normalizedMessage)) appendTurnErrorMessage(threadId, detail, options.retryAtIso)
      return
    }
    if (previous?.willRetry && previous.retryAtIso && options.retryAtIso && previous.turnId === turnId
      && previous.retryAtIso <= options.retryAtIso
      && retryAttemptIdentity(previous, previous.retryAtIso) !== retryAttemptIdentity(detail, options.retryAtIso)) {
      // A newer retry supersedes the old banner even before answer text
      // resumes. Retain every such identity so stream replay cannot revive an
      // earlier attempt after the newest one has also recovered.
      rememberRecoveredRetryAttempt(threadId, previous, previous.retryAtIso)
    }
    if (previous?.message === normalizedMessage && previous.transient === transient && previous.willRetry === willRetry
      && previous.turnId === turnId && previous.itemId === itemId
      && previous.retryAtIso === options.retryAtIso
      && previous.additionalDetails === additionalDetails
      && JSON.stringify(previous.codexErrorInfo) === JSON.stringify(options.codexErrorInfo)) return

    if (previous?.willRetry && isRetryStatusMessage(previous.message)) {
      const { turnId, itemId, codexErrorInfo, message, additionalDetails, willRetry } = previous
      appendTurnErrorMessage(threadId, { turnId, itemId, codexErrorInfo, message, additionalDetails, willRetry },
        previous.retryAtIso, previous.retryOrder)
    }
    if (!normalizedMessage) {
      if (previous) delete turnErrorByThreadId.value[threadId]
      return
    }

    turnErrorByThreadId.value[threadId] = {
      ...(previous && !previous.transient && !transient ? preserveTerminalDetails(previous, detail) : detail),
      transient,
      ...(options.retryAtIso ? { retryAtIso: options.retryAtIso } : {}),
      ...(options.retryObservedOrder !== undefined ? { retryObservedOrder: options.retryObservedOrder } : {}),
      // The diagnostic stays in the overlay until real output resumes, but
      // its position predates any empty reply start or intervening steer.
      ...(willRetry && additionalDetails && isRetryStatusMessage(normalizedMessage) ? { retryOrder: nextLiveMessageOrder++ } : {}),
    }
  }

  function isRetryingTurnError(error?: UiTurnError | null): boolean {
    return error?.willRetry === true
  }

  function isRetryAttemptError(error?: UiTurnError | null): boolean {
    return error?.willRetry === true && !isRetryStatusMessage(error.message)
  }

  function clearTransientTurnErrorForThread(threadId: string, resumedOutput = false): void {
    if (!threadId) return
    const previous = turnErrorByThreadId.value[threadId]
    if (!previous?.transient || isRetryingTurnError(previous) && !resumedOutput) return
    if (resumedOutput && previous.willRetry && previous.retryAtIso) {
      rememberRecoveredRetryAttempt(threadId, previous, previous.retryAtIso)
    }
    setTurnErrorForThread(threadId, null)
  }

  function retryAttemptIdentity(error: UiTurnError, atIso: string): string {
    return JSON.stringify([
      error.turnId ?? '', error.itemId ?? '', atIso, error.message, error.additionalDetails ?? '', error.codexErrorInfo ?? null,
    ])
  }

  function rememberRecoveredRetryAttempt(threadId: string, error: UiTurnError, atIso: string): void {
    const turnId = error.turnId?.trim()
    if (!threadId || !turnId || !atIso || !Number.isFinite(Date.parse(atIso))) return
    const key = turnStateKey(threadId, turnId)
    const current = recoveredRetryAttemptKeys.get(key) ?? []
    const identity = retryAttemptIdentity(error, atIso)
    if (current.includes(identity)) return
    recoveredRetryAttemptKeys.delete(key)
    recoveredRetryAttemptKeys.set(key, [...current.slice(-(RECOVERED_RETRY_KEYS_PER_TURN - 1)), identity])
    while (recoveredRetryAttemptKeys.size > RECOVERED_RETRY_BUCKET_LIMIT) {
      recoveredRetryAttemptKeys.delete(recoveredRetryAttemptKeys.keys().next().value!)
    }
  }

  function isRecoveredRetryReplay(threadId: string, error: UiTurnError, atIso: string): boolean {
    const turnId = error.turnId?.trim()
    if (!threadId || !turnId || !atIso) return false
    return recoveredRetryAttemptKeys.get(turnStateKey(threadId, turnId))?.includes(retryAttemptIdentity(error, atIso)) === true
  }

  function forgetRecoveredRetryAttempts(threadId?: string): void {
    if (!threadId) {
      recoveredRetryAttemptKeys.clear()
      return
    }
    const prefix = threadId + '\u0000'
    for (const key of recoveredRetryAttemptKeys.keys()) {
      if (key.startsWith(prefix)) recoveredRetryAttemptKeys.delete(key)
    }
  }

  // Completion and history may omit fields already supplied by the error event.
  // Never copy metadata between attempts with conflicting request details.
  function preserveTerminalDetails(previous: UiTurnError, incoming: UiTurnError): UiTurnError {
    if (previous.message !== incoming.message || previous.turnId !== incoming.turnId) return incoming
    if (!incoming.turnId && previous.itemId !== incoming.itemId) return incoming
    if (previous.itemId && incoming.itemId && previous.itemId !== incoming.itemId) return incoming
    if (previous.additionalDetails && incoming.additionalDetails && previous.additionalDetails !== incoming.additionalDetails) return incoming
    if (previous.codexErrorInfo && incoming.codexErrorInfo
      && JSON.stringify(previous.codexErrorInfo) !== JSON.stringify(incoming.codexErrorInfo)) return incoming
    return {
      ...incoming,
      ...(!incoming.itemId && previous.itemId ? { itemId: previous.itemId } : {}),
      ...(!incoming.additionalDetails && previous.additionalDetails ? { additionalDetails: previous.additionalDetails } : {}),
      ...(!incoming.codexErrorInfo && previous.codexErrorInfo ? { codexErrorInfo: previous.codexErrorInfo } : {}),
    }
  }

  function isRetryAttemptMessage(message: UiMessage): boolean {
    return message.messageType === 'turnError' && message.id.startsWith('turn-error:attempt:')
  }

  function reconcileTerminalError(previous: UiMessage[], incoming: UiMessage, hasPageAttempts = false): UiMessage {
    if (incoming.messageType !== 'turnError' || !incoming.turnError || incoming.turnError.willRetry) return incoming
    for (let index = previous.length - 1; index >= 0; index--) {
      const attempt = previous[index]
      if (attempt.turnId !== incoming.turnId) continue
      if (attempt.turnError?.willRetry === false) {
        if (!incoming.turnId && attempt.id !== incoming.id) continue
        if (isRetryAttemptMessage(incoming) && isRetryAttemptMessage(attempt) && attempt.id !== incoming.id) return incoming
        return {
          ...incoming,
          ...(!hasPageAttempts && isRetryAttemptMessage(attempt) ? { id: attempt.id, sentAtIso: attempt.sentAtIso } : {}),
          turnError: preserveTerminalDetails(attempt.turnError, incoming.turnError),
        }
      }
      if (!hasPageAttempts && isRetryAttemptMessage(attempt) && sameTurnErrorDiagnostic(attempt, incoming)) {
        return { ...incoming, id: attempt.id, sentAtIso: attempt.sentAtIso }
      }
      break
    }
    return incoming
  }

  function appendTurnErrorMessage(threadId: string, errorState: UiTurnError, atIso = '', retryOrder?: number): void {
    if (!threadId) return
    if (errorState.willRetry) {
      const cause = retryAttemptCause(errorState)
      if (!cause) return
      errorState = cause
    }
    const turnId = errorState.turnId?.trim() || activeTurnIdByThreadId.value[threadId] || ''
    if (!turnId && !errorState.itemId?.trim()) return
    const previous = persistedMessagesByThreadId[threadId] ?? []
    const turnIndex = turnId ? turnIndexByTurnIdByThreadId.value[threadId]?.[turnId] : undefined
    const stableError = { ...errorState, ...(turnId ? { turnId } : {}) }
    const nextMessage = errorState.willRetry
      ? turnErrorAttemptMessage(stableError, atIso, turnIndex)
      : reconcileTerminalError(previous, turnErrorMessage(stableError, turnIndex))
    if (errorState.willRetry && previous.some(message => sameTranscriptItem(message, nextMessage))) return

    let insertAt = previous.length
    if (typeof turnIndex === 'number') {
      const nextTurnIndex = previous.findIndex(message => typeof message.turnIndex === 'number' && message.turnIndex > turnIndex)
      if (nextTurnIndex >= 0) insertAt = nextTurnIndex
    }
    if (insertAt === previous.length && turnId) {
      for (let index = previous.length - 1; index >= 0; index -= 1) {
        if (previous[index]?.turnId === turnId) {
          insertAt = index + 1
          break
        }
      }
    }
    if (errorState.willRetry && turnId) {
      const order = liveMessageOrderByThreadId[threadId]
      const following = previous.findIndex(message => message.turnId === turnId && (message.turnError?.willRetry === false
        || message.turnError?.willRetry && atIso && message.sentAtIso && message.sentAtIso > atIso
        || retryOrder !== undefined && order?.[messageOrderKey(message)] > retryOrder))
      if (following >= 0) insertAt = following
      else if (isSettledTurn(threadId, turnId) || isSupersededOutcome(threadId, turnId)) {
        const boundary = finalAnswerBoundary(previous, turnId)
        if (boundary >= 0) insertAt = boundary
      }
    }
    const next = upsertMessage(previous, nextMessage, insertAt)
    if (next === previous) return
    setPersistedMessagesForThread(threadId, next)
    rememberLiveMessageOrder(threadId, messageOrderKey(nextMessage), undefined, retryOrder)
  }

  function clearAllTransientTurnErrors(preserveActiveRetry = false): void {
    const transientThreadIds = Object.entries(turnErrorByThreadId.value)
      .filter(([threadId, state]) => {
        if (!state?.transient) return false
        if (!preserveActiveRetry || !isRetryingTurnError(state)) return true
        const activeTurnId = activeTurnIdByThreadId.value[threadId]?.trim() ?? ''
        return !isThreadRunning(threadRuntimeById.value[threadId])
          || !!activeTurnId && !activeTurnId.endsWith(':unknown') && activeTurnId !== state.turnId
      })
      .map(([threadId]) => threadId)
    for (const threadId of transientThreadIds) setTurnErrorForThread(threadId, null)
  }

  function isRetryProgressItem(type: string | undefined, commandSource?: unknown): boolean {
    if (type === 'commandExecution') return commandSource == null || commandSource === 'agent'
    return type === 'fileChange' || type === 'mcpToolCall'
      || type === 'dynamicToolCall' || type === 'functionCallOutput' || type === 'webSearch'
      || type === 'collabAgentToolCall' || type === 'subAgentActivity'
      || type === 'contextCompaction' || type === 'imageView' || type === 'imageGeneration'
  }

  function retryHasResumed(threadId: string, error: UiTurnError, notification: RpcNotification, plan?: UiMessage): boolean {
    const turnId = error.turnId?.trim()
    if (!threadId || !turnId || turnId.endsWith(':unknown') || !isRetryingTurnError(error)
      || isSettledTurn(threadId, turnId)) return false

    const activeTurnId = activeTurnIdByThreadId.value[threadId]?.trim() ?? ''
    if (activeTurnId && !activeTurnId.endsWith(':unknown') && activeTurnId !== turnId) return false

    const params = asRecord(notification.params)
    if (!params) return false
    const eventTurnId = readString(asRecord(params.turn)?.id)
      || readString(params.turnId) || readString(params.turn_id)
    if (eventTurnId && eventTurnId !== turnId) return false
    if (!eventTurnId && activeTurnId !== turnId) return false

    if (notification.method === 'turn/completed') {
      const completed = readTurnCompletedInfo(notification)
      return completed?.threadId === threadId && completed.turnId === turnId
    }
    if (notification.method === 'thread/status/changed' || notification.method === 'codes/thread/activity') {
      return normalizeThreadStatus(params.status) === 'error'
    }
    if (notification.method === 'item/agentMessage/delta') return readString(params.delta).length > 0
    if (notification.method === 'item/reasoning/summaryTextDelta') {
      // readTurnActivity has already accepted a fresh part or discarded a
      // stale one. A closed item or an older part cannot prove recovery.
      const key = turnStateKey(threadId, turnId)
      return !!readString(params.delta)
        && latestReasoningSummaryItemByTurn.get(key) === (readString(params.itemId) || 'reasoning')
        && latestReasoningSummaryIndexByTurn.get(key) === reasoningSummaryIndex(params)
    }
    if (plan) {
      // Only the normalized update that will reach the live plan counts.
      // A persisted plan also takes precedence over a late streaming row.
      if (persistedMessagesByThreadId[threadId]?.some(row => row.turnId === turnId && row.messageType === 'plan')) return false
      if (notification.method === 'item/plan/delta') return true
      const existing = livePlanMessagesByThreadId[threadId]?.find(row => row.id === plan.id)
      return !!(plan.plan?.explanation || plan.plan?.steps.some(step => step.step.trim()))
        && !(existing?.text ?? '').startsWith(plan.text)
    }
    if (notification.method !== 'item/started' && notification.method !== 'item/completed') return false

    const item = asRecord(params.item)
    const itemId = readString(item?.id)
    const itemType = readString(item?.type)
    const text = readString(item?.text)
    if (!itemId) return false
    const target = { id: itemId, turnId }
    if (itemType === 'collabAgentToolCall' || itemType === 'subAgentActivity') {
      // A fresh SSE id can be a hidden lifecycle update to an existing
      // disclosure. Apply the same visibility rules as a restored turn.
      const candidate = readRichItemNotification(notification)
      if (candidate?.toolCall?.kind !== 'collab') return false
      const parent = parentOfThread(threadId) || (agentThreadId.value === threadId ? selectedThreadId.value : '')
      const current = messagesForThread(threadId, parent).filter(row => row.turnId === turnId)
      if (messageKeys(current).has(transcriptItemKey(target))) return false
      return groupCollaborationMessages([...current, candidate], parent).some(row =>
        row.toolCall?.collabEvents?.some(event => event.id === itemId && !event.hidden))
    }
    const previous = liveMessagesForThread(threadId).find(message => sameTranscriptItem(message, target))
      ?? persistedMessagesByThreadId[threadId]?.find(message => sameTranscriptItem(message, target))
    // New accepted work is substantive progress even before an assistant
    // starts writing. A replay or a late completion of an existing tool is
    // not evidence that the model's retry has resumed.
    if (isRetryProgressItem(itemType, item?.source) || isImageGenerationItem(item)) return !previous
    if (!text) return false
    if (itemType === 'agentMessage') {
      if (item?.delivery === 'async') return false
      // Repeated starts and replayed completions often carry only a prefix of
      // text already displayed. They are not evidence that a retry recovered.
      return !previous || (!previous.text.startsWith(text) && !streamSnapshot(threadId, previous)?.startsWith(text))
    }
    if (itemType === 'plan') {
      const existing = livePlanMessagesByThreadId[threadId]?.find(message => message.turnId === turnId)
      return !(existing?.text ?? '').startsWith(text) && !(previous?.text ?? '').startsWith(text)
    }
    return false
  }

  function currentThreadVersion(threadId: string): string {
    return getListedThread(threadId)?.updatedAtIso ?? ''
  }

  function setPersistedMessagesForThread(threadId: string, nextMessages: UiMessage[]): void {
    const previous = persistedMessagesByThreadId[threadId] ?? []
    const cachedCommands = new Map(
      [...previous, ...(liveCommandsByThreadId[threadId] ?? [])]
        .filter((message) => message.commandExecution?.terminalInteractions?.length || message.commandExecution?.actions?.length)
        .map((message) => [transcriptItemKey(message), message]),
    )
    nextMessages = nextMessages.map((message) => message.commandExecution ? preserveTerminalInteractions(cachedCommands.get(transcriptItemKey(message)), message) : message)
    const optimisticUserMessages = optimisticUserMessagesByThreadId.value[threadId] ?? []
    const nextOptimisticUserMessages = removePersistedOptimisticUserMessages(
      optimisticUserMessages,
      nextMessages,
      liveMessageOrderByThreadId[threadId] ?? {},
      (localId, persistedId) => {
        rememberLiveMessageOrder(threadId, persistedId, localId)
        const binding = threadGoalBindings.value[threadId]
        if (binding?.anchorMessageKey === localId) setThreadGoalBinding(threadId, { ...binding, anchorMessageKey: persistedId })
      },
    )
    if (nextOptimisticUserMessages !== optimisticUserMessages) {
      if (nextOptimisticUserMessages.length === 0) {
        optimisticUserMessagesByThreadId.value = omitKey(optimisticUserMessagesByThreadId.value, threadId)
      } else {
        optimisticUserMessagesByThreadId.value = {
          ...optimisticUserMessagesByThreadId.value,
          [threadId]: nextOptimisticUserMessages,
        }
      }
    }
    prunePersistedTurnSummariesForThread(threadId, nextMessages)
    if (areMessageArraysEqual(previous, nextMessages)) return
    persistedMessagesByThreadId[threadId] = nextMessages
    bumpThreadProjectionRevision(threadId)
  }

  function appendOptimisticUserMessage(
    threadId: string,
    text: string,
    imageUrls: string[],
    skills: Array<{ name: string; path: string }>,
    fileAttachments: FileAttachment[],
    imageFiles?: HistoryImageFile[],
    steerTurnId?: string,
  ): UiMessage {
    realtimeBatch.flush()
    const persisted = persistedMessagesByThreadId[threadId] ?? []
    const anchorId = persisted.length ? transcriptItemKey(persisted[persisted.length - 1]) : ''
    const id = `optimistic-user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const images: UiMessageImage[] = [...imageUrls]
    // The gateway prepends the prompt, so image N is content block N+1.
    for (const { index, fileId } of imageFiles ?? []) images.splice(index, 0, { index: index + 1, fileId })
    const nextMessage: UiMessage = {
      id,
      role: 'user',
      text,
      images: images.length ? images : undefined,
      skills: skills.length > 0 ? skills.map((skill) => ({ name: skill.name, path: skill.path })) : undefined,
      fileAttachments: fileAttachments.length > 0
        ? fileAttachments.map((file) => ({ label: file.label, path: file.path }))
        : undefined,
      messageType: OPTIMISTIC_USER_MESSAGE_TYPE,
      ...(steerTurnId ? { turnId: steerTurnId, clientId: id } : {}),
      rawPayload: `${OPTIMISTIC_USER_MESSAGE_META_PREFIX}${anchorId}`,
      sentAtIso: new Date().toISOString(),
    }
    const previous = optimisticUserMessagesByThreadId.value[threadId] ?? []
    if (!steerTurnId) rememberLiveMessageOrder(threadId, messageOrderKey(nextMessage))
    optimisticUserMessagesByThreadId.value = {
      ...optimisticUserMessagesByThreadId.value,
      [threadId]: [...previous, nextMessage],
    }
    bumpThreadProjectionRevision(threadId)
    return nextMessage
  }

  function removeOptimisticUserMessage(threadId: string, messageId: string): void {
    const previous = optimisticUserMessagesByThreadId.value[threadId]
    if (!previous) return
    const next = previous.filter((message) => message.id !== messageId)
    if (next.length === previous.length) return
    const order = liveMessageOrderByThreadId[threadId]
    if (order) liveMessageOrderByThreadId[threadId] = omitKey(order, messageId)
    optimisticUserMessagesByThreadId.value = next.length > 0
      ? {
          ...optimisticUserMessagesByThreadId.value,
          [threadId]: next,
        }
      : omitKey(optimisticUserMessagesByThreadId.value, threadId)
    bumpThreadProjectionRevision(threadId)
  }

  function retargetOptimisticSteerMessage(threadId: string, messageId: string, turnId: string): void {
    if (!threadId || !messageId || !turnId) return
    const previous = optimisticUserMessagesByThreadId.value[threadId]
    if (!previous) return
    const index = previous.findIndex(message => message.id === messageId)
    if (index < 0 || previous[index]?.turnId === turnId) return
    const next = previous.slice()
    next[index] = { ...next[index]!, turnId, clientId: messageId }
    optimisticUserMessagesByThreadId.value = { ...optimisticUserMessagesByThreadId.value, [threadId]: next }
    bumpThreadProjectionRevision(threadId)
  }

  function setLiveAgentMessagesForThread(threadId: string, nextMessages: UiMessage[]): void {
    const previous = liveAgentMessagesByThreadId[threadId] ?? []
    if (areMessageArraysEqual(previous, nextMessages)) return
    liveAgentMessagesByThreadId[threadId] = nextMessages
    bumpThreadProjectionRevision(threadId)
    pruneLiveMessageOrder(threadId)
  }

  function clearLiveAgentMessagesForThread(threadId: string): void {
    if (!threadId) return
    if (!(threadId in liveAgentMessagesByThreadId)) return
    delete liveAgentMessagesByThreadId[threadId]
    bumpThreadProjectionRevision(threadId)
    pruneLiveMessageOrder(threadId)
  }

  function setLiveFileChangeMessagesForThread(threadId: string, nextMessages: UiMessage[]): void {
    const previous = liveFileChangeMessagesByThreadId[threadId] ?? []
    if (areMessageArraysEqual(previous, nextMessages)) return
    liveFileChangeMessagesByThreadId[threadId] = nextMessages
    bumpThreadProjectionRevision(threadId)
    pruneLiveMessageOrder(threadId)
  }

  function setLivePlanMessagesForThread(threadId: string, nextMessages: UiMessage[]): void {
    const previous = livePlanMessagesByThreadId[threadId] ?? []
    if (areMessageArraysEqual(previous, nextMessages)) return
    livePlanMessagesByThreadId[threadId] = nextMessages
    bumpThreadProjectionRevision(threadId)
    saveLivePlanMessagesMap(livePlanMessagesByThreadId)
    pruneLiveMessageOrder(threadId)
  }

  function upsertLivePlanMessage(threadId: string, nextMessage: UiMessage): void {
    rememberLiveMessageOrder(threadId, messageOrderKey(nextMessage))
    const previous = livePlanMessagesByThreadId[threadId] ?? []
    const next = upsertMessage(previous, nextMessage)
    setLivePlanMessagesForThread(threadId, next)
  }

  function upsertLiveAgentMessage(threadId: string, nextMessage: UiMessage, started = false): void {
    rememberLiveMessageOrder(threadId, messageOrderKey(nextMessage))
    const previous = liveAgentMessagesByThreadId[threadId] ?? []
    const existing = previous.find((message) => sameTranscriptItem(message, nextMessage))
      ?? persistedMessagesByThreadId[threadId]?.find((message) => sameTranscriptItem(message, nextMessage))
    if (started && nextMessage.turnId) {
      const turn = turnStateKey(threadId, nextMessage.turnId)
      const offsets = replyReplayByTurn.get(turn) ?? new Map<string, number | null>()
      const repeated = offsets.has(nextMessage.id) && !nextMessage.text && existing?.text
      offsets.set(nextMessage.id, repeated ? 0 : null)
      replyReplayByTurn.set(turn, offsets)
    }
    const messageWithContext: UiMessage = {
      ...nextMessage,
      text: started && existing?.text ? joinStreamSuffix(nextMessage.text, existing.text)
        : nextMessage.messageType === 'agentMessage.live' ? nextMessage.text || existing?.text || '' : nextMessage.text,
      turnId: nextMessage.turnId || existing?.turnId,
      turnIndex: nextMessage.turnIndex ?? existing?.turnIndex,
      phase: nextMessage.phase ?? existing?.phase,
      sentAtIso: existing?.sentAtIso ?? nextMessage.sentAtIso,
    }
    const next = upsertMessage(previous, preserveToolResult(existing, messageWithContext))
    setLiveAgentMessagesForThread(threadId, next)
  }

  function upsertLiveFileChangeMessage(threadId: string, nextMessage: UiMessage): void {
    rememberLiveMessageOrder(threadId, messageOrderKey(nextMessage))
    const previous = liveFileChangeMessagesByThreadId[threadId] ?? []
    const next = upsertMessage(previous, nextMessage)
    setLiveFileChangeMessagesForThread(threadId, next)
  }

  function clearLivePlansForThread(threadId: string): void {
    if (!threadId) return
    if (!(threadId in livePlanMessagesByThreadId)) return
    delete livePlanMessagesByThreadId[threadId]
    bumpThreadProjectionRevision(threadId)
    saveLivePlanMessagesMap(livePlanMessagesByThreadId)
  }

  function clearLiveFileChangesForThread(threadId: string): void {
    if (!threadId) return
    if (!(threadId in liveFileChangeMessagesByThreadId)) return
    delete liveFileChangeMessagesByThreadId[threadId]
    bumpThreadProjectionRevision(threadId)
  }

  function clearLiveTurnDiffForThread(threadId: string): void {
    if (!threadId || !(threadId in liveTurnDiffByThreadId)) return
    delete liveTurnDiffByThreadId[threadId]
    bumpThreadProjectionRevision(threadId)
  }

  function upsertLiveTurnDiff(update: TurnDiffUpdate): void {
    const { threadId } = update
    const message = toTurnDiffMessage(update)
    rememberLiveMessageOrder(threadId, messageOrderKey(message))
    const previous = liveTurnDiffByThreadId[threadId] ?? []
    const next = upsertMessage(previous, message)
    if (next === previous) return
    liveTurnDiffByThreadId[threadId] = next
    bumpThreadProjectionRevision(threadId)
  }

  function clearCompletedTurnLiveState(threadId: string, options: { preservePendingRequest?: boolean } = {}): void {
    if (!threadId) return
    bumpThreadProjectionRevision(threadId)
    finishSteerTurn(threadId)
    if (steerConflict.value?.target.threadId === threadId) dismissSteerConflict()
    for (const key of earlyCommands.keys()) {
      if (key.startsWith(threadId + '\u0000')) earlyCommands.delete(key)
    }
    if (compactions.value[threadId]?.turnId) delete compactions.value[threadId]
    clearReasoningSummariesForThread(threadId)
    setSnapshotReasoningSummary(threadId, '', '')
    clearLivePlansForThread(threadId)
    clearLiveTurnDiffForThread(threadId)
    setTurnActivityForThread(threadId, null)
    if (liveCommandsByThreadId[threadId]) {
      delete liveCommandsByThreadId[threadId]
    }
    if (liveAgentMessagesByThreadId[threadId]) {
      delete liveAgentMessagesByThreadId[threadId]
    }
    if (liveFileChangeMessagesByThreadId[threadId]) {
      delete liveFileChangeMessagesByThreadId[threadId]
    }
    if (activeTurnIdByThreadId.value[threadId]) {
      delete activeTurnIdByThreadId.value[threadId]
    }
    delete activeTurnReasoningEffortByThreadId.value[threadId]
    delete activeTurnStartedAtMsByThreadId.value[threadId]
    if (liveMessageOrderByThreadId[threadId]) {
      delete liveMessageOrderByThreadId[threadId]
    }
    if (!options.preservePendingRequest) clearPendingTurnRequest(threadId)
  }

  function retainVisibleLiveMessages(threadId: string): void {
    const live = liveMessagesForThread(threadId)
    if (live.length === 0) return
    const previous = persistedMessagesByThreadId[threadId] ?? []
    const combined = mergeLiveMessagesIntoTranscript(threadId, previous, [], live)
    const parentId = threadContextById.value[threadId]?.parentThreadId || (threadId === selectedThreadId.value
      ? selectedThread.value?.parentThreadId : threadId === agentThreadId.value ? selectedThreadId.value : undefined)
    const indices = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    const settled = combined.map((message): UiMessage => {
      const turnIndex = message.turnId ? indices[message.turnId] : undefined
      if (turnIndex !== undefined && turnIndex !== message.turnIndex) message = { ...message, turnIndex }
      if (message.messageType === 'agentMessage.live') return { ...message, messageType: 'agentMessage' }
      if (message.messageType === 'plan.live') {
        return { ...message, messageType: 'plan', plan: message.plan && { ...message.plan, isStreaming: false } }
      }
      return message
    })
    const grouped = groupCollaborationMessages(settled, parentId)
    const summaries = Object.values(turnSummaryByThreadId.value[threadId] ?? {})
    setPersistedMessagesForThread(threadId, insertTurnSummaryMessages(grouped, summaries))
  }

  function normalizePlanStepStatus(value: unknown): UiPlanStep['status'] {
    if (value === 'completed') return 'completed'
    if (value === 'inProgress' || value === 'in_progress') return 'inProgress'
    return 'pending'
  }

  function normalizePlanPresentation(value: unknown): UiPlanPresentation | null {
    return value === 'inline' || value === 'dock' ? value : null
  }

  function resolveLivePlanPresentation(threadId: string, existingMessage?: UiMessage): UiPlanPresentation {
    const existingPresentation = normalizePlanPresentation(existingMessage?.plan?.presentation)
    if (existingPresentation) return existingPresentation

    const pendingMode = pendingTurnRequestByThreadId.value[threadId]?.collaborationMode
    if (pendingMode === 'plan') return 'inline'
    if (pendingMode === 'default') return 'dock'

    const selectedMode = readSelectedCollaborationMode(selectedCollaborationModeByContext.value, threadId)
    return selectedMode === 'plan' ? 'inline' : 'dock'
  }

  function buildPlanMessageText(plan: UiPlanData): string {
    const lines: string[] = []
    if (plan.explanation?.trim()) {
      lines.push(plan.explanation.trim())
    }
    for (const step of plan.steps) {
      const marker = step.status === 'completed' ? 'x' : step.status === 'inProgress' ? '~' : ' '
      lines.push(`- [${marker}] ${step.step}`)
    }
    return lines.join('\n').trim()
  }

  function readPlanUpdate(notification: RpcNotification): { threadId: string; message: UiMessage } | null {
    if (notification.method !== 'turn/plan/updated') return null
    const params = asRecord(notification.params)
    const threadId = extractThreadIdFromNotification(notification)
    const turnId = readString(params?.turnId) || readString(params?.turn_id)
    const rawSteps = Array.isArray(params?.plan) ? params?.plan : []
    const steps: UiPlanStep[] = rawSteps
      .map((row) => asRecord(row))
      .map((row) => ({
        step: readString(row?.step),
        status: normalizePlanStepStatus(row?.status),
      }))
      .filter((row) => row.step.length > 0)

    if (!threadId || !turnId) return null
    const planId = `${turnId}:plan`
    if ((livePlanMessagesByThreadId[threadId] ?? []).some((message) => message.id === planId && message.messageType === 'plan')) {
      return null
    }

    const explanation = readString(params?.explanation).trim()
    const plan: UiPlanData = {
      explanation: explanation || undefined,
      steps,
      isStreaming: true,
      presentation: resolveLivePlanPresentation(threadId),
    }

    return {
      threadId,
      message: {
        id: planId,
        turnId,
        role: 'assistant',
        text: buildPlanMessageText(plan),
        messageType: 'plan.live',
        plan,
      },
    }
  }

  function readPlanDelta(notification: RpcNotification): { threadId: string; message: UiMessage } | null {
    if (notification.method !== 'item/plan/delta') return null
    const params = asRecord(notification.params)
    const threadId = extractThreadIdFromNotification(notification)
    const turnId = readString(params?.turnId) || readString(params?.turn_id)
    const delta = readString(params?.delta)
    if (!threadId || !turnId || !delta) return null

    const messageId = `${turnId}:plan`
    const existing = (livePlanMessagesByThreadId[threadId] ?? []).find((message) => message.id === messageId)
    if (existing?.messageType === 'plan') return null
    const nextText = `${existing?.text ?? ''}${delta}`
    const nextPlan: UiPlanData | undefined = existing?.plan
      ? { ...existing.plan, isStreaming: true, presentation: resolveLivePlanPresentation(threadId, existing) }
      : { steps: [], isStreaming: true, presentation: resolveLivePlanPresentation(threadId) }

    return {
      threadId,
      message: {
        id: messageId,
        turnId,
        role: 'assistant',
        text: nextText,
        messageType: 'plan.live',
        plan: nextPlan,
      },
    }
  }

  /**
   * The completed plan item is authoritative. Its text can differ from the
   * concatenation of item/plan/delta notifications, so replace the streamed
   * plan with the normalized item rather than appending another card.
   */
  function readPlanCompleted(notification: RpcNotification): { threadId: string; message: UiMessage } | null {
    if (notification.method !== 'item/completed') return null
    const params = asRecord(notification.params)
    const item = asRecord(params?.item)
    if (!item || item.type !== 'plan') return null

    const threadId = extractThreadIdFromNotification(notification)
    const turnId = readString(params?.turnId) || readString(params?.turn_id)
    if (!threadId || !turnId) return null

    const normalized = normalizeThreadItemV2(item as unknown as ThreadItem)[0]
    if (!normalized || normalized.messageType !== 'plan') return null

    const existing = (livePlanMessagesByThreadId[threadId] ?? [])
      .find((message) => message.id === `${turnId}:plan`)
    const presentation = resolveLivePlanPresentation(threadId, existing)
    return {
      threadId,
      message: {
        ...normalized,
        id: `${turnId}:plan`,
        messageType: 'plan',
        turnId,
        ...(normalized.plan
          ? { plan: { ...normalized.plan, isStreaming: false, presentation } }
          : {}),
      },
    }
  }

  function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  }

  function readString(value: unknown): string {
    return typeof value === 'string' ? value : ''
  }

  function readNumber(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  }

  function getRateLimitSnapshotKey(snapshot: UiRateLimitSnapshot): string {
    return snapshot.limitId?.trim() || snapshot.limitName?.trim() || '__default__'
  }

  function normalizeRateLimitWindow(value: unknown): UiRateLimitSnapshot['primary'] {
    const record = asRecord(value)
    if (!record) return null

    const windowValue = readNumber(record.windowDurationMins)
    return {
      usedPercent: clamp(readNumber(record.usedPercent) ?? 0, 0, 100),
      windowDurationMins: windowValue,
      windowMinutes: windowValue,
      resetsAt: readNumber(record.resetsAt),
    }
  }

  function normalizeRateLimitSnapshot(value: unknown): UiRateLimitSnapshot | null {
    const record = asRecord(value)
    if (!record) return null

    const credits = asRecord(record.credits)
    return {
      limitId: readString(record.limitId) || null,
      limitName: readString(record.limitName) || null,
      primary: normalizeRateLimitWindow(record.primary),
      secondary: normalizeRateLimitWindow(record.secondary),
      credits: credits
        ? {
            hasCredits: credits.hasCredits === true,
            unlimited: credits.unlimited === true,
            balance: readString(credits.balance) || null,
          }
        : null,
      planType: readString(record.planType) || null,
    }
  }

  function normalizeRateLimitSnapshotsPayload(value: unknown): UiRateLimitSnapshot[] {
    const record = asRecord(value)
    if (!record) return []

    const next: UiRateLimitSnapshot[] = []
    const seen = new Set<string>()
    const pushSnapshot = (snapshot: UiRateLimitSnapshot | null): void => {
      if (!snapshot) return
      const key = getRateLimitSnapshotKey(snapshot)
      if (seen.has(key)) return
      seen.add(key)
      next.push(snapshot)
    }

    pushSnapshot(normalizeRateLimitSnapshot(record.rateLimits))

    const byLimitId = asRecord(record.rateLimitsByLimitId)
    if (byLimitId) {
      for (const snapshot of Object.values(byLimitId)) {
        pushSnapshot(normalizeRateLimitSnapshot(snapshot))
      }
    }

    return next
  }

  function normalizeTokenUsageBreakdown(value: unknown): UiTokenUsageBreakdown | null {
    const record = asRecord(value)
    if (!record) return null

    const totalTokens = readNumber(record.totalTokens ?? record.total_tokens)
    const inputTokens = readNumber(record.inputTokens ?? record.input_tokens)
    const cachedInputTokens = readNumber(record.cachedInputTokens ?? record.cached_input_tokens)
    const outputTokens = readNumber(record.outputTokens ?? record.output_tokens)
    const reasoningOutputTokens = readNumber(record.reasoningOutputTokens ?? record.reasoning_output_tokens)
    if (
      totalTokens === null ||
      inputTokens === null ||
      cachedInputTokens === null ||
      outputTokens === null ||
      reasoningOutputTokens === null
    ) {
      return null
    }

    return {
      totalTokens,
      inputTokens,
      cachedInputTokens,
      outputTokens,
      reasoningOutputTokens,
    }
  }

  function normalizeThreadTokenUsage(value: unknown): UiThreadTokenUsage | null {
    const record = asRecord(value)
    if (!record) return null

    const total = normalizeTokenUsageBreakdown(record.total)
    const last = normalizeTokenUsageBreakdown(record.last)
    if (!total || !last) return null

    const modelContextWindow = readNumber(record.modelContextWindow ?? record.model_context_window)
    const currentContextTokens = last.totalTokens
    const remainingContextTokens = typeof modelContextWindow === 'number'
      ? Math.max(modelContextWindow - currentContextTokens, 0)
      : null
    const remainingContextPercent = typeof modelContextWindow === 'number' && modelContextWindow > 0
      ? clamp(Math.round((remainingContextTokens ?? 0) / modelContextWindow * 100), 0, 100)
      : null

    return {
      total,
      last,
      modelContextWindow,
      currentContextTokens,
      remainingContextTokens,
      remainingContextPercent,
    }
  }

  function readThreadTokenUsageUpdate(notification: RpcNotification): { threadId: string; usage: UiThreadTokenUsage } | null {
    if (notification.method !== 'thread/tokenUsage/updated') return null
    const params = asRecord(notification.params)
    const threadId = extractThreadIdFromNotification(notification)
    const usage = normalizeThreadTokenUsage(params?.tokenUsage ?? params?.token_usage)
    if (!threadId || !usage) return null
    return { threadId, usage }
  }

  function extractThreadIdFromNotification(notification: RpcNotification): string {
    const params = asRecord(notification.params)
    if (!params) return ''

    const directThreadId = readString(params.threadId)
    if (directThreadId) return directThreadId
    const snakeThreadId = readString(params.thread_id)
    if (snakeThreadId) return snakeThreadId

    const conversationId = readString(params.conversationId)
    if (conversationId) return conversationId
    const snakeConversationId = readString(params.conversation_id)
    if (snakeConversationId) return snakeConversationId

    const thread = asRecord(params.thread)
    const nestedThreadId = readString(thread?.id)
    if (nestedThreadId) return nestedThreadId

    const turn = asRecord(params.turn)
    const turnThreadId = readString(turn?.threadId)
    if (turnThreadId) return turnThreadId
    const turnSnakeThreadId = readString(turn?.thread_id)
    if (turnSnakeThreadId) return turnSnakeThreadId

    return ''
  }

  function readTurnErrorState(notification: RpcNotification): UiTurnError | null {
    if (notification.method !== 'turn/completed') return null
    const params = asRecord(notification.params)
    const turn = asRecord(params?.turn)
    if (!turn || (turn.status !== 'failed' && turn.status !== 'errored')) return null
    const turnId = readString(turn.id) || readString(params?.turnId)
    return normalizeTurnError(turn.error, { turnId, willRetry: false })
  }

  function readExplicitErrorTurnId(notification: RpcNotification): string {
    const params = asRecord(notification.params)
    return readString(params?.turnId).trim() || readString(params?.turn_id).trim()
      || readString(asRecord(params?.turn)?.id).trim() || readString(asRecord(params?.error)?.turnId).trim()
  }

  function readNotificationErrorState(notification: RpcNotification): UiTurnError | null {
    if (notification.method !== 'error') return null
    const params = asRecord(notification.params)
    const turnId = readExplicitErrorTurnId(notification)
      || activeTurnIdByThreadId.value[extractThreadIdFromNotification(notification)] || undefined
    const payload = params?.error ?? {
      message: params?.message,
      codexErrorInfo: params?.codexErrorInfo,
      additionalDetails: params?.additionalDetails,
      itemId: params?.itemId,
    }
    return normalizeTurnError(payload, {
      turnId,
      itemId: readString(params?.itemId),
      willRetry: params?.willRetry === true,
    })
  }

  function normalizeServerRequest(params: unknown): UiServerRequest | null {
    const row = asRecord(params)
    if (!row) return null

    const id = row.id
    const rawMethod = readString(row.method)
    const requestParams = row.params
    if (typeof id !== 'number' || !Number.isInteger(id) || !rawMethod) {
      return null
    }

    const requestParamRecord = asRecord(requestParams)
    const method = normalizePendingServerRequestMethod(rawMethod, requestParamRecord)
    const threadId = (
      readString(requestParamRecord?.threadId) ||
      readString(requestParamRecord?.thread_id) ||
      readString(requestParamRecord?.conversationId) ||
      readString(requestParamRecord?.conversation_id) ||
      GLOBAL_SERVER_REQUEST_SCOPE
    )
    const turnId = readString(requestParamRecord?.turnId) || readString(requestParamRecord?.turn_id)
    const itemId = (
      readString(requestParamRecord?.itemId) ||
      readString(requestParamRecord?.item_id) ||
      readString(requestParamRecord?.callId) ||
      readString(requestParamRecord?.call_id)
    )
    const receivedAtIso = readString(row.receivedAtIso) || new Date().toISOString()

    return {
      id,
      runtimeId: readString(row.runtimeId) || undefined,
      method,
      threadId,
      turnId,
      itemId,
      receivedAtIso,
      params: requestParams ?? null,
    }
  }

  function normalizePendingServerRequestMethod(
    method: string,
    params: Record<string, unknown> | null,
  ): string {
    const normalized = method.trim()
    if (!normalized) return normalized

    if (
      normalized === 'item/commandExecution/requestApproval' ||
      normalized === 'execCommandApproval' ||
      normalized === 'exec_approval_request' ||
      looksLikeExecApprovalRequest(params)
    ) {
      return 'item/commandExecution/requestApproval'
    }

    if (
      normalized === 'item/fileChange/requestApproval' ||
      normalized === 'applyPatchApproval' ||
      normalized === 'apply_patch_approval_request' ||
      looksLikePatchApprovalRequest(params)
    ) {
      return 'item/fileChange/requestApproval'
    }

    if (
      normalized === 'item/tool/requestUserInput' ||
      normalized === 'request_user_input' ||
      looksLikeToolUserInputRequest(params)
    ) {
      return 'item/tool/requestUserInput'
    }

    if (
      normalized === 'mcpServer/elicitation/request' ||
      normalized === 'elicitation_request' ||
      looksLikeMcpServerElicitationRequest(params)
    ) {
      return 'mcpServer/elicitation/request'
    }

    if (normalized === 'item/permissions/requestApproval' || looksLikePermissionsApprovalRequest(params)) {
      return 'item/permissions/requestApproval'
    }

    if (
      normalized === 'item/tool/call' ||
      normalized === 'dynamic_tool_call_request' ||
      looksLikeToolCallRequest(params)
    ) {
      return 'item/tool/call'
    }

    return normalized
  }

  function looksLikeExecApprovalRequest(params: Record<string, unknown> | null): boolean {
    if (!params) return false
    const command = params.command
    if (Array.isArray(command) && command.some((part) => typeof part === 'string' && part.trim().length > 0)) {
      return true
    }
    if (typeof command === 'string' && command.trim().length > 0) {
      return true
    }
    return Array.isArray(params.commandActions)
  }

  function looksLikePatchApprovalRequest(params: Record<string, unknown> | null): boolean {
    if (!params) return false
    if (typeof params.grantRoot === 'string' && params.grantRoot.trim().length > 0) return true
    if (typeof params.grant_root === 'string' && params.grant_root.trim().length > 0) return true
    if (asRecord(params.fileChanges)) return true
    return asRecord(params.changes) !== null
  }

  function looksLikeToolUserInputRequest(params: Record<string, unknown> | null): boolean {
    return Boolean(params && Array.isArray(params.questions))
  }

  function looksLikeToolCallRequest(params: Record<string, unknown> | null): boolean {
    if (!params) return false
    return (
      typeof params.toolName === 'string' ||
      typeof params.tool_name === 'string' ||
      typeof params.name === 'string' ||
      Array.isArray(params.arguments)
    )
  }

  function looksLikeMcpServerElicitationRequest(params: Record<string, unknown> | null): boolean {
    if (!params) return false
    const mode = readString(params.mode)
    return (
      typeof params.serverName === 'string' &&
      typeof params.threadId === 'string' &&
      typeof params.message === 'string' &&
      (mode === 'form' || mode === 'url')
    )
  }

  function looksLikePermissionsApprovalRequest(params: Record<string, unknown> | null): boolean {
    if (!params) return false
    return (
      typeof params.threadId === 'string' &&
      typeof params.turnId === 'string' &&
      typeof params.itemId === 'string' &&
      asRecord(params.permissions) !== null
    )
  }

  function readToolRequestUserInputQuestionIds(request: UiServerRequest): string[] {
    if (request.method !== 'item/tool/requestUserInput') return []
    const params = asRecord(request.params)
    const questions = Array.isArray(params?.questions) ? params.questions : []
    const questionIds: string[] = []

    for (const row of questions) {
      const question = asRecord(row)
      const id = readString(question?.id).trim()
      if (id) {
        questionIds.push(id)
      }
    }

    return questionIds
  }

  function upsertPendingServerRequest(request: UiServerRequest): void {
    pendingRequestsRevision += 1
    if (pendingRequestSnapshotInFlight) pendingRequestSnapshotOverlay.set(String(request.id), request)
    const threadId = request.threadId || GLOBAL_SERVER_REQUEST_SCOPE
    const current = pendingServerRequestsByThreadId.value[threadId] ?? []
    const index = current.findIndex((row) => row.id === request.id)
    const nextRows = [...current]
    if (index >= 0) {
      nextRows.splice(index, 1, request)
    } else {
      nextRows.push(request)
    }

    pendingServerRequestsByThreadId.value = {
      ...pendingServerRequestsByThreadId.value,
      [threadId]: nextRows.sort((first, second) => first.receivedAtIso.localeCompare(second.receivedAtIso)),
    }
    refreshThreadFlags(threadId)
  }

  function removePendingServerRequestById(requestId: number | string): void {
    pendingRequestsRevision += 1
    const normalizedRequestId = String(requestId)
    if (pendingRequestSnapshotInFlight) pendingRequestSnapshotOverlay.set(normalizedRequestId, null)
    const next: Record<string, UiServerRequest[]> = {}
    const changed: string[] = []
    for (const [threadId, requests] of Object.entries(pendingServerRequestsByThreadId.value)) {
      const filtered = requests.filter((request) => String(request.id) !== normalizedRequestId)
      if (filtered.length !== requests.length) changed.push(threadId)
      if (filtered.length > 0) {
        next[threadId] = filtered
      }
    }
    if (!changed.length) return
    pendingServerRequestsByThreadId.value = next
    refreshThreadFlags(...changed)
  }

  function replacePendingServerRequests(requests: UiServerRequest[]): void {
    const next: Record<string, UiServerRequest[]> = {}
    for (const request of requests) {
      const threadId = request.threadId || GLOBAL_SERVER_REQUEST_SCOPE
      const current = next[threadId] ?? []
      current.push(request)
      next[threadId] = current
    }

    for (const rows of Object.values(next)) {
      rows.sort((first, second) => first.receivedAtIso.localeCompare(second.receivedAtIso))
    }

    const affected = new Set([...Object.keys(pendingServerRequestsByThreadId.value), ...Object.keys(next)])
    pendingServerRequestsByThreadId.value = next
    refreshThreadFlags(...affected)
  }

  function applyPendingRequestSnapshotOverlay(requests: UiServerRequest[]): UiServerRequest[] {
    const byId = new Map(requests.map((request) => [String(request.id), request]))
    for (const [id, request] of pendingRequestSnapshotOverlay) {
      if (request) byId.set(id, request)
      else byId.delete(id)
    }
    return [...byId.values()]
  }

  function handleServerRequestNotification(notification: RpcNotification): boolean {
    if (notification.method === 'server/request') {
      const request = normalizeServerRequest(notification.params)
      if (!request) return true
      upsertPendingServerRequest(request)
      return true
    }

    if (notification.method === 'server/request/resolved' || notification.method === 'serverRequest/resolved') {
      const row = asRecord(notification.params)
      const id = row?.requestId ?? row?.id
      if ((typeof id === 'number' && Number.isInteger(id)) || typeof id === 'string') {
        removePendingServerRequestById(id)
      }
      return true
    }

    return false
  }

  function sanitizeDisplayText(value: string): string {
    return value.replace(/\s+/gu, ' ').trim()
  }

  function reasoningSummaryKey(threadId: string, turnId: string, itemId: string, summaryIndex: number): string {
    return [threadId, turnId, itemId, String(summaryIndex)].join('\u0000')
  }

  function clearReasoningSummariesForThread(threadId: string): void {
    const prefix = `${threadId}\u0000`
    for (const key of reasoningSummaryTextByKey.keys()) {
      if (key.startsWith(prefix)) reasoningSummaryTextByKey.delete(key)
    }
    for (const key of latestReasoningSummaryByTurn.keys()) {
      if (key.startsWith(prefix)) latestReasoningSummaryByTurn.delete(key)
    }
    for (const key of latestReasoningSummaryIndexByTurn.keys()) {
      if (key.startsWith(prefix)) latestReasoningSummaryIndexByTurn.delete(key)
    }
    for (const key of latestReasoningSummaryItemByTurn.keys()) {
      if (key.startsWith(prefix)) latestReasoningSummaryItemByTurn.delete(key)
    }
  }

  function clearReasoningSummaryItem(threadId: string, params: Record<string, unknown> | null): boolean {
    if (!params) return false
    const itemId = readString(params.itemId) || readString(asRecord(params.item)?.id)
    const turnId = readString(params.turnId) || readString(params.turn_id) || activeTurnIdByThreadId.value[threadId] || ''
    if (!itemId) return false
    const prefix = reasoningSummaryKey(threadId, turnId, itemId, 0).slice(0, -1)
    for (const key of reasoningSummaryTextByKey.keys()) {
      if (key.startsWith(prefix)) reasoningSummaryTextByKey.delete(key)
    }
    const turnKey = `${threadId}\u0000${turnId}`
    if (latestReasoningSummaryItemByTurn.get(turnKey) === itemId) {
      latestReasoningSummaryByTurn.delete(turnKey)
      latestReasoningSummaryIndexByTurn.delete(turnKey)
      latestReasoningSummaryItemByTurn.set(turnKey, CLOSED_REASONING_ITEM)
      return true
    }
    return false
  }

  function reasoningSummaryIndex(params: Record<string, unknown>): number {
    return Math.max(0, Math.trunc(readNumber(params.summaryIndex) ?? readNumber(params.summary_index) ?? 0))
  }

  function appendPublicReasoningSummary(
    threadId: string,
    params: Record<string, unknown>,
  ): string {
    const delta = readString(params.delta)
    const itemId = readString(params.itemId) || 'reasoning'
    const turnId = readString(params.turnId) || readString(params.turn_id) || activeTurnIdByThreadId.value[threadId] || ''
    const turnKey = `${threadId}\u0000${turnId}`
    if (!delta) return latestReasoningSummaryByTurn.get(turnKey) ?? ''
    const previousItemId = latestReasoningSummaryItemByTurn.get(turnKey)
    if (previousItemId && previousItemId !== itemId) {
      return latestReasoningSummaryByTurn.get(turnKey) ?? ''
    }
    const summaryIndex = reasoningSummaryIndex(params)
    const key = reasoningSummaryKey(threadId, turnId, itemId, summaryIndex)
    const accumulated = `${reasoningSummaryTextByKey.get(key) ?? ''}${delta}`
    reasoningSummaryTextByKey.set(key, accumulated)

    const previousIndex = latestReasoningSummaryIndexByTurn.get(turnKey)
    if (previousIndex === undefined || summaryIndex >= previousIndex) {
      latestReasoningSummaryItemByTurn.set(turnKey, itemId)
      latestReasoningSummaryIndexByTurn.set(turnKey, summaryIndex)
      const summary = publicReasoningSummary(accumulated)
      if (summary) latestReasoningSummaryByTurn.set(turnKey, summary)
    }
    return latestReasoningSummaryByTurn.get(turnKey) ?? publicReasoningSummary(accumulated)
  }

  function activateReasoningSummaryItem(threadId: string, params: Record<string, unknown> | null): void {
    const item = asRecord(params?.item)
    const itemId = readString(item?.id)
    const turnId = readString(params?.turnId) || readString(params?.turn_id) || activeTurnIdByThreadId.value[threadId] || ''
    if (!itemId || !turnId) return
    const turnKey = `${threadId}\u0000${turnId}`
    if (latestReasoningSummaryItemByTurn.get(turnKey) === itemId) return
    const prefix = `${threadId}\u0000${turnId}\u0000`
    for (const key of reasoningSummaryTextByKey.keys()) {
      if (key.startsWith(prefix)) reasoningSummaryTextByKey.delete(key)
    }
    latestReasoningSummaryItemByTurn.set(turnKey, itemId)
    latestReasoningSummaryIndexByTurn.delete(turnKey)
    latestReasoningSummaryByTurn.delete(turnKey)
  }

  function closeReasoningSummariesForTurn(threadId: string, turnId: string): void {
    if (!threadId || !turnId) return
    const turnKey = `${threadId}\u0000${turnId}`
    if (latestReasoningSummaryItemByTurn.get(turnKey) === CLOSED_REASONING_ITEM) return
    const prefix = `${threadId}\u0000${turnId}\u0000`
    for (const key of reasoningSummaryTextByKey.keys()) {
      if (key.startsWith(prefix)) reasoningSummaryTextByKey.delete(key)
    }
    latestReasoningSummaryByTurn.delete(turnKey)
    latestReasoningSummaryIndexByTurn.delete(turnKey)
    latestReasoningSummaryItemByTurn.set(turnKey, CLOSED_REASONING_ITEM)
  }

  function readTurnActivity(notification: RpcNotification): { threadId: string; activity: TurnActivityState } | null {
    const threadId = extractThreadIdFromNotification(notification)
    if (!threadId) return null

    if (notification.method === 'hook/started' || notification.method === 'hook/completed') {
      const params = asRecord(notification.params)
      const run = asRecord(params?.run)
      const details = [
        readString(run?.eventName),
        readString(run?.handlerType),
        readString(run?.statusMessage),
      ].filter((value) => value.length > 0)
      return {
        threadId,
        activity: {
          label: notification.method === 'hook/started' ? 'Running hook' : 'Hook completed',
          details,
        },
      }
    }

    if (notification.method === 'model/rerouted') {
      const params = asRecord(notification.params)
      const fromModel = readString(params?.fromModel)
      const toModel = readString(params?.toModel)
      const reason = readString(params?.reason)
      return {
        threadId,
        activity: {
          label: 'Model rerouted',
          details: [fromModel && toModel ? `${fromModel} → ${toModel}` : '', reason].filter(Boolean),
        },
      }
    }

    if (notification.method === 'model/safetyBuffering/updated') {
      const params = asRecord(notification.params)
      if (params?.showBufferingUi !== true) return null
      const reasons = Array.isArray(params?.reasons)
        ? params.reasons.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        : []
      const useCases = Array.isArray(params?.useCases)
        ? params.useCases.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        : []
      return {
        threadId,
        activity: { label: 'Safety buffering', details: [...reasons, ...useCases] },
      }
    }

    if (notification.method === 'model/verification') {
      const params = asRecord(notification.params)
      const verifications = Array.isArray(params?.verifications)
        ? params.verifications.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        : []
      return { threadId, activity: { label: 'Verifying model', details: verifications } }
    }

    if (notification.method === 'turn/started') {
      clearReasoningSummariesForThread(threadId)
      setTurnActivityForThread(threadId, null)
      return {
        threadId,
        activity: {
          label: 'Thinking',
          details: [],
        },
      }
    }

    if (notification.method === 'item/started') {
      const params = asRecord(notification.params)
      const item = asRecord(params?.item)
      const itemType = readString(item?.type).toLowerCase()
      if (itemType === 'reasoning') {
        activateReasoningSummaryItem(threadId, params)
        return {
          threadId,
          activity: {
            label: 'Thinking',
            details: [],
          },
        }
      }
      const generatingImage = isImageGenerationItem(item)
      if (generatingImage || ['agentmessage', 'commandexecution', 'filechange', 'mcptoolcall', 'dynamictoolcall', 'websearch'].includes(itemType)) {
        closeReasoningSummariesForTurn(
          threadId,
          readString(params?.turnId) || readString(params?.turn_id) || activeTurnIdByThreadId.value[threadId] || '',
        )
        setSnapshotReasoningSummary(threadId, '', '')
      }
      if (itemType === 'agentmessage') {
        return {
          threadId,
          activity: {
            label: 'Writing response',
            details: [],
          },
        }
      }
      if (itemType === 'commandexecution') {
        const cmd = readString(item?.command)
        return {
          threadId,
          activity: {
            label: 'Running command',
            details: cmd ? [cmd] : [],
          },
        }
      }
      if (generatingImage || itemType === 'mcptoolcall' || itemType === 'dynamictoolcall' || itemType === 'websearch') {
        const label = itemType === 'websearch' ? webActivityStatus(asRecord(item?.action)?.type) : 'Calling tool'
        return { threadId, activity: { label, details: [], replaceDetails: true } }
      }
      if (itemType === 'filechange') {
        const changes = Array.isArray(item?.changes) ? item.changes : []
        const firstChange = changes[0] as Record<string, unknown> | undefined
        const path = readString(firstChange?.path)
        return {
          threadId,
          activity: {
            label: 'Applying changes',
            details: path ? [path] : [],
          },
        }
      }
    }

    if (notification.method === 'item/commandExecution/outputDelta') {
      return {
        threadId,
        activity: {
          label: 'Running command',
          details: [],
        },
      }
    }

    if (notification.method === 'item/fileChange/outputDelta') {
      return {
        threadId,
        activity: {
          label: 'Applying changes',
          details: [],
        },
      }
    }

    if (notification.method === 'item/mcpToolCall/progress') {
      const params = asRecord(notification.params)
      // An image row owns its progress. A duplicate overlay would linger
      // after completion because MCP sends no separate progress-end event.
      if (richToolForNotification(threadId, notification, readString(params?.itemId))?.messageType === 'imageGeneration') return null
      const message = readString(params?.message)
      return {
        threadId,
        activity: {
          label: 'Running MCP tool',
          details: message ? [message] : [],
        },
      }
    }

    if (notification.method === 'item/reasoning/summaryTextDelta' || notification.method === 'item/reasoning/summaryPartAdded') {
      const params = asRecord(notification.params)
      if (!params) return null
      const activeTurnId = activeTurnIdByThreadId.value[threadId]
      const turnId = readString(params.turnId) || readString(params.turn_id) || activeTurnId || ''
      const turnKey = `${threadId}\u0000${turnId}`
      if (latestReasoningSummaryItemByTurn.get(turnKey) === CLOSED_REASONING_ITEM) return null
      const summary = notification.method === 'item/reasoning/summaryTextDelta'
        ? appendPublicReasoningSummary(threadId, params)
        : latestReasoningSummaryByTurn.get(turnKey)
      return { threadId, activity: { label: summary || 'Thinking', details: [], replaceDetails: true } }
    }

    if (notification.method === 'item/agentMessage/delta') {
      const params = asRecord(notification.params)
      closeReasoningSummariesForTurn(
        threadId,
        readString(params?.turnId) || readString(params?.turn_id) || activeTurnIdByThreadId.value[threadId] || '',
      )
      return {
        threadId,
        activity: {
          label: 'Writing response',
          details: [],
        },
      }
    }

    return null
  }

  function readThreadStatusChanged(notification: RpcNotification): { threadId: string; status: UiThreadRuntimeStatus; inProgress: boolean } | null {
    if (notification.method !== 'thread/status/changed' && notification.method !== 'codes/thread/activity') return null
    const params = asRecord(notification.params)
    const threadId = readString(params?.threadId)
    const status = normalizeThreadStatus(params?.status)
    // notLoaded describes ownership or availability, not an idle turn. Preserve
    // the last known progress state and let thread/read reconcile it.
    if (!threadId || !status || status === 'notLoaded') return null
    if (status === 'idle') {
      const previous = threadRuntimeById.value[threadId]
      // An idle notification can follow turn/completed (including a failure).
      // Without a new turn it adds no information about that turn's outcome.
      return { threadId, status: isThreadRunning(previous) ? 'ready' : previous ?? 'idle', inProgress: false }
    }
    return { threadId, status, inProgress: isThreadRunning(status) }
  }

  function applyThreadReadStateChanged(notification: RpcNotification): boolean {
    if (notification.method !== 'thread/readState/changed') return false
    const params = asRecord(notification.params)
    const threadId = readString(params?.threadId)
    const readState = normalizeThreadReadState(params?.readState)
    if (!threadId || !readState) return true
    receipts.replace(threadId, readState)
    refreshThreadFlags(threadId)
    return true
  }

  function readTurnStartedInfo(notification: RpcNotification): TurnStartedInfo | null {
    if (notification.method !== 'turn/started') {
      return null
    }

    const params = asRecord(notification.params)
    if (!params) return null
    const threadId = extractThreadIdFromNotification(notification)
    if (!threadId) return null

    const turnPayload = asRecord(params.turn)
    const turnId =
      readString(turnPayload?.id).trim() ||
      readString(params.turnId).trim() ||
      readString(params.turn_id).trim() ||
      `${threadId}:unknown`
    if (!turnId) return null

    const startedAtMs =
      readTimestampMs(turnPayload?.startedAt) ??
      readTimestampMs(params.startedAt) ??
      parseIsoTimestamp(notification.atIso) ??
      Date.now()
    const settings = asRecord(asRecord(turnPayload?.collaborationMode)?.settings)
    const reasoningEffort = normalizeReasoningEffort(
      turnPayload?.reasoningEffort ?? turnPayload?.effort ?? params.reasoningEffort ?? params.effort ?? settings?.reasoningEffort ?? settings?.reasoning_effort,
    )

    return {
      threadId,
      turnId,
      startedAtMs,
      reasoningEffort,
    }
  }

  function readTurnCompletedInfo(notification: RpcNotification): TurnCompletedInfo | null {
    if (notification.method !== 'turn/completed') {
      return null
    }

    const params = asRecord(notification.params)
    if (!params) return null
    const threadId = extractThreadIdFromNotification(notification)
    if (!threadId) return null

    const turnPayload = asRecord(params.turn)
    const turnId =
      readString(turnPayload?.id).trim() ||
      readString(params.turnId).trim() ||
      readString(params.turn_id).trim() ||
      `${threadId}:unknown`
    if (!turnId) return null

    const reportedEnd = readTimestampMs(turnPayload?.completedAt) ?? readTimestampMs(params.completedAt)
    const completedAtMs = reportedEnd ?? parseIsoTimestamp(notification.atIso) ?? Date.now()

    const startedAtMs =
      readTimestampMs(turnPayload?.startedAt) ??
      readTimestampMs(params.startedAt) ??
      undefined
    const status = readString(turnPayload?.status) || readString(params.status)

    return {
      threadId,
      turnId,
      completedAtMs,
      startedAtMs,
      confirmedSuccess: status === 'completed' && reportedEnd !== null && startedAtMs !== undefined && reportedEnd >= startedAtMs,
      cancelled: !!status && status !== 'completed',
      failed: status === 'failed',
      interrupted: status === 'interrupted' || status === 'aborted',
    }
  }

  function inferNextTurnIndex(threadId: string): number {
    const persisted = persistedMessagesByThreadId[threadId] ?? []
    let maxTurnIndex = -1
    for (const index of Object.values(turnIndexByTurnIdByThreadId.value[threadId] ?? {})) {
      maxTurnIndex = Math.max(maxTurnIndex, index)
    }
    for (const message of persisted) {
      if (typeof message.turnIndex === 'number' && Number.isFinite(message.turnIndex)) {
        maxTurnIndex = Math.max(maxTurnIndex, message.turnIndex)
      }
    }
    return maxTurnIndex + 1
  }

  function setTurnIndexForThread(threadId: string, turnId: string, turnIndex: number): void {
    if (!threadId || !turnId || !Number.isInteger(turnIndex) || turnIndex < 0) return
    const previous = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    if (previous[turnId] === turnIndex) return
    turnIndexByTurnIdByThreadId.value[threadId] = {
      ...previous,
      [turnId]: turnIndex,
    }
    bumpThreadProjectionRevision(threadId)
  }

  function replaceTurnIndexLookupForThread(threadId: string, nextLookup: Record<string, number>): void {
    const previous = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    const previousEntries = Object.entries(previous)
    const nextEntries = Object.entries(nextLookup)
    if (
      previousEntries.length === nextEntries.length
      && previousEntries.every(([turnId, turnIndex]) => nextLookup[turnId] === turnIndex)
    ) {
      return
    }

    turnIndexByTurnIdByThreadId.value[threadId] = { ...nextLookup }
    bumpThreadProjectionRevision(threadId)
  }

  function reconcileTurnIndices(messages: UiMessage[], indices: Record<string, number>, previousIndices?: Record<string, number>): UiMessage[] {
    const next: UiMessage[] = []
    for (const message of messages) {
      const turnId = message.turnId
      const turnIndex = turnId ? indices[turnId] : undefined
      if (turnId && turnIndex === undefined && previousIndices?.[turnId] !== undefined) continue
      next.push(turnIndex !== undefined && turnIndex !== message.turnIndex ? { ...message, turnIndex } : message)
    }
    return areMessageArraysEqual(messages, next) ? messages : next
  }

  function rebindLiveTurnIndices(threadId: string, previousIndices?: Record<string, number>): void {
    const indices = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    for (const source of liveMessageSources) {
      const current = source[threadId]
      if (!current?.length) continue
      const next = reconcileTurnIndices(current, indices, previousIndices)
      if (next === current) continue
      source[threadId] = next
      if (source === livePlanMessagesByThreadId) saveLivePlanMessagesMap(source)
    }
  }

  function readAgentMessageDelta(notification: RpcNotification): {
    messageId: string
    delta: string
    threadId: string
    turnId: string
    turnIndex?: number
    phase?: string
  } | null {
    const params = asRecord(notification.params)
    if (!params) return null

    // Канонический live-канал агентского текста.
    if (notification.method === 'item/agentMessage/delta') {
      const messageId = readString(params.itemId)
      const delta = readString(params.delta)
      if (!messageId || !delta) return null
      const threadId = extractThreadIdFromNotification(notification)
      const turnId = readString(params.turnId)
        || readString(params.turn_id)
        || (threadId ? activeTurnIdByThreadId.value[threadId] ?? '' : '')
      const turnIndex = threadId && turnId
        ? turnIndexByTurnIdByThreadId.value[threadId]?.[turnId]
        : undefined
      const rawPhase = readString(params.phase).trim()
      return {
        messageId,
        delta,
        threadId,
        turnId,
        ...(typeof turnIndex === 'number' ? { turnIndex } : {}),
        ...(rawPhase ? { phase: rawPhase } : {}),
      }
    }

    return null
  }

  function readAgentMessageItem(notification: RpcNotification): UiMessage | null {
    const params = asRecord(notification.params)
    if (!params) return null

    if (notification.method === 'item/started' || notification.method === 'item/completed') {
      const item = asRecord(params.item)
      if (!item || item.type !== 'agentMessage') return null
      const id = readString(item.id)
      const text = readString(item.text)
      if (!id) return null
      const threadId = extractThreadIdFromNotification(notification)
      const turnId = readString(params.turnId)
        || readString(params.turn_id)
        || (threadId ? activeTurnIdByThreadId.value[threadId] ?? '' : '')
      const turnIndex = threadId && turnId
        ? turnIndexByTurnIdByThreadId.value[threadId]?.[turnId]
        : undefined
      const phase = readString(item.phase).trim()
      return {
        id,
        role: 'assistant',
        text,
        messageType: 'agentMessage.live',
        ...(phase ? { phase } : {}),
        ...(turnId ? { turnId } : {}),
        ...(typeof turnIndex === 'number' ? { turnIndex } : {}),
      }
    }

    return null
  }

  function isImageGenerationItem(item: Record<string, unknown> | null): boolean {
    return item?.type === 'imageGeneration' || item?.type === 'image_generation'
      || (item?.type === 'imageView' && item.generatedImage === true) || isImageGenerationTool(item)
  }

  function interruptPendingWork(threadId: string, turnId: string): void {
    if (!threadId || !turnId) return
    // Idle can move work into history before turn/completed. Preserve its
    // partial data; only the owning turn stops, and late results still win.
    for (const source of [liveCommandsByThreadId, liveAgentMessagesByThreadId, liveFileChangeMessagesByThreadId, persistedMessagesByThreadId]) {
      const rows = source[threadId]
      if (!rows) continue
      const next = rows.map(row => row.turnId === turnId ? interruptPendingWorkMessage(row) : row)
      if (next.some((row, index) => row !== rows[index])) {
        source[threadId] = next
        bumpThreadProjectionRevision(threadId)
      }
    }
  }

  function resumeUnconfirmedInterruptedWork(threadId: string, turnId: string): void {
    const timing = turnTimingByTurnIdByThreadId.value[threadId]?.[turnId]
    if (timing?.status !== 'interrupted' || timing.completedAt !== null
      || lastSettledTurnByThreadId.get(threadId) === turnId || turnSummaryByThreadId.value[threadId]?.[turnId]) return
    // A stale external page may mark an unclosed turn interrupted. Only an
    // explicit owning active notification can undo that inferred item state.
    for (const source of [liveCommandsByThreadId, liveAgentMessagesByThreadId, liveFileChangeMessagesByThreadId, persistedMessagesByThreadId]) {
      const rows = source[threadId]
      if (!rows) continue
      const next = rows.map(row => row.turnId === turnId ? resumeUnconfirmedWorkMessage(row) : row)
      if (next.some((row, index) => row !== rows[index])) {
        source[threadId] = next
        bumpThreadProjectionRevision(threadId)
      }
    }
  }

  function settlePendingMediaAndWebActions(threadId: string, turnId: string, outcome: 'completed' | 'failed' | 'interrupted'): void {
    if (!turnId) return
    // A turn can finish before its image. Only that provisional interruption
    // may be replaced by a late terminal event, never a real failure or stop.
    const status = outcome === 'failed' ? 'failed' : 'interrupted'
    const ids = new Set<string>()
    for (const message of messagesForThread(threadId)) {
      if (message.turnId !== turnId || message.toolCall?.status !== 'inProgress') continue
      if (message.toolCall.kind === 'webSearch') {
        // A missed item/completed cannot keep a finished turn animating.
        upsertLiveAgentMessage(threadId, outcome === 'completed'
          ? { ...message, toolCall: { ...message.toolCall, status: 'completed' } }
          : interruptPendingWorkMessage(message))
        continue
      }
      if (message.messageType !== 'imageGeneration') continue
      if (outcome === 'completed') ids.add(message.id)
      upsertLiveAgentMessage(threadId, { ...message, toolCall: { ...message.toolCall, status } })
    }
    if (ids.size) unconfirmedImages.set(threadId, { turnId, ids })
    else if (outcome !== 'completed') unconfirmedImages.delete(threadId)
  }

  function readRichItemNotification(notification: RpcNotification): UiMessage | null {
    const patchUpdated = notification.method === 'item/fileChange/patchUpdated'
    if (!patchUpdated && notification.method !== 'item/started' && notification.method !== 'item/completed') return null
    const params = asRecord(notification.params)
    const item = patchUpdated
      ? { type: 'fileChange', id: readString(params?.itemId), status: 'inProgress', changes: params?.changes }
      : asRecord(params?.item)
    if (!item) return null
    const itemType = readString(item.type)
    if (itemType === 'contextCompaction' && notification.method === 'item/started') return null
    const generation = isImageGenerationItem(item)
    if ((generation || itemType === 'imageView') && !readString(item.id)) return null
    if (itemType === 'imageView' && !generation && notification.method !== 'item/completed') return null
    const knownRichItem = generation || itemType === 'imageView' || itemType === 'fileChange' || itemType === 'mcpToolCall' || itemType === 'dynamicToolCall' || itemType === 'functionCallOutput' || itemType === 'hookPrompt' || itemType === 'sleep' || itemType === 'collabAgentToolCall' || itemType === 'subAgentActivity' || itemType === 'webSearch' || itemType === 'enteredReviewMode' || itemType === 'exitedReviewMode' || itemType === 'contextCompaction'
    const threadId = extractThreadIdFromNotification(notification)
    const turnId =
      readString(params?.turnId) ||
      readString(params?.turn_id) ||
      (threadId ? activeTurnIdByThreadId.value[threadId] ?? '' : '')
    let normalizedItem = item
    if (generation) {
      const status = notification.method === 'item/started' ? 'inProgress' : readString(item.status).trim() || 'completed'
      normalizedItem = { ...item, turnId, status }
    } else if (itemType === 'sleep') {
      const sleepEventTimeMs = parseIsoTimestamp(notification.atIso) ?? Date.now()
      normalizedItem = {
        ...item,
        status: notification.method === 'item/completed' ? 'completed' : 'inProgress',
        ...(notification.method === 'item/completed'
          ? { completedAtMs: readNumber(item.completedAtMs) ?? sleepEventTimeMs }
          : { startedAtMs: readNumber(item.startedAtMs) ?? sleepEventTimeMs }),
      }
    }
    const normalized = normalizeThreadItemV2(normalizedItem as unknown as ThreadItem)[0]
    if (!normalized || (!knownRichItem && !normalized.isUnhandled)) return null
    // WebSearchItem has no status field; the notification phase carries it.
    if (normalized.toolCall?.kind === 'webSearch' && notification.method === 'item/started') {
      normalized.toolCall.status = 'inProgress'
    }
    const turnIndex = threadId && turnId
      ? turnIndexByTurnIdByThreadId.value[threadId]?.[turnId]
      : undefined
    return {
      ...normalized,
      turnId: turnId || undefined,
      ...(typeof turnIndex === 'number' ? { turnIndex } : {}),
    }
  }

  function notificationItem(notification: RpcNotification, id: string): Pick<UiMessage, 'id' | 'turnId'> {
    const params = asRecord(notification.params)
    const turnId = readString(params?.turnId) || readString(params?.turn_id)
      || activeTurnIdByThreadId.value[extractThreadIdFromNotification(notification)]
    return { id, turnId }
  }

  function commandForNotification(threadId: string, target: Pick<UiMessage, 'id' | 'turnId'>): UiMessage | undefined {
    return liveCommandsByThreadId[threadId]?.find((message) => sameTranscriptItem(message, target))
      ?? persistedMessagesByThreadId[threadId]?.find((message) => sameTranscriptItem(message, target))
  }

  function richToolForNotification(threadId: string, notification: RpcNotification, id: string): UiMessage | undefined {
    const target = notificationItem(notification, id)
    return liveAgentMessagesByThreadId[threadId]?.find((message) => sameTranscriptItem(message, target))
      ?? persistedMessagesByThreadId[threadId]?.find((message) => sameTranscriptItem(message, target))
  }

  function readMcpToolProgress(notification: RpcNotification): { threadId: string; itemId: string; message: string } | null {
    if (notification.method !== 'item/mcpToolCall/progress') return null
    const params = asRecord(notification.params)
    if (!params) return null
    const threadId = readString(params.threadId)
    const itemId = readString(params.itemId)
    const message = readString(params.message)
    if (!threadId || !itemId || !message.trim()) return null
    return { threadId, itemId, message }
  }

  function readCommandExecutionStarted(notification: RpcNotification, existing?: UiMessage): UiMessage | null {
    if (notification.method !== 'item/started') return null
    const params = asRecord(notification.params)
    const item = asRecord(params?.item)
    if (!item || item.type !== 'commandExecution') return null
    const id = readString(item.id)
    const command = readString(item.command)
    if (!id) return null
    const cwd = typeof item.cwd === 'string' ? item.cwd : null
    const processId = typeof item.processId === 'string' ? item.processId : null
    const threadId = extractThreadIdFromNotification(notification)
    const target = notificationItem(notification, id)
    const early = earlyCommands.get(threadId + '\u0000' + transcriptItemKey(target))
    if (early) rememberPendingStream(threadId, target)
    const itemOutput = readString(item.aggregatedOutput)
    const earlyOutput = early?.output ?? ''
    const output = joinStreamSuffix(itemOutput, earlyOutput)
    const outputPreviewOrigin = joinedCommandOutputOrigin(output, itemOutput, 'prefix', earlyOutput, early?.origin)
    const outputDeferred = item.outputDeferred === true || early?.outputDeferred || existing?.outputDeferred || output.length > LIVE_COMMAND_OUTPUT_LIMIT
    const aggregatedOutput = output.slice(-LIVE_COMMAND_OUTPUT_LIMIT)
    if (existing?.commandExecution && existing.commandExecution.aggregatedOutput.length >= aggregatedOutput.length) return null
    const { turnId } = target
    const turnIndex = threadId && turnId
      ? turnIndexByTurnIdByThreadId.value[threadId]?.[turnId]
      : undefined
    return {
      id,
      role: 'system',
      text: command,
      messageType: 'commandExecution',
      ...(outputDeferred ? { outputDeferred: true } : {}),
      outputPreviewOrigin,
      commandExecution: { command, actions: normalizeCommandActions(item.commandActions), cwd, processId, status: 'inProgress', aggregatedOutput, exitCode: null, durationMs: null, terminalInteractions: [] },
      turnId: turnId || undefined,
      turnIndex: typeof turnIndex === 'number' ? turnIndex : undefined,
    }
  }

  function readCommandOutputDelta(notification: RpcNotification): { itemId: string; delta: string; outputDeferred: boolean } | null {
    if (notification.method !== 'item/commandExecution/outputDelta') return null
    const params = asRecord(notification.params)
    if (!params) return null
    const itemId = readString(params.itemId)
    const delta = readString(params.delta)
    const outputDeferred = params.outputDeferred === true
    if (!itemId || (!delta && !outputDeferred)) return null
    return { itemId, delta, outputDeferred }
  }

  function readTerminalInteraction(notification: RpcNotification): { threadId: string; itemId: string; processId: string; stdin: string } | null {
    if (notification.method !== 'item/commandExecution/terminalInteraction') return null
    const params = asRecord(notification.params)
    if (!params) return null
    const threadId = readString(params.threadId)
    const itemId = readString(params.itemId)
    const processId = readString(params.processId)
    const stdin = readString(params.stdin)
    if (!threadId || !itemId || !processId || !stdin) return null
    return { threadId, itemId, processId, stdin }
  }

  function readCommandExecutionCompleted(notification: RpcNotification): UiMessage | null {
    if (notification.method !== 'item/completed') return null
    const params = asRecord(notification.params)
    const item = asRecord(params?.item)
    if (!item || item.type !== 'commandExecution') return null
    const id = readString(item.id)
    const command = readString(item.command)
    if (!id) return null
    const cwd = typeof item.cwd === 'string' ? item.cwd : null
    const processId = typeof item.processId === 'string' ? item.processId : null
    const statusRaw = readString(item.status)
    const status: CommandExecutionData['status'] =
      statusRaw === 'failed' ? 'failed' : statusRaw === 'declined' ? 'declined' : statusRaw === 'interrupted' ? 'interrupted' : 'completed'
    const threadId = extractThreadIdFromNotification(notification)
    const target = notificationItem(notification, id)
    const existing = commandForNotification(threadId, target)
    const early = earlyCommands.get(threadId + '\u0000' + transcriptItemKey(target))
    const streamed = existing?.commandExecution?.aggregatedOutput ?? early?.output ?? ''
    const snapshot = existing && streamSnapshotEntry(threadId, existing)
    const preferSnapshot = snapshot?.text.startsWith(streamed) === true
    const existingOutput = preferSnapshot ? snapshot!.text : streamed
    const existingOrigin = preferSnapshot ? snapshot!.origin : existing?.outputPreviewOrigin ?? early?.origin
    const itemOutput = readString(item.aggregatedOutput)
    const outputDeferred = item.outputDeferred === true || existing?.outputDeferred || early?.outputDeferred
      || itemOutput.length > LIVE_COMMAND_OUTPUT_LIMIT || (!itemOutput && existingOutput.length > LIVE_COMMAND_OUTPUT_LIMIT)
    const keepExisting = !itemOutput || (outputDeferred && existingOutput.length > itemOutput.length)
    const output = keepExisting ? existingOutput : itemOutput
    const aggregatedOutput = output.slice(-LIVE_COMMAND_OUTPUT_LIMIT)
    const outputPreviewOrigin = commandOutputOrigin(output, keepExisting ? existingOrigin : 'prefix')
    const exitCode = typeof item.exitCode === 'number' ? item.exitCode : null
    const durationMs = typeof item.durationMs === 'number' && Number.isFinite(item.durationMs) ? Math.max(0, item.durationMs) : null
    const { turnId } = target
    const turnIndex = threadId && turnId
      ? turnIndexByTurnIdByThreadId.value[threadId]?.[turnId]
      : undefined
    return {
      id,
      role: 'system',
      text: command,
      messageType: 'commandExecution',
      ...(outputDeferred ? { outputDeferred: true } : {}),
      outputPreviewOrigin,
      commandExecution: { command, actions: normalizeCommandActions(item.commandActions), cwd, processId, status, aggregatedOutput, exitCode, durationMs, terminalInteractions: [] },
      turnId: turnId || undefined,
      turnIndex: typeof turnIndex === 'number' ? turnIndex : undefined,
    }
  }

  function upsertLiveCommand(threadId: string, msg: UiMessage): void {
    rememberLiveMessageOrder(threadId, messageOrderKey(msg))
    const previous = liveCommandsByThreadId[threadId] ?? []
    const existing = previous.find((message) => sameTranscriptItem(message, msg))
    const persisted = persistedMessagesByThreadId[threadId] ?? []
    const persistedCommand = !existing ? persisted.find((message) => sameTranscriptItem(message, msg)) : undefined
    if (persistedCommand) {
      setPersistedMessagesForThread(threadId, upsertMessage(persisted, preserveTerminalInteractions(persistedCommand, msg)))
      pruneLiveMessageOrder(threadId)
      return
    }
    const nextMessage = preserveTerminalInteractions(existing, msg)
    const next = upsertMessage(previous, nextMessage)
    if (next === previous) return
    liveCommandsByThreadId[threadId] = next
    bumpThreadProjectionRevision(threadId)
  }

  function removeLiveCommandsPersistedIn(threadId: string, persistedMessages: UiMessage[]): void {
    const current = liveCommandsByThreadId[threadId]
    if (!current || current.length === 0) return
    const persistedIds = messageKeys(persistedMessages)
    const next = current.filter((m) => !persistedIds.has(transcriptItemKey(m)))
    if (next.length === current.length) return
    if (next.length === 0) {
      delete liveCommandsByThreadId[threadId]
    } else {
      liveCommandsByThreadId[threadId] = next
    }
    bumpThreadProjectionRevision(threadId)
  }

  function removeLiveFileChangesPersistedIn(threadId: string, persistedMessages: UiMessage[]): void {
    const current = liveFileChangeMessagesByThreadId[threadId]
    if (!current || current.length === 0) return
    const persistedIds = messageKeys(persistedMessages)
    const next = current.filter((message) => !persistedIds.has(transcriptItemKey(message)))
    if (next.length === current.length) return
    if (next.length === 0) {
      delete liveFileChangeMessagesByThreadId[threadId]
    } else {
      liveFileChangeMessagesByThreadId[threadId] = next
    }
    bumpThreadProjectionRevision(threadId)
  }

  function turnStateKey(threadId: string, turnId: string): string {
    return threadId + '\u0000' + turnId
  }

  function isSettledTurn(threadId: string, turnId: string, confirmedActive = false): boolean {
    if (!turnId || turnId.endsWith(':unknown')) return false
    if (lastSettledTurnByThreadId.get(threadId) === turnId || turnSummaryByThreadId.value[threadId]?.[turnId]) return true
    // A provider can end a turn before turn/completed reaches the page. A
    // snapshot or replay of that same start must not restart its controls.
    const failure = turnErrorByThreadId.value[threadId]
    if (failure?.turnId === turnId && !failure.transient && !failure.willRetry && !failure.itemId) return true
    const timing = turnTimingByTurnIdByThreadId.value[threadId]?.[turnId]
    if (timing?.status === 'interrupted' && timing.completedAt === null) {
      return !confirmedActive && !(activeTurnIdByThreadId.value[threadId] === turnId && isThreadRunning(threadRuntimeById.value[threadId]))
    }
    return !!timing && (timing.completedAt != null || ['completed', 'failed', 'interrupted', 'aborted'].includes(timing.status))
  }

  function isSupersededTurn(threadId: string, turnId: string): boolean {
    const activeTurnId = activeTurnIdByThreadId.value[threadId]
    if (!activeTurnId || activeTurnId === turnId) return false
    const indices = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    const turnIndex = indices[turnId]
    const activeIndex = indices[activeTurnId]
    // A next turn can publish its first snapshot before turn/started. Keep
    // that snapshot when its index is unknown or newer; reject only a known
    // older turn after the active turn has advanced.
    return typeof turnIndex === 'number' && typeof activeIndex === 'number' && turnIndex < activeIndex
  }

  function isSupersededOutcome(threadId: string, turnId: string): boolean {
    if (!turnId || turnId.endsWith(':unknown')) return false
    const indices = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    const current = activeTurnIdByThreadId.value[threadId] || pendingIdleTurns.value.get(threadId)?.turnId
      || lastSettledTurnByThreadId.get(threadId) || latestTurnId(indices)
    if (!current || current === turnId) return false
    if (indices[turnId] !== undefined && indices[current] !== undefined) return indices[turnId] < indices[current]
    // External turns can finish without a local index. Only a previously
    // observed completion identifies a replay; an unseen failure may be new.
    return !!turnSummaryByThreadId.value[threadId]?.[turnId]
  }

  function externalTurn(threadId: string, turnId: string): ExternalTurn {
    const previous = externalTurns.get(threadId)
    if (previous?.turnId === turnId) return previous
    const next = { turnId }
    externalTurns.set(threadId, next)
    return next
  }

  function rememberCompletedItem(threadId: string, turnId: string, itemId: string): void {
    if (!threadId || !turnId || !itemId) return
    const key = turnStateKey(threadId, turnId)
    replyReplayByTurn.get(key)?.delete(itemId)
    const ids = completedItemIdsByTurn.get(key) ?? new Set<string>()
    ids.add(itemId)
    completedItemIdsByTurn.set(key, ids)
    bumpThreadProjectionRevision(threadId)
  }

  function clearCompletedItems(threadId: string, turnId?: string): void {
    if (turnId) {
      replyReplayByTurn.delete(turnStateKey(threadId, turnId))
      completedItemIdsByTurn.delete(turnStateKey(threadId, turnId))
      bumpThreadProjectionRevision(threadId)
      return
    }
    unconfirmedImages.delete(threadId)
    const prefix = threadId + '\u0000'
    for (const key of replyReplayByTurn.keys()) {
      if (key.startsWith(prefix)) replyReplayByTurn.delete(key)
    }
    for (const key of completedItemIdsByTurn.keys()) {
      if (key.startsWith(prefix)) completedItemIdsByTurn.delete(key)
    }
    bumpThreadProjectionRevision(threadId)
  }

  function canCommitCompletedTurnLocally(threadId: string, turnId: string, cancelled: boolean, manualCompaction?: TurnStartedInfo['manualCompaction']): boolean {
    if (!threadId || !turnId) return false
    if (threadId !== selectedThreadId.value && threadId !== agentThreadId.value) return false
    const live = liveMessagesForThread(threadId).filter((message) => message.turnId === turnId)
    const completedItems = completedItemIdsByTurn.get(turnStateKey(threadId, turnId))
    // Lifecycle activity records use a fresh item id for each phase. A started
    // row therefore remains in the live collection after its matching
    // completed row arrives. Treat that pair as settled; otherwise a complete
    // turn would always fall back to a history read even though the local
    // projection contains the full delegation result.
    const completedAgentIds = new Set<string>()
    for (const message of live) {
      const activity = message.toolCall?.subAgentActivity
      if (!activity) continue
      if (activity.kind === 'completed' || activity.kind === 'interrupted' || activity.completedAtMs !== null) {
        completedAgentIds.add(activity.agentThreadId)
      }
    }
    const unfinished = live.some((message) => (
      message.commandExecution?.status === 'inProgress' ||
      message.fileChangeStatus === 'inProgress' ||
      (message.toolCall?.status === 'inProgress' && !(
        message.toolCall.subAgentActivity?.kind === 'started' &&
        completedAgentIds.has(message.toolCall.subAgentActivity.agentThreadId)
      ))
    ))
    if (unfinished) return false
    const pendingUser = (optimisticUserMessagesByThreadId.value[threadId] ?? [])
      .some((message) => !message.turnId || message.turnId === turnId)
    if (pendingUser) return false
    // A manual compaction has no assistant reply. The completed item and
    // refreshed context meter together form its entire successful result.
    if (manualCompaction) {
      return !cancelled && manualCompaction.receivedUsage && live.length === 1
        && live[0].toolCall?.kind === 'contextCompaction' && live[0].toolCall.status === 'completed'
        && completedItems?.has(live[0].id) === true
    }
    if (cancelled) return live.length > 0 || Boolean(completedItems?.size)
    const persisted = (persistedMessagesByThreadId[threadId] ?? []).filter(message => message.turnId === turnId)
    const transcript = mergeLiveMessagesIntoTranscript(threadId, persisted, [], live)
    const answer = transcript[findFinalAnswerIndex(transcript)]
    return !!answer && live.some(message => message.id === answer.id && isFinalAnswer(message)
      && (message.phase === 'final_answer' || completedItems?.has(message.id) === true))
  }

  function observeSubagentProgress(threadId: string, turnId: string, runtime: UiThreadRuntimeStatus, atMs: number, atIso?: string): void {
    const status = subagentRuntimeStatus(runtime)
    if (!status || !threadId || !atMs) return
    const previous = subagentProgress.value.get(threadId)
    const target = threadId !== selectedThreadId.value ? agentTargets.value.get(threadId) : undefined
    if (!target && !previous && threadId !== agentThreadId.value) return
    const parentId = target ? selectedThreadId.value : previous?.parentId ?? selectedThreadId.value
    const anchor = target?.anchor ?? previous?.anchor ?? ''
    const live = atIso !== undefined
    const received = atIso && parseIsoTimestamp(atIso)
    if (received && atMs % 1000 === 0 && Math.floor(received / 1000) === atMs / 1000) atMs = received
    if (previous && (atMs < previous.atMs || (!live && atMs === previous.atMs))) return
    // A child turn has one terminal outcome. Late status echoes from another
    // transport can describe the same turn as running or interrupted after its
    // completion notification already settled it. Keep that outcome until a
    // distinct child turn (or a new parent action anchor) takes ownership.
    if (previous?.turnId && previous.turnId === turnId && TERMINAL_SUBAGENT_GROUP_STATUSES.has(previous.status)
      && (!TERMINAL_SUBAGENT_GROUP_STATUSES.has(status) || status !== previous.status)) return
    const wasRunning = previous?.status === 'working' || previous?.status === 'waiting'
    if (turnId && previous?.turnId === turnId && previous.anchor && previous.anchor !== anchor
      && !(wasRunning && target?.waiting)) return
    if (turnId && previous?.turnId && previous.turnId !== turnId) {
      const indices = turnIndexByTurnIdByThreadId.value[threadId]
      if (indices?.[turnId] < indices?.[previous.turnId]) return
      if (live && !isThreadRunning(runtime) && wasRunning) return
    }
    if (turnId && isThreadRunning(runtime) && isSettledTurn(threadId, turnId)) return
    subagentProgress.value.set(threadId, { turnId, status, atMs, live, anchor, parentId })
  }

  function applyRealtimeUpdates(notification: RpcNotification): void {
    if (notification.method === 'codes/thread/goalRetryActivity') {
      const params = asRecord(notification.params)
      const threadId = readString(params?.threadId)
      if (typeof params?.active === 'boolean') {
        const resumedTurnId = readString(params.resumedTurnId)
        const activeTurnId = activeTurnIdByThreadId.value[threadId]
        // A replay cannot attach a cover to a different live owner, or
        // invent activity after that successor has already settled.
        if (params.active && isSettledTurn(threadId, resumedTurnId)) return
        if (params.active && activeTurnId && !activeTurnId.endsWith(':unknown') && activeTurnId !== resumedTurnId) {
          goalRetryActivity.receive(threadId, params, false)
          return
        }
        goalRetryActivity.receive(threadId, params, params.active, threadGoalById.value[threadId])
      }
      return
    }
    if (notification.method === 'codes/thread/goalRetryLink') {
      const params = asRecord(notification.params)
      const threadId = readString(params?.threadId)
      // The bridge confirmed and persisted this exact association. Importing
      // display metadata must not fetch history or schedule another Goal wake.
      goalRetryHistory.merge(threadId, [{ failedTurnId: params?.failedTurnId, resumedTurnId: params?.resumedTurnId }])
      goalRetryActivity.receive(threadId, params, false)
      return
    }
    if (notification.method === 'codes/thread/itemsChanged') {
      const params = asRecord(notification.params)
      const threadId = readString(params?.threadId)
      const turnId = readString(params?.turnId)
      const activeId = activeTurnIdByThreadId.value[threadId]
      if (params?.unresolved !== true || !threadId || !turnId || (activeId && activeId !== turnId)
        || isSettledTurn(threadId, turnId) || pendingIdleTurns.value.has(threadId)) return
      // Some persisted rows have no public item ID. Allow one correction for
      // the turn without marking it settled or repeatedly fetching its page.
      const external = externalTurn(threadId, turnId)
      if (external.correction) return
      external.correction = 'pending'
      queueTranscriptRefresh(threadId)
      return
    }
    if (notification.method === 'thread/settings/updated') {
      receiveThreadPermissionSettings(notification.params)
      const params = asRecord(notification.params)
      const threadId = readString(params?.threadId)
      const threadSettings = asRecord(params?.threadSettings)
      const tier = threadSettings?.serviceTier
      const modelId = readString(threadSettings?.model).trim()
      if (threadId && modelId) {
        recordKnownThreadRunSettings(threadId, {
          modelId,
          reasoningEffort: normalizeReasoningEffort(threadSettings?.effort),
          ...(tier === 'fast' || tier === null ? { serviceTier: tier } : {}),
          collaborationMode: normalizeCollaborationMode(asRecord(threadSettings?.collaborationMode)?.mode),
        })
      }
      if (threadId && tier !== undefined) observeThreadSpeed(threadId, tier === 'fast' ? 'fast' : 'standard')
      return
    }
    if (handleServerRequestNotification(notification)) {
      return
    }

    const goalNotification = parseThreadGoalNotification(notification)
    if (goalNotification) {
      const { threadId, turnId, goal } = goalNotification
      goalRetryActivity.goal(threadId, goal)
      if (goal && turnId) observeNativeGoalTurnProgress(threadId, turnId, goal)
      if (goal?.status === 'blocked' && turnId && isSupersededOutcome(threadId, turnId)) return
      observeGoalRun(goalNotification.threadId, goalNotification.goal, goalNotification.turnId)
      if (goalNotification.goal?.status !== 'active') rememberLocalGoal(goalNotification.threadId, null)
      if (!goalNotification.goal) setThreadGoalBinding(goalNotification.threadId, null)
      bumpThreadGoalRevision(goalNotification.threadId)
      threadGoalReadPromiseById.delete(goalNotification.threadId)
      threadGoalById.value = { ...threadGoalById.value, [goalNotification.threadId]: goalNotification.goal }
      // The terminal error and blocked status travel independently. Match the
      // same locally owned turn even when its terminal events arrived first.
      if (goal?.status === 'blocked' && turnId && localGoalRuns.get(threadId)?.blockedTurnId === turnId) {
        const terminal = turnErrorByThreadId.value[threadId]
        if (terminal?.turnId === turnId && !terminal.transient) scheduleGoalAutoRetry(threadId, turnId, terminal)
      }
      if (goalNotification.goal) {
        const binding = threadGoalBindings.value[goalNotification.threadId]
        if (binding && binding.objective === goalNotification.goal.objective
          && (binding.goalCreatedAt === undefined || binding.goalCreatedAt === goalNotification.goal.createdAt)
          && (binding.goalCreatedAt === undefined || (goalNotification.goal.status === 'complete' && goalNotification.turnId))) {
          setThreadGoalBinding(goalNotification.threadId, {
            ...binding,
            goalCreatedAt: goalNotification.goal.createdAt,
            knownGoalTurnId: goalNotification.goal.status === 'complete' ? goalNotification.turnId : null,
          })
        } else if (binding?.goalCreatedAt && binding.goalCreatedAt !== goalNotification.goal.createdAt) {
          setThreadGoalBinding(goalNotification.threadId, null)
        }
      }
      threadGoalLoadingById.value = omitKey(threadGoalLoadingById.value, goalNotification.threadId)
      const nextErrors = { ...threadGoalErrorById.value }
      delete nextErrors[goalNotification.threadId]
      threadGoalErrorById.value = nextErrors
      return
    }

    if (notification.method === 'thread/name/updated') {
      const params = asRecord(notification.params)
      const threadId = readString(params?.threadId)
      const threadName = readString(params?.threadName)
      if (threadId && threadName) applyLiveThreadTitle(threadId, threadName)
      return
    }

    if (notification.method === 'account/rateLimits/updated') {
      const snapshot = pickCodexRateLimitSnapshot(notification.params)
      if (snapshot) {
        rateLimitRefreshPromise = null
        setCodexRateLimit(snapshot)
      }
      return
    }

    const tokenUsageUpdate = readThreadTokenUsageUpdate(notification)
    if (tokenUsageUpdate) {
      const started = pendingTurnStartsById.get(readString(asRecord(notification.params)?.turnId))
      if (started?.manualCompaction && started.threadId === tokenUsageUpdate.threadId) started.manualCompaction.receivedUsage = true
      liveTokenUsageThreadIds.add(tokenUsageUpdate.threadId)
      setThreadTokenUsage(tokenUsageUpdate.threadId, tokenUsageUpdate.usage)
      return
    }

    const threadStatus = readThreadStatusChanged(notification)
    if (threadStatus) {
      const { threadId, inProgress, status } = threadStatus
      const external = notification.method === 'codes/thread/activity' ? asRecord(notification.params) : null
      const turnId = readString(external?.turnId)
      const activeId = activeTurnIdByThreadId.value[threadId]
      const wasRunning = isThreadRunning(threadRuntimeById.value[threadId])
      if (external?.newThread === true) {
        pendingThreadsRefresh = true
        scheduleNotificationSync()
      }
      if (external && !inProgress && ((activeId && turnId !== activeId) || isSupersededOutcome(threadId, turnId))) return
      if (external && turnId && (pendingIdleTurns.value.get(threadId)?.turnId === turnId
        || (inProgress ? isSettledTurn(threadId, turnId, true) : lastSettledTurnByThreadId.get(threadId) === turnId))) return
      observeWriterProgress(threadId, inProgress)
      if (inProgress || normalizeThreadStatus(asRecord(notification.params)?.status) === 'error' || wasRunning) {
        observeSubagentProgress(threadId, turnId || readString(asRecord(notification.params)?.turnId) || activeId || '', status,
          readNumber(external?.activeTurnStartedAtMs) ?? parseIsoTimestamp(notification.atIso) ?? Date.now(), notification.atIso ?? '')
      }
      setThreadRuntimeStatus(threadId, status, { preserveLive: true })
      if (inProgress && turnId) {
        goalRetryActivity.turn(threadId, turnId)
        externalTurn(threadId, turnId).active = true
        const request = loadMessagePromiseByThreadId.get(threadId)
        if (request) externalTurnDuringRead.set(request, turnId)
        updateActiveTurnMetadata(threadId, turnId, normalizeReasoningEffort(external?.activeTurnReasoningEffort), readNumber(external?.activeTurnStartedAtMs))
        resumeUnconfirmedInterruptedWork(threadId, turnId)
        if (external?.activeTurnReasoningSummary) {
          setSnapshotReasoningSummary(threadId, turnId, readString(external.activeTurnReasoningSummary))
        }
      } else if (!inProgress) {
        externalTurns.delete(threadId)
        // A cold thread/resume emits idle before /compact can be sent.
        if (wasRunning || compactions.value[threadId]?.turnId
          || normalizeThreadStatus(asRecord(notification.params)?.status) === 'error') delete compactions.value[threadId]
        persistentSleepByThreadId.value = omitKey(persistentSleepByThreadId.value, threadId)
        setTurnActivityForThread(threadId, null)
        updateActiveTurnMetadata(threadId, '', '', null)
        if (wasRunning || turnId) {
          markThreadUnreadByEvent(threadId)
          // idle releases the composer immediately, but is not a turn result.
          // Let a local stream finish before falling back to its latest page.
          if (!external && status === 'ready' && activeId && !activeId.endsWith(':unknown')
            && (threadId === selectedThreadId.value || threadId === agentThreadId.value || loadedMessagesByThreadId.value[threadId])
            && (pendingTurnStartsById.get(activeId)?.threadId === threadId
              || completedItemIdsByTurn.has(turnStateKey(threadId, activeId)) || liveMessagesForThread(threadId).some(item => item.turnId === activeId))) {
            waitForTurnCompletion(threadId, activeId)
          } else queueTranscriptRefresh(threadId, turnId || activeId)
        }
      }
    }

    if (applyThreadReadStateChanged(notification)) return

    const lifecycleThreadId = extractThreadIdFromNotification(notification)
    if (notification.method === 'thread/closed'
      || (notification.method === 'thread/status/changed' && normalizeThreadStatus(asRecord(notification.params)?.status) === 'notLoaded')) {
      markThreadNeedsResume(lifecycleThreadId)
    }
    if (notification.method === 'thread/deleted' || notification.method === 'thread/archived') {
      if (lifecycleThreadId) {
        removeThreadIdsFromLoadedLists([lifecycleThreadId], notification.method === 'thread/archived')
      }
      return
    }
    if (notification.method === 'thread/unarchived' || notification.method === 'thread/started') {
      if (notification.method === 'thread/started' && applyStartedThread(notification)) return
      pendingThreadsRefresh = true
      scheduleNotificationSync()
    }
    if (notification.method === 'thread/queue/changed' && lifecycleThreadId) {
      const snapshot = asRecord(notification.params)?.queue
      const queue = Array.isArray(snapshot)
        ? snapshot.map((item) => ({ ...(item as Record<string, unknown>) } as unknown as QueuedMessage))
        : null
      if (queue) {
        setThreadQueue(lifecycleThreadId, queue)
      } else {
        scheduleQueueStateRefresh()
      }
      return
    }
    if (lifecycleThreadId && (notification.method === 'thread/compacted' || notification.method === 'thread/reverted')) {
      const turnId = readString(asRecord(notification.params)?.turnId)
      if (!turnId || compactions.value[lifecycleThreadId]?.turnId === turnId) delete compactions.value[lifecycleThreadId]
      if (notification.method === 'thread/reverted') {
        invalidateGoalRetryActivity(lifecycleThreadId)
        goalRetryHistory.forget(lifecycleThreadId)
        forgetRecoveredRetryAttempts(lifecycleThreadId)
        setManualStop(lifecycleThreadId)
        setThreadTokenUsage(lifecycleThreadId, null)
        pendingThreadReplacementRefresh.add(lifecycleThreadId)
        threadProgressRevisionById.set(lifecycleThreadId, ++nextThreadProgressRevision)
      }
      queueTranscriptRefresh(lifecycleThreadId)
    }

    const startedTurn = readTurnStartedInfo(notification)
    if (startedTurn) {
      const { threadId, turnId } = startedTurn
      const current = activeTurnIdByThreadId.value[threadId]
      if (isSettledTurn(threadId, turnId) || pendingIdleTurns.value.get(threadId)?.turnId === turnId) return
      if (current && !current.endsWith(':unknown') && turnId.endsWith(':unknown')) return
      goalRetryActivity.turn(threadId, turnId)
      if (current === turnId && (pendingTurnStartsById.get(turnId)?.threadId === threadId
        || liveMessagesForThread(threadId).some((message) => message.turnId === turnId))) return
      const compact = compactions.value[threadId]
      if (compact) {
        if (compact.turnId && compact.turnId !== turnId && !compact.turnId.endsWith(':unknown')) delete compactions.value[threadId]
        else {
          compact.turnId = turnId
          if (compact.manual) startedTurn.manualCompaction = { receivedUsage: false }
        }
      }
    }

    const eventParams = asRecord(notification.params)
    const activeId = activeTurnIdByThreadId.value[lifecycleThreadId]
    const eventTurnId = readString(asRecord(eventParams?.turn)?.id) || readString(eventParams?.turnId) || readString(eventParams?.turn_id)
    const settled = isSettledTurn(lifecycleThreadId, eventTurnId)
    const closingTurn = pendingIdleTurns.value.get(lifecycleThreadId)?.turnId
    const ownsActivity = !!startedTurn || !eventTurnId
      || (!settled && eventTurnId !== closingTurn && (!activeId || activeId.endsWith(':unknown') || eventTurnId === activeId))
    if (ownsActivity && !settled && hasSubstantiveGoalRetryOutput(notification) && eventTurnId) {
      observeNativeGoalTurnProgress(lifecycleThreadId, eventTurnId)
    }
    const trackTranscript = lifecycleThreadId === selectedThreadId.value || lifecycleThreadId === agentThreadId.value
      || localGoalRuns.has(lifecycleThreadId) || goalAutoRetryByThreadId.has(lifecycleThreadId)
      || !!(threadGoalById.value[lifecycleThreadId] && pendingTurnRequestByThreadId.value[lifecycleThreadId])
      || ((ownsActivity && !!activeId || !!closingTurn && closingTurn === eventTurnId)
        && (loadedMessagesByThreadId.value[lifecycleThreadId] || loadMessagePromiseByThreadId.has(lifecycleThreadId)))
    if (notification.method === 'item/completed' && isImageGenerationItem(asRecord(eventParams?.item))) {
      if (activeId && eventTurnId && activeId !== eventTurnId && !activeId.endsWith(':unknown')) return
      const pending = unconfirmedImages.get(lifecycleThreadId)
      const itemId = readString(asRecord(eventParams?.item)?.id)
      if (settled || pending) {
        if (!pending || pending.turnId !== eventTurnId || !pending.ids.has(itemId)) return
        const messages = persistedMessagesByThreadId[lifecycleThreadId] ?? []
        const previous = messages.find(message => message.turnId === eventTurnId && message.id === itemId)
        if (previous?.messageType !== 'imageGeneration' || previous.toolCall?.status !== 'interrupted') return
        const result = readRichItemNotification(notification)
        const textResult = result?.messageType !== 'imageGeneration' && result?.toolCall?.status === 'completed'
          && (result.toolCall.output || result.outputDeferred)
        if (!result || (!result.generatedImage && !result.generatedImageRef && !textResult
          && result.toolCall?.status !== 'failed' && result.toolCall?.status !== 'interrupted')) return
        pending.ids.delete(itemId)
        if (!pending.ids.size) unconfirmedImages.delete(lifecycleThreadId)
        setPersistedMessagesForThread(lifecycleThreadId, upsertMessage(messages, { ...result, sentAtIso: previous.sentAtIso }))
        return
      }
      const previous = richToolForNotification(lifecycleThreadId, notification, itemId)
      if (previous?.messageType === 'imageGeneration'
        && (previous.toolCall?.status === 'failed' || previous.toolCall?.status === 'interrupted')) return
    }
    let previousCommand: UiMessage | undefined
    const fileProgress = notification.method === 'item/fileChange/patchUpdated' || notification.method === 'item/fileChange/outputDelta'
    if (fileProgress || notification.method === 'item/started' || notification.method === 'item/agentMessage/delta'
      || notification.method === 'item/commandExecution/outputDelta' || notification.method === 'item/mcpToolCall/progress') {
      const item = asRecord(eventParams?.item)
      const itemId = readString(item?.id) || readString(eventParams?.itemId)
      const turnId = eventTurnId || activeId
      if (turnId && completedItemIdsByTurn.get(turnStateKey(lifecycleThreadId, turnId))?.has(itemId)) return
      if (settled && (notification.method === 'item/agentMessage/delta' || item?.type === 'agentMessage' || item?.type === 'webSearch')) return
      if (notification.method === 'item/commandExecution/outputDelta' || item?.type === 'commandExecution') {
        previousCommand = commandForNotification(lifecycleThreadId, { id: itemId, turnId })
        if (previousCommand?.commandExecution && previousCommand.commandExecution.status !== 'inProgress') return
      }
      const generation = isImageGenerationItem(item)
      if (generation && (settled || !itemId)) return
      if (generation || notification.method === 'item/mcpToolCall/progress' || item?.type === 'mcpToolCall' || item?.type === 'dynamicToolCall') {
        const previous = richToolForNotification(lifecycleThreadId, notification, itemId)
        if (previous?.toolCall && previous.toolCall.status !== 'inProgress') return
      }
      if (fileProgress || item?.type === 'fileChange') {
        if (settled || !itemId) return
        const target = { id: itemId, turnId }
        const previous = liveFileChangeMessagesByThreadId[lifecycleThreadId]?.find(message => sameTranscriptItem(message, target))
          ?? persistedMessagesByThreadId[lifecycleThreadId]?.find(message => sameTranscriptItem(message, target))
        if (previous?.fileChangeStatus && (previous.fileChangeStatus !== 'inProgress' || notification.method === 'item/started')) return
      }
    }

    const turnActivity = ownsActivity ? readTurnActivity(notification) : null
    if (turnActivity) {
      setTurnActivityForThread(turnActivity.threadId, turnActivity.activity)
    }

    if (notification.method === 'item/started' || notification.method === 'item/completed') {
      const params = asRecord(notification.params)
      const item = asRecord(params?.item)
      const threadId = extractThreadIdFromNotification(notification)
      const current = activeTurnIdByThreadId.value[threadId]
      if (ownsActivity && notification.method === 'item/started' && isThreadRunning(threadRuntimeById.value[threadId])
        && (!current || current.endsWith(':unknown'))) {
        const id = readString(params?.turnId).trim() || readString(params?.turn_id).trim()
        if (id && !id.endsWith(':unknown')) {
          const started = current ? pendingTurnStartsById.get(current) : undefined
          if (started) {
            pendingTurnStartsById.delete(current)
            pendingTurnStartsById.set(id, { ...started, turnId: id })
          }
          updateActiveTurnMetadata(threadId, id, started?.reasoningEffort ?? '', started?.startedAtMs ?? null)
          clearTransientTurnErrorForThread(threadId)
        }
      }
      if (ownsActivity && threadId && item?.type === 'contextCompaction') {
        const turnId = eventTurnId || activeTurnIdByThreadId.value[threadId] || ''
        const itemId = readString(item.id)
        const currentCompaction = compactions.value[threadId]
        if (notification.method === 'item/started') {
          if (turnId && (lastSettledTurnByThreadId.get(threadId) === turnId
            || (current && current !== turnId && !current.endsWith(':unknown'))
            || completedItemIdsByTurn.get(turnStateKey(threadId, turnId))?.has(itemId))) return
          if (turnId && !current) {
            setThreadInProgress(threadId, true)
            updateActiveTurnMetadata(threadId, turnId, '', readNumber(item.startedAtMs))
          }
          compactions.value[threadId] = {
            manual: currentCompaction?.manual ?? false, turnId, itemId,
            startedAtMs: readNumber(item.startedAtMs) ?? currentCompaction?.startedAtMs ?? Date.now(),
          }
        } else if (currentCompaction && (!currentCompaction.turnId || currentCompaction.turnId === turnId)
          && (!currentCompaction.itemId || currentCompaction.itemId === itemId)) {
          delete compactions.value[threadId]
        }
      }
      if (ownsActivity && threadId && item?.type === 'sleep') {
        const itemId = readString(item.id)
        const turnId = readString(params?.turnId) || readString(params?.turn_id) || activeTurnIdByThreadId.value[threadId] || ''
        if (notification.method === 'item/started' && itemId && turnId) {
          persistentSleepByThreadId.value = {
            ...persistentSleepByThreadId.value,
            [threadId]: {
              itemId,
              turnId,
              startedAtMs: parseIsoTimestamp(notification.atIso) ?? Date.now(),
              durationMs: Math.max(0, readNumber(item.durationMs) ?? 0),
            },
          }
        } else if (persistentSleepByThreadId.value[threadId]?.itemId === itemId) {
          persistentSleepByThreadId.value = omitKey(persistentSleepByThreadId.value, threadId)
        }
      } else if (ownsActivity && notification.method === 'item/started' && threadId) {
        persistentSleepByThreadId.value = omitKey(persistentSleepByThreadId.value, threadId)
      }
      if (threadId && item?.type === 'userMessage' && readString(item.id)) {
        const turnId = readString(params?.turnId) || readString(params?.turn_id) || activeTurnIdByThreadId.value[threadId]
        const turnIndex = turnId ? turnIndexByTurnIdByThreadId.value[threadId]?.[turnId] : undefined
        if (item.turnId != null && item.turnId !== turnId) return
        const messages = normalizeThreadItemV2({ ...item, turnId } as unknown as ThreadItem)
        const previous = persistedMessagesByThreadId[threadId] ?? []
        const late = turnId && (settled || isSupersededTurn(threadId, turnId))
        if (late && turnIndex === undefined && !previous.some(row => row.turnId === turnId)) return
        if (!late && turnId === activeTurnIdByThreadId.value[threadId]
          && !previous.some(row => row.turnId === turnId && row.id === item.id)) {
          invalidateGoalRetryActivity(threadId)
        }
        const position = late ? latePromptPosition(previous, turnId, turnIndex) : previous.length
        let persisted = previous
        for (const [index, message] of messages.entries()) {
          persisted = upsertMessage(persisted, { ...message, turnId, turnIndex }, position + index)
        }
        setPersistedMessagesForThread(threadId, persisted)
        if (late) return
        for (const message of persisted.slice(previous.length)) rememberLiveMessageOrder(threadId, messageOrderKey(message))
        markThreadMessagesPersisted(threadId, messages)
        return
      }
    }

    if (notification.method === 'item/completed') {
      const params = asRecord(notification.params)
      const item = asRecord(params?.item)
      const turnId = readString(params?.turnId) || readString(params?.turn_id) || activeTurnIdByThreadId.value[lifecycleThreadId]
      if (trackTranscript) {
        rememberCompletedItem(lifecycleThreadId, turnId, readString(item?.id))
        // A TUI may publish only a completed item. Retire the page's old
        // summary for new work, not for a refresh of a tool already on it.
        if (ownsActivity && turnId && item?.id && item.type !== 'reasoning'
          && snapshotReasoningSummaryByThreadId.value[lifecycleThreadId]?.turnId === turnId
          && !persistedMessagesByThreadId[lifecycleThreadId]?.some(row => row.turnId === turnId && row.id === item.id)) {
          setSnapshotReasoningSummary(lifecycleThreadId, '', '')
        }
      }
      if (ownsActivity && readString(item?.type).toLowerCase() === 'reasoning') {
        const reasoningThreadId = extractThreadIdFromNotification(notification)
        const wasLatest = clearReasoningSummaryItem(reasoningThreadId, {
          ...params,
          itemId: readString(item?.id),
        })
        if (wasLatest) {
          setTurnActivityForThread(reasoningThreadId, { label: 'Thinking', details: [], replaceDetails: true })
        }
      }
    }

    const notificationThreadId = extractThreadIdFromNotification(notification)
    const notificationErrorState = readNotificationErrorState(notification)
    if (notificationErrorState?.willRetry && isRecoveredRetryReplay(notificationThreadId, notificationErrorState, notification.atIso)) return
    if (notificationErrorState?.turnId && isSupersededOutcome(notificationThreadId, notificationErrorState.turnId)) {
      appendTurnErrorMessage(notificationThreadId, notificationErrorState, notification.atIso)
      return
    }
    const activeErrorTurnId = activeTurnIdByThreadId.value[notificationThreadId] ?? ''
    const closingErrorTurnId = pendingIdleTurns.value.get(notificationThreadId)?.turnId
    const staleErrorTurn = Boolean(notificationErrorState?.turnId && (
      isSettledTurn(notificationThreadId, notificationErrorState.turnId)
      || closingErrorTurnId === notificationErrorState.turnId
      || (activeErrorTurnId && !activeErrorTurnId.endsWith(':unknown') && activeErrorTurnId !== notificationErrorState.turnId)
      || (notificationErrorState.willRetry && persistedMessagesByThreadId[notificationThreadId]?.some(message =>
        message.turnId === notificationErrorState.turnId && message.turnError?.willRetry === false))
    ))
    // Keep a delayed diagnostic in history, but it cannot change ownership,
    // the composer, or a subsequent turn's verified Goal retry.
    if (notificationErrorState && !(notificationErrorState.willRetry && staleErrorTurn)) {
      if (notificationThreadId) goalRetryActivity.error(notificationThreadId, notificationErrorState.turnId ?? '')
      if (lockThreadForActiveWriter(notificationThreadId, notificationErrorState.message)) return
    }
    if (notificationErrorState && staleErrorTurn) {
      appendTurnErrorMessage(notificationThreadId, notificationErrorState, notification.atIso)
      if (!notificationErrorState.willRetry) {
        const activeMatches = activeErrorTurnId === notificationErrorState.turnId
        const threadIsIdle = !isThreadRunning(threadRuntimeById.value[notificationThreadId])
        if (activeMatches || !activeErrorTurnId && threadIsIdle) {
          setTurnErrorForThread(notificationThreadId, notificationErrorState.message, notificationErrorState)
          if (threadIsIdle) setThreadRuntimeStatus(notificationThreadId, 'error', { preserveLive: true })
          setTurnActivityForThread(notificationThreadId, null)
          error.value = notificationErrorState.message
        }
      }
      return
    }
    if (notificationErrorState?.willRetry === false && notificationThreadId) {
      const retry = goalAutoRetryByThreadId.get(notificationThreadId)
      if (retry?.awaitingNativeTurn) {
        const turnId = readExplicitErrorTurnId(notification)
        if (turnId) observeNativeGoalTurnProgress(notificationThreadId, turnId)
        else if (notificationErrorState.turnId !== retry.failedTurnId) cancelGoalAutoRetry(notificationThreadId)
      }
    }
    const resumedTurnOutput = notification.method === 'item/started'
      || notification.method === 'item/completed'
      || notification.method === 'item/agentMessage/delta'
      || notification.method === 'turn/completed'
    const planUpdate = readPlanUpdate(notification)
    const planDelta = readPlanDelta(notification)
    const existingTransientError = turnErrorByThreadId.value[notificationThreadId]
    let clearRetryOnFreshDelta = false
    if (!notificationErrorState && notificationThreadId && existingTransientError?.transient) {
      if (isRetryingTurnError(existingTransientError)) {
        const terminalNotification = notification.method === 'turn/completed'
          || notification.method === 'thread/status/changed' && normalizeThreadStatus(eventParams?.status) === 'error'
          || notification.method === 'codes/thread/activity' && normalizeThreadStatus(eventParams?.status) === 'error'
        if ((ownsActivity || terminalNotification)
          && retryHasResumed(notificationThreadId, existingTransientError, notification, planUpdate?.message ?? planDelta?.message)) {
          // After a repeated item header, some or all of the incoming delta
          // may be text we already displayed. Let the writer consume it first.
          if (trackTranscript && notification.method === 'item/agentMessage/delta') clearRetryOnFreshDelta = true
          else clearTransientTurnErrorForThread(notificationThreadId, true)
        }
      } else if (ownsActivity && resumedTurnOutput) {
        clearTransientTurnErrorForThread(notificationThreadId)
      }
    }

    if (startedTurn) {
      clearCompletedItems(startedTurn.threadId)
      observeWriterProgress(startedTurn.threadId, true)
      persistentSleepByThreadId.value = omitKey(persistentSleepByThreadId.value, startedTurn.threadId)
      retainVisibleLiveMessages(startedTurn.threadId)
      pendingTurnStartsById.set(startedTurn.turnId, startedTurn)
      if (threadGoalById.value[startedTurn.threadId] || threadGoalMutationRevisionById.has(startedTurn.threadId)) {
        const timings = turnTimingByTurnIdByThreadId.value[startedTurn.threadId] ??= {}
        timings[startedTurn.turnId] = {
          startedAt: Math.floor(startedTurn.startedAtMs / 1000), completedAt: null, status: 'inProgress',
        }
      }
      if (typeof turnIndexByTurnIdByThreadId.value[startedTurn.threadId]?.[startedTurn.turnId] !== 'number') {
        setTurnIndexForThread(startedTurn.threadId, startedTurn.turnId, inferNextTurnIndex(startedTurn.threadId))
      }
      const pending = pendingTurnRequestByThreadId.value[startedTurn.threadId]
      const goalRetry = goalAutoRetryByThreadId.get(startedTurn.threadId)
      if (goalRetry && startedTurn.turnId !== goalRetry.failedTurnId) {
        if (goalRetry.timer || (!goalRetry.startInFlight && goalRetry.pending && !goalRetry.accepted)) {
          // Another actor started a new turn while this attempt was waiting.
          cancelGoalAutoRetry(startedTurn.threadId)
        } else {
          if (goalRetry.awaitingNativeTurn && !startedTurn.turnId.endsWith(':unknown')) {
            goalRetry.awaitingNativeTurn = false
          }
          goalRetry.accepted = true
          settleGoalAutoRetryStart(startedTurn.threadId, goalRetry.requestId, true)
        }
      }
      const isScheduledGoalRetryStart = !!goalRetry && !!pending
        && goalRetry.requestId === pending.requestId
        && !!goalRetry.failedTurnId
        && pending.retryOfTurnId === goalRetry.failedTurnId
        && startedTurn.turnId !== goalRetry.failedTurnId
      if ((pending?.turnId && pending.turnId !== startedTurn.turnId)
        || (pending?.retryOfTurnId && !pending.awaitingReceipt && !pending.turnId
          && pending.retryOfTurnId !== startedTurn.turnId && !isScheduledGoalRetryStart)) {
        clearPendingTurnRequest(startedTurn.threadId, pending.requestId)
      }
      const submittedEffort = pending && (!pending.turnId || pending.turnId === startedTurn.turnId)
        ? pending.effort : ''
      updateActiveTurnMetadata(
        startedTurn.threadId,
        startedTurn.turnId,
        startedTurn.reasoningEffort || submittedEffort,
        startedTurn.startedAtMs,
      )
      maybeUnblockInterruptForActiveTurn(startedTurn.threadId, startedTurn.turnId)
      clearLivePlansForThread(startedTurn.threadId)
      clearLiveFileChangesForThread(startedTurn.threadId)
      clearLiveTurnDiffForThread(startedTurn.threadId)
      clearLiveAgentMessagesForThread(startedTurn.threadId)
      if (liveCommandsByThreadId[startedTurn.threadId]) {
        delete liveCommandsByThreadId[startedTurn.threadId]
      }
      pruneLiveMessageOrder(startedTurn.threadId)
      setTurnErrorForThread(startedTurn.threadId, null)
      setTurnActivityForThread(startedTurn.threadId, {
        label: turnActivityByThreadId.value[startedTurn.threadId]?.label ?? 'Thinking',
        details: turnActivityByThreadId.value[startedTurn.threadId]?.details ?? [],
        startedAtMs: startedTurn.startedAtMs,
      })
      setThreadRuntimeStatus(startedTurn.threadId, 'working')
      observeSubagentProgress(startedTurn.threadId, startedTurn.turnId, 'working', startedTurn.startedAtMs, notification.atIso ?? '')
      if (eventUnreadByThreadId.value[startedTurn.threadId]) {
        delete eventUnreadByThreadId.value[startedTurn.threadId]
      }
    }

    const completedTurn = readTurnCompletedInfo(notification)
    const turnError = readTurnErrorState(notification)
    const turnErrorMessage = turnError?.message ?? ''
    const completedThreadId = completedTurn?.threadId ?? extractThreadIdFromNotification(notification)
    if (completedTurn && !completedTurn.turnId.endsWith(':unknown')) {
      observeNativeGoalTurnProgress(completedThreadId, completedTurn.turnId)
    } else if (completedTurn?.failed && goalAutoRetryByThreadId.get(completedThreadId)?.awaitingNativeTurn) {
      cancelGoalAutoRetry(completedThreadId)
    }
    if (completedTurn) {
      goalRetryActivity.completed(completedThreadId, completedTurn.turnId, completedTurn.interrupted)
      const compact = compactions.value[completedTurn.threadId]
      if (compact?.turnId === completedTurn.turnId) delete compactions.value[completedTurn.threadId]
      if (completedTurn.interrupted) interruptPendingWork(completedTurn.threadId, completedTurn.turnId)
      const manualInterruption = manualInterruptByThreadId.value[completedTurn.threadId]
      if (manualInterruption?.turnId === completedTurn.turnId) {
        setManualStop(completedTurn.threadId, completedTurn.interrupted ? { ...manualInterruption, interrupted: true } : undefined)
      }
    }
    const shouldRetryWithFallback = completedTurn && canRetryPendingTurn(completedThreadId, completedTurn.turnId, turnError)
    let shouldRetryWithGoal = false
    if (completedTurn) {
      const activeId = activeTurnIdByThreadId.value[completedTurn.threadId]
      const superseded = isSupersededOutcome(completedThreadId, completedTurn.turnId)
      const closesIdle = closingTurn === completedTurn.turnId
      if (closesIdle) {
        clearPendingIdle(completedTurn.threadId)
        // A fallback page may have started while waiting. Even a ready → ready
        // transition supersedes that older snapshot of the turn.
        threadProgressRevisionById.set(completedTurn.threadId, ++nextThreadProgressRevision)
      }
      if (pendingTurnRequestByThreadId.value[completedThreadId]?.retryOfTurnId === completedTurn.turnId) return
      if (!activeId && lastSettledTurnByThreadId.get(completedThreadId) === completedTurn.turnId
        && !pendingTurnStartsById.has(completedTurn.turnId) && !liveMessagesForThread(completedThreadId).length) {
        // Idle alone can settle a turn before its first failed completion.
        // An explicit outcome, including a summary folded into Worked, wins
        // over replays and must not bump recency or schedule another retry.
        const timing = turnTimingByTurnIdByThreadId.value[completedThreadId]?.[completedTurn.turnId]
        const lateFailure = completedTurn.failed && !turnSummaryByThreadId.value[completedThreadId]?.[completedTurn.turnId]
          && timing?.status !== 'completed' && timing?.status !== 'failed'
          && !hasWorkedMessageForTurn(persistedMessagesByThreadId[completedThreadId] ?? [], completedTurn.turnId)
        // A status notification may settle the turn before Codex sends its
        // interrupted completion. Preserve the explicit manual stop outcome
        // even though the ordinary duplicate-completion guard would discard
        // this late terminal event.
        const manualStop = manualInterruptByThreadId.value[completedThreadId]
        if (completedTurn.interrupted && manualStop?.turnId === completedTurn.turnId) {
          const startedAtMs = completedTurn.startedAtMs
          const durationMs = readNumber(asRecord(notification.params)?.durationMs)
            ?? readNumber(asRecord(asRecord(notification.params)?.turn)?.durationMs)
            ?? (typeof startedAtMs === 'number' ? completedTurn.completedAtMs - startedAtMs : null)
          setTurnSummaryForThread(completedThreadId, {
            turnId: completedTurn.turnId,
            durationMs: typeof durationMs === 'number' && durationMs > 0 ? durationMs : null,
            cancelled: true,
            stopped: true,
          })
          setThreadRuntimeStatus(completedThreadId, 'interrupted', { preserveLive: true })
        }
        if (!lateFailure) return
      }
      const startedTurnState = pendingTurnStartsById.get(completedTurn.turnId)
      if (threadGoalById.value[completedTurn.threadId] || threadGoalMutationRevisionById.has(completedTurn.threadId)) {
        const timings = turnTimingByTurnIdByThreadId.value[completedTurn.threadId] ??= {}
        const start = completedTurn.startedAtMs ?? startedTurnState?.startedAtMs
        timings[completedTurn.turnId] = {
          startedAt: start === undefined ? timings[completedTurn.turnId]?.startedAt ?? null : Math.floor(start / 1000),
          completedAt: Math.floor(completedTurn.completedAtMs / 1000),
          status: completedTurn.cancelled ? 'interrupted' : 'completed',
        }
      }
      if (startedTurnState) {
        pendingTurnStartsById.delete(completedTurn.turnId)
      }

      const rawDurationMs =
        readNumber(asRecord(notification.params)?.durationMs) ??
        readNumber(asRecord(asRecord(notification.params)?.turn)?.durationMs) ??
        (typeof completedTurn.startedAtMs === 'number'
          ? completedTurn.completedAtMs - completedTurn.startedAtMs
          : null) ??
        (startedTurnState ? completedTurn.completedAtMs - startedTurnState.startedAtMs : null)

      const durationMs = typeof rawDurationMs === 'number' && rawDurationMs > 0 ? rawDurationMs : null
      setTurnSummaryForThread(completedTurn.threadId, {
        turnId: completedTurn.turnId,
        durationMs,
        cancelled: completedTurn.cancelled || !!turnErrorMessage,
        stopped: completedTurn.interrupted,
      })
      // A delayed completion still contributes its duration to history, but
      // must never finish a newer turn or release its writer lock.
      if (superseded) {
        if (turnError) appendTurnErrorMessage(completedThreadId, turnError, notification.atIso)
        return
      }
      if (!activeId && isThreadRunning(threadRuntimeById.value[completedTurn.threadId])
        && lastSettledTurnByThreadId.get(completedTurn.threadId) === completedTurn.turnId) return
      if (activeId && activeId !== completedTurn.turnId && !completedTurn.turnId.endsWith(':unknown')) return
      const turnId = completedTurn.turnId.endsWith(':unknown') ? activeId : completedTurn.turnId
      if (!turnError) cancelGoalAutoRetry(completedTurn.threadId, true, true, turnId)
      shouldRetryWithGoal = Boolean(turnError && scheduleGoalAutoRetry(completedTurn.threadId, turnId, turnError))
      // A retry may finish before the send receipt or while disconnected.
      // Receipt time is not evidence that a replay finished after the fault.
      const failure = listedFailures.get(completedThreadId)
      if (!completedTurn.cancelled && failure && failure.kind !== 'superseded') {
        const newer = turnId && completedTurn.confirmedSuccess && completedTurn.startedAtMs !== undefined
          && completedTurn.startedAtMs > Date.parse(failure.updatedAtIso)
        if (!newer && !pendingTurnRequestByThreadId.value[completedThreadId]?.awaitingReceipt) {
          // Reconcile the transcript without recording this unconfirmed ID
          // as the last settled turn ahead of the known failure.
          queueTranscriptRefresh(completedThreadId)
          return
        }
        supersedeListedFailure(completedThreadId)
      }
      settlePendingMediaAndWebActions(completedTurn.threadId, turnId,
        completedTurn.failed || turnError ? 'failed' : completedTurn.cancelled ? 'interrupted' : 'completed')
      observeWriterProgress(completedTurn.threadId, false)
      updateActiveTurnMetadata(completedTurn.threadId, '', '', null)
      const outcome = completedTurn.failed ? 'error' : completedTurn.cancelled ? 'interrupted' : 'ready'
      const childOutcome = subagentTurnOutcome(readString(asRecord(eventParams?.turn)?.status) || readString(eventParams?.status))
      if (childOutcome) observeSubagentProgress(completedTurn.threadId, completedTurn.turnId, childOutcome, completedTurn.completedAtMs, notification.atIso ?? '')
      setThreadRuntimeStatus(completedTurn.threadId, outcome, { preserveLive: true })
      persistentSleepByThreadId.value = omitKey(persistentSleepByThreadId.value, completedTurn.threadId)
      setTurnActivityForThread(completedTurn.threadId, null)
      clearReasoningSummariesForThread(completedTurn.threadId)
      markThreadUnreadByEvent(completedTurn.threadId)
      if (!shouldRetryWithFallback) {
        const threadId = completedTurn.threadId
        const compact = startedTurnState?.manualCompaction
        if (compact && !completedTurn.cancelled && !compact.receivedUsage) liveTokenUsageThreadIds.delete(threadId)
        const complete = canCommitCompletedTurnLocally(threadId, turnId, completedTurn.cancelled, compact)
        retainVisibleLiveMessages(threadId)
        clearCompletedTurnLiveState(threadId, { preservePendingRequest: shouldRetryWithGoal })
        updateThreadAfterTurn(threadId, notification.atIso)
        if (complete) {
          lastSettledTurnByThreadId.set(threadId, turnId)
          if (pendingThreadMessageRefresh.get(threadId) === turnId) pendingThreadMessageRefresh.delete(threadId)
        } else {
          queueTranscriptRefresh(threadId, turnId)
        }
        clearCompletedItems(threadId, turnId)
      }
    }

    if (turnError) {
      if (!lockThreadForActiveWriter(completedThreadId, turnError.message)) {
        setTurnErrorForThread(completedThreadId, turnError.message, turnError)
        appendTurnErrorMessage(completedThreadId, turnError)
        error.value = turnErrorMessage
        if (shouldRetryWithFallback && completedTurn) {
          void retryPendingTurnWithFallback(completedThreadId, completedTurn.turnId)
        }
      }
    } else if (completedTurn) {
      setTurnErrorForThread(completedTurn.threadId, null)
    }

    if (notificationErrorState) {
      const errorThreadId = notificationThreadId
      const failedTurnId = readExplicitErrorTurnId(notification)
      if (failedTurnId && pendingTurnRequestByThreadId.value[errorThreadId]?.retryOfTurnId === failedTurnId) return
      if (errorThreadId) {
        if (!notificationErrorState.willRetry) {
          delete compactions.value[errorThreadId]
          settlePendingMediaAndWebActions(errorThreadId, notificationErrorState.turnId ?? activeErrorTurnId, 'failed')
          observeSubagentProgress(errorThreadId, notificationErrorState.turnId ?? '', 'error', parseIsoTimestamp(notification.atIso) ?? Date.now(), notification.atIso ?? '')
          setThreadRuntimeStatus(errorThreadId, 'error', { preserveLive: true })
          setTurnActivityForThread(errorThreadId, null)
          updateActiveTurnMetadata(errorThreadId, '', '', null)
        }
        setTurnErrorForThread(errorThreadId, notificationErrorState.message, {
          ...notificationErrorState, retryAtIso: notificationErrorState.willRetry ? notification.atIso : undefined,
          retryObservedOrder: notificationErrorState.willRetry ? nextLiveMessageOrder++ : undefined,
        })
        if (isRetryAttemptError(notificationErrorState) || !notificationErrorState.willRetry) {
          appendTurnErrorMessage(errorThreadId, notificationErrorState, notification.atIso)
        }
        if (!notificationErrorState.willRetry) {
          const terminalTurnId = notificationErrorState.turnId || failedTurnId || activeErrorTurnId
          shouldRetryWithGoal = Boolean(terminalTurnId && scheduleGoalAutoRetry(errorThreadId, terminalTurnId, notificationErrorState))
        }
      }
      if (!notificationErrorState.willRetry) error.value = notificationErrorState.message
      if (canRetryPendingTurn(errorThreadId, failedTurnId, notificationErrorState)) {
        void retryPendingTurnWithFallback(errorThreadId, failedTurnId)
      } else if (!errorThreadId && selectedModelId.value.trim() !== MODEL_FALLBACK_ID && allowsModelFallback(notificationErrorState)) {
        setSelectedModelId(MODEL_FALLBACK_ID)
      }
    }

    if (planUpdate) {
      upsertLivePlanMessage(planUpdate.threadId, planUpdate.message)
      const activeStep = planUpdate.message.plan?.steps.find((step) => step.status === 'inProgress')
      if (ownsActivity) setTurnActivityForThread(planUpdate.threadId, {
        label: 'Planning',
        details: activeStep ? [activeStep.step] : [],
        replaceDetails: true,
      })
    }

    if (planDelta) {
      upsertLivePlanMessage(planDelta.threadId, planDelta.message)
      if (ownsActivity) setTurnActivityForThread(planDelta.threadId, {
        label: 'Planning',
        details: [],
      })
    }

    const planCompleted = readPlanCompleted(notification)
    if (planCompleted) {
      upsertLivePlanMessage(planCompleted.threadId, planCompleted.message)
    }

    if (!notificationThreadId || !trackTranscript) return

    const liveAgentMessageDelta = readAgentMessageDelta(notification)
    if (liveAgentMessageDelta) {
      const liveThreadId = liveAgentMessageDelta.threadId || notificationThreadId
      const target = { id: liveAgentMessageDelta.messageId, turnId: liveAgentMessageDelta.turnId }
      const existing = liveAgentMessagesByThreadId[liveThreadId]?.find((message) => sameTranscriptItem(message, target))
        ?? persistedMessagesByThreadId[liveThreadId]?.find((message) => sameTranscriptItem(message, target))
      if (!existing?.text) rememberPendingStream(liveThreadId, target)
      let delta = liveAgentMessageDelta.delta
      const offsets = replyReplayByTurn.get(turnStateKey(liveThreadId, target.turnId))
      const offset = offsets?.get(target.id)
      if (existing && offsets && offset != null) {
        const replay = consumeReplyReplay(existing.text, offset, delta)
        offsets.set(target.id, replay.offset)
        delta = replay.delta
        if (!delta) return
      }
      const snapshot = existing && streamSnapshot(liveThreadId, existing)
      const nextText = appendStreamDelta(existing?.text ?? '', delta, snapshot)
      // Catching up to an already visible page advances the accumulator only.
      if (clearRetryOnFreshDelta && !snapshot?.startsWith(nextText)) clearTransientTurnErrorForThread(liveThreadId, true)
      upsertLiveAgentMessage(liveThreadId, {
        id: liveAgentMessageDelta.messageId,
        role: 'assistant',
        text: nextText,
        messageType: 'agentMessage.live',
        ...(existing?.phase || liveAgentMessageDelta.phase
          ? { phase: liveAgentMessageDelta.phase ?? existing?.phase }
          : {}),
        ...(liveAgentMessageDelta.turnId ? { turnId: liveAgentMessageDelta.turnId } : existing?.turnId ? { turnId: existing.turnId } : {}),
        ...(typeof liveAgentMessageDelta.turnIndex === 'number'
          ? { turnIndex: liveAgentMessageDelta.turnIndex }
          : typeof existing?.turnIndex === 'number' ? { turnIndex: existing.turnIndex } : {}),
      })
    }

    const agentMessageItem = readAgentMessageItem(notification)
    if (agentMessageItem) {
      // The started item carries phase even before the first text delta. Keep
      // that record to avoid treating a commentary delta as a final answer.
      upsertLiveAgentMessage(notificationThreadId, agentMessageItem, notification.method === 'item/started')
    }

    const richItem = readRichItemNotification(notification)
    if (richItem?.messageType === 'fileChange') {
      upsertLiveFileChangeMessage(notificationThreadId, richItem)
    } else if (richItem) {
      upsertLiveAgentMessage(notificationThreadId, richItem)
    }

    const mcpProgress = readMcpToolProgress(notification)
    if (mcpProgress) {
      const previous = richToolForNotification(notificationThreadId, notification, mcpProgress.itemId)
      if (previous?.toolCall?.kind === 'mcp') {
        upsertLiveAgentMessage(notificationThreadId, {
          ...previous,
          toolCall: appendMcpToolProgress(previous.toolCall, mcpProgress.message),
        })
      }
    }

    const turnDiff = notification.method === 'turn/diff/updated' ? readTurnDiffUpdate(notification.params) : null
    // A turn snapshot is a full replacement. Once its turn is settled, a
    // delayed snapshot from the same turn must not overwrite the visible
    // result (or clear it with an empty diff). A snapshot for a newer turn can
    // arrive before turn/started and is kept; the turn id is its only anchor.
    if (turnDiff && turnDiff.threadId === notificationThreadId
      && !isSettledTurn(notificationThreadId, turnDiff.turnId)
      && !isSupersededTurn(notificationThreadId, turnDiff.turnId)) {
      upsertLiveTurnDiff(turnDiff)
    }

    const commandStarted = readCommandExecutionStarted(notification, previousCommand)
    if (commandStarted) {
      upsertLiveCommand(notificationThreadId, commandStarted)
    }

    const commandDelta = readCommandOutputDelta(notification)
    if (commandDelta) {
      const current = previousCommand
      if (!current) {
        bufferEarlyCommand(notificationThreadId, notificationItem(notification, commandDelta.itemId), commandDelta.delta, commandDelta.outputDeferred)
      } else if (current.commandExecution?.status === 'inProgress') {
        if (!current.commandExecution.aggregatedOutput && commandDelta.delta) rememberPendingStream(notificationThreadId, current)
        const snapshot = streamSnapshotEntry(notificationThreadId, current)
        const currentOutput = current.commandExecution.aggregatedOutput
        const output = appendStreamDelta(currentOutput, commandDelta.delta, snapshot?.text)
        const usesSnapshot = snapshot && output !== currentOutput + commandDelta.delta
        const outputPreviewOrigin = commandOutputOrigin(output, usesSnapshot ? snapshot.origin : current.outputPreviewOrigin)
        const aggregatedOutput = output.slice(-LIVE_COMMAND_OUTPUT_LIMIT)
        const outputDeferred = commandDelta.outputDeferred
          || current.outputDeferred === true
          || aggregatedOutput.length < output.length
        upsertLiveCommand(notificationThreadId, {
          ...current,
          outputPreviewOrigin,
          commandExecution: { ...current.commandExecution, aggregatedOutput },
          ...(outputDeferred ? { outputDeferred: true } : {}),
        })
      }
    }

    const terminalInteraction = readTerminalInteraction(notification)
    if (terminalInteraction && terminalInteraction.threadId === notificationThreadId) {
      const liveCommands = liveCommandsByThreadId[notificationThreadId] ?? []
      const persistedMessages = persistedMessagesByThreadId[notificationThreadId] ?? []
      const target = notificationItem(notification, terminalInteraction.itemId)
      const liveCommand = liveCommands.find((message) => sameTranscriptItem(message, target))
      const current = liveCommand ?? persistedMessages.find((message) => sameTranscriptItem(message, target))
      if (current?.commandExecution) {
        const interactions = current.commandExecution.terminalInteractions ?? []
        const nextInteraction = { processId: terminalInteraction.processId, stdin: terminalInteraction.stdin }
        const nextInteractions = [...interactions, nextInteraction]
        const nextMessage: UiMessage = {
          ...current,
          commandExecution: {
            ...current.commandExecution,
            processId: current.commandExecution.processId ?? terminalInteraction.processId,
            terminalInteractions: nextInteractions,
          },
        }
        if (liveCommand) upsertLiveCommand(notificationThreadId, nextMessage)
        else setPersistedMessagesForThread(notificationThreadId, upsertMessage(persistedMessages, nextMessage))
      }
    }

    const commandCompleted = readCommandExecutionCompleted(notification)
    if (commandCompleted) {
      upsertLiveCommand(notificationThreadId, commandCompleted)
    }

    if (completedTurn) shouldAutoScrollOnNextAgentEvent = false
  }

  function clearPendingIdle(threadId: string): void {
    const pending = pendingIdleTurns.value.get(threadId)
    if (!pending) return
    window.clearTimeout(pending.timer)
    pendingIdleTurns.value.delete(threadId)
  }

  // A newly started turn (even before its RPC receipt) owns the composer.
  // Remember the old id so delayed starts, errors and external status echoes
  // cannot take it back. There need not be a matching turn/completed event.
  function finishPendingIdle(threadId: string): void {
    const pending = pendingIdleTurns.value.get(threadId)
    if (!pending) return
    clearPendingIdle(threadId)
    lastSettledTurnByThreadId.set(threadId, pending.turnId)
    pendingTurnStartsById.delete(pending.turnId)
    clearCompletedItems(threadId, pending.turnId)
  }

  function waitForTurnCompletion(threadId: string, turnId: string): void {
    clearPendingIdle(threadId)
    const timer = window.setTimeout(async () => {
      // Do not mark a turn settled merely because the fallback read has begun:
      // final items and even errors can still arrive while that page is in flight.
      if (!isThreadRunning(threadRuntimeById.value[threadId])) {
        delete loadedVersionByThreadId.value[threadId]
        lastMessageLoadAtByThreadId.delete(threadId)
        if (threadId !== selectedThreadId.value && threadId !== agentThreadId.value) delete loadedMessagesByThreadId.value[threadId]
        await refreshChangedTranscript(threadId, turnId)
      }
      if (pendingIdleTurns.value.get(threadId)?.turnId === turnId) finishPendingIdle(threadId)
    }, TURN_COMPLETION_GRACE_MS)
    pendingIdleTurns.value.set(threadId, { turnId, timer })
  }

  function scheduleNotificationSync(): void {
    if (eventSyncTimer !== null || typeof window === 'undefined') return
    eventSyncTimer = window.setTimeout(() => {
      eventSyncTimer = null
      if (pendingThreadsRefresh) {
        pendingThreadsRefresh = false
        void loadThreads().catch(() => {})
      }
      if (pendingQueueRefresh) {
        pendingQueueRefresh = false
        void refreshQueueState()
      }
      for (const threadId of pendingThreadMessageRefresh.keys()) {
        pendingThreadMessageRefresh.delete(threadId)
        void refreshChangedTranscript(threadId)
      }
    }, EVENT_SYNC_DEBOUNCE_MS)
  }

  async function refreshChangedTranscript(threadId: string, idleTurnId?: string): Promise<void> {
    const epoch = runtimeStateEpoch
    const previous = loadMessagePromiseByThreadId.get(threadId)
    if (previous) await previous.catch(() => {})
    if (epoch !== runtimeStateEpoch || pendingThreadMessageRefresh.has(threadId)) return
    if (idleTurnId && pendingIdleTurns.value.get(threadId)?.turnId !== idleTurnId) return
    const replace = pendingThreadReplacementRefresh.has(threadId)
    const external = externalTurns.get(threadId)
    if (external?.correction === 'pending') external.correction = 'requested'
    else if (!replace && isThreadRunning(threadRuntimeById.value[threadId])) return
    if (threadId === agentThreadId.value) await refreshAgentTranscript()
    else if (threadId === selectedThreadId.value) {
      await loadMessages(threadId, { silent: true, force: true, replace }).catch(() => {})
    }
  }

  function queueTranscriptRefresh(threadId: string, turnId = ''): void {
    if (!threadId || (turnId && lastSettledTurnByThreadId.get(threadId) === turnId)) return
    clearPendingIdle(threadId)
    if (turnId) lastSettledTurnByThreadId.set(threadId, turnId)
    delete loadedVersionByThreadId.value[threadId]
    lastMessageLoadAtByThreadId.delete(threadId)
    if (threadId !== selectedThreadId.value && threadId !== agentThreadId.value) {
      delete loadedMessagesByThreadId.value[threadId]
      return
    }
    if (!turnId || !pendingThreadMessageRefresh.has(threadId)) pendingThreadMessageRefresh.set(threadId, turnId)
    scheduleNotificationSync()
  }

  function hydrateWorkspaceRootsStateIfNeeded(rootsState: WorkspaceRootsState | null): void {
    if (hasHydratedWorkspaceRootsState || !rootsState) return
    hasHydratedWorkspaceRootsState = true
    loadedThreadListRootsState = rootsState

    try {
      // Hydrate only from the workspace configuration. Historical CWDs can
      // arrive on later pages, via search, or when opening a child agent.
      const roots = getWorkspaceProjectOrderPaths(rootsState)
      const localOrder = mergeProjectOrder(projectOrder.value, roots.map((projectName) => ({ projectName, threads: [] })))
      projectOrder.value = rootsState.projectOrder.length ? roots : localOrder.filter((root) => roots.includes(root))
      projectRootRealPaths.value = { ...rootsState.rootRealPaths }
      const projects = resolveWorkspaceProjects(rootsState)
      localProjectRoots.value = projectOrder.value.filter((root) => projects.roots.has(root))

      if (Object.keys(rootsState.labels).length > 0 || (rootsState.remoteProjects ?? []).length > 0) {
        const nextLabels = { ...projectDisplayNameById.value }
        let changed = false
        for (const [rootPath, label] of Object.entries(rootsState.labels)) {
          const normalizedRootPath = normalizePathForUi(rootPath).trim()
          const projectNames = [toHistoryProjectName(rootPath)]
          if (normalizedRootPath) projectNames.push(normalizedRootPath)
          for (const projectName of projectNames) {
            if (nextLabels[projectName] === label) continue
            nextLabels[projectName] = label
            changed = true
          }
        }
        for (const [root, previous] of projects.recoveredFrom) {
          if (!nextLabels[root] && nextLabels[previous]) {
            nextLabels[root] = nextLabels[previous]
            changed = true
          }
        }
        for (const rootPath of projects.roots) {
          const projectName = toHistoryProjectName(rootPath)
          const leafName = toProjectNameFromWorkspaceRoot(rootPath)
          const parentLeafName = toProjectName(getPathParent(rootPath))
          if (!parentLeafName.startsWith('.') || parentLeafName === leafName) continue
          const displayName = `${leafName} ${parentLeafName}`
          if (nextLabels[projectName] !== undefined || nextLabels[projectName] === displayName) continue
          nextLabels[projectName] = displayName
          changed = true
        }
        for (const remoteProject of rootsState.remoteProjects ?? []) {
          const label = getRemoteProjectDisplayName(remoteProject)
          if (nextLabels[remoteProject.id] === label) continue
          nextLabels[remoteProject.id] = label
          changed = true
        }
        if (changed) {
          projectDisplayNameById.value = nextLabels
        }
      }
    } catch {
      // Keep local storage fallback when global state is unavailable.
    }
  }

  async function loadWorkspaceRootOptionsState(): Promise<void> {
    const roots = await loadWorkspaceRootsStateForThreadList()
    if (!roots) return
    if (!hasHydratedWorkspaceRootsState) hydrateWorkspaceRootsStateIfNeeded(roots)
    else if (roots.rootRealPaths) projectRootRealPaths.value = { ...roots.rootRealPaths }
  }

  async function loadThreadTitleCacheIfNeeded(): Promise<void> {
    if (threadTitleCacheLoaded) return
    if (!threadTitleCachePromise) {
      const request = (async () => {
        try {
          const cache = await getThreadTitleCache()
          cachedThreadTitles = cache.titles
          threadTitleCacheLoaded = true
        } catch {
          // Title cache is optional; keep UI functional.
        } finally {
          threadTitleCachePromise = null
        }
      })()
      threadTitleCachePromise = request
    }
    await threadTitleCachePromise
  }

  async function loadWorkspaceRootsStateForThreadList(): Promise<WorkspaceRootsState | null> {
    try {
      return await getWorkspaceRootsState()
    } catch {
      return null
    }
  }

  async function requestThreadTitleGeneration(threadId: string, prompt: string, cwd: string | null): Promise<void> {
    if (liveThreadTitles.has(threadId) || cachedThreadTitles[threadId]) return
    const trimmed = prompt.trim()
    if (!trimmed) return
    const truncated = trimmed.length > 300 ? trimmed.slice(0, 300) : trimmed
    try {
      const title = await generateThreadTitle(threadId, truncated, cwd)
      if (!title || liveThreadTitles.has(threadId)) return
      applyLiveThreadTitle(threadId, title)
    } catch {
      // Title generation is best-effort.
    }
  }

  function applyThreadGroups(groups: UiProjectGroup[]): void {
    const visibleGroups = disambiguateProjectGroupsByCwd(groups)
    const migratedDisplayNames = migrateProjectDisplayNamesForGroups(projectDisplayNameById.value, visibleGroups)
    if (migratedDisplayNames !== projectDisplayNameById.value) {
      projectDisplayNameById.value = migratedDisplayNames
      saveProjectDisplayNames(projectDisplayNameById.value)
    }
    const retainedIds = new Set<string>()
    for (const group of visibleGroups) {
      for (const thread of group.threads) retainedIds.add(thread.id)
    }
    markServerListedThreads(retainedIds)
    const mergedWithInProgress = mergeIncomingWithLocalInProgressThreads(
      sourceGroups.value,
      visibleGroups,
      retainedIds,
      threadRuntimeById.value,
    )
    const previous = new Map(sourceGroups.value.map((group) => [group.projectName, group.threads]))
    const ordered = orderProjectGroups(mergedWithInProgress, projectOrder.value)
    for (const group of ordered) {
      sortThreads(group.threads, threadSortMode.value, previous.get(group.projectName))
    }
    sourceGroups.value = mergeThreadGroups(sourceGroups.value, ordered)
    if (agentThreadId.value) retainedIds.add(agentThreadId.value)
    threadRuntimeById.value = pruneThreadStateMap(threadRuntimeById.value, retainedIds)
    publishThreadGroups()
  }

  function reportQueueError(threadId: string, cause: unknown, action: 'add' | 'reorder' | 'remove'): void {
    if (lockThreadForActiveWriter(threadId, cause)) return
    const conflict = asRecord(cause)?.status === 409
    const message = conflict && action !== 'add'
      ? 'This message is no longer queued.'
      : action === 'remove' ? 'Could not remove the queued message. It may still be sent.'
      : 'Could not update the queue. Try again.'
    queueErrors.value.set(threadId, message)
    if (conflict) void refreshQueueState()
  }

  async function loadPersistedQueueStateIfNeeded(): Promise<void> {
    if (hasLoadedPersistedQueueState) return
    await refreshQueueState()
  }

  function trackThreadRemovals(): Set<string> {
    const removedIds = new Set<string>()
    pendingThreadReads.add(removedIds)
    return removedIds
  }

  function withoutRemovedThreads(groups: UiProjectGroup[], removedIds: Set<string>): UiProjectGroup[] {
    for (const threadId of removedIds) groups = removeThreadFromGroups(groups, threadId)
    return groups
  }

  function removeThreadIdsFromLoadedLists(threadIds: string[], archived = false): void {
    const removedIds = new Set(threadIds.map((threadId) => threadId.trim()).filter(Boolean))
    if (!removedIds.size) return
    onThreadsRemoved?.([...removedIds])
    for (const pending of pendingThreadReads) {
      for (const threadId of removedIds) pending.add(threadId)
    }
    for (const threadId of removedIds) {
      setManualStop(threadId)
      forgetRecoveredRetryAttempts(threadId)
      externalTurns.delete(threadId)
      threadSummaryLoadById.delete(threadId)
      receipts.forget(threadId)
      threadProjectionCache.clear(threadId)
      threadProjectionRevisionById.delete(threadId)
      optimisticProjectionByThreadId.delete(threadId)
      goalRetryHistoryProjectionByThreadId.delete(threadId)
    }

    if (removedIds.has(selectedThreadId.value)) {
      const currentId = selectedThreadId.value
      const candidates = flattenThreads(projectGroups.value).filter((thread) => thread.id === currentId
        || (!removedIds.has(thread.id) && !thread.parentThreadId))
      const nextId = findAdjacentThreadId(candidates, currentId) || candidates.find((thread) => thread.id !== currentId)?.id
      void selectThread(nextId ?? '')
    }

    loadedThreadListGroups = withoutRemovedThreads(loadedThreadListGroups, removedIds)
    sourceGroups.value = withoutRemovedThreads(sourceGroups.value, removedIds)
    clearThreadGoalState(removedIds)
    for (const id of removedIds) subagentProgress.value.delete(id)
    for (const id of removedIds) listedFailures.delete(id)
    threadRuntimeById.value = omitKeys(threadRuntimeById.value, removedIds)
    if (!archived) {
      for (const id of removedIds) liveThreadTitles.delete(id)
      cachedThreadTitles = omitKeys(cachedThreadTitles, removedIds)
    }
    publishThreadGroups()
  }

  function mergeThreadGroupPages(previous: UiProjectGroup[], incoming: UiProjectGroup[]): UiProjectGroup[] {
    if (previous.length === 0) return incoming
    if (incoming.length === 0) return previous

    const threadById = new Map<string, UiThread>()
    for (const thread of flattenThreads(previous)) {
      threadById.set(thread.id, thread)
    }
    for (const thread of flattenThreads(incoming)) {
      const current = threadById.get(thread.id)
      // Older pagination and partial summaries can race the live first page.
      // A stale snapshot must not move the conversation back down the list.
      const keepRecency = current?.recencyAtIso && (!thread.recencyAtIso || threadTimestamp(thread) < threadTimestamp(current))
      threadById.set(thread.id, keepRecency ? { ...thread, recencyAtIso: current.recencyAtIso } : thread)
    }
    const groupsByProject = new Map<string, UiThread[]>()
    for (const thread of threadById.values()) {
      const projectName = toHistoryProjectName(thread.cwd || thread.projectName)
      const nextThread = thread.projectName === projectName ? thread : { ...thread, projectName }
      const existing = groupsByProject.get(projectName)
      if (existing) existing.push(nextThread)
      else groupsByProject.set(projectName, [nextThread])
    }

    return Array.from(groupsByProject, ([projectName, threads]) => ({ projectName, threads }))
  }

  function applyStartedThread(notification: RpcNotification): boolean {
    const thread = asRecord(asRecord(notification.params)?.thread)
    if (thread?.ephemeral === true) return true
    if (!thread || !readString(thread.id).trim()) return false
    const previous = getListedThread(readString(thread.id))
    if (typeof thread.cwd !== 'string') return Boolean(previous)
    const createdAt = readNumber(thread.createdAt) ?? readNumber(thread.updatedAt)
      ?? (parseIsoTimestamp(notification.atIso) ?? Date.now()) / 1000
    const updatedAt = readNumber(thread.updatedAt) ?? createdAt
    if (previous && (parseIsoTimestamp(previous.updatedAtIso) ?? 0) > updatedAt * 1000) return true
    const summary = normalizeThreadSummaryV2({
      thread: { ...thread, createdAt, updatedAt, preview: readString(thread.preview) } as Thread,
    })
    if (previous) {
      if (summary.title === 'Untitled thread') summary.title = previous.title
      if (!summary.preview) summary.preview = previous.preview
      if (previous.inProgress && !summary.inProgress) {
        summary.inProgress = true
        summary.runtimeStatus = previous.runtimeStatus
      }
    }
    insertThreadSummaries([summary])
    return true
  }

  function updateThreadAfterTurn(threadId: string, atIso: string): void {
    const position = threadPositions.get(threadId)
    if (!position) return
    const { groupIndex, threadIndex } = position
    const rows = sourceGroups.value[groupIndex].threads
    const current = rows[threadIndex]
    const completedAt = parseIsoTimestamp(atIso) ?? Date.now()
    const updatedAtIso = new Date(Math.max(completedAt, parseIsoTimestamp(current.updatedAtIso) ?? 0)).toISOString()
    const recencyAtIso = new Date(Math.max(completedAt, threadTimestamp(current))).toISOString()
    const reply = lastThreadReply(persistedMessagesByThreadId[threadId] ?? [])
    const runtimeStatus = threadRuntimeById.value[threadId] ?? current.runtimeStatus
    const next = {
      ...current, updatedAtIso, recencyAtIso, preview: reply.slice(0, 500) || current.preview,
      runtimeStatus, inProgress: isThreadRunning(runtimeStatus),
    }
    // Recency only advances. Move this one row up past strictly older rows,
    // preserving both same-second ties and the independent creation order.
    let target = threadIndex
    if (threadSortMode.value === 'updated') {
      const timestamp = threadTimestamp(next)
      while (target > 0 && threadTimestamp(rows[target - 1]) < timestamp) target--
    }
    const replace = (groups: UiProjectGroup[], row: UiThread) => {
      const updated = patchThreadRow(groups, groups, position, row)
      if (target !== threadIndex) {
        const threads = updated[groupIndex].threads
        threads.splice(threadIndex, 1)
        threads.splice(target, 0, row)
      }
      return updated
    }
    const cached = loadedThreadListGroups.find((row) => row.projectName === current.projectName)
    const cachedIndex = cached?.threads.findIndex(row => row.id === threadId) ?? -1
    if (cached && cachedIndex >= 0) {
      cached.threads[cachedIndex] = next
    } else {
      loadedThreadListGroups = mergeThreadGroupPages(loadedThreadListGroups, [{ projectName: current.projectName, threads: [next] }])
    }
    if (loadedMessagesByThreadId.value[threadId]) loadedVersionByThreadId.value[threadId] = updatedAtIso
    if (threadId === selectedThreadId.value && !receipts.get(threadId)?.state) recordReadTimestamp(next)
    sourceGroups.value = replace(sourceGroups.value, next)
    const displayed = replace(projectGroups.value, threadWithFlags(next))
    for (let index = target; index <= threadIndex; index++) {
      threadPositions.set(displayed[groupIndex].threads[index].id, { groupIndex, threadIndex: index })
    }
    projectGroups.value = displayed
  }

  function insertThreadSummaries(threads: UiThread[], requestedAt?: number): void {
    const seen = new Set<string>()
    const normalizedThreads: UiThread[] = []
    for (const thread of threads) {
      if (!thread.id.trim() || seen.has(thread.id)) continue
      seen.add(thread.id)
      const projectName = toHistoryProjectName(thread.cwd || thread.projectName)
      normalizedThreads.push(thread.projectName === projectName ? thread : { ...thread, projectName })
    }
    if (normalizedThreads.length === 0) return
    receipts.adopt(normalizedThreads, requestedAt)
    adoptThreadListState(normalizedThreads, new Map(threadProgressRevisionById))

    const incomingGroups = normalizedThreads.map((thread) => ({
      projectName: thread.projectName,
      threads: [thread],
    }))
    loadedThreadListGroups = mergeThreadGroupPages(loadedThreadListGroups, incomingGroups)
    applyThreadGroups(loadedThreadListGroups)
  }

  function adoptThreadListState(threads: UiThread[], revisions: ReadonlyMap<string, number>, pendingTitles?: Set<string>): void {
    const next = threadRuntimeById.value
    for (const thread of threads) {
      if (pendingTitles === titlesToReconcile && thread.hasExplicitTitle && pendingTitles.delete(thread.id)
        && liveThreadTitles.has(thread.id)) {
        liveThreadTitles.set(thread.id, thread.title)
      }
      // A response requested before a turn/status notification must not undo
      // that newer state. A submitted local turn may also precede thread/list.
      if (threadProgressRevisionById.get(thread.id) !== revisions.get(thread.id)) continue
      const current = next[thread.id]
      const status = thread.runtimeStatus ?? (thread.inProgress ? 'working' : 'idle')
      if (isThreadRunning(status)) {
        // A fresh list can still contain the failed turn as active before its
        // terminal state reaches storage. Without a turn ID it cannot prove
        // recovery or retire the evidence used to reject that turn's replays.
        const failure = turnErrorByThreadId.value[thread.id]
        if (!isThreadRunning(current) && failure?.turnId && !failure.turnId.endsWith(':unknown')
          && !failure.transient && !failure.willRetry && !failure.itemId) continue
        confirmThreadActivity(thread.id)
      }
      if (status === current && status !== 'error') continue
      const failure = listedFailures.get(thread.id)
      if (status === 'error' && failure && thread.updatedAtIso <= failure.updatedAtIso
        && (failure.kind === 'superseded' || isThreadRunning(current))) continue
      // A turn-less list cannot tell a failed or interrupted turn from a
      // successful one. Retain the known outcome until a new turn or detail.
      if ((current === 'error' || current === 'interrupted') && !thread.inProgress && status !== 'error') continue
      if (current === 'ready' && revisions.has(thread.id) && (status === 'notLoaded' || status === 'idle')) continue
      if (!thread.inProgress && !thread.systemError && isThreadRunning(current)) {
        // A list outcome can still describe the previous turn. Let a detail
        // page or notification settle the live turn by ID instead.
        if (activeTurnIdByThreadId.value[thread.id]
          && (status === 'ready' || status === 'error' || status === 'interrupted')) continue
        if (pendingTurnRequestByThreadId.value[thread.id]) continue
        if ((thread.id === selectedThreadId.value || thread.id === agentThreadId.value)
          && (loadedMessagesByThreadId.value[thread.id] === true || status === 'notLoaded')) continue
      }
      if (status === 'error') {
        listedFailures.set(thread.id, { updatedAtIso: thread.updatedAtIso, kind: thread.systemError ? 'systemError' : 'failed' })
      }
      next[thread.id] = status === 'idle' && isThreadRunning(current) ? 'ready' : status
    }
  }

  async function loadMoreThreadHistory(): Promise<void> {
    const cursor = threadListNextCursor
    if (!cursor || isLoadingMoreThreadHistory.value) return
    const removedIds = trackThreadRemovals()
    const requestEpoch = runtimeStateEpoch
    const sortRevision = threadSortRevision
    const progressRevisions = new Map(threadProgressRevisionById)
    const receiptSnapshot = receipts.snapshot()
    const pendingTitles = titlesToReconcile
    isLoadingMoreThreadHistory.value = true

    try {
      const page = await getThreadGroupsPage(cursor, getThreadHistoryPageLimit(), threadSortMode.value)
      if (requestEpoch !== runtimeStateEpoch || sortRevision !== threadSortRevision || cursor !== threadListNextCursor) return
      loadedThreadListCursors.add(cursor)
      const repeatedCursor = page.nextCursor !== null && loadedThreadListCursors.has(page.nextCursor)
      threadListNextCursor = repeatedCursor ? null : page.nextCursor
      if (repeatedCursor) loadedThreadSortRevision = -1
      hasMoreThreadHistory.value = threadListNextCursor !== null
      isThreadListFullyLoaded.value = page.nextCursor === null
      const groups = withoutRemovedThreads(page.groups, removedIds)
      loadedThreadListGroups = mergeThreadGroupPages(loadedThreadListGroups, groups)
      const incoming = flattenThreads(groups)
      receipts.adopt(incoming, receiptSnapshot)
      adoptThreadListState(incoming, progressRevisions, pendingTitles)
      applyThreadGroups(loadedThreadListGroups)
    } catch {
      return
    } finally {
      pendingThreadReads.delete(removedIds)
      isLoadingMoreThreadHistory.value = false
    }
  }

  async function setThreadSortMode(mode: ThreadSortMode): Promise<void> {
    if (mode === threadSortMode.value) return
    threadSortMode.value = mode
    const revision = ++threadSortRevision
    if (typeof window !== 'undefined') window.localStorage.setItem(THREAD_SORT_MODE_STORAGE_KEY, mode)
    // Cursor positions belong to one server sort key. Reuse the rendered
    // rows until page one of the new order arrives, but never reuse its cursor.
    threadListNextCursor = null
    hasMoreThreadHistory.value = false
    isThreadListFullyLoaded.value = false
    sourceGroups.value = sourceGroups.value.map((group) => ({ ...group, threads: sortThreads([...group.threads], mode) }))
    publishThreadGroups()
    if (loadThreadsPromise) await loadThreadsPromise.catch(() => {})
    if (revision === threadSortRevision) await loadThreads().catch(() => {})
  }

  async function loadThreads() {
    if (loadThreadsPromise) {
      await loadThreadsPromise
      return
    }

    const requestEpoch = runtimeStateEpoch
    const sortRevision = threadSortRevision
    const progressRevisions = new Map(threadProgressRevisionById)
    const receiptSnapshot = receipts.snapshot()
    const pendingTitles = titlesToReconcile
    const loadPromise = (async () => {
    const removedIds = trackThreadRemovals()
    if (!hasLoadedThreads.value) {
      isLoadingThreads.value = true
    }

    try {
      const [page, rootsState] = await Promise.all([
        getThreadGroupsPage(null, undefined, threadSortMode.value),
        loadWorkspaceRootsStateForThreadList(),
        loadThreadTitleCacheIfNeeded(),
      ])
      if (requestEpoch !== runtimeStateEpoch || sortRevision !== threadSortRevision) return
      loadedThreadListRootsState = rootsState ?? loadedThreadListRootsState
      const groups = withoutRemovedThreads(page.groups, removedIds)
      loadedThreadListGroups = mergeThreadGroupPages(loadedThreadListGroups, groups)
      if (loadedThreadSortRevision !== sortRevision || page.nextCursor === null) {
        loadedThreadSortRevision = sortRevision
        loadedThreadListCursors.clear()
        threadListNextCursor = page.nextCursor
      }
      hasMoreThreadHistory.value = threadListNextCursor !== null
      isThreadListFullyLoaded.value = threadListNextCursor === null
      hydrateWorkspaceRootsStateIfNeeded(loadedThreadListRootsState)

      const incoming = flattenThreads(groups)
      receipts.adopt(incoming, receiptSnapshot)
      adoptThreadListState(incoming, progressRevisions, pendingTitles)
      applyThreadGroups(loadedThreadListGroups)
      const flatThreads = flattenThreads(projectGroups.value)
      pruneThreadScopedState(flatThreads)

      if (!hasLoadedThreads.value && !selectedThreadId.value) {
        setSelectedThreadId(flatThreads[0]?.id ?? '')
      }
      hasLoadedThreads.value = true
    } finally {
      pendingThreadReads.delete(removedIds)
      if (requestEpoch === runtimeStateEpoch) isLoadingThreads.value = false
    }
    })().finally(() => {
      if (loadThreadsPromise === loadPromise) loadThreadsPromise = null
    })

    loadThreadsPromise = loadPromise
    await loadPromise
  }

  function mergeRetainedRetryAttempts(
    snapshot: UiMessage[],
    previous: UiMessage[],
    freshTurnIndices: Record<string, number>,
  ): UiMessage[] {
    const attempts = previous
      .filter(message => isRetryAttemptMessage(message) && !!message.turnId && freshTurnIndices[message.turnId] !== undefined)
      .map(message => ({ ...message, turnIndex: freshTurnIndices[message.turnId!] }))
      .sort((first, second) => (first.turnIndex ?? 0) - (second.turnIndex ?? 0)
        || (first.sentAtIso ?? '').localeCompare(second.sentAtIso ?? '') || first.id.localeCompare(second.id))
    if (!attempts.length) return snapshot

    // Server history omits retry events and often lacks item timestamps.
    // Keep a retry before the next shared row, especially a later steer.
    const originalIndex = new Map(previous.map((row, index) => [transcriptItemKey(row), index]))
    let next = snapshot
    for (const attempt of attempts) {
      if (next.some(message => sameTranscriptItem(message, attempt))) continue
      const sameTurnIndices = next.flatMap((message, index) => message.turnId === attempt.turnId ? [index] : [])
      const position = originalIndex.get(transcriptItemKey(attempt))!
      const anchor = sameTurnIndices.find(index => (originalIndex.get(transcriptItemKey(next[index])) ?? -1) > position)
      const laterTimedRow = sameTurnIndices.find(index => {
        const timestamp = next[index]?.sentAtIso
        return !!attempt.sentAtIso && !!timestamp && timestamp > attempt.sentAtIso
      })
      const terminalIndex = sameTurnIndices.find(index => next[index]?.messageType === WORKED_MESSAGE_TYPE || next[index]?.phase === 'final_answer'
        || next[index]?.turnError?.willRetry === false)
      const afterTurn = sameTurnIndices.length ? sameTurnIndices.at(-1)! + 1 : next.findIndex(message =>
        typeof message.turnIndex === 'number' && message.turnIndex > (attempt.turnIndex ?? -1))
      const insertAt = anchor ?? laterTimedRow ?? terminalIndex ?? (afterTurn >= 0 ? afterTurn : next.length)
      next = [...next.slice(0, insertAt), attempt, ...next.slice(insertAt)]
    }
    return next
  }

  function activePageHasRetryProgress(threadId: string, turnId: string, pageMessages: readonly UiMessage[]): boolean {
    const currentMessages = [...(persistedMessagesByThreadId[threadId] ?? []), ...liveMessagesForThread(threadId)]
      .filter(row => row.turnId === turnId)
    const known = messageKeys(currentMessages)
    for (const message of pageMessages) {
      if (message.turnId !== turnId || message.delivery === 'async') continue
      // SSE may have missed a complete tool call. A new item counts even
      // without prose, but a late result for known work does not. Grouped
      // agent actions can arrive under an existing disclosure's ID.
      if (!message.isUnhandled && isRetryProgressItem(message.messageType, message.commandExecution?.source)) {
        if (message.id?.trim() && !known.has(transcriptItemKey(message))) return true
        if (message.toolCall?.collabEvents?.some(event => !event.hidden && event.id?.trim()
          && !known.has(transcriptItemKey({ id: event.id, turnId })))) return true
        continue
      }
      if (!message.text.trim()
        || (message.messageType !== 'agentMessage' && message.messageType !== 'agentMessage.live' && message.messageType !== 'plan')) continue
      // A live plan uses a turn-scoped ID, while history uses its native ID.
      if (message.messageType === 'plan' && currentMessages.some(row => row.id === turnId + ':plan'
        && row.text.startsWith(message.text))) continue
      // A page may contain a new item, or extend both the previous snapshot
      // and live text. Catching up to either one isn't new visible output.
      if (currentMessages.every(row => !sameTranscriptItem(row, message)
        || (message.text.length > row.text.length && message.text.startsWith(row.text)))) return true
    }
    return false
  }

  // A reconnect can miss both item/completed and turn/completed. Resolve
  // only observed starts from their own turn, including items omitted from
  // a partial page. Do this before history's default "completed" can win.
  function settlePageWebActions(rows: UiMessage[], page: ThreadTurnPage, activeId?: string): UiMessage[] {
    if (!page.turnTimingById) return rows
    let next = rows
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index]
      if (row.toolCall?.kind !== 'webSearch' || row.toolCall.status !== 'inProgress'
        || !row.turnId || row.turnId === activeId) continue
      const outcome = page.turnTimingById[row.turnId]?.status
      if (outcome !== 'completed' && outcome !== 'failed' && outcome !== 'interrupted' && outcome !== 'aborted') continue
      if (next === rows) next = rows.slice()
      next[index] = outcome === 'completed'
        ? { ...row, toolCall: { ...row.toolCall, status: 'completed' } }
        : interruptPendingWorkMessage(row)
    }
    return next
  }

  function applyLatestThreadPage(
    threadId: string,
    page: ThreadTurnPage,
    replace = false,
    keepActive = false,
    allowActiveRetryRecovery = false,
  ): void {
    // Install trusted display associations before making the page's errors
    // visible, including first load in a browser without tab-local metadata.
    goalRetryHistory.merge(threadId, page.goalRetryLinks)
    // A page may be the first evidence of completion after a missed turn/completed.
    // Flush a pending retry's diagnostic before matching it to the terminal row.
    const retry = turnErrorByThreadId.value[threadId]
    if (!keepActive && retry?.willRetry && retry.turnId) {
      const timing = page.turnTimingById?.[retry.turnId]
      const settled = timing?.status === 'completed' || timing?.status === 'failed'
        || (timing?.status === 'interrupted' && timing.completedAt != null)
      const activeProgress = allowActiveRetryRecovery && page.inProgress
        && page.activeTurnId === retry.turnId
        && activePageHasRetryProgress(threadId, retry.turnId, page.messages)
      if (retry.turnId !== page.activeTurnId && settled || activeProgress
        || page.messages.some(message => message.turnId === retry.turnId && message.turnError?.willRetry === false)) {
        clearTransientTurnErrorForThread(threadId, true)
      }
    }
    const persisted = persistedMessagesByThreadId[threadId] ?? []
    const previousIndices = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    const start = page.startTurnIndex ?? page.messages[0]?.turnIndex ?? 0
    const nextIndices = { ...page.turnIndexByTurnId }
    const boundaryMatches = !replace && start > 0 && Object.entries(nextIndices)
      .some(([turnId, index]) => index === start && previousIndices[turnId] === start)
    const activeId = keepActive ? activeTurnIdByThreadId.value[threadId] : page.activeTurnId
    // Idle or interrupted SSE can refresh the history before the stop RPC
    // returns. Keep the local turn while that request is pending too: a stale
    // page may omit both the confirmed prompt and the unfinished response.
    const interruptedTurnId = manualInterruptByThreadId.value[threadId]?.turnId
    if (!replace && interruptedTurnId && previousIndices[interruptedTurnId] !== undefined
      && nextIndices[interruptedTurnId] === undefined) {
      nextIndices[interruptedTurnId] = previousIndices[interruptedTurnId]
    }
    if (!replace && activeId && nextIndices[activeId] === undefined) {
      nextIndices[activeId] = Math.max(previousIndices[activeId] ?? 0, start + Object.keys(nextIndices).length)
    }
    if (boundaryMatches) {
      for (const [turnId, index] of Object.entries(previousIndices)) {
        if (index < start && nextIndices[turnId] === undefined) nextIndices[turnId] = index
      }
    }
    const previous = settlePageWebActions(reconcileTurnIndices(persisted, nextIndices, previousIndices), page, activeId)
    hasMoreOlderMessagesByThreadId.value[threadId] = page.hasMoreOlder === true && !Object.values(nextIndices).includes(0)
    replaceTurnIndexLookupForThread(threadId, nextIndices)
    const timings = turnTimingByTurnIdByThreadId.value[threadId]
    if (page.turnTimingById || timings) {
      turnTimingByTurnIdByThreadId.value = {
        ...turnTimingByTurnIdByThreadId.value,
        [threadId]: {
          ...(replace ? {} : Object.fromEntries(Object.entries(timings ?? {}).filter(([turnId]) => nextIndices[turnId] !== undefined))),
          ...page.turnTimingById,
        },
      }
    }
    rebindLiveTurnIndices(threadId, previousIndices)
    if (replace) {
      clearCompletedItems(threadId)
      clearLiveAgentMessagesForThread(threadId)
      clearLiveFileChangesForThread(threadId)
      if (liveCommandsByThreadId[threadId]) delete liveCommandsByThreadId[threadId]
    } else if (liveAgentMessagesByThreadId[threadId]) {
      setLiveAgentMessagesForThread(threadId, settlePageWebActions(liveAgentMessagesByThreadId[threadId], page, activeId))
    }
    const request = loadMessagePromiseByThreadId.get(threadId)
    const pending = request && !replace ? pendingStreamDeltas.get(request) : undefined
    const liveTools = new Map(liveMessagesForThread(threadId)
      .filter((message) => message.toolCall || message.commandExecution || message.fileChangeStatus)
      .map((message) => [transcriptItemKey(message), message]))
    const projectedIncoming = !replace && (keepActive || liveTools.size || pending?.size || earlyCommands.size) ? expandCollabEvents(page.messages).map((message) => {
      if (keepActive && message.interruptedByTurn && message.turnId === activeId) {
        message = resumeUnconfirmedWorkMessage(message)
      }
      const key = transcriptItemKey(message)
      const early = earlyCommands.get(threadId + '\u0000' + key)
      const live = liveTools.get(key)
      if (message.commandExecution?.status === 'inProgress' && (early || pending?.has(key))) {
        const incomingOutput = message.commandExecution.aggregatedOutput
        const liveOutput = live?.commandExecution?.aggregatedOutput ?? early?.output ?? ''
        const output = joinStreamSuffix(incomingOutput, liveOutput)
        const outputPreviewOrigin = joinedCommandOutputOrigin(output, incomingOutput, message.outputPreviewOrigin,
          liveOutput, live?.outputPreviewOrigin ?? early?.origin)
        const aggregatedOutput = output.slice(-LIVE_COMMAND_OUTPUT_LIMIT)
        const outputDeferred = early?.outputDeferred || live?.outputDeferred || output.length > LIVE_COMMAND_OUTPUT_LIMIT
        message = {
          ...message,
          outputPreviewOrigin,
          commandExecution: { ...message.commandExecution, aggregatedOutput },
          ...(outputDeferred ? { outputDeferred: true } : {}),
        }
        if (live?.commandExecution?.status === 'inProgress') {
          upsertLiveCommand(threadId, {
            ...live,
            outputPreviewOrigin,
            commandExecution: { ...live.commandExecution, aggregatedOutput },
            ...(message.outputDeferred ? { outputDeferred: true } : {}),
          })
        }
      }
      const projected = preserveToolResult(live, message, 'history')
      // WebSearchItem has no status. An active snapshot can fill in its
      // target but only an actual completion or a settled turn ends it.
      if (activeId && message.turnId === activeId && live?.toolCall?.status === 'inProgress'
        && projected.toolCall?.kind === 'webSearch' && projected.toolCall.status === 'completed') {
        return { ...projected, toolCall: { ...projected.toolCall, status: 'inProgress' as const } }
      }
      return projected
    }) : page.messages
    // A settled page may know about retries missed by this SSE connection.
    // Its promoted final attempt must not take the ID of an earlier local one.
    const pageAttempts = new Set(projectedIncoming.filter(isRetryAttemptMessage).map(row => row.turnId))
    const incoming: UiMessage[] = []
    const pageTerminals = new Map<string, string>()
    for (const message of projectedIncoming) {
      if (message.turnError?.willRetry !== false || !message.turnId) {
        incoming.push(message)
        continue
      }
      const hasAttempts = pageAttempts.has(message.turnId)
      let terminal = reconcileTerminalError(previous, message, hasAttempts)
      // Only the live terminal may contain the details that prove a match.
      const retry = incoming.at(-1)
      if (!isRetryAttemptMessage(terminal) && retry?.turnError?.willRetry && sameTurnErrorDiagnostic(retry, terminal)) {
        incoming.pop()
        terminal = { ...terminal, id: retry.id, sentAtIso: retry.sentAtIso }
      }
      if (hasAttempts) pageTerminals.set(message.turnId, terminal.id)
      incoming.push(terminal)
    }
    const retained = pageTerminals.size ? previous.filter(row => row.turnError?.willRetry !== false || !row.turnId
      || !pageTerminals.has(row.turnId) || pageTerminals.get(row.turnId) === row.id) : previous
    // Consecutive partial pages may alternately omit a steer, its commentary
    // and its commands. Reinsert missing live rows together by first event.
    // For work preceding a history-only prompt, preserve its original anchor:
    // that prompt has no event sequence to place the missing rows against.
    const missingLive: UiMessage[] = []
    const order = liveMessageOrderByThreadId[threadId]
    let history = retained
    if (!replace && order) {
      const incomingIds = messageKeys(incoming)
      const staticPrompts = new Set<string>()
      history = []
      for (let index = retained.length - 1; index >= 0; index--) {
        const message = retained[index]
        const key = messageOrderKey(message)
        if (order[key] === undefined && message.role === 'user' && message.turnId) staticPrompts.add(message.turnId)
        if (order[key] !== undefined && !incomingIds.has(key) && !(message.turnId && staticPrompts.has(message.turnId))) {
          missingLive.push(message)
        } else {
          history.push(message)
        }
      }
      history.reverse()
    }
    const snapshot = mergeMessages(history, incoming, { preserveMissing: !replace })
    const withRetainedAttempts = replace ? mergeRetainedRetryAttempts(snapshot, retained, nextIndices) : snapshot
    const merged = missingLive.length ? mergeLiveMessagesIntoTranscript(threadId, withRetainedAttempts, [], missingLive) : withRetainedAttempts
    // History normalization cannot see local retries. They may be the only
    // work before a reply when the completion event was missed.
    const recovered = new Map<string, TurnSummaryState>()
    if (previous.length && page.turnTimingById) {
      for (const { turnId, turnError } of merged) {
        if (!turnError?.willRetry || !turnId || turnId === activeId || turnId === page.activeTurnId || recovered.has(turnId)) continue
        const timing = page.turnTimingById[turnId]
        if (timing?.status !== 'completed') continue
        const { startedAt, completedAt } = timing
        const durationMs = startedAt != null && completedAt != null && completedAt > startedAt ? (completedAt - startedAt) * 1000 : null
        recovered.set(turnId, { turnId, durationMs })
      }
    }
    setPersistedMessagesForThread(threadId, recovered.size ? insertTurnSummaryMessages(merged, [...recovered.values()]) : merged)
    const replies = liveAgentMessagesByThreadId[threadId]
    if (replies?.length) {
      const byId = new Map(incoming.filter(message => message.messageType === 'agentMessage' || message.toolCall?.kind === 'webSearch')
        .map(message => [transcriptItemKey(message), message]))
      setLiveAgentMessagesForThread(threadId, replies.map((message) => {
        const key = transcriptItemKey(message)
        const reply = byId.get(key)
        if (reply?.toolCall?.kind === 'webSearch' && message.toolCall?.kind === 'webSearch') return reply
        if (!reply || message.messageType !== 'agentMessage.live') return message
        const completed = completedItemIdsByTurn.get(turnStateKey(threadId, message.turnId ?? ''))?.has(message.id)
        if (completed && !message.text.startsWith(reply.text)) return { ...reply, messageType: 'agentMessage.live' }
        if (completed || !pending?.has(key)) return message
        return { ...message, phase: message.phase ?? reply.phase, text: joinStreamSuffix(reply.text, message.text) }
      }))
    }
    removeLiveCommandsPersistedIn(threadId, incoming.filter(message => message.commandExecution && message.commandExecution.status !== 'inProgress'))
    if (!page.inProgress || !page.activeTurnId) return
    const live = liveCommandsByThreadId[threadId] ?? []
    const restored = merged.filter((message) => message.turnId === page.activeTurnId
      && message.commandExecution?.status === 'inProgress' && !live.some((command) => sameTranscriptItem(command, message)))
    if (!restored.length) return
    for (const message of restored) rememberLiveMessageOrder(threadId, messageOrderKey(message))
    liveCommandsByThreadId[threadId] = [...live, ...restored]
  }

  async function loadMessages(threadId: string, options: { silent?: boolean; force?: boolean; replace?: boolean; inspectedAgent?: boolean } = {}) {
    if (!threadId) {
      return
    }

    const openingRevision = options.inspectedAgent ? undefined : openingReceipt(threadId)
    const existingLoad = loadMessagePromiseByThreadId.get(threadId)
    if (existingLoad) {
      await existingLoad
      if (openingRevision && loadedMessagesByThreadId.value[threadId]) markThreadAsRead(threadId, openingRevision)
      return
    }

    const alreadyLoaded = loadedMessagesByThreadId.value[threadId] === true
    const requestEpoch = runtimeStateEpoch
    const liveOrderAtRequest = nextLiveMessageOrder
    const progressRevision = threadProgressRevisionById.get(threadId)
    const retryActivityRevision = goalRetryActivity.revision(threadId)
    const runtimeAtRequest = threadRuntimeById.value[threadId]
    const activeTurnIdAtRequest = activeTurnIdByThreadId.value[threadId] ?? ''
    const idleTurnAtRequest = pendingIdleTurns.value.get(threadId)?.turnId
    const compactionAtRequest = compactions.value[threadId]
    const acknowledgedCompaction = compactionAtRequest?.acknowledged ? compactionAtRequest : undefined
    const shouldShowLoading = options.silent !== true && !alreadyLoaded
    if (shouldShowLoading) {
      isLoadingMessages.value = true
    }

    const loadPromise = (async () => {
      try {
      const version = currentThreadVersion(threadId)
      const loadedVersion = loadedVersionByThreadId.value[threadId] ?? ''
      const loadedRecently =
        Date.now() - (lastMessageLoadAtByThreadId.get(threadId) ?? 0) < RECENT_THREAD_MESSAGE_LOAD_REUSE_MS
      const canReuseLoadedMessages =
        options.force !== true &&
        options.replace !== true &&
        !pendingThreadReplacementRefresh.has(threadId) &&
        alreadyLoaded &&
        hasOpeningTurn(threadId, openingRevision) &&
        (
          loadedRecently ||
          (
            (version.length === 0 || loadedVersion === version) &&
            !isThreadRunning(threadRuntimeById.value[threadId])
          )
        )

      if (canReuseLoadedMessages) {
        markThreadAsRead(threadId, openingRevision)
        return
      }

      // Item completions do not change the turn's lifecycle revision. Keep
      // their immutable references for this read so a delayed page cannot
      // overwrite an explicit web correction received while it was pending.
      const webItemsAtRequest = new Map<string, UiMessage>()
      for (const message of liveAgentMessagesByThreadId[threadId] ?? []) {
        if (message.toolCall?.kind === 'webSearch') webItemsAtRequest.set(transcriptItemKey(message), message)
      }
      let detail: Awaited<ReturnType<typeof getThreadDetail>>
      try {
        detail = await getThreadDetail(threadId)
      } catch (loadError) {
        // The side inspector is read-only. A writer conflict there means its
        // transcript is unavailable, not that the parent composer lost ownership.
        // Let refreshAgentTranscript surface the local retry notice instead.
        if (requestEpoch === runtimeStateEpoch && !options.inspectedAgent
          && lockThreadForActiveWriter(threadId, loadError, !alreadyLoaded)) return
        throw loadError
      }
      if (requestEpoch !== runtimeStateEpoch) return
      realtimeBatch.flush()
      const newerWebItems = new Map<string, UiMessage>()
      for (const message of liveAgentMessagesByThreadId[threadId] ?? []) {
        if (message.toolCall?.kind !== 'webSearch') continue
        const key = transcriptItemKey(message)
        if (webItemsAtRequest.get(key) !== message) newerWebItems.set(key, message)
      }
      if (newerWebItems.size) {
        detail = {
          ...detail,
          messages: detail.messages.map(message => {
            const newer = message.toolCall?.kind === 'webSearch' && newerWebItems.get(transcriptItemKey(message))
            // Keep page ownership, order and turn indices. Only the changed
            // web item is newer; the rest of this history page still applies.
            return newer ? { ...newer, turnIndex: message.turnIndex ?? newer.turnIndex } : message
          }),
        }
      }
      // The store can still show the turn that just went idle as running.
      // Never let that snapshot restart it; a different active id is new work.
      if (idleTurnAtRequest && (idleTurnAtRequest !== pendingIdleTurns.value.get(threadId)?.turnId
        || (detail.inProgress && detail.activeTurnId === idleTurnAtRequest))) return
      const liveTurnId = activeTurnIdByThreadId.value[threadId] ?? ''
      const current = threadRuntimeById.value[threadId]
      const wasRunning = isThreadRunning(current)
      const turnChanged = liveTurnId !== activeTurnIdAtRequest
      const newerStatus = turnChanged || progressRevision !== threadProgressRevisionById.get(threadId)
      if (detail.inProgress && isSettledTurn(threadId, detail.activeTurnId, true)) {
        if (newerStatus || liveTurnId || isThreadRunning(runtimeAtRequest)) return
        threadProgressRevisionById.set(threadId, ++nextThreadProgressRevision)
        detail = { ...detail, inProgress: false, activeTurnId: '', runtimeStatus: runtimeAtRequest ?? 'ready' }
      }
      const { messages: nextMessages, activeTurnId, turnIndexByTurnId } = detail
      const interrupted = detail.interruptedTurnCursor
      const external = externalTurns.get(threadId)
      const externalInterrupted = external?.active && wasRunning && liveTurnId === external.turnId
        && interrupted?.turnId === liveTurnId
      if (turnChanged && (!liveTurnId || liveTurnId !== activeTurnId)) {
        const request = loadMessagePromiseByThreadId.get(threadId)
        if (!liveTurnId || alreadyLoaded || options.replace || detail.inProgress || activeTurnId
          || (!externalInterrupted && liveTurnId in turnIndexByTurnId) || !request || externalTurnDuringRead.get(request) !== liveTurnId) return
      }
      if (newerStatus && (!wasRunning || writerLocks.value[threadId] || pendingThreadReplacementRefresh.has(threadId)
        || (liveTurnId && activeTurnId && activeTurnId !== liveTurnId))) return
      const superseded = detail.lastInterruptedTurnId && detail.lastInterruptedTurnId === supersededRestartByThreadId[threadId]
      if (superseded && activeTurnIdAtRequest) return
      if (detail.lastInterruptedTurnId && detail.interruptedByRestartTurnId === detail.lastInterruptedTurnId) {
        if (!superseded && interruptedByRestartByThreadId.value[threadId] !== detail.lastInterruptedTurnId) {
          markThreadNeedsResume(threadId)
          interruptedByRestartByThreadId.value[threadId] = detail.interruptedByRestartTurnId
        }
      } else if (interruptedByRestartByThreadId.value[threadId]) {
        matchesInterruptedTurn(threadId, detail)
      }
      if (detail.context) threadContextById.value[threadId] = detail.context
      if (detail.speedMode) observeThreadSpeed(threadId, detail.speedMode)
      if (typeof detail.context?.model === 'string' && detail.context.model.trim()) {
        recordKnownThreadRunSettings(threadId, {
          modelId: detail.context.model,
          reasoningEffort: normalizeReasoningEffort(detail.context.effort),
          ...(detail.speedMode ? { serviceTier: detail.speedMode === 'fast' ? 'fast' : null } : {}),
        })
        if (detail.activeTurnId && detail.inProgress) {
          recordKnownTurnRunSettings(threadId, detail.activeTurnId, {
            modelId: detail.context.model,
            reasoningEffort: detail.activeTurnReasoningEffort || normalizeReasoningEffort(detail.context.effort),
            ...(detail.speedMode ? { serviceTier: detail.speedMode === 'fast' ? 'fast' : null } : {}),
            collaborationMode: readSelectedCollaborationMode(selectedCollaborationModeByContext.value, threadId),
          })
        }
      }
      // A first page can refresh a previous browser session's cache, but the
      // rollout may still lag behind a live usage event in this session.
      if (detail.tokenUsage !== undefined && !liveTokenUsageThreadIds.has(threadId)) {
        const usage = normalizeThreadTokenUsage(detail.tokenUsage)
        if (usage || detail.tokenUsage === null) setThreadTokenUsage(threadId, usage)
      }
      const replace = options.replace === true || pendingThreadReplacementRefresh.has(threadId)
      const latestPageTurnId = latestTurnId(turnIndexByTurnId)
      const latestPageTiming = detail.turnTimingById?.[latestPageTurnId]
      // An external writer can be listed as active while the latest page returns
      // an unloaded shell. Leave all live data (including its summary) intact.
      const unloaded = detail.unloaded === true || detail.runtimeStatus === 'notLoaded'
      if (unloaded && wasRunning && !latestPageTurnId && !nextMessages.length) return
      // An unloaded snapshot may contain only earlier, completed turns. Show
      // that history on entry, but keep the external turn and its live text.
      const pending = Boolean(writerLocks.value[threadId] || pendingTurnRequestByThreadId.value[threadId]
        || pendingServerRequestsByThreadId.value[threadId]?.length || manualInterruptByThreadId.value[threadId]
        || current === 'awaiting-approval' || current === 'awaiting-response')
      const completedPage = detail.runtimeStatus === 'notLoaded' && !detail.inProgress && !activeTurnId
        && latestPageTiming?.status === 'completed' && nextMessages.some(message => message.turnId === latestPageTurnId)
      // On reconnect the previous failed turn can still be the history tail,
      // even after its retry finished. A new failure ID must still win.
      const failedPage = !replace && !detail.inProgress && latestPageTiming?.status === 'failed'
      const timings = turnTimingByTurnIdByThreadId.value[threadId]
      const listedFailure = listedFailures.get(threadId)
      const previousFailure = failedPage && (timings?.[latestPageTurnId]?.status === 'failed'
        || !timings && listedFailure?.kind === 'superseded' && latestPageTiming.completedAt !== null
          && latestPageTiming.completedAt * 1000 <= Date.parse(listedFailure.updatedAtIso))
      const settledId = lastSettledTurnByThreadId.get(threadId)
      if (previousFailure && current === 'ready'
        && (listedFailure?.kind === 'superseded' || (settledId && !(settledId in turnIndexByTurnId)))) return
      const staleFailure = wasRunning && failedPage && (liveTurnId ? !(liveTurnId in turnIndexByTurnId) : previousFailure)
      const keepActive = newerStatus || externalInterrupted || staleFailure || unloaded && wasRunning && !detail.inProgress && (
        pending || !activeTurnIdAtRequest || !(activeTurnIdAtRequest in turnIndexByTurnId)
        || (detail.runtimeStatus === 'notLoaded' && !completedPage))
      const inProgress = detail.inProgress || keepActive
      // notLoaded describes writer ownership. Only a completed last turn on
      // this page can supply the missing sidebar outcome on a cold read.
      let completedUnloaded = completedPage && !keepActive && !pending
      // A disconnect can hide the entire retry. A later completed turn, not
      // just an idle thread or a preview, can retire the old list failure.
      const listedError = listedFailure && listedFailure.kind !== 'superseded' ? listedFailure : undefined
      const checkRetry = !replace && listedError && !pending && !inProgress && !activeTurnId
        && (completedUnloaded || detail.runtimeStatus === 'ready' && latestPageTiming?.status === 'completed')
      let recoveredFailure = false
      if (checkRetry || unloaded && !replace && (current === 'error' || current === 'interrupted')) {
        const previous = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
        const last = latestTurnId(previous)
        const lastStatus = timings?.[last]?.status
        // turn/completed may have already settled the retry without a start.
        const priorSettled = current === 'ready' && settledId === latestPageTurnId ? undefined : settledId
        const outcomeId = turnErrorByThreadId.value[threadId]?.turnId ?? priorSettled
          ?? (lastStatus === 'failed' || lastStatus === 'interrupted' || lastStatus === 'aborted' ? last : '')
        const outcomeIndex = outcomeId ? turnIndexByTurnId[outcomeId] ?? previous[outcomeId] : undefined
        // Reject a truncated read before replacing the index map: otherwise
        // it would also remove the newer error row from the transcript.
        if (outcomeId && previous[outcomeId] !== undefined && !(outcomeId in turnIndexByTurnId)
          && previous[outcomeId] >= (turnIndexByTurnId[latestPageTurnId] ?? -1)) return
        let laterTurn = outcomeIndex !== undefined && turnIndexByTurnId[latestPageTurnId] > outcomeIndex
        if (checkRetry) {
          const failedAt = Date.parse(listedError.updatedAtIso)
          // On a cold read there is no prior outcome in memory. The page can
          // still prove that an earlier failed turn preceded this retry.
          const startedAt = latestPageTiming?.startedAt != null ? latestPageTiming.startedAt * 1000 : null
          // Second-resolution ties need a failed turn in that second and
          // a distinct, later turn with a confirmed completion time.
          const tied = startedAt === failedAt && latestPageTiming?.completedAt != null
          if (!outcomeId && startedAt != null && (startedAt > failedAt || tied)) {
            laterTurn = Object.entries(detail.turnTimingById ?? {}).some(([id, timing]) =>
              timing.status === 'failed' && timing.completedAt != null
              && (tied ? timing.completedAt * 1000 === failedAt : timing.completedAt * 1000 <= failedAt)
              && turnIndexByTurnId[id] < turnIndexByTurnId[latestPageTurnId])
          }
          const completedAt = latestPageTiming?.completedAt ?? latestPageTiming?.startedAt
          recoveredFailure = laterTurn && completedAt != null && completedAt * 1000 >= failedAt
        }
        if (!laterTurn) completedUnloaded = false
      }
      // A reconnect may miss every compact event. Reconcile only the request
      // already acknowledged when this read began, never an in-flight resume.
      if (!inProgress && acknowledgedCompaction && compactions.value[threadId] === acknowledgedCompaction) {
        delete compactions.value[threadId]
      }
      if (!keepActive) setSnapshotReasoningSummary(threadId, activeTurnId, detail.activeTurnReasoningSummary)
      markThreadMessagesPersisted(threadId, nextMessages)
      const retry = turnErrorByThreadId.value[threadId]
      const allowActiveRetryRecovery = retry?.willRetry === true
        && retry.retryObservedOrder !== undefined && retry.retryObservedOrder < liveOrderAtRequest
      if (replace) invalidateGoalRetryActivity(threadId)
      goalRetryActivity.page(threadId, detail.goalRetryActivity, retryActivityRevision,
        keepActive ? liveTurnId : activeTurnId, threadGoalById.value[threadId])
      applyLatestThreadPage(threadId, detail, replace, keepActive, allowActiveRetryRecovery)
      pendingThreadReplacementRefresh.delete(threadId)

      const previousLiveAgent = liveAgentMessagesByThreadId[threadId] ?? []
      if (inProgress) {
        // Keep the live text accumulator across snapshots: the next delta is
        // relative to the previous delta, not necessarily to the latest read.
        const nextLiveAgent = removePersistedLiveMessages(previousLiveAgent, nextMessages.filter((message) => message.role !== 'assistant'))
        setLiveAgentMessagesForThread(threadId, nextLiveAgent)
      } else {
        if (!replace) retainVisibleLiveMessages(threadId)
        clearLiveAgentMessagesForThread(threadId)
      }
      if (!inProgress) removeLiveCommandsPersistedIn(threadId, nextMessages)
      removeLiveFileChangesPersistedIn(threadId, nextMessages)
      pruneLiveMessageOrder(threadId)

      loadedMessagesByThreadId.value = {
        ...loadedMessagesByThreadId.value,
        [threadId]: true,
      }
      lastMessageLoadAtByThreadId.set(threadId, Date.now())

      if (version) {
        loadedVersionByThreadId.value = {
          ...loadedVersionByThreadId.value,
          [threadId]: version,
        }
      }
      if (newerStatus && !liveTurnId && activeTurnId && detail.inProgress) {
        updateActiveTurnMetadata(threadId, activeTurnId, detail.activeTurnReasoningEffort, detail.activeTurnStartedAtMs)
      }
      if (!keepActive) {
        const runtimeStatus = detail.runtimeStatus ?? (inProgress ? 'working' : 'idle')
        if (!unloaded && (options.inspectedAgent || detail.context?.parentThreadId)) {
          const turnId = activeTurnId || latestPageTurnId
          const timing = detail.turnTimingById?.[turnId]
          const outcome = inProgress ? runtimeStatus : subagentTurnOutcome(timing?.status ?? '')
          const atMs = inProgress ? detail.activeTurnStartedAtMs ?? (timing?.startedAt ?? 0) * 1000 : (timing?.completedAt ?? 0) * 1000
          if (turnId && outcome && atMs) observeSubagentProgress(threadId, turnId, outcome, atMs)
        }
        if (!unloaded || (activeTurnIdAtRequest && activeTurnIdAtRequest in turnIndexByTurnId)) {
          observeWriterProgress(threadId, inProgress)
        }
        const finished = completedUnloaded || wasRunning && runtimeStatus === 'idle'
        const keepOutcome = idleTurnAtRequest && runtimeStatus === 'idle' && (current === 'ready' || current === 'error')
          || checkRetry && !recoveredFailure
        if (recoveredFailure) {
          supersedeListedFailure(threadId)
          lastSettledTurnByThreadId.set(threadId, latestPageTurnId)
          if (current === 'ready') refreshThreadFlags(threadId)
        }
        if (recoveredFailure || !keepOutcome && completedUnloaded && current === 'error') setTurnErrorForThread(threadId, null)
        // An already-ready list row acquires a confirmed outcome even when
        // the status setter would otherwise see no change.
        if (completedUnloaded && current === 'ready' && !threadProgressRevisionById.has(threadId)) {
          threadProgressRevisionById.set(threadId, ++nextThreadProgressRevision)
        }
        if (!keepOutcome && (runtimeStatus !== 'notLoaded' || finished || !current)) {
          setThreadRuntimeStatus(threadId, finished ? 'ready' : runtimeStatus)
        }
        updateActiveTurnMetadata(threadId, activeTurnId, detail.activeTurnReasoningEffort, detail.activeTurnStartedAtMs)
        if (inProgress && activeTurnId && detail.activeTurnCompactionId
          && !completedItemIdsByTurn.get(turnStateKey(threadId, activeTurnId))?.has(detail.activeTurnCompactionId)) {
          const existing = compactions.value[threadId]
          compactions.value[threadId] = {
            turnId: activeTurnId, itemId: detail.activeTurnCompactionId,
            manual: existing?.manual ?? !nextMessages.some((message) => message.turnId === activeTurnId),
            startedAtMs: existing?.startedAtMs ?? detail.activeTurnStartedAtMs ?? Date.now(),
          }
        }
      }
      if (!inProgress) {
        clearCompletedTurnLiveState(threadId)
        reconcileManualStop(threadId, detail, latestPageTurnId)
        externalTurns.delete(threadId)
      }
      markThreadAsRead(threadId, openingRevision)
      } finally {
      if (shouldShowLoading && requestEpoch === runtimeStateEpoch) {
        isLoadingMessages.value = false
      }
      }
    })().finally(() => {
      if (loadMessagePromiseByThreadId.get(threadId) !== loadPromise) return
      loadMessagePromiseByThreadId.delete(threadId)
    })

    loadMessagePromiseByThreadId.set(threadId, loadPromise)
    await loadPromise
  }

  async function loadOlderMessages(threadId: string = selectedThreadId.value): Promise<void> {
    if (!threadId) return
    if (loadingOlderMessagesByThreadId.value[threadId] === true) return
    if (hasMoreOlderMessagesByThreadId.value[threadId] !== true) return

    const requestEpoch = runtimeStateEpoch
    const beforeTurnId = getFirstPersistedTurnId(threadId)
    if (!beforeTurnId) {
      hasMoreOlderMessagesByThreadId.value = {
        ...hasMoreOlderMessagesByThreadId.value,
        [threadId]: false,
      }
      return
    }

    loadingOlderMessagesByThreadId.value = {
      ...loadingOlderMessagesByThreadId.value,
      [threadId]: true,
    }

    try {
      const page = await getOlderThreadMessages(threadId, beforeTurnId)
      if (requestEpoch !== runtimeStateEpoch || pendingThreadReplacementRefresh.has(threadId)
        || beforeTurnId !== getFirstPersistedTurnId(threadId)) return
      const previousPersisted = persistedMessagesByThreadId[threadId] ?? []
      const currentIndices = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
      const boundary = currentIndices[beforeTurnId] ?? previousPersisted.find((message) => message.turnId === beforeTurnId)?.turnIndex
      if (boundary === undefined) return
      const olderIndices = Object.fromEntries(Object.entries(page.turnIndexByTurnId)
        .filter(([turnId, index]) => index < boundary && currentIndices[turnId] === undefined))
      const older = page.messages.filter((message) => message.turnId && olderIndices[message.turnId] !== undefined)
      const mergedMessages = mergeMessages(older, previousPersisted, { preserveMissing: true })
      goalRetryHistory.merge(threadId, page.goalRetryLinks)
      setPersistedMessagesForThread(threadId, mergedMessages)
      replaceTurnIndexLookupForThread(threadId, { ...olderIndices, ...currentIndices })
      if (page.turnTimingById) {
        const olderTimings = Object.fromEntries(Object.entries(page.turnTimingById).filter(([turnId]) => olderIndices[turnId] !== undefined))
        turnTimingByTurnIdByThreadId.value = {
          ...turnTimingByTurnIdByThreadId.value,
          [threadId]: { ...olderTimings, ...turnTimingByTurnIdByThreadId.value[threadId] },
        }
      }
      rebindLiveTurnIndices(threadId)
      hasMoreOlderMessagesByThreadId.value = {
        ...hasMoreOlderMessagesByThreadId.value,
        [threadId]: page.hasMoreOlder && getFirstPersistedTurnId(threadId) !== beforeTurnId,
      }
    } catch (loadError) {
      if (requestEpoch !== runtimeStateEpoch) return
      if (lockThreadForActiveWriter(threadId, loadError)) return
      error.value = loadError instanceof Error ? loadError.message : 'Failed to load earlier messages'
      throw loadError
    } finally {
      if (requestEpoch === runtimeStateEpoch) loadingOlderMessagesByThreadId.value[threadId] = false
    }
  }

  async function ensureThreadMessagesLoaded(threadId: string, options: { silent?: boolean } = {}): Promise<void> {
    if (!threadId) return
    const revision = openingReceipt(threadId)
    if (loadedMessagesByThreadId.value[threadId] === true && hasOpeningTurn(threadId, revision)) {
      if (revision) markThreadAsRead(threadId, revision)
      return
    }
    await loadMessages(threadId, options)
  }

  function parentOfThread(threadId: string): string {
    return threadContextById.value[threadId]?.parentThreadId
      || getListedThread(threadId)?.parentThreadId || ''
  }

  async function refreshAgentTranscript(): Promise<void> {
    const id = agentThreadId.value
    if (!id) return
    try {
      await loadMessages(id, { silent: true, force: true, inspectedAgent: true })
      if (agentThreadId.value === id) agentReadFailed.value = false
    } catch {
      // A missing or archived child must not replace the parent's content
      // with a new chat or a global error. Keep any prior transcript visible.
      if (agentThreadId.value === id) agentReadFailed.value = true
    }
  }

  function inspectAgent(threadId: string): Promise<void> {
    realtimeBatch.flush()
    agentThreadId.value = threadId !== selectedThreadId.value ? threadId : ''
    agentReadFailed.value = false
    return refreshAgentTranscript()
  }

  /** Hydrate a directly linked thread that is missing from the current list. */
  async function ensureThreadSummaryLoaded(threadId: string): Promise<boolean> {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return false
    if (threadPositions.has(normalizedThreadId)) return true
    const existing = threadSummaryLoadById.get(normalizedThreadId)
    if (existing) return existing
    const removedIds = trackThreadRemovals()
    const receiptSnapshot = receipts.snapshot()
    const epoch = runtimeStateEpoch
    const request = getThreadSummary(normalizedThreadId).then((summary) => {
      if (epoch !== runtimeStateEpoch || removedIds.has(normalizedThreadId)) return false
      insertThreadSummaries([summary], receiptSnapshot)
      return threadPositions.has(normalizedThreadId)
    }).catch((loadError) => {
      if (!removedIds.has(normalizedThreadId)) lockThreadForActiveWriter(normalizedThreadId, loadError)
      return false
    })
    threadSummaryLoadById.set(normalizedThreadId, request)
    try {
      return await request
    } finally {
      pendingThreadReads.delete(removedIds)
      if (threadSummaryLoadById.get(normalizedThreadId) === request) threadSummaryLoadById.delete(normalizedThreadId)
    }
  }

  async function reloadThreadMessages(threadId: string): Promise<void> {
    await loadMessages(threadId, { force: true })
  }

  async function compactSelectedThread(): Promise<void> {
    const threadId = selectedThreadId.value.trim()
    if (!threadId || writerLocks.value[threadId] || selectedThreadInProgress.value || continuingThreads.value.has(threadId)) return
    const epoch = runtimeStateEpoch
    const runConfig = resolveTurnRunConfig(threadId)
    compactions.value[threadId] = { manual: true, turnId: '', itemId: '', startedAtMs: Date.now() }
    const request = compactions.value[threadId]
    error.value = ''
    setTurnErrorForThread(threadId, null)
    try {
      // Opening a saved transcript does not load its writer in app-server.
      // Resume without turns, then recheck ownership before starting work.
      if (!resumedThreadById.value[threadId]) {
        const resumed = await resumeThread(threadId)
        if (epoch !== runtimeStateEpoch || selectedThreadId.value !== threadId || compactions.value[threadId] !== request) {
          if (compactions.value[threadId] === request) delete compactions.value[threadId]
          return
        }
        resumedThreadById.value[threadId] = true
        if (typeof resumed.model === 'string' && resumed.model.trim()) {
          recordKnownThreadRunSettings(threadId, {
            modelId: resumed.model,
            reasoningEffort: resumed.reasoningEffort,
            ...(resumed.speedMode ? { serviceTier: resumed.speedMode === 'fast' ? 'fast' : null } : {}),
          })
        }
        if (resumed.inProgress || isThreadRunning(threadRuntimeById.value[threadId])) {
          delete compactions.value[threadId]
          if (resumed.inProgress && !isThreadRunning(threadRuntimeById.value[threadId])) {
            setThreadInProgress(threadId, true)
            updateActiveTurnMetadata(threadId, resumed.activeTurnId, resumed.activeTurnReasoningEffort, resumed.activeTurnStartedAtMs)
          }
          return
        }
      }
      assertThreadWritable(threadId)
      if (epoch !== runtimeStateEpoch || selectedThreadId.value !== threadId || compactions.value[threadId] !== request) {
        if (compactions.value[threadId] === request) delete compactions.value[threadId]
        return
      }
      const compactSettingsRequest = ensureThreadRunSettings(threadId, runConfig, epoch)
      if (compactSettingsRequest) await compactSettingsRequest
      if (!sameTurnRunConfig(runConfig, resolveTurnRunConfig(threadId))) {
        if (compactions.value[threadId] === request) delete compactions.value[threadId]
        return
      }
      if (epoch !== runtimeStateEpoch || selectedThreadId.value !== threadId || compactions.value[threadId] !== request
        || writerLocks.value[threadId] || isThreadRunning(threadRuntimeById.value[threadId])) {
        if (compactions.value[threadId] === request) delete compactions.value[threadId]
        return
      }
      await compactThread(threadId)
      if (compactions.value[threadId] === request) request.acknowledged = true
    } catch (cause) {
      // A delayed transport error must not undo a turn that already started
      // over SSE, or change a newer request after a bridge restart.
      if (epoch !== runtimeStateEpoch || compactions.value[threadId] !== request || request.turnId) return
      delete compactions.value[threadId]
      if (selectedThreadId.value !== threadId) return
      if (!lockThreadForActiveWriter(threadId, cause)) {
        error.value = cause instanceof Error ? cause.message : t('Failed to compact thread')
        setTurnErrorForThread(threadId, error.value)
      }
    }
  }

  async function refreshSkills(): Promise<void> {
    if (refreshSkillsPromise) {
      await refreshSkillsPromise
      return
    }

    refreshSkillsPromise = (async () => {
      try {
        const selectedCwd = selectedThread.value?.cwd?.trim() ?? ''
        installedSkills.value = await getSkillsList(selectedCwd ? [selectedCwd] : undefined)
      } catch {
        // keep previous skills on failure
      } finally {
        refreshSkillsPromise = null
      }
    })()

    await refreshSkillsPromise
  }

  async function refreshAncillaryState(): Promise<void> {
    await Promise.allSettled([
      refreshModelPreferences(),
      refreshRateLimits(),
      refreshCollaborationModes(),
      refreshSkills(),
    ])
  }

  function scheduleAncillaryStateRefresh(): void {
    const run = () => {
      void refreshAncillaryState()
    }

    if (typeof window === 'undefined') {
      run()
      return
    }

    window.setTimeout(run, 0)
  }

  async function refreshAll(
    options: { includeSelectedThreadMessages?: boolean; awaitAncillaryRefreshes?: boolean } = {},
  ) {
    error.value = ''
    codexCliMissingError.value = ''
    const includeSelectedThreadMessages = options.includeSelectedThreadMessages !== false
    const awaitAncillaryRefreshes = options.awaitAncillaryRefreshes === true

    try {
      await loadPersistedQueueStateIfNeeded()
      await loadThreads()
      if (includeSelectedThreadMessages) {
        await loadMessages(selectedThreadId.value)
      }
      if (awaitAncillaryRefreshes) {
        await refreshAncillaryState()
      } else {
        scheduleAncillaryStateRefresh()
      }
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      if (isCodexCliMissingError(unknownError)) {
        codexCliMissingError.value = CODEX_CLI_MISSING_MESSAGE
      } else {
        codexCliMissingError.value = ''
      }
    }
  }

  async function selectThread(threadId: string) {
    setSelectedThreadId(threadId)

    try {
      await loadMessages(threadId)
      void refreshSkills()
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
    }
  }

  async function archiveThreadById(threadId: string): Promise<boolean> {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return false

    try {
      await archiveThread(normalizedThreadId)
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      return false
    }
    removeThreadIdsFromLoadedLists([normalizedThreadId], true)
    // The archive RPC has committed. A list refresh can fail independently;
    // let callers clean up pins and avoid retrying an already archived chat.
    await loadThreads().catch(() => {})
    return true
  }

  async function unarchiveThreadById(threadId: string): Promise<boolean> {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return false
    try {
      await unarchiveThread(normalizedThreadId)
      await loadThreads()
      return true
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      return false
    }
  }

  async function deleteThreadSessionById(threadId: string): Promise<boolean> {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return false

    let deletedThreadIds: string[]
    try {
      const result = await deleteThreadSession(normalizedThreadId)
      deletedThreadIds = result.deletedThreadIds.length > 0
        ? result.deletedThreadIds
        : [normalizedThreadId]
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      return false
    }
    removeThreadIdsFromLoadedLists(deletedThreadIds)
    pruneThreadScopedState(flattenThreads(projectGroups.value))
    await loadThreads().catch(() => {})
    return true
  }

  async function renameThreadById(threadId: string, threadName: string): Promise<boolean> {
    const normalizedName = threadName.trim()
    if (!threadId || !normalizedName) return false

    try {
      await renameThread(threadId, normalizedName)
      applyLiveThreadTitle(threadId, normalizedName)
      return true
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      return false
    }
  }

  async function forkThreadById(threadId: string): Promise<string> {
    const sourceThreadId = threadId.trim()
    if (!sourceThreadId) return ''

    const sourceThread = getListedThread(sourceThreadId)
    const sourceCwd = sourceThread?.cwd?.trim() ?? ''
    const sourceTitle = sourceThread?.title?.trim() ?? 'Forked chat'
    const selectedModel = readModelIdForThread(sourceThreadId)
    const sourceReasoningEffort = readReasoningEffortForThread(sourceThreadId)
    error.value = ''

    try {
      const forkedThread = await forkThread(sourceThreadId, sourceCwd || undefined, selectedModel || undefined)
      const nextThreadId = forkedThread.threadId.trim()
      if (!nextThreadId) return ''

      insertOptimisticThread(nextThreadId, forkedThread.cwd?.trim() || sourceCwd, sourceTitle, true)
      setThreadModelId(nextThreadId, forkedThread.model)
      setThreadReasoningEffort(nextThreadId, sourceReasoningEffort)
      if (forkedThread.speedMode) observeThreadSpeed(nextThreadId, forkedThread.speedMode)
      resumedThreadById.value = {
        ...resumedThreadById.value,
        [nextThreadId]: true,
      }
      // Selection follows the route so a late fork cannot take over a different conversation.
      void loadThreads().catch(() => {})
      return nextThreadId
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      return ''
    }
  }

  async function forkThreadFromTurn(threadId: string, turnIndex: number): Promise<string> {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId || !Number.isInteger(turnIndex) || turnIndex < 0) return ''

    if (loadedMessagesByThreadId.value[normalizedThreadId] !== true) {
      try {
        await loadMessages(normalizedThreadId)
      } catch (unknownError) {
        error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
        return ''
      }
    }

    const sourceMessages = persistedMessagesByThreadId[normalizedThreadId] ?? []
    const lastTurnId = sourceMessages.find((message) => message.turnIndex === turnIndex && message.turnId?.trim())?.turnId ?? ''
    if (!lastTurnId) {
      error.value = 'Could not find the selected turn. Reload and try again.'
      return ''
    }
    if (isThreadRunning(threadRuntimeById.value[normalizedThreadId])) {
      const activeId = activeTurnIdByThreadId.value[normalizedThreadId]
      const active = activeId && !activeId.endsWith(':unknown')
        ? activeId === lastTurnId
        : !isSettledTurn(normalizedThreadId, lastTurnId) && !sourceMessages.some(row => (row.turnIndex ?? -1) > turnIndex)
      if (active) {
        error.value = 'Finish the current turn before forking from a response.'
        return ''
      }
    }

    const sourceThread = getListedThread(normalizedThreadId) ?? null

    try {
      error.value = ''
      const forked = await forkThread(normalizedThreadId, { lastTurnId })
      const forkedThreadId = forked.threadId.trim()
      if (!forkedThreadId) return ''

      const forkedCwd = forked.cwd.trim() || sourceThread?.cwd?.trim() || ''
      const forkedThreadTitle = toForkedThreadTitle(sourceThread?.title || sourceThread?.preview || 'Untitled thread')
      const sourceReasoningEffort = readReasoningEffortForThread(normalizedThreadId)
      insertOptimisticThread(forkedThreadId, forkedCwd, forkedThreadTitle, true)
      setThreadModelId(forkedThreadId, forked.model)
      setThreadReasoningEffort(forkedThreadId, sourceReasoningEffort)
      if (forked.speedMode) observeThreadSpeed(forkedThreadId, forked.speedMode)
      resumedThreadById.value = {
        ...resumedThreadById.value,
        [forkedThreadId]: true,
      }
      clearLivePlansForThread(forkedThreadId)
      setLiveAgentMessagesForThread(forkedThreadId, [])
      if (liveCommandsByThreadId[forkedThreadId]) {
        delete liveCommandsByThreadId[forkedThreadId]
      }
      setTurnSummaryForThread(forkedThreadId, null)
      setTurnActivityForThread(forkedThreadId, null)
      setTurnErrorForThread(forkedThreadId, null)
      setThreadInProgress(forkedThreadId, false)

      await renameThreadById(forkedThreadId, forkedThreadTitle)
      void loadThreads().catch(() => {})
      return forkedThreadId
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
      return ''
    }
  }

  function maybeReplyToPendingUserInputRequest(
    threadId: string,
    text: string,
    imageUrls: string[] = [],
    skills: Array<{ name: string; path: string }> = [],
    fileAttachments: FileAttachment[] = [],
  ): Promise<boolean> | null {
    // null: not an answer. false: a reply failed and must not start a new turn.
    if (!threadId || !text.trim()) return null
    if (imageUrls.length > 0 || skills.length > 0 || fileAttachments.length > 0) return null

    const requests = pendingServerRequestsByThreadId.value[threadId] ?? []
    const userInputRequests = requests.filter((request) => request.method === 'item/tool/requestUserInput')
    if (userInputRequests.length !== 1) return null

    const [request] = userInputRequests
    const questionIds = readToolRequestUserInputQuestionIds(request)
    if (questionIds.length !== 1) return null

    return respondToPendingServerRequest({
      id: request.id,
      result: {
        answers: {
          [questionIds[0]]: {
            answers: [text.trim()],
          },
        },
      },
    })
  }

  function supersedeInterruptedTurn(threadId: string): void {
    const turnId = interruptedByRestartByThreadId.value[threadId]
    if (!turnId) return
    supersededRestartByThreadId[threadId] = turnId
    delete interruptedByRestartByThreadId.value[threadId]
  }

  function matchesManualStop(turnId: string, detail: Awaited<ReturnType<typeof getThreadDetail>>): boolean {
    return detail.lastInterruptedTurnId === turnId && detail.interruptedByRestartTurnId !== turnId
      && !detail.inProgress && !detail.activeTurnId
  }

  function reconcileManualStop(threadId: string, detail: Awaited<ReturnType<typeof getThreadDetail>>, latest: string): void {
    const turnId = confirmedStops.get(threadId)
    if (!turnId) return
    const current = manualInterruptByThreadId.value[threadId]
    if (matchesManualStop(turnId, detail)) {
      if (!current) setManualStop(threadId, { turnId, accepted: true, interrupted: true })
      return
    }
    // A stale page can precede our local stop. Only discard that live stop
    // when there is evidence of a newer turn or a separate restart recovery.
    const indices = turnIndexByTurnIdByThreadId.value[threadId]
    if (detail.interruptedByRestartTurnId === turnId || latest && (!current || indices[latest] > indices[turnId])) {
      setManualStop(threadId)
    }
  }

  function matchesInterruptedTurn(threadId: string, detail: Awaited<ReturnType<typeof getThreadDetail>>): boolean {
    if (detail.lastInterruptedTurnId && detail.lastInterruptedTurnId === interruptedByRestartByThreadId.value[threadId]
      && !detail.inProgress && !detail.activeTurnId) return true
    if (detail.activeTurnId || Object.keys(detail.turnIndexByTurnId).length) supersedeInterruptedTurn(threadId)
    return false
  }

  async function continueInterruptedTurn(text: string, options: Partial<TurnRunConfig> = {}): Promise<boolean> {
    const threadId = selectedThreadId.value
    const manualTurnId = selectedManualInterruptedTurnId.value
    const restartTurnId = selectedInterruptedTurnId.value
    const turnId = manualTurnId || restartTurnId
    if (!turnId || isContinuingInterruptedTurn.value || !text.trim() || isUpdatingSpeedMode.value) return false
    const epoch = runtimeStateEpoch
    const revision = continuationRevision
    const canContinue = () => epoch === runtimeStateEpoch && revision === continuationRevision
      && threadId === selectedThreadId.value
      && (selectedManualInterruptedTurnId.value === turnId || selectedInterruptedTurnId.value === turnId)
      && !writerLocks.value[threadId] && getThreadPendingRequests(threadId).length === 0
      && selectedThreadServerRequests.value.length === 0
      && !threadGoalMutationRevisionById.has(threadId) && !isRestartingCodexCli.value
    const runConfig = resolveTurnRunConfig(threadId, options)
    continuingThreads.value.set(threadId, epoch)
    try {
      const verify = async () => {
        const [detail, goal] = await Promise.all([getThreadDetail(threadId), refreshThreadGoal(threadId, { silent: true })])
        if (!canContinue() || goal !== null) return false
        if (!manualTurnId) return matchesInterruptedTurn(threadId, detail)
        if (matchesManualStop(turnId, detail)) return true
        if (detail.inProgress || detail.activeTurnId || Object.keys(detail.turnIndexByTurnId).length) setManualStop(threadId)
        return false
      }
      if (!await verify() || !canContinue()) return false
      if (!resumedThreadById.value[threadId]) {
        const resumed = await resumeThread(threadId)
        if (!canContinue() || resumed.inProgress || resumed.activeTurnId) return false
        if (!manualTurnId && !resumed.historyExcluded && !matchesInterruptedTurn(threadId, resumed)) return false
        applyResumedThreadSnapshot(threadId, resumed, runConfig)
        if (!runConfig.modelId) runConfig.modelId = resumed.model
        resumedThreadById.value[threadId] = true
        if (!await verify() || !canContinue() || !resumedThreadById.value[threadId]) return false
      }
      return await submitTurn(threadId, text.trim(), [], [], [], runConfig, true)
    } catch (cause) {
      if (epoch !== runtimeStateEpoch) return false
      if (writerLocks.value[threadId] || lockThreadForActiveWriter(threadId, cause)) return false
      if (revision !== continuationRevision) return false
      setTurnErrorForThread(threadId, cause instanceof Error ? cause.message : 'Failed to send message')
      throw cause
    } finally {
      if (continuingThreads.value.get(threadId) === epoch) continuingThreads.value.delete(threadId)
    }
  }

  async function sendMessageToSelectedThread(
    text: string,
    imageUrls: string[] = [],
    skills: Array<{ name: string; path: string }> = [],
    mode: 'steer' | 'queue' = 'steer',
    fileAttachments: FileAttachment[] = [],
    queueInsertIndex?: number,
    collaborationModeOverride?: CollaborationModeKind,
  ): Promise<void> {
    await sendMessageToThread(
      selectedThreadId.value,
      text,
      imageUrls,
      skills,
      fileAttachments,
      {
        mode,
        queueInsertIndex,
        reasoningEffort: selectedReasoningEffort.value,
        collaborationMode: collaborationModeOverride ?? selectedCollaborationMode.value,
      },
    )
  }

  function resolveTurnRunConfig(
    threadId: string,
    options: Partial<TurnRunConfig> = {},
  ): TurnRunConfig {
    const modelId = options.modelId?.trim() ?? readModelIdForThread(threadId)
    const collaborationMode = options.collaborationMode === 'plan'
      ? 'plan'
      : options.collaborationMode === 'default'
        ? 'default'
        : readSelectedCollaborationMode(selectedCollaborationModeByContext.value, threadId)
    const reasoningEffort = effortForModel(modelId, options.reasoningEffort ?? readReasoningEffortForThread(threadId))
    // A queued or delayed send may have explicitly captured inheritance.
    const tier = 'serviceTier' in options ? options.serviceTier : readServiceTierForThread(threadId)

    return {
      modelId,
      collaborationMode,
      reasoningEffort,
      serviceTier: serviceTierForModel(modelId, tier),
      ...(options.permissionOverrides ? { permissionOverrides: options.permissionOverrides } : {}),
    }
  }

  function recordKnownThreadRunSettings(threadId: string, settings: KnownThreadRunSettings): void {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) return
    const previous = knownThreadRunSettingsById.value[normalizedThreadId]
    knownThreadRunSettingsById.value = {
      ...knownThreadRunSettingsById.value,
      [normalizedThreadId]: {
        modelId: settings.modelId.trim(),
        reasoningEffort: settings.reasoningEffort,
        ...(settings.serviceTier !== undefined || previous?.serviceTier !== undefined
          ? { serviceTier: settings.serviceTier !== undefined ? settings.serviceTier : previous?.serviceTier } : {}),
        ...(settings.collaborationMode ? { collaborationMode: settings.collaborationMode }
          : previous?.collaborationMode ? { collaborationMode: previous.collaborationMode } : {}),
      },
    }
  }

  function recordKnownTurnRunSettings(threadId: string, turnId: string, settings: TurnRunConfig): void {
    const normalizedTurnId = turnId.trim()
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId || !normalizedTurnId || normalizedTurnId.endsWith(':unknown')) return
    const previous = knownTurnRunSettingsByThreadId.get(normalizedThreadId)
    if (previous?.turnId !== normalizedTurnId && steerSelectionByThreadId.has(normalizedThreadId)
      && sameModelSettings(settings, resolveTurnRunConfig(normalizedThreadId))) {
      // The next submitted turn or a fresh snapshot confirms the chosen settings.
      steerSelectionByThreadId.delete(normalizedThreadId)
    }
    knownTurnRunSettingsByThreadId.set(normalizedThreadId, {
      turnId: normalizedTurnId,
      settings: {
        modelId: settings.modelId.trim(),
        reasoningEffort: settings.reasoningEffort,
        ...(settings.serviceTier !== undefined || previous?.turnId === normalizedTurnId && previous.settings.serviceTier !== undefined
          ? { serviceTier: settings.serviceTier !== undefined ? settings.serviceTier
            : previous?.turnId === normalizedTurnId ? previous.settings.serviceTier : undefined } : {}),
      },
    })
  }

  function threadRunSettingsMatch(current: KnownThreadRunSettings, desired: TurnRunConfig): boolean {
    return sameModelSettings(current, desired)
      && (!desired.collaborationMode || current.collaborationMode === desired.collaborationMode)
  }

  function sameTurnRunConfig(first: TurnRunConfig, second: TurnRunConfig): boolean {
    return first.modelId.trim() === second.modelId.trim()
      && first.reasoningEffort === second.reasoningEffort
      && first.collaborationMode === second.collaborationMode
      && first.serviceTier === second.serviceTier
  }

  function hasExplicitThreadRunSelection(threadId: string): boolean {
    const contextId = toThreadContextId(threadId)
    return Boolean(normalizeStoredModelId(selectedModelIdByContext.value[contextId]))
      || contextId in selectedReasoningEffortByContext.value
      || speedByContext.value[contextId]?.explicit !== undefined
  }

  function ensureThreadRunSettings(
    threadId: string,
    desired: TurnRunConfig,
    epoch: number,
  ): Promise<void> | undefined {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) throw new Error('A conversation is required to update run settings')
    if (!desired.modelId.trim()) return
    if (findModelOption(desired.modelId)?.isSelectable === false) throw new Error(MODEL_SELECTION_REQUIRED_MESSAGE)
    const previous = threadRunSettingsUpdateById.get(normalizedThreadId)
    const apply = async () => {
      if (epoch !== runtimeStateEpoch) throw new Error(t('The connection changed before the request could start. Try again.'))
      assertThreadWritable(normalizedThreadId)
      if (normalizedThreadId === agentThreadId.value || parentOfThread(normalizedThreadId)) {
        throw new Error('Cannot update settings for a read-only sub-agent')
      }
      const current = knownThreadRunSettingsById.value[normalizedThreadId]
      if (!current && !hasExplicitThreadRunSelection(normalizedThreadId)) return
      if (current && threadRunSettingsMatch(current, desired)) return

      await updateThreadRunSettings(normalizedThreadId, {
        modelId: desired.modelId,
        reasoningEffort: desired.reasoningEffort,
        ...(desired.serviceTier !== undefined ? { serviceTier: desired.serviceTier } : {}),
        ...(desired.collaborationMode ? { collaborationMode: desired.collaborationMode } : {}),
      })
      if (epoch === runtimeStateEpoch) recordKnownThreadRunSettings(normalizedThreadId, desired)
    }
    const current = knownThreadRunSettingsById.value[normalizedThreadId]
    if (!current && !hasExplicitThreadRunSelection(normalizedThreadId)) return
    if (current && threadRunSettingsMatch(current, desired) && !previous) return
    const request = previous ? previous.catch(() => undefined).then(apply) : apply()
    const tracked = request.finally(() => {
      if (threadRunSettingsUpdateById.get(normalizedThreadId) === tracked) threadRunSettingsUpdateById.delete(normalizedThreadId)
    })
    threadRunSettingsUpdateById.set(normalizedThreadId, tracked)
    return tracked
  }

  // Restored picker values and the effective settings of an active (especially
  // Persistent) turn can differ. Only a picker change or a distinct queued
  // selection should make a steer attempt to change the running model.
  function rememberSteerSelection(threadId: string): void {
    if (!isThreadRunning(threadRuntimeById.value[threadId])) return
    if (steerConflict.value?.target.threadId === threadId && !steerConflict.value.target.queueId) dismissSteerConflict()
    if (steerSelectionByThreadId.has(threadId)) return
    const selection = resolveTurnRunConfig(threadId)
    steerSelectionByThreadId.set(threadId, {
      ...selection,
      serviceTier: readSpeedModeForThread(threadId) === 'fast' ? 'fast' : null,
    })
  }

  function finishSteerTurn(threadId: string): void {
    const baseline = steerSelectionByThreadId.get(threadId)
    if (!baseline) return
    // An automatic Goal turn need not use the picker. Keep an unapplied
    // change distinct from the old settings until a turn acknowledges it.
    const current = baseline.pendingThreadSettings ? knownThreadRunSettingsById.value[threadId] : baseline
    if (!current) return
    if (sameModelSettings(current, resolveTurnRunConfig(threadId))) steerSelectionByThreadId.delete(threadId)
    else if (current !== baseline) steerSelectionByThreadId.set(threadId, current)
  }

  function sameModelSettings(current: KnownThreadRunSettings, desired: TurnRunConfig): boolean {
    return current.modelId === desired.modelId.trim()
      && current.reasoningEffort === desired.reasoningEffort
      && (desired.serviceTier === undefined || current.serviceTier === desired.serviceTier)
  }

  function sameSteerInput(first: SteerInput, second: SteerInput): boolean {
    return first.text === second.text && areStringArraysEqual(first.imageUrls, second.imageUrls)
      && areSkillArraysEqual(first.skills, second.skills) && areUiFileAttachmentsEqual(first.fileAttachments, second.fileAttachments)
      && first.fileAttachments.every((file, index) => file.fsPath === second.fileAttachments[index]?.fsPath)
      && first.imageFiles?.length === second.imageFiles?.length
      && (first.imageFiles ?? []).every((file, index) => file.index === second.imageFiles?.[index]?.index
        && file.fileId === second.imageFiles?.[index]?.fileId)
  }

  function matchesSteerRequest(threadId: string, queueId: string | undefined, input: SteerInput, settings: TurnRunConfig): boolean {
    if (queueId === undefined) return sameTurnRunConfig(settings, resolveTurnRunConfig(threadId))
    const queued = queuedMessagesByThreadId.value[threadId]?.find(entry => entry.id === queueId)
    return !!queued && sameSteerInput(input, queued)
      && sameTurnRunConfig(settings, resolveTurnRunConfig(threadId, { ...queued, serviceTier: queued.serviceTier }))
  }

  const selectedSteerConflict = computed(() => {
    const conflict = steerConflict.value
    if (!conflict) return null
    const { threadId, turnId, queueId } = conflict.target
    if (threadId !== selectedThreadId.value || writerLocks.value[threadId] || !isThreadRunning(threadRuntimeById.value[threadId])
      || activeTurnIdByThreadId.value[threadId] !== turnId
      || !matchesSteerRequest(threadId, queueId, conflict.input, conflict.settings)) return null
    return conflict.target
  })

  function dismissSteerConflict(): void {
    steerConflict.value = null
  }

  function handleTurnStartFailure(threadId: string, cause: unknown, previous: UiThreadRuntimeStatus): void {
    shouldAutoScrollOnNextAgentEvent = false
    // A rejected submit never created a running turn. Restore the original
    // status on ownership conflicts, preserving a real turn that is still live.
    const running = isThreadRunning(previous) || Boolean(activeTurnIdByThreadId.value[threadId])
    if (!running && threadId) {
      setThreadRuntimeStatus(threadId, isActiveWriterError(cause) ? previous : 'error', { preserveLive: true })
      setTurnActivityForThread(threadId, null)
    }
    if (lockThreadForActiveWriter(threadId, cause)) return
    const message = cause instanceof Error ? cause.message : 'Unknown application error'
    if (threadId) setTurnErrorForThread(threadId, message)
    error.value = message
  }

  async function submitSteer(
    threadId: string, input: SteerInput, queueId?: string, options: SteerOptions = {},
  ): Promise<boolean> {
    const previous = steeringByThreadId.get(threadId)
    const request = previous
      ? previous.catch(() => false).then(() => submitSteerCore(threadId, input, queueId, options))
      : submitSteerCore(threadId, input, queueId, options)
    steeringByThreadId.set(threadId, request)
    try {
      return await request
    } finally {
      if (steeringByThreadId.get(threadId) === request) steeringByThreadId.delete(threadId)
    }
  }

  async function submitSteerCore(
    threadId: string, input: SteerInput, queueId: string | undefined, options: SteerOptions,
  ): Promise<boolean> {
    if (!isThreadRunning(threadRuntimeById.value[threadId]) || writerLocks.value[threadId]
      || continuingThreads.value.has(threadId) || isUpdatingSpeedMode.value) return false
    const turnId = activeTurnIdByThreadId.value[threadId]?.trim()
    if (!turnId || turnId.endsWith(':unknown') || lastSettledTurnByThreadId.get(threadId) === turnId) {
      setTurnErrorForThread(threadId, t('The current turn is not ready for steering. Try again shortly.'), { transient: true })
      return false
    }

    const epoch = runtimeStateEpoch
    const selection = continuationRevision
    const runConfig = resolveTurnRunConfig(threadId, options)
    const useCurrent = options.useCurrentTurnSettings === true
    if (useCurrent) {
      const conflict = steerConflict.value
      if (!conflict || selectedSteerConflict.value?.threadId !== threadId || conflict.target.queueId !== queueId
        || !sameSteerInput(conflict.input, input) || !sameTurnRunConfig(conflict.settings, runConfig)) return false
    }
    dismissSteerConflict()
    if (findModelOption(runConfig.modelId)?.isSelectable === false) {
      setTurnErrorForThread(threadId, MODEL_SELECTION_REQUIRED_MESSAGE, { transient: true })
      return false
    }
    error.value = ''
    clearTransientTurnErrorForThread(threadId)
    const baseline = steerSelectionByThreadId.get(threadId)
    const changeSettings = !useCurrent && !!runConfig.modelId
      && (baseline?.pendingThreadSettings || !sameModelSettings(baseline ?? resolveTurnRunConfig(threadId), runConfig))
    let requestTurnId = turnId
    const ownsTurn = () => epoch === runtimeStateEpoch && selection === continuationRevision
      && selectedThreadId.value === threadId && activeTurnIdByThreadId.value[threadId] === requestTurnId
    const isCurrent = () => ownsTurn() && isThreadRunning(threadRuntimeById.value[threadId]) && !writerLocks.value[threadId]
      && !isUpdatingSpeedMode.value && matchesSteerRequest(threadId, queueId, input, runConfig)

    let optimistic: UiMessage | undefined
    const steer = async (): Promise<boolean> => {
      if (!isCurrent()) return false
      if (changeSettings) {
        if (threadId === agentThreadId.value || parentOfThread(threadId)) {
          throw new Error('Cannot update settings for a read-only sub-agent')
        }
        const current = knownTurnRunSettingsByThreadId.get(threadId)
        if (current?.turnId !== requestTurnId || !sameModelSettings(current.settings, runConfig)) {
          const enabled = await isStepModelSwitchingEnabled(threadId)
          if (!isCurrent()) return false
          const offerCurrent = () => {
            if (isCurrent()) steerConflict.value = { target: { threadId, turnId: requestTurnId, queueId }, input, settings: runConfig }
            return false
          }
          if (!enabled) return offerCurrent()
          try {
            await updateTurnRunSettings(threadId, requestTurnId, {
              modelId: runConfig.modelId,
              reasoningEffort: runConfig.reasoningEffort,
              ...(runConfig.serviceTier !== undefined ? { serviceTier: runConfig.serviceTier } : {}),
            })
          } catch (cause) {
            if (isStepModelSwitchingDisabledError(cause)) return offerCurrent()
            throw cause
          }
          if (epoch !== runtimeStateEpoch || activeTurnIdByThreadId.value[threadId] !== requestTurnId) return false
          recordKnownTurnRunSettings(threadId, requestTurnId, runConfig)
          // The active model has already changed, even if the user switched
          // back while waiting or saving the future-turn settings fails.
          steerSelectionByThreadId.set(threadId, { ...runConfig, pendingThreadSettings: true })
          if (!isCurrent()) return false
        }
        const settings = ensureThreadRunSettings(threadId, runConfig, epoch)
        if (settings) await settings
        if (!isCurrent()) return false
        steerSelectionByThreadId.set(threadId, runConfig)
      }
      optimistic ??= appendOptimisticUserMessage(threadId, input.text, input.imageUrls, input.skills, input.fileAttachments, input.imageFiles, requestTurnId)
      await steerThreadTurn(threadId, requestTurnId, { ...input, clientUserMessageId: optimistic.id }, queueId)
      if (epoch === runtimeStateEpoch) invalidateGoalRetryActivity(threadId, requestTurnId)
      return epoch === runtimeStateEpoch
    }

    let sent = false
    try {
      try {
        sent = await steer()
      } catch (cause) {
        const mismatch = expectedActiveTurnMismatch(cause, requestTurnId)
        // An explicit fallback only applies to the original turn. A normal
        // steer can follow one corrected ID after reconnect, keeping its ID.
        if (useCurrent || !mismatch || mismatch.expected !== requestTurnId || mismatch.actual === requestTurnId
          || !isCurrent() || mismatch.actual.endsWith(':unknown') || isSettledTurn(threadId, mismatch.actual)) throw cause
        requestTurnId = mismatch.actual
        if (optimistic) retargetOptimisticSteerMessage(threadId, optimistic.id, requestTurnId)
        if (typeof turnIndexByTurnIdByThreadId.value[threadId]?.[requestTurnId] !== 'number') {
          setTurnIndexForThread(threadId, requestTurnId, inferNextTurnIndex(threadId))
        }
        updateActiveTurnMetadata(threadId, requestTurnId, '', null)
        sent = await steer()
      }
      return sent
    } catch (cause) {
      if (!ownsTurn()) return false
      if (!lockThreadForActiveWriter(threadId, cause)) {
        const message = cause instanceof Error ? cause.message : t('Failed to message')
        setTurnErrorForThread(threadId, message, { transient: true })
        error.value = message
      }
      throw cause
    } finally {
      if (!sent && optimistic) removeOptimisticUserMessage(threadId, optimistic.id)
    }
  }

  async function sendMessageToThread(
    threadId: string,
    text: string,
    imageUrls: string[] = [],
    skills: Array<{ name: string; path: string }> = [],
    fileAttachments: FileAttachment[] = [],
    options: SendMessageToThreadOptions = {},
  ): Promise<boolean> {
    if (isUpdatingSpeedMode.value) return false

    const targetThreadId = threadId.trim()
    const nextText = text.trim()
    if (writerLocks.value[targetThreadId]) return false
    if (options.useCurrentTurnSettings && (selectedSteerConflict.value?.threadId !== targetThreadId
      || selectedSteerConflict.value.queueId !== undefined || options.mode === 'queue'
      || pendingServerRequestsByThreadId.value[targetThreadId]?.length)) return false
    const imageFiles = options.imageFiles?.length
      ? options.imageFiles.map(({ index, fileId }) => ({ index, fileId })).sort((a, b) => a.index - b.index)
      : undefined
    if (!targetThreadId || (!nextText && !imageFiles && imageUrls.length === 0 && fileAttachments.length === 0)) return false
    // Queues only support URLs. Never silently strip stored images or persist their IDs there.
    if (imageFiles && options.mode === 'queue') return false
    const runConfig = resolveTurnRunConfig(targetThreadId, options)
    if (findModelOption(runConfig.modelId)?.isSelectable === false) {
      error.value = MODEL_SELECTION_REQUIRED_MESSAGE
      setTurnErrorForThread(targetThreadId, MODEL_SELECTION_REQUIRED_MESSAGE)
      return false
    }
    const mode = options.mode ?? 'steer'

    if (continuingThreads.value.has(targetThreadId)) return false
    const answered = imageFiles || options.useCurrentTurnSettings ? null : maybeReplyToPendingUserInputRequest(targetThreadId, nextText, imageUrls, skills, fileAttachments)
    if (answered !== null) return answered

    const isInProgress = isThreadRunning(threadRuntimeById.value[targetThreadId]) || Boolean(compactions.value[targetThreadId])
    if (isInProgress && mode === 'steer') {
      return submitSteer(
        targetThreadId,
        { text: nextText, imageUrls, skills, fileAttachments, ...(imageFiles ? { imageFiles } : {}) },
        undefined,
        { ...runConfig, useCurrentTurnSettings: options.useCurrentTurnSettings },
      )
    }
    if (isInProgress) {
      const epoch = runtimeStateEpoch
      const id = `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const message: QueuedMessage = {
        id,
        text: nextText,
        imageUrls: [...imageUrls],
        skills: skills.map(skill => ({ ...skill })),
        fileAttachments: fileAttachments.map(file => ({ ...file })),
        collaborationMode: runConfig.collaborationMode,
        modelId: runConfig.modelId,
        reasoningEffort: runConfig.reasoningEffort,
        serviceTier: runConfig.serviceTier,
        permissionOverrides: runConfig.permissionOverrides,
      }
      queueErrors.value.delete(targetThreadId)
      const ownerTurnId = activeTurnIdByThreadId.value[targetThreadId] ?? ''
      pendingQueueAdds.set(id, { threadId: targetThreadId, ownerTurnId })
      try {
        await addQueuedThreadMessage(targetThreadId, message, options.queueInsertIndex)
        if (epoch !== runtimeStateEpoch) return false
        invalidateGoalRetryActivity(targetThreadId, ownerTurnId)
        // SSE may have already echoed and then consumed this message before the ACK.
        if (pendingQueueAdds.has(id)) {
          const next = [...(queuedMessagesByThreadId.value[targetThreadId] ?? [])]
          next.splice(options.queueInsertIndex ?? next.length, 0, message)
          setThreadQueue(targetThreadId, next)
        }
        return true
      } catch (queueError) {
        if (epoch !== runtimeStateEpoch) return false
        if (!pendingQueueAdds.has(id)) {
          invalidateGoalRetryActivity(targetThreadId, ownerTurnId)
          return true
        }
        reportQueueError(targetThreadId, queueError, 'add')
        throw queueError
      } finally {
        pendingQueueAdds.delete(id)
      }
    }

    // A steer or queue addition leaves the current Goal attempt in charge
    // of its retry count. Only a new turn supersedes a scheduled retry.
    cancelGoalAutoRetry(targetThreadId)
    return submitTurn(targetThreadId, nextText, imageUrls, skills, fileAttachments, runConfig, false, imageFiles)
  }

  async function submitTurn(
    targetThreadId: string,
    nextText: string,
    imageUrls: string[],
    skills: Array<{ name: string; path: string }>,
    fileAttachments: FileAttachment[],
    runConfig: TurnRunConfig,
    continuation = false,
    imageFiles?: HistoryImageFile[],
  ): Promise<boolean> {
    const epoch = runtimeStateEpoch
    const previousStatus = threadRuntimeById.value[targetThreadId] ?? 'idle'
    error.value = ''
    shouldAutoScrollOnNextAgentEvent = true
    if (!isThreadRunning(previousStatus)) {
      setTurnActivityForThread(targetThreadId, { label: 'Thinking', details: [], replaceDetails: true })
      setTurnErrorForThread(targetThreadId, null)
      setThreadInProgress(targetThreadId, true, { optimistic: true })
    }

    try {
      const started = await startTurnForThread(
        targetThreadId,
        nextText,
        imageUrls,
        skills,
        fileAttachments,
        runConfig,
        continuation,
        imageFiles,
      )
      if (!started) return false
    } catch (unknownError) {
      if (continuation && epoch !== runtimeStateEpoch) return false
      handleTurnStartFailure(targetThreadId, unknownError, previousStatus)
      throw unknownError
    }
    return !continuation || epoch === runtimeStateEpoch
  }

  async function sendMessageToNewThread(
    text: string,
    cwd: string,
    imageUrls: string[] = [],
    skills: Array<{ name: string; path: string }> = [],
    fileAttachments: FileAttachment[] = [],
    options: SendMessageToNewThreadOptions = {},
  ): Promise<string> {
    validateGoalObjective(options.goalObjective)
    if (isUpdatingSpeedMode.value) return ''

    const nextText = text.trim()
    const targetCwd = cwd.trim()
    const runConfig = resolveTurnRunConfig(NEW_THREAD_COLLABORATION_MODE_CONTEXT, {
      ...options,
      collaborationMode: options.collaborationMode ?? selectedCollaborationMode.value,
    })
    const selectedModel = runConfig.modelId
    const hasExplicitEffort = explicitEffortContexts.has(NEW_THREAD_COLLABORATION_MODE_CONTEXT)
    const selectedThreadIdAtStart = selectedThreadId.value
    if (!nextText && imageUrls.length === 0 && fileAttachments.length === 0) return ''
    if (findModelOption(selectedModel)?.isSelectable === false) {
      error.value = MODEL_SELECTION_REQUIRED_MESSAGE
      return ''
    }

    isSendingMessage.value = true
    error.value = ''
    setNewThreadActivity({ label: 'Starting thread', details: [] })
    let threadId = ''

    try {
      let startedThread: StartedThread
      try {
        startedThread = await startThread(targetCwd || undefined, selectedModel || undefined, runConfig.serviceTier)
      } catch (unknownError) {
        if (selectedModel && selectedModel !== MODEL_FALLBACK_ID && isUnsupportedChatGptModelError(unknownError)) {
          if (readModelIdForThread(NEW_THREAD_COLLABORATION_MODE_CONTEXT) === selectedModel) {
            setSelectedModelIdForThread(NEW_THREAD_COLLABORATION_MODE_CONTEXT, MODEL_FALLBACK_ID)
          }
          runConfig.modelId = MODEL_FALLBACK_ID
          runConfig.serviceTier = serviceTierForModel(MODEL_FALLBACK_ID, runConfig.serviceTier)
          startedThread = await startThread(targetCwd || undefined, MODEL_FALLBACK_ID, runConfig.serviceTier)
        } else {
          throw unknownError
        }
      }
      threadId = startedThread.threadId
      if (!threadId) {
        setNewThreadActivity(null)
        return ''
      }
      options.onThreadCreated?.(threadId)

      runConfig.modelId = startedThread.model || runConfig.modelId
      setThreadModelId(threadId, runConfig.modelId)
      runConfig.serviceTier = serviceTierForModel(runConfig.modelId, runConfig.serviceTier)
      observeThreadSpeed(threadId, startedThread.speedMode ?? defaultSpeedMode.value)
      if (runConfig.serviceTier !== undefined) restoreQueuedServiceTier(threadId, runConfig.serviceTier)
      const resolvedEffort = effortForModel(runConfig.modelId, runConfig.reasoningEffort)
      if (hasExplicitEffort && resolvedEffort && resolvedEffort === runConfig.reasoningEffort) explicitEffortContexts.add(threadId)
      runConfig.reasoningEffort = resolvedEffort
      setThreadReasoningEffort(threadId, resolvedEffort)
      setSelectedCollaborationModeForThread(threadId, runConfig.collaborationMode)

      insertOptimisticThread(threadId, targetCwd, nextText || '[Image]')
      blockInterruptUntilThreadIsPersisted(threadId)
      resumedThreadById.value = {
        ...resumedThreadById.value,
        [threadId]: true,
      }
      if (options.selectCreatedThread !== false && selectedThreadId.value === selectedThreadIdAtStart) {
        setSelectedThreadId(threadId)
      }
      setNewThreadActivity(null)
      shouldAutoScrollOnNextAgentEvent = true
      setTurnSummaryForThread(threadId, null)
      setTurnActivityForThread(threadId, { label: 'Thinking', details: [], replaceDetails: true })
      setTurnErrorForThread(threadId, null)
      setThreadInProgress(threadId, true, { optimistic: true })
      const objective = options.goalObjective?.trim()
      const startTurnPromise = startTurnForThread(
        threadId, nextText, imageUrls, skills, fileAttachments, runConfig, false, undefined, Boolean(objective),
      ).then((started) => {
        // The first turn belongs to this thread even if saving its goal fails.
        if (started) void requestThreadTitleGeneration(threadId, nextText, targetCwd || null)
        return started
      })
      if (options.awaitTurnStart === true || objective) {
        try {
          const started = await startTurnPromise
          if (!started) return ''
          if (objective) {
            const pending = pendingTurnRequestByThreadId.value[threadId]
            setThreadGoalBinding(threadId, createGoalBinding(threadId, objective, pending?.turnId || activeTurnIdByThreadId.value[threadId] || null, false))
            try {
              await submitGoalCommand(threadId, objective, { expected: null })
            } catch (cause) {
              throw new ThreadGoalSubmissionError(threadId, cause)
            }
          }
        } finally {
          isSendingMessage.value = false
        }
      } else {
        void startTurnPromise
          .catch((cause) => handleTurnStartFailure(threadId, cause, 'idle'))
          .finally(() => {
            isSendingMessage.value = false
          })
      }
      return threadId
    } catch (unknownError) {
      if (unknownError instanceof ThreadGoalSubmissionError) throw unknownError
      setNewThreadActivity(null)
      handleTurnStartFailure(threadId, unknownError, 'idle')
      isSendingMessage.value = false
      throw unknownError
    }
  }

  async function startTurnForThread(
    threadId: string,
    nextText: string,
    imageUrls: string[] = [],
    skills: Array<{ name: string; path: string }> = [],
    fileAttachments: FileAttachment[] = [],
    runConfig: TurnRunConfig,
    continuation = false,
    imageFiles?: HistoryImageFile[],
    goalRun = false,
  ): Promise<boolean> {
    let { modelId, reasoningEffort } = runConfig
    if (findModelOption(modelId)?.isSelectable === false) {
      throw new Error(MODEL_SELECTION_REQUIRED_MESSAGE)
    }
    const collaborationMode = runConfig.collaborationMode
    const normalizedText = nextText.trim()
    const normalizedSkills = skills.map((skill) => ({ name: skill.name, path: skill.path }))
    const normalizedFileAttachments = fileAttachments.map((file) => ({ ...file }))
    const optimisticUserMessage = appendOptimisticUserMessage(
      threadId,
      normalizedText,
      imageUrls,
      normalizedSkills,
      normalizedFileAttachments,
      imageFiles,
    )

    let pending: PendingTurnRequest = {
      requestId: optimisticUserMessage.id,
      modelId,
      text: normalizedText,
      imageUrls: [...imageUrls],
      imageFiles,
      skills: normalizedSkills,
      fileAttachments: normalizedFileAttachments,
      effort: reasoningEffort,
      collaborationMode,
      serviceTier: runConfig.serviceTier,
      permissionOverrides: runConfig.permissionOverrides,
      fallbackRetried: false,
      continuation,
      ...(goalRun ? { goalRun: true } : {}),
    }
    const epoch = runtimeStateEpoch
    setPendingTurnRequest(threadId, pending)

    try {
      if (resumedThreadById.value[threadId] !== true) {
        setTurnActivityForThread(threadId, { label: 'Restoring thread', details: [] })
        const resumedThread = await resumeThread(threadId)
        assertThreadWritable(threadId)
        // Changing the composer while resume is in flight configures a future
        // turn. Only a missing model may be filled in by the resume response.
        applyResumedThreadSnapshot(threadId, resumedThread, runConfig)
        if (!modelId) {
          modelId = resumedThread.model
          reasoningEffort = effortForModel(modelId, reasoningEffort)
        }
        // Restoring idle history clears the previous turn's pending state.
        pending = { ...pending, modelId, effort: reasoningEffort }
        setPendingTurnRequest(threadId, pending)
        resumedThreadById.value = {
          ...resumedThreadById.value,
          [threadId]: true,
        }
        setThreadInProgress(threadId, true, { optimistic: true })
        setTurnActivityForThread(threadId, { label: 'Thinking', details: [], replaceDetails: true })
      }
      let startedTurnId = ''
      try {
        startedTurnId = await startPendingTurn(threadId, pending)
      } catch (unknownError) {
        if (pendingTurnRequestByThreadId.value[threadId]?.requestId === pending.requestId
          && !continuation && modelId && modelId !== MODEL_FALLBACK_ID && isUnsupportedChatGptModelError(unknownError)) {
          reasoningEffort = applyFallbackModelSelection(threadId, modelId, reasoningEffort)
          setTurnActivityForThread(threadId, { label: 'Thinking', details: [], replaceDetails: true })
          pending = {
            ...pending,
            earlyFailureTurnId: undefined,
            modelId: MODEL_FALLBACK_ID,
            effort: reasoningEffort,
            fallbackRetried: true,
          }
          setPendingTurnRequest(threadId, pending)
          startedTurnId = await startPendingTurn(threadId, pending)
        } else {
          throw unknownError
        }
      }

      if (epoch !== runtimeStateEpoch) return false
      recordSubmittedTurn(threadId, startedTurnId, pending, optimisticUserMessage)

      resumedThreadById.value = {
        ...resumedThreadById.value,
        [threadId]: true,
      }

    } catch (unknownError) {
      const observedTurnId = activeTurnIdByThreadId.value[threadId]
      const observedPending = pendingTurnRequestByThreadId.value[threadId]
      if (!continuation && observedPending?.requestId === pending.requestId && observedTurnId
        && !observedTurnId.endsWith(':unknown') && isThreadRunning(threadRuntimeById.value[threadId])) {
        const optimistic = optimisticUserMessagesByThreadId.value[threadId]
          ?.find((message) => message.id === pending.requestId) ?? null
        recordSubmittedTurn(threadId, observedTurnId, observedPending, optimistic)
        return true
      }
      if (!continuation && pendingTurnRequestByThreadId.value[threadId]?.requestId === pending.requestId
        && (pending.goalRun === true || threadGoalById.value[threadId]?.status === 'active')
        && scheduleGoalAutoRetryAfterStartFailure(threadId, unknownError)) {
        return waitForGoalAutoRetryStart(threadId, pending.requestId)
      }
      clearPendingTurnRequest(threadId, pending.requestId)
      if (!continuation || epoch === runtimeStateEpoch) removeOptimisticUserMessage(threadId, optimisticUserMessage.id)
      throw unknownError
    }
    return true
  }

  function acknowledgeQueueAdds(threadId: string, queue: QueuedMessage[]): void {
    if (!pendingQueueAdds.size) return
    for (const { id } of queue) {
      const pending = pendingQueueAdds.get(id)
      if (pending?.threadId === threadId) {
        invalidateGoalRetryActivity(threadId, pending.ownerTurnId)
        pendingQueueAdds.delete(id)
      }
    }
  }

  function setThreadQueue(threadId: string, queue: QueuedMessage[]): void {
    acknowledgeQueueAdds(threadId, queue)
    pendingQueueReadChanges?.set(threadId, queue)
    queuedMessagesByThreadId.value = queue.length
      ? { ...queuedMessagesByThreadId.value, [threadId]: queue }
      : omitKey(queuedMessagesByThreadId.value, threadId)
    if (steerConflict.value?.target.queueId && !selectedSteerConflict.value) dismissSteerConflict()
  }

  async function refreshQueueState(): Promise<void> {
    hasLoadedPersistedQueueState = true
    const changes = new Map<string, QueuedMessage[]>()
    pendingQueueReadChanges = changes
    try {
      const queue = await getThreadQueueState()
      if (pendingQueueReadChanges !== changes) return
      for (const [threadId, messages] of Object.entries(queue)) acknowledgeQueueAdds(threadId, messages)
      // Preserve changes received since this read began, including deletions.
      const next = { ...queue, ...Object.fromEntries(changes) }
      for (const [threadId, messages] of changes) {
        if (messages.length === 0) delete next[threadId]
      }
      queuedMessagesByThreadId.value = next
      if (steerConflict.value?.target.queueId && !selectedSteerConflict.value) dismissSteerConflict()
    } catch {
      // Backend queue state is optional during transient bridge failures.
    } finally {
      if (pendingQueueReadChanges === changes) pendingQueueReadChanges = null
    }
  }

  function scheduleQueueStateRefresh(): void {
    pendingQueueRefresh = true
    scheduleNotificationSync()
  }

  async function interruptSelectedThreadTurn(): Promise<void> {
    const threadId = selectedThreadId.value
    if (!threadId || writerLocks.value[threadId]) return
    if (!isThreadRunning(threadRuntimeById.value[threadId]) || selectedThreadCompactionPending.value) return
    if (interruptBlockedUntilPersistedByThreadId.value[threadId] === true) return
    let turnId = activeTurnIdByThreadId.value[threadId]
    if (!turnId) {
      const { activeTurnId } = await getThreadDetail(threadId)
      if (writerLocks.value[threadId] || threadId !== selectedThreadId.value) return
      turnId = activeTurnId
      if (turnId) {
        activeTurnIdByThreadId.value[threadId] = turnId
      }
    }
    if (!turnId) {
      throw new Error('Could not determine active turn id for interrupt')
    }

    isInterruptingTurn.value = true
    error.value = ''
    cancelGoalAutoRetry(threadId)
    try {
      if (compactions.value[threadId]?.manual) {
        // Stopping /compact is not an interrupted prompt to resume. Let the
        // turn's actual outcome settle it; it may have just finished.
        await interruptThreadTurn(threadId, turnId)
        return
      }
      const goal = threadGoalById.value[threadId]
      if (goal?.status === 'active') {
        rememberLocalGoal(threadId, goal, true)
        try {
          await updateThreadGoal(threadId, { status: 'paused' })
        } catch (cause) {
          if (writerLocks.value[threadId]) return
          error.value = cause instanceof Error ? cause.message : 'Failed to pause goal'
        }
        if (activeTurnIdByThreadId.value[threadId] !== turnId) return
      }
      setManualStop(threadId, { turnId, accepted: false, interrupted: false })
      await interruptThreadTurn(threadId, turnId)
      const currentInterruption = manualInterruptByThreadId.value[threadId]
      if (currentInterruption?.turnId !== turnId) return
      setManualStop(threadId, { ...currentInterruption, accepted: true })
      if (activeTurnIdByThreadId.value[threadId] !== turnId) return
      resumedThreadById.value = { ...resumedThreadById.value, [threadId]: true }
      // Codex does not persist the in-progress assistant item when a turn is
      // interrupted. Keep the live transcript until the interrupted history
      // refresh can merge it beside the steer/prompt that owns the response.
      setThreadInProgress(threadId, false, { preserveLive: true })
      setTurnActivityForThread(threadId, null)
      setTurnErrorForThread(threadId, null)
      if (activeTurnIdByThreadId.value[threadId]) {
        delete activeTurnIdByThreadId.value[threadId]
      }
      delete activeTurnReasoningEffortByThreadId.value[threadId]
      delete activeTurnStartedAtMsByThreadId.value[threadId]
      queueTranscriptRefresh(threadId, turnId)
    } catch (unknownError) {
      if (manualInterruptByThreadId.value[threadId]?.turnId === turnId) {
        setManualStop(threadId)
      }
      if (activeTurnIdByThreadId.value[threadId] !== turnId) return
      if (lockThreadForActiveWriter(threadId, unknownError)) return
      const errorMessage = unknownError instanceof Error ? unknownError.message : 'Failed to interrupt active turn'
      setTurnErrorForThread(threadId, errorMessage)
      error.value = errorMessage
    } finally {
      isInterruptingTurn.value = false
    }
  }

  function truncateThreadHistory(threadId: string, turnId: string): void {
    invalidateGoalRetryActivity(threadId)
    setManualStop(threadId)
    threadProgressRevisionById.set(threadId, ++nextThreadProgressRevision)
    setThreadTokenUsage(threadId, null)
    const messages = persistedMessagesByThreadId[threadId] ?? []
    const indices = turnIndexByTurnIdByThreadId.value[threadId] ?? {}
    const cut = indices[turnId] ?? messages.find((message) => message.turnId === turnId)?.turnIndex
    const prefix = historyBeforeTurn(messages, turnId)
    if (cut !== undefined) goalRetryHistory.retainBefore(threadId, turnId, indices)
    setPersistedMessagesForThread(threadId, prefix)
    if (cut !== undefined) {
      replaceTurnIndexLookupForThread(threadId, Object.fromEntries(Object.entries(indices).filter(([, index]) => index < cut)))
    }
    if (!prefix.length && hasMoreOlderMessagesByThreadId.value[threadId]) {
      delete loadedMessagesByThreadId.value[threadId]
    }
  }

  async function rollbackSelectedThread(turnId: string): Promise<boolean> {
    const threadId = selectedThreadId.value
    if (!threadId || writerLocks.value[threadId]) return false
    if (isRollingBack.value) return false
    if (!turnId.trim()) return false

    isRollingBack.value = true
    error.value = ''
    setTurnErrorForThread(threadId, null)
    setTurnActivityForThread(threadId, { label: 'Restoring thread', details: [] })
    try {
      await ensureThreadResumedForHistoryMutation(threadId)
    } catch (unknownError) {
      isRollingBack.value = false
      if (lockThreadForActiveWriter(threadId, unknownError)) return false
      const errorMessage = unknownError instanceof Error ? unknownError.message : 'Failed to restore thread before rollback'
      error.value = errorMessage
      setTurnErrorForThread(threadId, errorMessage)
      return false
    }

    const persisted = persistedMessagesByThreadId[threadId] ?? []
    if (!persisted.some((message) => message.turnId === turnId)) {
      const errorMessage = 'Could not find the selected message in this thread. Reload and try again.'
      error.value = errorMessage
      setTurnErrorForThread(threadId, errorMessage)
      setTurnActivityForThread(threadId, null)
      isRollingBack.value = false
      return false
    }
    try {
      const threadCwd = getListedThread(threadId)?.cwd?.trim() ?? ''
      if (threadCwd) {
        await revertThreadFileChanges(threadId, turnId, threadCwd)
      }
      assertThreadWritable(threadId)
      await revertThread(threadId, turnId)
      truncateThreadHistory(threadId, turnId)
      markThreadNeedsResume(threadId)
      setThreadInProgress(threadId, false)
      clearCompletedTurnLiveState(threadId)
      setTurnSummaryForThread(threadId, null)
      setTurnActivityForThread(threadId, null)
      setTurnErrorForThread(threadId, null)
      if (!loadedMessagesByThreadId.value[threadId] && hasMoreOlderMessagesByThreadId.value[threadId]) {
        await loadMessages(threadId, { force: true, replace: true }).catch(() => {})
      }
      await loadThreads().catch(() => {})
      return true
    } catch (unknownError) {
      if (lockThreadForActiveWriter(threadId, unknownError)) return false
      const errorMessage = unknownError instanceof Error ? unknownError.message : 'Failed to rollback thread'
      error.value = errorMessage
      setTurnErrorForThread(threadId, errorMessage)
      return false
    } finally {
      isRollingBack.value = false
    }
  }

  let renameProjectTimer: ReturnType<typeof setTimeout> | null = null

  async function persistProjectLabelToGlobalState(projectName: string, displayName: string): Promise<void> {
    try {
      const rootsState = await getWorkspaceRootsState()
      const nextLabels = { ...rootsState.labels }
      let changed = false
      const { roots, recoveredFrom } = resolveWorkspaceProjects(rootsState)
      if (!roots.has(projectName)) return
      for (const rootPath of [projectName, recoveredFrom.get(projectName)]) {
        if (!rootPath) continue
        const trimmed = displayName.trim()
        if (trimmed.length === 0) {
          if (nextLabels[rootPath] !== undefined) {
            delete nextLabels[rootPath]
            changed = true
          }
        } else if (nextLabels[rootPath] !== trimmed) {
          nextLabels[rootPath] = trimmed
          changed = true
        }
      }
      if (changed) {
        await setWorkspaceRootsState({
          order: rootsState.order,
          labels: nextLabels,
          active: rootsState.active,
          projectOrder: rootsState.projectOrder,
        })
      }
    } catch {
      // Keep localStorage-only rename when global state is unavailable.
    }
  }

  function renameProject(projectName: string, displayName: string): void {
    if (projectName.length === 0) return

    const currentValue = projectDisplayNameById.value[projectName] ?? ''
    if (currentValue === displayName) return

    projectDisplayNameById.value = {
      ...projectDisplayNameById.value,
      [projectName]: displayName,
    }
    saveProjectDisplayNames(projectDisplayNameById.value)

    if (renameProjectTimer !== null) clearTimeout(renameProjectTimer)
    renameProjectTimer = setTimeout(() => {
      renameProjectTimer = null
      projectOrderSave = projectOrderSave.then(() => persistProjectLabelToGlobalState(projectName, displayName))
    }, 500)
  }

  async function removeProject(projectName: string): Promise<void> {
    if (projectName.length === 0) return

    const removed = loadedThreadListRootsState
      ? collectWorkspaceRootPathsForProjectRemoval(loadedThreadListRootsState, projectName)
      : new Set<string>()
    const paths = projectRootRealPaths.value
    for (const root of localProjectRoots.value) {
      if (paths[root] && projectKey(root, paths) === projectKey(projectName, paths)) removed.add(root)
    }
    removed.add(projectName)
    const nextProjectOrder = projectOrder.value.filter((name) => !removed.has(name))
    if (!areStringArraysEqual(projectOrder.value, nextProjectOrder)) {
      projectOrder.value = nextProjectOrder
      saveProjectOrder(projectOrder.value)
    }

    // Hiding a workspace changes where the chats appear, not their history.
    localProjectRoots.value = localProjectRoots.value.filter((root) => !removed.has(root))

    if ([...removed].some((root) => projectDisplayNameById.value[root] !== undefined)) {
      const nextDisplayNames = omitKeys(projectDisplayNameById.value, removed)
      projectDisplayNameById.value = nextDisplayNames
      saveProjectDisplayNames(nextDisplayNames)
    }

    const flatThreads = flattenThreads(projectGroups.value)
    pruneThreadScopedState(flatThreads)

    const currentExists = flatThreads.some((thread) => thread.id === selectedThreadId.value)
    if (!currentExists) {
      setSelectedThreadId(flatThreads[0]?.id ?? '')
    }

    projectOrderSave = projectOrderSave.then(async () => {
      try {
        const rootsState = await getWorkspaceRootsState()
        const removedRootPaths = collectWorkspaceRootPathsForProjectRemoval(rootsState, projectName)
        if (!removedRootPaths.size) return
        const nextOrder = rootsState.order.filter((rootPath) => !removedRootPaths.has(rootPath))
        const nextActive = rootsState.active.filter((rootPath) => !removedRootPaths.has(rootPath))
        const fallbackActive = nextOrder.find((root) => rootsState.rootRealPaths?.[root] !== null)
        await setWorkspaceRootsState({
          order: nextOrder,
          labels: omitKeys(rootsState.labels, removedRootPaths),
          active: rootsState.active.length && !nextActive.length && fallbackActive ? [fallbackActive] : nextActive,
          projectOrder: rootsState.projectOrder.filter((item) => item !== projectName && !removedRootPaths.has(item)),
          remoteProjects: rootsState.remoteProjects,
        })
      } catch {
        return
      }
    })
    await projectOrderSave
  }

  async function deleteProjectSessionsByCwd(projectName: string, cwd: string): Promise<void> {
    const normalizedProjectName = projectName.trim()
    const normalizedCwd = cwd.trim()
    if (!normalizedProjectName) return
    if (!normalizedCwd) {
      error.value = 'Missing project path'
      return
    }

    try {
      const result = await deleteProjectSessions(normalizedCwd)
      removeThreadIdsFromLoadedLists(result.deletedThreadIds)
      await removeProject(normalizedProjectName)
      await loadThreads()
    } catch (unknownError) {
      error.value = unknownError instanceof Error ? unknownError.message : 'Unknown application error'
    }
  }

  function pinProjectToTop(projectName: string): void {
    const normalizedName = projectName.trim()
    if (!normalizedName) return
    if (projectRootRealPaths.value[normalizedName] === null) delete projectRootRealPaths.value[normalizedName]
    localProjectRoots.value = [normalizedName, ...localProjectRoots.value.filter((root) => root !== normalizedName)]
    const nextOrder = [normalizedName, ...projectOrder.value.filter((name) => name !== normalizedName)]
    saveOrderedProjects(nextOrder)
  }

  function reorderProjects(visibleOrder: string[]): void {
    if (new Set(visibleOrder).size !== visibleOrder.length || !visibleOrder.every((name) => configuredProjectRoots.value.includes(name))) return
    const paths = projectRootRealPaths.value
    const rootsByKey = new Map<string, string[]>()
    for (const root of localProjectRoots.value) {
      if (paths[root] === null) continue
      const key = projectKey(root, paths)
      const aliases = rootsByKey.get(key) ?? []
      aliases.push(root)
      rootsByKey.set(key, aliases)
    }
    const nextRoots = visibleOrder.flatMap((root) => rootsByKey.get(projectKey(root, paths)) ?? [])
    const moved = new Set(nextRoots)
    let index = 0
    const ordered = projectOrder.value.map((name) => moved.has(name) ? nextRoots[index++] : name)
    localProjectRoots.value = ordered.filter((name) => localProjectRoots.value.includes(name))
    saveOrderedProjects(ordered)
  }

  function saveOrderedProjects(nextOrder: string[]): void {
    if (areStringArraysEqual(projectOrder.value, nextOrder)) return
    projectOrder.value = nextOrder
    saveProjectOrder(projectOrder.value)
    sourceGroups.value = orderProjectGroups(sourceGroups.value, nextOrder)
    publishThreadGroups()
    projectOrderSave = projectOrderSave.then(persistProjectOrderToWorkspaceRoots)
  }

  async function persistProjectOrderToWorkspaceRoots(): Promise<void> {
    try {
      const rootsState = await getWorkspaceRootsState()
      const nextState = buildWorkspaceRootsProjectOrderState(rootsState, projectOrder.value, sourceGroups.value)

      await setWorkspaceRootsState({
        order: nextState.order,
        labels: rootsState.labels,
        active: nextState.active,
        projectOrder: nextState.projectOrder,
        remoteProjects: rootsState.remoteProjects,
      })
    } catch {
      // Keep local project order when global state persistence is unavailable.
    }
  }

  function startRealtimeSync(): void {
    if (typeof window === 'undefined' || stopNotificationStream) return
    let runtimeId = ''
    let connected = false
    let recovery: { epoch: number; pending: boolean } | null = null

    async function recoverBridgeState(): Promise<void> {
      if (recovery?.epoch === runtimeStateEpoch) {
        recovery.pending = true
        return
      }
      const current = { epoch: runtimeStateEpoch, pending: false }
      recovery = current
      const active = () => stopNotificationStream && current.epoch === runtimeStateEpoch && !isRestartingCodexCli.value
      async function refreshAfter(previous: Promise<void> | null | undefined, refresh: () => Promise<void>): Promise<void> {
        if (previous) await previous.catch(() => {})
        if (active() && !current.pending) await refresh()
      }
      try {
        do {
          await Promise.resolve()
          if (!active()) return
          current.pending = false
          const threadId = selectedThreadId.value
          const agentId = agentThreadId.value
          pendingThreadsRefresh = false
          pendingQueueRefresh = false
          pendingThreadMessageRefresh.clear()
          for (const id of pendingIdleTurns.value.keys()) clearPendingIdle(id)
          await Promise.allSettled([
            loadPendingServerRequestsFromBridge(), refreshQueueState(),
            refreshAfter(loadThreadsPromise, loadThreads),
            threadId && refreshAfter(loadMessagePromiseByThreadId.get(threadId), async () => {
              if (threadId === selectedThreadId.value) await loadMessages(threadId, { silent: true, force: true })
            }),
            agentId && refreshAfter(loadMessagePromiseByThreadId.get(agentId), async () => {
              if (agentId === agentThreadId.value) await refreshAgentTranscript()
            }),
          ])
          if (active() && !current.pending && threadId && threadId === selectedThreadId.value) {
            await continueActiveGoalOnOpen(threadId)
          }
        } while (current.pending)
      } finally {
        if (recovery === current) recovery = null
      }
    }

    stopNotificationStream = subscribeCodexNotifications((notification) => {
      if (realtimeBatch.enqueue(notification)) return
      realtimeBatch.flush()
      const restarted = notification.method === 'codes/appServer/restarted'
      const exited = notification.method === 'codes/appServer/exited'
      if (notification.method === 'ready' || restarted || exited) {
        const wasConnected = connected
        const nextRuntimeId = readString(asRecord(notification.params)?.runtimeId)
        if (restarted && nextRuntimeId && nextRuntimeId === runtimeId) return
        const changed = restarted || Boolean(nextRuntimeId && runtimeId && nextRuntimeId !== runtimeId)
        if (nextRuntimeId) runtimeId = nextRuntimeId
        connected = true
        if (!wasConnected && !changed && !exited) {
          // SSE does not replay requests that were already pending before the
          // stream opened. Restore exactly one startup snapshot; subsequent
          // reconnects use recoverBridgeState below.
          void loadPendingServerRequestsFromBridge()
          return
        }
        if (isRestartingCodexCli.value) return
        titlesToReconcile = new Set(liveThreadTitles.keys())
        continuationRevision += 1
        if (changed) {
          clearBridgeRuntimeState({ preserveWriterLocks: true })
          scheduleAncillaryStateRefresh()
        }
        clearAllTransientTurnErrors(!changed)
        void recoverBridgeState()
        return
      }
      if (notification.method === 'codes/modelCatalog/changed') {
        void refreshModelPreferences()
        return
      }
      if (notification.method === 'skills/changed') {
        void refreshSkills()
        return
      }
      applyRealtimeUpdates(notification)
    })
  }

  async function loadPendingServerRequestsFromBridge(): Promise<void> {
    const generation = ++pendingRequestSnapshotGeneration
    pendingRequestSnapshotOverlay.clear()
    pendingRequestSnapshotInFlight = true
    try {
      const rows = await getPendingServerRequests()
      const normalizedRequests = rows
        .map((row) => normalizeServerRequest(row))
        .filter((request): request is UiServerRequest => request !== null)
      if (generation !== pendingRequestSnapshotGeneration) return
      replacePendingServerRequests(applyPendingRequestSnapshotOverlay(normalizedRequests))
    } catch {
      // Keep UI usable when pending request endpoint is temporarily unavailable.
    } finally {
      if (generation === pendingRequestSnapshotGeneration) {
        pendingRequestSnapshotInFlight = false
        pendingRequestSnapshotOverlay.clear()
      }
    }
  }

  async function respondToPendingServerRequest(reply: UiServerRequestReply): Promise<boolean> {
    const findPending = () => Object.values(pendingServerRequestsByThreadId.value)
      .flat().find((request) => request.id === reply.id)
    const pending = findPending()
    if (!pending || (reply.runtimeId && pending.runtimeId !== reply.runtimeId)) return false
    const scope = pending.threadId
    const ownerTurnId = pending.turnId || activeTurnIdByThreadId.value[scope] || ''
    const epoch = runtimeStateEpoch
    if (writerLocks.value[scope]) return false
    try {
      await replyToServerRequest(reply.id, {
        result: reply.result,
        error: reply.error,
        runtimeId: pending.runtimeId,
      })
      if (epoch !== runtimeStateEpoch) return false
      if (pending.method === 'item/tool/requestUserInput') invalidateGoalRetryActivity(scope, ownerTurnId)
      // An old HTTP acknowledgement can arrive after a replacement Codex has reused this ID.
      if (findPending()?.runtimeId === pending.runtimeId) removePendingServerRequestById(reply.id)
      return true
    } catch (unknownError) {
      if (scope !== GLOBAL_SERVER_REQUEST_SCOPE && lockThreadForActiveWriter(scope, unknownError)) return false
      error.value = unknownError instanceof Error ? unknownError.message : 'Failed to reply to server request'
      return false
    }
  }

  function clearBridgeRuntimeState(options: { clearQueuedMessages?: boolean; preserveWriterLocks?: boolean } = {}): void {
    realtimeBatch.flush()
    for (const threadId of goalAutoRetryByThreadId.keys()) cancelGoalAutoRetry(threadId)
    goalRetryActivity.reset()
    localGoalRuns.clear()
    if (!options.clearQueuedMessages) clearAllTransientTurnErrors()
    runtimeStateEpoch += 1
    pendingRequestsRevision += 1
    pendingRequestSnapshotGeneration += 1
    pendingRequestSnapshotInFlight = false
    pendingRequestSnapshotOverlay.clear()
    pendingServerRequestsByThreadId.value = {}
    pendingTurnRequestByThreadId.value = {}
    loadThreadsPromise = null
    externalTurns.clear()
    loadMessagePromiseByThreadId.clear()
    isLoadingThreads.value = false
    isLoadingMessages.value = false
    threadContextById.value = {}
    knownThreadRunSettingsById.value = {}
    knownTurnRunSettingsByThreadId.clear()
    threadRunSettingsUpdateById.clear()
    steerSelectionByThreadId.clear()
    dismissSteerConflict()
    steeringByThreadId.clear()
    agentReadFailed.value = false
    pendingThreadsRefresh = false
    subagentProgress.value.clear()
    pendingThreadMessageRefresh.clear()
    for (const id of pendingIdleTurns.value.keys()) clearPendingIdle(id)
    pendingThreadReplacementRefresh.clear()
    lastSettledTurnByThreadId.clear()
    replyReplayByTurn.clear()
    completedItemIdsByTurn.clear()
    unconfirmedImages.clear()
    earlyCommands.clear()
    pendingTurnStartsById.clear()
    if (eventSyncTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(eventSyncTimer)
      eventSyncTimer = null
    }
    shouldAutoScrollOnNextAgentEvent = false
    loadedMessagesByThreadId.value = {}
    loadedVersionByThreadId.value = {}
    loadingOlderMessagesByThreadId.value = {}
    lastMessageLoadAtByThreadId.clear()
    optimisticUserMessagesByThreadId.value = {}
    threadProjectionCache.clear()
    threadProjectionRevisionById.clear()
    optimisticProjectionByThreadId.clear()
    goalRetryHistoryProjectionByThreadId.clear()
    nextThreadProjectionRevision = 0
    nextGoalRetryHistoryProjectionRevision = 0
    for (const source of liveMessageSources) pruneMessageSnapshots(source)
    pruneMessageSnapshots(liveMessageOrderByThreadId)
    nextLiveMessageOrder = 0
    threadProgressRevisionById.clear()
    receipts.clear()
    threadSummaryLoadById.clear()
    listedFailures.clear()
    if (!options.preserveWriterLocks) writerLocks.value = {}
    speedByContext.value = createStringKeyedRecord()
    resumedThreadById.value = {}
    compactions.value = {}
    threadRuntimeById.value = {}
    interruptedByRestartByThreadId.value = {}
    manualInterruptByThreadId.value = {}
    continuingThreads.value.clear()
    supersededRestartByThreadId = {}
    nextThreadProgressRevision = 0
    turnActivityByThreadId.value = createStringKeyedRecord()
    persistentSleepByThreadId.value = {}
    newThreadActivity.value = null
    turnSummaryByThreadId.value = createStringKeyedRecord()
    turnErrorByThreadId.value = createStringKeyedRecord()
    activeTurnIdByThreadId.value = createStringKeyedRecord()
    activeTurnReasoningEffortByThreadId.value = createStringKeyedRecord()
    activeTurnStartedAtMsByThreadId.value = createStringKeyedRecord()
    snapshotReasoningSummaryByThreadId.value = createStringKeyedRecord()
    reasoningSummaryTextByKey.clear()
    latestReasoningSummaryByTurn.clear()
    latestReasoningSummaryIndexByTurn.clear()
    latestReasoningSummaryItemByTurn.clear()
    interruptBlockedUntilPersistedByThreadId.value = {}
    threadListedByServerById.value = {}
    persistedUserMessageByThreadId.value = {}
    pendingQueueRefresh = false
    pendingQueueReadChanges = null
    hasLoadedPersistedQueueState = false
    pendingQueueAdds.clear()
    queueMutations.value.clear()
    queueErrors.value.clear()
    if (options.clearQueuedMessages === true) {
      queuedMessagesByThreadId.value = {}
    }
    rateLimitRefreshPromise = null
    setCodexRateLimit(null)
    threadTokenUsageByThreadId.value = {}
    liveTokenUsageThreadIds.clear()
    threadGoalById.value = {}
    threadGoalLoadingById.value = {}
    threadGoalErrorById.value = {}
    threadGoalBindings.value = loadThreadGoalBindings()
    turnTimingByTurnIdByThreadId.value = {}
    threadGoalRevisionById.clear()
    threadGoalMutationRevisionById.clear()
    threadGoalReadPromiseById.clear()
    goalContinuationResumeInFlight.clear()
    goalResumeByThreadId.clear()
  }

  function stopRealtimeSync(options: { accountChanged?: boolean } = {}): void {
    realtimeBatch.discard()
    if (stopNotificationStream) {
      stopNotificationStream()
      stopNotificationStream = null
    }

    clearBridgeRuntimeState({ clearQueuedMessages: true })
    if (options.accountChanged) {
      goalRetryHistory.clear()
      forgetRecoveredRetryAttempts()
    }
    hasMoreOlderMessagesByThreadId.value = {}
    pruneMessageSnapshots(persistedMessagesByThreadId)
    turnIndexByTurnIdByThreadId.value = createStringKeyedRecord()
  }

  const selectedThreadQueuedMessages = computed<QueuedMessage[]>(() => {
    const threadId = selectedThreadId.value
    if (!threadId) return []
    return queuedMessagesByThreadId.value[threadId] ?? []
  })

  const selectedQueueError = computed(() => queueErrors.value.get(selectedThreadId.value))
  const selectedQueueBusy = computed(() => queueMutations.value.has(selectedThreadId.value))
  function dismissQueueError(): void {
    queueErrors.value.delete(selectedThreadId.value)
  }

  function dropConfirmedQueueItem(threadId: string, messageId: string): void {
    const current = queuedMessagesByThreadId.value[threadId]
    if (current?.some(entry => entry.id === messageId)) {
      setThreadQueue(threadId, current.filter(entry => entry.id !== messageId))
    }
  }

  async function removeQueuedMessage(messageId: string, threadId = selectedThreadId.value): Promise<ThreadQueueRemoval | null> {
    if (!threadId || queueMutations.value.has(threadId) || writerLocks.value[threadId]) return null
    if (!queuedMessagesByThreadId.value[threadId]?.some(entry => entry.id === messageId)) return null
    const epoch = runtimeStateEpoch
    queueMutations.value.add(threadId)
    queueErrors.value.delete(threadId)
    try {
      const removed = await removeQueuedThreadMessage(threadId, messageId)
      if (epoch !== runtimeStateEpoch) return null
      dropConfirmedQueueItem(threadId, messageId)
      return removed
    } catch (cause) {
      if (epoch === runtimeStateEpoch) reportQueueError(threadId, cause, 'remove')
      return null
    } finally {
      if (epoch === runtimeStateEpoch) queueMutations.value.delete(threadId)
    }
  }

  async function reorderQueuedMessage(draggedId: string, targetId: string): Promise<void> {
    const threadId = selectedThreadId.value
    if (!threadId || selectedQueueBusy.value || writerLocks.value[threadId]) return
    const queue = queuedMessagesByThreadId.value[threadId]
    if (!queue) return

    const fromIndex = queue.findIndex((m) => m.id === draggedId)
    const toIndex = queue.findIndex((m) => m.id === targetId)
    if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return

    const epoch = runtimeStateEpoch
    queueMutations.value.add(threadId)
    queueErrors.value.delete(threadId)
    try {
      await reorderQueuedThreadMessage(threadId, draggedId, targetId)
      // Do not apply the same move twice or overwrite a newer SSE snapshot.
      if (epoch !== runtimeStateEpoch || queuedMessagesByThreadId.value[threadId] !== queue) return
      const next = [...queue]
      const [moved] = next.splice(fromIndex, 1)
      next.splice(toIndex, 0, moved)
      setThreadQueue(threadId, next)
    } catch (cause) {
      if (epoch === runtimeStateEpoch) reportQueueError(threadId, cause, 'reorder')
    } finally {
      if (epoch === runtimeStateEpoch) queueMutations.value.delete(threadId)
    }
  }

  async function steerQueuedMessage(messageId: string, useCurrentTurnSettings = false): Promise<void> {
    const threadId = selectedThreadId.value
    if (!threadId || selectedQueueBusy.value) return
    const queue = queuedMessagesByThreadId.value[threadId]
    if (!queue) return
    const msg = queue.find((entry) => entry.id === messageId)
    if (!msg) return
    const epoch = runtimeStateEpoch
    queueMutations.value.add(threadId)
    queueErrors.value.delete(threadId)
    try {
      const { text, imageUrls, skills, fileAttachments } = msg
      if (!await submitSteer(threadId, { text, imageUrls, skills, fileAttachments }, messageId, {
        useCurrentTurnSettings,
        modelId: msg.modelId,
        reasoningEffort: msg.reasoningEffort,
        serviceTier: msg.serviceTier,
        collaborationMode: msg.collaborationMode,
        permissionOverrides: msg.permissionOverrides,
      })) return
      dropConfirmedQueueItem(threadId, messageId)
    } catch (cause) {
      if (epoch === runtimeStateEpoch && asRecord(cause)?.status === 409) void refreshQueueState()
    } finally {
      if (epoch === runtimeStateEpoch) queueMutations.value.delete(threadId)
    }
  }

  function primeSelectedThread(threadId: string): void {
    setSelectedThreadId(threadId)
  }

  function getGoalAutoRetryState(threadId: string): {
    status: 'idle' | 'scheduled' | 'running'
    attempt: number
    maxAttempts: number
    failedTurnId: string
    pending: boolean
    failure?: UiTurnError
    retryAtMs: number | null
  } {
    const config = readGoalAutoRetryConfig()
    const state = goalAutoRetryByThreadId.get(threadId.trim())
    if (!state) return { status: 'idle', attempt: 0, maxAttempts: config.maxAttempts,
      failedTurnId: '', pending: false, retryAtMs: null }
    return {
      status: state.timer === null ? 'running' : 'scheduled',
      attempt: state.retries,
      maxAttempts: config.maxAttempts,
      failedTurnId: state.failedTurnId,
      // Native Goal activation is acknowledged before Codex exposes the new
      // turn id. Keep the prior failure in the retry status during that gap;
      // later progress ends the wait without proving a retry relationship.
      pending: (!state.accepted || state.awaitingNativeTurn === true) && !state.cancelAfterStart,
      retryAtMs: state.timer === null ? null : state.retryAtMs,
      failure: goalRetryHistory.failure(threadId.trim(), persistedMessagesByThreadId[threadId.trim()] ?? [],
        turnIndexByTurnIdByThreadId.value[threadId.trim()], state),
    }
  }

  return {
    projectGroups,
    getListedThread,
    sidebarGroups,
    configuredProjectRoots,
    projectRootRealPaths,
    loadWorkspaceRootOptionsState,
    threadSortMode,
    setThreadSortMode,
    reorderProjects,
    projectDisplayNameById,
    selectedThread,
    selectedThreadInProgress,
    selectedThreadCompactionPending,
    compactSelectedThread,
    selectedThreadWriterLocked,
    selectedThreadWriterLockReason,
    selectedWriterLock,
    retrySelectedWriterLock,
    lockThreadForActiveWriter,
    selectedThreadGoal,
    selectedThreadGoalDisplay,
    selectedInterruptedTurnId,
    selectedManualInterruptedTurnId,
    isContinuingInterruptedTurn,
    continueInterruptedTurn,
    selectedPersistentTurnStatus,
    selectedThreadTokenUsage,
    isSelectedThreadInterruptPending,
    selectedThreadServerRequests,
    getThreadPendingRequests,
    selectedLiveOverlay,
    agentTranscript,
    inspectAgent,
    parentOfThread,
    newThreadLiveOverlay,
    codexQuota,
    selectedThreadId,
    availableCollaborationModes,
    availableModelIds,
    availableModelOptions,
    selectedCollaborationMode,
    selectedModelId,
    selectedReasoningEffort,
    selectedSpeedMode,
    modelCatalogConfigText,
    modelCatalogConfigPath,
    modelCatalogConfigError,
    codexCliMissingError,
    installedSkills,
    accountRateLimitSnapshots,
    messages,
    getThreadReply,
    selectedTurnIndices: computed(() => turnIndexByTurnIdByThreadId.value[selectedThreadId.value]),
    hasMoreOlderMessages,
    isLoadingThreads,
    isThreadListFullyLoaded,
    hasMoreThreadHistory,
    isLoadingMessages,
    isLoadingOlderMessages,
    isLoadingMoreThreadHistory,
    isSendingMessage,
    isInterruptingTurn,
    isUpdatingSpeedMode,
    isModelCatalogSaving,
    isCodexCliRestartConfirming,
    isRestartingCodexCli,
    codexCliRestartMessage,
    codexCliRestartError,
    isRollingBack,

    error,
    refreshAll,
    refreshSkills,
    refreshThreadGoal,
    ensureThreadGoal,
    continueActiveGoalOnOpen,
    submitGoalCommand,
    updateThreadGoal,
    clearThreadGoalForThread,
    setThreadReadState,
    selectThread,
    loadMessages,
    loadOlderMessages,
    loadMoreThreadHistory,
    insertThreadSummaries,
    ensureThreadMessagesLoaded,
    ensureThreadSummaryLoaded,
    reloadThreadMessages,
    archiveThreadById,
    unarchiveThreadById,
    deleteThreadSessionById,
    renameThreadById,
    forkThreadById,
    forkThreadFromTurn,
    rollbackSelectedThread,

    sendMessageToSelectedThread,
    sendMessageToThread,
    sendMessageToNewThread,
    interruptSelectedThreadTurn,
    selectedThreadQueuedMessages,
    selectedQueueError,
    selectedQueueBusy,
    dismissQueueError,
    selectedSteerConflict,
    dismissSteerConflict,
    removeQueuedMessage,
    reorderQueuedMessage,
    steerQueuedMessage,
    setSelectedCollaborationMode,
    readModelIdForThread,
    readReasoningEffortForThread,
    readSpeedModeForThread,
    readServiceTierForThread,
    restoreQueuedServiceTier,
    readModelLabel,
    isModelSelectableForThread,
    setSelectedModelIdForThread,
    setSelectedModelId,
    resetNewThreadRunConfig,

    setSelectedReasoningEffort,
    updateSelectedSpeedMode,
    setModelCatalogConfigText,
    saveModelCatalogConfigText,
    restartCodexCliFromSettings,
    respondToPendingServerRequest,
    renameProject,
    removeProject,
    deleteProjectSessionsByCwd,
    pinProjectToTop,
    startRealtimeSync,
    stopRealtimeSync,
    primeSelectedThread,
    getGoalAutoRetryState,
    cancelGoalAutoRetry,
    reconcileGoalAutoRetrySettings,
  }
}
