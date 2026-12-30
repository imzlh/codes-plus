import { createApp, h, nextTick, ref } from 'vue'
import '../src/style.css'
import ExecutionSettingsPanel from '../src/components/content/ExecutionSettingsPanel.vue'
import WebSearchSettings from '../src/components/content/WebSearchSettings.vue'
import { rpcCall } from '../src/api/codexRpcClient'
const cwd = ref('/project-a')
const mounted = ref(true)
const updates = ref<Array<{ cwd: string; mode: string | null }>>([])
const panels = new URLSearchParams(location.search).get('panels') ?? 'both'
Object.assign(window, { settingsConfigFixture: {
  cwd: (value: string) => { cwd.value = value },
  show: (value: boolean) => { mounted.value = value },
  barrier: async () => { await rpcCall('mock/settings/barrier'); await nextTick() },
} })
createApp({ setup: () => () => h('main', { style: 'max-width:900px;margin:24px auto' }, [
  h('p', { id: 'settings-current-cwd' }, cwd.value),
  mounted.value && panels !== 'web' ? h(ExecutionSettingsPanel, { cwd: cwd.value }) : null,
  mounted.value && panels !== 'execution' ? h(WebSearchSettings, { cwd: cwd.value,
    onUpdated: (mode: string | null) => { updates.value.push({ cwd: cwd.value, mode }) },
  }) : null,
  h('output', { id: 'settings-updated' }, JSON.stringify(updates.value)),
]) }).mount('#app')
