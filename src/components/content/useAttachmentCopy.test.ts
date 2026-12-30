import { effectScope, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useAttachmentCopy } from './useAttachmentCopy'

function fixture() {
  const identity = ref('A')
  const scope = effectScope()
  const state = scope.run(() => useAttachmentCopy(() => identity.value))!
  return { identity, scope, ...state }
}

describe('attachment copy feedback ownership', () => {
  it('shows a failed copy and clears it when retrying successfully', async () => {
    const state = fixture()
    await state.runCopy(async () => false)
    expect(state.copyError.value).toBe(true)
    const action = vi.fn(async (_signal: AbortSignal) => true)
    const copy = state.runCopy(action)
    expect(action).toHaveBeenCalledOnce()
    expect(state.copyError.value).toBe(false)
    await copy
    expect(state.copyError.value).toBe(false)
    expect(action.mock.calls[0]?.[0]?.aborted).toBe(true)
    state.scope.stop()
  })

  it('cancels unused image preparation when writing is rejected immediately', async () => {
    const state = fixture()
    let signal!: AbortSignal
    await state.runCopy(async current => { signal = current; return false })
    expect(state.copyError.value).toBe(true)
    expect(signal.aborted).toBe(true)
    state.scope.stop()
  })

  it.each(['owner', 'new copy', 'dispose'])('rejects a delayed old result after %s changes', async change => {
    const state = fixture()
    let finish!: (value: boolean) => void
    let signal!: AbortSignal
    const copy = state.runCopy(current => { signal = current; return new Promise(resolve => { finish = resolve }) })
    if (change === 'owner') {
      state.identity.value = 'B'
      state.identity.value = 'A'
    } else if (change === 'new copy') {
      await state.runCopy(async () => true)
    } else state.scope.stop()
    expect(signal.aborted).toBe(true)
    finish(false)
    await copy
    expect(state.copyError.value).toBe(false)
    state.scope.stop()
  })
})
