import { constants } from 'node:fs'
import { lstat, open, type FileHandle } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { isGoalRetryId } from '../types/goalRetryLinks.js'

const headerBytes = 64 * 1024
const windowBytes = 1024 * 1024
type Row = Record<string, unknown>

/** A local append boundary captured before the automatic Goal activation. */
export type NativeGoalRetryCheckpoint = Readonly<{
  path: string
  threadId: string
  device: number
  inode: number
  offset: number
}>

function row(value: unknown): Row | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined
}
function json(value: string): Row | undefined { try { return row(JSON.parse(value)) } catch { return } }
function visible(value: Row): boolean { return value.hidden !== true && value.ephemeral !== true }
function sameThread(value: Row, threadId: string): boolean {
  return visible(value) && (value.thread_id == null || value.thread_id === threadId)
}
function pathIsValid(path: string, threadId: string): boolean {
  return isAbsolute(path) && path.endsWith('.jsonl') && isGoalRetryId(threadId)
}

async function readBytes(handle: FileHandle, position: number, length: number): Promise<Buffer | undefined> {
  const buffer = Buffer.alloc(length)
  let offset = 0
  while (offset < length) {
    const read = await handle.read(buffer, offset, length - offset, position + offset)
    if (!read.bytesRead) return
    offset += read.bytesRead
  }
  return buffer
}

async function sessionMatches(handle: FileHandle, size: number, threadId: string): Promise<boolean> {
  const header = await readBytes(handle, 0, Math.min(size, headerBytes))
  const newline = header?.indexOf(10) ?? -1
  if (!header || newline < 0) return false
  const metadata = json(header.toString('utf8', 0, newline))
  const payload = row(metadata?.payload)
  return !!metadata && sameThread(metadata, threadId) && metadata.type === 'session_meta'
    && !!payload && sameThread(payload, threadId) && payload.id === threadId
}

async function openRollout(path: string): Promise<FileHandle | undefined> {
  const before = await lstat(path)
  if (!before.isFile() || before.isSymbolicLink()) return
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  const stat = await handle.stat()
  if (!stat.isFile() || stat.ino !== before.ino || stat.dev !== before.dev || !stat.size || !Number.isSafeInteger(stat.size)) {
    await handle.close()
    return
  }
  return handle
}

async function checkpointMatches(
  handle: FileHandle, path: string, threadId: string, size: number, device: number, inode: number,
  checkpoint: NativeGoalRetryCheckpoint,
): Promise<boolean> {
  return checkpoint.path === path && checkpoint.threadId === threadId
    && checkpoint.device === device && checkpoint.inode === inode
    && Number.isSafeInteger(checkpoint.offset) && checkpoint.offset >= 1 && checkpoint.offset < size
    && (await readBytes(handle, checkpoint.offset - 1, 1))?.[0] === 10
}

/** Capture once, before sending the native automatic GoalSet. No recurring I/O. */
export async function captureNativeGoalRetryCheckpoint(path: string, threadId: string): Promise<NativeGoalRetryCheckpoint | undefined> {
  if (!pathIsValid(path, threadId)) return
  let handle: FileHandle | undefined
  try {
    handle = await openRollout(path)
    if (!handle) return
    const stat = await handle.stat()
    if (!await sessionMatches(handle, stat.size, threadId) || (await readBytes(handle, stat.size - 1, 1))?.[0] !== 10) return
    const after = await handle.stat()
    if (after.size !== stat.size || after.ino !== stat.ino || after.dev !== stat.dev) return
    return Object.freeze({ path, threadId, device: stat.dev, inode: stat.ino, offset: stat.size })
  } catch { return } finally { await handle?.close().catch(() => {}) }
}

const metadataRows = new Set(['world_state', 'turn_context', 'token_usage_record', 'security_risk_score', 'dynamic_tools_updated'])
const contextEvents = new Set(['thread_goal_updated', 'thread_settings_applied', 'token_count', 'mcp_startup_update', 'mcp_startup_complete'])
const outputEvents = new Set([
  'error', 'warning', 'auth_recovery_started', 'auth_recovery_completed', 'guardian_warning',
  'model_reroute', 'model_verification', 'turn_moderation_metadata', 'safety_buffering',
  'agent_message', 'agent_reasoning', 'agent_reasoning_raw_content', 'agent_reasoning_section_break',
  'mcp_tool_call_begin', 'mcp_tool_call_progress', 'mcp_tool_call_end', 'web_search_begin', 'web_search_end',
  'image_generation_begin', 'image_generation_end', 'exec_command_begin', 'exec_command_output_delta',
  'exec_command_end', 'terminal_interaction', 'view_image_tool_call', 'stream_error',
  'patch_apply_begin', 'patch_apply_updated', 'patch_apply_end', 'turn_diff', 'plan_update',
  'raw_response_item', 'raw_response_completed', 'hook_started', 'hook_completed',
  'agent_message_content_delta', 'plan_delta', 'reasoning_content_delta', 'reasoning_raw_content_delta',
  'collab_agent_spawn_begin', 'collab_agent_spawn_end', 'collab_agent_interaction_begin',
  'collab_agent_interaction_end', 'collab_waiting_begin', 'collab_waiting_end', 'collab_close_begin',
  'collab_close_end', 'collab_resume_begin', 'collab_resume_end', 'sub_agent_activity',
])
const outputItems = new Set([
  'reasoning', 'local_shell_call', 'function_call', 'tool_search_call', 'function_call_output',
  'tool_search_output', 'custom_tool_call', 'custom_tool_call_output', 'web_search_call',
  'image_generation_call', 'configuration_update', 'additional_tools',
])
const publicTurnItems = new Set([
  'AgentMessage', 'Reasoning', 'Plan', 'CommandExecution', 'FileChange', 'McpToolCall', 'DynamicToolCall',
  'WebSearch', 'ImageView', 'ImageGeneration', 'agentMessage', 'reasoning', 'plan', 'commandExecution',
  'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'imageView', 'imageGeneration',
  'CollabAgentToolCall', 'SubAgentActivity', 'collabAgentToolCall', 'subAgentActivity',
])
const extensionTurnItems = new Set(['clock.sleep', 'image_gen.generation', 'web.search'])

function harness(value: Row | undefined): boolean { return value?.type === 'harness' && value.hook === false }

/** Inspect positional classifications only; never match or expose context text. */
function classifyMessage(value: Row, turnId: string): 'goal' | 'context' | 'output' | undefined {
  const metadata = row(value.internal_chat_message_metadata_passthrough)
  if (metadata?.turn_id != null && metadata.turn_id !== turnId) return
  if (value.type !== 'message') return
  const kinds = metadata?.content_item_kinds
  if (Array.isArray(kinds) && kinds.some(kind => typeof kind === 'string' && kind.startsWith('multi_agent.'))) return
  if (value.role === 'assistant') return 'output'
  if (value.role !== 'user' && value.role !== 'developer') return
  const content = value.content
  const sources = metadata?.content_item_metadata
  if (metadata?.turn_id !== turnId || !Array.isArray(content) || !content.length
    || !Array.isArray(kinds) || kinds.length !== content.length
    || !Array.isArray(sources) || sources.length !== content.length
    || content.some(part => row(part)?.type !== 'input_text')) return
  let goal = true
  for (let index = 0; index < content.length; index += 1) {
    const kind = kinds[index]
    const provenance = row(row(sources[index])?.provenance)
    if (value.role === 'user' && kind === 'goal.internal_context' && harness(provenance)) continue
    goal = false
    if (value.role === 'user') {
      if (kind === 'agents_md.instructions' && provenance?.type === 'agents_md') continue
      if (kind === 'environments.environment_context' && harness(provenance)) continue
      return
    }
    if (typeof kind !== 'string' || !/^[a-z][a-z0-9_.-]{0,127}$/u.test(kind)
      || kind.startsWith('user.') || kind.startsWith('goal.') || kind.startsWith('multi_agent.')
      || !provenance || !['developer_instructions', 'skills', 'agents_md', 'harness'].includes(String(provenance.type))
      || provenance.type === 'harness' && !harness(provenance)) return
  }
  // Native Goal continuation is a separate rendered fragment, not mixed input.
  if (kinds.includes('goal.internal_context') && !goal) return
  return goal ? 'goal' : 'context'
}

type CandidateState = { started: boolean; goal: boolean; output: boolean; completed: boolean }

function inspect(lines: string[], state: CandidateState, threadId: string, turnId: string, checkpointed: boolean): boolean {
  for (const line of lines) {
    // Later native auto-continuations cannot revoke this historical completion.
    if (state.completed) return true
    if (!line) continue
    const entry = json(line)
    const payload = row(entry?.payload)
    if (!entry || !payload || !sameThread(entry, threadId) || !sameThread(payload, threadId)) return false
    const type = payload.type
    if (entry.type === 'event_msg' && (type === 'task_started' || type === 'turn_started')) {
      if (state.started || (checkpointed && payload.turn_id !== turnId)) return false
      if (payload.turn_id !== turnId) continue
      const attribution = row(payload.turn_attribution)
      if (!attribution || attribution.turn_id !== turnId || attribution.turn_trigger !== 'goal'
        || payload.root_turn_id !== turnId || attribution.root_turn_id != null && attribution.root_turn_id !== turnId
        || attribution.parent_turn_id != null || attribution.initiating_agent_path != null
        || attribution.client_turn_id != null || payload.client_turn_id != null) return false
      state.started = true
      continue
    }
    if (!state.started) continue
    if (metadataRows.has(String(entry.type))) {
      if (payload.turn_id != null && payload.turn_id !== turnId) return false
      continue
    }
    if (entry.type === 'response_item') {
      const metadata = row(payload.internal_chat_message_metadata_passthrough)
      if (metadata?.turn_id != null && metadata.turn_id !== turnId) return false
      if (payload.type === 'message') {
        const classification = classifyMessage(payload, turnId)
        if (!classification) return false
        if (classification === 'goal') {
          if (state.goal || state.output) return false
          state.goal = true
        } else if (classification === 'output') {
          if (!state.goal) return false
          state.output = true
        }
      } else {
        if (!state.goal || !outputItems.has(String(payload.type))) return false
        state.output = true
      }
      continue
    }
    if (entry.type !== 'event_msg') return false
    if (payload.turn_id != null && payload.turn_id !== turnId || payload.client_turn_id != null) return false
    if (type === 'task_complete' || type === 'turn_complete') {
      if (!state.goal || payload.turn_id !== turnId || payload.root_turn_id != null && payload.root_turn_id !== turnId) return false
      state.completed = true
      continue
    }
    if (contextEvents.has(String(type))) continue
    if (!state.goal) return false
    if (type === 'item_started' || type === 'item_completed') {
      const item = row(payload.item)
      if (!item || !publicTurnItems.has(String(item.type))
        && !(item.type === 'Extension' && extensionTurnItems.has(String(item.kind)))) return false
    } else if (!outputEvents.has(String(type))) return false
    state.output = true
  }
  return true
}

/** Incremental startup-only use of the completed verifier's source grammar.
 * This parser retains classifications and an ID, never message contents. */
export function createNativeGoalRetryStartParser(threadId: string) {
  const state: CandidateState = { started: false, goal: false, output: false, completed: false }
  let turnId: string | undefined
  let invalid = !isGoalRetryId(threadId)
  return {
    append(lines: string[]): 'pending' | 'proven' | 'invalid' {
      if (invalid) return 'invalid'
      for (const line of lines) {
        if (!line) continue
        if (!turnId) {
          const entry = json(line)
          const payload = row(entry?.payload)
          if (!entry || !payload || !sameThread(entry, threadId) || !sameThread(payload, threadId)) {
            invalid = true; break
          }
          if (entry.type === 'event_msg' && (payload.type === 'task_started' || payload.type === 'turn_started')) {
            if (!isGoalRetryId(payload.turn_id)) { invalid = true; break }
            turnId = payload.turn_id
          } else {
            // Goal activation can append settings/accounting before its new
            // task, but ordinary input/mail cannot become that task's source.
            if (!metadataRows.has(String(entry.type))
              && !(entry.type === 'event_msg' && contextEvents.has(String(payload.type)))) invalid = true
            if (invalid) break
            continue
          }
        }
        if (!inspect([line], state, threadId, turnId, true) || state.completed) { invalid = true; break }
      }
      return invalid ? 'invalid' : state.goal ? 'proven' : 'pending'
    },
    turnId: () => turnId,
  }
}

/** Open once for an event-driven startup observer, including an empty append. */
export async function openNativeGoalRetryStartCheckpoint(checkpoint: NativeGoalRetryCheckpoint): Promise<FileHandle | undefined> {
  if (!checkpoint || !pathIsValid(checkpoint.path, checkpoint.threadId)
    || !Number.isSafeInteger(checkpoint.offset) || checkpoint.offset < 1) return
  let handle: FileHandle | undefined
  try {
    handle = await openRollout(checkpoint.path)
    if (!handle) return
    const stat = await handle.stat()
    if (stat.dev !== checkpoint.device || stat.ino !== checkpoint.inode || stat.size < checkpoint.offset
      || !await sessionMatches(handle, stat.size, checkpoint.threadId)
      || (await readBytes(handle, checkpoint.offset - 1, 1))?.[0] !== 10) {
      await handle.close(); return
    }
    return handle
  } catch { await handle?.close().catch(() => {}); return }
}

function completeLines(buffer: Buffer, discardFirst: boolean, discardLast: boolean): string[] | undefined {
  const lines = buffer.toString('utf8').split('\n')
  if (discardFirst) lines.shift()
  if (discardLast) lines.pop()
  else if (lines.pop() !== '') return
  return lines
}

/**
 * Temporary display evidence only. The caller supplies the pre-activation
 * checkpoint and separately verifies completion before storing a recovery link.
 * Ignore only an unfinished append; all complete startup rows use the same
 * source checks as the final verifier.
 */
export async function hasNativeGoalRetryStarted(
  path: string, threadId: string, turnId: string, checkpoint: NativeGoalRetryCheckpoint | undefined,
): Promise<boolean> {
  if (!checkpoint || !pathIsValid(path, threadId) || !isGoalRetryId(turnId)) return false
  let handle: FileHandle | undefined
  try {
    handle = await openRollout(path)
    if (!handle) return false
    const stat = await handle.stat()
    if (!await sessionMatches(handle, stat.size, threadId)
      || !await checkpointMatches(handle, path, threadId, stat.size, stat.dev, stat.ino, checkpoint)) return false
    const bytes = await readBytes(handle, checkpoint.offset, Math.min(windowBytes, stat.size - checkpoint.offset))
    const lines = bytes && completeLines(bytes, false, true)
    const state: CandidateState = { started: false, goal: false, output: false, completed: false }
    if (!lines || !inspect(lines, state, threadId, turnId, true)) return false
    const after = await handle.stat()
    return state.goal && after.ino === stat.ino && after.dev === stat.dev && after.size >= stat.size
  } catch { return false } finally { await handle?.close().catch(() => {}) }
}

/**
 * Verify native initial-input provenance after the observer sees completion.
 * A pre-activation checkpoint lets long tool turns use a bounded start and end
 * read. The intervening output is not replayed or transported. A missing source,
 * changed file, inherited mail trigger, or incomplete boundary keeps the error.
 */
export async function isNativeGoalRetryTurn(
  path: string, threadId: string, turnId: string, checkpoint?: NativeGoalRetryCheckpoint,
): Promise<boolean> {
  if (!pathIsValid(path, threadId) || !isGoalRetryId(turnId)) return false
  let handle: FileHandle | undefined
  try {
    handle = await openRollout(path)
    if (!handle) return false
    const stat = await handle.stat()
    if (!await sessionMatches(handle, stat.size, threadId)) return false
    if (checkpoint && !await checkpointMatches(handle, path, threadId, stat.size, stat.dev, stat.ino, checkpoint)) return false
    const start = checkpoint?.offset ?? Math.max(0, stat.size - windowBytes)
    const length = stat.size - start
    const state: CandidateState = { started: false, goal: false, output: false, completed: false }
    if (checkpoint && length > windowBytes * 2) {
      const prefix = await readBytes(handle, start, windowBytes)
      const tail = await readBytes(handle, stat.size - windowBytes, windowBytes)
      if (!prefix || !tail) return false
      const beginning = completeLines(prefix, false, true)
      const ending = completeLines(tail, true, false)
      if (!beginning || !ending || !inspect(beginning, state, threadId, turnId, true) || !state.goal) return false
      if (!state.completed && !inspect(ending, state, threadId, turnId, true)) return false
    } else {
      const bytes = await readBytes(handle, start, length)
      const lines = bytes && completeLines(bytes, !checkpoint && start > 0, false)
      if (!lines || !inspect(lines, state, threadId, turnId, !!checkpoint)) return false
    }
    const after = await handle.stat()
    return state.completed && after.ino === stat.ino && after.dev === stat.dev && after.size >= stat.size
  } catch { return false } finally { await handle?.close().catch(() => {}) }
}
