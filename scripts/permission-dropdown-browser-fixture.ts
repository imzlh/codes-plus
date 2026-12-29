import { createApp, h, provide } from 'vue'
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
  updateBehavior: 'resolve' | 'reject'
  lastError?: unknown
  saving: Map<string, Promise<void>>
}

declare global {
  interface Window {
    __permissionBrowserState: FixtureState
    mountPermissionDropdown: (state: Omit<FixtureState, 'updateCalls' | 'saving'>) => void
    unmountPermissionDropdown: () => void
  }
}

let app: ReturnType<typeof createApp> | undefined

window.mountPermissionDropdown = (input) => {
  app?.unmount()
  const state: FixtureState = { ...input, updateCalls: [], saving: new Map() }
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
      return () => h(ComposerPermissionDropdown, {
        activeThreadId: 'thread-1', cwd: '/work/project', modelId: 'fixture-model',
        onPermissionError: (_threadId: string, error: unknown) => { state.lastError = error },
      })
    },
  })
  app.mount('#app')
}

window.unmountPermissionDropdown = () => {
  app?.unmount()
  app = undefined
}
