import { onScopeDispose, ref, watch, type Ref } from 'vue'

export function useScreenWakeLock(enabled: Ref<boolean>, running: Readonly<Ref<boolean>>) {
  const supported = typeof document !== 'undefined' && typeof navigator !== 'undefined'
    && typeof navigator.wakeLock?.request === 'function'
  const unavailable = ref(false)
  if (!supported) return { supported, unavailable }

  const visible = ref(!document.hidden)
  function updateVisibility(): void {
    visible.value = !document.hidden
  }
  document.addEventListener('visibilitychange', updateVisibility)
  onScopeDispose(() => document.removeEventListener('visibilitychange', updateVisibility))

  watch(
    () => enabled.value && running.value && visible.value,
    async (active, _previous, onCleanup) => {
      unavailable.value = false
      if (!active) return

      let cancelled = false
      let lock: WakeLockSentinel | undefined
      function onRelease(): void {
        unavailable.value = true
      }
      onCleanup(() => {
        cancelled = true
        if (!lock) return
        lock.removeEventListener('release', onRelease)
        if (!lock.released) void lock.release().catch(() => {})
      })

      try {
        lock = await navigator.wakeLock.request('screen')
        if (cancelled) {
          await lock.release()
          return
        }
        unavailable.value = lock.released
        lock.addEventListener('release', onRelease, { once: true })
      } catch {
        if (!cancelled) unavailable.value = true
      }
    },
    { immediate: true, flush: 'sync' },
  )

  return { supported, unavailable }
}
