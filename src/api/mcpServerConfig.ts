import { rpcCall } from './codexRpcClient'
import type { ConfigReadResponse, ConfigWriteResponse } from './appServerDtos'

export type McpTransport = 'http' | 'stdio'

export type McpConfigSource = {
  type: string
  path: string
  version: string
  overridden: boolean
  message: string
}

export type McpServerConfig = {
  name: string
  transport: McpTransport
  url: string
  bearerTokenEnvVar: string
  command: string
  args: string[]
  env: Record<string, string>
  enabled: boolean
  source: McpConfigSource | null
  rawConfig: Record<string, unknown>
}

export type McpServerDraft = {
  name: string
  transport: McpTransport
  url?: string
  bearerTokenEnvVar?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  enabled?: boolean
}

export type McpServerConfigSnapshot = {
  servers: McpServerConfig[]
  version: string | null
}

type ConfigLayerLike = {
  name?: unknown
  config?: unknown
  version?: unknown
}

const SERVER_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/u

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function stringRecord(value: unknown): Record<string, string> {
  const source = asRecord(value)
  return Object.fromEntries(Object.entries(source).flatMap(([key, item]) => {
    if (typeof item !== 'string') return []
    return [[key, item] as const]
  }))
}

function sourceMetadata(value: unknown, fallbackVersion: string | null = null): McpConfigSource | null {
  const metadata = asRecord(value)
  if (Object.keys(metadata).length === 0) return null
  const name = asRecord(metadata.name)
  const type = stringValue(name.type) || 'unknown'
  const path = stringValue(name.file) || stringValue(name.dotCodexFolder) || stringValue(name.domain)
  return {
    type,
    path,
    version: stringValue(metadata.version) || fallbackVersion || '',
    overridden: type !== 'user',
    message: type === 'user' ? 'Saved in your Codex user config.' : 'This MCP server is supplied by a managed or project config layer.',
  }
}

function validateName(name: string): string {
  const normalized = name.trim()
  if (!SERVER_NAME_RE.test(normalized)) {
    throw new Error('MCP server names must start with a letter or number and contain only letters, numbers, underscore, or hyphen.')
  }
  return normalized
}

function validateEnvName(name: string): string {
  const normalized = name.trim()
  if (!ENV_NAME_RE.test(normalized)) throw new Error('Invalid environment variable name: ' + name)
  return normalized
}

function normalizeServer(name: string, value: unknown, source: McpConfigSource | null): McpServerConfig {
  const config = asRecord(value)
  const url = stringValue(config.url)
  const command = stringValue(config.command)
  const transport: McpTransport = url ? 'http' : 'stdio'
  return {
    name,
    transport,
    url,
    bearerTokenEnvVar: stringValue(config.bearer_token_env_var ?? config.bearerTokenEnvVar),
    command,
    args: stringArray(config.args),
    env: stringRecord(config.env),
    enabled: config.enabled !== false,
    source,
    rawConfig: { ...config },
  }
}

function effectiveMcpServers(payload: ConfigReadResponse): Record<string, unknown> {
  return asRecord(asRecord(payload.config).mcp_servers)
}

function userMcpServers(payload: ConfigReadResponse): Record<string, unknown> {
  const layers = Array.isArray(payload.layers) ? payload.layers as ConfigLayerLike[] : []
  const userLayer = layers.find((layer) => asRecord(layer.name).type === 'user')
  return asRecord(asRecord(userLayer?.config).mcp_servers)
}

function sourceForServer(payload: ConfigReadResponse, name: string): McpConfigSource | null {
  const origins = asRecord(payload.origins)
  const keys = Object.keys(origins).filter((key) => key === 'mcp_servers.' + name || key.startsWith('mcp_servers.' + name + '.'))
  if (keys.length > 0) return sourceMetadata(origins[keys[0]!])
  const user = userMcpServers(payload)
  if (Object.prototype.hasOwnProperty.call(user, name)) {
    const layer = (Array.isArray(payload.layers) ? payload.layers : []).find((item) => asRecord(asRecord(item).name).type === 'user')
    return sourceMetadata(layer)
  }
  return null
}

export async function readMcpServerConfig(): Promise<McpServerConfigSnapshot> {
  const payload = await rpcCall<ConfigReadResponse>('config/read', { includeLayers: true })
  const effective = effectiveMcpServers(payload)
  const user = userMcpServers(payload)
  const names = Array.from(new Set([...Object.keys(effective), ...Object.keys(user)])).sort((a, b) => a.localeCompare(b))
  return {
    servers: names.map((name) => {
      const server = normalizeServer(name, {
        ...asRecord(effective[name]),
        ...asRecord(user[name]),
      }, sourceForServer(payload, name))
      // Keep the editable value limited to the user's raw config. The effective
      // response includes runtime defaults such as environment_id and timeout;
      // writing those back would pollute config.toml during an unrelated edit.
      server.rawConfig = Object.keys(asRecord(user[name])).length > 0
        ? { ...asRecord(user[name]) }
        : { ...asRecord(effective[name]) }
      return server
    }),
    version: stringValue(asRecord(payload.layers?.[0]).version) || null,
  }
}

function validateUrl(value: string): string {
  const url = value.trim()
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('unsupported protocol')
  } catch {
    throw new Error('MCP HTTP servers require a valid http:// or https:// URL.')
  }
  return url
}

function buildConfigValue(draft: McpServerDraft, existing?: McpServerConfig): Record<string, unknown> {
  const value: Record<string, unknown> = { ...(existing?.rawConfig ?? {}) }
  for (const key of ['url', 'bearer_token_env_var', 'command', 'args', 'env']) delete value[key]
  if (draft.transport === 'http') {
    value.url = validateUrl(draft.url ?? '')
    const bearer = (draft.bearerTokenEnvVar ?? '').trim()
    if (bearer) value.bearer_token_env_var = validateEnvName(bearer)
  } else {
    const command = (draft.command ?? '').trim()
    if (!command) throw new Error('MCP stdio servers require a command.')
    value.command = command
    const args = (draft.args ?? []).map((arg) => arg.trim()).filter(Boolean)
    if (args.length > 0) value.args = args
    const env = Object.fromEntries(Object.entries(draft.env ?? {}).flatMap(([key, item]) => {
      const normalizedKey = validateEnvName(key)
      const normalizedValue = item.trim()
      return normalizedValue ? [[normalizedKey, normalizedValue] as const] : []
    }))
    if (Object.keys(env).length > 0) value.env = env
  }
  if (draft.enabled !== undefined) value.enabled = draft.enabled
  return value
}

export async function saveMcpServerConfig(draft: McpServerDraft, existing?: McpServerConfig): Promise<ConfigWriteResponse> {
  const name = validateName(draft.name)
  if (existing && existing.name !== name) throw new Error('MCP server name cannot be changed while editing.')
  return rpcCall<ConfigWriteResponse>('config/value/write', {
    keyPath: 'mcp_servers.' + name,
    value: buildConfigValue({ ...draft, name }, existing),
    mergeStrategy: 'upsert',
    filePath: null,
    expectedVersion: null,
  })
}

export async function setMcpServerEnabled(name: string, enabled: boolean): Promise<ConfigWriteResponse> {
  const normalizedName = validateName(name)
  return rpcCall<ConfigWriteResponse>('config/value/write', {
    keyPath: 'mcp_servers.' + normalizedName + '.enabled',
    value: enabled,
    mergeStrategy: 'upsert',
    filePath: null,
    expectedVersion: null,
  })
}

export async function deleteMcpServerConfig(name: string): Promise<ConfigWriteResponse> {
  const normalizedName = validateName(name)
  return rpcCall<ConfigWriteResponse>('config/value/write', {
    keyPath: 'mcp_servers.' + normalizedName,
    value: null,
    mergeStrategy: 'replace',
    filePath: null,
    expectedVersion: null,
  })
}

export async function reloadMcpServerConfig(): Promise<void> {
  await rpcCall('config/mcpServer/reload', {})
}
