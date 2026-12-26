import { describe, expect, it } from 'vitest'
import type { UiFileChange } from '../../types/codex'
import { createDiffPages, diffFiles, diffRows } from './threadDiffView'

const edit: UiFileChange = {
  operation: 'update', path: 'README.md', movedToPath: null, diff: '', addedLineCount: 0, removedLineCount: 0,
}

describe('thread diff rendering', () => {
  it('sorts directories before files naturally and presents both sides of a rename', () => {
    const files = diffFiles([
      edit,
      { ...edit, path: '/repo/src/part10.ts' },
      { ...edit, path: '/repo/renamed.ts', movedToPath: '/repo/src/part2.ts' },
      { ...edit, path: 'src/sub/file.ts' },
    ], '/repo')
    expect(files.map(file => file.path)).toEqual(['src/sub/file.ts', 'renamed.ts → src/part2.ts', 'src/part10.ts', 'README.md'])
  })

  it('counts gaps around insert-only and delete-only hunks without shifting line numbers', () => {
    const diff = ['--- a/README.md', '+++ b/README.md', '@@ -4,0 +5,2 @@', '+new', '+more', '@@ -7 +8,0 @@', '-old', '@@ -11 +12 @@', ' context'].join('\n')
    const rows = diffRows({ ...edit, diff })
    expect(rows.map(row => row.omitted || [row.text, row.oldLine, row.newLine])).toEqual([
      4, ['new', null, 5], ['more', null, 6], 2, ['old', 7, null], 3, ['context', 11, 12],
    ])
  })

  it('keeps metadata when there is no text hunk', () => {
    const diff = 'diff --git a/img.png b/img.png\nBinary files a/img.png and b/img.png differ'
    expect(diffRows({ ...edit, diff }).at(-1)?.text).toContain('Binary files')
  })

  it('resets line positions and hides file headers when merging multiple patches for the same file', () => {
    const header = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n'
    const diff = header + '@@ -4 +4 @@\n-before\n+after\n' + header + '@@ -3 +3 @@\n--- actual\n+++ actual\n'
    expect(createDiffPages({ ...edit, diff }).rows(0).map(row => row.omitted || row.text)).toEqual([
      3, 'before', 'after', 2, '-- actual', '++ actual',
    ])
  })

  it('jumps to any page of a 100,000-line change without shifting or repeating line numbers', () => {
    const diff = '@@ -0,0 +1,100000 @@\n+start\n' + '+entry\n'.repeat(99_998) + '+end\n'
    const pages = createDiffPages({ ...edit, diff })
    expect(pages.pageCount).toBe(200)
    const last = pages.rows(199)
    expect(last).toHaveLength(500)
    expect(last.at(-1)).toMatchObject({ text: 'end', newLine: 100_000, oldLine: null })
    expect(pages.rows(0)[0]).toMatchObject({ text: 'start', newLine: 1 })
    expect(pages.rows(123)[0].newLine).toBe(61_501)
    expect(pages.rows(199)[0].newLine).toBe(99_501)
  })

  it('carries the previous hunk end and both line numbers over a CRLF page boundary', () => {
    const diff = '--- a/a\r\n+++ b/a\r\n@@ -1,500 +1,500 @@\r\n' + ' same\r\n'.repeat(500)
      + '@@ -510,2 +510,2 @@\r\n-before\r\n+after\r\n context\r\n'
    const pages = createDiffPages({ ...edit, diff })
    expect(pages.pageCount).toBe(2)
    expect(pages.rows(1).map(row => row.omitted || [row.text, row.oldLine, row.newLine])).toEqual([
      9, ['before', 510, null], ['after', null, 510], ['context', 511, 511],
    ])
    expect(pages.rows(0).at(-1)).toMatchObject({ text: 'same', oldLine: 500, newLine: 500 })
  })

  it('splits a long line at a complete code point and resumes on the same logical line', () => {
    const limit = 32 * 1024
    const line = 'a'.repeat(limit - 1) + '🙂' + 'b'.repeat(limit + 1)
    const pages = createDiffPages({ ...edit, operation: 'delete', diff: line + '\r\nnext' })
    expect(pages.pageCount).toBe(3)
    const parts = [pages.rows(0), pages.rows(1), pages.rows(2)]
    expect(parts.every(rows => rows.reduce((n, row) => n + row.text.length, 0) <= limit)).toBe(true)
    expect(parts[1][0].text.startsWith('🙂')).toBe(true)
    expect(parts.map(rows => rows[0].text).join('')).toBe(line)
    expect(parts.flat().map(row => row.oldLine)).toEqual([1, 1, 1, 2])
    expect(parts[2][1].text).toBe('next')
  })
})
