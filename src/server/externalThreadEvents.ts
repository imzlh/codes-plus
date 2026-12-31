import { constants, lstatSync, readdirSync, watch, type FSWatcher } from 'node:fs'
import { open } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { isKnownReasoningEffort } from '../reasoningEffort.js'

type Activity = {
  threadId: string
  turnId: string
  status: { type: 'active' | 'idle' | 'systemError' }
  activeTurnReasoningEffort?: string
  activeTurnStartedAtMs?: number
  newThread?: boolean
}

type TranscriptTurn = { turnId: string }
export type TranscriptDelta = {
  method: 'item/agentMessage/delta' | 'item/commandExecution/outputDelta' | 'item/mcpToolCall/progress'
  params: Record<string, unknown>
}
export type TranscriptEntry = string | TranscriptDelta
type TranscriptChange = { turn: TranscriptTurn; entries: Set<TranscriptEntry> }
type TranscriptChanges = TranscriptChange[]

type Rollout = {
  offset: number
  created: boolean
  childAgent?: boolean
  skippingLine?: boolean
  imagePrefix?: string
  stopped?: boolean
  reading?: boolean
  dirty?: boolean
  timer?: ReturnType<typeof setTimeout>
  activity?: Activity
  tailTurn?: TranscriptTurn
  localTurnId?: string
  lastSent?: string
  lastInputTurnId?: string
}

const rolloutName = /^rollout-(?:\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-)?([\w-]{1,128})\.jsonl$/u
const dateParts = [/^sessions$/u, /^\d{4}$/u, /^(?:0[1-9]|1[0-2])$/u, /^(?:0[1-9]|[12]\d|3[01])$/u]
const readLimit = 512 * 1024
const initialTailLimit = 4 * 1024 * 1024
const debounceMs = 120
const inputTurnLimit = 128
const contextInputKinds = new Set(['goal.internal_context', 'agents_md.instructions', 'environments.environment_context'])
const publicEvents = new Set([
  'user_message', 'agent_message', 'exec_command_begin', 'exec_command_end',
  'agent_message_delta', 'exec_command_output_delta', 'mcp_tool_call_progress',
  'mcp_tool_call_begin', 'mcp_tool_call_end', 'patch_apply_begin', 'patch_apply_end',
  'web_search_begin', 'web_search_end', 'image_generation_end',
  'collab_agent_spawn_begin', 'collab_agent_spawn_end', 'collab_agent_interaction_begin', 'collab_agent_interaction_end',
  'collab_waiting_begin', 'collab_waiting_end', 'collab_close_begin', 'collab_close_end', 'collab_resume_begin', 'collab_resume_end',
])
const publicItems = new Set([
  'UserMessage', 'AgentMessage', 'WebSearch', 'Plan', 'ContextCompaction', 'CommandExecution',
  'FileChange', 'McpToolCall', 'DynamicToolCall', 'CollabAgentToolCall', 'SubAgentActivity', 'FunctionCallOutput', 'ImageGeneration',
])
const publicResponses = new Set([
  'function_call', 'function_call_output', 'custom_tool_call', 'custom_tool_call_output',
  'local_shell_call', 'web_search_call', 'tool_search_call', 'tool_search_output',
  'image_generation_call', 'agent_message', 'context_compaction',
])

function startedAt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 10_000_000_000 ? value * 1000 : value
  if (typeof value !== 'string') return
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

function publicItemId(payload: Record<string, unknown>): string | undefined {
  const item = payload.item as Record<string, unknown> | undefined
  const id = item?.id ?? payload.item_id ?? payload.itemId ?? payload.call_id ?? payload.callId ?? payload.id
  return typeof id === 'string' && /^[\w-]{1,256}$/u.test(id) ? id : undefined
}

function publicDelta(payload: Record<string, unknown>, threadId: string, turnId: string, itemId: string): TranscriptDelta | undefined {
  const type = payload.type
  if (type === 'agent_message_delta' && typeof payload.delta === 'string' && payload.delta) {
    const phase = payload.phase
    return {
      method: 'item/agentMessage/delta',
      params: {
        threadId, turnId, itemId, delta: payload.delta,
        ...(phase === 'commentary' || phase === 'partial_answer' || phase === 'final_answer' ? { phase } : {}),
      },
    }
  }
  if (type === 'exec_command_output_delta' && typeof payload.delta === 'string' && payload.delta) {
    return { method: 'item/commandExecution/outputDelta', params: { threadId, turnId, itemId, delta: payload.delta } }
  }
  if (type === 'mcp_tool_call_progress' && typeof payload.message === 'string' && payload.message) {
    return { method: 'item/mcpToolCall/progress', params: { threadId, turnId, itemId, message: payload.message } }
  }
}

/** Classify only input metadata already present in the incremental read.
 * Native standalone agent_message is mail; event_msg agent_message is output. */
function isCompetingInput(type: string, payload: Record<string, any>): boolean {
  if (type === 'inter_agent_communication_metadata') return typeof payload.trigger_turn === 'boolean'
  if (type === 'inter_agent_communication') return true
  if (type === 'event_msg') {
    return payload.type === 'user_message'
      || (payload.type === 'item_started' || payload.type === 'item_completed') && payload.item?.type === 'UserMessage'
  }
  if (type !== 'response_item') return false
  const kinds = payload.internal_chat_message_metadata_passthrough?.content_item_kinds
  if (payload.type === 'agent_message'
    || Array.isArray(kinds) && kinds.some(kind => typeof kind === 'string' && kind.startsWith('multi_agent.'))) return true
  return payload.type === 'message' && payload.role === 'user'
    && (!Array.isArray(kinds) || !kinds.length || kinds.some(kind => !contextInputKinds.has(kind)))
}

function applyLines(
  raw: string,
  threadId: string,
  state: Rollout,
  historyBefore: number,
  atEnd: boolean,
  changed?: TranscriptChanges,
  inputTurns?: Set<string>,
  subscribedAt = 0,
): TranscriptChanges | undefined {
  const changes = changed ?? []
  const lines = raw.split('\n')
  for (const [index, line] of lines.entries()) {
    if (!/"(?:event_msg|turn_context|session_meta|response_item|inter_agent_communication(?:_metadata)?)"/u.test(line)) continue
    let row
    try { row = JSON.parse(line) } catch { continue }
    const payload = row?.payload
    // An oversized image was elided from the first line. Only accept a
    // public image block, then check ownership (which may follow its bytes).
    if (index === 0 && state.imagePrefix) {
      const item = payload?.type === 'item_completed' ? payload.item : payload
      if (!item || row.hidden || payload.hidden || item.hidden) continue
      const mcp = item.type === 'McpToolCall' || item.type === 'mcp_tool_call_end'
      const result = item.result?.Ok ?? item.result
      const blocks = mcp ? result?.content
        : item.type === 'DynamicToolCall' ? item.contentItems ?? item.content_items
        : item.type === 'FunctionCallOutput' || item.type === 'function_call_output' ? item.output : null
      const native = ['image_generation_call', 'image_generation_end', 'ImageGeneration'].includes(item.type)
      if (native ? item.result !== '' : !hasSkippedToolImage(blocks, mcp)) continue
    }
    if ((row?.thread_id != null && row.thread_id !== threadId) || (payload?.thread_id != null && payload.thread_id !== threadId)) continue
    if (row?.type === 'session_meta' && state.created && !state.activity) {
      const parent = payload?.parent_thread_id ?? payload?.source?.subagent?.thread_spawn?.parent_thread_id
      state.childAgent = typeof parent === 'string' && parent.trim() !== '' && parent !== threadId
      state.activity = { threadId, turnId: '', status: { type: 'idle' } }
    }
    const responseTurnId = row?.type === 'response_item' ? payload?.internal_chat_message_metadata_passthrough?.turn_id : undefined
    if (responseTurnId != null && payload?.turn_id != null && responseTurnId !== payload.turn_id) continue
    const turnId = payload?.turn_id ?? responseTurnId ?? state.activity?.turnId ?? state.tailTurn?.turnId
    if (typeof turnId !== 'string' || !/^[\w-]{1,128}$/u.test(turnId)) continue
    const lastLine = atEnd && index === lines.length - 1
    if (inputTurns && state.lastInputTurnId !== turnId) {
      const running = state.activity?.status.type === 'active' ? state.activity : state.tailTurn
      const timestamp = startedAt(row.timestamp)
      // An initial read can contain an old running turn. Undated prefill is
      // not evidence of new input; later appends and new rollouts are fresh.
      const fresh = timestamp === undefined ? !historyBefore : timestamp >= subscribedAt
      const display = payload?.moderation?.display ?? payload?.display
      const item = payload?.item
      if (running?.turnId === turnId && fresh && !row.hidden && !row.ephemeral
        && payload && typeof payload === 'object' && !Array.isArray(payload) && !payload.hidden && !payload.ephemeral
        && !item?.hidden && !item?.ephemeral && (display == null || display.mode === 'show')
        && (item?.thread_id == null || item.thread_id === threadId)
        && (item?.turn_id == null || item.turn_id === turnId) && isCompetingInput(row.type, payload)) {
        state.lastInputTurnId = turnId
        inputTurns.add(turnId)
        if (inputTurns.size > inputTurnLimit) inputTurns.delete(inputTurns.values().next().value!)
      }
    }
    if (row?.type === 'turn_context') {
      if (state.tailTurn && state.tailTurn.turnId !== turnId) state.tailTurn = { turnId }
      const effort = payload?.effort ?? payload?.collaboration_mode?.settings?.reasoning_effort
      if (state.activity?.turnId === turnId && state.activity.status.type === 'active' && isKnownReasoningEffort(effort)) {
        state.activity.activeTurnReasoningEffort = effort
      }
      continue
    }
    const publicEvent = row.type === 'event_msg' && (publicEvents.has(payload?.type)
      || (payload?.type === 'item_completed' && publicItems.has(payload.item?.type)))
    const publicResponse = row.type === 'response_item' && (publicResponses.has(payload?.type)
      || (payload?.type === 'message' && (payload.role === 'user' || payload.role === 'assistant')))
    if (publicEvent || publicResponse) {
      const current = state.activity?.status.type === 'active' ? state.activity : state.tailTurn
      if (!current || (current.turnId && current.turnId !== turnId)) continue
      const timestamp = startedAt(row.timestamp)
      if (!historyBefore || (timestamp !== undefined ? timestamp >= historyBefore : lastLine)) {
        const display = payload.moderation?.display ?? payload.display
        if (row.hidden || payload.hidden || payload.item?.hidden || (display != null && display.mode !== 'show')) continue
        if ((payload.item?.thread_id != null && payload.item.thread_id !== threadId)
          || (payload.item?.turn_id != null && payload.item.turn_id !== turnId)) continue
        const id = publicItemId(payload)
        const progress = publicEvent && (payload.type.endsWith('_delta') || payload.type === 'mcp_tool_call_progress')
        const delta = progress && id ? publicDelta(payload, threadId, turnId, id) : undefined
        if (progress && !delta) continue
        if (!current.turnId) current.turnId = turnId
        // A single append can span several read blocks and multiple turns.
        // Keep each contiguous turn block so an earlier turn's IDs or deltas
        // cannot be overwritten by a later task_started row. The same array is
        // passed across read blocks, preserving a turn that straddles chunks.
        const lastChange = changes.at(-1)
        if (lastChange?.turn !== current) changes.push({ turn: current, entries: new Set() })
        // Keep the first position for repeated IDs. A delta is already public
        // and ordered; it does not require a separate history read.
        if (delta || id) changes.at(-1)!.entries.add(delta ?? id!)
      }
      continue
    }
    if (row?.type !== 'event_msg') continue
    switch (payload?.type) {
      case 'task_started':
      case 'turn_started': {
        const time = startedAt(payload.started_at) ?? startedAt(row.timestamp)
        if (historyBefore && time && time < historyBefore - 6 * 60 * 60 * 1000) {
          if (!state.activity) state.tailTurn = { turnId }
          break
        }
        state.tailTurn = undefined
        if (state.activity?.turnId === turnId) break
        state.activity = { threadId, turnId, status: { type: 'active' } }
        if (time !== undefined) state.activity.activeTurnStartedAtMs = time
        break
      }
      case 'turn_aborted':
      case 'task_complete':
      case 'task_completed':
      case 'turn_complete':
      case 'task_failed':
      case 'turn_failed': {
        const running = state.activity?.status.type === 'active' ? state.activity : state.tailTurn
        if (running?.turnId && running.turnId !== turnId) break
        state.tailTurn = undefined
        const time = startedAt(row.timestamp) ?? startedAt(payload.completed_at)
        // Codex 0.179 records provider/model failures as `task_complete` with
        // an error object. Treat that terminal row as an error too; otherwise
        // the external watcher briefly reports an idle/ready turn until the
        // next history refresh corrects it.
        const failed = payload.type === 'task_failed' || payload.type === 'turn_failed'
          || payload.error != null
        const historical = historyBefore && (time !== undefined ? time < historyBefore - 1000 : !lastLine)
        state.activity = historical ? undefined
          : { threadId, turnId, status: { type: failed ? 'systemError' : 'idle' } }
        break
      }
    }
  }
  return changes.length ? changes : undefined
}

function hasSkippedToolImage(blocks: unknown, mcp: boolean): boolean {
  return Array.isArray(blocks) && blocks.some(block => {
    if (!block || block.hidden) return false
    if (mcp) return block.type === 'image' && block.data === '' && /^image\//iu.test(block.mimeType ?? block.mime_type)
    return (block.type === 'input_image' && block.image_url === '') || (block.type === 'inputImage' && block.imageUrl === '')
  })
}

function oversizedImagePrefix(buffer: Buffer, previous = ''): string | undefined {
  const openingQuote = buffer.lastIndexOf(34)
  if (openingQuote < 0) return
  // Earlier pictures can fill most of this block. Drop their encoded
  // values too, keeping at most 64 KiB of metadata across all appends.
  const before = buffer.toString('utf8', 0, openingQuote + 1)
  const prefix = previous + before.replace(/("(?:image_url|imageUrl|data)"\s*:\s*")(?:data:image\/[\w.+-]+;base64,)?[A-Za-z0-9+/=_-]+"/gu, '$1"')
  if (prefix.length > 64 * 1024) return
  const key = /"(result|image_url|imageUrl|data)"\s*:\s*"$/u.exec(prefix)?.[1]
  if (!key) return
  const value = buffer.toString('latin1', openingQuote + 1)
  if (key === 'image_url' || key === 'imageUrl') {
    if (!/^data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=_-]+$/iu.test(value)) return
  } else if (/[^A-Za-z0-9+/=_-]/u.test(value)) return
  return prefix
}

async function readChange(path: string, threadId: string, state: Rollout, subscribedAt: number, inputTurns?: Set<string>): Promise<TranscriptChanges | undefined> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size === state.offset) return
    if (info.size < state.offset) {
      state.activity = undefined
      state.tailTurn = undefined
      state.lastSent = undefined
      state.lastInputTurnId = undefined
      state.skippingLine = false
      state.imagePrefix = undefined
      state.offset = 0
    }
    const history = !state.offset && !state.created
    if (history && info.size > initialTailLimit) {
      state.offset = info.size - initialTailLimit - 1
      state.skippingLine = true
      state.tailTurn = { turnId: '' }
    }
    const buffer = Buffer.allocUnsafe(Math.min(info.size - state.offset, initialTailLimit))
    let changed: TranscriptChanges | undefined
    let buffered = 0
    while (!state.stopped && state.offset + buffered < info.size) {
      const length = Math.min(readLimit, buffer.length - buffered, info.size - state.offset - buffered)
      const { bytesRead } = await file.read(buffer, buffered, length, state.offset + buffered)
      if (!bytesRead) break
      const chunk = buffer.subarray(buffered, buffered + bytesRead)
      const end = chunk.lastIndexOf(10)
      if (state.skippingLine && state.imagePrefix) {
        const closingQuote = chunk.indexOf(34)
        if (/[^A-Za-z0-9+/=_-]/u.test(chunk.toString('latin1', 0, closingQuote < 0 ? bytesRead : closingQuote))) {
          state.imagePrefix = undefined
        } else if (closingQuote >= 0) {
          state.skippingLine = false
          state.offset += closingQuote
          continue
        }
      }
      if (end < 0) {
        buffered += bytesRead
        if (state.skippingLine || buffered === initialTailLimit) {
          if (!state.skippingLine) state.imagePrefix = oversizedImagePrefix(buffer, state.imagePrefix)
          state.skippingLine = true
          state.offset += buffered
          buffered = 0
        }
        continue
      }
      const first = state.skippingLine ? chunk.indexOf(10) + 1 : 0
      state.skippingLine = false
      state.offset += buffered + end + 1
      const raw = (state.imagePrefix ?? '') + buffer.toString('utf8', first, buffered + end)
      changed = applyLines(raw, threadId, state, history ? subscribedAt : 0, state.offset === info.size, changed, inputTurns, subscribedAt)
      state.imagePrefix = undefined
      buffered = chunk.copy(buffer, 0, end + 1)
    }
    return changed
  } finally {
    await file.close()
  }
}

export function watchExternalThreadEvents(
  codexHome: string,
  emit: (method: 'codes/thread/activity', params: Activity) => void,
  isLocalTurn?: (threadId: string, turnId: string) => boolean,
  onTranscriptChanged?: (threadId: string, turnId: string, entries: TranscriptEntry[]) => void,
  onInputReceived?: (threadId: string, turnId: string) => void,
): () => void {
  const watchers = new Map<string, FSWatcher>()
  const rollouts = new Map<string, Rollout>()
  const subscribedAt = Date.now()
  let disposed = false

  async function processChange(path: string, threadId: string, state: Rollout): Promise<void> {
    state.reading = true
    try {
      const inputTurns = onInputReceived ? new Set<string>() : undefined
      const changed = await readChange(path, threadId, state, subscribedAt, inputTurns)
      if (disposed || rollouts.get(path) !== state) return
      // Local turns suppress public transcript replay, but native mail still
      // changes their input ownership. Forward only IDs from this same read.
      for (const inputTurnId of inputTurns ?? []) {
        if (disposed) return
        onInputReceived?.(threadId, inputTurnId)
      }
      const activity = state.activity
      const current = activity ?? state.tailTurn
      if (disposed || !current || rollouts.get(path) !== state) return
      const { turnId } = current
      const key = activity && JSON.stringify(activity)
      const activityChanged = activity && key !== state.lastSent
      // A completion row replaces the activity object for the same turn. Keep
      // the old behavior of letting the final history read own that turn's
      // transcript, while still forwarding non-empty groups from earlier
      // turns in a single append before the current turn starts.
      const transcriptCallback = onTranscriptChanged
      const transcriptChanges = transcriptCallback
        ? changed?.filter((change) => change.turn === current || (change.turn.turnId !== current.turnId && change.entries.size > 0)) ?? []
        : []
      const transcriptChanged = transcriptChanges.length > 0
      if (!activityChanged && !transcriptChanged) return
      state.lastSent = key
      // Child agents update the open agent pane, but have no independent sidebar row.
      const newThread = state.created && !state.childAgent
      state.created = false
      const currentIsLocal = Boolean(turnId && turnId === state.localTurnId)
        || Boolean(turnId && isLocalTurn?.(threadId, turnId))
      if (currentIsLocal) state.localTurnId = turnId
      else if (activityChanged) {
        emit('codes/thread/activity', { ...activity, ...(newThread ? { newThread: true } : {}) })
      }
      if (transcriptChanged && !disposed) {
        for (const change of transcriptChanges) {
          const changedTurnId = change.turn.turnId
          const changedTurnIsLocal = Boolean(changedTurnId && changedTurnId === state.localTurnId)
            || Boolean(changedTurnId && isLocalTurn?.(threadId, changedTurnId))
          if (changedTurnIsLocal) {
            state.localTurnId = changedTurnId
            continue
          }
          if (transcriptCallback) transcriptCallback(threadId, changedTurnId, [...change.entries])
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') rollouts.delete(path)
    } finally {
      state.reading = false
      if (state.dirty && !disposed && rollouts.get(path) === state) schedule(path, threadId, false)
    }
  }

  function schedule(path: string, threadId: string, created: boolean): void {
    const state: Rollout = rollouts.get(path) ?? { offset: 0, created }
    rollouts.delete(path)
    rollouts.set(path, state)
    if (state.reading) {
      state.dirty = true
      return
    }
    if (state.timer) return
    state.timer = setTimeout(() => {
      state.timer = undefined
      state.dirty = false
      if (!disposed) void processChange(path, threadId, state)
    }, debounceMs)
    state.timer.unref?.()
    if (rollouts.size > 256) {
      for (const [oldPath, old] of rollouts) {
        if (old.reading || old.timer) continue
        rollouts.delete(oldPath)
        break
      }
    }
  }

  function detach(path: string): void {
    for (const [directory, watcher] of watchers) {
      if (directory !== path && !directory.startsWith(path + sep)) continue
      watchers.delete(directory)
      watcher.close()
    }
  }

  function attach(directory: string, level: number, created: boolean): void {
    if (disposed || watchers.has(directory)) return
    const pattern = dateParts[level]
    function observe(name: string, added: boolean): void {
      if (disposed) return
      if (!pattern) {
        const match = rolloutName.exec(name)
        if (match) schedule(join(directory, name), match[1], added)
        return
      }
      if (!pattern.test(name)) return
      const child = join(directory, name)
      if (watchers.has(child)) {
        try {
          if (lstatSync(child).isDirectory()) return
        } catch {
          detach(child)
          return
        }
        detach(child)
      }
      attach(child, level + 1, added)
    }
    try {
      if (!lstatSync(directory).isDirectory()) return
      const watcher = watch(directory, { persistent: false }, (event, filename) => {
        if (!filename) return
        observe(filename.toString(), event === 'rename')
      })
      watchers.set(directory, watcher)
      watcher.on('error', () => detach(directory))
      if (level === 0) observe('sessions', false)
      else if (pattern || created) {
        for (const name of readdirSync(directory)) observe(name, created)
      }
    } catch {
      detach(directory)
    }
  }

  if (codexHome.trim()) attach(resolve(codexHome), 0, false)
  return () => {
    disposed = true
    for (const state of rollouts.values()) {
      clearTimeout(state.timer)
      state.stopped = true
    }
    rollouts.clear()
    for (const watcher of watchers.values()) watcher.close()
    watchers.clear()
  }
}
