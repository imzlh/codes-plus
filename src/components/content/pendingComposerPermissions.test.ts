import { effectScope, nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getComposerPermissionData, permissionOptions, type ComposerPermissionData, type ThreadPermissionSettings } from '../../api/threadPermissions'
import { createPendingComposerPermissions } from './pendingComposerPermissions'
import { useComposerPermissions } from './useComposerPermissions'

vi.mock('../../api/threadPermissions', { spy: true })
afterEach(() => { vi.restoreAllMocks() })

const home = '__new-thread__'
const a = '/work/alpha'
const b = '/work/beta'
const snapshot: ComposerPermissionData = {
  settings: null, config: { sandbox_mode: 'workspace-write' }, profiles: [], requirements: null,
}
const unloaded = { ...snapshot, unloaded: true }
const options = permissionOptions(null)
const full = options.find(option => option.value === 'full-access')!
const ask = options.find(option => option.value === 'workspace-write')!
const workspace: ThreadPermissionSettings = {
  approvalPolicy: 'on-request', approvalsReviewer: 'user', activePermissionProfile: null,
  sandboxPolicy: { type: 'workspaceWrite', writableRoots: [a], networkAccess: false, excludeSlashTmp: false, excludeTmpdirEnvVar: false },
}
const unrestricted: ThreadPermissionSettings = {
  approvalPolicy: 'never', approvalsReviewer: 'user', activePermissionProfile: null, sandboxPolicy: { type: 'dangerFullAccess' },
}

describe('unsent composer permissions', () => {
  it('uses a live settings event instead of a stale unloaded read while retaining the fetched policy', async () => {
    const scope = effectScope()
    const history = Promise.withResolvers<ComposerPermissionData>()
    vi.mocked(getComposerPermissionData).mockReturnValueOnce(history.promise)
    const state = scope.run(() => useComposerPermissions(() => ({ ready: true, threadId: 'saved', cwd: a }), vi.fn()))!
    try {
      state.receiveSettings(unrestricted)
      expect(state.data.value).toBeUndefined()
      history.resolve({ ...unloaded, settings: workspace })
      await nextTick()
      expect(state.data.value).toEqual({ ...snapshot, unloaded: false, settings: unrestricted })
    } finally {
      scope.stop()
    }
  })

  it.each([false, true])('keeps the attempted choice after resume and a rejected turn (echo: %s)', async echo => {
    const store = createPendingComposerPermissions()
    const data = { ...unloaded, settings: unrestricted }
    const choice = store.remember('saved', a, data, ask)!
    await expect(store.submit(choice, async () => {
      if (echo) store.receiveSettings('saved', { ...unrestricted, serviceTier: 'fast' } as ThreadPermissionSettings)
      throw new Error('turn/start rejected')
    })).rejects.toThrow('turn/start rejected')
    store.receiveSettings('saved', unrestricted)
    expect(store.restore('saved', a, { ...data, unloaded: false }, options)?.overrides).toBe(choice)
    await store.submit(choice, async () => true)
    expect(store.pending('saved', a)).toBeUndefined()
  })

  it.each(['before', 'after', 'read'])('retains the newer preset across the prior grant echo (%s)', async timing => {
    const store = createPendingComposerPermissions()
    const data = { ...unloaded, settings: workspace }
    const first = store.remember('saved', a, data, full)!
    let next
    await store.submit(first, async () => {
      next = store.remember('saved', a, data, ask)
      if (timing === 'before') store.receiveSettings('saved', unrestricted)
      return true
    })
    if (timing === 'after') store.receiveSettings('saved', unrestricted)
    const loaded = { ...snapshot, settings: unrestricted }
    expect(store.restore('saved', a, loaded, options)?.overrides).toBe(next)
    store.receiveSettings('saved', { ...workspace, approvalPolicy: 'untrusted' })
    expect(store.pending('saved', a)).toBeUndefined()
  })

  it('does not revive attempted grants after changed requirements, external settings or a declined submit', async () => {
    const data = { ...unloaded, settings: workspace }
    const store = createPendingComposerPermissions()
    const skipped = store.remember('saved', a, data, full)!
    await store.submit(skipped, async () => false)
    expect(store.restore('saved', a, { ...data, unloaded: false }, options)).toBeUndefined()
    const first = store.remember('saved', a, data, full)!
    await expect(store.submit(first, async () => { throw new Error('rejected') })).rejects.toThrow()
    expect(store.restore('saved', a, { ...data, unloaded: false }, options)?.overrides).toBe(first)
    expect(store.restore('saved', a, { ...data, requirements: { defaultPermissions: ':read-only' } }, options)).toBeUndefined()
    const next = store.remember('saved', a, data, full)!
    await expect(store.submit(next, async () => { throw new Error('rejected') })).rejects.toThrow()
    store.receiveSettings('saved', { ...workspace, approvalsReviewer: 'guardian_subagent' })
    expect(store.pending('saved', a)).toBeUndefined()
  })

  it('treats reordered permission fields and an implicit user reviewer as the same resume echo', async () => {
    const store = createPendingComposerPermissions()
    const data = { ...unloaded, settings: workspace }
    const askAgain = store.remember('saved', a, data, ask)!
    const echoed = {
      ...workspace, approvalsReviewer: undefined,
      sandboxPolicy: { networkAccess: false, writableRoots: [a], excludeSlashTmp: false, excludeTmpdirEnvVar: false, type: 'workspaceWrite' as const },
    }
    await expect(store.submit(askAgain, async () => {
      store.receiveSettings('saved', echoed)
      throw new Error('rejected')
    })).rejects.toThrow()
    expect(store.restore('saved', a, { ...snapshot, settings: echoed }, options)?.overrides).toBe(askAgain)
    store.receiveSettings('saved', { ...echoed, sandboxPolicy: { ...echoed.sandboxPolicy, networkAccess: true } })
    expect(store.pending('saved', a)).toBeUndefined()
  })

  it('blocks every submit for the saving scope until receipt and keeps a replacement choice', async () => {
    const store = createPendingComposerPermissions()
    const initial = store.remember('saved', a, unloaded, full)!
    const finish = store.beginSave('saved', a)
    const writing = store.saving('saved', a)
    expect(writing).toBeInstanceOf(Promise)
    expect(store.ready('saved', a, initial)).toBe(false)
    expect(store.ready('saved', b)).toBe(true)
    const newer = store.remember('saved', a, unloaded, ask)!
    finish(true)
    await writing
    expect(store.pending('saved', a)?.overrides).toBe(newer)
    expect(store.ready('saved', a)).toBe(false)
    expect(store.ready('saved', a, newer)).toBe(true)
  })
  it('only restores a pending choice for the same thread and project in the same App', () => {
    const store = createPendingComposerPermissions()
    store.remember('saved', a, unloaded, full)
    store.remember(home, b, snapshot, full)
    expect(store.restore('other', a, unloaded, options)).toBeUndefined()
    expect(store.restore('saved', b, unloaded, options)).toBeUndefined()
    expect(store.restore(home, '', snapshot, options)).toBeUndefined()
    expect(store.restore(home, a, snapshot, options)).toBeUndefined()
    expect(store.restore('saved', a, unloaded, options)?.overrides).toEqual(full.overrides)
    expect(store.restore(home, b, snapshot, options)?.overrides).toEqual(full.overrides)
    expect(createPendingComposerPermissions().restore(home, b, snapshot, options)).toBeUndefined()
  })

  it('keeps the original request available for retry and consumes only the selection that succeeded', () => {
    const store = createPendingComposerPermissions()
    store.remember(home, a, snapshot, full)
    const first = store.restore(home, a, snapshot, options)!.overrides
    store.remember(home, b, snapshot, full)
    expect(store.restore(home, a, snapshot, options)?.overrides).toBe(first)
    store.remember(home, a, snapshot, ask)
    store.remember(home, a, snapshot, full)
    store.consume(first)
    const next = store.restore(home, a, snapshot, options)!.overrides
    expect(next).not.toBe(first)
    store.consume(next)
    expect(store.restore(home, a, snapshot, options)).toBeUndefined()
    expect(store.restore(home, b, snapshot, options)?.overrides).toEqual(full.overrides)
  })

  it('forgets the old grant permanently when a new model requires automatic review', () => {
    const store = createPendingComposerPermissions()
    const requirements = { autoReview: { requiredOnModels: ['restricted'] } }
    const data = { ...unloaded, requirements }
    store.remember('saved', a, data, full)
    const restricted = permissionOptions(requirements, [], { modelId: 'restricted' })
    expect(store.restore('saved', a, data, restricted)).toBeUndefined()
    expect(store.restore('saved', a, data, options)).toBeUndefined()
  })

  it('does not reuse a confirmation after changes to the policy, effective settings or loaded state', () => {
    const store = createPendingComposerPermissions()
    const changes: ComposerPermissionData[] = [
      { ...unloaded, requirements: { defaultPermissions: ':read-only' } },
      { ...unloaded, config: { sandbox_mode: 'read-only' } },
      { ...unloaded, settings: { approvalPolicy: 'untrusted', sandboxPolicy: null, activePermissionProfile: null } },
      { ...unloaded, unloaded: false },
    ]
    for (const changed of changes) {
      store.remember('saved', a, unloaded, full)
      expect(store.restore('saved', a, changed, options)).toBeUndefined()
      expect(store.restore('saved', a, unloaded, options)).toBeUndefined()
    }
  })

  it('lets background settings updates supersede pending overrides for the affected thread only', () => {
    const store = createPendingComposerPermissions()
    store.remember('saved', a, unloaded, full)
    store.remember('other', a, unloaded, ask)
    store.receiveSettings('saved', workspace)
    expect(store.restore('saved', a, unloaded, options)).toBeUndefined()
    expect(store.restore('other', a, unloaded, options)?.overrides).toEqual(ask.overrides)
  })
})
