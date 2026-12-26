import { afterEach, describe, expect, it, vi } from 'vitest'
import { rpcCall } from './codexRpcClient'
import { listPlugins, readPlugin } from './plugins'

vi.mock('./codexRpcClient')
const rpc = vi.mocked(rpcCall)

const listed = {
  id: 'notes@public', name: 'notes', installed: false, enabled: false, version: '2.0',
  localVersion: null, interface: { displayName: 'Notes' }, keywords: ['writing'],
}
const installed = {
  ...listed, installed: true, enabled: true, localVersion: '1.0', version: null, interface: null, keywords: [],
}
const marketplace = { name: 'public', path: null, plugins: [listed] }

describe('plugin directory transport', () => {
  afterEach(() => vi.resetAllMocks())

  it('merges installation state by ID and forces only the directory refresh', async () => {
    rpc.mockResolvedValueOnce({ marketplaces: [marketplace, { name: 'team', plugins: [{ ...listed, id: 'notes@team' }] }] })
      .mockResolvedValueOnce({ marketplaces: [{ ...marketplace, plugins: [installed] }] })
    const { plugins, errors } = await listPlugins('/work', true)
    expect(rpc.mock.calls).toEqual([
      ['plugin/list', { cwds: ['/work'], forceRefetch: true }],
      ['plugin/installed', { cwds: ['/work'] }],
    ])
    expect(errors).toEqual([])
    expect(plugins).toHaveLength(2)
    expect(plugins).toContainEqual(expect.objectContaining({ ...listed, installed: true, enabled: true, localVersion: '1.0' }))
    expect(plugins).toContainEqual(expect.objectContaining({ id: 'notes@team', installed: false }))
  })

  it.each(['plugin/list', 'plugin/installed'])('keeps usable results when %s fails', async failedMethod => {
    const error = new Error('Unavailable')
    if (failedMethod === 'plugin/list') {
      rpc.mockRejectedValueOnce(error).mockResolvedValueOnce({ marketplaces: [{ ...marketplace, plugins: [installed] }] })
    } else {
      rpc.mockResolvedValueOnce({ marketplaces: [marketplace] }).mockRejectedValueOnce(error)
    }
    const { plugins, errors } = await listPlugins('')
    expect(errors).toEqual(['Unavailable'])
    expect(plugins).toMatchObject([{ id: listed.id, installed: failedMethod === 'plugin/list' }])
  })

  it.each([
    { path: '/work/marketplace.json', locator: { marketplacePath: '/work/marketplace.json' } },
    { path: null, locator: { remoteMarketplaceName: 'public' } },
  ])('reads details using only $locator', async ({ path, locator }) => {
    const plugin = { summary: installed, description: 'Take notes' }
    rpc.mockResolvedValueOnce({ plugin })
    const entry = { ...installed, marketplaceName: 'public', marketplaceLabel: 'Public', marketplacePath: path }
    await expect(readPlugin(entry)).resolves.toEqual(plugin)
    expect(rpc).toHaveBeenCalledExactlyOnceWith('plugin/read', { pluginName: 'notes', ...locator })
  })
})
