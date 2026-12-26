<template>
  <button
    ref="trigger"
    class="thread-composer-model-summary-trigger"
    type="button"
    :disabled="disabled"
    :aria-label="[t('Select model'), currentModelLabel, reasoningEffortLabel(effort), fast ? t('Fast mode') : ''].filter(Boolean).join(', ')"
    :data-tooltip="isOpen ? undefined : currentModelLabel"
    :aria-expanded="isOpen"
    :aria-controls="isOpen ? menuId : undefined"
    aria-haspopup="dialog"
    @click="isOpen ? close() : open()"
    @keydown.down.prevent="open()"
  >
    <IconCodexLightningBolt v-if="fast" class="speed-icon" aria-hidden="true" />
    <span class="trigger-model">{{ compactLabel(currentModelLabel) }}</span>
    <span v-if="effort" class="trigger-effort">{{ reasoningEffortLabel(effort) }}</span>
  </button>

  <OverlayTransition kind="menu">
    <div
      v-if="isOpen"
      :id="menuId"
      ref="menu"
      class="model-picker"
      :style="floatingStyles"
      role="dialog"
      :aria-label="t('Select model')"
      :data-model-picker-view="view"
      :data-side="placement.split('-')[0]"
      @keydown.stop="onKeydown"
    >
      <div v-if="view === 'reasoning'" class="power-panel" :data-effort="displayEffort">
        <div class="power-header">
          <button
            v-if="supportsFast"
            type="button"
            class="accessory speed-toggle"
            :aria-label="t('Fast mode')"
            :aria-pressed="fast"
            :aria-busy="isUpdatingSpeedMode"
            :aria-disabled="isUpdatingSpeedMode"
            :data-tooltip="isUpdatingSpeedMode ? t('Saving speed setting...') : t('Fast mode')"
            @click="!isUpdatingSpeedMode && emit('speed', fast ? 'standard' : 'fast')"
          >
            <IconCodexLightningBolt aria-hidden="true" />
          </button>
          <button
            type="button"
            class="view-toggle"
            data-model-picker-view-toggle
            :aria-label="t('Select model') + ': ' + currentModelLabel"
            :data-tooltip="currentModelLabel"
            @click="open('models')"
            @keydown.right.prevent="open('models')"
          >
            <span v-if="displayEffort" class="power-label" aria-live="polite">{{ reasoningEffortLabel(displayEffort) }}</span>
            <span class="power-model">
              <span>{{ holding ? t('Keep holding to enable') : compactLabel(currentModelLabel) }}</span>
              <IconCodexChevronRight v-if="!holding" aria-hidden="true" />
            </span>
          </button>
          <button
            v-if="hasSlider"
            type="button"
            class="accessory reset-effort"
            :aria-label="t('Reset reasoning effort to default')"
            :data-tooltip="t('Reset reasoning effort to default')"
            @click="commitEffort('')"
          >
            <IconCodexArrowRotateCcw aria-hidden="true" />
          </button>
        </div>
        <p v-if="displayEffort === 'ultra' || (persistentReminder && displayEffort === 'persistent')" class="power-reminder">
          {{ t('Consumes usage faster') }}
        </p>
        <div v-if="hasSlider" class="slider-row">
          <ComposerEffortSlider
            :key="selectedModel"
            :efforts="efforts"
            :selected="effort"
            :previous="previousEffort"
            :fast="fast"
            @preview="preview = $event"
            @holding="holding = $event"
            @commit="commitEffort"
            @confirm="close(true)"
          />
        </div>
      </div>
      <div v-else class="model-panel" :style="{ '--rows': Math.max(1, filtered.length) }">
        <div class="model-search">
          <button
            v-if="hasPowerPanel"
            class="accessory"
            type="button"
            :aria-label="t('Back to reasoning effort')"
            :data-tooltip="t('Back to reasoning effort')"
            @click="open('reasoning')"
          >
            <IconCodexArrowLeft aria-hidden="true" />
          </button>
          <IconCodexSearch v-else class="search-icon" aria-hidden="true" />
          <input
            ref="search"
            v-model="query"
            type="search"
            :placeholder="t('Search models...')"
            :aria-label="t('Search models...')"
            autocomplete="off"
            spellcheck="false"
          />
          <button v-if="query" class="accessory" type="button" :aria-label="t('Clear search')" @click="clearSearch">
            <IconCodexX aria-hidden="true" />
          </button>
        </div>
        <div ref="list" class="model-list" role="menu" data-model-picker-list :aria-label="t('Select model')">
          <button
            v-for="option in filtered"
            :key="option.value"
            class="model-option"
            role="menuitemradio"
            :aria-checked="option.value === selectedModel"
            :data-tooltip="option.label === option.value ? option.label : option.label + ' · ' + option.value"
            type="button"
            @click="selectModel(option.value)"
          >
            <span>{{ compactLabel(option.label) }}</span>
            <IconCodexCheckMd v-if="option.value === selectedModel" aria-hidden="true" />
          </button>
          <div v-if="!filtered.length" class="model-empty" role="status">
            {{ query.trim() ? t('No models match this filter.') : t('No models available') }}
          </div>
        </div>
      </div>
    </div>
  </OverlayTransition>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { t } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import { resolveDefaultReasoningEffort } from '../../reasoningEffort'
import type { SpeedMode, UiModelOption } from '../../types/codex'
import { isImeComposingKeydown } from '../../utils/keyboard'
import {
  IconCodexArrowLeft, IconCodexArrowRotateCcw, IconCodexCheckMd,
  IconCodexChevronRight, IconCodexLightningBolt, IconCodexSearch, IconCodexX,
} from '../icons/codex'
import ComposerEffortSlider from './ComposerEffortSlider.vue'
import { moveMenuIndex } from './modelMenuKeyboard'
import { filterModelMenuOptions, modelSupportsFastMode, reasoningEffortLabel } from './modelMenuOptions'
import { useComposerPopover } from './useComposerPopover'

const props = defineProps<{
  models: UiModelOption[]
  selectedModel: string
  selectedReasoningEffort: string
  selectedSpeedMode: SpeedMode
  isUpdatingSpeedMode?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{ model: [id: string]; effort: [value: string]; speed: [value: SpeedMode] }>()
type View = 'reasoning' | 'models'
const menuId = useId()
const trigger = ref<HTMLButtonElement | null>(null)
const menu = ref<HTMLElement | null>(null)
const search = ref<HTMLInputElement | null>(null)
const list = ref<HTMLElement | null>(null)
const { floatingStyles, placement } = useComposerPopover(trigger, menu, 'top-end', false)
const view = ref<View | null>(null)
const isOpen = computed(() => view.value !== null)
const query = ref('')
const preview = ref('')
const previousEffort = ref('')
const holding = ref(false)
const persistentReminder = ref(false)
let reminderTimer: ReturnType<typeof setTimeout> | undefined

function modelLabel(option: UiModelOption): string {
  const label = option.label.trim()
  if (label && label !== option.id) return label
  return option.id.replace(/^gpt/i, 'GPT').replace(/-mini\b/gi, '-Mini').replace(/-codex\b/gi, '-Codex')
}

function compactLabel(label: string): string {
  return label.replace(/^GPT-(?=\d)/i, '')
}

const current = computed(() => props.models.find(option => option.id === props.selectedModel))
const currentModelLabel = computed(() => current.value ? modelLabel(current.value) : props.selectedModel || t('Model'))
const options = computed(() => props.models.filter(option => option.isSelectable).map(option => ({
  value: option.id, label: modelLabel(option),
})))
const filtered = computed(() => filterModelMenuOptions(options.value, query.value))
const efforts = computed(() => current.value?.isSelectable ? current.value.reasoningEfforts : [])
const effort = computed(() => resolveDefaultReasoningEffort(efforts.value, props.selectedReasoningEffort || current.value?.defaultReasoningEffort))
const displayEffort = computed(() => preview.value || effort.value)
const hasSlider = computed(() => efforts.value.length > 1)
const supportsFast = computed(() => modelSupportsFastMode(current.value))
const fast = computed(() => supportsFast.value && props.selectedSpeedMode === 'fast')
const hasPowerPanel = computed(() => hasSlider.value || supportsFast.value)

function open(requested: View = 'reasoning') {
  if (props.disabled) return
  query.value = ''
  view.value = requested === 'reasoning' && hasPowerPanel.value ? 'reasoning' : 'models'
  void nextTick(() => {
    const target = search.value ?? menu.value?.querySelector<HTMLElement>('[data-reasoning-slider]')
      ?? menu.value?.querySelector<HTMLButtonElement>('.view-toggle')
    target?.focus({ preventScroll: true })
  })
}

function close(restoreFocus = false) {
  view.value = null
  query.value = ''
  if (restoreFocus) trigger.value?.focus({ preventScroll: true })
}

function clearSearch() {
  query.value = ''
  search.value?.focus({ preventScroll: true })
}

function revealModel() {
  const container = list.value
  if (!container) return
  const option = container.querySelector('.model-option:focus')
    ?? (query.value.trim() ? null : container.querySelector('[aria-checked="true"]'))
  if (!option) {
    container.scrollTop = 0
    return
  }
  const viewport = container.getBoundingClientRect()
  const row = option.getBoundingClientRect()
  if (row.top < viewport.top) container.scrollTop += Math.floor(row.top - viewport.top)
  else if (row.bottom > viewport.bottom) container.scrollTop += Math.ceil(row.bottom - viewport.bottom)
}

function selectModel(id: string) {
  if (id !== props.selectedModel) emit('model', id)
  // The parent resolves the new model's compatible effort before the slider opens.
  void nextTick(() => {
    if (hasPowerPanel.value) open('reasoning')
    else close(true)
  })
}

function commitEffort(value: string) {
  if (value === 'persistent') previousEffort.value = effort.value
  emit('effort', value)
  clearTimeout(reminderTimer)
  persistentReminder.value = value === 'persistent'
  if (persistentReminder.value) reminderTimer = setTimeout(() => { persistentReminder.value = false }, 2000)
}

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || isImeComposingKeydown(event)) return
  const key = event.key
  const editing = event.target === search.value
  if (key === 'Escape' || (!editing && key === 'ArrowLeft' && view.value === 'models')) {
    event.preventDefault()
    if (query.value && key === 'Escape') clearSearch()
    else if (view.value === 'models' && hasPowerPanel.value) open('reasoning')
    else close(true)
    return
  }
  if (editing && key === 'Enter') {
    event.preventDefault()
    const model = query.value.trim() ? filtered.value[0]?.value : props.selectedModel
    if (model) selectModel(model)
    return
  }
  if (editing && (key === 'Home' || key === 'End')) return
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Tab'].includes(key)) return
  event.preventDefault()
  const selector = key !== 'Tab' && view.value === 'models'
    ? 'input, [role="menuitemradio"]'
    : 'button:not(:disabled), input, [role="slider"]'
  const items = Array.from(menu.value?.querySelectorAll<HTMLElement>(selector) ?? [])
  const active = items.indexOf(document.activeElement as HTMLElement)
  const backwards = key === 'ArrowUp' || (key === 'Tab' && event.shiftKey)
  const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 : moveMenuIndex(active, backwards ? -1 : 1, items.length)
  items[next]?.focus({ preventScroll: view.value === 'models' })
  if (list.value?.contains(items[next])) revealModel()
}

function dismissOutside(event: Event) {
  const target = event.target
  if (!(target instanceof Node) || trigger.value?.contains(target) || menu.value?.contains(target)) return
  close()
}

watch(isOpen, (active, _, onCleanup) => {
  if (!active) return
  document.addEventListener('pointerdown', dismissOutside, true)
  document.addEventListener('focusin', dismissOutside, true)
  onCleanup(() => {
    document.removeEventListener('pointerdown', dismissOutside, true)
    document.removeEventListener('focusin', dismissOutside, true)
  })
})
watch([list, query, () => props.selectedModel, filtered], revealModel, { flush: 'post' })
watch(list, (container, _, onCleanup) => {
  if (!container || typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(revealModel)
  observer.observe(container)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })
watch(() => props.selectedModel, () => { previousEffort.value = '' })
watch(() => props.disabled, disabled => { if (disabled) close() })
watch(hasPowerPanel, available => { if (!available && view.value === 'reasoning') open('models') })
onBeforeUnmount(() => clearTimeout(reminderTimer))
defineExpose({ open, isOpen })
</script>

<style scoped>
.thread-composer-model-summary-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  min-width: 0;
  max-width: 256px;
  padding-inline: 8px;
  color: var(--codex-text);
  font-size: 13px;
  line-height: 20px;
  border-radius: 999px;
  cursor: pointer;
}
.thread-composer-model-summary-trigger:disabled { opacity: .5; cursor: not-allowed; }
.thread-composer-model-summary-trigger:is(:hover:not(:disabled), [aria-expanded="true"]) {
  background: var(--codex-control-hover);
}
.trigger-model, .trigger-effort, .power-model > span, .model-option > span {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.trigger-effort { flex: none; color: color-mix(in srgb, var(--codex-text) 58%, transparent); }
.speed-icon { flex: none; width: 14px; height: 14px; }

.model-picker {
  --power-color: light-dark(#004f99, #99ceff);
  z-index: 100;
  display: flex;
  flex-direction: column;
  width: 254px;
  max-height: min(320px, calc(100dvh - 24px));
  padding: 4px;
  overflow: hidden;
  color: var(--codex-text);
  background: color-mix(in srgb, var(--codex-popover-surface) 95%, transparent);
  backdrop-filter: blur(12px);
  border-radius: var(--codex-radius-2xl);
  box-shadow: 0 0 0 .5px var(--codex-border-heavy), 0 8px 16px -4px #0002;
}
.model-picker[data-side="top"] { --menu-offset: 0 3px; }
.model-picker button { cursor: pointer; }
.model-picker button:is(:hover, :focus-visible) {
  background: var(--codex-control-hover);
  outline: none;
}
.model-picker .accessory {
  display: grid;
  flex: none;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  color: var(--codex-muted-text);
}
.model-picker .accessory :deep(svg), .search-icon, .model-option svg {
  width: 16px;
  height: 16px;
  flex: none;
}
.power-panel { overflow-y: auto; }
.power-panel[data-effort="ultra"] { --power-color: #924ff7; }
.power-panel[data-effort="persistent"] { --power-color: light-dark(#532d8d, #be95fa); }
.power-header {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr) 32px;
  min-height: 36px;
  padding-block: 4px;
  justify-items: center;
}
.speed-toggle { grid-area: 1 / 1; }
.reset-effort { grid-area: 1 / 3; }
.model-picker .speed-toggle[aria-pressed="true"] { color: var(--power-color); }
.speed-toggle[aria-busy="true"] { opacity: .6; }
.view-toggle {
  grid-area: 1 / 2;
  display: flex;
  align-items: center;
  justify-content: center;
  max-width: 100%;
  flex-direction: column;
  overflow: hidden;
  border-radius: 6px;
  padding: 2px 6px;
}
.power-label { color: var(--power-color); font-size: 14px; font-weight: 500; line-height: 21px; }
.power-model {
  display: flex;
  align-items: center;
  max-width: 100%;
  gap: 2px;
  color: var(--codex-muted-text);
  font-size: 12px;
  line-height: 16px;
}
.power-model::before { content: ''; flex: 0 0 12px; }
.power-model svg { flex: none; width: 12px; height: 12px; }
.power-reminder {
  margin: 0 4px 4px;
  text-align: center;
  color: var(--codex-muted-text);
  font-size: 12px;
  line-height: 16px;
}
.slider-row { display: grid; align-items: center; min-height: 40px; padding-block: 4px; }

.model-panel {
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: 316px;
}
.model-search {
  display: flex;
  flex: none;
  align-items: center;
  height: 38px;
  gap: 4px;
  margin: 0 4px 4px;
  color: var(--codex-muted-text);
  border-bottom: 1px solid var(--codex-border);
}
.search-icon { margin-inline: 5px; }
.model-search input {
  flex: 1;
  min-width: 0;
  color: var(--codex-text);
  font-size: 13px;
  outline: none;
}
.model-search input::-webkit-search-cancel-button { display: none; }
.model-search input::placeholder { color: var(--codex-muted-text); }
.model-list { overflow-y: auto; overscroll-behavior: contain; }
.model-option, .model-empty {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 32px;
  padding: 6px 10px;
  font-size: 13px;
  line-height: 20px;
  border-radius: 8px;
}
.model-empty { color: var(--codex-muted-text); }
@media (prefers-reduced-motion: no-preference) {
  .model-picker { interpolate-size: allow-keywords; }
  .model-panel, .power-panel { animation: panel-in .15s cubic-bezier(.2,.8,.2,1); }
  .model-panel { --offset: 6px; }
  .power-panel { --offset: -6px; }
  @keyframes panel-in {
    from { opacity: .65; transform: translateX(var(--offset)); }
  }
}
@media (max-width: 768px) { .model-search input { font-size: 16px; } }
@container (max-width: 32rem) {
  .thread-composer-model-summary-trigger { padding-inline: 4px; gap: 4px; }
  .trigger-effort { flex: 0 1 auto; }
}
</style>
