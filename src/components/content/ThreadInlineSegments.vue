<template>
  <template v-for="(segment, segmentIndex) in segments" :key="`segment-${segmentIndex}`">
    <span v-if="segment.kind === 'text'" v-stream-text="segment.value" />
    <strong v-else-if="segment.kind === 'bold'" class="message-bold-text">{{ segment.value }}</strong>
    <em v-else-if="segment.kind === 'italic'" class="message-italic-text">{{ segment.value }}</em>
    <s v-else-if="segment.kind === 'strikethrough'" class="message-strikethrough-text">{{ segment.value }}</s>
    <a
      v-else-if="segment.kind === 'file'"
      class="message-file-link"
      :href="toBrowseUrl(segment.path)"
      target="_blank"
      rel="noopener noreferrer"
      :data-tooltip="segment.title || segment.path"
    >
      {{ segment.displayPath }}
    </a>
    <a
      v-else-if="segment.kind === 'url'"
      class="message-file-link"
      :href="segment.href"
      target="_blank"
      rel="noopener noreferrer"
      :data-tooltip="segment.title || segment.href"
    >
      {{ segment.value }}
    </a>
    <span
      v-else-if="segment.kind === 'math'"
      class="message-math-inline"
      :class="{ 'message-math-inline-display': segment.displayMode }"
      v-html="renderMathToHtml(segment.value, segment.displayMode)"
    />
    <code v-else class="message-inline-code">{{ segment.value }}</code>
  </template>
</template>

<script setup lang="ts">
import type { DirectiveBinding } from 'vue'
import type { InlineSegment } from './threadInlineSegments'
import { renderMathToHtml } from './threadMath'

defineProps<{
  segments: InlineSegment[]
  toBrowseUrl: (pathValue: string) => string
}>()

// Replacing the entire span on each delta makes the browser lay out long
// paragraphs from scratch. Keep completed Text nodes and the user's selection
// intact. Adjacent Text nodes share the same inline flow, with no extra breaks.
const chunkSize = 1024
const longTextThreshold = 4096
const streamBatchDelayMs = 250

type StreamTextState = {
  renderedValue: string
  pendingValue: string | null
  timer: ReturnType<typeof setTimeout> | null
}

const streamTextStates = new WeakMap<HTMLSpanElement, StreamTextState>()

function isSelectedTail(tail: Text): boolean {
  const selection = tail.ownerDocument.getSelection()
  if (!selection) return false
  if (selection.anchorNode === tail || selection.focusNode === tail) return true
  // A selection made on the parent can also include the whole tail.
  for (let i = 0; i < selection.rangeCount; i++) {
    if (selection.getRangeAt(i).intersectsNode(tail)) return true
  }
  return false
}

function replaceCorrectedChunk(node: Text, value: string): void {
  const selection = node.ownerDocument.getSelection()
  const span = node.parentNode
  // Removing later chunks moves their endpoints to the end of this span.
  // Clip those and offsets in the changed text to the surviving prefix.
  const touches = (point: Node | null, offset: number) => point === node
    || (span && point === span && offset === span.childNodes.length)
  if (selection?.rangeCount === 1 && selection.anchorNode && selection.focusNode
    && (touches(selection.anchorNode, selection.anchorOffset) || touches(selection.focusNode, selection.focusOffset))) {
    let prefix = 0
    const old = node.data
    while (prefix < value.length && old[prefix] === value[prefix]) prefix++
    // A common UTF-16 prefix can end halfway through a replaced emoji.
    if (prefix && typeof Intl.Segmenter === 'function') {
      const segmenter = new Intl.Segmenter()
      prefix = Math.min(segmenter.segment(old).containing(prefix)?.index ?? prefix,
        segmenter.segment(value).containing(prefix)?.index ?? prefix)
    }
    const endpoint = (point: Node, offset: number): [Node, number] => {
      if (point === node) return [node, Math.min(prefix, offset)]
      return touches(point, offset) ? [node, prefix] : [point, offset]
    }
    const anchor = endpoint(selection.anchorNode, selection.anchorOffset)
    const focus = endpoint(selection.focusNode, selection.focusOffset)
    node.data = value
    selection.setBaseAndExtent(...anchor, ...focus)
  } else {
    node.data = value
  }
}

function appendText(span: HTMLSpanElement, text: string, tail: Text | null = null, correcting = false): void {
  if (!text) return

  // Only segment the unfinished suffix when it crosses a chunk boundary.
  const breaks = text.length > chunkSize && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter().segment(text) : null
  for (let start = 0; start < text.length;) {
    const cluster = breaks?.containing(start + chunkSize - 1)
    const end = cluster ? cluster.index + cluster.segment.length : text.length
    if (tail) {
      // Replace only the unfinished chunk. Partial CharacterData edits can
      // crash Blink's incremental text layout on long streaming paragraphs.
      if (correcting) replaceCorrectedChunk(tail, text.slice(0, end))
      else if (end > tail.length) tail.data = text.slice(0, end)
      tail = null
    } else {
      span.append(text.slice(start, end))
    }
    start = end
  }
}

function renderText(span: HTMLSpanElement, value: string, oldValue: string): void {
  if (value === oldValue) return
  let tail: Text | null = null
  let text = value
  if (oldValue && value.startsWith(oldValue) && span.lastChild instanceof Text) {
    // Assigning Text.data resets selection offsets in that node. Leave it
    // untouched and start a new sibling with just the incoming suffix.
    if (!isSelectedTail(span.lastChild)) tail = span.lastChild
    text = value.slice(oldValue.length - (tail?.length ?? 0))
  } else if (oldValue) {
    // Keep matching chunks mounted when an already displayed suffix changes.
    let offset = 0
    let chunk = span.firstChild
    while (chunk instanceof Text && value.startsWith(chunk.data, offset)) {
      offset += chunk.length
      chunk = chunk.nextSibling
    }
    // A replacement can join the last matching chunk with a combining mark.
    const previous = chunk?.previousSibling
    if (offset && offset < value.length && previous instanceof Text
      && typeof Intl.Segmenter === 'function' && new Intl.Segmenter().segment(value).containing(offset)?.index !== offset) {
      chunk = previous
      offset -= previous.length
    }
    text = value.slice(offset)
    while (chunk?.nextSibling) chunk.nextSibling.remove()
    if (text && chunk instanceof Text) tail = chunk
    else chunk?.remove()
    appendText(span, text, tail, true)
    return
  }
  appendText(span, text, tail)
}

function clearStreamTimer(state: StreamTextState): void {
  if (state.timer !== null) {
    clearTimeout(state.timer)
    state.timer = null
  }
}

function flushStreamText(span: HTMLSpanElement, state: StreamTextState): void {
  clearStreamTimer(state)
  const value = state.pendingValue
  state.pendingValue = null
  if (value === null || value === state.renderedValue) return
  renderText(span, value, state.renderedValue)
  state.renderedValue = value
}

function queueStreamText(span: HTMLSpanElement, state: StreamTextState, value: string): void {
  state.pendingValue = value
  if (state.timer !== null) return
  state.timer = setTimeout(() => flushStreamText(span, state), streamBatchDelayMs)
}

function updateStreamText(span: HTMLSpanElement, value: string): void {
  const state = streamTextStates.get(span)
  if (!state) return

  // A correction back to the rendered text must cancel a pending append.
  const previousValue = state.pendingValue ?? state.renderedValue
  if (value === previousValue) return
  const isLongAppend = state.renderedValue.length >= longTextThreshold
    && previousValue.length >= longTextThreshold
    && value.length > previousValue.length
    && value.startsWith(previousValue)
  if (isLongAppend) {
    queueStreamText(span, state, value)
    return
  }

  clearStreamTimer(state)
  state.pendingValue = null
  renderText(span, value, state.renderedValue)
  state.renderedValue = value
}

function mountStreamText(span: HTMLSpanElement, value: string): void {
  const state: StreamTextState = { renderedValue: '', pendingValue: null, timer: null }
  streamTextStates.set(span, state)
  renderText(span, value, '')
  state.renderedValue = value
}

function unmountStreamText(span: HTMLSpanElement): void {
  const state = streamTextStates.get(span)
  if (!state) return
  clearStreamTimer(state)
  streamTextStates.delete(span)
}

const vStreamText = {
  beforeMount: (span: HTMLSpanElement, binding: DirectiveBinding<string>) => mountStreamText(span, binding.value),
  beforeUpdate: (span: HTMLSpanElement, binding: DirectiveBinding<string>) => updateStreamText(span, binding.value),
  beforeUnmount: unmountStreamText,
}
</script>

<style scoped>
@reference "tailwindcss";

.message-bold-text {
  @apply font-semibold;
  color: var(--codex-text);
}

.message-italic-text {
  @apply italic;
}

.message-strikethrough-text {
  @apply line-through;
  color: var(--codex-muted-text);
}

.message-inline-code {
  @apply rounded-md px-1.5 py-0.5 font-mono leading-[1.4];
  background-color: var(--codex-inline-code-bg);
  color: var(--codex-text);
  font-size: var(--codex-code-font-size);
  box-shadow: none;
}

.message-file-link {
  @apply text-sm leading-relaxed no-underline underline-offset-2 hover:underline;
  color: var(--codex-link);
}

.message-file-link:hover {
  color: var(--codex-link-hover);
}
</style>
