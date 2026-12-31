import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rename, rm, mkdir, stat, cp, lstat, readlink, symlink, open } from 'node:fs/promises'
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { homedir } from 'node:os'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { createInterface } from 'node:readline'
import { writeFile } from 'node:fs/promises'
import { handleAccountRoutes, type AccountChange } from './accountRoutes.js'
import { AutomationScheduler, handleAutomationRoutes, removeAutomationsForThreadIds } from './automationRoutes.js'
import { handleThreadPermissionsRoutes } from './threadPermissionsRoutes.js'
import { reapplyTurnFiles, undoTurnFiles } from './undoTurnFiles.js'
import { buildAppServerArgs } from './appServerRuntimeConfig.js'
import { RuntimeTurns } from './runtimeTurns.js'
import { watchExternalThreadEvents, type TranscriptDelta, type TranscriptEntry } from './externalThreadEvents.js'
import { createSseNotificationBatch } from './sseNotificationBatch.js'
import { createSsePerfWindow, type SseCloseReason } from './ssePerf.js'
import { createSseSnapshotEncoder, projectBrowserNotification } from './sseNotificationProjection.js'
import { API_PERF_LOGGING_ENABLED, logApiPerf } from './apiPerfDiagnostics.js'
import { DeferredDiffStore } from './deferredDiffStore.js'
import { projectDiffNotification, projectDiffPage } from './deferredDiffProjection.js'
import { compactCommandActions, hasToolImages, projectHistoryToolItems, projectThreadToolItems, resolveToolImages, splitToolImages, ToolNotificationPreview } from './toolOutputProjection.js'
import { ThreadHistoryReader } from './threadHistory.js'
import { TurnRetryHistory } from './turnRetryHistory.js'
import { GoalRetryObserver, type GoalRetryStartWatch } from './goalRetryObserver.js'
import { captureNativeGoalRetryCheckpoint, hasNativeGoalRetryStarted, isNativeGoalRetryTurn } from './goalRetryTurnAttribution.js'
import { watchNativeGoalRetryStart } from './goalRetryStartWatch.js'
import { GoalRetryLinksStore } from './goalRetryLinksStore.js'
import { hiddenTurnItem, withoutPrivateFields } from './publicItem.js'
import { getWorkspaceRootRealPaths } from './workspaceRoots.js'
import {
  createCodexUpstreamIdentityHeaders,
  resolveCodexTuiRuntime,
  type CodexClientInfo,
} from './codexClientInfo.js'
import { handleModelCatalogRoutes, watchModelCatalogConfigFile } from './modelCatalog.js'
import { openTerminalAtDirectory } from './openTerminal.js'
import { handleReviewRoutes } from './reviewGit.js'
import { handleSkillsRoutes } from './skillsRoutes.js'
import { TelegramThreadBridge } from './telegramThreadBridge.js'
import { searchThreadSummaries } from './threadSearch.js'
import { projectSubagentActivitySummary } from './subagentActivitySummary.js'
import { getSpawnInvocation } from '../utils/commandInvocation.js'
import { consumeReplyReplay } from '../utils/replyReplay.js'
import {
  activeToolDescription, CODEX_RESTART_BUSY_MESSAGE, endsContextCompaction,
  getCodeSAppServerKeeperKey, getCodeSAppServerSocketPath, supportsAppServerKeeper,
} from './codexAppServerKeeper.js'
import {
  resolveCodexCommand,
  resolveRipgrepCommand,
} from '../commandResolution.js'
import type { CollaborationModeKind, ReasoningEffort, StoredQueuedMessage, UiThreadTokenUsage, UiTokenUsageBreakdown } from '../types/codex.js'
import { normalizeReasoningEffort } from '../reasoningEffort.js'
import { normalizeQueuedPermissionOverrides } from '../queuedPermissions.js'
import { isAbsoluteLikePath } from '../pathUtils.js'
import {
  ENV_KEYS,
  readFirstTrimmedEnv,
  readIntegerEnv,
  readNumberEnvConfig,
  readTrimmedEnv,
} from '../config/env.js'

type JsonRpcCall = {
  jsonrpc: '2.0'
  id: number
  method: string
  params?: unknown
}

type JsonRpcResponse = {
  id?: number
  result?: unknown
  error?: {
    code: number
    message: string
  }
  method?: string
  params?: unknown
}

export type BridgeRpcResponse =
  | { status: 200; body: { result: unknown } }
  | { status: 400 | 409 | 502; code: number; body: { error: string } }

class InvalidRpcParams extends Error {
  readonly code = -32602
}

const LEGACY_RPC_ROUTES = new Map([
  ['POST /codex-api/app-server/restart', 'codes/appServer/restart'],
  ['POST /codex-api/server-requests/respond', 'codes/serverRequests/respond'],
  ['GET /codex-api/server-requests/pending', 'codes/serverRequests/pending'],
  ['GET /codex-api/meta/methods', 'codes/meta/methods'],
  ['GET /codex-api/meta/notifications', 'codes/meta/notifications'],
])

type RpcExecutor = {
  rpc: (method: string, params: unknown) => Promise<unknown>
  clearGoalRetryLinks?: (threadId: string) => Promise<void>
}

type ServerRequestReply = {
  result?: unknown
  error?: {
    code: number
    message: string
  }
}

type WorkspaceRootsState = {
  order: string[]
  labels: Record<string, string>
  active: string[]
  projectOrder: string[]
  remoteProjects: Array<{
    id: string
    hostId: string
    remotePath: string
    label: string
  }>
}

type PendingServerRequest = {
  id: number
  method: string
  params: unknown
  receivedAtIso: string
  runtimeId?: string
  requiredHumanApproval?: boolean
}

type ChatgptAuthTokensRefreshParams = {
  reason?: string
  previousAccountId?: string | null
}

type ChatgptAuthTokensRefreshResponse = {
  accessToken: string
  chatgptAccountId: string
  chatgptPlanType: string | null
}

type ThreadSessionDeletionTarget = {
  threadId: string
  sessionPath: string | null
  fileExists: boolean
}

type DeletedThreadSessionsResult = {
  deletedThreadIds: string[]
}

type ProviderModelsResponse = {
  data: string[]
  providerId: string
  source: 'provider'
}

const PROVIDER_MODELS_FETCH_TIMEOUT_MS = 5_000

const THREAD_RESPONSE_TURN_LIMIT = 10
const THREAD_METHODS_WITH_TURNS = new Set(['thread/read', 'thread/resume', 'thread/fork', 'thread/revert'])
const THREAD_METHODS_WITH_THREAD_SNAPSHOT = new Set([...THREAD_METHODS_WITH_TURNS, 'thread/start'])
const PROJECTLESS_THREAD_DIRECTORY_MAX_ATTEMPTS = 100
const PROJECTLESS_THREAD_SLUG_MAX_LENGTH = 80
const DEFAULT_API_PERF_MS_THRESHOLD = 300
const DEFAULT_API_PERF_BODY_MB_THRESHOLD = 1
const MB_DIVISOR = 1024 * 1024

type SessionRecoveredFileChange = {
  path: string
  operation: 'add' | 'delete' | 'update'
  movedToPath: string | null
  diff: string
  addedLineCount: number
  removedLineCount: number
}

type SessionRecoveredTurnFileChanges = {
  turnId: string
  turnIndex: number
  fileChanges: SessionRecoveredFileChange[]
}

type SessionRecoveredSkillInput = {
  name: string
  path: string
}

type SessionSkillInputCacheEntry = SessionLogRecovery & {
  size: number
  mtimeMs: number
  parsedSize: number
}

export type SessionRecoveredTurnContext = {
  turnId: string
  model: string
  effort: ReasoningEffort
}

export type SessionTurnLifecycle = {
  turnId: string
  state: 'running' | 'completed' | 'failed' | 'aborted'
  atMs: number | null
  startedAtMs: number | null
  completedAtMs: number | null
}

export type SessionLogRecovery = {
  skillsByTurnId: Map<string, SessionRecoveredSkillInput[]>
  lastTurnContext: SessionRecoveredTurnContext | null
  tokenUsage?: Pick<UiThreadTokenUsage, 'total' | 'last' | 'modelContextWindow'> | null
  currentTurnId: string
  lifecycleByTurnId: Map<string, SessionTurnLifecycle>
}

const SESSION_SKILL_INPUT_CACHE_LIMIT = 64
const EXTERNAL_ACTIVE_TURN_STALE_MS = 6 * 60 * 60 * 1000
const SESSION_RUNTIME_TAIL_BYTES = 4 * 1024 * 1024
const SESSION_RUNTIME_CACHE_LIMIT = 512
const LIST_RUNTIME_READ_LIMIT = 4
let activeListReads = 0
const waitingListReads: Array<() => void> = []
const sessionSkillInputCache = new Map<string, SessionSkillInputCacheEntry>()
const sessionRuntimeCache = new Map<string, { size: number; mtimeMs: number; threadId: string; recovery: SessionLogRecovery }>()

function parseSessionSkillText(value: string): SessionRecoveredSkillInput | null {
  const trimmed = value.trim()
  if (!trimmed.startsWith('<skill>')) return null
  const name = trimmed.match(/<name>\s*([\s\S]*?)\s*<\/name>/u)?.[1]?.trim() ?? ''
  const path = trimmed.match(/<path>\s*([\s\S]*?)\s*<\/path>/u)?.[1]?.trim() ?? ''
  if (!name || !path) return null
  return { name, path }
}

function readSessionTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 10_000_000_000 ? value : value * 1000
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value)
    if (Number.isFinite(numeric)) return numeric > 10_000_000_000 ? numeric : numeric * 1000
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function isTokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function readSessionTokenBreakdown(value: unknown): UiTokenUsageBreakdown | null {
  const usage = asRecord(value)
  if (!usage) return null
  const { total_tokens: totalTokens, input_tokens: inputTokens, cached_input_tokens: cachedInputTokens,
    output_tokens: outputTokens, reasoning_output_tokens: reasoningOutputTokens } = usage
  if (!isTokenCount(totalTokens) || !isTokenCount(inputTokens) || !isTokenCount(cachedInputTokens)
    || !isTokenCount(outputTokens) || !isTokenCount(reasoningOutputTokens)) return null
  return { totalTokens, inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens }
}

export function buildSessionLogRecovery(sessionLogRaw: string, initialTurnId = '', threadId = ''): SessionLogRecovery {
  return recoverSessionLines(sessionLogRaw.split('\n'), initialTurnId, threadId)
}

function recoverSessionLines(lines: Iterable<string>, initialTurnId: string, threadId: string): SessionLogRecovery {
  let currentTurnId = initialTurnId.trim()
  const skillsByTurnId = new Map<string, SessionRecoveredSkillInput[]>()
  let lastTurnContext: SessionRecoveredTurnContext | null = null
  let tokenUsage: SessionLogRecovery['tokenUsage']
  const lifecycleByTurnId = new Map<string, SessionTurnLifecycle>()

  for (const line of lines) {
    if (!line.trim()) continue
    let row: Record<string, unknown> | null = null
    try {
      row = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }

    if (!row || typeof row !== 'object') continue
    const payloadRecord = asRecord(row.payload)
    if (threadId) {
      if (row.type === 'session_meta' && payloadRecord?.id && payloadRecord.id !== threadId) {
        currentTurnId = ''
        lifecycleByTurnId.clear()
        break
      }
      if ((row.thread_id != null && row.thread_id !== threadId)
        || (payloadRecord?.thread_id != null && payloadRecord.thread_id !== threadId)) continue
    }
    if (row.type === 'turn_context') {
      currentTurnId = readNonEmptyString(payloadRecord?.turn_id) || currentTurnId
      const settings = asRecord(asRecord(payloadRecord?.collaboration_mode)?.settings)
      lastTurnContext = {
        turnId: currentTurnId,
        model: readNonEmptyString(payloadRecord?.model),
        effort: normalizeReasoningEffort(payloadRecord?.effort ?? settings?.reasoning_effort),
      }
      continue
    }
    if (row.type === 'event_msg') {
      const eventType = readNonEmptyString(payloadRecord?.type)
      const eventTurnId = readNonEmptyString(payloadRecord?.turn_id)
      if (eventType === 'token_count') {
        const info = asRecord(payloadRecord?.info)
        const modelContextWindow = info?.model_context_window
        if (!info || !isTokenCount(modelContextWindow) || modelContextWindow === 0) continue
        const total = readSessionTokenBreakdown(info.total_token_usage)
        const last = readSessionTokenBreakdown(info.last_token_usage)
        if (total && last) tokenUsage = { total, last, modelContextWindow }
      } else if (eventType === 'thread_rolled_back') {
        tokenUsage = null
        currentTurnId = ''
        lifecycleByTurnId.clear()
      } else if (eventType === 'task_started' || eventType === 'turn_started') {
        currentTurnId = eventTurnId
        if (currentTurnId) {
          lifecycleByTurnId.set(currentTurnId, {
            turnId: currentTurnId,
            state: 'running',
            atMs: readSessionTimestampMs(row.timestamp) ?? readSessionTimestampMs(payloadRecord?.started_at),
            startedAtMs: readSessionTimestampMs(payloadRecord?.started_at) ?? readSessionTimestampMs(row.timestamp),
            completedAtMs: null,
          })
        }
      } else if (eventType === 'task_complete' || eventType === 'task_completed' || eventType === 'turn_complete'
        || eventType === 'task_failed' || eventType === 'turn_failed' || eventType === 'turn_aborted') {
        if (eventTurnId) {
          // A large rollout may put the start outside the tail. A late event
          // for an older turn must never displace a known newer start.
          currentTurnId ||= eventTurnId
          const previous = lifecycleByTurnId.get(eventTurnId)
          // Codex stores model failures as task_complete with an error object.
          const failed = eventType === 'task_failed' || eventType === 'turn_failed' || payloadRecord?.error != null
          lifecycleByTurnId.set(eventTurnId, {
            turnId: eventTurnId,
            state: eventType === 'turn_aborted' ? 'aborted' : failed ? 'failed' : 'completed',
            atMs: readSessionTimestampMs(row.timestamp) ?? readSessionTimestampMs(payloadRecord?.completed_at),
            startedAtMs: previous?.startedAtMs ?? readSessionTimestampMs(payloadRecord?.started_at),
            completedAtMs: readSessionTimestampMs(payloadRecord?.completed_at) ?? readSessionTimestampMs(row.timestamp),
          })
        }
      }
      continue
    }

    if (row.type !== 'response_item' || !currentTurnId) continue
    if (payloadRecord?.type !== 'message' || payloadRecord.role !== 'user') continue
    const content = Array.isArray(payloadRecord.content) ? payloadRecord.content : []

    for (const contentItem of content) {
      const contentRecord = asRecord(contentItem)
      if (contentRecord?.type !== 'input_text' || typeof contentRecord.text !== 'string') continue
      const skill = parseSessionSkillText(contentRecord.text)
      if (!skill) continue
      const existing = skillsByTurnId.get(currentTurnId) ?? []
      if (!existing.some((item) => item.path === skill.path)) {
        existing.push(skill)
        skillsByTurnId.set(currentTurnId, existing)
      }
    }
  }

  return {
    skillsByTurnId,
    lastTurnContext: lastTurnContext?.effort ? lastTurnContext : null,
    tokenUsage,
    currentTurnId,
    lifecycleByTurnId,
  }
}

async function readCachedSessionLogRecovery(sessionPath: string): Promise<SessionLogRecovery> {
  const sessionStat = await stat(sessionPath)
  const cached = sessionSkillInputCache.get(sessionPath)
  if (cached && cached.size === sessionStat.size && cached.mtimeMs === sessionStat.mtimeMs) {
    return {
      skillsByTurnId: cached.skillsByTurnId,
      lastTurnContext: cached.lastTurnContext,
      tokenUsage: cached.tokenUsage,
      currentTurnId: cached.currentTurnId,
      lifecycleByTurnId: cached.lifecycleByTurnId,
    }
  }

  let recovery: SessionLogRecovery
  if (cached && sessionStat.size >= cached.size) {
    // The rollout log is append-only. Re-read only a small overlap so a JSON
    // line split across two writes is parsed on the next poll. Duplicate
    // lifecycle/skill records are harmless because maps are keyed by ID/path.
    const overlap = Math.min(cached.size, 16 * 1024)
    const start = Math.max(0, cached.size - overlap)
    const handle = await open(sessionPath, 'r')
    try {
      const buffer = Buffer.alloc(Math.max(0, sessionStat.size - start))
      await handle.read(buffer, 0, buffer.length, start)
      recovery = buildSessionLogRecovery(buffer.toString('utf8'), cached.currentTurnId)
      for (const [turnId, skills] of cached.skillsByTurnId) {
        const existing = recovery.skillsByTurnId.get(turnId) ?? []
        for (const skill of skills) {
          if (!existing.some((item) => item.path === skill.path)) existing.push(skill)
        }
        if (existing.length > 0) recovery.skillsByTurnId.set(turnId, existing)
      }
      for (const [turnId, lifecycle] of cached.lifecycleByTurnId) {
        if (!recovery.lifecycleByTurnId.has(turnId)) recovery.lifecycleByTurnId.set(turnId, lifecycle)
      }
      if (!recovery.lastTurnContext) recovery.lastTurnContext = cached.lastTurnContext
      if (recovery.tokenUsage === undefined) recovery.tokenUsage = cached.tokenUsage
    } finally {
      await handle.close()
    }
  } else {
    // A cold history request must not materialize an arbitrarily large
    // rollout just to recover the small set of recent skill/runtime markers.
    // The tail contains the current turn context in normal rollouts; discard
    // a partial first line when the bounded read starts mid-record.
    const start = Math.max(0, sessionStat.size - SESSION_RUNTIME_TAIL_BYTES)
    const handle = await open(sessionPath, 'r')
    let raw = ''
    try {
      const buffer = Buffer.alloc(sessionStat.size - start)
      await handle.read(buffer, 0, buffer.length, start)
      raw = buffer.toString('utf8')
    } finally {
      await handle.close()
    }
    const firstNewline = raw.indexOf('\n')
    if (start > 0 && firstNewline >= 0) raw = raw.slice(firstNewline + 1)
    recovery = buildSessionLogRecovery(raw)
  }
  sessionSkillInputCache.set(sessionPath, {
    size: sessionStat.size,
    mtimeMs: sessionStat.mtimeMs,
    parsedSize: sessionStat.size,
    ...recovery,
  })
  if (sessionSkillInputCache.size > SESSION_SKILL_INPUT_CACHE_LIMIT) {
    const oldestKey = sessionSkillInputCache.keys().next().value
    if (oldestKey) sessionSkillInputCache.delete(oldestKey)
  }
  return recovery
}

function hasTerminalSessionStatus(thread: Record<string, unknown>): boolean {
  const status = readNonEmptyString(asRecord(thread.status)?.type) || readNonEmptyString(thread.status)
  return ['completed', 'complete', 'failed', 'aborted', 'interrupted', 'idle', 'systemerror'].includes(status.toLowerCase())
}

/**
 * App-server marks threads owned by another client as `notLoaded`. The
 * persisted rollout log still contains a reliable task lifecycle, so use it
 * as a bounded supplement when the newest task has started without a terminal
 * event. This deliberately does not revive old tasks or override an explicit
 * terminal app-server status.
 */
export function recoverSessionRuntimeState(
  thread: unknown,
  recovery: SessionLogRecovery,
  nowMs = Date.now(),
): { turnId: string; startedAtMs: number | null } | null {
  const record = asRecord(thread)
  const turnId = recovery.currentTurnId.trim()
  if (!record || !turnId) return null
  const lifecycle = recovery.lifecycleByTurnId.get(turnId)
  if (!lifecycle || lifecycle.state !== 'running') return null
  if (lifecycle.atMs !== null && nowMs - lifecycle.atMs > EXTERNAL_ACTIVE_TURN_STALE_MS) return null

  if (hasTerminalSessionStatus(record)) return null
  const explicitActiveTurnId = readNonEmptyString(record.activeTurnId) || readNonEmptyString(record.active_turn_id)
  if (explicitActiveTurnId && explicitActiveTurnId !== turnId) return null

  const turns = Array.isArray(record.turns) ? record.turns : []
  if (turns.length > 0) {
    const matchingTurn = turns.find((turn) => readNonEmptyString(asRecord(turn)?.id) === turnId)
    if (matchingTurn) {
      const matchingRecord = asRecord(matchingTurn)
      const turnStatus = readNonEmptyString(matchingRecord?.status).toLowerCase()
      const completedAt = matchingRecord?.completedAt ?? matchingRecord?.completed_at
      if (['completed', 'complete', 'failed', 'aborted'].includes(turnStatus)) return null
      if (turnStatus === 'interrupted' && completedAt != null && String(completedAt).trim() !== '') return null
    } else {
      // A TUI-owned turn can be present in the rollout before app-server
      // includes it in `thread.turns`. Do not treat an incomplete history
      // snapshot as evidence that the rollout's currently running turn ended.
      // An explicit different active turn is still a real conflict.
      const anotherActiveTurn = turns.some((turn) => {
        const candidate = asRecord(turn)
        const status = readNonEmptyString(candidate?.status).toLowerCase()
        return ['inprogress', 'running', 'active'].includes(status)
      })
      if (anotherActiveTurn) return null
    }
  }
  return { turnId, startedAtMs: lifecycle.startedAtMs }
}

export type SessionRecoveredActiveTurn = {
  turnId: string
  reasoningEffort: ReasoningEffort | ''
  startedAtMs: number | null
}

/**
 * Resolve metadata for the turn that is actually running. A rollout's most
 * recent turn_context is only authoritative when its turn_id matches the
 * active turn; this prevents a completed TUI turn's effort from leaking into
 * a newer run. App-server's thread-level reasoningEffort is used only after
 * an active turn has been identified.
 */
export function recoverSessionActiveTurnMetadata(
  thread: unknown,
  recovery: SessionLogRecovery,
  externalRuntime: { turnId: string; startedAtMs: number | null } | null = null,
): SessionRecoveredActiveTurn | null {
  const record = asRecord(thread)
  if (!record) return null

  const statusRecord = asRecord(record.status)
  const statusType = readNonEmptyString(statusRecord?.type) || readNonEmptyString(record.status)
  const isActive = record.inProgress === true
    || ['active', 'running', 'inprogress'].includes(statusType.toLowerCase())
  const turns = Array.isArray(record.turns) ? record.turns : []
  let activeTurn: Record<string, unknown> | null = null
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const candidate = asRecord(turns[index])
    if (!candidate) continue
    const turnStatus = readNonEmptyString(candidate.status).toLowerCase()
    if (['inprogress', 'running', 'active'].includes(turnStatus)) {
      activeTurn = candidate
      break
    }
  }

  const explicitTurnId = readNonEmptyString(record.activeTurnId) || readNonEmptyString(record.active_turn_id)
  const activeTurnId = externalRuntime?.turnId
    || readNonEmptyString(activeTurn?.id)
    || (isActive ? explicitTurnId : '')
  if (!activeTurnId) return null

  const matchingTurn = activeTurn && readNonEmptyString(activeTurn.id) === activeTurnId
    ? activeTurn
    : turns.map(asRecord).find((turn) => readNonEmptyString(turn?.id) === activeTurnId) ?? null
  const matchingContext = recovery.lastTurnContext?.turnId === activeTurnId
    ? recovery.lastTurnContext
    : null
  const settings = asRecord(asRecord(matchingTurn?.collaborationMode)?.settings)
  const reasoningEffort = matchingContext?.effort
    || readNonEmptyString(matchingTurn?.reasoningEffort)
    || readNonEmptyString(matchingTurn?.effort)
    || readNonEmptyString(settings?.reasoning_effort)
    || readNonEmptyString(record.reasoningEffort)
    || readNonEmptyString(record.reasoning_effort)
    || ''
  const startedAtMs = externalRuntime?.startedAtMs
    ?? readSessionTimestampMs(matchingTurn?.startedAt ?? matchingTurn?.started_at)

  return { turnId: activeTurnId, reasoningEffort, startedAtMs }
}

// Keep the same parser and ownership checks as a full thread read. Skip the
// bytes of tool payloads and messages before decoding or parsing them. Escaped
// JSON keys/values may also represent a marker, so defer those to the parser.
function* sessionRuntimeLines(buffer: Buffer, partial: boolean): Iterable<string> {
  const newline = 10
  let start = partial ? buffer.indexOf(newline) + 1 : 0
  while (start < buffer.length) {
    const end = buffer.indexOf(newline, start)
    const line = buffer.subarray(start, end < 0 ? buffer.length : end)
    if (line.includes('"session_meta"') || line.includes('"turn_context"') || line.includes('\\u')
      || (line.includes('"event_msg"') && (line.includes('"task_') || line.includes('"thread_rolled_back"')
        || line.includes('"turn_started"') || line.includes('"turn_complete"')
        || line.includes('"turn_failed"') || line.includes('"turn_aborted"')))) {
      yield line.toString('utf8')
    }
    if (end < 0) break
    start = end + 1
  }
}

async function readSessionRuntimeRecovery(sessionPath: string, threadId: string): Promise<SessionLogRecovery> {
  const sessionStat = await stat(sessionPath)
  const cached = sessionRuntimeCache.get(sessionPath)
  if (cached && cached.threadId === threadId && cached.size === sessionStat.size && cached.mtimeMs === sessionStat.mtimeMs) {
    sessionRuntimeCache.delete(sessionPath)
    sessionRuntimeCache.set(sessionPath, cached)
    return cached.recovery
  }
  const start = Math.max(0, sessionStat.size - SESSION_RUNTIME_TAIL_BYTES)
  const handle = await open(sessionPath, 'r')
  let recovery: SessionLogRecovery
  try {
    const buffer = Buffer.alloc(sessionStat.size - start)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    recovery = recoverSessionLines(sessionRuntimeLines(buffer.subarray(0, bytesRead), start > 0), '', threadId)
  } finally {
    await handle.close()
  }
  // Runtime consumers only consult the current turn. Keep its context as well
  // so a detail read after a list cache hit can still report effort correctly.
  const current = recovery.lifecycleByTurnId.get(recovery.currentTurnId)
  recovery.lifecycleByTurnId.clear()
  if (current) recovery.lifecycleByTurnId.set(current.turnId, current)
  recovery.skillsByTurnId.clear()
  sessionRuntimeCache.delete(sessionPath)
  sessionRuntimeCache.set(sessionPath, { size: sessionStat.size, mtimeMs: sessionStat.mtimeMs, threadId, recovery })
  if (sessionRuntimeCache.size > SESSION_RUNTIME_CACHE_LIMIT) {
    const oldestKey = sessionRuntimeCache.keys().next().value
    if (oldestKey) sessionRuntimeCache.delete(oldestKey)
  }
  return recovery
}

function externalRuntimePatch(thread: Record<string, unknown>, runtime: { turnId: string }) {
  // The marker in the rollout says a turn is live but carries no activeFlags.
  // Keep the server's waitingOnApproval/waitingOnUserInput when available.
  const status = asRecord(thread.status)
  return { inProgress: true, status: status?.type === 'active' ? status : { type: 'active', activeFlags: [] }, activeTurnId: runtime.turnId }
}

export function resolveSessionRuntime(
  thread: Record<string, unknown>,
  recovery: SessionLogRecovery,
  runtimeTurns: Pick<RuntimeTurns, 'hasExited'>,
) {
  const turnId = recovery.currentTurnId
  const state = recovery.lifecycleByTurnId.get(turnId)?.state
  const last = Array.isArray(thread.turns) ? asRecord(thread.turns.at(-1)) : null
  const status = asRecord(thread.status)?.type
  if (turnId && (state === 'running' || (state === 'aborted' && last))
    && (status === 'notLoaded' || (status === 'idle' && last))
    && !thread.inProgress && !thread.activeTurnId && !thread.active_turn_id
    && (!last || (last.id === turnId && last.status === 'interrupted'))
    && runtimeTurns.hasExited(readNonEmptyString(thread.id), turnId)) {
    return { runtime: null, patch: last ? { interruptedByRestartTurnId: turnId } : null }
  }
  const runtime = recoverSessionRuntimeState(thread, recovery)
  return { runtime, patch: runtime ? externalRuntimePatch(thread, runtime) : null }
}

async function mergeSessionRuntimeOnly(result: unknown, runtimeTurns: RuntimeTurns): Promise<unknown> {
  const record = asRecord(result)
  const thread = asRecord(record?.thread)
  const sessionPath = readNonEmptyString(thread?.path)
  if (!record || !thread || !sessionPath || !isAbsolute(sessionPath)) return result
  try {
    const recovery = await readSessionRuntimeRecovery(sessionPath, readNonEmptyString(thread.id))
    const resolved = resolveSessionRuntime(thread, recovery, runtimeTurns)
    const active = resolved.runtime ? recoverSessionActiveTurnMetadata(thread, recovery, resolved.runtime) : null
    return {
      ...record,
      thread: {
        ...thread,
        ...(resolved.patch ?? {}),
        ...(active ? {
          activeTurnReasoningEffort: active.reasoningEffort,
          activeTurnStartedAtMs: active.startedAtMs,
        } : {}),
      },
    }
  } catch {
    return result
  }
}

async function mergeSessionRuntimeIntoThreadListResult(result: unknown, runtimeTurns: RuntimeTurns): Promise<unknown> {
  const record = asRecord(result)
  const data = Array.isArray(record?.data) ? record.data : null
  if (!record || !data) return result
  let changed = false
  const nextData = await Promise.all(data.map(async (value) => {
    const thread = asRecord(value)
    const sessionPath = readNonEmptyString(thread?.path)
    if (!thread || !readNonEmptyString(thread.id) || !sessionPath || !isAbsolute(sessionPath)) return value
    // Explicit terminal states cannot be revived. The one exception is an
    // idle thread whose final interruption may belong to an exited writer.
    if (hasTerminalSessionStatus(thread)) {
      if (asRecord(thread.status)?.type !== 'idle' || !Array.isArray(thread.turns)
        || asRecord(thread.turns.at(-1))?.status !== 'interrupted') return value
    }
    // Bound open descriptors and 4 MiB tail buffers across all tabs/pages.
    // Transfer the slot directly to a waiter so a new list cannot cut in.
    if (activeListReads < LIST_RUNTIME_READ_LIMIT) activeListReads++
    else await new Promise<void>(resolve => waitingListReads.push(resolve))
    try {
      const recovery = await readSessionRuntimeRecovery(sessionPath, readNonEmptyString(thread.id))
      const { patch } = resolveSessionRuntime(thread, recovery, runtimeTurns)
      if (patch) {
        changed = true
        return { ...thread, ...patch }
      }
      // thread/list has no turns. Keep notLoaded as the ownership signal;
      // the separate outcome is for the sidebar only, never a reason to resume.
      if (asRecord(thread.status)?.type !== 'notLoaded' || thread.turnStatus != null
        || thread.inProgress || thread.activeTurnId || thread.active_turn_id
        || !Array.isArray(thread.turns) || thread.turns.length !== 0) return value
      const state = recovery.lifecycleByTurnId.get(recovery.currentTurnId)?.state
      if (!state || state === 'running') return value
      changed = true
      return { ...thread, turnStatus: state === 'aborted' ? 'interrupted' : state }
    } catch {
      return value
    } finally {
      const next = waitingListReads.shift()
      if (next) next()
      else activeListReads--
    }
  }))
  return changed ? { ...record, data: nextData } : result
}

function mergeSessionSkillInputsIntoTurnsFromMap(
  turns: unknown[],
  skillsByTurnId: Map<string, SessionRecoveredSkillInput[]>,
): unknown[] {
  const turnIds = new Set<string>()
  for (const turn of turns) {
    const turnRecord = asRecord(turn)
    const turnId = readNonEmptyString(turnRecord?.id)
    if (turnId) turnIds.add(turnId)
  }
  if (turnIds.size === 0) return turns

  if (skillsByTurnId.size === 0) return turns

  let changed = false
  const nextTurns = turns.map((turn) => {
    const turnRecord = asRecord(turn)
    const turnId = readNonEmptyString(turnRecord?.id)
    const skills = turnId ? skillsByTurnId.get(turnId) : undefined
    const items = Array.isArray(turnRecord?.items) ? turnRecord.items : null
    if (!turnRecord || !skills || skills.length === 0 || !items) return turn

    let targetUserMessageIndex = -1
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const itemRecord = asRecord(items[index])
      if (itemRecord?.type === 'userMessage' && Array.isArray(itemRecord.content)) {
        targetUserMessageIndex = index
        break
      }
    }
    if (targetUserMessageIndex < 0) return turn

    let addedToMessage = false
    const nextItems = items.map((item, index) => {
      const itemRecord = asRecord(item)
      const content = Array.isArray(itemRecord?.content) ? itemRecord.content : null
      if (index !== targetUserMessageIndex || itemRecord?.type !== 'userMessage' || !content) return item

      const existingSkillPaths = new Set(
        content.flatMap((contentItem) => {
          const contentRecord = asRecord(contentItem)
          const path = typeof contentRecord?.path === 'string' ? contentRecord.path.trim() : ''
          return contentRecord?.type === 'skill' && path ? [path] : []
        }),
      )
      const missingSkills = skills.filter((skill) => !existingSkillPaths.has(skill.path))
      if (missingSkills.length === 0) return item

      addedToMessage = true
      changed = true
      return {
        ...itemRecord,
        content: [
          ...content,
          ...missingSkills.map((skill) => ({ type: 'skill', name: skill.name, path: skill.path })),
        ],
      }
    })

    return addedToMessage ? { ...turnRecord, items: nextItems } : turn
  })

  return changed ? nextTurns : turns
}

export function mergeSessionSkillInputsIntoTurns(turns: unknown[], sessionLogRaw: string): unknown[] {
  return mergeSessionSkillInputsIntoTurnsFromMap(
    turns,
    buildSessionLogRecovery(sessionLogRaw).skillsByTurnId,
  )
}

async function mergeSessionSkillInputsIntoThreadResult(
  result: unknown,
  runtimeTurns: RuntimeTurns,
  options: { includeLastTurnContext?: boolean; includeTokenUsage?: boolean } = {},
): Promise<unknown> {
  const record = asRecord(result)
  const thread = asRecord(record?.thread)
  const turns = Array.isArray(thread?.turns) ? thread.turns : null
  const sessionPath = readNonEmptyString(thread?.path)
  if (!record || !thread) return result
  let recovery: SessionLogRecovery = {
    skillsByTurnId: new Map(),
    lastTurnContext: null,
    currentTurnId: '',
    lifecycleByTurnId: new Map(),
  }
  try {
    if (sessionPath && isAbsolute(sessionPath)) recovery = await readCachedSessionLogRecovery(sessionPath)
  } catch {
    // App-server thread metadata remains usable when the rollout file is
    // unavailable (for example, migrated or remote sessions).
  }

  try {
    const mergedTurns = turns && turns.length > 0
      ? mergeSessionSkillInputsIntoTurnsFromMap(turns, recovery.skillsByTurnId)
      : turns
    const { runtime: externalRuntime, patch: runtimePatch } = resolveSessionRuntime(thread, recovery, runtimeTurns)
    const activeTurn = recoverSessionActiveTurnMetadata(thread, recovery, externalRuntime)
    const activeTurnPatch = activeTurn
      ? {
          activeTurnReasoningEffort: activeTurn.reasoningEffort,
          activeTurnStartedAtMs: activeTurn.startedAtMs,
        }
      : null
    const recoveredEffort = options.includeLastTurnContext ? recovery.lastTurnContext?.effort : ''
    let tokenUsage: unknown
    if (options.includeTokenUsage && record.tokenUsage === undefined) {
      if (thread.tokenUsage !== undefined) tokenUsage = thread.tokenUsage
      else if (turns?.length || recovery.tokenUsage === null) tokenUsage = recovery.tokenUsage
    }
    if (mergedTurns === turns && !recoveredEffort && !runtimePatch && !activeTurnPatch && tokenUsage === undefined) return result
    return {
      ...record,
      thread: {
        ...thread,
        ...(mergedTurns ? { turns: mergedTurns } : {}),
        ...(runtimePatch ?? {}),
        ...(activeTurnPatch ?? {}),
      },
      ...(recoveredEffort ? { reasoningEffort: recoveredEffort } : {}),
      ...(tokenUsage !== undefined ? { tokenUsage } : {}),
    }
  } catch {
    return result
  }
}

const SSE_PENDING_FRAME_LIMIT = 256
const SSE_PENDING_BYTES_LIMIT = 512 * 1024
const SSE_PENDING_MEDIA_LIMIT = 8
const API_PERF_MS_THRESHOLD = readNumberEnvConfig(ENV_KEYS.apiPerfMsThreshold, DEFAULT_API_PERF_MS_THRESHOLD)
const API_PERF_BODY_MB_THRESHOLD = readNumberEnvConfig(ENV_KEYS.apiPerfBodyMbThreshold, DEFAULT_API_PERF_BODY_MB_THRESHOLD)

function getChunkByteLength(chunk: unknown, encoding?: BufferEncoding): number {
  if (typeof chunk === 'string') {
    return Buffer.byteLength(chunk, encoding)
  }
  if (chunk instanceof Uint8Array) {
    return chunk.byteLength
  }
  if (ArrayBuffer.isView(chunk)) {
    return chunk.byteLength
  }
  if (chunk instanceof ArrayBuffer) {
    return chunk.byteLength
  }
  return 0
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function isInlineDataUrl(value: string): boolean {
  return /^data:/iu.test(value.trim())
}

function inferImageMimeTypeFromBytes(bytes: Uint8Array): string | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif'
  }
  return null
}

function inferImageMimeTypeFromBase64(value: string): string | null {
  const compact = value.trim().replace(/\s+/gu, '')
  if (compact.length < 32 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(compact)) return null
  try {
    return inferImageMimeTypeFromBytes(Buffer.from(compact.slice(0, 64), 'base64'))
  } catch {
    return null
  }
}

function normalizeBase64ImageDataUrl(value: string, mimeType: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  if (isInlineDataUrl(trimmed)) {
    return /^data:image\//iu.test(trimmed) ? trimmed : null
  }
  const compact = trimmed.replace(/\s+/gu, '')
  const inferredMimeType = inferImageMimeTypeFromBase64(compact)
  if (!inferredMimeType) return null
  const normalizedMimeType = mimeType.trim().toLowerCase()
  const finalMimeType = normalizedMimeType.startsWith('image/') && normalizedMimeType !== 'image/*'
    ? normalizedMimeType
    : inferredMimeType
  return `data:${finalMimeType};base64,${compact}`
}

function extensionFromMimeType(mimeType: string): string {
  const normalized = mimeType.trim().toLowerCase()
  if (normalized === 'image/png') return '.png'
  if (normalized === 'image/jpeg') return '.jpg'
  if (normalized === 'image/webp') return '.webp'
  if (normalized === 'image/gif') return '.gif'
  if (normalized === 'image/avif') return '.avif'
  if (normalized === 'image/bmp') return '.bmp'
  if (normalized === 'image/svg+xml') return '.svg'
  if (normalized === 'application/pdf') return '.pdf'
  return ''
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function toAttachmentLinkTarget(block: Record<string, unknown>, fallback: string): string {
  const candidate = asNonEmptyString(block.path)
    ?? asNonEmptyString(block.file_path)
    ?? asNonEmptyString(block.filename)
    ?? asNonEmptyString(block.file_id)
    ?? fallback
  if (candidate.startsWith('file://')) return candidate
  if (candidate.startsWith('/')) return `file://${candidate}`
  return `attachment://${candidate}`
}

async function persistInlineDataUrlToLocalFile(dataUrl: string, prefix: 'generated-image' | 'inline-image' | 'inline-file'): Promise<string | null> {
  const trimmed = dataUrl.trim()
  const match = /^data:([^;,]*)(;base64)?,(.*)$/isu.exec(trimmed)
  if (!match) return null
  const mimeType = (match[1] ?? '').trim().toLowerCase()
  const ext = extensionFromMimeType(mimeType)
  if (prefix !== 'inline-file' && (!mimeType.startsWith('image/') || !ext)) return null
  const encodedPayload = match[3] ?? ''
  let bytes: Buffer
  try {
    bytes = match[2]
      ? Buffer.from(encodedPayload, 'base64')
      : Buffer.from(decodeURIComponent(encodedPayload), 'utf8')
  } catch {
    return null
  }
  if (bytes.length === 0) return null

  const hash = createHash('sha1').update(bytes).digest('hex')
  const mediaDir = join(tmpdir(), 'codes-inline-media')
  await mkdir(mediaDir, { recursive: true })
  const fileName = `${prefix}-${hash}${ext}`
  const filePath = join(mediaDir, fileName)
  if (await stat(filePath).catch(() => null)) return filePath
  const temporary = filePath + '.' + randomUUID()
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
    await rename(temporary, filePath)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
  return filePath
}

function toLocalImageProxyUrl(path: string): string {
  return `/codex-local-image?path=${encodeURIComponent(path)}`
}

async function saveToolImage(dataUrl: string): Promise<string | null> {
  const path = await persistInlineDataUrlToLocalFile(dataUrl, 'generated-image')
  return path ? toLocalImageProxyUrl(path) : null
}

const INLINE_IMAGE_FIELD_NAMES = new Set([
  'b64_json',
  'image',
  'image_url',
  'images',
  'result',
  'url',
])

type InlinePayloadSanitizeContext = {
  turnId: string
  itemId: string
  blockIndex: number
  fieldName?: string
}

function isPotentialInlineImageField(fieldName: string | undefined): boolean {
  return typeof fieldName === 'string' && INLINE_IMAGE_FIELD_NAMES.has(fieldName)
}

async function sanitizeInlineImageString(
  value: string,
  fieldName?: string,
): Promise<{ value: string; changed: boolean }> {
  if (!isPotentialInlineImageField(fieldName)) {
    return { value, changed: false }
  }

  const dataUrl = normalizeBase64ImageDataUrl(value, 'image/*')
  if (!dataUrl) return { value, changed: false }

  const localUrl = await persistInlineDataUrlToLocalFile(dataUrl, 'inline-image')
  if (!localUrl) return { value, changed: false }

  return { value: toLocalImageProxyUrl(localUrl), changed: true }
}

const GENERATED_IMAGE_FIELDS = ['result', 'b64_json', 'image', 'url', 'image_url']

async function externalizeGeneratedImage(
  record: Record<string, unknown>,
  preview = false,
): Promise<Record<string, unknown>> {
  const mimeType = asNonEmptyString(record.mime_type) ?? asNonEmptyString(record.mimeType) ?? 'image/*'
  let output: Record<string, unknown> | undefined
  let primary: string | undefined
  let path: string | undefined
  // A generated image can have several aliases. Prefer the actual result over
  // an accompanying preview URL, and only discard data we have saved.
  for (const key of GENERATED_IMAGE_FIELDS) {
    const raw = record[key]
    if (typeof raw !== 'string') continue
    const dataUrl = normalizeBase64ImageDataUrl(raw, mimeType)
    if (!dataUrl) continue
    const saved = dataUrl === primary ? path : await persistInlineDataUrlToLocalFile(dataUrl, 'generated-image').catch(() => null)
    if (!saved) continue
    if (!output) {
      primary = dataUrl
      path = saved
      output = preview ? { ...record } : { ...record, type: 'imageView', generatedImage: true, path }
    }
    if (saved !== path || key === 'url' || key === 'image_url' || (preview && key === 'result')) {
      output[key] = toLocalImageProxyUrl(saved)
    } else {
      delete output[key]
    }
  }
  if (preview && output && path && !output.result) output.result = toLocalImageProxyUrl(path)
  return output ?? record
}

async function sanitizeInlineUserContentBlock(
  block: unknown,
  context: InlinePayloadSanitizeContext,
): Promise<unknown> {
  const record = asRecord(block)
  if (!record) return block

  const type = asNonEmptyString(record.type) ?? ''
  const imageUrl = asNonEmptyString(record.url) ?? asNonEmptyString(record.image_url)
  if (imageUrl && isInlineDataUrl(imageUrl)) {
    const localUrl = await persistInlineDataUrlToLocalFile(imageUrl, 'inline-image')
    if (localUrl) {
      const nextRecord = { ...record }
      if (typeof record.url === 'string') {
        nextRecord.url = toLocalImageProxyUrl(localUrl)
      }
      if (typeof record.image_url === 'string') {
        nextRecord.image_url = toLocalImageProxyUrl(localUrl)
      }
      return {
        ...nextRecord,
        type: 'image',
      }
    }
    return block
  }

  const inlineFileData = asNonEmptyString(record.file_data)
    ?? asNonEmptyString(record.data)
    ?? asNonEmptyString(record.base64)
  if ((type.includes('file') || type === 'input_file' || type === 'file') && inlineFileData) {
    const mimeType = asNonEmptyString(record.mime_type) ?? 'application/octet-stream'
    const fileDataUrl = `data:${mimeType};base64,${inlineFileData}`
    const localUrl = await persistInlineDataUrlToLocalFile(fileDataUrl, 'inline-file')
    if (localUrl) {
      return {
        type: 'text',
        text: `File attachment: ${localUrl}`,
      }
    }
    const target = toAttachmentLinkTarget(record, `inline-file/${context.turnId}/${context.itemId}/${String(context.blockIndex)}`)
    return {
      type: 'text',
      text: `File attachment: ${target}`,
    }
  }

  return block
}

async function sanitizeInlinePayloadDeep(
  value: unknown,
  context: InlinePayloadSanitizeContext,
): Promise<{ value: unknown; changed: boolean }> {
  const record = asRecord(value)
  if (record?.type === 'imageGeneration' || record?.type === 'image_generation') {
    const image = await externalizeGeneratedImage(record)
    return { value: image, changed: image !== value }
  }

  const maybeBlock = await sanitizeInlineUserContentBlock(value, context)
  if (maybeBlock !== value) {
    return { value: maybeBlock, changed: true }
  }

  if (typeof value === 'string') {
    return sanitizeInlineImageString(value, context.fieldName)
  }

  if (Array.isArray(value)) {
    let changed = false
    const nextArray: unknown[] = []
    for (let index = 0; index < value.length; index += 1) {
      const nested = await sanitizeInlinePayloadDeep(value[index], {
        turnId: context.turnId,
        itemId: context.itemId,
        blockIndex: index,
        fieldName: context.fieldName,
      })
      if (nested.changed) changed = true
      nextArray.push(nested.value)
    }
    return changed ? { value: nextArray, changed: true } : { value, changed: false }
  }

  if (!record) return { value, changed: false }

  let changed = false
  const nextRecord: Record<string, unknown> = {}
  for (const [key, nestedValue] of Object.entries(record)) {
    const nested = await sanitizeInlinePayloadDeep(nestedValue, {
      turnId: context.turnId,
      itemId: context.itemId,
      blockIndex: context.blockIndex,
      fieldName: key,
    })
    if (nested.changed) changed = true
    nextRecord[key] = nested.value
  }

  return changed ? { value: nextRecord, changed: true } : { value, changed: false }
}

function isInlineImage(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const text = value.trimStart()
  if (/^data:image\//iu.test(text)) return true
  // Check only the signature before admitting a bare base64 image. The full
  // validation and conversion are shared across browser subscriptions.
  return text.length >= 32 && !!inferImageMimeTypeFromBase64(text.slice(0, 64))
}

function hasInlineMedia(notification: BridgeNotification): boolean {
  if (notification.method !== 'item/started' && notification.method !== 'item/completed') return false
  const item = asRecord(asRecord(notification.params)?.item)
  if (hasToolImages(item)) return true
  if (item?.type === 'imageGeneration' || item?.type === 'image_generation') {
    return GENERATED_IMAGE_FIELDS.some(key => isInlineImage(item[key]))
  }
  return item?.type === 'userMessage' && (
    (Array.isArray(item.images) && item.images.some(isInlineImage))
    || (Array.isArray(item.content) && item.content.some(value => {
      const block = asRecord(value)
      return isInlineImage(block?.url) || isInlineImage(block?.image_url)
    }))
  )
}

async function externalizeLiveMedia(event: BridgeNotification): Promise<BridgeNotification> {
  const params = asRecord(event.params)!
  const item = asRecord(params.item)!
  if (hasToolImages(item)) {
    return { ...event, params: { ...params, item: await resolveToolImages(item, saveToolImage) } }
  }
  const next = item.type === 'userMessage'
    ? (await sanitizeInlinePayloadDeep(item, {
      turnId: readNonEmptyString(params.turnId), itemId: readNonEmptyString(item.id), blockIndex: 0,
    })).value
    : await externalizeGeneratedImage(item, event.method === 'item/started')
  return next === item ? event : { ...event, params: { ...params, item: next } }
}

function publicHistoryItem(item: Record<string, unknown>, turnId: string, incremental = false): Record<string, unknown> {
  if (item.type === 'reasoning') {
    const summary = Array.isArray(item.summary) ? item.summary.filter(line => typeof line === 'string' && line.trim()) : []
    const progress: Record<string, unknown> = { type: 'reasoning', id: readNonEmptyString(item.id), summary }
    for (const key of ['startedAtMs', 'completedAtMs']) {
      if (item[key] === null || typeof item[key] === 'number') progress[key] = item[key]
    }
    return progress
  }
  const visible = item.type === 'commandExecution'
    ? compactCommandActions(withoutPrivateFields(item))
    : withoutPrivateFields(item)
  if (item.type !== 'userMessage' || !Array.isArray(item.content)) return visible
  const content = []
  let changed = false
  for (const [index, value] of item.content.entries()) {
    const block = asRecord(value)
    if (!block || block.type === 'reasoning' || hiddenTurnItem(block)) continue
    // Only the original position identifies a saved image. The public array
    // can be shorter if a preceding block was private or unsupported.
    const next = publicUserInput(block, item, turnId, index, content.length, incremental)
    if (!next) continue
    changed ||= next !== value
    content.push(next)
  }
  return changed || content.length !== item.content.length ? { ...visible, content } : visible
}

export async function sanitizeThreadTurnsInlinePayloads(method: string, result: unknown, incremental = false): Promise<unknown> {
  if (!THREAD_METHODS_WITH_TURNS.has(method)) return result

  const record = asRecord(result)
  const thread = asRecord(record?.thread)
  const turns = Array.isArray(thread?.turns) ? thread.turns : null
  if (!record || !thread || !turns || turns.length === 0) return result

  let changed = false
  const nextTurns: unknown[] = []
  for (let turnIndex = 0; turnIndex < turns.length; turnIndex += 1) {
    const turn = turns[turnIndex]
    const turnRecord = asRecord(turn)
    const turnId = readNonEmptyString(turnRecord?.id)
    const items = Array.isArray(turnRecord?.items) ? turnRecord.items : null
    if (!turnRecord || !items) {
      nextTurns.push(turn)
      continue
    }

    let itemChanged = false
    let hiddenTailId = ''
    const nextItems: unknown[] = []
    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      const item = items[itemIndex]
      const itemRecord = asRecord(item)
      const itemId = asNonEmptyString(itemRecord?.id) ?? 'item'
      if (!itemRecord) {
        nextItems.push(item)
        continue
      }
      if (hiddenTurnItem(itemRecord)) {
        itemChanged = true
        if (itemIndex === items.length - 1) hiddenTailId = readNonEmptyString(itemRecord.id)
        continue
      }
      const split = splitToolImages(publicHistoryItem(itemRecord, turnId, incremental))
      const visible = hasToolImages(split) ? await resolveToolImages(split, saveToolImage) : split
      const sanitizedItem = await sanitizeInlinePayloadDeep(visible, {
        turnId: turnId || 'turn',
        itemId,
        blockIndex: itemIndex + turnIndex,
      })
      itemChanged ||= visible !== item || sanitizedItem.changed
      nextItems.push(sanitizedItem.value)
    }

    if (!itemChanged) {
      nextTurns.push(turn)
      continue
    }
    changed = true
    nextTurns.push({
      ...turnRecord,
      items: nextItems,
      ...(hiddenTailId ? { lastItemId: hiddenTailId } : {}),
    })
  }

  if (!changed) return result
  return {
    ...record,
    thread: {
      ...thread,
      turns: nextTurns,
    },
  }
}

const PUBLIC_TURN_ITEM_FIELDS: Record<string, string[]> = {
  agentMessage: ['text', 'phase'],
  userMessage: ['clientId'],
  plan: ['text'],
  commandExecution: ['command', 'cwd', 'processId', 'commandActions', 'aggregatedOutput', 'exitCode', 'durationMs'],
  fileChange: ['changes'],
  turnDiff: ['diff', 'fileChanges'],
  mcpToolCall: ['server', 'tool', 'arguments', 'result', 'error', 'durationMs'],
  dynamicToolCall: ['namespace', 'tool', 'arguments', 'contentItems', 'success', 'durationMs'],
  functionCallOutput: ['namespace', 'name', 'output'],
  collabAgentToolCall: ['tool', 'senderThreadId', 'receiverThreadIds', 'prompt', 'agentsStates', 'model'],
  subAgentActivity: ['kind', 'agentThreadId', 'agentPath', 'model', 'reasoningEffort'],
  webSearch: ['query', 'action'],
  imageView: ['path', 'generatedImage'],
  imageGeneration: [...GENERATED_IMAGE_FIELDS, 'mimeType', 'mime_type', 'savedPath', 'fileId', 'failure', 'revisedPrompt'],
  enteredReviewMode: ['review'],
  exitedReviewMode: ['review'],
  contextCompaction: [],
  hookPrompt: ['fragments'],
  sleep: ['durationMs'],
}
const PUBLIC_TURN_ITEM_METADATA = [
  'id', 'type', 'status', 'startedAtMs', 'completedAtMs', 'startedAt', 'completedAt', 'createdAt', 'timestamp',
  'outputDeferred', 'imagesDeferred',
]
const PUBLIC_USER_INPUT_FIELDS: Record<string, string[]> = {
  text: ['text'],
  image: ['url', 'detail', 'name'],
  input_image: ['image_url', 'url', 'detail', 'name'],
  localImage: ['path', 'detail'],
  local_image: ['path', 'detail'],
  audio: ['url', 'fileId'],
  localAudio: ['path'],
  skill: ['name', 'path'],
  mention: ['name', 'path'],
}

function publicUserInput(
  block: Record<string, unknown>, item: Record<string, unknown>, turnId: string,
  index: number, visibleIndex: number, incremental: boolean,
): Record<string, unknown> | null {
  const { type } = block
  // Full history retains e.g. text elements and file inputs. Narrowly project
  // image references here too so upstream cannot supply imageContentIndex.
  const hasImageMetadata = 'imageRef' in block || 'imageContentIndex' in block || (type === 'image' && 'fileId' in block)
  if (!incremental && !hasImageMetadata) {
    return withoutPrivateFields(block)
  }
  if (typeof type !== 'string' || !Object.hasOwn(PUBLIC_USER_INPUT_FIELDS, type)) return null
  const result: Record<string, unknown> = { type }
  for (const field of PUBLIC_USER_INPUT_FIELDS[type]) {
    if (typeof block[field] === 'string') result[field] = block[field]
  }
  if (type !== 'image' || readNonEmptyString(result.url)) return result
  const itemId = readNonEmptyString(item.id)
  if (!turnId || !itemId || (item.turnId != null && item.turnId !== turnId)) return null
  if ('imageRef' in block) {
    const ref = asRecord(block.imageRef)
    if (ref?.turnId !== turnId || ref.itemId !== itemId || ref.index !== index) return null
    const { sourceKey } = ref
    if (sourceKey != null && !readNonEmptyString(sourceKey)) return null
    result.imageRef = { turnId, itemId, index, ...(sourceKey != null ? { sourceKey } : {}) }
  } else if (readNonEmptyString(block.fileId)) {
    result.fileId = block.fileId
  } else return null
  if (visibleIndex !== index) result.imageContentIndex = index
  return result
}

function publicTurnItems(items: Record<string, unknown>[], turnId: string): Record<string, unknown>[] {
  const visible = []
  for (const item of items) {
    const type = item.type
    if (typeof type !== 'string' || !Object.hasOwn(PUBLIC_TURN_ITEM_FIELDS, type) || hiddenTurnItem(item)) continue
    const next: Record<string, unknown> = {}
    for (const field of [...PUBLIC_TURN_ITEM_METADATA, ...PUBLIC_TURN_ITEM_FIELDS[type]]) {
      if (item[field] !== undefined) next[field] = item[field]
    }
    if (type === 'imageGeneration') {
      const ref = asRecord(item.imageRef)
      if (ref?.turnId === turnId && ref.itemId === item.id && ref.index === 0) {
        next.imageRef = { turnId, itemId: item.id, index: 0 }
      }
    }
    if (type === 'userMessage') {
      // Keep full content positions until the common user projection runs.
      next.content = Array.isArray(item.content) ? item.content : []
      for (const field of ['images', 'localImages', 'local_images']) {
        const images = item[field]
        if (Array.isArray(images)) next[field] = images.filter(image => typeof image === 'string')
      }
    }
    visible.push(next)
  }
  return visible
}

function trimThreadTurnsInRpcResult(method: string, result: unknown): unknown {
  if (!THREAD_METHODS_WITH_TURNS.has(method)) return result

  const record = asRecord(result)
  const thread = asRecord(record?.thread)
  const turns = Array.isArray(thread?.turns) ? thread.turns : null
  if (!record || !thread || !turns || turns.length <= THREAD_RESPONSE_TURN_LIMIT) return result
  const startTurnIndex = Math.max(0, turns.length - THREAD_RESPONSE_TURN_LIMIT)

  return {
    ...record,
    threadTurnStartIndex: startTurnIndex,
    thread: {
      ...thread,
      turns: turns.slice(startTurnIndex),
    },
  }
}

function getErrorMessage(payload: unknown, fallback: string): string {
  if (payload instanceof Error && payload.message.trim().length > 0) {
    return payload.message
  }

  const record = asRecord(payload)
  if (!record) return fallback

  const error = record.error
  if (typeof error === 'string' && error.length > 0) return error

  const nestedError = asRecord(error)
  if (nestedError && typeof nestedError.message === 'string' && nestedError.message.length > 0) {
    return nestedError.message
  }

  return fallback
}

export function isUnauthenticatedRateLimitError(error: unknown): boolean {
  const message = getErrorMessage(error, '').toLowerCase()
  return message.includes('authentication required') && message.includes('rate limits')
}

export function isEmptyThreadReadError(error: unknown): boolean {
  const message = getErrorMessage(error, '').toLowerCase()
  return message.includes('failed to read thread') && message.includes('rollout') && message.includes('is empty')
}

const warnedCodexAuthReadFailures = new Set<string>()

function getErrorCode(error: unknown): string | null {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : null
}

function getCodexAuthReadErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim().length > 0
    ? error.message
    : String(error)
}

function warnCodexAuthReadFailure(authPath: string, error: unknown): void {
  const message = getCodexAuthReadErrorMessage(error)
  const warningKey = `${authPath}:${message}`
  if (warnedCodexAuthReadFailures.has(warningKey)) return
  warnedCodexAuthReadFailures.add(warningKey)
  console.warn('[codex-auth] Unable to read Codex auth state', { path: authPath, error: message })
}

export async function hasUsableCodexAuth(): Promise<boolean> {
  const authPath = getCodexAuthPath()
  try {
    const raw = await readFile(authPath, 'utf8')
    const auth = JSON.parse(raw) as CodexAuth
    return Boolean(auth.tokens?.access_token?.trim() || auth.tokens?.refresh_token?.trim())
  } catch (error) {
    if (getErrorCode(error) !== 'ENOENT') {
      warnCodexAuthReadFailure(authPath, error)
    }
    return false
  }
}

function setJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

function logProviderModelDiscoveryWarning(message: string, details: Record<string, unknown>): void {
  console.warn('[codex-provider-models]', message, details)
}

function isTimeoutError(payload: unknown): boolean {
  return payload instanceof Error && (payload.name === 'AbortError' || payload.name === 'TimeoutError')
}

function formatProjectlessDateSegment(date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function buildProjectlessPromptSlug(prompt: string | null): string {
  const slug = prompt
    ?.toLowerCase()
    .match(/[a-z0-9]+/g)
    ?.slice(0, 6)
    .join('-')
    .slice(0, PROJECTLESS_THREAD_SLUG_MAX_LENGTH)
  return slug && slug.length > 0 ? slug : 'new-chat'
}

async function ensureRealDirectory(path: string, label: string): Promise<void> {
  const info = await lstat(path)
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new Error(`${label} must be a real directory`)
  }
}

async function createProjectlessThreadDirectory(prompt: string | null): Promise<{ cwd: string; outputDirectory: string; workspaceRoot: string }> {
  const workspaceRoot = join(homedir(), 'Documents', 'Codex')
  await mkdir(workspaceRoot, { recursive: true })
  await ensureRealDirectory(workspaceRoot, 'Projectless workspace root')

  const dateDir = join(workspaceRoot, formatProjectlessDateSegment())
  await mkdir(dateDir, { recursive: true })
  await ensureRealDirectory(dateDir, 'Projectless thread date directory')

  const slug = buildProjectlessPromptSlug(prompt)
  for (let index = 0; index < PROJECTLESS_THREAD_DIRECTORY_MAX_ATTEMPTS; index += 1) {
    const folderName = index === 0 ? slug : `${slug}-${index + 1}`
    const cwd = join(dateDir, folderName)
    try {
      await mkdir(cwd, { recursive: false })
      return { cwd, outputDirectory: cwd, workspaceRoot }
    } catch {
      try {
        await stat(cwd)
      } catch {
        throw new Error('Failed to create new chat folder')
      }
    }
  }

  throw new Error('Unable to create a unique new chat folder')
}

function normalizeGithubCloneUrl(rawUrl: string): { url: string; repoName: string } {
  const trimmedUrl = rawUrl.trim()
  if (!trimmedUrl) throw new Error('Missing GitHub repository URL')

  const sshMatch = trimmedUrl.match(/^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/u)
  if (sshMatch) {
    const repoName = sshMatch[2]
    return { url: `git@github.com:${sshMatch[1]}/${repoName}.git`, repoName }
  }

  let parsed: URL
  try {
    parsed = new URL(trimmedUrl)
  } catch {
    throw new Error('Enter a valid GitHub repository URL')
  }
  if (parsed.hostname.toLowerCase() !== 'github.com') {
    throw new Error('Only github.com repository URLs are supported')
  }
  const segments = parsed.pathname.split('/').filter(Boolean)
  if (segments.length < 2) {
    throw new Error('Enter a GitHub repository URL with owner and repository name')
  }
  const owner = segments[0]
  const repoName = segments[1].replace(/\.git$/iu, '')
  if (!/^[A-Za-z0-9_.-]+$/u.test(owner) || !/^[A-Za-z0-9_.-]+$/u.test(repoName)) {
    throw new Error('GitHub repository owner or name contains unsupported characters')
  }
  return { url: `https://github.com/${owner}/${repoName}.git`, repoName }
}

async function cloneGithubRepositoryIntoBase(rawUrl: string, rawBasePath: string): Promise<string> {
  const basePath = rawBasePath.trim()
  if (!basePath) throw new Error('Missing clone destination folder')
  const normalizedBasePath = isAbsolute(basePath) ? basePath : resolve(basePath)
  await ensureRealDirectory(normalizedBasePath, 'Clone destination folder')

  const { url, repoName } = normalizeGithubCloneUrl(rawUrl)
  const targetPath = join(normalizedBasePath, repoName)
  try {
    await stat(targetPath)
    throw new Error(`Destination already exists: ${targetPath}`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
  }

  try {
    await runCommand('git', ['clone', url, targetPath], { cwd: normalizedBasePath, timeoutMs: 5 * 60_000 })
  } catch (error) {
    await rm(targetPath, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
  await persistWorkspaceRoot(targetPath, '')
  return targetPath
}

function normalizeHeaderValue(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return null
}

function normalizeQueryParams(value: unknown): URLSearchParams {
  const params = new URLSearchParams()
  const record = asRecord(value)
  if (!record) return params

  for (const [key, rawValue] of Object.entries(record)) {
    const normalized = normalizeHeaderValue(rawValue)
    if (!normalized) continue
    params.set(key, normalized)
  }

  return params
}

function buildProviderModelsUrl(baseUrl: string, queryParams: unknown): URL {
  const url = new URL(baseUrl)
  url.pathname = url.pathname.endsWith('/') ? `${url.pathname}models` : `${url.pathname}/models`
  const extraParams = normalizeQueryParams(queryParams)
  for (const [key, value] of extraParams.entries()) {
    url.searchParams.set(key, value)
  }
  return url
}

function normalizeProviderModelsData(payload: unknown): string[] {
  const record = asRecord(payload)
  const rows = Array.isArray(record?.data) ? record.data : null
  if (!rows) {
    throw new Error('provider /models payload is missing a data array')
  }

  const ids: string[] = []
  for (const row of rows) {
    const entry = asRecord(row)
    const candidate = readNonEmptyString(entry?.id)
    if (!candidate || ids.includes(candidate)) continue
    ids.push(candidate)
  }
  return ids
}

async function readCodexBackedModels(appServer: AppServerProcess): Promise<unknown[]> {
  const payload = asRecord(await appServer.rpc('model/list', {}))
  return Array.isArray(payload?.data) ? payload.data : []
}

async function readProviderBackedModelIds(appServer: AppServerProcess): Promise<ProviderModelsResponse> {
  const configPayload = asRecord(await appServer.rpc('config/read', {}))
  const config = asRecord(configPayload?.config)
  const providerId = readNonEmptyString(config?.model_provider)
  if (!providerId) {
    return { data: [], providerId: '', source: 'provider' }
  }

  const providers = asRecord(config?.model_providers)
  const provider = asRecord(providers?.[providerId])
  if (!provider) {
    logProviderModelDiscoveryWarning('configured provider is missing from model_providers', { providerId })
    return { data: [], providerId, source: 'provider' }
  }

  const wireApi = readNonEmptyString(provider.wire_api)
  if (wireApi !== 'responses') {
    return { data: [], providerId, source: 'provider' }
  }

  const baseUrl = readNonEmptyString(provider.base_url)
  if (!baseUrl) {
    logProviderModelDiscoveryWarning('responses provider is missing base_url', { providerId })
    return { data: [], providerId, source: 'provider' }
  }

  const headers = new Headers()
  const configuredHeaders = asRecord(provider.http_headers)
  if (configuredHeaders) {
    for (const [key, rawValue] of Object.entries(configuredHeaders)) {
      const normalized = normalizeHeaderValue(rawValue)
      if (!normalized) continue
      headers.set(key, normalized)
    }
  }

  const bearerToken = readNonEmptyString(provider.experimental_bearer_token)
  if (bearerToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${bearerToken}`)
  }

  const envKey = readNonEmptyString(provider.env_key)
  const envHttpHeaders = asRecord(provider.env_http_headers)
  if (envKey || envHttpHeaders) {
    logProviderModelDiscoveryWarning('provider discovery skipped env-backed auth/header expansion', {
      providerId,
      hasEnvKey: Boolean(envKey),
      hasEnvHttpHeaders: Boolean(envHttpHeaders),
    })
  }

  let requestUrl: URL
  try {
    requestUrl = buildProviderModelsUrl(baseUrl, provider.query_params)
  } catch (error) {
    logProviderModelDiscoveryWarning('provider /models URL was invalid', {
      providerId,
      error: getErrorMessage(error, 'invalid url'),
    })
    return { data: [], providerId, source: 'provider' }
  }

  let response: Response
  try {
    response = await fetch(requestUrl, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(PROVIDER_MODELS_FETCH_TIMEOUT_MS),
    })
  } catch (error) {
    logProviderModelDiscoveryWarning('provider /models request failed', {
      providerId,
      error: isTimeoutError(error) ? `request timed out after ${PROVIDER_MODELS_FETCH_TIMEOUT_MS}ms` : getErrorMessage(error, 'network error'),
    })
    return { data: [], providerId, source: 'provider' }
  }

  let payload: unknown = null
  try {
    payload = await response.json()
  } catch (error) {
    logProviderModelDiscoveryWarning('provider /models response was not valid JSON', {
      providerId,
      status: response.status,
      error: getErrorMessage(error, 'invalid json'),
    })
    return { data: [], providerId, source: 'provider' }
  }

  if (!response.ok) {
    logProviderModelDiscoveryWarning('provider /models request returned non-2xx', {
      providerId,
      status: response.status,
      statusText: response.statusText,
    })
    return { data: [], providerId, source: 'provider' }
  }

  try {
    return {
      data: normalizeProviderModelsData(payload),
      providerId,
      source: 'provider',
    }
  } catch (error) {
    logProviderModelDiscoveryWarning('provider /models payload was invalid', {
      providerId,
      error: getErrorMessage(error, 'invalid payload'),
    })
    return { data: [], providerId, source: 'provider' }
  }
}

function readNonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0 ? value : ''
}

function parseGeneratedThreadTitle(text: string): string {
  const raw = text.trim().replace(/^```(?:json)?\s*/iu, '').replace(/\s*```$/u, '').trim()
  if (!raw) return ''
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start < 0 || end <= start) return ''
    try {
      value = JSON.parse(raw.slice(start, end + 1))
    } catch {
      return ''
    }
  }
  const title = readNonEmptyString(asRecord(value)?.title)
  return title.replace(/\s+/gu, ' ').trim().slice(0, 80)
}

function titleAnswerText(value: unknown): string {
  const item = asRecord(value)
  if (item?.type !== 'agentMessage' || (item.phase && item.phase !== 'final_answer')) return ''
  return readNonEmptyString(item.text)
}

function readThreadArchiveFallbackName(threadReadResult: unknown): string {
  const record = asRecord(threadReadResult)
  const thread = asRecord(record?.thread)
  return (
    readNonEmptyString(thread?.name)
    || readNonEmptyString(thread?.title)
    || readNonEmptyString(thread?.preview)
    || 'Untitled thread'
  )
}

function isArchivedThreadReadResult(threadReadResult: unknown): boolean {
  const record = asRecord(threadReadResult)
  const thread = asRecord(record?.thread)
  const sessionPath = readNonEmptyString(thread?.path)
  return sessionPath.split(/[\\/]+/u).includes('archived_sessions')
}

export async function callRpcWithArchiveRecovery(
  appServer: RpcExecutor,
  method: string,
  params: unknown,
): Promise<unknown> {
  try {
    return await appServer.rpc(method, params ?? null)
  } catch (error) {
    if (method !== 'thread/archive') {
      throw error
    }

    const paramsRecord = asRecord(params)
    const threadId = readNonEmptyString(paramsRecord?.threadId)
    const errorMessage = getErrorMessage(error, '')
    if (!threadId || !errorMessage.includes('no rollout found')) {
      throw error
    }

    let threadReadResult: unknown = null
    try {
      threadReadResult = await appServer.rpc('thread/read', {
        threadId,
        includeTurns: false,
      })
      if (isArchivedThreadReadResult(threadReadResult)) {
        return null
      }
    } catch {
      // If metadata cannot be read, still try materializing a title before retrying archive.
    }

    await appServer.rpc('thread/name/set', {
      threadId,
      name: readThreadArchiveFallbackName(threadReadResult),
    })
    return appServer.rpc(method, params ?? null)
  }
}

type TerminalQuickCommand = {
  label: string
  value: string
  source: 'package' | 'script' | 'make'
}

async function listTerminalQuickCommands(cwd: string): Promise<TerminalQuickCommand[]> {
  const normalizedCwd = isAbsolute(cwd) ? cwd : resolve(cwd)
  const info = await stat(normalizedCwd)
  if (!info.isDirectory()) {
    throw new Error('Terminal cwd is not a directory')
  }

  const commands: TerminalQuickCommand[] = []
  const seen = new Set<string>()
  const addCommand = (command: TerminalQuickCommand) => {
    if (!command.value || seen.has(command.value)) return
    seen.add(command.value)
    commands.push(command)
  }

  await addPackageJsonCommands(normalizedCwd, addCommand)
  await addMakefileCommands(normalizedCwd, addCommand)
  await addRootScriptCommands(normalizedCwd, addCommand)
  await addScriptsDirectoryCommands(normalizedCwd, addCommand)
  return commands
}

async function addPackageJsonCommands(
  cwd: string,
  addCommand: (command: TerminalQuickCommand) => void,
): Promise<void> {
  try {
    const raw = await readFile(join(cwd, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw) as unknown
    const record = asRecord(parsed)
    const scripts = asRecord(record?.scripts)
    if (!scripts) return
    const packageManager = resolvePackageManager(cwd)
    for (const scriptName of Object.keys(scripts)) {
      if (typeof scripts[scriptName] !== 'string') continue
      const value = formatPackageScriptCommand(packageManager, scriptName)
      addCommand({
        label: value,
        value,
        source: 'package',
      })
    }
  } catch {
    // A project without package.json simply has no package quick commands.
  }
}

async function addMakefileCommands(
  cwd: string,
  addCommand: (command: TerminalQuickCommand) => void,
): Promise<void> {
  const makefilePath = existsSync(join(cwd, 'Makefile'))
    ? join(cwd, 'Makefile')
    : existsSync(join(cwd, 'makefile'))
      ? join(cwd, 'makefile')
      : ''
  if (!makefilePath) return

  try {
    const raw = await readFile(makefilePath, 'utf8')
    for (const line of raw.split(/\r?\n/)) {
      const match = /^([A-Za-z0-9_.@%/+~-][A-Za-z0-9_.@%/+~-]*)\s*:(?![=])/.exec(line)
      if (!match) continue
      const target = match[1]
      if (!target || target.startsWith('.')) continue
      const value = `make ${quoteShellTokenIfNeeded(target)}`
      addCommand({
        label: value,
        value,
        source: 'make',
      })
    }
  } catch {
    // Ignore unreadable Makefiles for quick-command discovery.
  }
}

async function addRootScriptCommands(
  cwd: string,
  addCommand: (command: TerminalQuickCommand) => void,
): Promise<void> {
  await addScriptFileCommands(cwd, '.', addCommand)
}

async function addScriptsDirectoryCommands(
  cwd: string,
  addCommand: (command: TerminalQuickCommand) => void,
): Promise<void> {
  await addScriptFileCommands(join(cwd, 'scripts'), './scripts', addCommand)
}

async function addScriptFileCommands(
  directory: string,
  commandPrefix: string,
  addCommand: (command: TerminalQuickCommand) => void,
): Promise<void> {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (!entry.name.endsWith('.sh') && !entry.name.endsWith('.cmd')) continue
      const value = `${commandPrefix}/${quoteShellTokenIfNeeded(entry.name)}`
      addCommand({
        label: value,
        value,
        source: 'script',
      })
    }
  } catch {
    // A project without script files simply has no script-file quick commands.
  }
}

function resolvePackageManager(cwd: string): 'npm' | 'pnpm' | 'yarn' | 'bun' {
  if (existsSync(join(cwd, 'pnpm-lock.yaml'))) return 'pnpm'
  if (existsSync(join(cwd, 'yarn.lock'))) return 'yarn'
  if (existsSync(join(cwd, 'bun.lock')) || existsSync(join(cwd, 'bun.lockb'))) return 'bun'
  return 'npm'
}

function formatPackageScriptCommand(packageManager: 'npm' | 'pnpm' | 'yarn' | 'bun', scriptName: string): string {
  const quoted = quoteShellTokenIfNeeded(scriptName)
  if (packageManager === 'npm') return `npm run ${quoted}`
  if (packageManager === 'pnpm') return `pnpm run ${quoted}`
  if (packageManager === 'bun') return `bun run ${quoted}`
  return `yarn ${quoted}`
}

function quoteShellTokenIfNeeded(value: string): string {
  return /^[A-Za-z0-9_./:@-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

function readBoolean(value: unknown): boolean {
  return value === true
}

function readNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function countRecoveredContentLines(value: string): number {
  if (!value) return 0
  const normalized = value.replace(/\r\n/g, '\n')
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  if (!trimmed) return 0
  return trimmed.split('\n').length
}

function countRecoveredPatchLines(value: string): { addedLineCount: number; removedLineCount: number } {
  let addedLineCount = 0
  let removedLineCount = 0

  for (const line of value.replace(/\r\n/g, '\n').split('\n')) {
    if (!line) continue
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue
    if (line.startsWith('+')) {
      addedLineCount += 1
      continue
    }
    if (line.startsWith('-')) {
      removedLineCount += 1
    }
  }

  return { addedLineCount, removedLineCount }
}

function mergeRecoveredDiff(first: string, second: string): string {
  if (!first) return second
  if (!second || first === second) return first
  return `${first}\n${second}`.trim()
}

function mergeRecoveredFileChange(first: SessionRecoveredFileChange, second: SessionRecoveredFileChange): SessionRecoveredFileChange {
  const operation = first.operation === 'add' || second.operation === 'add'
    ? 'add'
    : first.operation === 'delete' || second.operation === 'delete'
      ? 'delete'
      : 'update'

  return {
    path: second.path || first.path,
    operation,
    movedToPath: second.movedToPath ?? first.movedToPath ?? null,
    diff: mergeRecoveredDiff(first.diff, second.diff),
    addedLineCount: first.addedLineCount + second.addedLineCount,
    removedLineCount: first.removedLineCount + second.removedLineCount,
  }
}

function isApplyPatchSectionBoundary(value: string): boolean {
  return value.startsWith('*** Update File: ')
    || value.startsWith('*** Add File: ')
    || value.startsWith('*** Delete File: ')
    || value === '*** End Patch'
}

function parseApplyPatchInput(input: string): SessionRecoveredFileChange[] {
  const normalized = input.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const changes: SessionRecoveredFileChange[] = []

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''

    if (line.startsWith('*** Add File: ')) {
      const path = line.slice('*** Add File: '.length).trim()
      const contentLines: string[] = []
      for (index += 1; index < lines.length; index += 1) {
        const nextLine = lines[index] ?? ''
        if (isApplyPatchSectionBoundary(nextLine)) {
          index -= 1
          break
        }
        contentLines.push(nextLine.startsWith('+') ? nextLine.slice(1) : nextLine)
      }
      const diff = contentLines.join('\n').trimEnd()
      if (path) {
        changes.push({
          path,
          operation: 'add',
          movedToPath: null,
          diff,
          addedLineCount: countRecoveredContentLines(diff),
          removedLineCount: 0,
        })
      }
      continue
    }

    if (line.startsWith('*** Delete File: ')) {
      const path = line.slice('*** Delete File: '.length).trim()
      if (path) {
        changes.push({
          path,
          operation: 'delete',
          movedToPath: null,
          diff: '',
          addedLineCount: 0,
          removedLineCount: 0,
        })
      }
      continue
    }

    if (line.startsWith('*** Update File: ')) {
      const path = line.slice('*** Update File: '.length).trim()
      let movedToPath: string | null = null
      const diffLines: string[] = []

      for (index += 1; index < lines.length; index += 1) {
        const nextLine = lines[index] ?? ''
        if (nextLine.startsWith('*** Move to: ')) {
          const moved = nextLine.slice('*** Move to: '.length).trim()
          movedToPath = moved || null
          continue
        }
        if (isApplyPatchSectionBoundary(nextLine)) {
          index -= 1
          break
        }
        diffLines.push(nextLine)
      }

      const diff = diffLines.join('\n').trimEnd()
      const counts = countRecoveredPatchLines(diff)
      if (path) {
        changes.push({
          path,
          operation: 'update',
          movedToPath,
          diff,
          ...counts,
        })
      }
    }
  }

  return changes
}

function buildSessionFileChangeFallback(threadReadPayload: unknown, sessionLogRaw: string): SessionRecoveredTurnFileChanges[] {
  const payload = asRecord(threadReadPayload)
  const thread = asRecord(payload?.thread)
  const turns = Array.isArray(thread?.turns) ? thread.turns : []
  const turnIndexById = new Map<string, number>()

  for (let turnIndex = 0; turnIndex < turns.length; turnIndex += 1) {
    const turnRecord = asRecord(turns[turnIndex])
    const turnId = readNonEmptyString(turnRecord?.id)
    if (turnId) {
      turnIndexById.set(turnId, turnIndex)
    }
  }

  const collectedByTurnId = new Map<string, SessionRecoveredFileChange[]>()
  let currentTurnId = ''

  for (const line of sessionLogRaw.split('\n')) {
    if (!line.trim()) continue
    let row: Record<string, unknown> | null = null
    try {
      row = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }

    if (row.type === 'turn_context') {
      const payloadRecord = asRecord(row.payload)
      currentTurnId = readNonEmptyString(payloadRecord?.turn_id) || currentTurnId
      continue
    }

    if (row.type !== 'response_item' || !currentTurnId || !turnIndexById.has(currentTurnId)) {
      continue
    }

    const payloadRecord = asRecord(row.payload)
    if (
      payloadRecord?.type !== 'custom_tool_call'
      || payloadRecord.name !== 'apply_patch'
      || payloadRecord.status !== 'completed'
    ) {
      continue
    }

    const input = readNonEmptyString(payloadRecord.input)
    if (!input) continue

    const parsedChanges = parseApplyPatchInput(input)
    if (parsedChanges.length === 0) continue

    const previous = collectedByTurnId.get(currentTurnId) ?? []
    previous.push(...parsedChanges)
    collectedByTurnId.set(currentTurnId, previous)
  }

  const recovered: SessionRecoveredTurnFileChanges[] = []
  for (const [turnId, fileChanges] of collectedByTurnId.entries()) {
    const turnIndex = turnIndexById.get(turnId)
    if (typeof turnIndex !== 'number' || fileChanges.length === 0) continue

    const mergedByPath = new Map<string, SessionRecoveredFileChange>()
    for (const fileChange of fileChanges) {
      const key = `${fileChange.path}\u0000${fileChange.movedToPath ?? ''}`
      const previous = mergedByPath.get(key)
      mergedByPath.set(key, previous ? mergeRecoveredFileChange(previous, fileChange) : { ...fileChange })
    }

    recovered.push({
      turnId,
      turnIndex,
      fileChanges: Array.from(mergedByPath.values()),
    })
  }

  return recovered.sort((first, second) => first.turnIndex - second.turnIndex)
}

type SessionRecoveredCommand = {
  id: string
  type: 'commandExecution'
  command: string
  cwd: string | null
  status: 'completed' | 'failed'
  aggregatedOutput: string
  exitCode: number | null
  durationMs: number | null
}

function parseExecCommandOutput(output: string): { exitCode: number | null; wallTime: number | null; cleanOutput: string } {
  let exitCode: number | null = null
  let wallTime: number | null = null
  const outputLines: string[] = []
  let pastHeader = false

  for (const line of output.split('\n')) {
    if (!pastHeader) {
      const exitMatch = line.match(/^Process exited with code (\d+)/)
      if (exitMatch) {
        exitCode = Number.parseInt(exitMatch[1]!, 10)
        continue
      }
      const wallMatch = line.match(/^Wall time:\s+([\d.]+)\s+seconds/)
      if (wallMatch) {
        wallTime = Math.round(Number.parseFloat(wallMatch[1]!) * 1000)
        continue
      }
      if (line.startsWith('Command:') || line.startsWith('Chunk ID:') || line.startsWith('Original token count:')) {
        continue
      }
      if (line === 'Output:') {
        pastHeader = true
        continue
      }
    }
    outputLines.push(line)
  }

  return { exitCode, wallTime, cleanOutput: outputLines.join('\n').trimEnd() }
}

type SessionRecoveredFileChangeItem = {
  id: string
  type: 'fileChange'
  status: 'completed'
  changes: Record<string, unknown>[]
}

type SessionItemSlot = {
  type: 'agentMessage' | 'commandExecution' | 'fileChange'
  command?: SessionRecoveredCommand
  fileChange?: SessionRecoveredFileChangeItem
}

function buildSessionItemOrder(sessionLogRaw: string, turnIds: Set<string>): Map<string, SessionItemSlot[]> {
  let currentTurnId = ''
  const orderByTurnId = new Map<string, SessionItemSlot[]>()
  const callIdToCommand = new Map<string, SessionRecoveredCommand>()

  for (const line of sessionLogRaw.split('\n')) {
    if (!line.trim()) continue
    let row: Record<string, unknown> | null = null
    try {
      row = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }

    if (row.type === 'turn_context') {
      const p = asRecord(row.payload)
      currentTurnId = readNonEmptyString(p?.turn_id) || currentTurnId
      continue
    }
    if (row.type === 'event_msg') {
      const p = asRecord(row.payload)
      if (p?.type === 'task_started') {
        currentTurnId = readNonEmptyString(p.turn_id) || currentTurnId
      }
      continue
    }

    if (row.type !== 'response_item' || !currentTurnId || !turnIds.has(currentTurnId)) continue
    const payload = asRecord(row.payload)
    if (!payload) continue

    let slots = orderByTurnId.get(currentTurnId)
    if (!slots) {
      slots = []
      orderByTurnId.set(currentTurnId, slots)
    }

    if (payload.type === 'message' && payload.role === 'assistant') {
      slots.push({ type: 'agentMessage' })
      continue
    }

    if (payload.type === 'function_call' && payload.name === 'exec_command') {
      const callId = readNonEmptyString(payload.call_id)
      if (!callId) continue
      let cmd = ''
      try {
        const args = JSON.parse(payload.arguments as string) as Record<string, unknown>
        cmd = typeof args.cmd === 'string' ? args.cmd : ''
      } catch { /* empty */ }
      const command: SessionRecoveredCommand = {
        id: `session-cmd-${callId}`,
        type: 'commandExecution',
        command: cmd,
        cwd: null,
        status: 'completed',
        aggregatedOutput: '',
        exitCode: null,
        durationMs: null,
      }
      callIdToCommand.set(callId, command)
      slots.push({ type: 'commandExecution', command })
      continue
    }

    if (payload.type === 'function_call_output') {
      const callId = readNonEmptyString(payload.call_id)
      if (!callId) continue
      const existing = callIdToCommand.get(callId)
      if (!existing) continue
      const rawOutput = typeof payload.output === 'string' ? payload.output : ''
      const parsed = parseExecCommandOutput(rawOutput)
      existing.aggregatedOutput = parsed.cleanOutput
      existing.exitCode = parsed.exitCode
      existing.durationMs = parsed.wallTime
      existing.status = parsed.exitCode === 0 || parsed.exitCode === null ? 'completed' : 'failed'
    }

    if (payload.type === 'custom_tool_call' && payload.name === 'apply_patch' && payload.status === 'completed') {
      const input = typeof payload.input === 'string' ? payload.input : ''
      const callId = readNonEmptyString(payload.call_id)
      if (!input || !callId) continue
      const parsedChanges = parseApplyPatchInput(input)
      if (parsedChanges.length === 0) continue
      const fcItem: SessionRecoveredFileChangeItem = {
        id: `session-fc-${callId}`,
        type: 'fileChange',
        status: 'completed',
        changes: parsedChanges.map((fc) => ({
          ...fc,
          kind: { type: fc.operation, ...(fc.movedToPath ? { move_path: fc.movedToPath } : {}) },
        })),
      }
      slots.push({ type: 'fileChange', fileChange: fcItem })
    }
  }

  return orderByTurnId
}

function extractFilePathsFromCommand(cmd: string, cwd: string): string[] {
  const paths: string[] = []
  const absPathPattern = /(?:^|\s|>>|>|<)(\/?(?:Users|home|tmp|var|etc|root)\/[^\s;|&><"']+)/g
  let match: RegExpExecArray | null
  while ((match = absPathPattern.exec(cmd)) !== null) {
    const p = match[1]?.trim()
    if (p && !p.endsWith('/') && !p.startsWith('-')) paths.push(p)
  }

  const redirectPattern = /(?:>>?|cat\s*>\s*)([^\s;|&><"']+)/g
  while ((match = redirectPattern.exec(cmd)) !== null) {
    const p = match[1]?.trim()
    if (p && !p.startsWith('-') && !p.startsWith('/dev/')) {
      paths.push(isAbsolute(p) ? p : join(cwd, p))
    }
  }

  return [...new Set(paths)]
}

type CollectedTurnFileInfo = {
  patchInputs: { callId: string; input: string }[]
  commandFilePaths: string[]
}

function collectFileChangesForTurns(
  sessionLogRaw: string,
  turnIdsToRevert: Set<string>,
  cwd: string,
): Map<string, CollectedTurnFileInfo> {
  let currentTurnId = ''
  const infoByTurnId = new Map<string, CollectedTurnFileInfo>()

  for (const line of sessionLogRaw.split('\n')) {
    if (!line.trim()) continue
    let row: Record<string, unknown> | null = null
    try {
      row = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }

    if (row.type === 'turn_context') {
      const p = asRecord(row.payload)
      currentTurnId = readNonEmptyString(p?.turn_id) || currentTurnId
      continue
    }
    if (row.type === 'event_msg') {
      const p = asRecord(row.payload)
      if (p?.type === 'task_started') {
        currentTurnId = readNonEmptyString(p.turn_id) || currentTurnId
      }
      continue
    }

    if (row.type !== 'response_item' || !currentTurnId || !turnIdsToRevert.has(currentTurnId)) continue
    const payload = asRecord(row.payload)
    if (!payload) continue

    let info = infoByTurnId.get(currentTurnId)
    if (!info) {
      info = { patchInputs: [], commandFilePaths: [] }
      infoByTurnId.set(currentTurnId, info)
    }

    if (payload.type === 'custom_tool_call' && payload.name === 'apply_patch' && payload.status === 'completed') {
      const input = typeof payload.input === 'string' ? payload.input : ''
      const callId = readNonEmptyString(payload.call_id)
      if (input && callId) {
        info.patchInputs.push({ callId, input })
      }
    }

    if (payload.type === 'function_call' && payload.name === 'exec_command') {
      let cmd = ''
      try {
        const args = JSON.parse(payload.arguments as string) as Record<string, unknown>
        cmd = typeof args.cmd === 'string' ? args.cmd : ''
      } catch { /* empty */ }
      if (cmd) {
        const extracted = extractFilePathsFromCommand(cmd, cwd)
        for (const p of extracted) {
          if (!info.commandFilePaths.includes(p)) info.commandFilePaths.push(p)
        }
      }
    }
  }

  return infoByTurnId
}

function reverseV4aDiff(fileContent: string, diffText: string): string | null {
  const fileLines = fileContent.split('\n')
  const rawDiffLines = diffText.split('\n')
  while (rawDiffLines.length > 0 && rawDiffLines[rawDiffLines.length - 1]?.trim() === '') rawDiffLines.pop()
  const diffLines = rawDiffLines
  const result = [...fileLines]

  type DiffEntry = { type: 'context' | 'add' | 'remove'; text: string }
  const hunks: DiffEntry[][] = []
  let currentHunk: DiffEntry[] | null = null

  for (const dl of diffLines) {
    if (dl.startsWith('@@')) {
      if (currentHunk) hunks.push(currentHunk)
      currentHunk = []
      continue
    }
    if (!currentHunk) continue
    if (dl.startsWith('+')) {
      currentHunk.push({ type: 'add', text: dl.slice(1) })
    } else if (dl.startsWith('-')) {
      currentHunk.push({ type: 'remove', text: dl.slice(1) })
    } else if (dl.startsWith(' ')) {
      currentHunk.push({ type: 'context', text: dl.slice(1) })
    } else {
      currentHunk.push({ type: 'context', text: dl })
    }
  }
  if (currentHunk) hunks.push(currentHunk)

  for (let hi = hunks.length - 1; hi >= 0; hi--) {
    const hunk = hunks[hi]!
    const expectedSequence = hunk
      .filter((e) => e.type === 'context' || e.type === 'add')
      .map((e) => e.text)

    if (expectedSequence.length === 0) continue

    let seqStart = -1
    outer: for (let ri = result.length - expectedSequence.length; ri >= 0; ri--) {
      for (let si = 0; si < expectedSequence.length; si++) {
        if (result[ri + si] !== expectedSequence[si]) continue outer
      }
      seqStart = ri
      break
    }

    if (seqStart < 0) return null

    const newLines: string[] = []
    let seqIdx = 0
    for (const entry of hunk) {
      if (entry.type === 'context') {
        newLines.push(result[seqStart + seqIdx]!)
        seqIdx++
      } else if (entry.type === 'add') {
        seqIdx++
      } else if (entry.type === 'remove') {
        newLines.push(entry.text)
      }
    }

    result.splice(seqStart, expectedSequence.length, ...newLines)
  }

  return result.join('\n')
}

async function revertTurnFileChanges(
  cwd: string,
  turnInfos: Map<string, CollectedTurnFileInfo>,
): Promise<{ reverted: number; errors: string[] }> {
  if (turnInfos.size === 0) return { reverted: 0, errors: [] }

  let reverted = 0
  const errors: string[] = []

  const allEntries = [...turnInfos.values()]
  const allPatchInputs = allEntries.flatMap((info) => info.patchInputs).reverse()
  const allCommandPaths = new Set(allEntries.flatMap((info) => info.commandFilePaths))

  let isGitRepo = false
  let gitRoot = ''
  try {
    gitRoot = await runCommandCapture('git', ['rev-parse', '--show-toplevel'], { cwd })
    isGitRepo = !!gitRoot
  } catch { /* not a git repo */ }

  const trackedFiles = new Set<string>()
  if (isGitRepo) {
    try {
      const tracked = await runCommandCapture('git', ['ls-files', '--full-name'], { cwd: gitRoot })
      for (const f of tracked.split('\n')) {
        if (f.trim()) trackedFiles.add(join(gitRoot, f.trim()))
      }
    } catch { /* empty */ }
  }

  const patchRevertedPaths = new Set<string>()

  for (const patch of allPatchInputs) {
    const changes = parseApplyPatchInput(patch.input)
    for (let ci = changes.length - 1; ci >= 0; ci--) {
      const change = changes[ci]!
      const filePath = isAbsolute(change.path) ? change.path : join(cwd, change.path)

      try {
        if (change.operation === 'add') {
          const fileStat = await stat(filePath).catch(() => null)
          if (fileStat) {
            await rm(filePath, { force: true })
            reverted++
            patchRevertedPaths.add(filePath)
          }
        } else if (change.operation === 'update' && change.diff) {
          let reversed = false
          try {
            const currentContent = await readFile(filePath, 'utf8')
            const newContent = reverseV4aDiff(currentContent, change.diff)
            if (newContent !== null && newContent !== currentContent) {
              const { writeFile } = await import('node:fs/promises')
              await writeFile(filePath, newContent)
              reverted++
              patchRevertedPaths.add(filePath)
              reversed = true
            }
          } catch { /* file read/write failed */ }

          if (!reversed) {
            const isTracked = trackedFiles.has(filePath)
            if (isTracked && isGitRepo) {
              const relativePath = filePath.startsWith(gitRoot + '/') ? filePath.slice(gitRoot.length + 1) : filePath
              try {
                await runCommand('git', ['checkout', 'HEAD', '--', relativePath], { cwd: gitRoot })
                reverted++
                patchRevertedPaths.add(filePath)
              } catch {
                errors.push(`Could not revert: ${filePath}`)
              }
            } else {
              errors.push(`Could not reverse patch for untracked file: ${filePath}`)
            }
          }
        } else if (change.operation === 'delete') {
          const isTracked = trackedFiles.has(filePath)
          if (isTracked && isGitRepo) {
            const relativePath = filePath.startsWith(gitRoot + '/') ? filePath.slice(gitRoot.length + 1) : filePath
            try {
              await runCommand('git', ['checkout', 'HEAD', '--', relativePath], { cwd: gitRoot })
              reverted++
              patchRevertedPaths.add(filePath)
            } catch {
              errors.push(`Could not restore deleted file: ${filePath}`)
            }
          }
        }
      } catch (err) {
        errors.push(`Failed to revert patch for ${filePath}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  for (const filePath of allCommandPaths) {
    if (patchRevertedPaths.has(filePath)) continue
    const isTracked = trackedFiles.has(filePath)
    if (isTracked && isGitRepo) {
      const relativePath = filePath.startsWith(gitRoot + '/') ? filePath.slice(gitRoot.length + 1) : filePath
      try {
        await runCommand('git', ['checkout', 'HEAD', '--', relativePath], { cwd: gitRoot })
        reverted++
      } catch {
        errors.push(`Could not restore command-modified file: ${filePath}`)
      }
    }
  }

  return { reverted, errors }
}

function mergeSessionCommandsIntoTurns(turns: unknown[], sessionLogRaw: string): unknown[] {
  const turnIds = new Set<string>()
  for (const turn of turns) {
    const turnRecord = asRecord(turn)
    const turnId = readNonEmptyString(turnRecord?.id)
    if (turnId) turnIds.add(turnId)
  }

  if (turnIds.size === 0) return turns

  const orderByTurnId = buildSessionItemOrder(sessionLogRaw, turnIds)
  if (orderByTurnId.size === 0) return turns

  return turns.map((turn) => {
    const turnRecord = asRecord(turn)
    if (!turnRecord) return turn
    const turnId = readNonEmptyString(turnRecord.id)
    if (!turnId) return turn

    const slots = orderByTurnId.get(turnId)
    if (!slots || slots.length === 0) return turn

    const existingItems = Array.isArray(turnRecord.items) ? (turnRecord.items as Record<string, unknown>[]) : []
    const alreadyHasRecoveredItems = existingItems.some((it) => it.type === 'commandExecution' || it.type === 'fileChange')
    if (alreadyHasRecoveredItems) return turn

    const agentMessages = existingItems.filter((it) => it.type === 'agentMessage')
    const nonAgentNonUserItems = existingItems.filter((it) => it.type !== 'agentMessage' && it.type !== 'userMessage')
    const userMessages = existingItems.filter((it) => it.type === 'userMessage')

    let agentIdx = 0
    const interleaved: Record<string, unknown>[] = [...userMessages]

    for (const slot of slots) {
      if (slot.type === 'agentMessage') {
        if (agentIdx < agentMessages.length) {
          interleaved.push(agentMessages[agentIdx]!)
          agentIdx++
        }
      } else if (slot.type === 'commandExecution' && slot.command) {
        interleaved.push(slot.command as unknown as Record<string, unknown>)
      } else if (slot.type === 'fileChange' && slot.fileChange) {
        interleaved.push(slot.fileChange as unknown as Record<string, unknown>)
      }
    }

    while (agentIdx < agentMessages.length) {
      interleaved.push(agentMessages[agentIdx]!)
      agentIdx++
    }

    interleaved.push(...nonAgentNonUserItems)

    return {
      ...turnRecord,
      items: interleaved,
    }
  })
}

function scoreFileCandidate(path: string, query: string): number {
  if (!query) return 0
  const lowerPath = path.toLowerCase()
  const lowerQuery = query.toLowerCase()
  const baseName = lowerPath.slice(lowerPath.lastIndexOf('/') + 1)
  if (baseName === lowerQuery) return 0
  if (baseName.startsWith(lowerQuery)) return 1
  if (baseName.includes(lowerQuery)) return 2
  if (lowerPath.includes(`/${lowerQuery}`)) return 3
  if (lowerPath.includes(lowerQuery)) return 4
  return 10
}

async function listFilesWithRipgrep(cwd: string): Promise<string[]> {
  return await new Promise<string[]>((resolve, reject) => {
    const ripgrepCommand = resolveRipgrepCommand()
    if (!ripgrepCommand) {
      reject(new Error('ripgrep (rg) is not available'))
      return
    }

    const proc = spawn(ripgrepCommand, ['--files', '--hidden', '-g', '!.git', '-g', '!node_modules'], {
      cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (code === 0) {
        const rows = stdout
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
        resolve(rows)
        return
      }
      const details = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n')
      reject(new Error(details || 'rg --files failed'))
    })
  })
}

function getCodexHomeDir(): string {
  const codexHome = readTrimmedEnv(ENV_KEYS.codexHome[0])
  return codexHome && codexHome.length > 0 ? codexHome : join(homedir(), '.codex')
}

function getSkillsInstallDir(): string {
  return join(getCodexHomeDir(), 'skills')
}

function getPromptsDir(): string {
  return join(getCodexHomeDir(), 'prompts')
}

type ComposerPromptRecord = {
  name: string
  path: string
  content: string
  description: string
}

function promptNameToFileName(name: string): string {
  const trimmed = name.trim()
  const withoutExtension = trimmed.replace(/\.md$/i, '')
  const sanitized = withoutExtension
    .replace(/[\/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return `${sanitized || 'prompt'}.md`
}

function buildPromptDescription(content: string): string {
  const firstNonEmptyLine = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) ?? ''
  return firstNonEmptyLine.slice(0, 120)
}

async function listComposerPrompts(): Promise<ComposerPromptRecord[]> {
  const promptsDir = getPromptsDir()
  try {
    const entries = await readdir(promptsDir, { withFileTypes: true })
    const prompts = await Promise.all(entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .map(async (entry) => {
        const promptPath = join(promptsDir, entry.name)
        const content = await readFile(promptPath, 'utf8')
        return {
          name: entry.name.replace(/\.md$/i, ''),
          path: promptPath,
          content,
          description: buildPromptDescription(content),
        } satisfies ComposerPromptRecord
      }))
    return prompts.sort((a, b) => a.name.localeCompare(b.name))
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return []
    throw error
  }
}

async function createComposerPromptFile(name: string, content: string): Promise<ComposerPromptRecord> {
  const trimmedName = name.trim()
  if (!trimmedName) throw new Error('Prompt name is required')
  const trimmedContent = content.trim()
  if (!trimmedContent) throw new Error('Prompt content is required')
  const promptsDir = getPromptsDir()
  await mkdir(promptsDir, { recursive: true })

  const baseFileName = promptNameToFileName(trimmedName)
  let targetPath = join(promptsDir, baseFileName)
  let suffix = 2
  while (existsSync(targetPath)) {
    const nextFileName = `${baseFileName.replace(/\.md$/i, '')}-${suffix}.md`
    targetPath = join(promptsDir, nextFileName)
    suffix += 1
  }

  await writeFile(targetPath, `${trimmedContent}\n`, 'utf8')
  return {
    name: basename(targetPath).replace(/\.md$/i, ''),
    path: targetPath,
    content: `${trimmedContent}\n`,
    description: buildPromptDescription(trimmedContent),
  }
}

async function removeComposerPromptFile(promptPath: string): Promise<boolean> {
  const resolvedPath = resolve(promptPath)
  const promptsDir = resolve(getPromptsDir())
  const relative = resolvedPath.startsWith(`${promptsDir}/`) ? resolvedPath.slice(promptsDir.length + 1) : ''
  if (!relative || relative.includes('..') || !resolvedPath.toLowerCase().endsWith('.md')) {
    throw new Error('Invalid prompt path')
  }
  try {
    await rm(resolvedPath, { force: false })
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false
    throw error
  }
}

async function runCommand(command: string, args: string[], options: { cwd?: string; timeoutMs?: number } = {}): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const proc = spawn(command, args, {
      cwd: options.cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let closed = false
    const timeout =
      typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? setTimeout(() => {
          timedOut = true
          proc.kill('SIGTERM')
          setTimeout(() => {
            if (!closed) proc.kill('SIGKILL')
          }, 5_000).unref()
        }, options.timeoutMs)
        : null
    timeout?.unref()
    proc.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    proc.on('error', (error) => {
      if (timeout) clearTimeout(timeout)
      reject(error)
    })
    proc.on('close', (code) => {
      closed = true
      if (timeout) clearTimeout(timeout)
      if (timedOut) {
        reject(new Error(`Command timed out after ${options.timeoutMs}ms (${command} ${args.join(' ')})`))
        return
      }
      if (code === 0) {
        resolve()
        return
      }
      const details = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n')
      const suffix = details.length > 0 ? `: ${details}` : ''
      reject(new Error(`Command failed (${command} ${args.join(' ')})${suffix}`))
    })
  })
}

function isMissingHeadError(error: unknown): boolean {
  const message = getErrorMessage(error, '').toLowerCase()
  return (
    message.includes("not a valid object name: 'head'") ||
    message.includes('not a valid object name: head') ||
    message.includes('invalid reference: head')
  )
}

function isNotGitRepositoryError(error: unknown): boolean {
  const message = getErrorMessage(error, '').toLowerCase()
  return message.includes('not a git repository') || message.includes('fatal: not a git repository')
}

async function ensureRepoHasInitialCommit(repoRoot: string): Promise<void> {
  const agentsPath = join(repoRoot, 'AGENTS.md')
  try {
    await stat(agentsPath)
  } catch {
    await writeFile(agentsPath, '', 'utf8')
  }

  await runCommand('git', ['add', 'AGENTS.md'], { cwd: repoRoot })
  await runCommand(
    'git',
    ['-c', 'user.name=Codex', '-c', 'user.email=codex@local', 'commit', '-m', 'Initialize repository for worktree support'],
    { cwd: repoRoot },
  )
}

async function runCommandCapture(command: string, args: string[], options: { cwd?: string } = {}): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const proc = spawn(command, args, {
      cwd: options.cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (code === 0) {
        resolve(stdout.trim())
        return
      }
      const details = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n')
      const suffix = details.length > 0 ? `: ${details}` : ''
      reject(new Error(`Command failed (${command} ${args.join(' ')})${suffix}`))
    })
  })
}

function normalizeBranchRefName(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('refs/heads/')) return trimmed.slice('refs/heads/'.length)
  if (trimmed.startsWith('refs/remotes/')) return trimmed.slice('refs/remotes/'.length)
  return trimmed
}

function toHeaderGitResetHistoryRef(branchName: string, commitSha: string): string {
  return `refs/codex/header-git-reset-history/${branchName}/${commitSha}`
}

const HEADER_GIT_RESET_HISTORY_REF_LIMIT = 25

async function assertLocalGitBranch(repoRoot: string, branchName: string): Promise<void> {
  await runCommandCapture('git', ['show-ref', '--verify', `refs/heads/${branchName}`], { cwd: repoRoot })
}

async function checkoutGitBranchWithWorktreeRecovery(repoRoot: string, branchName: string): Promise<void> {
  try {
    await runCommand('git', ['checkout', branchName], { cwd: repoRoot })
  } catch (checkoutError) {
    const blockingWorktreePath = extractBranchLockedWorktreePath(checkoutError, branchName)
    if (!blockingWorktreePath) {
      throw checkoutError
    }
    await runCommand('git', ['checkout', '--detach'], { cwd: blockingWorktreePath })
    await runCommand('git', ['checkout', branchName], { cwd: repoRoot })
  }
}

async function pruneHeaderGitResetHistoryRefs(repoRoot: string, branchName: string): Promise<void> {
  const resetHistoryRefPrefix = `refs/codex/header-git-reset-history/${branchName}/`
  const refsRaw = await runCommandCapture(
    'git',
    ['for-each-ref', '--sort=-creatordate', '--format=%(refname)', resetHistoryRefPrefix],
    { cwd: repoRoot },
  ).catch(() => '')
  const refs = refsRaw
    .split('\n')
    .map((entry) => entry.trim())
    .filter(Boolean)
  const staleRefs = refs.slice(HEADER_GIT_RESET_HISTORY_REF_LIMIT)
  for (const refName of staleRefs) {
    await runCommand('git', ['update-ref', '-d', refName], { cwd: repoRoot })
  }
}

async function readGitHeaderState(cwd: string): Promise<{
  currentBranch: string | null
  headSha: string | null
  headSubject: string | null
  headDate: string | null
  detached: boolean
  dirty: boolean
  gitRoot: string
}> {
  const gitRoot = await runCommandCapture('git', ['rev-parse', '--show-toplevel'], { cwd })
  const currentBranchRaw = await runCommandCapture('git', ['branch', '--show-current'], { cwd: gitRoot })
  const currentBranch = currentBranchRaw.trim() || null
  const headShaRaw = await runCommandCapture('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: gitRoot })
  const headCommitRaw = await runCommandCapture('git', ['show', '-s', '--date=short', '--format=%cd%x09%s', 'HEAD'], { cwd: gitRoot })
  const [headDate = '', ...headSubjectParts] = headCommitRaw.split('\t')
  const statusRaw = await runCommandCapture('git', ['status', '--porcelain'], { cwd: gitRoot })
  return {
    currentBranch,
    headSha: headShaRaw.trim() || null,
    headSubject: headSubjectParts.join('\t').trim() || null,
    headDate: headDate.trim() || null,
    detached: !currentBranch,
    dirty: statusRaw.trim().length > 0,
    gitRoot,
  }
}

async function assertNoTrackedGitChanges(repoRoot: string): Promise<void> {
  const statusRaw = await runCommandCapture('git', ['status', '--porcelain'], { cwd: repoRoot })
  const trackedChanges = statusRaw
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line && !line.startsWith('?? '))
  if (trackedChanges.length > 0) {
    throw new Error('Cannot switch branches or reset with tracked uncommitted changes. Commit, stash, or discard tracked changes first. Untracked files are allowed unless Git would overwrite them.')
  }
}

function extractBranchLockedWorktreePath(error: unknown, branchName: string): string {
  const message = getErrorMessage(error, '')
  if (!message || !branchName) return ''
  const escapedBranch = branchName.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const pattern = new RegExp(`'${escapedBranch}' is already checked out at '([^']+)'`, 'u')
  const match = pattern.exec(message)
  return match?.[1]?.trim() ?? ''
}

function toPermanentWorktreeBranchNameDraft(worktreeName: string): string {
  const sanitized = worktreeName
    .trim()
    .replace(/[^A-Za-z0-9._-]+/gu, '-')
    .replace(/\.+/gu, '.')
    .replace(/-+/gu, '-')
    .replace(/^[.-]+|[.-]+$/gu, '')
  return sanitized || 'worktree'
}

async function isValidGitBranchName(gitRoot: string, branchName: string): Promise<boolean> {
  try {
    await runCommand('git', ['check-ref-format', '--branch', branchName], { cwd: gitRoot })
    return true
  } catch {
    return false
  }
}

async function doesLocalGitBranchExist(gitRoot: string, branchName: string): Promise<boolean> {
  try {
    await runCommand('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`], { cwd: gitRoot })
    return true
  } catch {
    return false
  }
}

async function allocatePermanentWorktreeBranchName(gitRoot: string, worktreeName: string): Promise<string> {
  const base = toPermanentWorktreeBranchNameDraft(worktreeName)
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`
    if (!await isValidGitBranchName(gitRoot, candidate)) continue
    if (!await doesLocalGitBranchExist(gitRoot, candidate)) return candidate
  }
  throw new Error('Failed to allocate a unique branch name for worktree')
}

async function runCommandWithOutput(command: string, args: string[], options: { cwd?: string } = {}): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const proc = spawn(command, args, {
      cwd: options.cwd,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (code === 0) {
        resolve(stdout.trim())
        return
      }
      const details = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n')
      const suffix = details.length > 0 ? `: ${details}` : ''
      reject(new Error(`Command failed (${command} ${args.join(' ')})${suffix}`))
    })
  })
}


function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const normalized: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && !normalized.includes(item)) {
      normalized.push(item)
    }
  }
  return normalized
}

function normalizeStringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const next: Record<string, string> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof key === 'string' && key.length > 0 && typeof item === 'string') {
      next[key] = item
    }
  }
  return next
}

function normalizeRemoteProjects(value: unknown): WorkspaceRootsState['remoteProjects'] {
  if (!Array.isArray(value)) return []
  const next: WorkspaceRootsState['remoteProjects'] = []
  const seen = new Set<string>()
  for (const item of value) {
    const record = asRecord(item)
    if (!record) continue
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    next.push({
      id,
      hostId: typeof record.hostId === 'string' ? record.hostId.trim() : '',
      remotePath: typeof record.remotePath === 'string' ? record.remotePath.trim() : '',
      label: typeof record.label === 'string' ? record.label.trim() : '',
    })
  }
  return next
}



function getCodexAuthPath(): string {
  return join(getCodexHomeDir(), 'auth.json')
}

type CodexAuth = {
  auth_mode?: string
  last_refresh?: number
  tokens?: {
    access_token?: string
    refresh_token?: string
    id_token?: string
    account_id?: string
  }
}

const CODEX_CHATGPT_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
const DEFAULT_CODEX_REFRESH_TOKEN_URL = 'https://auth.openai.com/oauth/token'

function decodeBase64UrlJson(value: string): Record<string, unknown> | null {
  try {
    const padded = `${value}${'='.repeat((4 - (value.length % 4)) % 4)}`
    const decoded = Buffer.from(padded.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    const parsed = JSON.parse(decoded) as unknown
    return asRecord(parsed)
  } catch {
    return null
  }
}

function decodeJwtPayload(token: string | undefined): Record<string, unknown> | null {
  if (!token) return null
  const parts = token.split('.')
  if (parts.length < 2) return null
  return decodeBase64UrlJson(parts[1] ?? '')
}

function extractChatgptTokenMetadata(accessToken: string | undefined): {
  chatgptAccountId: string | null
  chatgptPlanType: string | null
} {
  const payload = decodeJwtPayload(accessToken)
  const auth = asRecord(payload?.['https://api.openai.com/auth'])
  return {
    chatgptAccountId: readNonEmptyString(auth?.chatgpt_account_id) || null,
    chatgptPlanType: readNonEmptyString(auth?.chatgpt_plan_type) || null,
  }
}

function readTokenErrorMessage(payload: unknown, fallback: string): string {
  const record = asRecord(payload)
  const message = readNonEmptyString(record?.message)
  if (message) return message
  const error = record?.error
  if (typeof error === 'string' && error.trim().length > 0) return error.trim()
  const nestedError = asRecord(error)
  return readNonEmptyString(nestedError?.message)
    || readNonEmptyString(nestedError?.error_description)
    || readNonEmptyString(record?.error_description)
    || fallback
}

function readTokenResponseString(payload: Record<string, unknown> | null, ...keys: string[]): string | null {
  if (!payload) return null
  for (const key of keys) {
    const value = readNonEmptyString(payload[key])
    if (value) return value
  }
  return null
}

export async function refreshChatgptAuthTokensForExternalAuth(
  params: ChatgptAuthTokensRefreshParams = {},
): Promise<ChatgptAuthTokensRefreshResponse> {
  const authPath = getCodexAuthPath()
  const raw = await readFile(authPath, 'utf8')
  const auth = JSON.parse(raw) as CodexAuth
  const currentRefreshToken = auth.tokens?.refresh_token?.trim() ?? ''
  if (!currentRefreshToken) {
    throw new Error('No ChatGPT refresh token is available. Please sign in again.')
  }

  const refreshUrl = process.env.CODEX_REFRESH_TOKEN_URL_OVERRIDE?.trim() || DEFAULT_CODEX_REFRESH_TOKEN_URL
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: currentRefreshToken,
    client_id: CODEX_CHATGPT_CLIENT_ID,
  })

  const response = await fetch(refreshUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
    signal: AbortSignal.timeout(25_000),
  })

  const text = await response.text()
  let payload: Record<string, unknown> | null = null
  try {
    payload = asRecord(JSON.parse(text))
  } catch {
    payload = null
  }

  if (!response.ok) {
    throw new Error(readTokenErrorMessage(payload, `ChatGPT token refresh failed with HTTP ${String(response.status)}`))
  }

  const accessToken = readTokenResponseString(payload, 'access_token', 'accessToken')
  if (!accessToken) {
    throw new Error('ChatGPT token refresh response did not include an access token.')
  }

  const nextRefreshToken = readTokenResponseString(payload, 'refresh_token', 'refreshToken') ?? currentRefreshToken
  const nextIdToken = readTokenResponseString(payload, 'id_token', 'idToken') ?? auth.tokens?.id_token
  const metadata = extractChatgptTokenMetadata(accessToken)
  const chatgptAccountId =
    metadata.chatgptAccountId
    || readTokenResponseString(payload, 'chatgpt_account_id', 'chatgptAccountId')
    || readNonEmptyString(params.previousAccountId)
    || readNonEmptyString(auth.tokens?.account_id)
  if (!chatgptAccountId) {
    throw new Error('ChatGPT token refresh response did not include account metadata.')
  }

  const nextAuth: CodexAuth = {
    ...auth,
    auth_mode: auth.auth_mode || 'chatgpt',
    last_refresh: Date.now(),
    tokens: {
      ...auth.tokens,
      access_token: accessToken,
      refresh_token: nextRefreshToken,
      account_id: chatgptAccountId,
      ...(nextIdToken ? { id_token: nextIdToken } : {}),
    },
  }
  await writeFile(authPath, JSON.stringify(nextAuth, null, 2), { encoding: 'utf8', mode: 0o600 })

  return {
    accessToken,
    chatgptAccountId,
    chatgptPlanType: metadata.chatgptPlanType,
  }
}

async function readCodexAuth(): Promise<{ accessToken: string; accountId?: string } | null> {
  try {
    const raw = await readFile(getCodexAuthPath(), 'utf8')
    const auth = JSON.parse(raw) as CodexAuth
    const token = auth.tokens?.access_token
    if (!token) return null
    return { accessToken: token, accountId: auth.tokens?.account_id ?? undefined }
  } catch {
    return null
  }
}

function hasUsableCodexAuthSync(): boolean {
  try {
    const raw = readFileSync(getCodexAuthPath(), 'utf8')
    const auth = JSON.parse(raw) as CodexAuth
    return Boolean(auth.tokens?.access_token?.trim())
  } catch {
    return false
  }
}

function isLoopbackRemoteAddress(remoteAddress: string | undefined): boolean {
  if (!remoteAddress) return false
  const normalized = remoteAddress.startsWith('::ffff:')
    ? remoteAddress.slice('::ffff:'.length)
    : remoteAddress
  return normalized === '127.0.0.1' || normalized === '::1'
}

function getCodexGlobalStatePath(): string {
  return join(getCodexHomeDir(), '.codex-global-state.json')
}

function getTelegramBridgeConfigPath(): string {
  return join(getCodexHomeDir(), 'telegram-bridge.json')
}

function getCodexSessionIndexPath(): string {
  return join(getCodexHomeDir(), 'session_index.jsonl')
}

function getCodexStateDatabasePath(): string {
  return join(getCodexHomeDir(), 'state_5.sqlite')
}

function getCodexLogsDatabasePath(): string {
  return join(getCodexHomeDir(), 'logs_2.sqlite')
}

type ThreadTitleCache = { titles: Record<string, string>; order: string[] }
const MAX_THREAD_TITLES = 500
const EMPTY_THREAD_TITLE_CACHE: ThreadTitleCache = { titles: {}, order: [] }
const PINNED_THREAD_IDS_KEY = 'pinned-thread-ids'

type SessionIndexThreadTitleCacheState = {
  fileSignature: string | null
  cache: ThreadTitleCache
}

let sessionIndexThreadTitleCacheState: SessionIndexThreadTitleCacheState = {
  fileSignature: null,
  cache: EMPTY_THREAD_TITLE_CACHE,
}

type TelegramBridgeConfigState = {
  botToken: string
  chatIds: number[]
  allowedUserIds: Array<number | '*'>
}

function normalizeThreadTitleCache(value: unknown): ThreadTitleCache {
  const record = asRecord(value)
  if (!record) return EMPTY_THREAD_TITLE_CACHE
  const rawTitles = asRecord(record.titles)
  const titles: Record<string, string> = {}
  if (rawTitles) {
    for (const [k, v] of Object.entries(rawTitles)) {
      if (typeof v === 'string' && v.length > 0) titles[k] = v
    }
  }
  const order = normalizeStringArray(record.order)
  return { titles, order }
}

function normalizePinnedThreadIds(value: unknown): string[] {
  return normalizeStringArray(value)
}

function updateThreadTitleCache(cache: ThreadTitleCache, id: string, title: string): ThreadTitleCache {
  const titles = { ...cache.titles, [id]: title }
  const order = [id, ...cache.order.filter((o) => o !== id)]
  while (order.length > MAX_THREAD_TITLES) {
    const removed = order.pop()
    if (removed) delete titles[removed]
  }
  return { titles, order }
}

function removeFromThreadTitleCache(cache: ThreadTitleCache, id: string): ThreadTitleCache {
  const { [id]: _, ...titles } = cache.titles
  return { titles, order: cache.order.filter((o) => o !== id) }
}

type SessionIndexThreadTitle = {
  id: string
  title: string
  updatedAtMs: number
}

function normalizeSessionIndexThreadTitle(value: unknown): SessionIndexThreadTitle | null {
  const record = asRecord(value)
  if (!record) return null

  const id = typeof record.id === 'string' ? record.id.trim() : ''
  const title = typeof record.thread_name === 'string' ? record.thread_name.trim() : ''
  const updatedAtIso = typeof record.updated_at === 'string' ? record.updated_at.trim() : ''
  const updatedAtMs = updatedAtIso ? Date.parse(updatedAtIso) : Number.NaN

  if (!id || !title) return null
  return {
    id,
    title,
    updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : 0,
  }
}

function trimThreadTitleCache(cache: ThreadTitleCache): ThreadTitleCache {
  const titles = { ...cache.titles }
  const order = cache.order.filter((id) => {
    if (!titles[id]) return false
    return true
  }).slice(0, MAX_THREAD_TITLES)

  for (const id of Object.keys(titles)) {
    if (!order.includes(id)) {
      delete titles[id]
    }
  }

  return { titles, order }
}

function mergeThreadTitleCaches(base: ThreadTitleCache, overlay: ThreadTitleCache): ThreadTitleCache {
  const titles = { ...base.titles, ...overlay.titles }
  const order: string[] = []

  for (const id of [...overlay.order, ...base.order]) {
    if (!titles[id] || order.includes(id)) continue
    order.push(id)
  }

  for (const id of Object.keys(titles)) {
    if (!order.includes(id)) {
      order.push(id)
    }
  }

  return trimThreadTitleCache({ titles, order })
}

async function readThreadTitleCache(): Promise<ThreadTitleCache> {
  const statePath = getCodexGlobalStatePath()
  try {
    const raw = await readFile(statePath, 'utf8')
    const payload = asRecord(JSON.parse(raw)) ?? {}
    return normalizeThreadTitleCache(payload['thread-titles'])
  } catch {
    return EMPTY_THREAD_TITLE_CACHE
  }
}

async function writeThreadTitleCache(cache: ThreadTitleCache): Promise<void> {
  const statePath = getCodexGlobalStatePath()
  let payload: Record<string, unknown> = {}
  try {
    const raw = await readFile(statePath, 'utf8')
    payload = asRecord(JSON.parse(raw)) ?? {}
  } catch {
    payload = {}
  }
  payload['thread-titles'] = cache
  await writeFile(statePath, JSON.stringify(payload), 'utf8')
}

async function readPinnedThreadIds(): Promise<string[]> {
  const statePath = getCodexGlobalStatePath()
  try {
    const raw = await readFile(statePath, 'utf8')
    const payload = asRecord(JSON.parse(raw)) ?? {}
    return normalizePinnedThreadIds(payload[PINNED_THREAD_IDS_KEY])
  } catch {
    return []
  }
}

async function writePinnedThreadIds(threadIds: string[]): Promise<void> {
  const statePath = getCodexGlobalStatePath()
  let payload: Record<string, unknown> = {}
  try {
    const raw = await readFile(statePath, 'utf8')
    payload = asRecord(JSON.parse(raw)) ?? {}
  } catch {
    payload = {}
  }

  payload[PINNED_THREAD_IDS_KEY] = normalizePinnedThreadIds(threadIds)
  await writeFile(statePath, JSON.stringify(payload), 'utf8')
}

const THREAD_QUEUE_STATE_KEY = 'thread-queue-state'
const CLAIMED_QUEUE_IDS_KEY = 'codes-claimed-queue-ids'
const CLAIMED_QUEUE_IDS_LIMIT = 512

class QueueConflict extends Error {}

// A lost reply is not a refusal: the detached worker may already have
// accepted this turn. Replaying it as a new turn would submit the same input twice.
class TurnReceiptLost extends Error {}

function queueEntryKey(threadId: string, queueId: string): string {
  return JSON.stringify([threadId, queueId])
}

type ThreadQueueState = Record<string, StoredQueuedMessage[]>

type BackendQueuedTurn = {
  threadId: string
  message: StoredQueuedMessage
  index: number
  nextId?: string
}

type ThreadQueueStateUpdate<T> = {
  nextState: ThreadQueueState
  result: T
}

type ThreadQueueChangedListener = (threadId: string, queue: StoredQueuedMessage[]) => void
const threadQueueChangedListeners = new Set<ThreadQueueChangedListener>()

function subscribeThreadQueueChanges(listener: ThreadQueueChangedListener): () => void {
  threadQueueChangedListeners.add(listener)
  return () => threadQueueChangedListeners.delete(listener)
}

function emitThreadQueueChanged(threadId: string, queue: StoredQueuedMessage[]): void {
  // Queue snapshots are sent after the state file has been committed. Clone the
  // shallow message records so one listener cannot mutate another listener's
  // view while the SSE fan-out is running.
  const snapshot = queue.map((message) => ({ ...message }))
  for (const listener of threadQueueChangedListeners) {
    try {
      listener(threadId, snapshot)
    } catch {
      // A disconnected browser must never make a queue write fail.
    }
  }
}

type ResolvedCollaborationModeSettings = {
  model: string
  reasoningEffort: ReasoningEffort | null
}

function normalizeStoredQueuedMessage(value: unknown): StoredQueuedMessage | null {
  const record = asRecord(value)
  if (!record) return null

  const id = typeof record.id === 'string' ? record.id.trim() : ''
  if (!id) return null

  const normalizeNamedPathItems = (items: unknown): Array<{ name: string; path: string }> => {
    if (!Array.isArray(items)) return []
    return items.flatMap((item) => {
      const itemRecord = asRecord(item)
      if (!itemRecord) return []
      const name = typeof itemRecord.name === 'string' ? itemRecord.name.trim() : ''
      const path = typeof itemRecord.path === 'string' ? itemRecord.path.trim() : ''
      return name && path ? [{ name, path }] : []
    })
  }

  const normalizeFileAttachments = (items: unknown): Array<{ label: string; path: string; fsPath: string }> => {
    if (!Array.isArray(items)) return []
    return items.flatMap((item) => {
      const itemRecord = asRecord(item)
      if (!itemRecord) return []
      const label = typeof itemRecord.label === 'string' ? itemRecord.label.trim() : ''
      const path = typeof itemRecord.path === 'string' ? itemRecord.path.trim() : ''
      const fsPath = typeof itemRecord.fsPath === 'string' ? itemRecord.fsPath.trim() : ''
      return label && path && fsPath ? [{ label, path, fsPath }] : []
    })
  }

  const permissionOverrides = normalizeQueuedPermissionOverrides(record.permissionOverrides)
  return {
    id,
    text: typeof record.text === 'string' ? record.text : '',
    imageUrls: normalizeStringArray(record.imageUrls),
    skills: normalizeNamedPathItems(record.skills),
    fileAttachments: normalizeFileAttachments(record.fileAttachments),
    ...(typeof record.modelId === 'string' ? { modelId: record.modelId.trim() } : {}),
    ...(typeof record.reasoningEffort === 'string' ? { reasoningEffort: normalizeReasoningEffort(record.reasoningEffort) } : {}),
    ...(record.serviceTier === 'fast' || record.serviceTier === null ? { serviceTier: record.serviceTier } : {}),
    ...(permissionOverrides ? { permissionOverrides } : {}),
    collaborationMode: record.collaborationMode === 'plan' ? 'plan' : 'default',
  }
}

function normalizeThreadQueueState(value: unknown): ThreadQueueState {
  const record = asRecord(value)
  if (!record) return {}

  const state: ThreadQueueState = Object.create(null)
  for (const [threadId, rawMessages] of Object.entries(record)) {
    const normalizedThreadId = threadId.trim()
    if (!normalizedThreadId || !Array.isArray(rawMessages)) continue
    const ids = new Set<string>()
    const messages = rawMessages.flatMap((item) => {
      const message = normalizeStoredQueuedMessage(item)
      if (!message || ids.has(message.id)) return []
      ids.add(message.id)
      return [message]
    })
    if (messages.length > 0) {
      state[normalizedThreadId] = messages
    }
  }
  return state
}

// Pins, workspace order, titles and queued turns share one JSON file. Queue
// their entire read/modify/write cycles so saving one cannot erase another.
let globalStateMutation: Promise<unknown> = Promise.resolve()

function queueGlobalStateMutation<T>(mutation: () => Promise<T>): Promise<T> {
  const run = globalStateMutation.then(mutation)
  globalStateMutation = run.catch(() => {})
  return run
}

async function readQueuePayload(): Promise<Record<string, unknown>> {
  try {
    const raw = await readFile(getCodexGlobalStatePath(), 'utf8')
    return asRecord(JSON.parse(raw)) ?? {}
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return {}
    throw error
  }
}

async function readThreadQueueState(): Promise<ThreadQueueState> {
  // Also serialize reads: a concurrent write truncates the file before filling it.
  return queueGlobalStateMutation(async () => normalizeThreadQueueState((await readQueuePayload())[THREAD_QUEUE_STATE_KEY]))
}

async function withThreadQueueStateUpdate<T>(
  update: (state: ThreadQueueState, claimed: Set<string>) => ThreadQueueStateUpdate<T>,
): Promise<T> {
  return queueGlobalStateMutation(async () => {
    const payload = await readQueuePayload()
    const currentState = normalizeThreadQueueState(payload[THREAD_QUEUE_STATE_KEY])
    const ids = payload[CLAIMED_QUEUE_IDS_KEY]
    const claimed = new Set<string>(Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [])
    const { nextState, result } = update(currentState, claimed)
    if (nextState === currentState) return result
    const normalizedNextState = normalizeThreadQueueState(nextState)
    // Receipts also cover explicit removals. A delayed add retry can arrive
    // after another tab has removed the item, even across a bridge restart.
    if (claimed.size) payload[CLAIMED_QUEUE_IDS_KEY] = [...claimed].slice(-CLAIMED_QUEUE_IDS_LIMIT)
    else delete payload[CLAIMED_QUEUE_IDS_KEY]
    if (Object.keys(normalizedNextState).length) payload[THREAD_QUEUE_STATE_KEY] = normalizedNextState
    else delete payload[THREAD_QUEUE_STATE_KEY]
    await writeFile(getCodexGlobalStatePath(), JSON.stringify(payload), 'utf8')
    // Mutations replace just the queues they touch. Unrelated conversations
    // need neither a full serialization for comparison nor a new SSE snapshot.
    for (const threadId of new Set([...Object.keys(currentState), ...Object.keys(normalizedNextState)])) {
      if (currentState[threadId] !== nextState[threadId]) emitThreadQueueChanged(threadId, normalizedNextState[threadId] ?? [])
    }
    return result
  })
}

async function appendThreadQueuedMessage(threadId: string, message: StoredQueuedMessage, index?: number): Promise<void> {
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId) throw new Error('threadId is required')
  await withThreadQueueStateUpdate((state, claimed) => {
    if (claimed.has(queueEntryKey(normalizedThreadId, message.id))) throw new QueueConflict('Message is no longer queued')
    const queue = [...(state[normalizedThreadId] ?? [])]
    const existing = queue.find(item => item.id === message.id)
    if (existing) {
      if (!isDeepStrictEqual(existing, message)) throw new QueueConflict('Queue ID is already in use')
      return { nextState: state, result: undefined }
    }
    // Omitted on ordinary sends: always append to the latest server queue,
    // even if another tab submitted an item while this request was in flight.
    queue.splice(index ?? queue.length, 0, message)
    return { nextState: { ...state, [normalizedThreadId]: queue }, result: undefined }
  })
}

function normalizeCollaborationModeReasoningEffort(value: ReasoningEffort | '' | null | undefined): ReasoningEffort | null {
  return value && value.length > 0 ? value : null
}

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

function buildTextWithAttachments(prompt: string, files: StoredQueuedMessage['fileAttachments']): string {
  if (files.length === 0) return prompt
  let prefix = '# Files mentioned by the user:\n'
  for (const f of files) {
    prefix += `\n## ${f.label}: ${f.path}\n`
  }
  return `${prefix}\n## My request for Codex:\n\n${prompt}\n`
}

function escapeHeartbeatXmlText(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
}

function fileNameFromPath(pathValue: string): string {
  const normalized = pathValue.replace(/\\/g, '/')
  const segments = normalized.split('/').filter(Boolean)
  return segments.at(-1) ?? normalized
}

function extractThreadIdFromNotificationParams(params: unknown): string {
  const record = asRecord(params)
  if (!record) return ''
  const threadId =
    (typeof record.threadId === 'string' ? record.threadId : '') ||
    (typeof record.thread_id === 'string' ? record.thread_id : '') ||
    (typeof record.conversationId === 'string' ? record.conversationId : '') ||
    (typeof record.conversation_id === 'string' ? record.conversation_id : '')
  if (threadId) return threadId
  const thread = asRecord(record.thread)
  if (thread && typeof thread.id === 'string') return thread.id
  const turn = asRecord(record.turn)
  if (turn) {
    const turnThreadId =
      (typeof turn.threadId === 'string' ? turn.threadId : '') ||
      (typeof turn.thread_id === 'string' ? turn.thread_id : '')
    if (turnThreadId) return turnThreadId
  }
  return ''
}

function isTurnCompletedNotification(notification: { method: string; params: unknown }): boolean {
  return notification.method === 'turn/completed'
}

function getSessionIndexFileSignature(stats: { mtimeMs: number; size: number }): string {
  return `${String(stats.mtimeMs)}:${String(stats.size)}`
}

async function parseThreadTitlesFromSessionIndex(sessionIndexPath: string): Promise<ThreadTitleCache> {
  const latestById = new Map<string, SessionIndexThreadTitle>()
  const input = createReadStream(sessionIndexPath, { encoding: 'utf8' })
  const lines = createInterface({
    input,
    crlfDelay: Infinity,
  })

  try {
    for await (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue

      try {
        const entry = normalizeSessionIndexThreadTitle(JSON.parse(trimmed) as unknown)
        if (!entry) continue

        const previous = latestById.get(entry.id)
        if (!previous || entry.updatedAtMs >= previous.updatedAtMs) {
          latestById.set(entry.id, entry)
        }
      } catch {
        // Skip malformed lines and keep scanning the rest of the index.
      }
    }
  } finally {
    lines.close()
    input.close()
  }

  const entries = Array.from(latestById.values()).sort((first, second) => second.updatedAtMs - first.updatedAtMs)
  const titles: Record<string, string> = {}
  const order: string[] = []
  for (const entry of entries) {
    titles[entry.id] = entry.title
    order.push(entry.id)
  }

  return trimThreadTitleCache({ titles, order })
}

async function readThreadTitlesFromSessionIndex(): Promise<ThreadTitleCache> {
  const sessionIndexPath = getCodexSessionIndexPath()

  try {
    const stats = await stat(sessionIndexPath)
    const fileSignature = getSessionIndexFileSignature(stats)
    if (sessionIndexThreadTitleCacheState.fileSignature === fileSignature) {
      return sessionIndexThreadTitleCacheState.cache
    }

    const cache = await parseThreadTitlesFromSessionIndex(sessionIndexPath)
    sessionIndexThreadTitleCacheState = { fileSignature, cache }
    return cache
  } catch {
    sessionIndexThreadTitleCacheState = {
      fileSignature: 'missing',
      cache: EMPTY_THREAD_TITLE_CACHE,
    }
    return sessionIndexThreadTitleCacheState.cache
  }
}

async function readMergedThreadTitleCache(): Promise<ThreadTitleCache> {
  const [sessionIndexCache, persistedCache] = await Promise.all([
    readThreadTitlesFromSessionIndex(),
    readThreadTitleCache(),
  ])
  return mergeThreadTitleCaches(persistedCache, sessionIndexCache)
}

function removeThreadIdsFromThreadTitleCache(cache: ThreadTitleCache, threadIds: Set<string>): ThreadTitleCache {
  const titles = { ...cache.titles }
  for (const threadId of threadIds) {
    delete titles[threadId]
  }
  return trimThreadTitleCache({
    titles,
    order: cache.order.filter((threadId) => !threadIds.has(threadId)),
  })
}

function isPathInsideDirectory(pathValue: string, directory: string): boolean {
  const relativePath = relative(resolve(directory), resolve(pathValue))
  return relativePath.length > 0 && !relativePath.startsWith('..') && !isAbsolute(relativePath)
}

function getAllowedSessionDirectories(): string[] {
  const codexHome = getCodexHomeDir()
  return [
    join(codexHome, 'sessions'),
    join(codexHome, 'archived_sessions'),
    join(codexHome, 'browser', 'sessions'),
  ]
}

function assertAllowedThreadSessionPath(sessionPath: string): string {
  if (!sessionPath || !isAbsolute(sessionPath)) {
    throw new Error('Thread session path is missing or not absolute')
  }

  const resolvedPath = resolve(sessionPath)
  if (!resolvedPath.endsWith('.jsonl')) {
    throw new Error('Thread session path is not a JSONL file')
  }

  if (!getAllowedSessionDirectories().some((directory) => isPathInsideDirectory(resolvedPath, directory))) {
    throw new Error('Thread session path is outside allowed Codex session directories')
  }

  return resolvedPath
}

async function doesFileExist(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath)
    return info.isFile()
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false
    throw error
  }
}

async function doesRegularFileExist(filePath: string): Promise<boolean> {
  try {
    const info = await lstat(filePath)
    if (!info.isFile()) {
      throw new Error('Thread session path is not a regular file')
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false
    throw error
  }
}

function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function sqlIdentifier(value: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(value)) {
    throw new Error(`Invalid SQLite identifier: ${value}`)
  }
  return `"${value}"`
}

async function runSqliteScript(databasePath: string, script: string): Promise<string> {
  const sqliteCommand = readFirstTrimmedEnv(ENV_KEYS.sqliteCommand) || 'sqlite3'
  const invocation = getSpawnInvocation(sqliteCommand, [databasePath])
  return await new Promise<string>((resolve, reject) => {
    const proc = spawn(invocation.command, invocation.args, {
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    proc.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })
    proc.on('error', (error) => {
      reject(new Error(`sqlite3 is required to update Codex session database: ${error.message}`))
    })
    proc.on('close', (code) => {
      if (code === 0) {
        resolve(stdout.trim())
        return
      }
      const details = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n')
      reject(new Error(details || `sqlite3 failed with exit code ${String(code)}`))
    })
    proc.stdin.end(`${script.trim()}\n`)
  })
}

async function sqliteTableExists(databasePath: string, tableName: string): Promise<boolean> {
  const output = await runSqliteScript(
    databasePath,
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ${sqlStringLiteral(tableName)} LIMIT 1;`,
  )
  return output.split(/\r?\n/u).some((line) => line.trim() === tableName)
}

async function deleteThreadIdsFromSqliteTable(
  databasePath: string,
  tableName: string,
  threadIdColumn: string,
  threadIds: Set<string>,
): Promise<number> {
  if (threadIds.size === 0) return 0
  if (!await doesFileExist(databasePath)) return 0
  if (!await sqliteTableExists(databasePath, tableName)) return 0

  const table = sqlIdentifier(tableName)
  const column = sqlIdentifier(threadIdColumn)
  const idList = Array.from(threadIds).map(sqlStringLiteral).join(', ')
  const output = await runSqliteScript(databasePath, `
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    BEGIN IMMEDIATE;
    DELETE FROM ${table} WHERE ${column} IN (${idList});
    SELECT changes();
    COMMIT;
  `)
  const changedRows = Number.parseInt(output.split(/\r?\n/u).at(-1)?.trim() ?? '0', 10)
  return Number.isFinite(changedRows) ? changedRows : 0
}

async function readThreadRolloutPathFromStateDatabase(threadId: string): Promise<string | null> {
  const stateDatabasePath = getCodexStateDatabasePath()
  if (!await doesFileExist(stateDatabasePath)) return null
  if (!await sqliteTableExists(stateDatabasePath, 'threads')) return null

  const output = await runSqliteScript(stateDatabasePath, `
    .mode tabs
    SELECT id, COALESCE(rollout_path, '')
    FROM threads
    WHERE id = ${sqlStringLiteral(threadId)}
    LIMIT 1;
  `)
  const firstLine = output.split(/\r?\n/u).find((line) => line.trim().length > 0)
  if (!firstLine) return null
  const [rowThreadId, ...rolloutPathParts] = firstLine.split('\t')
  if (rowThreadId !== threadId) return null
  return rolloutPathParts.join('\t').trim()
}

function isMissingThreadSessionReadError(error: unknown): boolean {
  const message = getErrorMessage(error, '').toLowerCase()
  return (
    message.includes('enoent') ||
    message.includes('no such file') ||
    message.includes('not found') ||
    message.includes('no rollout found') ||
    message.includes('missing rollout')
  )
}

async function resolveMissingThreadSessionDeletionTarget(threadId: string): Promise<ThreadSessionDeletionTarget | null> {
  const rolloutPath = await readThreadRolloutPathFromStateDatabase(threadId)
  if (rolloutPath === null) return null
  if (!rolloutPath) {
    return { threadId, sessionPath: null, fileExists: false }
  }

  const sessionPath = assertAllowedThreadSessionPath(rolloutPath)
  const fileExists = await doesRegularFileExist(sessionPath)
  return { threadId, sessionPath, fileExists }
}

function isThreadRecordInProgress(thread: Record<string, unknown> | null): boolean {
  if (!thread) return false
  if (thread.inProgress === true) return true

  const status = asRecord(thread.status)
  const statusType = readNonEmptyString(status?.type) || readNonEmptyString(thread.status)
  if (statusType === 'inProgress' || statusType === 'running' || statusType === 'active') return true

  const turns = Array.isArray(thread.turns) ? thread.turns : []
  return turns.some((turn) => readNonEmptyString(asRecord(turn)?.status) === 'inProgress')
}

async function resolveThreadSessionDeletionTarget(
  appServer: RpcExecutor,
  threadId: string,
): Promise<ThreadSessionDeletionTarget> {
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId) {
    throw new Error('threadId is required')
  }

  let threadReadResult: Record<string, unknown> | null = null
  try {
    threadReadResult = asRecord(await appServer.rpc('thread/read', {
      threadId: normalizedThreadId,
      includeTurns: true,
    }))
  } catch (error) {
    if (isMissingThreadSessionReadError(error)) {
      const fallbackTarget = await resolveMissingThreadSessionDeletionTarget(normalizedThreadId)
      if (fallbackTarget) return fallbackTarget
    }
    throw error
  }
  const thread = asRecord(threadReadResult?.thread)
  if (!thread) {
    throw new Error(`Thread not found: ${normalizedThreadId}`)
  }

  const resultThreadId = readNonEmptyString(thread.id) || normalizedThreadId
  if (resultThreadId !== normalizedThreadId) {
    throw new Error('thread/read returned a different thread')
  }

  if (isThreadRecordInProgress(thread)) {
    throw new Error(`Thread is still running: ${normalizedThreadId}`)
  }

  const sessionPath = assertAllowedThreadSessionPath(readNonEmptyString(thread.path))
  const fileExists = await doesRegularFileExist(sessionPath)

  return {
    threadId: normalizedThreadId,
    sessionPath,
    fileExists,
  }
}

async function listThreadIdsByExactCwd(
  appServer: RpcExecutor,
  cwd: string,
  archived: boolean,
): Promise<string[]> {
  const threadIds: string[] = []
  let cursor: string | null = null

  do {
    const response = asRecord(await appServer.rpc('thread/list', {
      archived,
      cwd,
      limit: 100,
      sortKey: 'updated_at',
      modelProviders: [],
      cursor,
    }))
    const data = Array.isArray(response?.data) ? response.data : []
    for (const row of data) {
      const threadId = readNonEmptyString(asRecord(row)?.id)
      if (threadId && !threadIds.includes(threadId)) {
        threadIds.push(threadId)
      }
    }
    cursor = readNonEmptyString(response?.nextCursor) || null
  } while (cursor)

  return threadIds
}

async function startProjectAutomationThread(appServer: RpcExecutor, cwd: string): Promise<string> {
  const normalizedCwd = cwd.trim()
  if (!normalizedCwd) throw new Error('Project automation cwd is required')
  const response = asRecord(await appServer.rpc('thread/start', { cwd: normalizedCwd, persistExtendedHistory: true }))
  const thread = asRecord(response?.thread)
  const threadId = readNonEmptyString(thread?.id) || readNonEmptyString(response?.threadId)
  if (!threadId) throw new Error('thread/start did not return a project automation thread id')
  return threadId
}

async function removeThreadIdsFromSessionIndex(threadIds: Set<string>): Promise<void> {
  if (threadIds.size === 0) return

  const sessionIndexPath = getCodexSessionIndexPath()
  let raw = ''
  try {
    raw = await readFile(sessionIndexPath, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return
    throw error
  }

  const nextLines: string[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let shouldRemove = false
    try {
      const record = asRecord(JSON.parse(line) as unknown)
      shouldRemove =
        threadIds.has(readNonEmptyString(record?.id)) ||
        threadIds.has(readNonEmptyString(record?.session_id))
    } catch {
      shouldRemove = false
    }
    if (!shouldRemove) {
      nextLines.push(line)
    }
  }

  await writeFile(sessionIndexPath, nextLines.length > 0 ? `${nextLines.join('\n')}\n` : '', 'utf8')
  sessionIndexThreadTitleCacheState = {
    fileSignature: null,
    cache: EMPTY_THREAD_TITLE_CACHE,
  }
}

async function removeThreadIdsFromStateDatabase(threadIds: Set<string>): Promise<void> {
  await deleteThreadIdsFromSqliteTable(getCodexStateDatabasePath(), 'threads', 'id', threadIds)
}

async function removeThreadIdsFromLogsDatabase(threadIds: Set<string>): Promise<void> {
  try {
    await deleteThreadIdsFromSqliteTable(getCodexLogsDatabasePath(), 'logs', 'thread_id', threadIds)
  } catch {
    // 日志库不存在或结构漂移不应阻止会话本体删除。
  }
}

async function cleanupDeletedThreadMetadata(threadIds: Set<string>): Promise<void> {
  if (threadIds.size === 0) return

  await queueGlobalStateMutation(async () => {
    const titleCache = await readThreadTitleCache()
    await writeThreadTitleCache(removeThreadIdsFromThreadTitleCache(titleCache, threadIds))
    const pinnedThreadIds = await readPinnedThreadIds()
    await writePinnedThreadIds(pinnedThreadIds.filter((threadId) => !threadIds.has(threadId)))
  })

  await withThreadQueueStateUpdate((state) => {
    const nextState = { ...state }
    for (const threadId of threadIds) {
      delete nextState[threadId]
    }
    return { nextState, result: undefined }
  })

  await removeThreadIdsFromSessionIndex(threadIds)
  await removeAutomationsForThreadIds(threadIds)
}

async function deleteResolvedThreadSessions(targets: ThreadSessionDeletionTarget[]): Promise<DeletedThreadSessionsResult> {
  const deletedThreadIds = targets.map((target) => target.threadId)
  const deletedThreadIdSet = new Set(deletedThreadIds)
  await removeThreadIdsFromStateDatabase(deletedThreadIdSet)
  await removeThreadIdsFromLogsDatabase(deletedThreadIdSet)

  for (const target of targets) {
    if (target.fileExists && target.sessionPath) {
      await rm(target.sessionPath, { force: false })
    }
  }
  await cleanupDeletedThreadMetadata(deletedThreadIdSet)
  return { deletedThreadIds }
}

export async function deleteThreadSessionsById(
  appServer: RpcExecutor,
  threadIds: string[],
): Promise<DeletedThreadSessionsResult> {
  const normalizedThreadIds = [...new Set(threadIds.map((threadId) => threadId.trim()).filter(Boolean))]
  if (normalizedThreadIds.length === 0) {
    return { deletedThreadIds: [] }
  }

  const targets = await Promise.all(
    normalizedThreadIds.map((threadId) => resolveThreadSessionDeletionTarget(appServer, threadId)),
  )
  const result = await deleteResolvedThreadSessions(targets)
  await Promise.all(result.deletedThreadIds.map(threadId => appServer.clearGoalRetryLinks?.(threadId)))
  return result
}

export async function deleteThreadSessionsByExactCwd(
  appServer: RpcExecutor,
  cwd: string,
): Promise<DeletedThreadSessionsResult> {
  const normalizedCwd = cwd.trim()
  if (!normalizedCwd) {
    throw new Error('cwd is required')
  }

  const threadIds = [
    ...await listThreadIdsByExactCwd(appServer, normalizedCwd, false),
    ...await listThreadIdsByExactCwd(appServer, normalizedCwd, true),
  ]
  return deleteThreadSessionsById(appServer, threadIds)
}

async function readWorkspaceRootsState(): Promise<WorkspaceRootsState> {
  const statePath = getCodexGlobalStatePath()
  let payload: Record<string, unknown> = {}

  try {
    const raw = await readFile(statePath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    payload = asRecord(parsed) ?? {}
  } catch {
    payload = {}
  }

  return {
    order: normalizeStringArray(payload['electron-saved-workspace-roots']),
    labels: normalizeStringRecord(payload['electron-workspace-root-labels']),
    active: normalizeStringArray(payload['active-workspace-roots']),
    projectOrder: normalizeStringArray(payload['project-order']),
    remoteProjects: normalizeRemoteProjects(payload['remote-projects']),
  }
}

async function writeWorkspaceRootsState(nextState: WorkspaceRootsState): Promise<void> {
  const statePath = getCodexGlobalStatePath()
  let payload: Record<string, unknown> = {}
  try {
    const raw = await readFile(statePath, 'utf8')
    payload = asRecord(JSON.parse(raw)) ?? {}
  } catch {
    payload = {}
  }

  payload['electron-saved-workspace-roots'] = normalizeStringArray(nextState.order)
  payload['electron-workspace-root-labels'] = normalizeStringRecord(nextState.labels)
  payload['active-workspace-roots'] = normalizeStringArray(nextState.active)
  payload['project-order'] = normalizeStringArray(nextState.projectOrder)

  await writeFile(statePath, JSON.stringify(payload), 'utf8')
}

function prependUniqueString(value: string, items: string[]): string[] {
  return [value, ...items.filter((item) => item !== value)]
}

async function updateWorkspaceRootsState(
  updater: (existingState: WorkspaceRootsState) => WorkspaceRootsState,
): Promise<void> {
  await queueGlobalStateMutation(async () => {
    const existingState = await readWorkspaceRootsState()
    await writeWorkspaceRootsState(updater(existingState))
  })
}

async function persistWorkspaceRoot(workspaceRoot: string, label = ''): Promise<void> {
  const normalizedRoot = workspaceRoot.trim()
  if (!normalizedRoot) return

  await updateWorkspaceRootsState((existingState) => {
    const nextLabels = { ...existingState.labels }
    const trimmedLabel = label.trim()
    if (trimmedLabel.length > 0) {
      nextLabels[normalizedRoot] = trimmedLabel
    }
    return {
      order: prependUniqueString(normalizedRoot, existingState.order),
      labels: nextLabels,
      active: prependUniqueString(normalizedRoot, existingState.active),
      projectOrder: prependUniqueString(normalizedRoot, existingState.projectOrder),
      remoteProjects: existingState.remoteProjects,
    }
  })
}

async function rollbackCreatedWorktree(
  gitRoot: string,
  worktreeCwd: string,
  cleanupDirectory?: string,
  branchName?: string,
): Promise<void> {
  try {
    await runCommand('git', ['worktree', 'remove', '--force', worktreeCwd], { cwd: gitRoot })
  } catch {
    await rm(worktreeCwd, { recursive: true, force: true }).catch(() => undefined)
  }

  if (cleanupDirectory && cleanupDirectory !== worktreeCwd) {
    await rm(cleanupDirectory, { recursive: true, force: true }).catch(() => undefined)
  }

  if (branchName) {
    await runCommand('git', ['branch', '-D', branchName], { cwd: gitRoot }).catch(() => undefined)
  }
}

function normalizeTelegramBridgeConfig(value: unknown): TelegramBridgeConfigState {
  const record = asRecord(value)
  if (!record) return { botToken: '', chatIds: [], allowedUserIds: [] }
  const botToken = typeof record.botToken === 'string' ? record.botToken.trim() : ''
  const rawChatIds = Array.isArray(record.chatIds) ? record.chatIds : []
  const chatIds = Array.from(new Set(rawChatIds
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
    .map((value) => Math.trunc(value)))).slice(0, 50)
  const rawAllowedUserIds = Array.isArray(record.allowedUserIds) ? record.allowedUserIds : []
  const allowAllUsers = rawAllowedUserIds.some((value) => typeof value === 'string' && value.trim() === '*')
  const normalizedAllowedUserIds = Array.from(new Set(rawAllowedUserIds
    .map((value) => {
      if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
      if (typeof value === 'string') {
        const normalized = value.trim().replace(/^(telegram|tg):/i, '').trim()
        if (/^-?\d+$/.test(normalized)) {
          return Number.parseInt(normalized, 10)
        }
      }
      return Number.NaN
    })
    .filter((value) => Number.isFinite(value)))).slice(0, 100)
  const allowedUserIds: Array<number | '*'> = allowAllUsers
    ? ['*' as const, ...normalizedAllowedUserIds]
    : normalizedAllowedUserIds
  return { botToken, chatIds, allowedUserIds }
}

async function readTelegramBridgeConfig(): Promise<TelegramBridgeConfigState> {
  const telegramConfigPath = getTelegramBridgeConfigPath()
  try {
    const raw = await readFile(telegramConfigPath, 'utf8')
    const payload = asRecord(JSON.parse(raw)) ?? {}
    return normalizeTelegramBridgeConfig(payload)
  } catch {
    return { botToken: '', chatIds: [], allowedUserIds: [] }
  }
}

async function writeTelegramBridgeConfig(nextState: TelegramBridgeConfigState): Promise<void> {
  const normalized = normalizeTelegramBridgeConfig(nextState)
  const telegramConfigPath = getTelegramBridgeConfigPath()
  await writeFile(telegramConfigPath, JSON.stringify({
    botToken: normalized.botToken,
    chatIds: normalized.chatIds,
    allowedUserIds: normalized.allowedUserIds,
  }), 'utf8')
}

let telegramBridgeConfigMutation: Promise<void> = Promise.resolve()

function rememberTelegramChatId(chatId: number): Promise<void> {
  const normalizedChatId = Math.trunc(chatId)
  if (!Number.isFinite(normalizedChatId)) return Promise.resolve()

  telegramBridgeConfigMutation = telegramBridgeConfigMutation.then(async () => {
    const current = await readTelegramBridgeConfig()
    if (current.chatIds.includes(normalizedChatId)) return
    const next = {
      ...current,
      chatIds: [normalizedChatId, ...current.chatIds].slice(0, 50),
    }
    await writeTelegramBridgeConfig(next)
  })
  return telegramBridgeConfigMutation
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const raw = await readRawBody(req)
  if (raw.length === 0) return null
  const text = raw.toString('utf8').trim()
  if (text.length === 0) return null
  return JSON.parse(text) as unknown
}

async function readRawBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Uint8Array[] = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks)
}

function bufferIndexOf(buf: Buffer, needle: Buffer, start = 0): number {
  for (let i = start; i <= buf.length - needle.length; i++) {
    let match = true
    for (let j = 0; j < needle.length; j++) {
      if (buf[i + j] !== needle[j]) { match = false; break }
    }
    if (match) return i
  }
  return -1
}

function handleFileUpload(req: IncomingMessage, res: ServerResponse): void {
  const chunks: Buffer[] = []
  req.on('data', (chunk: Buffer) => chunks.push(chunk))
  req.on('end', async () => {
    try {
      const body = Buffer.concat(chunks)
      const contentType = req.headers['content-type'] ?? ''
      const boundaryMatch = contentType.match(/boundary=(.+)/i)
      if (!boundaryMatch) { setJson(res, 400, { error: 'Missing multipart boundary' }); return }
      const boundary = boundaryMatch[1]
      const boundaryBuf = Buffer.from(`--${boundary}`)
      const parts: Buffer[] = []
      let searchStart = 0
      while (searchStart < body.length) {
        const idx = body.indexOf(boundaryBuf, searchStart)
        if (idx < 0) break
        if (searchStart > 0) parts.push(body.subarray(searchStart, idx))
        searchStart = idx + boundaryBuf.length
        if (body[searchStart] === 0x0d && body[searchStart + 1] === 0x0a) searchStart += 2
      }
      let fileName = 'uploaded-file'
      let fileData: Buffer | null = null
      const headerSep = Buffer.from('\r\n\r\n')
      for (const part of parts) {
        const headerEnd = bufferIndexOf(part, headerSep)
        if (headerEnd < 0) continue
        const headers = part.subarray(0, headerEnd).toString('utf8')
        const fnMatch = headers.match(/filename="([^"]+)"/i)
        if (!fnMatch) continue
        fileName = fnMatch[1].replace(/[/\\]/g, '_')
        let end = part.length
        if (end >= 2 && part[end - 2] === 0x0d && part[end - 1] === 0x0a) end -= 2
        fileData = part.subarray(headerEnd + 4, end)
        break
      }
      if (!fileData) { setJson(res, 400, { error: 'No file in request' }); return }
      const uploadDir = join(tmpdir(), 'codes-uploads')
      await mkdir(uploadDir, { recursive: true })
      const destDir = await mkdtemp(join(uploadDir, 'f-'))
      const destPath = join(destDir, fileName)
      await writeFile(destPath, fileData)
      setJson(res, 200, { path: destPath })
    } catch (err) {
      setJson(res, 500, { error: getErrorMessage(err, 'Upload failed') })
    }
  })
  req.on('error', (err: Error) => {
    setJson(res, 500, { error: getErrorMessage(err, 'Upload stream error') })
  })
}

function httpPost(
  url: string,
  headers: Record<string, string | number>,
  body: Buffer,
): Promise<{ status: number; body: string }> {
  const doRequest = url.startsWith('http://') ? httpRequest : httpsRequest
  return new Promise((resolve, reject) => {
    const req = doRequest(url, { method: 'POST', headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 500, body: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

let curlImpersonateAvailable: boolean | null = null

function curlImpersonatePost(
  url: string,
  headers: Record<string, string | number>,
  body: Buffer,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const args = ['-s', '-w', '\n%{http_code}', '-X', 'POST', url]
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === 'content-length') continue
      args.push('-H', `${k}: ${String(v)}`)
    }
    args.push('--data-binary', '@-')
    const proc = spawn('curl-impersonate-chrome', args, {
      env: { ...process.env, CURL_IMPERSONATE: 'chrome116' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const chunks: Buffer[] = []
    proc.stdout.on('data', (c: Buffer) => chunks.push(c))
    proc.on('error', (e) => {
      curlImpersonateAvailable = false
      reject(e)
    })
    proc.on('close', (code) => {
      const raw = Buffer.concat(chunks).toString('utf8')
      const lastNewline = raw.lastIndexOf('\n')
      const statusStr = lastNewline >= 0 ? raw.slice(lastNewline + 1).trim() : ''
      const responseBody = lastNewline >= 0 ? raw.slice(0, lastNewline) : raw
      const status = parseInt(statusStr, 10) || (code === 0 ? 200 : 500)
      curlImpersonateAvailable = true
      resolve({ status, body: responseBody })
    })
    proc.stdin.write(body)
    proc.stdin.end()
  })
}

async function proxyTranscribe(
  body: Buffer,
  contentType: string,
  authToken: string,
  userAgent: string,
  accountId?: string,
): Promise<{ status: number; body: string }> {
  const chatgptHeaders: Record<string, string | number> = {
    'Content-Type': contentType,
    'Content-Length': body.length,
    Authorization: `Bearer ${authToken}`,
    ...createCodexUpstreamIdentityHeaders(userAgent),
  }
  if (accountId) chatgptHeaders['ChatGPT-Account-Id'] = accountId

  const postFn = curlImpersonateAvailable !== false ? curlImpersonatePost : httpPost
  let result: { status: number; body: string }
  try {
    result = await postFn('https://chatgpt.com/backend-api/transcribe', chatgptHeaders, body)
  } catch {
    result = await httpPost('https://chatgpt.com/backend-api/transcribe', chatgptHeaders, body)
  }

  if (result.status === 403 && result.body.includes('cf_chl')) {
    if (curlImpersonateAvailable !== false && postFn !== curlImpersonatePost) {
      try {
        const ciResult = await curlImpersonatePost('https://chatgpt.com/backend-api/transcribe', chatgptHeaders, body)
        if (ciResult.status !== 403) return ciResult
      } catch {}
    }
    return { status: 503, body: JSON.stringify({ error: 'Transcription blocked by Cloudflare. Install curl-impersonate-chrome.' }) }
  }

  return result
}

const STREAM_EVENT_BUFFER_LIMIT = 400
const THREAD_RUNTIME_CACHE_LIMIT = 32
const CAPTURED_ITEM_LIMIT = 160
const STREAM_EVENT_BYTES_LIMIT = 1024 * 1024
const CAPTURED_ITEM_BYTES_LIMIT = 128 * 1024
const INTERRUPTED_TEXT_BYTES = 64 * 1024
const KEEPER_ACTIVE_TURN_LIMIT = 64
const KEEPER_ACTIVE_TOOL_LIMIT = 32
const KEEPER_TEXT_BYTES = 64 * 1024
const KEEPER_TEXT_SEGMENTS = 64

function keeperId(value: unknown): string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 && !value.includes('\u0000') ? value : ''
}

type StreamEventFrame = {
  method: string
  params: unknown
  atIso: string
}

type AppNotificationListener = (notification: { method: string; params: unknown }, atIso?: string) => void

type HandoffDelta = {
  threadId: string; turnId: string; itemId: string; phase?: string; delta: string
}

// A queue drain or RPC can attach the new Web process to a running keeper
// before EventSource connects. Keep only the unfinished public text from
// those inherited turns until the first successful SSE handshake.
class KeeperTextHandoff {
  private readonly turns = new Map<string, string>()
  private readonly segments: Array<{ params: HandoffDelta; bytes: number; atIso: string }> = []
  private bytes = 0

  attach(active: ReadonlyMap<string, string>): void {
    for (const [id, turn] of this.turns) if (active.get(id) !== turn) this.forget(id)
    for (const [id, turn] of active) this.turns.set(id, turn)
  }

  forget(threadId: string, itemId?: string): void {
    if (!itemId) this.turns.delete(threadId)
    for (let i = this.segments.length - 1; i >= 0; i--) {
      const { params, bytes } = this.segments[i]
      if (params.threadId !== threadId || (itemId && params.itemId !== itemId)) continue
      this.bytes -= bytes
      this.segments.splice(i, 1)
    }
  }

  observe(threadId: string, method: string, raw: unknown): void {
    const inherited = this.turns.get(threadId)
    if (!inherited) return
    const params = asRecord(raw)
    const turnId = keeperId(params?.turnId ?? params?.turn_id ?? asRecord(params?.turn)?.id)
    if (method === 'thread/closed' || method === 'thread/deleted' || method === 'thread/reverted'
      || (method === 'turn/started' && turnId && turnId !== inherited)
      || (method === 'turn/completed' && turnId === inherited)) {
      this.forget(threadId)
      return
    }
    if (turnId !== inherited) return
    if (method === 'item/completed') {
      const itemId = keeperId(asRecord(params?.item)?.id)
      if (itemId) this.forget(threadId, itemId)
      return
    }
    if (method !== 'item/agentMessage/delta') return
    const itemId = keeperId(params?.itemId)
    const phase = keeperId(params?.phase)
    const delta = params?.delta
    if (!itemId || typeof delta !== 'string' || !delta) return
    const bytes = Buffer.byteLength(delta)
    const previous = this.segments.at(-1)
    const append = previous && previous.params.threadId === threadId && previous.params.turnId === turnId
      && previous.params.itemId === itemId && previous.params.phase === (phase || undefined)
    // Drop an overflowing turn as a unit. Replaying a truncated suffix would
    // silently glue it to the prefix already shown in the browser.
    if (this.bytes + bytes > KEEPER_TEXT_BYTES || (!append && this.segments.length >= KEEPER_TEXT_SEGMENTS)) {
      this.forget(threadId)
      return
    }
    this.bytes += bytes
    if (append) {
      previous.bytes += bytes
      previous.params.delta += delta
    } else {
      this.segments.push({ bytes, atIso: new Date().toISOString(), params: { threadId, turnId, itemId, ...(phase ? { phase } : {}), delta } })
    }
  }

  snapshot(): StreamEventFrame[] {
    return this.segments.map(({ params, atIso }) => ({ method: 'item/agentMessage/delta', params: { ...params }, atIso }))
  }
}

type CapturedItem = {
  turnId: string
  data: Record<string, unknown>
  completed: boolean
  replayOffset?: number | null
  supersededWebActions?: string[]
  webReadSequence?: number
}

type CapturedTurn = { items: Map<string, CapturedItem>; textBytes: number }
type WebActionRead = { sequence: number; captured: ReadonlyMap<string, CapturedItem> }
const SUPERSEDED_WEB_ACTION_LIMIT = 8

function rememberThreadValue<T>(map: Map<string, T>, key: string, value: T, limit = THREAD_RUNTIME_CACHE_LIMIT): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
}

const MERGEABLE_ITEM_TYPES = new Set([
  'contextCompaction',
  'imageGeneration',
  'commandExecution',
  'fileChange',
  'mcpToolCall',
  'dynamicToolCall',
  'collabAgentToolCall',
  'webSearch',
])

// WebSearchItem's query is only a display fallback. Keep explicit fields
// across partial snapshots without reclassifying a search for a URL.
function mergeWebAction(value: unknown, fallback: unknown): Record<string, unknown> | null {
  const previous = asRecord(fallback)
  const action = asRecord(value) ?? previous
  if (!action) return null
  const { type } = action
  const prior = previous?.type === type ? previous : null
  if (type === 'openPage' || type === 'findInPage') {
    const url = readNonEmptyString(action.url) || readNonEmptyString(prior?.url) || null
    if (type === 'openPage') return { type, url }
    const pattern = readNonEmptyString(action.pattern) || readNonEmptyString(prior?.pattern) || null
    return { type, url, pattern }
  }
  if (type !== 'search') return { type: 'other' }
  const terms = (input: unknown): string[] => Array.isArray(input) ? input.filter(term => readNonEmptyString(term)) : []
  const queries = terms(action.queries)
  const earlier = terms(prior?.queries)
  const query = readNonEmptyString(action.query)
  const oldQuery = readNonEmptyString(prior?.query)
  // An explicit shorter list corrects a prior search. A lone query with
  // queries: null, by contrast, can be a sparse replay of the same search.
  const sameSearch = (!query || query === (oldQuery || earlier[0]))
    && (!queries.length || queries[0] === (oldQuery || earlier[0]))
  const all = !queries.length && sameSearch ? earlier : queries
  return { type, query: query || (sameSearch && oldQuery) || null, queries: all.length ? all : null }
}

function webActionFingerprint(value: unknown): string | undefined {
  const action = mergeWebAction(value, null)
  if (!action || action.type === 'other'
    || (action.type === 'search' && !action.query && !action.queries)
    || (action.type === 'openPage' && !action.url)
    || (action.type === 'findInPage' && !action.url && !action.pattern)) return
  return createHash('sha256').update(JSON.stringify(action)).digest('hex')
}

function rememberSupersededWebAction(captured: CapturedItem, previous: unknown, current: unknown): void {
  const before = webActionFingerprint(previous)
  const after = webActionFingerprint(current)
  const obsolete = (captured.supersededWebActions ?? []).filter(value => value !== after && value !== before)
  if (before && before !== after) obsolete.push(before)
  if (obsolete.length) captured.supersededWebActions = obsolete.slice(-SUPERSEDED_WEB_ACTION_LIMIT)
  else delete captured.supersededWebActions
}

function mergeCapturedWebItem(snapshot: Record<string, unknown>, captured: CapturedItem, read?: WebActionRead): Record<string, unknown> {
  const { data } = captured
  const action = mergeWebAction(snapshot.action, data.action)
  const fingerprint = webActionFingerprint(action)
  // Check the saved shape before filling its sparse fields. Otherwise an
  // obsolete A/null target becomes a never-observed A/new hybrid.
  const savedFingerprint = webActionFingerprint(snapshot.action)
  // A later completion time is explicit evidence that saved history changed
  // again, even if it intentionally returns to a previously observed target.
  const savedCompletion = typeof snapshot.completedAtMs === 'number' && Number.isFinite(snapshot.completedAtMs)
    ? snapshot.completedAtMs : undefined
  const capturedCompletion = typeof data.completedAtMs === 'number' && Number.isFinite(data.completedAtMs)
    ? data.completedAtMs : undefined
  const newerCompletion = savedCompletion !== undefined && capturedCompletion !== undefined && savedCompletion > capturedCompletion
  const olderCompletion = savedCompletion !== undefined && capturedCompletion !== undefined && savedCompletion < capturedCompletion
  const changedDuringRead = read && read.captured.get(readNonEmptyString(data.id)) !== captured
  const earlierRead = read && read.sequence < (captured.webReadSequence ?? 0)
  const superseded = (fingerprint && captured.supersededWebActions?.includes(fingerprint))
    || (savedFingerprint && captured.supersededWebActions?.includes(savedFingerprint))
  // A cached fallback is not a new storage observation. An in-flight page
  // cannot replace a completion received after that page started either.
  const preferCaptured = !read || changedDuringRead || earlierRead || olderCompletion || (superseded && !newerCompletion)
  const query = preferCaptured
    ? readNonEmptyString(data.query) || snapshot.query
    : readNonEmptyString(snapshot.query) || data.query
  const mergedAction = preferCaptured ? mergeWebAction(data.action, snapshot.action) : action
  if (preferCaptured) {
    rememberSupersededWebAction(captured, snapshot.action, mergedAction)
    rememberSupersededWebAction(captured, action, mergedAction)
  } else {
    rememberSupersededWebAction(captured, data.action, mergedAction)
    // Keep the capture object identity: only a new notification changes it.
    // Later reads may correct storage, while older concurrent reads cannot.
    const nextData = { ...data, query, action: mergedAction,
      ...(typeof snapshot.completedAtMs === 'number' && { completedAtMs: snapshot.completedAtMs }),
    }
    if (Buffer.byteLength(JSON.stringify(nextData)) <= CAPTURED_ITEM_BYTES_LIMIT) captured.data = nextData
    if (read) captured.webReadSequence = read.sequence
  }
  const { codesWebInProgress: _, ...row } = snapshot
  return { ...row, query, action: mergedAction,
    ...(preferCaptured && typeof data.completedAtMs === 'number' && { completedAtMs: data.completedAtMs }),
    ...(!captured.completed && snapshot.completedAtMs == null && { codesWebInProgress: true }),
  }
}

// thread/items/list can trail item/started until a command exits. Overlay only
// the currently running turn, never historical or reverted turns. A persisted
// result (including outputDeferred) is authoritative once it has settled.
export function mergeActiveToolItems(
  result: unknown,
  activeTurnId: string | undefined,
  captured: Iterable<CapturedItem> | undefined,
  webRead?: WebActionRead,
): unknown {
  if (!activeTurnId || !captured) return result
  const page = asRecord(result)
  const thread = asRecord(page?.thread)
  const turns = Array.isArray(thread?.turns) ? thread.turns : null
  const current = asRecord(turns?.at(-1))
  if (!page || !thread || !turns || current?.id !== activeTurnId || current.status !== 'inProgress'
    || (thread.activeTurnId && thread.activeTurnId !== activeTurnId) || !Array.isArray(current.items)) return result

  const sequence = [...captured].filter(item => item.turnId === activeTurnId)
  if (!sequence.some(item => MERGEABLE_ITEM_TYPES.has(readNonEmptyString(item.data.type)))) return result
  const items = mergeCapturedItems(current.items, sequence, 'activeTools', webRead)
  if (items === current.items) return result
  const nextTurns = [...turns.slice(0, -1), { ...current, items }]
  return { ...page, thread: { ...thread, turns: nextTurns } }
}

function mergeCapturedItems(items: unknown[], sequence: CapturedItem[], kind: 'activeTools' | 'interruptedReplies', webRead?: WebActionRead): unknown[] {
  const positions = new Map(items.map((item, index) => [asRecord(item)?.id, index]))
  const additions = new Map<number, unknown[]>()
  let updated: unknown[] | undefined
  let anchor = items.length
  // Walk start order backwards. Persisted commentary and steering messages
  // anchor untimed calls, but their ID-only markers must never become rows.
  for (let i = sequence.length - 1; i >= 0; i--) {
    const { data, completed } = sequence[i]
    const index = positions.get(data.id)
    if (index !== undefined) anchor = Math.min(anchor, index)
    if (kind === 'interruptedReplies') {
      if (index !== undefined || data.type !== 'agentMessage' || typeof data.text !== 'string' || !data.text.trim()) continue
    } else if (!MERGEABLE_ITEM_TYPES.has(readNonEmptyString(data.type))) continue
    if (data.type === 'webSearch' && index !== undefined) {
      const snapshot = asRecord(items[index])
      if (snapshot?.type !== 'webSearch' || hiddenTurnItem(snapshot)) continue
      updated ??= items.slice()
      updated[index] = mergeCapturedWebItem(snapshot, sequence[i], webRead)
      continue
    }
    if (index !== undefined) {
      const snapshot = asRecord(items[index])
      if (completed && snapshot?.status === 'inProgress' && snapshot.type === data.type) {
        updated ??= items.slice()
        updated[index] = hasToolImages(data) ? data : { ...snapshot, ...data }
      }
      continue
    }
    if (typeof data.startedAtMs === 'number') {
      while (anchor > 0) {
        const time = asRecord(items[anchor - 1])?.startedAtMs
        if (typeof time !== 'number' || time <= data.startedAtMs) break
        anchor--
      }
    }
    const group = additions.get(anchor) ?? []
    group.push(data.type === 'webSearch' && !completed ? { ...data, codesWebInProgress: true } : data)
    additions.set(anchor, group)
  }
  if (!updated && !additions.size) return items
  const merged: unknown[] = []
  for (let i = 0; i <= items.length; i++) {
    const group = additions.get(i)
    if (group) merged.push(...group.reverse())
    if (i < items.length) merged.push((updated ?? items)[i])
  }
  return merged
}

type ExternalThreadListener = {
  activity: Parameters<typeof watchExternalThreadEvents>[1]
  itemsChanged?: Parameters<typeof watchExternalThreadEvents>[3]
}

type ThreadTitleGenerationRevision = { revision: number; active: number }

class AppServerProcess {
  readonly runtimeTurns = new RuntimeTurns(getCodexHomeDir())
  private readonly externalThreadListeners = new Set<ExternalThreadListener>()
  private stopExternalThreadEvents: (() => void) | null = null
  private process: ChildProcessWithoutNullStreams | null = null
  private upstreamProcessPid: number | null = null
  private usesKeeper = false
  private keeperFailure: Error | null = null
  private nextKeeperSequence = 1
  private restarting: Promise<void> | null = null
  private runtimeId: string = randomUUID()
  private keeperRuntimeId = ''
  private clientInfo: CodexClientInfo | null = null
  private upstreamUserAgent: string | null = null
  private initialized = false
  private initializePromise: Promise<void> | null = null
  private readBuffer = ''
  private nextId = 1
  private readonly pending = new Map<number, { method: string; resolve: (value: unknown) => void; reject: (reason?: unknown) => void }>()
  private readonly keeperAcks = new Map<number, { resolve: () => void; reject: (error: Error) => void }>()
  private readonly notificationListeners = new Map<AppNotificationListener, boolean>()
  private readonly ephemeralTitleThreadIds = new Map<string, (status: string) => void>()
  private readonly releasedTitleThreadIds = new Map<string, true>()
  private readonly titleGenerationRevisions = new Map<string, ThreadTitleGenerationRevision>()
  private readonly pendingServerRequests = new Map<number, PendingServerRequest>()
  private readonly activeTurns = new Map<string, string>()
  private keeperTextHandoff: KeeperTextHandoff | null = new KeeperTextHandoff()
  private readonly streamEventsByThreadId = new Map<string, { frames: Array<{ frame: StreamEventFrame; bytes: number }>; bytes: number }>()
  private readonly lastThreadReadSnapshotByThreadId = new Map<string, unknown>()
  private readonly toolNotificationPreview = new ToolNotificationPreview()
  private readonly historyReader = new ThreadHistoryReader((method, params) => this.rpc(method, params))
  private readonly retryHistory = new TurnRetryHistory()
  private readonly goalRetrySessionPaths = new Map<string, string>()
  private readonly goalRetryObserver = new GoalRetryObserver(
    new GoalRetryLinksStore(getCodexHomeDir()),
    (threadId, link) => this.emitNotification({ method: 'codes/thread/goalRetryLink', params: { threadId, ...link } }),
    undefined,
    (threadId, link, active) => this.emitNotification({ method: 'codes/thread/goalRetryActivity', params: { threadId, ...link, active } }),
  )
  private readonly capturedItemsByThreadId = new Map<string, CapturedTurn>()
  private nextWebReadSequence = 0
  private readonly interruptedReplies = new Map<string, { threadId: string; sequence: CapturedItem[] }>()
  private readonly liveStateCache = new Map<string, { data: unknown; turnCount: number; sessionSize: number }>()
  private chatgptAuthRefreshPromise: Promise<ChatgptAuthTokensRefreshResponse> | null = null


  private getCodexRuntime(): { command: string; clientInfo: CodexClientInfo } {
    const runtime = resolveCodexTuiRuntime()
    if (!runtime) {
      throw new Error('Codex CLI is not available. Install @openai/codex or set CODES_CODEX_COMMAND.')
    }
    return runtime
  }

  private buildAppServerConfig(): { args: string[]; env: Record<string, string> } {
    return { args: buildAppServerArgs(), env: {} }
  }

  private start(): void {
    if (this.process) return

    const runtime = this.getCodexRuntime()
    const config = this.buildAppServerConfig()
    const useKeeper = supportsAppServerKeeper()
    const keeperConfig = {
      socketPath: getCodeSAppServerSocketPath(),
      codexCommand: runtime.command,
      appServerArgs: config.args,
      clientInfo: runtime.clientInfo,
      keeperKey: getCodeSAppServerKeeperKey({
        codexCommand: runtime.command,
        appServerArgs: config.args,
        clientInfo: runtime.clientInfo,
      }),
    }
    const invocation = useKeeper
      ? { command: process.execPath, args: [
          fileURLToPath(new URL('./codexAppServerKeeper.ts', import.meta.url)),
          '--proxy',
          JSON.stringify(keeperConfig),
        ] }
      : getSpawnInvocation(runtime.command, config.args)
    const spawnEnv = Object.keys(config.env).length > 0
      ? { ...process.env, ...config.env }
      : undefined
    const proc = spawn(invocation.command, invocation.args, { stdio: ['pipe', 'pipe', 'pipe'], ...(spawnEnv ? { env: spawnEnv } : {}) })
    this.process = proc
    this.usesKeeper = useKeeper
    this.keeperFailure = null
    this.upstreamProcessPid = null
    this.clientInfo = runtime.clientInfo

    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      if (this.process !== proc) return
      this.readBuffer += chunk

      let lineEnd = this.readBuffer.indexOf('\n')
      while (lineEnd !== -1) {
        const line = this.readBuffer.slice(0, lineEnd).trim()
        this.readBuffer = this.readBuffer.slice(lineEnd + 1)

        if (line.length > 0) {
          this.handleLine(line)
        }

        lineEnd = this.readBuffer.indexOf('\n')
      }
    })

    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', () => {
      // JSON-RPC errors are forwarded through responses.
    })

    const onExit = (failure: Error) => {
      if (this.process !== proc) return
      const wasInitialized = this.initialized
      this.resetProcess(failure)
      if (wasInitialized && !this.restarting) this.emitNotification({ method: 'codes/appServer/exited', params: { runtimeId: this.runtimeId } })
    }
    proc.once('error', onExit)
    proc.once(useKeeper ? 'close' : 'exit', () => onExit(this.keeperFailure ?? new Error('codex app-server exited unexpectedly')))
    proc.stdin.on('error', onExit)
  }

  getRuntimeId(): string {
    return this.runtimeId
  }

  pendingKeeperText(): StreamEventFrame[] {
    return this.keeperTextHandoff?.snapshot() ?? []
  }

  markStreamReady(runtimeId: string): void {
    if (runtimeId === this.runtimeId) this.keeperTextHandoff = null
  }

  onExternalThreadActivity(activity: ExternalThreadListener['activity'], itemsChanged?: ExternalThreadListener['itemsChanged']): () => void {
    const listener = { activity, itemsChanged }
    this.externalThreadListeners.add(listener)
    this.stopExternalThreadEvents ??= watchExternalThreadEvents(
      getCodexHomeDir(),
      (method, params) => {
        if (params.turnId) this.goalRetryObserver.external(params.threadId)
        for (const notify of this.externalThreadListeners) notify.activity(method, params)
      },
      (threadId, turnId) => this.runtimeTurns.isTracked(threadId, turnId),
      (threadId, turnId, entries) => {
        this.goalRetryObserver.external(threadId)
        for (const notify of this.externalThreadListeners) notify.itemsChanged?.(threadId, turnId, entries)
      },
      (threadId, turnId) => this.goalRetryObserver.invalidateActivity(threadId, turnId),
    )
    return () => {
      this.externalThreadListeners.delete(listener)
      if (this.externalThreadListeners.size > 0) return
      this.stopExternalThreadEvents?.()
      this.stopExternalThreadEvents = null
    }
  }

  private sendLine(payload: Record<string, unknown>): void {
    if (!this.process) {
      throw new Error('codex app-server is not running')
    }

    this.process.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  private sendKeeperCommand(command: 'reply' | 'restart', payload: Record<string, unknown> = {}): Promise<void> {
    const seq = this.nextKeeperSequence++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.keeperAcks.delete(seq)
        reject(new Error('CodeS app-server keeper did not acknowledge the request'))
      }, 8000)
      timer.unref()
      this.keeperAcks.set(seq, {
        resolve: () => { clearTimeout(timer); resolve() },
        reject: (error) => { clearTimeout(timer); reject(error) },
      })
      try { this.sendLine({ ...payload, codesKeeper: command, seq }) } catch (error) {
        clearTimeout(timer)
        this.keeperAcks.delete(seq)
        reject(error)
      }
    })
  }

  private handleLine(line: string): void {
    let message: JsonRpcResponse
    try {
      message = JSON.parse(line) as JsonRpcResponse
    } catch {
      return
    }

    const keeperFrame = asRecord(message)
    if (this.usesKeeper && keeperFrame?.codesKeeper === 'ready') {
      const nextRuntimeId = readNonEmptyString(keeperFrame.runtimeId)
      if (nextRuntimeId && this.keeperRuntimeId && nextRuntimeId !== this.keeperRuntimeId) {
        this.pendingServerRequests.clear()
        this.activeTurns.clear()
        this.clearRuntimeCaches()
        if (!this.restarting) this.emitNotification({ method: 'codes/appServer/restarted', params: { runtimeId: nextRuntimeId } })
      }
      if (nextRuntimeId) {
        this.keeperRuntimeId = nextRuntimeId
        this.runtimeId = nextRuntimeId
      }
      const upstreamPid = keeperFrame.codexPid
      if (typeof upstreamPid === 'number' && Number.isSafeInteger(upstreamPid) && upstreamPid > 0) {
        this.upstreamProcessPid = upstreamPid
      }
      if (Array.isArray(keeperFrame.activeTurns)) {
        this.activeTurns.clear()
        for (const active of keeperFrame.activeTurns.slice(-KEEPER_ACTIVE_TURN_LIMIT)) {
          const row = asRecord(active)
          const threadId = keeperId(row?.threadId)
          const turnId = keeperId(row?.turnId)
          if (threadId && turnId) this.activeTurns.set(threadId, turnId)
        }
      } else {
        this.activeTurns.clear()
      }
      this.keeperTextHandoff?.attach(this.activeTurns)
      if (Array.isArray(keeperFrame.activeTools)) {
        let restored = 0
        for (const active of keeperFrame.activeTools.slice(0, KEEPER_ACTIVE_TOOL_LIMIT)) {
          const row = asRecord(active)
          const threadId = keeperId(row?.threadId)
          const turnId = keeperId(row?.turnId)
          const item = activeToolDescription(row?.item)
          if (!threadId || !turnId || !item || this.activeTurns.get(threadId) !== turnId) continue
          const existing = this.capturedItemsByThreadId.get(threadId)?.items.get(String(item.id))
          if (existing?.turnId === turnId) continue
          this.captureItemFromNotification({
            method: 'item/started',
            params: { threadId, turnId, item },
          }, threadId)
          restored += 1
          if (restored >= KEEPER_ACTIVE_TOOL_LIMIT) break
        }
      }
      return
    }

    if (this.usesKeeper && keeperFrame?.codesKeeper === 'exited') {
      this.keeperFailure = new Error(readNonEmptyString(keeperFrame.error) || 'Codex app-server keeper disconnected')
      return
    }

    if (this.usesKeeper && keeperFrame?.codesKeeper === 'ack' && typeof keeperFrame.seq === 'number') {
      const request = this.keeperAcks.get(keeperFrame.seq)
      this.keeperAcks.delete(keeperFrame.seq)
      if (typeof keeperFrame.error === 'string') request?.reject(new Error(keeperFrame.error))
      else request?.resolve()
      return
    }

    if (typeof message.id === 'number' && typeof message.method !== 'string' && this.pending.has(message.id)) {
      const pendingRequest = this.pending.get(message.id)
      this.pending.delete(message.id)

      if (!pendingRequest) return

      if (message.error) {
        pendingRequest.reject(Object.assign(new Error(message.error.message), { code: message.error.code }))
      } else {
        pendingRequest.resolve(message.result)
      }
      return
    }

    if (typeof message.method === 'string' && typeof message.id !== 'number') {
      this.emitNotification({
        method: message.method,
        params: message.params ?? null,
      })
      return
    }

    if (typeof message.id === 'number' && typeof message.method === 'string') {
      this.handleServerRequest(message.id, message.method, message.params ?? null)
    }
  }

  private emitNotification(notification: { method: string; params: unknown }): void {
    if (notification.method === 'serverRequest/resolved' || notification.method === 'server/request/resolved') {
      const params = asRecord(notification.params)
      const id = params?.requestId ?? params?.id
      if (typeof id === 'number') this.pendingServerRequests.delete(id)
    }
    const nThreadId = this.extractThreadIdFromParams(notification.params)
    // thread/started can precede the thread/start receipt, and the last
    // notLoaded/closed events can follow unsubscribe. A title is not a
    // conversation: don't persist, replay or publish any of its events.
    const incoming = asRecord(notification.params)
    if (this.ephemeralTitleThreadIds.has(nThreadId) || this.releasedTitleThreadIds.has(nThreadId)
      || asRecord(incoming?.thread)?.ephemeral === true || incoming?.ephemeral === true) {
      if (notification.method === 'thread/closed' || notification.method === 'thread/deleted') {
        this.ephemeralTitleThreadIds.delete(nThreadId)
        this.releasedTitleThreadIds.delete(nThreadId)
      }
      for (const [listener, includeEphemeralTitles] of this.notificationListeners) {
        if (includeEphemeralTitles) listener(notification)
      }
      return
    }
    this.goalRetryObserver.notification(notification.method, notification.params)
    if (notification.method === 'thread/name/updated' && nThreadId) {
      this.noteThreadTitleMutation(nThreadId, readNonEmptyString(incoming?.threadName) || null)
    }
    const projected = this.toolNotificationPreview.project(notification, nThreadId)
    if (!projected) return
    notification = projected
    const params = asRecord(notification.params)
    const item = asRecord(params?.item)
    if (params && item?.type === 'userMessage') {
      if (hiddenTurnItem(item) || (item.threadId != null && item.threadId !== nThreadId)) return
      const turnId = readNonEmptyString(params.turnId ?? params.turn_id)
      const visible = publicHistoryItem(item, turnId)
      if (visible !== item) notification = { ...notification, params: { ...params, item: visible } }
    }
    if (item && hasToolImages(item)) {
      // Start the shared write before caching the event, even with no SSE
      // subscribers. Neither the replay ring nor a captured active tool may
      // pin the original image bytes outside their JSON byte quotas.
      void resolveToolImages(item, saveToolImage).then(({ generatedImageUrls }) => {
        item.generatedImageUrls = generatedImageUrls
      })
    }
    const atIso = notification.method === 'error' ? this.retryHistory.record(nThreadId, params) : undefined
    this.recordStreamEvent(notification, nThreadId, atIso)
    if (nThreadId) {
      this.keeperTextHandoff?.observe(nThreadId, notification.method, notification.params)
      this.captureItemFromNotification(notification, nThreadId)
      if (notification.method === 'thread/reverted' || notification.method === 'thread/deleted') {
        this.clearThreadHistoryCache(nThreadId, notification.method === 'thread/reverted')
      }
      if (notification.method === 'turn/started' || notification.method === 'turn/completed') {
        const turnId = readNonEmptyString(asRecord(asRecord(notification.params)?.turn)?.id)
        if (notification.method === 'turn/started') {
          if (turnId && this.activeTurns.get(nThreadId) !== turnId) this.capturedItemsByThreadId.delete(nThreadId)
          if (turnId) this.activeTurns.set(nThreadId, turnId)
          this.runtimeTurns.start(nThreadId, turnId, this.upstreamProcessPid ?? this.process?.pid)
        } else {
          if (this.activeTurns.get(nThreadId) === turnId) {
            if (asRecord(params?.turn)?.status === 'interrupted') this.rememberInterruptedReplies(nThreadId, turnId)
            this.activeTurns.delete(nThreadId)
            this.capturedItemsByThreadId.delete(nThreadId)
          }
          this.runtimeTurns.finish(nThreadId, turnId)
        }
      }
      this.invalidateLiveStateCache(nThreadId)
    }
    for (const listener of this.notificationListeners.keys()) listener(notification, atIso)
  }

  private extractThreadIdFromParams(params: unknown): string {
    const record = asRecord(params)
    if (!record) return ''
    const threadId =
      (typeof record.threadId === 'string' ? record.threadId : '') ||
      (typeof record.thread_id === 'string' ? record.thread_id : '') ||
      (typeof record.conversationId === 'string' ? record.conversationId : '') ||
      (typeof record.conversation_id === 'string' ? record.conversation_id : '')
    if (threadId) return threadId
    const thread = asRecord(record.thread)
    if (thread && typeof thread.id === 'string') return thread.id
    const turn = asRecord(record.turn)
    if (turn) {
      const turnThreadId =
        (typeof turn.threadId === 'string' ? turn.threadId : '') ||
        (typeof turn.thread_id === 'string' ? turn.thread_id : '')
      if (turnThreadId) return turnThreadId
    }
    return ''
  }

  private recordStreamEvent(notification: { method: string; params: unknown }, threadId: string, atIso?: string): void {
    if (!threadId) return
    const bytes = Buffer.byteLength(JSON.stringify(notification))
    if (bytes > STREAM_EVENT_BYTES_LIMIT) return
    const frame: StreamEventFrame = {
      method: notification.method,
      params: notification.params,
      atIso: atIso ?? new Date().toISOString(),
    }
    const buffer = this.streamEventsByThreadId.get(threadId) ?? { frames: [], bytes: 0 }
    buffer.frames.push({ frame, bytes })
    buffer.bytes += bytes
    while (buffer.frames.length > STREAM_EVENT_BUFFER_LIMIT || buffer.bytes > STREAM_EVENT_BYTES_LIMIT) {
      buffer.bytes -= buffer.frames.shift()?.bytes ?? 0
    }
    rememberThreadValue(this.streamEventsByThreadId, threadId, buffer)
  }

  getStreamEvents(threadId: string, limit: number): StreamEventFrame[] {
    const buffer = this.streamEventsByThreadId.get(threadId)
    return buffer?.frames.slice(-limit).map(({ frame }) => frame) ?? []
  }

  storeThreadReadSnapshot(threadId: string, snapshot: unknown): void {
    this.rememberGoalRetrySessionPath(snapshot)
    if (Buffer.byteLength(JSON.stringify(snapshot) ?? '') <= STREAM_EVENT_BYTES_LIMIT) {
      rememberThreadValue(this.lastThreadReadSnapshotByThreadId, threadId, snapshot)
    } else {
      this.lastThreadReadSnapshotByThreadId.delete(threadId)
    }
  }

  private rememberGoalRetrySessionPath(result: unknown): void {
    const thread = asRecord(asRecord(result)?.thread)
    const threadId = readNonEmptyString(thread?.id)
    const path = readNonEmptyString(thread?.path)
    if (!threadId || !path || thread?.ephemeral === true) return
    try {
      rememberThreadValue(this.goalRetrySessionPaths, threadId, assertAllowedThreadSessionPath(path))
    } catch {
      // No extra RPC/history fetch for a missing or unsupported local source.
      this.goalRetrySessionPaths.delete(threadId)
    }
  }

  getLastThreadReadSnapshot(threadId: string): unknown | null {
    return this.lastThreadReadSnapshotByThreadId.get(threadId) ?? null
  }

  async readThreadTurnPage(threadId: string, limit: number, beforeTurnId = '', mode: 'review' | 'read' | '' = ''): Promise<unknown> {
    const generation = this.streamEventsByThreadId.get(threadId)
    const webRead = beforeTurnId || mode === 'review' ? undefined : this.beginWebActionRead(threadId)
    const page = await this.historyReader.readPage(threadId, limit, beforeTurnId, mode === 'review')
    const recovered = await mergeSessionRuntimeOnly(page, this.runtimeTurns)
    const withSkills = await mergeSessionSkillInputsIntoThreadResult(recovered, this.runtimeTurns, {
      includeTokenUsage: !beforeTurnId && !mode,
    })
    const projected = projectHistoryToolItems(withSkills)
    const restored = mode !== 'review' && generation === this.streamEventsByThreadId.get(threadId)
      ? this.restoreInterruptedReplies(threadId, projected) : projected
    const merged = beforeTurnId || mode === 'review' ? restored : this.withActiveToolItems(threadId, restored, webRead)
    const result = await sanitizeThreadTurnsInlinePayloads('thread/read', merged)
    // Keep the fallback for thread/read independent of browser-only diagnostics.
    this.storeThreadReadSnapshot(threadId, result)
    if (mode) return result
    const withAttempts = this.retryHistory.attach(threadId, result, this.activeTurns.get(threadId))
    const codesGoalRetryLinks = await this.goalRetryObserver.list(threadId)
    const response = asRecord(withAttempts)
    return response ? { ...response, codesGoalRetryLinks,
      ...(!beforeTurnId && { codesGoalRetryActivity: this.goalRetryObserver.activity(threadId) }),
    } : withAttempts
  }

  invalidateGoalRetryActivity(threadId: string): void {
    this.goalRetryObserver.invalidateActivity(threadId)
  }

  clearGoalRetryLinks(threadId: string): Promise<void> {
    return this.goalRetryObserver.clear(threadId)
  }

  async readThreadItems(threadId: string, turnId: string, itemIds: string[], deferImages = true): Promise<unknown> {
    if (!threadId || !turnId || itemIds.length === 0) return { threadId, data: [] }
    const result = await this.historyReader.readItems(threadId, turnId, itemIds.filter(Boolean), deferImages)
    if (!Array.isArray(result.data)) return result
    const data = []
    for (const row of result.data) {
      const item = asRecord(row.item)
      if (!item || hiddenTurnItem(item)) continue
      const visible = await resolveToolImages(splitToolImages(publicHistoryItem(item, turnId)), saveToolImage)
      data.push(item !== visible ? { ...row, item: visible } : row)
    }
    return { ...result, data }
  }

  readThreadTurnChanges(threadId: string, turnId: string, afterItemId: string, refreshItemIds: string[]) {
    return this.historyReader.readTurnChanges(threadId, turnId, afterItemId, refreshItemIds)
  }

  readExternalThreadItems(threadId: string, turnId: string, itemIds: string[]) {
    return this.historyReader.readChangedItems(threadId, turnId, itemIds)
  }

  projectExternalNotification(notification: { method: string; params: unknown }, threadId: string) {
    return this.toolNotificationPreview.project(notification, threadId)
  }

  cacheLiveState(threadId: string, data: unknown, turnCount: number, sessionSize: number): void {
    if (Buffer.byteLength(JSON.stringify(data) ?? '') <= STREAM_EVENT_BYTES_LIMIT) {
      rememberThreadValue(this.liveStateCache, threadId, { data, turnCount, sessionSize })
    }
  }

  getCachedLiveState(threadId: string, turnCount: number, sessionSize: number): unknown | null {
    const cached = this.liveStateCache.get(threadId)
    if (!cached) return null
    if (cached.turnCount !== turnCount || cached.sessionSize !== sessionSize) return null
    return cached.data
  }

  invalidateLiveStateCache(threadId: string): void {
    this.liveStateCache.delete(threadId)
  }

  clearThreadHistoryCache(threadId: string, reverted = false): void {
    this.keeperTextHandoff?.forget(threadId)
    this.retryHistory.clear(threadId)
    this.lastThreadReadSnapshotByThreadId.delete(threadId)
    this.historyReader.invalidate(threadId)
    this.toolNotificationPreview.clear(threadId)
    this.capturedItemsByThreadId.delete(threadId)
    // A revert can discard a later turn without removing an earlier stop.
    // Only restore to an interrupted ID that still exists in fresh history.
    if (!reverted) {
      for (const [id, entry] of this.interruptedReplies) if (entry.threadId === threadId) this.interruptedReplies.delete(id)
    }
    this.liveStateCache.delete(threadId)
    this.streamEventsByThreadId.delete(threadId)
  }

  private captureItemFromNotification(notification: { method: string; params: unknown }, threadId: string): void {
    const params = asRecord(notification.params)
    if (!params) return
    if (endsContextCompaction(notification.method, params)) {
      const items = this.capturedItemsByThreadId.get(threadId)?.items
      if (!items) return
      const turnId = params.turnId ?? params.turn_id ?? asRecord(params.turn)?.id
      for (const [id, captured] of items) {
        if (turnId && turnId !== captured.turnId) continue
        if (captured.data.type === 'contextCompaction'
          || (captured.data.type === 'webSearch' && !captured.completed && notification.method !== 'thread/compacted')
          || (captured.data.type === 'imageGeneration' && notification.method !== 'thread/compacted')) items.delete(id)
      }
      return
    }
    if (notification.method === 'item/agentMessage/delta') {
      const turn = this.capturedItemsByThreadId.get(threadId)
      const capture = turn?.items.get(readNonEmptyString(params.itemId))
      if (!turn || !capture || capture.turnId !== params.turnId || this.activeTurns.get(threadId) !== params.turnId || capture.data.type !== 'agentMessage'
        || typeof capture.data.text !== 'string' || typeof params.delta !== 'string') return
      let delta = params.delta
      if (capture.replayOffset != null) {
        const replay = consumeReplyReplay(capture.data.text, capture.replayOffset, delta)
        capture.replayOffset = replay.offset
        delta = replay.delta
        if (!delta) return
      }
      const bytes = Buffer.byteLength(delta)
      if (turn.textBytes + bytes <= INTERRUPTED_TEXT_BYTES) {
        turn.textBytes += bytes
        capture.data.text += delta
      } else {
        turn.textBytes -= Buffer.byteLength(capture.data.text)
        delete capture.data.text
      }
      return
    }
    if (notification.method !== 'item/started' && notification.method !== 'item/completed') return
    const rawItem = asRecord(params.item)
    const isCompleted = notification.method === 'item/completed'
    const isGeneration = rawItem?.type === 'imageGeneration' || rawItem?.type === 'image_generation'
      || (rawItem?.type === 'imageView' && rawItem.generatedImage === true)
    const markerOnly = isGeneration || rawItem?.type === 'contextCompaction'
    const item = markerOnly && !isCompleted
      ? activeToolDescription(rawItem, params.startedAtMs) : rawItem
    if (!item) return
    const itemType = isGeneration ? 'imageGeneration' : typeof item.type === 'string' ? item.type : ''
    const anchorOnly = itemType === 'agentMessage' || itemType === 'userMessage'
    if (!anchorOnly && !MERGEABLE_ITEM_TYPES.has(itemType)) return

    const itemId = typeof item.id === 'string' ? item.id : ''
    if (!itemId || (anchorOnly && itemId.length > 256)) return

    const turnId =
      (typeof params.turnId === 'string' ? params.turnId : '') ||
      (typeof params.turn_id === 'string' ? params.turn_id : '')
    if (!turnId || this.activeTurns.get(threadId) !== turnId) return

    if (isCompleted && markerOnly) {
      this.capturedItemsByThreadId.get(threadId)?.items.delete(itemId)
      return
    }
    const turn = this.capturedItemsByThreadId.get(threadId) ?? { items: new Map<string, CapturedItem>(), textBytes: 0 }
    const threadItems = turn.items
    const existing = threadItems.get(itemId)
    if (existing && existing.completed && !isCompleted) return
    if (itemType === 'webSearch') {
      if ((item.threadId != null && item.threadId !== threadId) || (item.turnId != null && item.turnId !== turnId)
        || (item.thread_id != null && item.thread_id !== threadId) || (item.turn_id != null && item.turn_id !== turnId)) return
      if (params.hidden || hiddenTurnItem(item)) {
        if (existing?.data.type === 'webSearch') threadItems.delete(itemId)
        return
      }
    }
    if (!existing && !isCompleted && !params.hidden && rawItem) this.retryHistory.anchor(threadId, turnId, rawItem)
    let data: Record<string, unknown> = anchorOnly ? { type: itemType, id: itemId } : item
    if (itemType === 'webSearch') {
      const previous = existing?.data.type === itemType ? existing.data : undefined
      const startedAtMs = item.startedAtMs ?? params.startedAtMs ?? previous?.startedAtMs
      const completedAtMs = item.completedAtMs ?? previous?.completedAtMs
      data = {
        id: itemId, type: itemType,
        query: readNonEmptyString(item.query) || readNonEmptyString(previous?.query),
        action: mergeWebAction(item.action, previous?.action),
        ...(typeof startedAtMs === 'number' && { startedAtMs }),
        ...(typeof completedAtMs === 'number' && { completedAtMs }),
      }
    }
    if (!anchorOnly && Buffer.byteLength(JSON.stringify(data)) > CAPTURED_ITEM_BYTES_LIMIT) {
      if (isCompleted) threadItems.delete(itemId)
      return
    }
    // Release the displaced text before budgeting the incoming reply.
    const evicted = !existing && threadItems.size >= CAPTURED_ITEM_LIMIT ? threadItems.keys().next().value : undefined
    const displaced = evicted === undefined ? existing : threadItems.get(evicted)
    if (evicted !== undefined) threadItems.delete(evicted)
    if (displaced?.data.type === 'agentMessage' && typeof displaced.data.text === 'string') {
      turn.textBytes -= Buffer.byteLength(displaced.data.text)
    }
    const captured: CapturedItem = { turnId, data, completed: isCompleted }
    if (itemType === 'webSearch' && existing?.data.type === itemType) {
      captured.supersededWebActions = existing.supersededWebActions
      captured.webReadSequence = existing.webReadSequence
      rememberSupersededWebAction(captured, existing.data.action, data.action)
    }
    if (itemType === 'agentMessage') {
      const prior = existing?.data.type === 'agentMessage' ? existing.data : undefined
      const previous = typeof prior?.text === 'string' ? prior.text : ''
      if (!isCompleted && !hiddenTurnItem(item) && (!item.threadId || item.threadId === threadId)
        && (!item.turnId || item.turnId === turnId)
        && (item.phase == null || item.phase === 'commentary' || item.phase === 'partial_answer' || item.phase === 'final_answer')) {
        const initial = typeof item.text === 'string' ? item.text : ''
        const text = initial || previous
        if (!initial && previous) captured.replayOffset = 0
        const bytes = Buffer.byteLength(text)
        if ((initial || !prior || typeof prior.text === 'string') && turn.textBytes + bytes <= INTERRUPTED_TEXT_BYTES) {
          turn.textBytes += bytes
          data.text = text
        }
        if (item.phase) data.phase = item.phase
      }
    }
    // Updating a Map entry preserves the position of its first item/started.
    threadItems.set(itemId, captured)
    rememberThreadValue(this.capturedItemsByThreadId, threadId, turn)
  }

  // Codex does not persist the unfinished assistant item. Keep a bounded
  // in-memory copy of public text plus ID anchors, never tool bodies or inputs.
  private rememberInterruptedReplies(threadId: string, turnId: string): void {
    const turn = this.capturedItemsByThreadId.get(threadId)
    if (!turn?.textBytes) return
    const sequence = [...turn.items.values()].filter(item => item.turnId === turnId).map(item => {
      const { type, id } = item.data
      return type === 'agentMessage' ? item : { ...item, data: { type, id } }
    })
    if (sequence.some(item => typeof item.data.text === 'string' && item.data.text.trim())) {
      rememberThreadValue(this.interruptedReplies, turnId, { threadId, sequence })
    }
  }

  private restoreInterruptedReplies(threadId: string, result: unknown): unknown {
    if (!this.interruptedReplies.size) return result
    const page = asRecord(result)
    const thread = asRecord(page?.thread)
    if (!thread || thread.id !== threadId || !Array.isArray(thread.turns)) return result
    const turns = thread.turns.map(value => {
      const turn = asRecord(value)
      if (turn?.status !== 'interrupted' || !Array.isArray(turn.items)) return value
      const entry = this.interruptedReplies.get(readNonEmptyString(turn.id))
      if (!entry || entry.threadId !== threadId) return value
      return { ...turn, items: mergeCapturedItems(turn.items, entry.sequence, 'interruptedReplies') }
    })
    return { ...page, thread: { ...thread, turns } }
  }

  beginWebActionRead(threadId: string): WebActionRead {
    const turnId = this.activeTurns.get(threadId)
    const captured = new Map<string, CapturedItem>()
    for (const [id, item] of this.capturedItemsByThreadId.get(threadId)?.items ?? []) {
      if (item.turnId === turnId && item.data.type === 'webSearch') captured.set(id, item)
    }
    return { sequence: ++this.nextWebReadSequence, captured }
  }

  withActiveToolItems(threadId: string, page: unknown, webRead?: WebActionRead): unknown {
    return mergeActiveToolItems(page, this.activeTurns.get(threadId), this.capturedItemsByThreadId.get(threadId)?.items.values(), webRead)
  }

  private async sendServerRequestReply(requestId: number, reply: ServerRequestReply): Promise<void> {
    const response = {
      jsonrpc: '2.0',
      id: requestId,
      ...(reply.error ? { error: reply.error } : { result: reply.result ?? {} }),
    }
    if (this.usesKeeper) {
      await this.sendKeeperCommand('reply', { reply: response })
      return
    }
    const proc = this.process
    if (!proc) throw new Error('codex app-server is not running')
    await new Promise<void>((resolve, reject) => {
      proc.stdin.write(JSON.stringify(response) + '\n', (error) => error ? reject(error) : resolve())
    })
  }

  private async resolvePendingServerRequest(requestId: number, reply: ServerRequestReply): Promise<void> {
    const request = this.pendingServerRequests.get(requestId)
    if (!request) throw new Error('No pending server request found for id ' + String(requestId))
    const params = asRecord(request.params)
    const offered = params?.availableDecisions
    if (params?.kind === 'humanCommand' || Array.isArray(offered)) {
      const decision = asRecord(reply.result)?.decision
      const humanDecision = decision === 'accept' || decision === 'decline' || decision === 'cancel'
      if (decision === undefined || (params?.kind === 'humanCommand' && !humanDecision)
        || (Array.isArray(offered) && !offered.some((offer) => isDeepStrictEqual(offer, decision)))) {
        throw new InvalidRpcParams('Codex did not offer that decision for this approval.')
      }
    }
    await this.sendServerRequestReply(requestId, reply)
    if (this.pendingServerRequests.get(requestId) !== request) return
    this.emitNotification({
      method: 'server/request/resolved',
      params: {
        id: requestId,
        method: request.method,
        threadId: this.extractThreadIdFromParams(request.params),
        mode: 'manual',
        resolvedAtIso: new Date().toISOString(),
      },
    })
  }

  private async refreshChatgptAuthTokens(params: ChatgptAuthTokensRefreshParams): Promise<ChatgptAuthTokensRefreshResponse> {
    if (!this.chatgptAuthRefreshPromise) {
      this.chatgptAuthRefreshPromise = refreshChatgptAuthTokensForExternalAuth(params).finally(() => {
        this.chatgptAuthRefreshPromise = null
      })
    }
    return await this.chatgptAuthRefreshPromise
  }

  private async handleChatgptAuthTokensRefreshRequest(requestId: number, params: unknown): Promise<void> {
    const proc = this.process
    const requestParams = asRecord(params)
    const previousAccountId = readNonEmptyString(requestParams?.previousAccountId ?? requestParams?.previous_account_id)
    let reply: ServerRequestReply
    try {
      const result = await this.refreshChatgptAuthTokens({
        reason: readNonEmptyString(requestParams?.reason) || undefined,
        previousAccountId: previousAccountId || undefined,
      })
      reply = { result }
    } catch (error) {
      reply = {
        error: {
          code: -32001,
          message: getErrorMessage(error, 'Failed to refresh ChatGPT auth tokens'),
        },
      }
    }
    if (this.process !== proc) return
    try { await this.sendServerRequestReply(requestId, reply) } catch { return }
    this.emitNotification({
      method: 'server/request/resolved',
      params: { id: requestId, method: 'account/chatgptAuthTokens/refresh', mode: 'automatic', resolvedAtIso: new Date().toISOString() },
    })
  }

  private handleServerRequest(requestId: number, method: string, params: unknown): void {
    if (method === 'account/chatgptAuthTokens/refresh') {
      void this.handleChatgptAuthTokensRefreshRequest(requestId, params)
      return
    }

    const pendingRequest: PendingServerRequest = {
      id: requestId,
      method,
      params,
      receivedAtIso: new Date().toISOString(),
      runtimeId: this.runtimeId,
      ...(method === 'item/commandExecution/requestApproval' && asRecord(params)?.kind === 'humanCommand'
        ? { requiredHumanApproval: true }
        : {}),
    }
    this.pendingServerRequests.set(requestId, pendingRequest)

    this.emitNotification({
      method: 'server/request',
      params: pendingRequest,
    })
  }

  private async call(method: string, params: unknown, keeperScope?: 'title'): Promise<unknown> {
    if (!this.process) throw new Error('codex app-server is not running')
    const id = this.nextId++

    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, resolve, reject })

      this.sendLine({
        jsonrpc: '2.0',
        id,
        method,
        params,
        ...(this.usesKeeper && keeperScope && { codesKeeper: keeperScope }),
      } satisfies JsonRpcCall)
    })
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return
    if (this.initializePromise) {
      await this.initializePromise
      return
    }

    this.start()
    if (!this.clientInfo) {
      throw new Error('Codex app-server client info is unavailable')
    }
    const proc = this.process
    this.initializePromise = this.call('initialize', {
      clientInfo: this.clientInfo,
      capabilities: {
        experimentalApi: true,
        requiredHumanApproval: true,
      },
    }).then((result) => {
      if (this.process !== proc) throw new Error('codex app-server stopped')
      this.upstreamUserAgent = readNonEmptyString(asRecord(result)?.userAgent) || null
      this.sendLine({
        jsonrpc: '2.0',
        method: 'initialized',
      })
      this.initialized = true
    }).finally(() => {
      if (this.process === proc) this.initializePromise = null
    })

    await this.initializePromise
  }

  async rpc(method: string, params: unknown): Promise<unknown> {
    await this.initializeForRecovery()
    if (this.restarting) await this.restarting
    const request = asRecord(params)
    let verifyGoalRetry: ((turnId: string) => Promise<boolean>) | undefined
    let verifyGoalRetryStart: ((turnId: string) => Promise<boolean>) | undefined
    let watchGoalRetryStart: GoalRetryStartWatch | undefined
    if (method === 'thread/goal/set' && request?.origin === 'automatic' && request.status === 'active'
      && request.objective === undefined && request.tokenBudget === undefined) {
      const threadId = readNonEmptyString(request.threadId)
      const path = this.goalRetrySessionPaths.get(threadId)
      const checkpoint = path ? await captureNativeGoalRetryCheckpoint(path, threadId).catch(() => undefined) : undefined
      verifyGoalRetry = turnId => path ? isNativeGoalRetryTurn(path, threadId, turnId, checkpoint) : Promise.resolve(false)
      verifyGoalRetryStart = turnId => path ? hasNativeGoalRetryStarted(path, threadId, turnId, checkpoint) : Promise.resolve(false)
      if (checkpoint) watchGoalRetryStart = notify => watchNativeGoalRetryStart(checkpoint, notify)
    }
    const receive = this.goalRetryObserver.beforeRpc(method, params, verifyGoalRetry, verifyGoalRetryStart, watchGoalRetryStart)
    try {
      const result = await this.call(method, params)
      if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork' || method === 'thread/read') {
        this.rememberGoalRetrySessionPath(result)
      }
      receive?.(result)
      if (method === 'thread/revert' || method === 'thread/delete') {
        const threadId = readNonEmptyString(asRecord(params)?.threadId)
        if (threadId) await this.clearGoalRetryLinks(threadId)
      }
      return result
    } catch (error) {
      receive?.(undefined, true)
      throw error
    }
  }

  async generateThreadTitle(
    targetThreadId: string, prompt: string, cwd: string | null, settings: unknown, signal: AbortSignal,
  ): Promise<string> {
    const targetId = targetThreadId.trim()
    const text = prompt.trim()
    if (signal.aborted || !targetId || !text) return ''
    // The first turn can override the model from thread/start. Both are
    // already available locally; a title should never require a history read.
    const current = asRecord(settings)
    const snapshot = asRecord(this.getLastThreadReadSnapshot(targetId))
    const target = asRecord(snapshot?.thread)
    if (readNonEmptyString(target?.name)) return ''
    const model = readNonEmptyString(current?.model) || readNonEmptyString(snapshot?.model) || readNonEmptyString(target?.model)
    const modelProvider = readNonEmptyString(current?.modelProvider) || readNonEmptyString(snapshot?.modelProvider)
      || readNonEmptyString(target?.modelProvider)
    const revision = this.beginThreadTitleGeneration(targetId)

    const outputSchema = {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 80 },
      },
      required: ['title'],
      additionalProperties: false,
    }
    let threadId = ''
    let turnId = ''
    let generated = ''
    let finish!: (status: string) => void
    const completed = new Promise<string>((resolve) => { finish = resolve })
    const unsubscribe = this.onNotification((notification) => {
      const params = asRecord(notification.params)
      if (!threadId || params?.threadId !== threadId) return
      if (notification.method === 'thread/closed' || notification.method === 'thread/deleted') {
        finish('closed')
        return
      }
      const turn = asRecord(params.turn)
      const notificationTurnId = readNonEmptyString(params.turnId) || readNonEmptyString(turn?.id)
      if (turnId && notificationTurnId && notificationTurnId !== turnId) return
      if (notification.method === 'item/completed') {
        generated = titleAnswerText(params.item) || generated
      } else if (notification.method === 'turn/completed') {
        if (Array.isArray(turn?.items)) {
          for (const item of turn.items) generated = titleAnswerText(item) || generated
        }
        finish(readNonEmptyString(turn?.status))
      }
    }, { includeEphemeralTitles: true })
    let timer: ReturnType<typeof setTimeout> | undefined
    const abort = () => finish('aborted')
    signal.addEventListener('abort', abort)
    let owner: ChildProcessWithoutNullStreams | null = null
    try {
      await this.initializeForRecovery()
      if (signal.aborted) return ''
      owner = this.process
      const started = asRecord(await this.call('thread/start', {
        cwd: cwd?.trim() || null,
        ...(model && { model }),
        ...(modelProvider && { modelProvider }),
        ephemeral: true,
        config: { thread_unload_delay_secs: 0 },
        isolatedDynamicTools: true,
        dynamicTools: [],
        environments: [],
        baseInstructions: 'Write a concise conversation title in the language of the user request.',
        developerInstructions: 'Summarize the request without performing it. Return only JSON matching the title schema.',
        approvalPolicy: 'never',
        sandbox: 'read-only',
      }, 'title'))
      if (this.process !== owner) return ''
      const thread = asRecord(started?.thread)
      threadId = readNonEmptyString(thread?.id) || readNonEmptyString(started?.threadId)
      if (!threadId) return ''
      this.ephemeralTitleThreadIds.set(threadId, finish)
      if (signal.aborted || this.currentThreadTitleGenerationRevision(targetId) !== revision) return ''
      const turn = asRecord(await this.call('turn/start', {
        threadId,
        input: [{ type: 'text', text: text.slice(0, 300), text_elements: [] }],
        outputSchema,
      }))
      turnId = readNonEmptyString(asRecord(turn?.turn)?.id)
      timer = setTimeout(() => finish('timeout'), 120_000)
      timer.unref?.()
      const status = await completed
      if (this.process !== owner) return ''
      if ((status === 'timeout' || status === 'aborted') && turnId) {
        try { await this.call('turn/interrupt', { threadId, turnId }) } catch { /* already finished or disconnected */ }
      }
      if (status !== 'completed') return ''
      const title = parseGeneratedThreadTitle(generated)
      if (!title || this.currentThreadTitleGenerationRevision(targetId) !== revision) return ''
      // The generated title must be part of the Codex thread itself. A local
      // title cache alone is lost when the session index is read again.
      // Send synchronously after recovery and the final revision check so a
      // concurrent manual rename can be ordered around this single write.
      await this.call('thread/name/set', { threadId: targetId, name: title })
      return title
    } catch {
      return ''
    } finally {
      signal.removeEventListener('abort', abort)
      clearTimeout(timer)
      unsubscribe()
      if (threadId) {
        // Ephemeral threads cannot be deleted. Release our subscription so
        // Codex can unload the thread, without starting a new runtime on exit.
        if (this.process === owner) {
          try { await this.call('thread/unsubscribe', { threadId }) } catch { /* already disconnected */ }
        }
        if (this.ephemeralTitleThreadIds.delete(threadId)) {
          // Bound the IDs retained if a connection drops before thread/closed.
          rememberThreadValue(this.releasedTitleThreadIds, threadId, true, 256)
        }
      }
      this.endThreadTitleGeneration(targetId)
    }
  }

  noteThreadTitleMutation(threadId: string, name?: string | null): void {
    if (!threadId) return
    const state = this.titleGenerationRevisions.get(threadId)
    if (state) state.revision += 1
    // An accepted rename can precede a delayed title request. Update the
    // snapshot on both acknowledgement and notification, in either order.
    if (name === undefined) return
    const snapshot = asRecord(this.getLastThreadReadSnapshot(threadId))
    const thread = asRecord(snapshot?.thread)
    if (thread && thread.name !== name) {
      this.lastThreadReadSnapshotByThreadId.set(threadId, { ...snapshot, thread: { ...thread, name } })
    }
  }

  private beginThreadTitleGeneration(threadId: string): number {
    let state = this.titleGenerationRevisions.get(threadId)
    if (!state) {
      state = { revision: 0, active: 0 }
      this.titleGenerationRevisions.set(threadId, state)
    }
    state.active += 1
    return state.revision
  }

  private currentThreadTitleGenerationRevision(threadId: string): number {
    return this.titleGenerationRevisions.get(threadId)?.revision ?? -1
  }

  private endThreadTitleGeneration(threadId: string): void {
    const state = this.titleGenerationRevisions.get(threadId)
    if (!state) return
    state.active -= 1
    if (state.active <= 0) this.titleGenerationRevisions.delete(threadId)
  }

  async getUpstreamUserAgent(): Promise<string> {
    await this.initializeForRecovery()
    const headers = createCodexUpstreamIdentityHeaders(this.upstreamUserAgent ?? '')
    return headers['User-Agent']
  }

  async initializeForRecovery(): Promise<void> {
    while (this.restarting) await this.restarting
    await this.ensureInitialized()
  }

  private assertIdle(): void {
    if (this.activeTurns.size > 0 || this.ephemeralTitleThreadIds.size > 0 || this.pendingServerRequests.size > 0 || this.pending.size > 0
      || this.keeperAcks.size > 0 || this.chatgptAuthRefreshPromise) {
      throw new Error(CODEX_RESTART_BUSY_MESSAGE)
    }
  }

  async assertCanRestart(): Promise<void> {
    if (this.restarting) throw new Error(CODEX_RESTART_BUSY_MESSAGE)
    await this.ensureInitialized()
    if (this.restarting) throw new Error(CODEX_RESTART_BUSY_MESSAGE)
    this.assertIdle()
  }

  private async stopIdleRuntime(): Promise<void> {
    this.assertIdle()
    if (this.usesKeeper && this.process) await this.sendKeeperCommand('restart')
    this.dispose()
  }

  async restart(changeAuth?: () => Promise<void>, change?: AccountChange): Promise<void> {
    if (this.restarting) throw new Error(CODEX_RESTART_BUSY_MESSAGE)
    this.restarting = (async () => {
      await this.ensureInitialized()
      await this.stopIdleRuntime()
      try {
        await changeAuth?.()
        try {
          await this.ensureInitialized()
          await change?.validate({ rpc: (method, params) => this.call(method, params) })
        } catch (error) {
          if (change) {
            await this.stopIdleRuntime()
            await change.rollback()
            await this.ensureInitialized()
          }
          throw error
        }
      } finally {
        if (this.initialized) this.emitNotification({ method: 'codes/appServer/restarted', params: { restartedAtIso: new Date().toISOString(), runtimeId: this.runtimeId } })
      }
    })().finally(() => { this.restarting = null })
    return this.restarting
  }

  onNotification(listener: AppNotificationListener, options: { includeEphemeralTitles?: boolean } = {}): () => void {
    this.notificationListeners.set(listener, options.includeEphemeralTitles === true)
    return () => {
      this.notificationListeners.delete(listener)
    }
  }

  async respondToServerRequest(payload: unknown): Promise<void> {
    await this.initializeForRecovery()

    const body = asRecord(payload)
    if (!body) {
      throw new InvalidRpcParams('Invalid response payload: expected object')
    }

    const id = body.id
    if (typeof id !== 'number' || !Number.isInteger(id)) {
      throw new InvalidRpcParams('Invalid response payload: "id" must be an integer')
    }
    if (body.runtimeId !== undefined && body.runtimeId !== this.runtimeId) {
      throw new Error('This approval belongs to an earlier Codex runtime.')
    }

    const rawError = asRecord(body.error)
    if (rawError) {
      const message = typeof rawError.message === 'string' && rawError.message.trim().length > 0
        ? rawError.message.trim()
        : 'Server request rejected by client'
      const code = typeof rawError.code === 'number' && Number.isFinite(rawError.code)
        ? Math.trunc(rawError.code)
        : -32000
      await this.resolvePendingServerRequest(id, { error: { code, message } })
      return
    }

    if (!('result' in body)) {
      throw new InvalidRpcParams('Invalid response payload: expected "result" or "error"')
    }

    await this.resolvePendingServerRequest(id, { result: body.result })
  }

  async listPendingServerRequests(): Promise<PendingServerRequest[]> {
    await this.initializeForRecovery()
    return Array.from(this.pendingServerRequests.values())
  }

  private clearRuntimeCaches(): void {
    this.goalRetryObserver.reset()
    this.goalRetrySessionPaths.clear()
    if (this.keeperTextHandoff) this.keeperTextHandoff = new KeeperTextHandoff()
    this.ephemeralTitleThreadIds.clear()
    this.releasedTitleThreadIds.clear()
    this.streamEventsByThreadId.clear()
    this.retryHistory.clear()
    this.lastThreadReadSnapshotByThreadId.clear()
    this.toolNotificationPreview.clear()
    this.capturedItemsByThreadId.clear()
    this.interruptedReplies.clear()
    this.liveStateCache.clear()
    this.historyReader.invalidate()
  }

  private resetProcess(failure: Error): void {
    this.goalRetryObserver.reset()
    if (!this.usesKeeper) this.runtimeId = randomUUID()
    this.process = null
    this.upstreamProcessPid = null
    this.clientInfo = null
    this.upstreamUserAgent = null
    this.initialized = false
    this.initializePromise = null
    this.readBuffer = ''

    for (const ack of this.keeperAcks.values()) ack.reject(failure)
    this.keeperAcks.clear()
    for (const request of this.pending.values()) {
      request.reject(request.method === 'turn/start' || request.method === 'turn/steer'
        ? new TurnReceiptLost(failure.message, { cause: failure })
        : failure)
    }
    this.pending.clear()
    for (const finish of this.ephemeralTitleThreadIds.values()) finish('disconnected')
    if (!this.usesKeeper) {
      this.pendingServerRequests.clear()
      this.activeTurns.clear()
      this.clearRuntimeCaches()
    }
  }

  dispose(): void {
    this.goalRetryObserver.reset()
    this.retryHistory.clear()
    if (!this.process) return

    const proc = this.process
    this.resetProcess(new Error('codex app-server stopped'))

    try {
      proc.stdin.end()
    } catch {
      // ignore close errors on shutdown
    }

    try {
      proc.kill('SIGTERM')
    } catch {
      // ignore kill errors on shutdown
    }

    const forceKillTimer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        try {
          proc.kill('SIGKILL')
        } catch {
          // ignore kill errors on shutdown
        }
      }
    }, 1500)
    forceKillTimer.unref()
  }
}

export class BackendQueueProcessor {
  private readonly drains = new Map<string, { pending: boolean; cancelled: boolean }>()
  private readonly steering = new Map<string, { pending: boolean; cancelled: boolean }>()
  private readonly timers = new Map<string, { timer: ReturnType<typeof setTimeout>; dueAt: number }>()
  private readonly waiting = new Set<string>()
  private readonly waitingForExternal = new Set<string>()
  private stopExternalActivity: (() => void) | null = null
  private readonly unsubscribe: () => void
  private readonly unsubscribeQueue: () => void
  private disposed = false

  constructor(private readonly appServer: AppServerProcess) {
    this.unsubscribeQueue = subscribeThreadQueueChanges((threadId, queue) => {
      if (!queue.length) this.clearWait(threadId)
    })
    this.unsubscribe = appServer.onNotification((notification) => {
      if (notification.method === 'codes/appServer/restarted') {
        void this.scheduleAllQueuedThreads(1000)
        return
      }
      if (notification.method === 'codes/appServer/exited') {
        for (const threadId of this.waiting) {
          if (!this.drains.has(threadId)) this.scheduleThreadQueueDrain(threadId, 1000)
        }
        return
      }
      if (!isTurnCompletedNotification(notification) && notification.method !== 'thread/status/changed') return
      const threadId = extractThreadIdFromNotificationParams(notification.params)
      if (notification.method === 'thread/status/changed') {
        if (!this.waiting.has(threadId) && !this.steering.has(threadId)) return
        const status = asRecord(notification.params)?.status
        if (isThreadRecordInProgress({ status })) return
      }
      this.scheduleThreadQueueDrain(threadId)
    })
    void this.scheduleAllQueuedThreads(1000)
  }

  dispose(): void {
    this.disposed = true
    this.unsubscribe()
    this.unsubscribeQueue()
    this.stopExternalActivity?.()
    this.stopExternalActivity = null
    for (const { timer } of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.waiting.clear()
    this.waitingForExternal.clear()
  }

  async scheduleAllQueuedThreads(delayMs = 0): Promise<void> {
    try {
      const recovering = delayMs ? new Set(this.drains.keys()) : null
      const state = await readThreadQueueState()
      for (const threadId of Object.keys(state)) {
        if (recovering && (recovering.has(threadId) || this.drains.has(threadId))) continue
        this.scheduleThreadQueueDrain(threadId, delayMs)
      }
    } catch {
      // Queue recovery is best-effort; normal turn-completed events can still drain later.
    }
  }

  scheduleThreadQueueDrain(threadId: string, delayMs = 0, retry = false): void {
    if (!threadId || this.disposed) return
    const steer = this.steering.get(threadId)
    if (steer) {
      steer.pending = true
      return
    }
    const dueAt = Date.now() + Math.max(0, delayMs)
    const existing = this.timers.get(threadId)
    if (existing && existing.dueAt <= dueAt) return
    if (existing) clearTimeout(existing.timer)
    const timer = setTimeout(() => {
      this.timers.delete(threadId)
      if (retry) void this.processThreadQueue(threadId, true)
      else void this.processThreadQueue(threadId)
    }, delayMs)
    timer.unref?.()
    this.timers.set(threadId, { timer, dueAt })
  }

  private clearWait(threadId: string): void {
    const scheduled = this.timers.get(threadId)
    if (scheduled) clearTimeout(scheduled.timer)
    this.timers.delete(threadId)
    this.waiting.delete(threadId)
    if (this.waitingForExternal.delete(threadId) && !this.waitingForExternal.size) {
      this.stopExternalActivity?.()
      this.stopExternalActivity = null
    }
  }

  cancelThread(threadId: string): void {
    this.clearWait(threadId)
    const drain = this.drains.get(threadId)
    if (drain) drain.cancelled = true
    const steer = this.steering.get(threadId)
    if (steer) steer.cancelled = true
  }

  async addQueuedMessage(params: unknown): Promise<{ ok: true }> {
    const body = asRecord(params)
    const threadId = readNonEmptyString(body?.threadId).trim()
    const message = normalizeStoredQueuedMessage(body?.message)
    const index = body?.index
    if (!threadId || !message || !(message.text.trim() || message.imageUrls.length || message.fileAttachments.length)) {
      throw new InvalidRpcParams('Expected threadId and a non-empty message with an id')
    }
    if (index !== undefined && (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0)) {
      throw new InvalidRpcParams('Expected a non-negative queue index')
    }
    if (this.disposed) throw new QueueConflict('Queue cancelled')
    await appendThreadQueuedMessage(threadId, message, index)
    this.scheduleThreadQueueDrain(threadId)
    return { ok: true }
  }

  async reorderQueuedMessage(params: unknown): Promise<{ ok: true }> {
    const body = asRecord(params)
    const threadId = readNonEmptyString(body?.threadId).trim()
    const queueId = readNonEmptyString(body?.queueId).trim()
    const targetId = readNonEmptyString(body?.targetId).trim()
    if (!threadId || !queueId || !targetId) throw new InvalidRpcParams('Expected threadId, queueId and targetId')
    if (this.disposed) throw new QueueConflict('Queue cancelled')
    await withThreadQueueStateUpdate((state) => {
      const queue = [...(state[threadId] ?? [])]
      const from = queue.findIndex(item => item.id === queueId)
      const to = queue.findIndex(item => item.id === targetId)
      if (from < 0 || to < 0) throw new QueueConflict('Message is no longer queued')
      if (from === to) return { nextState: state, result: undefined }
      const [moved] = queue.splice(from, 1)
      queue.splice(to, 0, moved)
      return { nextState: { ...state, [threadId]: queue }, result: undefined }
    })
    return { ok: true }
  }

  async removeQueuedMessage(params: unknown): Promise<{ message: StoredQueuedMessage; index: number }> {
    const body = asRecord(params)
    const threadId = readNonEmptyString(body?.threadId).trim()
    const queueId = readNonEmptyString(body?.queueId).trim()
    if (!threadId || !queueId) throw new InvalidRpcParams('Expected threadId and queueId')
    if (this.disposed) throw new QueueConflict('Queue cancelled')
    // Deletion, moving back to the composer, steering and draining compete for
    // the same stored item. Return its contents only after the claim commits.
    const turn = await this.claimQueuedTurn(threadId, queueId)
    if (!turn) throw new QueueConflict('Message is no longer queued')
    return { message: turn.message, index: turn.index }
  }

  async steerQueuedMessage(params: unknown): Promise<unknown> {
    const body = asRecord(params)
    const threadId = readNonEmptyString(body?.threadId).trim()
    const queueId = readNonEmptyString(body?.queueId).trim()
    const expectedTurnId = readNonEmptyString(body?.expectedTurnId).trim()
    const clientUserMessageId = readNonEmptyString(body?.clientUserMessageId).trim()
    const input = body?.input
    if (!threadId || !queueId || !expectedTurnId || !Array.isArray(input) || !input.length) {
      throw new InvalidRpcParams('Expected threadId, queueId, expectedTurnId and non-empty input')
    }
    if (this.disposed || this.steering.has(threadId)) throw new QueueConflict('Queued steer already in progress')
    // Claiming the last queued message clears its timer. Preserve an earlier
    // completion edge in case Codex rejects the steer and we restore it.
    const steer = { pending: this.timers.has(threadId) || this.drains.has(threadId), cancelled: false }
    this.steering.set(threadId, steer)
    try {
      const turn = await this.claimQueuedTurn(threadId, queueId)
      if (!turn) throw new QueueConflict('Message is no longer queued')
      try {
        if (steer.cancelled || this.disposed) throw new QueueConflict('Queue cancelled')
        return await this.appServer.rpc('turn/steer', {
          threadId, expectedTurnId, input,
          ...(clientUserMessageId ? { clientUserMessageId } : {}),
        })
      } catch (error) {
        if (!steer.cancelled && !(error instanceof TurnReceiptLost)) {
          await this.restoreQueuedTurn(turn)
          if (!this.disposed) this.waiting.add(threadId)
        }
        throw error
      }
    } finally {
      this.steering.delete(threadId)
      if (steer.pending && !steer.cancelled) this.scheduleThreadQueueDrain(threadId)
    }
  }

  async processThreadQueue(threadId: string, retry = false): Promise<void> {
    if (!threadId || this.disposed) return
    const running = this.steering.get(threadId) ?? this.drains.get(threadId)
    if (running) {
      running.pending = true
      return
    }
    const drain = { pending: false, cancelled: false }
    this.drains.set(threadId, drain)
    this.clearWait(threadId)
    try {
      if (!(await this.hasQueuedTurns(threadId)) || drain.cancelled || this.disposed) return
      this.waiting.add(threadId)
      if (!(await this.canStartQueuedTurn(threadId)) || drain.cancelled || this.disposed) return
      this.clearWait(threadId)
      const next = await this.claimQueuedTurn(threadId)
      if (!next) return
      try {
        await this.startQueuedTurn(next, drain)
      } catch (error) {
        if (error instanceof TurnReceiptLost) return
        if (!drain.cancelled) await this.restoreQueuedTurn(next)
        throw error
      }
      if (await this.hasQueuedTurns(threadId) && !drain.cancelled && !this.disposed) this.waiting.add(threadId)
    } catch {
      if (!retry && !drain.cancelled) this.scheduleThreadQueueDrain(threadId, 1000, true)
    } finally {
      this.drains.delete(threadId)
      if (drain.pending && !drain.cancelled) this.scheduleThreadQueueDrain(threadId)
    }
  }

  private async hasQueuedTurns(threadId: string): Promise<boolean> {
    const state = await readThreadQueueState()
    const queue = state[threadId]
    return Array.isArray(queue) && queue.length > 0
  }

  private async canStartQueuedTurn(threadId: string): Promise<boolean> {
    const response = asRecord(await this.appServer.rpc('thread/read', { threadId, includeTurns: false }))
    const thread = asRecord(response?.thread)
    if (!thread) throw new Error('Missing queued thread state')
    if (this.disposed || this.drains.get(threadId)?.cancelled) return false
    if (!this.waiting.has(threadId) || isThreadRecordInProgress(thread)) return false
    const status = asRecord(thread.status)
    const statusType = readNonEmptyString(status?.type) || readNonEmptyString(thread.status)
    if (statusType !== 'notLoaded' || !isAbsolute(readNonEmptyString(thread.path))) return true
    this.waitingForExternal.add(threadId)
    this.stopExternalActivity ??= this.appServer.onExternalThreadActivity((_method, activity) => {
      if (activity.status.type !== 'active' && this.waitingForExternal.has(activity.threadId)) {
        this.scheduleThreadQueueDrain(activity.threadId)
      }
    })
    const result = asRecord(await mergeSessionRuntimeOnly(response, this.appServer.runtimeTurns))
    return !isThreadRecordInProgress(asRecord(result?.thread))
  }

  private async claimQueuedTurn(threadId: string, queueId?: string): Promise<BackendQueuedTurn | null> {
    return withThreadQueueStateUpdate((state, claimed) => {
      // A drain can finish its busy probe just as a user starts steering.
      // Keep its completion edge until we know whether to restore the head.
      const steer = this.steering.get(threadId)
      if (!queueId && steer) {
        steer.pending = true
        return { nextState: state, result: null }
      }
      const queue = state[threadId]
      if (!Array.isArray(queue) || !queue.length) return { nextState: state, result: null }
      const index = queueId ? queue.findIndex(message => message.id === queueId) : 0
      if (index < 0) return { nextState: state, result: null }
      const rest = [...queue]
      const [message] = rest.splice(index, 1)
      claimed.add(queueEntryKey(threadId, message.id))
      return {
        nextState: { ...state, [threadId]: rest },
        result: { threadId, message, index, nextId: rest[index]?.id },
      }
    })
  }

  private async restoreQueuedTurn(turn: BackendQueuedTurn): Promise<void> {
    await withThreadQueueStateUpdate((state, claimed) => {
      const queue = [...(state[turn.threadId] ?? [])]
      const next = queue.findIndex(message => message.id === turn.nextId)
      queue.splice(next < 0 ? turn.index : next, 0, turn.message)
      claimed.delete(queueEntryKey(turn.threadId, turn.message.id))
      return { nextState: { ...state, [turn.threadId]: queue }, result: undefined }
    })
  }

  private async resolveCollaborationModeSettings(mode: CollaborationModeKind): Promise<ResolvedCollaborationModeSettings> {
    let currentConfig: Record<string, unknown> | null = null
    try {
      const configPayload = asRecord(await this.appServer.rpc('config/read', {}))
      currentConfig = asRecord(configPayload?.config)
    } catch {
      currentConfig = null
    }

    const configuredModel = readNonEmptyString(currentConfig?.model)
    if (configuredModel) {
      return {
        model: configuredModel,
        reasoningEffort: normalizeCollaborationModeReasoningEffort(normalizeReasoningEffort(currentConfig?.model_reasoning_effort)),
      }
    }

    try {
      const modelsPayload = asRecord(await this.appServer.rpc('model/list', {}))
      const models = Array.isArray(modelsPayload?.data) ? modelsPayload.data : []
      for (const row of models) {
        const record = asRecord(row)
        const candidate = readNonEmptyString(record?.id) || readNonEmptyString(record?.model)
        if (candidate) {
          return {
            model: candidate,
            reasoningEffort: normalizeCollaborationModeReasoningEffort(normalizeReasoningEffort(currentConfig?.model_reasoning_effort)),
          }
        }
      }
    } catch {
      // Fall through to no collaboration-mode payload.
    }

    throw new Error(`${mode === 'plan' ? 'Plan' : 'Default'} mode requires an available model.`)
  }

  private async buildQueuedTurnParams(turn: BackendQueuedTurn): Promise<Record<string, unknown>> {
    const localImageAttachments: StoredQueuedMessage['fileAttachments'] = []
    for (const imageUrl of turn.message.imageUrls) {
      const localImagePath = extractLocalImagePathFromUrl(imageUrl.trim())
      if (!localImagePath) continue
      localImageAttachments.push({
        label: fileNameFromPath(localImagePath),
        path: localImagePath,
        fsPath: localImagePath,
      })
    }

    const allFileAttachments = [...turn.message.fileAttachments, ...localImageAttachments]
    const dedupedFileAttachments = allFileAttachments.filter((entry, index) =>
      allFileAttachments.findIndex((candidate) => candidate.fsPath === entry.fsPath) === index)

    const input: Array<Record<string, unknown>> = [{
      type: 'text',
      text: buildTextWithAttachments(turn.message.text, dedupedFileAttachments),
    }]

    for (const imageUrl of turn.message.imageUrls) {
      const normalizedUrl = imageUrl.trim()
      if (!normalizedUrl) continue
      const localImagePath = extractLocalImagePathFromUrl(normalizedUrl)
      if (localImagePath) {
        input.push({ type: 'localImage', path: localImagePath })
      } else {
        input.push({ type: 'image', url: normalizedUrl, image_url: normalizedUrl })
      }
    }

    for (const skill of turn.message.skills) {
      input.push({ type: 'skill', name: skill.name, path: skill.path })
    }

    const params: Record<string, unknown> = {
      threadId: turn.threadId,
      input,
      ...turn.message.permissionOverrides,
    }
    if (dedupedFileAttachments.length > 0) {
      params.attachments = dedupedFileAttachments.map((f) => ({ label: f.label, path: f.path, fsPath: f.fsPath }))
    }

    // A queued composer request keeps its submitted model and effort. Automated
    // messages have no composer selection and use the current configuration.
    const { modelId, reasoningEffort, collaborationMode, serviceTier } = turn.message
    const settings = modelId
      ? { model: modelId, reasoningEffort: reasoningEffort || null }
      : await this.resolveCollaborationModeSettings(collaborationMode)
    const effort = reasoningEffort === undefined ? settings.reasoningEffort : reasoningEffort || null
    if (modelId) params.model = modelId
    if (serviceTier !== undefined) params.serviceTier = serviceTier
    if (effort) params.effort = effort
    params.collaborationMode = {
      mode: collaborationMode,
      settings: {
        model: settings.model,
        reasoning_effort: effort,
        developer_instructions: null,
      },
    }

    return params
  }

  private async startQueuedTurn(turn: BackendQueuedTurn, drain: { cancelled: boolean }): Promise<void> {
    if (drain.cancelled || this.disposed) throw new Error('Queue cancelled')
    await this.appServer.rpc('thread/resume', {
      threadId: turn.threadId,
      persistExtendedHistory: true,
      // Queue draining only needs the live thread state. The browser loads the
      // visible history through the turn-page endpoint and must not receive a
      // second full rollout log as part of resume.
      excludeTurns: true,
    })
    const params = await this.buildQueuedTurnParams(turn)
    if (drain.cancelled || this.disposed) throw new Error('Queue cancelled')
    await this.appServer.rpc('turn/start', params)
  }
}

class MethodCatalog {
  private methodCache: string[] | null = null
  private notificationCache: string[] | null = null

  clear(): void {
    this.methodCache = null
    this.notificationCache = null
  }

  private async runGenerateSchemaCommand(outDir: string): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      const codexCommand = resolveCodexCommand()
      if (!codexCommand) {
        reject(new Error('Codex CLI is not available. Install @openai/codex or set CODES_CODEX_COMMAND.'))
        return
      }

      const invocation = getSpawnInvocation(codexCommand, ['app-server', 'generate-json-schema', '--out', outDir])
      const process = spawn(invocation.command, invocation.args, {
        stdio: ['ignore', 'ignore', 'pipe'],
      })

      let stderr = ''

      process.stderr.setEncoding('utf8')
      process.stderr.on('data', (chunk: string) => {
        stderr += chunk
      })

      process.on('error', reject)
      process.on('exit', (code) => {
        if (code === 0) {
          resolve()
          return
        }

        reject(new Error(stderr.trim() || `generate-json-schema exited with code ${String(code)}`))
      })
    })
  }

  private extractMethodsFromClientRequest(payload: unknown): string[] {
    const root = asRecord(payload)
    const oneOf = Array.isArray(root?.oneOf) ? root.oneOf : []
    const methods = new Set<string>()

    for (const entry of oneOf) {
      const row = asRecord(entry)
      const properties = asRecord(row?.properties)
      const methodDef = asRecord(properties?.method)
      const methodEnum = Array.isArray(methodDef?.enum) ? methodDef.enum : []

      for (const item of methodEnum) {
        if (typeof item === 'string' && item.length > 0) {
          methods.add(item)
        }
      }
    }

    return Array.from(methods).sort((a, b) => a.localeCompare(b))
  }

  private extractMethodsFromServerNotification(payload: unknown): string[] {
    const root = asRecord(payload)
    const oneOf = Array.isArray(root?.oneOf) ? root.oneOf : []
    const methods = new Set<string>()

    for (const entry of oneOf) {
      const row = asRecord(entry)
      const properties = asRecord(row?.properties)
      const methodDef = asRecord(properties?.method)
      const methodEnum = Array.isArray(methodDef?.enum) ? methodDef.enum : []

      for (const item of methodEnum) {
        if (typeof item === 'string' && item.length > 0) {
          methods.add(item)
        }
      }
    }

    return Array.from(methods).sort((a, b) => a.localeCompare(b))
  }

  async listMethods(): Promise<string[]> {
    if (this.methodCache) {
      return this.methodCache
    }

    const outDir = await mkdtemp(join(tmpdir(), 'codes-schema-'))
    await this.runGenerateSchemaCommand(outDir)

    const clientRequestPath = join(outDir, 'ClientRequest.json')
    const raw = await readFile(clientRequestPath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    const methods = this.extractMethodsFromClientRequest(parsed)

    this.methodCache = methods
    return methods
  }

  async listNotificationMethods(): Promise<string[]> {
    if (this.notificationCache) {
      return this.notificationCache
    }

    const outDir = await mkdtemp(join(tmpdir(), 'codes-schema-'))
    await this.runGenerateSchemaCommand(outDir)

    const serverNotificationPath = join(outDir, 'ServerNotification.json')
    const raw = await readFile(serverNotificationPath, 'utf8')
    const parsed = JSON.parse(raw) as unknown
    const methods = this.extractMethodsFromServerNotification(parsed)

    this.notificationCache = methods
    return methods
  }
}

export type CodexBridgeMiddleware = ((req: IncomingMessage, res: ServerResponse, next: () => void) => Promise<void>) & {
  dispatchRpc: (payload: unknown) => Promise<BridgeRpcResponse>
  dispose: () => void
  closeEventStreams: () => void
  getRuntimeId: () => string
  subscribeNotifications: (listener: (value: { method: string; params: unknown; atIso: string }) => void) => () => void
}

type BridgeNotification = {
  method: string
  params: unknown
  atIso: string
}

type SharedBridgeState = {
  version: string
  appServer: AppServerProcess
  deferredDiffs: DeferredDiffStore
  methodCatalog: MethodCatalog
  telegramBridge: TelegramThreadBridge
  backendQueueProcessor: BackendQueueProcessor
  activeBridgeCount: number
}

const SHARED_BRIDGE_KEY = '__codexRemoteSharedBridge__'
// Bump when the in-memory bridge session shape changes so a dev server
// hot-reload disposes any stale session.
const SHARED_BRIDGE_VERSION = 'experimental-api-v10-turn-changes'

function getSharedBridgeState(): SharedBridgeState {
  const globalScope = globalThis as typeof globalThis & {
    [SHARED_BRIDGE_KEY]?: SharedBridgeState
  }

  const existing = globalScope[SHARED_BRIDGE_KEY]
  if (existing?.version === SHARED_BRIDGE_VERSION && existing.activeBridgeCount > 0) return existing

  const appServer = new AppServerProcess()
  const backendQueueProcessor = new BackendQueueProcessor(appServer)
  const created: SharedBridgeState = {
    version: SHARED_BRIDGE_VERSION,
    appServer,
    deferredDiffs: new DeferredDiffStore(),
    methodCatalog: new MethodCatalog(),
    backendQueueProcessor,
    activeBridgeCount: 0,
    telegramBridge: new TelegramThreadBridge(appServer, {
      onChatSeen: (chatId) => {
        void rememberTelegramChatId(chatId).catch(() => {})
      },
    }),
  }
  globalScope[SHARED_BRIDGE_KEY] = created
  return created
}

export function createCodexBridgeMiddleware(): CodexBridgeMiddleware {
  const sharedState = getSharedBridgeState()
  const { appServer, methodCatalog, telegramBridge, backendQueueProcessor, deferredDiffs } = sharedState
  sharedState.activeBridgeCount += 1
  let disposed = false
  const bridgeNotificationListeners = new Set<(value: BridgeNotification) => void>()
  const diffProjections = new WeakMap<BridgeNotification, BridgeNotification>()
  const mediaProjections = new WeakMap<BridgeNotification, Promise<BridgeNotification>>()
  const eventStreams = new Set<() => void>()
  let eventStreamsClosed = false
  const titleGeneration = new AbortController()
  let stopExternalThreadEvents: (() => void) | null = null
  type ExternalItemsRead = { turnId: string; entries: Set<TranscriptEntry>; running: boolean }
  // Keep a short per-thread queue instead of one slot. A single rollout read
  // can commit the tail of turn N and the head of turn N+1 together; replacing
  // N with N+1 would silently drop the earlier tool/text entries while its RPC
  // read is still in flight.
  const externalItemsReads = new Map<string, ExternalItemsRead[]>()
  type ExternalSnapshot = { raw: string; agentText?: string; phase?: unknown; completed: boolean }
  const externalItemSnapshots = new Map<string, ExternalSnapshot>()
  let externalSnapshotChars = 0
  const threadSettingsCache = new Map<string, unknown>()
  const unsubscribeThreadQueueChanges = subscribeThreadQueueChanges((threadId, queue) => {
    emitBridgeNotification('thread/queue/changed', { threadId, queue })
  })
  const unsubscribeAppServer = appServer.onNotification((notification, atIso) => {
    emitBridgeNotification(notification.method, notification.params, atIso)
    if (notification.method === 'codes/appServer/exited' || notification.method === 'codes/appServer/restarted') threadSettingsCache.clear()
    if (!notification.method.startsWith('thread/')) return
    const params = asRecord(notification.params)
    const threadId = readNonEmptyString(params?.threadId)
    if (!threadId) return
    if (notification.method === 'thread/deleted') deferredDiffs.clear(threadId)
    if (notification.method === 'thread/closed' || notification.method === 'thread/deleted'
      || (notification.method === 'thread/status/changed' && asRecord(params?.status)?.type === 'notLoaded')) {
      threadSettingsCache.delete(threadId)
      return
    }
    if (notification.method !== 'thread/settings/updated') return
    const settings = asRecord(params?.threadSettings)
    if (settings) threadSettingsCache.set(threadId, settings)
  })

  // Each browser owns an SSE delta history, but they can share the cost of
  // parsing a large patch. Internal subscribers still get the original event.
  function deferNotificationDiffs(notification: BridgeNotification): BridgeNotification {
    let projected = diffProjections.get(notification)
    if (!projected) {
      projected = projectDiffNotification(notification, deferredDiffs)
      diffProjections.set(notification, projected)
    }
    return projected
  }

  function emitBridgeNotification(method: string, params: unknown, atIso = new Date().toISOString()): void {
    const notification: BridgeNotification = {
      method,
      params,
      atIso,
    }
    for (const listener of bridgeNotificationListeners) {
      listener(notification)
    }
  }

  function ensureExternalThreadEvents(): void {
    stopExternalThreadEvents ??= appServer.onExternalThreadActivity((method, activity) => {
      // Transcript item reads already admitted to the queue are ordered
      // history. Keep them through turn advancement/idle; the UI reconciles by
      // turn ID, while dropping them here loses valid tool/message completions
      // whenever their thread/items/read RPC is slower than the next event.
      emitBridgeNotification(method, activity)
    }, enqueueExternalTurnItems)
  }

  function forgetExternalItem(key: string): void {
    const prior = externalItemSnapshots.get(key)
    if (prior) externalSnapshotChars -= prior.raw.length + (prior.agentText?.length ?? 0)
    externalItemSnapshots.delete(key)
  }

  function rememberExternalItem(key: string, value: ExternalSnapshot): void {
    forgetExternalItem(key)
    externalItemSnapshots.set(key, value)
    externalSnapshotChars += value.raw.length + (value.agentText?.length ?? 0)
    while (externalItemSnapshots.size > 4096 || externalSnapshotChars > 8 * 1024 * 1024) {
      forgetExternalItem(externalItemSnapshots.keys().next().value!)
    }
  }

  function emitExternalDelta(threadId: string, key: string, delta: TranscriptDelta): void {
    if (delta.method === 'item/agentMessage/delta' && typeof delta.params.delta === 'string') {
      const cacheKey = key + '\u0000' + delta.params.itemId
      const prior = externalItemSnapshots.get(cacheKey)
      if (prior?.completed) return
      // An eventual snapshot may include text already delivered on the wire.
      rememberExternalItem(cacheKey, {
        raw: prior?.raw ?? '', completed: false,
        agentText: (prior?.agentText ?? '') + delta.params.delta, phase: delta.params.phase ?? prior?.phase,
      })
    }
    const projected = appServer.projectExternalNotification(delta, threadId)
    if (projected) emitBridgeNotification(projected.method, projected.params)
  }

  function enqueueExternalTurnItems(threadId: string, turnId: string, entries: TranscriptEntry[]): void {
    const queue = externalItemsReads.get(threadId)
    let state = queue?.find(item => item.turnId === turnId)
    if (!entries.length) {
      emitBridgeNotification('codes/thread/itemsChanged', { threadId, turnId, unresolved: true })
      return
    }
    if (!queue && externalItemsReads.size >= 256) {
      emitBridgeNotification('codes/thread/itemsChanged', { threadId, turnId, unresolved: true })
      return
    }
    if (!state) {
      if (queue && queue.length >= 8) {
        emitBridgeNotification('codes/thread/itemsChanged', { threadId, turnId, unresolved: true })
        return
      }
      state = { turnId, entries: new Set<TranscriptEntry>(), running: false }
      if (queue) queue.push(state)
      else externalItemsReads.set(threadId, [state])
    }
    for (const entry of entries) state.entries.add(entry)
    startExternalItemsRead(threadId, queue?.[0] ?? state)
  }

  function startExternalItemsRead(threadId: string, state: ExternalItemsRead): void {
    if (state.running || !state.entries.size || externalItemsReads.get(threadId)?.[0] !== state) return
    state.running = true
    void drainExternalItemsRead(threadId, state)
  }

  async function drainExternalItemsRead(threadId: string, state: ExternalItemsRead): Promise<void> {
    const turnId = state.turnId
    const key = threadId + '\u0000' + turnId
    const current = () => !disposed && externalItemsReads.get(threadId)?.includes(state!) === true
    try {
      while (current() && state.entries.size) {
        const batch: string[] = []
        // A later delta must not jump ahead of an earlier tool or user
        // message while its public snapshot is being read.
        for (const entry of state.entries) {
          if (batch.length && typeof entry !== 'string') break
          state.entries.delete(entry)
          if (typeof entry === 'string') batch.push(entry)
          else emitExternalDelta(threadId, threadId + '\u0000' + turnId, entry)
          if (batch.length === 100) break
        }
        if (!batch.length) continue
        const changed = await appServer.readExternalThreadItems(threadId, turnId, batch).catch(() => [])
        if (!current()) return
        if (changed.length < batch.length) {
          const resolved = new Set(changed.map(item => item.id))
          const itemIds = batch.filter(id => !resolved.has(id))
          emitBridgeNotification('codes/thread/itemsChanged', { threadId, turnId, itemIds, unresolved: true })
        }
        if (!changed.length) continue
        const turn = { id: turnId, items: publicTurnItems(changed, turnId) }
        const page = projectThreadToolItems({ thread: { id: threadId, turns: [turn] } })
        const sanitized = await sanitizeThreadTurnsInlinePayloads('thread/read', page, true)
        if (!current()) return
        const projected = asRecord(projectDiffPage(sanitized, deferredDiffs))
        const projectedThread = asRecord(projected?.thread)
        const projectedTurn = Array.isArray(projectedThread?.turns) ? asRecord(projectedThread.turns[0]) : null
        const projectedItems = Array.isArray(projectedTurn?.items) ? projectedTurn.items : []
        for (const value of projectedItems) {
          const item = asRecord(value)
          const itemId = readNonEmptyString(item?.id)
          const itemType = readNonEmptyString(item?.type)
          if (!item || !itemId || !itemType || hiddenTurnItem(item)) continue
          const cacheKey = threadId + '\u0000' + turnId + '\u0000' + itemId
          const previous = externalItemSnapshots.get(cacheKey)
          const text = itemType === 'agentMessage' && typeof item.text === 'string' ? item.text : undefined
          const previousText = previous?.agentText
          const status = item.status
          const inProgress = status === 'inProgress' || status === 'in_progress'
            || status == null && item.completedAtMs === null && typeof item.startedAtMs === 'number'
          const raw = JSON.stringify(item)
          if (raw === previous?.raw || (previous?.completed && inProgress)) continue
          if (inProgress && text !== undefined && previousText !== undefined && previousText.startsWith(text)
            && (previousText !== text || previous?.phase === item.phase)) continue
          rememberExternalItem(cacheKey, { raw, agentText: text, phase: item.phase, completed: !inProgress })
          if (previousText !== undefined && text && text.startsWith(previousText) && text.length > previousText.length) {
            emitBridgeNotification('item/agentMessage/delta', {
              threadId, turnId, itemId, delta: text.slice(previousText.length),
              ...(typeof item.phase === 'string' ? { phase: item.phase } : {}),
            })
            if (inProgress) continue
          }
          emitBridgeNotification(inProgress ? 'item/started' : 'item/completed', {
            threadId, turnId, item,
          })
        }
      }
    } catch {
      if (current()) emitBridgeNotification('codes/thread/itemsChanged', { threadId, turnId, unresolved: true })
    } finally {
      state.running = false
      const pending = externalItemsReads.get(threadId)
      if (!pending || !pending.includes(state)) return
      if (state.entries.size) {
        // A notification arrived between the loop's final check and this
        // cleanup. Drain it again before advancing to a later turn.
        startExternalItemsRead(threadId, state)
        return
      }
      const index = pending.indexOf(state)
      if (index >= 0) pending.splice(index, 1)
      if (!pending.length) {
        externalItemsReads.delete(threadId)
        return
      }
      startExternalItemsRead(threadId, pending[0])
    }
  }

  function stopExternalThreadEventsIfUnused(): void {
    if (eventStreams.size > 0 || !stopExternalThreadEvents) return
    stopExternalThreadEvents()
    stopExternalThreadEvents = null
    externalItemsReads.clear()
    externalItemSnapshots.clear()
    externalSnapshotChars = 0
  }

  const automationScheduler = new AutomationScheduler({
    readJsonBody,
    enqueueThreadMessage: appendThreadQueuedMessage,
    scheduleThreadQueueDrain: (threadId, delayMs) => backendQueueProcessor.scheduleThreadQueueDrain(threadId, delayMs),
    startProjectAutomationThread: (cwd) => startProjectAutomationThread(appServer, cwd),
    emitNotification: emitBridgeNotification,
  })

  const stopModelCatalogWatcher = watchModelCatalogConfigFile((configPath) => {
    emitBridgeNotification('codes/modelCatalog/changed', { configPath })
  })

  function clearDeletedThreadRuntimeState(threadIds: string[]): void {
    if (threadIds.length === 0) return
    for (const threadId of threadIds) {
      threadSettingsCache.delete(threadId)
      deferredDiffs.clear(threadId)
      appServer.clearThreadHistoryCache(threadId)
      backendQueueProcessor.cancelThread(threadId)
    }
  }
  void readTelegramBridgeConfig()
    .then((config) => {
      if (disposed || !config.botToken) return
      telegramBridge.configureToken(config.botToken)
      telegramBridge.configureAllowedUserIds(config.allowedUserIds)
      telegramBridge.start()
    })
    .catch(() => {})

  async function invokeRpc(method: string, params: unknown): Promise<unknown> {
    switch (method) {
      case 'codes/appServer/restart':
        await appServer.restart()
        threadSettingsCache.clear()
        methodCatalog.clear()
        return { ok: true, restartedAtIso: new Date().toISOString() }
      case 'codes/serverRequests/respond':
        await appServer.respondToServerRequest(params)
        return { ok: true }
      case 'codes/serverRequests/pending':
        return { data: await appServer.listPendingServerRequests() }
      case 'codes/diff/read':
        try {
          return deferredDiffs.read(params)
        } catch (error) {
          if (error instanceof RangeError) throw new InvalidRpcParams(error.message)
          throw error
        }
      case 'codes/queue/add':
        {
          const result = await backendQueueProcessor.addQueuedMessage(params)
          appServer.invalidateGoalRetryActivity(readNonEmptyString(asRecord(params)?.threadId))
          return result
        }
      case 'codes/queue/reorder':
        return backendQueueProcessor.reorderQueuedMessage(params)
      case 'codes/queue/remove':
        return backendQueueProcessor.removeQueuedMessage(params)
      case 'codes/queue/steer':
        return backendQueueProcessor.steerQueuedMessage(params)
      case 'codes/meta/methods':
        return { data: await methodCatalog.listMethods() }
      case 'codes/meta/notifications':
        return { data: await methodCatalog.listNotificationMethods() }
      case 'generate-thread-title':
        {
          const body = asRecord(params)
          const threadId = readNonEmptyString(body?.threadId)
          const prompt = readNonEmptyString(body?.prompt)
          const cwd = body?.cwd === null || body?.cwd === undefined ? null : readNonEmptyString(body.cwd) || null
          return { title: await appServer.generateThreadTitle(threadId, prompt, cwd, threadSettingsCache.get(threadId), titleGeneration.signal) }
        }
      case 'account/rateLimits/read':
        if (!(await hasUsableCodexAuth())) return null
        break
      case 'thread/undo-turn-files':
        return undoTurnFiles(appServer, params)
      case 'thread/reapply-turn-files':
        return reapplyTurnFiles(appServer, params)
      case 'codes/thread/turnChanges': {
        const { threadId, turnId, afterItemId = '', refreshItemIds = [] } = asRecord(params) ?? {}
        if (typeof threadId !== 'string' || !threadId.trim() || threadId.trim() !== threadId
          || typeof turnId !== 'string' || !turnId.trim() || turnId.trim() !== turnId) {
          throw new InvalidRpcParams('Expected threadId and turnId')
        }
        if (typeof afterItemId !== 'string' || afterItemId.trim() !== afterItemId) {
          throw new InvalidRpcParams('Expected a string afterItemId')
        }
        if (!Array.isArray(refreshItemIds) || refreshItemIds.length > 100
          || !refreshItemIds.every(id => typeof id === 'string' && id.length && id.trim() === id)) {
          throw new InvalidRpcParams('Expected up to 100 non-empty refreshItemIds')
        }
        const { items, lastItemId } = await appServer.readThreadTurnChanges(threadId, turnId, afterItemId, refreshItemIds)
        const turn = { id: turnId, items: publicTurnItems(items, turnId) }
        const page = { thread: { id: threadId, turns: [turn] } }
        const sanitized = await sanitizeThreadTurnsInlinePayloads('thread/read', projectThreadToolItems(page), true)
        const projected = projectDiffPage(sanitized, deferredDiffs) as typeof page
        return { threadId, turnId, items: projected.thread.turns[0].items, lastItemId }
      }
      case 'codes/thread/subagentActivitySummary': {
        const body = asRecord(params)
        const threadId = readNonEmptyString(body?.threadId)
        if (!threadId || threadId.trim() !== threadId) throw new InvalidRpcParams('Expected threadId')

        const response = await appServer.rpc('thread/turns/list', {
          threadId,
          limit: 1,
          sortDirection: 'desc',
          itemsView: 'summary',
          deferImages: true,
        })
        return projectSubagentActivitySummary(response)
      }
      case 'thread/images/read': {
        const result = await appServer.rpc(method, params ?? null)
        const image = asRecord(result)
        const field = typeof image?.url === 'string' ? 'url' : 'result'
        const value = image?.[field]
        if (typeof value !== 'string' || !isInlineImage(value)) return result
        const local = await sanitizeInlineImageString(value, field).catch(() => null)
        return local?.changed ? { ...image, [field]: local.value } : result
      }
      case 'thread/items/read': {
        const body = asRecord(params)
        const threadId = readNonEmptyString(body?.threadId)
        const turnId = readNonEmptyString(body?.turnId)
        const itemIds = Array.isArray(body?.itemIds)
          ? body.itemIds.filter((value): value is string => typeof value === 'string')
          : []
        return appServer.readThreadItems(threadId, turnId, itemIds, body?.deferImages !== false)
      }
      case 'thread/turn-page':
      case 'thread/read': {
        const body = asRecord(params)
        if (method === 'thread/read' && body?.includeTurns !== true) break
        const threadId = readNonEmptyString(body?.threadId)
        if (!threadId) throw new InvalidRpcParams('Missing threadId')
        const page = method === 'thread/read'
          ? await appServer.readThreadTurnPage(threadId, THREAD_RESPONSE_TURN_LIMIT, '', 'read')
          : await appServer.readThreadTurnPage(
            threadId,
            typeof body?.limit === 'number' ? body.limit : THREAD_RESPONSE_TURN_LIMIT,
            readNonEmptyString(body?.beforeTurnId),
            body?.mode === 'review' ? 'review' : '',
          )
        return method === 'thread/turn-page' && body?.deferDiff === true
          ? projectDiffPage(page, deferredDiffs) : page
      }
    }

    const rename = method === 'thread/name/set' ? asRecord(params) : null
    if (rename) appServer.noteThreadTitleMutation(readNonEmptyString(rename.threadId))

    let rpcResult: unknown
    try {
      rpcResult = await callRpcWithArchiveRecovery(appServer, method, params ?? null)
      if (rename) appServer.noteThreadTitleMutation(readNonEmptyString(rename.threadId), readNonEmptyString(rename.name))
      if (method === 'thread/delete' || method === 'thread/revert') {
        const threadId = readNonEmptyString(asRecord(params)?.threadId)
        if (threadId) {
          appServer.clearThreadHistoryCache(threadId, method === 'thread/revert')
          deferredDiffs.clear(threadId)
        }
      }
    } catch (error) {
      if (method === 'account/rateLimits/read' && isUnauthenticatedRateLimitError(error)) return null
      if (method === 'thread/read' && isEmptyThreadReadError(error)) {
        const threadId = readNonEmptyString(asRecord(params)?.threadId).trim()
        const snapshot = threadId ? appServer.getLastThreadReadSnapshot(threadId) : null
        if (snapshot) return snapshot
      }
      throw error
    }
    const trimmedResult = trimThreadTurnsInRpcResult(method, rpcResult)
    const sanitizedResult = await sanitizeThreadTurnsInlinePayloads(method, trimmedResult)
    const result = (THREAD_METHODS_WITH_TURNS.has(method) && method !== 'thread/resume' && method !== 'thread/fork')
      ? await mergeSessionSkillInputsIntoThreadResult(sanitizedResult, appServer.runtimeTurns)
      : method === 'thread/list'
        ? await mergeSessionRuntimeIntoThreadListResult(sanitizedResult, appServer.runtimeTurns)
        : sanitizedResult

    if (THREAD_METHODS_WITH_THREAD_SNAPSHOT.has(method)) {
      const threadId = asRecord(asRecord(result)?.thread)?.id
      if (typeof threadId === 'string' && threadId) appServer.storeThreadReadSnapshot(threadId, result)
    }
    return result
  }

  async function dispatchRpc(payload: unknown): Promise<BridgeRpcResponse> {
    const body = asRecord(payload)
    if (!body || typeof body.method !== 'string' || !body.method) {
      return { status: 400, code: -32600, body: { error: 'Invalid body: expected { method, params? }' } }
    }
    const { method, params } = body
    try {
      return { status: 200, body: { result: await invokeRpc(method, params) } }
    } catch (error) {
      const code = asRecord(error)?.code
      const busy = method === 'codes/appServer/restart' && error instanceof Error && error.message === CODEX_RESTART_BUSY_MESSAGE
      const fileAction = method === 'thread/undo-turn-files' || method === 'thread/reapply-turn-files'
      const status = busy || error instanceof QueueConflict || fileAction ? 409 : error instanceof InvalidRpcParams ? 400 : 502
      let fallback = 'Unknown bridge error'
      if (method === 'thread/undo-turn-files') fallback = '无法安全撤销此回合。'
      if (method === 'thread/reapply-turn-files') fallback = '无法恢复此回合的文件改动。'
      if (method === 'thread/turn-page') fallback = 'Failed to load thread turn page'
      if (method === 'thread/items/read') fallback = 'Failed to load thread items'
      if (method === 'thread/read' && asRecord(params)?.includeTurns === true) fallback = 'Failed to load thread'
      return {
        status,
        code: typeof code === 'number' && Number.isInteger(code) ? code : -32000,
        body: { error: getErrorMessage(error, fallback) },
      }
    }
  }

  const middleware = async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    try {
      if (!req.url) {
        next()
        return
      }

      const url = new URL(req.url, 'http://localhost')

      if (req.method === 'GET' && url.pathname === '/codex-api/events') {
        if (eventStreamsClosed) {
          setJson(res, 503, { error: 'CodeS is shutting down' })
          return
        }
        res.statusCode = 200
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
        res.setHeader('Cache-Control', 'no-cache, no-transform')
        res.setHeader('Connection', 'keep-alive')
        res.setHeader('X-Accel-Buffering', 'no')
        const pending: { frame: string; bytes: number; method?: string }[] = []
        let pendingBytes = 0
        let blocked = false
        let readyDrained = false
        let closed = false
        const ssePerf = API_PERF_LOGGING_ENABLED ? createSsePerfWindow(logApiPerf) : null
        let closeReason: SseCloseReason = 'client'

        function writeFrame(frame: string, method: string | undefined, bytes: number): void {
          // Backpressure still accepts this frame. Queue only subsequent frames.
          const writable = res.write(frame)
          if (ssePerf && method) ssePerf.write(method, bytes)
          if (writable !== false || closed) return
          blocked = true
          res.once('drain', flushSse)
        }

        function flushSse(): void {
          if (closed || res.writableEnded || res.destroyed) return
          if (!readyDrained) {
            readyDrained = true
            appServer.markStreamReady(runtimeId)
          }
          blocked = false
          while (!blocked && pending.length > 0) {
            const entry = pending.shift()!
            pendingBytes -= entry.bytes
            writeFrame(entry.frame, entry.method, entry.bytes)
          }
        }

        function writeSse(frame: string, method: string | undefined): void {
          if (closed || res.writableEnded || res.destroyed) return
          const queued = !readyDrained || blocked
          const bytes = queued || ssePerf ? Buffer.byteLength(frame) : 0
          if (queued && (pending.length >= SSE_PENDING_FRAME_LIMIT || pendingBytes + bytes > SSE_PENDING_BYTES_LIMIT)) {
            endStream('frame_or_byte_limit')
            return
          }
          ssePerf?.schedule(bytes)
          if (!queued) return writeFrame(frame, method, bytes)
          pending.push({ frame, bytes, method })
          pendingBytes += bytes
        }
        const batch = createSseNotificationBatch((notification) => {
          const frame = `data: ${JSON.stringify(notification)}\n\n`
          writeSse(frame, ssePerf?.method(notification))
        })
        const reuseTextVersion = url.searchParams.get('reuseText')
        const encode = url.searchParams.get('projection') === '1'
          ? createSseSnapshotEncoder({ reuseText: reuseTextVersion === '1' || reuseTextVersion === '2', reuseChangedText: reuseTextVersion === '2' }) : null
        const deferDiff = url.searchParams.get('deferDiff') === '1'
        // Only an asynchronous image write holds up delivery. Keep snapshot
        // revisions and deltas in source order, even if later writes win.
        const waiting: { event: BridgeNotification | Promise<BridgeNotification>; bytes: number }[] = []
        let waitingBytes = 0
        let waitingMedia = 0
        function deliver(event: BridgeNotification): void {
          const projected = encode ? encode(event) : event
          if (!projected) return
          if (projected !== event) ssePerf?.noteSnapshot(projected, event)
          batch.enqueue(projected)
        }
        async function flushMedia(): Promise<void> {
          while (waiting.length) {
            const { event, bytes } = waiting[0]
            const next = event instanceof Promise ? await event : event
            if (closed) return
            waiting.shift()
            if (event instanceof Promise) waitingMedia--
            waitingBytes -= bytes
            deliver(next)
          }
        }
        // Snapshot synchronously with subscription. A concurrent handshake gets
        // the same prefix; anything newer arrives through its own listener.
        const handoff = appServer.pendingKeeperText()
        const handoffRuntime = appServer.getRuntimeId()
        const unsubscribe = middleware.subscribeNotifications((notification) => {
          const event = encode ? projectBrowserNotification(deferDiff ? deferNotificationDiffs(notification) : notification) : notification
          if (!event) return
          const media = encode ? hasInlineMedia(event) : hasToolImages(asRecord(asRecord(event.params)?.item))
          if (!media && !waiting.length) return deliver(event)
          const bytes = media ? 0 : Buffer.byteLength(JSON.stringify(event))
          if (waiting.length >= SSE_PENDING_FRAME_LIMIT || waitingBytes + bytes > SSE_PENDING_BYTES_LIMIT
            || (media && waitingMedia >= SSE_PENDING_MEDIA_LIMIT)) {
            return endStream(media && waitingMedia >= SSE_PENDING_MEDIA_LIMIT ? 'media_limit' : 'frame_or_byte_limit')
          }
          if (media) {
            let pendingImage = mediaProjections.get(event)
            if (!pendingImage) {
              pendingImage = externalizeLiveMedia(event).catch(() => event)
              mediaProjections.set(event, pendingImage)
            }
            waitingMedia++
            ssePerf?.queueMedia()
            waiting.push({ event: pendingImage, bytes })
          } else {
            waitingBytes += bytes
            waiting.push({ event, bytes })
          }
          if (waiting.length === 1) void flushMedia().catch(() => endStream('media_error'))
        })
        const heartbeat = setInterval(() => {
          batch.flush()
          writeSse('event: heartbeat\ndata: {}\n\n', 'heartbeat')
        }, 20000)
        heartbeat.unref()
        function close(): void {
          if (closed) return
          closed = true
          ssePerf?.close(closeReason)
          pending.length = 0
          waiting.length = 0
          pendingBytes = 0
          eventStreams.delete(endStream)
          res.off('drain', flushSse)
          res.off('close', close)
          res.off('error', close)
          res.off('finish', close)
          clearInterval(heartbeat)
          batch.close()
          unsubscribe()
          stopExternalThreadEventsIfUnused()
        }
        function endStream(reason: SseCloseReason = 'server_close'): void {
          if (closed) return
          closeReason = reason
          if (readyDrained && !blocked) batch.flush()
          close()
          try {
            if (res.writableEnded || res.destroyed) return
            if (blocked) res.destroy()
            else res.end()
          } catch {
            // The client may have disconnected while the stream was closing.
          }
        }
        res.once('close', close)
        res.once('error', close)
        res.once('finish', close)
        eventStreams.add(endStream)
        ensureExternalThreadEvents()
        // Attach after subscribing so offline notifications queue behind READY.
        try {
          if (supportsAppServerKeeper()) await appServer.initializeForRecovery()
        } catch (error) {
          close()
          if (!res.writableEnded && !res.destroyed) setJson(res, 503, { error: getErrorMessage(error, 'Codex runtime unavailable') })
          return
        }
        if (closed || res.writableEnded || res.destroyed) return
        batch.flush()
        if (closed) return
        const runtimeId = appServer.getRuntimeId()
        if (handoff.length && handoffRuntime === runtimeId) {
          const liveCount = pending.length
          for (const event of handoff) batch.enqueue(event)
          batch.flush()
          if (closed) return
          if (liveCount) pending.unshift(...pending.splice(liveCount))
        }
        const ready = `event: ready\ndata: ${JSON.stringify({ ok: true, runtimeId })}\n\n`
        const readyBytes = ssePerf ? Buffer.byteLength(ready) : 0
        ssePerf?.schedule(readyBytes)
        writeFrame(ready, 'ready', readyBytes)
        if (closed) return
        if (!blocked) flushSse()
        return
      }

      const requestMethod = req.method ?? 'UNKNOWN'
      let requestBodyBytes = 0
      if (API_PERF_LOGGING_ENABLED && url.pathname.startsWith('/codex-api/')) {
        const requestStartNs = process.hrtime.bigint()
        const rawContentLength = Array.isArray(req.headers['content-length'])
          ? req.headers['content-length'][0]
          : req.headers['content-length']
        const parsedContentLength = rawContentLength ? Number.parseInt(rawContentLength, 10) : NaN
        requestBodyBytes = Number.isFinite(parsedContentLength) && parsedContentLength >= 0 ? parsedContentLength : 0
        let responseBodyBytes = 0
        const originalWrite = res.write.bind(res)
        const originalEnd = res.end.bind(res)
        res.write = ((chunk: unknown, encoding?: unknown, cb?: unknown) => {
          const resolvedEncoding = typeof encoding === 'string' ? encoding as BufferEncoding : undefined
          responseBodyBytes += getChunkByteLength(chunk, resolvedEncoding)
          return originalWrite(chunk as never, encoding as never, cb as never)
        }) as typeof res.write
        res.end = ((chunk?: unknown, encoding?: unknown, cb?: unknown) => {
          const resolvedEncoding = typeof encoding === 'string' ? encoding as BufferEncoding : undefined
          responseBodyBytes += getChunkByteLength(chunk, resolvedEncoding)
          return originalEnd(chunk as never, encoding as never, cb as never)
        }) as typeof res.end
        let didLog = false
        const logApiRequestDuration = () => {
          if (didLog) return
          const durationMs = Number((process.hrtime.bigint() - requestStartNs) / 1_000_000n)
          const bodyMbValue = (requestBodyBytes + responseBodyBytes) / MB_DIVISOR
          const shouldLog = durationMs > API_PERF_MS_THRESHOLD || bodyMbValue > API_PERF_BODY_MB_THRESHOLD
          if (!shouldLog) return
          didLog = true
          const safeMethod = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(requestMethod)
            ? requestMethod
            : 'OTHER'
          void logApiPerf(`[codex-api-perf] api method=${safeMethod} status=${res.statusCode} durationMs=${durationMs} bodyMB=${bodyMbValue.toFixed(1)}`)
        }
        res.once('finish', logApiRequestDuration)
        res.once('close', logApiRequestDuration)
      }

      if (await handleAccountRoutes(req, res, url, { appServer, emitNotification: emitBridgeNotification })) {
        return
      }

      if (await handleSkillsRoutes(req, res, url, { appServer, readJsonBody })) {
        return
      }

      if (await handleAutomationRoutes(req, res, url, {
        readJsonBody,
        enqueueThreadMessage: appendThreadQueuedMessage,
        scheduleThreadQueueDrain: (threadId, delayMs) => backendQueueProcessor.scheduleThreadQueueDrain(threadId, delayMs),
        startProjectAutomationThread: (cwd) => startProjectAutomationThread(appServer, cwd),
        emitNotification: emitBridgeNotification,
      })) {
        return
      }

      if (await handleThreadPermissionsRoutes(req, res, url, {
        rpc: (method, params) => appServer.rpc(method, params),
        getThreadSettings: (threadId) => threadSettingsCache.get(threadId),
      })) {
        return
      }

      if (await handleReviewRoutes(req, res, url, { readJsonBody })) {
        return
      }

      if (await handleModelCatalogRoutes(req, res, url, {
        readJsonBody,
        readCodexModels: () => readCodexBackedModels(appServer),
        readProviderModelIds: async () => (await readProviderBackedModelIds(appServer)).data,
      })) {
        return
      }

      const legacyMethod = LEGACY_RPC_ROUTES.get(requestMethod + ' ' + url.pathname)
      if (legacyMethod) {
        const params = legacyMethod === 'codes/serverRequests/respond' ? await readJsonBody(req) : undefined
        const reply = await dispatchRpc({ method: legacyMethod, params })
        const legacyStatus = legacyMethod === 'codes/serverRequests/respond' && reply.status === 400 ? 502 : reply.status
        setJson(res, legacyStatus, reply.status === 200 ? reply.body.result : reply.body)
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/upload-file') {
        handleFileUpload(req, res)
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/rpc') {
        const payload = await readJsonBody(req)
        if (payload != null && API_PERF_LOGGING_ENABLED) {
          requestBodyBytes = Buffer.byteLength(JSON.stringify(payload), 'utf8')
        }
        const reply = await dispatchRpc(payload)
        setJson(res, reply.status, reply.body)
        return
      }

      if (req.method === 'DELETE' && url.pathname === '/codex-api/thread-session') {
        const threadId = url.searchParams.get('threadId')?.trim() ?? ''
        if (!threadId) {
          setJson(res, 400, { error: 'Missing threadId' })
          return
        }
        try {
          const result = await deleteThreadSessionsById(appServer, [threadId])
          clearDeletedThreadRuntimeState(result.deletedThreadIds)
          setJson(res, 200, { data: result })
        } catch (error) {
          const message = getErrorMessage(error, 'Failed to delete thread session')
          setJson(res, message.includes('still running') ? 409 : 400, { error: message })
        }
        return
      }

      if (req.method === 'DELETE' && url.pathname === '/codex-api/project-sessions') {
        const cwd = url.searchParams.get('cwd')?.trim() ?? ''
        if (!cwd) {
          setJson(res, 400, { error: 'Missing cwd' })
          return
        }
        try {
          const result = await deleteThreadSessionsByExactCwd(appServer, cwd)
          clearDeletedThreadRuntimeState(result.deletedThreadIds)
          setJson(res, 200, { data: result })
        } catch (error) {
          const message = getErrorMessage(error, 'Failed to delete project sessions')
          setJson(res, message.includes('still running') ? 409 : 400, { error: message })
        }
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/thread-turn-page') {
        try {
          const threadId = url.searchParams.get('threadId')?.trim() ?? ''
          const beforeTurnId = url.searchParams.get('beforeTurnId')?.trim() ?? ''
          const mode = url.searchParams.get('mode') === 'review' ? 'review' : ''
          const limitRaw = url.searchParams.get('limit')?.trim() ?? String(THREAD_RESPONSE_TURN_LIMIT)
          const limit = Math.max(1, Math.min(50, Number.parseInt(limitRaw, 10) || THREAD_RESPONSE_TURN_LIMIT))
          if (!threadId) {
            setJson(res, 400, { error: 'Missing threadId' })
            return
          }

          const result = await appServer.readThreadTurnPage(threadId, limit, beforeTurnId, mode)

          setJson(res, 200, {
            result,
            startTurnIndex: asRecord(result)?.threadTurnStartIndex ?? 0,
            hasMoreOlder: asRecord(result)?.hasMoreOlder === true,
          })
        } catch (error) {
          setJson(res, 500, { error: getErrorMessage(error, 'Failed to load earlier thread messages') })
        }
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/thread-file-change-fallback') {
        const threadId = url.searchParams.get('threadId')?.trim() ?? ''
        if (!threadId) {
          setJson(res, 400, { error: 'Missing threadId' })
          return
        }

        const threadReadResult = await appServer.rpc('thread/read', {
          threadId,
          includeTurns: true,
        })
        const threadReadRecord = asRecord(threadReadResult)
        const threadRecord = asRecord(threadReadRecord?.thread)
        const sessionPath = readNonEmptyString(threadRecord?.path)
        if (!sessionPath || !isAbsolute(sessionPath)) {
          setJson(res, 200, { data: [] })
          return
        }

        try {
          const sessionLogRaw = await readFile(sessionPath, 'utf8')
          setJson(res, 200, { data: buildSessionFileChangeFallback(threadReadResult, sessionLogRaw) })
        } catch {
          setJson(res, 200, { data: [] })
        }
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/thread-stream-events') {
        const threadId = url.searchParams.get('threadId')?.trim() ?? ''
        const limitRaw = url.searchParams.get('limit')?.trim() ?? '80'
        const limit = Math.max(1, Math.min(400, Number.parseInt(limitRaw, 10) || 80))
        if (!threadId) {
          setJson(res, 400, { error: 'Missing threadId' })
          return
        }
        const events = appServer.getStreamEvents(threadId, limit)
        setJson(res, 200, { events })
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/thread-live-state') {
        const threadId = url.searchParams.get('threadId')?.trim() ?? ''
        if (!threadId) {
          setJson(res, 400, { error: 'Missing threadId' })
          return
        }

        const webRead = appServer.beginWebActionRead(threadId)
        try {
          const threadReadResult = await appServer.rpc('thread/read', {
            threadId,
            includeTurns: true,
          })
          const sanitized = await sanitizeThreadTurnsInlinePayloads('thread/read', threadReadResult)
          appServer.storeThreadReadSnapshot(threadId, sanitized)

          const record = asRecord(appServer.withActiveToolItems(threadId, sanitized, webRead))
          const thread = asRecord(record?.thread)
          const rawTurns = Array.isArray(thread?.turns) ? thread.turns : []

          const sessionPath = readNonEmptyString(thread?.path)
          let sessionSize = 0
          if (sessionPath && isAbsolute(sessionPath)) {
            try {
              const s = await stat(sessionPath)
              sessionSize = s.size
            } catch { /* missing */ }
          }

          const cached = appServer.getCachedLiveState(threadId, rawTurns.length, sessionSize)
          if (cached) {
            setJson(res, 200, cached)
            return
          }

          let turns = rawTurns

          if (sessionPath && isAbsolute(sessionPath) && sessionSize > 0) {
            try {
              const sessionLogRaw = await readFile(sessionPath, 'utf8')
              turns = mergeSessionCommandsIntoTurns(turns, sessionLogRaw)
            } catch {
              // Session log not available — continue without command recovery
            }
          }

          const lastTurn = turns.length > 0 ? asRecord(turns[turns.length - 1]) : null
          const isInProgress = lastTurn?.status === 'inProgress'

          const responseData = {
            threadId,
            conversationState: {
              turns,
            },
            ownerClientId: null,
            liveStateError: null,
            isInProgress,
          }

          if (!isInProgress) {
            appServer.cacheLiveState(threadId, responseData, rawTurns.length, sessionSize)
          }

          setJson(res, 200, responseData)
        } catch (error) {
          const snapshot = appServer.getLastThreadReadSnapshot(threadId)
          if (snapshot) {
            const record = asRecord(appServer.withActiveToolItems(threadId, snapshot))
            const thread = asRecord(record?.thread)
            const turns = Array.isArray(thread?.turns) ? thread.turns : []
            setJson(res, 200, {
              threadId,
              conversationState: { turns },
              ownerClientId: null,
              liveStateError: {
                kind: 'readFailed',
                message: getErrorMessage(error, 'thread/read failed'),
              },
              isInProgress: false,
            })
          } else {
            setJson(res, 200, {
              threadId,
              conversationState: null,
              ownerClientId: null,
              liveStateError: {
                kind: 'readFailed',
                message: getErrorMessage(error, 'thread/read failed'),
              },
              isInProgress: false,
            })
          }
        }
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/thread/revert-files') {
        try {
          const body = asRecord(await readJsonBody(req))
          const threadId = readNonEmptyString(body?.threadId)
          const turnId = readNonEmptyString(body?.turnId)
          const cwd = readNonEmptyString(body?.cwd)
          if (!threadId || !turnId || !cwd) {
            setJson(res, 400, { error: 'Missing threadId, turnId, or cwd' })
            return
          }

          const threadReadResult = await appServer.rpc('thread/read', { threadId, includeTurns: true })
          const record = asRecord(threadReadResult)
          const thread = asRecord(record?.thread)
          const turns = Array.isArray(thread?.turns) ? thread.turns : []
          const sessionPath = readNonEmptyString(thread?.path)

          if (!sessionPath || !isAbsolute(sessionPath)) {
            setJson(res, 200, { reverted: 0, errors: [], message: 'No session log available' })
            return
          }

          let foundTurnIndex = -1
          const turnIdsToRevert = new Set<string>()
          for (let i = 0; i < turns.length; i++) {
            const turnRecord = asRecord(turns[i])
            const id = readNonEmptyString(turnRecord?.id)
            if (id === turnId) {
              foundTurnIndex = i
            }
            if (foundTurnIndex >= 0 && id) {
              turnIdsToRevert.add(id)
            }
          }

          if (turnIdsToRevert.size === 0) {
            setJson(res, 200, { reverted: 0, errors: [], message: 'No turns to revert' })
            return
          }

          let sessionLogRaw: string
          try {
            sessionLogRaw = await readFile(sessionPath, 'utf8')
          } catch {
            setJson(res, 200, { reverted: 0, errors: ['Could not read session log'], message: 'Session log unreadable' })
            return
          }

          const turnInfos = collectFileChangesForTurns(sessionLogRaw, turnIdsToRevert, cwd)
          if (turnInfos.size === 0) {
            setJson(res, 200, { reverted: 0, errors: [], message: 'No file changes to revert' })
            return
          }

          const result = await revertTurnFileChanges(cwd, turnInfos)
          setJson(res, 200, { ...result, message: `Reverted ${result.reverted} file change(s)` })
        } catch (error) {
          setJson(res, 500, { error: getErrorMessage(error, 'Failed to revert file changes') })
        }
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/transcribe') {
        const auth = await readCodexAuth()
        if (!auth) {
          setJson(res, 401, { error: 'No auth token available for transcription' })
          return
        }

        const rawBody = await readRawBody(req)
        const incomingCt = req.headers['content-type'] ?? 'application/octet-stream'
        const userAgent = await appServer.getUpstreamUserAgent()
        const upstream = await proxyTranscribe(rawBody, incomingCt, auth.accessToken, userAgent, auth.accountId)

        res.statusCode = upstream.status
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(upstream.body)
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/provider-models') {
        const data = await readProviderBackedModelIds(appServer)
        setJson(res, 200, data)
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/workspace-roots-state') {
        const state = await readWorkspaceRootsState()
        const rootRealPaths = await getWorkspaceRootRealPaths(state)
        setJson(res, 200, { data: { ...state, rootRealPaths } })
        return
      }

      if (url.pathname === '/codex-api/thread-queue-state') {
        if (req.method !== 'GET') {
          res.setHeader('Allow', 'GET')
          setJson(res, 405, { error: 'Queue snapshots are read-only' })
          return
        }
        const state = await readThreadQueueState()
        setJson(res, 200, { data: state })
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/home-directory') {
        setJson(res, 200, { data: { path: homedir() } })
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/worktree/create') {
        const payload = asRecord(await readJsonBody(req))
        const rawSourceCwd = typeof payload?.sourceCwd === 'string' ? payload.sourceCwd.trim() : ''
        const baseBranch = typeof payload?.baseBranch === 'string' ? payload.baseBranch.trim() : ''
        if (!rawSourceCwd) {
          setJson(res, 400, { error: 'Missing sourceCwd' })
          return
        }

        const sourceCwd = isAbsolute(rawSourceCwd) ? rawSourceCwd : resolve(rawSourceCwd)
        try {
          const sourceInfo = await stat(sourceCwd)
          if (!sourceInfo.isDirectory()) {
            setJson(res, 400, { error: 'sourceCwd is not a directory' })
            return
          }
        } catch {
          setJson(res, 404, { error: 'sourceCwd does not exist' })
          return
        }

        try {
          let gitRoot = ''
          try {
            gitRoot = await runCommandCapture('git', ['rev-parse', '--show-toplevel'], { cwd: sourceCwd })
          } catch (error) {
            if (!isNotGitRepositoryError(error)) throw error
            await runCommand('git', ['init'], { cwd: sourceCwd })
            gitRoot = await runCommandCapture('git', ['rev-parse', '--show-toplevel'], { cwd: sourceCwd })
          }
          const repoName = basename(gitRoot) || 'repo'
          const worktreesRoot = join(getCodexHomeDir(), 'worktrees')
          await mkdir(worktreesRoot, { recursive: true })

          // Match Codex desktop layout so project grouping resolves to repo name:
          // ~/.codex/worktrees/<id>/<repoName>
          let worktreeId = ''
          let worktreeParent = ''
          let worktreeCwd = ''
          for (let attempt = 0; attempt < 12; attempt += 1) {
            const candidate = randomBytes(2).toString('hex')
            const parent = join(worktreesRoot, candidate)
            try {
              await stat(parent)
              continue
            } catch {
              worktreeId = candidate
              worktreeParent = parent
              worktreeCwd = join(parent, repoName)
              break
            }
          }
          if (!worktreeId || !worktreeParent || !worktreeCwd) {
            throw new Error('Failed to allocate a unique worktree id')
          }
          const startPoint = baseBranch || 'HEAD'

          await mkdir(worktreeParent, { recursive: true })
          try {
            await runCommand('git', ['worktree', 'add', '--detach', worktreeCwd, startPoint], { cwd: gitRoot })
          } catch (error) {
            if (!isMissingHeadError(error)) throw error
            await ensureRepoHasInitialCommit(gitRoot)
            await runCommand('git', ['worktree', 'add', '--detach', worktreeCwd, startPoint], { cwd: gitRoot })
          }
          try {
            await persistWorkspaceRoot(worktreeCwd)
          } catch (error) {
            await rollbackCreatedWorktree(gitRoot, worktreeCwd, worktreeParent)
            throw error
          }

          setJson(res, 200, {
            data: {
              cwd: worktreeCwd,
              branch: null,
              gitRoot,
            },
          })
        } catch (error) {
          setJson(res, 500, { error: getErrorMessage(error, 'Failed to create worktree') })
        }
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/worktree/create-permanent') {
        const payload = asRecord(await readJsonBody(req))
        const rawSourceCwd = typeof payload?.sourceCwd === 'string' ? payload.sourceCwd.trim() : ''
        const rawWorktreeName = typeof payload?.worktreeName === 'string' ? payload.worktreeName.trim() : ''
        if (!rawSourceCwd) {
          setJson(res, 400, { error: 'Missing sourceCwd' })
          return
        }
        if (!rawWorktreeName) {
          setJson(res, 400, { error: 'Missing worktreeName' })
          return
        }
        if (rawWorktreeName.includes('/') || rawWorktreeName.includes('\\') || rawWorktreeName === '.' || rawWorktreeName === '..') {
          setJson(res, 400, { error: 'Worktree name must be a single folder name' })
          return
        }

        const sourceCwd = isAbsolute(rawSourceCwd) ? rawSourceCwd : resolve(rawSourceCwd)
        try {
          const sourceInfo = await stat(sourceCwd)
          if (!sourceInfo.isDirectory()) {
            setJson(res, 400, { error: 'sourceCwd is not a directory' })
            return
          }
        } catch {
          setJson(res, 404, { error: 'sourceCwd does not exist' })
          return
        }

        try {
          let gitRoot = ''
          try {
            gitRoot = await runCommandCapture('git', ['rev-parse', '--show-toplevel'], { cwd: sourceCwd })
          } catch (error) {
            if (!isNotGitRepositoryError(error)) throw error
            await runCommand('git', ['init'], { cwd: sourceCwd })
            gitRoot = await runCommandCapture('git', ['rev-parse', '--show-toplevel'], { cwd: sourceCwd })
          }
          const worktreeCwd = join(dirname(gitRoot), rawWorktreeName)
          try {
            await stat(worktreeCwd)
            setJson(res, 409, { error: 'Worktree folder already exists' })
            return
          } catch {
            // Expected for a new worktree path.
          }

          const branchName = await allocatePermanentWorktreeBranchName(gitRoot, rawWorktreeName)
          try {
            await runCommand('git', ['worktree', 'add', '-b', branchName, worktreeCwd, 'HEAD'], { cwd: gitRoot })
          } catch (error) {
            if (!isMissingHeadError(error)) throw error
            await ensureRepoHasInitialCommit(gitRoot)
            await runCommand('git', ['worktree', 'add', '-b', branchName, worktreeCwd, 'HEAD'], { cwd: gitRoot })
          }
          try {
            await persistWorkspaceRoot(worktreeCwd)
          } catch (error) {
            await rollbackCreatedWorktree(gitRoot, worktreeCwd, undefined, branchName)
            throw error
          }

          setJson(res, 200, {
            data: {
              cwd: worktreeCwd,
              branch: branchName,
              gitRoot,
            },
          })
        } catch (error) {
          setJson(res, 500, { error: getErrorMessage(error, 'Failed to create worktree') })
        }
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/worktree/branches') {
        const rawSourceCwd = (url.searchParams.get('sourceCwd') ?? '').trim()
        if (!rawSourceCwd) {
          setJson(res, 400, { error: 'Missing sourceCwd' })
          return
        }
        const sourceCwd = isAbsolute(rawSourceCwd) ? rawSourceCwd : resolve(rawSourceCwd)
        try {
          const sourceInfo = await stat(sourceCwd)
          if (!sourceInfo.isDirectory()) {
            setJson(res, 400, { error: 'sourceCwd is not a directory' })
            return
          }
        } catch {
          setJson(res, 404, { error: 'sourceCwd does not exist' })
          return
        }

        try {
          let gitRoot = ''
          try {
            gitRoot = await runCommandCapture('git', ['rev-parse', '--show-toplevel'], { cwd: sourceCwd })
          } catch (error) {
            if (!isNotGitRepositoryError(error)) throw error
            setJson(res, 200, { data: [] })
            return
          }
          const output = await runCommandCapture(
            'git',
            ['for-each-ref', '--format=%(committerdate:unix)\t%(refname)', 'refs/heads', 'refs/remotes'],
            { cwd: gitRoot },
          )
          const branchActivityByName = new Map<string, number>()
          for (const line of output.split('\n')) {
            const [rawTimestamp = '', rawRefName = ''] = line.split('\t')
            const normalized = normalizeBranchRefName(rawRefName)
            if (!normalized || normalized === 'origin/HEAD') continue
            const parsedTimestamp = Number.parseInt(rawTimestamp.trim(), 10)
            const timestamp = Number.isFinite(parsedTimestamp) ? parsedTimestamp : 0
            const current = branchActivityByName.get(normalized) ?? Number.MIN_SAFE_INTEGER
            if (timestamp > current) {
              branchActivityByName.set(normalized, timestamp)
            }
          }

          const branches = Array.from(branchActivityByName.entries())
            .map(([value]) => ({ value, label: value }))
            .sort((a, b) => {
              const aActivity = branchActivityByName.get(a.value) ?? 0
              const bActivity = branchActivityByName.get(b.value) ?? 0
              if (bActivity !== aActivity) return bActivity - aActivity
              return a.value.localeCompare(b.value)
            })
          setJson(res, 200, { data: branches })
        } catch (error) {
          setJson(res, 500, { error: getErrorMessage(error, 'Failed to list branches') })
        }
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/git/branches') {
        const rawCwd = (url.searchParams.get('cwd') ?? '').trim()
        if (!rawCwd) {
          setJson(res, 400, { error: 'Missing cwd' })
          return
        }
        const cwd = isAbsolute(rawCwd) ? rawCwd : resolve(rawCwd)
        try {
          const cwdInfo = await stat(cwd)
          if (!cwdInfo.isDirectory()) {
            setJson(res, 400, { error: 'cwd is not a directory' })
            return
          }
        } catch {
          setJson(res, 404, { error: 'cwd does not exist' })
          return
        }

        try {
          let gitRoot = ''
          try {
            gitRoot = await runCommandCapture('git', ['rev-parse', '--show-toplevel'], { cwd })
          } catch (error) {
            if (!isNotGitRepositoryError(error)) throw error
            setJson(res, 200, {
              data: {
                currentBranch: null,
                options: [],
              },
            })
            return
          }

          const state = await readGitHeaderState(gitRoot)
          const currentBranch = state.currentBranch
          const output = await runCommandCapture(
            'git',
            ['for-each-ref', '--format=%(committerdate:unix)\t%(refname)\t%(objectname)', 'refs/heads', 'refs/remotes'],
            { cwd: gitRoot },
          )
          const branchActivityByName = new Map<string, { timestamp: number; isRemote: boolean }>()
          for (const line of output.split('\n')) {
            const [rawTimestamp = '', rawRefName = ''] = line.split('\t')
            const normalized = normalizeBranchRefName(rawRefName)
            if (!normalized || normalized === 'origin/HEAD') continue
            const parsedTimestamp = Number.parseInt(rawTimestamp.trim(), 10)
            const timestamp = Number.isFinite(parsedTimestamp) ? parsedTimestamp : 0
            const isRemote = rawRefName.trim().startsWith('refs/remotes/')
            const current = branchActivityByName.get(normalized)
            if (!current || timestamp > current.timestamp) {
              branchActivityByName.set(normalized, { timestamp, isRemote })
            }
          }
          if (currentBranch && !branchActivityByName.has(currentBranch)) {
            branchActivityByName.set(currentBranch, { timestamp: Number.MAX_SAFE_INTEGER, isRemote: false })
          }
          const options = Array.from(branchActivityByName.entries())
            .map(([value, metadata]) => ({
              value,
              label: value,
              isCurrent: value === currentBranch,
              isRemote: metadata.isRemote,
            }))
            .sort((a, b) => {
              const aActivity = branchActivityByName.get(a.value)?.timestamp ?? 0
              const bActivity = branchActivityByName.get(b.value)?.timestamp ?? 0
              if (bActivity !== aActivity) return bActivity - aActivity
              return a.value.localeCompare(b.value)
            })
          setJson(res, 200, {
            data: {
              ...state,
              options,
            },
          })
        } catch (error) {
          setJson(res, 500, { error: getErrorMessage(error, 'Failed to read Git branches') })
        }
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/git/repository-status') {
        const rawCwd = (url.searchParams.get('cwd') ?? '').trim()
        if (!rawCwd) {
          setJson(res, 400, { error: 'Missing cwd' })
          return
        }
        const cwd = isAbsolute(rawCwd) ? rawCwd : resolve(rawCwd)
        try {
          const cwdInfo = await stat(cwd)
          if (!cwdInfo.isDirectory()) {
            setJson(res, 400, { error: 'cwd is not a directory' })
            return
          }
        } catch {
          setJson(res, 404, { error: 'cwd does not exist' })
          return
        }

        try {
          const gitRoot = await runCommandCapture('git', ['rev-parse', '--show-toplevel'], { cwd })
          setJson(res, 200, {
            data: {
              isGitRepo: true,
              gitRoot,
            },
          })
        } catch (error) {
          if (!isNotGitRepositoryError(error)) {
            setJson(res, 500, { error: getErrorMessage(error, 'Failed to read Git repository status') })
            return
          }
          setJson(res, 200, {
            data: {
              isGitRepo: false,
              gitRoot: '',
            },
          })
        }
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/git/checkout') {
        const payload = await readJsonBody(req)
        const record = asRecord(payload)
        if (!record) {
          setJson(res, 400, { error: 'Invalid body: expected object' })
          return
        }
        const rawCwd = readNonEmptyString(record.cwd)
        const targetBranch = readNonEmptyString(record.branch)
        if (!rawCwd) {
          setJson(res, 400, { error: 'Missing cwd' })
          return
        }
        if (!targetBranch) {
          setJson(res, 400, { error: 'Missing branch' })
          return
        }
        const cwd = isAbsolute(rawCwd) ? rawCwd : resolve(rawCwd)
        try {
          const cwdInfo = await stat(cwd)
          if (!cwdInfo.isDirectory()) {
            setJson(res, 400, { error: 'cwd is not a directory' })
            return
          }
        } catch {
          setJson(res, 404, { error: 'cwd does not exist' })
          return
        }
        try {
          const gitRoot = await runCommandCapture('git', ['rev-parse', '--show-toplevel'], { cwd })
          await assertNoTrackedGitChanges(gitRoot)
          await checkoutGitBranchWithWorktreeRecovery(gitRoot, targetBranch)
          setJson(res, 200, { data: await readGitHeaderState(gitRoot) })
        } catch (error) {
          setJson(res, 500, { error: getErrorMessage(error, 'Failed to switch branch') })
        }
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/git/branch-commits') {
        const rawCwd = (url.searchParams.get('cwd') ?? '').trim()
        const branch = (url.searchParams.get('branch') ?? '').trim()
        if (!rawCwd) {
          setJson(res, 400, { error: 'Missing cwd' })
          return
        }
        if (!branch) {
          setJson(res, 400, { error: 'Missing branch' })
          return
        }
        const cwd = isAbsolute(rawCwd) ? rawCwd : resolve(rawCwd)
        try {
          const gitRoot = await runCommandCapture('git', ['rev-parse', '--show-toplevel'], { cwd })
          await runCommandCapture('git', ['rev-parse', '--verify', `${branch}^{commit}`], { cwd: gitRoot })
          const resetHistoryRefPrefix = `refs/codex/header-git-reset-history/${branch}/`
          const resetHistoryRefsRaw = await runCommandCapture(
            'git',
            ['for-each-ref', '--sort=-creatordate', '--format=%(refname)', resetHistoryRefPrefix],
            { cwd: gitRoot },
          ).catch(() => '')
          const resetHistoryRefs = resetHistoryRefsRaw
            .split('\n')
            .map((entry) => entry.trim())
            .filter(Boolean)
            .slice(0, HEADER_GIT_RESET_HISTORY_REF_LIMIT)
          const output = await runCommandCapture(
            'git',
            ['log', '-n', '12', '--date=short', '--format=%H%x09%h%x09%cd%x09%s', branch, ...resetHistoryRefs],
            { cwd: gitRoot },
          )
          const commits = output.split('\n').flatMap((line) => {
            const [sha = '', shortSha = '', date = '', ...subjectParts] = line.split('\t')
            const subject = subjectParts.join('\t').trim()
            return sha.trim() && shortSha.trim()
              ? [{ sha: sha.trim(), shortSha: shortSha.trim(), date: date.trim(), subject: subject || shortSha.trim() }]
              : []
          })
          setJson(res, 200, { data: commits })
        } catch (error) {
          setJson(res, 500, { error: getErrorMessage(error, 'Failed to load branch commits') })
        }
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/git/reset-to-commit') {
        const payload = await readJsonBody(req)
        const record = asRecord(payload)
        if (!record) {
          setJson(res, 400, { error: 'Invalid body: expected object' })
          return
        }
        const rawCwd = readNonEmptyString(record.cwd)
        const branch = readNonEmptyString(record.branch)
        const sha = readNonEmptyString(record.sha)
        if (!rawCwd) {
          setJson(res, 400, { error: 'Missing cwd' })
          return
        }
        if (!branch) {
          setJson(res, 400, { error: 'Missing branch' })
          return
        }
        if (!sha) {
          setJson(res, 400, { error: 'Missing commit' })
          return
        }
        const cwd = isAbsolute(rawCwd) ? rawCwd : resolve(rawCwd)
        try {
          const gitRoot = await runCommandCapture('git', ['rev-parse', '--show-toplevel'], { cwd })
          await assertNoTrackedGitChanges(gitRoot)
          await assertLocalGitBranch(gitRoot, branch)
          const currentBranch = (await runCommandCapture('git', ['branch', '--show-current'], { cwd: gitRoot })).trim()
          if (currentBranch && currentBranch !== branch) {
            await checkoutGitBranchWithWorktreeRecovery(gitRoot, branch)
          } else if (!currentBranch) {
            await checkoutGitBranchWithWorktreeRecovery(gitRoot, branch)
          }
          const previousTip = await runCommandCapture('git', ['rev-parse', 'HEAD'], { cwd: gitRoot })
          const targetSha = await runCommandCapture('git', ['rev-parse', '--verify', `${sha}^{commit}`], { cwd: gitRoot })
          await runCommand('git', ['update-ref', toHeaderGitResetHistoryRef(branch, previousTip.trim()), previousTip.trim()], { cwd: gitRoot })
          await pruneHeaderGitResetHistoryRefs(gitRoot, branch)
          await runCommand('git', ['reset', '--hard', targetSha.trim()], { cwd: gitRoot })
          setJson(res, 200, { data: await readGitHeaderState(gitRoot) })
        } catch (error) {
          setJson(res, 500, { error: getErrorMessage(error, 'Failed to reset branch to commit') })
        }
        return
      }



      if (req.method === 'PUT' && url.pathname === '/codex-api/workspace-roots-state') {
        const payload = await readJsonBody(req)
        const record = asRecord(payload)
        if (!record) {
          setJson(res, 400, { error: 'Invalid body: expected object' })
          return
        }
        await updateWorkspaceRootsState((existingState) => ({
          order: normalizeStringArray(record.order),
          labels: normalizeStringRecord(record.labels),
          active: normalizeStringArray(record.active),
          projectOrder: Array.isArray(record.projectOrder)
            ? normalizeStringArray(record.projectOrder)
            : existingState.projectOrder,
          remoteProjects: existingState.remoteProjects,
        }))
        setJson(res, 200, { ok: true })
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/project-root') {
        const payload = asRecord(await readJsonBody(req))
        const rawPath = typeof payload?.path === 'string' ? payload.path.trim() : ''
        const createIfMissing = payload?.createIfMissing === true
        const label = typeof payload?.label === 'string' ? payload.label : ''
        if (!rawPath) {
          setJson(res, 400, { error: 'Missing path' })
          return
        }

        const normalizedPath = isAbsolute(rawPath) ? rawPath : resolve(rawPath)
        let pathExists = true
        try {
          const info = await stat(normalizedPath)
          if (!info.isDirectory()) {
            setJson(res, 400, { error: 'Path exists but is not a directory' })
            return
          }
        } catch {
          pathExists = false
        }

        if (!pathExists && createIfMissing) {
          await mkdir(normalizedPath, { recursive: true })
        } else if (!pathExists) {
          setJson(res, 404, { error: 'Directory does not exist' })
          return
        }

        await persistWorkspaceRoot(normalizedPath, label)
        setJson(res, 200, { data: { path: normalizedPath } })
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/local-directory') {
        const payload = asRecord(await readJsonBody(req))
        const rawPath = typeof payload?.path === 'string' ? payload.path.trim() : ''
        if (!rawPath) {
          setJson(res, 400, { error: 'Missing path' })
          return
        }

        const normalizedPath = isAbsolute(rawPath) ? rawPath : resolve(rawPath)
        try {
          const info = await stat(normalizedPath)
          if (!info.isDirectory()) {
            setJson(res, 400, { error: 'Path exists but is not a directory' })
            return
          }
        } catch {
          await mkdir(normalizedPath, { recursive: true })
        }

        setJson(res, 200, { data: { path: normalizedPath } })
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/open-terminal') {
        if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
          setJson(res, 403, { error: 'Opening a terminal is only allowed from localhost' })
          return
        }
        const payload = asRecord(await readJsonBody(req))
        const rawCwd = typeof payload?.cwd === 'string' ? payload.cwd.trim() : ''
        if (!rawCwd) {
          setJson(res, 400, { error: 'Missing cwd' })
          return
        }
        const normalizedCwd = isAbsolute(rawCwd) ? rawCwd : resolve(rawCwd)
        try {
          const info = await stat(normalizedCwd)
          if (!info.isDirectory()) {
            setJson(res, 400, { error: 'Path exists but is not a directory' })
            return
          }
        } catch {
          setJson(res, 404, { error: 'Directory does not exist' })
          return
        }
        try {
          await openTerminalAtDirectory(normalizedCwd)
          setJson(res, 200, { data: { ok: true } })
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Failed to open terminal'
          setJson(res, 500, { error: message })
        }
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/github-clone') {
        const payload = asRecord(await readJsonBody(req))
        const repoUrl = typeof payload?.url === 'string' ? payload.url.trim() : ''
        const basePath = typeof payload?.basePath === 'string' ? payload.basePath.trim() : ''
        try {
          const clonedPath = await cloneGithubRepositoryIntoBase(repoUrl, basePath)
          setJson(res, 200, { data: { path: clonedPath } })
        } catch (error) {
          setJson(res, 400, { error: error instanceof Error ? error.message : 'Failed to clone GitHub repository' })
        }
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/projectless-thread-cwd') {
        const payload = asRecord(await readJsonBody(req))
        const prompt = typeof payload?.prompt === 'string' ? payload.prompt : null
        try {
          const directory = await createProjectlessThreadDirectory(prompt)
          setJson(res, 200, { data: directory })
        } catch (error) {
          setJson(res, 500, { error: error instanceof Error ? error.message : 'Failed to create new chat folder' })
        }
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/project-root-suggestion') {
        const basePath = url.searchParams.get('basePath')?.trim() ?? ''
        if (!basePath) {
          setJson(res, 400, { error: 'Missing basePath' })
          return
        }
        const normalizedBasePath = isAbsolute(basePath) ? basePath : resolve(basePath)
        try {
          const baseInfo = await stat(normalizedBasePath)
          if (!baseInfo.isDirectory()) {
            setJson(res, 400, { error: 'basePath is not a directory' })
            return
          }
        } catch {
          setJson(res, 404, { error: 'basePath does not exist' })
          return
        }

        let index = 1
        while (index < 100000) {
          const candidateName = `New Project (${String(index)})`
          const candidatePath = join(normalizedBasePath, candidateName)
          try {
            await stat(candidatePath)
            index += 1
            continue
          } catch {
            setJson(res, 200, { data: { name: candidateName, path: candidatePath } })
            return
          }
        }

        setJson(res, 500, { error: 'Failed to compute project name suggestion' })
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/composer-file-search') {
        const payload = asRecord(await readJsonBody(req))
        const rawCwd = typeof payload?.cwd === 'string' ? payload.cwd.trim() : ''
        const query = typeof payload?.query === 'string' ? payload.query.trim() : ''
        const limitRaw = typeof payload?.limit === 'number' ? payload.limit : 20
        const limit = Math.max(1, Math.min(100, Math.floor(limitRaw)))
        if (!rawCwd) {
          setJson(res, 400, { error: 'Missing cwd' })
          return
        }
        const cwd = isAbsolute(rawCwd) ? rawCwd : resolve(rawCwd)
        try {
          const info = await stat(cwd)
          if (!info.isDirectory()) {
            setJson(res, 400, { error: 'cwd is not a directory' })
            return
          }
        } catch {
          setJson(res, 404, { error: 'cwd does not exist' })
          return
        }

        try {
          const files = await listFilesWithRipgrep(cwd)
          const scored = files
            .map((path) => ({ path, score: scoreFileCandidate(path, query) }))
            .filter((row) => query.length === 0 || row.score < 10)
            .sort((a, b) => (a.score - b.score) || a.path.localeCompare(b.path))
            .slice(0, limit)
            .map((row) => ({ path: row.path }))
          setJson(res, 200, { data: scored })
        } catch (error) {
          setJson(res, 500, { error: getErrorMessage(error, 'Failed to search files') })
        }
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/prompts') {
        setJson(res, 200, { data: await listComposerPrompts() })
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/prompts') {
        const payload = asRecord(await readJsonBody(req))
        const name = typeof payload?.name === 'string' ? payload.name.trim() : ''
        const content = typeof payload?.content === 'string' ? payload.content : ''
        if (!name || !content.trim()) {
          setJson(res, 400, { error: 'Prompt name and content are required' })
          return
        }
        try {
          const prompt = await createComposerPromptFile(name, content)
          setJson(res, 200, { data: prompt })
        } catch (error) {
          setJson(res, 500, { error: getErrorMessage(error, 'Failed to create prompt') })
        }
        return
      }

      if (req.method === 'DELETE' && url.pathname === '/codex-api/prompts') {
        const promptPath = url.searchParams.get('path')?.trim() ?? ''
        if (!promptPath) {
          setJson(res, 400, { error: 'Missing path' })
          return
        }
        try {
          const removed = await removeComposerPromptFile(promptPath)
          setJson(res, 200, { data: { removed } })
        } catch (error) {
          setJson(res, 400, { error: getErrorMessage(error, 'Failed to remove prompt') })
        }
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/thread-titles') {
        const cache = await readMergedThreadTitleCache()
        setJson(res, 200, { data: cache })
        return
      }

      if (req.method === 'GET' && url.pathname === '/codex-api/thread-pins') {
        const threadIds = await readPinnedThreadIds()
        setJson(res, 200, { data: { threadIds } })
        return
      }

      if (req.method === 'POST' && url.pathname === '/codex-api/thread-search') {
        const payload = asRecord(await readJsonBody(req))
        const data = await searchThreadSummaries(
          (method, params) => appServer.rpc(method, params),
          readMergedThreadTitleCache,
          readNonEmptyString(payload?.query),
          typeof payload?.limit === 'number' ? payload.limit : 100,
        )
        setJson(res, 200, { data })
        return
      }

      if (req.method === 'PUT' && url.pathname === '/codex-api/thread-titles') {
        const payload = asRecord(await readJsonBody(req))
        const id = typeof payload?.id === 'string' ? payload.id : ''
        const title = typeof payload?.title === 'string' ? payload.title : ''
        if (!id) {
          setJson(res, 400, { error: 'Missing id' })
          return
        }
        await queueGlobalStateMutation(async () => {
          const cache = await readThreadTitleCache()
          const next = title ? updateThreadTitleCache(cache, id, title) : removeFromThreadTitleCache(cache, id)
          await writeThreadTitleCache(next)
        })
        setJson(res, 200, { ok: true })
        return
      }

      if (req.method === 'PUT' && url.pathname === '/codex-api/thread-pins') {
        const payload = asRecord(await readJsonBody(req))
        const threadIds = normalizePinnedThreadIds(payload?.threadIds)
        await queueGlobalStateMutation(() => writePinnedThreadIds(threadIds))
        setJson(res, 200, { ok: true })
        return
      }

      next()
    } catch (error) {
      const message = getErrorMessage(error, 'Unknown bridge error')
      setJson(res, 502, { error: message })
    }
  }

  middleware.dispatchRpc = dispatchRpc
  middleware.dispose = () => {
    if (disposed) return
    disposed = true
    automationScheduler.dispose()
    stopModelCatalogWatcher()
    unsubscribeAppServer()
    unsubscribeThreadQueueChanges()
    stopExternalThreadEvents?.()
    stopExternalThreadEvents = null
    middleware.closeEventStreams()
    bridgeNotificationListeners.clear()
    sharedState.activeBridgeCount -= 1
    if (sharedState.activeBridgeCount > 0) return
    deferredDiffs.clear()
    telegramBridge.stop()
    backendQueueProcessor.dispose()
    appServer.dispose()
  }
  middleware.closeEventStreams = () => {
    eventStreamsClosed = true
    // The Web server drains in-flight RPCs here, before detaching from the
    // keeper. Let this bridge release its temporary threads during the drain.
    titleGeneration.abort()
    for (const endStream of eventStreams) endStream()
  }
  middleware.getRuntimeId = () => appServer.getRuntimeId()
  middleware.subscribeNotifications = (
    listener: (value: BridgeNotification) => void,
  ) => {
    bridgeNotificationListeners.add(listener)
    return () => {
      bridgeNotificationListeners.delete(listener)
    }
  }

  return middleware
}
