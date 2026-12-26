import type { UiFileChange } from '../../types/codex'
import { getBasename, normalizePathSeparators } from './threadFileLinks'
import { diffLine, diffLineCursor, displayFileChangePath, fileChangeKey, nextDiffLine, type DiffViewerLine } from './threadFileChanges'

const pathOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

const PAGE_ROWS = 500
const PAGE_CHARS = 32 * 1024
type PageRow = DiffViewerLine & { omitted: number }

function comparePaths(left: string[], right: string[]): number {
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const leftIsFile = index === left.length - 1
    const rightIsFile = index === right.length - 1
    if (leftIsFile !== rightIsFile) return leftIsFile ? 1 : -1
    const order = pathOrder.compare(left[index], right[index]) || left[index].localeCompare(right[index])
    if (order) return order
  }
  return 0
}

export function diffFiles(changes: UiFileChange[], cwd: string) {
  return changes.map(change => {
    const path = normalizePathSeparators(displayFileChangePath(change.movedToPath || change.path, cwd))
    const name = getBasename(path)
    const previous = change.movedToPath ? displayFileChangePath(change.path, cwd) + ' → ' : ''
    return {
      key: fileChangeKey(change),
      change,
      parts: path.split('/'),
      path: previous + path,
      directory: previous + path.slice(0, -name.length),
      name,
    }
  }).sort((left, right) => comparePaths(left.parts, right.parts))
}

function rowCursor(change: UiFileChange) {
  const cursor = diffLineCursor(change)
  const hasHunks = cursor.unified && /^@@[ \t]+-\d+(?:,\d+)?[ \t]+\+\d+(?:,\d+)?[ \t]+@@/mu.test(change.diff)
  return { ...cursor, hasHunks, previousEnd: 0, omitted: 0 }
}

type RowCursor = ReturnType<typeof rowCursor>

function nextRow(cursor: RowCursor): boolean {
  cursor.omitted = 0
  while (nextDiffLine(cursor)) {
    if (cursor.kind === 'meta' && cursor.hasHunks) {
      const text = cursor.source.slice(cursor.from, cursor.to)
      if (text.startsWith('diff --git ')) cursor.previousEnd = 0
      if (/^(?:diff --git |index |--- |\+\+\+ |new file mode |deleted file mode )/u.test(text)) continue
    }
    if (cursor.kind !== 'hunk') return true
    const match = /^@@ -(\d+)(?:,(\d+))?/u.exec(cursor.source.slice(cursor.from, cursor.to))
    if (!match) return true
    const count = Number(match[2] ?? 1)
    const before = Number(match[1]) - (count ? 1 : 0)
    const omitted = before - cursor.previousEnd
    cursor.previousEnd = before + count
    if (omitted > 0) {
      cursor.omitted = omitted
      return true
    }
  }
  return false
}

export function diffRows(change: UiFileChange): PageRow[] {
  const cursor = rowCursor(change)
  const rows: PageRow[] = []
  if (change.diff.trim()) {
    while (nextRow(cursor)) rows.push({ ...diffLine(cursor), omitted: cursor.omitted })
  }
  return rows
}

// Both indexing and reading start at a visible row. While indexing, only
// retain one cursor per page, never a list of all the lines in the patch.
function visitPage(cursor: RowCursor, output?: PageRow[]): boolean {
  let remaining = PAGE_CHARS
  for (let n = 0; n < PAGE_ROWS; n++) {
    // Move a whole line to the next page unless it exceeds a page by itself.
    if (n > 0 && cursor.to - cursor.from > remaining) return true
    let end = Math.min(cursor.to, cursor.from + remaining)
    if (end < cursor.to && cursor.source.codePointAt(end - 1)! > 0xffff) end--
    output?.push({ ...diffLine(cursor, end), omitted: cursor.omitted })
    remaining -= end - cursor.from
    if (end < cursor.to) {
      cursor.from = end
      return true
    }
    if (!nextRow(cursor)) return false
  }
  return true
}

export function createDiffPages(change: UiFileChange) {
  const starts: RowCursor[] = []
  const cursor = rowCursor(change)
  if (change.diff.trim() && nextRow(cursor)) {
    do starts.push({ ...cursor })
    while (visitPage(cursor))
  }
  return {
    pageCount: Math.max(1, starts.length),
    rows(index: number): PageRow[] {
      const rows: PageRow[] = []
      const start = starts[index]
      if (start) visitPage({ ...start }, rows)
      return rows
    },
  }
}
