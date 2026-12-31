import { describe, expect, it } from 'vitest'
import { resolveToolOutputAnchor, TOOL_OUTPUT_PAGE_SIZE, toolOutputAnchor, toolOutputPage, toolOutputPageCount, toolOutputPageForOffset } from './threadOutputWindow'

function reconstructed(value: string): string {
  return Array.from({ length: toolOutputPageCount(value) }, (_, index) => toolOutputPage(value, index).text).join('')
}

describe('bounded tool and command output pages', () => {
  it.each([0, 1, 31_999, 32_000, 32_001, 1_048_576, 8 * 1024 * 1024 + 101])('preserves all %i single-line characters while bounding mounted text', length => {
    const value = 'x'.repeat(length)
    const count = Math.max(1, Math.ceil(length / TOOL_OUTPUT_PAGE_SIZE))
    expect(toolOutputPageCount(value)).toBe(count)
    for (let index = 0; index < count; index++) {
      const page = toolOutputPage(value, index)
      expect(page.page).toBe(index)
      expect(page.text.length).toBeLessThanOrEqual(TOOL_OUTPUT_PAGE_SIZE + 1)
    }
    expect(reconstructed(value)).toBe(value)
  })

  it('keeps multiline text and surrogate pairs contiguous across pages', () => {
    const value = 'a'.repeat(TOOL_OUTPUT_PAGE_SIZE - 1) + '😀'
      + ('中文 output row\n').repeat(8_000) + 'end'
    expect(reconstructed(value)).toBe(value)
    for (let index = 0; index < toolOutputPageCount(value); index++) {
      const page = toolOutputPage(value, index)
      expect(page.text).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u)
      expect(page.text.length).toBeLessThanOrEqual(TOOL_OUTPUT_PAGE_SIZE + 1)
    }
    const pair = TOOL_OUTPUT_PAGE_SIZE - 1
    expect(toolOutputPageForOffset(value, pair)).toBe(1)
    expect(toolOutputPageForOffset(value, pair + 1)).toBe(1)
  })

  it('clamps stale or invalid pages without changing the source', () => {
    const value = 'first'.repeat(TOOL_OUTPUT_PAGE_SIZE)
    expect(toolOutputPage(value, -2).page).toBe(0)
    expect(toolOutputPage(value, Number.NaN).page).toBe(0)
    expect(toolOutputPage(value, 1.9).page).toBe(1)
    expect(toolOutputPage(value, 999).page).toBe(4)
    expect(toolOutputPageForOffset(value, -100)).toBe(0)
    expect(toolOutputPageForOffset(value, Number.MAX_SAFE_INTEGER)).toBe(4)
    expect(reconstructed(value)).toBe(value)
  })

  it('maps either prefix or suffix previews to the same visible character in the full result', () => {
    const prefix = 'line 0\nline 1\n'
    const suffix = 'last line 1\nlast line 2'
    const value = prefix + 'middle'.repeat(180_000) + suffix
    expect(resolveToolOutputAnchor(value, toolOutputAnchor(prefix, 7, 0))).toBe(7)
    const mapped = resolveToolOutputAnchor(value, toolOutputAnchor(suffix, 3, 0, { offset: 0, length: suffix.length, origin: 'suffix' }))!
    expect(mapped).toBe(value.length - suffix.length + 3)
    const page = toolOutputPage(value, toolOutputPageForOffset(value, mapped))
    expect(page.text[mapped - page.start]).toBe(suffix[3])
    expect(resolveToolOutputAnchor(value, toolOutputAnchor('absent preview', 0, 0))).toBeUndefined()
    expect(resolveToolOutputAnchor(value, toolOutputAnchor('', 0, 0))).toBeUndefined()
  })

  it('retains only bounded reading context when a live suffix remounts before the full read returns', () => {
    const prefix = 'prior output\n'.repeat(100_000)
    const preview = Array.from({ length: 300 }, (_, index) => 'unique live row ' + index + '\n').join('')
    const offset = preview.indexOf('unique live row 150') + 7
    const anchor = toolOutputAnchor(preview, offset, -2, { offset: 0, length: preview.length, origin: 'suffix' })
    expect(anchor.text.length).toBeLessThanOrEqual(192)
    const restored = structuredClone(anchor)
    const value = prefix + preview
    const absolute = resolveToolOutputAnchor(value, restored)!
    expect(absolute).toBe(prefix.length + offset)
    expect(restored.top).toBe(-2)
    const page = toolOutputPage(value, toolOutputPageForOffset(value, absolute))
    expect(page.text[absolute - page.start]).toBe(preview[offset])
  })

  it.each(['prefix', 'suffix'] as const)('restores the original repeated %s log range instead of another identical line', origin => {
    const row = 'repeat line\n'
    const preview = row.repeat(200)
    const full = row.repeat(10_000)
    const offset = row.length * 150 + 3
    const anchor = toolOutputAnchor(preview, offset, -4, { offset: 0, length: preview.length, origin })
    expect(resolveToolOutputAnchor(full, structuredClone(anchor))).toBe(
      (origin === 'suffix' ? full.length - preview.length : 0) + offset,
    )
    expect(anchor.text.length).toBeLessThanOrEqual(192)
  })

  it('retains page offset within the original preview and rejects ambiguous unmatched anchors', () => {
    const value = ('repeated output row\n').repeat(10_000)
    const page = toolOutputPage(value, 2)
    const anchor = toolOutputAnchor(page.text, 1000, -3, { offset: page.start, length: value.length, origin: 'prefix' })
    expect(resolveToolOutputAnchor(value + 'new end', anchor)).toBe(page.start + 1000)
    const wrongRange = { ...anchor, sourceOffset: 0 }
    expect(resolveToolOutputAnchor(value, wrongRange)).toBeUndefined()
  })
})
