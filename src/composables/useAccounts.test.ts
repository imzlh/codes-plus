import { effectScope, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getAccounts, refreshAccountsFromAuth, subscribeCodexNotifications } from '../api/codexGateway'
import type { UiAccountEntry } from '../types/codex'
import { useAccounts } from './useAccounts'

vi.mock('../api/codexGateway', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api/codexGateway')>(),
  getAccounts: vi.fn(),
  refreshAccountsFromAuth: vi.fn(),
  subscribeCodexNotifications: vi.fn(),
}))

const account: UiAccountEntry = {
  accountId: 'active', authMode: null, email: null, planType: null, isActive: true,
  lastRefreshedAtIso: '', lastActivatedAtIso: null, unavailableReason: null,
  quotaSnapshot: null, quotaUpdatedAtIso: null, quotaStatus: 'loading', quotaError: null,
}

function createAccountState() {
  let notify!: Parameters<typeof subscribeCodexNotifications>[0]
  const unsubscribe = vi.fn()
  vi.mocked(subscribeCodexNotifications).mockImplementationOnce(listener => {
    notify = listener
    return unsubscribe
  })
  const scope = effectScope()
  const onAccountsChange = vi.fn()
  const state = scope.run(() => useAccounts(ref(false), onAccountsChange))!
  const emit = (method: string, params: unknown) => notify({ method, params, atIso: new Date().toISOString() })
  return { state, scope, emit, unsubscribe, onAccountsChange }
}

afterEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('account quotas', () => {
  it('uses pushed quota updates without polling and still allows an explicit refresh', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.mocked(getAccounts).mockResolvedValue({ activeAccountId: account.accountId, accounts: [account] })
    vi.mocked(refreshAccountsFromAuth).mockResolvedValue({
      activeAccountId: account.accountId,
      accounts: [{ ...account, quotaStatus: 'ready' }],
    })
    const { state, scope, emit, unsubscribe, onAccountsChange } = createAccountState()

    await state.loadAccountsState()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.accounts.value[0]?.quotaStatus).toBe('loading')
    emit('codes/accounts/updated', { activeAccountId: account.accountId, accounts: [
      { ...account, quotaStatus: 'ready' }, { ...account, accountId: 'other', isActive: false },
    ] })
    emit('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 31 } } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.accounts.value[0]?.quotaSnapshot?.primary?.usedPercent).toBe(31)
    expect(state.accounts.value[1]?.quotaStatus).toBe('loading')
    expect(getAccounts).toHaveBeenCalledOnce()
    expect(refreshAccountsFromAuth).not.toHaveBeenCalled()
    expect(onAccountsChange).not.toHaveBeenCalled()

    await state.onRefreshAccounts()
    expect(refreshAccountsFromAuth).toHaveBeenCalledOnce()
    expect(onAccountsChange).toHaveBeenCalledOnce()
    expect(state.accounts.value[0]?.quotaStatus).toBe('ready')
    scope.stop()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('keeps an account snapshot pushed while a stale initial request was in flight', async () => {
    const { state, scope, emit } = createAccountState()
    vi.mocked(getAccounts).mockResolvedValueOnce({ activeAccountId: account.accountId, accounts: [account] })
    const read = state.loadAccountsState()
    emit('codes/accounts/updated', { activeAccountId: account.accountId, accounts: [{ ...account, quotaStatus: 'ready' }] })
    await read
    expect(state.accounts.value[0]?.quotaStatus).toBe('ready')
    expect(state.isLoadingAccounts.value).toBe(false)
    scope.stop()
  })

  it('retains a live quota received before the initial account list', async () => {
    const { state, scope, emit } = createAccountState()
    vi.mocked(getAccounts).mockResolvedValueOnce({ activeAccountId: account.accountId, accounts: [account] })
    const read = state.loadAccountsState()
    emit('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 17 } } })
    await read
    expect(state.accounts.value[0]?.quotaSnapshot?.primary?.usedPercent).toBe(17)
    expect(state.accounts.value[0]?.quotaStatus).toBe('ready')
    scope.stop()
  })
})
