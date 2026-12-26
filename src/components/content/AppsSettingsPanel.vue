<template>
  <section class="apps-settings-panel" aria-labelledby="apps-settings-title">
    <header class="apps-settings-header">
      <div>
        <h3 id="apps-settings-title">{{ t('Apps') }}</h3>
        <p>{{ t('Connect apps and services that Codex can use in conversations.') }}</p>
      </div>
      <button class="apps-settings-reload" type="button" :disabled="isLoading || Boolean(savingAppId)" @click="loadApps(true)">
        {{ isLoading ? t('Loading…') : t('Reload') }}
      </button>
    </header>

    <p v-if="errorMessage" class="apps-settings-message apps-settings-message--error" role="alert">{{ errorMessage }}</p>
    <p v-if="statusMessage" class="apps-settings-message" role="status">{{ statusMessage }}</p>
    <p v-if="isLoading && apps.length === 0" class="apps-settings-empty" aria-live="polite">{{ t('Loading apps…') }}</p>
    <p v-else-if="!isLoading && apps.length === 0" class="apps-settings-empty">{{ t('No apps are available from this Codex account.') }}</p>

    <div v-else class="apps-settings-list">
      <article v-for="app in apps" :key="app.id" class="apps-settings-item">
        <div class="apps-settings-copy">
          <h4>{{ app.name }}</h4>
          <p v-if="app.description">{{ app.description }}</p>
          <p class="apps-settings-state">{{ app.isAccessible ? (app.isEnabled ? t('Connected and enabled') : t('Available')) : t('Not available for this account') }}</p>
          <a v-if="safeInstallUrl(app.installUrl)" class="apps-settings-install" :href="safeInstallUrl(app.installUrl) ?? undefined" target="_blank" rel="noopener noreferrer">
            {{ t('Install {app}', { app: app.name }) }}
          </a>
        </div>
        <CodexSwitch
          :checked="app.isEnabled"
          :ariaLabel="t('Enable {app}', { app: app.name })"
          :disabled="!app.isAccessible || savingAppId.length > 0"
          @update:checked="setEnabled(app, $event)"
        />
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import type { AppInfo } from '../../../documentation/app-server-schemas/typescript/v2/AppInfo'
import type { AppsListResponse } from '../../../documentation/app-server-schemas/typescript/v2/AppsListResponse'
import type { ConfigValueWriteParams } from '../../../documentation/app-server-schemas/typescript/v2/ConfigValueWriteParams'
import type { ConfigWriteResponse } from '../../../documentation/app-server-schemas/typescript/v2/ConfigWriteResponse'
import { rpcCall, subscribeRpcNotifications } from '../../api/codexRpcClient'
import { useUiLanguage } from '../../composables/useUiLanguage'
import CodexSwitch from '../ui/CodexSwitch.vue'

const { t } = useUiLanguage()
const apps = ref<AppInfo[]>([])
const isLoading = ref(false)
const savingAppId = ref('')
const errorMessage = ref('')
const statusMessage = ref('')
let unsubscribe: (() => void) | null = null

function safeInstallUrl(value: string | null): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

async function readAllApps(forceRefetch: boolean): Promise<AppInfo[]> {
  const all: AppInfo[] = []
  const seenCursors = new Set<string>()
  let cursor: string | null = null
  do {
    const params: { cursor?: string; limit: number; forceRefetch?: boolean } = {
      limit: 100,
      ...(cursor ? { cursor } : {}),
      ...(forceRefetch && !cursor ? { forceRefetch: true } : {}),
    }
    const response: AppsListResponse = await rpcCall<AppsListResponse>('app/list', params)
    all.push(...response.data)
    cursor = response.nextCursor
    if (cursor && seenCursors.has(cursor)) throw new Error(t('Codex returned a repeated apps cursor.'))
    if (cursor) seenCursors.add(cursor)
  } while (cursor)
  return all
}

async function loadApps(forceRefetch = false): Promise<void> {
  if (isLoading.value || savingAppId.value) return
  isLoading.value = true
  errorMessage.value = ''
  statusMessage.value = ''
  try { apps.value = await readAllApps(forceRefetch) }
  catch (error) { errorMessage.value = error instanceof Error ? error.message : t('Failed to load apps') }
  finally { isLoading.value = false }
}

async function setEnabled(app: AppInfo, enabled: boolean): Promise<void> {
  if (!app.isAccessible || app.isEnabled === enabled || savingAppId.value) return
  savingAppId.value = app.id
  errorMessage.value = ''
  statusMessage.value = ''
  try {
    const params: ConfigValueWriteParams = {
      keyPath: 'apps.' + app.id + '.enabled',
      value: enabled,
      mergeStrategy: 'upsert',
      filePath: null,
      expectedVersion: null,
    }
    const result = await rpcCall<ConfigWriteResponse>('config/value/write', params)
    apps.value = await readAllApps(true)
    statusMessage.value = result.overriddenMetadata?.message || t('{app} settings saved.', { app: app.name })
  } catch (error) { errorMessage.value = error instanceof Error ? error.message : t('Failed to update app settings') }
  finally { savingAppId.value = '' }
}

onMounted(() => {
  unsubscribe = subscribeRpcNotifications((notification) => {
    if (notification.method === 'app/list/updated') void loadApps()
  })
  void loadApps()
})

onUnmounted(() => { unsubscribe?.(); unsubscribe = null })
</script>

<style scoped>
@reference "tailwindcss";
.apps-settings-panel { @apply border-t px-6 py-5; border-color: var(--codex-border); }
.apps-settings-header { @apply flex items-start justify-between gap-4; }
.apps-settings-header h3 { @apply m-0 text-sm font-semibold; color: var(--codex-text); }
.apps-settings-header p { @apply mt-1 mb-0 text-xs leading-5; color: var(--codex-muted-text); }
.apps-settings-reload { @apply shrink-0 rounded-lg border px-3 py-1.5 text-xs transition; border-color: var(--codex-border-heavy); background: var(--codex-control-bg); color: var(--codex-text); cursor: pointer; }
.apps-settings-reload:hover:not(:disabled) { background: var(--codex-control-hover); }
.apps-settings-reload:disabled { @apply cursor-not-allowed opacity-60; }
.apps-settings-message, .apps-settings-empty { @apply mt-3 text-xs leading-5; color: var(--codex-muted-text); }
.apps-settings-message--error { color: var(--codex-danger-text, #b91c1c); }
.apps-settings-list { @apply mt-3; }
.apps-settings-item { @apply flex items-start justify-between gap-5 border-t py-4; border-color: var(--codex-border); }
.apps-settings-copy { @apply min-w-0; }
.apps-settings-copy h4 { @apply m-0 text-sm font-medium; color: var(--codex-text); }
.apps-settings-copy p { @apply mt-1.5 mb-0 text-xs leading-5; color: var(--codex-muted-text); }
.apps-settings-copy .apps-settings-state { @apply text-[11px]; }
.apps-settings-install { @apply mt-2 inline-block text-xs underline underline-offset-2; color: var(--codex-text); }
@media (max-width: 680px) { .apps-settings-panel { @apply px-4; } }
</style>
