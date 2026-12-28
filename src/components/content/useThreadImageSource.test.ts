import { effectScope, nextTick, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UiMessageImage } from '../../types/codex'
import { useThreadImageSource, type ThreadImageOwner } from './useThreadImageSource'

const imageApi = vi.hoisted(() => ({
  fetchThreadGeneratedImage: vi.fn(),
  fetchThreadUserImage: vi.fn(),
  invalidateThreadGeneratedImage: vi.fn(),
  invalidateThreadUserImage: vi.fn(),
}))

vi.mock('../../api/codexGateway', () => imageApi)

afterEach(() => vi.clearAllMocks())

function imageFailure(source: string): Event {
  const target = {
    isConnected: true,
    getAttribute: () => source,
  }
  return { type: 'error', target } as unknown as Event
}

describe('useThreadImageSource generated retries', () => {
  it('renews a failed direct generated URL with the exact thread, turn and item owner', async () => {
    const stale = 'https://images.example.test/stale.png'
    const fresh = 'https://images.example.test/fresh.png'
    const source = ref<UiMessageImage>(stale)
    const owner = ref<ThreadImageOwner>({ threadId: 'thread', turnId: 'turn-a', itemId: 'draw', kind: 'generated' })
    imageApi.fetchThreadGeneratedImage.mockResolvedValue(fresh)
    const scope = effectScope()
    const state = scope.run(() => useThreadImageSource(() => source.value, () => owner.value))!
    await nextTick()

    expect(state.source.value).toBe(stale)
    expect(imageApi.fetchThreadGeneratedImage).not.toHaveBeenCalled()
    state.settle(imageFailure(stale))
    expect(state.status.value).toBe('failed')
    expect(imageApi.invalidateThreadGeneratedImage).toHaveBeenCalledWith('thread', 'turn-a', 'draw', stale)

    state.retry()
    await nextTick()
    await Promise.resolve()
    expect(imageApi.fetchThreadGeneratedImage).toHaveBeenCalledOnce()
    expect(imageApi.fetchThreadGeneratedImage).toHaveBeenCalledWith('thread', 'turn-a', 'draw', expect.any(AbortSignal))
    expect(state.source.value).toBe(fresh)
    expect(state.status.value).toBe('loading')
    scope.stop()
  })

  it('keeps generated retries isolated when an item ID is reused by another turn', async () => {
    const source = ref<UiMessageImage>('https://images.example.test/stale.png')
    const owner = ref<ThreadImageOwner>({ threadId: 'thread', turnId: 'turn-a', itemId: 'draw', kind: 'generated' })
    let finish!: (url: string) => void
    imageApi.fetchThreadGeneratedImage.mockReturnValue(new Promise<string>(resolve => { finish = resolve }))
    const scope = effectScope()
    const state = scope.run(() => useThreadImageSource(() => source.value, () => owner.value))!
    await nextTick()
    state.settle(imageFailure(state.source.value))
    state.retry()
    await nextTick()
    expect(imageApi.fetchThreadGeneratedImage).toHaveBeenCalledWith('thread', 'turn-a', 'draw', expect.any(AbortSignal))

    owner.value = { threadId: 'thread', turnId: 'turn-b', itemId: 'draw', kind: 'generated' }
    await nextTick()
    finish('https://images.example.test/late-turn-a.png')
    await Promise.resolve()
    expect(state.source.value).toBe('https://images.example.test/stale.png')
    expect(imageApi.fetchThreadGeneratedImage).toHaveBeenCalledOnce()
    scope.stop()
  })

  it('keeps user attachment retries on their indexed source and existing invalidation path', async () => {
    const source = ref<UiMessageImage>({ index: 2, sourceKey: 'prompt:1' })
    const owner = ref<ThreadImageOwner>({ threadId: 'thread', turnId: 'turn', itemId: 'prompt' })
    imageApi.fetchThreadUserImage.mockResolvedValue('https://images.example.test/attachment.png')
    const scope = effectScope()
    const state = scope.run(() => useThreadImageSource(() => source.value, () => owner.value))!
    await Promise.resolve()
    expect(imageApi.fetchThreadUserImage).toHaveBeenCalledWith(
      'thread', 'turn', 'prompt', { index: 2, sourceKey: 'prompt:1' }, expect.any(AbortSignal),
    )
    state.settle(imageFailure(state.source.value))
    expect(imageApi.invalidateThreadUserImage).toHaveBeenCalledWith(
      'thread', 'turn', 'prompt', { index: 2, sourceKey: 'prompt:1' }, state.source.value,
    )
    expect(imageApi.fetchThreadGeneratedImage).not.toHaveBeenCalled()
    scope.stop()
  })
})
