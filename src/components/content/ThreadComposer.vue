<template>
  <form class="thread-composer" @submit.prevent="onSubmit(isTurnInProgress ? activeInProgressMode : 'steer')">
    <ComposerStatusDialog
      v-if="isStatusOpen"
      :thread-id="activeThreadId"
      :quota="codexQuota"
      :usage="threadTokenUsage"
      @close="isStatusOpen = false"
    />

    <div
      ref="composerShellRef"
      class="thread-composer-shell"
      :class="{
        'thread-composer-shell--no-top-radius': isStatusOpen,
        'thread-composer-shell--drag-active': isDragActive,
        'thread-composer-shell--goal-mode': isGoalMode,
      }"
      @dragenter="onInputDragEnter"
      @dragover="onInputDragOver"
      @dragleave="onInputDragLeave"
      @drop="onInputDrop"
    >
      <p v-if="dictationErrorText" class="thread-composer-dictation-error">
        {{ dictationErrorText }}
      </p>
      <p v-if="attachmentFeedbackText" class="thread-composer-attachment-feedback" role="status">
        {{ attachmentFeedbackText }}
      </p>
      <div v-if="selectedImages.length > 0" ref="imageRow" class="thread-composer-attachments">
        <ComposerImageAttachment
          v-for="image in selectedImages"
          :key="image.id"
          :image="image"
          :disabled="isInteractionDisabled"
          @preview="previewIndex = previewImages.indexOf(image)"
          @retry="retryImage(image)"
          @replace="attachImage($event, image.id)"
          @remove="removeImage(image.id)"
        />
      </div>

      <div v-if="folderUploadGroups.length > 0" class="thread-composer-folder-chips">
        <span v-for="group in folderUploadGroups" :key="group.id" class="thread-composer-folder-chip">
          <IconCodexFolder class="thread-composer-folder-chip-icon" />
          <span class="thread-composer-folder-chip-name" :data-tooltip="group.name">{{ group.name }}</span>
          <span class="thread-composer-folder-chip-meta">{{ getFolderUploadMeta(group) }}</span>
          <button
            class="thread-composer-folder-chip-remove"
            type="button"
            :aria-label="t('Remove folder {name}', { name: group.name })"
            :disabled="isInteractionDisabled"
            @click="removeFileUploadGroup(group.id)"
          >×</button>
        </span>
      </div>

      <div v-if="fileUploadItems.length > 0" class="thread-composer-file-chips">
        <div
          v-for="upload in fileUploadItems"
          :key="upload.id"
          class="thread-composer-file-chip"
          :class="{ 'thread-composer-file-chip--failed': upload.status === 'failed', 'thread-composer-file-chip--pending': upload.status === 'uploading' || upload.status === 'processing' }"
          :data-upload-status="upload.status"
        >
          <IconCodexFolder v-if="upload.groupId" class="thread-composer-file-chip-icon" />
          <IconCodexEdit v-else class="thread-composer-file-chip-icon" />
          <span class="thread-composer-file-chip-name" :data-tooltip="upload.label">{{ upload.label }}</span>
          <progress
            v-if="upload.status === 'uploading' && upload.percent !== null"
            class="thread-composer-file-chip-progress"
            :value="upload.percent"
            max="100"
            :aria-label="t('Uploading · {percent}%', { percent: upload.percent })"
          />
          <span v-if="upload.status === 'uploading'" class="thread-composer-file-chip-status">
            {{ upload.percent === null ? t('Uploading…') : t('Uploading · {percent}%', { percent: upload.percent }) }}
          </span>
          <span v-else-if="upload.status === 'processing'" class="thread-composer-file-chip-status">{{ t('Processing…') }}</span>
          <span v-else-if="upload.status === 'failed'" class="thread-composer-file-chip-status" role="alert">{{ t('Upload failed') }}</span>
          <button
            v-if="upload.status === 'failed'"
            class="thread-composer-file-chip-action"
            type="button"
            :aria-label="t('Retry uploading')"
            :disabled="isInteractionDisabled"
            @click="retryFileUpload(upload.id)"
          >{{ t('Retry uploading') }}</button>
          <button
            class="thread-composer-file-chip-action thread-composer-file-chip-remove"
            type="button"
            :aria-label="t('Remove {name}', { name: upload.label })"
            :disabled="isInteractionDisabled"
            @click="removeFileUpload(upload.id)"
          >{{ t('Remove') }}</button>
        </div>
      </div>

      <div v-if="selectedSkills.length > 0" class="thread-composer-skill-chips">
        <span v-for="skill in selectedSkills" :key="skill.path" class="thread-composer-skill-chip">
          <button
            class="thread-composer-skill-chip-name"
            type="button"
            :data-tooltip="skillMarkdownPath(skill.path)"
            :aria-label="t('Open {name} SKILL.md', { name: skill.displayName || skill.name })"
            @click="openSkillMarkdown(skill)"
          >
            {{ skill.displayName || skill.name }}
          </button>
          <button
            class="thread-composer-skill-chip-remove"
            type="button"
            :aria-label="t('Remove skill {name}', { name: skill.displayName || skill.name })"
            @click="removeSkill(skill.path)"
          >×</button>
        </span>
      </div>

      <div
        class="thread-composer-input-wrap"
        :class="{
          'thread-composer-input-wrap--drag-active': isDragActive,
          'thread-composer-input-wrap--expanded': isComposerExpanded,
        }"
      >
        <div v-if="isDragActive" class="thread-composer-drop-overlay" aria-hidden="true">
          <span class="thread-composer-drop-overlay-copy">{{ t('Drop images or files') }}</span>
        </div>
        <OverlayTransition kind="menu">
          <ComposerSlashMenu
            v-if="isSlashCommandOpen"
            ref="slashMenuRef"
            :anchor="composerShellRef"
            :commands="visibleSlashCommands"
            :query="slashToken?.token.slice(1) ?? ''"
            :context-used-percent="contextUsageView?.percentUsed"
            :highlighted="slashCommandHighlightedIndex"
            :show-persistent-models="persistentModelChoiceAvailable"
            :open-submenu-id="openSlashSubmenuId"
            :submenu-id="openSlashSubmenuId === 'prompt' ? skillDropdownRef?.menuId : modelPickerRef?.menuId"
            @highlight="slashCommandHighlightedIndex = $event"
            @select="executeSlashCommand"
            @open-submenu="openSlashSubmenu"
            @dismiss="dismissSlashMenuFromRow"
            @focusout="onEditorBlur"
            @return-to-editor="inputRef?.focus({ preventScroll: true })"
          />
        </OverlayTransition>
        <textarea
          ref="inputRef"
          v-model="draft"
          class="thread-composer-input"
          rows="1"
          :placeholder="placeholderText"
          :disabled="isInteractionDisabled"
          :aria-controls="isSlashCommandOpen ? 'thread-composer-slash-commands' : isAttachMenuOpen ? addMenuId : undefined"
          :aria-expanded="isSlashCommandOpen || isAttachMenuOpen"
          :aria-activedescendant="isSlashCommandOpen && slashCommandHighlightedIndex >= 0
            ? 'thread-composer-slash-command-' + slashCommandHighlightedIndex : addMenuRef?.activeId"
          @selectionchange="onMentionSelectionChange"
          @blur="onEditorBlur"
          @input="onInputChange"
          @compositionstart="onInputCompositionStart"
          @keydown="onInputKeydown"
          @paste="onInputPaste"
        />
        <button
          v-if="hasExpandedComposerToggle"
          class="thread-composer-expand"
          type="button"
          :aria-label="isComposerExpanded ? t('Exit full screen composer') : t('Expand composer')"
          :data-tooltip="isComposerExpanded ? t('Exit full screen composer') : t('Expand composer')"
          :disabled="isInteractionDisabled"
          @click="toggleComposerExpanded"
        >
          <IconCodexExpand2 v-if="isComposerExpanded" class="thread-composer-expand-icon" />
          <IconCodexExpand v-else class="thread-composer-expand-icon" />
        </button>
      </div>

      <div
        class="thread-composer-controls"
        :class="{ 'thread-composer-controls--recording': isDictationRecording }"
      >
        <button
          ref="addTriggerRef"
          class="thread-composer-attach-trigger"
          type="button"
          :aria-label="t('Add files and more')"
          :data-tooltip="isAttachMenuOpen ? undefined : t('Add files and more')"
          data-tooltip-shortcut="@"
          aria-haspopup="listbox"
          :aria-expanded="mention?.trigger === '+'"
          :aria-controls="isAttachMenuOpen ? addMenuId : undefined"
          :disabled="isInteractionDisabled"
          @mousedown.prevent
          @click="toggleAttachMenu"
        >
          <IconCodexPlus class="size-5" />
        </button>
        <OverlayTransition kind="menu">
          <ComposerAddMenu
            v-if="mention"
            :id="addMenuId"
            ref="addMenuRef"
            :anchor="composerShellRef"
            :trigger="addTriggerRef"
            :editor="inputRef"
            :query="mention.query"
            :cwd="props.cwd"
            :mobile="isMobile"
            :allow-goal="isGoalAttachAvailable"
            :plan-mode="isPlanModeSelected"
            :send-mode="isTurnInProgress ? activeInProgressMode : undefined"
            @close="closeFileMention"
            @select="onAddAction"
          />
        </OverlayTransition>

        <ComposerPermissionDropdown
          v-show="!isDictationRecording"
          :active-thread-id="props.activeThreadId"
          :cwd="props.cwd"
          :permission-context-ready="props.permissionContextReady"
          :model-id="props.selectedModel"
          :disabled="isComposerConfigDisabled"
          @update:permission-mode="emit('update:permission-mode', $event)"
          @updating="isUpdatingPermissions = $event"
          @permission-error="(threadId, error) => emit('permission-error', threadId, error)"
        />
        <span v-if="!isDictationRecording && isGoalMode && isGoalAttachAvailable" class="thread-composer-mode-divider" aria-hidden="true" />
        <button
          v-if="!isDictationRecording && isGoalMode && isGoalAttachAvailable"
          class="thread-composer-goal-toggle"
          type="button"
          :aria-label="t('Exit goal mode')"
          :data-tooltip="t('Exit goal mode')"
          :disabled="isComposerConfigDisabled"
          @mousedown.prevent
          @click="clearGoalMode"
        >
          <ComposerActionIcon name="goal" class="thread-composer-goal-icon" />
          <IconCodexXCircleFilled class="thread-composer-goal-exit-icon" aria-hidden="true" />
          <span class="thread-composer-goal-label">{{ t('Goal') }}</span>
        </button>

        <template v-if="!isDictationRecording">
          <button
            v-if="isPlanModeSelected"
            class="thread-composer-plan-chip"
            type="button"
            :aria-label="t('Turn plan mode off')"
            :data-tooltip="t('Turn plan mode off')"
            :disabled="isComposerConfigDisabled"
            @click="toggleCollaborationMode"
          >
            <ComposerActionIcon name="plan" />
            <span>{{ t('Plan mode') }}</span>
            <IconCodexX class="size-3.5" />
          </button>
          <ComposerSearchDropdown
            :key="draftId"
            ref="skillDropdownRef"
            :anchor="composerShellRef"
            :options="skillDropdownOptions"
            :selected-values="selectedSkillPaths"
            :search-placeholder="t('Search skills and prompts...')"
            :create-label="t('Add new prompt')"
            :allow-remove="true"
            :remove-label="t('Remove prompt')"
            :disabled="isComposerConfigDisabled"
            @close="inputRef?.focus()"
            @parent-dismiss="dismissSlashCommands"
            @parent-return="openSlashSubmenuId = ''"
            @toggle="onSkillDropdownToggle"
            @create="onCreatePrompt"
            @remove="onRemovePrompt"
          />
        </template>

        <div
          class="thread-composer-actions"
          :class="{ 'thread-composer-actions--recording': isDictationRecording }"
        >
          <div v-if="dictationState === 'recording'" class="thread-composer-dictation-waveform-wrap" aria-hidden="true">
            <canvas ref="dictationWaveformCanvasRef" class="thread-composer-dictation-waveform" />
          </div>

          <span v-if="dictationState === 'recording'" class="thread-composer-dictation-timer">
            {{ dictationDurationLabel }}
          </span>

          <button
            v-if="!isDictationRecording && showContextWindowUsage && contextUsageView && !isCompactSuggestionVisible"
            class="thread-composer-context-ring"
            type="button"
            :aria-label="contextUsageView.label"
            data-tooltip-kind="context"
            :data-tooltip="contextUsageView.tooltipText"
            :style="{ '--context-usage-used': contextUsageView.percentUsed + '%' }"
            @click="openStatusDialog"
            @keydown.enter.prevent="openStatusDialog"
            @keydown.space.prevent="openStatusDialog"
          >
            <span class="thread-composer-context-ring-gauge" aria-hidden="true">
              <span class="thread-composer-context-ring-core" />
            </span>
          </button>

          <ComposerModelPicker
            v-if="!isDictationRecording"
            :key="activeThreadId"
            ref="modelPickerRef"
            :models="models"
            :selected-model="selectedModel"
            :selected-reasoning-effort="selectedReasoningEffort"
            :selected-speed-mode="selectedSpeedMode"
            :is-updating-speed-mode="isUpdatingSpeedMode"
            :disabled="isComposerConfigDisabled"
            @model="emit('update:selected-model', $event)"
            @effort="emit('update:selected-reasoning-effort', $event)"
            @speed="emit('update:selected-speed-mode', $event)"
            @parent-dismiss="dismissSlashCommands"
            @parent-return="openSlashSubmenuId = ''"
            @parent-confirm="consumeSlashSubmenuToken"
          />

          <button
            v-if="isDictationAvailable"
            class="thread-composer-mic"
            :class="{
              'thread-composer-mic--active': dictationState === 'recording',
            }"
            type="button"
            :aria-label="dictationButtonLabel"
            :data-tooltip="dictationButtonLabel"
            :disabled="isInteractionDisabled"
            @click="onDictationToggle"
            @pointerdown="onDictationPressStart"
            @pointerup="onDictationPressEnd"
            @pointercancel="onDictationPressEnd"
          >
            <IconCodexStop
              v-if="dictationState === 'recording'"
              class="thread-composer-mic-icon thread-composer-mic-icon--stop"
            />
            <IconTablerMicrophone v-else class="thread-composer-mic-icon" />
          </button>

          <button
            v-if="shouldShowStopButton"
            class="thread-composer-stop"
            type="button"
            :aria-label="stopPendingLabel || t('Stop')"
            :data-tooltip="stopPendingLabel || t('Stop')"
            :disabled="!canInterruptTurn"
            @click="onInterrupt"
          >
            <span v-if="stopPendingLabel" class="thread-composer-stop-spinner" aria-hidden="true" />
            <IconCodexStop v-else class="thread-composer-stop-icon" />
          </button>
          <button
            v-else-if="shouldShowResumeButton"
            class="thread-composer-resume"
            type="button"
            :aria-label="t('Continue conversation')"
            :data-tooltip="t('Continue conversation')"
            :disabled="isSubmitting"
            @mousedown.prevent
            @click="onResume"
          >
            <IconCodexPause class="thread-composer-resume-icon" />
          </button>
          <button
            v-else
            class="thread-composer-submit"
            :class="{ 'thread-composer-submit--queue': !isGoalSubmission && isTurnInProgress && activeInProgressMode === 'queue' }"
            type="button"
            :aria-label="submitLabel"
            :data-tooltip="imageSubmitHint || submitTitle"
            :disabled="!canSubmit"
            @mousedown.prevent
            @click="onSubmit(isTurnInProgress ? activeInProgressMode : 'steer')"
          >
            <IconCodexArrowUp class="thread-composer-submit-icon" />
          </button>
        </div>
      </div>

    </div>
    <input
      :key="'files:' + draftGeneration"
      ref="photoLibraryInputRef"
      class="thread-composer-hidden-input"
      type="file"
      multiple
      :disabled="isInteractionDisabled"
      @change="onAttachmentPickerChange"
    />
    <input
      :key="'camera:' + draftGeneration"
      ref="cameraCaptureInputRef"
      class="thread-composer-hidden-input"
      type="file"
      accept="image/*"
      capture="environment"
      :disabled="isInteractionDisabled"
      @change="onAttachmentPickerChange"
    />
    <input
      :key="'folder:' + draftGeneration"
      ref="folderPickerInputRef"
      class="thread-composer-hidden-input"
      type="file"
      multiple
      webkitdirectory
      directory
      :disabled="isInteractionDisabled"
      @change="onAttachmentPickerChange"
    />

    <SketchComposerModal
      v-if="isSketchComposerOpen"
      @close="isSketchComposerOpen = false"
      @attach="onSketchAttached"
    />

    <OverlayTransition kind="preview">
      <ThreadImagePreview
        v-if="previewIndex !== null"
        :images="previewImages.map(image => image.previewUrl)"
        :initial-index="previewIndex"
        :allow-replace="!isInteractionDisabled"
        @replace="replacePreviewImage"
        @close="previewIndex = null"
      />
    </OverlayTransition>
  </form>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import type {
  CollaborationModeKind,
  CollaborationModeOption,
  ReasoningEffort,
  SpeedMode,
  UiModelOption,
  UiPersistentTurnStatus,
  UiRateLimitSnapshot,
  UiRateLimitWindow,
  UiThreadTokenUsage,
} from '../../types/codex'
import { useDictation } from '../../composables/useDictation'
import {
  assignProjectlessDraft, getDraftStorageKey, hasComposerDraftContent, newThreadDraftId,
  persistDraftForThread, type ComposerDraftSnapshot,
} from './threadComposerDraft'
import { isImageFile, useComposerImages } from './useComposerImages'
import {
  useComposerFileUploads,
  type ComposerFileAttachment,
  type ComposerFileUploadGroup,
} from './useComposerFileUploads'
import ComposerImageAttachment from './ComposerImageAttachment.vue'
import ThreadImagePreview from './ThreadImagePreview.vue'
import { useMobile } from '../../composables/useMobile'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import {
  createComposerPrompt,
  getComposerPrompts,
  removeComposerPrompt,
  type ComposerPromptInfo,
} from '../../api/codexGateway'
import IconTablerMicrophone from '../icons/IconTablerMicrophone.vue'
import {
  IconCodexArrowUp,
  IconCodexEdit,
  IconCodexExpand,
  IconCodexExpand2,
  IconCodexFolder,
  IconCodexPause,
  IconCodexPlus,
  IconCodexStop,
  IconCodexX,
  IconCodexXCircleFilled,
} from '../icons/codex'
import ComposerSearchDropdown from './ComposerSearchDropdown.vue'
import ComposerSlashMenu from './ComposerSlashMenu.vue'
import ComposerStatusDialog from './ComposerStatusDialog.vue'
import { modelSupportsFastMode, reasoningEffortLabel } from './modelMenuOptions'
import { moveMenuIndex } from './modelMenuKeyboard'
import ComposerActionIcon from './ComposerActionIcon.vue'
import ComposerAddMenu, { type AddAction } from './ComposerAddMenu.vue'
import { clearComposerMention, readComposerMention, type ComposerMention } from './composerMention'
import {
  COMPOSER_SLASH_COMMANDS,
  findSlashCommands,
  isSlashCommandAvailable,
  normalizeSlashRegistry,
  removeSlashCommandToken,
  parseGoalCommand,
  resolveSlashCommand,
  slashTokenAtCaret,
  type ComposerSlashCommand,
} from './slashCommands'
import { removeSlashSubmenuToken, slashSubmenuFor, type SlashSubmenuRequest } from './slashSubmenu'
import { isImeComposingKeydown } from '../../utils/keyboard'
import ComposerModelPicker from './ComposerModelPicker.vue'
import {
  EMPTY_COMPOSER_INPUT_HISTORY_CURSOR,
  isComposerHistoryCaretEdge,
  isComposerHistoryCaretBoundary,
  moveComposerInputHistory,
  readComposerHistoryPage,
  type ComposerHistoryMessage,
  type ComposerHistoryPage,
  type ComposerInputHistoryCursor,
} from './composerInputHistory'
import SketchComposerModal from './SketchComposerModal.vue'
import ComposerPermissionDropdown from './ComposerPermissionDropdown.vue'
import { registerEditableContextPasteHandler, runContextClipboardPaste, type EditableContextPasteRequest } from '../common/editableContextPaste'

type SkillSourceBadge = {
  badge: string
  badgeLabel: string
  badgeTone: 'repo' | 'system' | 'user' | 'prompt'
}

type SkillItem = { name: string; displayName?: string; description: string; path: string; scope?: string; enabled?: boolean }
type ContextUsageView = {
  label: string
  tooltipText: string
  percentUsed: number
}

const props = withDefaults(defineProps<{
  activeThreadId: string
  draftId?: string
  cwd?: string
  permissionContextReady?: boolean
  collaborationModes?: CollaborationModeOption[]
  selectedCollaborationMode: CollaborationModeKind
  models: UiModelOption[]
  selectedModel: string
  isSelectedModelSelectable?: boolean
  selectedReasoningEffort: ReasoningEffort | ''
  selectedSpeedMode: SpeedMode
  skills?: SkillItem[]
  threadTokenUsage?: UiThreadTokenUsage | null
  showContextWindowUsage?: boolean
  codexQuota?: UiRateLimitSnapshot | null
  isTurnInProgress?: boolean
  goalRetryPending?: boolean
  isCompactionPending?: boolean
  isStopPending?: boolean
  isInterruptingTurn?: boolean
  canResumeInterruptedTurn?: boolean
  isUpdatingSpeedMode?: boolean
  disabled?: boolean
  persistentTurnStatus?: UiPersistentTurnStatus | null
  /** Chronological user prompts used by ArrowUp/ArrowDown input history. */
  sentMessageHistory?: ComposerHistoryMessage[]
  hasMoreSentMessageHistory?: boolean
  isLoadingSentMessageHistory?: boolean
  isSubmitting?: boolean
  loadOlderSentMessageHistory?: () => Promise<void>
  sendWithEnter?: boolean
  inProgressSubmitMode?: 'steer' | 'queue'
  dictationEnabled?: boolean
  dictationClickToToggle?: boolean
  dictationAutoSend?: boolean
  dictationLanguage?: string
  /** Additional commands contributed by feature modules or integrations. */
  slashCommands?: ComposerSlashCommand[]
}>(), { permissionContextReady: true })

export type FileAttachment = ComposerFileAttachment

export type ComposerDraftPayload = ComposerDraftSnapshot

export type ComposerDraftSelection = {
  draftId: string
  snapshot: string
  start: number
  end: number
  direction: HTMLTextAreaElement['selectionDirection']
  scrollTop: number
}

export type SubmitPayload = {
  text: string
  imageUrls: string[]
  fileAttachments: FileAttachment[]
  skills: Array<{ name: string; path: string }>
  mode: 'steer' | 'queue'
  goalMode: boolean
}

export type ThreadComposerExposed = {
  assignDraftToProject: (cwd: string) => void
  hydrateDraft: (payload: ComposerDraftPayload) => void
  clearDraft: (textOnly?: boolean) => void
  appendTextToDraft: (text: string, options?: { preserveTrailing?: boolean }) => void
  openPromptPicker: () => void
  openModelPicker: () => void
  getDraftPayload: () => ComposerDraftPayload
  captureDraftSelection: () => ComposerDraftSelection | null
  restoreDraftSelection: (selection: ComposerDraftSelection) => void
  hasUnsavedDraft: () => boolean
}

const emit = defineEmits<{
  submit: [payload: SubmitPayload]
  'draft-edited': [draftId: string]
  command: [command: ComposerSlashCommand]
  interrupt: []
  resume: []
  'update:selected-collaboration-mode': [mode: CollaborationModeKind]
  'update:selected-model': [modelId: string]
  'update:selected-reasoning-effort': [effort: ReasoningEffort | '']
  'update:selected-speed-mode': [mode: SpeedMode]
  'update:permission-mode': [overrides: import('../../api/threadPermissions').ThreadPermissionOverrides | undefined]
  'permission-error': [threadId: string, error: unknown]
}>()
const { t } = useUiLanguage()

const PASTED_TEXT_FILE_THRESHOLD = 2000
const PROMPT_OPTION_PREFIX = 'prompt:'

const draft = ref('')
const composerInputHistoryCursor = ref<ComposerInputHistoryCursor>({ ...EMPTY_COMPOSER_INPUT_HISTORY_CURSOR })
let composerInputHistorySnapshot: ComposerHistoryPage | null = null
let historyPageRequest: symbol | null = null
let restoringThreadDraft = false
const {
  selectedImages, hasIncompleteImages, imageDraft, attachImage, retryImage, removeImage, replaceImages,
  previewImages, previewIndex, replacePreviewImage,
} = useComposerImages()
const {
  items: fileUploadItems,
  groups: folderUploadGroups,
  attachments: fileAttachments,
  pendingCount: pendingFileUploadCount,
  failedCount: failedFileUploadCount,
  addExistingAttachment,
  addFiles,
  addFolder,
  retry: retryFileUpload,
  remove: removeFileUpload,
  removeGroup: removeFileUploadGroup,
  groupItems,
  reset: resetFileUploads,
} = useComposerFileUploads()
const imageRow = ref<HTMLElement | null>(null)
const imageSubmitHint = computed(() => {
  if (!hasIncompleteImages.value) return ''
  return selectedImages.value.some(image => image.status === 'failed' || image.status === 'missing')
    ? t('Retry or remove failed images before sending') : t('Wait for images to upload')
})
const selectedSkills = ref<SkillItem[]>([])
const savedPrompts = ref<ComposerPromptInfo[]>([])

const dictationFeedback = ref('')
const isDragActive = ref(false)
const {
  state: dictationState,
  isSupported: isDictationSupported,
  recordingDurationMs,
  waveformCanvasRef: dictationWaveformCanvasRef,
  startRecording,
  stopRecording,
  toggleRecording,
  cancel: cancelDictation,
} = useDictation({
  getLanguage: () => props.dictationLanguage ?? 'auto',
  onTranscript: (text) => {
    draft.value = draft.value ? `${draft.value}\n${text}` : text
    dictationFeedback.value = ''
    if (props.dictationAutoSend !== false) {
      const mode = props.isTurnInProgress ? activeInProgressMode.value : 'steer'
      onSubmit(mode)
      return
    }
    nextTick(() => inputRef.value?.focus())
  },
  onEmpty: () => {
    dictationFeedback.value = props.dictationClickToToggle
      ? t('No speech detected. Click again after speaking.')
      : t('No speech detected. Hold the mic and speak.')
  },
  onError: (error) => {
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      dictationFeedback.value = t('Microphone access was denied.')
      return
    }
    dictationFeedback.value = error instanceof Error ? error.message : t('Dictation failed.')
  },
})
const composerShellRef = ref<HTMLElement | null>(null)
const addTriggerRef = ref<HTMLButtonElement | null>(null)
const photoLibraryInputRef = ref<HTMLInputElement | null>(null)
const cameraCaptureInputRef = ref<HTMLInputElement | null>(null)
const folderPickerInputRef = ref<HTMLInputElement | null>(null)
const inputRef = ref<HTMLTextAreaElement | null>(null)
let contextPasteRevision = 0
let contextPasteAction = 0
const skillDropdownRef = ref<InstanceType<typeof ComposerSearchDropdown> | null>(null)
const { isMobile } = useMobile()
const isSketchComposerOpen = ref(false)
const addMenuId = useId()
const addMenuRef = ref<InstanceType<typeof ComposerAddMenu> | null>(null)
const mention = ref<ComposerMention | null>(null)
const isAttachMenuOpen = computed(() => mention.value !== null)
const slashCommandHighlightedIndex = ref(0)
const isSlashCommandDismissed = ref(true)
const slashToken = ref<ReturnType<typeof slashTokenAtCaret>>(null)
const isStatusOpen = ref(false)
const isGoalMode = ref(false)
const isComposerExpanded = ref(false)
const isDraftOverflowing = ref(false)
const modelPickerRef = ref<InstanceType<typeof ComposerModelPicker> | null>(null)
const slashMenuRef = ref<InstanceType<typeof ComposerSlashMenu> | null>(null)
const openSlashSubmenuId = ref('')
let composerOverflowMeasurementQueued = false
const draftGeneration = ref(0)
let isHoldPressActive = false
let dragDepth = 0
const draftId = computed(() => props.draftId ?? props.activeThreadId)
let loadedDraftId = ''
let restoredProjectlessDraft = false

const isPlanModeSelected = computed(() => props.selectedCollaborationMode === 'plan')
const goalAttachCommand = computed(() => slashRegistry.value.find((command) => command.id === 'goal') ?? null)
const isGoalAttachAvailable = computed(() => Boolean(
  goalAttachCommand.value
  && isSlashCommandAvailable(goalAttachCommand.value, slashCommandContext.value),
))

const isPlanModeWaitingForModel = computed(() =>
  props.selectedCollaborationMode === 'plan' && props.selectedModel.trim().length === 0,
)
const isSelectedModelUnavailable = computed(() => props.isSelectedModelSelectable === false)

const selectedSkillPaths = computed(() => selectedSkills.value.map((s) => s.path))
const slashCurrentModel = computed(() => props.models.find(model => model.id === props.selectedModel && model.isSelectable))
const currentSupportsPersistent = computed(() => slashCurrentModel.value?.reasoningEfforts.includes('persistent') === true)
const persistentModels = computed(() => props.models.filter(model => model.isSelectable && model.reasoningEfforts.includes('persistent')))
const persistentModelChoiceAvailable = computed(() => !currentSupportsPersistent.value && persistentModels.value.length > 0)
const slashCommandContext = computed(() => ({
  hasActiveThread: Boolean(props.activeThreadId.trim()) && props.activeThreadId !== '__new-thread__',
  // The command token itself is not a draft. Restrict chat actions in a longer message.
  hasDraft: draft.value.trim().length > 0 && !/^\s*\/[^/\s]*\s*$/u.test(draft.value),
  hasModels: props.models.some(model => model.isSelectable),
  hasReasoningChoice: (slashCurrentModel.value?.reasoningEfforts.length ?? 0) > 1,
  supportsPersistent: persistentModels.value.length > 0,
  supportsFast: modelSupportsFastMode(slashCurrentModel.value),
  isTurnInProgress: props.isTurnInProgress || props.goalRetryPending,
}))
const slashRegistry = computed(() => normalizeSlashRegistry(
  props.slashCommands ?? [],
  COMPOSER_SLASH_COMMANDS.map(command => {
    let description = t(command.description)
    if (command.id === 'plan' && isPlanModeSelected.value) description = t('Turn plan mode off')
    if (command.id === 'fast' && props.selectedSpeedMode === 'fast') description = t('Return to standard speed')
    if (command.id === 'reasoning') description = reasoningEffortLabel(props.selectedReasoningEffort)
    if (command.id === 'compact' && contextUsageView.value) {
      description = t("Compact this chat's context ({usage}% full)", { usage: contextUsageView.value.percentUsed })
    }
    const title = command.id === 'persistent' ? 'Persistent' : t(command.label)
    return { ...command, title, description }
  }),
  savedPrompts.value.map(prompt => ({
    id: 'custom-prompt:' + prompt.path, name: '/prompts:' + prompt.name,
    label: 'prompts:' + prompt.name, description: prompt.description,
    group: 'Prompts', promptPath: prompt.path, searchAliases: [prompt.name],
  })),
))
const visibleSlashCommands = computed<ComposerSlashCommand[]>(() => {
  if (!slashToken.value || isSlashCommandDismissed.value || isAttachMenuOpen.value) return []
  return findSlashCommands(slashToken.value.token, slashCommandContext.value, slashRegistry.value)
})
const isSlashCommandOpen = computed(() => visibleSlashCommands.value.length > 0)
const isCompactSuggestionVisible = computed(() => visibleSlashCommands.value.some(command => command.id === 'compact'))
const selectedComposerCommand = computed(() => {
  const selected = visibleSlashCommands.value[slashCommandHighlightedIndex.value]
  if (!selected || slashToken.value?.token !== draft.value.trim()) return null
  return selected.id === 'goal' || selected.id === 'compact' ? selected : null
})
const isGoalSubmission = computed(() => selectedComposerCommand.value
  ? selectedComposerCommand.value.id === 'goal'
  : isGoalMode.value || Boolean(parseGoalCommand(draft.value)))
watch(visibleSlashCommands, (commands, previous) => {
  const previousId = previous?.[slashCommandHighlightedIndex.value]?.id
  const retained = previousId ? commands.findIndex(command => command.id === previousId) : -1
  const startsWithArchive = slashToken.value?.token === '/' && commands[0]?.id === 'archive'
  slashCommandHighlightedIndex.value = retained >= 0 ? retained : startsWithArchive ? -1 : 0
})
watch(draftId, () => {
  dismissSlashCommands()
  isStatusOpen.value = false
})
watch(isPlanModeSelected, (enabled) => {
  if (enabled) isGoalMode.value = false
})
const skillDropdownOptions = computed(() =>
  [
    ...(props.skills ?? []).map((s) => {
      const source = skillSourceBadge(s)
      return {
        value: s.path,
        label: s.name,
        description: s.description,
        badge: source.badge,
        badgeLabel: source.badgeLabel,
        badgeTone: source.badgeTone,
        removable: false,
      }
    }),
    ...savedPrompts.value.map((prompt) => ({
      value: promptOptionValue(prompt.path),
      label: prompt.name,
      description: prompt.description,
      badge: 'T',
      badgeLabel: t('Prompt'),
      badgeTone: 'prompt' as const,
      removable: true,
    })),
  ],
)

const isUpdatingPermissions = ref(false)
const isComposerReadyToSubmit = computed(() => {
  if (props.isCompactionPending) return false
  if (hasIncompleteImages.value) return false
  if (isUpdatingPermissions.value) return false
  if (props.disabled) return false
  if (props.isUpdatingSpeedMode) return false
  if (!props.activeThreadId) return false
  if (isPlanModeWaitingForModel.value) return false
  if (isSelectedModelUnavailable.value) return false
  if (pendingFileUploadCount.value > 0) return false
  if (failedFileUploadCount.value > 0) return false
  return true
})
const hasSubmitContent = computed(() =>
  draft.value.trim().length > 0 || selectedImages.value.length > 0 || fileAttachments.value.length > 0,
)
const canSubmit = computed(() => !props.isSubmitting && isComposerReadyToSubmit.value && hasSubmitContent.value)
const hasUnsavedDraft = computed(() =>
  hasSubmitContent.value
  || isGoalMode.value
  || selectedSkills.value.length > 0
  || fileUploadItems.value.length > 0,
)
const isInteractionDisabled = computed(() => props.disabled || !props.activeThreadId)
const isComposerConfigDisabled = computed(() => props.disabled || !props.activeThreadId)
const inProgressMode = computed<'steer' | 'queue'>(() =>
  props.inProgressSubmitMode === 'steer' ? 'steer' : 'queue',
)
const activeInProgressMode = ref<'steer' | 'queue'>(inProgressMode.value)
const submitLabel = computed(() => {
  if (selectedComposerCommand.value?.id === 'compact') return t('Compact')
  if (isGoalSubmission.value) return t('Set goal')
  return props.isTurnInProgress && activeInProgressMode.value === 'queue' ? t('Queue message') : t('Send message')
})
const submitTitle = computed(() => {
  if (isGoalSubmission.value || selectedComposerCommand.value) return submitLabel.value
  return props.isTurnInProgress ? t('Send') + ' ' + (activeInProgressMode.value === 'queue' ? t('Queue') : t('Steer')) : t('Send')
})
const isDictationRecording = computed(() => dictationState.value === 'recording')
const isDictationAvailable = computed(() => props.dictationEnabled === true && isDictationSupported.value)
const dictationButtonLabel = computed(() => {
  if (dictationState.value === 'recording') return t('Stop dictation')
  return props.dictationClickToToggle ? t('Click to dictate') : t('Hold to dictate')
})
const dictationErrorText = computed(() =>
  dictationState.value === 'idle' ? dictationFeedback.value.trim() : '',
)
const attachmentFeedbackText = computed(() => {
  if (failedFileUploadCount.value > 0) {
    return failedFileUploadCount.value === 1
      ? t('Could not attach file.')
      : `${t('Could not attach')} ${failedFileUploadCount.value} ${t('files.')}`
  }
  if (pendingFileUploadCount.value <= 0) return ''
  return pendingFileUploadCount.value === 1
    ? t('Attaching file...')
    : `${t('Attaching')} ${pendingFileUploadCount.value} ${t('files...')}`
})
const dictationDurationLabel = computed(() => {
  const totalSeconds = Math.max(0, Math.floor(recordingDurationMs.value / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
})

const placeholderText = computed(() => {
  if (!props.activeThreadId) return t('Select a thread to send a message')
  if (isGoalMode.value) return t('Describe your goal, define measurable outcomes for best results')
  if (props.isTurnInProgress && props.persistentTurnStatus?.isSleeping) return t('Send a message to wake Codex')
  if (isPlanModeWaitingForModel.value) return t('Loading models for plan mode...')
  if (isSelectedModelUnavailable.value) return t('Choose an available model before sending')
  if (isPlanModeSelected.value) return t('Describe your task to generate a plan...')
  return props.activeThreadId === '__new-thread__'
    ? t('Do anything')
    : t('Work with Codex')
})
const shouldShowStopButton = computed(() => props.isTurnInProgress === true && !hasSubmitContent.value)
const stopPendingLabel = computed(() => {
  if (props.isCompactionPending) return t('Compacting context')
  return props.isStopPending ? t('Saving thread before stop is available') : ''
})
const canInterruptTurn = computed(() =>
  shouldShowStopButton.value &&
  !props.disabled &&
  Boolean(props.activeThreadId) &&
  props.isInterruptingTurn !== true &&
  !stopPendingLabel.value,
)
const shouldShowResumeButton = computed(() =>
  props.canResumeInterruptedTurn === true && !props.isTurnInProgress && !props.isInterruptingTurn && !props.isStopPending
  && isComposerReadyToSubmit.value && !hasUnsavedDraft.value && dictationState.value === 'idle' && !isSketchComposerOpen.value,
)
const draftLineCount = computed(() => draft.value.split('\n').length)
const hasExpandedComposerToggle = computed(() =>
  isComposerExpanded.value || draftLineCount.value >= 6 || isDraftOverflowing.value,
)
const quotaSummaryText = computed(() => buildQuotaSummaryText(props.codexQuota ?? null))
const quotaWeeklyRefreshText = computed(() => '')
const quotaTooltipText = computed(() => buildQuotaTooltipText(props.codexQuota ?? null))
const contextUsageView = computed(() => buildContextUsageView(props.threadTokenUsage ?? null))

function formatPlanType(planType: string | null | undefined): string {
  if (!planType || planType === 'unknown') return ''
  if (planType === 'edu') return 'Education'
  return `${planType.slice(0, 1).toUpperCase()}${planType.slice(1)}`
}

function formatWindowSpan(windowMinutes: number | null): string {
  if (typeof windowMinutes !== 'number' || !Number.isFinite(windowMinutes) || windowMinutes <= 0) return ''
  if (windowMinutes % 1440 === 0) return `${windowMinutes / 1440}d`
  if (windowMinutes % 60 === 0) return `${windowMinutes / 60}h`
  return `${windowMinutes}m`
}

function formatResetTime(resetsAt: number | null): string {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return ''
  const resetMs = resetsAt * 1000
  const diffMs = resetMs - Date.now()
  if (diffMs <= 0) return 'resetting now'

  const totalMinutes = Math.round(diffMs / 60000)
  if (totalMinutes < 60) return `resets in ${Math.max(1, totalMinutes)}m`

  const totalHours = Math.round(totalMinutes / 60)
  if (totalHours < 48) return `resets in ${Math.max(1, totalHours)}h`

  const totalDays = Math.round(totalHours / 24)
  return `resets in ${Math.max(1, totalDays)}d`
}

function formatResetDate(resetsAt: number | null): string {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return ''
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(resetsAt * 1000))
}

function formatResetDateCompact(resetsAt: number | null): string {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return ''
  const date = new Date(resetsAt * 1000)
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

function pickWeeklyQuotaWindow(quota: UiRateLimitSnapshot): UiRateLimitWindow | null {
  const windows = [quota.primary, quota.secondary].filter((window): window is UiRateLimitWindow => window !== null)
  const exactWeekly = windows.find((window) => window.windowMinutes === 7 * 24 * 60)
  if (exactWeekly) return exactWeekly

  const longerWindows = windows
    .filter((window) => typeof window.windowMinutes === 'number' && window.windowMinutes >= 7 * 24 * 60)
    .sort((first, second) => (first.windowMinutes ?? 0) - (second.windowMinutes ?? 0))

  if (longerWindows[0]) return longerWindows[0]
  return quota.secondary ?? null
}

function formatWindowSummary(window: UiRateLimitWindow): string {
  const remainingPercent = Math.max(0, Math.min(100, 100 - Math.round(window.usedPercent)))
  const span = formatWindowSpan(window.windowMinutes)
  return span ? `${remainingPercent}% / ${span}` : `${remainingPercent}%`
}

function buildQuotaSummaryText(quota: UiRateLimitSnapshot | null): string {
  if (!quota) return ''

  const segments: string[] = []
  const plan = formatPlanType(quota.planType)
  if (plan) segments.push(plan)
  if (quota.primary) segments.push(formatWindowSummary(quota.primary))
  if (quota.secondary) segments.push(formatWindowSummary(quota.secondary))

  const weeklyWindow = pickWeeklyQuotaWindow(quota)
  const weeklyRefreshDate = formatResetDateCompact(weeklyWindow?.resetsAt ?? null)
  if (weeklyRefreshDate) {
    segments.push(weeklyRefreshDate)
  }

  if (segments.length === 0 && quota.credits?.unlimited) {
    segments.push('Unlimited credits')
  } else if (segments.length === 0 && quota.credits?.hasCredits && quota.credits.balance) {
    segments.push(`${quota.credits.balance} credits`)
  }

  return segments.join(' · ')
}

function buildQuotaTooltipText(quota: UiRateLimitSnapshot | null): string {
  if (!quota) return ''

  const lines: string[] = []
  const plan = formatPlanType(quota.planType)
  if (plan) {
    lines.push(`Plan: ${plan}`)
  }

  if (quota.primary) {
    const reset = formatResetTime(quota.primary.resetsAt)
    lines.push(`Primary window: ${formatWindowSummary(quota.primary)}${reset ? `, ${reset}` : ''}`)
  }

  if (quota.secondary) {
    const reset = formatResetTime(quota.secondary.resetsAt)
    lines.push(`Secondary window: ${formatWindowSummary(quota.secondary)}${reset ? `, ${reset}` : ''}`)
  }

  if (quota.credits?.unlimited) {
    lines.push('Credits: unlimited')
  } else if (quota.credits?.hasCredits && quota.credits.balance) {
    lines.push(`Credits: ${quota.credits.balance}`)
  }

  const weeklyWindow = pickWeeklyQuotaWindow(quota)
  if (weeklyWindow) {
    const weeklyRefreshDate = formatResetDate(weeklyWindow.resetsAt)
    if (weeklyRefreshDate) {
      lines.push(`Weekly refresh: ${weeklyRefreshDate}`)
    }
  }

  return lines.join('\n')
}

function buildQuotaWeeklyRefreshText(quota: UiRateLimitSnapshot | null): string {
  if (!quota) return ''
  const weeklyWindow = pickWeeklyQuotaWindow(quota)
  if (!weeklyWindow) return ''
  const weeklyRefreshDate = formatResetDate(weeklyWindow.resetsAt)
  return weeklyRefreshDate ? `Weekly refresh ${weeklyRefreshDate}` : ''
}

function formatCompactTokenCount(value: number): string {
  if (!Number.isFinite(value)) return '0'
  const absValue = Math.abs(value)
  if (absValue >= 1_000_000) {
    const compact = absValue >= 10_000_000 ? (value / 1_000_000).toFixed(0) : (value / 1_000_000).toFixed(1)
    return `${compact.replace(/\.0$/, '')}M`
  }
  if (absValue >= 1_000) {
    const compact = absValue >= 100_000 ? (value / 1_000).toFixed(0) : (value / 1_000).toFixed(1)
    return `${compact.replace(/\.0$/, '')}k`
  }
  return String(Math.round(value))
}

function buildContextUsageView(
  usage: UiThreadTokenUsage | null,
): ContextUsageView | null {
  if (!usage || !Number.isFinite(usage.last.totalTokens)) return null

  const contextWindow = usage.modelContextWindow ?? null
  if (typeof contextWindow !== 'number' || !Number.isFinite(contextWindow) || contextWindow <= 0) return null

  const tokensInContext = Math.max(0, usage.last.totalTokens)
  const percentUsed = Math.round(100 * Math.min(tokensInContext, contextWindow) / contextWindow)
  const compactUsed = formatCompactTokenCount(tokensInContext)
  const compactWindow = formatCompactTokenCount(contextWindow)
  const label = t('Context window')
  const detailText = t('{used} / {total} tokens', {
    used: compactUsed,
    total: compactWindow,
  })
  const percentText = t('{percent}% used', { percent: percentUsed })
  const compressionText = t('Codex automatically compacts context')

  return {
    label,
    tooltipText: [label, percentText, detailText, compressionText].join('\n'),
    percentUsed,
  }
}

function onSubmit(mode: 'steer' | 'queue' = 'steer'): void {
  if (hasIncompleteImages.value) return
  if (pendingFileUploadCount.value > 0 || failedFileUploadCount.value > 0) return
  if (isUpdatingPermissions.value) return
  const text = draft.value.trim()
  const slashCommand = resolveSlashCommand(text, slashRegistry.value) ?? selectedComposerCommand.value
  if (slashCommand) {
    executeSlashCommand(slashCommand)
    return
  }
  if (!canSubmit.value) return
  historyPageRequest = null
  emit('submit', {
    ...getCurrentDraftPayload(),
    text,
    mode,
    goalMode: isGoalMode.value,
  })
  closeFileMention()
  if (isMobile.value) {
    inputRef.value?.blur()
    return
  }
  nextTick(() => inputRef.value?.focus())
}

function onEditorBlur(event: FocusEvent): void {
  if (openSlashSubmenuId.value || event.relatedTarget === inputRef.value || slashMenuRef.value?.contains(event.relatedTarget)) return
  dismissSlashCommands()
}

function dismissSlashCommands(): void {
  if (openSlashSubmenuId.value === 'prompt') skillDropdownRef.value?.close()
  else if (openSlashSubmenuId.value) modelPickerRef.value?.close()
  isSlashCommandDismissed.value = true
  slashToken.value = null
  openSlashSubmenuId.value = ''
}

function openSlashSubmenu(
  command: ComposerSlashCommand,
  anchor: HTMLButtonElement,
  submenu: SlashSubmenuRequest,
): void {
  if (isInteractionDisabled.value || isUpdatingPermissions.value) return
  openSlashSubmenuId.value = command.id
  if (submenu.view === 'prompts') skillDropdownRef.value?.open(anchor)
  else modelPickerRef.value?.openFromSlash(submenu.view, anchor, submenu.persistentOnly)
}

function dismissSlashMenuFromRow(): void {
  dismissSlashCommands()
  void nextTick(() => inputRef.value?.focus({ preventScroll: true }))
}

function consumeSlashSubmenuToken(insert = ''): void {
  if (!openSlashSubmenuId.value) return
  const result = removeSlashSubmenuToken(draft.value, slashToken.value, insert)
  dismissSlashCommands()
  if (result.consumed) {
    draft.value = result.text
    resetComposerHistory()
  }
  closeFileMention()
  void nextTick(() => {
    inputRef.value?.focus({ preventScroll: true })
    if (result.consumed) inputRef.value?.setSelectionRange(result.caret, result.caret)
  })
}

function executeSlashCommand(command: ComposerSlashCommand): void {
  if (isInteractionDisabled.value || isUpdatingPermissions.value) return

  if (!isSlashCommandAvailable(command, slashCommandContext.value)) {
    dictationFeedback.value = command.requiresThread && !slashCommandContext.value.hasActiveThread
      ? t('This command requires an open conversation.')
      : t('This command is unavailable here.')
    return
  }

  const submenu = slashSubmenuFor(command.id, persistentModelChoiceAvailable.value)
  if (submenu) {
    const anchor = slashMenuRef.value?.getOptionElement(command.id)
    if (anchor) {
      openSlashSubmenu(command, anchor, submenu)
      return
    }
    // An exact command can also be submitted from a restored draft or after
    // Escape. Mount its row again before asking the child to position itself.
    const token = slashTokenAtCaret(draft.value, draft.value.trimEnd().length)
    if (!token) return
    slashToken.value = token
    isSlashCommandDismissed.value = false
    void nextTick(() => {
      const restoredAnchor = slashMenuRef.value?.getOptionElement(command.id)
      if (restoredAnchor) openSlashSubmenu(command, restoredAnchor, submenu)
    })
    return
  }

  const range = slashToken.value
  if (range && draft.value.slice(range.from, range.to) !== range.token) return dismissSlashCommands()
  if (command.id === 'goal') {
    const hasObjective = command.goalObjective !== undefined
    if (hasObjective && !canSubmit.value) return
    isGoalMode.value = !hasObjective
    if (isPlanModeSelected.value) emit('update:selected-collaboration-mode', 'default')
    if (hasObjective) {
      resetComposerHistory()
      dismissSlashCommands()
      closeFileMention()
      emit('command', command)
      return
    } else if (range) {
      draft.value = draft.value.slice(0, range.from) + draft.value.slice(range.to)
    } else {
      draft.value = draft.value.replace(/^\s*\/goal(?:\s+|$)/iu, '')
    }
    resetComposerHistory()
    dismissSlashCommands()
    closeFileMention()
    persistDraftForThread(draftId.value, getCurrentDraftPayload())
    void nextTick(() => inputRef.value?.focus())
    return
  }
  // Only remove the chosen token. Commands such as /model work mid-message.
  const prompt = command.promptPath ? savedPrompts.value.find(row => row.path === command.promptPath) : null
  const insert = prompt?.content ?? ''
  draft.value = range ? draft.value.slice(0, range.from) + insert + draft.value.slice(range.to)
    : insert + removeSlashCommandToken(draft.value)
  dismissSlashCommands()
  closeFileMention()
  persistDraftForThread(draftId.value, getCurrentDraftPayload())
  if (range) {
    const caret = range.from + insert.length
    void nextTick(() => inputRef.value?.setSelectionRange(caret, caret))
  }
  if (prompt) return
  if (command.modelId) {
    emit('update:selected-model', command.modelId)
    emit('update:selected-reasoning-effort', 'persistent')
    return
  }
  switch (command.id) {
    case 'status': isStatusOpen.value = true; break
    case 'sketch': openSketchComposer(); break
    default: emit('command', command)
  }
}

function openStatusDialog(): void {
  if (props.showContextWindowUsage !== true || !contextUsageView.value) return
  isStatusOpen.value = true
}

function openPromptPicker(): void {
  skillDropdownRef.value?.open()
}

function setActiveInProgressMode(mode: 'steer' | 'queue'): void {
  activeInProgressMode.value = mode
}

function replaceDraftState(payload: ComposerDraftPayload): void {
  draftGeneration.value += 1
  resetComposerHistory()
  isSketchComposerOpen.value = false
  resetDragState()
  draft.value = payload.text
  isGoalMode.value = payload.goalMode === true
  replaceImages(payload)
  selectedSkills.value = payload.skills.map((skill) => (
    (props.skills ?? []).find((item) => item.path === skill.path)
    ?? { name: skill.name, displayName: undefined, description: '', path: skill.path }
  ))
  resetFileUploads(payload.fileAttachments.map((attachment) => ({ ...attachment })))
  dictationFeedback.value = ''
  closeFileMention()
}

function clearDraftState(): void {
  replaceDraftState({
    text: '',
    imageUrls: [],
    fileAttachments: [],
    skills: [],
    goalMode: false,
  })
  isComposerExpanded.value = false
}

function clearDraft(textOnly = false): void {
  if (textOnly) {
    draft.value = ''
    isGoalMode.value = false
    persistDraftForThread(draftId.value, getCurrentDraftPayload())
    return
  }
  clearPersistedDraftForThread(draftId.value)
  clearDraftState()
}

function loadPersistedDraftForThread(threadId: string): ComposerDraftPayload | null {
  if (typeof window === 'undefined') return null
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId) return null
  try {
    const raw = window.localStorage.getItem(getDraftStorageKey(normalizedThreadId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ComposerDraftPayload> | string
    if (typeof parsed === 'string') {
      return {
        text: parsed,
        imageUrls: [],
        fileAttachments: [],
        skills: [],
        goalMode: false,
      }
    }
    return {
      text: typeof parsed.text === 'string' ? parsed.text : '',
      goalMode: parsed.goalMode === true,
      imageUrls: Array.isArray(parsed.imageUrls)
        ? parsed.imageUrls.filter((url): url is string => typeof url === 'string')
        : [],
      incompleteImages: parsed.incompleteImages,
      fileAttachments: Array.isArray(parsed.fileAttachments)
        ? parsed.fileAttachments.filter((attachment): attachment is FileAttachment => (
          Boolean(attachment)
          && typeof attachment.label === 'string'
          && typeof attachment.path === 'string'
          && typeof attachment.fsPath === 'string'
        ))
        : [],
      skills: Array.isArray(parsed.skills)
        ? parsed.skills.filter((skill): skill is { name: string; path: string } => (
          Boolean(skill)
          && typeof skill.name === 'string'
          && typeof skill.path === 'string'
        ))
        : [],
    }
  } catch {
    return null
  }
}

function clearPersistedDraftForThread(threadId: string): void {
  persistDraftForThread(threadId, {
    text: '',
    imageUrls: [],
    fileAttachments: [],
    skills: [],
  })
}

function getCurrentDraftPayload(): ComposerDraftPayload {
  return {
    text: draft.value,
    goalMode: isGoalMode.value,
    ...imageDraft.value,
    fileAttachments: fileAttachments.value.map((attachment) => ({ ...attachment })),
    skills: selectedSkills.value.map((skill) => ({ name: skill.name, path: skill.path })),
  }
}

function captureDraftSelection(): ComposerDraftSelection | null {
  const input = inputRef.value
  if (!input || !input.value || input.value !== draft.value) return null
  return {
    draftId: draftId.value,
    snapshot: JSON.stringify(getCurrentDraftPayload()),
    start: input.selectionStart,
    end: input.selectionEnd,
    direction: input.selectionDirection,
    scrollTop: input.scrollTop,
  }
}

function restoreDraftSelection(selection: ComposerDraftSelection): void {
  const input = inputRef.value
  if (!input || input.value !== draft.value || draftId.value !== selection.draftId
    || JSON.stringify(getCurrentDraftPayload()) !== selection.snapshot) return
  input.setSelectionRange(selection.start, selection.end, selection.direction)
  input.scrollTop = selection.scrollTop
}

function onInterrupt(): void {
  if (!canInterruptTurn.value) return
  emit('interrupt')
}

function onResume(): void {
  if (!shouldShowResumeButton.value || props.isSubmitting) return
  emit('resume')
}

function updateComposerOverflowState(): void {
  const input = inputRef.value
  if (!input) {
    isDraftOverflowing.value = false
    return
  }

  if (isComposerExpanded.value) {
    input.style.height = ''
    input.style.overflowY = 'auto'
    isDraftOverflowing.value = false
    return
  }

  // Measure once at the natural height. Reading again after writing the
  // new height forces a second layout for each keystroke.
  if (input.style.height) input.style.height = ''
  const minHeight = 52
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
  const maxHeight = Math.max(minHeight, Math.floor(viewportHeight * 0.25)) // Match min-h-[52px] and max-h-[25vh].
  const scrollHeight = input.scrollHeight
  const overflowing = scrollHeight > maxHeight + 2
  const nextHeight = Math.min(scrollHeight, maxHeight)
  if (nextHeight > minHeight) input.style.height = `${nextHeight}px`
  input.style.overflowY = overflowing ? 'auto' : 'hidden'
  isDraftOverflowing.value = overflowing
}

function queueComposerOverflowMeasurement(): void {
  if (composerOverflowMeasurementQueued) return
  composerOverflowMeasurementQueued = true
  void nextTick(() => {
    composerOverflowMeasurementQueued = false
    updateComposerOverflowState()
  })
}

function toggleComposerExpanded(): void {
  if (isInteractionDisabled.value) return
  isComposerExpanded.value = !isComposerExpanded.value
  void nextTick(() => inputRef.value?.focus())
}

function toggleCollaborationMode(): void {
  if (isPlanModeSelected.value) isGoalMode.value = false
  emit('update:selected-collaboration-mode', isPlanModeSelected.value ? 'default' : 'plan')
  void nextTick(() => inputRef.value?.focus())
}

function clearGoalMode(): void {
  if (isInteractionDisabled.value) return
  isGoalMode.value = false
  persistDraftForThread(draftId.value, getCurrentDraftPayload())
  void nextTick(() => inputRef.value?.focus())
}

function onDictationToggle(): void {
  if (!isDictationAvailable.value) return
  if (!props.dictationClickToToggle) return
  if (dictationFeedback.value) {
    dictationFeedback.value = ''
  }
  toggleRecording()
}

function removeHoldDictationListeners(): void {
  if (typeof window === 'undefined') return
  window.removeEventListener('pointerup', onDictationPressEnd)
  window.removeEventListener('pointercancel', onDictationPressEnd)
  window.removeEventListener('blur', onDictationPressEnd)
}

function onDictationPressStart(event: PointerEvent): void {
  if (!isDictationAvailable.value) return
  if (props.dictationClickToToggle) return
  event.preventDefault()
  if (isHoldPressActive) return
  isHoldPressActive = true
  const target = event.currentTarget as HTMLElement | null
  if (target) {
    try {
      target.setPointerCapture(event.pointerId)
    } catch {
      // Ignore if pointer cannot be captured in the current environment.
    }
  }
  if (dictationFeedback.value) {
    dictationFeedback.value = ''
  }
  window.addEventListener('pointerup', onDictationPressEnd)
  window.addEventListener('pointercancel', onDictationPressEnd)
  window.addEventListener('blur', onDictationPressEnd)
  void startRecording()
}

function onDictationPressEnd(): void {
  if (!isDictationAvailable.value && !isHoldPressActive) return
  if (props.dictationClickToToggle) return
  if (!isHoldPressActive) return
  isHoldPressActive = false
  window.removeEventListener('pointerup', onDictationPressEnd)
  window.removeEventListener('pointercancel', onDictationPressEnd)
  window.removeEventListener('blur', onDictationPressEnd)
  stopRecording()
}

function toggleAttachMenu(): void {
  const input = inputRef.value
  if (!input || isInteractionDisabled.value) return
  if (mention.value?.trigger === '+') {
    closeFileMention()
    return
  }
  resetComposerHistory()
  isSlashCommandDismissed.value = true
  const from = input.selectionStart
  input.setSelectionRange(from, from)
  mention.value = { trigger: '+', from, to: from, query: '' }
  if (isMobile.value && window.matchMedia('(pointer: coarse)').matches) input.blur()
  else input.focus()
}

function onAddAction(action: AddAction, path?: string): void {
  if (isInteractionDisabled.value) return
  const range = mention.value
  closeFileMention()
  if (range) {
    draft.value = clearComposerMention(draft.value, range)
    void nextTick(() => inputRef.value?.setSelectionRange(range.from, range.from))
  }
  switch (action) {
    case 'files': return triggerPhotoLibrary()
    case 'folder': return triggerFolderPicker()
    case 'camera': return triggerCameraCapture()
    case 'goal':
      if (isGoalAttachAvailable.value && goalAttachCommand.value) {
        isGoalMode.value = true
        if (isPlanModeSelected.value) emit('update:selected-collaboration-mode', 'default')
        persistDraftForThread(draftId.value, getCurrentDraftPayload())
      }
      break
    case 'plan': return toggleCollaborationMode()
    case 'sketch': return openSketchComposer()
    case 'skills': return openPromptPicker()
    case 'mode':
      setActiveInProgressMode(activeInProgressMode.value === 'queue' ? 'steer' : 'queue')
      break
    case 'mention':
      if (path) addFileAttachment(path)
      break
  }
  void nextTick(() => inputRef.value?.focus())
}

function openSketchComposer(): void {
  closeFileMention()
  isSketchComposerOpen.value = true
}

function onSketchAttached(file: File): void {
  if (!isSketchComposerOpen.value) return
  attachIncomingFiles([file])
  isSketchComposerOpen.value = false
}

function triggerPhotoLibrary(): void {
  photoLibraryInputRef.value?.click()
}

function triggerCameraCapture(): void {
  cameraCaptureInputRef.value?.click()
}

function triggerFolderPicker(): void {
  folderPickerInputRef.value?.click()
}

function removeSkill(path: string): void {
  selectedSkills.value = selectedSkills.value.filter((s) => s.path !== path)
}

function skillMarkdownPath(path: string): string {
  const trimmed = path.trim()
  if (!trimmed) return ''
  return trimmed.endsWith('/SKILL.md') ? trimmed : `${trimmed.replace(/\/+$/, '')}/SKILL.md`
}

function openSkillMarkdown(skill: SkillItem): void {
  const markdownPath = skillMarkdownPath(skill.path)
  if (!markdownPath || typeof window === 'undefined') return
  window.open(`/codex-local-browse${encodeURI(markdownPath)}`, '_blank', 'noopener,noreferrer')
}

function addFileAttachment(filePath: string, customLabel?: string): void {
  addExistingAttachment(filePath, customLabel)
}

function normalizeSelectedFiles(files: FileList | File[] | null | undefined): File[] {
  if (!files) return []
  return Array.from(files)
}

function createPastedTextFileName(): string {
  const now = new Date()
  const timestamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('-')
  return `pasted-text-${timestamp}.txt`
}

function attachIncomingFiles(files: FileList | File[] | null | undefined): void {
  const normalizedFiles = normalizeSelectedFiles(files)
  if (isInteractionDisabled.value || normalizedFiles.length === 0) return
  closeFileMention()
  const documents = normalizedFiles.filter(file => !isImageFile(file))
  addFiles(documents.map(file => ({ file })))
  for (const file of normalizedFiles.filter(isImageFile)) attachImage(file)
  void nextTick(() => {
    if (imageRow.value) imageRow.value.scrollLeft = imageRow.value.scrollWidth
  })
}

function resetDragState(): void {
  dragDepth = 0
  isDragActive.value = false
}

function hasFilePayload(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false
  return Array.from(dataTransfer.types ?? []).includes('Files')
}

function addFolderFiles(files: FileList | null): void {
  if (!files || files.length === 0) return
  const rows = Array.from(files)
  addFolder(rows)
}

function getFolderUploadMeta(group: ComposerFileUploadGroup): string {
  const groupRows = groupItems(group)
  const total = groupRows.length
  const done = groupRows.filter(item => item.status === 'ready').length
  const failed = groupRows.filter(item => item.status === 'failed').length
  const pending = groupRows.some(item => item.status === 'uploading' || item.status === 'processing')
  if (pending) return `${t('Uploading…')} (${done}/${total})`
  if (failed > 0) return `${failed} ${t('failed')} · ${done}/${total}`
  return t('{done} of {total} files attached', { done, total })
}

function onAttachmentPickerChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  if (!input) return
  if (!isInteractionDisabled.value) {
    if (input === folderPickerInputRef.value) void addFolderFiles(input.files)
    else if (input === photoLibraryInputRef.value || input === cameraCaptureInputRef.value) attachIncomingFiles(input.files)
  }
  input.value = ''
}

function onInputDragEnter(event: DragEvent): void {
  if (isInteractionDisabled.value || !hasFilePayload(event.dataTransfer)) return
  event.preventDefault()
  dragDepth += 1
  isDragActive.value = true
}

function onInputDragOver(event: DragEvent): void {
  if (isInteractionDisabled.value || !hasFilePayload(event.dataTransfer)) return
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy'
  }
  isDragActive.value = true
}

function onInputDragLeave(event: DragEvent): void {
  if (!isDragActive.value) return
  event.preventDefault()
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) {
    resetDragState()
  }
}

function onInputDrop(event: DragEvent): void {
  if (isInteractionDisabled.value || !hasFilePayload(event.dataTransfer)) return
  event.preventDefault()
  resetDragState()
  attachIncomingFiles(event.dataTransfer?.files ?? null)
}

function onWindowDragCleanup(): void {
  if (!isDragActive.value && dragDepth === 0) return
  resetDragState()
}

function onInputPaste(event: ClipboardEvent): void {
  if (isInteractionDisabled.value) return
  const plainText = event.clipboardData?.getData('text/plain') ?? ''
  const imageFiles = Array.from(event.clipboardData?.files ?? []).filter(isImageFile)
  if (imageFiles.length === 0) {
    for (const item of Array.from(event.clipboardData?.items ?? [])) {
      const file = item.kind === 'file' ? item.getAsFile() : null
      if (file && isImageFile(file)) imageFiles.push(file)
    }
  }
  const textFile = pastedTextAttachment(plainText)
  if (textFile) {
    event.preventDefault()
    attachIncomingFiles([textFile, ...imageFiles])
    return
  }
  if (imageFiles.length === 0) return
  if (!plainText) {
    event.preventDefault()
  }
  attachIncomingFiles(imageFiles)
}

function pastedTextAttachment(plainText: string): File | null {
  if (plainText.length < PASTED_TEXT_FILE_THRESHOLD) return null
  const input = inputRef.value
  const isGoalPaste = isGoalMode.value || (input
    && parseGoalCommand(input.value.slice(0, input.selectionStart) + plainText + input.value.slice(input.selectionEnd)))
  return isGoalPaste ? null : new File([plainText], createPastedTextFileName(), {
    type: 'text/plain',
    lastModified: Date.now(),
  })
}

function pasteFromContextMenu(request: EditableContextPasteRequest): Promise<boolean> {
  const input = inputRef.value
  const currentDraftId = draftId.value
  const currentThreadId = props.activeThreadId
  const generation = draftGeneration.value
  const revision = contextPasteRevision
  const action = ++contextPasteAction
  const isCurrent = () => request.isCurrent() && !!input?.isConnected && inputRef.value === input
    && !isInteractionDisabled.value && !input.disabled && !input.readOnly && !restoringThreadDraft
    && draftId.value === currentDraftId && props.activeThreadId === currentThreadId && draftGeneration.value === generation
    && contextPasteRevision === revision && contextPasteAction === action
  return runContextClipboardPaste({ ...request, isCurrent }, navigator.clipboard, ({ text, images }) => {
    const textFile = pastedTextAttachment(text)
    if (textFile) {
      attachIncomingFiles([textFile, ...images])
      return true
    }
    // Apply the complete payload after one validation. Inserting text fires
    // the draft watcher itself; it must not discard images from this paste.
    if (text && !request.insertText(text)) return false
    if (images.length) attachIncomingFiles(images)
    return true
  })
}

watch(inputRef, (input, _, onCleanup) => {
  if (input) onCleanup(registerEditableContextPasteHandler(input, pasteFromContextMenu))
}, { flush: 'post' })

// Catch edits that return to the same text and switches away and back. Upload
// progress alone does not change the draft recipient or cancel a pending paste.
watch([draft, isGoalMode, draftId, () => props.activeThreadId, draftGeneration,
  () => selectedImages.value.map(image => image.id).join(','),
  () => fileUploadItems.value.map(file => file.id).join(','),
  () => selectedSkills.value.map(skill => skill.path).join('\n'),
  isInteractionDisabled,
], () => { contextPasteRevision++ }, { flush: 'sync' })

function resetComposerHistory(): void {
  historyPageRequest = null
  composerInputHistoryCursor.value = { ...EMPTY_COMPOSER_INPUT_HISTORY_CURSOR }
  composerInputHistorySnapshot = null
}

function onDraftEdit(): void {
  historyPageRequest = null
  if (!restoringThreadDraft) emit('draft-edited', draftId.value)
}

function onInputCompositionStart(): void {
  // v-model delays the draft update during IME composition, including an
  // edit that is later cancelled back to the original text and selection.
  contextPasteRevision++
  onDraftEdit()
}

function onInputChange(event?: Event): void {
  resetComposerHistory()
  const input = inputRef.value
  slashToken.value = input && !restoringThreadDraft && !parseGoalCommand(input.value)?.objective
    ? slashTokenAtCaret(input.value, input.selectionStart, input.selectionEnd)
    : null
  isSlashCommandDismissed.value = !slashToken.value
  openSlashSubmenuId.value = ''
  slashCommandHighlightedIndex.value = -1
  if (dictationFeedback.value) {
    dictationFeedback.value = ''
  }
  // v-model defers draft changes during IME composition. All other changes
  // are already measured by the draft watcher, including programmatic edits.
  if (event && 'isComposing' in event && event.isComposing) queueComposerOverflowMeasurement()
  updateFileMentionState()
}

function onInputKeydown(event: KeyboardEvent): void {
  if (isImeComposingKeydown(event)) {
    event.stopPropagation()
    return
  }

  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'u') {
    event.preventDefault()
    onAddAction('files')
    return
  }
  if (addMenuRef.value?.handleKey(event)) return

  if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && handleComposerInputHistory(event)) {
    return
  }

  if (isSlashCommandOpen.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      dismissSlashCommands()
      return
    }
    if (event.key === 'ArrowRight') {
      const command = visibleSlashCommands.value[slashCommandHighlightedIndex.value]
      const submenu = command ? slashSubmenuFor(command.id, persistentModelChoiceAvailable.value) : null
      const anchor = command ? slashMenuRef.value?.getOptionElement(command.id) : null
      if (command && submenu && anchor) {
        event.preventDefault()
        event.stopPropagation()
        openSlashSubmenu(command, anchor, submenu)
        return
      }
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      slashCommandHighlightedIndex.value = moveMenuIndex(slashCommandHighlightedIndex.value,
        event.key === 'ArrowDown' ? 1 : -1, visibleSlashCommands.value.length)
      return
    }
    if (!event.shiftKey && (event.key === 'Enter' || event.key === 'Tab')) {
      event.preventDefault()
      const command = visibleSlashCommands.value[slashCommandHighlightedIndex.value]
      if (command) executeSlashCommand(command)
      return
    }
  }

  if (event.key === 'Escape' && isStatusOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    isStatusOpen.value = false
    return
  }

  const shouldSend = props.sendWithEnter !== false
    ? event.key === 'Enter' && !event.shiftKey
    : event.key === 'Enter' && (event.metaKey || event.ctrlKey)
  if (shouldSend) {
    event.preventDefault()
    onSubmit(props.isTurnInProgress ? activeInProgressMode.value : 'steer')
    return
  }
}

function isCaretAtHistoryBoundary(event: KeyboardEvent): boolean {
  const input = event.currentTarget instanceof HTMLTextAreaElement
    ? event.currentTarget
    : inputRef.value
  if (!input) return false
  return isComposerHistoryCaretBoundary(
    draft.value,
    input.selectionStart,
    input.selectionEnd,
    event.key as 'ArrowUp' | 'ArrowDown',
  )
}

function isCaretAtHistoryEdge(event: KeyboardEvent): boolean {
  const input = event.currentTarget instanceof HTMLTextAreaElement
    ? event.currentTarget
    : inputRef.value
  return Boolean(input && isComposerHistoryCaretEdge(
    draft.value,
    input.selectionStart,
    input.selectionEnd,
  ))
}

function handleComposerInputHistory(event: KeyboardEvent): boolean {
  if (modelPickerRef.value?.isOpen || isAttachMenuOpen.value || isSketchComposerOpen.value) return false
  if (isSlashCommandOpen.value) return false
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false
  if (composerInputHistoryCursor.value.index < 0) {
    if (!isCaretAtHistoryBoundary(event)) return false
  } else if (!isCaretAtHistoryEdge(event)) {
    return false
  }
  const isStartingHistory = composerInputHistoryCursor.value.index < 0
  const direction = event.key === 'ArrowUp' ? -1 : 1
  if (isStartingHistory && direction > 0) return false
  const cursor = composerInputHistoryCursor.value
  const page = isStartingHistory || (cursor.index === 0 && direction < 0)
    ? readComposerHistoryPage(props.sentMessageHistory, composerInputHistorySnapshot)
    : composerInputHistorySnapshot
  if (!page) return false
  const offset = isStartingHistory ? 0 : page.texts.length - (composerInputHistorySnapshot?.texts.length ?? 0)
  if (direction < 0 && (page.texts.length === 0 || cursor.index + offset === 0)
      && props.hasMoreSentMessageHistory && props.loadOlderSentMessageHistory) {
    event.preventDefault()
    if (!historyPageRequest && props.isLoadingSentMessageHistory !== true) {
      void loadOlderComposerInputHistory()
    }
    return true
  }
  const result = moveComposerInputHistory(
    page.texts,
    draft.value,
    { ...cursor, index: cursor.index + offset },
    direction,
  )
  if (!result.handled) return false
  event.preventDefault()
  applyComposerHistory(page, result.draft, result.cursor)
  return true
}

function applyComposerHistory(page: ComposerHistoryPage, text: string, cursor: ComposerInputHistoryCursor): void {
  historyPageRequest = null
  composerInputHistorySnapshot = cursor.index < 0 ? null : page
  draft.value = text
  composerInputHistoryCursor.value = cursor
  void nextTick(() => {
    const input = inputRef.value
    if (!input || document.activeElement !== input) return
    const caret = input.value.length
    input.setSelectionRange(caret, caret)
  })
}

async function loadOlderComposerInputHistory(): Promise<void> {
  const loadOlder = props.loadOlderSentMessageHistory
  const input = inputRef.value
  if (!loadOlder || historyPageRequest || !input) return
  const request = Symbol()
  historyPageRequest = request
  const caret = input.selectionStart
  try {
    await loadOlder()
    await nextTick()
    if (historyPageRequest !== request || document.activeElement !== input
      || input.selectionStart !== caret || input.selectionEnd !== caret) return
    const page = readComposerHistoryPage(props.sentMessageHistory, composerInputHistorySnapshot)
    const nextIndex = page.texts.length - (composerInputHistorySnapshot?.texts.length ?? 0) - 1
    const nextMessage = page.texts[nextIndex]
    if (nextMessage === undefined) return
    const draftBeforeHistory = composerInputHistorySnapshot ? composerInputHistoryCursor.value.draftBeforeHistory : draft.value
    applyComposerHistory(page, nextMessage, { index: nextIndex, draftBeforeHistory })
  } catch {
    // Keep the current composer text and cursor when older history fails to load.
  } finally {
    if (historyPageRequest === request) historyPageRequest = null
  }
}

function closeFileMention(): void {
  mention.value = null
}

function updateFileMentionState(): void {
  const input = inputRef.value
  if (!input || restoringThreadDraft || input.selectionStart !== input.selectionEnd || parseGoalCommand(input.value)?.objective) {
    closeFileMention()
    return
  }
  mention.value = readComposerMention(input.value, input.selectionStart, mention.value)
  if (mention.value) isSlashCommandDismissed.value = true
}

function onMentionSelectionChange(): void {
  const input = inputRef.value
  if (slashToken.value && (input?.selectionStart !== slashToken.value.to || input.selectionStart !== input.selectionEnd)) {
    dismissSlashCommands()
  }
  const range = mention.value
  if (!input || !range) return
  // Moving outside the query must never consume the surrounding draft.
  if (input.selectionStart !== input.selectionEnd || input.selectionStart < range.from || input.selectionEnd > range.to) {
    closeFileMention()
  } else if (input.selectionStart !== range.to) {
    updateFileMentionState()
  }
}

function hydrateDraft(payload: ComposerDraftPayload): void {
  cancelDictation()
  replaceDraftState(payload)
  void nextTick(() => inputRef.value?.focus())
}

function appendTextToDraft(text: string, options?: { preserveTrailing?: boolean }): void {
  const nextText = options?.preserveTrailing ? text.trimStart() : text.trim()
  if (!nextText.trim()) return
  resetComposerHistory()
  cancelDictation()
  if (draft.value.trim().length > 0) {
    draft.value = `${draft.value.trimEnd()}\n${nextText}`
  } else {
    draft.value = nextText
  }
  void nextTick(() => {
    const input = inputRef.value
    if (!input) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
  })
}

async function reloadPrompts(): Promise<void> {
  savedPrompts.value = await getComposerPrompts()
}

function promptOptionValue(path: string): string {
  return `${PROMPT_OPTION_PREFIX}${path}`
}

function promptPathFromOptionValue(value: string): string | null {
  return value.startsWith(PROMPT_OPTION_PREFIX) ? value.slice(PROMPT_OPTION_PREFIX.length) : null
}

async function onCreatePrompt(): Promise<void> {
  const name = window.prompt(t('Prompt name'))?.trim() ?? ''
  if (!name) return
  const content = window.prompt(t('Prompt content')) ?? ''
  if (!content.trim()) return
  const generation = draftGeneration.value
  const fromSlash = openSlashSubmenuId.value === 'prompt'
  const created = await createComposerPrompt(name, content)
  if (!created) return
  await reloadPrompts()
  if (generation !== draftGeneration.value) return
  if (!fromSlash) appendTextToDraft(created.content)
  else if (openSlashSubmenuId.value === 'prompt') consumeSlashSubmenuToken(created.content)
}

async function onRemovePrompt(path: string): Promise<void> {
  const promptPath = promptPathFromOptionValue(path) ?? path
  const target = savedPrompts.value.find((prompt) => prompt.path === promptPath)
  const confirmed = window.confirm(target ? `${t('Remove prompt')} "${target.name}"?` : t('Remove prompt'))
  if (!confirmed) return
  const removed = await removeComposerPrompt(promptPath)
  if (!removed) return
  await reloadPrompts()
}

function onPromptDropdownToggle(path: string): void {
  const prompt = savedPrompts.value.find((entry) => entry.path === path)
  if (!prompt) return
  if (openSlashSubmenuId.value === 'prompt') consumeSlashSubmenuToken(prompt.content)
  else appendTextToDraft(prompt.content)
}

function skillSourceBadge(skill: SkillItem): SkillSourceBadge {
  if (skill.scope === 'repo') {
    return { badge: 'R', badgeLabel: t('Repository skill'), badgeTone: 'repo' }
  }
  if (skill.scope === 'system') {
    return { badge: 'S', badgeLabel: t('System skill'), badgeTone: 'system' }
  }
  return { badge: 'U', badgeLabel: t('User skill'), badgeTone: 'user' }
}

function onSkillDropdownToggle(path: string, checked: boolean): void {
  const promptPath = promptPathFromOptionValue(path)
  if (promptPath) {
    onPromptDropdownToggle(promptPath)
    return
  }

  if (openSlashSubmenuId.value === 'prompt') consumeSlashSubmenuToken()
  if (checked) {
    const skill = (props.skills ?? []).find((s) => s.path === path)
    if (skill && !selectedSkills.value.some((s) => s.path === path)) {
      selectedSkills.value = [...selectedSkills.value, skill]
    }
  } else {
    selectedSkills.value = selectedSkills.value.filter((s) => s.path !== path)
  }
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || isImeComposingKeydown(event) || event.key !== 'Escape') return
  // Touch devices may close the software keyboard when the + menu opens.
  addMenuRef.value?.handleKey(event)
}

onMounted(() => {
  document.addEventListener('keydown', onDocumentKeydown)
  window.addEventListener('drop', onWindowDragCleanup)
  window.addEventListener('dragend', onWindowDragCleanup)
  window.addEventListener('blur', onWindowDragCleanup)
  void reloadPrompts()
  queueComposerOverflowMeasurement()
})

// Only the explicit folder picker may bind a newly typed, projectless draft.
// A restored draft might predate project scoping; don't infer its owner.
function assignDraftToProject(cwd: string): void {
  if (loadedDraftId !== newThreadDraftId('') || restoredProjectlessDraft || props.isSubmitting) return
  if (assignProjectlessDraft(cwd, getCurrentDraftPayload())) {
    // Retain the live composer, including any uploads still in progress.
    loadedDraftId = newThreadDraftId(cwd)
  }
}

defineExpose<ThreadComposerExposed>({
  assignDraftToProject,
  hydrateDraft,
  clearDraft,
  appendTextToDraft,
  openPromptPicker,
  openModelPicker: () => modelPickerRef.value?.open('models'),
  getDraftPayload: getCurrentDraftPayload,
  captureDraftSelection,
  restoreDraftSelection,
  hasUnsavedDraft: () => hasUnsavedDraft.value,
})

onBeforeUnmount(() => {
  restoringThreadDraft = true
  replaceImages({ imageUrls: [] })
  resetFileUploads()
  document.removeEventListener('keydown', onDocumentKeydown)
  window.removeEventListener('drop', onWindowDragCleanup)
  window.removeEventListener('dragend', onWindowDragCleanup)
  window.removeEventListener('blur', onWindowDragCleanup)
  removeHoldDictationListeners()
})

watch(
  draftId,
  (nextDraftId) => {
    if (nextDraftId && loadedDraftId === nextDraftId) return
    restoringThreadDraft = true
    cancelDictation()
    const restored = loadPersistedDraftForThread(nextDraftId)
    restoredProjectlessDraft = nextDraftId === newThreadDraftId('') && !!restored && hasComposerDraftContent(restored)
    if (restored) {
      isComposerExpanded.value = false
      replaceDraftState(restored)
      onInputChange()
    } else clearDraftState()
    loadedDraftId = nextDraftId.trim()
    restoringThreadDraft = false
  },
  { immediate: true },
)

// A user can edit, attach a file, or leave and come back before the server replies.
// Detect the edit immediately even if the final text happens to match the old text.
watch([draft, isGoalMode, selectedImages, fileAttachments, selectedSkills, fileUploadItems, pendingFileUploadCount],
  onDraftEdit, { deep: true, flush: 'sync' })

// Restore several fields together; never write an intermediate draft into either conversation.
watch([draft, isGoalMode, imageDraft, fileAttachments, fileUploadItems, selectedSkills], () => {
  if (restoringThreadDraft || !loadedDraftId) return
  const payload = getCurrentDraftPayload()
  if (!hasComposerDraftContent(payload)) restoredProjectlessDraft = false
  persistDraftForThread(loadedDraftId, payload)
}, { deep: true, flush: 'sync' })

watch([draft, isComposerExpanded], () => {
  queueComposerOverflowMeasurement()
})

watch(isInteractionDisabled, disabled => {
  if (disabled) {
    closeFileMention()
    dismissSlashCommands()
  }
})

watch(
  inProgressMode,
  (nextMode) => {
    activeInProgressMode.value = nextMode
  },
)

watch(
  () => props.dictationEnabled,
  (enabled) => {
    if (enabled !== false) return
    isHoldPressActive = false
    removeHoldDictationListeners()
    cancelDictation()
    dictationFeedback.value = ''
  },
)


</script>

<style scoped>
@reference "tailwindcss";

.thread-composer {
  @apply w-full mx-auto;
  max-width: 768px;
}

.thread-composer:has(.thread-composer-input-wrap--expanded) {
  @apply fixed inset-0 z-50 max-w-none p-3 sm:p-6;
  background-color: var(--codex-bg);
}

.thread-composer-shell {
  @apply relative transition-colors;
  padding: 9px;
  background-color: var(--codex-surface);
  border: 0;
  border-radius: 22px;
  box-shadow: var(--codex-elevation-composer);
}

.thread-composer:has(.thread-composer-input-wrap--expanded) .thread-composer-shell {
  @apply mx-auto flex h-full w-full flex-col;
  max-width: 768px;
}

.thread-composer-shell--drag-active {
  border-color: var(--codex-text);
}

.thread-composer-shell--no-top-radius {
  @apply rounded-t-none border-t-0;
}

.thread-composer-attachments {
  @apply flex min-w-0 shrink-0 items-end gap-2 overflow-x-auto overscroll-x-contain p-1;
  scrollbar-width: none;
}

.thread-composer-attachments::-webkit-scrollbar { display: none; }

.thread-composer-attachment-feedback {
  @apply m-0 px-1 py-1 text-xs;
  color: var(--codex-muted-text);
}

.thread-composer-folder-chips,
.thread-composer-file-chips,
.thread-composer-skill-chips {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.thread-composer-folder-chip,
.thread-composer-file-chip,
.thread-composer-skill-chip {
  @apply inline-flex max-w-full items-center gap-1 rounded-md border px-2.5 py-0.5 text-xs font-medium leading-5 transition-colors;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-subtle-surface);
  color: var(--codex-text);
}

.thread-composer-file-chip--pending {
  border-style: dashed;
}

.thread-composer-file-chip--failed {
  border-color: color-mix(in srgb, var(--codex-danger-text, #b91c1c) 55%, var(--codex-border-heavy));
}

.thread-composer-folder-chip-icon,
.thread-composer-file-chip-icon {
  @apply size-3.5 shrink-0;
  color: var(--codex-muted-text);
}

.thread-composer-folder-chip-meta {
  @apply shrink-0 font-normal;
  color: var(--codex-muted-text);
}

.thread-composer-folder-chip-name,
.thread-composer-file-chip-name {
  @apply min-w-0 max-w-48 truncate;
}

.thread-composer-file-chip-status {
  @apply shrink-0 font-normal;
  color: var(--codex-muted-text);
}

.thread-composer-file-chip--failed .thread-composer-file-chip-status {
  color: var(--codex-danger-text, #b91c1c);
}

.thread-composer-file-chip-progress {
  @apply h-1.5 w-16 shrink-0 overflow-hidden rounded-full;
  accent-color: var(--codex-text);
}

.thread-composer-file-chip-action {
  @apply shrink-0 border-0 bg-transparent p-0 text-xs font-medium underline underline-offset-2 transition-colors;
  color: var(--codex-text);
}

.thread-composer-file-chip-action:hover {
  color: var(--codex-muted-text);
}

.thread-composer-skill-chip-name {
  @apply min-w-0 max-w-[12rem] truncate border-0 bg-transparent p-0 text-left text-inherit underline-offset-2 transition hover:underline focus-visible:outline-none focus-visible:ring-1;
  --tw-ring-color: var(--codex-focus-ring);
}

.thread-composer-folder-chip-remove,
.thread-composer-file-chip-remove,
.thread-composer-skill-chip-remove {
  @apply ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border-0 bg-transparent p-0 text-xs leading-none transition-colors;
  color: var(--codex-muted-text);
}

.thread-composer-folder-chip-remove:hover,
.thread-composer-file-chip-remove:hover,
.thread-composer-skill-chip-remove:hover {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.thread-composer-rate-limit {
  @apply mb-1.5 px-1 text-[11px] leading-5 text-zinc-500;
}

.thread-composer-rate-limit-row {
  @apply flex min-w-0 items-center gap-x-1.5 gap-y-1;
}

.thread-composer-rate-limit-value {
  @apply min-w-0 flex-1 truncate;
}

.thread-composer-context-ring {
  --context-usage-track: color-mix(in srgb, currentColor 16%, transparent);
  @apply inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 transition focus-visible:outline-none focus-visible:ring-2;
  color: var(--codex-muted-text);
  --tw-ring-color: color-mix(in srgb, var(--codex-muted-text) 28%, transparent);
}

.thread-composer-context-ring-gauge {
  @apply flex h-4 w-4 items-center justify-center rounded-full p-[2px] transition;
  background:
    conic-gradient(
      currentColor 0 var(--context-usage-used, 0%),
      var(--context-usage-track) var(--context-usage-used, 0%) 100%
    );
}

.thread-composer-context-ring-core {
  @apply block h-full w-full rounded-full;
  background-color: color-mix(in srgb, var(--codex-popover-surface) 92%, var(--codex-text) 5%);
}

.thread-composer-input-wrap {
  @apply relative min-h-[52px];
}

.thread-composer-input-wrap--expanded {
  @apply min-h-0 flex-1;
}

.thread-composer-input-wrap--drag-active {
  @apply rounded-xl bg-zinc-50;
}

.thread-composer-drop-overlay {
  @apply pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-xl border border-dashed;
  border-color: var(--codex-text);
  background: var(--codex-surface);
}

.thread-composer-drop-overlay-copy {
  @apply rounded-full bg-zinc-900 px-3 py-1 text-xs font-medium text-white shadow-sm;
}

.thread-composer-input {
  @apply block w-full min-w-0 min-h-[52px] max-h-[25vh] border-0 bg-transparent p-1 pr-11 outline-none resize-none overflow-y-hidden;
  color: var(--codex-text);
  font-family: var(--codex-ui-font-family);
  font-size: 14px;
  line-height: 1.43;
  padding-top: 6px;
}
.thread-composer-input::placeholder {
  color: var(--codex-muted-text);
}
.thread-composer-shell--goal-mode .thread-composer-input:lang(zh)::placeholder { letter-spacing: .05em; }

.thread-composer-input-wrap--expanded .thread-composer-input {
  @apply h-full max-h-none pr-12;
}

.thread-composer-input:focus {
  @apply ring-0;
}

.thread-composer-input:disabled {
  @apply cursor-not-allowed opacity-50;
}

@media (pointer: fine) and (prefers-contrast: no-preference) and (forced-colors: none) {
  .thread-composer-input {
    --composer-thumb: transparent;
    scrollbar-width: thin;
    scrollbar-color: var(--composer-thumb) transparent;
  }
  .thread-composer-input:is(:hover, :focus) { --composer-thumb: var(--codex-border-heavy); }

  @supports selector(::-webkit-scrollbar) {
    .thread-composer-input { scrollbar-width: auto; scrollbar-color: auto; }
    .thread-composer-input::-webkit-scrollbar { width: 8px; }
    .thread-composer-input::-webkit-scrollbar-thumb {
      border-radius: 999px;
      background-color: var(--composer-thumb);
    }
  }

  /* Leave the thumb draggable beside the expand control. */
  .thread-composer-input + .thread-composer-expand { right: 12px; }
}

.thread-composer-expand {
  @apply absolute right-0.5 top-0.5 inline-flex h-8 w-8 items-center justify-center rounded-full border-0 shadow-sm transition disabled:cursor-not-allowed disabled:opacity-50;
  background-color: var(--codex-control-bg);
  color: var(--codex-muted-text);
}
.thread-composer-expand:hover:not(:disabled) {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.thread-composer-expand-icon {
  @apply h-[18px] w-[18px];
}

.thread-composer-controls {
  container-type: inline-size;
  @apply relative mt-1 flex min-h-7 items-center gap-0.5 overflow-visible;
}

.thread-composer-controls--recording {
  @apply gap-1 sm:gap-2;
}

.thread-composer-attach-trigger,
.thread-composer-plan-chip {
  @apply inline-flex size-7 shrink-0 items-center justify-center rounded-full border-0 bg-transparent transition disabled:cursor-not-allowed disabled:opacity-50;
  color: var(--codex-text);
}
.thread-composer-attach-trigger:hover:not(:disabled),
.thread-composer-attach-trigger[aria-expanded="true"],
.thread-composer-plan-chip:hover:not(:disabled) {
  background-color: var(--codex-control-hover);
}
.thread-composer-plan-chip {
  @apply w-auto gap-1 px-1.5 text-[13px];
  color: var(--codex-accent, var(--codex-text));
  background: var(--codex-control-bg);
}

.thread-composer-mode-divider {
  @apply h-4 w-px shrink-0;
  background: var(--codex-border);
}

.thread-composer-goal-toggle {
  @apply inline-flex h-7 min-w-0 shrink-0 items-center justify-center gap-1 rounded-full border-0 bg-transparent px-1.5 text-[13px] leading-5 transition-colors disabled:cursor-default disabled:opacity-60;
  color: color-mix(in srgb, var(--codex-text) 60%, transparent);
  white-space: nowrap;
}
.thread-composer-goal-toggle:hover:not(:disabled),
.thread-composer-goal-toggle:focus-visible {
  background: var(--codex-control-hover);
  color: var(--codex-text);
}
.thread-composer-goal-toggle:focus-visible {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: 1px;
}
.thread-composer-goal-icon,
.thread-composer-goal-exit-icon {
  @apply size-4 shrink-0;
}
.thread-composer-goal-exit-icon,
.thread-composer-goal-toggle:is(:hover:enabled, :focus-visible) .thread-composer-goal-icon { display: none; }
.thread-composer-goal-toggle:is(:hover:enabled, :focus-visible) .thread-composer-goal-exit-icon { display: block; }
.thread-composer-goal-label {
  @apply min-w-0 truncate;
}

.thread-composer-actions {
  @apply ml-auto flex min-w-0 items-center gap-2.5;
}

@container (max-width: 32rem) {
  .thread-composer-plan-chip { width: 28px; padding: 0; }
  .thread-composer-plan-chip > :not(:first-child) { display: none; }
  .thread-composer-actions { gap: 2px; }
}

@container (max-width: 27.5rem) {
  .thread-composer-goal-toggle { width: 28px; padding: 0; }
  .thread-composer-goal-label { display: none; }
}

.thread-composer-actions--recording {
  @apply ml-0 flex-1;
}

.thread-composer-mic {
  @apply inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-0 transition disabled:cursor-not-allowed disabled:opacity-50;
  background-color: transparent;
  color: var(--codex-muted-text);
  touch-action: none;
}
.thread-composer-mic:hover:not(:disabled) {
  background-color: transparent;
  color: var(--codex-text);
}

.thread-composer-mic.thread-composer-mic--active {
  background-color: var(--color-red-100);
  color: var(--codex-text);
}
.thread-composer-mic.thread-composer-mic--active:hover:not(:disabled) {
  background-color: var(--color-red-200);
  color: var(--codex-text);
}

.thread-composer-mic-icon {
  @apply h-4.5 w-4.5;
}

.thread-composer-dictation-waveform-wrap {
  @apply min-w-0 flex-1;
}

.thread-composer-dictation-waveform {
  @apply block h-9 w-full text-zinc-500;
}

.thread-composer-dictation-timer {
  @apply shrink-0 text-sm text-zinc-500 tabular-nums;
}

.thread-composer-dictation-error {
  @apply mb-2 px-1 text-xs text-amber-700;
}

.thread-composer-submit,
.thread-composer-resume {
  @apply inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-0 transition disabled:cursor-not-allowed disabled:opacity-50;
}

.thread-composer-submit {
  background-color: var(--accent-blue-icon, #0084ff);
  color: white;
}

.thread-composer-resume {
  background-color: var(--codex-text);
  color: var(--codex-surface);
}
.thread-composer-submit:hover:not(:disabled),
.thread-composer-resume:hover:not(:disabled) {
  opacity: 0.9;
}

.thread-composer-submit-icon {
  @apply size-4;
}

.thread-composer-stop {
  @apply inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-0 transition disabled:cursor-not-allowed disabled:opacity-50;
  background-color: var(--codex-text);
  color: var(--codex-surface);
}
.thread-composer-stop:hover:not(:disabled) {
  opacity: 0.9;
}

.thread-composer-stop-icon,
.thread-composer-resume-icon {
  @apply h-4.5 w-4.5;
}

.thread-composer-stop-spinner {
  @apply h-4.5 w-4.5 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin;
}

.thread-composer-hidden-input {
  @apply hidden;
}

</style>
