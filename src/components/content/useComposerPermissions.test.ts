import { effectScope, nextTick, reactive } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getComposerPermissionData, type ComposerPermissionData } from '../../api/threadPermissions'
import { useComposerPermissions } from './useComposerPermissions'

vi.mock('../../api/threadPermissions', () => ({ getComposerPermissionData: vi.fn() }))
const read = vi.mocked(getComposerPermissionData)
const scopes: ReturnType<typeof effectScope>[] = []
const snapshot = (label: string): ComposerPermissionData => ({
  settings: null, requirements: null, profiles: [{ id: label, allowed: true, description: null }], config: {},
})
function fixture(ready = false, threadId = 'saved', cwd = '') {
  const context = reactive({ ready, threadId, cwd })
  const reset = vi.fn()
  const scope = effectScope()
  scopes.push(scope)
  const state = scope.run(() => useComposerPermissions(() => ({ ...context }), reset))!
  return { context, state, reset, scope }
}
const flush = async () => { await nextTick(); await Promise.resolve(); await nextTick() }

afterEach(() => {
  for (const scope of scopes.splice(0)) scope.stop()
  vi.resetAllMocks()
})

describe('composer permission context loading', () => {
  it('waits for saved-thread metadata, then reads its final cwd exactly once', async () => {
    read.mockResolvedValue(snapshot('project'))
    const { context, state } = fixture()
    expect(read).not.toHaveBeenCalled()
    context.ready = true
    context.cwd = '/work/project'
    await flush()
    expect(read).toHaveBeenCalledExactlyOnceWith('saved', '/work/project')
    expect(state.data.value?.profiles[0].id).toBe('project')
  })

  it.each([['__new-thread__', ''], ['projectless', '']])('loads a known projectless %s context immediately', async (threadId, cwd) => {
    read.mockResolvedValue(snapshot('global'))
    const { state } = fixture(true, threadId, cwd)
    expect(read).toHaveBeenCalledExactlyOnceWith(threadId, '')
    await flush()
    expect(state.data.value?.profiles[0].id).toBe('global')
  })

  it('batches a thread and cwd switch, clears stale options immediately, and ignores a late prior snapshot', async () => {
    let finish!: (data: ComposerPermissionData) => void
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce(snapshot('next-project'))
    const { context, state, reset } = fixture(true, 'first', '/work/first')
    const previous = state.generation
    context.threadId = 'next'
    context.cwd = '/work/next'
    expect(state.generation).toBeGreaterThan(previous)
    expect(state.data.value).toBeUndefined()
    expect(reset).toHaveBeenCalled()
    await flush()
    expect(read.mock.calls).toEqual([['first', '/work/first'], ['next', '/work/next']])
    expect(state.data.value?.profiles[0].id).toBe('next-project')
    finish(snapshot('old-project'))
    await flush()
    expect(state.data.value?.profiles[0].id).toBe('next-project')
  })

  it('invalidates an in-flight read when readiness is lost, and retries the current scope after rejection', async () => {
    let fail!: (cause: Error) => void
    read.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
      .mockRejectedValueOnce(new Error('requirements unavailable'))
      .mockResolvedValueOnce(snapshot('recovered'))
    const { context, state } = fixture(true, 'first', '/work/first')
    context.ready = false
    await flush()
    fail(new Error('stale failure'))
    await flush()
    expect(state.errorMessage.value).toBe('')
    expect(state.isLoading.value).toBe(false)
    expect(read).toHaveBeenCalledTimes(1)
    context.threadId = 'second'
    context.cwd = '/work/second'
    context.ready = true
    await flush()
    expect(state.errorMessage.value).toBe('Failed to load permissions')
    expect(state.data.value).toBeUndefined()
    await state.load()
    expect(read.mock.calls).toEqual([['first', '/work/first'], ['second', '/work/second'], ['second', '/work/second']])
    expect(state.errorMessage.value).toBe('')
    expect(state.data.value?.profiles[0].id).toBe('recovered')
  })

  it('does not apply pending results after unmounting', async () => {
    let finish!: (data: ComposerPermissionData) => void
    read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const { state, scope } = fixture(true, 'first', '/work/first')
    scope.stop()
    finish(snapshot('too-late'))
    await flush()
    expect(state.data.value).toBeUndefined()
  })
})
