<template>
  <section class="web-search-settings" aria-labelledby="web-search-settings-title">
    <header class="web-search-settings-header">
      <div>
        <h3 id="web-search-settings-title">{{ t('Web search') }}</h3>
        <p>{{ t('Choose how Codex handles web search requests by default.') }}</p>
      </div>
      <button
        class="web-search-settings-reload"
        type="button"
        :disabled="isLoading || isSaving"
        @click="load"
      >
        {{ isLoading ? t('Loading…') : t('Reload') }}
      </button>
    </header>

    <div v-if="unsupported" class="web-search-settings-unavailable" role="status">
      {{ t('Web search settings are unavailable in this Codex version.') }}
    </div>
    <div v-else>
      <p v-if="sourceMessage" class="web-search-settings-source" :data-locked="isLocked" role="status">{{ sourceMessage }}</p>
      <p v-if="requirementsMessage" class="web-search-settings-help" role="status">{{ requirementsMessage }}</p>
      <label class="web-search-settings-field" :for="selectId">
        <span>{{ t('Web search mode') }}</span>
        <select
          :id="selectId"
          :value="modeValue"
          :disabled="isLoading || isSaving || !hasLoaded || isLocked"
          @change="onModeChange"
        >
          <option value="">{{ t('Use Codex default') }}</option>
          <option value="disabled" :disabled="!isAllowedMode('disabled')">{{ t('Disabled') }}</option>
          <option value="cached" :disabled="!isAllowedMode('cached')">{{ t('Cached') }}</option>
          <option value="live" :disabled="!isAllowedMode('live')">{{ t('Live') }}</option>
        </select>
      </label>
      <p class="web-search-settings-help">{{ t('This setting is saved to your Codex user config.') }}</p>
      <div class="web-search-settings-actions">
        <button
          class="web-search-settings-save"
          type="button"
          :disabled="isLoading || isSaving || !hasLoaded || isLocked || !hasChanges"
          @click="save"
        >
          {{ isSaving ? t('Saving…') : t('Save') }}
        </button>
      </div>
    </div>

    <p v-if="errorMessage" class="web-search-settings-error" role="alert">{{ errorMessage }}</p>
    <p v-if="savedMessage" class="web-search-settings-success" role="status">{{ savedMessage }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import type { ConfigLayerMetadata } from '../../../documentation/app-server-schemas/typescript/v2/ConfigLayerMetadata'
import type { ConfigReadResponse } from '../../../documentation/app-server-schemas/typescript/v2/ConfigReadResponse'
import type { ConfigRequirementsReadResponse } from '../../../documentation/app-server-schemas/typescript/v2/ConfigRequirementsReadResponse'
import { CodexApiError } from '../../api/codexErrors'
import { setWebSearchMode, type WebSearchMode } from '../../api/codexGateway'
import { rpcCall } from '../../api/codexRpcClient'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { useSettingsDraft } from '../sidebar/settingsNavigationGuard'

const props = withDefaults(defineProps<{ cwd?: string }>(), { cwd: '' })
const emit = defineEmits<{ updated: [mode: WebSearchMode | null] }>()
const { t } = useUiLanguage()
const mode = ref<WebSearchMode | null>(null)
const savedMode = ref<WebSearchMode | null>(null)
const isLoading = ref(false)
const isSaving = ref(false)
const hasLoaded = ref(false)
const unsupported = ref(false)
const requirements = ref<ConfigRequirementsReadResponse['requirements']>(null)
const origin = ref<ConfigLayerMetadata | null>(null)
const writeOverrideMessage = ref('')
const errorMessage = ref('')
const requirementsMessage = ref('')
const savedMessage = ref('')
const cwd = computed(() => props.cwd.trim())
let contextRevision = 0
let loadRequest = 0
let saveRequest = 0
let disposed = false
const selectId = useId()
const modeValue = computed(() => mode.value ?? '')
const hasChanges = computed(() => mode.value !== savedMode.value)
useSettingsDraft(hasChanges, isSaving)
const sourceType = computed(() => origin.value?.name.type ?? '')
const sourceLocked = computed(() => sourceType.value.length > 0 && sourceType.value !== 'user')
const isLocked = computed(() => sourceLocked.value || writeOverrideMessage.value.length > 0)
const sourceMessage = computed(() => {
  if (writeOverrideMessage.value) return writeOverrideMessage.value
  if (sourceLocked.value) return `${t('Effective value from')} ${formatConfigSource(origin.value)}. ${t('Changes are controlled outside the user config.')}`
  if (sourceType.value === 'user') return t('Effective value from user config.')
  return t('Using Codex default.')
})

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

function isAllowedMode(value: WebSearchMode): boolean {
  const allowed = requirements.value?.allowedWebSearchModes
  return !allowed || allowed.includes(value)
}

function isUnsupportedError(error: unknown): boolean {
  if (!(error instanceof CodexApiError)) return false
  if (error.status === 404 || error.status === 405) return true
  return /unknown method|method .*not found|not supported|unsupported|does not support|not available/i.test(error.message)
}

async function load(): Promise<boolean> {
  const revision = contextRevision
  const request = ++loadRequest
  isLoading.value = true
  hasLoaded.value = false
  unsupported.value = false
  errorMessage.value = ''
  requirementsMessage.value = ''
  savedMessage.value = ''
  writeOverrideMessage.value = ''
  requirements.value = null
  const params = { cwd: cwd.value || null, includeLayers: true }
  const [configResult, requirementsResult] = await Promise.allSettled([
    rpcCall<ConfigReadResponse>('config/read', params),
    rpcCall<ConfigRequirementsReadResponse>('configRequirements/read'),
  ])
  if (disposed || revision !== contextRevision || request !== loadRequest) return false
  if (configResult.status === 'fulfilled') {
    mode.value = configResult.value.config.web_search
    savedMode.value = mode.value
    origin.value = configResult.value.origins?.web_search ?? null
    hasLoaded.value = true
  } else {
    unsupported.value = isUnsupportedError(configResult.reason)
    errorMessage.value = unsupported.value ? '' : configResult.reason instanceof Error ? configResult.reason.message : t('Failed to load web search settings')
  }
  if (requirementsResult.status === 'fulfilled') {
    requirements.value = requirementsResult.value.requirements
    if (requirements.value?.allowedWebSearchModes) requirementsMessage.value = t('Some web search modes are restricted by your workspace policy.')
  } else if (!isUnsupportedError(requirementsResult.reason)) {
    requirementsMessage.value = t('Workspace web search requirements could not be read.')
  }
  isLoading.value = false
  return hasLoaded.value
}

function onModeChange(event: Event): void {
  const value = (event.target as HTMLSelectElement).value
  mode.value = value === '' ? null : value as WebSearchMode
  errorMessage.value = ''
  savedMessage.value = ''
}

async function save(): Promise<void> {
  if (isLoading.value || isSaving.value || !hasLoaded.value || !hasChanges.value || isLocked.value) return
  isSaving.value = true
  errorMessage.value = ''
  savedMessage.value = ''
  const revision = contextRevision
  const request = ++saveRequest
  const ownsSave = () => !disposed && revision === contextRevision && request === saveRequest
  const desired = mode.value
  try {
    const result = await setWebSearchMode(desired)
    if (!ownsSave()) return
    const confirmed = await load()
    if (!ownsSave() || !confirmed) return
    writeOverrideMessage.value = result.overriddenMetadata?.message ?? ''
    savedMessage.value = result.overriddenMetadata?.message || t('Web search settings saved.')
    emit('updated', mode.value)
  } catch (error) {
    if (!ownsSave()) return
    unsupported.value = isUnsupportedError(error)
    errorMessage.value = unsupported.value ? '' : error instanceof Error ? error.message : t('Failed to save web search settings')
  } finally {
    if (ownsSave()) isSaving.value = false
  }
}

watch(cwd, () => {
  contextRevision++
  loadRequest++
  saveRequest++
  hasLoaded.value = false
  isSaving.value = false
}, { flush: 'sync' })
watch(cwd, () => { void load() })
onMounted(() => { void load() })
onBeforeUnmount(() => { disposed = true; contextRevision++; loadRequest++; saveRequest++ })
</script>

<style scoped>
@reference "tailwindcss";
.web-search-settings { @apply border-t px-6 py-5; border-color: var(--codex-border); }
.web-search-settings-header { @apply flex items-start justify-between gap-4; }
.web-search-settings-header h3 { @apply m-0 text-sm font-semibold; color: var(--codex-text); }
.web-search-settings-header p { @apply m-1.5 text-xs leading-5; color: var(--codex-muted-text); }
.web-search-settings-reload, .web-search-settings-save { @apply shrink-0 rounded-lg border px-2.5 py-1.5 text-xs transition disabled:cursor-not-allowed disabled:opacity-60; border-color: var(--codex-border-heavy); background: var(--codex-control-bg); color: var(--codex-text); }
.web-search-settings-reload:hover:not(:disabled), .web-search-settings-save:hover:not(:disabled) { background: var(--codex-control-hover); }
.web-search-settings-field { @apply mt-3 flex items-center justify-between gap-4 text-xs; color: var(--codex-text); }
.web-search-settings-field select { @apply min-w-40 rounded-lg border px-2.5 py-1.5 text-xs; border-color: var(--codex-border-heavy); background: var(--codex-control-bg); color: var(--codex-text); }
.web-search-settings-help { @apply mt-2 text-[11px] leading-4; color: var(--codex-muted-text); }
.web-search-settings-source { @apply mt-3 rounded-lg border px-3 py-2 text-[11px] leading-4; border-color: var(--codex-border); color: var(--codex-muted-text); background: var(--codex-muted-surface); }
.web-search-settings-source[data-locked='true'] { border-color: color-mix(in srgb, #d97706 35%, var(--codex-border)); color: var(--codex-warning-text, #b45309); }
.web-search-settings-actions { @apply mt-3 flex justify-end; }
.web-search-settings-error, .web-search-settings-unavailable, .web-search-settings-success { @apply mt-3 rounded-lg border px-3 py-2 text-xs leading-5; }
.web-search-settings-error { border-color: color-mix(in srgb, #dc2626 28%, var(--codex-border)); color: #b91c1c; background: color-mix(in srgb, #fee2e2 65%, transparent); }
.web-search-settings-unavailable { border-color: var(--codex-border); color: var(--codex-muted-text); background: var(--codex-muted-surface); }
.web-search-settings-success { border-color: var(--codex-success-border); color: var(--codex-success-fg); background: var(--codex-success-bg); }
@media (max-width: 680px) { .web-search-settings { @apply px-4; } .web-search-settings-field { @apply items-start flex-col gap-1.5; } .web-search-settings-field select { @apply w-full; } }
</style>
