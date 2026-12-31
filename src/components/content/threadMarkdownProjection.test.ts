import { describe, expect, it } from 'vitest'
import { parseMessageBlocks, type MessageBlock } from './threadMarkdownBlocks'
import { appendPlainMarkdownParagraph, isSafePlainMarkdownText, retainMarkdownBlocks } from './threadMarkdownProjection'

const paragraph = (value: string): MessageBlock => ({ kind: 'paragraph', value })
const clone = <Value>(value: Value): Value => structuredClone(value)

describe('Markdown blocks from a fresh authoritative parse', () => {
  it('retains a rich unchanged prefix and replaces only the growing last block without mutating either input', () => {
    const tick = String.fromCharCode(96)
    const prefix = [
      '# Title', 'Paragraph **with formatting**.',
      '- Parent\n  - Child', '- [x] Complete', '4. Fourth',
      '| Key | Value |\n| :--- | ---: |\n| a | b |',
      tick.repeat(3) + 'ts\nconst x = 1\n' + tick.repeat(3),
      '$$\nx^2\n$$', '![Preview](/fixture/first.png)', '---',
    ].join('\n\n')
    const previous = parseMessageBlocks(prefix + '\n\nGrowing')
    const next = parseMessageBlocks(prefix + '\n\nGrowing tail')
    const nextObjects = next.slice()
    Object.freeze(previous)
    Object.freeze(next)

    const result = retainMarkdownBlocks(previous, next)

    expect(result).toEqual(next)
    expect(result).not.toBe(next)
    expect(result).not.toBe(previous)
    expect(result.at(-1)).not.toBe(previous.at(-1))
    previous.slice(0, -1).forEach((block, index) => expect(result[index]).toBe(block))
    next.forEach((block, index) => expect(block).toBe(nextObjects[index]))
    expect(new Set(previous.map(block => block.kind))).toEqual(new Set([
      'heading', 'paragraph', 'unorderedList', 'taskList', 'orderedList',
      'table', 'codeBlock', 'mathBlock', 'image', 'thematicBreak',
    ]))
  })

  it('retains the whole array when normalization or appended definitions do not change parsed blocks', () => {
    const source = '# Title\n\nParagraph\n\n[reference][r]'
    const previous = parseMessageBlocks(source)
    expect(retainMarkdownBlocks(previous, parseMessageBlocks(source.replace(/\n/g, '\r\n')))).toBe(previous)
    expect(retainMarkdownBlocks(previous, parseMessageBlocks(source + '\n\n[r]: https://example.test/ "Title"'))).toBe(previous)
    expect(retainMarkdownBlocks(undefined, previous)).toBe(previous)
    expect(retainMarkdownBlocks(previous, previous)).toBe(previous)
    const empty: MessageBlock[] = []
    expect(retainMarkdownBlocks(empty, [])).toBe(empty)
  })

  it.each([
    ['Setext heading', 'Title', 'Title\n---'],
    ['table reclassification', '| Key | Value |\n| a | b |', '| Key | Value |\n| --- | --- |\n| a | b |'],
    ['task parser selection', 'Ordinary\n\n- [x]', 'Ordinary\n\n- [x] Done'],
    ['closing fence', '```ts\nconst x = 1', '```ts\nconst x = 1\n```\n\nAfter'],
    ['closing math', '$$\nx^2', '$$\nx^2\n$$\n\nAfter'],
    ['corrected middle', 'First.\n\nMiddle.\n\nLast.', 'First.\n\nReplacement.\n\nLast.'],
    ['deleted block', 'First.\n\nMiddle.\n\nLast.', 'First.\n\nLast.'],
    ['inserted block', 'First.\n\nLast.', 'First.\n\nInserted.\n\nLast.'],
  ])('keeps the complete parser authoritative for %s', (_, before, after) => {
    const previous = parseMessageBlocks(before)
    const fresh = parseMessageBlocks(after)
    const result = retainMarkdownBlocks(previous, fresh)
    expect(result).toEqual(fresh)
    result.forEach((block, index) => {
      if (previous[index] && !Object.is(block, previous[index])) expect(block).toBe(fresh[index])
    })
    expect(result).not.toBe(previous)
  })

  it('keeps same-index neighbors current without moving a saved block identity across insertion or deletion', () => {
    const previous = parseMessageBlocks('First.\n\nMiddle.\n\nLast.')
    const corrected = retainMarkdownBlocks(previous, parseMessageBlocks('First.\n\nReplacement.\n\nLast.'))
    expect(corrected[0]).toBe(previous[0])
    expect(corrected[1]).not.toBe(previous[1])
    expect(corrected[2]).toBe(previous[2])
    const deleted = retainMarkdownBlocks(previous, parseMessageBlocks('First.\n\nLast.'))
    expect(deleted[0]).toBe(previous[0])
    expect(deleted[1]).not.toBe(previous[2])
    const inserted = retainMarkdownBlocks(previous, parseMessageBlocks('First.\n\nInserted.\n\nMiddle.\n\nLast.'))
    expect(inserted[0]).toBe(previous[0])
    expect(inserted[2]).not.toBe(previous[1])
    expect(inserted[3]).not.toBe(previous[2])
  })
})

describe('strict plain-text append projection', () => {
  it('extends one ordinary paragraph without reparsing and keeps the result authoritative', () => {
    const before = '普通文本 with spaces'
    const after = before + ' and more words'
    const previous = parseMessageBlocks(before)
    const result = appendPlainMarkdownParagraph(previous, before, after)

    expect(result).toEqual(parseMessageBlocks(after))
    expect(result).not.toBe(previous)
    expect(result?.[0]).not.toBe(previous[0])
  })

  it.each([
    '\0', '\n', '\r', '\x60', '*', '_', '~', '+', '-', '[', ']', '(', ')', '!', '#', '>', '|', '$', ':', '/', '.', '@',
  ])('rejects ambiguous append marker %s', (marker) => {
    expect(isSafePlainMarkdownText(marker)).toBe(false)
    const previous = parseMessageBlocks('plain text')
    expect(appendPlainMarkdownParagraph(previous, 'plain text', 'plain text' + marker)).toBeUndefined()
  })

  it('rejects URL boundary completion and corrections', () => {
    const previous = parseMessageBlocks('https://example')
    expect(appendPlainMarkdownParagraph(previous, 'https://example', 'https://example.com')).toBeUndefined()
    expect(appendPlainMarkdownParagraph(previous, 'https://example', 'changed text')).toBeUndefined()
  })

  it('requires the cached paragraph to match the normalized previous source', () => {
    const previous = [{ kind: 'paragraph', value: 'different cached value' } satisfies MessageBlock]
    expect(appendPlainMarkdownParagraph(previous, 'plain text', 'plain text more')).toBeUndefined()
  })

  it('normalizes trailing source whitespace exactly like the authoritative parser', () => {
    const before = 'plain text   '
    const after = before + ' continued'
    const previous = parseMessageBlocks(before)
    const result = appendPlainMarkdownParagraph(previous, before, after)
    expect(previous).toEqual([{ kind: 'paragraph', value: 'plain text' }])
    expect(result).toEqual(parseMessageBlocks(after))
    expect(result).toEqual([{ kind: 'paragraph', value: after.trim() }])
  })
})

const differentFields: Array<[string, MessageBlock, MessageBlock]> = [
  ['paragraph value', paragraph('old'), paragraph('new')],
  ['block kind', paragraph('same'), { kind: 'blockquote', value: 'same' }],
  ['blockquote value', { kind: 'blockquote', value: 'old' }, { kind: 'blockquote', value: 'new' }],
  ['heading level', { kind: 'heading', level: 1, value: 'same' }, { kind: 'heading', level: 2, value: 'same' }],
  ['heading value', { kind: 'heading', level: 1, value: 'old' }, { kind: 'heading', level: 1, value: 'new' }],
  ['code language', { kind: 'codeBlock', language: 'ts', value: 'same' }, { kind: 'codeBlock', language: 'js', value: 'same' }],
  ['code value', { kind: 'codeBlock', language: 'ts', value: 'old' }, { kind: 'codeBlock', language: 'ts', value: 'new' }],
  ['math value', { kind: 'mathBlock', value: 'x' }, { kind: 'mathBlock', value: 'y' }],
  ['ordered start', { kind: 'orderedList', start: 1, items: [{ paragraphs: ['same'] }] }, { kind: 'orderedList', start: 3, items: [{ paragraphs: ['same'] }] }],
  ['list paragraph', { kind: 'unorderedList', items: [{ paragraphs: ['old'] }] }, { kind: 'unorderedList', items: [{ paragraphs: ['new'] }] }],
  ['list item count', { kind: 'unorderedList', items: [] }, { kind: 'unorderedList', items: [{ paragraphs: ['new'] }] }],
  ['optional children', { kind: 'unorderedList', items: [{ paragraphs: ['same'] }] }, { kind: 'unorderedList', items: [{ paragraphs: ['same'], children: [] }] }],
  ['nested child', { kind: 'unorderedList', items: [{ paragraphs: ['same'], children: [{ kind: 'codeBlock', language: 'ts', value: 'same' }] }] }, { kind: 'unorderedList', items: [{ paragraphs: ['same'], children: [{ kind: 'codeBlock', language: 'js', value: 'same' }] }] }],
  ['task text', { kind: 'taskList', items: [{ text: 'old', checked: false }] }, { kind: 'taskList', items: [{ text: 'new', checked: false }] }],
  ['task state', { kind: 'taskList', items: [{ text: 'same', checked: false }] }, { kind: 'taskList', items: [{ text: 'same', checked: true }] }],
  ['task count', { kind: 'taskList', items: [] }, { kind: 'taskList', items: [{ text: 'same', checked: true }] }],
  ['table header', { kind: 'table', headers: ['old'], rows: [['same']], alignments: [null] }, { kind: 'table', headers: ['new'], rows: [['same']], alignments: [null] }],
  ['table cell', { kind: 'table', headers: ['same'], rows: [['old']], alignments: [null] }, { kind: 'table', headers: ['same'], rows: [['new']], alignments: [null] }],
  ['table row count', { kind: 'table', headers: ['same'], rows: [], alignments: [null] }, { kind: 'table', headers: ['same'], rows: [['same']], alignments: [null] }],
  ['table cell count', { kind: 'table', headers: ['same'], rows: [[]], alignments: [null] }, { kind: 'table', headers: ['same'], rows: [['same']], alignments: [null] }],
  ['table alignment', { kind: 'table', headers: ['same'], rows: [['same']], alignments: [null] }, { kind: 'table', headers: ['same'], rows: [['same']], alignments: ['right'] }],
  ['image URL', { kind: 'image', url: '/old.png', alt: 'same', markdown: 'same' }, { kind: 'image', url: '/new.png', alt: 'same', markdown: 'same' }],
  ['image alt', { kind: 'image', url: '/same.png', alt: 'old', markdown: 'same' }, { kind: 'image', url: '/same.png', alt: 'new', markdown: 'same' }],
  ['image source', { kind: 'image', url: '/same.png', alt: 'same', markdown: 'old' }, { kind: 'image', url: '/same.png', alt: 'same', markdown: 'new' }],
]

describe('exhaustive renderer-visible block fields', () => {
  it.each(differentFields)('invalidates only the owner when changing %s', (_, before, after) => {
    const previous = [paragraph('Before'), before, paragraph('After')]
    const next = [paragraph('Before'), after, paragraph('After')]
    const result = retainMarkdownBlocks(previous, next)
    expect(result).toEqual(next)
    expect(result[0]).toBe(previous[0])
    expect(result[1]).toBe(after)
    expect(result[2]).toBe(previous[2])
  })

  it('retains every equal structural kind including nested lists and empty optional children', () => {
    const previous = differentFields.map(([, before]) => clone(before))
    previous.push({ kind: 'thematicBreak' })
    const next = clone(previous)
    expect(retainMarkdownBlocks(previous, next)).toBe(previous)
  })
})

/* Browser-only component interaction coverage lives in scripts/test-markdown-projection-browser.mjs. */
