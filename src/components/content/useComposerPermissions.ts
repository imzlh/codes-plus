import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { getComposerPermissionData, type ComposerPermissionData, type ThreadPermissionSettings } from '../../api/threadPermissions'

export type ComposerPermissionContext = {
  ready: boolean
  threadId: string
  cwd: string
}

/** Read effective permissions only after the current thread's workspace is known. */
export function useComposerPermissions(
  source: () => ComposerPermissionContext,
  reset: () => void,
  saving?: (threadId: string, cwd: string) => Promise<void> | undefined,
) {
  const context = computed(source)
  const data = shallowRef<ComposerPermissionData>()
  const liveSettings = shallowRef<ThreadPermissionSettings>()
  const waitingForWrite = ref(false)
  const isLoading = ref(false)
  const errorMessage = ref('')
  let generation = 0

  function receiveSettings(settings: ThreadPermissionSettings): void {
    liveSettings.value = settings
    if (data.value) data.value = { ...data.value, settings, unloaded: false }
  }

  async function load(): Promise<void> {
    const request = ++generation
    const { ready, threadId, cwd } = context.value
    if (!ready || !threadId) return
    isLoading.value = true
    try {
      const write = saving?.(threadId, cwd)
      if (write) {
        waitingForWrite.value = true
        await write
        if (request !== generation) return
      }
      const result = await getComposerPermissionData(threadId, cwd)
      if (request !== generation) return
      data.value = liveSettings.value ? { ...result, settings: liveSettings.value, unloaded: false } : result
      waitingForWrite.value = false
      errorMessage.value = ''
    } catch {
      if (request === generation) errorMessage.value = 'Failed to load permissions'
    } finally {
      if (request === generation) isLoading.value = false
    }
  }

  watch(context, () => {
    // Discard the old context immediately, including requests that settle
    // before Vue next flushes the component's render queue.
    generation++
    waitingForWrite.value = false
    liveSettings.value = undefined
    data.value = undefined
    errorMessage.value = ''
    isLoading.value = false
    reset()
  }, { immediate: true, flush: 'sync' })

  // Props are patched individually. Coalesce threadId/cwd/ready changes into
  // one read of the final scope instead of reading a new thread in an old cwd.
  watch(context, ({ ready }) => {
    if (ready) void load()
  }, { immediate: true })

  onScopeDispose(() => { generation++ })
  return { data, liveSettings, receiveSettings, waitingForWrite, isLoading, errorMessage, load, get generation() { return generation } }
}
