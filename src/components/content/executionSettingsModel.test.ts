import { describe, expect, it } from 'vitest'
import type { Config } from '../../../documentation/app-server-schemas/typescript/v2/Config'
import type { ConfigLayerMetadata } from '../../../documentation/app-server-schemas/typescript/v2/ConfigLayerMetadata'
import {
  readWorkspaceNetworkAccess,
  workspaceNetworkAccessChoice,
  workspaceNetworkAccessOrigin,
  workspaceNetworkAccessValue,
  workspaceNetworkAccessWrite,
} from './executionSettingsModel'

function config(networkAccess: boolean | null): Pick<Config, 'sandbox_workspace_write'> {
  return {
    sandbox_workspace_write: networkAccess === null
      ? null
      : { writable_roots: ['/workspace'], network_access: networkAccess, exclude_tmpdir_env_var: false, exclude_slash_tmp: false },
  }
}

function origin(type: 'user' | 'project' | 'system'): ConfigLayerMetadata {
  return { name: { type }, version: 'v1' } as ConfigLayerMetadata
}

describe('workspace network access settings', () => {
  it('distinguishes unset, blocked, and allowed values from config/read', () => {
    expect(readWorkspaceNetworkAccess(config(null))).toBeNull()
    expect(readWorkspaceNetworkAccess(config(false))).toBe(false)
    expect(readWorkspaceNetworkAccess(config(true))).toBe(true)
    expect(workspaceNetworkAccessChoice(null)).toBe('default')
    expect(workspaceNetworkAccessChoice(false)).toBe('block')
    expect(workspaceNetworkAccessChoice(true)).toBe('allow')
  })

  it('maps each selectable choice back to its config value', () => {
    expect(workspaceNetworkAccessValue('default')).toBeNull()
    expect(workspaceNetworkAccessValue('block')).toBe(false)
    expect(workspaceNetworkAccessValue('allow')).toBe(true)
  })

  it('uses the most specific config origin and falls back to the parent key', () => {
    const parent = origin('project')
    const leaf = origin('system')
    expect(workspaceNetworkAccessOrigin({ sandbox_workspace_write: parent })).toBe(parent)
    expect(workspaceNetworkAccessOrigin({
      sandbox_workspace_write: parent,
      'sandbox_workspace_write.network_access': leaf,
    })).toBe(leaf)
    expect(workspaceNetworkAccessOrigin({})).toBeNull()
  })

  it('writes only the nested network_access key and preserves explicit false', () => {
    expect(workspaceNetworkAccessWrite(true)).toEqual({
      keyPath: 'sandbox_workspace_write.network_access',
      value: true,
      mergeStrategy: 'upsert',
      filePath: null,
      expectedVersion: null,
    })
    expect(workspaceNetworkAccessWrite(false)).toEqual({
      keyPath: 'sandbox_workspace_write.network_access',
      value: false,
      mergeStrategy: 'upsert',
      filePath: null,
      expectedVersion: null,
    })
    expect(workspaceNetworkAccessWrite(null)).toEqual({
      keyPath: 'sandbox_workspace_write.network_access',
      value: null,
      mergeStrategy: 'replace',
      filePath: null,
      expectedVersion: null,
    })
  })
})
