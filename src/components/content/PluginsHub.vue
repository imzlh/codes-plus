<template>
  <section v-show="!selected" class="plugins-hub" :aria-label="t('Plugins')">
    <div class="plugins-content">
      <div class="plugins-toolbar">
        <label class="plugins-search">
          <IconCodexSearch />
          <input
            id="plugins-store-page-search"
            ref="search"
            v-model="query"
            type="search"
            autocomplete="off"
            :aria-label="t('Search plugins')"
            :placeholder="t('Search plugins')"
          />
        </label>
        <div class="plugins-filter" role="group" :aria-label="t('Plugins')">
          <button type="button" :aria-pressed="!installedOnly" @click="installedOnly = false">{{ t('All') }}</button>
          <button type="button" :aria-pressed="installedOnly" @click="installedOnly = true">{{ t('Installed') }}</button>
        </div>
        <button type="button" :data-tooltip="t('Refresh')" :aria-label="t('Refresh')" :disabled="loading" @click="loadDirectory(true)">
          <IconCodexRegenerate />
        </button>
      </div>

      <div v-if="directory.errors.length" class="plugins-error" role="alert">
        <details>
          <summary>{{ directory.plugins.length ? t('Some plugins could not be loaded') : t('Failed to load plugins') }}</summary>
          <p v-for="message in directory.errors" :key="message">{{ message }}</p>
        </details>
        <button type="button" :disabled="loading" @click="loadDirectory(true)">{{ t('Retry') }}</button>
      </div>
      <div v-if="loading && !directory.plugins.length" class="plugins-grid" role="status" :aria-label="t('Loading plugins…')">
        <div v-for="index in 6" :key="index" class="plugin-row plugin-skeleton" aria-hidden="true">
          <span class="plugin-logo" />
          <span class="plugin-copy" />
        </div>
      </div>
      <div v-else-if="filtered.length" class="plugins-grid">
        <button
          v-for="plugin in filtered"
          :key="plugin.id"
          type="button"
          class="plugin-row"
          :class="{ 'is-disabled': plugin.installed && !plugin.enabled }"
          @click="openPlugin(plugin, $event)"
        >
          <PluginLogo class="plugin-logo" :plugin="plugin" />
          <span class="plugin-copy">
            <strong>{{ title(plugin) }}</strong>
            <span>{{ [plugin.interface?.developerName, plugin.interface?.shortDescription].filter(Boolean).join(' • ') || plugin.marketplaceLabel }}</span>
          </span>
          <span v-if="plugin.installed" class="plugin-status">
            <IconCodexCheckMd />{{ plugin.enabled ? t('Installed') : t('Disabled') }}
          </span>
        </button>
      </div>
      <div v-else-if="directory.plugins.length || !directory.errors.length" class="plugins-empty" role="status">
        <IconCodexEmptyStatePuzzlePiece />
        <p>{{ t('No plugins found') }}</p>
      </div>
    </div>
  </section>

  <section v-if="selected" class="plugins-hub" :aria-label="title(selected)" @keydown.esc.stop.prevent="goBack">
    <div class="plugins-content plugin-detail">
      <button ref="back" type="button" class="plugin-back" :aria-label="t('Back to plugins')" @click="goBack">
        <IconCodexArrowLeft />{{ t('Plugins') }}
      </button>
      <div class="plugin-heading">
        <PluginLogo class="plugin-logo" :plugin="selected" />
        <div>
          <h2>{{ title(selected) }}</h2>
          <p>{{ subtitle }}</p>
          <span class="plugin-status">{{ !selected.installed ? t('Not installed') : selected.enabled ? t('Installed') : t('Disabled') }}</span>
        </div>
      </div>
      <p v-if="detailLoading" role="status">{{ t('Loading plugin…') }}</p>
      <div v-else-if="detailError" class="plugins-error" role="alert">
        <details>
          <summary>{{ t('Failed to load plugin') }}</summary>
          <p>{{ detailError }}</p>
        </details>
        <button type="button" @click="loadDetail(selected)">{{ t('Retry') }}</button>
      </div>
      <template v-else-if="detail">
        <p v-if="description" class="plugin-description">{{ description }}</p>
        <section v-for="group in groups" :key="group.label">
          <h3>{{ group.label }}</h3>
          <div v-for="(item, index) in group.items" :key="index" class="plugin-item">
            <strong>{{ item.name }}</strong>
            <p v-if="item.description">{{ item.description }}</p>
          </div>
        </section>
        <section>
          <h3>{{ t('Information') }}</h3>
          <dl>
            <div v-for="[label, value] in information" :key="label" class="plugin-item">
              <dt>{{ label }}</dt>
              <dd>{{ value }}</dd>
            </div>
          </dl>
        </section>
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, h, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import { listPlugins, readPlugin, type PluginDetail, type PluginDirectory, type PluginEntry } from '../../api/plugins'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { IconCodexArrowLeft, IconCodexCheckMd, IconCodexEmptyStatePuzzlePiece, IconCodexRegenerate, IconCodexSearch } from '../icons/codex'
import { toRenderableImageUrl } from './threadFileLinks'

const props = defineProps<{ cwd: string }>()
const { t } = useUiLanguage()
const search = ref<HTMLInputElement>()
const back = ref<HTMLButtonElement>()
const query = ref('')
const installedOnly = ref(false)
const loading = ref(false)
const directory = shallowRef<PluginDirectory>({ plugins: [], errors: [] })
const selected = shallowRef<PluginEntry | null>(null)
const detail = shallowRef<PluginDetail | null>(null)
const detailLoading = ref(false)
const detailError = ref('')
const failedImages = ref(new Set<string>())
const dark = ref(document.documentElement.classList.contains('dark'))
let previousButton: HTMLButtonElement | null = null
let directoryRequest = 0
let detailRequest = 0

const themeObserver = new MutationObserver(() => {
  dark.value = document.documentElement.classList.contains('dark')
})
themeObserver.observe(document.documentElement, { attributeFilter: ['class'] })
onUnmounted(() => themeObserver.disconnect())

function PluginLogo({ plugin }: { plugin: PluginEntry }) {
  const info = plugin.interface
  const icon = (dark.value && (info?.logoDark || info?.logoUrlDark)) || info?.logo || info?.logoUrl || info?.composerIcon || info?.composerIconUrl
  const src = icon && toRenderableImageUrl(icon)
  return src && !failedImages.value.has(src)
    ? h('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onError: () => failedImages.value.add(src) })
    : h('span', { 'aria-hidden': true }, title(plugin).slice(0, 1).toUpperCase())
}

function title(plugin: PluginEntry): string {
  return plugin.interface?.displayName || plugin.name
}

const filtered = computed(() => {
  const term = query.value.trim().toLowerCase()
  return directory.value.plugins.filter(plugin => {
    if (installedOnly.value && !plugin.installed) return false
    const info = plugin.interface
    return !term || [title(plugin), plugin.name, plugin.marketplaceLabel, info?.developerName, info?.category,
      info?.shortDescription, ...(plugin.keywords ?? [])].join(' ').toLowerCase().includes(term)
  })
})
const info = computed(() => detail.value?.summary.interface ?? selected.value?.interface)
const subtitle = computed(() => {
  const developer = info.value?.developerName
  return [developer && t('By {developerName}', { developerName: developer }), info.value?.shortDescription].filter(Boolean).join(' • ')
})
const description = computed(() => detail.value?.description || info.value?.longDescription)
const information = computed(() => [
  [t('Category'), info.value?.category],
  [t('Developer'), info.value?.developerName],
  [t('Version'), selected.value?.localVersion || detail.value?.summary.version || selected.value?.version],
  [t('Capabilities'), info.value?.capabilities?.join(', ')],
  [t('Marketplace'), selected.value?.marketplaceLabel],
].filter((row): row is [string, string] => Boolean(row[1])))

const groups = computed(() => {
  const plugin = detail.value
  if (!plugin) return []
  const sections = [
    { label: t('Skills'), items: (plugin.skills ?? []).map(skill => ({
      name: skill.interface?.displayName || skill.name,
      description: skill.interface?.shortDescription || skill.shortDescription || skill.description,
    })) },
    { label: t('Apps'), items: [...(plugin.apps ?? []), ...(plugin.appTemplates ?? [])] },
    { label: t('MCP servers'), items: (plugin.mcpServers ?? []).map(name => ({ name, description: null })) },
    { label: t('Hooks'), items: (plugin.hooks ?? []).map(hook => ({ name: hook.eventName, description: null })) },
    { label: t('Scheduled'), items: (plugin.scheduledTasks ?? []).map(task => ({ name: task.name, description: null })) },
  ]
  return sections.filter(section => section.items.length)
})

async function loadDirectory(forceRefetch = false): Promise<void> {
  const request = ++directoryRequest
  loading.value = true
  try {
    const result = await listPlugins(props.cwd, forceRefetch)
    if (request === directoryRequest) directory.value = result
  } catch (error) {
    if (request === directoryRequest) directory.value = { plugins: [], errors: [String(error)] }
  } finally {
    if (request === directoryRequest) loading.value = false
  }
}

async function loadDetail(plugin: PluginEntry): Promise<void> {
  const request = ++detailRequest
  detail.value = null
  detailError.value = ''
  detailLoading.value = true
  try {
    const result = await readPlugin(plugin)
    if (request === detailRequest) detail.value = result
  } catch (error) {
    if (request === detailRequest) detailError.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (request === detailRequest) detailLoading.value = false
  }
}

function openPlugin(plugin: PluginEntry, event: MouseEvent): void {
  previousButton = event.currentTarget as HTMLButtonElement
  selected.value = plugin
  void loadDetail(plugin)
  void nextTick(() => back.value?.focus({ preventScroll: true }))
}

function goBack(): void {
  detailRequest++
  selected.value = null
  void nextTick(() => previousButton?.focus({ preventScroll: true }))
}

watch(() => props.cwd, () => {
  selected.value = null
  directory.value = { plugins: [], errors: [] }
  void loadDirectory()
}, { immediate: true })

onMounted(() => {
  if (window.matchMedia('(pointer: fine)').matches) search.value?.focus()
})
</script>

<style scoped>
.plugins-hub {
  min-height: 0;
  flex: 1;
  overflow: auto;
  color: var(--codex-text);
}

.plugins-content {
  container-type: inline-size;
  width: min(100%, 980px);
  margin: 0 auto;
  padding: 1rem 1.5rem 2.5rem;
}

.plugins-toolbar {
  display: flex;
  align-items: center;
  gap: .75rem;
  margin-bottom: 1.5rem;
}

.plugins-search {
  display: flex;
  align-items: center;
  gap: .5rem;
  min-width: 0;
  flex: 1;
  height: 2.25rem;
  padding: 0 .75rem;
  border-radius: .625rem;
  background: var(--codex-subtle-surface);
  color: var(--codex-muted-text);
}

.plugins-search svg { width: 1rem; height: 1rem; flex: none; }
.plugins-search input { min-width: 0; width: 100%; border: 0; outline: 0; background: transparent; color: var(--codex-text); font: inherit; }
.plugins-search input::placeholder { color: var(--codex-muted-text); }
.plugins-search:focus-within { box-shadow: inset 0 0 0 1px var(--codex-focus-ring); }
.plugins-hub button:focus-visible { outline: 2px solid var(--codex-focus-ring); outline-offset: 1px; }
.plugins-hub button:disabled { opacity: .5; cursor: default; }

.plugins-filter { display: flex; align-items: center; gap: .25rem; }
.plugins-filter button,
.plugins-toolbar > button,
.plugins-error button,
.plugin-back {
  border: 0;
  border-radius: .5rem;
  background: transparent;
  color: var(--codex-muted-text);
  cursor: pointer;
  font: inherit;
}

.plugins-filter button { padding: .4rem .6rem; font-size: .8125rem; }
.plugins-filter button[aria-pressed="true"] { background: var(--codex-selected-surface); color: var(--codex-text); }
.plugins-toolbar > button { display: grid; width: 2.25rem; height: 2.25rem; place-items: center; }
.plugins-toolbar > button:hover:not(:disabled), .plugins-filter button:hover { background: var(--codex-control-hover); color: var(--codex-text); }
.plugins-toolbar > button svg { width: 1rem; height: 1rem; }

.plugins-grid { display: grid; grid-template-columns: minmax(0, 1fr); gap: .5rem 1.5rem; }
@container (min-width: 581px) {
  .plugins-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.plugin-row {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: .75rem;
  width: 100%;
  padding: .5rem;
  border: 0;
  border-radius: .75rem;
  background: transparent;
  color: inherit;
  text-align: start;
  cursor: pointer;
}
.plugin-row:hover, .plugin-row:focus-visible { background: var(--codex-control-hover); }
.plugin-row.is-disabled { opacity: .6; }
.plugin-logo { display: grid; width: 2.25rem; height: 2.25rem; flex: none; place-items: center; overflow: hidden; border-radius: .5rem; background: var(--codex-subtle-surface); color: var(--codex-muted-text); font-size: 1rem; font-weight: 600; }
img.plugin-logo { object-fit: contain; background: transparent; }
.plugin-copy { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: .125rem; }
.plugin-copy strong, .plugin-copy > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.plugin-copy strong { font-size: var(--codex-ui-font-size); font-weight: 500; }
.plugin-copy > span { color: var(--codex-muted-text); font-size: var(--codex-text-sm); line-height: 1.625; }
.plugin-status { display: inline-flex; flex: none; align-items: center; gap: .25rem; color: var(--codex-muted-text); font-size: var(--codex-text-sm); white-space: nowrap; }
.plugin-status svg { width: .8rem; height: .8rem; }

.plugin-skeleton { pointer-events: none; }
.plugin-skeleton .plugin-logo, .plugin-skeleton .plugin-copy { background: var(--codex-subtle-surface); }
.plugin-skeleton .plugin-copy { height: 2rem; border-radius: .5rem; }
@media (prefers-reduced-motion: no-preference) {
  .plugin-skeleton { animation: plugin-pulse 1.2s ease-in-out infinite alternate; }
}
@keyframes plugin-pulse { from { opacity: .45; } to { opacity: .9; } }
.plugins-empty { display: grid; min-height: 18rem; place-items: center; align-content: center; gap: .75rem; color: var(--codex-muted-text); text-align: center; }
.plugins-empty svg { width: 4.2rem; height: 3rem; }
.plugins-empty p { margin: 0; }
.plugins-error { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; padding-block: .75rem; border-bottom: 1px solid var(--codex-border); color: var(--codex-muted-text); font-size: .8125rem; }
.plugins-error details { min-width: 0; }
.plugins-error summary { color: var(--codex-text); cursor: pointer; }
.plugins-error p { margin: .35rem 0 0; overflow-wrap: anywhere; }
.plugins-error button { color: var(--codex-text); text-decoration: underline; text-underline-offset: .15em; }

.plugin-detail { max-width: 760px; overflow-wrap: anywhere; }
.plugin-back { display: inline-flex; align-items: center; gap: .4rem; padding: .25rem 0; margin-bottom: 1.5rem; color: var(--codex-muted-text); }
.plugin-back:hover { color: var(--codex-text); }
.plugin-back svg { width: 1rem; height: 1rem; }
.plugin-heading { display: flex; align-items: flex-start; gap: .875rem; margin-bottom: 1.5rem; }
.plugin-heading .plugin-logo { width: 3rem; height: 3rem; }
.plugin-heading h2 { margin: 0; font-size: 1.25rem; font-weight: 650; }
.plugin-heading p { margin: .25rem 0 .5rem; color: var(--codex-muted-text); font-size: .8125rem; }
.plugin-description { margin: 0 0 2rem; color: var(--codex-text); line-height: 1.65; white-space: pre-wrap; }
.plugin-detail section { margin-top: 2rem; }
.plugin-detail h3 { margin: 0 0 .5rem; font-size: .875rem; font-weight: 650; }
.plugin-item { padding: .5rem 0; border-top: 1px solid var(--codex-border); }
.plugin-item strong, .plugin-item dt { font-size: .8125rem; font-weight: 600; }
.plugin-item p, .plugin-item dd { margin: .15rem 0 0; color: var(--codex-muted-text); font-size: .8125rem; line-height: 1.5; }
.plugin-item dd { margin: 0; text-align: end; }
.plugin-detail dl { margin: 0; }
.plugin-detail dl .plugin-item { display: flex; justify-content: space-between; gap: 1rem; }

@media (max-width: 680px) {
  .plugins-content { padding: .75rem 1rem 2rem; }
}
@container (max-width: 430px) {
  .plugins-toolbar { flex-wrap: wrap; gap: .5rem; margin-bottom: 1rem; }
  .plugins-search { order: 0; flex-basis: 100%; }
  .plugins-filter { order: 1; }
  .plugins-toolbar > button { order: 2; margin-left: auto; }
}
</style>
