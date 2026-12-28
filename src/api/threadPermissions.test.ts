import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexApiError } from './codexErrors'
import { rpcCall } from './codexRpcClient'
import { getComposerPermissionData, permissionModeForSettings, permissionOptions, requiresFullAccessConfirmation, updateThreadPermissions, type ThreadPermissionSettings } from './threadPermissions'

vi.mock('./codexRpcClient')
const rpc = vi.mocked(rpcCall)

const workspace: ThreadPermissionSettings = {
  approvalPolicy: 'on-request',
  approvalsReviewer: 'user',
  sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/tmp/project'], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false },
  activePermissionProfile: { id: ':workspace', extends: null },
}

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

describe('composer thread permissions', () => {
  it('distinguishes manual approval, auto review and a nonstandard sandbox without flattening built-ins into named profiles', () => {
    expect(permissionModeForSettings(workspace)).toBe('workspace-write')
    expect(permissionModeForSettings({ ...workspace, approvalsReviewer: 'auto_review' })).toBe('guardian-approvals')
    expect(permissionModeForSettings({ ...workspace, approvalsReviewer: 'guardian_subagent' })).toBe('guardian-approvals')
    expect(permissionModeForSettings({ ...workspace, approvalPolicy: 'never' })).toBe('custom')
    expect(permissionModeForSettings({ ...workspace, activePermissionProfile: { id: 'staging', extends: ':workspace' } })).toBe('profile:staging')
    expect(permissionModeForSettings({ approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' }, activePermissionProfile: null })).toBe('full-access')
  })

  it('sends the exact current profile and reviewer to an existing thread; new chat choices stay local', async () => {
    rpc.mockResolvedValueOnce({})
    const automatic = permissionOptions(null).find((option) => option.value === 'guardian-approvals')!
    await updateThreadPermissions('__new-thread__', automatic.overrides)
    expect(rpc).not.toHaveBeenCalled()
    await updateThreadPermissions('existing', automatic.overrides)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('thread/settings/update', {
      threadId: 'existing', permissions: ':workspace', approvalPolicy: 'on-request', approvalsReviewer: 'guardian_subagent',
    })
  })

  it('respects closed profile lists, per-model review requirements and reviewer aliases', () => {
    const options = permissionOptions({
      allowedPermissionProfiles: { ':workspace': true }, allowedApprovalsReviewers: ['user', 'auto_review'],
      autoReview: { requiredOnModels: ['regulated'] },
    }, [
      { id: 'staging', description: null, allowed: true },
      { id: ':workspace', description: null, allowed: true },
    ], { modelId: 'provider/regulated' })
    expect(options.filter((item) => item.allowed)).toMatchObject([{ value: 'guardian-approvals', overrides: { approvalsReviewer: 'auto_review' } }])
    expect(options.some((item) => item.value.startsWith('profile:'))).toBe(false)
    expect(permissionOptions({ allowedPermissionProfiles: {} }).every((item) => !item.allowed)).toBe(true)
    const onlyRead = permissionOptions({ allowedSandboxModes: ['read-only'] })
    expect(onlyRead.filter((item) => item.allowed)).toMatchObject([{ value: 'read-only', overrides: { permissions: ':read-only' } }])
    const disabled = permissionOptions(null, [], { config: { features: { guardian_approval: false } } })
    expect(disabled.find((item) => item.value === 'guardian-approvals')).toMatchObject({
      allowed: false, disabledReason: 'Disabled in config.toml', description: 'Disabled in config.toml',
    })
    expect(permissionOptions({ allowedSandboxModes: ['read-only'] }).find((item) => item.value === 'workspace-write')).toMatchObject({
      allowed: false, disabledReason: 'Disabled by requirements.toml', description: 'Disabled by requirements.toml',
    })
  })

  it('keeps read-only and approval-backed workspace write as separate selectable composer permissions', () => {
    const readOnlySettings: ThreadPermissionSettings = {
      approvalPolicy: 'on-request', approvalsReviewer: 'user',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
      activePermissionProfile: { id: ':read-only', extends: null },
    }
    const options = permissionOptions(null, [], { cwd: '/tmp/project', settings: readOnlySettings })
    expect(options.filter((item) => item.value === 'workspace-write' || item.value === 'read-only')).toMatchObject([
      {
        value: 'workspace-write', label: 'Ask for approval', allowed: true,
        overrides: { permissions: ':workspace', approvalPolicy: 'on-request' },
      },
      {
        value: 'read-only', label: 'Read only', allowed: true,
        overrides: { permissions: ':read-only', approvalPolicy: 'on-request' },
      },
    ])
    expect(permissionModeForSettings(readOnlySettings)).toBe('read-only')
    expect(permissionOptions(null, [], { cwd: '/tmp/project' }).some((item) => item.value === 'read-only')).toBe(false)
  })

  it('keeps custom network, workspace and reviewer configuration intact', () => {
    const options = permissionOptions(null, [], {
      config: { sandbox_mode: 'workspace-write', sandbox_workspace_write: { writable_roots: ['/tmp/extra'], network_access: true }, approval_policy: 'untrusted', approvals_reviewer: 'auto_review' },
      cwd: '/tmp/project',
    })
    const custom = options.find((item) => item.value === 'custom')
    expect(custom?.overrides).toMatchObject({
      approvalPolicy: 'untrusted', approvalsReviewer: 'auto_review', sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/tmp/project', '/tmp/extra'], networkAccess: true },
    })
    expect(custom?.overrides.permissions).toBeUndefined()
  })

  it('requires confirmation for the full access profile and unrestricted custom sandboxes only', () => {
    const promptModes = (sandboxMode: string) => permissionOptions(null, [], {
      config: { sandbox_mode: sandboxMode, approval_policy: 'untrusted', sandbox_workspace_write: { network_access: true } },
    }).filter((option) => requiresFullAccessConfirmation(option.overrides)).map((option) => option.value)

    expect(promptModes('workspace-write')).toEqual(['full-access'])
    expect(promptModes('danger-full-access')).toEqual(['full-access', 'custom'])
  })

  it('loads paginated named profiles and scoped config without resuming or changing an unloaded conversation', async () => {
    const request = vi.fn(async () => Response.json({ settings: workspace, unloaded: true }))
    vi.stubGlobal('fetch', request)
    rpc.mockResolvedValueOnce({ config: {} })
      .mockResolvedValueOnce({ requirements: null })
      .mockResolvedValueOnce({ data: [{ id: ':workspace', allowed: true, description: null }], nextCursor: 'second' })
      .mockResolvedValueOnce({ data: [{ id: 'staging', allowed: true, description: null }], nextCursor: null })
    const result = await getComposerPermissionData('from-tui', '/tmp/project')
    expect(request).toHaveBeenCalledExactlyOnceWith('/codex-api/thread-permissions?threadId=from-tui')
    expect(rpc.mock.calls).toEqual([
      ['config/read', { cwd: '/tmp/project', includeLayers: false }],
      ['configRequirements/read'],
      ['permissionProfile/list', { cwd: '/tmp/project', cursor: null, limit: 100 }],
      ['permissionProfile/list', { cwd: '/tmp/project', cursor: 'second', limit: 100 }],
    ])
    expect(result.unloaded).toBe(true)
    expect(result.profiles.map((item) => item.id)).toEqual([':workspace', 'staging'])
    expect(permissionOptions(result.requirements, result.profiles).find((item) => item.value === 'profile:staging')?.overrides).toEqual({ permissions: 'staging' })
  })

  it('does not expose unrestricted options if policy checks fail', async () => {
    const error = new CodexApiError('Policy unavailable', {
      code: 'rpc_error', status: 502, method: 'configRequirements/read',
    })
    rpc.mockResolvedValueOnce({ config: {} }).mockRejectedValueOnce(error).mockResolvedValueOnce({ data: [] })
    await expect(getComposerPermissionData('__new-thread__', '')).rejects.toBe(error)
  })
})
