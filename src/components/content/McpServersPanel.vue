<template>
  <section class="mcp-servers-panel" aria-labelledby="mcp-servers-title">
    <header class="mcp-servers-header">
      <div>
        <h3 id="mcp-servers-title">{{ t('MCP servers') }}</h3>
        <p>{{ t('Connected tools and resources available to Codex.') }}</p>
      </div>
      <button
        class="mcp-servers-reload"
        type="button"
        :disabled="isLoading || isReloading"
        @click="reload"
      >
        {{ isReloading ? t('Reloading…') : t('Reload') }}
      </button>
      <button class="mcp-servers-add" type="button" :disabled="isMutating" @click="openCreate">{{ t('Add server') }}</button>
    </header>

    <div v-if="errorMessage" class="mcp-servers-error" role="alert">
      {{ errorMessage }}
    </div>
    <div v-if="loginMessage" class="mcp-servers-login-message" role="status">
      <span>{{ loginMessage }}</span>
      <a v-if="loginUrl" :href="loginUrl" target="_blank" rel="noreferrer">{{ t('Open login URL') }}</a>
    </div>
    <div v-if="configError" class="mcp-servers-error" role="alert">{{ configError }}</div>

    <div v-if="isLoading" class="mcp-servers-empty" aria-live="polite">
      {{ t('Loading MCP servers…') }}
    </div>
    <div v-else-if="servers.length === 0" class="mcp-servers-empty">
      {{ t('No MCP servers were reported by Codex.') }}
    </div>
    <div v-else class="mcp-server-list">
      <article
        v-for="server in servers"
        :key="server.name"
        class="mcp-server-card"
        :data-auth-status="server.authStatus"
      >
        <div class="mcp-server-summary">
          <div class="mcp-server-identity">
            <span class="mcp-server-dot" aria-hidden="true" />
            <div class="mcp-server-name-wrap">
              <strong class="mcp-server-name">{{ server.name }}</strong>
              <span class="mcp-server-auth">{{ authStatusLabel(server.authStatus) }}</span>
              <span
                v-if="startupFeedback(server.name)"
                class="mcp-server-startup-status"
                :data-state="startupFeedback(server.name)?.status"
                role="status"
              >
                {{ startupStatusLabel(startupFeedback(server.name)!) }}
              </span>
            </div>
          </div>
          <div class="mcp-server-actions">
            <button
              v-if="canLogin(server)"
              class="mcp-server-login"
              type="button"
              :disabled="loggingInServer === server.name"
              @click="login(server.name)"
            >
              {{ loggingInServer === server.name ? t('Opening…') : t('Connect') }}
            </button>
            <button
              class="mcp-server-details-toggle"
              type="button"
              :aria-expanded="isExpanded(server.name)"
              @click="toggleExpanded(server.name)"
            >
              {{ isExpanded(server.name) ? t('Hide details') : t('Details') }}
            </button>
          </div>
        </div>

        <div v-if="isExpanded(server.name)" class="mcp-server-details">
          <div class="mcp-server-detail-group">
            <h4>{{ t('Tools') }} <span>{{ server.tools.length }}</span></h4>
            <ul v-if="server.tools.length > 0" class="mcp-server-detail-list">
              <li v-for="tool in server.tools" :key="tool.name">
                <strong>{{ tool.title || tool.name }}</strong>
                <small v-if="tool.description">{{ tool.description }}</small>
              </li>
            </ul>
            <p v-else class="mcp-server-detail-empty">{{ t('No tools reported') }}</p>
          </div>
          <div class="mcp-server-detail-group">
            <h4>{{ t('Resources') }} <span>{{ server.resources.length }}</span></h4>
            <ul v-if="server.resources.length > 0" class="mcp-server-detail-list">
              <li v-for="resource in server.resources" :key="resource.name || resource.uri">
                <strong>{{ resource.title || resource.name || resource.uri }}</strong>
                <small v-if="resource.uri">{{ resource.uri }}</small>
              </li>
            </ul>
            <p v-else class="mcp-server-detail-empty">{{ t('No resources reported') }}</p>
          </div>
          <div v-if="server.resourceTemplates.length > 0" class="mcp-server-detail-group">
            <h4>{{ t('Resource templates') }} <span>{{ server.resourceTemplates.length }}</span></h4>
            <ul class="mcp-server-detail-list">
              <li v-for="template in server.resourceTemplates" :key="template.name || template.uriTemplate">
                <strong>{{ template.title || template.name || template.uriTemplate }}</strong>
                <small>{{ template.uriTemplate }}</small>
              </li>
            </ul>
          </div>
        </div>
      </article>
    </div>

    <section class="mcp-configured-servers" aria-labelledby="mcp-configured-servers-title">
      <div class="mcp-configured-heading"><div><h4 id="mcp-configured-servers-title">{{ t('Configured servers') }}</h4><p>{{ t('Changes are saved to your Codex config and reloaded into the app server.') }}</p></div></div>
      <p v-if="!isConfigLoading && configuredServers.length === 0" class="mcp-servers-empty">{{ t('No configured MCP servers.') }}</p>
      <div v-else class="mcp-config-list">
        <article v-for="server in configuredServers" :key="server.name" class="mcp-config-card">
          <div class="mcp-config-card-main">
            <div class="mcp-config-title-row"><strong>{{ server.name }}</strong><span class="mcp-config-transport">{{ server.transport === 'http' ? 'HTTP' : 'stdio' }}</span><span v-if="server.source" class="mcp-config-source" :data-tooltip="server.source.message">{{ server.source.type }} · {{ server.source.path }}</span></div>
            <small>{{ server.transport === 'http' ? server.url : [server.command, ...server.args].join(' ') }}</small>
            <small v-if="server.source?.overridden" class="mcp-config-warning">{{ t('Configured by a higher-priority Codex config layer.') }}</small>
          </div>
          <div class="mcp-config-card-actions"><label class="mcp-config-enabled"><input type="checkbox" :checked="server.enabled" :disabled="isMutating || Boolean(server.source?.overridden)" @change="toggleEnabled(server, ($event.target as HTMLInputElement).checked)" /><span>{{ server.enabled ? t('Enabled') : t('Disabled') }}</span></label><button type="button" :disabled="isMutating || Boolean(server.source?.overridden)" @click="openEdit(server)">{{ t('Edit') }}</button><button type="button" class="mcp-config-danger" :disabled="isMutating || Boolean(server.source?.overridden)" @click="removeServer(server)">{{ t('Remove') }}</button></div>
        </article>
      </div>
    </section>

    <form v-if="isEditorOpen" class="mcp-config-editor" @submit.prevent="saveEditor">
      <div class="mcp-config-editor-heading"><div><h4>{{ editingServer ? t('Edit MCP server') : t('Add MCP server') }}</h4><p>{{ t('Use an HTTP URL or a local stdio command.') }}</p></div><button type="button" class="mcp-config-cancel" :disabled="isMutating" @click="closeEditor">{{ t('Cancel') }}</button></div>
      <label class="mcp-config-field"><span>{{ t('Name') }}</span><input v-model="draft.name" required maxlength="64" pattern="[A-Za-z0-9][A-Za-z0-9_-]*" :disabled="Boolean(editingServer) || isMutating" placeholder="my-server" /></label>
      <label class="mcp-config-field"><span>{{ t('Transport') }}</span><select v-model="draft.transport" :disabled="isMutating"><option value="http">HTTP</option><option value="stdio">stdio</option></select></label>
      <template v-if="draft.transport === 'http'"><label class="mcp-config-field"><span>{{ t('URL') }}</span><input v-model="draft.url" required type="url" placeholder="https://example.com/mcp" :disabled="isMutating" /></label><label class="mcp-config-field"><span>{{ t('Bearer token env var') }}</span><input v-model="draft.bearerTokenEnvVar" pattern="[A-Za-z_][A-Za-z0-9_]*" placeholder="MCP_TOKEN" :disabled="isMutating" /></label></template>
      <template v-else><label class="mcp-config-field"><span>{{ t('Command') }}</span><input v-model="draft.command" required placeholder="npx" :disabled="isMutating" /></label><label class="mcp-config-field mcp-config-field-block"><span>{{ t('Arguments') }}</span><textarea v-model="argsDraft" rows="3" placeholder="One argument per line" :disabled="isMutating" /></label><label class="mcp-config-field mcp-config-field-block"><span>{{ t('Environment') }}</span><textarea v-model="envDraft" rows="3" placeholder="KEY=value, one per line" :disabled="isMutating" /></label></template>
      <label class="mcp-config-enabled mcp-config-editor-enabled"><input v-model="draft.enabled" type="checkbox" :disabled="isMutating" /><span>{{ t('Enabled') }}</span></label><p class="mcp-config-help">{{ t('Tokens are referenced by environment variable name and are never stored in this panel.') }}</p><div class="mcp-config-editor-actions"><button type="submit" class="mcp-config-save" :disabled="isMutating">{{ isMutating ? t('Saving…') : t('Save server') }}</button></div>
    </form>
  </section>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useUiLanguage } from '../../composables/useUiLanguage'
import {
  listDirectoryMcpServers,
  reloadDirectoryMcpServers,
  startDirectoryMcpLogin,
  subscribeCodexNotifications,
  type DirectoryMcpServerStatus,
} from '../../api/codexGateway'
import {
  deleteMcpServerConfig,
  readMcpServerConfig,
  reloadMcpServerConfig,
  saveMcpServerConfig,
  setMcpServerEnabled,
  type McpServerConfig,
  type McpServerDraft,
} from '../../api/mcpServerConfig'
import {
  mcpNotificationMatchesThread,
  mcpStartupFeedbackKey,
  readMcpServerOauthUpdate,
  readMcpServerStartupUpdate,
  resolveMcpStartupFeedback,
  type McpStartupFeedback,
} from './mcpServerNotifications'

const { t, uiLanguage } = useUiLanguage()
const route = useRoute()
const servers = ref<DirectoryMcpServerStatus[]>([])
const isLoading = ref(false)
const isReloading = ref(false)
const loggingInServer = ref('')
const errorMessage = ref('')
const loginMessage = ref('')
const loginUrl = ref('')
const expandedNames = ref<Set<string>>(new Set())
const configuredServers = ref<McpServerConfig[]>([])
const isConfigLoading = ref(false)
const isMutating = ref(false)
const configError = ref('')
const isEditorOpen = ref(false)
const editingServer = ref<McpServerConfig | null>(null)
const draft = ref<McpServerDraft>({ name: '', transport: 'http', url: '', bearerTokenEnvVar: '', enabled: true })
const argsDraft = ref('')
const envDraft = ref('')
const startupFeedbackByKey = ref<Record<string, McpStartupFeedback>>({})
let unsubscribeNotifications: (() => void) | null = null

function currentThreadId(): string {
  if (route.name !== 'thread') return ''
  return typeof route.params.threadId === 'string' ? route.params.threadId.trim() : ''
}

function startupFeedback(name: string): McpStartupFeedback | null {
  return resolveMcpStartupFeedback(startupFeedbackByKey.value, name, currentThreadId())
}

function startupStatusLabel(feedback: McpStartupFeedback): string {
  const detail = feedback.failureReason === 'reauthenticationRequired'
    ? (uiLanguage.value === 'zh-CN' ? '需要重新认证' : 'Reauthentication required')
    : feedback.error
  const label = feedback.status === 'starting'
    ? t('Starting')
    : feedback.status === 'ready'
      ? t('Ready')
      : feedback.status === 'failed'
        ? t('Failed')
        : (uiLanguage.value === 'zh-CN' ? '已取消' : 'Cancelled')
  return detail ? `${label} · ${detail}` : label
}

function authStatusLabel(status: string): string {
  switch (status) {
    case 'oAuth': return t('OAuth connected')
    case 'bearerToken': return t('Bearer token')
    case 'notLoggedIn': return t('Not connected')
    case 'unsupported': return t('Auth unavailable')
    default: return status || t('Unknown status')
  }
}

function canLogin(server: DirectoryMcpServerStatus): boolean {
  return server.authStatus === 'notLoggedIn' || server.authStatus === 'oAuth'
}

function isExpanded(name: string): boolean {
  return expandedNames.value.has(name)
}

function toggleExpanded(name: string): void {
  const next = new Set(expandedNames.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  expandedNames.value = next
}

async function load(): Promise<void> {
  isLoading.value = true
  errorMessage.value = ''
  try {
    const [status, config] = await Promise.all([listDirectoryMcpServers(), readConfig()])
    servers.value = status
    configuredServers.value = config
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t('Failed to load MCP servers')
  } finally {
    isLoading.value = false
  }
}

async function readConfig(): Promise<McpServerConfig[]> {
  isConfigLoading.value = true
  try { return (await readMcpServerConfig()).servers }
  finally { isConfigLoading.value = false }
}

async function reload(): Promise<void> {
  isReloading.value = true
  errorMessage.value = ''
  loginMessage.value = ''
  try {
    await reloadDirectoryMcpServers()
    await reloadMcpServerConfig()
    await load()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t('Failed to reload MCP servers')
  } finally {
    isReloading.value = false
  }
}

function openCreate(): void {
  editingServer.value = null
  draft.value = { name: '', transport: 'http', url: '', bearerTokenEnvVar: '', enabled: true }
  argsDraft.value = ''
  envDraft.value = ''
  configError.value = ''
  isEditorOpen.value = true
}

function openEdit(server: McpServerConfig): void {
  editingServer.value = server
  draft.value = { name: server.name, transport: server.transport, url: server.url, bearerTokenEnvVar: server.bearerTokenEnvVar, command: server.command, args: [...server.args], env: { ...server.env }, enabled: server.enabled }
  argsDraft.value = server.args.join('\n')
  envDraft.value = Object.entries(server.env).map(([key, value]) => key + '=' + value).join('\n')
  configError.value = ''
  isEditorOpen.value = true
}

function closeEditor(): void {
  if (isMutating.value) return
  isEditorOpen.value = false
  editingServer.value = null
}

function parseEnvDraft(): Record<string, string> {
  return Object.fromEntries(envDraft.value.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).map((line) => {
    const separator = line.indexOf('=')
    return separator > 0 ? [line.slice(0, separator).trim(), line.slice(separator + 1).trim()] as const : [line, ''] as const
  }).filter(([, value]) => value.length > 0))
}

async function saveEditor(): Promise<void> {
  if (isMutating.value) return
  isMutating.value = true
  configError.value = ''
  try {
    const payload: McpServerDraft = { ...draft.value, args: argsDraft.value.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean), env: parseEnvDraft() }
    await saveMcpServerConfig(payload, editingServer.value ?? undefined)
    await reloadMcpServerConfig()
    await load()
    isMutating.value = false
    closeEditor()
  } catch (error) {
    configError.value = error instanceof Error ? error.message : t('Failed to save MCP server')
    isMutating.value = false
  }
}

async function toggleEnabled(server: McpServerConfig, enabled: boolean): Promise<void> {
  if (isMutating.value) return
  isMutating.value = true
  configError.value = ''
  try {
    await setMcpServerEnabled(server.name, enabled)
    await reloadMcpServerConfig()
    await load()
  } catch (error) { configError.value = error instanceof Error ? error.message : t('Failed to update MCP server') }
  finally { isMutating.value = false }
}

async function removeServer(server: McpServerConfig): Promise<void> {
  if (isMutating.value || !window.confirm('Remove MCP server ' + server.name + '?')) return
  isMutating.value = true
  configError.value = ''
  try {
    await deleteMcpServerConfig(server.name)
    await reloadMcpServerConfig()
    await load()
  } catch (error) { configError.value = error instanceof Error ? error.message : t('Failed to remove MCP server') }
  finally { isMutating.value = false }
}

async function login(name: string): Promise<void> {
  loggingInServer.value = name
  errorMessage.value = ''
  loginMessage.value = ''
  loginUrl.value = ''
  try {
    const result = await startDirectoryMcpLogin(name)
    loginUrl.value = result.authorizationUrl
    loginMessage.value = loginUrl.value
      ? t('Finish authentication in the browser, then reload this list.')
      : t('The server did not return an authorization URL.')
    if (loginUrl.value && typeof window !== 'undefined') {
      window.open(loginUrl.value, '_blank', 'noopener,noreferrer')
    }
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t('Failed to start MCP login')
  } finally {
    loggingInServer.value = ''
  }
}

onMounted(() => {
  unsubscribeNotifications = subscribeCodexNotifications((notification) => {
    const startupUpdate = readMcpServerStartupUpdate(notification)
    if (startupUpdate && mcpNotificationMatchesThread(startupUpdate.threadId, currentThreadId())) {
      startupFeedbackByKey.value = {
        ...startupFeedbackByKey.value,
        [mcpStartupFeedbackKey(startupUpdate.threadId, startupUpdate.name)]: startupUpdate,
      }
      if (startupUpdate.status === 'ready' || startupUpdate.status === 'failed' || startupUpdate.status === 'cancelled') {
        void load()
      }
      return
    }

    const oauthUpdate = readMcpServerOauthUpdate(notification)
    if (oauthUpdate && mcpNotificationMatchesThread(oauthUpdate.threadId, currentThreadId())) {
      loginUrl.value = ''
      loginMessage.value = oauthUpdate.success
        ? `${oauthUpdate.name}: ${t('OAuth connected')}`
        : `${oauthUpdate.name}: ${t('Failed')}${oauthUpdate.error ? ` · ${oauthUpdate.error}` : ''}`
      void load()
    }
  })
  void load()
})

onUnmounted(() => {
  unsubscribeNotifications?.()
  unsubscribeNotifications = null
})
</script>

<style scoped>
@reference "tailwindcss";

.mcp-servers-panel {
  @apply border-t px-6 py-5;
  border-color: var(--codex-border);
}
.mcp-servers-header, .mcp-server-summary, .mcp-server-identity, .mcp-server-actions {
  @apply flex items-center gap-3;
}
.mcp-servers-header { @apply justify-between gap-4; }
.mcp-servers-header h3 { @apply m-0 text-sm font-semibold; color: var(--codex-text); }
.mcp-servers-header p { @apply m-1.5 text-xs leading-5; color: var(--codex-muted-text); }
.mcp-servers-reload, .mcp-server-login, .mcp-server-details-toggle {
  @apply shrink-0 rounded-lg border px-2.5 py-1.5 text-xs transition disabled:cursor-not-allowed disabled:opacity-60;
  border-color: var(--codex-border-heavy); background: var(--codex-control-bg); color: var(--codex-text);
}
.mcp-servers-reload:hover:not(:disabled), .mcp-server-details-toggle:hover:not(:disabled) { background: var(--codex-control-hover); }
.mcp-server-login { border-color: var(--codex-primary); background: var(--codex-primary); color: var(--codex-primary-fg); }
.mcp-server-login:hover:not(:disabled) { background: var(--codex-primary-hover); }
.mcp-servers-error, .mcp-servers-login-message { @apply my-2 rounded-lg border px-3 py-2 text-xs leading-5; }
.mcp-servers-error { border-color: color-mix(in srgb, #dc2626 28%, var(--codex-border)); color: #b91c1c; background: color-mix(in srgb, #fee2e2 65%, transparent); }
.mcp-servers-login-message { border-color: var(--codex-border); color: var(--codex-muted-text); background: var(--codex-muted-surface); }
.mcp-servers-login-message a { @apply ml-2 underline underline-offset-2; color: var(--codex-link); }
.mcp-servers-empty { @apply py-5 text-xs; color: var(--codex-muted-text); }
.mcp-server-list { @apply mt-3 grid gap-2; }
.mcp-server-card { @apply overflow-hidden rounded-xl border; border-color: var(--codex-border); background: var(--codex-muted-surface); }
.mcp-server-summary { @apply justify-between px-3 py-2.5; }
.mcp-server-identity { @apply min-w-0; }
.mcp-server-dot { @apply h-2 w-2 shrink-0 rounded-full; background: var(--codex-muted-text); }
.mcp-server-card[data-auth-status='oAuth'] .mcp-server-dot, .mcp-server-card[data-auth-status='bearerToken'] .mcp-server-dot { background: var(--codex-success-fg); }
.mcp-server-card[data-auth-status='notLoggedIn'] .mcp-server-dot { background: #d97706; }
.mcp-server-name-wrap { @apply grid min-w-0 gap-0.5; }
.mcp-server-name { @apply truncate text-sm; color: var(--codex-text); }
.mcp-server-auth { @apply text-[11px]; color: var(--codex-muted-text); }
.mcp-server-startup-status { @apply text-[11px] leading-4; color: var(--codex-muted-text); }
.mcp-server-startup-status[data-state='starting'] { color: var(--codex-warning-text, #b45309); }
.mcp-server-startup-status[data-state='ready'] { color: var(--codex-success-fg); }
.mcp-server-startup-status[data-state='failed'] { color: var(--codex-danger-text, #b91c1c); }
.mcp-server-actions { @apply shrink-0; }
.mcp-server-details { @apply grid gap-3 border-t px-3 py-3; border-color: var(--codex-border); background: var(--codex-panel-surface); }
.mcp-server-detail-group h4 { @apply m-0 flex items-center justify-between text-xs font-semibold; color: var(--codex-text); }
.mcp-server-detail-group h4 span { @apply rounded-full px-1.5 py-0.5 text-[10px] font-normal; color: var(--codex-muted-text); background: var(--codex-control-bg); }
.mcp-server-detail-list { @apply mt-1.5 grid gap-1; }
.mcp-server-detail-list li { @apply grid gap-0.5 rounded-lg px-2 py-1.5; background: var(--codex-muted-surface); }
.mcp-server-detail-list strong { @apply truncate text-xs font-medium; color: var(--codex-text); }
.mcp-server-detail-list small { @apply truncate text-[11px] leading-4; color: var(--codex-muted-text); }
.mcp-server-detail-empty { @apply m-1.5 text-xs; color: var(--codex-muted-text); }
.mcp-servers-add { @apply shrink-0 rounded-lg border px-2.5 py-1.5 text-xs transition; border-color: var(--codex-primary); background: var(--codex-primary); color: var(--codex-primary-fg); }
.mcp-configured-servers { @apply mt-5 border-t pt-4; border-color: var(--codex-border); }
.mcp-configured-heading h4, .mcp-config-editor-heading h4 { @apply m-0 text-xs font-semibold; color: var(--codex-text); }
.mcp-configured-heading p, .mcp-config-editor-heading p { @apply mt-1 text-[11px]; color: var(--codex-muted-text); }
.mcp-config-list { @apply mt-3 grid gap-2; }
.mcp-config-card { @apply flex items-start justify-between gap-3 rounded-xl border px-3 py-2.5; border-color: var(--codex-border); background: var(--codex-muted-surface); }
.mcp-config-card-main { @apply grid min-w-0 gap-1; }
.mcp-config-title-row { @apply flex flex-wrap items-center gap-1.5; }
.mcp-config-title-row strong { @apply text-xs; color: var(--codex-text); }
.mcp-config-transport, .mcp-config-source { @apply rounded-full border px-1.5 py-0.5 text-[10px]; border-color: var(--codex-border); color: var(--codex-muted-text); }
.mcp-config-card-main small { @apply truncate text-[11px]; color: var(--codex-muted-text); }
.mcp-config-warning { color: #b45309 !important; }
.mcp-config-card-actions { @apply flex shrink-0 flex-wrap items-center justify-end gap-1.5; }
.mcp-config-card-actions button, .mcp-config-cancel, .mcp-config-save { @apply rounded-lg border px-2 py-1 text-[11px]; border-color: var(--codex-border-heavy); background: var(--codex-control-bg); color: var(--codex-text); }
.mcp-config-danger { color: #b91c1c !important; }
.mcp-config-enabled { @apply inline-flex items-center gap-1.5 text-[11px]; color: var(--codex-muted-text); }
.mcp-config-editor { @apply mt-4 grid gap-2 rounded-xl border p-3; border-color: var(--codex-border); background: var(--codex-panel-surface); }
.mcp-config-editor-heading { @apply flex items-start justify-between gap-3; }
.mcp-config-field { @apply flex items-center gap-3 text-[11px]; color: var(--codex-muted-text); }
.mcp-config-field > span { @apply w-28 shrink-0; }
.mcp-config-field input, .mcp-config-field select, .mcp-config-field textarea { @apply min-w-0 flex-1 rounded-lg border px-2 py-1.5 text-xs; border-color: var(--codex-border-heavy); background: var(--codex-control-bg); color: var(--codex-text); }
.mcp-config-field-block { @apply items-start; }.mcp-config-field-block textarea { @apply resize-y; }
.mcp-config-editor-enabled { @apply mt-1; }.mcp-config-help { @apply m-0 text-[11px]; color: var(--codex-muted-text); }.mcp-config-editor-actions { @apply flex justify-end; }.mcp-config-save { border-color: var(--codex-primary); background: var(--codex-primary); color: var(--codex-primary-fg); }
@media (max-width: 680px) {
  .mcp-servers-panel { @apply px-4; }
  .mcp-server-summary { @apply items-start; }
  .mcp-server-actions { @apply flex-col items-end gap-1.5; }
  .mcp-config-card { @apply flex-col; }
  .mcp-config-card-actions { @apply w-full justify-start; }
  .mcp-config-field { @apply items-start flex-col gap-1; }.mcp-config-field > span { @apply w-auto; }.mcp-config-field input, .mcp-config-field select, .mcp-config-field textarea { @apply w-full; }
}
</style>
