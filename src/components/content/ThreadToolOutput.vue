<template>
  <div class="thread-tool-output">
    <p v-if="!showFull && deferred && preview" class="output-note">{{ t('Output preview') }}</p>
    <pre
      v-if="displayedOutput || placeholder"
      ref="outputPre"
      class="thread-tool-output-text"
      :class="{ 'command-execution-output': isCommand }"
      dir="ltr"
      @scroll="rememberOutputPosition"
    >{{ displayedOutput || placeholder }}</pre>
    <p v-if="!showFull && !deferred && hasLongOutput" class="output-note">
      {{ t('Showing last {count} characters', { count: preview.length }) }}
    </p>
    <div v-if="!isCommand && showFull && pageCount > 1" class="output-pages">
      <button type="button" :disabled="page === 0" @click="page = 0">{{ t('First page') }}</button>
      <button type="button" :disabled="page === 0" @click="page--">{{ t('Previous page') }}</button>
      <span aria-live="polite">{{ t('Page {page} of {total}', { page: page + 1, total: pageCount }) }}</span>
      <button type="button" :disabled="page === pageCount - 1" @click="page++">{{ t('Next page') }}</button>
      <button type="button" :disabled="page === pageCount - 1" @click="page = pageCount - 1">{{ t('Last page') }}</button>
    </div>
    <p v-if="isCommand && loading" class="output-note" role="status">{{ t('Loading full output…') }}</p>
    <p v-if="loadFailed" class="output-note" role="status">{{ t('Could not load full output') }}</p>
    <button
      v-if="showOutputToggle"
      class="output-toggle"
      type="button"
      :disabled="loading"
      aria-live="polite"
      @click="toggleFullOutput"
    >{{ toggleLabel }}</button>
  </div>
</template>

<script lang="ts">
import { getThreadItem } from '../../api/codexGateway'

const commandOutputCache = new Map<string, string>()
const pendingCommandLoads = new Map<string, Promise<string>>()
const MAX_CACHED_COMMAND_CHARS = 8 * 1024 * 1024
let cachedCommandChars = 0

function readCommandOutput(key: string, threadId: string, turnId: string, itemId: string): Promise<string> {
  const pending = pendingCommandLoads.get(key)
  if (pending) return pending
  const request = getThreadItem(threadId, turnId, itemId).then((result) => {
    const output = result.commandExecution?.aggregatedOutput
    if (result.messageType !== 'commandExecution' || typeof output !== 'string') {
      throw new Error('Unexpected thread item type')
    }
    if (output.length > MAX_CACHED_COMMAND_CHARS) return output
    commandOutputCache.set(key, output)
    cachedCommandChars += output.length
    while (commandOutputCache.size > 64 || cachedCommandChars > MAX_CACHED_COMMAND_CHARS) {
      const oldest = commandOutputCache.keys().next().value!
      cachedCommandChars -= commandOutputCache.get(oldest)!.length
      commandOutputCache.delete(oldest)
    }
    return output
  }).finally(() => pendingCommandLoads.delete(key))
  pendingCommandLoads.set(key, request)
  return request
}
</script>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiMessage } from '../../types/codex'
import type { ItemDisclosure } from './threadDisclosureState'

const PREVIEW_LIMIT = 12_000
const PAGE_SIZE = 32_000

const props = defineProps<{ output?: string; message?: UiMessage; threadId?: string; disclosure?: ItemDisclosure }>()
const { t } = useUiLanguage()
const outputPre = ref<HTMLPreElement | null>(null)
const loaded = ref<string | null>(null)
const showFull = ref(false)
const loading = ref(false)
const loadFailed = ref(false)
const page = ref(0)
let activeLoad: AbortController | null = null

const isCommand = computed(() => Boolean(props.message?.commandExecution))
const running = computed(() => props.message?.commandExecution?.status === 'inProgress'
  || props.message?.toolCall?.status === 'inProgress')
const deferred = computed(() => props.message?.outputDeferred === true)
const cacheKey = computed(() => JSON.stringify([props.threadId, props.message?.turnId, props.message?.id]))
const rawOutput = computed(() => props.output ?? '')
const hasLongOutput = computed(() => rawOutput.value.length > PREVIEW_LIMIT)
const preview = computed(() => {
  const value = rawOutput.value
  return value.slice(textBoundary(value, Math.max(0, value.length - PREVIEW_LIMIT)))
})
const fullOutput = computed(() => loaded.value ?? rawOutput.value)
const pageCount = computed(() => Math.max(1, Math.ceil(fullOutput.value.length / PAGE_SIZE)))
const displayedOutput = computed(() => {
  if (isCommand.value) return fullOutput.value
  if (!showFull.value) return preview.value
  const value = fullOutput.value
  return value.slice(textBoundary(value, page.value * PAGE_SIZE), textBoundary(value, (page.value + 1) * PAGE_SIZE))
})
const placeholder = computed(() => {
  if (!isCommand.value && !showFull.value) return ''
  if (isCommand.value && (loading.value || loadFailed.value)) return ''
  if (running.value) return t('Running…')
  return deferred.value && !showFull.value ? '' : t('(no output)')
})
const toggleLabel = computed(() => {
  if (loading.value) return t('Loading full output…')
  if (loadFailed.value) return t('Retry')
  if (showFull.value) return t(deferred.value ? 'Show preview' : 'Show tail only')
  return t('Show full output')
})
const showOutputToggle = computed(() => {
  if (isCommand.value) return loadFailed.value
  return (deferred.value && !running.value) || (!deferred.value && hasLongOutput.value)
})

// Keep adjacent pages contiguous without splitting a UTF-16 surrogate pair.
function textBoundary(value: string, offset: number): number {
  const prev = value.charCodeAt(offset - 1)
  const next = value.charCodeAt(offset)
  return prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff ? offset - 1 : offset
}

function cancelLoad(): void {
  activeLoad?.abort()
  activeLoad = null
}

function rememberOutputPosition(): void {
  if (props.disclosure && outputPre.value) props.disclosure.outputScrollTop = outputPre.value.scrollTop
}

onMounted(() => {
  const position = props.disclosure?.outputScrollTop
  if (position && outputPre.value) outputPre.value.scrollTop = position
})

function resetOutput(): void {
  cancelLoad()
  loaded.value = isCommand.value && deferred.value && !running.value ? commandOutputCache.get(cacheKey.value) ?? null : null
  showFull.value = isCommand.value
  loading.value = false
  loadFailed.value = false
  page.value = 0
  if (isCommand.value && deferred.value && !running.value && loaded.value === null) {
    void loadFullOutput()
  }
}

async function toggleFullOutput(): Promise<void> {
  if (loading.value) return
  if (!isCommand.value && showFull.value) {
    showFull.value = false
    return
  }
  if (!deferred.value || loaded.value !== null) {
    page.value = 0
    showFull.value = true
    return
  }

  await loadFullOutput()
}

async function loadFullOutput(): Promise<void> {
  const { threadId, message } = props
  if (!threadId || !message?.turnId || !message.id) {
    loadFailed.value = true
    return
  }

  const controller = new AbortController()
  activeLoad = controller
  loading.value = true
  loadFailed.value = false
  try {
    let output: string
    if (isCommand.value) {
      output = await readCommandOutput(cacheKey.value, threadId, message.turnId, message.id)
    } else {
      const result = await getThreadItem(threadId, message.turnId, message.id, controller.signal)
      if (result.messageType !== message.messageType || typeof result.toolCall?.output !== 'string') {
        throw new Error('Unexpected thread item type')
      }
      output = result.toolCall.output
    }
    if (activeLoad !== controller) return
    loaded.value = output
    page.value = 0
    showFull.value = true
  } catch {
    if (activeLoad === controller) loadFailed.value = true
  } finally {
    if (activeLoad === controller) {
      activeLoad = null
      loading.value = false
    }
  }
}

watch([cacheKey, () => props.message?.messageType, deferred, () => isCommand.value && running.value],
  resetOutput, { immediate: true })
watch(pageCount, (count) => { page.value = Math.min(page.value, count - 1) })
watch([page, showFull], () => {
  if (outputPre.value) outputPre.value.scrollTop = 0
}, { flush: 'post' })
onBeforeUnmount(cancelLoad)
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
