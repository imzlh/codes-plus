import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexApiError } from './codexErrors'
import { isStepModelSwitchingEnabled } from './codexGateway'
import { rpcCall } from './codexRpcClient'
import { isStepModelSwitchingDisabledError, listExperimentalFeatures } from './turnSettings'

vi.mock('./codexRpcClient')

const rpc = vi.mocked(rpcCall)
const feature = { name: 'step_model_switching', enabled: true, defaultEnabled: false }
const other = { name: 'another_feature', enabled: true }

afterEach(() => { rpc.mockReset() })

describe('step model switching', () => {
  it('checks the project-specific flag on later pages and stops once found', async () => {
    rpc.mockResolvedValueOnce({ data: [other], nextCursor: 'next+/==' })
      .mockResolvedValueOnce({ data: [feature], nextCursor: 'more' })
    await expect(isStepModelSwitchingEnabled(' thread ')).resolves.toBe(true)
    expect(rpc.mock.calls).toEqual([
      ['experimentalFeature/list', { threadId: 'thread', limit: 300 }],
      ['experimentalFeature/list', { threadId: 'thread', limit: 300, cursor: 'next+/==' }],
    ])
  })

  it('keeps the full settings list global even if the same flag is disabled or absent in a thread', async () => {
    rpc.mockResolvedValueOnce({ data: [feature], nextCursor: 'next' })
      .mockResolvedValueOnce({ data: [other], nextCursor: null })
      .mockResolvedValueOnce({ data: [{ ...feature, enabled: false, defaultEnabled: true }], nextCursor: null })
      .mockResolvedValueOnce({ data: [other], nextCursor: null })
    await expect(listExperimentalFeatures()).resolves.toEqual([feature, other])
    expect(rpc.mock.calls[0]?.[1]).not.toHaveProperty('threadId')
    expect(rpc.mock.calls[1]?.[1]).not.toHaveProperty('threadId')
    await expect(isStepModelSwitchingEnabled('disabled')).resolves.toBe(false)
    await expect(isStepModelSwitchingEnabled('missing')).resolves.toBe(false)
  })

  it('does not treat a transport failure, repeated cursor or partial page as a disabled flag', async () => {
    const failure = new CodexApiError('Offline', { code: 'network_error', method: 'experimentalFeature/list' })
    rpc.mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ data: [], nextCursor: 'loop' })
      .mockResolvedValueOnce({ data: [], nextCursor: 'loop' })
      .mockResolvedValueOnce({ data: [{ name: feature.name }], nextCursor: null })
    await expect(isStepModelSwitchingEnabled('thread')).rejects.toBe(failure)
    await expect(isStepModelSwitchingEnabled('thread')).rejects.toThrow('repeated experimental feature cursor')
    await expect(isStepModelSwitchingEnabled('thread')).rejects.toMatchObject({ code: 'invalid_response' })
    expect(rpc).toHaveBeenCalledTimes(4)
  })

  it('recognizes a last-moment rejection without hiding other errors from the update or the steer', () => {
    const message = 'turn settings updates require the step_model_switching feature'
    const wrapped = new CodexApiError('RPC turn/settings/update failed with HTTP 502: ' + message,
      { code: 'rpc_error', method: 'turn/settings/update', status: 502 })
    expect(isStepModelSwitchingDisabledError(new Error(message))).toBe(true)
    expect(isStepModelSwitchingDisabledError(wrapped)).toBe(true)
    expect(isStepModelSwitchingDisabledError(new Error('turn/settings/update targetUnavailable'))).toBe(false)
    expect(isStepModelSwitchingDisabledError(new Error('Failed to read step_model_switching feature'))).toBe(false)
    expect(isStepModelSwitchingDisabledError(new CodexApiError(message, { code: 'rpc_error', method: 'turn/steer' }))).toBe(false)
  })
})
