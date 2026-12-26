<template>
  <div class="account-settings">
    <p v-if="accountActionError && !isCodexLoginModalOpen" class="account-error" role="alert">{{ accountActionError }}</p>
    <p v-if="!accounts.length" class="account-empty">{{ t('Sign in to see your plan and usage.') }}</p>
    <ul v-else class="account-list" :aria-label="t('Accounts')">
      <li v-for="account in accounts" :key="account.accountId" class="account-row">
        <button
          class="account-switch"
          type="button"
          :aria-current="account.isActive || undefined"
          :aria-label="account.isActive ? t('Current account: {name}', { name: accountName(account) }) : t('Switch to {name}', { name: accountName(account) })"
          :data-tooltip="accountTitle(account)"
          :disabled="busy || account.isActive || isAccountUnavailable(account) || isSwitchBlocked"
          @click="onSwitchAccount(account.accountId)"
        >
          <span class="account-avatar" aria-hidden="true">{{ accountName(account).charAt(0).toUpperCase() }}</span>
          <span class="account-identity">
            <span>{{ accountName(account) }}</span>
            <span class="account-detail" :class="{ 'account-error': isAccountUnavailable(account) }">{{ accountDetail(account) }}</span>
          </span>
          <IconLoader2 v-if="switchingAccountId === account.accountId" class="account-spin" :aria-label="t('Switching…')" />
          <IconCodexCheckMd v-else-if="account.isActive" class="account-current" aria-hidden="true" />
        </button>
        <button
          type="button" class="account-icon-button account-remove"
          :aria-label="t('Remove {name}', { name: accountName(account) })"
          :data-tooltip="t('Remove')"
          :disabled="busy || (isSwitchBlocked && account.isActive)"
          @click="confirming = account.accountId"
        >
          <IconLoader2 v-if="removingAccountId === account.accountId" class="account-spin" />
          <IconCodexTrash v-else />
        </button>
        <div v-if="confirming === account.accountId" class="account-confirm" role="group" @keydown.esc.stop.prevent="confirming = ''">
          <span>{{ t('Remove {name} from this device?', { name: accountName(account) }) }}</span>
          <button type="button" @click="confirming = ''">{{ t('Cancel') }}</button>
          <button type="button" class="account-error" :disabled="busy || (isSwitchBlocked && account.isActive)" @click="confirming = ''; onRemoveAccount(account.accountId)">{{ t('Remove') }}</button>
        </div>
      </li>
    </ul>
    <div class="account-actions">
      <button type="button" class="account-add" :disabled="busy || isSwitchBlocked" @click="onStartCodexLogin">
        <IconCodexPlus v-if="accounts.length" />
        {{ isStartingCodexLogin ? t('Starting login…') : accounts.length ? t('Add account') : t('Login') }}
      </button>
      <button type="button" class="account-icon-button account-refresh" :disabled="busy || isSwitchBlocked" :data-tooltip="t('Refresh accounts')" :aria-label="t('Refresh accounts')" @click="onRefreshAccounts">
        <IconRefresh :class="{ 'account-spin': isRefreshingAccounts }" />
      </button>
    </div>
    <p v-if="isSwitchBlocked" class="account-hint">{{ t('Finish the current turn and pending requests before switching accounts.') }}</p>
    <RateLimitStatus v-if="activeAccount && !isAccountUnavailable(activeAccount)" :snapshots="limits" :loading="activeAccount.quotaStatus === 'loading'" />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { IconLoader2, IconRefresh } from '@tabler/icons-vue'
import { IconCodexCheckMd, IconCodexPlus, IconCodexTrash } from '../icons/codex'
import { isAccountUnavailable, shortAccountId } from '../../app/accountDisplay'
import type { UiAccountEntry, UiRateLimitSnapshot } from '../../types/codex'
import type { useAccounts } from '../../composables/useAccounts'
import { useUiLanguage } from '../../composables/useUiLanguage'
import RateLimitStatus from './RateLimitStatus.vue'

const props = defineProps<{
  state: ReturnType<typeof useAccounts>
  isSwitchBlocked: boolean
  snapshots: UiRateLimitSnapshot[]
}>()
const { t } = useUiLanguage()
const {
  accounts, isRefreshingAccounts, switchingAccountId, removingAccountId,
  isStartingCodexLogin, isCompletingCodexLogin, isCodexLoginModalOpen, accountActionError,
  onRefreshAccounts, onStartCodexLogin, onSwitchAccount, onRemoveAccount,
} = props.state
const confirming = ref('')
const busy = computed(() => Boolean(isRefreshingAccounts.value || switchingAccountId.value || removingAccountId.value || isStartingCodexLogin.value || isCompletingCodexLogin.value))
const activeAccount = computed(() => accounts.value.find(account => account.isActive))
const limits = computed(() => activeAccount.value?.quotaSnapshot ? [activeAccount.value.quotaSnapshot] : props.snapshots)

function accountName(account: UiAccountEntry): string {
  return account.email || t('Account') + ' ' + shortAccountId(account.accountId)
}

function accountDetail(account: UiAccountEntry): string {
  if (isAccountUnavailable(account)) return t('Unavailable account')
  const plan = account.planType || account.quotaSnapshot?.planType || ''
  const provider = account.authMode?.toLowerCase() === 'chatgpt' ? 'ChatGPT' : account.authMode
  return [provider, plan.replace(/[_-]+/g, ' ').replace(/\b\w/g, char => char.toUpperCase())].filter(Boolean).join(' ')
}

function accountTitle(account: UiAccountEntry): string {
  return [accountName(account), t('Workspace') + ': ' + account.accountId, account.quotaError].filter(Boolean).join('\n')
}
</script>

<style scoped>
@reference "tailwindcss";

.account-settings { @apply pt-4 text-sm; }
.account-list { @apply m-0 list-none p-0; }
.account-row,
.account-actions { @apply flex min-w-0 flex-wrap items-center gap-x-2; }
.account-row { @apply py-1; }
.account-switch {
  @apply -ml-2 flex min-w-0 flex-1 items-center gap-3 rounded-xl p-2 text-left;
}
.account-switch:disabled { cursor: default; }
.account-avatar {
  @apply flex size-9 shrink-0 items-center justify-center rounded-full text-base font-medium;
  background: var(--codex-control-bg);
}
.account-identity { @apply flex min-w-0 flex-1 flex-col gap-0.5; }
.account-identity > span { @apply truncate; }
.account-detail,
.account-hint,
.account-empty { color: var(--codex-muted-text); }
.account-detail,
.account-hint { @apply text-[13px]; }
.account-hint { @apply mt-3; }
.account-error { color: var(--color-red-600); overflow-wrap: anywhere; }
:global(.dark) .account-error { color: var(--color-red-400); }
.account-actions {
  @apply mt-2 justify-between pt-2;
  border-top: 1px solid var(--codex-border);
}
.account-empty + .account-actions { border: 0; }
.account-icon-button,
.account-add {
  @apply inline-flex items-center justify-center rounded-lg disabled:cursor-default disabled:opacity-50;
}
.account-icon-button { @apply size-8; color: var(--codex-muted-text); }
.account-add { @apply -ml-2 min-h-9 gap-2 px-2; }
.account-empty + .account-actions .account-add {
  @apply ml-0 rounded-full px-4;
  color: var(--codex-primary-fg);
  background: var(--codex-primary);
}
.account-current,
.account-add svg,
.account-icon-button svg,
.account-spin { @apply size-[18px] shrink-0; }
.account-icon-button svg { @apply size-4; }
.account-spin { @apply motion-safe:animate-spin; }
.account-settings button:not(:disabled):hover { background-color: var(--codex-control-hover); }
.account-settings button:focus-visible { outline: 2px solid var(--codex-focus-ring); }
.account-confirm {
  @apply flex w-full flex-wrap items-center gap-1 py-2 text-[13px];
}
.account-confirm span { @apply mr-auto; overflow-wrap: anywhere; }
.account-confirm button { @apply rounded-md px-2 py-1; }
@media (max-width: 680px) {
  .account-settings { @apply pt-1; }
  .account-icon-button { @apply size-10; }
  .account-confirm span { width: 100%; }
}
</style>
