<template>
  <section class="execution-settings-panel" aria-labelledby="execution-settings-title">
    <header class="execution-settings-header">
      <div>
        <h3 id="execution-settings-title">{{ t('Execution') }}</h3>
        <p>{{ t('Choose when Codex asks for approval and how much access commands receive.') }}</p>
      </div>
      <button class="execution-settings-reload" type="button" :disabled="isLoading || isSaving" @click="load">
        {{ isLoading ? t('Loading…') : t('Reload') }}
      </button>
    </header>

    <p v-if="errorMessage" class="execution-settings-message execution-settings-message--error" role="alert">{{ errorMessage }}</p>
    <p v-if="requirementsMessage" class="execution-settings-message" role="status">{{ requirementsMessage }}</p>

    <div class="execution-settings-fields">
      <label class="execution-settings-field" :for="approvalId">
        <span>
          <strong>{{ t('Approval policy') }}</strong>
          <small>{{ t('Controls when Codex asks before running a command.') }}</small>
          <small v-if="approvalSourceMessage" class="execution-settings-source" :data-locked="approvalLocked">{{ approvalSourceMessage }}</small>
        </span>
        <select :id="approvalId" :value="approvalValue" :disabled="isLoading || isSaving || !hasLoaded || approvalLocked" @change="onApprovalChange">
          <option value="">{{ t('Use Codex default') }}</option>
          <option v-for="option in approvalOptions" :key="option.value" :value="option.value" :disabled="!isAllowed('approval', option.value)">
            {{ t(option.label) }}{{ isAllowed('approval', option.value) ? '' : ' · ' + t('Restricted') }}
          </option>
        </select>
      </label>

      <label class="execution-settings-field" :for="sandboxId">
        <span>
          <strong>{{ t('Sandbox mode') }}</strong>
          <small>{{ t('Limits filesystem and network access for command execution.') }}</small>
          <small v-if="sandboxSourceMessage" class="execution-settings-source" :data-locked="sandboxLocked">{{ sandboxSourceMessage }}</small>
        </span>
        <select :id="sandboxId" :value="sandboxValue" :disabled="isLoading || isSaving || !hasLoaded || sandboxLocked" @change="onSandboxChange">
          <option value="">{{ t('Use Codex default') }}</option>
          <option v-for="option in sandboxOptions" :key="option.value" :value="option.value" :disabled="!isAllowed('sandbox', option.value)">
            {{ t(option.label) }}{{ isAllowed('sandbox', option.value) ? '' : ' · ' + t('Restricted') }}
          </option>
        </select>
      </label>

      <label class="execution-settings-field" :for="networkAccessId">
        <span>
          <strong>{{ t('Workspace network access') }}</strong>
          <small>{{ t('Controls outbound network access when the workspace-write sandbox is active.') }}</small>
          <small v-if="networkAccessSourceMessage" class="execution-settings-source" :data-locked="networkAccessLocked">{{ networkAccessSourceMessage }}</small>
        </span>
        <select
          :id="networkAccessId"
          :value="networkAccessChoiceValue"
          :disabled="isLoading || isSaving || !hasLoaded || networkAccessLocked"
          @change="onNetworkAccessChange"
        >
          <option value="default">{{ t('Use Codex default') }}</option>
          <option value="block">{{ t('Block network access') }}</option>
          <option value="allow">{{ t('Allow network access') }}</option>
        </select>
      </label>
    </div>

    <p v-if="hasChanges" class="execution-settings-dirty" role="status">{{ t('Unsaved changes') }}</p>
    <div class="execution-settings-actions">
      <button class="execution-settings-save" type="button" :disabled="isLoading || isSaving || !hasLoaded || !hasChanges" @click="save">
        {{ isSaving ? t('Saving…') : t('Save execution settings') }}
      </button>
    </div>
    <p v-if="savedMessage" class="execution-settings-message execution-settings-message--success" role="status">{{ savedMessage }}</p>
    <OverlayTransition kind="dialog">
      <FullAccessDialog v-if="pendingFullAccess" @cancel="pendingFullAccess = false" @confirm="confirmFullAccess" />
    </OverlayTransition>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import type { AskForApproval } from '../../../documentation/app-server-schemas/typescript/v2/AskForApproval'
import type { ConfigLayerMetadata } from '../../../documentation/app-server-schemas/typescript/v2/ConfigLayerMetadata'
import type { ConfigReadResponse } from '../../../documentation/app-server-schemas/typescript/v2/ConfigReadResponse'
import type { ConfigRequirementsReadResponse } from '../../../documentation/app-server-schemas/typescript/v2/ConfigRequirementsReadResponse'
import type { ConfigValueWriteParams } from '../../../documentation/app-server-schemas/typescript/v2/ConfigValueWriteParams'
import type { ConfigWriteResponse } from '../../../documentation/app-server-schemas/typescript/v2/ConfigWriteResponse'
import type { SandboxMode } from '../../../documentation/app-server-schemas/typescript/v2/SandboxMode'
import {
  readWorkspaceNetworkAccess,
  workspaceNetworkAccessChoice,
  workspaceNetworkAccessOrigin,
  workspaceNetworkAccessValue,
  workspaceNetworkAccessWrite,
  type WorkspaceNetworkAccessChoice,
} from './executionSettingsModel'
import { CodexApiError } from '../../api/codexErrors'
import { rpcCall } from '../../api/codexRpcClient'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import FullAccessDialog from './FullAccessDialog.vue'
import { useSettingsDraft } from '../sidebar/settingsNavigationGuard'

const props = withDefaults(defineProps<{ cwd?: string }>(), { cwd: '' })
const { t } = useUiLanguage()
const approvalId = useId()
const sandboxId = useId()
const networkAccessId = useId()
const approval = ref<AskForApproval | null>(null)
const sandbox = ref<SandboxMode | null>(null)
const networkAccess = ref<boolean | null>(null)
const pendingFullAccess = ref(false)
const savedApproval = ref<AskForApproval | null>(null)
const savedSandbox = ref<SandboxMode | null>(null)
const savedNetworkAccess = ref<boolean | null>(null)
const requirements = ref<ConfigRequirementsReadResponse['requirements']>(null)
const approvalOrigin = ref<ConfigLayerMetadata | null>(null)
const sandboxOrigin = ref<ConfigLayerMetadata | null>(null)
const networkAccessOrigin = ref<ConfigLayerMetadata | null>(null)
const approvalOverrideMessage = ref('')
const sandboxOverrideMessage = ref('')
const networkAccessOverrideMessage = ref('')
const isLoading = ref(false)
const isSaving = ref(false)
const hasLoaded = ref(false)
const errorMessage = ref('')
const requirementsMessage = ref('')
const savedMessage = ref('')
const cwd = computed(() => props.cwd.trim())
let contextRevision = 0
let loadRequest = 0
let saveRequest = 0
let disposed = false

const approvalValue = computed(() => approval.value ?? '')
const sandboxValue = computed(() => sandbox.value ?? '')
const networkAccessChoiceValue = computed(() => workspaceNetworkAccessChoice(networkAccess.value))
const hasChanges = computed(() =>
  approval.value !== savedApproval.value
  || sandbox.value !== savedSandbox.value
  || networkAccess.value !== savedNetworkAccess.value,
)
useSettingsDraft(hasChanges, isSaving)
const approvalLocked = computed(() => isManagedOrigin(approvalOrigin.value) || approvalOverrideMessage.value.length > 0)
const sandboxLocked = computed(() => isManagedOrigin(sandboxOrigin.value) || sandboxOverrideMessage.value.length > 0)
const networkAccessLocked = computed(() => isManagedOrigin(networkAccessOrigin.value) || networkAccessOverrideMessage.value.length > 0)
const approvalSourceMessage = computed(() => formatSourceMessage(approvalOrigin.value, approval.value, approvalOverrideMessage.value))
const sandboxSourceMessage = computed(() => formatSourceMessage(sandboxOrigin.value, sandbox.value, sandboxOverrideMessage.value))
const networkAccessSourceMessage = computed(() => formatSourceMessage(
  networkAccessOrigin.value,
  networkAccess.value === null ? null : String(networkAccess.value),
  networkAccessOverrideMessage.value,
))
const approvalOptions: Array<{ value: AskForApproval; label: string }> = [
  { value: 'untrusted', label: 'Unless trusted' },
  { value: 'on-failure', label: 'On failure' },
  { value: 'on-request', label: 'On request' },
  { value: 'never', label: 'Never' },
]
const sandboxOptions: Array<{ value: SandboxMode; label: string }> = [
  { value: 'read-only', label: 'Read only' },
  { value: 'workspace-write', label: 'Workspace write' },
  { value: 'danger-full-access', label: 'Full access' },
]

function isUnsupported(error: unknown): boolean {
  if (!(error instanceof CodexApiError)) return false
  return error.status === 404 || error.status === 405 || /unknown method|not supported|unsupported|not available/i.test(error.message)
}

function isAllowed(kind: 'approval' | 'sandbox', value: string): boolean {
  const allowed = kind === 'approval' ? requirements.value?.allowedApprovalPolicies : requirements.value?.allowedSandboxModes
  return !allowed || allowed.includes(value as never)
}

function isManagedOrigin(value: ConfigLayerMetadata | null): boolean {
  const type = value?.name.type ?? ''
  return type.length > 0 && type !== 'user'
}

function formatConfigSource(value: ConfigLayerMetadata | null): string {
  const source = value?.name
  if (!source) return t('Codex default')
  switch (source.type) {
    case 'user': return t('user config')
    case 'project': return t('project config')
    case 'system': return t('system policy')
    case 'mdm': return t('managed policy')
    case 'sessionFlags': return t('session flags')
    case 'legacyManagedConfigTomlFromFile':
    case 'legacyManagedConfigTomlFromMdm': return t('managed policy')
    default: return t('Codex configuration')
  }
}

function formatSourceMessage(origin: ConfigLayerMetadata | null, value: string | null, overrideMessage: string): string {
  if (overrideMessage) return overrideMessage
  if (isManagedOrigin(origin)) return `${t('Effective value from')} ${formatConfigSource(origin)}. ${t('Changes are controlled outside the user config.')}`
  if (origin?.name.type === 'user') return t('Effective value from user config.')
  return value === null ? t('Using Codex default.') : t('Effective value from Codex configuration.')
}

function onApprovalChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  approval.value = value === '' ? null : value as AskForApproval
  savedMessage.value = ''
}

function onSandboxChange(event: Event): void {
  const select = event.target as HTMLSelectElement
  const value = select.value
  if (value === 'danger-full-access') {
    select.value = sandboxValue.value
    pendingFullAccess.value = true
    return
  }
  sandbox.value = value === '' ? null : value as SandboxMode
  savedMessage.value = ''
}

function onNetworkAccessChange(event: Event): void {
  const choice = (event.target as HTMLSelectElement).value as WorkspaceNetworkAccessChoice
  networkAccess.value = workspaceNetworkAccessValue(choice)
  savedMessage.value = ''
}

function confirmFullAccess(): void {
  pendingFullAccess.value = false
  if (sandboxLocked.value || !isAllowed('sandbox', 'danger-full-access')) return
  sandbox.value = 'danger-full-access'
  savedMessage.value = ''
}

async function load(): Promise<boolean> {
  const revision = contextRevision
  const request = ++loadRequest
  pendingFullAccess.value = false
  isLoading.value = true
  hasLoaded.value = false
  errorMessage.value = ''
  requirementsMessage.value = ''
  savedMessage.value = ''
  approvalOverrideMessage.value = ''
  sandboxOverrideMessage.value = ''
  networkAccessOverrideMessage.value = ''
  requirements.value = null
  const params = { includeLayers: true, cwd: cwd.value || null }
  const [configResult, requirementsResult] = await Promise.allSettled([
    rpcCall<ConfigReadResponse>('config/read', params),
    rpcCall<ConfigRequirementsReadResponse>('configRequirements/read'),
  ])
  if (disposed || revision !== contextRevision || request !== loadRequest) return false
  if (configResult.status === 'rejected') {
    errorMessage.value = isUnsupported(configResult.reason) ? t('Execution settings are unavailable in this Codex version.') : configResult.reason instanceof Error ? configResult.reason.message : t('Failed to load execution settings')
  } else {
    approval.value = configResult.value.config.approval_policy
    sandbox.value = configResult.value.config.sandbox_mode
    networkAccess.value = readWorkspaceNetworkAccess(configResult.value.config)
    approvalOrigin.value = configResult.value.origins?.approval_policy ?? null
    sandboxOrigin.value = configResult.value.origins?.sandbox_mode ?? null
    networkAccessOrigin.value = workspaceNetworkAccessOrigin(configResult.value.origins ?? {})
    savedApproval.value = approval.value
    savedSandbox.value = sandbox.value
    savedNetworkAccess.value = networkAccess.value
    hasLoaded.value = true
  }
  if (requirementsResult.status === 'fulfilled') {
    requirements.value = requirementsResult.value.requirements
    if (requirements.value?.allowedApprovalPolicies || requirements.value?.allowedSandboxModes) requirementsMessage.value = t('Some choices are restricted by your workspace policy.')
  } else if (!isUnsupported(requirementsResult.reason)) {
    requirementsMessage.value = t('Workspace policy requirements could not be read.')
  }
  isLoading.value = false
  return hasLoaded.value
}

async function save(): Promise<void> {
  if (isLoading.value || isSaving.value || !hasLoaded.value || !hasChanges.value) return
  if (approval.value && !isAllowed('approval', approval.value)) {
    errorMessage.value = t('The selected approval policy is restricted by your workspace policy.')
    return
  }
  if (sandbox.value && !isAllowed('sandbox', sandbox.value)) {
    errorMessage.value = t('The selected sandbox mode is restricted by your workspace policy.')
    return
  }
  isSaving.value = true
  errorMessage.value = ''
  savedMessage.value = ''
  const revision = contextRevision
  const request = ++saveRequest
  const ownsSave = () => !disposed && revision === contextRevision && request === saveRequest
  // Preserve the user's accepted choices even if the next project loads while
  // an earlier write is waiting for its receipt.
  const desired = { approval: approval.value, sandbox: sandbox.value, networkAccess: networkAccess.value }
  const changed = {
    approval: !approvalLocked.value && desired.approval !== savedApproval.value,
    sandbox: !sandboxLocked.value && desired.sandbox !== savedSandbox.value,
    networkAccess: !networkAccessLocked.value && desired.networkAccess !== savedNetworkAccess.value,
  }
  try {
    const write = (keyPath: string, value: string | null): Promise<ConfigWriteResponse> => {
      const params: ConfigValueWriteParams = {
        keyPath,
        value,
        mergeStrategy: value === null ? 'replace' : 'upsert',
        filePath: null,
        expectedVersion: null,
      }
      return rpcCall<ConfigWriteResponse>('config/value/write', params)
    }
    const approvalResult = changed.approval
      ? await write('approval_policy', desired.approval)
      : null
    if (!ownsSave()) return
    const sandboxResult = changed.sandbox
      ? await write('sandbox_mode', desired.sandbox)
      : null
    if (!ownsSave()) return
    const networkAccessResult = changed.networkAccess
      ? await rpcCall<ConfigWriteResponse>(
        'config/value/write',
        workspaceNetworkAccessWrite(desired.networkAccess),
      )
      : null
    if (!ownsSave()) return
    const confirmed = await load()
    if (!ownsSave() || !confirmed) return
    approvalOverrideMessage.value = approvalResult?.overriddenMetadata?.message ?? ''
    sandboxOverrideMessage.value = sandboxResult?.overriddenMetadata?.message ?? ''
    networkAccessOverrideMessage.value = networkAccessResult?.overriddenMetadata?.message ?? ''
    savedMessage.value = approvalResult?.overriddenMetadata?.message
      || sandboxResult?.overriddenMetadata?.message
      || networkAccessResult?.overriddenMetadata?.message
      || t('Execution settings saved.')
  } catch (error) {
    if (!ownsSave()) return
    errorMessage.value = isUnsupported(error) ? t('Execution settings are unavailable in this Codex version.') : error instanceof Error ? error.message : t('Failed to save execution settings')
  } finally { if (ownsSave()) isSaving.value = false }
}

watch(cwd, () => {
  contextRevision++
  loadRequest++
  saveRequest++
  hasLoaded.value = false
  isSaving.value = false
  pendingFullAccess.value = false
}, { flush: 'sync' })
watch(cwd, () => { void load() })
onMounted(() => { void load() })
onBeforeUnmount(() => { disposed = true; contextRevision++; loadRequest++; saveRequest++ })
</script>

<style scoped>
@reference "tailwindcss";
.execution-settings-panel { @apply border-t px-6 py-5; border-color: var(--codex-border); }
.execution-settings-header { @apply flex items-start justify-between gap-4; }
.execution-settings-header h3 { @apply m-0 text-sm font-semibold; color: var(--codex-text); }
.execution-settings-header p { @apply mt-1 mb-0 text-xs leading-5; color: var(--codex-muted-text); }
.execution-settings-reload, .execution-settings-save { @apply shrink-0 rounded-lg border px-3 py-1.5 text-xs transition; border-color: var(--codex-border-heavy); background: var(--codex-control-bg); color: var(--codex-text); cursor: pointer; }
.execution-settings-reload:hover:not(:disabled), .execution-settings-save:hover:not(:disabled) { background: var(--codex-control-hover); }
.execution-settings-reload:disabled, .execution-settings-save:disabled { @apply cursor-not-allowed opacity-60; }
.execution-settings-fields { @apply mt-3 grid gap-3; }
.execution-settings-field { @apply flex items-center justify-between gap-4 text-xs; color: var(--codex-text); }
.execution-settings-field span { @apply flex min-w-0 flex-col gap-1; }
.execution-settings-field small { @apply text-[11px] leading-4; color: var(--codex-muted-text); }
.execution-settings-source {
  display: block;
  margin-top: 4px;
}
.execution-settings-source[data-locked='true'] { color: var(--codex-warning-text, #b45309); }
.execution-settings-field select { @apply min-w-44 rounded-lg border px-2.5 py-1.5 text-xs; border-color: var(--codex-border-heavy); background: var(--codex-control-bg); color: var(--codex-text); }
.execution-settings-actions { @apply mt-3 flex justify-end; }
.execution-settings-message { @apply mt-3 text-xs leading-5; color: var(--codex-muted-text); }
.execution-settings-message--error { color: var(--codex-danger-text, #b91c1c); }
.execution-settings-message--success { color: var(--codex-success-fg, #15803d); }
.execution-settings-dirty { @apply mt-3 text-[11px]; color: var(--codex-muted-text); }
@media (max-width: 680px) { .execution-settings-panel { @apply px-4; } .execution-settings-field { @apply items-start flex-col gap-1.5; } .execution-settings-field select { @apply w-full; } }
</style>
