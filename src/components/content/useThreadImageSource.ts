import { computed, ref, watch, type Ref } from 'vue'
import { fetchThreadUserImage, invalidateThreadUserImage } from '../../api/codexGateway'
import type { UiMessageImage } from '../../types/codex'
import { toRenderableImageUrl } from '../../utils/imageUrls'

export type ThreadImageOwner = { threadId: string; turnId: string; itemId: string }

/** Resolve one attachment at a time. A modal needs its selected image now;
 * a transcript thumbnail waits until it approaches the scrolling viewport. */
export function useThreadImageSource(
  image: () => UiMessageImage | undefined,
  owner: () => ThreadImageOwner | undefined,
  thumbnail?: Ref<HTMLElement | null>,
) {
  const source = ref('')
  const status = ref<'loading' | 'ready' | 'failed'>('loading')
  const retryCount = ref(0)
  const identity = computed(() => {
    const value = image()
    if (!value || typeof value === 'string') return value
    const context = owner()
    // Reloading a page can create new objects for the same image. Avoid
    // canceling a pending read or automatically retrying a failed one.
    return JSON.stringify([context?.threadId, context?.turnId, context?.itemId, value.index, value.sourceKey, value.fileId])
  })

  const target = computed(() => typeof image() === 'object' ? thumbnail?.value : undefined)
  watch([identity, target, retryCount], ([, element, retries], previous, onCleanup) => {
    const value = image()
    source.value = typeof value === 'string' ? toRenderableImageUrl(value) : ''
    status.value = 'loading'
    if (!value || typeof value === 'string') return
    const context = owner()
    if (!context) {
      status.value = 'failed'
      return
    }
    if (thumbnail && !element) return

    const controller = new AbortController()
    const { signal } = controller
    let observer: IntersectionObserver | undefined
    onCleanup(() => {
      observer?.disconnect()
      controller.abort()
    })
    const load = async (): Promise<void> => {
      if (signal.aborted) return
      observer?.disconnect()
      try {
        const url = await fetchThreadUserImage(context.threadId, context.turnId, context.itemId, value, signal)
        if (!signal.aborted) source.value = url
      } catch {
        if (!signal.aborted) status.value = 'failed'
      }
    }

    const retrying = retries > 0 && previous[2] !== retries
    if (!element || retrying || typeof IntersectionObserver === 'undefined') {
      void load()
      return
    }
    observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) void load()
    }, { root: element.closest('.conversation-list'), rootMargin: '400px' })
    observer.observe(element)
  }, { immediate: true })

  function retry(): void {
    retryCount.value++
  }

  function settle(event: Event): void {
    const element = event.target as HTMLImageElement
    if (!element.isConnected || element.getAttribute('src') !== source.value) return
    status.value = event.type === 'load' ? 'ready' : 'failed'
    const value = image()
    const context = owner()
    if (status.value === 'failed' && context && typeof value === 'object') {
      invalidateThreadUserImage(context.threadId, context.turnId, context.itemId, value, source.value)
    }
  }

  return { source, status, retry, settle }
}
