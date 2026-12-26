import { open } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isAbsolute } from 'node:path'

type ApprovalPolicy = 'untrusted' | 'on-request' | 'never' | {
  granular: {
    sandbox_approval: boolean
    rules: boolean
    skill_approval: boolean
    request_permissions: boolean
    mcp_elicitations: boolean
  }
}

type SandboxPolicy =
  | { type: 'dangerFullAccess' }
  | { type: 'readOnly'; networkAccess: boolean }
  | { type: 'externalSandbox'; networkAccess: 'enabled' | 'restricted' }
  | {
      type: 'workspaceWrite'
      writableRoots: string[]
      networkAccess: boolean
      excludeTmpdirEnvVar: boolean
      excludeSlashTmp: boolean
    }

type PermissionSettings = {
  approvalPolicy: ApprovalPolicy | null
  approvalsReviewer?: 'user' | 'auto_review' | 'guardian_subagent'
  sandboxPolicy: SandboxPolicy | null
  activePermissionProfile: { id: string; extends: string | null } | null
}

export type ThreadPermissionsRouteContext = {
  rpc: (method: string, params: unknown) => Promise<unknown>
  /** Latest thread/settings/updated snapshot, if the bridge has observed one. */
  getThreadSettings?: (threadId: string) => unknown
}

const ROLLOUT_TAIL_BYTES = 4 * 1024 * 1024
const GRANULAR_KEYS = ['sandbox_approval', 'rules', 'skill_approval', 'request_permissions', 'mcp_elicitations'] as const

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function readString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeApprovalPolicy(value: unknown): ApprovalPolicy | null {
  if (value === 'untrusted' || value === 'on-request' || value === 'never') return value
  const granular = asRecord(asRecord(value)?.granular)
  if (!granular || GRANULAR_KEYS.some((key) => typeof granular[key] !== 'boolean')) return null
  return {
    granular: {
      sandbox_approval: granular.sandbox_approval as boolean,
      rules: granular.rules as boolean,
      skill_approval: granular.skill_approval as boolean,
      request_permissions: granular.request_permissions as boolean,
      mcp_elicitations: granular.mcp_elicitations as boolean,
    },
  }
}

function readBoolean(record: Record<string, unknown>, camelKey: string, snakeKey: string): boolean {
  return (record[camelKey] ?? record[snakeKey]) === true
}

function normalizeRoots(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.flatMap((entry) => {
    const path = readString(entry)
    return path && isAbsolute(path) ? [path] : []
  }))]
}

function normalizeSandboxPolicy(value: unknown): SandboxPolicy | null {
  const policy = asRecord(value)
  if (!policy) return null
  switch (policy.type) {
    case 'dangerFullAccess':
    case 'danger-full-access': return { type: 'dangerFullAccess' }
    case 'readOnly':
    case 'read-only': return { type: 'readOnly', networkAccess: readBoolean(policy, 'networkAccess', 'network_access') }
    case 'workspaceWrite':
    case 'workspace-write':
      return {
        type: 'workspaceWrite',
        writableRoots: normalizeRoots(policy.writableRoots ?? policy.writable_roots),
        networkAccess: readBoolean(policy, 'networkAccess', 'network_access'),
        excludeTmpdirEnvVar: readBoolean(policy, 'excludeTmpdirEnvVar', 'exclude_tmpdir_env_var'),
        excludeSlashTmp: readBoolean(policy, 'excludeSlashTmp', 'exclude_slash_tmp'),
      }
    case 'externalSandbox':
    case 'external-sandbox': {
      const networkAccess = policy.networkAccess ?? policy.network_access
      if (networkAccess !== 'enabled' && networkAccess !== 'restricted') return null
      return { type: 'externalSandbox', networkAccess }
    }
    default: return null
  }
}

function normalizePermissionProfile(value: unknown): PermissionSettings['activePermissionProfile'] {
  const profile = asRecord(value)
  const id = readString(profile?.id ?? value)
  if (!id || id.length > 256) return null
  const parent = readString(profile?.extends)
  return { id, extends: parent && parent.length <= 256 ? parent : null }
}

function normalizeSettings(value: unknown): PermissionSettings | null {
  const record = asRecord(value)
  if (!record) return null
  const approvalPolicy = normalizeApprovalPolicy(record.approvalPolicy ?? record.approval_policy)
  const reviewer = record.approvalsReviewer ?? record.approvals_reviewer
  const sandboxPolicy = normalizeSandboxPolicy(record.sandboxPolicy ?? record.sandbox_policy ?? record.sandbox)
  const activePermissionProfile = normalizePermissionProfile(
    record.activePermissionProfile ?? record.active_permission_profile ?? record.permissions,
  )
  if (approvalPolicy === null && sandboxPolicy === null && activePermissionProfile === null) return null
  const settings: PermissionSettings = { approvalPolicy, sandboxPolicy, activePermissionProfile }
  if (reviewer === 'user' || reviewer === 'auto_review' || reviewer === 'guardian_subagent') {
    settings.approvalsReviewer = reviewer
  }
  return settings
}

async function readLatestRolloutPermissions(path: string): Promise<PermissionSettings | null> {
  if (!isAbsolute(path)) return null
  const handle = await open(path, 'r')
  try {
    const fileStat = await handle.stat()
    if (!fileStat.isFile()) return null
    const start = Math.max(0, fileStat.size - ROLLOUT_TAIL_BYTES)
    const buffer = Buffer.alloc(Math.min(fileStat.size, ROLLOUT_TAIL_BYTES))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    let raw = buffer.subarray(0, bytesRead).toString('utf8')
    if (start > 0) {
      const firstNewline = raw.indexOf('\n')
      if (firstNewline < 0) return null
      raw = raw.slice(firstNewline + 1)
    }
    const lines = raw.split('\n')
    for (let index = lines.length - 1; index >= 0; index--) {
      if (!lines[index]?.trim()) continue
      let row: Record<string, unknown> | null
      try { row = asRecord(JSON.parse(lines[index]!)) } catch { continue }
      if (row?.type !== 'turn_context') continue
      // Only the newest context is relevant. An unsupported or empty latest
      // context must not revive an older turn's broader permission selection.
      return normalizeSettings(row.payload)
    }
    return null
  } finally {
    await handle.close()
  }
}

function permissionsFromConfig(value: unknown, cwd: string): PermissionSettings | null {
  const config = asRecord(asRecord(value)?.config)
  if (!config) return null
  let sandboxPolicy: SandboxPolicy | null = null
  switch (config.sandbox_mode) {
    case 'danger-full-access': sandboxPolicy = { type: 'dangerFullAccess' }; break
    case 'read-only': sandboxPolicy = { type: 'readOnly', networkAccess: false }; break
    case 'workspace-write': {
      const workspace = asRecord(config.sandbox_workspace_write) ?? {}
      const roots = normalizeRoots(workspace.writable_roots ?? workspace.writableRoots)
      if (cwd && isAbsolute(cwd) && !roots.includes(cwd)) roots.unshift(cwd)
      sandboxPolicy = {
        type: 'workspaceWrite',
        writableRoots: roots,
        networkAccess: readBoolean(workspace, 'networkAccess', 'network_access'),
        excludeTmpdirEnvVar: readBoolean(workspace, 'excludeTmpdirEnvVar', 'exclude_tmpdir_env_var'),
        excludeSlashTmp: readBoolean(workspace, 'excludeSlashTmp', 'exclude_slash_tmp'),
      }
      break
    }
  }
  return normalizeSettings({
    approvalPolicy: config.approval_policy,
    approvalsReviewer: config.approvals_reviewer,
    sandboxPolicy,
    activePermissionProfile: config.activePermissionProfile ?? config.active_permission_profile ?? config.default_permissions,
  })
}

function setJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

/** Read effective permissions without resuming a TUI-owned thread or mutating its settings. */
export async function handleThreadPermissionsRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  context: ThreadPermissionsRouteContext,
): Promise<boolean> {
  if (url.pathname !== '/codex-api/thread-permissions') return false
  if (req.method !== 'GET') { setJson(res, 405, { error: 'Method not allowed' }); return true }
  const threadId = readString(url.searchParams.get('threadId'))
  if (!threadId) { setJson(res, 400, { error: 'threadId is required' }); return true }

  try {
    const cachedSettings = normalizeSettings(context.getThreadSettings?.(threadId))
    if (cachedSettings) {
      setJson(res, 200, { settings: cachedSettings, source: 'thread' })
      return true
    }
    const result = asRecord(await context.rpc('thread/read', { threadId, includeTurns: false }))
    const thread = asRecord(result?.thread)
    if (!thread) { setJson(res, 404, { error: 'Thread not found' }); return true }
    const path = readString(thread.path)
    const unloaded = asRecord(thread.status)?.type === 'notLoaded'
    let settings: PermissionSettings | null = null
    if (path) {
      try { settings = await readLatestRolloutPermissions(path) } catch { /* Use effective config if no readable local rollout exists. */ }
    }
    if (settings) {
      setJson(res, 200, { settings, source: 'thread', ...(unloaded ? { unloaded } : {}) })
      return true
    }
    const cwd = readString(thread.cwd)
    const config = await context.rpc('config/read', { cwd: cwd || null, includeLayers: false })
    setJson(res, 200, { settings: permissionsFromConfig(config, cwd), source: 'config', ...(unloaded ? { unloaded } : {}) })
    return true
  } catch {
    setJson(res, 502, { error: 'Failed to load thread permissions' })
    return true
  }
}
