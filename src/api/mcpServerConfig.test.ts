import { afterEach, describe, expect, it, vi } from 'vitest'
import { rpcCall } from './codexRpcClient'
import {
  deleteMcpServerConfig,
  readMcpServerConfig,
  saveMcpServerConfig,
  setMcpServerEnabled,
} from './mcpServerConfig'

vi.mock('./codexRpcClient')
const rpc = vi.mocked(rpcCall)

describe('MCP server config RPC helpers', () => {
  afterEach(() => vi.resetAllMocks())

  it('reads effective and user MCP entries and source metadata', async () => {
    rpc.mockResolvedValueOnce({
      config: { mcp_servers: { remote: { url: 'https://example.test/mcp', bearer_token_env_var: 'TOKEN' } } },
      origins: { 'mcp_servers.remote.url': { name: { type: 'user', file: '/tmp/config.toml' }, version: 'sha256:user' } },
      layers: [{ name: { type: 'user', file: '/tmp/config.toml' }, version: 'sha256:user', config: { mcp_servers: { remote: { url: 'https://example.test/mcp', bearer_token_env_var: 'TOKEN' } } } }],
    })
    await expect(readMcpServerConfig()).resolves.toMatchObject({
      version: 'sha256:user',
      servers: [{ name: 'remote', transport: 'http', url: 'https://example.test/mcp', bearerTokenEnvVar: 'TOKEN', source: { type: 'user', path: '/tmp/config.toml', overridden: false } }],
    })
    expect(rpc).toHaveBeenCalledExactlyOnceWith('config/read', { includeLayers: true })
  })

  it('writes HTTP, stdio, enable, and delete payloads with verified config key paths', async () => {
    rpc.mockResolvedValue({ status: 'ok', version: 'v2', filePath: '/tmp/config.toml', overriddenMetadata: null })
    await saveMcpServerConfig({ name: 'remote', transport: 'http', url: 'https://example.test/mcp', bearerTokenEnvVar: 'TOKEN' })
    await saveMcpServerConfig({ name: 'local', transport: 'stdio', command: 'node', args: ['server.js'], env: { FOO: 'bar' } })
    await setMcpServerEnabled('local', false)
    await deleteMcpServerConfig('remote')
    const defaults = { filePath: null, expectedVersion: null }
    expect(rpc.mock.calls).toEqual([
      ['config/value/write', { ...defaults, keyPath: 'mcp_servers.remote', mergeStrategy: 'upsert', value: { url: 'https://example.test/mcp', bearer_token_env_var: 'TOKEN' } }],
      ['config/value/write', { ...defaults, keyPath: 'mcp_servers.local', mergeStrategy: 'upsert', value: { command: 'node', args: ['server.js'], env: { FOO: 'bar' } } }],
      ['config/value/write', { ...defaults, keyPath: 'mcp_servers.local.enabled', mergeStrategy: 'upsert', value: false }],
      ['config/value/write', { ...defaults, keyPath: 'mcp_servers.remote', mergeStrategy: 'replace', value: null }],
    ])
  })

  it('rejects unsafe names, invalid URLs, and invalid environment variable names before RPC', async () => {
    await expect(saveMcpServerConfig({ name: 'bad.name', transport: 'http', url: 'https://example.test' })).rejects.toThrow('MCP server names')
    await expect(saveMcpServerConfig({ name: 'remote', transport: 'http', url: 'file:///tmp/server' })).rejects.toThrow('valid http')
    await expect(saveMcpServerConfig({ name: 'remote', transport: 'http', url: 'https://example.test', bearerTokenEnvVar: 'BAD-NAME' })).rejects.toThrow('Invalid environment')
    expect(rpc).not.toHaveBeenCalled()
  })
})
