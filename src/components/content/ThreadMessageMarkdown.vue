<template>
  <div
    class="message-text-flow"
    v-memo="[messageId, blocks, cwd, highlightVersion, mathRenderVersion, uiLanguage]"
  >
    <template
      v-for="(block, blockIndex) in blocks"
      :key="`block-${blockIndex}`"
    >
      <p v-if="block.kind === 'paragraph'" v-memo="blockMemo(block)" class="message-text">
        <ThreadInlineSegments :segments="getInlineSegments(block.value)" :to-browse-url="toBrowseUrl" />
      </p>
      <component
        :is="headingTag(block.level)"
        v-else-if="block.kind === 'heading'"
        v-memo="blockMemo(block)"
        class="message-heading"
        :class="headingClass(block.level)"
      >
        <ThreadInlineSegments :segments="getInlineSegments(block.value)" :to-browse-url="toBrowseUrl" />
      </component>
      <blockquote v-else-if="block.kind === 'blockquote'" v-memo="blockMemo(block)" class="message-blockquote">
        <ThreadInlineSegments :segments="getInlineSegments(block.value)" :to-browse-url="toBrowseUrl" />
      </blockquote>
      <ul v-else-if="block.kind === 'unorderedList'" v-memo="blockMemo(block)" class="message-list message-list-unordered">
        <li v-for="(item, itemIndex) in block.items" :key="`ul-${blockIndex}-${itemIndex}`" class="message-list-item">
          <div class="message-list-item-content" v-html="renderListItemContentAsHtml(item)" />
        </li>
      </ul>
      <ul v-else-if="block.kind === 'taskList'" v-memo="blockMemo(block)" class="message-list message-task-list">
        <li v-for="(item, itemIndex) in block.items" :key="`task-${blockIndex}-${itemIndex}`" class="message-task-item">
          <span class="message-task-checkbox" :data-checked="item.checked">{{ item.checked ? '☑' : '☐' }}</span>
          <div class="message-list-item-text">
            <ThreadInlineSegments :segments="getInlineSegments(item.text)" :to-browse-url="toBrowseUrl" />
          </div>
        </li>
      </ul>
      <ol
        v-else-if="block.kind === 'orderedList'"
        v-memo="blockMemo(block)"
        class="message-list message-list-ordered"
        :start="block.start"
      >
        <li v-for="(item, itemIndex) in block.items" :key="`ol-${blockIndex}-${itemIndex}`" class="message-list-item">
          <div class="message-list-item-content" v-html="renderListItemContentAsHtml(item)" />
        </li>
      </ol>
      <div v-else-if="block.kind === 'table'" v-memo="blockMemo(block)" class="message-table-wrap">
        <table class="message-table">
          <thead>
            <tr>
              <th
                v-for="(cell, cellIndex) in block.headers"
                :key="`th-${blockIndex}-${cellIndex}`"
                class="message-table-head-cell"
                :style="{ textAlign: block.alignments[cellIndex] ?? 'left' }"
              >
                <ThreadInlineSegments :segments="getInlineSegments(cell)" :to-browse-url="toBrowseUrl" />
              </th>
            </tr>
          </thead>
          <tbody v-if="block.rows.length > 0">
            <tr v-for="(row, rowIndex) in block.rows" :key="`tr-${blockIndex}-${rowIndex}`" class="message-table-body-row">
              <td
                v-for="(cell, cellIndex) in row"
                :key="`td-${blockIndex}-${rowIndex}-${cellIndex}`"
                class="message-table-cell"
                :style="{ textAlign: block.alignments[cellIndex] ?? 'left' }"
              >
                <ThreadInlineSegments :segments="getInlineSegments(cell)" :to-browse-url="toBrowseUrl" />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-else-if="block.kind === 'codeBlock'" v-memo="blockMemo(block)" class="message-code-block">
        <div class="message-code-toolbar">
          <span class="message-code-language">{{ formatCodeLanguageLabel(block.language) }}</span>
          <button
            class="message-code-copy"
            type="button"
            data-code-copy="true"
            :aria-label="t('Copy code')"
            :data-tooltip="t('Copy code')"
          >
            <IconCodexCopy class="message-code-copy-icon message-code-copy-icon--copy" aria-hidden="true" />
            <IconCodexCheckMd class="message-code-copy-icon message-code-copy-icon--check" aria-hidden="true" />
          </button>
        </div>
        <pre class="message-code-pre"><code class="hljs" v-html="renderHighlightedCodeAsHtml(block.language, block.value)"></code></pre>
      </div>
      <div
        v-else-if="block.kind === 'mathBlock'"
        v-memo="blockMemo(block)"
        class="message-math-block"
        v-html="renderMathToHtml(block.value, true)"
      />
      <hr v-else-if="block.kind === 'thematicBreak'" v-memo="blockMemo(block)" class="message-divider" />
      <ThreadImageThumbnail
        v-else
        v-memo="blockMemo(block)"
        :src="block.url"
        :alt="block.alt || t('Image preview')"
        variant="markdown"
        @open="openImage(blockIndex)"
      />
    </template>
  </div>
</template>

<script setup lang="ts">
import {
  formatCodeLanguageLabel,
  headingClass,
  headingTag,
} from './threadMarkdownBlocks'
import type { ListItem, MessageBlock } from './threadMarkdownBlocks'
import type { InlineSegment } from './threadInlineSegments'
import { renderMathToHtml } from './threadMath'
import ThreadInlineSegments from './ThreadInlineSegments.vue'
import ThreadImageThumbnail from './ThreadImageThumbnail.vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import {
  IconCodexCheckMd,
  IconCodexCopy,
} from '../icons/codex'

const { t, uiLanguage } = useUiLanguage()
const props = defineProps<{
  messageId: string
  blocks: MessageBlock[]
  cwd: string
  highlightVersion: number
  mathRenderVersion: number
  getInlineSegments: (text: string) => InlineSegment[]
  toBrowseUrl: (pathValue: string) => string
  renderListItemContentAsHtml: (item: ListItem) => string
  renderHighlightedCodeAsHtml: (language: string, value: string) => string
}>()

const emit = defineEmits<{
  'open-image': [images: string[], index: number]
}>()

function blockMemo(block: MessageBlock): readonly unknown[] {
  return [props.messageId, block, props.cwd, props.highlightVersion, props.mathRenderVersion, uiLanguage.value]
}

function openImage(blockIndex: number): void {
  const images = props.blocks.filter((block) => block.kind === 'image')
  emit('open-image', images.map((block) => block.url), images.findIndex((block) => block === props.blocks[blockIndex]))
}
</script>

<style scoped>
@reference "tailwindcss";

.message-text-flow {
  @apply flex flex-col gap-2;
}

.message-text {
  @apply m-0 whitespace-pre-wrap break-words text-slate-800;
  font-size: var(--codex-chat-font-size);
  line-height: var(--codex-chat-line-height);
  overflow-wrap: anywhere;
}

.message-heading {
  @apply m-0 text-slate-900 tracking-tight;
}

.message-heading-h1 {
  @apply text-2xl font-semibold leading-tight;
}

.message-heading-h2 {
  @apply text-xl font-semibold leading-tight;
}

.message-heading-h3 {
  @apply text-lg font-semibold leading-snug;
}

.message-heading-h4 {
  @apply text-base font-semibold leading-snug;
}

.message-heading-h5 {
  @apply text-sm font-semibold leading-snug uppercase tracking-[0.02em];
}

.message-heading-h6 {
  @apply text-xs font-semibold leading-snug uppercase tracking-[0.04em] text-slate-600;
}

.message-blockquote {
  @apply m-0 break-words rounded-lg bg-slate-50/70 px-3 py-1 whitespace-pre-wrap text-slate-700;
  font-size: var(--codex-chat-font-size);
  line-height: var(--codex-chat-line-height);
  overflow-wrap: anywhere;
}

.message-list {
  @apply m-0 flex flex-col gap-1.5 pl-5 text-slate-800;
  font-size: var(--codex-chat-font-size);
  line-height: var(--codex-chat-line-height);
}

.message-list-unordered {
  @apply list-disc;
}

.message-list-ordered {
  @apply list-decimal;
}

.message-list-item {
  @apply pl-1;
}

.message-list-item-content {
  @apply flex flex-col gap-1.5;
}

.message-list-item-text {
  @apply break-words whitespace-pre-wrap;
  overflow-wrap: anywhere;
}

.message-list-item-paragraph + .message-list-item-paragraph,
.message-list-item-content :deep(.message-list-item-paragraph + .message-list-item-paragraph) {
  @apply mt-2;
}

.message-task-list {
  @apply list-none pl-0;
}

.message-task-item {
  @apply flex items-start gap-2;
}

.message-task-checkbox {
  @apply mt-0.5 select-none text-sm leading-none text-slate-500;
}

.message-table-wrap {
  @apply w-full overflow-x-auto;
}

.message-table {
  @apply min-w-full overflow-hidden rounded-xl border border-separate border-spacing-0 border-slate-200 bg-white text-sm text-slate-800;
}

.message-table-head-cell,
.message-table-cell {
  @apply border-b border-e border-slate-200 px-3 py-2 align-top break-words whitespace-pre-wrap;
  overflow-wrap: anywhere;
}

.message-table-head-cell:last-child,
.message-table-cell:last-child {
  @apply border-e-0;
}

.message-table-head-cell {
  @apply bg-slate-100 font-semibold text-slate-900;
}

.message-table-body-row:last-child .message-table-cell {
  @apply border-b-0;
}

.message-text-flow :deep(.message-code-block) {
  @apply relative max-w-full overflow-hidden rounded-lg border text-zinc-950 shadow-none;
  background-color: var(--codex-code-block-bg);
  border-color: var(--codex-code-block-border);
  box-shadow: none;
}

.message-text-flow :deep(.message-code-toolbar) {
  @apply pointer-events-none absolute inset-x-0 top-0 z-10 flex h-10 items-center justify-between gap-3 px-3 pt-2;
}

.message-text-flow :deep(.message-code-language) {
  @apply min-w-0 truncate font-mono text-xs font-medium normal-case text-zinc-500;
}

.message-text-flow :deep(.message-code-copy) {
  @apply pointer-events-auto inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-transparent bg-transparent p-0 transition focus:outline-none focus-visible:ring-2;
  --tw-ring-color: var(--codex-focus-ring);
  color: var(--codex-muted-text);
}

.message-text-flow :deep(.message-code-copy:hover) {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.message-text-flow :deep(.message-code-copy[data-copied='true']) {
  background-color: var(--codex-success-bg);
  color: var(--codex-success-fg);
}

.message-text-flow :deep(.message-code-copy[data-copied='true']:hover) {
  background-color: var(--codex-success-bg);
  color: var(--codex-success-fg);
}

.message-text-flow :deep(.message-code-copy-icon) {
  @apply h-4 w-4 shrink-0;
}

.message-text-flow :deep(.message-code-copy-icon--check) {
  @apply hidden;
}

.message-text-flow :deep(.message-code-copy[data-copied='true'] .message-code-copy-icon--copy) {
  @apply hidden;
}

.message-text-flow :deep(.message-code-copy[data-copied='true'] .message-code-copy-icon--check) {
  @apply block;
}

.message-text-flow :deep(.message-code-pre) {
  @apply m-0 overflow-x-auto px-4 pt-10 pb-3 leading-relaxed whitespace-pre;
  font-family: var(--codex-code-font-family);
  font-size: var(--codex-code-font-size);
}

.message-text-flow :deep(.message-code-pre .hljs) {
  @apply block bg-transparent p-0 text-inherit;
}

.message-text-flow :deep(.message-code-pre .hljs),
.message-text-flow :deep(.message-code-pre .hljs-subst) {
  color: var(--codex-code-text);
}

.message-text-flow :deep(.message-code-pre .hljs-comment),
.message-text-flow :deep(.message-code-pre .hljs-quote) {
  color: var(--codex-code-comment);
}

.message-text-flow :deep(.message-code-pre .hljs-keyword),
.message-text-flow :deep(.message-code-pre .hljs-selector-tag),
.message-text-flow :deep(.message-code-pre .hljs-meta .hljs-keyword),
.message-text-flow :deep(.message-code-pre .hljs-doctag),
.message-text-flow :deep(.message-code-pre .hljs-built_in),
.message-text-flow :deep(.message-code-pre .hljs-type) {
  color: var(--codex-code-keyword);
}

.message-text-flow :deep(.message-code-pre .hljs-string),
.message-text-flow :deep(.message-code-pre .hljs-attr),
.message-text-flow :deep(.message-code-pre .hljs-symbol),
.message-text-flow :deep(.message-code-pre .hljs-bullet) {
  color: var(--codex-code-string);
}

.message-text-flow :deep(.message-code-pre .hljs-title),
.message-text-flow :deep(.message-code-pre .hljs-section),
.message-text-flow :deep(.message-code-pre .hljs-name),
.message-text-flow :deep(.message-code-pre .hljs-selector-id),
.message-text-flow :deep(.message-code-pre .hljs-selector-class),
.message-text-flow :deep(.message-code-pre .hljs-function .hljs-title),
.message-text-flow :deep(.message-code-pre .hljs-class .hljs-title) {
  color: var(--codex-code-title);
}

.message-text-flow :deep(.message-code-pre .hljs-number),
.message-text-flow :deep(.message-code-pre .hljs-literal),
.message-text-flow :deep(.message-code-pre .hljs-variable),
.message-text-flow :deep(.message-code-pre .hljs-template-variable) {
  color: var(--codex-code-number);
}

.message-text-flow :deep(.message-code-pre .hljs-addition) {
  color: var(--codex-diff-added);
}

.message-text-flow :deep(.message-code-pre .hljs-deletion) {
  color: var(--codex-diff-removed);
}

.message-divider {
  @apply m-0 h-px border-0 bg-slate-300/80;
}

.message-list-item-content :deep(.message-text),
.message-list-item-content :deep(.message-heading),
.message-list-item-content :deep(.message-blockquote),
.message-list-item-content :deep(.message-list),
.message-list-item-content :deep(.message-table-wrap),
.message-list-item-content :deep(.message-code-block),
.message-list-item-content :deep(.message-divider) {
  @apply m-0;
}

.message-list-item-content :deep(.message-inline-code) {
  @apply rounded-md px-1.5 py-0.5 font-mono leading-[1.4];
  background-color: var(--codex-inline-code-bg);
  color: var(--codex-text);
  font-size: var(--codex-code-font-size);
  box-shadow: none;
}

.message-list-item-content :deep(.message-bold-text) {
  @apply font-semibold;
  color: var(--codex-text);
}

.message-list-item-content :deep(.message-italic-text) {
  @apply italic;
}

.message-list-item-content :deep(.message-strikethrough-text) {
  @apply line-through;
  color: var(--codex-muted-text);
}

.message-list-item-content :deep(.message-file-link) {
  @apply text-sm leading-relaxed no-underline underline-offset-2 hover:underline;
  color: var(--codex-link);
}
</style>
