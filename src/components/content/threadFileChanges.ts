import type { UiFileChange, UiMessage } from '../../types/codex'
import { mergeFileChangeDiff } from '../../utils/mergeFileChangeDiff'
import { activityTurnKey, isFinalAnswer, transcriptItemKey } from '../../utils/turnActivity'
import { getBasename, normalizePathDots, normalizePathSeparators, resolveRelativePath } from './threadFileLinks'
import { showMessageInThread } from './threadPlanUtils'

export const CODE_LANGUAGE_ALIASES: Record<string, string> = {
  js: 'javascript',
  jsx: 'jsx',
  ts: 'typescript',
  tsx: 'tsx',
  py: 'python',
  rb: 'ruby',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  yml: 'yaml',
  md: 'markdown',
  'c++': 'cpp',
  'c#': 'csharp',
  ps1: 'powershell',
}

export type TurnFileChangeSummary = {
  changes: UiFileChange[]
  sourceMessageIds: string[]
  source: 'assistant' | 'metadata' | 'preview'
  turnId?: string
}

export type AnswerTurnDiffRow = { message: UiMessage; messageKey: string; summary: TurnFileChangeSummary }

/** Preserve assistant transcript order when projecting completed turn diffs as their own rows. */
export function answerTurnDiffRows(
  messages: readonly UiMessage[],
  byAnswer: Readonly<Record<string, TurnFileChangeSummary>>,
  previous?: AnswerTurnDiffRow[],
): AnswerTurnDiffRow[] {
  const rows: AnswerTurnDiffRow[] = []
  for (const message of messages) {
    const messageKey = transcriptItemKey(message)
    const summary = byAnswer[messageKey]
    if (!summary) continue
    const old = previous?.[rows.length]
    rows.push(old?.message === message && old.messageKey === messageKey && old.summary === summary
      ? old : { message, messageKey, summary })
  }
  return previous?.length === rows.length && rows.every((row, index) => row === previous[index]) ? previous : rows
}

export type FileChangeDeltaTone = 'add' | 'remove' | 'neutral'

export type FileChangeDeltaPart = {
  tone: FileChangeDeltaTone
  label: string
}

export type DiffViewerLineKind = 'meta' | 'hunk' | 'add' | 'remove' | 'context'

export type DiffViewerLine = {
  key: string
  kind: DiffViewerLineKind
  oldLine: number | null
  newLine: number | null
  text: string
}

export type FileChangeTranslator = (message: string, params?: Record<string, string | number>) => string

const identityTranslator: FileChangeTranslator = (message, params) => {
  if (!params) return message
  return message.replace(/\{(\w+)\}/gu, (_match, key: string) => String(params[key] ?? ''))
}

export function isFileChangeMessage(message: UiMessage): boolean {
  return message.messageType === 'fileChange'
    && message.fileChangeStatus === 'completed'
    && Array.isArray(message.fileChanges)
    && message.fileChanges.length > 0
}

export function fileChangeKey(change: UiFileChange): string {
  return `${change.path}\u0000${change.movedToPath ?? ''}`
}

export { mergeFileChangeDiff }

export function hasDeferredDiff(change: UiFileChange): boolean {
  return Boolean(change.diffRef || change.diffParts?.some(part => part.diffRef))
}

function diffParts({ diff, diffRef, diffParts }: UiFileChange): NonNullable<UiFileChange['diffParts']> {
  if (diffParts) return diffParts
  if (diffRef) return [{ diff: '', diffRef }]
  return diff ? [{ diff }] : []
}

function mergeDiffContent(first: UiFileChange, second: UiFileChange) {
  if (!first.diffRef && !second.diffRef && !first.diffParts && !second.diffParts) {
    return { diff: mergeFileChangeDiff(first.diff, second.diff) }
  }

  // A deferred edit can precede, follow or sit between inline edits. Keep the
  // full sequence until the viewer resolves it, without retaining whole items.
  const parts = diffParts(first).slice()
  for (const part of diffParts(second)) {
    if (part.diffRef && part.diffRef === parts.at(-1)?.diffRef) continue
    parts.push(part)
  }
  return parts.length > 1 ? { diff: '', diffParts: parts } : parts[0] ?? { diff: '' }
}

export function mergeFileChangeEntry(first: UiFileChange, second: UiFileChange): UiFileChange {
  const operation = first.operation === 'add' || second.operation === 'add'
    ? 'add'
    : first.operation === 'delete' || second.operation === 'delete'
      ? 'delete'
      : 'update'
  return {
    path: first.movedToPath ? first.path : second.path || first.path,
    operation,
    movedToPath: second.movedToPath ?? first.movedToPath ?? null,
    ...mergeDiffContent(first, second),
    addedLineCount: first.addedLineCount + second.addedLineCount,
    removedLineCount: first.removedLineCount + second.removedLineCount,
  }
}

export function aggregateFileChanges(changes: UiFileChange[]): UiFileChange[] {
  const byPath = new Map<string, UiFileChange>()
  for (const change of changes) {
    const key = change.movedToPath || change.path
    const previous = byPath.get(key)
    byPath.set(key, previous ? mergeFileChangeEntry(previous, change) : { ...change })
  }
  return Array.from(byPath.values())
}

type TurnChangesSnapshot = {
  files: UiFileChange[]
  sourceMessageIds: string[]
  source: 'assistant' | 'metadata'
  turnId?: string
  summary: TurnFileChangeSummary | null
}

function sameFileChanges(previous: readonly UiFileChange[], next: readonly UiFileChange[]): boolean {
  return previous.length === next.length && next.every((change, index) => {
    const old = previous[index]
    return old.path === change.path && old.operation === change.operation && old.movedToPath === change.movedToPath
      && old.diff === change.diff && old.diffRef === change.diffRef
      && old.addedLineCount === change.addedLineCount && old.removedLineCount === change.removedLineCount
      && (old.diffParts === undefined ? change.diffParts === undefined
        : change.diffParts !== undefined && old.diffParts.length === change.diffParts.length
          && change.diffParts.every((part, partIndex) => old.diffParts![partIndex].diff === part.diff
            && old.diffParts![partIndex].diffRef === part.diffRef))
  })
}

function readTurnChanges(
  previous: TurnChangesSnapshot | undefined,
  rows: readonly UiMessage[],
  changes: readonly UiFileChange[],
  turnId?: string,
): TurnChangesSnapshot {
  const source = rows.length ? 'metadata' : 'assistant'
  if (previous?.source === source && previous.turnId === turnId
    && previous.sourceMessageIds.length === rows.length
    && rows.every((message, index) => previous.sourceMessageIds[index] === message.id)
    && sameFileChanges(previous.files, changes)) return previous

  // Copy scalar fields and deferred parts, so an in-place protocol correction
  // cannot mutate a retained summary before its next projection. Cache hits
  // still read those reactive fields, without parsing/merging old diff text.
  const files = changes.map(change => ({
    ...change,
    ...(change.diffParts ? { diffParts: change.diffParts.map(part => ({ ...part })) } : {}),
  }))
  const visible = files.filter(change => hasDiffViewerContent(change) && (change.addedLineCount > 0
    || change.removedLineCount > 0 || change.movedToPath || change.operation !== 'update'
    || hasDeferredDiff(change) || /^(?:Binary files |GIT binary patch|new mode )/mu.test(change.diff)))
  const sourceMessageIds = rows.map(message => message.id)
  const summary: TurnFileChangeSummary | null = visible.length ? {
    changes: aggregateFileChanges(visible), sourceMessageIds, source, ...(turnId ? { turnId } : {}),
  } : null
  return { files, sourceMessageIds, source, turnId, summary }
}

function projectTurnChanges(
  messages: readonly UiMessage[],
  liveTurnId?: string,
  previous?: ReadonlyMap<string, TurnChangesSnapshot>,
) {
  const byAnswer: Record<string, TurnFileChangeSummary> = {}
  const byLastItem = new Map<string, TurnFileChangeSummary>()
  const byTurnId = new Map<string, TurnFileChangeSummary>()
  const snapshots = new Map<string, TurnChangesSnapshot>()
  let live: TurnFileChangeSummary | null = null
  // An edit can arrive after its answer. Find the affected turns first so
  // plain history needs neither per-turn maps nor repeated visibility checks.
  const changedTurns = new Set<string>()
  for (const message of messages) {
    if (message.fileChanges?.length) changedTurns.add(activityTurnKey(message))
  }
  if (!changedTurns.size) return { result: { byAnswer, byLastItem, byTurnId, live }, snapshots }

  const turns = new Map<string, {
    answer?: UiMessage
    snapshot?: UiMessage
    edits: Map<string, UiMessage>
    lastMessage?: UiMessage
  }>()
  for (const message of messages) {
    const key = activityTurnKey(message)
    if (!key || !changedTurns.has(key)) continue
    if (!turns.has(key)) turns.set(key, { edits: new Map() })
    const turn = turns.get(key)!
    if (message.messageType === 'turnDiff') {
      turn.snapshot = message
      continue
    }
    // Item ids are only unique inside a turn. A later turn can legitimately
    // reuse the same id, and a replayed completion must update the original
    // position rather than replace a different turn's edit.
    if (message.messageType === 'fileChange') turn.edits.set(transcriptItemKey(message), message)
    if (isFinalAnswer(message)) turn.answer = message
    if (message.messageType !== 'worked' && showMessageInThread(message)) turn.lastMessage = message
  }

  for (const [key, turn] of turns) {
    const rows = turn.snapshot ? [turn.snapshot] : Array.from(turn.edits.values()).filter(isFileChangeMessage)
    const changes = turn.snapshot || turn.edits.size ? rows.flatMap((message) => message.fileChanges ?? []) : turn.answer?.fileChanges ?? []
    const turnId = (rows[0] ?? turn.answer)?.turnId?.trim()
    const snapshot = readTurnChanges(previous?.get(key), rows, changes, turnId)
    snapshots.set(key, snapshot)
    const summary = snapshot.summary
    if (!summary) continue
    if (summary.turnId) byTurnId.set(summary.turnId, summary)
    if (liveTurnId && key === 'id:' + liveTurnId) live = summary
    else if (turn.answer) byAnswer[transcriptItemKey(turn.answer)] = summary
    // Interrupted turns may have applied edits without producing a reply.
    else if (turn.lastMessage) byLastItem.set(transcriptItemKey(turn.lastMessage), summary)
  }
  return { result: { byAnswer, byLastItem, byTurnId, live }, snapshots }
}

type TurnChangesProjection = ReturnType<typeof projectTurnChanges>['result']

function sameSummaryMap(first: ReadonlyMap<string, TurnFileChangeSummary>, second: ReadonlyMap<string, TurnFileChangeSummary>): boolean {
  return first.size === second.size && [...second].every(([key, summary]) => first.get(key) === summary)
}

/** Retain only current turns. Unrelated message/output replacements compare
 * metadata, but neither aggregate old patches nor replace their summaries. */
export function createTurnFileChangesProjector() {
  let scope = ''
  let snapshots = new Map<string, TurnChangesSnapshot>()
  let previous: TurnChangesProjection | undefined
  return (messages: readonly UiMessage[], liveTurnId?: string, threadId = ''): TurnChangesProjection => {
    if (threadId !== scope) {
      scope = threadId
      snapshots = new Map()
      previous = undefined
    }
    const projection = projectTurnChanges(messages, liveTurnId, snapshots)
    snapshots = projection.snapshots
    const next = projection.result
    if (previous) {
      const keys = Object.keys(next.byAnswer)
      if (keys.length === Object.keys(previous.byAnswer).length
        && keys.every(key => next.byAnswer[key] === previous!.byAnswer[key])) next.byAnswer = previous.byAnswer
      if (sameSummaryMap(previous.byLastItem, next.byLastItem)) next.byLastItem = previous.byLastItem
      if (sameSummaryMap(previous.byTurnId, next.byTurnId)) next.byTurnId = previous.byTurnId
      if (next.byAnswer === previous.byAnswer && next.byLastItem === previous.byLastItem
        && next.byTurnId === previous.byTurnId && next.live === previous.live) return previous
    }
    previous = next
    return next
  }
}

/** The turn-level patch is a snapshot, never an additional edit. Historical
 * turns without a snapshot can still be reviewed from their file calls. */
export function summarizeTurnChanges(messages: readonly UiMessage[], liveTurnId?: string): TurnChangesProjection {
  return projectTurnChanges(messages, liveTurnId).result
}

export function readFileChangeMessageSummary(message: UiMessage): TurnFileChangeSummary | null {
  const preview = message.messageType === 'fileChange' && message.fileChangeStatus === 'inProgress'
  if (!preview && !isFileChangeMessage(message)) return null
  const changes = message.fileChanges?.filter(hasDiffViewerContent)
  if (!changes?.length) return null
  return {
    changes,
    sourceMessageIds: [message.id],
    source: preview ? 'preview' : 'metadata',
    ...(message.turnId?.trim() ? { turnId: message.turnId.trim() } : {}),
  }
}

export function fileChangeActivityRows(message: UiMessage, translate: FileChangeTranslator) {
  const status = message.fileChangeStatus
  const changes = message.fileChanges?.length ? message.fileChanges : [null]
  return changes.map(change => {
    const path = change?.path ?? ''
    const name = getBasename(path)
    let label: string
    if (status === 'failed') label = name ? translate('Failed to edit {name}', { name }) : translate('File edit failed')
    else if (status === 'declined') label = name ? translate('Edit declined: {name}', { name }) : translate('File edit declined')
    else if (status === 'interrupted') label = name ? translate('Edit interrupted: {name}', { name }) : translate('File edit interrupted')
    else if (status === 'inProgress') label = name ? translate('Editing {name}', { name }) : translate('Editing files')
    else label = status === 'completed' && name ? translate('Edited {name}', { name }) : translate('File changes')
    const viewable = (status === 'completed' || status === 'inProgress') && hasDiffViewerContent(change)
    return { key: change ? fileChangeKey(change) : '', path, label, change: viewable ? change : null }
  })
}

export function fileChangeOperationLabel(change: UiFileChange): string {
  if (change.operation === 'update' && change.movedToPath) {
    return change.addedLineCount > 0 || change.removedLineCount > 0 ? 'Moved + edited' : 'Moved'
  }
  if (change.operation === 'add') return 'Added'
  if (change.operation === 'delete') return 'Deleted'
  return 'Edited'
}

export function fileChangeOperationTone(change: UiFileChange): 'add' | 'delete' | 'update' | 'move' {
  if (change.operation === 'update' && change.movedToPath) return 'move'
  return change.operation
}

export function formatFileChangeDelta(change: UiFileChange): string {
  const parts: string[] = []
  if (change.addedLineCount > 0) parts.push(`+${change.addedLineCount}`)
  if (change.removedLineCount > 0) parts.push(`-${change.removedLineCount}`)
  return parts.join(' ')
}

export function buildFileChangeDeltaParts(addedCount: number, removedCount: number, fallbackLabel = ''): FileChangeDeltaPart[] {
  const parts: FileChangeDeltaPart[] = []
  if (addedCount > 0) parts.push({ tone: 'add', label: `+${addedCount}` })
  if (removedCount > 0) parts.push({ tone: 'remove', label: `-${removedCount}` })
  if (parts.length > 0) return parts
  return fallbackLabel ? [{ tone: 'neutral', label: fallbackLabel }] : []
}

export function fileChangeDeltaParts(change: UiFileChange): FileChangeDeltaPart[] {
  return buildFileChangeDeltaParts(change.addedLineCount, change.removedLineCount)
}

export function formatFileChangeCountLabel(
  count: number,
  translate: FileChangeTranslator = identityTranslator,
): string {
  return count === 1 ? translate('1 file changed') : translate('{count} files changed', { count })
}

export function fileChangeSummaryLabel(
  summary: TurnFileChangeSummary | null,
  translate: FileChangeTranslator = identityTranslator,
): string {
  if (!summary || summary.changes.length === 0) return translate('Modified files')
  return formatFileChangeCountLabel(summary.changes.length, translate)
}

export function fileChangeSummaryStatusParts(summary: TurnFileChangeSummary | null): FileChangeDeltaPart[] {
  if (!summary || summary.changes.length === 0) return []
  const { added, removed } = fileChangeSummaryTotals(summary)
  const fallbackLabel = summary.changes.some((change) => change.movedToPath) ? 'Moved' : ''
  return buildFileChangeDeltaParts(added, removed, fallbackLabel)
}

export function fileChangeSummaryTotals(summary: TurnFileChangeSummary | null): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const change of summary?.changes ?? []) {
    added += change.addedLineCount
    removed += change.removedLineCount
  }
  return { added, removed }
}

export function displayFileChangePath(pathValue: string, cwd: string): string {
  const resolved = resolveRelativePath(pathValue, cwd)
  const normalizedCwd = normalizePathDots(normalizePathSeparators(cwd.trim()))
  const normalizedResolved = normalizePathDots(normalizePathSeparators(resolved))
  if (normalizedCwd && normalizedResolved.startsWith(`${normalizedCwd}/`)) {
    return normalizedResolved.slice(normalizedCwd.length + 1)
  }
  return pathValue
}

export function buildFileChangeCopyText(summary: TurnFileChangeSummary | null, cwd: string): string {
  if (!summary || summary.changes.length === 0) return ''
  const lines = summary.changes.map((change) => {
    const pathLabel = displayFileChangePath(change.path, cwd)
    const movedLabel = change.movedToPath ? ` -> ${displayFileChangePath(change.movedToPath, cwd)}` : ''
    const delta = formatFileChangeDelta(change)
    return `- ${fileChangeOperationLabel(change)}: ${pathLabel}${movedLabel}${delta ? ` (${delta})` : ''}`
  })
  return `Modified files:\n${lines.join('\n')}`.trim()
}

export function inferDiffViewerLanguage(
  change: UiFileChange,
  aliases: Record<string, string> = CODE_LANGUAGE_ALIASES,
): string {
  const targetPath = change.movedToPath || change.path
  const extension = targetPath.split('.').pop()?.toLowerCase() ?? ''
  return aliases[extension] ?? extension ?? ''
}

export function hasStructuredUnifiedDiff(change: UiFileChange): boolean {
  return /^(?:diff --git |--- .+\r?\n\+\+\+ )/u.test(change.diff)
    || (change.operation === 'update' && /^@@ |^--- |^\+\+\+ |^[ +-]|^\*\*\* (Move to:|End of File)/mu.test(change.diff))
}

// Reuse a cursor when indexing large patches. A page can resume even inside
// a very long line without splitting the entire patch or replaying earlier hunks.
export function diffLineCursor(change: UiFileChange, unified = hasStructuredUnifiedDiff(change)) {
  return {
    source: change.diff, fileKey: fileChangeKey(change), unified,
    offset: 0, index: -1, from: 0, to: 0, kind: 'meta' as DiffViewerLineKind,
    oldLine: null as number | null, newLine: null as number | null,
    nextOld: unified || change.operation !== 'delete' ? null : 1,
    nextNew: unified || change.operation === 'delete' ? null : 1,
  }
}

export type DiffLineCursor = ReturnType<typeof diffLineCursor>

export function nextDiffLine(cursor: DiffLineCursor): boolean {
  const { source, offset, nextOld, nextNew } = cursor
  if (offset >= source.length) return false
  const newline = source.indexOf('\n', offset)
  cursor.from = offset
  cursor.to = newline < 0 ? source.length : newline - Number(source[newline - 1] === '\r')
  cursor.offset = newline < 0 ? source.length : newline + 1
  cursor.index++
  cursor.oldLine = cursor.newLine = null
  if (!cursor.unified) {
    cursor.kind = nextOld === null ? 'add' : 'remove'
  } else {
    const marker = source[offset]
    const hunk = marker === '@' && /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/u.exec(source.slice(offset, cursor.to))
    if (hunk) {
      cursor.kind = 'hunk'
      cursor.nextOld = Number(hunk[1]) || null
      cursor.nextNew = Number(hunk[2]) || null
      return true
    }
    if (marker === '+' && (nextNew !== null || !source.startsWith('+++', offset))) cursor.kind = 'add'
    else if (marker === '-' && (nextOld !== null || !source.startsWith('---', offset))) cursor.kind = 'remove'
    else if (marker === ' ') cursor.kind = 'context'
    else {
      if (source.startsWith('diff --git ', offset)) cursor.nextOld = cursor.nextNew = null
      cursor.kind = 'meta'
      return true
    }
    cursor.from++
  }
  if (cursor.kind !== 'add' && nextOld !== null) {
    cursor.oldLine = nextOld
    cursor.nextOld = nextOld + 1
  }
  if (cursor.kind !== 'remove' && nextNew !== null) {
    cursor.newLine = nextNew
    cursor.nextNew = nextNew + 1
  }
  return true
}

export function diffLine(cursor: DiffLineCursor, end = cursor.to): DiffViewerLine {
  return {
    key: `${cursor.fileKey}:${cursor.unified ? cursor.kind : 'synthetic'}:${cursor.index}`,
    kind: cursor.kind,
    oldLine: cursor.oldLine,
    newLine: cursor.newLine,
    text: cursor.source.slice(cursor.from, end),
  }
}

function collectDiffLines(change: UiFileChange, unified: boolean): DiffViewerLine[] {
  const cursor = diffLineCursor(change, unified)
  const output: DiffViewerLine[] = []
  while (nextDiffLine(cursor)) output.push(diffLine(cursor))
  return output
}

export function buildSyntheticDiffLines(change: UiFileChange): DiffViewerLine[] {
  return collectDiffLines(change, false)
}

export function buildUnifiedDiffLines(change: UiFileChange): DiffViewerLine[] {
  return collectDiffLines(change, true)
}

export function buildDiffViewerLines(change: UiFileChange | null): DiffViewerLine[] {
  if (!change || !change.diff.trim()) return []
  return collectDiffLines(change, hasStructuredUnifiedDiff(change))
}

export function hasDiffViewerContent(change: UiFileChange | null): boolean {
  return Boolean(change && (change.diff.trim() || hasDeferredDiff(change)))
}

export function diffViewerMarker(line: DiffViewerLine): string {
  if (line.kind === 'add') return '+'
  if (line.kind === 'remove') return '-'
  if (line.kind === 'hunk') return '@@'
  return ''
}

export function readActiveDiffViewerChange(changes: UiFileChange[], activeKey: string): UiFileChange | null {
  if (changes.length === 0) return null
  return changes.find((change) => fileChangeKey(change) === activeKey) ?? changes[0]
}
