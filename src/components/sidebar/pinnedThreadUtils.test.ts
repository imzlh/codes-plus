import { watch } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getPinnedThreadState, persistPinnedThreadIds } from '../../api/codexGateway'
import { reconcilePinnedThreadIds, usePinnedThreads } from './pinnedThreadUtils'

vi.mock('../../api/codexGateway', () => ({
  getPinnedThreadState: vi.fn(),
  persistPinnedThreadIds: vi.fn(),
}))

afterEach(() => vi.clearAllMocks())

describe('usePinnedThreads', () => {
  it('filters early archive and delete events before any row can trigger a summary read', async () => {
    let finishRead!: (state: { threadIds: string[] }) => void
    const response = new Promise<{ threadIds: string[] }>(resolve => { finishRead = resolve })
    vi.mocked(getPinnedThreadState).mockReturnValueOnce(response)
    const pins = usePinnedThreads()
    const published: string[][] = []
    const stop = watch(pins.ids, ids => { published.push(ids) }, { flush: 'sync' })

    pins.removeThreadPins(['archive'])
    pins.removeThreadPins(['deleted', 'child'])
    pins.removeThreadPins(['archive'])
    expect(persistPinnedThreadIds).not.toHaveBeenCalled()
    finishRead({ threadIds: ['archive', 'unloaded', 'deleted', 'child', 'visible'] })
    await response
    stop()

    expect(published).toEqual([['unloaded', 'visible']])
    expect(persistPinnedThreadIds).toHaveBeenCalledExactlyOnceWith(['unloaded', 'visible'])
  })

  it('does not save a read, unrelated removals, or duplicate notifications', async () => {
    const response = Promise.resolve({ threadIds: [' visible ', 'unloaded', 'visible', ''] })
    vi.mocked(getPinnedThreadState).mockReturnValueOnce(response)
    const pins = usePinnedThreads()
    pins.removeThreadPins(['unrelated'])
    await response
    pins.removeThreadPins(['other'])
    expect(pins.ids.value).toEqual(['visible', 'unloaded'])
    expect(persistPinnedThreadIds).not.toHaveBeenCalled()

    pins.removeThreadPins(['visible'])
    pins.removeThreadPins(['visible'])
    expect(pins.ids.value).toEqual(['unloaded'])
    expect(persistPinnedThreadIds).toHaveBeenCalledExactlyOnceWith(['unloaded'])
  })

  it('applies pin clicks and lifecycle events in order even when the initial read is pending', async () => {
    const response = Promise.resolve({ threadIds: ['keep', 'unpin'] })
    vi.mocked(getPinnedThreadState).mockReturnValueOnce(response)
    const pins = usePinnedThreads()
    pins.toggleThreadPin('new')
    pins.toggleThreadPin('unpin')
    pins.toggleThreadPin('archived')
    pins.removeThreadPins(['archived'])
    await response
    expect(pins.ids.value).toEqual(['new', 'keep'])
    pins.toggleThreadPin('keep')
    pins.toggleThreadPin('keep')
    expect(pins.ids.value).toEqual(['keep', 'new'])
    expect(vi.mocked(persistPinnedThreadIds).mock.calls).toEqual([[['new', 'keep']], [['new']], [['keep', 'new']]])
  })
})

describe('reconcilePinnedThreadIds', () => {
  it('keeps pins whose threads have not loaded while pagination is still incomplete', () => {
    expect(
      reconcilePinnedThreadIds(['loaded', 'not-yet-loaded'], new Set(['loaded']), {
        canPruneMissing: false,
      }),
    ).toEqual(['loaded', 'not-yet-loaded'])
  })

  it('prunes missing pins after the thread list is fully loaded', () => {
    expect(
      reconcilePinnedThreadIds(['loaded', 'missing'], new Set(['loaded']), {
        canPruneMissing: true,
      }),
    ).toEqual(['loaded'])
  })
})
