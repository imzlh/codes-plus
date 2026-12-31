import type { ListItem, MessageBlock } from './threadMarkdownBlocks'

// This guard is intentionally narrower than Markdown's full grammar. It only
// permits a suffix that cannot start or close a Markdown construct and cannot
// change linkify-it's result at the boundary. Any ambiguous text falls back to
// the authoritative complete parser.
const PLAIN_APPEND_UNSAFE = /[\u0000\r\n\\\x60*_~+\-\[\]\(\)!#><|$:@./]/u

export function isSafePlainMarkdownText(value: string): boolean {
  return value.length > 0 && !PLAIN_APPEND_UNSAFE.test(value) && !/localhost/iu.test(value)
}

/**
 * Extend a previously parsed ordinary paragraph without reparsing the full
 * accumulated message. This is an exact fast path for plain text only; callers
 * must use the normal parser when it returns undefined.
 */
export function appendPlainMarkdownParagraph(
  previous: MessageBlock[] | undefined,
  previousText: string,
  nextText: string,
): MessageBlock[] | undefined {
  if (!previous || nextText.length <= previousText.length || !nextText.startsWith(previousText)) return undefined
  const suffix = nextText.slice(previousText.length)
  if (!isSafePlainMarkdownText(previousText) || !isSafePlainMarkdownText(suffix)) return undefined
  if (previous.length !== 1 || previous[0]?.kind !== 'paragraph') return undefined
  if (previous[0].value !== previousText.trim()) return undefined

  const value = nextText.trim()
  if (value === previous[0].value) return previous
  return [{ kind: 'paragraph', value }]
}

function sameValues<Value>(previous: readonly Value[], next: readonly Value[]): boolean {
  return previous === next || previous.length === next.length
    && previous.every((value, index) => value === next[index])
}

function sameChildren(previous: MessageBlock[] | undefined, next: MessageBlock[] | undefined): boolean {
  if (previous === next) return true
  return previous !== undefined && next !== undefined
    && previous.length === next.length
    && previous.every((block, index) => sameBlock(block, next[index]))
}

function sameListItems(previous: ListItem[], next: ListItem[]): boolean {
  return previous === next || previous.length === next.length
    && previous.every((item, index) => sameValues(item.paragraphs, next[index].paragraphs)
      && sameChildren(item.children, next[index].children))
}

function sameBlock(previous: MessageBlock, next: MessageBlock): boolean {
  if (previous === next) return true
  if (previous.kind !== next.kind) return false

  switch (previous.kind) {
    case 'paragraph':
      return next.kind === 'paragraph' && previous.value === next.value
    case 'heading':
      return next.kind === 'heading' && previous.level === next.level && previous.value === next.value
    case 'blockquote':
      return next.kind === 'blockquote' && previous.value === next.value
    case 'unorderedList':
      return next.kind === 'unorderedList' && sameListItems(previous.items, next.items)
    case 'orderedList':
      return next.kind === 'orderedList' && previous.start === next.start && sameListItems(previous.items, next.items)
    case 'taskList':
      return next.kind === 'taskList' && previous.items.length === next.items.length
        && previous.items.every((item, index) => item.text === next.items[index].text
          && item.checked === next.items[index].checked)
    case 'table':
      return next.kind === 'table' && sameValues(previous.headers, next.headers)
        && sameValues(previous.alignments, next.alignments) && previous.rows.length === next.rows.length
        && previous.rows.every((row, index) => sameValues(row, next.rows[index]))
    case 'codeBlock':
      return next.kind === 'codeBlock' && previous.language === next.language && previous.value === next.value
    case 'mathBlock':
      return next.kind === 'mathBlock' && previous.value === next.value
    case 'thematicBreak':
      return true
    case 'image':
      return next.kind === 'image' && previous.url === next.url && previous.alt === next.alt
        && previous.markdown === next.markdown
    default: {
      const exhaustive: never = previous
      void exhaustive
      return false
    }
  }
}

/** Reuse only equal output from a fresh, complete Markdown parse at the same
 * indices. Later syntax may reinterpret any block, so never freeze source
 * prefixes. Inputs stay immutable; no inter-version history is retained. */
export function retainMarkdownBlocks(previous: MessageBlock[] | undefined, next: MessageBlock[]): MessageBlock[] {
  if (!previous) return next
  let retained = next
  for (let index = 0; index < next.length; index++) {
    const old = previous[index]
    if (!old || old === next[index] || !sameBlock(old, next[index])) continue
    if (retained === next) retained = next.slice()
    retained[index] = old
  }
  return previous.length === retained.length && retained.every((block, index) => block === previous[index])
    ? previous : retained
}
