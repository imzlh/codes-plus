import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleAccountRoutes, type AccountChange } from './accountRoutes'
import { CODEX_RESTART_BUSY_MESSAGE } from './codexAppServerKeeper'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn }))
vi.mock('./codexClientInfo', () => ({ resolveCodexTuiRuntime: () => ({ command: 'fake-codex', clientInfo: { name: 'fake', version: '1' } }) }))

const auth = (accountId: string) => JSON.stringify({ tokens: { account_id: accountId } })
let home: string

function mockAccountRuntime(rpc: Parameters<typeof handleAccountRoutes>[3]['appServer']['rpc']) {
  const launches: string[] = []
  const launch = async () => {
    launches.push(JSON.parse(await readFile(join(home, 'auth.json'), 'utf8')).tokens.account_id)
  }
  const restart = vi.fn(async (apply?: () => Promise<void>, change?: AccountChange) => {
    await apply?.()
    await launch()
    if (!change) return
    try {
      await change.validate({ rpc })
    } catch (error) {
      await change.rollback()
      await launch()
      throw error
    }
  })
  return { launches, restart, rpc, assertCanRestart: async () => {} }
}

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'codes-accounts-'))
  vi.stubEnv('CODEX_HOME', home)
  await writeFile(join(home, 'auth.json'), auth('current'))
})

afterEach(async () => {
  spawn.mockReset()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

function quotaCli(failed: boolean) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  })
  child.stdin.on('data', (chunk) => {
    const { id, method } = JSON.parse(chunk.toString())
    if (!id) return
    const quota = method === 'account/rateLimits/read'
    const response = quota && failed
      ? { id, error: { message: 'payment required: private-test-data' } }
      : { id, result: quota ? { rateLimits: { primary: { windowDurationMins: 300, usedPercent: 54 } } } : {} }
    child.stdout.write(JSON.stringify(response) + '\n')
  })
  return child
}

async function storeAccounts(ids: string[]) {
  const accounts = ids.map((accountId) => ({ accountId, storageId: accountId, lastRefreshedAtIso: '2025-01-01T00:00:00Z' }))
  for (const id of ids) {
    await mkdir(join(home, 'accounts', id), { recursive: true })
    await writeFile(join(home, 'accounts', id, 'auth.json'), auth(id))
  }
  const state = JSON.stringify({ activeAccountId: ids.includes('current') ? 'current' : null, accounts })
  await writeFile(join(home, 'accounts.json'), state)
  return state
}

async function post(action: string, accountId: string, appServer: Parameters<typeof handleAccountRoutes>[3]['appServer']) {
  const req = Object.assign(Readable.from([JSON.stringify({ accountId })]), { method: 'POST' })
  const res = { statusCode: 0, setHeader: vi.fn(), end: vi.fn<(body: string) => void>() }
  const url = new URL('/codex-api/accounts/' + action, 'http://localhost')
  expect(await handleAccountRoutes(req as IncomingMessage, res as unknown as ServerResponse, url, { appServer })).toBe(true)
  return { status: res.statusCode, body: JSON.parse(res.end.mock.calls[0][0]) }
}

describe('account quota notifications', () => {
  it('publishes a sanitized snapshot per completed inspection without another request', async () => {
    await storeAccounts(['current', 'next'])
    spawn.mockImplementationOnce(() => quotaCli(false)).mockImplementationOnce(() => quotaCli(true))
    const appServer = mockAccountRuntime(vi.fn())
    const emitNotification = vi.fn<NonNullable<Parameters<typeof handleAccountRoutes>[3]['emitNotification']>>()
    const req = { method: 'GET' } as IncomingMessage
    const res = { setHeader: vi.fn(), end: vi.fn<(body: string) => void>() }
    const url = new URL('/codex-api/accounts', 'http://localhost')
    await handleAccountRoutes(req, res as unknown as ServerResponse, url, { appServer, emitNotification })
    expect(JSON.parse(res.end.mock.calls[0][0]).data.accounts.map((row: {quotaStatus: string}) => row.quotaStatus)).toEqual(['loading', 'loading'])
    await vi.waitFor(() => expect(emitNotification).toHaveBeenCalledTimes(2))
    expect(emitNotification.mock.calls[0][0]).toBe('codes/accounts/updated')
    expect(emitNotification.mock.calls[1][1]).toMatchObject({
      activeAccountId: 'current',
      accounts: [
        { accountId: 'current', isActive: true, quotaStatus: 'ready', quotaSnapshot: { primary: { windowMinutes: 300, usedPercent: 54 } } },
        { accountId: 'next', isActive: false, quotaStatus: 'error', unavailableReason: 'payment_required' },
      ],
    })
    expect(JSON.stringify(emitNotification.mock.calls)).not.toMatch(/storageId|private-test-data|tokens/)
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(appServer.restart).not.toHaveBeenCalled()
  })
})

describe('account changes during Codex work', () => {
  it.each([['switch', 'next'], ['remove', 'current'], ['refresh', ''], ['login/start', '']])('blocks %s before changing credentials or snapshots', async (action, accountId) => {
    const state = await storeAccounts(['current', 'next'])
    const appServer = {
      assertCanRestart: vi.fn(async () => { throw new Error(CODEX_RESTART_BUSY_MESSAGE) }),
      restart: vi.fn(async () => {}),
      rpc: vi.fn(async () => ({})),
    }
    const { status, body } = await post(action, accountId, appServer)
    expect(status).toBe(409)
    expect(body.error).toBe('account_' + action.split('/')[0] + '_blocked')
    expect(appServer.restart).not.toHaveBeenCalled()
    expect(await readFile(join(home, 'auth.json'), 'utf8')).toBe(auth('current'))
    expect(await readFile(join(home, 'accounts.json'), 'utf8')).toBe(state)
    for (const id of ['current', 'next']) {
      expect(await readFile(join(home, 'accounts', id, 'auth.json'), 'utf8')).toBe(auth(id))
    }
  })

  it.each([['switch', 'next'], ['remove', 'current'], ['refresh', '']])('does not roll back or update metadata if %s loses its idle window', async (action, accountId) => {
    const state = await storeAccounts(['current', 'next'])
    const appServer = {
      assertCanRestart: async () => {},
      restart: vi.fn(async () => { throw new Error(CODEX_RESTART_BUSY_MESSAGE) }),
      rpc: vi.fn(async () => ({})),
    }
    const { status } = await post(action, accountId, appServer)
    expect(status).toBe(409)
    expect(appServer.restart).toHaveBeenCalledOnce()
    expect(appServer.rpc).not.toHaveBeenCalled()
    expect(await readFile(join(home, 'auth.json'), 'utf8')).toBe(auth('current'))
    expect(await readFile(join(home, 'accounts.json'), 'utf8')).toBe(state)
  })

  it('does not restart the CLI for a malformed current login or mismatched snapshot', async () => {
    await storeAccounts(['current', 'next'])
    await writeFile(join(home, 'auth.json'), '{}')
    await writeFile(join(home, 'accounts', 'next', 'auth.json'), auth('other'))
    const appServer = {
      assertCanRestart: async () => {},
      restart: vi.fn(async () => {}),
      rpc: vi.fn(async () => ({})),
    }
    expect((await post('refresh', '', appServer)).status).toBe(400)
    expect((await post('switch', 'next', appServer)).status).toBe(400)
    expect(appServer.restart).not.toHaveBeenCalled()
    expect(await readFile(join(home, 'auth.json'), 'utf8')).toBe('{}')
  })

  it('switches credentials inside the restart and validates the replacement runtime', async () => {
    await storeAccounts(['next'])
    const appServer = mockAccountRuntime(async (method): Promise<unknown> => method === 'account/read'
      ? { account: { email: appServer.launches.at(-1) + '@example.test' } } : {})
    const { status, body } = await post('switch', 'next', appServer)
    expect(status).toBe(200)
    expect(appServer.restart).toHaveBeenCalledOnce()
    expect(body.data).toMatchObject({ activeAccountId: 'next', account: { email: 'next@example.test' } })
    expect(await readFile(join(home, 'auth.json'), 'utf8')).toBe(auth('next'))
  })

  it('refreshes a login changed outside CodeS against the new runtime', async () => {
    let runtimeAccount = 'old'
    const appServer = {
      assertCanRestart: async () => {},
      restart: vi.fn(async () => {
        runtimeAccount = JSON.parse(await readFile(join(home, 'auth.json'), 'utf8')).tokens.account_id
      }),
      rpc: async (method: string) => method === 'account/read' ? { account: { email: runtimeAccount + '@example.test' } } : {},
    }
    const { status, body } = await post('refresh', '', appServer)
    expect(status).toBe(200)
    expect(appServer.restart).toHaveBeenCalledOnce()
    expect(body.data).toMatchObject({ activeAccountId: 'current', accounts: [{ email: 'current@example.test' }] })
  })

  it.each([['switch', 'next'], ['remove', 'current']])('restores the old runtime and login after failed %s validation', async (action, accountId) => {
    await storeAccounts(['current', 'next'])
    const appServer = mockAccountRuntime(async () => { throw new Error('Quota request failed') })
    expect((await post(action, accountId, appServer)).status).toBe(502)
    expect(appServer.launches).toEqual(['next', 'current'])
    expect(await readFile(join(home, 'auth.json'), 'utf8')).toBe(auth('current'))
    expect(await readFile(join(home, 'accounts', 'current', 'auth.json'), 'utf8')).toBe(auth('current'))
    expect(JSON.parse(await readFile(join(home, 'accounts.json'), 'utf8')).activeAccountId).toBe('current')
  })

  it('leaves account files intact if the old runtime cannot stop', async () => {
    const state = await storeAccounts(['current', 'next'])
    const appServer = {
      assertCanRestart: async () => {},
      restart: vi.fn(async () => { throw new Error('Failed to stop Codex') }),
      rpc: vi.fn(async () => ({})),
    }
    expect((await post('switch', 'next', appServer)).status).toBe(502)
    expect(appServer.restart).toHaveBeenCalledOnce()
    expect(await readFile(join(home, 'auth.json'), 'utf8')).toBe(auth('current'))
    expect(await readFile(join(home, 'accounts.json'), 'utf8')).toBe(state)
  })
})
