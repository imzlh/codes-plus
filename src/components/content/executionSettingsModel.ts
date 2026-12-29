import type { ConfigLayerMetadata } from '../../../documentation/app-server-schemas/typescript/v2/ConfigLayerMetadata'
import type { ConfigValueWriteParams } from '../../../documentation/app-server-schemas/typescript/v2/ConfigValueWriteParams'
import type { Config } from '../../../documentation/app-server-schemas/typescript/v2/Config'

export type WorkspaceNetworkAccessChoice = 'default' | 'allow' | 'block'

export function readWorkspaceNetworkAccess(config: Pick<Config, 'sandbox_workspace_write'>): boolean | null {
  const value = config.sandbox_workspace_write?.network_access
  return typeof value === 'boolean' ? value : null
}

export function workspaceNetworkAccessChoice(value: boolean | null): WorkspaceNetworkAccessChoice {
  if (value === true) return 'allow'
  if (value === false) return 'block'
  return 'default'
}

export function workspaceNetworkAccessValue(choice: WorkspaceNetworkAccessChoice): boolean | null {
  if (choice === 'allow') return true
  if (choice === 'block') return false
  return null
}

export function workspaceNetworkAccessOrigin(
  origins: Record<string, ConfigLayerMetadata | undefined>,
): ConfigLayerMetadata | null {
  return origins['sandbox_workspace_write.network_access']
    ?? origins.sandbox_workspace_write
    ?? null
}

export function workspaceNetworkAccessWrite(value: boolean | null): ConfigValueWriteParams {
  return {
    keyPath: 'sandbox_workspace_write.network_access',
    value,
    mergeStrategy: value === null ? 'replace' : 'upsert',
    filePath: null,
    expectedVersion: null,
  }
}
