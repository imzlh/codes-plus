import { CodexApiError } from './codexErrors'
import { rpcCall } from './codexRpcClient'

type PluginInfo = {
  displayName: string | null
  shortDescription: string | null
  longDescription: string | null
  developerName: string | null
  category: string | null
  capabilities: string[]
  logo: string | null
  logoDark: string | null
  logoUrl: string | null
  logoUrlDark: string | null
  composerIcon: string | null
  composerIconUrl: string | null
}

type PluginSummary = {
  id: string
  name: string
  installed: boolean
  enabled: boolean
  localVersion: string | null
  version: string | null
  keywords: string[]
  interface: PluginInfo | null
}

type MarketplaceResponse = {
  marketplaces: Array<{
    name: string
    path: string | null
    interface: { displayName: string | null } | null
    plugins: PluginSummary[]
  }>
  marketplaceLoadErrors: Array<{ marketplacePath: string; message: string }>
}

export type PluginEntry = PluginSummary & {
  marketplaceName: string
  marketplacePath: string | null
  marketplaceLabel: string
}

export type PluginDirectory = { plugins: PluginEntry[]; errors: string[] }

type PluginItem = { name: string; description: string | null }

export type PluginDetail = {
  summary: PluginSummary
  description: string | null
  skills: Array<PluginItem & {
    shortDescription: string | null
    interface: { displayName?: string; shortDescription?: string } | null
  }>
  apps: PluginItem[]
  appTemplates: PluginItem[]
  mcpServers: string[]
  hooks: Array<{ key: string; eventName: string }>
  scheduledTasks: Array<{ name: string }> | null
}

function invalidResponse(method: string): CodexApiError {
  return new CodexApiError('Invalid response from ' + method, { code: 'invalid_response', method })
}

async function loadMarketplaces(method: 'plugin/list' | 'plugin/installed', params: object) {
  const data = await rpcCall<MarketplaceResponse>(method, params)
  if (!Array.isArray(data?.marketplaces) || data.marketplaces.some(market => !Array.isArray(market?.plugins))) {
    throw invalidResponse(method)
  }
  return data
}

export async function listPlugins(cwd: string, forceRefetch = false): Promise<PluginDirectory> {
  const scope = cwd.trim() ? { cwds: [cwd.trim()] } : {}
  const responses = await Promise.allSettled([
    loadMarketplaces('plugin/list', forceRefetch ? { ...scope, forceRefetch } : scope),
    loadMarketplaces('plugin/installed', scope),
  ])
  const plugins = new Map<string, PluginEntry>()
  const errors = new Set<string>()
  for (const response of responses) {
    if (response.status === 'rejected') {
      errors.add(response.reason instanceof Error ? response.reason.message : String(response.reason))
      continue
    }
    for (const error of response.value.marketplaceLoadErrors ?? []) {
      errors.add([error.marketplacePath, error.message].filter(Boolean).join(': '))
    }
    for (const marketplace of response.value.marketplaces) {
      for (const plugin of marketplace.plugins) {
        if (!plugin?.id || !plugin.name) continue
        const previous = plugins.get(plugin.id)
        if (previous && !plugin.installed) continue
        plugins.set(plugin.id, {
          ...plugin,
          interface: previous?.interface ?? plugin.interface,
          version: previous?.version ?? plugin.version,
          keywords: previous?.keywords?.length ? previous.keywords : plugin.keywords,
          marketplaceName: marketplace.name,
          marketplacePath: marketplace.path,
          marketplaceLabel: marketplace.interface?.displayName || marketplace.name,
        })
      }
    }
  }
  return { plugins: [...plugins.values()], errors: [...errors] }
}

export async function readPlugin(entry: PluginEntry): Promise<PluginDetail> {
  const { name, marketplaceName, marketplacePath } = entry
  const result = await rpcCall<{ plugin: PluginDetail }>('plugin/read', {
    pluginName: name,
    ...(marketplacePath ? { marketplacePath } : { remoteMarketplaceName: marketplaceName }),
  })
  if (!result?.plugin?.summary || result.plugin.summary.id !== entry.id) throw invalidResponse('plugin/read')
  return result.plugin
}
