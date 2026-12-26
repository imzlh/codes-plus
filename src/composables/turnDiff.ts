import type { UiFileChange, UiMessage } from '../types/codex'

export type TurnDiffUpdate = {
  threadId: string
  turnId: string
  diff: string
  fileChanges?: UiFileChange[]
}

function lineCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Only an explicitly deferred, versioned patch may substitute counts for its contents. */
export function readDeferredDiff(row: Record<string, unknown>) {
  const { diffRef, addedLineCount, removedLineCount } = row
  if (row.diff !== '' || typeof diffRef !== 'string' || !/^[a-f0-9]{64}$/u.test(diffRef)
    || !lineCount(addedLineCount) || !lineCount(removedLineCount)) return null
  return { diffRef, addedLineCount, removedLineCount }
}

function projectedTurnChanges(rows: unknown[]): UiFileChange[] {
  const changes: UiFileChange[] = []
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const change = row as Record<string, unknown>
    const { path, operation, movedToPath, diff, addedLineCount, removedLineCount } = change
    if (typeof path !== 'string' || !path || typeof diff !== 'string'
      || (operation !== 'add' && operation !== 'delete' && operation !== 'update')
      || (movedToPath != null && typeof movedToPath !== 'string')) continue
    const metadata = diff && lineCount(addedLineCount) && lineCount(removedLineCount)
      ? { addedLineCount, removedLineCount } : readDeferredDiff(change)
    if (metadata) changes.push({ path, operation, movedToPath: movedToPath ?? null, diff, ...metadata })
  }
  return changes
}

export function readTurnDiffUpdate(params: unknown): TurnDiffUpdate | null {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) return null
  const record = params as Record<string, unknown>
  const threadId = typeof record.threadId === 'string' ? record.threadId.trim() : ''
  const turnId = typeof record.turnId === 'string' ? record.turnId.trim() : ''
  if (!threadId || !turnId || typeof record.diff !== 'string') return null
  if (!record.diff && Array.isArray(record.fileChanges)) {
    return { threadId, turnId, diff: '', fileChanges: projectedTurnChanges(record.fileChanges) }
  }
  return { threadId, turnId, diff: record.diff }
}

function diffPath(value = ''): string {
  let path = value.split('\t')[0]
  if (path.startsWith('"') && path.endsWith('"')) {
    // Git quotes non-ASCII filenames as octal UTF-8 bytes.
    try {
      path = JSON.parse(path.replace(/(?:\\[0-7]{3})+/gu, (bytes) => {
        const encoded = bytes.split('\\').slice(1).map((octet) => parseInt(octet, 8))
        return new TextDecoder().decode(Uint8Array.from(encoded))
      }))
    } catch { /* Preserve the original path for unknown quoting. */ }
  }
  return path === '/dev/null' ? '' : path.replace(/^[ab]\//u, '')
}

/** Split a turn's unified patch once, before progress updates re-render it. */
export function parseTurnDiff(diff: string, fileChanges?: unknown): UiFileChange[] {
  // An empty snapshot without a projected file list clears the previous changes.
  if (!diff) return Array.isArray(fileChanges) ? projectedTurnChanges(fileChanges) : []
  const changes: UiFileChange[] = []
  const blocks = diff.split(/^diff --git /mu.test(diff) ? /(?=^diff --git )/mu : /(?=^--- .+\r?\n\+\+\+ )/mu)
  for (const block of blocks) {
    const hunk = block.indexOf('\n@@ ')
    const header = hunk < 0 ? block : block.slice(0, hunk)
    const paths = /^diff --git (.+?) ("?b\/.+)$/mu.exec(header)
    const oldName = /^--- (.+)$/mu.exec(header)?.[1]
    const newName = /^\+\+\+ (.+)$/mu.exec(header)?.[1]
    const oldPath = diffPath(oldName ?? paths?.[1])
    const newPath = diffPath(newName ?? paths?.[2])
    const path = oldPath || newPath
    if (!path) continue

    const operation = !oldPath || /^new file mode /mu.test(header) ? 'add'
      : !newPath || /^deleted file mode /mu.test(header) ? 'delete' : 'update'
    const movedToPath = operation === 'update' && newPath !== oldPath ? newPath : null
    let addedLineCount = 0
    let removedLineCount = 0
    for (let i = hunk; i >= 0; i = block.indexOf('\n', i + 1)) {
      if (block[i + 1] === '+') addedLineCount++
      if (block[i + 1] === '-') removedLineCount++
    }
    if (!addedLineCount && !removedLineCount && !movedToPath && operation === 'update'
      && !/^(?:Binary files |GIT binary patch|new mode )/mu.test(header)) continue
    changes.push({ path, operation, movedToPath, diff: block, addedLineCount, removedLineCount })
  }
  return changes
}

export function toTurnDiffMessage(update: TurnDiffUpdate): UiMessage {
  return {
    id: `${update.turnId}:diff`,
    role: 'system',
    text: '',
    messageType: 'turnDiff',
    turnId: update.turnId,
    fileChanges: update.fileChanges ?? parseTurnDiff(update.diff),
  }
}
