<template>
  <section class="experimental-features-panel" aria-labelledby="experimental-features-title">
    <header class="experimental-features-header">
      <div>
        <h3 id="experimental-features-title">{{ t('Experimental features') }}</h3>
        <p>{{ t('Preview Codex capabilities that are still in development.') }}</p>
      </div>
      <button class="experimental-features-reload" type="button" :disabled="isLoading || isSaving" @click="loadFeatures">
        {{ isLoading ? t('Loading…') : t('Reload') }}
      </button>
    </header>
    <p v-if="errorMessage" class="experimental-features-error" role="alert">{{ errorMessage }}</p>
    <p v-else-if="isLoading && features.length === 0" class="experimental-features-empty" aria-live="polite">{{ t('Loading experimental features…') }}</p>
    <p v-else-if="features.length === 0" class="experimental-features-empty">{{ t('Codex did not report any experimental features.') }}</p>
    <div v-else class="experimental-features-list">
      <article v-for="feature in features" :key="feature.name" class="experimental-feature" :data-stage="feature.stage">
        <div class="experimental-feature-copy">
          <div class="experimental-feature-title-row">
            <h4>{{ feature.displayName || formatFeatureName(feature.name) }}</h4>
            <span class="experimental-feature-stage">{{ stageLabel(feature.stage) }}</span>
          </div>
          <p v-if="feature.description">{{ feature.description }}</p>
          <details v-if="feature.announcement" class="experimental-feature-announcement">
            <summary>{{ t('About this feature') }}</summary>
            <p>{{ feature.announcement }}</p>
          </details>
          <p class="experimental-feature-default">{{ feature.enabled ? t('Enabled') : t('Disabled') }} <span>· {{ feature.defaultEnabled ? t('On by default') : t('Off by default') }}</span></p>
          <p v-if="featureMessages[feature.name]" class="experimental-feature-message" role="status">{{ featureMessages[feature.name] }}</p>
        </div>
        <CodexSwitch
          :checked="feature.enabled"
          :ariaLabel="t('Toggle {feature}', { feature: feature.displayName || formatFeatureName(feature.name) })"
          :disabled="isSaving || feature.stage === 'removed' || (feature.stage === 'deprecated' && !feature.enabled)"
          @update:checked="setFeatureEnabled(feature, $event)"
        />
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { rpcCall } from '../../api/codexRpcClient'
import type { ConfigWriteResponse } from '../../../documentation/app-server-schemas/typescript/v2/ConfigWriteResponse'
import type { ExperimentalFeature } from '../../../documentation/app-server-schemas/typescript/v2/ExperimentalFeature'
import type { ExperimentalFeatureListResponse } from '../../../documentation/app-server-schemas/typescript/v2/ExperimentalFeatureListResponse'
import { useUiLanguage } from '../../composables/useUiLanguage'
import CodexSwitch from '../ui/CodexSwitch.vue'

const { t } = useUiLanguage()
const features = ref<ExperimentalFeature[]>([])
const featureMessages = ref<Record<string, string>>({})
const isLoading = ref(false)
const isSaving = ref(false)
const errorMessage = ref('')

function formatFeatureName(name: string): string {
  return name.replace(/[_-]+/g, ' ').replace(/\b\w/g, (part) => part.toUpperCase())
}

function stageLabel(stage: ExperimentalFeature['stage']): string {
  switch (stage) {
    case 'beta': return t('Beta')
    case 'underDevelopment': return t('In development')
    case 'stable': return t('Stable')
    case 'deprecated': return t('Deprecated')
    case 'removed': return t('Removed')
  }
}

async function readAllFeatures(): Promise<ExperimentalFeature[]> {
  const all: ExperimentalFeature[] = []
  const seenCursors = new Set<string>()
  let cursor: string | null = null
  do {
    const payload: ExperimentalFeatureListResponse = await rpcCall<ExperimentalFeatureListResponse>('experimentalFeature/list', { ...(cursor ? { cursor } : {}), limit: 100 })
    all.push(...payload.data)
    cursor = payload.nextCursor
    if (cursor && seenCursors.has(cursor)) throw new Error(t('Codex returned a repeated experimental feature cursor.'))
    if (cursor) seenCursors.add(cursor)
  } while (cursor)
  return all
}

async function loadFeatures(): Promise<void> {
  if (isLoading.value || isSaving.value) return
  isLoading.value = true
  errorMessage.value = ''
  try { features.value = await readAllFeatures() }
  catch (error) { errorMessage.value = error instanceof Error ? error.message : t('Failed to load experimental features') }
  finally { isLoading.value = false }
}

async function setFeatureEnabled(feature: ExperimentalFeature, enabled: boolean): Promise<void> {
  if (isSaving.value || feature.enabled === enabled) return
  isSaving.value = true
  errorMessage.value = ''
  featureMessages.value = { ...featureMessages.value, [feature.name]: '' }
  try {
    const response = await rpcCall<ConfigWriteResponse>('config/value/write', {
      keyPath: 'features.' + feature.name, value: enabled, mergeStrategy: 'upsert', filePath: null, expectedVersion: null,
    })
    features.value = await readAllFeatures()
    featureMessages.value = { ...featureMessages.value, [feature.name]: response.overriddenMetadata?.message || t('Feature setting saved.') }
  } catch (error) { errorMessage.value = error instanceof Error ? error.message : t('Failed to update experimental feature') }
  finally { isSaving.value = false }
}

onMounted(() => { void loadFeatures() })
</script>

<style scoped>
@reference "tailwindcss";
.experimental-features-panel { @apply px-6 py-5; }
.experimental-features-header { @apply flex items-start justify-between gap-4; }
.experimental-features-header h3 { @apply m-0 text-sm font-semibold; color: var(--codex-text); }
.experimental-features-header p { @apply mt-1 mb-0 text-xs leading-5; color: var(--codex-muted-text); }
.experimental-features-reload { @apply shrink-0 rounded-lg border px-3 py-1.5 text-xs transition; border-color: var(--codex-border-heavy); background: var(--codex-control-bg); color: var(--codex-text); cursor: pointer; }
.experimental-features-reload:hover:not(:disabled) { background: var(--codex-control-hover); }
.experimental-features-reload:disabled { @apply cursor-not-allowed opacity-60; }
.experimental-features-error { @apply rounded-lg px-3 py-2 text-xs; color: var(--codex-danger-text, #e76b6b); background: color-mix(in srgb, var(--codex-danger-text, #e76b6b) 10%, transparent); }
.experimental-features-empty { @apply py-5 text-xs; color: var(--codex-muted-text); }
.experimental-features-list { @apply mt-4; }
.experimental-feature { @apply flex items-start justify-between gap-5 border-t py-4; border-color: var(--codex-border); }
.experimental-feature-copy { @apply min-w-0; }
.experimental-feature-title-row { @apply flex flex-wrap items-center gap-2; }
.experimental-feature-title-row h4 { @apply m-0 text-sm font-medium; color: var(--codex-text); }
.experimental-feature-stage { @apply rounded-full border px-2 py-0.5 text-[10px] uppercase tracking-wide; border-color: var(--codex-border); color: var(--codex-muted-text); }
.experimental-feature-copy > p { @apply mt-1.5 mb-0 text-xs leading-5; color: var(--codex-muted-text); }
.experimental-feature-copy .experimental-feature-default { @apply mt-2 text-[11px]; }
.experimental-feature-default span { color: var(--codex-muted-text); }
.experimental-feature-announcement { @apply mt-2 text-xs; color: var(--codex-muted-text); }
.experimental-feature-announcement summary { @apply cursor-pointer; }
.experimental-feature-message { @apply mt-2; color: var(--codex-success-text, #6bbf8a) !important; }
</style>
