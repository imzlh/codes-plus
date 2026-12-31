import type {
  Thread,
  ThreadItem,
  ThreadReadResponse,
  ThreadListResponse,
  Turn,
  UserInput,
} from '../appServerDtos'
import type {
  CommandExecutionData,
  UiFileAttachment,
  UiFileChange,
  UiFileChangeStatus,
  UiImageRef,
  UiMessage,
  UiMessageImage,
  UiPlanData,
  UiPlanStep,
  UiProjectGroup,
  UiThread,
  UiThreadRuntimeStatus,
  UiToolCallData,
  UiCollabAgentState,
  UiCollabAgentStatus,
  UiSubAgentActivity,
  UiSubAgentActivityKind,
  UiSubAgentGroup,
  UiSubAgentGroupStatus,
} from '../../types/codex'
import { getPathLeafName, isAbsoluteLikePath, normalizePathForComparison, normalizePathForUi, toHistoryProjectName } from '../../pathUtils.js'
import { inlineGeneratedImageUrl, normalizeFileUrlToPath, toRenderableImageUrl } from '../../utils/imageUrls'
import { readToolImageGeneration } from '../../utils/toolImageGeneration'
import { formatTurnDuration, readTimestampMs } from '../../utils/turnDuration'
import { sortThreads, threadTimestamp, type ThreadSortMode } from '../../utils/threadOrder'
import { activityTurnKey, findWorkedAnswerIndex, isImageGeneration, normalizeCommandActions, transcriptItemKey } from '../../utils/turnActivity'
import { parseTurnDiff, readDeferredDiff } from '../../composables/turnDiff'
import { countFileChangeLines } from '../../utils/fileChangeCounts'
import { normalizeTurnError, turnErrorMessage } from '../threadErrors'
import { normalizeThreadReadState } from '../threadReadState'
import { insertRetryAttempts } from '../retryAttempt'
import { interruptPendingWorkMessage } from '../../utils/interruptedWork'

function toIso(seconds: number): string {
  return new Date(seconds * 1000).toISOString()
}

function toRawPayload(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function hasDeferredOutput(item: Record<string, unknown>): boolean {
  return item.outputDeferred === true
}

const FILES_MENTIONED_MARKER = '# Files mentioned by the user:'
const FILE_LINE_RANGE = /\s+\(lines?\s+\d+(?:-\d+)?\)$/u
const ASSISTANT_FILE_CHANGE_HEADING = /^(?:#{1,6}\s*)?(?:本次修改文件(?:和操作)?(?:如下)?|修改文件和操作)\s*[:：]?\s*$/u

function parseAttachmentLine(line: string): UiFileAttachment | null {
  if (!line.startsWith('## ')) return null
  for (let split = line.indexOf(': ', 3); split >= 0; split = line.indexOf(': ', split + 2)) {
    const label = line.slice(3, split).trim()
    const source = line.slice(split + 2).trim()
    if (!label || !source) return null
    const path = getPathLeafName(label) === getPathLeafName(source) ? source : source.replace(FILE_LINE_RANGE, '')
    if (isAbsoluteLikePath(path) || label === path || label === getPathLeafName(path)) return { label, path }
  }
  return null
}

// Both turn/start and turn/steer prepend this envelope to a single text input.
// Never scan the request body: a quoted example could become an attachment on redo.
function parseAttachmentEnvelope(value: string): { request: string; attachments: UiFileAttachment[] } | null {
  if (!value?.startsWith(FILES_MENTIONED_MARKER)) return null
  const lines = value.split('\n')
  if (lines[0].trimEnd() !== FILES_MENTIONED_MARKER) return null
  const attachments: UiFileAttachment[] = []
  for (let index = 1; index < lines.length; index++) {
    const line = lines[index].trimEnd()
    if (!line) continue
    if (line === '## My request for Codex:') {
      if (!attachments.length) return null
      return { attachments, request: lines.slice(index + 1).join('\n').trim() }
    }
    const attachment = parseAttachmentLine(line)
    if (!attachment) return null
    attachments.push(attachment)
  }
  return null
}

function isUploadedImage({ path, label }: UiFileAttachment): boolean {
  if (!isAbsoluteLikePath(path)) return false
  const uploaded = path.replace(/\\/gu, '/').match(/\/codes-uploads\/f-[a-z0-9]+\/([^/]+\.(?:png|jpe?g|gif|webp|avif|bmp|svg))$/iu)
  return uploaded?.[1] === label
}

function attachmentPreview(value: string): string {
  const envelope = parseAttachmentEnvelope(value)
  if (!envelope) return value
  const { request, attachments } = envelope
  if (request) return request
  return attachments.some(isUploadedImage) ? '[Image]' : attachments[0]?.label ?? value
}

function parseAutomationHeartbeat(value: string): { automationId: string; instructions: string } | null {
  const match = /^<codex_automation>\s*<automation_id>([^<]*)<\/automation_id>\s*<current_time_iso>[^<]*<\/current_time_iso>\s*<instructions>([\s\S]*?)<\/instructions>\s*<\/codex_automation>\s*$/u.exec(value.trim())
  if (!match) return null
  const decode = (text: string) => text.replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&amp;/gu, '&')
  const automationId = decode(match[1] ?? '').trim()
  const instructions = decode(match[2] ?? '').trim()
  return automationId && instructions ? { automationId, instructions } : null
}

function toLocalImageUrl(path: string): string {
  return `/codex-local-image?path=${encodeURIComponent(path)}`
}

function toImageGenerationUrl(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (/^https?:\/\//iu.test(trimmed)) {
    try {
      const url = new URL(trimmed)
      if (url.hostname && (url.protocol === 'http:' || url.protocol === 'https:')) return trimmed
    } catch {}
    return ''
  }
  if (trimmed.startsWith('/codex-local-image?')) return trimmed
  return inlineGeneratedImageUrl(trimmed) ?? ''
}

function hasImageGenerationOutput(item: Record<string, unknown>): boolean {
  const path = item.type === 'imageView' ? item.path : item.savedPath ?? item.saved_path
  if (typeof path === 'string' && path.trim()) return true
  if (typeof item.fileId === 'string' && item.fileId.trim()) return true
  return typeof item.result === 'string' && !!toImageGenerationUrl(item.result)
}

function imageGenerationStatus(item: Record<string, unknown>): UiToolCallData['status'] {
  const status = typeof item.status === 'string' ? item.status.trim().toLowerCase() : ''
  if (['cancelled', 'canceled', 'interrupted', 'aborted'].includes(status)) return 'interrupted'
  if (status === 'failed' || status === 'error' || item.failure) return 'failed'
  if (['in_progress', 'inprogress', 'generating', 'pending', 'queued', 'running'].includes(status)) return 'inProgress'
  if (status === 'completed' || status === 'complete' || item.completedAtMs != null || hasImageGenerationOutput(item)) return 'completed'
  return 'inProgress'
}

function hasGeneratedImageReference(item: Record<string, unknown>, turnId?: string): boolean {
  if (item.type !== 'imageGeneration' && item.type !== 'image_generation') return false
  if (typeof item.fileId === 'string' && item.fileId.trim()) return true
  return hasGeneratedImageReadReference(item, turnId)
}

function hasGeneratedImageReadReference(item: Record<string, unknown>, turnId?: string): boolean {
  if (item.type !== 'imageGeneration' && item.type !== 'image_generation') return false
  const ref = item.imageRef as Record<string, unknown> | undefined
  // The reference indicates a deferred result. Only the enclosing message
  // supplies coordinates for thread/images/read, never the nested payload.
  return ref?.index === 0 && typeof ref.itemId === 'string' && !!ref.itemId.trim() && ref.itemId === item.id
    && typeof ref.turnId === 'string' && !!ref.turnId.trim()
    && (turnId === undefined || ref.turnId === turnId)
    && (item.turnId == null || ref.turnId === item.turnId)
}

function imageGenerationMessage(id: string, item: Record<string, unknown>, turnId?: string): UiMessage {
  const status = imageGenerationStatus(item)
  const prompt = item.revisedPrompt ?? item.revised_prompt
  const toolCall: UiToolCallData = {
    kind: 'generic', name: 'Image generation', status,
    ...(typeof prompt === 'string' && prompt ? { detail: prompt } : {}),
    ...(item.failure ? { output: toRawPayload(item.failure) } : {}),
  }
  if (status === 'completed') {
    const path = item.type === 'imageView' ? item.path : item.savedPath ?? item.saved_path
    const url = typeof path === 'string' && path.trim()
      ? toLocalImageUrl(path.trim())
      : typeof item.result === 'string' ? toImageGenerationUrl(item.result) : ''
    if (url) {
      const generatedImageRef = hasGeneratedImageReference(item, turnId)
      return {
        id, role: 'assistant', text: '', images: [url], messageType: 'imageView', generatedImage: true, toolCall,
        ...(turnId ? { turnId } : {}),
        ...(generatedImageRef ? { generatedImageRef: true } : {}),
      }
    }
  }
  const generatedImageRef = status === 'completed' && hasGeneratedImageReference(item, turnId)
  return {
    id, role: 'system', text: toolCall.name, messageType: 'imageGeneration', toolCall,
    ...(generatedImageRef ? { generatedImageRef: true } : {}),
  }
}

function normalizeSubAgentActivityKind(value: unknown): UiSubAgentActivity['kind'] | null {
  return value === 'started' || value === 'interacted' || value === 'interrupted' || value === 'completed'
    ? value
    : null
}

function displaySubAgentName(agentPath: string): string | null {
  const leaf = agentPath
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && part !== 'root')
    .at(-1)
    ?.replace(/[_-]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .toLowerCase()
  return leaf ? leaf[0].toUpperCase() + leaf.slice(1) : null
}

function displaySubAgentStatus(kind: UiSubAgentActivityKind): NonNullable<UiSubAgentActivity['displayStatus']> {
  const statuses: Record<UiSubAgentActivityKind, NonNullable<UiSubAgentActivity['displayStatus']>> = {
    started: 'active',
    interacted: 'updated',
    interrupted: 'interrupted',
    completed: 'completed',
  }
  return statuses[kind]
}

function normalizeSubAgentActivity(item: ThreadItem): UiSubAgentActivity | null {
  const raw = item as unknown as Record<string, unknown>
  const kind = normalizeSubAgentActivityKind(raw.kind)
  const agentThreadId = typeof raw.agentThreadId === 'string' ? raw.agentThreadId.trim() : ''
  const agentPath = typeof raw.agentPath === 'string' ? raw.agentPath.trim() : ''
  if (!kind || !agentThreadId) return null
  return {
    kind,
    agentThreadId,
    agentPath,
    displayName: displaySubAgentName(agentPath),
    displayStatus: displaySubAgentStatus(kind),
    isMessage: kind === 'interacted',
    model: typeof raw.model === 'string' ? raw.model : null,
    reasoningEffort: typeof raw.reasoningEffort === 'string' ? raw.reasoningEffort : null,
    startedAtMs: typeof raw.startedAtMs === 'number' && Number.isFinite(raw.startedAtMs) ? raw.startedAtMs : null,
    completedAtMs: typeof raw.completedAtMs === 'number' && Number.isFinite(raw.completedAtMs) ? raw.completedAtMs : null,
  }
}

function shortSubAgentId(threadId: string): string {
  const normalized = threadId.trim()
  if (normalized.length <= 16) return normalized
  return normalized.slice(0, 8) + '…' + normalized.slice(-5)
}

function displaySubAgentFallback(threadId: string): string {
  const shortId = shortSubAgentId(threadId)
  return shortId ? `Agent ${shortId}` : 'Agent'
}

/** Canonicalize agent ids before using them as map keys or rendering rows. */
function normalizeAgentThreadId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

type CollaborationEvent = {
  id: string
  topLevelId: string
  message: UiMessage
  toolCall: UiToolCallData
  hidden?: boolean
}

/** Older snapshots omitted action; infer it from the localized action name. */
function collaborationAction(toolCall: UiToolCallData): string {
  const action = toolCall.action?.trim()
  if (action) return action
  const name = toolCall.name.toLowerCase()
  if (name.includes('spawn') || name.includes('create')) return 'spawnAgent'
  if (name.includes('resume')) return 'resumeAgent'
  if (name.includes('close')) return 'closeAgent'
  if (name.includes('wait')) return 'wait'
  if (name.includes('send') || name.includes('message')) return 'sendInput'
  return ''
}

function isEmptyWait(toolCall: UiToolCallData): boolean {
  return collaborationAction(toolCall) === 'wait'
    && (toolCall.status === 'inProgress' || toolCall.status === 'completed')
    && receiverIds(toolCall).length === 0
}

function actionTracksAgent(action: string | undefined): boolean {
  return action === 'spawnAgent'
    || action === 'resumeAgent'
    || action === 'sendInput'
    || action === 'followupTask'
}

function receiverIds(toolCall: UiToolCallData): string[] {
  // `receiverThreadIds` and `agentsStates` are separate fields in the wire
  // item. The normalizer projects the latter into `agents`/`agentIds`, but
  // older snapshots can contain either shape. Match the official D(e) helper:
  // union every source, remove blanks/duplicates, then sort deterministically.
  return [...new Set([
    ...(toolCall.receiverThreadIds ?? []),
    ...(toolCall.agentIds ?? []),
    ...(toolCall.agents ?? []).map((agent) => agent.threadId),
  ]
    .map(normalizeAgentThreadId)
    .filter(Boolean))]
    .sort()
}

function legacyAgentStatus(status: UiCollabAgentStatus | null | undefined): UiSubAgentGroupStatus {
  if (status === 'running') return 'working'
  if (status === 'pendingInit') return 'waiting'
  if (status === 'errored') return 'failed'
  if (status === 'notFound') return 'unavailable'
  if (status === 'shutdown') return 'stopped'
  if (status === 'interrupted') return 'interrupted'
  if (status === 'unknown' || status == null) return 'waiting'
  return 'done'
}

function legacyActivityStatus(activity: UiSubAgentActivity): UiSubAgentGroupStatus {
  if (activity.kind === 'started') return 'working'
  if (activity.kind === 'interacted') return 'updated'
  if (activity.kind === 'interrupted') return 'interrupted'
  return 'done'
}

function officialAgentStatus(status: UiCollabAgentStatus | null | undefined): UiSubAgentGroupStatus | undefined {
  if (status === 'pendingInit' || status === 'running') return 'working'
  if (status === 'completed') return 'done'
  if (status === 'interrupted') return 'interrupted'
  if (status === 'errored') return 'failed'
  if (status === 'shutdown') return 'stopped'
  if (status === 'notFound') return 'unavailable'
  return undefined
}

function officialActivityStatus(activity: UiSubAgentActivity): UiSubAgentGroupStatus {
  if (activity.kind === 'started') return 'working'
  if (activity.kind === 'interacted') return 'updated'
  if (activity.kind === 'interrupted') return 'interrupted'
  return 'done'
}

function eventAgentRows(event: CollaborationEvent): UiSubAgentGroup[] {
  const activity = event.toolCall.subAgentActivity
  if (activity) {
    const threadId = normalizeAgentThreadId(activity.agentThreadId)
    if (!threadId) return []
    return [{
      threadId,
      displayName: activity.displayName ?? displaySubAgentName(activity.agentPath) ?? displaySubAgentFallback(threadId),
      agentPath: activity.agentPath,
      status: legacyActivityStatus(activity),
      activityKind: activity.kind,
      message: null,
      model: activity.model,
    }]
  }
  const states = new Map((event.toolCall.agents ?? []).flatMap((agent) => {
    const threadId = normalizeAgentThreadId(agent.threadId)
    return threadId ? [[threadId, agent] as const] : []
  }))
  const ids = receiverIds(event.toolCall)
  return ids.map((threadId) => ({
    threadId,
    displayName: displaySubAgentFallback(threadId),
    agentPath: null,
    status: legacyAgentStatus(states.get(threadId)?.status),
    message: states.get(threadId)?.message ?? null,
  }))
}

function eventRecord(
  event: CollaborationEvent,
  knownAgents: ReadonlyMap<string, UiSubAgentGroup>,
): NonNullable<UiToolCallData['collabEvents']>[number] {
  const rows = eventAgentRows(event).map((agent) => {
    const known = knownAgents.get(agent.threadId)
    return {
      ...agent,
      displayName: known?.displayName ?? agent.displayName,
      agentPath: known?.agentPath ?? agent.agentPath,
      ...(known?.model ? { model: known.model } : {}),
      ...(known?.agentRole ? { agentRole: known.agentRole } : {}),
    }
  })
  const { collabEvents: _collabEvents, turnSubagentStatuses: _statuses, ...call } = event.toolCall
  return {
    id: event.id,
    toolCall: {
      ...call,
      ...(rows.length > 0 ? { subagentGroup: rows } : {}),
    },
    ...(event.hidden ? { hidden: true } : {}),
  }
}

function officialTurnStatuses(events: readonly CollaborationEvent[]): Record<string, UiSubAgentGroupStatus> {
  const statuses = new Map<string, UiSubAgentGroupStatus>()
  for (const event of events) {
    const activity = event.toolCall.subAgentActivity
    if (activity) {
      const threadId = normalizeAgentThreadId(activity.agentThreadId)
      if (!threadId) continue
      const status = officialActivityStatus(activity)
      if (status !== 'updated' || !statuses.has(threadId)) {
        statuses.set(threadId, status)
      }
      continue
    }
    if (event.toolCall.status === 'completed' && actionTracksAgent(collaborationAction(event.toolCall))) {
      for (const threadId of receiverIds(event.toolCall)) statuses.set(threadId, 'working')
    }
    for (const agent of event.toolCall.agents ?? []) {
      const threadId = normalizeAgentThreadId(agent.threadId)
      if (!threadId) continue
      const mapped = officialAgentStatus(agent.status)
      if (!mapped) continue
      const previous = statuses.get(threadId)
      if (collaborationAction(event.toolCall) === 'closeAgent' && agent.status === 'notFound'
        && previous && ['done', 'interrupted', 'failed', 'stopped'].includes(previous)) {
        continue
      }
      statuses.set(threadId, mapped)
    }
  }
  return Object.fromEntries(statuses)
}

function aggregateAgentRows(events: readonly CollaborationEvent[]): UiSubAgentGroup[] {
  const statuses = officialTurnStatuses(events)
  const names = new Map<string, string>()
  const paths = new Map<string, string>()
  const messagesByAgent = new Map<string, string | null>()
  const kinds = new Map<string, UiSubAgentActivityKind>()
  const models = new Map<string, string | null>()
  const order: string[] = []
  const add = (threadId: string) => {
    const normalized = normalizeAgentThreadId(threadId)
    if (normalized && !order.includes(normalized)) order.push(normalized)
  }

  for (const event of events) {
    const activity = event.toolCall.subAgentActivity
    if (activity) {
      const threadId = normalizeAgentThreadId(activity.agentThreadId)
      if (!threadId) continue
      add(threadId)
      const name = activity.displayName ?? displaySubAgentName(activity.agentPath)
      if (name) names.set(threadId, name)
      paths.set(threadId, activity.agentPath)
      kinds.set(threadId, activity.kind)
      if (activity.model) models.set(threadId, activity.model)
      continue
    }
    for (const threadId of receiverIds(event.toolCall)) add(threadId)
    for (const agent of event.toolCall.agents ?? []) {
      const threadId = normalizeAgentThreadId(agent.threadId)
      if (threadId && agent.message != null) messagesByAgent.set(threadId, agent.message)
    }
    if (collaborationAction(event.toolCall) === 'spawnAgent' && event.toolCall.model) {
      for (const threadId of receiverIds(event.toolCall)) models.set(threadId, event.toolCall.model)
    }
  }

  return order.map((threadId) => ({
    threadId,
    displayName: names.get(threadId) ?? displaySubAgentFallback(threadId),
    agentPath: paths.get(threadId) ?? null,
    status: statuses[threadId] ?? 'updated',
    ...(kinds.has(threadId) ? { activityKind: kinds.get(threadId) } : {}),
    message: messagesByAgent.get(threadId) ?? null,
    ...(models.has(threadId) ? { model: models.get(threadId) ?? null } : {}),
  }))
}

function splitsCollaborationScope(message: UiMessage): boolean {
  const type = message.messageType ?? ''
  // These are the transcript boundaries used by Codex's subagent projection.
  // Ordinary tool activity and inspected images keep the current scope. A plan
  // item is a proposed plan; todo-list progress is not a transcript boundary.
  if (isImageGeneration(message) || message.role === 'user') return true
  if (type === 'reasoning' || type === 'reasoning.live' || type === 'imageView' || type === 'todoList') return false
  if (message.role === 'assistant' && (!type || type === 'agentMessage' || type === 'agentMessage.live')) return true
  return type === 'plan' || type === 'worked' || type === 'historyGap'
    || type === 'contextCompaction' || type === 'mcpServerElicitation'
    || type === 'userInputResponse' || type === 'modelChanged'
    || type === 'systemError' || type === 'streamError'
    || type === 'permissionRequest' || type === 'turnDiff'
}

/**
 * Project related agent actions and lifecycle notifications into scoped
 * disclosures. A visible transcript message opens a new scope for subsequent
 * actions; lifecycle updates remain with the action that assigned that agent.
 * Lifecycle-only scopes also get a disclosure, including TUI-created agents
 * whose spawn action is absent from the app-server snapshot. Existing groups
 * are expanded first so applying the projection again is safe.
 */
export function groupCollaborationMessages(messages: UiMessage[], parentThreadId?: string | null): UiMessage[] {
  // Normalization appends terminal rows to this projection, but ordinary
  // transcripts already arrive in their owning mutable projection array.
  // Keep that identity when no collaboration grouping is needed.
  if (!messages.some(message => message.toolCall?.kind === 'collab')) return messages

  const scopes = new Map<string, CollaborationEvent[]>()
  const scopeStateByTurn = new Map<string, {
    boundary: number
    actionScopes: Map<string, number>
    agentScopes: Map<string, number>
  }>()
  const normalizedParentThreadId = parentThreadId?.trim() ?? ''
  const topLevelCollabIds = new Set<string>()

  for (const [sourceIndex, message] of messages.entries()) {
    const turnKey = activityTurnKey(message)
    if (!turnKey) continue
    let scopeState = scopeStateByTurn.get(turnKey)
    if (!scopeState) {
      scopeState = { boundary: sourceIndex, actionScopes: new Map(), agentScopes: new Map() }
      scopeStateByTurn.set(turnKey, scopeState)
    }
    if (message.toolCall?.kind !== 'collab') {
      if (splitsCollaborationScope(message)) scopeState.boundary = sourceIndex + 1
      if (message.messageType === 'historyGap') scopeState.agentScopes.clear()
      continue
    }
    const isAction = message.messageType === 'collabAgentToolCall'
    const activity = message.toolCall.subAgentActivity
    if (!isAction && !activity) continue
    if (activity && normalizedParentThreadId
      && normalizeAgentThreadId(activity.agentThreadId) === normalizedParentThreadId) continue
    const topLevelId = transcriptItemKey(message)
    topLevelCollabIds.add(topLevelId)
    const events: CollaborationEvent[] = []
    const embedded = message.toolCall.collabEvents
    if (embedded && embedded.length > 0) {
      if (!embedded.some((event) => event.id === message.id)) {
        const { collabEvents: _collabEvents, ...rootToolCall } = message.toolCall
        events.push({ id: message.id, topLevelId, message, toolCall: rootToolCall })
      }
      for (const nested of embedded) {
        // A previous normalization pass may have attached a child-thread's
        // parent activity before the current thread metadata was available.
        // Remove it when the parent id is now known, including nested events.
        if (normalizedParentThreadId
          && normalizeAgentThreadId(nested.toolCall.subAgentActivity?.agentThreadId) === normalizedParentThreadId) {
          continue
        }
        events.push({
          id: nested.id,
          topLevelId,
          message,
          toolCall: nested.toolCall,
          ...(nested.hidden ? { hidden: true } : {}),
        })
      }
    } else {
      events.push({ id: message.id, topLevelId, message, toolCall: message.toolCall })
    }
    for (const event of events) {
      const eventActivity = event.toolCall.subAgentActivity
      let scope: number
      if (eventActivity) {
        const agentId = normalizeAgentThreadId(eventActivity.agentThreadId)
        scope = scopeState.agentScopes.get(agentId) ?? scopeState.boundary
        scopeState.agentScopes.set(agentId, scope)
      } else {
        scope = scopeState.actionScopes.get(event.id) ?? scopeState.boundary
        scopeState.actionScopes.set(event.id, scope)
        if (actionTracksAgent(collaborationAction(event.toolCall))) {
          for (const agentId of receiverIds(event.toolCall)) {
            scopeState.agentScopes.set(agentId, Math.max(scope, scopeState.agentScopes.get(agentId) ?? scope))
          }
        }
      }
      const scopeKey = turnKey + '|scope:' + scope
      const scopedEvents = scopes.get(scopeKey) ?? []
      scopedEvents.push(event)
      scopes.set(scopeKey, scopedEvents)
    }
  }

  const rootByTopLevelId = new Map<string, UiMessage>()
  const hiddenTopLevelIds = new Set<string>()
  // Names and spawn models are identities shared by all scopes in a turn.
  // Their status remains scoped; a later action must not rewrite older work.
  const identitiesByTurn = new Map<string, Map<string, UiSubAgentGroup>>()
  const eventsByTurn = new Map<string, CollaborationEvent[]>()
  for (const scopedEvents of scopes.values()) {
    const turnKey = activityTurnKey(scopedEvents[0]!.message)
    eventsByTurn.set(turnKey, [...(eventsByTurn.get(turnKey) ?? []), ...scopedEvents])
  }
  for (const [turnKey, events] of eventsByTurn) {
    identitiesByTurn.set(turnKey, new Map(aggregateAgentRows(events).map((agent) => [agent.threadId, agent])))
  }

  for (const eventsWithDuplicates of scopes.values()) {
    const eventById = new Map<string, CollaborationEvent>()
    for (const event of eventsWithDuplicates) {
      if (isEmptyWait(event.toolCall)) {
        // A completed wait with no targets is omitted by the official
        // projection. When it came from an embedded event, only that nested
        // event disappears; hiding its top-level owner would remove the whole
        // agent disclosure.
        if (event.id === event.message.id) hiddenTopLevelIds.add(event.topLevelId)
        continue
      }
      const previous = eventById.get(event.id)
      if (previous && previous.topLevelId !== event.topLevelId) hiddenTopLevelIds.add(event.topLevelId)
      eventById.set(event.id, previous ? {
        ...event,
        topLevelId: previous.topLevelId,
        message: previous.message,
      } : event)
    }
    const events = [...eventById.values()]
    const actionEvents = events.filter((event) => !event.toolCall.subAgentActivity)
    const root = events[0]
    if (!root) continue
    const trackedAgentIds = new Set(actionEvents
      .filter((event) => actionTracksAgent(collaborationAction(event.toolCall)))
      .flatMap((event) => receiverIds(event.toolCall)))
    for (const event of events) {
      event.hidden = Boolean(event.toolCall.subAgentActivity
        && trackedAgentIds.has(event.toolCall.subAgentActivity.agentThreadId))
    }

    // Lifecycle records for a receiver already owned by a spawn/resume/input
    // action are bookkeeping and are hidden by the official projection. Keep
    // them in the status aggregation, but expose only visible nested actions in
    // the child disclosure.
    const identities = identitiesByTurn.get(activityTurnKey(root.message))
    const aggregateRows = aggregateAgentRows(events).map((agent) => {
      const identity = identities?.get(agent.threadId)
      return {
        ...agent,
        displayName: identity?.displayName ?? agent.displayName,
        agentPath: identity?.agentPath ?? agent.agentPath,
        ...(identity?.model ? { model: identity.model } : {}),
        ...(identity?.agentRole ? { agentRole: identity.agentRole } : {}),
      }
    })
    const knownAgents = new Map(aggregateRows.map((agent) => [agent.threadId, agent]))
    const { collabEvents: _collabEvents, ...rootSourceCall } = root.toolCall
    const rootCall: UiToolCallData = {
      ...rootSourceCall,
      subagentGroup: aggregateRows,
      turnSubagentStatuses: officialTurnStatuses(events),
      // Include the root first. ThreadToolCallCard renders this array as the
      // nested action disclosure, so omitting it would make the first action
      // disappear when a turn has a second multi-agent action.
      collabEvents: events.map((event) => eventRecord(event, knownAgents)),
    }
    rootByTopLevelId.set(root.topLevelId, {
      ...root.message,
      text: rootCall.name,
      toolCall: rootCall,
    })
    hiddenTopLevelIds.delete(root.topLevelId)
    for (const event of events) {
      if (event.topLevelId !== root.topLevelId) hiddenTopLevelIds.add(event.topLevelId)
    }
  }

  const emittedIds = new Set<string>()
  return messages.flatMap((message) => {
    if (message.toolCall?.kind !== 'collab') return [message]
    const key = transcriptItemKey(message)
    if (!topLevelCollabIds.has(key)) return [message]
    if (hiddenTopLevelIds.has(key)) return []
    const root = rootByTopLevelId.get(key)
    if (root) {
      if (emittedIds.has(key)) return []
      emittedIds.add(key)
    }
    return root ? [root] : [message]
  })
}

function toIsoTimestamp(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    const parsed = Date.parse(trimmed)
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const milliseconds = value > 10_000_000_000 ? value : value * 1000
    return new Date(milliseconds).toISOString()
  }
  return undefined
}

function readUuidV7Timestamp(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const match = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.exec(value.trim())
  if (!match) return undefined
  const timestamp = Number.parseInt(`${match[1]}${match[2]}`, 16)
  const earliestReasonableTimestamp = Date.UTC(2020, 0, 1)
  const latestReasonableTimestamp = Date.now() + 365 * 24 * 60 * 60 * 1000
  if (!Number.isFinite(timestamp) || timestamp < earliestReasonableTimestamp || timestamp > latestReasonableTimestamp) {
    return undefined
  }
  return new Date(timestamp).toISOString()
}

function readTimestampFromRecord(record: Record<string, unknown> | null | undefined): string | undefined {
  if (!record) return undefined
  return toIsoTimestamp(record.createdAt)
    ?? toIsoTimestamp(record.created_at)
    ?? toIsoTimestamp(record.timestamp)
    ?? toIsoTimestamp(record.time)
    ?? toIsoTimestamp(record.startedAt)
    ?? toIsoTimestamp(record.started_at)
    ?? toIsoTimestamp(record.completedAt)
    ?? toIsoTimestamp(record.completed_at)
    ?? toIsoTimestamp(record.updatedAt)
    ?? toIsoTimestamp(record.updated_at)
    ?? readUuidV7Timestamp(record.id)
}

export function readMessageSentAtIso(item: ThreadItem, turn?: Pick<Turn, 'id'>): string | undefined {
  return readTimestampFromRecord(item as unknown as Record<string, unknown>)
    ?? readTimestampFromRecord(turn as unknown as Record<string, unknown>)
}

function userImageReference(
  block: Record<string, unknown>, offset: number, itemId: string, turnId?: string,
): UiImageRef | null {
  if (block.type !== 'image' || !turnId?.trim() || typeof itemId !== 'string' || !itemId.trim()) return null
  // The app-server counts all content blocks. A bridge-filtered message may
  // have had private blocks removed before this image.
  const index = block.imageContentIndex === undefined ? offset : block.imageContentIndex
  if (typeof index !== 'number' || !Number.isInteger(index) || index < offset || index > 0xffffffff) return null
  if ('imageRef' in block) {
    const ref = block.imageRef as Record<string, unknown> | null
    if (ref?.turnId !== turnId || ref.itemId !== itemId || ref.index !== index) return null
    if (ref.sourceKey == null) return { index }
    if (typeof ref.sourceKey !== 'string' || !ref.sourceKey.trim()) return null
    return { index, sourceKey: ref.sourceKey }
  }
  return typeof block.fileId === 'string' && block.fileId.trim() ? { index, fileId: block.fileId } : null
}

function parseUserMessageContent(item: {
  id: string
  turnId?: unknown
  content?: UserInput[]
  images?: unknown
  local_images?: unknown
  localImages?: unknown
}, turnId?: string): {
  text: string
  images: UiMessageImage[]
  skills: Array<{ name: string; path: string }>
  fileAttachments: UiFileAttachment[]
  rawBlocks: UiMessage[]
} {
  const content = Array.isArray(item.content) ? item.content : []
  const textChunks: string[] = []
  const images: UiMessageImage[] = []
  const skills: Array<{ name: string; path: string }> = []
  const rawBlocks: UiMessage[] = []

  for (const [index, input] of content.entries()) {
    const block = input as Record<string, unknown>
    if (!block || block.hidden === true) continue
    if (block.type === 'image' || block.type === 'input_image' || block.type === 'localImage' || block.type === 'local_image') {
      const source = [block.url, block.image_url, block.path].find((value): value is string => typeof value === 'string' && !!value.trim())
      if (source) images.push(toRenderableImageUrl(source))
      else if (item.turnId == null || item.turnId === turnId) {
        const ref = userImageReference(block, index, item.id, turnId)
        if (ref) images.push(ref)
      }
      continue
    }
    if (block.type === 'text' && typeof block.text === 'string' && block.text.length > 0) {
      textChunks.push(block.text)
    }
    if (block.type === 'skill') {
      const name = typeof block.name === 'string' ? block.name.trim() : ''
      const path = typeof block.path === 'string' ? block.path.trim() : ''
      if (name && path) {
        skills.push({ name, path })
      }
    }

    if (block.type !== 'text' && block.type !== 'skill') {
      // An unknown input carrying an attachment reference must not display
      // the opaque identifier as a raw transcript entry.
      if (block.imageRef != null || block.fileId != null || block.sourceKey != null) continue
      rawBlocks.push({
        id: `${item.id}:user-content:${index}`,
        role: 'user',
        text: '',
        messageType: `userContent.${block.type}`,
        rawPayload: toRawPayload(block),
        isUnhandled: true,
      })
    }
  }

  // Explicit image blocks are positional, even when two URLs are identical.
  // Only deduplicate fallback metadata, which can repeat the same attachment.
  const hasImageContent = images.length > 0
  if (!hasImageContent) {
    for (const sources of [item.images, item.local_images ?? item.localImages]) {
      if (!Array.isArray(sources)) continue
      for (const source of sources) {
        if (typeof source === 'string' && source.trim()) images.push(toRenderableImageUrl(source))
      }
    }
  }

  const envelope = parseAttachmentEnvelope(textChunks[0] ?? '')
  if (envelope) textChunks[0] = envelope.request
  const attachments = envelope?.attachments ?? []
  if (images.length === 0) {
    for (const file of attachments) {
      if (isUploadedImage(file)) images.push(toRenderableImageUrl(file.path))
    }
  }
  const imagePaths = new Set<string>()
  let hasInlineImage = false
  for (const image of images) {
    if (typeof image !== 'string' || image.startsWith('data:image/')) {
      hasInlineImage = true
      continue
    }
    if (!image.startsWith('/codex-local-image?')) continue
    const path = new URL(image, 'http://localhost').searchParams.get('path')
    if (!path) continue
    const normalized = normalizePathForComparison(normalizeFileUrlToPath(path))
    if (normalized.includes('/codes-inline-media/inline-image-')) hasInlineImage = true
    imagePaths.add(normalized)
  }
  const fileAttachments = attachments.filter(
    (file) => !(hasInlineImage && isUploadedImage(file))
      && !imagePaths.has(normalizePathForComparison(normalizeFileUrlToPath(file.path))),
  )

  return {
    text: textChunks.join('\n').trim(),
    images: !hasImageContent && images.length > 1 ? [...new Set(images)] : images,
    skills,
    fileAttachments,
    rawBlocks,
  }
}

function parsePlanText(value: string): UiPlanData | null {
  const normalized = value.replace(/\r\n/g, '\n').trim()
  if (!normalized) return null

  const lines = normalized.split('\n')
  const steps: UiPlanStep[] = []
  const explanationLines: string[] = []

  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) {
      if (steps.length === 0) explanationLines.push('')
      continue
    }

    const match = trimmed.match(/^[-*]\s+\[([ xX~>|-])\]\s+(.+)$/)
    if (match) {
      const marker = (match[1] ?? ' ').toLowerCase()
      const step = match[2]?.trim()
      if (!step) continue
      let status: UiPlanStep['status'] = 'pending'
      if (marker === 'x') status = 'completed'
      if (marker === '~' || marker === '>' || marker === '-') status = 'inProgress'
      steps.push({ step, status })
      continue
    }

    explanationLines.push(trimmed)
  }

  if (steps.length === 0) return null

  return {
    explanation: explanationLines.join('\n').trim() || undefined,
    steps,
  }
}

function inferAssistantFileChangeOperation(detailLines: string[]): UiFileChange['operation'] {
  const detailText = detailLines.join(' ').toLowerCase()
  if (
    detailText.includes('重命名') ||
    detailText.includes('移动') ||
    detailText.includes('rename') ||
    detailText.includes('renamed') ||
    detailText.includes('move') ||
    detailText.includes('moved')
  ) {
    return 'update'
  }
  if (
    detailText.includes('删除') ||
    detailText.includes('移除') ||
    detailText.includes('delete') ||
    detailText.includes('deleted') ||
    detailText.includes('remove') ||
    detailText.includes('removed')
  ) {
    return 'delete'
  }
  if (
    detailText.includes('新增') ||
    detailText.includes('添加') ||
    detailText.includes('增加') ||
    detailText.includes('add') ||
    detailText.includes('added') ||
    detailText.includes('create') ||
    detailText.includes('created')
  ) {
    return 'add'
  }
  return 'update'
}

function extractAssistantFilePath(value: string): string {
  const backtickMatch = value.match(/`([^`]+)`/u)
  if (backtickMatch?.[1]) {
    return backtickMatch[1].trim()
  }
  return value.replace(/^[-*]\s+/u, '').trim()
}

function looksLikeAssistantFilePath(value: string): boolean {
  return /[\\/]/u.test(value) || /[A-Za-z0-9_.-]+\.[A-Za-z0-9_.-]+$/u.test(value)
}

function extractAssistantFileChanges(value: string): UiFileChange[] {
  const lines = value.replace(/\r\n/g, '\n').split('\n')
  const headingIndex = lines.findIndex((line) => ASSISTANT_FILE_CHANGE_HEADING.test(line.trim()))
  if (headingIndex < 0) return []

  const collected: Array<{ path: string; details: string[] }> = []
  let current: { path: string; details: string[] } | null = null

  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    const line = lines[index]
    const trimmed = line.trim()
    if (!trimmed) {
      if (current) {
        collected.push(current)
        current = null
      }
      break
    }

    const bulletMatch = line.match(/^(\s*)[-*]\s+(.+)$/u)
    if (!bulletMatch) {
      if (current) {
        collected.push(current)
        current = null
      }
      break
    }

    const indent = bulletMatch[1]?.length ?? 0
    const bulletText = bulletMatch[2]?.trim() ?? ''
    if (indent <= 1) {
      if (current) {
        collected.push(current)
      }
      const path = extractAssistantFilePath(bulletText)
      current = looksLikeAssistantFilePath(path)
        ? { path, details: [] }
        : null
      continue
    }

    if (current && bulletText) {
      current.details.push(bulletText)
    }
  }

  if (current) {
    collected.push(current)
  }

  return collected.map((entry) => ({
    path: entry.path,
    operation: inferAssistantFileChangeOperation(entry.details),
    movedToPath: null,
    diff: '',
    addedLineCount: 0,
    removedLineCount: 0,
  }))
}

export function normalizeFileChangeStatus(value: unknown): UiFileChangeStatus {
  if (value === 'failed' || value === 'declined' || value === 'completed' || value === 'interrupted') return value
  return 'inProgress'
}

export function toUiFileChanges(changes: unknown): UiFileChange[] {
  const rows = Array.isArray(changes) ? changes : []
  const normalized: UiFileChange[] = []

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const change = row as Record<string, unknown>
    const path = typeof change.path === 'string' ? change.path : ''
    const diff = typeof change.diff === 'string' ? change.diff : ''
    const kind = change.kind as Record<string, unknown> | undefined
    const operationType = kind?.type
    if (!path || (operationType !== 'add' && operationType !== 'delete' && operationType !== 'update')) {
      continue
    }

    const movePath = kind?.move_path ?? kind?.movePath
    const movedToPath = operationType === 'update' && typeof movePath === 'string' ? movePath : null

    const counts = readDeferredDiff(change) ?? countFileChangeLines(diff, operationType)

    normalized.push({
      path,
      operation: operationType,
      movedToPath,
      diff,
      ...counts,
    })
  }

  return normalized
}

function normalizeWebSearch(item: Extract<ThreadItem, { type: 'webSearch' }>): UiToolCallData {
  const base = { kind: 'webSearch', status: 'completed' } as const
  const clean = (value: unknown) => typeof value === 'string' ? value.trim() : ''
  const { action } = item
  // The top-level query is a display fallback. On page actions it can repeat
  // the URL or pattern, and a real search term can itself be a URL.
  const fallback = clean(item.query)
  if (action?.type === 'openPage') {
    const address = clean(action.url)
    const url = address || fallback || undefined
    return { ...base, action: action.type, name: 'Open page', url, detail: url,
      ...(!address && fallback ? { implicitWebTarget: true as const } : {}) }
  }
  if (action?.type === 'findInPage') {
    const url = clean(action.url) || undefined
    const match = clean(action.pattern)
    const pattern = match || (fallback !== url ? fallback : '') || undefined
    const detail = [pattern, url].filter(Boolean).join('\n')
    return { ...base, action: action.type, name: 'Find in page', url, pattern, detail,
      ...(!match && pattern ? { implicitWebTarget: true as const } : {}) }
  }
  if (action && action.type !== 'search') {
    return { ...base, action: 'other', name: 'Web activity', detail: fallback }
  }

  const terms = Array.isArray(action?.queries) ? action.queries.map(clean).filter(Boolean) : []
  const queries = [...new Set([clean(action?.query), ...terms].filter(Boolean))]
  const implicitTarget = !queries.length && !!fallback
  if (implicitTarget) queries.push(fallback)
  return {
    ...base, action: 'search', name: 'Web search', query: queries[0], detail: queries.join('\n'),
    // Keep an explicit one-element list distinct from a sparse query-only update.
    ...(terms.length ? { queries } : {}),
    ...(action == null ? { implicitWebAction: true as const } : {}),
    ...(implicitTarget ? { implicitWebTarget: true as const } : {}),
  }
}

function toUiMessages(item: ThreadItem, turnId?: string): UiMessage[] {
  if (item.type === 'agentMessage') {
    const raw = item as unknown as Record<string, unknown>
    const phase = typeof raw.phase === 'string' && raw.phase.trim().length > 0 ? raw.phase.trim() : undefined
    return [
      {
        id: item.id,
        role: 'assistant',
        text: item.text,
        messageType: item.type,
        ...(phase ? { phase } : {}),
        ...(raw.delivery === 'async' ? { delivery: 'async' as const } : {}),
      },
    ]
  }

  if (item.type === 'userMessage') {
    const clientId = typeof item.clientId === 'string' ? item.clientId.trim() : ''
    const parsed = parseUserMessageContent(item, turnId)
    const automation = parseAutomationHeartbeat(parsed.text)
    const messages: UiMessage[] = []
    const hasRenderableUserContent = parsed.text.length > 0 || parsed.images.length > 0 || parsed.fileAttachments.length > 0 || parsed.skills.length > 0

    if (hasRenderableUserContent) {
      messages.push({
        id: item.id,
        ...(clientId ? { clientId } : {}),
        role: 'user',
        text: automation ? automation.instructions : parsed.text,
        images: parsed.images,
        skills: parsed.skills.length > 0 ? parsed.skills : undefined,
        fileAttachments: parsed.fileAttachments.length > 0 ? parsed.fileAttachments : undefined,
        messageType: item.type,
        ...(automation ? { automation } : {}),
      })
    }

    messages.push(...parsed.rawBlocks)
    if (messages.length === 0) {
      return []
    }

    return messages
  }

  const rawItem = item as unknown as Record<string, unknown>
  if (rawItem.type === 'imageGeneration' || rawItem.type === 'image_generation'
    || (item.type === 'imageView' && rawItem.generatedImage === true)) {
    return [imageGenerationMessage(item.id, rawItem, turnId)]
  }

  const generation = readToolImageGeneration(rawItem)
  if (generation) {
    const { status, images, text } = generation
    const toolCall: UiToolCallData = {
      kind: item.type === 'mcpToolCall' ? 'mcp' : 'generic', name: 'Image generation', status, output: text,
    }
    const base = { id: item.id, toolCall, ...(hasDeferredOutput(rawItem) ? { outputDeferred: true } : {}) }
    if (images.length) {
      return [{ ...base, role: 'assistant', text, messageType: 'imageView', generatedImage: true, images }]
    }
    if (status !== 'completed') {
      return [{ ...base, role: 'system', text, messageType: 'imageGeneration' }]
    }
    // Completing a tool is not proof of an image. Keep any text expandable,
    // and never use a function output's file_id as a thread image reference.
    return [{ ...base, role: 'system', text: toolCall.name, messageType: item.type }]
  }

  if (item.type === 'imageView') {
    const path = typeof item.path === 'string' ? item.path.trim() : ''
    if (!path) return []
    return [
      {
        id: item.id,
        role: 'assistant',
        text: '',
        images: [toLocalImageUrl(path)],
        messageType: 'imageView',
      },
    ]
  }

  if (item.type === 'reasoning') {
    // Reasoning is an internal model state. The Codex transcript keeps it out
    // of the message stream and renders only the live thinking indicator.
    // Keeping summary text here makes private chain-of-thought look like a
    // normal assistant response and also creates duplicate rows on resume.
    return []
  }


  if (item.type === 'plan') {
    const text = typeof item.text === 'string' ? item.text : ''
    return [
      {
        id: item.id,
        role: 'assistant',
        text,
        messageType: 'plan',
        plan: parsePlanText(text) ?? undefined,
      },
    ]
  }

  if (item.type === 'commandExecution') {
    const raw = item as Record<string, unknown>
    const outputDeferred = hasDeferredOutput(raw)
    const status = normalizeCommandStatus(raw.status)
    const cmd = typeof raw.command === 'string' ? raw.command : ''
    const cwd = typeof raw.cwd === 'string' ? raw.cwd : null
    const processId = typeof raw.processId === 'string' ? raw.processId : null
    const aggregatedOutput = typeof raw.aggregatedOutput === 'string' ? raw.aggregatedOutput : ''
    const exitCode = typeof raw.exitCode === 'number' ? raw.exitCode : null
    const durationMs = typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) ? Math.max(0, raw.durationMs) : null
    return [
      {
        id: item.id,
        role: 'system' as const,
        text: cmd,
        messageType: 'commandExecution',
        ...(outputDeferred ? { outputDeferred: true } : {}),
        commandExecution: {
          command: cmd, ...(typeof raw.source === 'string' ? { source: raw.source } : {}),
          actions: normalizeCommandActions(raw.commandActions), cwd, processId, status, aggregatedOutput, exitCode, durationMs,
        },
      },
    ]
  }

  if (item.type === 'fileChange') {
    if (!item.id) return []
    return [
      {
        id: item.id,
        role: 'system',
        text: '',
        messageType: 'fileChange',
        fileChangeStatus: normalizeFileChangeStatus(item.status),
        fileChanges: toUiFileChanges(item.changes),
      },
    ]
  }

  if (item.type === 'mcpToolCall') {
    const raw = item as unknown as Record<string, unknown>
    const outputDeferred = hasDeferredOutput(raw)
    const status = raw.status === 'failed' ? 'failed' : raw.status === 'completed' ? 'completed' : 'inProgress'
    const error = raw.error && typeof raw.error === 'object' ? (raw.error as Record<string, unknown>).message : ''
    const result = raw.result && typeof raw.result === 'object' ? raw.result as Record<string, unknown> : null
    const resultContent = Array.isArray(result?.content) && result.content.length
      ? result.content.map((part) => {
          if (typeof part === 'string') return part
          if (!part || typeof part !== 'object') return ''
          const value = part as Record<string, unknown>
          if (value.type === 'image') return ''
          if (typeof value.text === 'string') return value.text
          return outputDeferred ? '' : toRawPayload(part)
        }).filter(Boolean).join('\n')
      : result && !outputDeferred ? toRawPayload(result) : ''
    const output = typeof error === 'string' && error ? error : resultContent
    const server = typeof raw.server === 'string' ? raw.server : 'MCP'
    const tool = typeof raw.tool === 'string' ? raw.tool : 'tool'
    const toolCall: UiToolCallData = { kind: 'mcp', name: server + ' · ' + tool, status, detail: raw.arguments === undefined ? '' : 'Input: ' + toRawPayload(raw.arguments), output }
    return [{ id: item.id, role: 'system', text: toolCall.name, messageType: 'mcpToolCall', ...(outputDeferred ? { outputDeferred: true } : {}), toolCall }]
  }

  if (item.type === 'collabAgentToolCall') {
    const raw = item as unknown as Record<string, unknown>
    const status = raw.status === 'interrupted' ? 'interrupted'
      : raw.status === 'failed' ? 'failed' : raw.status === 'completed' ? 'completed' : 'inProgress'
    const toolName = typeof raw.tool === 'string' ? raw.tool : 'agent'
    const labels: Record<string, string> = { spawnAgent: 'Spawn agent', sendInput: 'Send input', resumeAgent: 'Resume agent', wait: 'Wait for agents', closeAgent: 'Close agent' }
    const agentIds = Array.isArray(raw.receiverThreadIds)
      ? raw.receiverThreadIds
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter(Boolean)
      : []
    const senderThreadId = typeof raw.senderThreadId === 'string' && raw.senderThreadId.trim().length > 0
      ? raw.senderThreadId.trim()
      : null
    const prompt = typeof raw.prompt === 'string' ? raw.prompt : ''
    const rawStates = raw.agentsStates && typeof raw.agentsStates === 'object'
      ? raw.agentsStates as Record<string, unknown>
      : {}
    const normalizedStates = new Map(
      Object.entries(rawStates)
        .map(([threadId, state]) => [threadId.trim(), state] as const)
        .filter(([threadId]) => threadId.length > 0),
    )
    const receiverIds = [...new Set([...agentIds, ...normalizedStates.keys()])].sort()
    const agents: UiCollabAgentState[] = receiverIds.map((threadId) => {
      const stateValue = normalizedStates.get(threadId)
      const state = stateValue && typeof stateValue === 'object' ? stateValue as Record<string, unknown> : {}
      const knownStatuses = ['pendingInit', 'running', 'completed', 'errored', 'shutdown', 'notFound', 'interrupted']
      const rawStatus = typeof state.status === 'string' ? state.status : ''
      const normalizedStatus: UiCollabAgentState['status'] = knownStatuses.includes(rawStatus)
        ? rawStatus as UiCollabAgentState['status']
        : 'unknown'
      return {
        threadId,
        status: normalizedStatus,
        message: typeof state.message === 'string' ? state.message : null,
      }
    })
    // The desktop renderer suppresses bookkeeping-only waits. They carry no
    // receiver or agent state and otherwise produce duplicate empty rows.
    if (toolName === 'wait' && (status === 'inProgress' || status === 'completed')
      && receiverIds.length === 0 && agents.length === 0) {
      return []
    }
    const toolCall: UiToolCallData = {
      kind: 'collab',
      name: labels[toolName] ?? toolName,
      action: toolName,
      model: typeof raw.model === 'string' ? raw.model : null,
      status,
      detail: prompt,
      senderThreadId,
      receiverThreadIds: [...new Set(agentIds)].sort(),
      agentIds: receiverIds,
      agents,
    }
    return [{ id: item.id, role: 'system', text: toolCall.name, messageType: 'collabAgentToolCall', rawPayload: toRawPayload(item), toolCall }]
  }

  if ((item as unknown as Record<string, unknown>).type === 'subAgentActivity') {
    const activity = normalizeSubAgentActivity(item)
    if (!activity) return []
    const isCompleted = activity.completedAtMs !== null || activity.kind === 'completed' || activity.kind === 'interrupted'
    const status = isCompleted ? 'completed' : 'inProgress'
    const agentStatus: UiCollabAgentState['status'] = activity.kind === 'interrupted'
      ? 'shutdown'
      : isCompleted ? 'completed' : 'running'
    const toolCall: UiToolCallData = {
      kind: 'collab',
      name: 'Sub-agent ' + activity.kind,
      status,
      detail: '',
      agentIds: [activity.agentThreadId],
      agents: [{ threadId: activity.agentThreadId, status: agentStatus, message: activity.agentPath }],
      subAgentActivity: activity,
    }
    return [{
      id: item.id,
      role: 'system',
      text: toolCall.name,
      messageType: 'subAgentActivity',
      rawPayload: toRawPayload(item),
      toolCall,
    }]
  }

  if (rawItem.type === 'turnDiff') {
    if (typeof rawItem.diff !== 'string') return []
    return [{ id: item.id, role: 'system', text: '', messageType: 'turnDiff', fileChanges: parseTurnDiff(rawItem.diff, rawItem.fileChanges) }]
  }

  if (rawItem.type === 'dynamicToolCall') {
    const outputDeferred = hasDeferredOutput(rawItem)
    const status = rawItem.status === 'failed' ? 'failed' : rawItem.status === 'completed' ? 'completed' : 'inProgress'
    const namespace = typeof rawItem.namespace === 'string' ? rawItem.namespace.trim() : ''
    const tool = typeof rawItem.tool === 'string' ? rawItem.tool.trim() : 'Dynamic tool'
    const name = namespace ? `${namespace} · ${tool}` : tool
    const detail = rawItem.arguments === undefined ? '' : `Input: ${toRawPayload(rawItem.arguments)}`
    const contentItems = Array.isArray(rawItem.contentItems) ? rawItem.contentItems : []
    const output = contentItems.map((content) => {
      if (!content || typeof content !== 'object') return ''
      const record = content as Record<string, unknown>
      if (typeof record.text === 'string') return record.text
      if (typeof record.imageUrl === 'string') return /^data:image\//iu.test(record.imageUrl.trimStart()) ? '' : record.imageUrl
      if (typeof record.audioUrl === 'string') return record.audioUrl
      return outputDeferred ? '' : toRawPayload(content)
    }).filter(Boolean).join('\n')
    const toolCall: UiToolCallData = { kind: 'generic', name, status, detail, output }
    return [{ id: item.id, role: 'system', text: name, messageType: 'dynamicToolCall', ...(outputDeferred ? { outputDeferred: true } : {}), toolCall }]
  }

  if (rawItem.type === 'functionCallOutput') {
    const outputDeferred = hasDeferredOutput(rawItem)
    const namespace = typeof rawItem.namespace === 'string' ? rawItem.namespace.trim() : ''
    const functionName = typeof rawItem.name === 'string' ? rawItem.name.trim() : 'Function output'
    const name = namespace ? `${namespace} · ${functionName}` : functionName
    const outputValue = rawItem.output
    const output = typeof outputValue === 'string'
      ? outputValue
      : Array.isArray(outputValue)
        ? outputValue.map((content) => {
            if (!content || typeof content !== 'object') return ''
            const record = content as Record<string, unknown>
            if (typeof record.text === 'string') return record.text
            if (typeof record.image_url === 'string') return /^data:image\//iu.test(record.image_url.trimStart()) ? '' : record.image_url
            if (record.type === 'input_image') return ''
            if (typeof record.audio_url === 'string') return record.audio_url
            return outputDeferred ? '' : toRawPayload(content)
          }).filter(Boolean).join('\n')
        : outputDeferred ? '' : toRawPayload(outputValue)
    const toolCall: UiToolCallData = { kind: 'generic', name, status: 'completed', output }
    return [{ id: item.id, role: 'system', text: name, messageType: 'functionCallOutput', ...(outputDeferred ? { outputDeferred: true } : {}), toolCall }]
  }

  if (rawItem.type === 'hookPrompt') {
    const fragments = Array.isArray(rawItem.fragments) ? rawItem.fragments : []
    const detail = fragments.map((fragment) => {
      if (!fragment || typeof fragment !== 'object') return ''
      return typeof (fragment as Record<string, unknown>).text === 'string'
        ? (fragment as Record<string, unknown>).text as string
        : toRawPayload(fragment)
    }).filter(Boolean).join('\n\n')
    const toolCall: UiToolCallData = { kind: 'generic', name: 'Hook prompt', status: 'completed', detail }
    return [{ id: item.id, role: 'system', text: toolCall.name, messageType: 'hookPrompt', rawPayload: toRawPayload(item), toolCall }]
  }

  if (rawItem.type === 'sleep') {
    const durationMs = typeof rawItem.durationMs === 'number' && Number.isFinite(rawItem.durationMs)
      ? Math.max(0, rawItem.durationMs)
      : null
    const startedAtMs = readTimestampMs(rawItem.startedAtMs ?? rawItem.startedAt ?? rawItem.started_at)
    const completedAtMs = readTimestampMs(rawItem.completedAtMs ?? rawItem.completedAt ?? rawItem.completed_at)
    const rawStatus = typeof rawItem.status === 'string' ? rawItem.status.toLowerCase() : ''
    const isComplete = completedAtMs !== null || ['completed', 'complete', 'failed', 'interrupted', 'aborted'].includes(rawStatus)
    const status: UiToolCallData['status'] = rawStatus === 'failed'
      ? 'failed'
      : rawStatus === 'interrupted' || rawStatus === 'aborted'
        ? 'interrupted'
        : isComplete ? 'completed' : 'inProgress'
    const detail = durationMs === null ? undefined : `Duration: ${formatTurnDuration(durationMs)}`
    const toolCall: UiToolCallData = { kind: 'generic', name: 'Sleep', status, detail }
    return [{
      id: item.id, role: 'system', text: toolCall.name, messageType: 'sleep',
      rawPayload: toRawPayload(item), toolCall, sleep: { startedAtMs, completedAtMs, durationMs },
    }]
  }

  if (item.type === 'webSearch') {
    const toolCall = normalizeWebSearch(item)
    return [{ id: item.id, role: 'system', text: toolCall.detail || toolCall.name, messageType: item.type, rawPayload: toRawPayload(item), toolCall }]
  }

  if (item.type === 'enteredReviewMode' || item.type === 'exitedReviewMode') {
    const raw = item as unknown as Record<string, unknown>
    const review = typeof raw.review === 'string' ? raw.review : ''
    const entering = item.type === 'enteredReviewMode'
    const toolCall: UiToolCallData = { kind: 'review', name: entering ? 'Review started' : 'Review finished', status: 'completed', detail: review }
    return [{ id: item.id, role: 'system', text: review, messageType: item.type, rawPayload: toRawPayload(item), toolCall }]
  }

  if (item.type === 'contextCompaction') {
    // Bridge snapshots can contain an unfinished compaction. Its only UI is
    // the live status line; it must never become a completed transcript row.
    if (rawItem.completedAtMs === null || rawItem.status === 'inProgress') return []
    const toolCall: UiToolCallData = { kind: 'contextCompaction', name: 'Context compacted', status: 'completed' }
    return [{ id: item.id, role: 'system', text: 'Context compacted', messageType: item.type, rawPayload: toRawPayload(item), toolCall }]
  }

  // Keep items introduced by newer app-server versions visible to the UI.
  // The item union is generated from the current schema, but the wire format
  // can contain a newer discriminator before this client is updated. Preserve
  // its complete payload so the conversation can render or export it instead
  // of silently dropping it.
  const itemType = typeof rawItem.type === 'string' && rawItem.type.trim().length > 0
    ? rawItem.type
    : 'unknown'
  return [{
    id: typeof rawItem.id === 'string' ? rawItem.id : '',
    role: 'system',
    text: '',
    messageType: itemType,
    rawPayload: toRawPayload(item),
    isUnhandled: true,
  }]
}

/** Normalize a single live app-server item with the same rules used for history. */
export function normalizeThreadItemV2(item: ThreadItem): UiMessage[] {
  return toUiMessages(item, 'turnId' in item && typeof item.turnId === 'string' ? item.turnId : undefined)
}

function normalizeCommandStatus(value: unknown): CommandExecutionData['status'] {
  if (value === 'completed' || value === 'failed' || value === 'declined' || value === 'interrupted') return value
  if (value === 'inProgress' || value === 'in_progress') return 'inProgress'
  return 'completed'
}

function pickThreadTitle(summary: Thread, preview: string): Pick<UiThread, 'title' | 'hasExplicitTitle'> {
  const rawSummary = summary as Record<string, unknown>
  for (const name of [rawSummary.name, rawSummary.title]) {
    if (typeof name === 'string' && name.trim()) return { title: name.trim(), hasExplicitTitle: true }
  }
  const rawSource = rawSummary.source && typeof rawSummary.source === 'object'
    ? rawSummary.source as Record<string, unknown>
    : null
  const rawSubAgentSource = rawSource?.subAgent && typeof rawSource.subAgent === 'object'
    ? rawSource.subAgent as Record<string, unknown>
    : null
  const spawn = rawSubAgentSource?.thread_spawn ?? rawSubAgentSource?.threadSpawn
  const rawSubAgent = spawn && typeof spawn === 'object' ? spawn as Record<string, unknown> : rawSubAgentSource
  const fallbacks = [
    preview,
    rawSummary.agentNickname,
    rawSubAgent?.agentNickname,
    rawSubAgent?.agent_nickname,
    rawSubAgent?.agentPath,
    rawSubAgent?.agent_path,
  ]
  for (const candidate of fallbacks) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return { title: candidate.trim() }
    }
  }
  return { title: 'Untitled thread' }
}

function isRunningStatus(value: unknown): boolean {
  const status = value && typeof value === 'object'
    ? (value as Record<string, unknown>).type
    : value
  return status === 'active' || status === 'running' || status === 'inProgress' || status === 'in_progress'
}

function isTurnInProgress(turn: Turn | null | undefined): boolean {
  return isRunningStatus(turn?.status)
}

function explicitActiveTurnId(thread: Record<string, unknown>): string {
  for (const value of [thread.activeTurnId, thread.active_turn_id]) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

const WORKED_MESSAGE_TYPE = 'worked'

function readFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function readTurnDurationMs(turn: Turn): number | null {
  const rawTurn = turn as unknown as Record<string, unknown>
  const durationMs = readFiniteNumber(rawTurn.durationMs)
  if (durationMs !== null && durationMs > 0) return durationMs

  const startedAtMs = readTimestampMs(rawTurn.startedAt)
  const completedAtMs = readTimestampMs(rawTurn.completedAt)
  return startedAtMs !== null && completedAtMs !== null && completedAtMs > startedAtMs
    ? completedAtMs - startedAtMs : null
}

function buildHistoricalWorkedMessage(turn: Turn, turnIndex: number, stopped = false): UiMessage {
  const turnId = turn.id?.trim() || undefined
  const durationMs = readTurnDurationMs(turn)
  return {
    id: 'turn-summary:' + (turnId ?? 'index:' + turnIndex),
    role: 'system',
    text: stopped
      ? durationMs === null ? 'You stopped' : `You stopped after ${formatTurnDuration(durationMs)}`
      : durationMs === null ? 'Worked' : `Worked for ${formatTurnDuration(durationMs)}`,
    messageType: WORKED_MESSAGE_TYPE,
    turnId,
    turnIndex,
  }
}

function insertHistoricalWorkedMessage(turn: Turn, turnIndex: number, messages: UiMessage[]): UiMessage[] {
  if (turn.status === 'interrupted') {
    if (messages.some((message) => message.messageType === WORKED_MESSAGE_TYPE)) return messages
    // A stopped turn may have no final answer. Keep its stop marker after the
    // last visible item so the user can distinguish an intentional stop from
    // a transcript that simply ended early.
    if (!messages.some((message) => message.role === 'assistant' || message.commandExecution || message.toolCall
      || message.fileChangeStatus || message.messageType === 'plan')) return messages
    return [...messages, buildHistoricalWorkedMessage(turn, turnIndex, true)]
  }
  if (turn.status !== 'completed') return messages
  if (messages.some((message) => message.messageType === WORKED_MESSAGE_TYPE)) return messages

  const finalAssistantIndex = findWorkedAnswerIndex(messages)
  if (finalAssistantIndex < 0) return messages

  const next = [...messages]
  next.splice(finalAssistantIndex, 0, buildHistoricalWorkedMessage(turn, turnIndex))
  return next
}

export function isThreadRunning(status: UiThreadRuntimeStatus | undefined): boolean {
  return status === 'working' || status === 'awaiting-approval' || status === 'awaiting-response'
}

export function normalizeThreadStatus(status: unknown): UiThreadRuntimeStatus | null {
  const record = status && typeof status === 'object' ? status as Record<string, unknown> : null
  const type = record?.type ?? status
  if (type === 'systemError') return 'error'
  if (type === 'notLoaded' || type === 'idle') return type
  if (!isRunningStatus(type)) return null
  const flags = Array.isArray(record?.activeFlags) ? record.activeFlags : []
  if (flags.includes('waitingOnUserInput')) return 'awaiting-response'
  if (flags.includes('waitingOnApproval')) return 'awaiting-approval'
  return 'working'
}

export function readThreadRuntimeStatus(summary: Thread): UiThreadRuntimeStatus {
  const raw = summary as Record<string, unknown>
  const runtime = normalizeThreadStatus(raw.status)
  // An external writer can already be active when history still ends with
  // the previous turn. A system error similarly beats a stale running turn.
  if (runtime && (runtime === 'error' || isThreadRunning(runtime))) return runtime
  const latest = Array.isArray(summary.turns) ? summary.turns.at(-1) : null
  const turnStatus = raw.turnStatus ?? latest?.status
  if (raw.inProgress === true || isRunningStatus(turnStatus)) return 'working'
  if (turnStatus === 'failed') return 'error'
  if (turnStatus === 'interrupted') return 'interrupted'
  if (runtime === 'notLoaded') return 'notLoaded'
  // thread/list omits turns. Only a loaded thread with an existing prompt,
  // or a confirmed successful turn, is ready. Empty threads remain unmarked.
  if (turnStatus === 'completed' || (runtime === 'idle' && summary.preview?.trim())) return 'ready'
  return 'idle'
}

export function readParentThreadId(summary: Thread): string {
  const rawSummary = summary as Record<string, unknown>
  const source = rawSummary.source && typeof rawSummary.source === 'object'
    ? rawSummary.source as Record<string, unknown>
    : null
  const subAgent = source?.subAgent && typeof source.subAgent === 'object'
    ? source.subAgent as Record<string, unknown>
    : null
  const spawn = subAgent?.thread_spawn ?? subAgent?.threadSpawn
  const threadSpawn = spawn && typeof spawn === 'object' ? spawn as Record<string, unknown> : subAgent
  // parentThreadId identifies a child agent. forkedFromId and attachedToThreadId
  // represent independent threads and must never open the agent panel.
  for (const field of [rawSummary.parentThreadId, threadSpawn?.parent_thread_id, threadSpawn?.parentThreadId]) {
    const id = normalizeAgentThreadId(field)
    if (id && id !== summary.id) return id
  }
  return ''
}

export { normalizeThreadReadState }

function toUiThread(summary: Thread, rawReadState: unknown): UiThread {
  const rawSummary = summary as Record<string, unknown>
  const path = normalizePathForUi(typeof rawSummary.path === 'string' ? rawSummary.path : '')
  const cwd = normalizePathForUi(typeof rawSummary.cwd === 'string' ? rawSummary.cwd : summary.cwd)
  const comparableCwd = normalizePathForComparison(cwd)
  const hasWorktree =
    rawSummary.isWorktree === true ||
    rawSummary.worktree === true ||
    rawSummary.worktreeId !== undefined ||
    rawSummary.worktreePath !== undefined ||
    comparableCwd.includes('/.codex/worktrees/') ||
    comparableCwd.includes('/.git/worktrees/')
  const parentThreadId = readParentThreadId(summary)
  const rawSection = rawSummary.section && typeof rawSummary.section === 'object'
    ? rawSummary.section as Record<string, unknown>
    : null
  const sectionId = typeof rawSection?.id === 'string' && rawSection.id.trim()
    ? rawSection.id.trim()
    : rawSummary.section === null ? null : undefined
  const runtimeStatus = readThreadRuntimeStatus(summary)
  const preview = attachmentPreview(summary.preview)
  const readState = normalizeThreadReadState(rawReadState)

  return {
    id: summary.id,
    ...pickThreadTitle(summary, preview),
    projectName: toHistoryProjectName(cwd),
    path,
    cwd,
    ...(sectionId !== undefined ? { sectionId } : {}),
    ...(parentThreadId ? { parentThreadId } : {}),
    hasWorktree,
    createdAtIso: toIso(summary.createdAt),
    updatedAtIso: toIso(summary.updatedAt),
    ...(typeof rawSummary.recencyAt === 'number' && Number.isFinite(rawSummary.recencyAt)
      ? { recencyAtIso: toIso(rawSummary.recencyAt) } : {}),
    preview,
    unread: Boolean(readState?.firstUnread),
    ...(readState ? { readState } : {}),
    runtimeStatus,
    ...(runtimeStatus === 'error' && normalizeThreadStatus(rawSummary.status) === 'error' ? { systemError: true } : {}),
    inProgress: isThreadRunning(runtimeStatus),
  }
}

export function normalizeThreadSummaryV2(payload: ThreadReadResponse): UiThread {
  return toUiThread(payload.thread, payload.readState)
}

export function normalizeThreadSummariesV2(payload: ThreadListResponse): UiThread[] {
  const readStates = Array.isArray(payload.readStates) ? null : payload.readStates
  return payload.data.map((summary) => {
    const thread = toUiThread(summary, readStates?.[summary.id])
    // An external writer can finish without loading this thread here. Its
    // explicit list outcome is a badge, not evidence that we own the writer.
    const raw = summary as Record<string, unknown>
    if (thread.runtimeStatus === 'notLoaded' && raw.turnStatus === 'completed'
      && !explicitActiveTurnId(raw) && !isTurnInProgress(summary.turns?.at(-1))) {
      thread.runtimeStatus = 'ready'
    }
    return thread
  })
}

function groupThreadsByProject(threads: UiThread[], sortMode: ThreadSortMode): UiProjectGroup[] {
  const projectNameByKey = new Map<string, string>()
  const grouped = new Map<string, UiThread[]>()
  for (const thread of threads) {
    const projectName = toHistoryProjectName(thread.cwd || thread.projectName)
    const key = normalizePathForComparison(projectName)
    const stableProjectName = projectNameByKey.get(key) ?? projectName
    projectNameByKey.set(key, stableProjectName)
    const nextThread = thread.projectName === stableProjectName ? thread : { ...thread, projectName: stableProjectName }
    const rows = grouped.get(key)
    if (rows) rows.push(nextThread)
    else grouped.set(key, [nextThread])
  }

  return Array.from(grouped.entries())
    .map(([key, projectThreads]) => ({
      projectName: projectNameByKey.get(key) ?? projectThreads[0]?.projectName ?? 'Projectless',
      threads: sortThreads(projectThreads, sortMode),
    }))
    .sort((a, b) => {
      const aLast = threadTimestamp(a.threads[0], sortMode)
      const bLast = threadTimestamp(b.threads[0], sortMode)
      return bLast - aLast
    })
}

export function normalizeThreadGroupsV2(payload: ThreadListResponse, sortMode: ThreadSortMode = 'updated'): UiProjectGroup[] {
  return groupThreadsByProject(normalizeThreadSummariesV2(payload), sortMode)
}

export function normalizeThreadMessagesV2(payload: ThreadReadResponse, baseTurnIndex = 0): UiMessage[] {
  const parentThreadId = readParentThreadId(payload.thread)
  const turns = Array.isArray(payload.thread.turns) ? payload.thread.turns : []
  const activeTurnId = readActiveTurnIdFromResponse(payload)
  const messages: UiMessage[] = []
  for (let turnOffset = 0; turnOffset < turns.length; turnOffset++) {
    const turnIndex = baseTurnIndex + turnOffset
    const turn = turns[turnOffset]
    const turnId = turn?.id?.trim() || undefined
    const items = Array.isArray(turn.items) ? turn.items : []
    const turnMessages: UiMessage[] = []
    for (const item of items) {
      if (item.type === 'contextCompaction' && turn.status !== 'completed'
        && typeof (item as Record<string, unknown>).completedAtMs !== 'number') continue
      if (item.type === 'reasoning') {
        const previous = turnMessages.at(-1)
        if (previous?.messageType === 'sleep' && previous.toolCall?.status === 'inProgress') {
          previous.toolCall.status = 'completed'
        }
      }
      const sentAtIso = readMessageSentAtIso(item, turn)
      for (let msg of toUiMessages(item, turnId)) {
        // Only the bridge's matching active turn can restore a live web row.
        // Ordinary web history does not carry a per-item status.
        if (msg.toolCall?.kind === 'webSearch' && turnId === activeTurnId && isTurnInProgress(turn)
          && (item as Record<string, unknown>).codesWebInProgress === true) msg.toolCall.status = 'inProgress'
        if (turn.status === 'interrupted' && turn.id !== activeTurnId) msg = interruptPendingWorkMessage(msg)
        if (msg.messageType === 'imageGeneration' && msg.toolCall?.status === 'inProgress'
          && turn.id !== activeTurnId) {
          if (turn.status === 'failed') msg.toolCall.status = 'failed'
          else if (turn.status === 'interrupted' || turn.status === 'completed') msg.toolCall.status = 'interrupted'
        }
        turnMessages.push({ ...msg, ...(sentAtIso ? { sentAtIso } : {}), turnId, turnIndex })
      }
    }
    const { diff: patch, fileChanges, codesRetryAttempts } = turn as Record<string, unknown>
    if (typeof patch === 'string') {
      turnMessages.push({
        id: (turnId ?? 'index:' + turnIndex) + ':diff',
        role: 'system', text: '', messageType: 'turnDiff', turnId, turnIndex,
        fileChanges: parseTurnDiff(patch, fileChanges),
      })
    }
    const groupedMessages = groupCollaborationMessages(turnMessages, parentThreadId)
    const turnError = normalizeTurnError((turn as unknown as Record<string, unknown>).error, {
      turnId,
      willRetry: false,
    })
    if (turnError && turn.status === 'failed') {
      groupedMessages.push(turnErrorMessage(turnError, turnIndex))
    }
    if (turnId && turnId !== activeTurnId && Array.isArray(codesRetryAttempts)
      && (turn.status === 'completed' || turn.status === 'failed' || turn.status === 'interrupted')) {
      insertRetryAttempts(groupedMessages, codesRetryAttempts, turnId, turnIndex, turn.status === 'completed')
    }
    // An external writer can still own a turn marked completed on a stale
    // page. Only a live final_answer can disclose its work until it settles.
    messages.push(...(turnId === activeTurnId ? groupedMessages : insertHistoricalWorkedMessage(turn, turnIndex, groupedMessages)))
  }
  return messages
}

export function readThreadInProgressFromResponse(payload: ThreadReadResponse): boolean {
  return isThreadRunning(readThreadRuntimeStatus(payload.thread))
}

export function readActiveTurnIdFromResponse(payload: ThreadReadResponse): string {
  if (!readThreadInProgressFromResponse(payload)) return ''
  const turns = Array.isArray(payload.thread.turns) ? payload.thread.turns : []
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index]
    if (isTurnInProgress(turn) && typeof turn.id === 'string' && turn.id.trim().length > 0) {
      return turn.id.trim()
    }
  }
  return explicitActiveTurnId(payload.thread)
}
