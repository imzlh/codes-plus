<template>
  <div class="thread-tool-output">
    <p v-if="previewOnly && output" class="output-note">{{ t('Output preview') }}</p>
    <pre
      v-if="displayedOutput || placeholder"
      ref="outputPre"
      class="thread-tool-output-text"
      :class="{ 'command-execution-output': isCommand }"
      dir="ltr"
      @scroll="rememberOutputPosition"
    >{{ displayedOutput || placeholder }}</pre>
    <div v-if="!previewOnly && pageCount > 1" class="output-pages">
      <button type="button" :disabled="displayPage === 0" @click="changePage(0)">{{ t('First page') }}</button>
      <button type="button" :disabled="displayPage === 0" @click="changePage(displayPage - 1)">{{ t('Previous page') }}</button>
      <span aria-live="polite">{{ t('Page {page} of {total}', { page: displayPage + 1, total: pageCount }) }}</span>
      <button type="button" :disabled="displayPage === pageCount - 1" @click="changePage(displayPage + 1)">{{ t('Next page') }}</button>
      <button type="button" :disabled="displayPage === pageCount - 1" @click="changePage(pageCount - 1)">{{ t('Last page') }}</button>
    </div>
    <p v-if="loading" class="output-note" role="status">{{ t('Loading full output…') }}</p>
    <p v-if="loadFailed" class="output-note" role="status">{{ t('Could not load full output') }}</p>
    <button
      v-if="loadFailed || (inlineNote && !loading)"
      class="output-toggle"
      type="button"
      aria-live="polite"
      @click="loadFailed ? retry++ : expandedNote = !expandedNote"
    >{{ t(loadFailed ? 'Retry' : previewOnly ? 'Show full output' : 'Show preview') }}</button>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiMessage } from '../../types/codex'
import { isImageGeneration } from '../../utils/turnActivity'
import type { ItemDisclosure } from './threadDisclosureState'
import { commandOutputBottom, isOutputAtBottom } from './threadOutputScroll'
import { cachedThreadToolOutput, readThreadToolOutput, threadToolOutputKey } from './threadToolOutputContent'
import { resolveToolOutputAnchor, toolOutputAnchor, toolOutputPage, toolOutputPageCount, toolOutputPageForOffset, type ToolOutputAnchor } from './threadOutputWindow'

const props = defineProps<{ output?: string; message?: UiMessage; threadId?: string; disclosure?: ItemDisclosure }>()
const { t } = useUiLanguage()
const outputPre = ref<HTMLPreElement | null>(null)
const loaded = ref<string | null>(null)
const expandedNote = ref(false)
const loading = ref(false)
const loadFailed = ref(false)
const retry = ref(0)
const page = ref(0)
const followsOutput = ref(true)
const completionPreview = ref<string | null>(null)
let followTimer: ReturnType<typeof setTimeout> | undefined
let outputResizeObserver: ResizeObserver | undefined
let outputKey: string | undefined
let restorePending = true
let restoreScrollTop = 0
let restoreBottom = false
let restoreCharacter: { offset: number; top: number } | undefined
let awaitingCompletion = false
let completionBookmark: ItemDisclosure['outputCompletion']
let completionSource: { offset: number; length: number; origin: 'prefix' | 'suffix' } | undefined
let renderedSource: typeof completionSource
let renderedRunning = false

const isCommand = computed(() => Boolean(props.message?.commandExecution))
const running = computed(() => props.message?.commandExecution?.status === 'inProgress'
  || props.message?.toolCall?.status === 'inProgress')
const deferred = computed(() => props.message?.outputDeferred === true)
const cacheKey = computed(() => threadToolOutputKey(props.threadId, props.message))
// Unlike a tool disclosure, an image caption is mounted in the transcript
// before any interaction. Its full text must remain opt-in.
const inlineNote = computed(() => !!props.message && isImageGeneration(props.message) && deferred.value)
const previewOnly = computed(() => inlineNote.value && !expandedNote.value)
const fullOutput = computed(() => loaded.value ?? completionPreview.value ?? props.output ?? '')
const pageCount = computed(() => toolOutputPageCount(fullOutput.value))
// A small history preview is not the full result. Keep the saved page and
// offset until its text arrives, including after a failed read and retry.
const outputReady = computed(() => !deferred.value || running.value || previewOnly.value || loaded.value !== null || completionPreview.value !== null)
const displayPage = computed(() => outputReady.value ? Math.min(page.value, pageCount.value - 1) : 0)
const outputWindow = computed(() => toolOutputPage(fullOutput.value, displayPage.value))
const displayedOutput = computed(() => {
  if (previewOnly.value) return props.output
  return outputWindow.value.text
})
const placeholder = computed(() => {
  if (previewOnly.value || loading.value || loadFailed.value) return ''
  if (running.value) return t('Running…')
  return t('(no output)')
})

function characterTop(output: HTMLPreElement, offset: number): number | undefined {
  const text = output.firstChild
  if (!text || text.nodeType !== Node.TEXT_NODE || !text.textContent?.length) return
  const start = Math.max(0, Math.min(offset, text.textContent.length - 1))
  const range = output.ownerDocument.createRange()
  range.setStart(text, start)
  range.setEnd(text, start + 1)
  return range.getBoundingClientRect().top - output.getBoundingClientRect().top - output.clientTop
}

// Capture only on live-to-complete replacement. Ordinary deltas never scan
// text geometry. The mounted page is bounded even for a single wrapped line.
function captureOutputCharacter(
  output: HTMLPreElement,
  source = completionSource ?? renderedSource,
): ToolOutputAnchor | undefined {
  const text = output.textContent ?? ''
  if (!text) return
  let low = 0
  let high = text.length - 1
  const lineHeight = Number.parseFloat(getComputedStyle(output).lineHeight) || 18
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    const top = characterTop(output, middle)
    if (top !== undefined && top + lineHeight <= 1) low = middle + 1
    else high = middle
  }
  return toolOutputAnchor(text, low, characterTop(output, low) ?? 0, source)
}

function saveCompletionBookmark(captureRunning = false): void {
  const leavingRunning = captureRunning && isCommand.value && (running.value || renderedRunning)
  if (!awaitingCompletion && !leavingRunning) return
  const output = outputPre.value
  completionBookmark = {
    key: cacheKey.value,
    followsBottom: followsOutput.value,
    ...(!followsOutput.value && output && (completionPreview.value !== null || leavingRunning)
      ? { anchor: captureOutputCharacter(output) }
      : !followsOutput.value && completionBookmark?.anchor ? { anchor: completionBookmark.anchor } : {}),
  }
  if (props.disclosure) props.disclosure.outputCompletion = completionBookmark
}

function rememberOutputPosition(): void {
  const output = outputPre.value
  if (!output || restorePending) return
  followsOutput.value = isOutputAtBottom(output) && (!isCommand.value || displayPage.value === pageCount.value - 1)
  if (props.disclosure) {
    props.disclosure.outputScrollTop = output.scrollTop
    props.disclosure.outputFollowsBottom = followsOutput.value
    props.disclosure.outputPage = displayPage.value
  }
  saveCompletionBookmark()
}

function changePage(next: number): void {
  page.value = Math.max(0, Math.min(next, pageCount.value - 1))
  restoreScrollTop = 0
  restoreCharacter = undefined
  restoreBottom = isCommand.value && page.value === pageCount.value - 1
  if (isCommand.value) followsOutput.value = restoreBottom
  restorePending = true
  void nextTick(restoreOutputPosition)
}

function restoreOutputPosition(): void {
  const output = outputPre.value
  if (!restorePending || !outputReady.value || !output) return
  if (page.value !== displayPage.value) {
    page.value = displayPage.value
    restoreScrollTop = 0
  }
  output.scrollTop = restoreBottom ? output.scrollHeight - output.clientHeight : restoreScrollTop
  if (restoreCharacter) {
    const top = characterTop(output, restoreCharacter.offset - outputWindow.value.start)
    if (top !== undefined) output.scrollTop += top - restoreCharacter.top
  }
  restoreCharacter = undefined
  restoreBottom = false
  restorePending = false
  if (props.disclosure) {
    props.disclosure.outputScrollTop = output.scrollTop
    props.disclosure.outputFollowsBottom = followsOutput.value
    props.disclosure.outputPage = page.value
  }
  if (running.value) scheduleOutputFollow()
}

function scrollOutputToBottom(): void {
  const output = outputPre.value
  if (!output || !followsOutput.value || displayPage.value !== pageCount.value - 1) return
  const bottom = commandOutputBottom(output, followsOutput.value)
  if (bottom === undefined) return
  output.scrollTop = bottom
  if (props.disclosure) {
    props.disclosure.outputScrollTop = output.scrollTop
    props.disclosure.outputFollowsBottom = true
  }
}

function scheduleOutputFollow(allowCompleted = false): void {
  if (restorePending || !isCommand.value || (!running.value && !allowCompleted) || !followsOutput.value || !outputPre.value) return
  if (followTimer !== undefined) clearTimeout(followTimer)
  followTimer = setTimeout(() => {
    followTimer = undefined
    scrollOutputToBottom()
  }, 0)
}

function observeOutput(output: HTMLPreElement | null): void {
  outputResizeObserver?.disconnect()
  outputResizeObserver = undefined
  if (!output || typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(() => scheduleOutputFollow())
  observer.observe(output)
  outputResizeObserver = observer
}

onMounted(() => {
  observeOutput(outputPre.value)
  restoreOutputPosition()
})

watch(outputPre, (output) => {
  observeOutput(output)
  restoreOutputPosition()
}, { flush: 'post' })

watch(cacheKey, () => { expandedNote.value = false })
watch([cacheKey, deferred, running, previewOnly, retry], async ([key, , nowRunning], previous, onCleanup) => {
  const output = outputPre.value
  const completedWhileOpen = isCommand.value && outputKey === key && previous?.[2] === true && !nowRunning && !!output
  if (outputKey !== key) {
    outputKey = key
    const savedPage = props.disclosure?.outputPage
    page.value = Number.isSafeInteger(savedPage) && savedPage! >= 0 ? savedPage! : 0
    restoreScrollTop = props.disclosure?.outputScrollTop ?? 0
    followsOutput.value = props.disclosure?.outputFollowsBottom ?? true
    completionPreview.value = null
    completionSource = undefined
    completionBookmark = props.disclosure?.outputCompletion?.key === key ? props.disclosure.outputCompletion : undefined
    awaitingCompletion = !!completionBookmark
    restoreCharacter = undefined
    restoreBottom = false
  } else if (!restorePending) {
    restoreScrollTop = outputPre.value?.scrollTop ?? 0
  }
  if (completedWhileOpen) {
    // Keep the reader's actual live preview visible while its full item is
    // in flight. The final snapshot may contain only a different prefix.
    const preview = output!.textContent ?? ''
    completionSource = renderedSource ?? { offset: 0, length: preview.length, origin: props.message?.outputPreviewOrigin ?? 'prefix' }
    completionPreview.value = preview
    awaitingCompletion = true
    saveCompletionBookmark()
  } else if (nowRunning) {
    completionPreview.value = null
    completionSource = undefined
    awaitingCompletion = false
    completionBookmark = undefined
    if (props.disclosure) delete props.disclosure.outputCompletion
  }
  restorePending = !awaitingCompletion || completionPreview.value === null
  loaded.value = null
  loading.value = false
  loadFailed.value = false
  void nextTick(restoreOutputPosition)
  function acceptOutput(value: string, retainLoaded = true): void {
    if (awaitingCompletion) {
      const current = outputPre.value
      saveCompletionBookmark()
      if (completionPreview.value !== null) restoreScrollTop = current?.scrollTop ?? restoreScrollTop
      restoreBottom = completionBookmark?.followsBottom ?? followsOutput.value
      followsOutput.value = restoreBottom
      if (restoreBottom) page.value = toolOutputPageCount(value) - 1
      else {
        const anchor = completionBookmark?.anchor
        const offset = anchor && resolveToolOutputAnchor(value, anchor)
        if (offset !== undefined && anchor) {
          page.value = toolOutputPageForOffset(value, offset)
          restoreCharacter = { offset, top: anchor.top }
        }
      }
      restorePending = true
    }
    loaded.value = retainLoaded ? value : null
    completionPreview.value = null
    completionSource = undefined
    awaitingCompletion = false
    completionBookmark = undefined
    if (props.disclosure) delete props.disclosure.outputCompletion
    void nextTick(restoreOutputPosition)
  }
  if (!deferred.value || running.value || previewOnly.value) {
    if (awaitingCompletion) acceptOutput(props.output ?? '', false)
    return
  }
  const { threadId, message } = props
  if (!threadId || !message?.turnId || !message.id) {
    loadFailed.value = true
    return
  }

  const cached = cachedThreadToolOutput(key)
  if (cached !== undefined) {
    acceptOutput(cached)
    return
  }
  let active = true
  onCleanup(() => { active = false })
  loading.value = true
  try {
    const value = await readThreadToolOutput(threadId, message)
    if (active) acceptOutput(value)
  } catch {
    if (active) loadFailed.value = true
  } finally {
    if (active) loading.value = false
  }
}, { immediate: true })
watch([pageCount, outputReady], ([count, ready]) => {
  if (!ready) return
  if (isCommand.value && running.value && followsOutput.value && page.value !== count - 1) {
    changePage(count - 1)
  } else if (!restorePending && page.value >= count) {
    page.value = count - 1
    restoreScrollTop = 0
    restoreCharacter = undefined
    restoreBottom = false
    restorePending = true
    void nextTick(restoreOutputPosition)
  }
})
watch([displayedOutput, outputReady], restoreOutputPosition, { flush: 'post' })
watch([outputPre, displayedOutput, outputReady, page, running, deferred, () => fullOutput.value.length, () => props.message?.outputPreviewOrigin], () => {
  if (!awaitingCompletion && outputPre.value) renderedSource = {
    offset: outputWindow.value.start, length: fullOutput.value.length,
    origin: props.message?.outputPreviewOrigin ?? 'prefix',
  }
  if (!awaitingCompletion) renderedRunning = running.value
}, { flush: 'post', immediate: true })
watch(previewOnly, () => {
  changePage(0)
}, { flush: 'post' })
watch([displayedOutput, running], ([, nowRunning], [, wasRunning]) => {
  if (isCommand.value && (nowRunning || wasRunning)) scheduleOutputFollow(wasRunning)
}, { flush: 'post' })

onBeforeUnmount(() => {
  saveCompletionBookmark(true)
  if (followTimer !== undefined) {
    clearTimeout(followTimer)
    followTimer = undefined
  }
  outputResizeObserver?.disconnect()
  outputResizeObserver = undefined
})
</script>

<style scoped>
.thread-tool-output { min-width: 0; }
.thread-tool-output-text {
  max-height: 240px;
  margin: 0;
  overflow: auto;
  overflow-wrap: anywhere;
  color: var(--codex-text);
  font: 12px/1.5 var(--codex-code-font-family);
  white-space: pre-wrap;
}
.command-execution-output { font-size: var(--codex-code-font-size); }
.output-note, .output-pages, button { color: var(--codex-muted-text); font-size: 12px; line-height: 1.5; }
.output-note { margin: 4px 0; }
.output-pages { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin-top: 8px; }
button { border: 0; padding: 0; background: transparent; cursor: pointer; }
button:hover:not(:disabled), button:focus-visible { color: var(--codex-text); }
button:disabled { cursor: default; opacity: .65; }
.output-toggle { margin-top: 8px; }
</style>
