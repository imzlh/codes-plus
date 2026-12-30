<template>
  <form class="history-message-editor" @submit.prevent="submit" @keydown="onKeydown" @drop="onDrop" @dragover.prevent>
    <div v-if="selectedImages.length" ref="imageRow" class="history-message-editor-images">
      <ComposerImageAttachment
        v-for="image in selectedImages"
        :key="image.id"
        :image="image"
        :disabled="Boolean(disabled)"
        @preview="previewIndex = previewImages.indexOf(image)"
        @retry="retryImage(image)"
        @replace="attachImage($event, image.id)"
        @remove="removeImage(image.id)"
      />
    </div>
    <textarea
      ref="input"
      v-model="text"
      class="history-message-editor-input"
      rows="1"
      :placeholder="t('Edit message')"
      :aria-label="t('Edit message')"
      :disabled="disabled"
      @input="resizeInput"
      @paste="onPaste"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
    />
    <div class="history-message-editor-footer">
      <button class="history-message-editor-attach" type="button" :data-tooltip="t('Add images')" :aria-label="t('Add images')" :disabled="disabled" @click="picker?.click()">
        <IconCodexPlus />
      </button>
      <input ref="picker" hidden type="file" accept="image/*" multiple :disabled="disabled" @change="onSelectImages" />
      <span v-if="otherAttachmentCount" class="history-message-editor-preserved" :data-tooltip="preservedAttachmentsLabel">{{ preservedAttachmentsLabel }}</span>
      <span class="history-message-editor-spacer" />
      <button class="history-message-editor-cancel" type="button" :disabled="disabled" @click="cancel">{{ t('Cancel') }}</button>
      <button class="history-message-editor-send" type="submit" :disabled="!canSubmit">{{ t('Send') }}</button>
    </div>
    <OverlayTransition kind="preview">
      <ThreadImagePreview
        v-if="previewIndex !== null"
        :images="previewImages.map(image => image.previewUrl)"
        :initial-index="previewIndex"
        :allow-replace="!disabled"
        @close="previewIndex = null"
        @replace="replacePreviewImage"
      />
    </OverlayTransition>
  </form>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { TurnDraft } from '../../app/turnHistoryActions'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import { isImeComposingKeydown } from '../../utils/keyboard'
import type { ComposerDraftSnapshot } from './threadComposerDraft'
import { isImageFile, useComposerImages } from './useComposerImages'
import { registerEditableContextPasteHandler, runContextClipboardPaste, type EditableContextPasteRequest } from '../common/editableContextPaste'
import ComposerImageAttachment from './ComposerImageAttachment.vue'
import ThreadImagePreview from './ThreadImagePreview.vue'
import { IconCodexPlus } from '../icons/codex'

const props = defineProps<{ draft: ComposerDraftSnapshot; disabled?: boolean; canSend: boolean; sendWithEnter: boolean }>()
const emit = defineEmits<{ cancel: []; submit: [draft: TurnDraft]; change: [draft: ComposerDraftSnapshot] }>()
const { t } = useUiLanguage()
const text = ref(props.draft.text)
const input = ref<HTMLTextAreaElement | null>(null)
const picker = ref<HTMLInputElement | null>(null)
const imageRow = ref<HTMLElement | null>(null)
const {
  selectedImages, hasIncompleteImages, imageDraft, attachImage, retryImage, removeImage, replaceImages,
  previewImages, previewIndex, replacePreviewImage,
} = useComposerImages()
replaceImages(props.draft)
const otherAttachmentCount = props.draft.fileAttachments.length + props.draft.skills.length
let contextPasteRevision = 0
let contextPasteAction = 0
let isComposing = false
const preservedAttachmentsLabel = computed(() => {
  const items = [
    ...props.draft.fileAttachments.map(file => file.label),
    ...props.draft.skills.map(skill => skill.name),
  ]
  return items.length > 1 ? t('{count} files', { count: items.length }) : items[0] ?? ''
})
const canSubmit = computed(() => props.canSend && !props.disabled && !hasIncompleteImages.value
  && (text.value.trim().length > 0 || selectedImages.value.length > 0 || props.draft.fileAttachments.length > 0))

function attachImages(files?: ArrayLike<File> | null): void {
  if (!files?.length || props.disabled) return
  for (const file of Array.from(files)) attachImage(file)
  void nextTick(() => {
    if (imageRow.value) imageRow.value.scrollLeft = imageRow.value.scrollWidth
  })
}

function onSelectImages(): void {
  attachImages(picker.value?.files ?? undefined)
  if (picker.value) picker.value.value = ''
}

function onPaste(event: ClipboardEvent): void {
  if (!event.clipboardData || !Array.from(event.clipboardData.files).some(isImageFile)) return
  if (!event.clipboardData.getData('text/plain')) event.preventDefault()
  attachImages(event.clipboardData.files)
}

function pasteFromContextMenu(request: EditableContextPasteRequest): Promise<boolean> {
  const editor = input.value
  const revision = contextPasteRevision
  const action = ++contextPasteAction
  const isCurrent = () => request.isCurrent() && !!editor?.isConnected && input.value === editor
    && !props.disabled && !editor.disabled && !isComposing
    && contextPasteRevision === revision && contextPasteAction === action
  return runContextClipboardPaste({ ...request, isCurrent }, navigator.clipboard, ({ text: pastedText, images }) => {
    if (!isCurrent()) return false
    // History edits keep the same text-insertion and native Undo behavior as
    // the ordinary textarea paste path. Only the composer turns long pastes
    // into file attachments, so do not apply that policy here.
    if (pastedText && !request.insertText(pastedText)) return false
    if (images.length) attachImages(images)
    return true
  })
}

watch(input, (editor, _, onCleanup) => {
  if (editor) onCleanup(registerEditableContextPasteHandler(editor, pasteFromContextMenu))
}, { flush: 'post' })

// Editing away and back, changing the existing image set, or changing the
// editor's run availability invalidates an in-flight permission read.
watch([text, () => props.draft, () => props.disabled,
  () => selectedImages.value.map(image => image.id).join(','),
], () => { contextPasteRevision++ }, { flush: 'sync' })

function onCompositionStart(): void {
  isComposing = true
  contextPasteRevision++
}

function onCompositionEnd(): void {
  isComposing = false
  contextPasteRevision++
}

function onDrop(event: DragEvent): void {
  if (!event.dataTransfer?.files.length) return
  event.preventDefault()
  attachImages(event.dataTransfer.files)
}

function onKeydown(event: KeyboardEvent): void {
  if (props.disabled || isImeComposingKeydown(event)) return
  if (event.key === 'Escape') {
    contextPasteRevision++
    contextPasteAction++
    event.preventDefault()
    event.stopPropagation()
    cancel()
  } else if (event.target === input.value && event.key === 'Enter'
    && (props.sendWithEnter ? !event.shiftKey : event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    submit()
  }
}

function resizeInput(): void {
  const target = input.value
  if (!target) return
  target.style.height = 'auto'
  target.style.height = target.scrollHeight + 'px'
}

function submit(): void {
  if (!canSubmit.value) return
  contextPasteRevision++
  contextPasteAction++
  emit('submit', {
    text: text.value.trim(),
    imageUrls: [...imageDraft.value.imageUrls],
    ...(imageDraft.value.imageFiles ? { imageFiles: imageDraft.value.imageFiles.map(file => ({ ...file })) } : {}),
    fileAttachments: props.draft.fileAttachments.map(file => ({ ...file })),
    skills: props.draft.skills.map(skill => ({ ...skill })),
  })
}

function cancel(): void {
  contextPasteRevision++
  contextPasteAction++
  emit('cancel')
}

watch([text, imageDraft], () => {
  emit('change', { text: text.value, ...imageDraft.value, skills: props.draft.skills, fileAttachments: props.draft.fileAttachments })
})

onMounted(() => {
  resizeInput()
  input.value?.focus()
})

onBeforeUnmount(() => {
  contextPasteRevision++
  contextPasteAction++
  replaceImages({ imageUrls: [] })
})
</script>

<style scoped>
@reference "tailwindcss";

.history-message-editor {
  @apply w-full min-w-0 overflow-hidden p-px;
  border-radius: var(--codex-radius-3xl);
  background: var(--codex-message-bubble-bg);
  color: var(--codex-text);
}

.history-message-editor-images {
  @apply flex min-w-0 max-w-full items-end gap-2 overflow-x-auto overscroll-x-contain p-3 pb-0;
  scrollbar-width: none;
}

.history-message-editor-images::-webkit-scrollbar { display: none; }

.history-message-editor-input {
  @apply mb-2 block max-h-[25vh] min-h-9 w-full resize-none overflow-y-auto border-0 bg-transparent px-3 pt-3 text-base leading-6 outline-none;
  color: var(--codex-text);
}

.history-message-editor-input::placeholder { color: var(--codex-muted-text); }

.history-message-editor-footer {
  @apply flex min-w-0 items-center gap-1.5 px-3 pb-3;
}

.history-message-editor-spacer { @apply min-w-0 flex-1; }

.history-message-editor-attach {
  @apply inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 transition-colors hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current disabled:cursor-not-allowed disabled:opacity-40;
  color: var(--codex-muted-text);
}

.history-message-editor-attach svg { @apply size-5; }

.history-message-editor-preserved {
  @apply max-w-32 truncate text-xs;
  color: var(--codex-muted-text);
}

.history-message-editor-cancel,
.history-message-editor-send {
  @apply inline-flex h-9 shrink-0 cursor-pointer items-center justify-center rounded-full px-4 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current disabled:cursor-not-allowed disabled:opacity-40;
}

.history-message-editor-cancel {
  @apply border border-transparent bg-transparent hover:bg-black/5;
  color: var(--codex-text);
}

.history-message-editor-send {
  @apply border border-transparent;
  background: var(--codex-primary);
  color: var(--codex-primary-fg);
}

.history-message-editor-send:hover:not(:disabled) { background: var(--codex-primary-hover); }

:global(.dark) .history-message-editor-attach:hover,
:global(.dark) .history-message-editor-cancel:hover { background: rgb(255 255 255 / 8%); }
</style>
