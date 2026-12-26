import { effectScope, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useScreenWakeLock } from './useScreenWakeLock'

function sentinel() {
  return Object.assign(new EventTarget(), { released: false, release: vi.fn(async () => {}) })
}

afterEach(() => vi.unstubAllGlobals())

describe('screen wake lock', () => {
  it('releases a late grant without disrupting the lock for a newly visible page', async () => {
    const page = Object.assign(new EventTarget(), { hidden: false })
    const stale = sentinel()
    const current = sentinel()
    let grant!: (lock: typeof stale) => void
    const pending = new Promise<typeof stale>(resolve => { grant = resolve })
    const request = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(current)
    vi.stubGlobal('navigator', { wakeLock: { request } })
    vi.stubGlobal('document', page)
    const scope = effectScope()
    const running = ref(false)
    const state = scope.run(() => useScreenWakeLock(ref(true), running))!
    expect(request).not.toHaveBeenCalled()

    running.value = true
    page.hidden = true
    page.dispatchEvent(new Event('visibilitychange'))
    page.hidden = false
    page.dispatchEvent(new Event('visibilitychange'))
    grant(stale)
    await pending
    expect(stale.release).toHaveBeenCalledOnce()
    expect(current.release).not.toHaveBeenCalled()
    expect(state.unavailable.value).toBe(false)

    scope.stop()
    expect(current.release).toHaveBeenCalledOnce()
  })

  it('recovers from a denial on the next task and releases when disabled', async () => {
    const lock = sentinel()
    const request = vi.fn().mockRejectedValueOnce(new Error('Denied')).mockResolvedValueOnce(lock)
    vi.stubGlobal('navigator', { wakeLock: { request } })
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
    const scope = effectScope()
    const enabled = ref(true)
    const running = ref(true)
    const state = scope.run(() => useScreenWakeLock(enabled, running))!
    await Promise.resolve()
    expect(state.unavailable.value).toBe(true)

    running.value = false
    running.value = true
    await Promise.resolve()
    expect(state.unavailable.value).toBe(false)
    enabled.value = false
    expect(lock.release).toHaveBeenCalledOnce()
    scope.stop()
  })
})
