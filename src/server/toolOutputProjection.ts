import { isImageGenerationTool, readToolImageGeneration } from '../utils/toolImageGeneration.js'

const OUTPUT_PREVIEW_BYTES = 4 * 1024
const HISTORY_PREVIEW_BYTES = 64 * 1024
const MAX_OUTPUT_DELTAS = 32
const MAX_THREADS = 128
const MAX_TURNS_PER_THREAD = 8
const MAX_ITEMS_PER_TURN = 256

const outputFields: Record<string, readonly string[]> = {
  commandExecution: ['aggregatedOutput'],
  mcpToolCall: ['result', 'error'],
  dynamicToolCall: ['contentItems'],
  functionCallOutput: ['output'],
}

const deltaFields: Record<string, string> = {
  'item/commandExecution/outputDelta': 'delta',
  'item/commandExecution/terminalInteraction': 'stdin',
  'item/fileChange/outputDelta': 'delta',
  'item/mcpToolCall/progress': 'message',
}

type JsonObject = Record<string, unknown>
type Notification = { method: string; params: unknown }

// Keep bytes out of the JSON preview and its byte budget. A symbol survives
// object spreads when a captured live item is merged with a stale history row,
// but cannot be injected by app-server JSON or serialized to a browser.
const toolMedia = Symbol('toolMedia')
type ToolImageItem = JsonObject & { [toolMedia]?: { images: string[]; saved?: Promise<string[]> } }

const imageToolMetadata = [
  'server', 'namespace', 'tool', 'name', 'success', 'durationMs', 'startedAtMs', 'completedAtMs',
  'startedAt', 'completedAt', 'createdAt', 'timestamp', 'outputDeferred', 'hidden',
]

export function splitToolImages(raw: ToolImageItem, includeImages = true): ToolImageItem {
  if (raw[toolMedia]) return raw
  let item = raw
  if (Object.hasOwn(raw, 'generatedImageUrls')) {
    item = { ...raw }
    delete item.generatedImageUrls
  }
  if (!isImageGenerationTool(item)) return item
  // turn/completed repeats item/completed. Its item list is not displayed;
  // avoid validating and retaining a second copy of every image.
  const source = includeImages && item.hidden !== true ? item : { ...item, generatedImageUrls: [] }
  const { status, images, text } = readToolImageGeneration(source)!
  const next: ToolImageItem = { id: item.id, type: item.type, status }
  // A tool can duplicate a large image in its arguments, structuredContent
  // or other fields. Emit its identity, public timing and caption only.
  for (const key of imageToolMetadata) {
    const value = item[key]
    if (value === null || typeof value === 'number' || typeof value === 'boolean'
      || (typeof value === 'string' && value.length <= 256)) next[key] = value
  }
  // Null, rather than an empty array or result envelope, costs no caption
  // budget for a late completion received after its turn has already closed.
  if (item.type === 'dynamicToolCall') next.contentItems = text ? [{ type: 'inputText', text }] : null
  else if (item.type === 'functionCallOutput') next.output = text
  else next.result = text ? { content: [{ type: 'text', text }] } : null
  if (images.length) next[toolMedia] = { images }
  return next
}

export function hasToolImages(item: ToolImageItem | null): boolean {
  return !!item?.[toolMedia]
}

export async function resolveToolImages(item: ToolImageItem, save: (url: string) => Promise<string | null>): Promise<JsonObject> {
  const media = item[toolMedia]
  if (!media) return item
  if (!media.saved) {
    const images = media.images
    media.images = []
    media.saved = Promise.all(images.map(async url => {
      if (!/^data:/iu.test(url)) return url
      return save(url).catch(() => null)
    })).then(urls => urls.filter((url): url is string => !!url))
  }
  const generatedImageUrls = await media.saved
  const next: ToolImageItem = { ...item, generatedImageUrls }
  delete next[toolMedia]
  return next
}

function object(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : null
}

function string(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function jsonStringPrefix(value: string, limit: number): { end: number; bytes: number } {
  if (limit < 2) return { end: 0, bytes: 0 }
  let bytes = 2
  let end = 0
  while (end < value.length) {
    const code = value.charCodeAt(end)
    let size = 1
    let width = 1
    if (code === 34 || code === 92) size = 2
    else if (code < 32) size = code === 8 || code === 9 || code === 10 || code === 12 || code === 13 ? 2 : 6
    else if (code >= 0xd800 && code <= 0xdfff) {
      const low = value.charCodeAt(end + 1)
      if (code <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) {
        size = 4
        width = 2
      } else size = 6
    } else if (code >= 0x800) size = 3
    else if (code >= 0x80) size = 2
    if (bytes + size > limit) break
    bytes += size
    end += width
  }
  return { end, bytes }
}

function jsonSize(value: unknown, limit: number, depth = 0): number | null {
  if (depth > 16 || limit < 2) return null
  if (typeof value === 'string') {
    const prefix = jsonStringPrefix(value, limit)
    return prefix.end === value.length ? prefix.bytes : null
  }
  let bytes = 0
  if (Array.isArray(value)) {
    bytes = 2 + Math.max(0, value.length - 1)
    for (const entry of value) {
      const size = jsonSize(entry, limit - bytes, depth + 1)
      if (size === null) return null
      bytes += size
    }
  } else if (value !== null && typeof value === 'object') {
    bytes = 2
    const record = value as JsonObject
    let first = true
    for (const key in record) {
      if (!Object.hasOwn(record, key) || record[key] === undefined) continue
      bytes += first ? 1 : 2
      first = false
      const keySize = jsonSize(key, limit - bytes, depth + 1)
      if (keySize === null) return null
      bytes += keySize
      const size = jsonSize(record[key], limit - bytes, depth + 1)
      if (size === null) return null
      bytes += size
    }
  } else {
    bytes = value === false ? 5 : typeof value === 'number' && Number.isFinite(value) ? String(value).length : 4
  }
  return bytes <= limit ? bytes : null
}

function outputPrefix(value: string, end: number): string {
  return end === value.length ? value : Buffer.from(value.slice(0, end), 'utf16le').toString('utf16le')
}

function projectOutput(value: unknown, limit: number): { value: unknown; bytes: number; deferred: boolean } {
  if (typeof value === 'string') {
    const prefix = jsonStringPrefix(value, limit)
    return { value: outputPrefix(value, prefix.end), bytes: prefix.bytes, deferred: prefix.end !== value.length }
  }
  const size = jsonSize(value, limit)
  if (size !== null) return { value, bytes: size, deferred: false }
  return { value: Array.isArray(value) ? [] : null, bytes: 0, deferred: true }
}

function projectItem(value: unknown, limit: number, streamedOutputDeferred = false, summary = false, includeImages = true): { value: unknown; bytes: number; deferred: boolean } {
  const raw = object(value)
  const type = string(raw?.type)
  if (!raw || !Object.hasOwn(outputFields, type)) return { value, bytes: 0, deferred: false }
  const item = splitToolImages(raw, includeImages)
  let projected: JsonObject | null = null
  let bytes = 0
  let deferred = (streamedOutputDeferred && !hasToolImages(item)) || item.outputDeferred === true
  if (summary && ((type === 'commandExecution' && item.aggregatedOutput == null)
    || (type === 'mcpToolCall' && item.result == null && !hasToolImages(item)))) deferred = true
  for (const key of outputFields[type]) {
    const output = item[key]
    if (output == null || output === '') continue
    const preview = projectOutput(output, limit - bytes)
    bytes += preview.bytes
    if (!preview.deferred) continue
    deferred = true
    projected ??= { ...item }
    projected[key] = preview.value
  }
  if (deferred && item.outputDeferred !== true) {
    projected ??= { ...item }
    projected.outputDeferred = true
  }
  return { value: projected ?? item, bytes, deferred }
}

export function projectToolItem(value: unknown): unknown {
  return projectItem(value, OUTPUT_PREVIEW_BYTES).value
}

function mapTurnItems(value: unknown, project: (item: unknown) => unknown): unknown {
  const turn = object(value)
  if (!turn || !Array.isArray(turn.items)) return value
  let changed = false
  const items = turn.items.map((item) => {
    const next = project(item)
    changed ||= next !== item
    return next
  })
  return changed ? { ...turn, items } : value
}

export function projectTurnToolItems(value: unknown): unknown {
  const turn = object(value)
  const summary = turn?.itemsView === 'summary'
  return mapTurnItems(value, (item) => projectItem(item, OUTPUT_PREVIEW_BYTES, false, summary).value)
}

export function projectThreadToolItems(result: unknown): unknown {
  const response = object(result)
  const thread = object(response?.thread)
  if (!response || !thread || !Array.isArray(thread.turns)) return result
  return { ...response, thread: { ...thread, turns: thread.turns.map(projectTurnToolItems) } }
}

// An action without a command uses its parent. Avoid repeating a long inline
// script for every action, while keeping distinct subcommands and metadata.
export function compactCommandActions(item: JsonObject): JsonObject {
  if (item.type !== 'commandExecution' || !string(item.command) || !Array.isArray(item.commandActions)) return item
  const command = string(item.command)
  const embeddedCommand = unwrapShellCommand(command)
  let commandActions: unknown[] | undefined
  for (const [index, value] of item.commandActions.entries()) {
    const action = object(value)
    if (!action || typeof action.command !== 'string' || (action.command !== command && action.command !== embeddedCommand)) continue
    const { command: _actionCommand, ...rest } = action
    commandActions ??= item.commandActions.slice()
    commandActions[index] = rest
  }
  return commandActions ? { ...item, commandActions } : item
}

/**
 * Codex records the shell wrapper as the commandExecution command while its
 * action metadata often repeats only the payload passed to the shell. Treat
 * that payload as the parent command for projection purposes so a long script
 * is not sent twice in every history page.
 */
function unwrapShellCommand(command: string): string {
  const shell = '(?:(?:/usr)?/bin/)?(?:ba|z|da)?sh(?:\.exe)?'
  const match = command.match(new RegExp('^' + shell + '\\s+-c(?:\\s+|$)([\\s\\S]*)$', 'u'))
    ?? command.match(new RegExp('^' + shell + '\\s+-lc(?:\\s+|$)([\\s\\S]*)$', 'u'))
  const payload = match?.[1]?.trim() ?? ''
  if (!payload) return ''
  if (payload.length >= 2 && payload.startsWith('"') && payload.endsWith('"')) {
    return payload.slice(1, -1).replace(/\\"/gu, '"').replace(/\\\\/gu, '\\')
  }
  if (payload.length >= 2 && payload.startsWith("'") && payload.endsWith("'")) {
    return payload.slice(1, -1).split("'\''").join("'")
  }
  return payload
}

function compactHistoryItem(item: JsonObject, last: boolean): JsonObject {
  if (item.type === 'reasoning' && !last && Array.isArray(item.summary) && item.summary.length) {
    return { ...item, summary: [] }
  }
  return compactCommandActions(item)
}

/** Project persisted items before merging live-only tools that are not yet readable by ID. */
export function projectHistoryToolItems(result: unknown): unknown {
  const response = object(result)
  const thread = object(response?.thread)
  if (!response || !thread || !Array.isArray(thread.turns)) return result
  if (!string(thread.id).trim()) return projectThreadToolItems(result)

  // One long turn can contain hundreds of tool results. Prefer the visible
  // tail, while preserving the actual order and the upstream read cache.
  let remaining = HISTORY_PREVIEW_BYTES
  const turns = thread.turns.slice()
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = object(turns[i])
    if (!turn || !Array.isArray(turn.items)) continue
    const summary = turn.itemsView === 'summary'
    const items = turn.items.slice()
    for (let j = items.length - 1; j >= 0; j--) {
      const raw = object(items[j])
      if (!raw) continue
      const item = compactHistoryItem(raw, j === items.length - 1)
      items[j] = item
      if (!Object.hasOwn(outputFields, string(item.type))) continue
      const readable = (item.type === 'functionCallOutput' || item.status === 'completed' || item.status === 'failed')
        && string(turn.id).trim() && string(item.id).trim() && !isImageGenerationTool(item)
      const limit = readable ? Math.min(OUTPUT_PREVIEW_BYTES, remaining) : OUTPUT_PREVIEW_BYTES
      const preview = projectItem(item, limit, false, summary)
      if (readable) remaining -= preview.bytes
      items[j] = preview.value
    }
    turns[i] = { ...turn, items }
  }
  return { ...response, thread: { ...thread, turns } }
}

type ItemBudget = { bytes: number; deltas: number; deferred: boolean; completed: boolean }
type TurnBudget = { items: Map<string, ItemBudget>; completed: boolean }

export class ToolNotificationPreview {
  private readonly threads = new Map<string, Map<string, TurnBudget>>()

  clear(threadId?: string): void {
    if (threadId) this.threads.delete(threadId)
    else this.threads.clear()
  }

  private turnBudget(threadId: string, turnId: string): TurnBudget | undefined {
    if (!threadId || !turnId) return undefined
    let turns = this.threads.get(threadId)
    if (!turns) {
      if (this.threads.size >= MAX_THREADS) {
        const oldest = Array.from(this.threads).find(([, candidate]) => Array.from(candidate.values()).every((turn) => turn.completed))
        if (!oldest) return undefined
        this.threads.delete(oldest[0])
      }
      turns = new Map()
      this.threads.set(threadId, turns)
    }
    let turn = turns.get(turnId)
    if (!turn) {
      if (turns.size >= MAX_TURNS_PER_THREAD) {
        const oldest = Array.from(turns).find(([, candidate]) => candidate.completed)
        if (!oldest) return undefined
        turns.delete(oldest[0])
      }
      turn = { items: new Map(), completed: false }
      turns.set(turnId, turn)
    }
    return turn
  }

  private itemBudget(turn: TurnBudget | undefined, itemId: string): ItemBudget | undefined {
    if (!turn || turn.completed || !itemId) return undefined
    let item = turn.items.get(itemId)
    if (!item && turn.items.size < MAX_ITEMS_PER_TURN) {
      item = { bytes: 0, deltas: 0, deferred: false, completed: false }
      turn.items.set(itemId, item)
    }
    return item
  }

  private projectItem(turn: TurnBudget | undefined, value: unknown, completed: boolean, includeImages = true): unknown {
    const item = object(value)
    if (!item || !Object.hasOwn(outputFields, string(item.type))) return value
    const budget = this.itemBudget(turn, string(item.id))
    const limit = budget ? OUTPUT_PREVIEW_BYTES - budget.bytes
      : includeImages && completed && turn?.completed && isImageGenerationTool(item) ? OUTPUT_PREVIEW_BYTES : 0
    const projected = projectItem(value, limit, budget?.deferred, false, includeImages)
    if (budget) {
      budget.bytes += projected.bytes
      budget.deferred = projected.deferred
      budget.completed ||= completed
    }
    return projected.value
  }

  project(notification: Notification, threadId: string): Notification | null {
    const params = object(notification.params)
    if (!params) return notification
    const turn = object(params.turn)
    const turnId = string(params.turnId) || string(params.turn_id) || string(turn?.id)
    const item = object(params.item)
    const method = notification.method

    if ((method === 'turn/started' || method === 'turn/completed') && turn) {
      const budget = this.turnBudget(threadId, turnId)
      const completed = method === 'turn/completed'
      const projected = mapTurnItems(turn, (entry) => this.projectItem(budget, entry, completed, false))
      if (completed && budget) {
        budget.completed = true
        budget.items.clear()
      }
      return projected === turn ? notification : { ...notification, params: { ...params, turn: projected } }
    }
    if (item && Object.hasOwn(outputFields, string(item.type))) {
      const projected = this.projectItem(this.turnBudget(threadId, turnId), item, method === 'item/completed')
      return projected === item ? notification : { ...notification, params: { ...params, item: projected } }
    }
    if (!Object.hasOwn(deltaFields, method)) return notification
    const outputKey = deltaFields[method]
    const output = string(params[outputKey])
    if (!output) return notification

    const itemId = string(params.itemId) || string(params.item_id)
    const budget = this.itemBudget(this.turnBudget(threadId, turnId), itemId)
    if (!budget || budget.completed || budget.deferred) return null
    const preview = projectOutput(output, budget.deltas < MAX_OUTPUT_DELTAS ? OUTPUT_PREVIEW_BYTES - budget.bytes : 0)
    budget.bytes += preview.bytes
    budget.deltas += 1
    budget.deferred = preview.deferred
    return preview.deferred ? { ...notification, params: { ...params, [outputKey]: preview.value, outputDeferred: true } } : notification
  }
}
