<template>
  <p v-if="error && !initialGoal && !budgetGoal && !readOnly" class="thread-goal-error" role="alert">{{ error }}</p>
  <div v-if="goal && goal.status !== 'complete'" class="thread-goal-row" :class="{ 'is-read-only': readOnly }" data-thread-goal-row>
    <button class="thread-goal-main" type="button" :data-tooltip="readOnly || initialGoal ? undefined : goal.objective" :disabled="busy || readOnly" @click="openEditor">
      <IconCodexGoal class="thread-goal-status-icon" />
      <span class="thread-goal-title">
        <span class="thread-goal-status">{{ statusLabel }}</span>
        <span class="thread-goal-progress">
          <span v-if="!readOnly" class="thread-goal-objective">{{ goal.objective }}</span>
          <span aria-hidden="true">•</span>
          <span class="thread-goal-metric" data-goal-time>{{ metric }}</span>
        </span>
      </span>
    </button>
    <div v-if="readOnly" class="thread-goal-objective" tabindex="0">{{ goal.objective }}</div>
    <div v-else class="thread-goal-actions">
      <button type="button" class="thread-goal-action" :aria-label="t('Clear goal')" :data-tooltip="t('Clear goal')" :disabled="busy" @click="emit('clear')">
        <IconCodexTrash aria-hidden="true" />
      </button>
      <button ref="goalToggleRef" type="button" class="thread-goal-action" :aria-label="toggleLabel" :data-tooltip="budgetGoal ? undefined : toggleLabel" :disabled="busy"
        :aria-haspopup="goal.status === 'budgetLimited' ? 'dialog' : undefined" :aria-expanded="goal.status === 'budgetLimited' ? !!budgetGoal : undefined" @click="toggleGoal">
        <svg v-if="canPauseGoal" viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="7.3" stroke="currentColor" stroke-width="1.35"/><path d="M8 7v6M12 7v6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
        <svg v-else viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="7.3" stroke="currentColor" stroke-width="1.35"/><path d="m8.1 6.6 5.1 3.4-5.1 3.4V6.6Z" fill="currentColor"/></svg>
      </button>
      <button type="button" class="thread-goal-action" :aria-label="t('Edit goal')" :data-tooltip="t('Edit goal')" :disabled="busy" @click="openEditor">
        <IconCodexPencil aria-hidden="true" />
      </button>
    </div>
    <OverlayTransition kind="menu">
      <form
        v-if="budgetGoal && goal.status === 'budgetLimited' && !readOnly"
        ref="budgetResumeRef"
        class="thread-goal-budget-resume"
        :style="floatingStyles"
        role="dialog"
        :aria-label="t('Adjust goal budget')"
        :aria-busy="busy"
        @keydown="onBudgetKeydown"
        @submit.prevent="confirmBudgetResume('increase')"
      >
        <div class="thread-goal-budget-summary">
          <strong>{{ t('Goal budget reached') }}</strong>
          <span v-if="busy" role="status">{{ t('Saving…') }}</span>
        </div>
        <p v-if="goal.tokenBudget !== null">{{ t('Used {used} of {budget} tokens', { used: formatTokens(goal.tokensUsed), budget: formatTokens(goal.tokenBudget) }) }}</p>
        <p v-else>{{ t('Used {used} tokens', { used: formatTokens(goal.tokensUsed) }) }}</p>
        <p v-if="turnRunning" class="thread-goal-budget-note" role="status">{{ t('This turn will keep running. Codex will continue the goal after it finishes.') }}</p>
        <label v-if="budgetMinimum !== null" class="thread-goal-budget-increase">
          {{ t('New token budget') }}
          <input
            ref="budgetInputRef"
            v-model="budgetDraft"
            type="text"
            inputmode="numeric"
            autocomplete="off"
            :placeholder="t('At least {minimum}', { minimum: formatTokens(budgetMinimum) })"
            :aria-invalid="invalidBudget"
            :aria-describedby="error || invalidBudget ? budgetHintId : undefined"
            :readonly="busy"
          />
        </label>
        <p v-if="error" :id="budgetHintId" class="thread-goal-error" role="alert">{{ error }}</p>
        <p v-else-if="invalidBudget && budgetMinimum !== null" :id="budgetHintId" class="thread-goal-budget-minimum" role="status">
          {{ t('Enter a whole number of at least {minimum}.', { minimum: formatTokens(budgetMinimum) }) }}
        </p>
        <div class="thread-goal-budget-actions">
          <button type="button" class="thread-goal-budget-cancel" :disabled="busy" @click="cancelBudgetResume()">{{ t('Cancel') }}</button>
          <button type="button" class="thread-goal-budget-remove" :disabled="busy" @click="confirmBudgetResume('remove')">{{ t('Remove limit and resume') }}</button>
          <button v-if="budgetMinimum !== null" type="submit" class="thread-goal-budget-confirm" :disabled="busy || budgetIncrease === null">{{ t('Resume with new budget') }}</button>
        </div>
      </form>
    </OverlayTransition>
  </div>
  <OverlayTransition :kind="replacement ? 'dialog' : 'detail'">
    <FloatingDetailDialog
      v-if="initialGoal && !readOnly"
      :aria-label="editorTitle"
      :style="replacement ? { '--detail-width': '28rem', '--detail-height': 'fit-content', inset: '0', margin: 'auto' } : undefined"
      @close="closeEditor"
      @keydown="onEditorKeydown"
    >
      <form class="thread-goal-dialog" :class="{ 'is-confirmation': replacement }" @submit.prevent="saveEditor">
        <header class="thread-goal-dialog-heading">
          <h2>{{ editorTitle }}</h2>
          <template v-if="!replacement">
            <button type="button" class="thread-goal-dialog-revert" :disabled="busy || draft === initialGoal.objective" @click="revertEditor">{{ t('Revert') }}</button>
            <button type="submit" class="thread-goal-dialog-save" :disabled="!canSave">{{ t('Save') }}</button>
            <button type="button" class="thread-goal-dialog-close" :aria-label="t('Close')" :disabled="busy" @click="closeEditor">
              <IconCodexX aria-hidden="true" />
            </button>
          </template>
        </header>
        <template v-if="replacement">
          <p>{{ t('This will keep the chat but replace the saved goal with your current composer text.') }}</p>
          <div class="thread-goal-replacement">{{ replacement }}</div>
        </template>
        <textarea v-else ref="editorRef" v-model="draft" autofocus :readonly="busy" :aria-label="t('Goal')" />
        <p v-if="initialGoal.status === 'active'" class="thread-goal-dialog-note">{{ t('If this chat needs to be reloaded, the current goal will be paused before it is replaced.') }}</p>
        <p v-if="validationError || error" class="thread-goal-error" role="alert">{{ validationError || error }}</p>
        <div v-if="replacement" class="thread-goal-dialog-actions">
          <button type="button" class="thread-goal-dialog-cancel" autofocus :disabled="busy" @click="closeEditor">{{ t('Cancel') }}</button>
          <button type="submit" class="thread-goal-dialog-save" :disabled="!canSave">{{ t('Replace goal') }}</button>
        </div>
      </form>
    </FloatingDetailDialog>
  </OverlayTransition>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { goalBudgetResumeMinimum, goalObjectiveError, type ThreadGoal, type ThreadGoalEdit } from '../../api/threadGoal'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import { isImeComposingKeydown } from '../../utils/keyboard'
import { detectShortcutPlatform } from '../../utils/shortcuts'
import IconCodexGoal from '../icons/codex/IconCodexGoal.vue'
import { IconCodexPencil, IconCodexTrash, IconCodexX } from '../icons/codex'
import FloatingDetailDialog from './FloatingDetailDialog.vue'
import { parseGoalBudgetIncrease } from './goalBudgetResume'
import { useComposerPopover } from './useComposerPopover'

const props = defineProps<{
  goal?: ThreadGoal | null
  busy?: boolean
  retryPending?: boolean
  readOnly?: boolean
  turnRunning?: boolean
  error?: string
  replacement?: string
}>()
const emit = defineEmits<{
  toggle: [status: 'paused' | 'active']
  clear: []
  edit: [objective: string, saved: () => void, edit: ThreadGoalEdit]
  'resume-budget': [tokenBudget: number | null, saved: () => void, expected: ThreadGoal]
  close: []
}>()
const { t } = useUiLanguage()
const now = ref(Date.now())
const initialGoal = ref<ThreadGoal | null>(null)
const draft = ref('')
const editorRef = ref<HTMLTextAreaElement | null>(null)
const budgetDraft = ref('')
const budgetGoal = ref<ThreadGoal | null>(null)
const budgetResumeRef = ref<HTMLElement | null>(null)
const goalToggleRef = ref<HTMLButtonElement | null>(null)
const budgetInputRef = ref<HTMLInputElement | null>(null)
const budgetHintId = useId()
const { floatingStyles } = useComposerPopover(goalToggleRef, budgetResumeRef, 'top-end', false)
const editorTitle = computed(() => t(props.replacement ? 'Replace current goal?' : 'Edit goal'))
const validationError = computed(() => draft.value.trim() ? t(goalObjectiveError(draft.value)) : '')
const canSave = computed(() => !!initialGoal.value && !props.busy && !props.readOnly && !validationError.value && !!draft.value.trim()
  && draft.value.trim() !== initialGoal.value.objective.trim())
let timer: ReturnType<typeof setInterval> | undefined

const canPauseGoal = computed(() => props.goal?.status === 'active' || (props.goal?.status === 'blocked' && props.retryPending))
const statusLabel = computed(() => props.retryPending && canPauseGoal.value ? t('Waiting to retry') : t(({
  active: 'Pursuing goal', paused: 'Paused goal', blocked: 'Goal stalled',
  usageLimited: 'Goal usage limited', budgetLimited: 'Goal limited', complete: 'Goal achieved',
} as Record<ThreadGoal['status'], string>)[props.goal?.status ?? 'active']))
const toggleLabel = computed(() => t(props.goal?.status === 'budgetLimited' ? 'Adjust goal budget'
  : canPauseGoal.value ? 'Pause goal' : 'Resume goal'))
const budgetMinimum = computed(() => {
  const goal = props.goal
  if (goal?.status !== 'budgetLimited') return null
  const minimum = goalBudgetResumeMinimum(goal)
  return Number.isSafeInteger(minimum) ? minimum : null
})
const budgetIncrease = computed(() => budgetMinimum.value === null ? null : parseGoalBudgetIncrease(budgetDraft.value, budgetMinimum.value))
const invalidBudget = computed(() => !!budgetDraft.value.trim() && budgetIncrease.value === null)
const metric = computed(() => {
  const goal = props.goal
  if (!goal) return ''
  if ((goal.status === 'active' || goal.status === 'budgetLimited') && goal.tokenBudget !== null) {
    return `${compact(goal.tokensUsed)} / ${compact(goal.tokenBudget)}`
  }
  const elapsed = Math.max(0, goal.timeUsedSeconds * 1000
    + (goal.status === 'active' ? now.value - goal.updatedAt * 1000 : 0))
  return formatElapsed(elapsed)
})

function compact(value: number): string {
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value)
}
function formatElapsed(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}
function openEditor(): void {
  if (!props.goal || props.busy || props.readOnly) return
  cancelBudgetResume(false)
  initialGoal.value = props.goal
  draft.value = props.replacement || props.goal.objective
}
function toggleGoal(): void {
  if (props.busy || props.readOnly || !props.goal) return
  if (props.goal.status !== 'budgetLimited') {
    emit('toggle', canPauseGoal.value ? 'paused' : 'active')
    return
  }
  if (budgetGoal.value) {
    cancelBudgetResume()
    return
  }
  budgetDraft.value = ''
  budgetGoal.value = { ...props.goal }
  void nextTick(() => budgetInputRef.value?.focus({ preventScroll: true }))
}
function cancelBudgetResume(restoreFocus = true): void {
  budgetGoal.value = null
  if (restoreFocus) void nextTick(() => goalToggleRef.value?.focus({ preventScroll: true }))
}
function confirmBudgetResume(action: 'increase' | 'remove'): void {
  const expected = budgetGoal.value
  if (!expected || props.goal?.status !== 'budgetLimited' || props.busy || props.readOnly) return
  const tokenBudget = action === 'increase' ? budgetIncrease.value : null
  if (action === 'increase' && tokenBudget === null) return
  emit('resume-budget', tokenBudget, () => cancelBudgetResume(), expected)
}
function onBudgetKeydown(event: KeyboardEvent): void {
  if (isImeComposingKeydown(event)) return
  if (event.key === 'Enter' && event.repeat) event.preventDefault()
  if (event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  if (!props.busy) cancelBudgetResume()
}
function formatTokens(value: number): string {
  return new Intl.NumberFormat().format(value)
}
function revertEditor(): void {
  if (!initialGoal.value || props.busy || props.readOnly) return
  draft.value = initialGoal.value.objective
  editorRef.value?.focus()
}
function closeEditor(): void {
  if (props.busy) return
  initialGoal.value = null
  emit('close')
}
function saveEditor(): void {
  if (!canSave.value) return
  emit('edit', draft.value.trim(), closeEditor, {
    expected: initialGoal.value,
    onPaused: (goal) => { initialGoal.value = goal },
  })
}
function onEditorKeydown(event: KeyboardEvent): void {
  if (isImeComposingKeydown(event)) return
  const primaryModifier = detectShortcutPlatform() === 'mac' ? event.metaKey : event.ctrlKey
  if (!primaryModifier || event.altKey || event.shiftKey) return
  if (event.key !== 'Enter' && (props.replacement || event.key.toLowerCase() !== 's')) return
  event.preventDefault()
  event.stopPropagation()
  if (!event.repeat) saveEditor()
}
onMounted(() => { timer = window.setInterval(() => { if (props.goal?.status === 'active') now.value = Date.now() }, 1000) })
watch(() => props.replacement, (replacement) => {
  if (replacement) openEditor()
  else initialGoal.value = null
}, { immediate: true })
watch(() => props.readOnly, (readOnly) => {
  if (!readOnly) return
  initialGoal.value = null
  cancelBudgetResume(false)
  emit('close')
})
// Usage updates are live validation inputs; only a changed goal invalidates the draft.
watch([
  () => props.goal?.threadId, () => props.goal?.createdAt, () => props.goal?.objective,
  () => props.goal?.status, () => props.goal?.tokenBudget,
], () => cancelBudgetResume(false))
watch(() => props.busy, (busy) => {
  if (busy || !budgetGoal.value || !props.error) return
  if (document.activeElement === document.body || budgetResumeRef.value?.contains(document.activeElement)) {
    void nextTick(() => budgetInputRef.value?.focus({ preventScroll: true }))
  }
})
watch(budgetGoal, (open, _previous, onCleanup) => {
  if (!open) return
  const outside = (event: Event) => {
    const target = event.target
    if (props.busy || !(target instanceof Node) || budgetResumeRef.value?.contains(target) || goalToggleRef.value?.contains(target)) return
    cancelBudgetResume(false)
  }
  document.addEventListener('pointerdown', outside)
  document.addEventListener('focusin', outside)
  onCleanup(() => {
    document.removeEventListener('pointerdown', outside)
    document.removeEventListener('focusin', outside)
  })
})
onBeforeUnmount(() => { if (timer !== undefined) clearInterval(timer) })
</script>

<style scoped>
@reference "tailwindcss";
.thread-goal-row {
  @apply mx-auto flex min-w-0 items-center gap-2 px-[13px];
  container-type: inline-size;
  width: var(--composer-rail-width);
  padding-block: 7px calc(3px + var(--composer-rail-overlap));
  margin-bottom: calc(-1 * (var(--composer-rail-overlap) + var(--composer-stack-gap)));
  border-radius: var(--codex-radius-2xl) var(--codex-radius-2xl) 0 0;
  background: var(--codex-subtle-surface);
  color: var(--codex-muted-text);
  font-size: var(--codex-chat-font-size);
}

.thread-goal-row.is-read-only {
  @apply flex-col items-stretch gap-0;
  padding-bottom: 7px;
  margin-bottom: 0;
  border-radius: var(--codex-radius-2xl);
}

.thread-goal-main { @apply inline-flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-lg border-0 bg-transparent p-0 text-start; color: inherit; }
.thread-goal-main:hover:not(:disabled) { color: var(--codex-text); }
.thread-goal-main:disabled { cursor: default; }
.thread-goal-status-icon { @apply size-4 shrink-0; color: var(--codex-muted-text); }
.thread-goal-title { @apply flex min-w-0 items-center gap-1; line-height: 22px; }
.thread-goal-status { @apply shrink-0; color: var(--codex-text); }
.thread-goal-progress { @apply flex min-w-0 items-center gap-1.5; }
.thread-goal-objective { @apply min-w-0 truncate; }
.thread-goal-metric { @apply shrink-0 whitespace-nowrap tabular-nums; }
.thread-goal-actions { @apply flex shrink-0 items-center gap-0; }
.thread-goal-budget-resume {
  @apply grid gap-2 overflow-auto overscroll-contain p-3 text-sm;
  --menu-offset: 0 3px;
  --composer-menu-max-height: 440px;
  width: 23rem;
  z-index: 100;
  border-radius: var(--codex-radius-2xl);
  color: var(--codex-text);
  background: var(--codex-popover-surface);
  box-shadow: 0 0 0 .5px var(--codex-border-heavy), 0 8px 16px -4px #0002;
  overflow-wrap: anywhere;
}
.thread-goal-budget-summary { @apply flex items-center justify-between gap-2; }
.thread-goal-budget-summary strong { @apply font-medium; }
.thread-goal-budget-resume p, .thread-goal-budget-summary span { @apply m-0 text-xs leading-5; color: var(--codex-muted-text); }
.thread-goal-budget-resume .thread-goal-error, .thread-goal-budget-resume .thread-goal-budget-minimum { color: var(--codex-danger, #d65252); }
.thread-goal-budget-increase { @apply flex min-w-0 items-center gap-3 py-1 text-xs; }
.thread-goal-budget-increase input {
  @apply h-8 min-w-0 flex-1 rounded-lg border px-2.5 text-sm tabular-nums;
  border-color: var(--codex-border-heavy);
  background: var(--codex-control-bg);
  color: var(--codex-text);
}
.thread-goal-budget-resume :focus-visible { outline: 2px solid var(--codex-focus-ring); outline-offset: 1px; }
.thread-goal-budget-increase input[aria-invalid='true'] { border-color: var(--codex-danger, #d65252); }
.thread-goal-budget-actions { @apply flex flex-wrap items-center justify-end gap-1; }
.thread-goal-budget-actions button { @apply min-h-8 cursor-pointer rounded-lg px-2.5 text-xs disabled:cursor-default disabled:opacity-45; }
.thread-goal-budget-actions button:hover:not(:disabled) { background: var(--codex-control-hover); }
.thread-goal-budget-actions .thread-goal-budget-confirm { background: var(--codex-primary); color: var(--codex-primary-fg); }
.thread-goal-budget-actions .thread-goal-budget-confirm:hover:not(:disabled) { background: var(--codex-primary-hover); }
.thread-goal-action { @apply inline-flex size-7 items-center justify-center rounded-lg border-0 bg-transparent p-1.5; color: var(--codex-muted-text); }
.thread-goal-action:hover:not(:disabled) { background: var(--codex-control-hover); color: var(--codex-text); }
.thread-goal-row :focus-visible { outline: 2px solid var(--codex-focus-ring); }
.thread-goal-action:disabled { opacity: .45; }
.thread-goal-action svg { @apply size-4; }

@container (max-width: 420px) {
  .thread-goal-main { @apply gap-1.5; }
  .thread-goal-title { @apply flex-col items-stretch gap-0; }
  .thread-goal-progress { @apply gap-1 text-xs; }
  .thread-goal-actions { @apply gap-0; }
}

.is-read-only .thread-goal-main { @apply min-h-6 flex-none; }
.is-read-only .thread-goal-title { @apply flex-row items-center gap-1; }
.is-read-only .thread-goal-objective {
  @apply ms-6 max-h-28 overflow-auto overscroll-contain text-clip whitespace-pre-wrap select-text;
  overflow-wrap: anywhere;
}

.thread-goal-error { @apply mx-auto my-1 w-full max-w-3xl text-sm break-words; color: var(--codex-danger, #d65252); }
.thread-goal-dialog { @apply flex min-h-0 grow flex-col overflow-auto overscroll-contain text-sm; }
.thread-goal-dialog-heading {
  @apply flex shrink-0 items-center gap-1 border-b p-2 ps-4;
  border-color: var(--codex-border);
}
.thread-goal-dialog h2 { @apply m-0 flex-1 truncate font-medium; }
.thread-goal-dialog textarea {
  @apply min-h-24 flex-1 resize-none overscroll-contain bg-transparent p-4 leading-relaxed outline-none;
  color: var(--codex-text);
  font-size: var(--codex-chat-font-size);
}
.thread-goal-dialog-note { @apply text-xs; color: var(--codex-muted-text); }
.thread-goal-dialog:not(.is-confirmation) p { @apply m-0 px-4 pb-3; }
.thread-goal-dialog button { @apply inline-flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-lg px-3 font-medium; }
.thread-goal-dialog button:disabled { @apply cursor-default opacity-45; }
.thread-goal-dialog button:focus-visible { outline: 2px solid var(--codex-focus-ring); }
.thread-goal-dialog .thread-goal-dialog-close { @apply w-8 p-0; color: var(--codex-muted-text); }
.thread-goal-dialog-close svg { @apply size-4; }
.thread-goal-dialog-close:hover:enabled,
.thread-goal-dialog-revert:hover:enabled,
.thread-goal-dialog-cancel:hover:enabled { background: var(--codex-control-hover); }
.thread-goal-dialog-save { background: var(--codex-primary); color: var(--codex-primary-fg); }
.thread-goal-dialog-save:hover:enabled { background: var(--codex-primary-hover); }

.thread-goal-dialog.is-confirmation { @apply gap-3 p-5; background: var(--codex-surface); }
.is-confirmation .thread-goal-dialog-heading { @apply border-0 p-0 text-base; }
.thread-goal-replacement {
  @apply max-h-40 shrink-0 overflow-auto overscroll-contain rounded-lg p-3 break-words whitespace-pre-wrap select-text;
  background: var(--codex-subtle-surface);
}
.thread-goal-dialog-actions { @apply flex justify-end gap-2; }
.thread-goal-dialog-cancel { @apply border; border-color: var(--codex-border-heavy); }
</style>
