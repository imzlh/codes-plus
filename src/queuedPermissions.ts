import { isAbsoluteLikePath } from './pathUtils.js'

export type ThreadApprovalPolicy = 'untrusted' | 'on-request' | 'never' | { granular: Record<string, boolean> }
export type ThreadApprovalsReviewer = 'user' | 'auto_review' | 'guardian_subagent'
export type ThreadSandboxPolicy =
  | { type: 'readOnly'; networkAccess: boolean }
  | { type: 'workspaceWrite'; writableRoots: string[]; networkAccess: boolean; excludeTmpdirEnvVar: boolean; excludeSlashTmp: boolean }
  | { type: 'dangerFullAccess' }
  | { type: 'externalSandbox'; networkAccess: 'enabled' | 'restricted' }
export type ThreadPermissionOverrides = {
  approvalPolicy?: ThreadApprovalPolicy
  approvalsReviewer?: ThreadApprovalsReviewer
  sandboxPolicy?: ThreadSandboxPolicy
  permissions?: string | null
}

const granularKeys = ['sandbox_approval', 'rules', 'skill_approval', 'request_permissions', 'mcp_elicitations'] as const

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function normalizeApprovalPolicy(value: unknown): ThreadApprovalPolicy | undefined {
  if (value === 'untrusted' || value === 'on-request' || value === 'never') return value
  const source = asRecord(asRecord(value)?.granular)
  if (!source) return undefined
  const granular: Record<string, boolean> = {}
  for (const key of granularKeys) {
    const flag = source[key]
    if (typeof flag !== 'boolean') return undefined
    granular[key] = flag
  }
  return { granular }
}

function normalizeSandboxPolicy(value: unknown): ThreadSandboxPolicy | undefined {
  const policy = asRecord(value)
  if (!policy) return undefined
  const { type, networkAccess, writableRoots, excludeTmpdirEnvVar, excludeSlashTmp } = policy
  switch (type) {
    case 'dangerFullAccess': return { type }
    case 'readOnly':
      return typeof networkAccess === 'boolean' ? { type, networkAccess } : undefined
    case 'externalSandbox':
      return networkAccess === 'enabled' || networkAccess === 'restricted' ? { type, networkAccess } : undefined
    case 'workspaceWrite':
      if (typeof networkAccess !== 'boolean' || typeof excludeTmpdirEnvVar !== 'boolean' || typeof excludeSlashTmp !== 'boolean'
        || !Array.isArray(writableRoots) || !writableRoots.every((root) => typeof root === 'string' && isAbsoluteLikePath(root))) return undefined
      return { type, writableRoots: [...writableRoots], networkAccess, excludeTmpdirEnvVar, excludeSlashTmp }
  }
}

export function normalizeQueuedPermissionOverrides(value: unknown): ThreadPermissionOverrides | undefined {
  const record = asRecord(value)
  if (!record) return undefined
  const normalized: ThreadPermissionOverrides = {}
  if (record.approvalPolicy !== undefined) {
    const approvalPolicy = normalizeApprovalPolicy(record.approvalPolicy)
    if (!approvalPolicy) return undefined
    normalized.approvalPolicy = approvalPolicy
  }
  const { approvalsReviewer, permissions } = record
  if (approvalsReviewer !== undefined) {
    if (approvalsReviewer !== 'user' && approvalsReviewer !== 'auto_review' && approvalsReviewer !== 'guardian_subagent') return undefined
    normalized.approvalsReviewer = approvalsReviewer
  }
  if (record.sandboxPolicy !== undefined) {
    const sandboxPolicy = normalizeSandboxPolicy(record.sandboxPolicy)
    if (!sandboxPolicy || permissions != null) return undefined
    normalized.sandboxPolicy = sandboxPolicy
  }
  if (permissions != null) {
    if (typeof permissions !== 'string' || !permissions.trim() || permissions.trim().length > 256) return undefined
    normalized.permissions = permissions.trim()
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined
}
