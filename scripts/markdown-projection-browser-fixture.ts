import { createApp, h, nextTick, ref, shallowRef } from 'vue'
import '../src/style.css'
import ThreadMessageMarkdown from '../src/components/content/ThreadMessageMarkdown.vue'
import { escapeHtml, parseMessageBlocks, renderListItemContentAsHtml } from '../src/components/content/threadMarkdownBlocks'
import { retainMarkdownBlocks } from '../src/components/content/threadMarkdownProjection'
import { parseInlineSegments } from '../src/components/content/threadInlineSegments'
import { toBrowseUrl as buildBrowseUrl } from '../src/components/content/threadFileLinks'
import { mathRenderVersion } from '../src/components/content/threadMath'
import { setUiLanguage, t } from '../src/composables/useUiLanguage'
import type { InlineSegment } from '../src/components/content/threadInlineSegments'

setUiLanguage('en')

const cwd = ref('/fixture/original')
const highlightVersion = ref(1)
const firstImage = location.origin + '/fixture-a.svg'
const secondImage = location.origin + '/fixture-b.svg'
const fence = String.fromCharCode(96).repeat(3)
const prefix = [
  '# Stable heading',
  '',
  'Stable selected paragraph remains mounted.',
  '',
  '[Relative source](src/source.ts)',
  '',
  '- Old list item',
  '  - Nested unchanged child',
  '',
  fence + 'ts',
  'const stableCode = 1',
  fence,
  '',
  '$$',
  'x^2 + y^2',
  '$$',
  '',
  '![First image](' + firstImage + ')',
  '',
].join('\n')
let body = prefix + '\nTrailing paragraph'
const blocks = shallowRef(parseMessageBlocks(body))
const inlineCalls = new Map<string, number>()
let listCalls = 0
let highlightCalls = 0
let gallery: { images: string[]; index: number } | null = null

function getInlineSegments(text: string): InlineSegment[] {
  inlineCalls.set(text, (inlineCalls.get(text) ?? 0) + 1)
  return parseInlineSegments(text)
}

function toBrowseUrl(path: string): string {
  return buildBrowseUrl(path, cwd.value)
}

function highlight(language: string, value: string): string {
  highlightCalls++
  return '<span data-fixture-highlight="' + String(highlightVersion.value) + '">' + escapeHtml(value) + '</span>'
}

function renderList(item: Parameters<typeof renderListItemContentAsHtml>[0]): string {
  listCalls++
  return renderListItemContentAsHtml(item, {
    getInlineSegments,
    toBrowseUrl,
    renderHighlightedCodeAsHtml: highlight,
  })
}

function setText(next: string): void {
  body = next
  blocks.value = retainMarkdownBlocks(blocks.value, parseMessageBlocks(body))
}

const fixture = {
  ready: false,
  getBody: () => body,
  append: (text: string) => setText(body + text),
  setText,
  setCwd: (value: string) => { cwd.value = value },
  setLanguage: (value: 'en' | 'zh-CN') => setUiLanguage(value),
  setHighlightVersion: (value: number) => { highlightVersion.value = value },
  bumpMathVersion: () => { mathRenderVersion.value++ },
  getCopyLabel: () => t('Copy code'),
  getCounts: () => ({ listCalls, highlightCalls, inlineCalls: Object.fromEntries(inlineCalls) }),
  getGallery: () => gallery,
  addSecondImage: () => setText(body + '\n\n![Second image](' + secondImage + ')'),
  firstImage,
  secondImage,
}

declare global {
  interface Window {
    __markdownFixture: typeof fixture
    __markdownSelectedNode?: Text
    __markdownCopyNode?: HTMLElement
    __markdownFirstImage?: HTMLElement
  }
}

window.__markdownFixture = fixture
fixture.ready = true

createApp({
  setup() {
    return () => h(ThreadMessageMarkdown, {
      messageId: 'synthetic-thread/turn/reply',
      blocks: blocks.value,
      cwd: cwd.value,
      highlightVersion: highlightVersion.value,
      mathRenderVersion: mathRenderVersion.value,
      getInlineSegments,
      toBrowseUrl,
      renderListItemContentAsHtml: renderList,
      renderHighlightedCodeAsHtml: highlight,
      onOpenImage: (images: string[], index: number) => { gallery = { images, index } },
    })
  },
}).mount('#app')

void nextTick()
