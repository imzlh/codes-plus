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
    <div v-if="!isCommand && !previewOnly && pageCount > 1" class="output-pages">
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

const PAGE_SIZE = 32_000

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
let followTimer: ReturnType<typeof setTimeout> | undefined
let outputResizeObserver: ResizeObserver | undefined
let outputKey: string | undefined
let restorePending = true
let restoreScrollTop = 0

const isCommand = computed(() => Boolean(props.message?.commandExecution))
const running = computed(() => props.message?.commandExecution?.status === 'inProgress'
  || props.message?.toolCall?.status === 'inProgress')
const deferred = computed(() => props.message?.outputDeferred === true)
const cacheKey = computed(() => threadToolOutputKey(props.threadId, props.message))
// Unlike a tool disclosure, an image caption is mounted in the transcript
// before any interaction. Its full text must remain opt-in.
const inlineNote = computed(() => !!props.message && isImageGeneration(props.message) && deferred.value)
const previewOnly = computed(() => inlineNote.value && !expandedNote.value)
const fullOutput = computed(() => loaded.value ?? props.output ?? '')
const pageCount = computed(() => Math.max(1, Math.ceil(fullOutput.value.length / PAGE_SIZE)))
// A small history preview is not the full result. Keep the saved page and
// offset until its text arrives, including after a failed read and retry.
const outputReady = computed(() => !deferred.value || running.value || previewOnly.value || loaded.value !== null)
const displayPage = computed(() => outputReady.value ? Math.min(page.value, pageCount.value - 1) : 0)
const displayedOutput = computed(() => {
  if (isCommand.value) return fullOutput.value
  if (previewOnly.value) return props.output
  const value = fullOutput.value
  return value.slice(textBoundary(value, displayPage.value * PAGE_SIZE), textBoundary(value, (displayPage.value + 1) * PAGE_SIZE))
})
const placeholder = computed(() => {
  if (previewOnly.value || loading.value || loadFailed.value) return ''
  if (running.value) return t('Running…')
  return t('(no output)')
})

// Keep adjacent pages contiguous without splitting a UTF-16 surrogate pair.
function textBoundary(value: string, offset: number): number {
  const prev = value.charCodeAt(offset - 1)
  const next = value.charCodeAt(offset)
  return prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff ? offset - 1 : offset
}

function rememberOutputPosition(): void {
  const output = outputPre.value
  if (!output || restorePending) return
  followsOutput.value = isOutputAtBottom(output)
  if (props.disclosure) {
    props.disclosure.outputScrollTop = output.scrollTop
    props.disclosure.outputFollowsBottom = followsOutput.value
    if (!isCommand.value) props.disclosure.outputPage = displayPage.value
  }
}

function changePage(next: number): void {
  page.value = Math.max(0, Math.min(next, pageCount.value - 1))
  restoreScrollTop = 0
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
  output.scrollTop = restoreScrollTop
  restorePending = false
  if (props.disclosure) {
    props.disclosure.outputScrollTop = output.scrollTop
    props.disclosure.outputFollowsBottom = followsOutput.value
    if (!isCommand.value) props.disclosure.outputPage = page.value
  }
  if (running.value) scheduleOutputFollow()
}

function scrollOutputToBottom(): void {
  const output = outputPre.value
  if (!output || !followsOutput.value) return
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
watch([cacheKey, deferred, running, previewOnly, retry], async ([key], _, onCleanup) => {
  if (outputKey !== key) {
    outputKey = key
    const savedPage = props.disclosure?.outputPage
    page.value = Number.isSafeInteger(savedPage) && savedPage! >= 0 ? savedPage! : 0
    restoreScrollTop = props.disclosure?.outputScrollTop ?? 0
    followsOutput.value = props.disclosure?.outputFollowsBottom ?? true
  } else if (!restorePending) {
    restoreScrollTop = outputPre.value?.scrollTop ?? 0
  }
  restorePending = true
  loaded.value = null
  loading.value = false
  loadFailed.value = false
  void nextTick(restoreOutputPosition)
  if (!deferred.value || running.value || previewOnly.value) return
  const { threadId, message } = props
  if (!threadId || !message?.turnId || !message.id) {
    loadFailed.value = true
    return
  }

  loaded.value = cachedThreadToolOutput(key) ?? null
  if (loaded.value !== null) return
  let active = true
  onCleanup(() => { active = false })
  loading.value = true
  try {
    const output = await readThreadToolOutput(threadId, message)
    if (active) loaded.value = output
  } catch {
    if (active) loadFailed.value = true
  } finally {
    if (active) loading.value = false
  }
}, { immediate: true })
watch([pageCount, outputReady], ([count, ready]) => {
  if (ready && !restorePending && page.value >= count) changePage(count - 1)
})
watch([displayedOutput, outputReady], restoreOutputPosition, { flush: 'post' })
watch(previewOnly, () => {
  changePage(0)
}, { flush: 'post' })
watch([displayedOutput, running], ([, nowRunning], [, wasRunning]) => {
  if (isCommand.value && (nowRunning || wasRunning)) scheduleOutputFollow(wasRunning)
}, { flush: 'post' })

onBeforeUnmount(() => {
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
