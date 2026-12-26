import { ref, shallowReactive, type InjectionKey } from 'vue'
import {
  permissionModeForSettings, type ComposerPermissionData, type ComposerPermissionOption,
  type ThreadPermissionOverrides, type ThreadPermissionSettings,
} from '../../api/threadPermissions'

type Choice = {
  threadId: string
  mode: ComposerPermissionOption['value']
  overrides: ThreadPermissionOverrides
  policy: string
  settings: string
  sending?: boolean
  attempted?: boolean
  accepted?: boolean
  predecessor?: Choice
}

function permissionKey(value: unknown): string {
  return JSON.stringify(value, (_, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item)
}

// Only retain permission-related fields: config/read can also contain unrelated settings.
function policyKey({ requirements, profiles, config }: ComposerPermissionData): string {
  return permissionKey([
    requirements, profiles, config.sandbox_mode, config.sandbox_workspace_write,
    config.approval_policy, config.approvals_reviewer, config.default_permissions,
    config['features.guardian_approval'] ?? config.features?.guardian_approval,
  ])
}

function settingsKey(settings: ThreadPermissionSettings | null): string {
  if (!settings) return ''
  const { approvalPolicy, approvalsReviewer, sandboxPolicy, activePermissionProfile } = settings
  return permissionKey([approvalPolicy, approvalsReviewer ?? 'user', sandboxPolicy, activePermissionProfile])
}

export function matchesPermissionUpdate(option: Pick<Choice, 'mode' | 'overrides'>, settings: ThreadPermissionSettings): boolean {
  const { approvalPolicy, approvalsReviewer, sandboxPolicy, permissions } = option.overrides
  if (option.mode !== permissionModeForSettings(settings)) return false
  if (settings.activePermissionProfile && settings.activePermissionProfile.id !== permissions) return false
  if (approvalPolicy && permissionKey(approvalPolicy) !== permissionKey(settings.approvalPolicy)) return false
  if (approvalsReviewer && approvalsReviewer !== (settings.approvalsReviewer ?? 'user')) return false
  return !sandboxPolicy || permissionKey(sandboxPolicy) === permissionKey(settings.sandboxPolicy)
}

function acceptsLoadedSettings(choice: Choice, settings: ThreadPermissionSettings | null): boolean {
  const prior = choice.predecessor
  if (settings && prior && (prior.sending || prior.accepted) && matchesPermissionUpdate(prior, settings)
    && (prior.mode === 'full-access' || prior.mode === 'workspace-write' || prior.mode === 'guardian-approvals')
    && (choice.mode === 'workspace-write' || choice.mode === 'read-only' || choice.mode === 'guardian-approvals')) {
    choice.settings = settingsKey(settings)
    choice.attempted = true
    choice.predecessor = undefined
    return true
  }
  return !!settings && !!(choice.sending || choice.attempted || prior?.sending || prior?.accepted) && choice.settings === settingsKey(settings)
}

export function permissionScope(threadId: string, cwd: string): string {
  return JSON.stringify([threadId, cwd.trim()])
}

/** Confirmed, unsent presets live only for the lifetime of this App instance. */
export function createPendingComposerPermissions() {
  const choices = shallowReactive(new Map<string, Choice>())
  const writes = shallowReactive(new Map<string, Promise<void>>())
  const checking = ref('')
  function consume(overrides?: ThreadPermissionOverrides) {
    if (!overrides) return
    for (const [key, choice] of choices) {
      if (choice.overrides === overrides) {
        choice.accepted = true
        choices.delete(key)
        return
      }
    }
  }
  return {
    checking,
    pending: (threadId: string, cwd: string) => choices.get(permissionScope(threadId, cwd)),
    saving: (threadId: string, cwd: string) => writes.get(permissionScope(threadId, cwd)),
    beginSave(threadId: string, cwd: string) {
      const key = permissionScope(threadId, cwd)
      const original = choices.get(key)
      let resolve!: () => void
      const write = new Promise<void>(done => { resolve = done })
      writes.set(key, write)
      return (success: boolean) => {
        if (writes.get(key) === write) {
          if (success && choices.get(key) === original) choices.delete(key)
          writes.delete(key)
        }
        resolve()
      }
    },
    ready(threadId: string, cwd: string, overrides?: ThreadPermissionOverrides) {
      const key = permissionScope(threadId, cwd)
      const pending = choices.get(key)
      return checking.value !== key && !writes.has(key) && (!pending || pending.overrides === overrides)
    },
    remember(threadId: string, cwd: string, data: ComposerPermissionData, option: ComposerPermissionOption) {
      if (!option.allowed || (!data.unloaded && threadId !== '__new-thread__')) return
      // Each deliberate selection gets a distinct identity, even when the same
      // option is selected again while an earlier submission is in flight.
      const overrides = { ...option.overrides }
      const key = permissionScope(threadId, cwd)
      const current = choices.get(key)
      const predecessor = current?.sending ? current : current?.predecessor
      choices.set(key, { threadId, mode: option.value, overrides, policy: policyKey(data), settings: settingsKey(data.settings), predecessor })
      return overrides
    },
    restore(threadId: string, cwd: string, data: ComposerPermissionData, options: readonly ComposerPermissionOption[]) {
      const key = permissionScope(threadId, cwd)
      const choice = choices.get(key)
      if (!choice) return
      const match = options.find(option => option.value === choice.mode && option.allowed)
      const validSettings = data.unloaded || threadId === '__new-thread__'
        ? choice.settings === settingsKey(data.settings) : acceptsLoadedSettings(choice, data.settings)
      if (validSettings && match && choice.policy === policyKey(data)
        && permissionKey(match.overrides) === permissionKey(choice.overrides)) return choice
      choices.delete(key)
    },
    receiveSettings(threadId: string, settings: ThreadPermissionSettings) {
      for (const [key, choice] of choices) {
        if (choice.threadId === threadId && !acceptsLoadedSettings(choice, settings)) choices.delete(key)
      }
    },
    consume,
    async submit(overrides: ThreadPermissionOverrides | undefined, send: () => Promise<boolean>) {
      const choice = overrides && Array.from(choices.values()).find(item => item.overrides === overrides)
      if (!choice) return send()
      if (choice.sending) return false
      choice.sending = true
      try {
        const sent = await send()
        if (sent) {
          choice.accepted = true
          consume(overrides)
        }
        return sent
      } catch (error) {
        choice.attempted = true
        throw error
      } finally {
        choice.sending = false
      }
    },
  }
}

export const pendingComposerPermissionsKey: InjectionKey<ReturnType<typeof createPendingComposerPermissions>> = Symbol('pendingComposerPermissions')
