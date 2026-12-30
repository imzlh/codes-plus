import { createApp, h, provide, shallowReactive } from 'vue'
import ComposerPermissionDropdown from '../src/components/content/ComposerPermissionDropdown.vue'
import { pendingComposerPermissionsKey } from '../src/components/content/pendingComposerPermissions'

type Option = {
  value: string
  label: string
  description: string
  allowed: boolean
  overrides: Record<string, unknown>
  disabledReason?: string
}

type FixtureState = {
  settings: Record<string, unknown>
  options: Option[]
  updateCalls: Array<{ threadId: string; overrides: Record<string, unknown> }>
  updateBehavior: 'resolve' | 'reject' | 'deferred'
  pendingSave?: { resolve: () => void; reject: (error: Error) => void }
  lastError?: unknown
  saving: Map<string, Promise<void>>
  context: { activeThreadId: string; cwd: string; disabled: boolean; permissionContextReady: boolean }
  permissionUpdates: Array<Record<string, unknown> | undefined>
}

declare global {
  interface Window {
    __permissionBrowserState: FixtureState
    mountPermissionDropdown: (state: Omit<FixtureState, 'updateCalls' | 'saving' | 'context' | 'permissionUpdates'>) => void
    unmountPermissionDropdown: () => void
  }
}

let app: ReturnType<typeof createApp> | undefined

window.mountPermissionDropdown = (input) => {
  app?.unmount()
  const state: FixtureState = {
    ...input, updateCalls: [], saving: shallowReactive(new Map()), permissionUpdates: [],
    context: shallowReactive({ activeThreadId: 'thread-1', cwd: '/work/project', disabled: false, permissionContextReady: true }),
  }
  window.__permissionBrowserState = state
  const pendingPermissions = {
    checking: { value: '' },
    pending: () => undefined,
    saving: (threadId: string, cwd: string) => state.saving.get(JSON.stringify([threadId, cwd.trim()])),
    restore: () => undefined,
    beginSave(threadId: string, cwd: string) {
      const key = JSON.stringify([threadId, cwd.trim()])
      let resolve!: () => void
      const promise = new Promise<void>((done) => { resolve = done })
      state.saving.set(key, promise)
      return () => {
        if (state.saving.get(key) === promise) state.saving.delete(key)
        resolve()
      }
    },
  }
  app = createApp({
    setup() {
      provide(pendingComposerPermissionsKey, pendingPermissions as never)
      return () => [
        h(ComposerPermissionDropdown, {
          ...state.context, modelId: 'fixture-model',
          onPermissionError: (_threadId: string, error: unknown) => { state.lastError = error },
          'onUpdate:permission-mode': (overrides: Record<string, unknown> | undefined) => { state.permissionUpdates.push(overrides) },
        }),
        h('textarea', { id: 'permission-draft', 'aria-label': 'Message draft' }),
        h('button', { id: 'permission-outside', type: 'button' }, 'Other action'),
      ]
    },
  })
  app.mount('#app')
}

window.unmountPermissionDropdown = () => {
  app?.unmount()
  app = undefined
}
