<template>
  <div class="thread-composer-model-summary" role="group" :aria-label="t('Model and reasoning settings')">
    <button
      ref="modelTrigger"
      class="thread-composer-model-summary-trigger model-trigger"
      type="button"
      :disabled="disabled"
      :aria-label="t('Select model') + ': ' + currentModelLabel"
      :data-tooltip="isOpen ? undefined : currentModelLabel"
      :aria-expanded="!isSlashSubmenu && view === 'models'"
      :aria-controls="!isSlashSubmenu && isOpen ? menuId : undefined"
      aria-haspopup="dialog"
      @click="toggleView('models', modelTrigger)"
      @keydown="onTriggerKeydown($event, 'models', modelTrigger)"
    >
      <IconCodexLightningBolt v-if="fast" class="speed-icon" aria-hidden="true" />
      <span class="trigger-model">{{ compactLabel(currentModelLabel) }}</span>
    </button>
    <button
      v-if="hasPowerPanel"
      ref="effortTrigger"
      class="thread-composer-model-summary-trigger effort-trigger"
      type="button"
      :disabled="disabled"
      :aria-label="[t('Reasoning effort'), reasoningEffortLabel(effort), fast ? t('Fast mode') : ''].join(', ')"
      :data-tooltip="isOpen ? undefined : t('Reasoning effort')"
      :aria-expanded="!isSlashSubmenu && view === 'reasoning'"
      :aria-controls="!isSlashSubmenu && isOpen ? menuId : undefined"
      aria-haspopup="dialog"
      @click="toggleView('reasoning', effortTrigger)"
      @keydown="onTriggerKeydown($event, 'reasoning', effortTrigger)"
    >
      <span v-if="effort" class="trigger-effort">{{ reasoningEffortLabel(effort) }}</span>
      <span v-else class="effort-placeholder">{{ t('Reasoning effort') }}</span>
    </button>
  </div>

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
            @click="switchView('models')"
            @keydown="onViewToggleKeydown"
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
            @confirm="confirm"
          />
        </div>
      </div>
      <div v-else class="model-panel" :style="{ '--rows': Math.max(1, filtered.length) }">
        <div class="model-search">
          <button
            v-if="hasPowerPanel && !persistentOnly"
            class="accessory"
            type="button"
            :aria-label="t('Back to reasoning effort')"
            :data-tooltip="t('Back to reasoning effort')"
            @click="switchView('reasoning')"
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
            :data-model-id="option.value"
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
import type { Placement } from '@floating-ui/vue'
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
import { slashPickerKeyAction } from './slashSubmenu'

const props = defineProps<{
  models: UiModelOption[]
  selectedModel: string
  selectedReasoningEffort: string
  selectedSpeedMode: SpeedMode
  isUpdatingSpeedMode?: boolean
  disabled?: boolean
}>()
const emit = defineEmits<{
  model: [id: string]
  effort: [value: string]
  speed: [value: SpeedMode]
  parentDismiss: []
  parentReturn: []
  parentConfirm: []
}>()
type View = 'reasoning' | 'models'
const menuId = useId()
const modelTrigger = ref<HTMLButtonElement | null>(null)
const effortTrigger = ref<HTMLButtonElement | null>(null)
const menu = ref<HTMLElement | null>(null)
const popoverAnchor = ref<HTMLElement | null>(null)
const slashParentMenu = ref<HTMLElement | null>(null)
const isSlashSubmenu = computed(() => Boolean(slashParentMenu.value))
const popoverPlacement = computed<Placement>(() => isSlashSubmenu.value ? 'right-start' : 'top-end')
const persistentOnly = ref(false)
const search = ref<HTMLInputElement | null>(null)
const list = ref<HTMLElement | null>(null)
const { floatingStyles, placement } = useComposerPopover(popoverAnchor, menu, popoverPlacement, false)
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
const options = computed(() => props.models.filter(option => option.isSelectable
  && (!persistentOnly.value || option.reasoningEfforts.includes('persistent'))).map(option => ({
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

function open(requested: View = 'models', restoreTarget?: HTMLButtonElement | null) {
  if (props.disabled) return
  if (isSlashSubmenu.value) emit('parentDismiss')
  slashParentMenu.value = null
  persistentOnly.value = false
  popoverAnchor.value = restoreTarget ?? modelTrigger.value
  switchView(requested)
}

function openFromSlash(requested: View, restoreTarget: HTMLButtonElement, selectPersistentOnly = false): void {
  if (props.disabled) return
  popoverAnchor.value = restoreTarget
  persistentOnly.value = selectPersistentOnly
  slashParentMenu.value = restoreTarget.closest('.thread-composer-slash-menu')
  switchView(requested)
}

function toggleView(requested: View, restoreTarget: HTMLButtonElement | null) {
  if (!isSlashSubmenu.value && view.value === requested) close()
  else open(requested, restoreTarget)
}

function ignoresCommandKey(event: KeyboardEvent): boolean {
  return event.defaultPrevented || isImeComposingKeydown(event)
    || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey && event.key !== 'Tab'
    || event.key === 'Escape' && event.repeat
}

function onTriggerKeydown(event: KeyboardEvent, requested: View, restoreTarget: HTMLButtonElement | null): void {
  if (ignoresCommandKey(event) || props.disabled || event.key !== 'ArrowDown') return
  event.preventDefault()
  open(requested, restoreTarget)
}

function onViewToggleKeydown(event: KeyboardEvent): void {
  if (ignoresCommandKey(event) || event.key !== 'ArrowRight') return
  event.preventDefault()
  switchView('models')
}

function close(restoreFocus = false) {
  const anchor = popoverAnchor.value
  view.value = null
  query.value = ''
  popoverAnchor.value = null
  slashParentMenu.value = null
  persistentOnly.value = false
  if (restoreFocus) anchor?.focus({ preventScroll: true })
}

const TAB_STOP_SELECTOR = 'a[href], button, input, select, textarea, [tabindex], [contenteditable]:not([contenteditable="false"])'

/**
 * This popover is teleported to body, so the browser's native Tab order is
 * detached from the model/reasoning buttons that opened it. Continue from
 * that trigger instead of trapping focus in the nonmodal dialog.
 */
function focusComposerTabTarget(anchor: HTMLElement | null, backwards: boolean): void {
  if (!anchor?.isConnected) {
    close()
    return
  }

  const candidates = Array.from(document.querySelectorAll<HTMLElement>(TAB_STOP_SELECTOR)).filter((element) => {
    if (menu.value?.contains(element) || element.tabIndex < 0 || element.matches(':disabled')) return false
    if (element instanceof HTMLInputElement && element.type === 'hidden') return false
    if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false
    const style = window.getComputedStyle(element)
    return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0
  })

  let target: HTMLElement | undefined
  const anchorIndex = candidates.indexOf(anchor)
  if (anchorIndex >= 0 && candidates.length > 1) {
    const nextIndex = (anchorIndex + (backwards ? -1 : 1) + candidates.length) % candidates.length
    target = candidates[nextIndex]
  } else {
    // Slash-command rows use tabindex=-1. Locate the neighboring natural tab
    // stop by DOM position so closing a picker opened from /model returns to
    // the composer field instead of jumping to the end of document/body.
    for (const candidate of candidates) {
      const relation = anchor.compareDocumentPosition(candidate)
      if (!backwards && relation & Node.DOCUMENT_POSITION_FOLLOWING) {
        target = candidate
        break
      }
      if (backwards && relation & Node.DOCUMENT_POSITION_PRECEDING) target = candidate
    }
    if (!target && candidates.length) target = backwards ? candidates.at(-1) : candidates[0]
  }

  const returnToSlashMenu = Boolean(slashParentMenu.value && isSlashSubmenu.value)
  const returnAnchor = anchor
  close()
  if (returnToSlashMenu) emit('parentDismiss')
  void nextTick(() => {
    if (target?.isConnected) target.focus({ preventScroll: true })
    else if (returnAnchor.isConnected) returnAnchor.focus({ preventScroll: true })
  })
}

function confirm() {
  const fromSlash = isSlashSubmenu.value
  close(!fromSlash)
  if (fromSlash) emit('parentConfirm')
}

function switchView(requested: View): void {
  view.value = requested === 'reasoning' && hasPowerPanel.value ? 'reasoning' : 'models'
  query.value = ''
  void nextTick(() => {
    const target = search.value ?? menu.value?.querySelector<HTMLElement>('[data-reasoning-slider]')
      ?? menu.value?.querySelector<HTMLButtonElement>('.view-toggle')
    target?.focus({ preventScroll: true })
  })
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
  if (persistentOnly.value) emit('effort', 'persistent')
  confirm()
}

function commitEffort(value: string) {
  if (value === 'persistent') previousEffort.value = effort.value
  emit('effort', value)
  clearTimeout(reminderTimer)
  persistentReminder.value = value === 'persistent'
  if (persistentReminder.value) reminderTimer = setTimeout(() => { persistentReminder.value = false }, 2000)
  if (isSlashSubmenu.value) confirm()
}

function onKeydown(event: KeyboardEvent) {
  if (ignoresCommandKey(event)) return
  const key = event.key
  const editing = event.target === search.value
  if (isSlashSubmenu.value) {
    const slashAction = slashPickerKeyAction(key, editing, view.value ?? 'models', Boolean(query.value))
    if (slashAction === 'clear-search') {
      event.preventDefault()
      clearSearch()
      return
    }
    if (slashAction === 'return-to-parent') {
      event.preventDefault()
      returnToSlashParent()
      return
    }
    if (slashAction === 'switch-to-models') {
      event.preventDefault()
      switchView('models')
      return
    }
  }
  if (key === 'Escape' || (!editing && key === 'ArrowLeft' && view.value === 'models')) {
    event.preventDefault()
    if (query.value && key === 'Escape') clearSearch()
    else if (view.value === 'models' && hasPowerPanel.value) switchView('reasoning')
    else close(true)
    return
  }
  if (editing && key === 'Enter') {
    event.preventDefault()
    const model = query.value.trim() || persistentOnly.value ? filtered.value[0]?.value : props.selectedModel
    if (model) selectModel(model)
    return
  }
  if (key === 'Tab') {
    event.preventDefault()
    focusComposerTabTarget(popoverAnchor.value, event.shiftKey)
    return
  }
  if (editing && (key === 'Home' || key === 'End')) return
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return
  event.preventDefault()
  const selector = view.value === 'models'
    ? 'input, [role="menuitemradio"]'
    : 'button:not(:disabled), input, [role="slider"]'
  const items = Array.from(menu.value?.querySelectorAll<HTMLElement>(selector) ?? [])
  const active = items.indexOf(document.activeElement as HTMLElement)
  const backwards = key === 'ArrowUp'
  const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 : moveMenuIndex(active, backwards ? -1 : 1, items.length)
  items[next]?.focus({ preventScroll: view.value === 'models' })
  if (list.value?.contains(items[next])) revealModel()
}

function returnToSlashParent(): void {
  close(true)
  emit('parentReturn')
}

function dismissOutside(event: Event) {
  const target = event.target
  if (!isOpen.value || !(target instanceof Node) || menu.value?.contains(target)) return
  if (!isSlashSubmenu.value && (modelTrigger.value?.contains(target) || effortTrigger.value?.contains(target))) return
  if (slashParentMenu.value?.contains(target)) {
    close()
    emit('parentReturn')
    return
  }
  const dismissParent = isSlashSubmenu.value
  close()
  if (dismissParent) emit('parentDismiss')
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
watch(filtered, async (_options, _previous, onCleanup) => {
  const container = list.value
  const picker = menu.value
  const focused = document.activeElement
  if (view.value !== 'models' || !(focused instanceof HTMLButtonElement) || !container?.contains(focused)) return
  const rows = Array.from(container.querySelectorAll<HTMLButtonElement>('.model-option'))
  const index = rows.indexOf(focused)
  if (index < 0) return

  // Catalog refreshes can remove the keyed row holding keyboard focus. Only
  // repair that lost focus; retained rows, search selection and deliberate
  // moves outside this nonmodal picker belong to the user.
  let active = true
  onCleanup(() => { active = false })
  await nextTick()
  if (!active || view.value !== 'models' || menu.value !== picker || list.value !== container
    || !container.isConnected
    || (document.activeElement !== document.body && document.activeElement !== focused)) return
  if (document.activeElement === focused && focused.isConnected) return
  const remaining = Array.from(container.querySelectorAll<HTMLButtonElement>('.model-option:enabled'))
  const retained = remaining.find(row => row.dataset.modelId === focused.dataset.modelId)
  const target = retained ?? remaining[Math.min(index, remaining.length - 1)] ?? search.value
  target?.focus({ preventScroll: true })
  revealModel()
}, { flush: 'pre' })
watch([list, query, () => props.selectedModel, filtered], revealModel, { flush: 'post' })
watch(list, (container, _, onCleanup) => {
  if (!container || typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(revealModel)
  observer.observe(container)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })
watch(() => props.selectedModel, () => { previousEffort.value = '' })
watch(() => props.disabled, disabled => { if (disabled) close() })
watch(hasPowerPanel, available => { if (!available && view.value === 'reasoning') switchView('models') })
onBeforeUnmount(() => clearTimeout(reminderTimer))
defineExpose({ open, openFromSlash, close, isOpen, menuId })
</script>

<style scoped>
.thread-composer-model-summary {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 28px;
  min-width: 0;
  max-width: 256px;
}
.thread-composer-model-summary-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  min-width: 0;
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
.model-trigger { max-width: 200px; }
.effort-trigger { flex: none; max-width: 112px; padding-inline: 7px; }
.effort-placeholder { color: var(--codex-muted-text); font-size: 12px; }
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
  .model-panel, .power-panel { animation: panel-in .32s cubic-bezier(.23,1,.32,1) both; }
  .model-panel { --offset: -10px; }
  .power-panel { --offset: 10px; }
  .model-picker[data-side="top"] .model-panel { --offset: 10px; }
  .model-picker[data-side="top"] .power-panel { --offset: -10px; }
  @keyframes panel-in {
    from { opacity: 0; translate: 0 var(--offset); }
  }
}
@media (max-width: 768px) { .model-search input { font-size: 16px; } }
@container (max-width: 32rem) {
  .thread-composer-model-summary { max-width: 100%; gap: 1px; }
  .thread-composer-model-summary-trigger { padding-inline: 4px; gap: 4px; }
  .model-trigger { max-width: 140px; }
  .effort-trigger { max-width: 100px; }
  .trigger-effort { flex: 0 1 auto; }
}
</style>
