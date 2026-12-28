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
      <button type="button" :disabled="page === 0" @click="page = 0">{{ t('First page') }}</button>
      <button type="button" :disabled="page === 0" @click="page--">{{ t('Previous page') }}</button>
      <span aria-live="polite">{{ t('Page {page} of {total}', { page: page + 1, total: pageCount }) }}</span>
      <button type="button" :disabled="page === pageCount - 1" @click="page++">{{ t('Next page') }}</button>
      <button type="button" :disabled="page === pageCount - 1" @click="page = pageCount - 1">{{ t('Last page') }}</button>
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

<script lang="ts">
import { getThreadItem } from '../../api/codexGateway'

// A tool may move between standalone, grouped and Worked rows while a read
// is in flight. Reuse that read, and keep only a bounded set of completed text.
const outputCache = new Map<string, string>()
const pendingLoads = new Map<string, Promise<string>>()
const MAX_CACHED_CHARS = 8 * 1024 * 1024
let cachedChars = 0

function readOutput(key: string, threadId: string, turnId: string, itemId: string, type?: string): Promise<string> {
  const pending = pendingLoads.get(key)
  if (pending) return pending
  const request = getThreadItem(threadId, turnId, itemId).then((result) => {
    const output = result.commandExecution?.aggregatedOutput ?? result.toolCall?.output
    if (result.messageType !== type || typeof output !== 'string') {
      throw new Error('Unexpected thread item type')
    }
    if (output.length > MAX_CACHED_CHARS) return output
    outputCache.set(key, output)
    cachedChars += output.length
    while (outputCache.size > 64 || cachedChars > MAX_CACHED_CHARS) {
      const oldest = outputCache.keys().next().value!
      cachedChars -= outputCache.get(oldest)!.length
      outputCache.delete(oldest)
    }
    return output
  }).finally(() => pendingLoads.delete(key))
  pendingLoads.set(key, request)
  return request
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiMessage } from '../../types/codex'
import { isImageGeneration } from '../../utils/turnActivity'
import type { ItemDisclosure } from './threadDisclosureState'
import { commandOutputBottom, isOutputAtBottom } from './threadOutputScroll'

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
const outputFollowState = new WeakMap<ItemDisclosure, boolean>()

const isCommand = computed(() => Boolean(props.message?.commandExecution))
const running = computed(() => props.message?.commandExecution?.status === 'inProgress'
  || props.message?.toolCall?.status === 'inProgress')
const deferred = computed(() => props.message?.outputDeferred === true)
const cacheKey = computed(() => JSON.stringify([props.threadId, props.message?.turnId, props.message?.id, props.message?.messageType]))
// Unlike a tool disclosure, an image caption is mounted in the transcript
// before any interaction. Its full text must remain opt-in.
const inlineNote = computed(() => !!props.message && isImageGeneration(props.message) && deferred.value)
const previewOnly = computed(() => inlineNote.value && !expandedNote.value)
const fullOutput = computed(() => loaded.value ?? props.output ?? '')
const pageCount = computed(() => Math.max(1, Math.ceil(fullOutput.value.length / PAGE_SIZE)))
const displayedOutput = computed(() => {
  if (isCommand.value) return fullOutput.value
  if (previewOnly.value) return props.output
  const value = fullOutput.value
  return value.slice(textBoundary(value, page.value * PAGE_SIZE), textBoundary(value, (page.value + 1) * PAGE_SIZE))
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
  if (!output) return
  followsOutput.value = isOutputAtBottom(output)
  if (props.disclosure) {
    props.disclosure.outputScrollTop = output.scrollTop
    outputFollowState.set(props.disclosure, followsOutput.value)
  }
}

function scrollOutputToBottom(): void {
  const output = outputPre.value
  if (!output || !followsOutput.value) return
  const bottom = commandOutputBottom(output, followsOutput.value)
  if (bottom === undefined) return
  output.scrollTop = bottom
  if (props.disclosure) {
    props.disclosure.outputScrollTop = output.scrollTop
    outputFollowState.set(props.disclosure, true)
  }
}

function scheduleOutputFollow(allowCompleted = false): void {
  if (!isCommand.value || (!running.value && !allowCompleted) || !followsOutput.value || !outputPre.value) return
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
  const position = props.disclosure?.outputScrollTop
  const output = outputPre.value
  if (output) {
    if (position !== undefined) output.scrollTop = position
    const rememberedFollow = props.disclosure ? outputFollowState.get(props.disclosure) : undefined
    followsOutput.value = rememberedFollow ?? (position === undefined || position === 0 || isOutputAtBottom(output))
    observeOutput(output)
    if (running.value) scheduleOutputFollow()
  }
})

watch(outputPre, (output) => {
  observeOutput(output)
}, { flush: 'post' })

watch(cacheKey, () => { expandedNote.value = false })
watch([cacheKey, deferred, running, previewOnly, retry], async ([key], _, onCleanup) => {
  loaded.value = null
  loading.value = false
  loadFailed.value = false
  page.value = 0
  if (!deferred.value || running.value || previewOnly.value) return
  const { threadId, message } = props
  if (!threadId || !message?.turnId || !message.id) {
    loadFailed.value = true
    return
  }

  loaded.value = outputCache.get(key) ?? null
  if (loaded.value !== null) return
  let active = true
  onCleanup(() => { active = false })
  loading.value = true
  try {
    const output = await readOutput(key, threadId, message.turnId, message.id, message.messageType)
    if (active) loaded.value = output
  } catch {
    if (active) loadFailed.value = true
  } finally {
    if (active) loading.value = false
  }
}, { immediate: true })
watch(pageCount, (count) => { page.value = Math.min(page.value, count - 1) })
watch([page, previewOnly], () => {
  if (outputPre.value) outputPre.value.scrollTop = 0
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
