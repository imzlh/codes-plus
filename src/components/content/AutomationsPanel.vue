<template>
  <section class="automations-panel" aria-labelledby="automations-panel-title">
    <div class="automations-panel-heading">
      <div>
        <h3 id="automations-panel-title">Automations</h3>
      <p>{{ t('Heartbeat prompts for conversations and scheduled work for projects.') }}</p>
      </div>
      <button type="button" class="automations-refresh" :disabled="loading" @click="reload">{{ loading ? 'Loading…' : 'Refresh' }}</button>
    </div>
    <div class="automations-scope" role="tablist" aria-label="Automation type">
      <button type="button" role="tab" :aria-selected="scope === 'thread'" :disabled="!threadId" :class="{ 'is-active': scope === 'thread' }" @click="scope = 'thread'; resetDraft()">{{ t('Conversation') }}</button>
      <button type="button" role="tab" :aria-selected="scope === 'project'" :disabled="!cwd" :class="{ 'is-active': scope === 'project' }" @click="scope = 'project'; resetDraft()">{{ t('Project') }}</button>
    </div>
    <p v-if="error" class="automations-error" role="alert">{{ error }}</p>
    <div v-if="!scopeTarget" class="automations-empty">{{ scope === 'thread' ? t('Open a conversation to manage its heartbeat prompts.') : t('Choose a project folder to manage project automations.') }}</div>
    <template v-else>
      <article v-for="automation in automations" :key="automation.id" class="automation-row">
        <div class="automation-row-main">
          <strong>{{ automation.name }}</strong>
          <span>{{ automation.instructions || automation.prompt || t('No instructions') }}</span>
          <small>{{ automation.schedule || t('Manual') }} · {{ t(automation.status === 'active' ? 'Active' : 'Paused') }}</small>
        </div>
        <div class="automation-row-actions">
          <button v-if="scope === 'thread' || scope === 'project'" type="button" :disabled="busyId === automation.id || automation.status === 'paused'" @click="run(automation)">{{ busyId === automation.id ? t('Running…') : t('Run now') }}</button>
          <button type="button" :disabled="busyId === automation.id" @click="edit(automation)">{{ t('Edit') }}</button>
          <button type="button" class="automation-danger" :disabled="busyId === automation.id" @click="remove(automation)">{{ t('Delete') }}</button>
        </div>
      </article>
      <form class="automation-create" @submit.prevent="save">
        <h4>{{ editingId ? t('Edit automation') : scope === 'thread' ? t('Add heartbeat prompt') : t('Add project automation') }}</h4>
        <input v-model="draftName" required maxlength="120" :placeholder="t('Automation name')" />
        <textarea v-model="draftInstructions" required rows="2" maxlength="100000" :placeholder="t('What should Codex check?')" />
        <label class="automation-field">
          <span>{{ scope === 'thread' ? t('Run cadence') : t('Schedule') }}</span>
          <input v-model="draftSchedule" maxlength="300" :placeholder="scope === 'thread' ? t('Leave blank for manual runs') : t('5-field cron, @daily, or @every 15m')" :aria-describedby="scope === 'project' ? 'automation-schedule-help' : undefined" />
          <small v-if="scope === 'project'" id="automation-schedule-help" class="automation-field-help">{{ t('5-field cron, @hourly, @daily, @weekly, @monthly, or @every 15m / 1h. Leave blank for manual runs.') }}</small>
        </label>
        <label class="automation-field">
          <span>{{ t('Status') }}</span>
          <select v-model="draftStatus"><option value="active">{{ t('Active') }}</option><option value="paused">{{ t('Paused') }}</option></select>
        </label>
        <div class="automation-form-actions">
          <button v-if="editingId" type="button" class="automation-secondary" @click="resetDraft">{{ t('Cancel') }}</button>
          <button type="submit" :disabled="saving || !draftName.trim() || !draftInstructions.trim()">{{ saving ? t('Saving…') : editingId ? t('Save changes') : t('Add automation') }}</button>
        </div>
      </form>
      <div v-if="automations.length === 0" class="automations-empty">{{ t('No automations yet. Add one below.') }}</div>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { deleteProjectAutomation, deleteThreadAutomation, listProjectAutomations, listThreadAutomations, runProjectAutomation, runThreadAutomation, saveProjectAutomation, saveThreadAutomation, type CodexAutomation } from '../../api/codexGateway'
import { useUiLanguage } from '../../composables/useUiLanguage'

type AutomationScope = 'thread' | 'project'

const props = withDefaults(defineProps<{
  threadId: string
  cwd: string
  initialScope?: AutomationScope
}>(), {
  initialScope: 'thread',
})
const { t } = useUiLanguage()

function resolveScope(preferred: AutomationScope, threadId: string, cwd: string): AutomationScope {
  if (preferred === 'thread' && threadId.trim()) return 'thread'
  if (preferred === 'project' && cwd.trim()) return 'project'
  if (threadId.trim()) return 'thread'
  return 'project'
}

const scope = ref<AutomationScope>(resolveScope(props.initialScope, props.threadId, props.cwd))
const threadAutomationsById = ref<Record<string, CodexAutomation[]>>({})
const projectAutomationsByCwd = ref<Record<string, CodexAutomation[]>>({})
const loading = ref(false)
const saving = ref(false)
const busyId = ref('')
const error = ref('')
const editingId = ref('')
const draftName = ref('')
const draftInstructions = ref('')
const draftSchedule = ref('')
const draftStatus = ref<'active' | 'paused'>('active')
const draftCwds = ref<string[]>([])
const scopeTarget = computed(() => scope.value === 'thread' ? props.threadId.trim() : props.cwd.trim())
const automations = computed(() => scope.value === 'thread'
  ? threadAutomationsById.value[props.threadId] ?? []
  : projectAutomationsByCwd.value[props.cwd] ?? [])

async function reload(): Promise<void> {
  if (!scopeTarget.value) return
  loading.value = true; error.value = ''
  try {
    if (props.threadId) threadAutomationsById.value = await listThreadAutomations()
    if (props.cwd) projectAutomationsByCwd.value = await listProjectAutomations()
  } catch (value) { error.value = value instanceof Error ? value.message : 'Failed to load automations' }
  finally { loading.value = false }
}
function resetDraft(): void {
  editingId.value = ''; draftName.value = ''; draftInstructions.value = ''; draftSchedule.value = ''; draftStatus.value = 'active'; draftCwds.value = []
}
function edit(automation: CodexAutomation): void {
  editingId.value = automation.id; draftName.value = automation.name; draftInstructions.value = automation.instructions || automation.prompt
  draftSchedule.value = automation.schedule; draftStatus.value = automation.status; draftCwds.value = [...automation.cwds]
}
async function save(): Promise<void> {
  if (!scopeTarget.value || saving.value) return
  saving.value = true; error.value = ''
  try {
    if (scope.value === 'thread') {
      await saveThreadAutomation({ id: editingId.value || undefined, threadId: props.threadId, name: draftName.value.trim(), instructions: draftInstructions.value.trim(), schedule: draftSchedule.value.trim(), status: draftStatus.value })
    } else {
      const cwds = Array.from(new Set([...(draftCwds.value.length ? draftCwds.value : [props.cwd]), props.cwd].map((value) => value.trim()).filter(Boolean)))
      await saveProjectAutomation({ id: editingId.value || undefined, cwd: props.cwd, cwds, name: draftName.value.trim(), instructions: draftInstructions.value.trim(), prompt: draftInstructions.value.trim(), schedule: draftSchedule.value.trim(), status: draftStatus.value })
    }
    resetDraft(); await reload()
  } catch (value) { error.value = value instanceof Error ? value.message : 'Failed to save automation' }
  finally { saving.value = false }
}
async function run(automation: CodexAutomation): Promise<void> {
  if (scope.value === 'thread' && !props.threadId) return
  if (scope.value === 'project' && !props.cwd) return
  busyId.value = automation.id; error.value = ''
  try {
    if (scope.value === 'thread') await runThreadAutomation(props.threadId, automation.id)
    else await runProjectAutomation(props.cwd, automation.id)
  }
  catch (value) { error.value = value instanceof Error ? value.message : 'Failed to run automation' }
  finally { busyId.value = '' }
}
async function remove(automation: CodexAutomation): Promise<void> {
  if (!window.confirm(`Delete automation “${automation.name}”?`)) return
  busyId.value = automation.id; error.value = ''
  try {
    if (scope.value === 'thread') await deleteThreadAutomation(props.threadId, automation.id)
    else await deleteProjectAutomation(props.cwd, automation.id)
    if (editingId.value === automation.id) resetDraft()
    await reload()
  } catch (value) { error.value = value instanceof Error ? value.message : 'Failed to delete automation' }
  finally { busyId.value = '' }
}
watch(() => [props.threadId, props.cwd, props.initialScope] as const, ([threadId, cwd, initialScope], previous) => {
  const nextScope = resolveScope(initialScope, threadId, cwd)
  const targetChanged = !previous
    || previous[0] !== threadId
    || previous[1] !== cwd
    || previous[2] !== initialScope
  if (scope.value !== nextScope) scope.value = nextScope
  if (targetChanged) {
    resetDraft()
  }
})

watch(() => [props.threadId, props.cwd, scope.value] as const, () => { void reload() }, { immediate: true })
</script>

<style scoped>
.automations-panel { padding: 1.25rem 1.5rem; border-top: 1px solid var(--codex-border); }
.automations-panel-heading, .automation-row, .automation-row-actions, .automation-form-actions { display: flex; align-items: center; gap: .75rem; }
.automations-panel-heading { justify-content: space-between; }
.automations-panel h3 { margin: 0; font-size: .9rem; }
.automations-panel p { margin: .25rem 0 0; color: var(--codex-muted-text); font-size: .75rem; }
.automations-refresh, .automations-scope button, .automation-row-actions button, .automation-create button, .automation-field input, .automation-field select, .automation-create > input, .automation-create textarea { border: 1px solid var(--codex-border-heavy); border-radius: .5rem; padding: .4rem .6rem; background: var(--codex-control-bg); color: var(--codex-text); font: inherit; font-size: .75rem; }
.automations-refresh, .automations-scope button, .automation-row-actions button, .automation-create button { cursor: pointer; }
.automations-scope { display: flex; gap: .25rem; margin: .8rem 0 .3rem; padding: .2rem; width: fit-content; border-radius: .65rem; background: var(--codex-control-bg); }
.automations-scope button { border-color: transparent; background: transparent; } .automations-scope button.is-active { border-color: var(--codex-border); background: var(--codex-panel-surface); }
.automation-row { justify-content: space-between; padding: .7rem 0; border-bottom: 1px solid var(--codex-border); }
.automation-row-main { display: grid; min-width: 0; gap: .15rem; }
.automation-row-main span, .automation-row-main small { color: var(--codex-muted-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.automation-row-main span { font-size: .75rem; } .automation-row-main small { font-size: .68rem; }
.automation-danger { color: #b91c1c !important; }
.automation-create { display: grid; gap: .55rem; padding-top: .8rem; } .automation-create h4 { margin: 0; font-size: .8rem; font-weight: 600; }
.automation-field { display: flex; align-items: center; gap: .75rem; color: var(--codex-muted-text); font-size: .72rem; } .automation-field span { width: 5rem; flex: 0 0 auto; } .automation-field input, .automation-field select { flex: 1; min-width: 0; }
.automation-create > input, .automation-create textarea { width: 100%; } .automation-create textarea { resize: vertical; }
.automations-error { color: #b91c1c !important; } .automations-empty { padding: .8rem 0; color: var(--codex-muted-text); font-size: .75rem; }
.automation-form-actions { justify-content: flex-end; } .automation-secondary { border-color: transparent !important; background: transparent !important; }
@media (max-width: 680px) { .automations-panel { padding-inline: 1rem; } .automation-row { align-items: flex-start; flex-direction: column; } .automation-row-actions { flex-wrap: wrap; } }
</style>
