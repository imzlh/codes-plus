import type { UiLiveOverlay, UiMessage } from '../../types/codex'
import { activityTurnKey, findFinalAnswerIndex, isFinalAnswer, isGroupableActivity, isImageGeneration, isProcessTranscript, isTurnActivity, isViewedImage, transcriptItemKey } from '../../utils/turnActivity'
import { showMessageInThread } from './threadPlanUtils'

export type WorkedActivityGroup = {
  id: string
  kind: 'activity' | 'image' | 'message'
  messages: UiMessage[]
  /** Position of the first source message within its turn. */
  sourceIndex: number
  /** Whether the component may hide this unit behind Worked. */
  collapsible: boolean
}

/** Before a final answer, each group is an inline transcript entry. */
export type ConversationEntry = {
  id: string
  worked?: UiMessage
  /** A stopped turn ends with a status row, not a collapsible Worked summary. */
  stopped?: UiMessage
  /** The current turn has started streaming its answer but hasn't settled. */
  streaming?: boolean
  groups: WorkedActivityGroup[]
}

/** Reconnecting pauses the progress indicator, but the turn is still open. */
export function liveTranscriptTurnId(live?: UiLiveOverlay | null): string | undefined {
  if (live?.error?.willRetry) return live.error.turnId?.trim() || live.turnId?.trim()
  return live?.errorText ? undefined : live?.turnId?.trim()
}

/** A live retry error belongs to the last visible item in its turn. Steering
 * can split that turn into several entries, so select the last matching one. */
export function liveTurnErrorEntryIndex(entries: readonly ConversationEntry[], turnId: string): number {
  if (!entries.length) return -1
  const target = turnId.trim()
  if (target) {
    for (let index = entries.length - 1; index >= 0; index--) {
      if (entries[index].groups.some(group => group.messages.some(message => message.turnId?.trim() === target))) return index
    }
    return -1
  }
  // A live status notification may arrive before its matching transcript item.
  return entries.length - 1
}

export type LiveActivityState = {
  groupId: string
  label: string
}

/** Disclosure ids are local to a turn. Only the active turn owns its shimmer and progress. */
export function groupOwnsLiveActivity(group: WorkedActivityGroup, state: LiveActivityState, live: UiLiveOverlay | null): boolean {
  const turnId = live?.turnId?.trim()
  return !!turnId && group.id === state.groupId && group.messages[0]?.turnId?.trim() === turnId
}

const genericActivityLabels = new Set([
  'Thinking',
  'Working',
  'Running command',
  'Applying changes',
  'Running MCP tool',
  'Calling tool',
  'Searching the web',
  'Opening page',
  'Finding in page',
  'Browsing the web',
])

export function isActivityInProgress(message: UiMessage): boolean {
  return message.commandExecution?.status === 'inProgress'
    || message.fileChangeStatus === 'inProgress'
    || message.toolCall?.status === 'inProgress'
}

export function activityGroupNeedsDisclosure(group: WorkedActivityGroup): boolean {
  if (group.kind !== 'activity') return group.kind === 'image'
  if (group.messages.length > 1) return true
  const item = group.messages[0]
  if (item?.messageType === 'fileChange') return (item.fileChanges?.length ?? 0) > 1
  // Commands and tool cards own their own disclosure. An outer progress
  // disclosure around one of them would force two clicks before input/output
  // is reachable. Keep the item card mounted from item/started through its
  // completion; its own label carries live progress.
  return !!item && !item.commandExecution && !item.toolCall && isActivityInProgress(item)
}

/** Standalone events split a run. Use the first call rather than its changing size as the key. */
function groupActivities(messages: readonly UiMessage[]): WorkedActivityGroup[] {
  const groups: WorkedActivityGroup[] = []
  for (const [sourceIndex, message] of messages.entries()) {
    const kind = isViewedImage(message) ? 'image' : isGroupableActivity(message) ? 'activity' : 'message'
    const previous = groups.at(-1)
    if (kind !== 'message' && previous?.kind === kind) {
      previous.messages.push(message)
    } else {
      groups.push({
        // Unknown/newer records may not carry an item id. Keep their Vue
        // keys unique so one row cannot reuse another row's disclosure state.
        id: kind + ':' + (message.id.trim() || 'index:' + sourceIndex),
        kind,
        messages: [message],
        sourceIndex,
        collapsible: false,
      })
    }
  }
  return groups
}

/** A steering prompt belongs outside both disclosures, even within one turn. */
function appendWorkedSegments(entries: ConversationEntry[], groups: WorkedActivityGroup[], marker: UiMessage, streaming: boolean): void {
  const steered = groups.some((group, index) => index > 0 && group.messages[0].role === 'user')
  for (let index = 0; index < groups.length;) {
    const group = groups[index]
    if (!group.collapsible) {
      entries.push({ id: group.id, groups: [group] })
      index++
      continue
    }
    // Keep a generated image, plan or subagent row between two process runs
    // in place. Only the collapsible runs belong to the button's controls.
    let end = index + 1
    let last = index
    while (end < groups.length && groups[end].messages[0].role !== 'user') {
      if (groups[end].collapsible) last = end
      end++
    }
    const id = end === groups.length ? marker.id : marker.id + ':segment:' + group.messages[0].id
    // The app-server only times a whole turn, not the individual prompts.
    const worked = steered ? { ...marker, id, text: 'Worked' } : marker
    entries.push({ id, worked, streaming, groups: groups.slice(index, last + 1) })
    index = last + 1
  }
}

function visibleConversationMessages(messages: readonly UiMessage[]): UiMessage[] {
  // A replayed completion updates the original call in place. Moving it to
  // the end would group it with calls after a later message or steer. Items
  // without an app-server id cannot be safely de-duplicated: the empty id is
  // used by unsupported/newer records, and collapsing those rows would hide
  // later tool or error messages in the same turn.
  const ordered: UiMessage[] = []
  const indexByKey = new Map<string, number>()
  for (const message of messages) {
    if (!message.id.trim()) {
      ordered.push(message)
      continue
    }
    const key = transcriptItemKey(message)
    const previous = indexByKey.get(key)
    if (previous === undefined) {
      indexByKey.set(key, ordered.length)
      ordered.push(message)
    } else {
      ordered[previous] = message
    }
  }
  return ordered.filter(showMessageInThread)
}

function buildTurnEntries(turn: readonly UiMessage[], key: string, streaming: boolean): ConversationEntry[] {
  const entries: ConversationEntry[] = []
  const marker = turn.find((message) => message.messageType === 'worked')
  const items = turn.filter((message) => message.messageType !== 'worked')
  if (marker?.text.trim() === 'You stopped' || marker?.text.trim().startsWith('You stopped after ') === true) {
    // A stopped turn can have no final answer. Preserve every tool/card
    // entry as ordinary transcript content, then append the stop marker as
    // its own terminal status row instead of folding the work under it.
    for (const group of groupActivities(items)) entries.push({ id: group.id, groups: [group] })
    const statusGroup: WorkedActivityGroup = {
      id: 'message:' + marker.id,
      kind: 'message',
      messages: [marker],
      sourceIndex: items.length,
      collapsible: false,
    }
    entries.push({ id: 'stopped:' + marker.id, stopped: marker, groups: [statusGroup] })
    return entries
  }
  const answer = findFinalAnswerIndex(items)
  // Lack of a marker in a completed snapshot can mean cancellation. Only a
  // confirmed live final may synthesize one before turn/completed arrives.
  const groups = groupActivities(items)
  const canFold = !!key && answer > 0 && (!!marker || (streaming && items[answer].phase === 'final_answer'))
  if (!canFold) {
    for (const group of groups) entries.push({ id: group.id, groups: [group] })
    return entries
  }
  for (const group of groups) {
    group.collapsible = group.sourceIndex < answer && isProcessTranscript(group.messages[0])
  }
  appendWorkedSegments(entries, groups, marker ?? {
    id: 'turn-summary:' + (turn[0].turnId || key),
    role: 'system' as const, text: 'Worked', messageType: 'worked', turnId: turn[0].turnId, turnIndex: turn[0].turnIndex,
  }, streaming)
  return entries
}

type TurnProjector = (source: readonly UiMessage[], start: number, end: number, key: string, streaming: boolean) => ConversationEntry[]

function projectConversationTurns(source: readonly UiMessage[], liveTurnId: string | undefined, project: TurnProjector): ConversationEntry[] {
  const entries: ConversationEntry[] = []
  for (let start = 0; start < source.length;) {
    const key = activityTurnKey(source[start])
    let end = start + 1
    while (end < source.length && activityTurnKey(source[end]) === key) end++
    // An active thread may still only have the *previous* turn in its history.
    // A missing turn ID must not make that history live or unfold older work.
    const streaming = !!liveTurnId && liveTurnId === source[start].turnId?.trim() && end === source.length
    for (const entry of project(source, start, end, key, streaming)) entries.push(entry)
    start = end
  }
  return entries
}

/** Group before pagination: a long run is one selectable row, even without a Worked marker. */
export function buildConversationEntries(messages: readonly UiMessage[], live?: UiLiveOverlay | null): ConversationEntry[] {
  return projectConversationTurns(visibleConversationMessages(messages), liveTranscriptTurnId(live),
    (source, start, end, key, streaming) => buildTurnEntries(source.slice(start, end), key, streaming))
}

type TurnProjectionInput = {
  message: UiMessage
  id: string
  turnId: string | undefined
  turnIndex: number | undefined
  shape: number
}

type CachedTurnProjection = {
  inputs: TurnProjectionInput[]
  streaming: boolean
  entries: ConversationEntry[]
}

/** Only grouping decisions belong in this shape; tool output and reply bodies
 * stay on their original reactive message. Reading these decisions on cache
 * hits also retains Vue's dependencies when a caller edits a row in place. */
function turnProjectionShape(message: UiMessage): number {
  const worked = message.messageType === 'worked'
  const text = worked ? message.text.trim() : ''
  return (isViewedImage(message) ? 1 : isGroupableActivity(message) ? 2 : 0)
    | (message.role === 'user' ? 4 : 0)
    | (worked ? 8 : 0)
    | (worked && (text === 'You stopped' || text.startsWith('You stopped after ')) ? 16 : 0)
    | (isFinalAnswer(message) ? 32 : 0)
    | (message.phase === 'final_answer' ? 64 : 0)
    | (isTurnActivity(message) ? 128 : 0)
    | (isProcessTranscript(message) ? 256 : 0)
}

function sameTurnProjection(previous: CachedTurnProjection, source: readonly UiMessage[], start: number, end: number, streaming: boolean): boolean {
  let same = previous.streaming === streaming && previous.inputs.length === end - start
  for (let index = start; index < end; index++) {
    const message = source[index]
    const input = previous.inputs[index - start]
    const shape = turnProjectionShape(message)
    // Do not short circuit the loop: every row's structural properties must
    // remain dependencies even after an earlier row invalidates the segment.
    if (!input || input.message !== message || input.id !== message.id || input.turnId !== message.turnId
      || input.turnIndex !== message.turnIndex || input.shape !== shape) same = false
  }
  return same
}

function sameProjectionInput(previous: TurnProjectionInput | undefined, current: TurnProjectionInput): boolean {
  return !!previous && previous.message === current.message && previous.id === current.id
    && previous.turnId === current.turnId && previous.turnIndex === current.turnIndex && previous.shape === current.shape
}

function sameDerivedMarker(previous: UiMessage, current: UiMessage): boolean {
  const keys = Object.keys(current) as Array<keyof UiMessage>
  return keys.length === Object.keys(previous).length && keys.every(key => Object.is(previous[key], current[key]))
}

/** A changed live item must not invalidate the other groups in its turn.
 * Compare the saved structural inputs as well as references: an optimistic
 * message can acquire an ID or change its grouping role in place. */
function reuseTurnEntries(previous: CachedTurnProjection, inputs: TurnProjectionInput[], entries: ConversationEntry[]): ConversationEntry[] {
  const oldInputs = new Map(previous.inputs.map(input => [input.message, input]))
  const stableMessages = new Set(inputs.filter(input => sameProjectionInput(oldInputs.get(input.message), input))
    .map(input => input.message))
  const oldGroups = new Map<number, WorkedActivityGroup>()
  const oldEntries = new Map<number, ConversationEntry>()
  for (const entry of previous.entries) {
    oldEntries.set(entry.groups[0].sourceIndex, entry)
    for (const group of entry.groups) oldGroups.set(group.sourceIndex, group)
  }
  const oldMarker = previous.inputs.find(input => (input.shape & 8) !== 0)?.message
  const marker = inputs.find(input => (input.shape & 8) !== 0)?.message
  return entries.map(entry => {
    const old = oldEntries.get(entry.groups[0].sourceIndex)
    const groups = entry.groups.map(group => {
      const candidate = oldGroups.get(group.sourceIndex)
      return candidate && candidate.id === group.id && candidate.kind === group.kind
        && candidate.collapsible === group.collapsible && candidate.messages.length === group.messages.length
        && group.messages.every((message, index) => message === candidate.messages[index] && stableMessages.has(message))
        ? candidate : group
    })
    const sameGroups = old && old.groups.length === groups.length && groups.every((group, index) => group === old.groups[index])
    let worked = entry.worked
    // Only generated markers may be reused by value. A real marker must
    // keep the current source object so later reactive edits remain visible.
    if (worked && old?.worked && worked !== marker && old.worked !== oldMarker
      && marker === oldMarker && sameDerivedMarker(old.worked, worked)) worked = old.worked
    if (old && old.id === entry.id && sameGroups && old.worked === worked
      && old.stopped === entry.stopped && old.streaming === entry.streaming) return old
    return { ...entry, groups: old && sameGroups ? old.groups : groups, ...(worked ? { worked } : {}) }
  })
}

function cacheTurnProjection(source: readonly UiMessage[], start: number, end: number, key: string, streaming: boolean, previous?: CachedTurnProjection): CachedTurnProjection {
  const messages = source.slice(start, end)
  const inputs = messages.map(message => ({
    message, id: message.id, turnId: message.turnId, turnIndex: message.turnIndex, shape: turnProjectionShape(message),
  }))
  const entries = buildTurnEntries(messages, key, streaming)
  return {
    inputs,
    streaming,
    entries: previous ? reuseTurnEntries(previous, inputs, entries) : entries,
  }
}

/** A projector belongs to one mounted transcript. Cache only the current
 * thread's visible contiguous segments, releasing rolled-back/paged-out rows.
 * Ordinary updates replace UiMessage objects; the saved structural decisions
 * additionally handle an optimistic row acquiring its turn ID in place. */
export function createConversationEntriesProjector(): (messages: readonly UiMessage[], live?: UiLiveOverlay | null, threadId?: string) => ConversationEntry[] {
  let scope: string | undefined
  let previousTurns = new Map<string, CachedTurnProjection[]>()
  let previousEntries: ConversationEntry[] = []
  return (messages, live, threadId) => {
    if (scope !== threadId) {
      scope = threadId
      previousTurns = new Map()
      previousEntries = []
    }
    const nextTurns = new Map<string, CachedTurnProjection[]>()
    const entries = projectConversationTurns(visibleConversationMessages(messages), liveTranscriptTurnId(live),
      (source, start, end, key, streaming) => {
        // A turn can recur after another segment. Its occurrence is part of
        // the lookup so disjoint runs never share one cached projection.
        const segments = nextTurns.get(key) ?? []
        const previous = previousTurns.get(key)?.[segments.length]
        const projection = previous && sameTurnProjection(previous, source, start, end, streaming)
          ? previous
          : cacheTurnProjection(source, start, end, key, streaming, previous)
        segments.push(projection)
        nextTurns.set(key, segments)
        return projection.entries
      })
    previousTurns = nextTurns
    if (entries.length === previousEntries.length && entries.every((entry, index) => entry === previousEntries[index])) return previousEntries
    previousEntries = entries
    return entries
  }
}

/** Exactly one heading owns the live indicator; never shimmer an older turn. */
export function liveActivityState(entries: readonly ConversationEntry[], live: UiLiveOverlay | null, waiting: boolean): LiveActivityState {
  const idle = { groupId: '', label: '' }
  if (!live || live.errorText || waiting) return idle
  // Only these sources carry user-facing progress in details. Raw commands,
  // hook metadata and configuration are not progress labels.
  const status = live.activityLabel.trim()
  // Compaction has no transcript row until it succeeds; keep its progress
  // visible even if the previous tool or reply still belongs to this turn.
  if (status === 'Compacting context') return { groupId: '', label: status }
  const detail = status === 'Working' || status === 'Planning' || status === 'Running MCP tool'
    ? live.activityDetails?.at(-1)?.trim()
    : ''
  // Steering appends user prompts while the previous tool may still be
  // executing. Prompts split the transcript but don't replace that activity.
  const turnId = live.turnId?.trim()
  for (let index = entries.length - 1; turnId && index >= 0; index--) {
    const group = entries[index].groups.at(-1)
    const last = group?.messages.at(-1)
    if (last?.turnId !== turnId) break
    if (last.role === 'user') continue
    if (last.phase === 'final_answer') return idle
    if (status === 'Writing response') {
      const preceding = entries[index - 1]?.groups.at(-1)?.messages.at(-1)
      if (index === entries.length - 1 && group?.kind === 'activity'
        && preceding?.turnId === turnId && preceding.messageType === 'agentMessage.live'
        && group.messages.some(message => message.commandExecution?.status === 'inProgress')) {
        return { groupId: group.id, label: '' }
      }
      return idle
    }
    // The generation row carries progress itself and stays above its result.
    // Never replace it with a generic tool heading or a second Thinking row.
    if (group && isImageGeneration(last)) {
      if (isActivityInProgress(last)) return { groupId: group.id, label: '' }
      if (!detail && genericActivityLabels.has(status)) return idle
    }
    // A manual compaction has no final answer. Don't briefly show Thinking
    // between the completed item and the turn's idle notification.
    if (last.toolCall?.kind === 'contextCompaction' && last.toolCall.status === 'completed'
      && !detail && genericActivityLabels.has(status)) return idle
    if (group?.kind === 'activity') {
      if (group.messages.some(isActivityInProgress)) return { groupId: group.id, label: '' }
      // item/completed can leave a stale tool label until the next event.
      // Keep finished summaries intact and show new progress on its own line.
      if (status === 'Working' && detail) return { groupId: '', label: detail }
      if (genericActivityLabels.has(status)) return { groupId: '', label: 'Thinking' }
    }
    break
  }
  return { groupId: '', label: detail || status || 'Thinking' }
}
