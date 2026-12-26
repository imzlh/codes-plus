<template>
  <div ref="rootElement" class="thread-image-generation" :data-status="status">
    <div class="thread-image-generation-status">
      <IconCodexAlert v-if="status === 'failed'" />
      <IconCodexImageSquare v-else />
      <ThinkingShimmer
        v-if="status === 'inProgress'"
        :message="t('Generating image')"
        :active="animate"
        variant="activity"
        start-with-sweep
      />
      <span v-else role="status">{{ label }}</span>
      <span v-if="previewState === 'loading'" class="thread-image-preview-status" role="status">{{ t('Loading image…') }}</span>
      <span v-else-if="previewState === 'failed'" class="thread-image-preview-status" role="status">
        {{ t('Image failed to load') }}
        <button type="button" class="thread-image-preview-retry" @click="retryPreview">{{ t('Retry') }}</button>
      </span>
      <slot />
    </div>
    <ThreadImageThumbnail
      v-if="previewUrl"
      class="thread-image-generated-preview"
      :src="previewUrl"
      :alt="t('Generated image')"
      variant="generated"
      @open="emit('openImage', previewUrl)"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fetchThreadGeneratedImage } from '../../api/codexGateway'
import type { UiMessage } from '../../types/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexAlert, IconCodexImageSquare } from '../icons/codex'
import ThinkingShimmer from './ThinkingShimmer.vue'
import ThreadImageThumbnail from './ThreadImageThumbnail.vue'

const props = defineProps<{ threadId: string; message: UiMessage; animate: boolean }>()
const emit = defineEmits<{ openImage: [url: string] }>()
const { t } = useUiLanguage()
const status = computed(() => props.message.toolCall?.status ?? 'completed')
const rootElement = ref<HTMLElement | null>(null)
const previewUrl = ref('')
const previewState = ref<'idle' | 'loading' | 'failed'>('idle')
const retryCount = ref(0)
const isVisible = ref(false)
const needsPreview = computed(() => status.value === 'completed'
  && props.message.generatedImageRef === true
  && (props.message.images?.length ?? 0) === 0
  && !!props.threadId.trim()
  && !!props.message.turnId?.trim()
  && !!props.message.id.trim())
let imageObserver: IntersectionObserver | null = null

const label = computed(() => {
  if (status.value === 'interrupted') return t('Image generation interrupted')
  if (status.value === 'failed') {
    return props.message.toolCall?.output?.includes('usageLimitExceeded')
      ? t('Image generation limit reached') : t('Image generation failed')
  }
  return t('Image generated')
})

function stopObserving(): void {
  imageObserver?.disconnect()
  imageObserver = null
}

function observeForPreview(): void {
  stopObserving()
  if (!needsPreview.value || isVisible.value || !rootElement.value) return
  if (typeof IntersectionObserver === 'undefined') {
    isVisible.value = true
    return
  }

  imageObserver = new IntersectionObserver((entries, observer) => {
    if (observer !== imageObserver || !entries.some((entry) => entry.isIntersecting)) return
    isVisible.value = true
    stopObserving()
  }, { root: rootElement.value.closest('.conversation-list'), rootMargin: '400px' })
  imageObserver.observe(rootElement.value)
}

watch([needsPreview, () => props.threadId, () => props.message.turnId, () => props.message.id], ([eligible]) => {
  isVisible.value = false
  previewUrl.value = ''
  previewState.value = 'idle'
  stopObserving()
  if (eligible) observeForPreview()
}, { immediate: true, flush: 'post' })

onMounted(() => {
  if (needsPreview.value) observeForPreview()
})

onBeforeUnmount(stopObserving)

watch(
  [() => props.threadId, () => props.message.turnId, () => props.message.id, isVisible, retryCount, needsPreview],
  ([threadId, turnId, itemId, visible, _retry, eligible], _previous, onCleanup) => {
    previewUrl.value = ''
    previewState.value = 'idle'
    if (!eligible || !visible || !turnId || !threadId.trim() || !turnId.trim() || !itemId.trim()) return

    const controller = new AbortController()
    previewState.value = 'loading'
    onCleanup(() => controller.abort())
    void fetchThreadGeneratedImage(threadId, turnId, itemId, controller.signal)
      .then((url) => {
        if (controller.signal.aborted) return
        previewUrl.value = url
        previewState.value = 'idle'
      })
      .catch(() => {
        if (controller.signal.aborted) return
        previewState.value = 'failed'
      })
  },
  { immediate: true, flush: 'post' },
)

function retryPreview(): void {
  retryCount.value += 1
}
</script>

<style scoped>
.thread-image-generation {
  display: flex;
  flex-direction: column;
  min-width: 0;
  color: var(--codex-muted-text);
  font-size: var(--codex-chat-font-size);
  line-height: calc(var(--codex-chat-font-size) + 8px);
}
.thread-image-generation-status {
  display: flex;
  align-items: center;
  min-width: 0;
}
.thread-image-generation-status > svg {
  flex: 0 0 16px;
  width: 16px;
  height: 16px;
  margin-inline-end: 8px;
}
.thread-image-preview-status { margin-inline-start: 8px; }
.thread-image-preview-retry {
  margin-inline-start: 6px;
  color: inherit;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.thread-image-generated-preview {
  align-self: flex-start;
  margin-block: 8px;
}
.thread-image-generation[data-status='failed'] { color: var(--codex-text); }
</style>
