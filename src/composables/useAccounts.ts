import { computed, onScopeDispose, ref, type Ref } from 'vue'
import {
  getAccounts,
  completeCodexLogin,
  normalizeAccountsListResult,
  pickCodexRateLimitSnapshot,
  removeAccount,
  refreshAccountsFromAuth,
  startCodexLogin,
  subscribeCodexNotifications,
  switchAccount,
} from '../api/codexGateway'
import type { UiAccountEntry, UiRateLimitSnapshot } from '../types/codex'
import { t } from './useUiLanguage'

/**
 * 账号管理：账号列表、切换、移除、Codex 登录流程、额度更新。
 *
 * @param isAccountSwitchBlocked - computed，指示当前是否可切换账号（线程进行中时阻止）
 * @param onAccountsChange - 回调，账号切换/刷新后触发（用于重新拉取线程等）
 */
export function useAccounts(
  isAccountSwitchBlocked: Ref<boolean>,
  onAccountsChange: () => void,
) {
  const accounts = ref<UiAccountEntry[]>([])
  const isRefreshingAccounts = ref(false)
  const switchingAccountId = ref('')
  const isStartingCodexLogin = ref(false)
  const isCompletingCodexLogin = ref(false)
  const isCodexLoginModalOpen = ref(false)
  const codexLoginUrl = ref('')
  const codexLoginCallbackUrl = ref('')
  const removingAccountId = ref('')
  const accountActionError = ref('')
  const isChangingAccount = computed(() => Boolean(
    isRefreshingAccounts.value || switchingAccountId.value || removingAccountId.value
    || isStartingCodexLogin.value || isCompletingCodexLogin.value,
  ))
  const isLoadingAccounts = ref(false)
  let accountLoadGeneration = 0
  let quotaDuringLoad: UiRateLimitSnapshot | null = null

  function applyActiveQuota(snapshot: UiRateLimitSnapshot): void {
    const active = accounts.value.find(account => account.isActive)
    if (!active) return
    active.quotaSnapshot = snapshot
    active.quotaStatus = 'ready'
    active.quotaError = null
  }

  onScopeDispose(subscribeCodexNotifications(({ method, params }) => {
    if (method === 'codes/accounts/updated') {
      if (!params || typeof params !== 'object' || !('accounts' in params) || !Array.isArray(params.accounts)) return
      accountLoadGeneration += 1
      isLoadingAccounts.value = false
      accounts.value = normalizeAccountsListResult(params).accounts
    } else if (method === 'account/rateLimits/updated' && !isChangingAccount.value) {
      const quotaSnapshot = pickCodexRateLimitSnapshot(params)
      if (!quotaSnapshot) return
      if (isLoadingAccounts.value) quotaDuringLoad = quotaSnapshot
      applyActiveQuota(quotaSnapshot)
    }
  }))

  async function loadAccountsState(options: { silent?: boolean } = {}): Promise<void> {
    if (isChangingAccount.value) return
    const generation = ++accountLoadGeneration
    quotaDuringLoad = null
    isLoadingAccounts.value = true
    try {
      const result = await getAccounts()
      if (generation !== accountLoadGeneration) return
      accounts.value = result.accounts
      if (quotaDuringLoad) applyActiveQuota(quotaDuringLoad)
    } catch (error) {
      if (generation !== accountLoadGeneration || options.silent === true) return
      accountActionError.value = error instanceof Error ? error.message : t('Failed to load accounts')
    } finally {
      if (generation === accountLoadGeneration) isLoadingAccounts.value = false
    }
  }

  // A queued quota refresh may have read the previous active account.
  function beginChange(): void {
    accountLoadGeneration += 1
    isLoadingAccounts.value = false
    accountActionError.value = ''
  }

  async function onRefreshAccounts(): Promise<void> {
    if (isChangingAccount.value || isAccountSwitchBlocked.value) return
    beginChange()
    isRefreshingAccounts.value = true
    try {
      const result = await refreshAccountsFromAuth()
      accounts.value = result.accounts
      onAccountsChange()
    } catch (error) {
      accountActionError.value = error instanceof Error ? error.message : t('Failed to refresh accounts')
    } finally {
      isRefreshingAccounts.value = false
    }
  }

  async function onStartCodexLogin(): Promise<void> {
    if (isChangingAccount.value || isAccountSwitchBlocked.value) return
    accountActionError.value = ''
    codexLoginCallbackUrl.value = ''
    isStartingCodexLogin.value = true
    try {
      const loginUrl = await startCodexLogin()
      codexLoginUrl.value = loginUrl
      isCodexLoginModalOpen.value = true
      window.open(loginUrl, '_blank', 'noopener,noreferrer')
    } catch (error) {
      accountActionError.value = error instanceof Error ? error.message : t('Failed to start Codex login')
    } finally {
      isStartingCodexLogin.value = false
    }
  }

  function onCancelCodexLoginModal(): void {
    if (isCompletingCodexLogin.value) return
    isCodexLoginModalOpen.value = false
    codexLoginUrl.value = ''
    codexLoginCallbackUrl.value = ''
    accountActionError.value = ''
  }

  async function onSubmitCodexLoginCallback(): Promise<void> {
    const callbackUrl = codexLoginCallbackUrl.value.trim()
    if (!callbackUrl) return
    await completeCodexLoginFromCallback(callbackUrl)
  }

  async function completeCodexLoginFromCallback(callbackUrl: string): Promise<void> {
    if (isChangingAccount.value || callbackUrl.length === 0) return
    if (isAccountSwitchBlocked.value) {
      accountActionError.value = t('Finish the current turn and pending requests before switching accounts.')
      return
    }
    beginChange()
    isCompletingCodexLogin.value = true
    try {
      const result = await completeCodexLogin(callbackUrl)
      accounts.value = result.accounts
      codexLoginUrl.value = ''
      codexLoginCallbackUrl.value = ''
      isCodexLoginModalOpen.value = false
      onAccountsChange()
    } catch (error) {
      accountActionError.value = error instanceof Error ? error.message : t('Failed to complete Codex login')
    } finally {
      isCompletingCodexLogin.value = false
    }
  }

  async function onSwitchAccount(accountId: string): Promise<void> {
    if (isChangingAccount.value) return
    if (isAccountSwitchBlocked.value) {
      accountActionError.value = t('Finish the current turn and pending requests before switching accounts.')
      return
    }
    beginChange()
    switchingAccountId.value = accountId
    try {
      const nextActiveAccount = await switchAccount(accountId)
      accounts.value = accounts.value.map((account) => (
        account.accountId === accountId
          ? nextActiveAccount
          : { ...account, isActive: false }
      ))
      onAccountsChange()
    } catch (error) {
      accountActionError.value = error instanceof Error ? error.message : t('Failed to switch account')
    } finally {
      switchingAccountId.value = ''
      void loadAccountsState({ silent: true })
    }
  }

  async function onRemoveAccount(accountId: string): Promise<void> {
    if (isChangingAccount.value) return
    const targetAccount = accounts.value.find((account) => account.accountId === accountId) ?? null
    if (!targetAccount) return
    if (targetAccount.isActive && isAccountSwitchBlocked.value) {
      accountActionError.value = t('Finish the current turn and pending requests before removing the active account.')
      return
    }

    const removedWasActive = targetAccount.isActive
    beginChange()
    removingAccountId.value = accountId
    try {
      const result = await removeAccount(accountId)
      accounts.value = result.accounts
      if (removedWasActive) {
        onAccountsChange()
      }
    } catch (error) {
      accountActionError.value = error instanceof Error ? error.message : t('Failed to remove account')
    } finally {
      removingAccountId.value = ''
    }
  }

  return {
    accounts,
    isChangingAccount,
    isLoadingAccounts,
    isRefreshingAccounts,
    switchingAccountId,
    isStartingCodexLogin,
    isCompletingCodexLogin,
    isCodexLoginModalOpen,
    codexLoginUrl,
    codexLoginCallbackUrl,
    removingAccountId,
    accountActionError,
    loadAccountsState,
    onRefreshAccounts,
    onStartCodexLogin,
    onCancelCodexLoginModal,
    onSubmitCodexLoginCallback,
    onSwitchAccount,
    onRemoveAccount,
  }
}
