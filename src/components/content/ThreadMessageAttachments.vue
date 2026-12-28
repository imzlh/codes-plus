<template>
  <div class="message-attachments" @focusin="revealAttachment">
    <div v-if="images.length" class="attachment-strip">
      <ul class="attachment-images">
        <li v-for="(image, index) in images" :key="index">
          <ThreadImageThumbnail
            :src="image"
            :owner="owner"
            :alt="t('User attachment')"
            variant="attachment"
            :class="{ 'single-attachment': images.length === 1 }"
            @open="emit('open', index)"
          />
        </li>
      </ul>
    </div>
    <div v-if="files.length" class="attachment-strip">
      <ul class="attachment-files">
        <li v-for="(file, index) in fileCards" :key="index">
          <button
            type="button"
            class="attachment-file-button"
            aria-haspopup="dialog"
            :aria-label="t('Open {name}', { name: file.name })"
            :data-tooltip="file.name"
            @click="emit('open', images.length + index)"
          >
            <component :is="file.icon" />
            <span class="attachment-file-details">
              <span class="attachment-file-name" dir="auto">
                <span>{{ file.stem }}</span><span v-if="file.extension">{{ file.extension }}</span>
              </span>
              <span class="attachment-file-type">{{ file.extension.slice(1).toUpperCase() || t('File') }}</span>
              <span class="attachment-file-open">{{ t('Open file') }}</span>
            </span>
          </button>
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { UiFileAttachment, UiMessageImage } from '../../types/codex'
import { IconCodexArchive, IconCodexCode, IconCodexDocumentSearch, IconCodexImageSquare } from '../icons/codex'
import { attachmentFileName } from './threadFileLinks'
import ThreadImageThumbnail from './ThreadImageThumbnail.vue'
import type { ThreadImageOwner } from './useThreadImageSource'

const props = defineProps<{
  images: UiMessageImage[]
  files: UiFileAttachment[]
  owner?: ThreadImageOwner
}>()
const emit = defineEmits<{ open: [index: number] }>()
const { t } = useUiLanguage()

function revealAttachment(event: FocusEvent): void {
  const button = event.target
  if (!(button instanceof HTMLButtonElement) || !button.matches(':focus-visible')) return
  button.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

function fileIcon(extension: string) {
  if (/^\.(avif|bmp|gif|jpe?g|png|svg|webp)$/iu.test(extension)) return IconCodexImageSquare
  if (/^\.(7z|bz2|gz|rar|tar|xz|zip)$/iu.test(extension)) return IconCodexArchive
  if (/^\.(c|cpp|css|go|html|java|[cm]?[jt]sx?|json|py|rs|sh|vue|xml|ya?ml)$/iu.test(extension)) return IconCodexCode
  return IconCodexDocumentSearch
}

const fileCards = computed(() => props.files.map(file => {
  const name = attachmentFileName(file)
  const extension = name.match(/.(\.[a-z0-9]{1,12})$/iu)?.[1] ?? ''
  return { name, stem: name.slice(0, name.length - extension.length), extension, icon: fileIcon(extension) }
}))
</script>

<style scoped>
@reference "tailwindcss";

.message-attachments { @apply flex min-w-0 max-w-full flex-col items-end gap-2; }
.attachment-strip {
  @apply flex max-w-full flex-row-reverse overflow-x-auto overscroll-x-contain;
  scrollbar-width: none;
}
.attachment-strip::-webkit-scrollbar { display: none; }
.attachment-images, .attachment-files { @apply m-0 flex min-w-max list-none items-end gap-2 p-0; }
.attachment-images:has(> :only-child) { @apply h-36 w-70 min-w-0 max-w-full justify-end; }
.attachment-images li { @apply min-w-0; }
.attachment-files { @apply p-px; }
.attachment-files li { @apply w-[200px] flex-none; }
.attachment-file-button {
  @apply flex w-full cursor-pointer items-center gap-2.5 border-0 px-3 py-2.5 text-start motion-safe:transition-colors;
  border-radius: var(--codex-radius-2xl);
  background: var(--codex-message-bubble-bg);
  color: var(--codex-text);
}
.attachment-file-button svg { @apply size-6 shrink-0; }
.attachment-file-details { @apply flex min-w-0 flex-col; }
.attachment-file-name { @apply flex min-w-0 text-sm font-medium leading-5; }
.attachment-file-name > :first-child { @apply truncate; }
.attachment-file-name > :nth-child(2) { @apply shrink-0; }
.attachment-file-type, .attachment-file-open { @apply truncate text-xs leading-4; color: var(--codex-muted-text); }
.attachment-file-open { @apply hidden; }
.attachment-file-button:focus-visible { outline: 2px solid var(--codex-focus-ring); outline-offset: -1px; scroll-margin-inline: 1px; }
.attachment-file-button:is(:hover, :focus-visible) {
  background: color-mix(in srgb, var(--codex-message-bubble-bg), var(--codex-text) 5%);
}
.attachment-file-button:is(:hover, :focus-visible) .attachment-file-type { @apply hidden; }
.attachment-file-button:is(:hover, :focus-visible) .attachment-file-open { @apply block; }
</style>
