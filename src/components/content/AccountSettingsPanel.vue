<template>
  <section ref="accountSettingsRef" class="account-settings" :aria-label="t('Accounts')">
    <div class="account-manager">
      <header class="account-heading">
        <div class="account-actions">
          <button
            type="button"
            class="account-add"
            :disabled="busy || isSwitchBlocked"
            @click="onStartCodexLogin"
          >
            <IconCodexPlus v-if="accounts.length" aria-hidden="true" />
            <span>{{ isStartingCodexLogin ? t('Starting login…') : accounts.length ? t('Add account') : t('Login') }}</span>
          </button>
          <button
            type="button"
            class="account-icon-button account-refresh"
            :disabled="busy || isSwitchBlocked"
            :data-tooltip="t('Refresh accounts')"
            :aria-label="t('Refresh accounts')"
            @click="onRefreshAccounts"
          >
            <IconLoader2 v-if="isRefreshingAccounts" class="account-spin" aria-hidden="true" />
            <IconRefresh v-else aria-hidden="true" />
          </button>
        </div>
      </header>

      <p v-if="accountActionError && !isCodexLoginModalOpen" class="account-error-message" role="alert">
        <IconAlertCircle aria-hidden="true" />
        <span>{{ accountActionError }}</span>
      </p>

      <div v-if="!accounts.length" class="account-empty" role="status" aria-live="polite">
        <IconLoader2 v-if="isLoadingAccounts" class="account-empty-spinner account-spin" aria-hidden="true" />
        <span>{{ isLoadingAccounts ? t('Loading…') : t('Sign in to see your plan and usage.') }}</span>
      </div>

      <ul v-else class="account-list" :aria-label="t('Accounts')">
        <li
          v-for="account in accounts"
          :key="account.accountId"
          class="account-row"
          :class="{ 'is-current': account.isActive, 'is-unavailable': isAccountUnavailable(account) }"
        >
          <div class="account-row-main">
            <button
              class="account-switch"
              type="button"
              :aria-current="account.isActive ? 'true' : undefined"
              :aria-label="account.isActive ? t('Current account: {name}', { name: accountName(account) }) : t('Switch to {name}', { name: accountName(account) })"
              :aria-describedby="isSwitchBlocked && !account.isActive ? 'account-switch-hint' : undefined"
              :data-tooltip="account.quotaError || undefined"
              :disabled="busy || account.isActive || isAccountUnavailable(account) || isSwitchBlocked"
              @click="onSwitchAccount(account.accountId)"
            >
              <span class="account-identity">
                <span class="account-name">{{ accountName(account) }}</span>
                <span class="account-detail" :class="{ 'account-error': isAccountUnavailable(account) }">{{ accountDetail(account) }}</span>
              </span>
              <span v-if="switchingAccountId === account.accountId" class="account-current account-current-loading">
                <IconLoader2 class="account-spin" aria-hidden="true" />
                <span>{{ t('Switching…') }}</span>
              </span>
              <span v-else-if="account.isActive" class="account-current" :data-tooltip="t('Current account: {name}', { name: accountName(account) })">
                <IconCodexCheckMd aria-hidden="true" />
                <span>{{ t('Current account') }}</span>
              </span>
              <span v-else-if="isAccountUnavailable(account)" class="account-state-icon" :data-tooltip="t('Unavailable account')">
                <IconAlertCircle aria-hidden="true" />
              </span>
            </button>
            <button
              type="button"
              class="account-icon-button account-remove"
              :aria-label="t('Remove {name}', { name: accountName(account) })"
              :aria-expanded="confirming === account.accountId"
              :aria-controls="confirming === account.accountId ? confirmationId(account.accountId) : undefined"
              :data-tooltip="t('Remove')"
              :disabled="busy || (isSwitchBlocked && account.isActive)"
              @click="confirming = confirming === account.accountId ? '' : account.accountId"
            >
              <IconLoader2 v-if="removingAccountId === account.accountId" class="account-spin" aria-hidden="true" />
              <IconCodexTrash v-else aria-hidden="true" />
            </button>
          </div>
          <div
            v-if="confirming === account.accountId"
            :id="confirmationId(account.accountId)"
            class="account-confirm"
            role="group"
            :aria-label="t('Remove {name} from this device?', { name: accountName(account) })"
            @keydown.esc.stop.prevent="dismissRemovalConfirmation(account.accountId)"
          >
            <span>{{ t('Remove {name} from this device?', { name: accountName(account) }) }}</span>
            <div class="account-confirm-actions">
              <button type="button" class="account-confirm-cancel" @click="dismissRemovalConfirmation(account.accountId)">{{ t('Cancel') }}</button>
              <button
                type="button"
                class="account-confirm-remove"
                :disabled="busy || (isSwitchBlocked && account.isActive)"
                @click="acceptAccountRemoval(account.accountId)"
              >
                {{ t('Remove') }}
              </button>
            </div>
          </div>
        </li>
      </ul>

      <p v-if="isSwitchBlocked" id="account-switch-hint" class="account-hint">{{ t('Finish the current turn and pending requests before switching accounts.') }}</p>
    </div>

    <RateLimitStatus
      v-if="activeAccount && !isAccountUnavailable(activeAccount)"
      :snapshots="limits"
      :loading="activeAccount.quotaStatus === 'loading'"
      :error="quotaError"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { IconAlertCircle, IconLoader2, IconRefresh } from '@tabler/icons-vue'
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
  accounts, isLoadingAccounts, isRefreshingAccounts, switchingAccountId, removingAccountId,
  isStartingCodexLogin, isCompletingCodexLogin, isCodexLoginModalOpen, accountActionError,
  onRefreshAccounts, onStartCodexLogin, onSwitchAccount, onRemoveAccount,
} = props.state
const confirming = ref('')
const accountSettingsRef = ref<HTMLElement | null>(null)
const busy = computed(() => Boolean(isLoadingAccounts.value || isRefreshingAccounts.value || switchingAccountId.value || removingAccountId.value || isStartingCodexLogin.value || isCompletingCodexLogin.value))
const activeAccount = computed(() => accounts.value.find(account => account.isActive))
const limits = computed(() => activeAccount.value?.quotaSnapshot ? [activeAccount.value.quotaSnapshot] : props.snapshots)
const quotaError = computed(() => activeAccount.value?.quotaStatus === 'error' ? activeAccount.value.quotaError : null)

type RemovalFocusContext = {
  accountId: string
  focusedElement: HTMLElement | null
  shouldRestore: boolean
  removeButton: HTMLButtonElement | null
  removeIndex: number
}

function captureRemovalFocus(accountId: string): RemovalFocusContext {
  const confirmation = document.getElementById(confirmationId(accountId))
  const active = document.activeElement
  const removeButton = confirmation?.closest('.account-row')?.querySelector<HTMLButtonElement>('.account-remove') ?? null
  const removeButtons = Array.from(accountSettingsRef.value?.querySelectorAll<HTMLButtonElement>('.account-remove') ?? [])
  return {
    accountId,
    focusedElement: active instanceof HTMLElement ? active : null,
    shouldRestore: active instanceof HTMLElement && Boolean(confirmation?.contains(active)),
    removeButton,
    removeIndex: removeButton ? removeButtons.indexOf(removeButton) : -1,
  }
}

function availableRemovalFocusTarget(context: RemovalFocusContext): HTMLElement | null {
  const buttons = Array.from(accountSettingsRef.value?.querySelectorAll<HTMLButtonElement>('.account-remove') ?? [])
  const preferred = context.removeButton
  if (preferred?.isConnected && !preferred.disabled) return preferred
  const nearest = context.removeIndex >= 0
    ? buttons[Math.min(context.removeIndex, buttons.length - 1)]
    : buttons[0]
  if (nearest && !nearest.disabled) return nearest
  const addAccount = accountSettingsRef.value?.querySelector<HTMLButtonElement>('.account-add')
  if (addAccount && !addAccount.disabled) return addAccount
  return accountSettingsRef.value?.closest('.settings-workspace')?.querySelector<HTMLElement>('.settings-workspace-back') ?? null
}

function focusWasLostByConfirmationClose(context: RemovalFocusContext): boolean {
  const active = document.activeElement
  return active === document.body
    || (active === context.focusedElement && context.focusedElement !== null && !context.focusedElement.isConnected)
}

async function dismissRemovalConfirmation(accountId: string): Promise<void> {
  const context = captureRemovalFocus(accountId)
  confirming.value = ''
  if (!context.shouldRestore) return
  await nextTick()
  if (!focusWasLostByConfirmationClose(context)) return
  availableRemovalFocusTarget(context)?.focus({ preventScroll: true })
}

async function acceptAccountRemoval(accountId: string): Promise<void> {
  const context = captureRemovalFocus(accountId)
  confirming.value = ''
  const removal = onRemoveAccount(accountId)
  await nextTick()
  let focusWasOwned = false
  if (context.shouldRestore && focusWasLostByConfirmationClose(context)) {
    const dialogBackButton = accountSettingsRef.value?.closest('.settings-workspace')?.querySelector<HTMLElement>('.settings-workspace-back') ?? null
    dialogBackButton?.focus({ preventScroll: true })
    focusWasOwned = dialogBackButton !== null && document.activeElement === dialogBackButton
  }
  try {
    await removal
  } finally {
    await nextTick()
    const dialogBackButton = accountSettingsRef.value?.closest('.settings-workspace')?.querySelector<HTMLElement>('.settings-workspace-back') ?? null
    if (focusWasOwned && dialogBackButton !== null && document.activeElement === dialogBackButton) {
      availableRemovalFocusTarget(context)?.focus({ preventScroll: true })
    }
  }
}

function accountName(account: UiAccountEntry): string {
  return account.email || t('Account') + ' ' + shortAccountId(account.accountId)
}

function accountDetail(account: UiAccountEntry): string {
  if (isAccountUnavailable(account)) return t('Unavailable account')
  const plan = account.planType || account.quotaSnapshot?.planType || ''
  const provider = account.authMode?.toLowerCase() === 'chatgpt' ? 'ChatGPT' : account.authMode
  return [provider, plan.replace(/[_-]+/g, ' ').replace(/\b\w/g, char => char.toUpperCase())].filter(Boolean).join(' ') || shortAccountId(account.accountId)
}

function confirmationId(accountId: string): string {
  return `remove-account-${accountId.replace(/[^a-zA-Z0-9_-]/g, '-')}`
}
</script>

<style scoped>
@reference "tailwindcss";

.account-settings {
  @apply min-w-0 pt-1 text-sm;
  color: var(--codex-text);
}

.account-manager { @apply min-w-0; }

.account-heading {
  @apply mb-1 flex min-h-8 min-w-0 items-center justify-end gap-1;
}

.account-actions {
  @apply flex shrink-0 items-center gap-1;
}

.account-add,
.account-icon-button {
  @apply inline-flex items-center justify-center rounded-[9px] transition-colors disabled:cursor-default disabled:opacity-45;
}

.account-add {
  @apply min-h-8 gap-1.5 rounded-lg border px-3 text-[13px] font-medium;
  border-color: var(--codex-border);
  background: transparent;
  color: var(--codex-text);
}

.account-icon-button {
  @apply size-8;
  color: var(--codex-muted-text);
}

.account-add svg { @apply size-4 shrink-0; }
.account-icon-button svg { @apply size-[17px] shrink-0; }

.account-settings button:not(:disabled):hover {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.account-settings button:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: 2px;
}

.account-error-message {
  @apply my-3 flex min-w-0 items-start gap-2 rounded-lg px-3 py-2 text-[13px] leading-5;
  color: var(--color-red-600);
  background: color-mix(in srgb, var(--color-red-500) 8%, transparent);
  overflow-wrap: anywhere;
}

:global(.dark) .account-error-message { color: var(--color-red-400); }
.account-error-message svg { @apply mt-0.5 size-4 shrink-0; }

.account-empty {
  @apply flex min-h-14 items-center gap-2 text-[13px];
  color: var(--codex-muted-text);
}

.account-empty-spinner { @apply size-4 shrink-0; }

.account-list {
  @apply m-0 list-none p-0;
  border-top: 1px solid var(--codex-border);
}

.account-row { @apply min-w-0; }

.account-row + .account-row {
  border-top: 1px solid var(--codex-border);
}

.account-row-main {
  @apply flex min-w-0 items-center gap-1;
}

.account-switch {
  @apply flex min-h-[54px] min-w-0 flex-1 items-center gap-3 rounded-md px-2 py-2 text-left transition-colors;
}

.account-switch:not(:disabled):hover {
  background: var(--codex-control-hover);
}

.account-switch:disabled { cursor: default; }
.account-row.is-current .account-switch:disabled {
  opacity: 1;
  color: var(--codex-text);
}
.account-row:not(.is-current) .account-switch:disabled { opacity: 0.72; }

.account-identity {
  @apply flex min-w-0 flex-1 flex-col gap-0.5;
}

.account-name,
.account-detail {
  @apply block min-w-0 truncate;
}

.account-name { @apply text-[13px] font-medium; }

.account-detail,
.account-hint {
  @apply text-xs leading-4;
  color: var(--codex-muted-text);
}

.account-error { color: var(--color-red-600); }
:global(.dark) .account-error { color: var(--color-red-400); }

.account-current {
  @apply inline-flex shrink-0 items-center gap-1.5 px-1.5 py-1 text-xs;
  color: var(--codex-muted-text);
}

.account-current svg { @apply size-[15px]; }
.account-current-loading { @apply gap-1.5; }
.account-current-loading svg { @apply size-4; }
.account-state-icon { @apply flex size-8 shrink-0 items-center justify-center; color: var(--color-red-600); }
:global(.dark) .account-state-icon { color: var(--color-red-400); }
.account-state-icon svg { @apply size-4; }
.account-remove { @apply shrink-0; }
.account-spin { @apply motion-safe:animate-spin; }

.account-confirm {
  @apply mb-2 ml-2 flex items-center justify-between gap-3 rounded-lg px-2 py-2 text-[13px];
  background: color-mix(in srgb, var(--codex-control-bg) 62%, transparent);
}

.account-confirm > span {
  @apply min-w-0 flex-1;
  overflow-wrap: anywhere;
}

.account-confirm-actions { @apply flex shrink-0 items-center gap-1; }
.account-confirm-actions button { @apply rounded-full px-3 py-1.5 text-[13px] transition-colors; }
.account-confirm-cancel { color: var(--codex-muted-text); }
.account-confirm-remove { color: var(--color-red-600); }
:global(.dark) .account-confirm-remove { color: var(--color-red-400); }
.account-confirm-remove:not(:disabled):hover { background: color-mix(in srgb, var(--color-red-500) 12%, transparent) !important; }

.account-hint { @apply mt-2; }

@media (max-width: 680px) {
  .account-settings { @apply pt-2; }
  .account-heading { @apply items-start; }
  .account-icon-button { @apply size-9; }
  .account-confirm { @apply items-start flex-col gap-2; }
  .account-confirm-actions { @apply w-full justify-end; }
}
</style>
