export const TOOL_OUTPUT_PAGE_SIZE = 32_000
const OUTPUT_ANCHOR_CONTEXT = 192

export type ToolOutputAnchor = {
  text: string
  offset: number
  top: number
  sourceOffset: number
  sourceLength: number
  origin: 'prefix' | 'suffix'
}

function textBoundary(value: string, offset: number): number {
  const previous = value.charCodeAt(offset - 1)
  const next = value.charCodeAt(offset)
  return previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff ? offset - 1 : offset
}

export function toolOutputPageCount(value: string): number {
  return Math.max(1, Math.ceil(value.length / TOOL_OUTPUT_PAGE_SIZE))
}

export function toolOutputPage(value: string, requestedPage: number) {
  const page = Math.max(0, Math.min(Number.isFinite(requestedPage) ? Math.trunc(requestedPage) : 0, toolOutputPageCount(value) - 1))
  const start = textBoundary(value, page * TOOL_OUTPUT_PAGE_SIZE)
  const end = Math.min(value.length, textBoundary(value, (page + 1) * TOOL_OUTPUT_PAGE_SIZE))
  return { page, start, end, text: value.slice(start, end) }
}

/** A remounted disclosure needs only a short context around the reading
 * character to resolve a prefix/suffix preview against the complete item. */
export function toolOutputAnchor(
  value: string,
  offset: number,
  top: number,
  source: { offset: number; length: number; origin: 'prefix' | 'suffix' } = { offset: 0, length: value.length, origin: 'prefix' },
): ToolOutputAnchor {
  const target = Math.max(0, Math.min(Number.isFinite(offset) ? Math.trunc(offset) : 0, Math.max(0, value.length - 1)))
  const start = textBoundary(value, Math.max(0, target - OUTPUT_ANCHOR_CONTEXT / 2))
  const end = Math.min(value.length, textBoundary(value, start + OUTPUT_ANCHOR_CONTEXT))
  return {
    text: value.slice(start, end), offset: target - start, top,
    sourceOffset: source.offset + target, sourceLength: source.length, origin: source.origin,
  }
}

/** Prefer the known preview range, so repeated log lines retain their
 * original position. An unmatched ambiguous context cannot identify a row. */
export function resolveToolOutputAnchor(value: string, anchor: ToolOutputAnchor): number | undefined {
  if (!anchor.text) return undefined
  const target = (anchor.origin === 'suffix' ? value.length - anchor.sourceLength : 0) + anchor.sourceOffset
  const start = target - anchor.offset
  if (start >= 0 && value.startsWith(anchor.text, start)) return target
  const first = value.indexOf(anchor.text)
  return first >= 0 && first === value.lastIndexOf(anchor.text) ? first + anchor.offset : undefined
}

export function toolOutputPageForOffset(value: string, offset: number): number {
  const target = Math.max(0, Math.min(Number.isFinite(offset) ? Math.trunc(offset) : 0, Math.max(0, value.length - 1)))
  const page = Math.min(Math.floor(target / TOOL_OUTPUT_PAGE_SIZE), toolOutputPageCount(value) - 1)
  // A low surrogate at a nominal boundary belongs to the following page.
  return page + 1 < toolOutputPageCount(value) && toolOutputPage(value, page).end <= target ? page + 1 : page
}
