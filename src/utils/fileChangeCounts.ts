import type { UiFileChangeOperation } from '../types/codex'

/** Count raw file edits on either side of the wire without splitting large patches into arrays. */
export function countFileChangeLines(diff: string, operation: UiFileChangeOperation) {
  const unified = operation === 'update' || /^(?:diff --git |--- .+\r?\n\+\+\+ )/u.test(diff)
  let addedLineCount = 0
  let removedLineCount = 0
  let inHunk = false
  for (let start = 0; start < diff.length;) {
    if (!unified) {
      if (operation === 'add') addedLineCount++
      else removedLineCount++
    } else if (diff.startsWith('diff --git ', start)) inHunk = false
    else if (diff.startsWith('@@', start)) inHunk = true
    else if (diff[start] === '+' && (inHunk || !diff.startsWith('+++ ', start))) addedLineCount++
    else if (diff[start] === '-' && (inHunk || !diff.startsWith('--- ', start))) removedLineCount++
    const lineEnd = diff.indexOf('\n', start)
    if (lineEnd === -1) break
    start = lineEnd + 1
  }
  return { addedLineCount, removedLineCount }
}
