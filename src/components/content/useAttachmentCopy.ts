import { onScopeDispose, ref, watch } from 'vue'

/** Copy feedback belongs to the attachment that initiated the action. */
export function useAttachmentCopy(identity: () => unknown) {
  const copyError = ref(false)
  let pending: AbortController | undefined

  function reset(): void {
    pending?.abort()
    pending = undefined
    copyError.value = false
  }

  async function runCopy(action: (signal: AbortSignal) => Promise<boolean>): Promise<void> {
    reset()
    const controller = new AbortController()
    pending = controller
    try {
      const copied = await action(controller.signal)
      if (pending === controller && !controller.signal.aborted) copyError.value = !copied
    } catch {
      if (pending === controller && !controller.signal.aborted) copyError.value = true
    } finally {
      // The browser may reject writing before consuming the image promise.
      // Stop preparation as soon as this copy action has settled.
      controller.abort()
      if (pending === controller) pending = undefined
    }
  }

  watch(identity, reset, { flush: 'sync' })
  onScopeDispose(reset)
  return { copyError, runCopy }
}
