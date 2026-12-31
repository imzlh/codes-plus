import { describe, expect, it } from 'vitest'
import { parseInlineSegments } from './threadInlineSegments'
import { canSkipLinkifyPretest, parseMessageBlocksWithMarkdownIt } from './threadMarkdownItParser'
import MarkdownIt from 'markdown-it'

const backtick = String.fromCharCode(96)

describe('linkify pretest fast path', () => {
  const linkify = new MarkdownIt({ linkify: true }).linkify
  it.each([
    'ordinary prose with no address-like punctuation',
    'escaped punctuation is still ordinary text',
    'math and words only x^2 + y^2',
  ])('skips the stock pretest for %s', (value) => {
    expect(canSkipLinkifyPretest(value)).toBe(true)
    expect(linkify.pretest(value)).toBe(false)
  })

  it.each([
    'https://example.com', 'file:///tmp/a.txt', '//example.com/path',
    'www.example.com', 'person@example.com', 'localhost:3000',
    'example.com', 'scheme:value',
  ])('keeps every address-like trigger on the original path: %s', (value) => {
    expect(canSkipLinkifyPretest(value)).toBe(false)
  })

  it('does not change parsed output for ordinary prose and positive links', () => {
    expect(parseInlineSegments('ordinary prose with no address-like punctuation')).toEqual([
      { kind: 'text', value: 'ordinary prose with no address-like punctuation' },
    ])
    expect(parseInlineSegments('Visit https://example.com and person@example.com')).toEqual([
      { kind: 'text', value: 'Visit ' },
      { kind: 'url', value: 'https://example.com', href: 'https://example.com' },
      { kind: 'text', value: ' and ' },
      { kind: 'url', value: 'person@example.com', href: 'mailto:person@example.com' },
    ])
  })
})

describe('markdown-it message block extraction', () => {
  it('keeps authored inline Markdown in extracted paragraphs and headings', () => {
    const paragraph = 'Read [file](src/App.vue:10) and ' + backtick + '<unsafe>' + backtick + ' with ~~formatting~~.'
    expect(parseMessageBlocksWithMarkdownIt([
      '# **Title** with $x^2$',
      '',
      paragraph,
    ].join('\n'))).toEqual([
      { kind: 'heading', level: 1, value: '**Title** with $x^2$' },
      { kind: 'paragraph', value: paragraph },
    ])
  })

  it('keeps multiple paragraph images equivalent when no code span is present', () => {
    expect(parseMessageBlocksWithMarkdownIt('Before ![one](/tmp/one.png) between ![two](/tmp/two.png) after')).toEqual([
      { kind: 'paragraph', value: 'Before' },
      {
        kind: 'image',
        url: '/codex-local-image?path=%2Ftmp%2Fone.png',
        alt: 'one',
        markdown: '![one](/tmp/one.png)',
      },
      { kind: 'paragraph', value: 'between' },
      {
        kind: 'image',
        url: '/codex-local-image?path=%2Ftmp%2Ftwo.png',
        alt: 'two',
        markdown: '![two](/tmp/two.png)',
      },
      { kind: 'paragraph', value: 'after' },
    ])
  })

  it('keeps image syntax inside an inline code span as paragraph text', () => {
    expect(parseMessageBlocksWithMarkdownIt('Use `![one](/tmp/one.png)` as an example.')).toEqual([
      { kind: 'paragraph', value: 'Use `![one](/tmp/one.png)` as an example.' },
    ])
  })

  it('normalizes CRLF, lone carriage returns, and NUL before converting blocks', () => {
    expect(parseMessageBlocksWithMarkdownIt('# Title\r\n\r\nFirst\0value\rSecond\r\r- Item')).toEqual([
      { kind: 'heading', level: 1, value: 'Title' },
      { kind: 'paragraph', value: 'First\uFFFDvalue\nSecond' },
      { kind: 'unorderedList', items: [{ paragraphs: ['Item'] }] },
    ])
  })

  it('keeps reference definitions out of displayed content', () => {
    expect(parseMessageBlocksWithMarkdownIt('[reference][r]\n\n[r]: https://example.com/ "Title"')).toEqual([
      { kind: 'paragraph', value: '[reference][r]' },
    ])
  })

  it('preserves checkbox text and state across ordinary and nested task lists', () => {
    expect(parseMessageBlocksWithMarkdownIt([
      '- [x] Parent',
      '  - [ ] Child',
      '- Regular',
      '- [X] Done',
    ].join('\n'))).toEqual([
      {
        kind: 'unorderedList',
        items: [
          {
            paragraphs: ['[x] Parent'],
            children: [{ kind: 'taskList', items: [{ checked: false, text: 'Child' }] }],
          },
          { paragraphs: ['Regular'] },
        ],
      },
      { kind: 'taskList', items: [{ checked: true, text: 'Done' }] },
    ])
  })

  it('keeps partial task markers literal until the streamed item is complete', () => {
    expect(parseMessageBlocksWithMarkdownIt('- [x]')).toEqual([
      { kind: 'unorderedList', items: [{ paragraphs: ['[x]'] }] },
    ])
    expect(parseMessageBlocksWithMarkdownIt('- [x] Done')).toEqual([
      { kind: 'taskList', items: [{ checked: true, text: 'Done' }] },
    ])
    expect(parseMessageBlocksWithMarkdownIt('- [ ] Later')).toEqual([
      { kind: 'taskList', items: [{ checked: false, text: 'Later' }] },
    ])
  })

  it('preserves display math blocks without changing inline math rendering', () => {
    expect(parseMessageBlocksWithMarkdownIt('$$\nE = mc^2\n$$\n\nEnergy $x^2$.')).toEqual([
      { kind: 'mathBlock', value: 'E = mc^2' },
      { kind: 'paragraph', value: 'Energy $x^2$.' },
    ])
    expect(parseInlineSegments('Energy $x^2$.')).toEqual([
      { kind: 'text', value: 'Energy ' },
      { kind: 'math', value: 'x^2', displayMode: false },
      { kind: 'text', value: '.' },
    ])
  })

  it('keeps complete inline parsing after extracting ordinary and task-bearing blocks', () => {
    parseMessageBlocksWithMarkdownIt('Ordinary **paragraph** at https://example.com/.')
    parseMessageBlocksWithMarkdownIt('- [x] Finished')

    expect(parseInlineSegments('**Bold** [docs](https://example.com/ "Read") and ' + backtick + 'code' + backtick)).toEqual([
      { kind: 'bold', value: 'Bold' },
      { kind: 'text', value: ' ' },
      { kind: 'url', value: 'docs', href: 'https://example.com/', title: 'Read' },
      { kind: 'text', value: ' and ' },
      { kind: 'code', value: 'code' },
    ])
  })

  it('keeps empty source as the existing fallback paragraph', () => {
    expect(parseMessageBlocksWithMarkdownIt('')).toEqual([{ kind: 'paragraph', value: '' }])
    expect(parseMessageBlocksWithMarkdownIt(' \r\n')).toEqual([{ kind: 'paragraph', value: ' \r\n' }])
  })
})
