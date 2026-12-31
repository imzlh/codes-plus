import {
  fetchRpcMethodCatalog,
  fetchRpcNotificationCatalog,
  fetchPendingServerRequests,
  rpcCall,
  respondServerRequest,
  subscribeRpcNotifications,
  type RpcNotification,
} from './codexRpcClient'
import type {
  CollaborationModeListResponse,
  ConfigReadParams,
  ConfigReadResponse,
  ConfigValueWriteParams,
  ConfigWriteResponse,
  GetAccountRateLimitsResponse,
  ModelListResponse,
  ThreadForkResponse,
  ThreadItem,
  ThreadItemsReadResponse,
  ThreadListResponse,
  ThreadReadResponse,
  ThreadResumeResponse,
  ThreadStartResponse,
  ThreadTurnChangesResponse,
  ThreadTurnPageResponse,
  Turn,
  TurnSteerParams,
  TurnSteerResponse,
  UserInput,
  WebSearchMode,
} from './appServerDtos'
import { CodexApiError, extractErrorMessage, normalizeCodexApiError } from './codexErrors'
import { readActiveTurnReasoningSummary } from './activeTurnReasoningSummary'
import {
  readActiveTurnIdFromResponse,
  normalizeThreadGroupsV2,
  normalizeThreadItemV2,
  normalizeThreadMessagesV2,
  normalizeThreadReadState,
  normalizeThreadSummariesV2,
  normalizeThreadStatus,
  normalizeThreadSummaryV2,
  readMessageSentAtIso,
  readParentThreadId,
  readThreadInProgressFromResponse,
  readThreadRuntimeStatus,
} from './normalizers/v2'
import type {
  ComposerServiceTier,
  HistoryImageFile,
  SpeedMode,
  UiAccountEntry,
  UiAccountQuotaStatus,
  UiAccountUnavailableReason,
  CollaborationModeKind,
  CollaborationModeOption,
  UiCreditsSnapshot,
  UiFileChange,
  UiImageRef,
  UiMessage,
  UiProjectGroup,
  UiThread,
  UiThreadReadState,
  UiThreadRuntimeStatus,
  UiReviewAction,
  UiReviewActionLevel,
  UiReviewFile,
  UiReviewFinding,
  UiReviewHunk,
  UiReviewLine,
  UiReviewResult,
  UiReviewScope,
  UiReviewSnapshot,
  UiReviewWorkspaceView,
  UiRateLimitSnapshot,
  UiRateLimitWindow,
  UiModelOption,
  ReasoningEffort,
  StoredQueuedMessage,
} from '../types/codex'
import { isAbsoluteLikePath, normalizePathForUi } from '../pathUtils.js'
import { inlineGeneratedImageUrl, toRenderableImageUrl } from '../utils/imageUrls'
import { DEFAULT_MODEL_REASONING_EFFORTS, normalizeReasoningEffort, resolveDefaultReasoningEffort } from '../reasoningEffort.js'
import type { ThreadPermissionOverrides } from './threadPermissions'
import { normalizeQueuedPermissionOverrides } from '../queuedPermissions.js'
import type { ThreadSortMode } from '../utils/threadOrder'
import { normalizeGoalRetryLink, normalizeGoalRetryLinks, type GoalRetryLink } from '../types/goalRetryLinks'

type CurrentModelConfig = {
  model: string
  providerId: string
  reasoningEffort: ReasoningEffort | ''
  speedMode: SpeedMode
}

export type DirectoryMcpServerStatus = {
  name: string
  authStatus: string
  tools: Array<{ name: string; title: string; description: string }>
  resources: Array<{ name: string; title: string; uri: string; description: string }>
  resourceTemplates: Array<{ name: string; title: string; uriTemplate: string; description: string }>
}

export type DirectoryMcpLoginResult = {
  authorizationUrl: string
}

export type ComposerPromptInfo = {
  name: string
  path: string
  content: string
  description: string
}

type ProviderModelsResponse = {
  data?: unknown
}

export type ModelCatalogResult = {
  options: UiModelOption[]
  defaultModel?: string
  defaultReasoningEffort?: ReasoningEffort
  configuredModelIds?: string[]
  configText: string
  configPath: string
  configError: string
}

const PROVIDER_MODELS_FETCH_TIMEOUT_MS = 5_000
type ResolvedCollaborationModeSettings = {
  model: string
  reasoningEffort: ReasoningEffort | null
}

export type WorkspaceRootsState = {
  order: string[]
  rootRealPaths?: Record<string, string | null>
  labels: Record<string, string>
  active: string[]
  projectOrder: string[]
  remoteProjects?: Array<{
    id: string
    hostId: string
    remotePath: string
    label: string
  }>
}

let workspaceRootsStatePromise: Promise<WorkspaceRootsState> | null = null

export type { StoredQueuedMessage } from '../types/codex'

export type ThreadQueueState = Record<string, StoredQueuedMessage[]>

export type ThreadQueueRemoval = {
  message: StoredQueuedMessage
  index: number
}

export type ComposerFileSuggestion = {
  path: string
}

const DEFAULT_COLLABORATION_MODE_OPTIONS: CollaborationModeOption[] = [
  { value: 'default', label: 'Default' },
  { value: 'plan', label: 'Plan' },
]

export type WorktreeCreateResult = {
  cwd: string
  branch: string | null
  gitRoot: string
}

export type WorktreeBranchOption = {
  value: string
  label: string
  isCurrent?: boolean
  isRemote?: boolean
}

export type GitBranchState = {
  currentBranch: string | null
  headSha: string | null
  headSubject: string | null
  headDate: string | null
  detached: boolean
  dirty: boolean
  gitRoot: string
  options: WorktreeBranchOption[]
}

export type GitCommitOption = {
  sha: string
  shortSha: string
  subject: string
  date: string
}

export type GitRepositoryStatus = {
  isGitRepo: boolean
  gitRoot: string
}



export type ThreadSearchResult = {
  threadIds: string[]
  threads: UiThread[]
  indexedThreadCount: number
}

export type TelegramStatus = {
  configured: boolean
  active: boolean
  mappedChats: number
  mappedThreads: number
  allowedUsers: number
  allowAllUsers: boolean
  lastError: string
}

export type TelegramConfig = {
  botToken: string
  allowedUserIds: Array<number | '*'>
}

export type LocalDirectoryEntry = {
  name: string
  path: string
}

export type LocalDirectoryListing = {
  path: string
  parentPath: string
  entries: LocalDirectoryEntry[]
}

export type AccountsListResult = {
  activeAccountId: string | null
  accounts: UiAccountEntry[]
  importedAccountId?: string
}

type ThreadFileChangeFallbackEntry = {
  turnId: string
  turnIndex: number
  fileChanges: UiFileChange[]
}

type ThreadTurnIndexById = Record<string, number>

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function readTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 10_000_000_000 ? value : value * 1000
  }
  if (typeof value !== 'string' || !value.trim()) return null
  const numeric = Number(value)
  if (Number.isFinite(numeric)) return numeric > 10_000_000_000 ? numeric : numeric * 1000
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function readBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item.length > 0) : []
}

function normalizeAccountUnavailableReason(value: unknown): UiAccountUnavailableReason | null {
  return value === 'payment_required' ? value : null
}

function isPaymentRequiredErrorMessage(value: string | null): boolean {
  if (!value) return false
  const normalized = value.toLowerCase()
  return normalized.includes('payment required') || /\b402\b/.test(normalized)
}

function normalizeRateLimitWindow(value: unknown): UiRateLimitWindow | null {
  const record = asRecord(value)
  if (!record) return null

  const usedPercent = readNumber(record.usedPercent ?? record.used_percent)
  if (usedPercent === null) return null

  const windowValue = readNumber(record.windowDurationMins ?? record.windowMinutes ?? record.window_minutes)
  return {
    usedPercent,
    windowDurationMins: windowValue,
    windowMinutes: windowValue,
    resetsAt: readNumber(record.resetsAt ?? record.resets_at),
  }
}

function normalizeCreditsSnapshot(value: unknown): UiCreditsSnapshot | null {
  const record = asRecord(value)
  if (!record) return null

  const hasCredits = readBoolean(record.hasCredits ?? record.has_credits)
  const unlimited = readBoolean(record.unlimited)
  if (hasCredits === null || unlimited === null) return null

  return {
    hasCredits,
    unlimited,
    balance: readString(record.balance),
  }
}

function normalizeRateLimitSnapshot(value: unknown): UiRateLimitSnapshot | null {
  const record = asRecord(value)
  if (!record) return null

  const primary = normalizeRateLimitWindow(record.primary)
  const secondary = normalizeRateLimitWindow(record.secondary)
  const credits = normalizeCreditsSnapshot(record.credits)

  if (!primary && !secondary && !credits) return null

  return {
    limitId: readString(record.limitId ?? record.limit_id),
    limitName: readString(record.limitName ?? record.limit_name),
    primary,
    secondary,
    credits,
    planType: readString(record.planType ?? record.plan_type),
  }
}

function normalizeAccountEntry(value: unknown, activeAccountId: string | null = null): UiAccountEntry | null {
  const record = asRecord(value)
  if (!record) return null
  const accountId = readString(record.accountId)
  const quotaStatusRaw = readString(record.quotaStatus)
  const quotaStatus: UiAccountQuotaStatus =
    quotaStatusRaw === 'loading' || quotaStatusRaw === 'ready' || quotaStatusRaw === 'error' ? quotaStatusRaw : 'idle'
  if (!accountId) return null
  return {
    accountId,
    authMode: readString(record.authMode),
    email: readString(record.email),
    planType: readString(record.planType),
    lastRefreshedAtIso: readString(record.lastRefreshedAtIso) ?? '',
    lastActivatedAtIso: readString(record.lastActivatedAtIso),
    quotaSnapshot: normalizeRateLimitSnapshot(record.quotaSnapshot),
    quotaUpdatedAtIso: readString(record.quotaUpdatedAtIso),
    quotaStatus,
    quotaError: readString(record.quotaError),
    unavailableReason: normalizeAccountUnavailableReason(record.unavailableReason)
      ?? (isPaymentRequiredErrorMessage(readString(record.quotaError)) ? 'payment_required' : null),
    isActive: readBoolean(record.isActive) ?? accountId === activeAccountId,
  }
}

export function pickCodexRateLimitSnapshot(payload: unknown): UiRateLimitSnapshot | null {
  const record = asRecord(payload)
  if (!record) return null

  const rateLimitsByLimitId = asRecord(record.rateLimitsByLimitId ?? record.rate_limits_by_limit_id)
  const codexBucket = normalizeRateLimitSnapshot(rateLimitsByLimitId?.codex)
  if (codexBucket) return codexBucket

  return normalizeRateLimitSnapshot(record.rateLimits ?? record.rate_limits)
}

async function callRpc<T>(method: string, params?: unknown): Promise<T> {
  try {
    return await rpcCall<T>(method, params)
  } catch (error) {
    throw normalizeCodexApiError(error, `RPC ${method} failed`, method)
  }
}

function normalizeFallbackFileChange(value: unknown): UiFileChange | null {
  const record = asRecord(value)
  if (!record) return null

  const path = readString(record.path)
  const operation = readString(record.operation)
  if (!path || (operation !== 'add' && operation !== 'delete' && operation !== 'update')) {
    return null
  }

  return {
    path,
    operation,
    movedToPath: readString(record.movedToPath) ?? null,
    diff: readString(record.diff) ?? '',
    addedLineCount: readNumber(record.addedLineCount) ?? 0,
    removedLineCount: readNumber(record.removedLineCount) ?? 0,
  }
}

function normalizeThreadFileChangeFallback(value: unknown): ThreadFileChangeFallbackEntry[] {
  const payload = asRecord(value)
  const rows = Array.isArray(payload?.data) ? payload.data : []
  const normalized: ThreadFileChangeFallbackEntry[] = []

  for (const row of rows) {
    const record = asRecord(row)
    if (!record) continue

    const turnId = readString(record.turnId)
    const turnIndex = readNumber(record.turnIndex)
    const fileChanges = Array.isArray(record.fileChanges)
      ? record.fileChanges
        .map((entry) => normalizeFallbackFileChange(entry))
        .filter((entry): entry is UiFileChange => entry !== null)
      : []

    if (!turnId || turnIndex === null || fileChanges.length === 0) continue
    normalized.push({ turnId, turnIndex, fileChanges })
  }

  return normalized
}

function buildTurnIndexByTurnId(payload: ThreadReadResponse, baseTurnIndex = 0): ThreadTurnIndexById {
  const turns = Array.isArray(payload.thread.turns) ? payload.thread.turns : []
  const lookup: ThreadTurnIndexById = {}

  for (let turnOffset = 0; turnOffset < turns.length; turnOffset += 1) {
    const turnIndex = baseTurnIndex + turnOffset
    const turn = turns[turnOffset]
    if (typeof turn?.id !== 'string' || turn.id.length === 0) continue
    lookup[turn.id] = turnIndex
  }

  return lookup
}

async function fetchThreadFileChangeFallback(threadId: string): Promise<ThreadFileChangeFallbackEntry[]> {
  const response = await fetch(`/codex-api/thread-file-change-fallback?threadId=${encodeURIComponent(threadId)}`)
  if (!response.ok) {
    throw new Error(`Fallback request failed with ${response.status}`)
  }
  return normalizeThreadFileChangeFallback(await response.json())
}

function mergeRecoveredFileChangeMessages(messages: UiMessage[], fallbackEntries: ThreadFileChangeFallbackEntry[]): UiMessage[] {
  if (fallbackEntries.length === 0) return messages

  const localTurnIndexByTurnId = new Map<string, number>()
  const coveredTurnIds = new Set<string>()

  for (const message of messages) {
    const tid = typeof message.turnId === 'string' && message.turnId.length > 0 ? message.turnId : undefined
    const tIdx = typeof message.turnIndex === 'number' ? message.turnIndex : undefined
    if (tid && tIdx !== undefined) localTurnIndexByTurnId.set(tid, tIdx)

    const hasFileData =
      message.messageType === 'fileChange' ||
      message.messageType === 'turnDiff' ||
      (Array.isArray(message.fileChanges) && message.fileChanges.length > 0)
    if (hasFileData && tid) coveredTurnIds.add(tid)
  }

  const extraMessages = fallbackEntries
    .filter((entry) => localTurnIndexByTurnId.has(entry.turnId) && !coveredTurnIds.has(entry.turnId))
    .map<UiMessage>((entry) => ({
      // Recovery yields one aggregate per turn, not another tool call
      // following the final answer. A live aggregate supersedes it by ID.
      id: `${entry.turnId}:diff`,
      role: 'system',
      text: '',
      messageType: 'turnDiff',
      fileChanges: entry.fileChanges,
      turnId: entry.turnId,
      turnIndex: localTurnIndexByTurnId.get(entry.turnId) ?? entry.turnIndex,
    }))

  if (extraMessages.length === 0) return messages

  const extrasByTurnIndex = new Map<number, UiMessage[]>()
  for (const message of extraMessages) {
    const turnIndex = message.turnIndex
    if (typeof turnIndex !== 'number') continue
    const current = extrasByTurnIndex.get(turnIndex)
    if (current) current.push(message)
    else extrasByTurnIndex.set(turnIndex, [message])
  }

  const insertedTurnIndices = new Set<number>()
  const merged: UiMessage[] = []

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    merged.push(message)

    const turnIndex = message.turnIndex
    if (typeof turnIndex !== 'number' || insertedTurnIndices.has(turnIndex)) continue
    const nextTurnIndex = messages[index + 1]?.turnIndex
    if (nextTurnIndex === turnIndex) continue

    const extras = extrasByTurnIndex.get(turnIndex)
    if (!extras || extras.length === 0) continue

    merged.push(...extras)
    insertedTurnIndices.add(turnIndex)
  }

  return merged
}

async function enrichThreadMessagesWithFallback(threadId: string, messages: UiMessage[]): Promise<UiMessage[]> {
  try {
    const fallbackEntries = await fetchThreadFileChangeFallback(threadId)
    return mergeRecoveredFileChangeMessages(messages, fallbackEntries)
  } catch {
    return messages
  }
}

function normalizeSpeedMode(value: unknown): SpeedMode {
  return typeof value === 'string' && value.trim().toLowerCase() === 'fast'
    ? 'fast'
    : 'standard'
}

function threadSpeedSettings(payload: unknown, fallback?: unknown): { speedMode?: SpeedMode } {
  const tier = asRecord(payload)?.serviceTier
  const serviceTier = tier === undefined ? asRecord(fallback)?.serviceTier : tier
  return serviceTier === undefined ? {} : { speedMode: normalizeSpeedMode(serviceTier) }
}

function normalizeModelSource(value: unknown): UiModelOption['source'] {
  return value === 'provider' || value === 'custom' ? value : 'codex'
}

function normalizeReasoningEffortList(value: unknown): ReasoningEffort[] {
  if (!Array.isArray(value)) return [...DEFAULT_MODEL_REASONING_EFFORTS]
  const efforts: ReasoningEffort[] = []
  for (const item of value) {
    const effort = normalizeReasoningEffort(item)
    if (effort && !efforts.includes(effort)) {
      efforts.push(effort)
    }
  }
  return efforts
}

function normalizeModelOption(value: unknown): UiModelOption | null {
  const record = asRecord(value)
  const id = readString(record?.id)?.trim() ?? ''
  if (!id) return null

  const reasoningEfforts = normalizeReasoningEffortList(record?.reasoningEfforts)
  return {
    id,
    label: readString(record?.label)?.trim() || id,
    source: normalizeModelSource(record?.source),
    isHidden: readBoolean(record?.isHidden) ?? false,
    isSelectable: readBoolean(record?.isSelectable) ?? true,
    ...(typeof record?.supportsFastMode === 'boolean' ? { supportsFastMode: record.supportsFastMode } : {}),
    reasoningEfforts,
    defaultReasoningEffort: resolveDefaultReasoningEffort(reasoningEfforts, record?.defaultReasoningEffort),
  }
}

function normalizeModelCatalogResult(payload: unknown): ModelCatalogResult {
  const record = asRecord(payload)
  return {
    options: Array.isArray(record?.data)
      ? record.data.map((row) => normalizeModelOption(row)).filter((row): row is UiModelOption => row !== null)
      : [],
    defaultModel: readString(record?.defaultModel)?.trim() ?? '',
    defaultReasoningEffort: normalizeReasoningEffort(record?.defaultReasoningEffort) || undefined,
    configuredModelIds: Array.isArray(record?.configuredModelIds)
      ? record.configuredModelIds
        .map((id) => readString(id)?.trim() ?? '')
        .filter((id, index, ids) => id.length > 0 && ids.indexOf(id) === index)
      : [],
    configText: typeof record?.configText === 'string' ? record.configText : '',
    configPath: typeof record?.configPath === 'string' ? record.configPath : '',
    configError: typeof record?.configError === 'string' ? record.configError : '',
  }
}

const INITIAL_THREAD_LIST_LIMIT = 50
const THREAD_HISTORY_PAGE_LIMIT = 100
const THREAD_TURN_PAGE_LIMIT = 10

export type ThreadGroupsPage = {
  groups: UiProjectGroup[]
  nextCursor: string | null
}

export type ThreadTurnPage = {
  messages: UiMessage[]
  inProgress: boolean
  activeTurnId: string
  hasMoreOlder: boolean
  startTurnIndex: number
  turnIndexByTurnId: ThreadTurnIndexById
  goalRetryLinks?: GoalRetryLink[]
  goalRetryActivity?: GoalRetryLink | null
  turnTimingById?: Record<string, { startedAt: number | null; completedAt: number | null; status: string }>
}

async function getThreadGroupsPageV2(cursor: string | null, limit: number, archived = false, sortMode: ThreadSortMode = 'updated'): Promise<ThreadGroupsPage> {
  const payload = await callRpc<ThreadListResponse>('thread/list', {
    archived,
    limit,
    sortKey: sortMode === 'created' ? 'created_at' : 'recency_at',
    modelProviders: [],
    cursor,
  })
  return {
    groups: normalizeThreadGroupsV2(payload, sortMode),
    nextCursor: typeof payload.nextCursor === 'string' && payload.nextCursor.length > 0
      ? payload.nextCursor
      : null,
  }
}

export async function getArchivedThreadGroupsPage(cursor: string | null = null): Promise<ThreadGroupsPage> {
  return getThreadGroupsPageV2(cursor, INITIAL_THREAD_LIST_LIMIT, true)
}

async function readThreadTurnPage(
  threadId: string,
  options: { beforeTurnId?: string; limit?: number; mode?: 'review' } = {},
): Promise<ThreadTurnPageResponse> {
  const payload = await callRpc<ThreadTurnPageResponse>('thread/turn-page', {
    threadId,
    ...options,
    limit: options.limit ?? THREAD_TURN_PAGE_LIMIT,
    deferDiff: true,
  })
  if (payload?.thread?.id !== threadId || !Array.isArray(payload.thread.turns)
    || !Number.isSafeInteger(payload.threadTurnStartIndex) || payload.threadTurnStartIndex < 0
    || typeof payload.hasMoreOlder !== 'boolean') {
    throw new CodexApiError('Invalid thread/turn-page response', { code: 'invalid_response', method: 'thread/turn-page' })
  }
  return payload
}

function normalizeThreadTurnPage(payload: ThreadTurnPageResponse): ThreadTurnPage {
  const startTurnIndex = payload.threadTurnStartIndex
  const goalRetryLinks = normalizeGoalRetryLinks(payload.codesGoalRetryLinks)
  const goalRetryActivity = payload.codesGoalRetryActivity === null
    ? null : normalizeGoalRetryLink(payload.codesGoalRetryActivity)
  const turnTimingById: NonNullable<ThreadTurnPage['turnTimingById']> = {}
  for (const turn of payload.thread.turns) {
    if (!turn?.id) continue
    const record = asRecord(turn)
    const started = readTimestampMs(record?.startedAt ?? record?.startedAtMs ?? record?.started_at)
    const completed = readTimestampMs(record?.completedAt ?? record?.completedAtMs ?? record?.completed_at)
    turnTimingById[turn.id] = {
      startedAt: started === null ? null : Math.floor(started / 1000),
      completedAt: completed === null ? null : Math.floor(completed / 1000),
      status: turn.status,
    }
  }
  return {
    messages: normalizeThreadMessagesV2(payload, startTurnIndex),
    inProgress: readThreadInProgressFromResponse(payload),
    activeTurnId: readActiveTurnIdFromResponse(payload),
    hasMoreOlder: payload.hasMoreOlder,
    startTurnIndex,
    turnIndexByTurnId: buildTurnIndexByTurnId(payload, startTurnIndex),
    ...(goalRetryLinks === undefined ? {} : { goalRetryLinks }),
    ...(goalRetryActivity === undefined ? {} : { goalRetryActivity }),
    turnTimingById,
  }
}

async function getThreadSummaryV2(threadId: string): Promise<UiThread> {
  const payload = await callRpc<ThreadReadResponse>('thread/read', {
    threadId,
    includeTurns: false,
  })
  return normalizeThreadSummaryV2(payload)
}

type ThreadTurnCursor = { turnId: string; lastItemId: string; refreshTextItemId?: string }

type ThreadSnapshot = ThreadTurnPage & {
  /** The app-server reported an unloaded shell; keep this separate from the normalized outcome. */
  unloaded?: boolean
  tokenUsage?: ThreadTurnPageResponse['tokenUsage']
  interruptedByRestartTurnId?: string
  lastInterruptedTurnId?: string
  speedMode?: SpeedMode
  context?: {
    parentThreadId: string
    cwd: string
    agentNickname: string
    model: string
    effort: string
  }
  runtimeStatus: UiThreadRuntimeStatus
  activeTurnLastItemId?: string
  refreshTextItemId?: string
  interruptedTurnCursor?: ThreadTurnCursor
  activeTurnCompactionId?: string
  activeTurnReasoningEffort: ReasoningEffort | ''
  activeTurnStartedAtMs: number | null
  activeTurnReasoningSummary: string
}

function lastInterruptedTurnId(threadId: string, thread: ThreadReadResponse['thread']): string | undefined {
  const last = Array.isArray(thread.turns) ? thread.turns.at(-1) : null
  const record = asRecord(thread)
  if (thread.id !== threadId || readParentThreadId(thread) || record?.activeTurnId || record?.active_turn_id
    || readThreadRuntimeStatus(thread) !== 'interrupted' || last?.status !== 'interrupted') return
  return readString(last.id)?.trim() || undefined
}

function isTurnItemId(value: unknown, turnId: string): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value
    && !value.startsWith('turn-summary:') && value !== turnId + ':diff' && !/:user-content:\d+$/u.test(value)
}

function needsTextRefresh(item: Record<string, unknown> | null): boolean {
  if (item?.type !== 'agentMessage' && item?.type !== 'plan') return false
  if (item.completedAtMs != null || item.completedAt != null) return false
  if (item.status != null) return item.status === 'inProgress'
  return item.completedAtMs === null && typeof item.startedAtMs === 'number'
    && item.startedAtMs > 0 && Number.isFinite(new Date(item.startedAtMs).getTime())
}

function readTurnCursor(turn: Record<string, unknown> | null | undefined): ThreadTurnCursor | undefined {
  const turnId = readString(turn?.id)?.trim()
  if (!turnId) return
  const lastItem = Array.isArray(turn?.items) ? asRecord(turn.items.at(-1)) : null
  const lastItemId = [turn?.lastItemId, lastItem?.id].find(id => isTurnItemId(id, turnId))
  if (!lastItemId) return
  return {
    turnId, lastItemId,
    ...(lastItem?.id === lastItemId && needsTextRefresh(lastItem) ? { refreshTextItemId: lastItemId } : {}),
  }
}

async function getThreadDetailV2(threadId: string): Promise<ThreadSnapshot> {
  const payload = await readThreadTurnPage(threadId)
  const page = normalizeThreadTurnPage(payload)
  const threadRecord = asRecord(payload.thread)
  const { activeTurnId } = page
  const activeTurnRecord = activeTurnId && Array.isArray(threadRecord?.turns)
    ? threadRecord.turns
      .map((turn) => asRecord(turn))
      .find((turn) => turn?.id === activeTurnId)
    : null
  const activeTurnReasoningEffort = activeTurnId ? readRunningTurnEffort(threadRecord, activeTurnRecord) : ''
  const unloaded = normalizeThreadStatus(threadRecord?.status) === 'notLoaded'
  const cursor = readTurnCursor(activeTurnRecord)
  const latest = payload.thread.turns.at(-1)
  const interruptedTurnCursor = !activeTurnId && latest?.status === 'interrupted'
    && page.turnTimingById?.[latest.id]?.completedAt === null && latest.id !== threadRecord?.interruptedByRestartTurnId
    ? readTurnCursor(asRecord(latest)) : undefined
  const activeCompaction = Array.isArray(activeTurnRecord?.items)
    ? activeTurnRecord.items.find((item) => item?.type === 'contextCompaction' && item.completedAtMs === null)
    : null
  const activeTurnStartedAtMs = activeTurnId
    ? readTimestampMs(
      threadRecord?.activeTurnStartedAtMs
      ?? activeTurnRecord?.startedAtMs
      ?? activeTurnRecord?.startedAt
      ?? activeTurnRecord?.started_at,
    )
    : null
  return {
    ...page,
    ...threadSpeedSettings(threadRecord, payload),
    tokenUsage: payload.tokenUsage,
    interruptedByRestartTurnId: readString(threadRecord?.interruptedByRestartTurnId) || undefined,
    lastInterruptedTurnId: lastInterruptedTurnId(threadId, payload.thread),
    context: {
      parentThreadId: readParentThreadId(payload.thread),
      cwd: readString(threadRecord?.cwd) ?? '',
      agentNickname: readString(threadRecord?.agentNickname) ?? '',
      model: normalizeThreadModelFromPayload(threadRecord) || normalizeThreadModelFromPayload(payload),
      effort: normalizeReasoningEffort(threadRecord?.reasoningEffort) || normalizeReasoningEffort(asRecord(payload)?.reasoningEffort),
    },
    runtimeStatus: readThreadRuntimeStatus(payload.thread),
    ...(unloaded ? { unloaded: true } : {}),
    ...(cursor ? { activeTurnLastItemId: cursor.lastItemId } : {}),
    ...(cursor?.refreshTextItemId ? { refreshTextItemId: cursor.refreshTextItemId } : {}),
    ...(interruptedTurnCursor ? { interruptedTurnCursor } : {}),
    ...(activeCompaction?.id ? { activeTurnCompactionId: activeCompaction.id } : {}),
    activeTurnReasoningEffort,
    activeTurnStartedAtMs,
    activeTurnReasoningSummary: readActiveTurnReasoningSummary(payload, activeTurnId),
  }
}

export async function getThreadGroups(): Promise<UiProjectGroup[]> {
  try {
    return (await getThreadGroupsPageV2(null, INITIAL_THREAD_LIST_LIMIT)).groups
  } catch (error) {
    throw normalizeCodexApiError(error, 'Failed to load thread groups', 'thread/list')
  }
}

export async function getThreadGroupsPage(
  cursor: string | null = null,
  limit = INITIAL_THREAD_LIST_LIMIT,
  sortMode: ThreadSortMode = 'updated',
): Promise<ThreadGroupsPage> {
  try {
    return await getThreadGroupsPageV2(cursor, limit, false, sortMode)
  } catch (error) {
    throw normalizeCodexApiError(error, 'Failed to load thread groups', 'thread/list')
  }
}

export function getThreadHistoryPageLimit(): number {
  return THREAD_HISTORY_PAGE_LIMIT
}

export async function getThreadMessages(threadId: string): Promise<UiMessage[]> {
  try {
    const payload = await readThreadTurnPage(threadId)
    return normalizeThreadMessagesV2(payload, payload.threadTurnStartIndex)
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to load thread ${threadId}`, 'thread/turn-page')
  }
}

export async function getThreadSummary(threadId: string): Promise<UiThread> {
  try {
    return await getThreadSummaryV2(threadId)
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to load thread ${threadId}`, 'thread/read')
  }
}

export async function updateThreadReadState(
  threadId: string,
  operation: 'read' | 'unread',
  expectedRevision: string,
): Promise<UiThreadReadState> {
  const method = 'thread/readState/update'
  if (!readString(threadId)?.trim() || !readString(expectedRevision)?.trim() || (operation !== 'read' && operation !== 'unread')) {
    throw new Error('Invalid thread/readState/update parameters')
  }
  const payload = await callRpc<{ readState: UiThreadReadState }>(method, { threadId, operation: { type: operation }, expectedRevision })
  const readState = normalizeThreadReadState(payload?.readState)
  if (!readState || (readState.firstUnread === null) !== (operation === 'read')) {
    throw new CodexApiError('Invalid thread/readState/update response', { code: 'invalid_response', method })
  }
  return readState
}

export async function getThreadDetail(threadId: string): Promise<ThreadSnapshot> {
  try {
    return await getThreadDetailV2(threadId)
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to load thread ${threadId}`, 'thread/turn-page')
  }
}

export async function getOlderThreadMessages(threadId: string, beforeTurnId: string, limit?: number): Promise<ThreadTurnPage> {
  try {
    return normalizeThreadTurnPage(await readThreadTurnPage(threadId, { beforeTurnId, limit }))
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to load earlier messages for thread ${threadId}`, 'thread/turn-page')
  }
}

function normalizeTurnItem(item: ThreadItem, turnId: string): UiMessage[] {
  // Deferred image references must name the requested turn as well as the item.
  const source = item.type === 'userMessage' || 'imageRef' in item ? { ...item, turnId } : item
  return normalizeThreadItemV2(source)
}

export async function getThreadTurnChanges(
  threadId: string,
  turnId: string,
  afterItemId: string,
  refreshItemIds: string[],
  signal?: AbortSignal,
): Promise<{ messages: UiMessage[]; lastItemId: string; refreshTextItemId?: string }> {
  const method = 'codes/thread/turnChanges'
  const result = await rpcCall<ThreadTurnChangesResponse>(method, { threadId, turnId, afterItemId, refreshItemIds }, signal)
  if (result?.threadId !== threadId || result.turnId !== turnId || !Array.isArray(result.items)
    || (result.lastItemId === '' ? afterItemId !== '' || result.items.length > 0 : !isTurnItemId(result.lastItemId, turnId))) {
    throw new CodexApiError('Invalid turn changes response', { code: 'invalid_response', method })
  }
  const messages: UiMessage[] = []
  const seen = new Set<string>()
  let refreshTextItemId: string | undefined
  for (const item of result.items) {
    const raw = asRecord(item)
    if (!raw || !isTurnItemId(item.id, turnId) || seen.has(item.id) || !readString(item.type)?.trim()
      || (raw.threadId !== undefined && raw.threadId !== threadId) || (raw.turnId !== undefined && raw.turnId !== turnId)
      || (item.outputDeferred !== undefined && typeof item.outputDeferred !== 'boolean')
      || ((item.type === 'agentMessage' || item.type === 'plan') && typeof item.text !== 'string')
      || (item.type === 'userMessage' && (!Array.isArray(item.content) || item.content.some(block => !readString(block?.type))))) {
      throw new CodexApiError('Invalid turn changes item', { code: 'invalid_response', method })
    }
    seen.add(item.id)
    if (item.id === result.lastItemId && needsTextRefresh(raw)) refreshTextItemId = item.id
    const startedAt = typeof raw.startedAtMs === 'number' ? new Date(raw.startedAtMs) : null
    const sentAtIso = startedAt?.toJSON() ?? readMessageSentAtIso(item, { id: turnId })
    for (const message of normalizeTurnItem(item, turnId)) {
      messages.push({ ...message, turnId, ...(sentAtIso ? { sentAtIso } : {}) })
    }
  }
  return { messages, lastItemId: result.lastItemId, ...(refreshTextItemId ? { refreshTextItemId } : {}) }
}

export async function getThreadItem(threadId: string, turnId: string, itemId: string, signal?: AbortSignal): Promise<UiMessage> {
  const method = 'thread/items/read'
  const result = await rpcCall<ThreadItemsReadResponse>(method, {
    threadId, turnId, itemIds: [itemId], deferImages: true,
  }, signal)
  const entry = Array.isArray(result?.data) && result.data.length === 1 ? result.data[0] : null
  const raw = asRecord(entry?.item)
  if (entry?.turnId !== turnId || entry.item?.id !== itemId
    || (result.threadId !== undefined && result.threadId !== threadId)
    || (entry.threadId !== undefined && entry.threadId !== threadId)
    || (raw?.threadId !== undefined && raw.threadId !== threadId)
    || (raw?.turnId !== undefined && raw.turnId !== turnId)
    || entry.outputDeferred || entry.item.outputDeferred) {
    throw new CodexApiError('Missing or incomplete thread item', { code: 'invalid_response', method })
  }
  const message = normalizeTurnItem(entry.item, turnId).find((candidate) => candidate.id === itemId)
  if (!message) throw new CodexApiError('Invalid thread item', { code: 'invalid_response', method })
  return { ...message, turnId }
}

type PendingImageRead = {
  key: string
  controller: AbortController
  consumers: number
  settled: boolean
  promise: Promise<string>
}

type ThreadImageKind = 'generated' | 'user'

const imageReadCache = new Map<string, string>()
const pendingImageReads = new Map<string, PendingImageRead>()
const IMAGE_READ_CACHE_LIMIT = 128

function imageReadKey(kind: ThreadImageKind, threadId: string, turnId: string, itemId: string, ref: UiImageRef): string {
  return JSON.stringify([kind, threadId, turnId, itemId, ref.index, ref.sourceKey, ref.fileId])
}

function normalizeImageReadValue(value: unknown, allowBareBase64: boolean): string | null {
  const raw = readString(value)?.trim()
  if (!raw) return null
  if (raw.startsWith('/codex-local-image?')) return raw
  if (/^https:\/\//iu.test(raw)) {
    try {
      const url = new URL(raw)
      return url.protocol === 'https:' && url.hostname ? raw : null
    } catch {
      return null
    }
  }
  // A bare JPEG starts with /9j/ and otherwise looks like a Unix path.
  if (allowBareBase64 || /^data:/iu.test(raw)) {
    const inline = inlineGeneratedImageUrl(raw)
    if (inline) return inline
  }
  return raw.startsWith('file://') || isAbsoluteLikePath(raw) ? toRenderableImageUrl(raw) : null
}

function imageReadResult(value: unknown, kind: ThreadImageKind): string {
  const reply = asRecord(value)
  const record = asRecord(reply?.data) ?? reply
  const readable = normalizeImageReadValue(record?.url, false)
    ?? (kind === 'generated' ? normalizeImageReadValue(record?.result, true) : null)
  if (readable) return readable
  throw new CodexApiError('Thread image read returned no readable image', {
    method: 'thread/images/read',
    code: 'invalid_response',
  })
}

function consumeImageRead(pending: PendingImageRead, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  pending.consumers += 1

  return new Promise<string>((resolve, reject) => {
    let finished = false
    const finish = () => {
      if (finished) return false
      finished = true
      signal?.removeEventListener('abort', abort)
      pending.consumers = Math.max(0, pending.consumers - 1)
      return true
    }
    const abort = () => {
      if (!finish()) return
      if (!pending.settled && pending.consumers === 0) {
        if (pendingImageReads.get(pending.key) === pending) pendingImageReads.delete(pending.key)
        pending.controller.abort(signal?.reason)
      }
      reject(signal?.reason ?? new DOMException('The operation was aborted', 'AbortError'))
    }

    signal?.addEventListener('abort', abort, { once: true })
    pending.promise.then(
      (imageUrl) => { if (finish()) resolve(imageUrl) },
      (error) => { if (finish()) reject(error) },
    )
  })
}

export function fetchThreadGeneratedImage(threadId: string, turnId: string, itemId: string, signal?: AbortSignal): Promise<string> {
  return fetchThreadImage('generated', threadId, turnId, itemId, { index: 0 }, signal)
}

/** A native generated-image URL may point to a temporary file that was cleaned up. */
export function invalidateThreadGeneratedImage(threadId: string, turnId: string, itemId: string, failedUrl: string): void {
  const key = imageReadKey('generated', threadId, turnId, itemId, { index: 0 })
  if (imageReadCache.get(key) === failedUrl) imageReadCache.delete(key)
}

export function fetchThreadUserImage(threadId: string, turnId: string, itemId: string, ref: UiImageRef, signal?: AbortSignal): Promise<string> {
  return fetchThreadImage('user', threadId, turnId, itemId, ref, signal)
}

/** A successful RPC can point to a temporary file that has since been cleaned up. */
export function invalidateThreadUserImage(threadId: string, turnId: string, itemId: string, ref: UiImageRef, failedUrl: string): void {
  const key = imageReadKey('user', threadId, turnId, itemId, ref)
  if (imageReadCache.get(key) === failedUrl) imageReadCache.delete(key)
}

function fetchThreadImage(
  kind: ThreadImageKind, threadId: string, turnId: string, itemId: string, ref: UiImageRef, signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted()
  const { index, sourceKey, fileId } = ref
  if (!threadId.trim() || !turnId.trim() || !itemId.trim()
    || !Number.isInteger(index) || index < 0 || index > 0xffffffff
    || (sourceKey !== undefined && !readString(sourceKey)?.trim())
    || (fileId !== undefined && !readString(fileId)?.trim())) {
    return Promise.reject(new CodexApiError('Invalid thread image reference', {
      method: 'thread/images/read',
      code: 'invalid_response',
    }))
  }

  // Index addresses the original content array. The optional source key is an
  // opaque assertion about that slot; never retry without it after a mismatch.
  const key = imageReadKey(kind, threadId, turnId, itemId, ref)
  const cached = imageReadCache.get(key)
  if (cached) return Promise.resolve(cached)

  let pending = pendingImageReads.get(key)
  if (!pending) {
    const controller = new AbortController()
    const request: PendingImageRead = {
      key,
      controller,
      consumers: 0,
      settled: false,
      promise: Promise.resolve(''),
    }
    const params = { threadId, turnId, itemId, index, ...(sourceKey !== undefined ? { sourceKey } : {}) }
    request.promise = rpcCall<unknown>('thread/images/read', params, controller.signal)
      .then((reply) => imageReadResult(reply, kind))
      .then((imageUrl) => {
        // The bridge normally returns short proxy URLs. Bound the memory cost
        // of fallback inline data when it could not persist an image.
        if (controller.signal.aborted || imageUrl.length > 16 * 1024) return imageUrl
        imageReadCache.set(key, imageUrl)
        if (imageReadCache.size > IMAGE_READ_CACHE_LIMIT) {
          const oldestKey = imageReadCache.keys().next().value
          if (oldestKey !== undefined) imageReadCache.delete(oldestKey)
        }
        return imageUrl
      })
      .finally(() => {
        request.settled = true
        if (pendingImageReads.get(key) === request) pendingImageReads.delete(key)
      })
    pending = request
    pendingImageReads.set(key, pending)
  }

  return consumeImageRead(pending, signal)
}

function normalizeReviewLine(value: unknown): UiReviewLine | null {
  const record = asRecord(value)
  if (!record) return null

  const key = readString(record.key)
  const text = typeof record.text === 'string' ? record.text : ''
  const kind = readString(record.kind)
  if (!key || !kind) return null
  if (kind !== 'meta' && kind !== 'hunk' && kind !== 'add' && kind !== 'remove' && kind !== 'context') {
    return null
  }

  return {
    key,
    kind,
    text,
    oldLine: readNumber(record.oldLine),
    newLine: readNumber(record.newLine),
  }
}

function normalizeReviewHunk(value: unknown): UiReviewHunk | null {
  const record = asRecord(value)
  if (!record) return null

  const id = readString(record.id)
  const header = typeof record.header === 'string' ? record.header : ''
  const patch = typeof record.patch === 'string' ? record.patch : ''
  if (!id) return null

  return {
    id,
    header,
    patch,
    addedLineCount: readNumber(record.addedLineCount) ?? 0,
    removedLineCount: readNumber(record.removedLineCount) ?? 0,
    oldStart: readNumber(record.oldStart),
    oldLineCount: readNumber(record.oldLineCount) ?? 0,
    newStart: readNumber(record.newStart),
    newLineCount: readNumber(record.newLineCount) ?? 0,
    lines: Array.isArray(record.lines)
      ? record.lines
        .map((entry) => normalizeReviewLine(entry))
        .filter((entry): entry is UiReviewLine => entry !== null)
      : [],
  }
}

function normalizeReviewFile(value: unknown): UiReviewFile | null {
  const record = asRecord(value)
  if (!record) return null

  const id = readString(record.id)
  const path = readString(record.path)
  const absolutePath = readString(record.absolutePath)
  const operation = readString(record.operation)
  if (!id || !path || !absolutePath || !operation) return null
  if (operation !== 'add' && operation !== 'delete' && operation !== 'update' && operation !== 'rename') {
    return null
  }

  return {
    id,
    path,
    absolutePath,
    previousPath: readString(record.previousPath),
    previousAbsolutePath: readString(record.previousAbsolutePath),
    operation,
    addedLineCount: readNumber(record.addedLineCount) ?? 0,
    removedLineCount: readNumber(record.removedLineCount) ?? 0,
    diff: typeof record.diff === 'string' ? record.diff : '',
    hunks: Array.isArray(record.hunks)
      ? record.hunks
        .map((entry) => normalizeReviewHunk(entry))
        .filter((entry): entry is UiReviewHunk => entry !== null)
      : [],
  }
}

function normalizeReviewSnapshot(payload: unknown): UiReviewSnapshot {
  const envelope = asRecord(payload)
  const data = asRecord(envelope?.data)
  const summaryRecord = asRecord(data?.summary)
  const scope = readString(data?.scope) === 'baseBranch' ? 'baseBranch' : 'workspace'
  const workspaceView = readString(data?.workspaceView) === 'staged' ? 'staged' : 'unstaged'

  return {
    cwd: readString(data?.cwd) ?? '',
    gitRoot: readString(data?.gitRoot),
    isGitRepo: readBoolean(data?.isGitRepo) ?? false,
    scope,
    workspaceView,
    baseBranch: readString(data?.baseBranch),
    baseBranchOptions: Array.isArray(data?.baseBranchOptions)
      ? data.baseBranchOptions
        .map((entry) => readString(entry))
        .filter((entry): entry is string => typeof entry === 'string' && entry.length > 0)
      : [],
    headBranch: readString(data?.headBranch),
    mergeBaseSha: readString(data?.mergeBaseSha),
    generatedAtIso: readString(data?.generatedAtIso) ?? '',
    summary: {
      fileCount: readNumber(summaryRecord?.fileCount) ?? 0,
      addedLineCount: readNumber(summaryRecord?.addedLineCount) ?? 0,
      removedLineCount: readNumber(summaryRecord?.removedLineCount) ?? 0,
    },
    files: Array.isArray(data?.files)
      ? data.files
        .map((entry) => normalizeReviewFile(entry))
        .filter((entry): entry is UiReviewFile => entry !== null)
      : [],
  }
}

function parseReviewLocation(value: string): {
  absolutePath: string | null
  startLine: number | null
  endLine: number | null
} {
  const trimmed = value.trim()
  if (!trimmed) {
    return { absolutePath: null, startLine: null, endLine: null }
  }

  const match = trimmed.match(/^(.*?):(\d+)-(\d+)$/u)
  if (!match) {
    return { absolutePath: trimmed || null, startLine: null, endLine: null }
  }

  return {
    absolutePath: match[1]?.trim() || null,
    startLine: Number(match[2]),
    endLine: Number(match[3]),
  }
}

function parseReviewText(reviewText: string): UiReviewResult {
  const normalized = reviewText.replace(/\r\n/g, '\n').trim()
  if (!normalized) {
    return { reviewText: '', summary: '', findings: [] }
  }

  const markerIndex = normalized.search(/\n(?:Full review comments|Review comment):\n/iu)
  const summary = markerIndex >= 0 ? normalized.slice(0, markerIndex).trim() : normalized
  const findingsSection = markerIndex >= 0 ? normalized.slice(markerIndex).trim() : ''
  const findings: UiReviewFinding[] = []

  if (findingsSection) {
    const body = findingsSection
      .replace(/^(?:Full review comments|Review comment):\n*/iu, '')
      .trim()
    const matches = body.matchAll(/^- (.+?) — (.+)\n?((?:  .*(?:\n|$))*)/gmu)
    let index = 0
    for (const match of matches) {
      const title = match[1]?.trim() ?? ''
      const location = parseReviewLocation(match[2] ?? '')
      const block = (match[0] ?? '').trim()
      const findingBody = (match[3] ?? '')
        .split('\n')
        .map((line) => line.replace(/^  /u, ''))
        .join('\n')
        .trim()

      findings.push({
        id: `finding:${index}`,
        title: title || `Finding ${index + 1}`,
        body: findingBody,
        path: location.absolutePath ? location.absolutePath.split('/').filter(Boolean).slice(-1)[0] ?? location.absolutePath : null,
        absolutePath: location.absolutePath,
        startLine: location.startLine,
        endLine: location.endLine,
        rawText: block,
      })
      index += 1
    }
  }

  return {
    reviewText: normalized,
    summary,
    findings,
  }
}

function readLatestReviewItem(payload: ThreadReadResponse, type: 'enteredReviewMode' | 'exitedReviewMode'): string | null {
  const turns = Array.isArray(payload.thread.turns) ? payload.thread.turns : []
  for (let turnIndex = turns.length - 1; turnIndex >= 0; turnIndex -= 1) {
    const turn = turns[turnIndex]
    const items = Array.isArray(turn?.items) ? turn.items : []
    for (let itemIndex = items.length - 1; itemIndex >= 0; itemIndex -= 1) {
      const item = items[itemIndex]
      if (item?.type !== type) continue
      const review = typeof item.review === 'string' ? item.review.trim() : ''
      if (review) return review
    }
  }
  return null
}

export async function getThreadReviewResult(threadId: string): Promise<{
  enteredReviewLabel: string | null
  result: UiReviewResult | null
}> {
  const payload = await readThreadTurnPage(threadId, { mode: 'review' })

  const exitedReview = readLatestReviewItem(payload, 'exitedReviewMode')
  return {
    enteredReviewLabel: readLatestReviewItem(payload, 'enteredReviewMode'),
    result: exitedReview ? parseReviewText(exitedReview) : null,
  }
}

export async function getMethodCatalog(): Promise<string[]> {
  return fetchRpcMethodCatalog()
}

export async function getNotificationCatalog(): Promise<string[]> {
  return fetchRpcNotificationCatalog()
}

export function subscribeCodexNotifications(onNotification: (value: RpcNotification) => void): () => void {
  return subscribeRpcNotifications(onNotification)
}

export type { RpcNotification }

export async function replyToServerRequest(
  id: number,
  payload: { runtimeId?: string; result?: unknown; error?: { code?: number; message: string } },
): Promise<void> {
  await respondServerRequest({
    id,
    ...payload,
  })
}

export async function getPendingServerRequests(): Promise<unknown[]> {
  return fetchPendingServerRequests()
}

export async function getAccountRateLimits(): Promise<UiRateLimitSnapshot | null> {
  try {
    const payload = await callRpc<unknown>('account/rateLimits/read')
    return pickCodexRateLimitSnapshot(payload)
  } catch (error) {
    throw normalizeCodexApiError(error, 'Failed to load account rate limits', 'account/rateLimits/read')
  }
}

export function normalizeAccountsListResult(payload: unknown): AccountsListResult {
  const record = asRecord(payload)
  const activeAccountId = readString(record?.activeAccountId)
  const data = Array.isArray(record?.accounts) ? record?.accounts : []
  return {
    activeAccountId,
    importedAccountId: readString(record?.importedAccountId) ?? undefined,
    accounts: data
      .map((entry) => normalizeAccountEntry(entry, activeAccountId))
      .filter((entry): entry is UiAccountEntry => entry !== null),
  }
}

export async function getAccounts(): Promise<AccountsListResult> {
  const response = await fetch('/codex-api/accounts')
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    throw new Error(getErrorMessageFromPayload(payload, 'Failed to load accounts'))
  }
  const envelope = asRecord(payload)
  return normalizeAccountsListResult(envelope?.data)
}

export async function refreshAccountsFromAuth(): Promise<AccountsListResult> {
  const response = await fetch('/codex-api/accounts/refresh', {
    method: 'POST',
  })
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    throw new Error(getErrorMessageFromPayload(payload, 'Failed to refresh accounts'))
  }
  const envelope = asRecord(payload)
  return normalizeAccountsListResult(envelope?.data)
}

export async function startCodexLogin(): Promise<string> {
  const response = await fetch('/codex-api/accounts/login/start', {
    method: 'POST',
  })
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    throw new Error(getErrorMessageFromPayload(payload, 'Failed to start Codex login'))
  }
  const envelope = asRecord(payload)
  const data = asRecord(envelope?.data)
  const loginUrl = readString(data?.loginUrl)
  if (!loginUrl) {
    throw new Error('Failed to start Codex login')
  }
  return loginUrl
}

export async function completeCodexLogin(callbackUrl: string): Promise<AccountsListResult> {
  const response = await fetch('/codex-api/accounts/login/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ callbackUrl }),
  })
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    throw new Error(getErrorMessageFromPayload(payload, 'Failed to complete Codex login'))
  }
  const envelope = asRecord(payload)
  return normalizeAccountsListResult(envelope?.data)
}

export async function switchAccount(accountId: string): Promise<UiAccountEntry> {
  const response = await fetch('/codex-api/accounts/switch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId }),
  })
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    throw new Error(getErrorMessageFromPayload(payload, 'Failed to switch account'))
  }
  const envelope = asRecord(payload)
  const data = asRecord(envelope?.data)
  const account = normalizeAccountEntry(data?.account, readString(data?.activeAccountId))
  if (!account) {
    throw new Error('Failed to switch account')
  }
  return account
}

export async function removeAccount(accountId: string): Promise<AccountsListResult> {
  const response = await fetch('/codex-api/accounts/remove', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountId }),
  })
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    throw new Error(getErrorMessageFromPayload(payload, 'Failed to remove account'))
  }
  const envelope = asRecord(payload)
  return normalizeAccountsListResult(envelope?.data)
}

export type ResumedThread = ThreadSnapshot & {
  historyExcluded: boolean
  model: string
  reasoningEffort: ReasoningEffort | ''
}

function readRunningTurnEffort(
  thread: Record<string, unknown> | null,
  turn: Record<string, unknown> | null | undefined,
): ReasoningEffort | '' {
  const settings = asRecord(asRecord(turn?.collaborationMode)?.settings)
  return normalizeReasoningEffort(thread?.activeTurnReasoningEffort)
    || normalizeReasoningEffort(turn?.reasoningEffort)
    || normalizeReasoningEffort(turn?.effort)
    || normalizeReasoningEffort(settings?.reasoning_effort)
    || normalizeReasoningEffort(thread?.reasoningEffort)
}

type GoalResumeSettings = {
  modelId: string
  reasoningEffort: ReasoningEffort | ''
  serviceTier?: ComposerServiceTier
  permissionOverrides?: ThreadPermissionOverrides
}

function goalResumeParams(settings: GoalResumeSettings): Record<string, unknown> {
  const { modelId, reasoningEffort, serviceTier, permissionOverrides } = settings
  const { approvalPolicy, approvalsReviewer, permissions, sandboxPolicy } = permissionOverrides ?? {}
  const params: Record<string, unknown> = {
    model: modelId.trim() || undefined, serviceTier, approvalPolicy, approvalsReviewer, permissions: permissions ?? undefined,
  }
  const config: Record<string, unknown> = {}
  if (reasoningEffort) config.model_reasoning_effort = reasoningEffort
  if (sandboxPolicy) {
    const unsupported = 'Cannot resume this goal with the selected permissions.'
    if (permissions) throw new Error(unsupported)
    if (sandboxPolicy.type === 'readOnly' && !sandboxPolicy.networkAccess) {
      params.sandbox = 'read-only'
    } else if (sandboxPolicy.type === 'dangerFullAccess') {
      params.sandbox = 'danger-full-access'
    } else if (sandboxPolicy.type === 'workspaceWrite') {
      params.sandbox = 'workspace-write'
      config.sandbox_workspace_write = {
        writable_roots: sandboxPolicy.writableRoots,
        network_access: sandboxPolicy.networkAccess,
        exclude_tmpdir_env_var: sandboxPolicy.excludeTmpdirEnvVar,
        exclude_slash_tmp: sandboxPolicy.excludeSlashTmp,
      }
    } else {
      throw new Error(unsupported)
    }
  }
  if (Object.keys(config).length) params.config = config
  return params
}

export async function resumeThread(threadId: string, settings?: GoalResumeSettings): Promise<ResumedThread> {
  const payload = await callRpc<ThreadResumeResponse>('thread/resume', {
    threadId,
    excludeTurns: true,
    persistExtendedHistory: true,
    ...(settings ? goalResumeParams(settings) : {}),
  })
  const threadRecord = asRecord(payload.thread)
  const activeTurnId = readActiveTurnIdFromResponse(payload)
  const activeTurnRecord = activeTurnId && Array.isArray(threadRecord?.turns)
    ? threadRecord.turns
      .map((turn) => asRecord(turn))
      .find((turn) => turn?.id === activeTurnId)
    : null
  return {
    model: normalizeThreadModelFromPayload(payload),
    reasoningEffort: normalizeReasoningEffort(asRecord(payload)?.reasoningEffort),
    ...threadSpeedSettings(payload, threadRecord),
    lastInterruptedTurnId: lastInterruptedTurnId(threadId, payload.thread),
    historyExcluded: true,
    messages: [],
    inProgress: readThreadInProgressFromResponse(payload),
    runtimeStatus: readThreadRuntimeStatus(payload.thread),
    activeTurnId,
    activeTurnReasoningEffort: activeTurnId ? readRunningTurnEffort(threadRecord, activeTurnRecord) : '',
    activeTurnStartedAtMs: activeTurnId
      ? readTimestampMs(
        threadRecord?.activeTurnStartedAtMs
        ?? activeTurnRecord?.startedAtMs
        ?? activeTurnRecord?.startedAt
        ?? activeTurnRecord?.started_at,
      )
      : null,
    activeTurnReasoningSummary: readActiveTurnReasoningSummary(payload, activeTurnId),
    hasMoreOlder: false,
    startTurnIndex: 0,
    turnIndexByTurnId: {},
  }
}

/** Thread ids currently loaded in the app-server runtime. */
export async function listLoadedThreads(): Promise<string[]> {
  const ids: string[] = []
  const cursors = new Set<string>()
  let cursor: string | null = null
  do {
    const page: { data: string[]; nextCursor: string | null } = await callRpc('thread/loaded/list', cursor ? { cursor } : {})
    if (!Array.isArray(page?.data) || page.data.some((id) => typeof id !== 'string' || !id.trim())) {
      throw new Error('Invalid thread/loaded/list response')
    }
    ids.push(...page.data)
    cursor = page.nextCursor
    if (cursor === null) break
    if (typeof cursor !== 'string' || !cursor || cursors.has(cursor)) throw new Error('Invalid thread/loaded/list cursor')
    cursors.add(cursor)
  } while (cursor)
  return ids
}

export async function archiveThread(threadId: string): Promise<void> {
  await callRpc('thread/archive', { threadId })
}

export async function unarchiveThread(threadId: string): Promise<void> {
  await callRpc('thread/unarchive', { threadId })
}

export type DeletedThreadSessionsResult = {
  deletedThreadIds: string[]
}

function normalizeDeletedThreadSessionsResult(payload: unknown): DeletedThreadSessionsResult {
  const envelope =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const data =
    envelope.data && typeof envelope.data === 'object' && !Array.isArray(envelope.data)
      ? (envelope.data as Record<string, unknown>)
      : {}
  const deletedThreadIds = Array.isArray(data.deletedThreadIds)
    ? data.deletedThreadIds.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []
  return { deletedThreadIds }
}

export async function deleteThreadSession(threadId: string): Promise<DeletedThreadSessionsResult> {
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId) throw new Error('threadId is required')
  await callRpc('thread/delete', { threadId: normalizedThreadId })
  return { deletedThreadIds: [normalizedThreadId] }
}

export async function deleteProjectSessions(cwd: string): Promise<DeletedThreadSessionsResult> {
  const params = new URLSearchParams({ cwd })
  const response = await fetch(`/codex-api/project-sessions?${params.toString()}`, {
    method: 'DELETE',
  })
  const payload = await response.json()
  if (!response.ok) {
    throw new Error(getErrorMessageFromPayload(payload, 'Failed to delete project sessions'))
  }
  return normalizeDeletedThreadSessionsResult(payload)
}

export async function renameThread(threadId: string, threadName: string): Promise<void> {
  await callRpc('thread/name/set', { threadId, name: threadName })
}

export async function revertThread(threadId: string, beforeTurnId: string): Promise<void> {
  const normalizedThreadId = threadId.trim()
  const normalizedTurnId = beforeTurnId.trim()
  if (!normalizedThreadId || !normalizedTurnId) {
    throw new Error('thread/revert requires threadId and beforeTurnId')
  }
  // Revert excludes this turn and every later turn. Its response contains
  // metadata with an intentionally empty turns array; callers retain the
  // known history prefix locally and refresh history separately. It does not
  // restore local files.
  await callRpc('thread/revert', { threadId: normalizedThreadId, beforeTurnId: normalizedTurnId })
}

export async function revertThreadFileChanges(threadId: string, turnId: string, cwd: string): Promise<{ reverted: number; errors: string[] }> {
  try {
    const response = await fetch('/codex-api/thread/revert-files', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadId, turnId, cwd }),
    })
    if (!response.ok) return { reverted: 0, errors: ['Server error'] }
    return (await response.json()) as { reverted: number; errors: string[] }
  } catch {
    return { reverted: 0, errors: ['Network error'] }
  }
}

export async function undoTurnFiles(threadId: string, turnId: string): Promise<{ revertedPaths: string[] }> {
  if (!threadId.trim() || !turnId.trim()) throw new Error('缺少会话或回合标识')

  const response = await callRpc<{ revertedPaths?: unknown }>('thread/undo-turn-files', {
    threadId: threadId.trim(), turnId: turnId.trim(),
  })
  const revertedPaths = response?.revertedPaths
  if (!Array.isArray(revertedPaths) || !revertedPaths.length || revertedPaths.some(path => typeof path !== 'string' || !path.trim())) {
    throw new Error('没有可撤销的文件改动')
  }
  return { revertedPaths }
}

export async function reapplyTurnFiles(threadId: string, turnId: string): Promise<{ reappliedPaths: string[] }> {
  if (!threadId.trim() || !turnId.trim()) throw new Error('缺少会话或回合标识')

  const response = await callRpc<{ reappliedPaths?: unknown }>('thread/reapply-turn-files', {
    threadId: threadId.trim(), turnId: turnId.trim(),
  })
  const reappliedPaths = response?.reappliedPaths
  if (!Array.isArray(reappliedPaths) || !reappliedPaths.length || reappliedPaths.some(path => typeof path !== 'string' || !path.trim())) {
    throw new Error('没有可恢复的文件改动')
  }
  return { reappliedPaths }
}

function normalizeThreadIdFromPayload(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const record = payload as Record<string, unknown>

  const thread = record.thread
  if (thread && typeof thread === 'object') {
    const threadId = (thread as Record<string, unknown>).id
    if (typeof threadId === 'string' && threadId.length > 0) {
      return threadId
    }
  }
  return ''
}

function normalizeThreadCwdFromPayload(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const record = payload as Record<string, unknown>

  const thread = record.thread
  if (thread && typeof thread === 'object') {
    const cwd = (thread as Record<string, unknown>).cwd
    if (typeof cwd === 'string' && cwd.length > 0) {
      return cwd
    }
  }
  return ''
}

function normalizeThreadModelFromPayload(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const model = (payload as Record<string, unknown>).model
  return typeof model === 'string' ? model.trim() : ''
}

export type StartedThread = {
  threadId: string
  model: string
  speedMode?: SpeedMode
}

export type ForkedThread = StartedThread & {
  historyExcluded: boolean
  cwd: string
  messages: UiMessage[]
}

export async function startThread(cwd?: string, model?: string, serviceTier?: ComposerServiceTier): Promise<StartedThread> {
  try {
    const params: Record<string, unknown> = {
      persistExtendedHistory: true,
    }
    if (typeof cwd === 'string' && cwd.trim().length > 0) {
      params.cwd = cwd.trim()
    }
    if (typeof model === 'string' && model.trim().length > 0) {
      params.model = model.trim()
    }
    if (serviceTier !== undefined) params.serviceTier = serviceTier
    const payload = await callRpc<ThreadStartResponse>('thread/start', params)
    const threadId = normalizeThreadIdFromPayload(payload)
    if (!threadId) {
      throw new Error('thread/start did not return a thread id')
    }
    return {
      threadId,
      model: normalizeThreadModelFromPayload(payload),
      ...threadSpeedSettings(payload, payload.thread),
    }
  } catch (error) {
    throw normalizeCodexApiError(error, 'Failed to start a new thread', 'thread/start')
  }
}

export async function forkThread(threadId: string, options?: { lastTurnId: string }): Promise<ForkedThread>
export async function forkThread(threadId: string, cwd: string | undefined, model: string | undefined): Promise<ForkedThread>
export async function forkThread(
  threadId: string,
  cwdOrOptions?: string | { lastTurnId: string },
  model?: string,
): Promise<ForkedThread> {
  try {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId) {
      throw new Error('thread/fork requires threadId')
    }
    const params: Record<string, unknown> = {
      threadId: normalizedThreadId,
      excludeTurns: true,
    }
    if (typeof cwdOrOptions === 'object' && cwdOrOptions?.lastTurnId.trim()) {
      params.lastTurnId = cwdOrOptions.lastTurnId.trim()
    }
    if (typeof cwdOrOptions === 'string' && cwdOrOptions.trim().length > 0) {
      params.cwd = cwdOrOptions.trim()
    }
    if (typeof model === 'string' && model.trim().length > 0) {
      params.model = model.trim()
    }
    const payload = await callRpc<ThreadForkResponse>('thread/fork', params)
    const nextThreadId = normalizeThreadIdFromPayload(payload)
    if (!nextThreadId) {
      throw new Error('thread/fork did not return a thread id')
    }
    return {
      threadId: nextThreadId,
      cwd: normalizeThreadCwdFromPayload(payload),
      model: normalizeThreadModelFromPayload(payload),
      ...threadSpeedSettings(payload, payload.thread),
      historyExcluded: true,
      messages: [],
    }
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to fork thread ${threadId}`, 'thread/fork')
  }
}

export type FileAttachmentParam = { label: string; path: string; fsPath: string }

function extractLocalImagePathFromUrl(value: string): string | null {
  if (!value) return null
  try {
    const parsed = new URL(value, 'http://localhost')
    if (parsed.pathname !== '/codex-local-image') return null
    const path = parsed.searchParams.get('path')?.trim() ?? ''
    return path.length > 0 ? path : null
  } catch {
    return null
  }
}

function buildTextWithAttachments(
  prompt: string,
  files: FileAttachmentParam[],
): string {
  if (files.length === 0) return prompt
  let prefix = '# Files mentioned by the user:\n'
  for (const f of files) {
    prefix += `\n## ${f.label}: ${f.path}\n`
  }
  return `${prefix}\n## My request for Codex:\n\n${prompt}\n`
}

function fileNameFromPath(pathValue: string): string {
  const normalized = pathValue.replace(/\\/g, '/')
  const segments = normalized.split('/').filter(Boolean)
  return segments.at(-1) ?? normalized
}

async function resolveCollaborationModeSettings(
  mode: CollaborationModeKind,
  model?: string,
  effort?: ReasoningEffort | '',
): Promise<ResolvedCollaborationModeSettings> {
  const explicitModel = model?.trim() ?? ''
  if (explicitModel) {
    return {
      model: explicitModel,
      reasoningEffort: normalizeReasoningEffort(effort) || null,
    }
  }

  let currentConfig: CurrentModelConfig | null = null
  try {
    currentConfig = await getCurrentModelConfig()
  } catch {
    currentConfig = null
  }

  const configuredModel = currentConfig?.model.trim() ?? ''
  if (configuredModel) {
    return {
      model: configuredModel,
      reasoningEffort: normalizeReasoningEffort(effort ?? currentConfig?.reasoningEffort) || null,
    }
  }

  let availableModelIds: string[] = []
  try {
    availableModelIds = await getAvailableModelIds()
  } catch {
    availableModelIds = []
  }

  const fallbackModel = availableModelIds.find((candidate) => candidate.trim().length > 0)?.trim() ?? ''
  if (fallbackModel) {
    return {
      model: fallbackModel,
      reasoningEffort: normalizeReasoningEffort(effort ?? currentConfig?.reasoningEffort) || null,
    }
  }

  throw new Error(`${mode === 'plan' ? 'Plan' : 'Default'} mode requires an available model. Wait for models to load and try again.`)
}

async function threadRunSettings(
  model?: string,
  effort?: ReasoningEffort | '',
  collaborationMode?: CollaborationModeKind,
  overrides?: ThreadPermissionOverrides & { serviceTier?: ComposerServiceTier },
): Promise<Record<string, unknown>> {
  const params: Record<string, unknown> = { ...overrides }
  if (params.permissions === null) delete params.permissions
  const normalizedModel = model?.trim() ?? ''
  if (normalizedModel) params.model = normalizedModel
  const normalizedEffort = normalizeReasoningEffort(effort)
  if (effort === '') params.effort = null
  else if (normalizedEffort) params.effort = normalizedEffort
  if (collaborationMode) {
    const settings = await resolveCollaborationModeSettings(collaborationMode, normalizedModel, effort)
    params.collaborationMode = {
      mode: collaborationMode,
      settings: {
        model: settings.model,
        reasoning_effort: settings.reasoningEffort,
        developer_instructions: null,
      },
    }
  }
  return params
}

export type ThreadRunSettings = {
  modelId: string
  reasoningEffort?: ReasoningEffort | ''
  serviceTier?: ComposerServiceTier
  collaborationMode?: CollaborationModeKind
}

export type TurnRunSettings = {
  modelId: string
  reasoningEffort?: ReasoningEffort | ''
  serviceTier?: ComposerServiceTier
}

async function buildRunSettingsParams(settings: ThreadRunSettings | TurnRunSettings): Promise<Record<string, unknown>> {
  const serviceTier = settings.serviceTier
  const overrides = serviceTier === undefined ? undefined : { serviceTier }
  const collaborationMode = 'collaborationMode' in settings ? settings.collaborationMode : undefined
  return threadRunSettings(settings.modelId, settings.reasoningEffort, collaborationMode, overrides)
}

export async function updateThreadRunSettings(threadId: string, settings: ThreadRunSettings): Promise<void> {
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId || !settings.modelId.trim()) throw new Error('thread/settings/update requires threadId and modelId')
  const params = await buildRunSettingsParams(settings)
  await callRpc('thread/settings/update', { threadId: normalizedThreadId, ...params })
}

export { isStepModelSwitchingEnabled } from './turnSettings'

export async function updateTurnRunSettings(threadId: string, turnId: string, settings: TurnRunSettings): Promise<void> {
  const normalizedThreadId = threadId.trim()
  const normalizedTurnId = turnId.trim()
  if (!normalizedThreadId || !normalizedTurnId || !settings.modelId.trim()) {
    throw new Error('turn/settings/update requires threadId, turnId and modelId')
  }
  const params = await buildRunSettingsParams(settings)
  const response = await callRpc<{ status?: unknown }>('turn/settings/update', {
    threadId: normalizedThreadId,
    turnId: normalizedTurnId,
    ...params,
  })
  if (response?.status === 'targetUnavailable') {
    throw new CodexApiError('turn/settings/update targetUnavailable', {
      code: 'invalid_response',
      method: 'turn/settings/update',
    })
  }
  if (response?.status !== 'applied') {
    throw new CodexApiError('Invalid turn/settings/update response', {
      code: 'invalid_response',
      method: 'turn/settings/update',
    })
  }
}

export async function updateThreadGoalSettings(
  threadId: string,
  model: string,
  effort: ReasoningEffort | undefined,
  overrides: ThreadPermissionOverrides & { serviceTier?: ComposerServiceTier },
): Promise<void> {
  const settings = await threadRunSettings(model, effort, 'default', overrides)
  await callRpc('thread/settings/update', { threadId, ...settings })
}

type ThreadTurnInput = {
  text: string
  imageUrls?: string[]
  imageFiles?: HistoryImageFile[]
  skills?: Array<{ name: string; path: string }>
  fileAttachments?: FileAttachmentParam[]
}

// The checked-in UserInput schema predates stored image IDs on turn/start and turn/steer.
type TurnContent = UserInput | { type: 'image'; fileId: string }

function buildThreadTurnInput({ text, imageUrls = [], imageFiles = [], skills = [], fileAttachments = [] }: ThreadTurnInput) {
  const byPath = new Map<string, FileAttachmentParam>()
  for (const { label, path, fsPath } of fileAttachments) {
    if (!byPath.has(fsPath)) byPath.set(fsPath, { label, path, fsPath })
  }
  const input: TurnContent[] = []
  for (const value of imageUrls) {
    const url = value.trim()
    if (!url) continue
    const path = extractLocalImagePathFromUrl(url)
    if (path) {
      if (!byPath.has(path)) byPath.set(path, { label: fileNameFromPath(path), path, fsPath: path })
      input.push({ type: 'localImage', path })
    } else {
      input.push({ type: 'image', url })
    }
  }
  // File positions count selected images only, before skill and text blocks.
  let previousIndex = -1
  for (const { index, fileId } of [...imageFiles].sort((a, b) => a.index - b.index)) {
    if (!Number.isInteger(index) || index <= previousIndex || index > input.length || !readString(fileId)?.trim()) {
      throw new Error('Invalid saved image attachment')
    }
    input.splice(index, 0, { type: 'image', fileId })
    previousIndex = index
  }
  for (const { name, path } of skills) input.push({ type: 'skill', name, path })
  const attachments = [...byPath.values()]
  // turn/steer has no separate attachments field. Keep file references in the
  // text for both paths so a steered message round-trips through history too.
  input.unshift({ type: 'text', text: buildTextWithAttachments(text, attachments), text_elements: [] })
  return { input, attachments }
}

export async function startThreadTurn(
  threadId: string,
  text: string,
  imageUrls: string[] = [],
  model?: string,
  effort?: ReasoningEffort,
  skills?: Array<{ name: string; path: string }>,
  fileAttachments: FileAttachmentParam[] = [],
  collaborationMode?: CollaborationModeKind,
  overrides?: ThreadPermissionOverrides & { serviceTier?: ComposerServiceTier; imageFiles?: HistoryImageFile[] },
): Promise<string> {
  try {
    const { imageFiles, ...settings } = overrides ?? {}
    const { input, attachments } = buildThreadTurnInput({ text, imageUrls, imageFiles, skills, fileAttachments })
    const params: Record<string, unknown> = {
      threadId,
      input,
      ...await threadRunSettings(model, effort, collaborationMode, settings),
    }
    if (attachments.length > 0) params.attachments = attachments
    const payload = await callRpc<{ turn?: Turn }>('turn/start', params)
    return typeof payload?.turn?.id === 'string' ? payload.turn.id.trim() : ''
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to start turn for thread ${threadId}`, 'turn/start')
  }
}

export async function steerThreadTurn(
  threadId: string,
  expectedTurnId: string,
  message: ThreadTurnInput & { clientUserMessageId?: string },
  queueId?: string,
): Promise<string> {
  const method = queueId === undefined ? 'turn/steer' : 'codes/queue/steer'
  if (!threadId.trim() || !expectedTurnId.trim()) throw new Error(method + ' requires threadId and expectedTurnId')
  if (queueId !== undefined && !queueId.trim()) throw new Error(method + ' requires queueId')
  const clientUserMessageId = message.clientUserMessageId?.trim()
  const params: Omit<TurnSteerParams, 'input'> & { input: TurnContent[] } = {
    threadId: threadId.trim(),
    expectedTurnId: expectedTurnId.trim(),
    ...(clientUserMessageId ? { clientUserMessageId } : {}),
    input: buildThreadTurnInput(message).input,
  }
  const result = await callRpc<TurnSteerResponse>(method, queueId === undefined ? params : { ...params, queueId: queueId.trim() })
  if (result?.turnId !== params.expectedTurnId) {
    throw new CodexApiError('Invalid ' + method + ' response: unexpected turnId', { code: 'invalid_response', method })
  }
  return result.turnId
}

export async function interruptThreadTurn(threadId: string, turnId?: string): Promise<void> {
  const normalizedThreadId = threadId.trim()
  const normalizedTurnId = turnId?.trim() || ''
  if (!normalizedThreadId) return

  try {
    if (!normalizedTurnId) {
      throw new Error('turn/interrupt requires turnId')
    }
    await callRpc('turn/interrupt', { threadId: normalizedThreadId, turnId: normalizedTurnId })
  } catch (error) {
    throw normalizeCodexApiError(error, `Failed to interrupt turn for thread ${normalizedThreadId}`, 'turn/interrupt')
  }
}

/** Ask app-server to compact the selected thread's background context. */
export async function compactThread(threadId: string): Promise<void> {
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId) throw new Error('threadId is required')
  await callRpc('thread/compact/start', { threadId: normalizedThreadId })
}

export type CodexAutomation = {
  id: string
  name: string
  prompt: string
  instructions: string
  schedule: string
  status: 'active' | 'paused'
  targetThreadId: string | null
  cwds: string[]
  createdAtIso: string
  updatedAtIso: string
  lastRunAtIso?: string | null
  lastRunCwds?: string[]
  path: string
}

type AutomationCollectionResponse = { data?: Record<string, CodexAutomation[]>; automations?: Record<string, CodexAutomation[]> }

function readAutomationCollection(payload: unknown): Record<string, CodexAutomation[]> {
  const record = payload && typeof payload === 'object' ? payload as AutomationCollectionResponse : {}
  return record.data ?? record.automations ?? {}
}

export async function listThreadAutomations(): Promise<Record<string, CodexAutomation[]>> {
  const response = await fetch('/codex-api/thread-automations')
  const payload = await response.json() as unknown
  if (!response.ok) throw new Error(getErrorMessageFromPayload(payload, 'Failed to load thread automations'))
  return readAutomationCollection(payload)
}

export async function listProjectAutomations(): Promise<Record<string, CodexAutomation[]>> {
  const response = await fetch('/codex-api/project-automations')
  const payload = await response.json() as unknown
  if (!response.ok) throw new Error(getErrorMessageFromPayload(payload, 'Failed to load project automations'))
  return readAutomationCollection(payload)
}

export async function saveThreadAutomation(input: Partial<CodexAutomation> & { threadId: string; name: string; instructions?: string; prompt?: string }): Promise<CodexAutomation> {
  const response = await fetch('/codex-api/thread-automation', {
    method: input.id ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const payload = await response.json() as { data?: CodexAutomation; automation?: CodexAutomation; error?: string }
  if (!response.ok) throw new Error(payload.error || 'Failed to save thread automation')
  const value = payload.data ?? payload.automation
  if (!value) throw new Error('Invalid automation response')
  return value
}

export async function saveProjectAutomation(input: Partial<CodexAutomation> & { cwd: string; cwds?: string[]; name: string; instructions?: string; prompt?: string }): Promise<CodexAutomation> {
  const response = await fetch('/codex-api/project-automation', {
    method: input.id ? 'PUT' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...input, cwds: input.cwds?.length ? input.cwds : [input.cwd] }),
  })
  const payload = await response.json() as { data?: CodexAutomation; automation?: CodexAutomation; error?: string }
  if (!response.ok) throw new Error(payload.error || 'Failed to save project automation')
  const value = payload.data ?? payload.automation
  if (!value) throw new Error('Invalid automation response')
  return value
}

export async function runThreadAutomation(threadId: string, automationId: string): Promise<void> {
  const response = await fetch('/codex-api/thread-automation/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ threadId, automationId }),
  })
  const payload = await response.json() as unknown
  if (!response.ok) throw new Error(getErrorMessageFromPayload(payload, 'Failed to run automation'))
}

export async function runProjectAutomation(cwd: string, automationId: string): Promise<{ queuedThreadIds: string[] }> {
  const response = await fetch('/codex-api/project-automation/run', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd, automationId }),
  })
  const payload = await response.json() as { queuedThreadIds?: unknown; error?: string }
  if (!response.ok) throw new Error(getErrorMessageFromPayload(payload, 'Failed to run project automation'))
  return { queuedThreadIds: Array.isArray(payload.queuedThreadIds) ? payload.queuedThreadIds.filter((value): value is string => typeof value === 'string') : [] }
}

export async function deleteThreadAutomation(threadId: string, automationId: string): Promise<void> {
  const response = await fetch('/codex-api/thread-automation', {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ threadId, automationId }),
  })
  const payload = await response.json() as unknown
  if (!response.ok) throw new Error(getErrorMessageFromPayload(payload, 'Failed to delete automation'))
}

export async function deleteProjectAutomation(cwd: string, automationId: string): Promise<void> {
  const response = await fetch('/codex-api/project-automation', {
    method: 'DELETE', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd, automationId }),
  })
  const payload = await response.json() as unknown
  if (!response.ok) throw new Error(getErrorMessageFromPayload(payload, 'Failed to delete project automation'))
}

export async function setDefaultModel(model: string): Promise<void> {
  await callRpc('setDefaultModel', { model })
}

export async function setCodexSpeedMode(mode: SpeedMode): Promise<void> {
  await callRpc('config/batchWrite', {
    edits: [{ keyPath: 'service_tier', value: mode === 'fast' ? 'fast' : 'default', mergeStrategy: 'upsert' }],
    filePath: null,
    expectedVersion: null,
    reloadUserConfig: true,
  })
}

async function getDiscoveredModelIds(options: { includeProviderModels?: boolean; requireProviderModels?: boolean } = {}): Promise<string[]> {
  const payload = await callRpc<ModelListResponse>('model/list', {})
  const ids: string[] = []
  for (const row of payload.data) {
    const candidate = row.id || row.model
    if (!candidate || ids.includes(candidate)) continue
    ids.push(candidate)
  }

  if (options.includeProviderModels === false) {
    return ids
  }

  let sawProviderModels = false
  try {
    const response = await fetch('/codex-api/provider-models', {
      signal: AbortSignal.timeout(PROVIDER_MODELS_FETCH_TIMEOUT_MS),
    })
    let providerPayload: (ProviderModelsResponse & { exclusive?: boolean }) | null = null
    try {
      providerPayload = await response.json() as ProviderModelsResponse & { exclusive?: boolean }
    } catch {
      providerPayload = null
    }

    if (response.ok && Array.isArray(providerPayload?.data)) {
      sawProviderModels = true
      if (providerPayload.exclusive) {
        return providerPayload.data.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
      }
      for (const candidate of providerPayload.data) {
        if (typeof candidate !== 'string') continue
        const normalized = candidate.trim()
        if (!normalized || ids.includes(normalized)) continue
        ids.push(normalized)
      }
    }
  } catch {
    // Keep Codex usable when the provider-models endpoint is unavailable.
  }

  if (options.requireProviderModels && !sawProviderModels) {
    return []
  }

  return ids
}

export async function getEffectiveModelCatalog(): Promise<ModelCatalogResult> {
  const response = await fetch('/codex-api/model-catalog')
  const payload = await readJsonResponse(response)
  if (!response.ok) {
    throw new Error(getErrorMessageFromPayload(payload, 'Failed to load model catalog'))
  }
  return normalizeModelCatalogResult(payload)
}

export async function saveModelCatalogConfig(configText: string): Promise<ModelCatalogResult> {
  const response = await fetch('/codex-api/model-catalog', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ configText }),
  })
  const payload = await readJsonResponse(response)
  if (!response.ok) {
    throw new Error(getErrorMessageFromPayload(payload, 'Failed to save model catalog config'))
  }
  return normalizeModelCatalogResult(payload)
}

export async function restartCodexCli(): Promise<void> {
  await rpcCall('codes/appServer/restart')
}

export async function getAvailableModelIds(options: { includeProviderModels?: boolean; requireProviderModels?: boolean } = {}): Promise<string[]> {
  if (options.includeProviderModels === undefined && options.requireProviderModels !== true) {
    try {
      const catalog = await getEffectiveModelCatalog()
      const ids = catalog.options.filter((option) => option.isSelectable).map((option) => option.id)
      if (ids.length > 0) return ids
    } catch {
      // 本地模型目录接口不可用时回退到旧发现路径。
    }
  }
  return getDiscoveredModelIds(options)
}

export async function getCurrentModelConfig(): Promise<CurrentModelConfig> {
  const payload = await callRpc<ConfigReadResponse>('config/read', {})
  const model = payload.config.model ?? ''
  const providerId = typeof payload.config.model_provider === 'string' ? payload.config.model_provider : ''
  const reasoningEffort = normalizeReasoningEffort(payload.config.model_reasoning_effort)
  const speedMode = normalizeSpeedMode(payload.config.service_tier)
  return { model, providerId, reasoningEffort, speedMode }
}

/**
 * Web search modes are part of the app-server config schema. A null value
 * means that the user config does not override Codex's default.
 */
export type { WebSearchMode } from './appServerDtos'

function normalizeWebSearchMode(value: unknown): WebSearchMode | null {
  return value === 'disabled' || value === 'cached' || value === 'live' ? value : null
}

export async function getWebSearchMode(cwd?: string): Promise<WebSearchMode | null> {
  const normalizedCwd = cwd?.trim() ?? ''
  const params: ConfigReadParams = {
    cwd: normalizedCwd || null,
    includeLayers: false,
  }
  const payload = await callRpc<ConfigReadResponse>('config/read', params)
  return normalizeWebSearchMode(payload.config?.web_search)
}

export async function setWebSearchMode(mode: WebSearchMode | null): Promise<ConfigWriteResponse> {
  const normalizedMode = mode === null ? null : normalizeWebSearchMode(mode)
  if (mode !== null && normalizedMode === null) {
    throw new Error('Invalid web search mode')
  }
  const params: ConfigValueWriteParams = {
    keyPath: 'web_search',
    value: normalizedMode,
    mergeStrategy: normalizedMode === null ? 'replace' : 'upsert',
    filePath: null,
    expectedVersion: null,
  }
  return callRpc<ConfigWriteResponse>('config/value/write', params)
}

function normalizeDirectoryMcpServer(value: unknown): DirectoryMcpServerStatus | null {
  const record = asRecord(value)
  if (!record) return null
  const name = readString(record.name)
  if (!name) return null
  const toolsRecord = asRecord(record.tools) ?? {}
  const tools = Object.entries(toolsRecord).map(([fallbackName, raw]) => {
    const tool = asRecord(raw)
    return {
      name: readString(tool?.name) ?? fallbackName,
      title: readString(tool?.title) ?? '',
      description: readString(tool?.description) ?? '',
    }
  })
  const resources = Array.isArray(record.resources)
    ? record.resources.map((raw) => {
      const resource = asRecord(raw)
      return {
        name: readString(resource?.name) ?? '',
        title: readString(resource?.title) ?? '',
        uri: readString(resource?.uri) ?? '',
        description: readString(resource?.description) ?? '',
      }
    }).filter((resource) => resource.name || resource.uri)
    : []
  const rawResourceTemplates = record.resourceTemplates ?? record.resource_templates
  const resourceTemplates = Array.isArray(rawResourceTemplates)
    ? rawResourceTemplates.map((raw: unknown) => {
      const template = asRecord(raw)
      return {
        name: readString(template?.name) ?? '',
        title: readString(template?.title) ?? '',
        uriTemplate: readString(template?.uriTemplate ?? template?.uri_template) ?? '',
        description: readString(template?.description) ?? '',
      }
    }).filter((template) => template.name || template.uriTemplate)
    : []

  return {
    name,
    authStatus: readString(record.authStatus ?? record.auth_status) ?? 'unsupported',
    tools,
    resources,
    resourceTemplates,
  }
}

export async function listDirectoryMcpServers(): Promise<DirectoryMcpServerStatus[]> {
  const servers: DirectoryMcpServerStatus[] = []
  let cursor: string | null = null
  do {
    const params: Record<string, unknown> = {}
    if (cursor) params.cursor = cursor
    const payload = await callRpc<{ data?: unknown[]; nextCursor?: string | null; next_cursor?: string | null }>('mcpServerStatus/list', params)
    for (const item of payload.data ?? []) {
      const server = normalizeDirectoryMcpServer(item)
      if (server) servers.push(server)
    }
    cursor = readString(payload.nextCursor ?? payload.next_cursor)
  } while (cursor)
  return servers
}

export async function reloadDirectoryMcpServers(): Promise<void> {
  await callRpc('config/mcpServer/reload', {})
}

export async function startDirectoryMcpLogin(name: string): Promise<DirectoryMcpLoginResult> {
  const payload = await callRpc<{ authorizationUrl?: string; authorization_url?: string }>('mcpServer/oauth/login', { name })
  return {
    authorizationUrl: readString(payload.authorizationUrl ?? payload.authorization_url) ?? '',
  }
}

export async function getAccountRateLimitsResponse(): Promise<GetAccountRateLimitsResponse> {
  return await callRpc<GetAccountRateLimitsResponse>('account/rateLimits/read')
}

function normalizeCollaborationModeLabel(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  return trimmed
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (segment) => segment.toUpperCase())
}

export async function getAvailableCollaborationModes(): Promise<CollaborationModeOption[]> {
  try {
    const payload = await callRpc<CollaborationModeListResponse>('collaborationMode/list', {})
    const seen = new Set<CollaborationModeKind>()
    const normalized: CollaborationModeOption[] = []

    for (const row of payload.data) {
      const mode = row.mode
      if (mode !== 'default' && mode !== 'plan') continue
      if (seen.has(mode)) continue
      seen.add(mode)
      normalized.push({
        value: mode,
        label: normalizeCollaborationModeLabel(row.name || mode) || (mode === 'plan' ? 'Plan' : 'Default'),
      })
    }

    if (normalized.length > 0) {
      for (const fallback of DEFAULT_COLLABORATION_MODE_OPTIONS) {
        if (!seen.has(fallback.value)) {
          normalized.push(fallback)
        }
      }
      return normalized.sort((first, second) => (
        first.value === second.value ? 0 : first.value === 'default' ? -1 : 1
      ))
    }
  } catch {
    // Fall back to static options when the app-server does not expose presets.
  }

  return DEFAULT_COLLABORATION_MODE_OPTIONS
}

function normalizeWorkspaceRootsState(payload: unknown): WorkspaceRootsState {
  const record = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {}

  const normalizeArray = (value: unknown): string[] => {
    if (!Array.isArray(value)) return []
    const next: string[] = []
    for (const item of value) {
      if (typeof item === 'string' && item.length > 0 && !next.includes(item)) {
        next.push(item)
      }
    }
    return next
  }

  const labelsRaw = record.labels
  const labels: Record<string, string> = {}
  if (labelsRaw && typeof labelsRaw === 'object' && !Array.isArray(labelsRaw)) {
    for (const [key, value] of Object.entries(labelsRaw as Record<string, unknown>)) {
      const normalizedKey = typeof key === 'string' ? normalizePathForUi(key) : ''
      if (normalizedKey.length > 0 && typeof value === 'string') {
        labels[normalizedKey] = value
      }
    }
  }

  const rootRealPaths: Record<string, string | null> = {}
  if (record.rootRealPaths && typeof record.rootRealPaths === 'object' && !Array.isArray(record.rootRealPaths)) {
    for (const [key, value] of Object.entries(record.rootRealPaths)) {
      const root = normalizePathForUi(key)
      if (!root) continue
      if (value === null) rootRealPaths[root] = null
      else if (typeof value === 'string' && value.trim()) rootRealPaths[root] = normalizePathForUi(value)
    }
  }

  return {
    order: normalizeArray(record.order).map((value) => normalizePathForUi(value)),
    rootRealPaths,
    labels,
    active: normalizeArray(record.active).map((value) => normalizePathForUi(value)),
    projectOrder: normalizeArray(record.projectOrder).map((value) => normalizePathForUi(value)),
    remoteProjects: Array.isArray(record.remoteProjects)
      ? record.remoteProjects.flatMap((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return []
        const remote = item as Record<string, unknown>
        const id = typeof remote.id === 'string' ? remote.id.trim() : ''
        if (!id) return []
        return [{
          id,
          hostId: typeof remote.hostId === 'string' ? remote.hostId.trim() : '',
          remotePath: typeof remote.remotePath === 'string' ? normalizePathForUi(remote.remotePath) : '',
          label: typeof remote.label === 'string' ? remote.label.trim() : '',
        }]
      })
      : [],
  }
}

function normalizeStoredQueuedMessage(value: unknown): StoredQueuedMessage | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const id = typeof record.id === 'string' ? record.id.trim() : ''
  if (!id) return null
  const permissionOverrides = normalizeQueuedPermissionOverrides(record.permissionOverrides)

  const imageUrls = Array.isArray(record.imageUrls)
    ? record.imageUrls.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : []
  const skills = Array.isArray(record.skills)
    ? record.skills.flatMap((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return []
      const itemRecord = item as Record<string, unknown>
      const name = typeof itemRecord.name === 'string' ? itemRecord.name.trim() : ''
      const path = typeof itemRecord.path === 'string' ? itemRecord.path.trim() : ''
      return name && path ? [{ name, path }] : []
    })
    : []
  const fileAttachments = Array.isArray(record.fileAttachments)
    ? record.fileAttachments.flatMap((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return []
      const itemRecord = item as Record<string, unknown>
      const label = typeof itemRecord.label === 'string' ? itemRecord.label.trim() : ''
      const path = typeof itemRecord.path === 'string' ? itemRecord.path.trim() : ''
      const fsPath = typeof itemRecord.fsPath === 'string' ? itemRecord.fsPath.trim() : ''
      return label && path && fsPath ? [{ label, path, fsPath }] : []
    })
    : []

  return {
    id,
    text: typeof record.text === 'string' ? record.text : '',
    imageUrls,
    skills,
    fileAttachments,
    ...(typeof record.modelId === 'string' ? { modelId: record.modelId.trim() } : {}),
    ...(typeof record.reasoningEffort === 'string' ? { reasoningEffort: normalizeReasoningEffort(record.reasoningEffort) } : {}),
    ...(record.serviceTier === 'fast' || record.serviceTier === null ? { serviceTier: record.serviceTier } : {}),
    ...(permissionOverrides ? { permissionOverrides } : {}),
    collaborationMode: record.collaborationMode === 'plan' ? 'plan' : 'default',
  }
}

function normalizeThreadQueueState(value: unknown): ThreadQueueState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const state: ThreadQueueState = {}
  for (const [threadId, rawMessages] of Object.entries(value as Record<string, unknown>)) {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId || !Array.isArray(rawMessages)) continue
    const messages = rawMessages.flatMap((item) => {
      const message = normalizeStoredQueuedMessage(item)
      return message ? [message] : []
    })
    if (messages.length > 0) {
      state[normalizedThreadId] = messages
    }
  }
  return state
}

export async function getWorkspaceRootsState(): Promise<WorkspaceRootsState> {
  workspaceRootsStatePromise ??= fetchWorkspaceRootsState()
  const request = workspaceRootsStatePromise
  try {
    return cloneWorkspaceRootsState(await request)
  } catch (error) {
    if (workspaceRootsStatePromise === request) invalidateWorkspaceRootsStateCache()
    throw error
  }
}

async function fetchWorkspaceRootsState(): Promise<WorkspaceRootsState> {
  const response = await fetch('/codex-api/workspace-roots-state')
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    throw new Error('Failed to load workspace roots state')
  }
  const envelope =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  return normalizeWorkspaceRootsState(envelope.data)
}

function cloneWorkspaceRootsState(state: WorkspaceRootsState): WorkspaceRootsState {
  return {
    order: [...state.order],
    rootRealPaths: { ...state.rootRealPaths },
    labels: { ...state.labels },
    active: [...state.active],
    projectOrder: [...state.projectOrder],
    remoteProjects: state.remoteProjects?.map((item) => ({ ...item })) ?? [],
  }
}

function invalidateWorkspaceRootsStateCache(): void {
  workspaceRootsStatePromise = null
}

export async function getThreadQueueState(): Promise<ThreadQueueState> {
  const response = await fetch('/codex-api/thread-queue-state')
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    throw new Error('Failed to load thread queue state')
  }
  const envelope =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  return normalizeThreadQueueState(envelope.data)
}

async function updateQueue(method: 'codes/queue/add' | 'codes/queue/reorder', params: object): Promise<void> {
  const result = await callRpc<{ ok?: boolean }>(method, params)
  if (result?.ok !== true) {
    throw new CodexApiError('Invalid ' + method + ' response', { code: 'invalid_response', method })
  }
}

export async function addQueuedThreadMessage(
  threadId: string,
  message: StoredQueuedMessage,
  index?: number,
): Promise<void> {
  const normalizedThreadId = threadId.trim()
  const normalized = normalizeStoredQueuedMessage(message)
  if (!normalizedThreadId || !normalized) throw new Error('codes/queue/add requires threadId and message')
  if (index !== undefined && (!Number.isSafeInteger(index) || index < 0)) throw new Error('Invalid queue index')
  // Ordinary sends append to the server's current tail, even when this tab is out of date.
  await updateQueue('codes/queue/add', { threadId: normalizedThreadId, message: normalized, ...(index === undefined ? {} : { index }) })
}

export async function reorderQueuedThreadMessage(
  threadId: string,
  queueId: string,
  targetId: string,
): Promise<void> {
  const normalizedThreadId = threadId.trim()
  const normalizedQueueId = queueId.trim()
  const normalizedTargetId = targetId.trim()
  if (!normalizedThreadId || !normalizedQueueId || !normalizedTargetId) {
    throw new Error('codes/queue/reorder requires threadId, queueId and targetId')
  }
  await updateQueue('codes/queue/reorder', {
    threadId: normalizedThreadId,
    queueId: normalizedQueueId,
    targetId: normalizedTargetId,
  })
}

/** Remove one queued message and return the server's authoritative payload/index. */
export async function removeQueuedThreadMessage(threadId: string, queueId: string): Promise<ThreadQueueRemoval> {
  const normalizedThreadId = threadId.trim()
  const normalizedQueueId = queueId.trim()
  if (!normalizedThreadId || !normalizedQueueId) {
    throw new Error('codes/queue/remove requires threadId and queueId')
  }
  const result = await callRpc<{ message?: unknown; index?: unknown }>('codes/queue/remove', {
    threadId: normalizedThreadId,
    queueId: normalizedQueueId,
  })
  const message = normalizeStoredQueuedMessage(result?.message)
  const index = result?.index
  if (!message || message.id !== normalizedQueueId || typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
    throw new CodexApiError('Invalid codes/queue/remove response', { code: 'invalid_response', method: 'codes/queue/remove' })
  }
  return { message, index }
}

export async function createWorktree(sourceCwd: string, baseBranch?: string): Promise<WorktreeCreateResult> {
  const normalizedBaseBranch = (baseBranch ?? '').trim()
  const response = await fetch('/codex-api/worktree/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sourceCwd,
      baseBranch: normalizedBaseBranch || undefined,
    }),
  })
  const payload = (await response.json()) as { data?: WorktreeCreateResult; error?: string }
  if (!response.ok || !payload.data) {
    throw new Error(payload.error || 'Failed to create worktree')
  }
  return {
    ...payload.data,
    cwd: normalizePathForUi(payload.data.cwd),
    gitRoot: normalizePathForUi(payload.data.gitRoot),
  }
}

export async function createPermanentWorktree(sourceCwd: string, worktreeName: string): Promise<WorktreeCreateResult> {
  const response = await fetch('/codex-api/worktree/create-permanent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sourceCwd,
      worktreeName,
    }),
  })
  const payload = (await response.json()) as { data?: WorktreeCreateResult; error?: string }
  if (!response.ok || !payload.data) {
    throw new Error(payload.error || 'Failed to create worktree')
  }
  return {
    ...payload.data,
    cwd: normalizePathForUi(payload.data.cwd),
    gitRoot: normalizePathForUi(payload.data.gitRoot),
  }
}

export async function getWorktreeBranchOptions(sourceCwd: string): Promise<WorktreeBranchOption[]> {
  const normalizedSourceCwd = sourceCwd.trim()
  if (!normalizedSourceCwd) return []
  const query = new URLSearchParams({ sourceCwd: normalizedSourceCwd })
  const response = await fetch(`/codex-api/worktree/branches?${query.toString()}`)
  const payload = (await response.json()) as { data?: unknown; error?: string }
  if (!response.ok) {
    throw new Error(payload.error || 'Failed to load branches')
  }
  const rawList = Array.isArray(payload.data) ? payload.data : []
  const options: WorktreeBranchOption[] = []
  const seen = new Set<string>()
  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    const value = typeof record.value === 'string' ? record.value.trim() : ''
    const label = typeof record.label === 'string' ? record.label.trim() : ''
    if (!value || seen.has(value)) continue
    seen.add(value)
    options.push({
      value,
      label: label || value,
    })
  }
  return options
}

export async function getGitBranchState(cwd: string): Promise<GitBranchState> {
  const normalizedCwd = cwd.trim()
  if (!normalizedCwd) {
    return { currentBranch: null, headSha: null, headSubject: null, headDate: null, detached: false, dirty: false, gitRoot: '', options: [] }
  }
  const query = new URLSearchParams({ cwd: normalizedCwd })
  const response = await fetch(`/codex-api/git/branches?${query.toString()}`)
  const payload = (await response.json()) as { data?: unknown; error?: string }
  if (!response.ok) {
    throw new Error(payload.error || 'Failed to load Git branch state')
  }
  const record = payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
    ? (payload.data as Record<string, unknown>)
    : {}
  const currentBranchRaw = record.currentBranch
  const currentBranch = typeof currentBranchRaw === 'string' && currentBranchRaw.trim()
    ? currentBranchRaw.trim()
    : null
  const rawList = Array.isArray(record.options) ? record.options : []
  const options: WorktreeBranchOption[] = []
  const seen = new Set<string>()
  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const option = item as Record<string, unknown>
    const value = typeof option.value === 'string' ? option.value.trim() : ''
    const label = typeof option.label === 'string' ? option.label.trim() : ''
    if (!value || seen.has(value)) continue
    seen.add(value)
    options.push({
      value,
      label: label || value,
      isCurrent: option.isCurrent === true,
      isRemote: option.isRemote === true,
    })
  }
  if (currentBranch && !seen.has(currentBranch)) {
    options.unshift({ value: currentBranch, label: currentBranch, isCurrent: true })
  }
  const headShaRaw = record.headSha
  const headSubjectRaw = record.headSubject
  const headDateRaw = record.headDate
  const gitRootRaw = record.gitRoot
  return {
    currentBranch,
    headSha: typeof headShaRaw === 'string' && headShaRaw.trim() ? headShaRaw.trim() : null,
    headSubject: typeof headSubjectRaw === 'string' && headSubjectRaw.trim() ? headSubjectRaw.trim() : null,
    headDate: typeof headDateRaw === 'string' && headDateRaw.trim() ? headDateRaw.trim() : null,
    detached: record.detached === true,
    dirty: record.dirty === true,
    gitRoot: typeof gitRootRaw === 'string' ? normalizePathForUi(gitRootRaw) : '',
    options,
  }
}

export async function getGitRepositoryStatus(cwd: string): Promise<GitRepositoryStatus> {
  const normalizedCwd = cwd.trim()
  if (!normalizedCwd) {
    return { isGitRepo: false, gitRoot: '' }
  }
  const query = new URLSearchParams({ cwd: normalizedCwd })
  const response = await fetch(`/codex-api/git/repository-status?${query.toString()}`)
  const payload = (await response.json()) as { data?: unknown; error?: string }
  if (!response.ok) {
    throw new Error(payload.error || 'Failed to read Git repository status')
  }
  const record = payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
    ? (payload.data as Record<string, unknown>)
    : {}
  return {
    isGitRepo: record.isGitRepo === true,
    gitRoot: typeof record.gitRoot === 'string' ? normalizePathForUi(record.gitRoot) : '',
  }
}

export async function checkoutGitBranch(cwd: string, branch: string): Promise<string | null> {
  const response = await fetch('/codex-api/git/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cwd: cwd.trim(),
      branch: branch.trim(),
    }),
  })
  const payload = (await response.json()) as { data?: { currentBranch?: string | null }; error?: string }
  if (!response.ok) {
    throw new Error(payload.error || 'Failed to switch branch')
  }
  const branchName = payload.data?.currentBranch
  return typeof branchName === 'string' && branchName.trim() ? branchName.trim() : null
}

export async function getGitBranchCommits(cwd: string, branch: string): Promise<GitCommitOption[]> {
  const normalizedCwd = cwd.trim()
  const normalizedBranch = branch.trim()
  if (!normalizedCwd || !normalizedBranch) return []
  const query = new URLSearchParams({ cwd: normalizedCwd, branch: normalizedBranch })
  const response = await fetch(`/codex-api/git/branch-commits?${query.toString()}`)
  const payload = (await response.json()) as { data?: unknown; error?: string }
  if (!response.ok) {
    throw new Error(payload.error || 'Failed to load branch commits')
  }
  const rawList = Array.isArray(payload.data) ? payload.data : []
  return rawList.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return []
    const record = item as Record<string, unknown>
    const sha = typeof record.sha === 'string' ? record.sha.trim() : ''
    const shortSha = typeof record.shortSha === 'string' ? record.shortSha.trim() : ''
    const subject = typeof record.subject === 'string' ? record.subject.trim() : ''
    const date = typeof record.date === 'string' ? record.date.trim() : ''
    if (!sha || !shortSha) return []
    return [{ sha, shortSha, subject: subject || shortSha, date }]
  })
}

export async function resetGitBranchToCommit(cwd: string, branch: string, sha: string): Promise<GitBranchState> {
  const response = await fetch('/codex-api/git/reset-to-commit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cwd: cwd.trim(),
      branch: branch.trim(),
      sha: sha.trim(),
    }),
  })
  const payload = (await response.json()) as { data?: unknown; error?: string }
  if (!response.ok) {
    throw new Error(payload.error || 'Failed to reset branch to commit')
  }
  const record = payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)
    ? (payload.data as Record<string, unknown>)
    : {}
  return {
    currentBranch: typeof record.currentBranch === 'string' && record.currentBranch.trim() ? record.currentBranch.trim() : null,
    headSha: typeof record.headSha === 'string' && record.headSha.trim() ? record.headSha.trim() : null,
    headSubject: typeof record.headSubject === 'string' && record.headSubject.trim() ? record.headSubject.trim() : null,
    headDate: typeof record.headDate === 'string' && record.headDate.trim() ? record.headDate.trim() : null,
    detached: record.detached === true,
    dirty: record.dirty === true,
    gitRoot: typeof record.gitRoot === 'string' ? normalizePathForUi(record.gitRoot) : '',
    options: [],
  }
}

export async function getReviewSnapshot(
  cwd: string,
  scope: UiReviewScope,
  workspaceView: UiReviewWorkspaceView,
  baseBranch?: string | null,
): Promise<UiReviewSnapshot> {
  const query = new URLSearchParams({ cwd, scope, workspaceView })
  if (baseBranch && baseBranch.trim()) {
    query.set('baseBranch', baseBranch.trim())
  }
  const response = await fetch(`/codex-api/review/snapshot?${query.toString()}`)
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    throw new Error(getErrorMessageFromPayload(payload, 'Failed to load review snapshot'))
  }
  return normalizeReviewSnapshot(payload)
}

export async function applyReviewAction(payload: {
  cwd: string
  scope: UiReviewScope
  workspaceView: UiReviewWorkspaceView
  action: UiReviewAction
  level: UiReviewActionLevel
  path?: string
  previousPath?: string | null
  patch?: string
}): Promise<UiReviewSnapshot> {
  const response = await fetch('/codex-api/review/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = (await response.json()) as unknown
  if (!response.ok) {
    throw new Error(getErrorMessageFromPayload(data, 'Failed to apply review action'))
  }
  return normalizeReviewSnapshot(data)
}

export async function initializeReviewGit(cwd: string): Promise<void> {
  const response = await fetch('/codex-api/review/git/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd }),
  })
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    throw new Error(getErrorMessageFromPayload(payload, 'Failed to initialize Git'))
  }
}

export async function startThreadReview(
  threadId: string,
  scope: UiReviewScope,
  workspaceView: UiReviewWorkspaceView,
  baseBranch?: string | null,
): Promise<void> {
  const target = scope === 'baseBranch'
    ? { type: 'baseBranch' as const, branch: (baseBranch ?? '').trim() }
    : { type: 'uncommittedChanges' as const }
  if (target.type === 'baseBranch' && !target.branch) {
    throw new Error('Base branch is unavailable')
  }
  await callRpc('review/start', {
    threadId,
    target,
    delivery: 'inline',
  })
}

export async function getHomeDirectory(): Promise<string> {
  const response = await fetch('/codex-api/home-directory')
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    throw new Error('Failed to load home directory')
  }
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const data =
    record.data && typeof record.data === 'object' && !Array.isArray(record.data)
      ? (record.data as Record<string, unknown>)
      : {}
  return typeof data.path === 'string' ? data.path.trim() : ''
}

export async function listLocalDirectories(path: string, options?: { showHidden?: boolean }): Promise<LocalDirectoryListing> {
  const query = new URLSearchParams({ path })
  if (options?.showHidden === true) {
    query.set('showHidden', '1')
  }
  const response = await fetch(`/codex-local-directories?${query.toString()}`)
  const payload = await readJsonResponse(response)
  if (!response.ok) {
    const message = getErrorMessageFromPayload(payload, 'Failed to load local directories')
    throw new Error(message)
  }

  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const data =
    record.data && typeof record.data === 'object' && !Array.isArray(record.data)
      ? (record.data as Record<string, unknown>)
      : {}
  const entriesRaw = Array.isArray(data.entries) ? data.entries : []

  return {
    path: typeof data.path === 'string' ? normalizePathForUi(data.path) : '',
    parentPath: typeof data.parentPath === 'string' ? normalizePathForUi(data.parentPath) : '',
    entries: entriesRaw.flatMap((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return []
      const record = item as Record<string, unknown>
      const name = typeof record.name === 'string' ? record.name.trim() : ''
      const entryPath = typeof record.path === 'string' ? normalizePathForUi(record.path) : ''
      return name && entryPath ? [{ name, path: entryPath }] : []
    }),
  }
}

async function readJsonResponse(response: Response): Promise<unknown> {
  const raw = await response.text()
  if (!raw) return {}
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw new Error(`Expected JSON response from ${response.url || 'request'}`)
  }
}

export async function setWorkspaceRootsState(nextState: WorkspaceRootsState): Promise<void> {
  const response = await fetch('/codex-api/workspace-roots-state', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...nextState, rootRealPaths: undefined }),
  })
  if (!response.ok) {
    throw new Error('Failed to save workspace roots state')
  }
  invalidateWorkspaceRootsStateCache()
}

export async function openProjectRoot(path: string, options?: { createIfMissing?: boolean; label?: string }): Promise<string> {
  const response = await fetch('/codex-api/project-root', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      path,
      createIfMissing: options?.createIfMissing === true,
      label: options?.label ?? '',
    }),
  })
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    const message = getErrorMessageFromPayload(payload, 'Failed to open project root')
    throw new Error(message)
  }
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const data =
    record.data && typeof record.data === 'object' && !Array.isArray(record.data)
      ? (record.data as Record<string, unknown>)
      : {}
  const normalizedPath = typeof data.path === 'string' ? normalizePathForUi(data.path) : ''
  invalidateWorkspaceRootsStateCache()
  return normalizedPath
}

export async function createLocalDirectory(path: string): Promise<string> {
  const response = await fetch('/codex-api/local-directory', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  })
  const payload = await readJsonResponse(response)
  if (!response.ok) {
    const message = getErrorMessageFromPayload(payload, 'Failed to create local directory')
    throw new Error(message)
  }
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const data =
    record.data && typeof record.data === 'object' && !Array.isArray(record.data)
      ? (record.data as Record<string, unknown>)
      : {}
  const normalizedPath = typeof data.path === 'string' ? normalizePathForUi(data.path) : ''
  if (normalizedPath) {
    invalidateWorkspaceRootsStateCache()
  }
  return normalizedPath
}

export async function openTerminalAtDirectory(cwd: string): Promise<void> {
  const response = await fetch('/codex-api/open-terminal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cwd }),
  })
  if (!response.ok) {
    const payload = await readJsonResponse(response)
    throw new Error(getErrorMessageFromPayload(payload, 'Failed to open terminal'))
  }
}

export async function cloneGithubRepository(url: string, basePath: string): Promise<string> {
  const response = await fetch('/codex-api/github-clone', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, basePath }),
  })
  const payload = await readJsonResponse(response)
  if (!response.ok) {
    const message = getErrorMessageFromPayload(payload, 'Failed to clone GitHub repository')
    throw new Error(message)
  }
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const data =
    record.data && typeof record.data === 'object' && !Array.isArray(record.data)
      ? (record.data as Record<string, unknown>)
      : {}
  return typeof data.path === 'string' ? normalizePathForUi(data.path) : ''
}

export async function createProjectlessThreadDirectory(prompt?: string): Promise<{ cwd: string; outputDirectory: string; workspaceRoot: string }> {
  const response = await fetch('/codex-api/projectless-thread-cwd', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: prompt ?? null }),
  })
  const payload = await readJsonResponse(response)
  if (!response.ok) {
    const message = getErrorMessageFromPayload(payload, 'Failed to create new chat folder')
    throw new Error(message)
  }
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const data =
    record.data && typeof record.data === 'object' && !Array.isArray(record.data)
      ? (record.data as Record<string, unknown>)
      : {}
  const cwd = typeof data.cwd === 'string' ? normalizePathForUi(data.cwd) : ''
  if (!cwd) {
    throw new Error('Failed to create new chat folder')
  }
  return {
    cwd,
    outputDirectory: typeof data.outputDirectory === 'string' ? normalizePathForUi(data.outputDirectory) : cwd,
    workspaceRoot: typeof data.workspaceRoot === 'string' ? normalizePathForUi(data.workspaceRoot) : '',
  }
}

export async function getProjectRootSuggestion(basePath: string): Promise<{ name: string; path: string }> {
  const query = new URLSearchParams({ basePath })
  const response = await fetch(`/codex-api/project-root-suggestion?${query.toString()}`)
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    const message = getErrorMessageFromPayload(payload, 'Failed to suggest project name')
    throw new Error(message)
  }
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const data =
    record.data && typeof record.data === 'object' && !Array.isArray(record.data)
      ? (record.data as Record<string, unknown>)
      : {}
  return {
    name: typeof data.name === 'string' ? data.name.trim() : '',
    path: typeof data.path === 'string' ? normalizePathForUi(data.path) : '',
  }
}

export async function searchComposerFiles(cwd: string, query: string, limit = 20): Promise<ComposerFileSuggestion[]> {
  const trimmedCwd = cwd.trim()
  if (!trimmedCwd) return []
  const response = await fetch('/codex-api/composer-file-search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cwd: trimmedCwd,
      query: query.trim(),
      limit,
    }),
  })
  const payload = (await response.json()) as unknown
  if (!response.ok) {
    const message = getErrorMessageFromPayload(payload, 'Failed to search files')
    throw new Error(message)
  }
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const data = Array.isArray(record.data) ? record.data : []
  const suggestions: ComposerFileSuggestion[] = []
  for (const item of data) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const row = item as Record<string, unknown>
    const rawPath = row.path
    const value = typeof rawPath === 'string' ? rawPath.trim() : ''
    if (!value) continue
    suggestions.push({ path: value })
  }
  return suggestions
}

export async function searchThreads(
  query: string,
  limit = 200,
  signal?: AbortSignal,
): Promise<ThreadSearchResult> {
  const response = await fetch('/codex-api/thread-search', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, limit }),
  })
  const payload = (await response.json()) as {
    data?: {
      threadIds?: unknown
      threads?: unknown
      readStates?: ThreadListResponse['readStates']
      indexedThreadCount?: unknown
    }
    error?: string
  }
  if (!response.ok) {
    throw new Error(payload.error || 'Failed to search threads')
  }
  const data = payload.data
  if (!data) return { threadIds: [], threads: [], indexedThreadCount: 0 }
  const rawThreads = Array.isArray(data.threads)
    ? (data.threads as ThreadListResponse['data'])
    : []
  return {
    threadIds: Array.isArray(data.threadIds) ? data.threadIds.filter((item): item is string => typeof item === 'string') : [],
    threads: normalizeThreadSummariesV2({ data: rawThreads, readStates: data.readStates, nextCursor: null }),
    indexedThreadCount: typeof data.indexedThreadCount === 'number' && Number.isFinite(data.indexedThreadCount)
      ? data.indexedThreadCount
      : 0,
  }
}

export async function configureTelegramBot(
  botToken: string,
  allowedUserIds: Array<number | '*'>,
): Promise<void> {
  const response = await fetch('/codex-api/telegram/configure-bot', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      botToken,
      allowedUserIds,
    }),
  })
  const payload = await response.json()
  if (!response.ok) {
    const message = getErrorMessageFromPayload(payload, 'Failed to connect Telegram bot')
    throw new Error(message)
  }
}

export async function getTelegramConfig(): Promise<TelegramConfig> {
  const response = await fetch('/codex-api/telegram/config')
  const payload = await response.json()
  if (!response.ok) {
    const message = getErrorMessageFromPayload(payload, 'Failed to load Telegram configuration')
    throw new Error(message)
  }
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const data =
    record.data && typeof record.data === 'object' && !Array.isArray(record.data)
      ? (record.data as Record<string, unknown>)
      : {}
  const rawAllowedUserIds = Array.isArray(data.allowedUserIds) ? data.allowedUserIds : []
  const allowedUserIds: Array<number | '*'> = []
  for (const value of rawAllowedUserIds) {
    if (value === '*') {
      allowedUserIds.push('*')
      continue
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      allowedUserIds.push(Math.trunc(value))
    }
  }
  return {
    botToken: typeof data.botToken === 'string' ? data.botToken : '',
    allowedUserIds,
  }
}

export async function getTelegramStatus(): Promise<TelegramStatus> {
  const response = await fetch('/codex-api/telegram/status')
  const payload = await response.json()
  if (!response.ok) {
    const message = getErrorMessageFromPayload(payload, 'Failed to load Telegram status')
    throw new Error(message)
  }
  const record =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : {}
  const data =
    record.data && typeof record.data === 'object' && !Array.isArray(record.data)
      ? (record.data as Record<string, unknown>)
      : {}
  return {
    configured: data.configured === true,
    active: data.active === true,
    mappedChats: typeof data.mappedChats === 'number' ? data.mappedChats : 0,
    mappedThreads: typeof data.mappedThreads === 'number' ? data.mappedThreads : 0,
    allowedUsers: typeof data.allowedUsers === 'number' ? data.allowedUsers : 0,
    allowAllUsers: data.allowAllUsers === true,
    lastError: typeof data.lastError === 'string' ? data.lastError : '',
  }
}

function getErrorMessageFromPayload(payload: unknown, fallback: string): string {
  const record = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {}
  const message = record.message
  if (typeof message === 'string' && message.trim().length > 0) {
    return message
  }
  const error = record.error
  return typeof error === 'string' && error.trim().length > 0 ? error : fallback
}

export type ThreadTitleCache = { titles: Record<string, string>; order: string[] }
export type ThreadPinnedState = { threadIds: string[] }

export async function getThreadTitleCache(): Promise<ThreadTitleCache> {
  const response = await fetch('/codex-api/thread-titles')
  if (!response.ok) throw new Error('Failed to load thread titles')
  const { data } = (await response.json()) as { data?: ThreadTitleCache }
  if (!data || !asRecord(data.titles) || !Array.isArray(data.order)) {
    throw new Error('Invalid thread title cache')
  }
  return data
}

export async function persistThreadTitle(id: string, title: string): Promise<void> {
  try {
    await fetch('/codex-api/thread-titles', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, title }),
    })
  } catch {
    // Best-effort persist
  }
}

let pendingPinUpdate: Promise<void> = Promise.resolve()

export async function getPinnedThreadState(): Promise<ThreadPinnedState> {
  try {
    await pendingPinUpdate
    const response = await fetch('/codex-api/thread-pins')
    if (!response.ok) return { threadIds: [] }
    const envelope = (await response.json()) as { data?: ThreadPinnedState }
    return envelope.data ?? { threadIds: [] }
  } catch {
    return { threadIds: [] }
  }
}

export function persistPinnedThreadIds(threadIds: string[]): Promise<void> {
  pendingPinUpdate = pendingPinUpdate.then(async () => {
    await fetch('/codex-api/thread-pins', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ threadIds }),
    })
  }).catch(() => {})
  return pendingPinUpdate
}

export async function generateThreadTitle(threadId: string, prompt: string, cwd: string | null): Promise<string> {
  try {
    const result = await callRpc<{ title?: string }>('generate-thread-title', { threadId, prompt, cwd })
    return result.title?.trim() ?? ''
  } catch {
    return ''
  }
}

export type SkillInfo = {
  name: string
  displayName?: string
  description: string
  path: string
  scope: string
  enabled: boolean
}

function normalizeSkillMarkdownPath(skillPath: string): string {
  if (!skillPath) return ''
  return skillPath.endsWith('/SKILL.md') ? skillPath : `${skillPath}/SKILL.md`
}

function deriveGroupedSkillRoot(
  skillPath: string,
  knownPaths: Set<string>,
): { rootPath: string; rootName: string; isNested: boolean } | null {
  const normalizedPath = normalizeSkillMarkdownPath(skillPath)
  const parts = normalizedPath.split('/').filter(Boolean)
  if (parts.length < 2) return null

  const pluginSkillsIndex = parts.lastIndexOf('skills')
  if (pluginSkillsIndex >= 2) {
    const pluginName = parts[pluginSkillsIndex - 2] ?? ''
    if (pluginName) {
      const pluginRootPath = `/${[...parts.slice(0, pluginSkillsIndex + 1), pluginName, 'SKILL.md'].join('/')}`
      if (knownPaths.has(pluginRootPath)) {
        return { rootPath: pluginRootPath, rootName: pluginName, isNested: pluginRootPath !== normalizedPath }
      }
    }
  }

  const firstSkillsIndex = parts.indexOf('skills')
  if (firstSkillsIndex < 0 || firstSkillsIndex + 1 >= parts.length - 1) return null
  const rootName = parts[firstSkillsIndex + 1] ?? ''
  if (!rootName) return null
  const rootPath = `/${[...parts.slice(0, firstSkillsIndex + 2), 'SKILL.md'].join('/')}`
  if (!knownPaths.has(rootPath)) return { rootPath, rootName, isNested: rootPath !== normalizedPath }
  return { rootPath, rootName, isNested: rootPath !== normalizedPath }
}

type SkillsListResponseEntry = {
  cwd: string
  skills: Array<{
    name: string
    description: string
    shortDescription?: string
    path: string
    scope: string
    enabled: boolean
  }>
  errors: unknown[]
}

export async function getSkillsList(cwds?: string[]): Promise<SkillInfo[]> {
  try {
    const params: Record<string, unknown> = {}
    if (cwds && cwds.length > 0) params.cwds = cwds
    const payload = await callRpc<{ data: SkillsListResponseEntry[] }>('skills/list', params)
    const allSkills = payload.data.flatMap((entry) => entry.skills)
    const pathSet = new Set(allSkills.map((skill) => normalizeSkillMarkdownPath(skill.path)).filter(Boolean))
    const grouped = new Map<string, SkillInfo & { __hasRoot: boolean }>()
    for (const entry of payload.data) {
      for (const skill of entry.skills) {
        if (!skill.name) continue
        const groupInfo = deriveGroupedSkillRoot(skill.path, pathSet)
        const normalizedPath = normalizeSkillMarkdownPath(skill.path)
        const shouldCollapseIntoRoot = Boolean(groupInfo?.isNested && pathSet.has(groupInfo.rootPath))
        const key = shouldCollapseIntoRoot ? groupInfo!.rootPath : normalizedPath
        const isRoot = normalizedPath === key
        const existing = grouped.get(key)
        const candidate: SkillInfo & { __hasRoot: boolean } = {
          name: skill.name,
          displayName: groupInfo && key === groupInfo.rootPath ? groupInfo.rootName : undefined,
          description: skill.shortDescription || skill.description || '',
          path: key,
          scope: skill.scope,
          enabled: skill.enabled,
          __hasRoot: isRoot,
        }
        if (!existing) {
          grouped.set(key, candidate)
          continue
        }
        existing.enabled = existing.enabled || skill.enabled
        if (!existing.__hasRoot && isRoot) {
          grouped.set(key, candidate)
          continue
        }
        if (!existing.displayName && candidate.displayName) {
          existing.displayName = candidate.displayName
        }
        if (!existing.description && candidate.description) {
          existing.description = candidate.description
        }
      }
    }
    return Array.from(grouped.values()).map(({ __hasRoot: _ignored, ...skill }) => skill)
  } catch {
    return []
  }
}

export async function getComposerPrompts(): Promise<ComposerPromptInfo[]> {
  try {
    const response = await fetch('/codex-api/prompts')
    if (!response.ok) return []
    const payload = (await response.json()) as { data?: ComposerPromptInfo[] }
    return Array.isArray(payload.data) ? payload.data : []
  } catch {
    return []
  }
}

export async function createComposerPrompt(name: string, content: string): Promise<ComposerPromptInfo | null> {
  try {
    const response = await fetch('/codex-api/prompts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, content }),
    })
    if (!response.ok) return null
    const payload = (await response.json()) as { data?: ComposerPromptInfo }
    return payload.data ?? null
  } catch {
    return null
  }
}

export async function removeComposerPrompt(path: string): Promise<boolean> {
  try {
    const params = new URLSearchParams({ path })
    const response = await fetch(`/codex-api/prompts?${params.toString()}`, {
      method: 'DELETE',
    })
    return response.ok
  } catch {
    return false
  }
}

const FILE_UPLOAD_IDLE_TIMEOUT_MS = 60_000

export type FileUploadOptions = {
  signal?: AbortSignal
  onProgress?: (loaded: number, total: number | null) => void
  onUploaded?: () => void
}

export async function uploadFile(file: File, options: FileUploadOptions = {}): Promise<string | null> {
  const { signal, onProgress, onUploaded } = options
  if (signal?.aborted) return null
  const request = new XMLHttpRequest()
  const abort = () => request.abort()
  // XHR.timeout also counts time spent sending bytes. Only abort stalled transfers.
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const resetIdleTimer = () => {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(abort, FILE_UPLOAD_IDLE_TIMEOUT_MS)
  }
  try {
    const form = new FormData()
    form.append('file', file)
    let uploaded = false
    let sent = 0
    const markUploaded = () => {
      if (uploaded || signal?.aborted) return
      uploaded = true
      resetIdleTimer() // Bound the wait for the server's JSON response separately.
      onUploaded?.()
    }
    request.upload.onprogress = (event) => {
      if (uploaded || signal?.aborted) return
      if (event.loaded > sent) {
        sent = event.loaded
        resetIdleTimer()
      }
      const total = event.lengthComputable && event.total > 0 ? event.total : null
      onProgress?.(event.loaded, total)
      if (total !== null && event.loaded >= total) markUploaded()
    }
    request.upload.onload = markUploaded
    request.open('POST', '/codex-api/upload-file')
    request.responseType = 'json'
    signal?.addEventListener('abort', abort, { once: true })
    const accepted = await new Promise<boolean>((resolve) => {
      request.onload = () => resolve(request.status >= 200 && request.status < 300)
      request.onerror = request.onabort = request.ontimeout = () => resolve(false)
      resetIdleTimer()
      request.send(form)
    })
    if (!accepted || signal?.aborted) return null
    const path = asRecord(request.response)?.path
    return typeof path === 'string' && path.trim() ? path : null
  } catch {
    return null
  } finally {
    clearTimeout(idleTimer)
    signal?.removeEventListener('abort', abort)
  }
}
