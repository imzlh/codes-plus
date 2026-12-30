<template>
  <div class="composer-permission-dropdown">
    <button
      ref="trigger"
      type="button"
      class="composer-permission-trigger"
      data-composer-navigation-target="permissions"
      :data-mode="mode"
      :class="{ 'composer-permission-load-error': !!errorMessage }"
      :disabled="disabled || !permissionContextReady || isLoading || isSaving || managed"
      :aria-busy="!permissionContextReady || isLoading || isSaving"
      :aria-expanded="isOpen"
      aria-haspopup="menu"
      :aria-label="triggerLabel"
      :data-tooltip="isOpen ? undefined : triggerTitle"
      @click="toggle"
      @keydown="onTriggerKeydown"
    >
      <component :is="triggerIcon" class="composer-permission-icon" aria-hidden="true" />
      <span :id="labelId" class="composer-permission-label">{{ triggerLabel }}</span>
    </button>
    <span v-if="errorMessage && !isOpen" class="sr-only" role="alert">{{ t(errorMessage) }}</span>
    <OverlayTransition kind="menu">
      <div
        v-if="isOpen"
        ref="menu"
        class="composer-permission-menu"
        data-codex-approval-surface
        :style="floatingStyles"
        :aria-label="t('How should Codex actions be approved?')"
        role="menu"
        tabindex="-1"
        @keydown="onMenuKeydown"
      >
        <div class="composer-permission-menu-title">
          <span>{{ t('How should Codex actions be approved?') }}</span>
          <a :href="learnMore" target="_blank" rel="noopener noreferrer">{{ t('Learn more') }}</a>
        </div>
        <button
          v-for="option in options"
          :key="option.value"
          class="composer-permission-option"
          type="button"
          role="menuitemradio"
          :aria-checked="option.value === mode"
          :aria-disabled="!option.allowed ? 'true' : undefined"
          :aria-haspopup="requiresFullAccessConfirmation(option.overrides) ? 'dialog' : undefined"
          :data-mode="option.value"
          :data-tooltip="option.disabledReason ? t(option.disabledReason) : undefined"
          :disabled="isSaving || (!option.allowed && !option.disabledReason)"
          @click="select(option)"
        >
          <span class="composer-permission-option-copy">
            <span class="composer-permission-option-label" :data-tooltip="optionLabel(option)">{{ optionLabel(option) }}</span>
            <span class="composer-permission-option-description">{{ t(option.description) }}</span>
          </span>
          <IconCodexCheckMd v-if="option.value === mode" class="composer-permission-check" aria-hidden="true" />
        </button>
        <div v-if="errorMessage" class="composer-permission-error" role="alert">
          <span>{{ t(errorMessage) }}</span>
          <button v-if="!data" type="button" :disabled="isLoading" @click="load">{{ t('Retry') }}</button>
        </div>
      </div>
    </OverlayTransition>
    <OverlayTransition kind="dialog">
      <FullAccessDialog v-if="pendingAccess" @cancel="pendingAccess = undefined" @confirm="confirmFullAccess" />
    </OverlayTransition>
  </div>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { IconHandStop, IconShieldCheck } from '@tabler/icons-vue'
import FullAccessDialog from './FullAccessDialog.vue'
import { useComposerPopover } from './useComposerPopover'
import { useComposerPermissions } from './useComposerPermissions'
import { matchesPermissionUpdate, pendingComposerPermissionsKey, permissionScope } from './pendingComposerPermissions'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import { isImeComposingKeydown } from '../../utils/keyboard'
import {
  isAutoReviewer, onThreadPermissionSettings, permissionModeForSettings, permissionOptions,
  requiresFullAccessConfirmation, updateThreadPermissions, type ComposerPermissionMode, type ComposerPermissionOption,
  type ThreadPermissionOverrides,
} from '../../api/threadPermissions'
import {
  IconCodexCheckMd, IconCodexLock, IconCodexSettingsCog, IconCodexShieldCode, IconCodexShieldExclamation,
} from '../icons/codex'

const props = withDefaults(defineProps<{ activeThreadId: string; modelId: string; cwd?: string; disabled?: boolean; permissionContextReady?: boolean }>(), { cwd: '', disabled: false, permissionContextReady: true })
const emit = defineEmits<{
  'update:permission-mode': [overrides: ThreadPermissionOverrides | undefined]
  'permission-error': [threadId: string, error: unknown]
  updating: [pending: boolean]
}>()
const { t, uiLanguage } = useUiLanguage()
const labelId = useId()
const learnMore = 'https://developers.openai.com/codex/concepts/sandboxing#how-you-control-it'
const localSelection = ref<ComposerPermissionMode>()
const isOpen = ref(false)
const trigger = ref<HTMLButtonElement | null>(null)
const menu = ref<HTMLElement | null>(null)
const { floatingStyles } = useComposerPopover(trigger, menu, 'top-start', false, '360px')
const pendingAccess = ref<ComposerPermissionMode>()
const pendingPermissions = inject(pendingComposerPermissionsKey)!
const isSaving = computed(() => !!pendingPermissions.saving(props.activeThreadId, props.cwd))
const pendingChoice = computed(() => pendingPermissions.pending(props.activeThreadId, props.cwd))
let saveFocus: AbortController | undefined
function releaseSaveFocus(): void {
  saveFocus?.abort()
  saveFocus = undefined
}
const permissionState = useComposerPermissions(() => ({
  ready: props.permissionContextReady, threadId: props.activeThreadId, cwd: props.cwd,
}), () => {
  releaseSaveFocus()
  isOpen.value = false
  pendingAccess.value = undefined
  localSelection.value = undefined
  emit('update:permission-mode', undefined)
}, pendingPermissions.saving)
const { data, liveSettings, waitingForWrite, isLoading, errorMessage, load } = permissionState

const settings = computed(() => data.value?.settings ?? null)
const options = computed(() => data.value ? permissionOptions(data.value.requirements, data.value.profiles, {
  config: data.value.config, cwd: props.cwd, modelId: props.modelId, settings: settings.value,
}) : [])
// Do not fall back to a potentially broader default while a saved choice is
// being revalidated. On a read error, Retry remains available in the menu.
watch([data, pendingChoice, () => props.modelId], ([snapshot, pending], [, previous]) => {
  if (!snapshot) return
  const threadId = props.activeThreadId
  if (pending) {
    const restored = pendingPermissions.restore(threadId, props.cwd, snapshot, options.value)
    localSelection.value = restored?.mode
    emit('update:permission-mode', restored?.overrides)
  } else if (previous && localSelection.value === previous.mode) {
    // Only the submitted preset was consumed. For an existing thread its
    // first accepted turn also opened the session; subsequent edits use RPC.
    if (threadId === '__new-thread__' || !previous.accepted) localSelection.value = undefined
    else if (snapshot.unloaded) data.value = { ...snapshot, unloaded: false }
    emit('update:permission-mode', undefined)
  }
}, { flush: 'sync' })
watch(() => waitingForWrite.value ? permissionScope(props.activeThreadId, props.cwd) : '', (scope, _, onCleanup) => {
  if (!scope) return
  pendingPermissions.checking.value = scope
  onCleanup(() => {
    if (pendingPermissions.checking.value === scope) pendingPermissions.checking.value = ''
  })
}, { immediate: true, flush: 'sync' })
watch(() => isSaving.value || waitingForWrite.value || (!!pendingChoice.value && !data.value),
  busy => emit('updating', busy), { immediate: true, flush: 'sync' })
const loadFailed = computed(() => !data.value && !!errorMessage.value && !isLoading.value)
const mode = computed(() => localSelection.value ?? permissionModeForSettings(settings.value) ?? '')
const managed = computed(() => options.value.length > 0 && options.value.every((item) => !item.allowed))
const triggerTitle = computed(() => loadFailed.value ? t('Failed to load permissions') + ' · ' + t('Retry')
  : errorMessage.value ? t(errorMessage.value)
    : t(managed.value ? 'Managed by enterprise policy' : 'Change permissions'))
const triggerLabel = computed(() => {
  if (loadFailed.value) return t('Failed to load permissions')
  if (managed.value) return t('Managed')
  switch (mode.value) {
    case 'read-only': return t('Read only')
    case 'workspace-write': return t('Ask for approval')
    case 'guardian-approvals': return t('Approve for me')
    case 'full-access': return uiLanguage.value === 'zh-CN' ? '完全访问' : t('Full access')
    case 'custom': {
      const reviewer = localSelection.value === 'custom' ? data.value?.config.approvals_reviewer : settings.value?.approvalsReviewer
      return t(isAutoReviewer(reviewer ?? undefined) ? 'Custom · Auto-review' : 'Custom')
    }
    case '': return t('Permissions')
    default: return mode.value.slice('profile:'.length)
  }
})
const triggerIcon = computed(() => {
  if (errorMessage.value) return IconCodexShieldExclamation
  if (managed.value) return IconCodexLock
  switch (mode.value) {
    case 'read-only':
    case 'workspace-write': return IconHandStop
    case 'guardian-approvals': return IconCodexShieldCode
    case 'full-access': return IconCodexShieldExclamation
    case 'custom':
    case '': return IconCodexSettingsCog
    default: return IconShieldCheck
  }
})
function optionLabel(option: ComposerPermissionOption): string {
  return option.value.startsWith('profile:') ? option.label : t(option.label)
}

function openMenu(last?: boolean): void {
  if (props.disabled || !props.permissionContextReady) return
  isOpen.value = true
  void nextTick(() => {
    if (!isOpen.value || props.disabled || !props.permissionContextReady) return
    const buttons = menuButtons()
    const target = last === undefined ? menu.value : buttons.at(last ? -1 : 0) ?? menu.value
    target?.focus({ preventScroll: true })
  })
}
function toggle(): void {
  if (isOpen.value) isOpen.value = false
  else openMenu()
}
function onTriggerKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || isImeComposingKeydown(event) || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey
    || props.disabled || !props.permissionContextReady || isLoading.value || isSaving.value || managed.value) return
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  openMenu(event.key === 'ArrowUp')
}
function menuButtons(): HTMLButtonElement[] {
  return Array.from(menu.value?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])
}
function onMenuKeydown(event: KeyboardEvent): void {
  if (isImeComposingKeydown(event)) {
    event.stopPropagation()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    isOpen.value = false
    trigger.value?.focus({ preventScroll: true })
    return
  }
  const buttons = menuButtons()
  const active = buttons.findIndex((button) => button === document.activeElement)
  const last = buttons.length - 1
  const next = {
    ArrowDown: active === last ? 0 : active + 1,
    ArrowUp: active <= 0 ? last : active - 1,
    Home: 0,
    End: last,
  }[event.key]
  if (next === undefined) return
  event.preventDefault()
  buttons[next]?.focus()
}
watch(isOpen, (open, _, onCleanup) => {
  if (!open) return
  const outside = (event: Event) => {
    if (!(event.target instanceof Node) || trigger.value?.contains(event.target) || menu.value?.contains(event.target)) return
    isOpen.value = false
  }
  document.addEventListener('pointerdown', outside)
  document.addEventListener('focusin', outside)
  onCleanup(() => {
    document.removeEventListener('pointerdown', outside)
    document.removeEventListener('focusin', outside)
  })
})
function select(option: ComposerPermissionOption): void {
  if (props.disabled || isSaving.value || !option.allowed) return
  isOpen.value = false
  trigger.value?.focus({ preventScroll: true })
  if (requiresFullAccessConfirmation(option.overrides)) {
    pendingAccess.value = option.value
  } else if (option.value !== mode.value) {
    void save(option)
  }
}
function confirmFullAccess(): void {
  const option = options.value.find((item) => item.value === pendingAccess.value)
  pendingAccess.value = undefined
  if (option?.allowed && option.value !== mode.value && !props.disabled && !isSaving.value) void save(option)
}

async function save(option: ComposerPermissionOption): Promise<void> {
  const request = permissionState.generation
  const threadId = props.activeThreadId
  const cwd = props.cwd
  const previousSettings = liveSettings.value
  errorMessage.value = ''
  const snapshot = data.value
  if (!snapshot) return
  if (snapshot.unloaded || threadId === '__new-thread__') {
    pendingPermissions.remember(threadId, cwd, snapshot, option)
    return
  }
  const finish = pendingPermissions.beginSave(threadId, cwd)
  releaseSaveFocus()
  const focus = new AbortController()
  saveFocus = focus
  // A delayed write must not move focus away from a draft or action the user
  // deliberately chose while waiting. Track departure even if that element
  // is later removed and the browser leaves focus on the body.
  let focusLeft = false
  const observeFocus = (event: FocusEvent) => {
    const target = event.target
    if (!(target instanceof Node) || trigger.value?.contains(target) || menu.value?.contains(target)
      || target instanceof Element && target.closest('.permission-confirm')) return
    focusLeft = true
  }
  document.addEventListener('focusin', observeFocus, { signal: focus.signal })
  const shouldRestoreFocus = () => !focus.signal.aborted && !props.disabled && !focusLeft && (document.activeElement === document.body
    || document.activeElement === trigger.value || menu.value?.contains(document.activeElement))
  let saved = false
  try {
    await updateThreadPermissions(threadId, option.overrides)
    saved = true
    if (request !== permissionState.generation) return
    if (liveSettings.value && liveSettings.value !== previousSettings
      && !matchesPermissionUpdate({ mode: option.value, overrides: option.overrides }, liveSettings.value)) {
      // The server has already published the effective choice; keep that
      // authoritative even when it differs from our requested preset.
      localSelection.value = undefined
      emit('update:permission-mode', undefined)
    } else if (options.value.some((item) => item.value === option.value && item.allowed)) {
      localSelection.value = option.value
      emit('update:permission-mode', option.overrides)
    }
  } catch (error) {
    if (request !== permissionState.generation) return
    errorMessage.value = 'Could not update permissions'
    if (shouldRestoreFocus()) openMenu()
    emit('permission-error', threadId, error)
  } finally {
    finish(saved)
    if (request === permissionState.generation && !focus.signal.aborted) {
      await nextTick()
      if (request === permissionState.generation && !isOpen.value && shouldRestoreFocus()) {
        trigger.value?.focus({ preventScroll: true })
      }
    }
    focus.abort()
    if (saveFocus === focus) saveFocus = undefined
  }
}

const unsubscribe = onThreadPermissionSettings((threadId, next) => {
  if (threadId !== props.activeThreadId) return
  permissionState.receiveSettings(next)
  if (!isSaving.value && !pendingChoice.value) {
    const option = options.value.find(item => item.value === localSelection.value && item.allowed)
    if (option && matchesPermissionUpdate({ mode: option.value, overrides: option.overrides }, next)) return
    localSelection.value = undefined
    emit('update:permission-mode', undefined)
  }
})
watch(() => props.disabled, (disabled) => {
  if (!disabled) return
  releaseSaveFocus()
  isOpen.value = false
  pendingAccess.value = undefined
})
watch(() => props.modelId, () => {
  pendingAccess.value = undefined
  if (localSelection.value && !options.value.some((option) => option.value === localSelection.value && option.allowed)) {
    localSelection.value = undefined
    emit('update:permission-mode', undefined)
  }
})
onBeforeUnmount(() => {
  releaseSaveFocus()
  unsubscribe()
})
</script>

<style scoped>
@reference "tailwindcss";
.composer-permission-dropdown { @apply flex min-w-0 shrink-0; }
.composer-permission-trigger {
  @apply inline-flex h-7 max-w-44 items-center justify-center rounded-full border-0 bg-transparent px-2 text-[13px] leading-5 transition-colors;
  color: color-mix(in srgb, var(--codex-text) 60%, transparent);
}
.composer-permission-trigger:hover:not(:disabled), .composer-permission-trigger[aria-expanded='true'] { background: var(--codex-control-hover); }
.composer-permission-trigger:disabled { @apply cursor-default opacity-60; }
.composer-permission-load-error { color: light-dark(#b91c1c, #fda4af); }
.composer-permission-label { @apply min-w-0 truncate; }
.composer-permission-icon { @apply block size-[18px] shrink-0; }
@container (max-width: 32rem) {
  .composer-permission-trigger { @apply w-7 p-0; }
  .composer-permission-label { @apply sr-only; }
}
.composer-permission-menu {
  --menu-offset: 0 3px;
  @apply z-[70] box-border select-none overflow-y-auto overscroll-contain rounded-2xl border p-1.5 text-left outline-none;
  width: max-content;
  min-width: min(280px, calc(100vw - 24px));
  max-width: min(360px, calc(100vw - 24px));
  border-color: var(--codex-border);
  color: var(--codex-text);
  background: var(--codex-popover-surface);
  box-shadow: 0 4px 16px rgb(0 0 0 / .1), 0 2px 4px rgb(0 0 0 / .04);
}
.composer-permission-menu-title { @apply flex items-start gap-4 px-2.5 py-1.5 text-xs leading-4; color: var(--codex-muted-text); }
.composer-permission-menu-title span { @apply min-w-0 flex-1; }
.composer-permission-menu-title a { @apply shrink-0 underline underline-offset-2; color: inherit; }
.composer-permission-option {
  @apply flex w-full cursor-pointer items-center border-0 bg-transparent gap-2 rounded-[10px] px-2.5 py-1.5 text-left text-[13px] leading-[18px] outline-none;
}
.composer-permission-option[data-mode^='profile:'] { contain: inline-size; }
.composer-permission-option:is(:hover,:focus-visible):enabled { background: var(--codex-control-hover); }
.composer-permission-option:disabled,
.composer-permission-option[aria-disabled='true'] { @apply cursor-not-allowed opacity-50; }
.composer-permission-option[aria-disabled='true']:is(:hover,:focus-visible) { background: transparent; }
.composer-permission-option-copy { @apply flex min-w-0 flex-1 flex-col; overflow-wrap: anywhere; }
.composer-permission-option-label { @apply truncate; }
.composer-permission-option-description { @apply text-xs leading-4; color: var(--codex-muted-text); }
.composer-permission-trigger[data-mode='full-access'] { color: light-dark(#923b0f, #e25507); }
.composer-permission-option[data-mode='full-access'],
.composer-permission-option[data-mode='full-access'] .composer-permission-option-description {
  color: light-dark(#ae4e0a, #ffac65);
}
.composer-permission-check { @apply size-4 shrink-0; }
.composer-permission-error { @apply flex items-center justify-between gap-3 px-2.5 py-2 text-xs; color: light-dark(#b91c1c, #fda4af); }
.composer-permission-error button { @apply underline; }
</style>
