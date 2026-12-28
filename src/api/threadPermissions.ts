import { isProjectlessChatPath } from '../pathUtils'
import { rpcCall } from './codexRpcClient'
import type { ThreadApprovalPolicy, ThreadApprovalsReviewer as Reviewer, ThreadPermissionOverrides, ThreadSandboxPolicy } from '../queuedPermissions.js'
export type { ThreadApprovalPolicy, ThreadPermissionOverrides, ThreadSandboxPolicy } from '../queuedPermissions.js'

export type ComposerPermissionMode = 'read-only' | 'workspace-write' | 'guardian-approvals' | 'full-access' | 'custom' | `profile:${string}`
export type ThreadPermissionSettings = {
  approvalPolicy: ThreadApprovalPolicy | null
  approvalsReviewer?: Reviewer
  sandboxPolicy: ThreadSandboxPolicy | null
  activePermissionProfile: { id: string; extends: string | null } | null
}
export type PermissionProfileOption = { id: string; description: string | null; allowed: boolean }
export type ComposerPermissionDisableReason = 'Disabled in config.toml' | 'Disabled by requirements.toml'
export type ComposerPermissionOption = {
  value: ComposerPermissionMode
  label: string
  description: string
  allowed: boolean
  overrides: ThreadPermissionOverrides
  /** Keep the policy reason separate so the composer can expose it as a tooltip. */
  disabledReason?: ComposerPermissionDisableReason
}
type PermissionRequirements = {
  allowedApprovalPolicies?: ThreadApprovalPolicy[] | null
  allowedApprovalsReviewers?: Reviewer[] | null
  allowedSandboxModes?: string[] | null
  allowedPermissionProfiles?: Record<string, boolean> | null
  defaultPermissions?: string | null
  autoReview?: { requiredOnModels?: string[] | null } | null
}
type PermissionConfig = {
  sandbox_mode?: string | null
  approval_policy?: ThreadApprovalPolicy | null
  approvals_reviewer?: Reviewer | null
  sandbox_workspace_write?: {
    writable_roots?: string[]
    network_access?: boolean
    exclude_tmpdir_env_var?: boolean
    exclude_slash_tmp?: boolean
  } | null
  default_permissions?: string | null
  features?: { guardian_approval?: boolean }
  'features.guardian_approval'?: boolean
}
export type ComposerPermissionData = {
  settings: ThreadPermissionSettings | null
  unloaded?: boolean
  requirements: PermissionRequirements | null
  profiles: PermissionProfileOption[]
  config: PermissionConfig
}

const projectlessApproval = {
  granular: { sandbox_approval: false, rules: false, skill_approval: false, request_permissions: true, mcp_elicitations: true },
}
function samePolicy(left: ThreadApprovalPolicy, right: ThreadApprovalPolicy): boolean {
  if (typeof left === 'string' || typeof right === 'string') return left === right
  return Object.keys(left.granular).length === Object.keys(right.granular).length
    && Object.entries(left.granular).every(([key, value]) => right.granular[key] === value)
}

export function isAutoReviewer(reviewer?: Reviewer): boolean {
  return reviewer === 'auto_review' || reviewer === 'guardian_subagent'
}

export function requiresFullAccessConfirmation(overrides: ThreadPermissionOverrides): boolean {
  return overrides.permissions === ':danger-full-access' || overrides.sandboxPolicy?.type === 'dangerFullAccess'
}

export function permissionModeForSettings(settings: ThreadPermissionSettings | null): ComposerPermissionMode | null {
  if (!settings) return null
  const id = settings.activePermissionProfile?.id
  if (id && !id.startsWith(':')) return `profile:${id}`
  const { approvalPolicy, approvalsReviewer, sandboxPolicy: sandbox } = settings
  if (id === ':danger-full-access' || sandbox?.type === 'dangerFullAccess') {
    return !approvalPolicy || approvalPolicy === 'never' ? 'full-access' : 'custom'
  }
  if (approvalPolicy && approvalPolicy !== 'on-request' && !samePolicy(approvalPolicy, projectlessApproval)) return 'custom'
  if (sandbox?.type === 'workspaceWrite' && (sandbox.networkAccess || sandbox.excludeSlashTmp || sandbox.excludeTmpdirEnvVar)) return 'custom'
  if (sandbox?.type === 'readOnly' && sandbox.networkAccess) return 'custom'
  if (id === ':workspace' || sandbox?.type === 'workspaceWrite') return isAutoReviewer(approvalsReviewer) ? 'guardian-approvals' : 'workspace-write'
  if (id === ':read-only' || sandbox?.type === 'readOnly') return 'read-only'
  return 'custom'
}

function configSettings(config: PermissionConfig, cwd: string): ThreadPermissionSettings | null {
  let sandboxPolicy: ThreadSandboxPolicy | null = null
  const workspace = config.sandbox_workspace_write
  switch (config.sandbox_mode) {
    case 'read-only': sandboxPolicy = { type: 'readOnly', networkAccess: false }; break
    case 'danger-full-access': sandboxPolicy = { type: 'dangerFullAccess' }; break
    case 'workspace-write':
      sandboxPolicy = {
        type: 'workspaceWrite',
        writableRoots: [...new Set([cwd, ...workspace?.writable_roots ?? []].filter(Boolean))],
        networkAccess: workspace?.network_access ?? false,
        excludeTmpdirEnvVar: workspace?.exclude_tmpdir_env_var ?? false,
        excludeSlashTmp: workspace?.exclude_slash_tmp ?? false,
      }
  }
  if (!sandboxPolicy && !config.default_permissions && !config.approval_policy && !config.approvals_reviewer) return null
  return {
    approvalPolicy: config.approval_policy ?? null,
    approvalsReviewer: config.approvals_reviewer ?? undefined,
    sandboxPolicy,
    activePermissionProfile: config.default_permissions ? { id: config.default_permissions, extends: null } : null,
  }
}

export function permissionOptions(
  requirements: PermissionRequirements | null,
  profiles: readonly PermissionProfileOption[] = [],
  { config = {}, cwd = '', modelId = '', settings = null }: {
    config?: PermissionConfig; cwd?: string; modelId?: string; settings?: ThreadPermissionSettings | null
  } = {},
): ComposerPermissionOption[] {
  const model = modelId.replace(/^[\w-]+\/(?=[^/]+$)/, '')
  const required = requirements?.autoReview?.requiredOnModels?.includes(model) === true
  const reviewers = requirements?.allowedApprovalsReviewers
  const allowedProfiles = requirements?.allowedPermissionProfiles
  const sandboxModes = requirements?.allowedSandboxModes
  const policies = requirements?.allowedApprovalPolicies
  const profileAllowed = (id: string) => !allowedProfiles || allowedProfiles[id] === true
  const hasProfileCatalog = profiles.length > 0
  const allowed = (sandbox: string, policy: ThreadApprovalPolicy, reviewer: Reviewer) => {
    const id = sandbox === 'workspace-write' ? ':workspace' : ':' + sandbox
    return profileAllowed(id)
      && (!hasProfileCatalog || profiles.some((profile) => profile.id === id && profile.allowed))
      && (!sandboxModes || sandboxModes.includes(sandbox))
      && (!policies || policies.some((item) => samePolicy(item, policy)))
      && (!reviewers || reviewers.includes(reviewer))
      && (!required || isAutoReviewer(reviewer))
  }
  const workspaceApproval = isProjectlessChatPath(cwd) ? projectlessApproval : 'on-request'
  const workspaceAllowed = allowed('workspace-write', workspaceApproval, 'user')
  const readOnlyAllowed = allowed('read-only', 'on-request', 'user')
  const readOnlyVisible = readOnlyAllowed && (
    !workspaceAllowed || permissionModeForSettings(settings) === 'read-only' || requirements?.defaultPermissions === ':read-only'
  )
  const automaticReviewer = reviewers?.includes('auto_review') && !reviewers.includes('guardian_subagent') ? 'auto_review' : 'guardian_subagent'
  const guardianDisabled = !required && (config['features.guardian_approval'] ?? config.features?.guardian_approval) === false
  const options: ComposerPermissionOption[] = [
    {
      value: 'workspace-write',
      label: 'Ask for approval',
      description: 'Always ask to edit external files and use the internet',
      allowed: workspaceAllowed,
      overrides: { permissions: ':workspace', approvalPolicy: workspaceApproval, approvalsReviewer: 'user' },
    },
    ...(readOnlyVisible ? [{
      value: 'read-only',
      label: 'Read only',
      description: 'Can inspect files but cannot edit them',
      allowed: readOnlyAllowed,
      overrides: { permissions: ':read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user' },
    } satisfies ComposerPermissionOption] : []),
    {
      value: 'guardian-approvals',
      label: 'Approve for me',
      description: guardianDisabled ? 'Disabled in config.toml' : 'Only ask for actions detected as potentially unsafe',
      allowed: !guardianDisabled && allowed('workspace-write', 'on-request', automaticReviewer),
      overrides: { permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: automaticReviewer },
      ...(guardianDisabled ? { disabledReason: 'Disabled in config.toml' as const } : {}),
    },
    {
      value: 'full-access',
      label: 'Full access',
      description: 'Unrestricted access to the internet and any file on your computer',
      allowed: allowed('danger-full-access', 'never', 'user'),
      overrides: { permissions: ':danger-full-access', approvalPolicy: 'never', approvalsReviewer: 'user' },
    },
  ]
  for (const item of options) {
    if (!item.allowed && !item.disabledReason) {
      item.description = 'Disabled by requirements.toml'
      item.disabledReason = 'Disabled by requirements.toml'
    }
  }
  for (const profile of profiles) {
    if (!profile.allowed || !profile.id || profile.id.startsWith(':') || !profileAllowed(profile.id)) continue
    options.push({
      value: `profile:${profile.id}`, label: profile.id,
      description: required ? 'Disabled by requirements.toml' : profile.description?.trim() || 'Uses the permissions defined by this profile',
      allowed: !required, overrides: { permissions: profile.id },
    })
  }
  const custom = configSettings(config, cwd)
  if (custom?.sandboxPolicy && permissionModeForSettings(custom) === 'custom' && !allowedProfiles && !required) {
    const approvalPolicy = custom.approvalPolicy ?? 'on-request'
    const approvalsReviewer = custom.approvalsReviewer ?? 'user'
    if (config.sandbox_mode && allowed(config.sandbox_mode, approvalPolicy, approvalsReviewer)) {
      options.push({
        value: 'custom', label: 'Custom (config.toml)', description: 'Uses permissions defined in config.toml', allowed: true,
        overrides: { approvalPolicy, approvalsReviewer, sandboxPolicy: custom.sandboxPolicy },
      })
    }
  }
  return options
}

async function listProfiles(cwd: string | null): Promise<PermissionProfileOption[]> {
  const profiles: PermissionProfileOption[] = []
  let cursor: string | null = null
  do {
    const page: { data: PermissionProfileOption[]; nextCursor: string | null } = await rpcCall('permissionProfile/list', { cwd, cursor, limit: 100 })
    profiles.push(...page.data)
    cursor = page.nextCursor
  } while (cursor)
  return profiles
}

async function readThreadPermissions(threadId: string): Promise<Pick<ComposerPermissionData, 'settings' | 'unloaded'>> {
  const response = await fetch(`/codex-api/thread-permissions?${new URLSearchParams({ threadId })}`)
  if (!response.ok) throw new Error('Failed to load permissions')
  return response.json()
}

export async function getComposerPermissionData(threadId: string, cwd: string): Promise<ComposerPermissionData> {
  const directory = cwd.trim() || null
  const [thread, { config }, { requirements }, profiles] = await Promise.all([
    threadId && threadId !== '__new-thread__' ? readThreadPermissions(threadId) : null,
    rpcCall<{ config: PermissionConfig }>('config/read', { cwd: directory, includeLayers: false }),
    rpcCall<{ requirements: PermissionRequirements | null }>('configRequirements/read'),
    listProfiles(directory),
  ])
  if (!config || requirements === undefined) throw new Error('Failed to load permissions')
  const profile = requirements?.defaultPermissions ?? config.default_permissions
  const settings = thread?.settings ?? configSettings({ ...config, default_permissions: profile }, cwd)
  return { settings, unloaded: thread?.unloaded, requirements, profiles, config }
}

export async function updateThreadPermissions(threadId: string, overrides: ThreadPermissionOverrides): Promise<void> {
  if (!threadId.trim() || threadId === '__new-thread__') return
  await rpcCall('thread/settings/update', { threadId, ...overrides })
}

type PermissionListener = (threadId: string, settings: ThreadPermissionSettings) => void
const listeners = new Set<PermissionListener>()
export function onThreadPermissionSettings(listener: PermissionListener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Reuse the existing bridge subscription, including updates from another client. */
export function receiveThreadPermissionSettings(params: unknown): void {
  const { threadId, threadSettings } = (params ?? {}) as { threadId?: string; threadSettings?: ThreadPermissionSettings }
  if (!threadId || !threadSettings?.sandboxPolicy) return
  for (const listener of listeners) listener(threadId, threadSettings)
}
