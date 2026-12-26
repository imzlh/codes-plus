<template>
  <Teleport to="body">
    <div :id="id" ref="preview" role="tooltip" class="thread-preview" :style="floatingStyles">
      <div class="thread-preview-content">
        <div class="thread-preview-header">
          <span class="thread-preview-title">{{ thread.title }}</span>
          <time :datetime="thread.recencyAtIso ?? thread.updatedAtIso">{{ timestamp }}</time>
        </div>
        <p v-if="summary" class="thread-preview-summary">{{ summary }}</p>
      </div>
      <div class="thread-preview-details">
        <div v-if="projectLabel" class="thread-preview-detail">
          <IconCodexFolder />
          <span>{{ projectLabel }}</span>
        </div>
        <div v-if="thread.hasWorktree" class="thread-preview-detail">
          <IconCodexWorktree />
          <span>{{ t('Worktree thread') }}</span>
        </div>
        <div class="thread-preview-detail">
          <IconCodexLaptop />
          <span>{{ t('Local') }}</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRef, watch } from 'vue'
import { autoUpdate, offset, shift, useFloating } from '@floating-ui/vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { getPathLeafName, isProjectlessChatPath } from '../../pathUtils.js'
import type { UiThread } from '../../types/codex'
import { threadTimestamp } from '../../utils/threadOrder'
import { IconCodexFolder, IconCodexLaptop, IconCodexWorktree } from '../icons/codex'

const props = defineProps<{
  id: string
  anchor: HTMLElement
  thread: UiThread
  projectName?: string
  getThreadReply: (threadId: string) => string
  readPreview: (thread: UiThread) => Promise<string>
}>()
const emit = defineEmits<{ close: [] }>()
const { t, uiLanguage } = useUiLanguage()

const preview = ref<HTMLElement | null>(null)
const { floatingStyles } = useFloating(toRef(props, 'anchor'), preview, {
  strategy: 'fixed',
  placement: 'right-start',
  whileElementsMounted: autoUpdate,
  middleware: [offset({ mainAxis: 3, crossAxis: -5 }), shift({ crossAxis: true, padding: 8 })],
})

const timestamp = computed(() => {
  const minutes = Math.floor((Date.now() - threadTimestamp(props.thread)) / 60000)
  if (minutes < 1) return new Intl.RelativeTimeFormat(uiLanguage.value, { numeric: 'auto' }).format(0, 'second')
  const format = new Intl.RelativeTimeFormat(uiLanguage.value)
  if (minutes < 60) return format.format(-minutes, 'minute')
  if (minutes < 1440) return format.format(-Math.floor(minutes / 60), 'hour')
  return format.format(-Math.floor(minutes / 1440), 'day')
})

const projectLabel = computed(() => {
  const { cwd } = props.thread
  if (!cwd || isProjectlessChatPath(cwd)) return ''
  return props.projectName || getPathLeafName(cwd) || cwd
})
const localReply = computed(() => props.getThreadReply(props.thread.id))
const latestReply = ref('')
const summary = computed(() => localReply.value || latestReply.value || props.thread.preview)

watch(
  [localReply, () => props.thread.id, () => props.thread.updatedAtIso, () => props.thread.recencyAtIso, () => props.thread.inProgress],
  async ([reply], _previous, onCleanup) => {
    latestReply.value = ''
    if (reply) return
    let current = true
    onCleanup(() => { current = false })
    const text = await props.readPreview(props.thread)
    if (current) latestReply.value = text
  },
  { immediate: true },
)

const listeners = new AbortController()
const { signal } = listeners
document.addEventListener('scroll', () => emit('close'), { capture: true, signal })
window.addEventListener('blur', () => emit('close'), { signal })
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  emit('close')
}, { capture: true, signal })
onBeforeUnmount(() => listeners.abort())
</script>

<style scoped>
@reference "tailwindcss";

.thread-preview {
  @apply pointer-events-none z-40 overflow-hidden rounded-xl shadow-xl;
  width: min(20rem, calc(100vw - 16px));
  max-height: calc(100dvh - 16px);
  background-color: light-dark(#fff, #2d2d2d);
  color: var(--codex-muted-text);
  font-size: var(--codex-text-sm);
  line-height: 1.25rem;
  outline: 0.5px solid var(--codex-border-light);
}

.thread-preview-content {
  @apply flex min-w-0 flex-col gap-1.5 px-3.5 py-3;
}

.thread-preview-header {
  @apply flex min-w-0 items-baseline gap-3;
}

.thread-preview-title {
  @apply min-w-0 flex-1 truncate;
  color: var(--codex-text);
  font-size: var(--codex-ui-font-size);
}

.thread-preview-header time {
  @apply shrink-0;
}

.thread-preview-summary {
  @apply line-clamp-2;
  overflow-wrap: anywhere;
}

.thread-preview-details {
  @apply flex flex-col gap-2 px-3.5 py-3;
  border-top: 1px solid var(--codex-border-light);
}

.thread-preview-detail {
  @apply flex items-center gap-1.5;
}

.thread-preview-detail span {
  @apply truncate;
}

.thread-preview-detail svg {
  @apply size-4 shrink-0;
}
</style>
