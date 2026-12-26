<template>
  <dialog
    ref="dialog"
    class="permission-confirm"
    data-codex-approval-surface
    :aria-labelledby="titleId"
    :aria-describedby="descriptionId + ' ' + riskId"
    @keydown.stop="onKeydown"
    @cancel.prevent="emit('cancel')"
    @click.self="emit('cancel')"
  >
    <div class="permission-confirm-content">
      <div class="permission-confirm-body">
        <h2 :id="titleId" class="permission-confirm-title">
          <IconAlertTriangle :size="18" stroke="1.8" aria-hidden="true" />
          {{ t('Turn on Full Access?') }}
        </h2>
        <p :id="descriptionId">{{ t('Codex will be able to run commands, use the internet, and create and edit files anywhere on this computer without your permission. This includes but is not limited to:') }}</p>
        <ul class="permission-confirm-scope">
          <li>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path fill="#2e9eff" d="M2 7a4 4 0 0 1 4-4h3c2 0 2.5 2 4 2h5a4 4 0 0 1 4 4v6H2z" />
              <rect x="2" y="9" width="20" height="12" rx="3.5" fill="#68c4ff" />
            </svg>
            <div>
              <strong>{{ t('Files and folders') }}</strong>
              {{ t('Read, create, modify, upload, or delete files anywhere on this computer') }}
            </div>
          </li>
          <li>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="3" width="18" height="18" rx="4" fill="light-dark(#4d4d4d, #bebebe)" />
              <path d="m8 10 2 2-2 2m5 0h3" fill="none" stroke="white" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            <div>
              <strong>{{ t('Terminal commands') }}</strong>
              {{ t('Run commands, install software, and change system settings') }}
            </div>
          </li>
          <li>
            <svg viewBox="0 0 24 24" stroke="light-dark(#41cef9, #43d0fb)" stroke-width="2" fill="none" aria-hidden="true">
              <circle cx="12" cy="12" r="9" fill="light-dark(#cdf3ff, #2b393e)" />
              <ellipse cx="12" cy="12" rx="3.8" ry="9" />
              <path d="M3 12h18" />
            </svg>
            <div>
              <strong>{{ t('Internet and connected apps') }}</strong>
              {{ t('Access websites, send data, and use enabled plugins') }}
            </div>
          </li>
        </ul>
        <p :id="riskId">
          {{ t('This comes with risks like loss or exposure of sensitive data and prompt injection. You can turn this off.') }}
          <a ref="learnMore" href="https://developers.openai.com/codex/concepts/sandboxing#how-you-control-it" target="_blank" rel="noopener noreferrer">{{ t('Learn more') }}</a>
        </p>
      </div>
      <div class="permission-confirm-actions">
        <button ref="cancel" type="button" autofocus @click="emit('cancel')">{{ t('Cancel') }}</button>
        <button ref="confirm" type="button" class="permission-confirm-accept" @click="emit('confirm')">
          <IconAlertTriangle :size="16" stroke="1.8" aria-hidden="true" />
          {{ t('Confirm') }}
        </button>
      </div>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, useId } from 'vue'
import { IconAlertTriangle } from '@tabler/icons-vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { isImeComposingKeydown } from '../../utils/keyboard'

const emit = defineEmits<{ confirm: []; cancel: [] }>()
const { t } = useUiLanguage()
const dialog = ref<HTMLDialogElement | null>(null)
const learnMore = ref<HTMLAnchorElement | null>(null)
const confirm = ref<HTMLButtonElement | null>(null)
const cancel = ref<HTMLButtonElement | null>(null)
const titleId = useId()
const descriptionId = useId()
const riskId = useId()

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && (event.repeat || isImeComposingKeydown(event))) event.preventDefault()
  if (event.key !== 'Tab') return
  const focusables = [cancel.value, confirm.value, learnMore.value].filter((element) => element !== null) as HTMLElement[]
  if (focusables.length < 2) return
  const active = focusables.indexOf(document.activeElement as HTMLElement)
  if (active < 0) return
  event.preventDefault()
  const next = event.shiftKey
    ? (active <= 0 ? focusables.length - 1 : active - 1)
    : (active >= focusables.length - 1 ? 0 : active + 1)
  focusables[next]?.focus()
}

onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())
</script>

<style scoped>
@reference "tailwindcss";
.permission-confirm::backdrop { background: #0002; }
.permission-confirm {
  @apply m-auto overflow-hidden border-0 p-0 outline-none;
  width: min(520px, 92vw);
  max-height: 92dvh;
  border-radius: var(--codex-radius-3xl);
  background: color-mix(in srgb, light-dark(var(--codex-popover-surface), #2c2c2c) 95%, transparent);
  backdrop-filter: blur(24px);
  box-shadow: 0 0 0 .5px var(--codex-border), 0 4px 8px -2px #0000001a;
  color: var(--codex-muted-text);
  font-size: var(--codex-ui-font-size);
  line-height: 1.5;
}
.permission-confirm-content { @apply flex max-h-[inherit] flex-col gap-3 p-5; }
.permission-confirm-body { @apply flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain; }
.permission-confirm-title { @apply m-0 flex items-center gap-2 text-xl font-semibold leading-7; color: var(--codex-text); }
.permission-confirm-title svg { @apply shrink-0; }
.permission-confirm p { @apply m-0 text-pretty; }
.permission-confirm a { color: light-dark(#0169cc, #49abff); white-space: nowrap; }
.permission-confirm a:hover { text-decoration: underline; }
.permission-confirm-scope {
  @apply m-0 list-none px-4 py-3 text-xs leading-4 text-balance;
  border-radius: var(--codex-radius-2xl);
  background: color-mix(in srgb, var(--codex-text) 5%, transparent);
}
.permission-confirm-scope li { @apply flex items-center gap-3 py-2 first:pt-0 last:pb-0; }
.permission-confirm-scope li + li { border-top: 1px solid color-mix(in srgb, var(--codex-border) 70%, transparent); }
.permission-confirm-scope svg { @apply size-6 shrink-0; }
.permission-confirm-scope strong { @apply block text-[13px] font-semibold; line-height: 1.43; color: var(--codex-text); }
.permission-confirm:lang(zh-CN) :is(h2, strong) { @apply font-medium; }
.permission-confirm-actions { @apply flex shrink-0 flex-wrap justify-end gap-3; }
.permission-confirm-actions button {
  @apply inline-flex h-9 cursor-pointer items-center justify-center gap-1 rounded-full border border-transparent px-5 font-medium transition-colors;
  color: var(--codex-text);
  background: color-mix(in srgb, currentColor 5%, transparent);
}
.permission-confirm-actions button:hover { background: color-mix(in srgb, currentColor 10%, transparent); }
.permission-confirm-actions button:active { background: color-mix(in srgb, currentColor 15%, transparent); }
.permission-confirm-actions .permission-confirm-accept {
  color: light-dark(color-mix(in srgb, var(--codex-change-removed) 85%, black), color-mix(in srgb, var(--codex-change-removed) 50%, white));
  background: rgb(250 66 62 / 16%);
}
.permission-confirm-actions .permission-confirm-accept:hover { background: rgb(250 66 62 / 22%); }
.permission-confirm-actions .permission-confirm-accept:active { background: rgb(250 66 62 / 28%); }
.permission-confirm :is(button, a):focus-visible { outline: 2px solid var(--codex-focus-ring); outline-offset: 2px; }
.permission-confirm a:focus-visible { outline-offset: -1px; }
@media (max-width: 380px), (max-height: 420px) {
  .permission-confirm-content { @apply p-4; }
  .permission-confirm-actions button { @apply px-4; }
}
</style>
