<template>
  <DesktopLayout
    :class="{ 'hide-code-block-scrollbars': !codeBlockScrollbarsEnabled }"
    :is-sidebar-collapsed="isSidebarCollapsed"
    @close-sidebar="setSidebarCollapsed(true)"
  >
    <template #sidebar>
      <AppSidebar
        ref="appSidebarRef"
        v-model:search-query="sidebarSearchQuery"
        v-model:is-search-visible="isSidebarSearchVisible"
        v-model:is-settings-open="isSettingsOpen"
        v-model:dictation-language="dictationLanguage"
        v-model:is-telegram-config-open="isTelegramConfigOpen"
        v-model:telegram-bot-token-draft="telegramBotTokenDraft"
        v-model:telegram-allowed-user-ids-draft="telegramAllowedUserIdsDraft"
        :is-sidebar-collapsed="isSidebarCollapsed"
        :groups="sidebarGroups"
        :configured-project-roots="configuredProjectRoots"
        :project-root-real-paths="projectRootRealPaths"
        :thread-sort-mode="threadSortMode"
        @set-thread-sort-mode="setThreadSortMode"
        @reorder-projects="reorderProjects"
        :project-display-name-by-id="projectDisplayNameById"
        :project-git-repo-by-name="projectGitRepoByName"
        :project-cwd-by-name="projectCwdByName"
        :selected-thread-id="selectedThreadId"
        :get-thread-reply="getThreadReply"
        :pinned-threads="pinnedThreads"
        :ensure-thread-summary-loaded="ensureThreadSummaryLoaded"
        :archive-thread="archiveThreadById"
        :perform-thread-action="performThreadAction"
        :set-thread-read-state="onSetThreadReadState"
        :is-home-active="isHomeRoute"
        :is-plugins-active="isPluginsRoute"
        :automation-thread-id="automationThreadTargetId"
        :automation-cwd="automationCwdTarget"
        :automation-scope="automationScopeTarget"
        :is-loading-threads="!hasInitialized || isLoadingThreads"
        :is-thread-list-fully-loaded="isThreadListFullyLoaded"
        :has-more-thread-history="hasMoreThreadHistory"
        :is-loading-more-thread-history="isLoadingMoreThreadHistory"
        :search-matched-thread-ids="serverMatchedThreadIds"
        :settings-help="SETTINGS_HELP"
        :send-with-enter="sendWithEnter"
        :in-progress-send-mode="inProgressSendMode"
        :dark-mode="darkMode"
        :ui-language="uiLanguagePreference"
        :ui-language-options="uiLanguageOptions"
        :goal-auto-retry-enabled="goalAutoRetryEnabled"
        :goal-auto-retry-max-attempts="goalAutoRetryMaxAttempts"
        v-model:restore-last-chat="restoreLastChat"
        v-model:show-context-window-usage="showContextWindowUsage"
        v-model:keep-screen-awake="keepScreenAwake"
        :screen-wake-lock-supported="screenWakeLockSupported"
        :screen-wake-lock-unavailable="screenWakeLockUnavailable"
        :chat-width-label="chatWidthLabel"
        :code-block-scrollbars-enabled="codeBlockScrollbarsEnabled"
        :text-animations-enabled="textAnimationsEnabled"
        :dictation-enabled="dictationEnabled"
        :dictation-click-to-toggle="dictationClickToToggle"
        :dictation-auto-send="dictationAutoSend"
        :dictation-language-options="dictationLanguageOptions"
        :telegram-config-error="telegramConfigError"
        :is-telegram-saving="isTelegramSaving"
        :telegram-status-text="telegramStatusText"
        :model-catalog-config-text="modelCatalogConfigText"
        :model-catalog-config-path="modelCatalogConfigPath"
        :model-catalog-config-error="modelCatalogConfigError"
        :model-catalog-options="availableModelOptions"
        :is-model-catalog-saving="isModelCatalogSaving"
        :is-codex-cli-restart-confirming="isCodexCliRestartConfirming"
        :is-restarting-codex-cli="isRestartingCodexCli"
        :codex-cli-restart-message="codexCliRestartMessage"
        :codex-cli-restart-error="codexCliRestartError"
        :show-thread-context-badge="showThreadContextBadge"
        :thread-context-badge-state="threadContextBadgeState"
        :thread-context-tooltip="threadContextTooltip"
        :thread-context-primary-text="threadContextPrimaryText"
        :thread-context-secondary-text="threadContextSecondaryText"
        :worktree-name="worktreeName"
        :app-version="appVersion"
        @set-sidebar-collapsed="setSidebarCollapsed"
        @start-new-thread-toolbar="onStartNewThreadFromToolbar"
        @select-thread="onSelectThread"
        @refresh-thread-list="refreshAll"
        @start-new-thread="onStartNewThread"
        @add-project="onOpenExistingFolder()"
        @rename-project="onRenameProject"
        @browse-project-files="onBrowseProjectFiles"
        @request-project-git-status="onRequestProjectGitStatus"
        @create-project-worktree="onCreateProjectWorktree"
        @fork-thread="onForkThread"
        @manage-thread-automations="onManageThreadAutomations"
        @manage-project-automations="onManageProjectAutomations"
        :is-skills-active="isSkillsRoute"
        @navigate-plugins="onNavigatePlugins"
        @navigate-skills="onNavigateSkills"
        @hide-project="onHideProject"
        @delete-project="onDeleteProject"
        @load-more-thread-history="loadMoreThreadHistory"
        @export-thread="onExportThread"
        @copy-thread-markdown="onCopyThreadMarkdown"
        @toggle-send-with-enter="toggleSendWithEnter"
        @cycle-in-progress-send-mode="cycleInProgressSendMode"
        @set-dark-mode="setDarkMode"
        @set-ui-language="setUiLanguage"
        @toggle-goal-auto-retry="toggleGoalAutoRetry"
        @set-goal-auto-retry-max-attempts="setGoalAutoRetryMaxAttempts"
        @cycle-chat-width="cycleChatWidth"
        @toggle-code-block-scrollbars="toggleCodeBlockScrollbars"
        @toggle-text-animations="toggleTextAnimations"
        @toggle-dictation-enabled="toggleDictationEnabled"
        @toggle-dictation-click-to-toggle="toggleDictationClickToToggle"
        @toggle-dictation-auto-send="toggleDictationAutoSend"
        @update:modelCatalogConfigText="setModelCatalogConfigText"
        @save-model-catalog-config="saveModelCatalogConfigText"
        @restart-codex-cli="restartCodexCliFromSettings"
        @save-telegram-config="saveTelegramConfig"
      >
        <template #account>
          <AccountSettingsPanel
            :state="accountState"
            :is-switch-blocked="isAccountSwitchBlocked"
            :snapshots="accountRateLimitSnapshots"
          />
        </template>
      </AppSidebar>
    </template>

    <template #content>
      <section
        class="content-root"
        :class="{
          'is-virtual-keyboard-open': isVirtualKeyboardOpen,
        }"
        :style="contentStyle"
      >
        <span v-if="isVirtualKeyboardOpen" class="content-keyboard-spacer" aria-hidden="true" />
        <ContentHeader :title="contentTitle" :accent="isSkillsRoute" :class="{ 'home-header': isHomeRoute }">
          <template #leading>
            <SidebarThreadControls
              v-if="isSidebarCollapsed || isMobile"
              class="sidebar-thread-controls-header-host"
              :is-sidebar-collapsed="isSidebarCollapsed"
              :show-new-thread-button="true"
              @toggle-sidebar="setSidebarCollapsed(!isSidebarCollapsed)"
              @start-new-thread="onStartNewThreadFromToolbar"
            />
            <span v-if="isSkillsRoute" class="skills-route-header-icon" aria-hidden="true">
              <IconCodexSkills />
            </span>
          </template>
          <template #actions>
            <button
              class="content-header-inspector-toggle"
              :class="{ 'is-active': showInspectorPanel }"
              type="button"
              :aria-label="showInspectorPanel ? t('Hide inspector') : t('Show inspector')"
              :data-tooltip="showInspectorPanel ? t('Hide inspector') : t('Show inspector')"
              :aria-pressed="showInspectorPanel"
              @click="toggleInspectorPanel"
            >
              <IconTablerLayoutSidebarFilled v-if="showInspectorPanel" class="content-header-inspector-toggle-icon" />
              <IconTablerLayoutSidebar v-else class="content-header-inspector-toggle-icon" />
            </button>
          </template>
        </ContentHeader>

        <div class="content-workspace">
        <section class="content-body">
          <PluginsHub v-if="isPluginsRoute" :cwd="composerCwd" />
          <template v-else-if="isSkillsRoute">
            <SkillsHub
              :try-in-flight-key="directoryTryInFlightKey"
              @skills-changed="onSkillsChanged"
              @try-item="onTryDirectoryItem"
            />
          </template>
          <template v-else-if="isHomeRoute">
            <div class="content-grid content-grid-home">
              <div class="new-thread-empty">
                <IconCodexHomepageLogo class="new-thread-logo" />
                <h1 class="new-thread-hero">{{ t('What should we build?') }}</h1>
              </div>
              <div class="composer-with-queue">
                <Teleport to="body">
                  <div v-if="isProjectSetupModalOpen" class="new-thread-open-folder-overlay" @click.self="onCloseProjectSetupModal">
                    <div class="new-thread-project-modal" role="dialog" aria-modal="true" :aria-label="t('Create or clone project')" @keydown.esc.prevent="onCloseProjectSetupModal">
                      <div class="new-thread-open-folder-header">
                        <p class="new-thread-open-folder-title">{{ t('Create or clone project') }}</p>
                        <button class="new-thread-open-folder-close" type="button" :disabled="isProjectSetupSubmitting" @click="onCloseProjectSetupModal">
                          {{ t('Cancel') }}
                        </button>
                      </div>
                      <div class="new-thread-project-mode-tabs" role="tablist" :aria-label="t('Project source')">
                        <button
                          class="new-thread-project-mode-tab"
                          :class="{ 'is-active': projectSetupMode === 'create' }"
                          type="button"
                          role="tab"
                          :aria-selected="projectSetupMode === 'create'"
                          :disabled="isProjectSetupSubmitting"
                          @click="projectSetupMode = 'create'"
                        >
                          {{ t('New project') }}
                        </button>
                        <button
                          class="new-thread-project-mode-tab"
                          :class="{ 'is-active': projectSetupMode === 'clone' }"
                          type="button"
                          role="tab"
                          :aria-selected="projectSetupMode === 'clone'"
                          :disabled="isProjectSetupSubmitting"
                          @click="projectSetupMode = 'clone'"
                        >
                          {{ t('Clone from GitHub') }}
                        </button>
                      </div>
                      <label class="new-thread-project-field">
                        <span class="new-thread-open-folder-label">{{ t('Destination folder') }}</span>
                        <input
                          v-model="projectSetupBaseDir"
                          class="new-thread-open-folder-path"
                          type="text"
                          :disabled="isProjectSetupSubmitting"
                          :placeholder="t('Destination folder')"
                        />
                      </label>
                      <label v-if="projectSetupMode === 'create'" class="new-thread-project-field">
                        <span class="new-thread-open-folder-label">{{ t('Project name') }}</span>
                        <input
                          ref="projectSetupPrimaryInputRef"
                          v-model="projectNameDraft"
                          class="new-thread-open-folder-create-input"
                          type="text"
                          :disabled="isProjectSetupSubmitting"
                          :placeholder="t('Project name')"
                          @keydown="onProjectSetupInputKeydown"
                        />
                      </label>
                      <label v-else class="new-thread-project-field">
                        <span class="new-thread-open-folder-label">{{ t('GitHub repository URL') }}</span>
                        <input
                          ref="projectSetupPrimaryInputRef"
                          v-model="githubCloneUrlDraft"
                          class="new-thread-open-folder-create-input"
                          type="url"
                          :disabled="isProjectSetupSubmitting"
                          placeholder="https://github.com/owner/repo"
                          @keydown="onProjectSetupInputKeydown"
                        />
                      </label>
                      <div v-if="projectSetupError" class="new-thread-open-folder-error">
                        <span>{{ projectSetupError }}</span>
                      </div>
                      <div class="new-thread-project-modal-actions">
                        <button class="new-thread-folder-action" type="button" :disabled="isProjectSetupSubmitting" @click="onCloseProjectSetupModal">
                          {{ t('Cancel') }}
                        </button>
                        <button
                          class="new-thread-folder-action new-thread-folder-action-primary"
                          type="button"
                          :disabled="!canSubmitProjectSetup || isProjectSetupSubmitting"
                          @click="onSubmitProjectSetup"
                        >
                          {{ projectSetupSubmitLabel }}
                        </button>
                      </div>
                    </div>
                  </div>
                </Teleport>
                <div
                  v-if="worktreeInitStatus.phase !== 'idle'"
                  class="worktree-init-status"
                  role="status"
                  :class="{
                    'is-running': worktreeInitStatus.phase === 'running',
                    'is-error': worktreeInitStatus.phase === 'error',
                  }"
                >
                  <strong class="worktree-init-status-title">{{ worktreeInitStatus.title }}</strong>
                  <span class="worktree-init-status-message">{{ worktreeInitStatus.message }}</span>
                </div>
                <div v-if="goalRetry" class="new-thread-live-overlay">
                  <GoalAutoRetryStatus :state="goalRetry" :text-animations-enabled="textAnimationsEnabled" @cancel="onCancelGoalRetry" />
                </div>
                <div v-else-if="homeLiveOverlay" class="new-thread-live-overlay" aria-live="polite">
                  <p class="new-thread-live-overlay-label">
                    <ThinkingShimmer :message="homeLiveOverlayDisplayLabel" :active="textAnimationsEnabled" />
                  </p>
                </div>
                <div v-if="codexCliMissingError" class="composer-runtime-error" role="alert">
                  <span>{{ t(codexCliMissingError) }}</span>
                </div>
                <div class="new-thread-workspace">
                  <ComposerRuntimeDropdown
                    v-model="newThreadRuntime"
                    class="new-thread-runtime-dropdown"
                    :allow-worktree="isNewThreadCwdGitRepo"
                  />
                  <ComposerDropdown
                    class="new-thread-folder-dropdown"
                    :class="{ 'is-empty': !newThreadCwd }"
                    :model-value="newThreadCwd"
                    :options="newThreadFolderOptions"
                    :placeholder="t('Choose project')"
                    :selected-prefix-icon="IconCodexFolder"
                    :enable-search="true"
                    :search-placeholder="t('Quick search project')"
                    :empty-label="t('No results')"
                    open-direction="up"
                    @update:model-value="onSelectNewThreadFolder"
                  >
                    <template #actions="{ close }">
                      <div class="new-thread-folder-actions">
                        <button v-if="newThreadCwd" type="button" @click="close(); onSelectNewThreadFolder('')">
                          <IconCodexX />{{ t('No project') }}
                        </button>
                        <button type="button" @click="close(); onOpenExistingFolder(true)">
                          <IconCodexFolder />{{ t('Select folder') }}
                        </button>
                        <button type="button" @click="close(); onOpenProjectSetupModal()">
                          <IconCodexPlus />{{ t('Create or clone project') }}
                        </button>
                      </div>
                    </template>
                  </ComposerDropdown>
                  <span v-if="newThreadCwd" class="new-thread-folder-selected sr-only" role="status">
                    {{ t('Selected folder') }}: {{ newThreadCwd }}
                  </span>
                  <ComposerDropdown
                    v-if="newThreadRuntime === 'worktree'"
                    class="new-thread-branch-dropdown"
                    :model-value="newWorktreeBaseBranch"
                    :options="newWorktreeBranchDropdownOptions"
                    :placeholder="isLoadingWorktreeBranches ? t('Loading branches…') : t('No Git branches found for this folder.')"
                    :selected-prefix-icon="IconCodexBranch"
                    :enable-search="true"
                    :search-placeholder="t('Search branches...')"
                    :empty-label="t('No results')"
                    :disabled="isLoadingWorktreeBranches || newWorktreeBranchDropdownOptions.length === 0"
                    open-direction="up"
                    @update:model-value="onSelectNewWorktreeBranch"
                  />
                </div>
                <ThreadGoalRow v-if="goalActionError" :error="goalActionError" />
                <ThreadComposer ref="homeThreadComposerRef" :active-thread-id="composerThreadContextId"
                  :draft-id="composerDraftId"
                  :sent-message-history="[]"
                  :is-submitting="draftSubmissions.isPending(composerDraftId)"
                  @draft-edited="draftSubmissions.noteEdit"
                  :cwd="composerCwd"
                  :collaboration-modes="availableCollaborationModes"
                  :selected-collaboration-mode="selectedCollaborationMode"
                  :models="availableModelOptions" :selected-model="composerSelectedModelId"
                  :is-selected-model-selectable="composerSelectedModelIsSelectable"
                  :selected-reasoning-effort="composerSelectedReasoningEffort"
                  :selected-speed-mode="selectedSpeedMode"
                  :is-updating-speed-mode="isUpdatingSpeedMode"
                  :skills="installedSkills"
                  :codex-quota="codexQuota"
                  :is-turn-in-progress="false"
                  :is-stop-pending="false"
                  :is-interrupting-turn="false" :send-with-enter="sendWithEnter" :in-progress-submit-mode="inProgressSendMode"
                  :dictation-enabled="dictationEnabled"
                  :dictation-click-to-toggle="dictationClickToToggle" :dictation-auto-send="dictationAutoSend"
                  :dictation-language="dictationLanguage"
                  @submit="onSubmitThreadMessage"
                  @command="onComposerCommand"
                  @update:selected-collaboration-mode="onSelectCollaborationMode"
                  @update:selected-model="onSelectModel"
                  @update:selected-reasoning-effort="onSelectReasoningEffort"
                  @update:selected-speed-mode="onSelectSpeedMode"
                  @permission-error="lockThreadForActiveWriter"
                  @update:permission-mode="permissionOverrides = $event" />
              </div>
            </div>
          </template>
          <div v-else-if="unavailableThreadId && unavailableThreadId === routeThreadId" class="thread-unavailable" role="alert">
            <span>{{ t('Could not load this conversation.') }}</span>
            <button type="button" @click="retryThreadRoute">{{ t('Retry') }}</button>
          </div>
          <template v-else>
            <div class="content-grid">
              <ReviewPane
                v-if="isReviewPaneOpen && selectedThreadId && composerCwd"
                :thread-id="selectedThreadId"
                :cwd="composerCwd"
                :is-thread-in-progress="isSelectedThreadInProgress"
                @review-error="lockThreadForActiveWriter"
                @close="isReviewPaneOpen = false"
              />

              <template v-else>
                <div class="content-thread">
                  <ThreadConversation ref="threadConversationRef" :messages="filteredMessages" :is-loading="isLoadingMessages"
                    :goal-display="selectedThreadGoalDisplay"
                    :active-thread-id="composerThreadContextId" :cwd="composerCwd" :parent-thread-id="selectedThread?.parentThreadId"
                    :live-overlay="goalRetry ? null : selectedLiveOverlay"
                    :goal-retry="goalRetry"
                    @cancel-goal-retry="onCancelGoalRetry"
                    :sleep-countdown-visible="sleepCountdownVisible"
                    :read-only="selectedThreadWriterLocked"
                    :quote-disabled="!canQuoteToComposer"
                    :implement-disabled="!permissionsReady"
                    :writer-locked="selectedThreadWriterLocked"
                    :editing-message-id="historyEdit?.messageId"
                    :editing-message-turn-id="historyEdit?.turnId"
                    :retry-history-edit="historyEdit?.reverted && !historyEdit.sending"
                    :retry-turn-id="failedPrompt?.turnId"
                    :turn-running="isSelectedThreadInProgress || isSendingMessage || isRollingBack || isContinuingInterruptedTurn"
                    :pending-requests="selectedThreadWriterLocked ? [] : selectedThreadServerRequests"
                    :has-more-persisted-above="hasMoreOlderMessages"
                    :is-loading-persisted-above="isLoadingOlderMessages"
                    :load-earlier-messages="loadOlderMessages"
                    :text-animations-enabled="textAnimationsEnabled"
                    @fork-thread="onForkThreadFromMessage"
                    @select-thread="openAgentPanel"
                    @edit-history-message="onEditHistoryMessage"
                    @quote-text="onQuoteContextText"
                    @conversation-action="onConversationContextAction"
                    @undo-error="lockThreadForActiveWriter"
                    @implement-plan="onImplementPlan"
                    @select-model="onSelectModelFromError"
                    @retry-turn="onRetryTurn"
                    @respond-server-request="onRespondServerRequest">
                    <template #history-editor>
                      <ThreadHistoryMessageEditor
                        v-if="historyEdit"
                        :key="JSON.stringify([selectedThreadId, historyEdit.turnId, historyEdit.messageId])"
                        :draft="historyEdit.draft"
                        :disabled="historyEdit.sending || selectedThreadWriterLocked"
                        :can-send="canSendHistoryEdit"
                        :send-with-enter="sendWithEnter"
                        @change="historyEdit.draft = $event"
                        @cancel="historyEdits.delete(selectedThreadId)"
                        @submit="submitEditedHistoryMessage"
                      />
                    </template>
                  </ThreadConversation>
                </div>

                <div class="composer-with-queue">
                  <WriterConflictAlert
                    v-if="selectedWriterLock"
                    :retrying="selectedWriterLock.retry === 'checking'"
                    @retry="retrySelectedWriterLock"
                  />
                  <template v-else>
                  <div v-if="codexCliMissingError" class="composer-runtime-error" role="alert">
                    <span>{{ t(codexCliMissingError) }}</span>
                  </div>
                  <div
                    v-if="selectedInterruptedTurnId && !selectedManualInterruptedTurnId && !isEditingHistoryMessage && !goalReplacement && !codexCliMissingError"
                    class="thread-writer-lock" role="status" aria-live="polite"
                  >
                    <span>{{ t('The last turn was interrupted when CodeS Plus stopped.') }}</span>
                    <button type="button" :disabled="!permissionsReady || isContinuingInterruptedTurn || isGoalBusy || isHistoryActionInFlight || draftSubmissions.isPending(composerThreadContextId)"
                      :data-tooltip="t('Continue the interrupted task from where you left off.')" @click="onContinueInterruptedTurn('restart')">
                      {{ t('Continue') }}
                    </button>
                  </div>
                  <PersistentTurnStatusPill
                    v-if="visiblePersistentTurnStatus"
                    :status="visiblePersistentTurnStatus"
                  />
                  <div v-if="selectedQueueError" class="thread-writer-lock queue-action-error" role="alert">
                    <span>{{ t(selectedQueueError) }}</span>
                    <button type="button" :aria-label="t('Close')" @click="dismissQueueError"><IconCodexX /></button>
                  </div>
                  <div v-if="selectedSteerConflict && (selectedSteerConflict.queueId || steerDraft)"
                    class="thread-writer-lock steer-choice" role="status">
                    <span>{{ selectedSteerConflict.queueId
                      ? t('Model settings can’t change mid-turn. Your message is still queued.')
                      : t('Model settings can’t change mid-turn. You can queue this message for the next turn.') }}</span>
                    <div class="ml-auto flex items-center">
                      <button type="button" data-steer-current :disabled="!canSteerWithCurrentSettings" @click="steerWithCurrentSettings">
                        {{ t('Steer with current settings') }}
                      </button>
                      <button type="button" :aria-label="t('Close')" @click="dismissSteerConflict"><IconCodexX /></button>
                    </div>
                  </div>
                  <div v-if="historyImageError" class="thread-writer-lock" role="alert">
                    <span>{{ t('Image failed to load') }}</span>
                    <button type="button" :aria-label="t('Close')" @click="historyImageError = false"><IconCodexX /></button>
                  </div>
                  <div v-else-if="historyImageRead" class="thread-writer-lock" role="status">
                    <span>{{ t('Loading image…') }}</span>
                    <button type="button" @click="historyImageRead.abort()">{{ t('Cancel') }}</button>
                  </div>
                  <div v-for="edit in deferredQueueEdits.get(selectedThreadId)" :key="edit.message.id"
                    class="thread-writer-lock queue-draft-recovery" role="status">
                    <span class="truncate">{{ t('Removed from the queue') }} · {{ edit.message.text || t('Edit queued message') }}</span>
                    <button type="button" data-restore-queued-draft
                      :disabled="!threadComposerRef || draftSubmissions.isPending(selectedThreadId)"
                      @click="restoreQueuedDraft(edit)">{{ t('Edit') }}</button>
                    <button type="button" :aria-label="t('Close')" @click="dismissQueuedDraft(edit)"><IconCodexX /></button>
                  </div>
                  <QueuedMessages
                    :messages="selectedThreadQueuedMessages"
                    :inert="selectedQueueBusy"
                    :aria-busy="selectedQueueBusy"
                    @edit="onEditQueuedMessage"
                    @steer="steerQueuedMessage"
                    @delete="removeQueuedMessage"
                    @reorder="onReorderQueuedMessage"
                  />
                  <ThreadGoalRow
                    v-if="selectedThreadGoal || goalReplacement || goalActionError"
                    :key="composerThreadContextId"
                    :goal="selectedThreadGoal"
                    :retry-pending="!!goalRetry"
                    :error="goalActionError"
                    :busy="isGoalBusy || isRollingBack || isContinuingInterruptedTurn"
                    :read-only="selectedThreadWriterLocked"
                    :turn-running="isSelectedThreadInProgress"
                    :replacement="goalReplacement"
                    @toggle="onToggleThreadGoal"
                    @resume-budget="onResumeThreadGoalBudget"
                    @clear="onClearThreadGoal"
                    @edit="onEditThreadGoal"
                    @close="closeGoalEditor"
                  />
                  <ThreadPendingRequestPanel
                    v-if="selectedThreadPendingRequest"
                    :request="selectedThreadPendingRequest"
                    :request-count="selectedThreadServerRequests.length"
                    @respond-server-request="onRespondServerRequest"
                  />
                  <div v-else class="history-edit-composer-stack">
                    <ThreadComposer
                      ref="threadComposerRef"
                      :active-thread-id="composerThreadContextId"
                      :permission-context-ready="permissionContextReady"
                      :sent-message-history="composerSentMessageHistory"
                      :is-submitting="goalRetry?.status === 'running' || isContinuingInterruptedTurn || draftSubmissions.isPending(composerThreadContextId)"
                      @draft-edited="onThreadDraftEdited"
                      :has-more-sent-message-history="hasMoreOlderMessages"
                      :is-loading-sent-message-history="isLoadingOlderMessages"
                      :load-older-sent-message-history="loadOlderMessages"
                      :cwd="composerCwd"
                      :collaboration-modes="availableCollaborationModes"
                      :selected-collaboration-mode="selectedCollaborationMode"
                      :models="availableModelOptions"
                      :selected-model="composerSelectedModelId"
                      :is-selected-model-selectable="composerSelectedModelIsSelectable"
                      :selected-reasoning-effort="composerSelectedReasoningEffort"
                      :selected-speed-mode="selectedSpeedMode"
                      :is-updating-speed-mode="isUpdatingSpeedMode"
                      :skills="installedSkills"
                      :thread-token-usage="selectedThreadTokenUsage"
                      :show-context-window-usage="showContextWindowUsage"
                      :codex-quota="codexQuota"
                      :is-turn-in-progress="!goalRetry && isSelectedThreadInProgress"
                      :goal-retry-pending="!!goalRetry"
                      :is-compaction-pending="selectedThreadCompactionPending"
                      :is-stop-pending="isSelectedThreadInterruptPending"
                      :is-interrupting-turn="isInterruptingTurn"
                      :can-resume-interrupted-turn="canResumeManuallyInterruptedTurn"
                      :persistent-turn-status="selectedPersistentTurnStatus"
                      :send-with-enter="sendWithEnter" :in-progress-submit-mode="inProgressSendMode"
                      :dictation-enabled="dictationEnabled"
                      :dictation-click-to-toggle="dictationClickToToggle" :dictation-auto-send="dictationAutoSend"
                      :dictation-language="dictationLanguage"
                      @update:selected-collaboration-mode="onSelectCollaborationMode"
                      @submit="onSubmitThreadMessage" @command="onComposerCommand" @update:selected-model="onSelectModel"
                      @update:selected-reasoning-effort="onSelectReasoningEffort"
                      @update:selected-speed-mode="onSelectSpeedMode"
                      @permission-error="lockThreadForActiveWriter"
                      @update:permission-mode="permissionOverrides = $event"
                      @interrupt="onInterruptTurn" @resume="onContinueInterruptedTurn('manual')" />
                  </div>
                  </template>
                </div>
              </template>
            </div>
          </template>
        </section>
        <OverlayTransition kind="detail">
          <AgentPanel
            v-if="isAgentPanelOpen"
            :parent-id="selectedThreadId"
            :parent-messages="filteredMessages"
            :cwd="composerCwd"
            :transcript="agentTranscript"
            :pending-requests="agentPendingRequests"
            :text-animations-enabled="textAnimationsEnabled"
            :load-earlier-messages="loadOlderMessages"
            @select="openAgentPanel"
            @retry="inspectAgent(agentTranscript.id)"
            @respond-server-request="onRespondAgentServerRequest"
            @close="closeAgentPanel"
          />
        </OverlayTransition>
        <OverlayTransition kind="detail">
          <ContentInspectorPanel
            v-if="showInspectorPanel"
            :git-status-text="inspectorGitStatusText"
            :commit-text="inspectorCommitText"
            :can-show-branch-status="canShowInspectorBranchStatus"
            :current-branch="currentThreadBranch"
            :head-sha="currentThreadHeadSha"
            :head-subject="currentThreadHeadSubject"
            :loading-branches="isLoadingThreadBranches"
            :show-progress-section="showInspectorProgressSection"
            :progress-toggle-label="inspectorProgressToggleLabel"
            :progress-expanded="isInspectorProgressExpanded"
            :progress-items="inspectorProgressItems"
            :show-open-terminal="showInspectorOpenTerminal"
            :is-opening-terminal="isOpeningInspectorTerminal"
            @close="showInspectorPanel = false"
            @toggle-progress="toggleInspectorProgress"
            @open-terminal="onOpenTerminalFromInspector"
          />
        </OverlayTransition>
        </div>
      </section>
    </template>
  </DesktopLayout>
  <ProjectFolderPicker
    v-if="existingFolderPicker && existingFolderPicker.initialPath !== null"
    v-model:show-hidden="showHiddenFolders"
    :initial-path="existingFolderPicker.initialPath"
    :open-folder="onConfirmExistingFolder"
    @close="onCloseExistingFolderPanel"
  />
  <Teleport v-if="contextActionError" :to="contextActionErrorDialog ?? 'body'">
    <div class="conversation-action-toast" :class="{ 'conversation-action-toast-modal': contextActionErrorDialog }" role="alert">
      <span>{{ t(contextActionError) }}</span>
      <button type="button" :aria-label="t('Close')" @click="clearContextActionError"><IconCodexX class="size-4" /></button>
    </div>
  </Teleport>
  <Teleport v-if="threadClipboardStatus && !contextActionError" to="body">
    <div class="conversation-action-toast" role="status" aria-live="polite">
      <span>{{ t(threadClipboardStatus) }}</span>
      <button type="button" :aria-label="t('Close')" @click="clearThreadClipboardStatus"><IconCodexX class="size-4" /></button>
    </div>
  </Teleport>
  <div v-if="!contextActionError && !threadClipboardStatus && forkError" class="conversation-action-toast" role="alert">
    <span>{{ t(forkError) }}</span>
    <button type="button" :aria-label="t('Close')" @click="forkError = ''"><IconCodexX class="size-4" /></button>
  </div>
  <div v-else-if="!contextActionError && !threadClipboardStatus && archivedUndoThread" class="conversation-action-toast" role="status" aria-live="polite">
    <span>{{ t('Thread archived') }}</span>
    <button type="button" @click="undoArchiveThread">{{ t('Undo') }}</button>
  </div>
  <CodexLoginModal
    v-if="isCodexLoginModalOpen"
    v-model:callback-url="codexLoginCallbackUrl"
    :error="accountActionError"
    :is-completing="isCompletingCodexLogin"
    :login-url="codexLoginUrl"
    @cancel="onCancelCodexLoginModal"
    @submit="onSubmitCodexLoginCallback"
  />
  <ContextActionMenu
    v-if="globalContextMenu"
    :anchor="globalContextMenu.details.anchor"
    :items="globalContextMenu.items"
    @select="selectGlobalContextAction"
    @close="globalContextMenu = null"
  />
  <AppTooltip />
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onMounted, onUnmounted, provide, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import DesktopLayout from './components/layout/DesktopLayout.vue'
import AppSidebar from './components/sidebar/AppSidebar.vue'
import { usePinnedThreads } from './components/sidebar/pinnedThreadUtils'
import ContentHeader from './components/content/ContentHeader.vue'
import ThreadComposer from './components/content/ThreadComposer.vue'
import ThreadHistoryMessageEditor from './components/content/ThreadHistoryMessageEditor.vue'
import ThreadPendingRequestPanel from './components/content/ThreadPendingRequestPanel.vue'
import QueuedMessages from './components/content/QueuedMessages.vue'
import ThreadGoalRow from './components/content/ThreadGoalRow.vue'
import GoalAutoRetryStatus from './components/content/GoalAutoRetryStatus.vue'
import WriterConflictAlert from './components/content/WriterConflictAlert.vue'
import PersistentTurnStatusPill from './components/content/PersistentTurnStatusPill.vue'
import ThinkingShimmer from './components/content/ThinkingShimmer.vue'
import ComposerDropdown from './components/content/ComposerDropdown.vue'
import ComposerRuntimeDropdown from './components/content/ComposerRuntimeDropdown.vue'
import SidebarThreadControls from './components/sidebar/SidebarThreadControls.vue'
import IconTablerLayoutSidebar from './components/icons/IconTablerLayoutSidebar.vue'
import IconTablerLayoutSidebarFilled from './components/icons/IconTablerLayoutSidebarFilled.vue'
import {
  IconCodexBranch,
  IconCodexFolder,
  IconCodexHomepageLogo,
  IconCodexPlus,
  IconCodexSkills,
  IconCodexX,
} from './components/icons/codex'
import ContextActionMenu from './components/common/ContextActionMenu.vue'
import { hasEnabledContextMenuActions, type ContextMenuItem } from './components/common/contextActionMenu'
import {
  createGlobalContextMenuDetails,
  buildGlobalContextMenuItems,
  dispatchGlobalContextMenu,
  globalEditableHistoryCapabilities,
  isGlobalContextMenuKey,
  runGlobalEditableContextAction,
  type GlobalContextMenuDetails,
} from './components/common/globalContextMenu'
import { buildInspectorPlanProgress } from './components/content/inspectorProgress'
import {
  CHAT_WIDTH_PRESETS,
  buildSettingsHelp,
} from './app/appConfig'
import { buildDirectoryTryPrompt, getDirectoryTryItemKey } from './app/directoryTry'
import {
  loadLastChatId,
  loadSidebarCollapsed,
  saveLastChatId,
  saveSidebarCollapsed,
} from './app/preferences'
import {
  buildExportFileName,
  buildThreadMarkdown,
  resolveExportMessages,
} from './app/threadExport'
import { isActiveWriterError, ThreadGoalSubmissionError, useDesktopState } from './composables/useDesktopState'
import { useMobile } from './composables/useMobile'
import { useAccounts } from './composables/useAccounts'
import { usePreferences } from './composables/usePreferences'
import { useTelegramConfig } from './composables/useTelegramConfig'
import { useHomeDirectory } from './composables/useHomeDirectory'
import { useScreenWakeLock } from './composables/useScreenWakeLock'
import { useUiLanguage } from './composables/useUiLanguage'
import { canonicalSubagentRoute } from './app/subagentRoute'
import OverlayTransition from './components/ui/OverlayTransition.vue'
import AppTooltip from './components/ui/AppTooltip.vue'
import {
  cloneGithubRepository,
  createPermanentWorktree,
  createWorktree,
  createProjectlessThreadDirectory,
  fetchThreadGeneratedImage,
  fetchThreadUserImage,
  getThreadItem,
  getGitBranchState,
  getGitRepositoryStatus,
  getWorktreeBranchOptions,
  getProjectRootSuggestion,
  openProjectRoot,
  openTerminalAtDirectory,
  searchThreads,
  startThreadReview,
} from './api/codexGateway'
import {
  cloneTurnDraft,
  draftFromUserMessage,
  findFinalAssistantResponse,
  findLatestUserTurn,
  type TurnDraft,
} from './app/turnHistoryActions'
import type { ComposerServiceTier, ReasoningEffort, SpeedMode, UiMessage, UiServerRequest, UiServerRequestReply, UiThread, UiThreadTokenUsage } from './types/codex'
import { goalCommandAction, goalObjectiveError, type ThreadGoal, type ThreadGoalEdit } from './api/threadGoal'
import type { ComposerDraftPayload, ComposerDraftSelection, SubmitPayload as ThreadSubmitPayload, ThreadComposerExposed } from './components/content/ThreadComposer.vue'
import type { ComposerHistoryMessage } from './components/content/composerInputHistory'
import { createDraftSubmissions, discardStoredDraft, newThreadDraftId, persistDraftForThread } from './components/content/threadComposerDraft'
import { retryablePrompt } from './components/content/threadErrorPresentation'
import { parseGoalCommand, type ComposerSlashCommand } from './components/content/slashCommands'
import type { ThreadQueueRemoval, WorktreeBranchOption } from './api/codexGateway'
import type {
  DirectoryTryItemPayload,
} from './app/appTypes'
import { encodeBrowsePath, getPathLeafName } from './pathUtils.js'
import { projectKey, projectTitle, projectTitles } from './utils/threadOrder'
import { isImeComposingKeydown, shouldHandleEnterKeydown } from './utils/keyboard'
import { isEditableShortcutTarget, matchesCodexShortcut } from './utils/shortcuts'
import { joinPath, normalizeAbsolutePath } from './utils/pathHelpers'
import { isPwaDisplayMode } from './utils/pwaTheme'
import { onThreadPermissionSettings, type ThreadPermissionOverrides } from './api/threadPermissions'
import { createPendingComposerPermissions, pendingComposerPermissionsKey } from './components/content/pendingComposerPermissions'
import { copyImage, triggerDownload } from './components/content/attachmentContext'
import { copyText } from './components/content/threadConversationContext'
import { getEditableContextPasteHandler } from './components/common/editableContextPaste'
import { threadContextLink } from './components/sidebar/sidebarContextMenu'
import { appContextMenuSurface, buildAppContextMenuItems, formatContextQuote } from './app/appContextMenu'
import { readThreadClipboardMarkdown } from './app/threadClipboard'
import { readThreadHistory, type ThreadHistorySnapshot } from './app/threadHistoryReader'

const ThreadConversation = defineAsyncComponent(() => import('./components/content/ThreadConversation.vue'))
const AgentPanel = defineAsyncComponent(() => import('./components/content/AgentPanel.vue'))
const ProjectFolderPicker = defineAsyncComponent(() => import('./components/content/ProjectFolderPicker.vue'))
const ReviewPane = defineAsyncComponent(() => import('./components/content/ReviewPane.vue'))
const PluginsHub = defineAsyncComponent(() => import('./components/content/PluginsHub.vue'))
const SkillsHub = defineAsyncComponent(() => import('./components/content/SkillsHub.vue'))
const ContentInspectorPanel = defineAsyncComponent(() => import('./components/content/ContentInspectorPanel.vue'))
const CodexLoginModal = defineAsyncComponent(() => import('./components/content/CodexLoginModal.vue'))
const AccountSettingsPanel = defineAsyncComponent(() => import('./components/content/AccountSettingsPanel.vue'))
const { t, uiLanguagePreference, uiLanguageOptions, setUiLanguage } = useUiLanguage()
const appSidebarRef = ref<InstanceType<typeof AppSidebar> | null>(null)
const pinnedThreads = usePinnedThreads()

const worktreeName = import.meta.env.VITE_WORKTREE_NAME ?? 'unknown'
const appVersion = import.meta.env.VITE_APP_VERSION ?? 'unknown'
const SETTINGS_HELP = computed(() => buildSettingsHelp(t))

const {
  projectGroups,
  sidebarGroups,
  getListedThread,
  configuredProjectRoots,
  projectRootRealPaths,
  loadWorkspaceRootOptionsState,
  threadSortMode,
  setThreadSortMode,
  reorderProjects,
  projectDisplayNameById,
  selectedThread,
  selectedThreadInProgress,
  selectedThreadCompactionPending,
  selectedThreadGoal,
  selectedThreadGoalDisplay,
  selectedInterruptedTurnId,
  selectedManualInterruptedTurnId,
  isContinuingInterruptedTurn,
  continueInterruptedTurn,
  selectedPersistentTurnStatus,
  selectedThreadTokenUsage,
  selectedThreadServerRequests,
  getThreadPendingRequests,
  selectedLiveOverlay,
  agentTranscript,
  inspectAgent,
  parentOfThread,
  newThreadLiveOverlay,
  codexQuota,
  selectedThreadId,
  availableCollaborationModes,
  availableModelOptions,
  selectedCollaborationMode,
  readReasoningEffortForThread,
  readSpeedModeForThread,
  readServiceTierForThread,
  restoreQueuedServiceTier,
  modelCatalogConfigText,
  modelCatalogConfigPath,
  modelCatalogConfigError,
  codexCliMissingError,
  isCodexCliRestartConfirming,
  isRestartingCodexCli,
  codexCliRestartMessage,
  codexCliRestartError,
  installedSkills,
  accountRateLimitSnapshots,
  messages,
  getThreadReply,
  selectedTurnIndices,
  hasMoreOlderMessages,
  isLoadingThreads,
  isThreadListFullyLoaded,
  hasMoreThreadHistory,
  isLoadingMessages,
  isLoadingOlderMessages,
  isLoadingMoreThreadHistory,
  isSendingMessage,
  isInterruptingTurn,
  isSelectedThreadInterruptPending,
  isUpdatingSpeedMode,
  isRollingBack,
  isModelCatalogSaving,
  error: desktopError,
  refreshAll,
  refreshSkills,
  selectThread,
  ensureThreadMessagesLoaded,
  ensureThreadSummaryLoaded,
  setThreadReadState,
  compactSelectedThread,
  loadOlderMessages,
  loadMoreThreadHistory,
  insertThreadSummaries,
  archiveThreadById,
  unarchiveThreadById,
  deleteThreadSessionById,
  forkThreadById,
  renameThreadById,
  forkThreadFromTurn,
  sendMessageToThread,
  sendMessageToNewThread,
  interruptSelectedThreadTurn,
  selectedThreadWriterLocked,
  selectedWriterLock,
  retrySelectedWriterLock,
  lockThreadForActiveWriter,
  selectedThreadQueuedMessages,
  selectedQueueBusy,
  selectedQueueError,
  dismissQueueError,
  selectedSteerConflict,
  dismissSteerConflict,
  removeQueuedMessage,
  reorderQueuedMessage,
  steerQueuedMessage,
  setSelectedCollaborationMode,
  readModelIdForThread,
  isModelSelectableForThread,
  setSelectedModelIdForThread,
  resetNewThreadRunConfig,

  setSelectedReasoningEffort,
  updateSelectedSpeedMode,
  setModelCatalogConfigText,
  saveModelCatalogConfigText,
  restartCodexCliFromSettings,
  respondToPendingServerRequest,
  renameProject,
  removeProject,
  deleteProjectSessionsByCwd,
  pinProjectToTop,
  continueActiveGoalOnOpen,
  ensureThreadGoal,
  submitGoalCommand,
  getGoalAutoRetryState,
  cancelGoalAutoRetry,
  reconcileGoalAutoRetrySettings,
  updateThreadGoal,
  clearThreadGoalForThread,
  startRealtimeSync,
  stopRealtimeSync,
  primeSelectedThread,
  rollbackSelectedThread,
} = useDesktopState({ onThreadsRemoved: pinnedThreads.removeThreadPins })

const route = useRoute()
const router = useRouter()
const { isMobile } = useMobile()
const {
  sendWithEnter,
  inProgressSendMode,
  darkMode,
  restoreLastChat,
  showContextWindowUsage,
  keepScreenAwake,
  goalAutoRetryEnabled,
  goalAutoRetryMaxAttempts,
  chatWidth,
  codeBlockScrollbarsEnabled,
  textAnimationsEnabled,
  dictationEnabled,
  dictationClickToToggle,
  dictationAutoSend,
  dictationLanguage,
  chatWidthLabel,
  dictationLanguageOptions,
  toggleSendWithEnter,
  cycleInProgressSendMode,
  setDarkMode,
  cycleChatWidth,
  toggleCodeBlockScrollbars,
  toggleTextAnimations,
  toggleDictationEnabled,
  toggleDictationClickToToggle,
  toggleDictationAutoSend,
  toggleGoalAutoRetry,
  setGoalAutoRetryMaxAttempts,
} = usePreferences()
watch([goalAutoRetryEnabled, goalAutoRetryMaxAttempts], () => reconcileGoalAutoRetrySettings())
type HistoryMessageEditState = {
  messageId: string
  turnId: string
  draft: ComposerDraftPayload
  reverted: boolean
  sending: boolean
}
type UndoneTurnState = {
  threadId: string
  turnId: string
  draft: TurnDraft
}
type ThreadRunConfigSnapshot = {
  modelId: string
  reasoningEffort: ReasoningEffort | ''
  serviceTier?: ComposerServiceTier
  collaborationMode: 'default' | 'plan'
  permissionOverrides?: ThreadPermissionOverrides
  awaitTurnStart?: boolean
}
function captureThreadRunConfig(): ThreadRunConfigSnapshot {
  return {
    modelId: composerSelectedModelId.value,
    reasoningEffort: composerSelectedReasoningEffort.value,
    serviceTier: readServiceTierForThread(composerThreadContextId.value),
    collaborationMode: selectedCollaborationMode.value,
    ...(permissionOverrides.value ? { permissionOverrides: permissionOverrides.value } : {}),
  }
}
function submitWithPermissions(send: (config: ThreadRunConfigSnapshot) => Promise<boolean>): Promise<boolean> {
  if (!permissionsReady.value) return Promise.resolve(false)
  const config = captureThreadRunConfig()
  return pendingPermissions.submit(config.permissionOverrides, () => send(config))
}
function captureNewThreadSendOptions() {
  return {
    ...captureThreadRunConfig(),
    selectCreatedThread: false,
    awaitTurnStart: true,
  } as const
}
const homeThreadComposerRef = ref<ThreadComposerExposed | null>(null)
const threadComposerRef = ref<ThreadComposerExposed | null>(null)
const draftSubmissions = createDraftSubmissions()
const permissionOverrides = shallowRef<ThreadPermissionOverrides>()
const pendingPermissions = createPendingComposerPermissions()
provide(pendingComposerPermissionsKey, pendingPermissions)
type GlobalContextMenuState = {
  details: GlobalContextMenuDetails
  items: readonly ContextMenuItem[]
  threadId: string
}
const globalContextMenu = shallowRef<GlobalContextMenuState | null>(null)
const contextActionError = ref('')
const contextActionErrorDialog = shallowRef<HTMLDialogElement | null>(null)
const threadClipboardStatus = ref('')
let threadClipboardRead: AbortController | undefined
let threadClipboardStatusTimer: ReturnType<typeof setTimeout> | undefined
let contextActionRevision = 0
watch(contextActionErrorDialog, (dialog, _, onCleanup) => {
  if (!dialog) return
  if (!dialog.isConnected || !dialog.open) {
    contextActionErrorDialog.value = null
    return
  }
  const fallBackToPage = () => {
    if (!dialog.isConnected || !dialog.open) contextActionErrorDialog.value = null
  }
  dialog.addEventListener('close', fallBackToPage)
  // Vue may remove a modal without a close event. Observe only while its
  // feedback is visible so the toast can return to the page when it unmounts.
  const observer = new MutationObserver(fallBackToPage)
  observer.observe(dialog, { attributes: true, attributeFilter: ['open'] })
  for (let ancestor = dialog.parentElement; ancestor; ancestor = ancestor.parentElement) {
    observer.observe(ancestor, { childList: true })
  }
  onCleanup(() => {
    dialog.removeEventListener('close', fallBackToPage)
    observer.disconnect()
  })
}, { flush: 'post' })
// A settings notification may arrive while this thread's composer is unmounted.
onUnmounted(onThreadPermissionSettings(pendingPermissions.receiveSettings))
const busyGoalContexts = ref(new Set<string>())
const goalError = ref<{ contextId: string; message: string } | null>(null)
const goalReplacement = ref('')
const pendingForks = new Set<string>()
const forkError = ref('')
const archivedUndoThread = ref<{ id: string; title: string } | null>(null)
let archivedUndoTimer: ReturnType<typeof setTimeout> | null = null
const threadConversationRef = ref<{ jumpToLatest: () => void; prepareForSubmit: () => () => void } | null>(null)
const editingQueueIndices = new Map<string, number>()
const deferredQueueEdits = ref(new Map<string, ThreadQueueRemoval[]>())
const historyEdits = ref(new Map<string, HistoryMessageEditState>())
const undoneTurnsByThreadId = ref<Record<string, UndoneTurnState[]>>({})
const isHistoryActionInFlight = ref(false)
const historyImageRead = shallowRef<AbortController>()
const historyImageError = ref(false)
let exportRead: AbortController | undefined
const isRouteSyncInProgress = ref(false)
const directoryTryInFlightKey = ref('')
let hasPendingRouteSync = false
const hasInitialized = ref(false)
const newThreadCwd = ref('')
const newThreadRuntime = ref<'local' | 'worktree'>('local')
const gitRepoStatusByCwd = ref<Record<string, boolean>>({})
const gitRepoStatusRequestByCwd = new Map<string, Promise<boolean>>()
const newWorktreeBaseBranch = ref('')
const worktreeBranchOptions = ref<WorktreeBranchOption[]>([])
const isLoadingWorktreeBranches = ref(false)
const worktreeInitStatus = ref<{ phase: 'idle' | 'running' | 'error'; title: string; message: string }>({
  phase: 'idle',
  title: '',
  message: '',
})
const isSidebarCollapsed = ref(loadSidebarCollapsed())
const sidebarSearchQuery = ref('')
const isSidebarSearchVisible = ref(false)
const serverMatchedThreadIds = shallowRef<string[] | null>(null)
let threadBranchesRequestId = 0
const isSettingsOpen = ref(false)
const automationTarget = ref<{ scope: 'thread' | 'project'; threadId: string; cwd: string } | null>(null)
const automationThreadTargetId = computed(() => {
  if (isSettingsOpen.value && automationTarget.value) return automationTarget.value.threadId
  return route.name === 'thread' ? selectedThreadId.value : ''
})
const automationCwdTarget = computed(() => {
  if (isSettingsOpen.value && automationTarget.value) return automationTarget.value.cwd
  return isDirectoryRoute.value ? '' : composerCwd.value
})
const automationScopeTarget = computed(() =>
  isSettingsOpen.value && automationTarget.value ? automationTarget.value.scope : 'thread',
)
const isReviewPaneOpen = ref(false)
const currentThreadBranch = ref<string | null>(null)
const currentThreadHeadSha = ref<string | null>(null)
const currentThreadHeadSubject = ref<string | null>(null)
const isThreadDetachedHead = ref(false)
const isThreadWorktreeDirty = ref(false)
const isLoadingThreadBranches = ref(false)
const isProjectSetupModalOpen = ref(false)
const projectSetupMode = ref<'create' | 'clone'>('create')
const projectSetupBaseDir = ref('')
const projectNameDraft = ref('')
const githubCloneUrlDraft = ref('')
const projectSetupError = ref('')
const isProjectSetupSubmitting = ref(false)
const projectSetupPrimaryInputRef = ref<HTMLInputElement | null>(null)
const existingFolderPicker = shallowRef<{ fromComposer: boolean; initialPath: string | null } | null>(null)
const showHiddenFolders = ref(false)
const visualViewportHeight = ref(typeof window !== 'undefined' ? window.visualViewport?.height ?? window.innerHeight : 0)
const visualViewportOffsetTop = ref(typeof window !== 'undefined' ? window.visualViewport?.offsetTop ?? 0 : 0)
const layoutViewportHeight = ref(typeof window !== 'undefined' ? window.innerHeight : 0)
const showInspectorPanel = ref(false)

watch(isSettingsOpen, (isOpen) => {
  if (!isOpen) automationTarget.value = null
})

const routeThreadId = computed(() => {
  const rawThreadId = route.params.threadId
  return typeof rawThreadId === 'string' ? rawThreadId : ''
})
const unavailableThreadId = ref('')
const isAgentPanelOpen = computed(() => Boolean(routeThreadId.value)
  && routeThreadId.value === selectedThreadId.value && route.query.agent !== undefined)
const agentPendingRequests = computed(() => agentTranscript.value.id
  ? getThreadPendingRequests(agentTranscript.value.id)
  : [])
watch(() => isAgentPanelOpen.value && typeof route.query.agent === 'string' ? route.query.agent.trim() : '', (id) => {
  void inspectAgent(id)
}, { immediate: true })

const isHomeRoute = computed(() => route.name === 'home')
const isPluginsRoute = computed(() => route.name === 'plugins')
const isSkillsRoute = computed(() => route.name === 'skills')
const isDirectoryRoute = computed(() => isPluginsRoute.value || isSkillsRoute.value)
const contentTitle = computed(() => {
  if (isPluginsRoute.value) return t('Plugins')
  if (isSkillsRoute.value) return t('Skills')
  if (isHomeRoute.value) return t('Start new thread')
  return selectedThread.value?.title ?? t('Choose a thread')
})
const pageTitle = computed(() => {
  if (isDirectoryRoute.value) return contentTitle.value
  const threadTitle = selectedThread.value?.title?.trim() ?? ''
  return threadTitle || 'CodeS Plus'
})
const filteredMessages = computed(() =>
  messages.value.filter((message) => {
    const type = normalizeMessageType(message.messageType, message.role)
    if (type === 'worked') return true
    if (type === 'turnActivity.live' || type === 'turnError.live' || type === 'agentReasoning.live') return false
    return true
  }),
)
const composerSentMessageHistory = computed<ComposerHistoryMessage[]>((previous) => {
  const sent = filteredMessages.value.filter((message) => message.role === 'user'
    && !message.isUnhandled
    && !message.automation
    && (message.messageType !== 'userMessage.optimistic' || !draftSubmissions.isPending(selectedThreadId.value))
    && !message.messageType?.startsWith('userContent.')
    && message.text.trim().length > 0)
  // Assistant deltas rebuild the transcript without changing the composer's input history.
  if (previous?.length === sent.length && sent.every(({ id, turnId, turnIndex, text }, index) => {
    const old = previous[index]
    return old.id === id && old.turnId === turnId && old.turnIndex === turnIndex && old.text === text
  })) return previous
  return sent.map(({ id, turnId, turnIndex, text }) => ({ id, turnId, turnIndex, text }))
})
const latestUserTurnId = computed(() => {
  for (let index = messages.value.length - 1; index >= 0; index -= 1) {
    const message = messages.value[index]
    if (message.role !== 'user') continue
    const turnId = message.turnId?.trim() ?? ''
    if (turnId.length > 0) return turnId
  }
  return ''
})
const historyEdit = computed(() => historyEdits.value.get(selectedThreadId.value))
const failedPrompt = computed(() => retryablePrompt(filteredMessages.value))
const isEditingHistoryMessage = computed(() => Boolean(historyEdit.value))
const canSendHistoryEdit = computed(() => !isHomeRoute.value && !selectedThreadWriterLocked.value
  && !isHistoryActionInFlight.value && !isSelectedThreadInProgress.value && !isRollingBack.value
  && permissionsReady.value && !isUpdatingSpeedMode.value && !isContinuingInterruptedTurn.value && !isGoalBusy.value
  && composerSelectedModelIsSelectable.value && !selectedThreadPendingRequest.value
  && !draftSubmissions.isPending(selectedThreadId.value))
const composerThreadContextId = computed(() => (isHomeRoute.value || isDirectoryRoute.value ? '__new-thread__' : selectedThreadId.value))
const composerDraftId = computed(() => isHomeRoute.value ? newThreadDraftId(newThreadCwd.value) : composerThreadContextId.value)
const homeLiveOverlay = computed(() => isHomeRoute.value && draftSubmissions.isPending(composerDraftId.value) ? newThreadLiveOverlay.value : null)
// A new goal stays on its draft until the first turn is accepted. Keep its
// retry bound to that draft even when switching between home workspaces.
const newGoalThreads = ref(new Map<string, string>())
const goalRetry = computed(() => {
  const threadId = isHomeRoute.value ? newGoalThreads.value.get(composerDraftId.value) : selectedThreadId.value
  if (!threadId || !goalAutoRetryEnabled.value || !goalAutoRetryMaxAttempts.value) return null
  const retry = getGoalAutoRetryState(threadId)
  return retry.pending ? { ...retry, threadId } : null
})

function onCancelGoalRetry(): void {
  if (goalRetry.value) cancelGoalAutoRetry(goalRetry.value.threadId)
}

let homeDraftRevision = 0
watch([composerDraftId, () => route.fullPath], () => { homeDraftRevision += 1 }, { flush: 'sync' })
const composerSelectedModelId = computed(() => readModelIdForThread(composerThreadContextId.value))
const isGoalBusy = computed(() => busyGoalContexts.value.has(composerDraftId.value))
const goalActionError = computed(() => goalError.value?.contextId === composerDraftId.value ? goalError.value.message : '')
watch(composerDraftId, closeGoalEditor)
// Completion can arrive while a replacement is awaiting confirmation. Leave
// the unsent text in the composer; only another submit should start the goal.
watch(() => selectedThreadGoal.value?.status, status => {
  if (!status || status === 'complete') closeGoalEditor()
})
const composerSelectedReasoningEffort = computed(() => readReasoningEffortForThread(composerThreadContextId.value))
const selectedSpeedMode = computed(() => readSpeedModeForThread(composerThreadContextId.value))
const composerSelectedModelIsSelectable = computed(() => isModelSelectableForThread(composerThreadContextId.value))
const selectedThreadPendingRequest = computed<UiServerRequest | null>(() => {
  const rows = selectedThreadServerRequests.value
  return rows.length > 0 ? rows[rows.length - 1] : null
})
const canQuoteToComposer = computed(() => {
  const threadId = selectedThreadId.value
  return Boolean(threadId && route.name === 'thread' && routeThreadId.value === threadId
    && composerThreadContextId.value === threadId && threadComposerRef.value
    && !selectedThreadWriterLocked.value && !selectedThreadPendingRequest.value && !historyEdit.value
    && !isHistoryActionInFlight.value && !isRollingBack.value && !draftSubmissions.isPending(threadId))
})
let pendingDraftSelection: ComposerDraftSelection | null = null
watch([selectedThreadId, routeThreadId, selectedThreadWriterLocked, isReviewPaneOpen, unavailableThreadId], () => {
  pendingDraftSelection = null
}, { flush: 'sync' })
watch(() => Boolean(selectedThreadPendingRequest.value), pending => {
  if (pending) {
    // A second request can arrive before the remounted editor restores its selection.
    if (pendingDraftSelection) return
    const selection = threadComposerRef.value?.captureDraftSelection()
    pendingDraftSelection = selection && selection.draftId === selectedThreadId.value && selection.draftId === routeThreadId.value
      ? selection : null
    return
  }
  if (!pendingDraftSelection) return
  void nextTick(() => {
    if (!pendingDraftSelection || selectedThreadPendingRequest.value) return
    threadComposerRef.value?.restoreDraftSelection(pendingDraftSelection)
    pendingDraftSelection = null
  })
})
const canResumeManuallyInterruptedTurn = computed(() => Boolean(selectedManualInterruptedTurnId.value) && permissionsReady.value
  && !isEditingHistoryMessage.value && !isHistoryActionInFlight.value && !isRollingBack.value
  && !goalReplacement.value && !isGoalBusy.value && !codexCliMissingError.value)
const visiblePersistentTurnStatus = computed(() => (
  selectedThreadQueuedMessages.value.length || isEditingHistoryMessage.value || selectedThreadWriterLocked.value || selectedThreadPendingRequest.value
    ? null : selectedPersistentTurnStatus.value
))
const sleepCountdownVisible = computed(() => {
  const status = visiblePersistentTurnStatus.value
  return status?.isSleeping === true && Number.isFinite(status.startedAtMs) && Number.isFinite(status.durationMs)
    && !selectedLiveOverlay.value?.errorText
})
const pluginsCwd = ref('')
const composerCwd = computed(() => {
  if (isPluginsRoute.value) return pluginsCwd.value
  if (isHomeRoute.value) return newThreadCwd.value.trim()
  return selectedThread.value?.cwd?.trim() ?? ''
})
// A persisted thread starts selected from the URL before thread/list has
// hydrated its workspace metadata. Avoid a projectless permission read in
// that gap; new-chat/projectless contexts already know their config scope.
const permissionContextReady = computed(() => {
  if (isHomeRoute.value || isDirectoryRoute.value) return true
  const threadId = selectedThreadId.value.trim()
  if (threadId) return selectedThread.value?.id === threadId
  // On a direct /thread/:id open, selectedThreadId is still empty before the
  // router's startup selection runs. That is not a projectless chat.
  return !routeThreadId.value.trim()
})
const permissionsReady = computed(() => permissionContextReady.value
  && pendingPermissions.ready(composerThreadContextId.value, composerCwd.value, permissionOverrides.value))
watch([composerThreadContextId, composerCwd, isDirectoryRoute], () => {
  permissionOverrides.value = undefined
}, { flush: 'sync' })
const canShowInspectorBranchStatus = computed(() => (
  (route.name === 'thread' && selectedThreadId.value.length > 0) ||
  (isHomeRoute.value && isNewThreadCwdGitRepo.value)
))
const isVirtualKeyboardOpen = computed(() => {
  if (!isMobile.value) return false
  if (visualViewportHeight.value <= 0 || layoutViewportHeight.value <= 0) return false
  return layoutViewportHeight.value - visualViewportHeight.value > 120
})
const isSelectedThreadInProgress = computed(() => !isHomeRoute.value && (!!goalRetry.value || selectedThreadInProgress.value))
function cancelHistoryReads(): void {
  historyImageRead.value?.abort()
  historyImageError.value = false
  exportRead?.abort()
}
watch([selectedThreadId, routeThreadId], cancelHistoryReads, { flush: 'sync' })
watch([isSelectedThreadInProgress, selectedThreadWriterLocked, () => draftSubmissions.isPending(selectedThreadId.value)], () => {
  historyImageRead.value?.abort()
  historyImageError.value = false
}, { flush: 'sync' })
onUnmounted(cancelHistoryReads)
const hasRunningTasks = computed(() => isSendingMessage.value || isSelectedThreadInProgress.value
  || projectGroups.value.some(group => group.threads.some(thread => thread.inProgress)))
const { supported: screenWakeLockSupported, unavailable: screenWakeLockUnavailable } = useScreenWakeLock(keepScreenAwake, hasRunningTasks)
const showThreadContextBadge = computed(() => route.name === 'thread' && selectedThreadId.value.trim().length > 0)
const isAccountSwitchBlocked = computed(() =>
  isSendingMessage.value ||
  isInterruptingTurn.value ||
  isSelectedThreadInProgress.value ||
  selectedThreadServerRequests.value.length > 0,
)
const homeLiveOverlayDisplayLabel = computed(() => t(homeLiveOverlay.value?.activityLabel?.trim() || 'Thinking'))
const accountState = useAccounts(isAccountSwitchBlocked, () => {
  stopRealtimeSync({ accountChanged: true })
  startRealtimeSync()
  void refreshAll({
    includeSelectedThreadMessages: true,
  })
})
const {
  isCompletingCodexLogin,
  isCodexLoginModalOpen,
  codexLoginUrl,
  codexLoginCallbackUrl,
  accountActionError,
  loadAccountsState,
  onCancelCodexLoginModal,
  onSubmitCodexLoginCallback,
} = accountState
const {
  isTelegramConfigOpen,
  telegramBotTokenDraft,
  telegramAllowedUserIdsDraft,
  telegramConfigError,
  isTelegramSaving,
  telegramStatus,
  telegramStatusText,
  saveTelegramConfig,
} = useTelegramConfig()
const { homeDirectory, loadHomeDirectory } = useHomeDirectory()
watch(() => route.fullPath, () => {
  globalContextMenu.value = null
  clearContextActionError()
  onCloseExistingFolderPanel()
  showInspectorPanel.value = false
  forkError.value = ''
})
const inspectorPlanProgress = computed(() => showInspectorPanel.value
  ? buildInspectorPlanProgress(filteredMessages.value)
  : null)
const showInspectorProgressSection = computed(() => inspectorPlanProgress.value !== null)
const inspectorProgressItems = computed(() => inspectorPlanProgress.value?.items ?? [])
const isInspectorProgressExpanded = ref(true)
const lastInspectorProgressAutoState = ref<{ messageId: string; isComplete: boolean } | null>(null)
watch(selectedThreadId, () => {
  lastInspectorProgressAutoState.value = null
  isInspectorProgressExpanded.value = true
}, { flush: 'sync' })
const inspectorProgressToggleLabel = computed(() => (
  isInspectorProgressExpanded.value ? t('Collapse progress') : t('Expand progress')
))
const inspectorGitStatusText = computed(() => {
  if (!canShowInspectorBranchStatus.value) return t('No Git repository')
  if (isLoadingThreadBranches.value) return t('Loading Git state')
  if (isThreadDetachedHead.value) return t('Detached HEAD')
  if (isThreadWorktreeDirty.value) return t('Local changes present')
  return t('Working tree clean')
})
const inspectorCommitText = computed(() => {
  const shortSha = currentThreadHeadSha.value?.trim().slice(0, 8) ?? ''
  const subject = currentThreadHeadSubject.value?.trim() ?? ''
  return [shortSha, subject].filter(Boolean).join(' · ')
})
// 终端在服务端机器上弹出，仅 localhost 访问时展示入口（服务端另有 loopback 校验）
const isLocalhostClient = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)
const showInspectorOpenTerminal = computed(() => isLocalhostClient && composerCwd.value.length > 0)
const isOpeningInspectorTerminal = ref(false)

async function onOpenTerminalFromInspector(): Promise<void> {
  const cwd = composerCwd.value
  if (!cwd || isOpeningInspectorTerminal.value) return
  isOpeningInspectorTerminal.value = true
  try {
    await openTerminalAtDirectory(cwd)
  } catch (error) {
    const message = error instanceof Error ? error.message : t('Failed to open terminal')
    window.alert(message)
  } finally {
    isOpeningInspectorTerminal.value = false
  }
}

watch(
  () => {
    // Closing the inspector must release transcript dependencies without
    // resetting a manual expansion choice for the same plan.
    if (!showInspectorPanel.value) return undefined
    const progress = inspectorPlanProgress.value
    return progress
      ? {
          messageId: progress.messageId,
          isComplete: progress.isComplete,
        }
      : null
  },
  (state) => {
    if (state === undefined) return
    if (!state) {
      lastInspectorProgressAutoState.value = null
      isInspectorProgressExpanded.value = true
      return
    }

    const previous = lastInspectorProgressAutoState.value
    if (previous?.messageId === state.messageId && previous.isComplete === state.isComplete) return

    isInspectorProgressExpanded.value = !state.isComplete
    lastInspectorProgressAutoState.value = state
  },
  { immediate: true },
)

function toggleInspectorProgress(): void {
  isInspectorProgressExpanded.value = !isInspectorProgressExpanded.value
}

function formatCompactTokenCount(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return new Intl.NumberFormat('en-US', {
    notation: value >= 1000 ? 'compact' : 'standard',
    maximumFractionDigits: value >= 100000 ? 0 : 1,
  }).format(Math.max(0, Math.trunc(value)))
}

function buildThreadContextTooltip(usage: UiThreadTokenUsage | null): string {
  if (!usage) {
    return t('Waiting for Codex thread/tokenUsage/updated events for this thread.')
  }

  const lines = [
    `${t('Current context usage')}: ${usage.currentContextTokens.toLocaleString()} ${t('tokens')}`,
    `${t('Cumulative thread usage')}: ${usage.total.totalTokens.toLocaleString()} ${t('tokens')}`,
  ]

  if (typeof usage.modelContextWindow === 'number') {
    lines.unshift(`${t('Model context window')}: ${usage.modelContextWindow.toLocaleString()} ${t('tokens')}`)
    lines.push(`${t('Remaining context')}: ${(usage.remainingContextTokens ?? 0).toLocaleString()} ${t('tokens')}`)
  } else {
    lines.push(t('Model context window is unavailable in the latest usage event.'))
  }

  return lines.join('\n')
}

const threadContextBadgeState = computed(() => {
  const remainingPercent = selectedThreadTokenUsage.value?.remainingContextPercent
  if (remainingPercent === null || typeof remainingPercent !== 'number') return 'pending'
  if (remainingPercent <= 10) return 'danger'
  if (remainingPercent <= 25) return 'warning'
  return 'ok'
})

const threadContextPrimaryText = computed(() => {
  const usage = selectedThreadTokenUsage.value
  if (!usage) return t('Awaiting data')
  if (typeof usage.remainingContextTokens === 'number') {
    return `${formatCompactTokenCount(usage.remainingContextTokens)} ${t('left')}`
  }
  return `${formatCompactTokenCount(usage.currentContextTokens)} ${t('used')}`
})

const threadContextSecondaryText = computed(() => {
  const usage = selectedThreadTokenUsage.value
  if (!usage) return t('Updates after the next token usage event')
  if (typeof usage.modelContextWindow === 'number') {
    return `${formatCompactTokenCount(usage.currentContextTokens)} ${t('used')} / ${formatCompactTokenCount(usage.modelContextWindow)}`
  }
  return t('Window size unavailable')
})

const threadContextTooltip = computed(() => buildThreadContextTooltip(selectedThreadTokenUsage.value))

const configuredProjectTitles = computed(() => projectTitles(configuredProjectRoots.value, projectDisplayNameById.value))
const newThreadFolderOptions = computed(() => {
  const roots = configuredProjectRoots.value
  const realPaths = projectRootRealPaths.value
  const selected = newThreadCwd.value.trim()
  const selectedKey = selected ? projectKey(selected, realPaths) : ''
  const options = roots.map((root) => ({
    value: projectKey(root, realPaths) === selectedKey ? selected : root,
    label: configuredProjectTitles.value.get(root) ?? root,
  }))
  if (selected && realPaths[selected] !== null && !options.some((option) => option.value === selected)) {
    options.unshift({ value: selected, label: projectTitle(selected, roots, projectDisplayNameById.value) })
  }
  return options
})

const isNewThreadCwdGitRepo = computed(() => {
  const cwd = newThreadCwd.value.trim()
  return cwd ? gitRepoStatusByCwd.value[cwd] === true : false
})
const projectGitRepoByName = computed<Record<string, boolean>>(() => {
  const result: Record<string, boolean> = {}
  for (const root of configuredProjectRoots.value) result[root] = gitRepoStatusByCwd.value[root] === true
  return result
})
const newWorktreeBranchDropdownOptions = computed<Array<{ value: string; label: string }>>(() => {
  const selectedBranch = newWorktreeBaseBranch.value.trim()
  const options = [...worktreeBranchOptions.value]
  if (selectedBranch && !options.some((option) => option.value === selectedBranch)) {
    options.unshift({ value: selectedBranch, label: selectedBranch })
  }
  return options
})
const isProjectNameDraftValid = computed(() => {
  const draft = projectNameDraft.value.trim()
  if (!draft) return false
  if (draft === '.' || draft === '..') return false
  return !/[\\/]/u.test(draft)
})
const canSubmitProjectSetup = computed(() => {
  const baseDir = projectSetupBaseDir.value.trim()
  if (!baseDir) return false
  if (projectSetupMode.value === 'create') return isProjectNameDraftValid.value
  return githubCloneUrlDraft.value.trim().length > 0
})
const projectSetupSubmitLabel = computed(() => {
  if (isProjectSetupSubmitting.value) {
    return projectSetupMode.value === 'clone' ? t('Cloning…') : t('Creating…')
  }
  return projectSetupMode.value === 'clone' ? t('Clone repository') : t('Create project')
})
const contentStyle = computed(() => {
  const preset = CHAT_WIDTH_PRESETS[chatWidth.value]
  const keyboardInset = Math.max(
    0,
    layoutViewportHeight.value - visualViewportHeight.value - visualViewportOffsetTop.value,
  )
  return {
    '--chat-column-max': preset.columnMax,
    '--chat-card-max': preset.cardMax,
    '--visual-viewport-height': visualViewportHeight.value > 0 ? `${visualViewportHeight.value}px` : '100dvh',
    '--visual-viewport-offset-top': `${Math.max(0, visualViewportOffsetTop.value)}px`,
    '--virtual-keyboard-inset': `${keyboardInset}px`,
  }
})

onMounted(() => {
  window.addEventListener('keydown', onWindowKeyDown)
  window.addEventListener('contextmenu', onGlobalContextMenu, true)
  window.addEventListener('keydown', onGlobalContextMenuKeydown, true)
  window.addEventListener('focus', onWindowFocus)
  window.addEventListener('resize', updateVisualViewportState)
  window.visualViewport?.addEventListener('resize', updateVisualViewportState)
  window.visualViewport?.addEventListener('scroll', updateVisualViewportState)
  updateVisualViewportState()
  startRealtimeSync()
  void initialize()
  void loadWorkspaceRootOptionsState()
})

onUnmounted(() => {
  clearContextActionError()
  onCloseExistingFolderPanel()
  window.removeEventListener('keydown', onWindowKeyDown)
  window.removeEventListener('contextmenu', onGlobalContextMenu, true)
  window.removeEventListener('keydown', onGlobalContextMenuKeydown, true)
  window.removeEventListener('focus', onWindowFocus)
  window.removeEventListener('resize', updateVisualViewportState)
  window.visualViewport?.removeEventListener('resize', updateVisualViewportState)
  window.visualViewport?.removeEventListener('scroll', updateVisualViewportState)
  if (archivedUndoTimer) {
    clearTimeout(archivedUndoTimer)
    archivedUndoTimer = null
  }
  stopRealtimeSync()
})

function updateVisualViewportState(): void {
  if (typeof window === 'undefined') return
  layoutViewportHeight.value = Math.max(layoutViewportHeight.value, window.innerHeight)
  visualViewportHeight.value = window.visualViewport?.height ?? window.innerHeight
  visualViewportOffsetTop.value = window.visualViewport?.offsetTop ?? 0
}

watch(() => sidebarSearchQuery.value.trim(), (query, _, onCleanup) => {
  serverMatchedThreadIds.value = null
  if (!query) return

  const controller = new AbortController()
  const timer = setTimeout(async () => {
    try {
      const result = await searchThreads(query, 1000, controller.signal)
      if (controller.signal.aborted || sidebarSearchQuery.value.trim() !== query) return
      // Search returns partial snapshots. Existing rows may already have newer live state.
      const missing = result.threads.filter(thread => !getListedThread(thread.id))
      if (missing.length) insertThreadSummaries(missing)
      serverMatchedThreadIds.value = result.threadIds
    } catch {
      // Local title and preview matches remain available if search is offline or cancelled.
    }
  }, 220)
  onCleanup(() => {
    clearTimeout(timer)
    controller.abort()
  })
})

function onSkillsChanged(): void {
  void refreshSkills()
}

function onNavigatePlugins(): void {
  pluginsCwd.value = composerCwd.value
  void router.push({ name: 'plugins' })
  if (isMobile.value) setSidebarCollapsed(true)
}

function onNavigateSkills(): void {
  void router.push({ name: 'skills' })
  if (isMobile.value) setSidebarCollapsed(true)
}

function onSelectThread(threadId: string): void {
  if (!threadId) return
  const parent = parentOfThread(threadId)
  if (parent) {
    void router.push({ name: 'thread', params: { threadId: parent }, query: { agent: threadId } })
  } else if (routeThreadId.value === threadId) {
    if (isAgentPanelOpen.value) closeAgentPanel()
  } else {
    void router.push({ name: 'thread', params: { threadId } })
  }
  if (isMobile.value) setSidebarCollapsed(true)
}

// A collaboration link opens the subagent inspector, not a new top-level
// conversation. An empty agent query denotes the list of sibling agents.
function openAgentPanel(id: string): void {
  if (!selectedThreadId.value || selectedThreadId.value !== routeThreadId.value) return
  if (id === selectedThreadId.value) return closeAgentPanel()
  // Keep an explicitly empty `agent` query for the sibling list state. Vue
  // Router serializes `agent: ''` as `?agent`, while `null` removes the query
  // entirely and closes the floating panel. The panel uses the presence of
  // this key to distinguish its list view from the parent conversation.
  const query = { ...route.query, agent: id }
  if (isAgentPanelOpen.value) void router.replace({ query })
  else void router.push({ query })
}

function closeAgentPanel(): void {
  const { agent: _agent, ...query } = route.query
  if (window.history.state?.back === router.resolve({ query }).fullPath) router.back()
  else void router.replace({ query })
}

function openAutomationsSettings(target: { scope: 'thread' | 'project'; threadId: string; cwd: string }): void {
  automationTarget.value = target
  if (isSidebarCollapsed.value) setSidebarCollapsed(false)
  isSettingsOpen.value = true
  void nextTick(() => {
    appSidebarRef.value?.scrollSettingsTo?.('settings-automations-section')
  })
}

function openSettingsSection(sectionId = 'settings-account-section'): void {
  if (isSidebarCollapsed.value) setSidebarCollapsed(false)
  isSettingsOpen.value = true
  void nextTick(() => appSidebarRef.value?.scrollSettingsTo?.(sectionId))
}

function onManageThreadAutomations(payload: { threadId: string; cwd: string }): void {
  const threadId = payload.threadId.trim()
  if (!threadId) return
  openAutomationsSettings({ scope: 'thread', threadId, cwd: payload.cwd.trim() })
}

function onManageProjectAutomations(payload: { projectName: string; cwd: string }): void {
  const cwd = payload.cwd.trim() || getProjectCwd(payload.projectName)
  if (!cwd) return
  openAutomationsSettings({ scope: 'project', threadId: '', cwd })
}

function conversationSnapshot(id: string): ThreadHistorySnapshot | undefined {
  if (id !== selectedThread.value?.id || routeThreadId.value !== id || isLoadingMessages.value || !filteredMessages.value.length) return
  return { threadId: id, messages: filteredMessages.value, hasMoreOlder: hasMoreOlderMessages.value,
    turnIndexByTurnId: selectedTurnIndices.value }
}

async function onExportThread(threadId: string): Promise<void> {
  const id = threadId.trim()
  if (!id) return
  const selected = selectedThread.value?.id === id ? selectedThread.value : null
  const thread = selected ?? getListedThread(id)
  if (!thread) return
  await exportThread(thread)
}

async function onSetThreadReadState(threadId: string, operation: 'read' | 'unread', expectedRevision: string): Promise<void> {
  clearContextActionError()
  const revision = contextActionRevision
  try {
    await setThreadReadState(threadId, operation, expectedRevision)
  } catch {
    if (revision === contextActionRevision) {
      contextActionError.value = 'Could not update read status. Reopen the menu and try again.'
    }
  }
}

async function performThreadAction(action: 'rename' | 'archive' | 'delete', threadId: string, title: string): Promise<void> {
  const success = action === 'rename' ? await renameThreadById(threadId, title)
    : action === 'delete' ? await deleteThreadSessionById(threadId)
    : await archiveThreadById(threadId)
  if (!success) throw new Error(desktopError.value || t('Error'))
  if (action !== 'archive') return
  archivedUndoThread.value = { id: threadId, title }
  if (archivedUndoTimer) clearTimeout(archivedUndoTimer)
  archivedUndoTimer = setTimeout(() => { archivedUndoThread.value = null; archivedUndoTimer = null }, 8000)
}

async function undoArchiveThread(): Promise<void> {
  const archived = archivedUndoThread.value
  if (!archived) return
  if (archivedUndoTimer) { clearTimeout(archivedUndoTimer); archivedUndoTimer = null }
  archivedUndoThread.value = null
  if (await unarchiveThreadById(archived.id)) {
    await refreshAll({ includeSelectedThreadMessages: false })
  }
}

async function onForkThread(threadId: string, turnIndex?: number): Promise<void> {
  if (pendingForks.has(threadId)) return
  const sourceRoute = router.currentRoute.value
  pendingForks.add(threadId)
  forkError.value = ''
  try {
    const nextThreadId = turnIndex === undefined
      ? await forkThreadById(threadId)
      : await forkThreadFromTurn(threadId, turnIndex)
    if (sourceRoute !== router.currentRoute.value) return
    if (!nextThreadId) {
      forkError.value = desktopError.value === 'Finish the current turn before forking from a response.'
        ? desktopError.value
        : 'Could not fork this conversation. Try again.'
      return
    }
    const destination = { name: 'thread', params: { threadId: nextThreadId } }
    if (isHomeRoute.value) await router.replace(destination)
    else await router.push(destination)
    if (isMobile.value) setSidebarCollapsed(true)
  } finally {
    pendingForks.delete(threadId)
  }
}

function onStartNewThread(projectName: string): void {
  const projectCwd = getProjectCwd(projectName)
  if (!projectCwd) return
  newThreadCwd.value = projectCwd
  newThreadRuntime.value = 'local'
  if (isMobile.value) setSidebarCollapsed(true)
  if (isHomeRoute.value) return
  void router.push({ name: 'home' })
}

function getProjectCwd(projectName: string): string {
  return projectCwdByName.value[projectName] ?? ''
}

const projectCwdByName = computed<Record<string, string>>(() =>
  Object.fromEntries(configuredProjectRoots.value.map((root) => [root, root])),
)

function getProjectDisplayNameForWorktree(projectName: string): string {
  const fallbackName = getPathLeafName(projectName) || projectName
  return (projectDisplayNameById.value[projectName] ?? fallbackName).trim() || fallbackName
}

function toWorktreeFolderNameDraft(projectName: string): string {
  const displayName = getProjectDisplayNameForWorktree(projectName)
  const sanitized = displayName
    .replace(/[\\/]+/gu, '-')
    .replace(/[\u0000-\u001f]+/gu, '')
    .trim()
  return sanitized || 'worktree'
}

function onBrowseProjectFiles(projectName: string): void {
  const targetCwd = getProjectCwd(projectName)
  if (!targetCwd || typeof window === 'undefined') return
  window.open(`/codex-local-browse${encodeBrowsePath(targetCwd)}`, '_blank', 'noopener,noreferrer')
}

async function onCreateProjectWorktree(projectName: string): Promise<void> {
  const sourceCwd = getProjectCwd(projectName)
  if (!sourceCwd || typeof window === 'undefined') return
  await loadGitRepoStatus(sourceCwd)
  if (gitRepoStatusByCwd.value[sourceCwd] !== true) return

  const suggestedName = `${toWorktreeFolderNameDraft(projectName)}-`
  const worktreeName = window.prompt('New worktree folder name', suggestedName)
  if (worktreeName === null) return

  const normalizedWorktreeName = worktreeName.trim()
  if (!normalizedWorktreeName) return
  if (normalizedWorktreeName.includes('/') || normalizedWorktreeName.includes('\\') || normalizedWorktreeName === '.' || normalizedWorktreeName === '..') {
    window.alert('Worktree name must be a single folder name.')
    return
  }

  try {
    const created = await createPermanentWorktree(sourceCwd, normalizedWorktreeName)
    const normalizedPath = await openProjectRoot(created.cwd, {
      createIfMissing: false,
      label: '',
    })
    if (!normalizedPath) return

    newThreadCwd.value = normalizedPath
    newThreadRuntime.value = 'local'
    pinProjectToTop(normalizedPath)
    await loadWorkspaceRootOptionsState()
    if (isMobile.value) setSidebarCollapsed(true)
    if (!isHomeRoute.value) {
      await router.push({ name: 'home' })
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to create worktree.'
    window.alert(message)
  }
}

function onStartNewThreadFromToolbar(): void {
  newThreadCwd.value = ''
  newThreadRuntime.value = 'local'
  if (isMobile.value) setSidebarCollapsed(true)
  if (isHomeRoute.value) return
  void router.push({ name: 'home' })
}

async function loadGitRepoStatus(cwdRaw: string): Promise<void> {
  const cwd = cwdRaw.trim()
  if (!cwd || Object.prototype.hasOwnProperty.call(gitRepoStatusByCwd.value, cwd)) return

  const existingRequest = gitRepoStatusRequestByCwd.get(cwd)
  if (existingRequest) {
    const isGitRepo = await existingRequest
    if (!Object.prototype.hasOwnProperty.call(gitRepoStatusByCwd.value, cwd)) {
      gitRepoStatusByCwd.value = {
        ...gitRepoStatusByCwd.value,
        [cwd]: isGitRepo,
      }
    }
    return
  }

  const request = getGitRepositoryStatus(cwd)
    .then((status) => status.isGitRepo)
    .catch(() => false)
    .finally(() => {
      gitRepoStatusRequestByCwd.delete(cwd)
    })
  gitRepoStatusRequestByCwd.set(cwd, request)

  const isGitRepo = await request
  if (Object.prototype.hasOwnProperty.call(gitRepoStatusByCwd.value, cwd)) return
  gitRepoStatusByCwd.value = {
    ...gitRepoStatusByCwd.value,
    [cwd]: isGitRepo,
  }
}

function onRenameProject(payload: { projectName: string; displayName: string }): void {
  renameProject(payload.projectName, payload.displayName)
}

async function onHideProject(projectName: string): Promise<void> {
  await removeProject(projectName)
  await loadWorkspaceRootOptionsState()
}

async function onDeleteProject(projectName: string): Promise<void> {
  const cwd = getProjectCwd(projectName)
  await deleteProjectSessionsByCwd(projectName, cwd)
  await loadWorkspaceRootOptionsState()
}

function onRequestProjectGitStatus(projectName: string): void {
  void loadGitRepoStatus(getProjectCwd(projectName))
}

function onRespondServerRequest(payload: UiServerRequestReply, sourceThreadId = selectedThreadId.value): void {
  const threadId = sourceThreadId.trim()
  if (!threadId || isHomeRoute.value || (threadId === selectedThreadId.value && selectedThreadWriterLocked.value)) return
  void handleServerRequestResponse(payload, threadId)
}

function onRespondAgentServerRequest(payload: UiServerRequestReply): void {
  onRespondServerRequest(payload, agentTranscript.value.id)
}

async function handleServerRequestResponse(
  payload: UiServerRequestReply,
  threadId: string,
): Promise<void> {
  const responded = await respondToPendingServerRequest(payload)
  const followUpMessageText = payload.followUpMessageText?.trim() ?? ''
  if (!responded || !followUpMessageText) return

  try {
    if (threadId !== composerThreadContextId.value || !permissionsReady.value) {
      desktopError.value = t('Failed to send message')
      return
    }
    await submitWithPermissions(runConfig => sendMessageToThread(threadId, followUpMessageText, [], [], [], runConfig))
  } catch {
    // sendMessageToThread 已经通过共享状态展示错误。
  }
}

function onForkThreadFromMessage(payload: { threadId: string; turnIndex: number }): void {
  if (routeThreadId.value === payload.threadId) void onForkThread(payload.threadId, payload.turnIndex)
}

function setSidebarCollapsed(nextValue: boolean): void {
  if (isSidebarCollapsed.value === nextValue) return
  isSidebarCollapsed.value = nextValue
  saveSidebarCollapsed(nextValue)
}

function toggleInspectorPanel(): void {
  if (!isAgentPanelOpen.value) showInspectorPanel.value = !showInspectorPanel.value
}

function hasOpenModalAboveSidebar(): boolean {
  return !!document.querySelector('[aria-modal="true"]:not(.mobile-drawer, [inert], [inert] *)')
}

function onWindowKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || document.querySelector('dialog[open], .context-action-menu')) return
  if (event.key === 'Escape' && (event.repeat || isImeComposingKeydown(event))) return
  if (event.key === 'Escape' && isSettingsOpen.value) {
    event.preventDefault()
    appSidebarRef.value?.requestSettingsClose()
    return
  }
  // Escape can also cancel while resolving the start path or loading the dialog chunk.
  if (event.key === 'Escape' && existingFolderPicker.value) {
    event.preventDefault()
    onCloseExistingFolderPanel()
    return
  }
  if (hasOpenModalAboveSidebar()) return
  if (event.key === 'Escape' && isMobile.value && !isSidebarCollapsed.value) {
    event.preventDefault()
    setSidebarCollapsed(true)
    return
  }
  if (event.key === 'Escape' && (isAgentPanelOpen.value || showInspectorPanel.value)) {
    event.preventDefault()
    event.stopPropagation()
    if (isAgentPanelOpen.value) closeAgentPanel()
    else showInspectorPanel.value = false
    return
  }
  if (shouldInterruptSelectedTurnFromEscape(event)) {
    event.preventDefault()
    event.stopPropagation()
    onInterruptTurn()
    return
  }

  if (matchesCodexShortcut(event, 'toggleSidebar')) {
    event.preventDefault()
    setSidebarCollapsed(!isSidebarCollapsed.value)
    return
  }

  if (matchesCodexShortcut(event, 'toggleActivityView')) {
    if (isImeComposingKeydown(event) || event.getModifierState('AltGraph')) return
    event.preventDefault()
    if (event.repeat) return
    if (isSidebarCollapsed.value) setSidebarCollapsed(false)
    void nextTick(() => appSidebarRef.value?.toggleActivityView())
    return
  }

  if (matchesCodexShortcut(event, 'openSettings')) {
    event.preventDefault()
    if (isSidebarCollapsed.value) setSidebarCollapsed(false)
    isSettingsOpen.value = true
    return
  }

  if (matchesCodexShortcut(event, 'focusSearch')) {
    if (isEditableShortcutTarget(event.target)) return
    event.preventDefault()
    if (isSidebarCollapsed.value) setSidebarCollapsed(false)
    isSidebarSearchVisible.value = true
    void nextTick(() => document.querySelector<HTMLInputElement>('.sidebar-search-input')?.focus())
    return
  }

  if (matchesCodexShortcut(event, 'newConversation')) {
    event.preventDefault()
    isSettingsOpen.value = false
    onStartNewThreadFromToolbar()
  }
}

function editableSupportsCommand(command: 'copy' | 'cut'): boolean {
  try {
    return document.queryCommandSupported?.(command) !== false
  } catch {
    return false
  }
}

function canUseClipboardWrite(): boolean {
  return typeof navigator !== 'undefined' && Boolean(navigator.clipboard?.writeText || navigator.clipboard?.write)
}

function canUseClipboardRead(details: GlobalContextMenuDetails): boolean {
  if (typeof navigator === 'undefined') return false
  return typeof navigator.clipboard?.readText === 'function' || (typeof navigator.clipboard?.read === 'function'
    && Boolean(details.editable && getEditableContextPasteHandler(details.editable.element)))
}

function openGlobalContextMenu(event: MouseEvent | KeyboardEvent): void {
  clearContextActionError()
  const details = createGlobalContextMenuDetails(event) ?? {
    anchor: {
      x: event instanceof MouseEvent ? event.clientX : 0,
      y: event instanceof MouseEvent ? event.clientY : 0,
      target: document.body,
    },
    target: document.body,
    selectionText: '',
    editable: null,
    link: null,
    image: null,
  } satisfies GlobalContextMenuDetails
  const capabilities = {
    cutSupported: editableSupportsCommand('cut') || canUseClipboardWrite(),
    copySupported: canUseClipboardWrite() || editableSupportsCommand('copy'),
    pasteAllowed: canUseClipboardRead(details),
    ...globalEditableHistoryCapabilities(details.editable),
  }
  const threadId = route.name === 'thread' && routeThreadId.value === selectedThreadId.value
    ? selectedThreadId.value : ''
  const surface = appContextMenuSurface(details.target)
  const contextualItems = surface ? buildAppContextMenuItems({
    surface,
    currentThreadId: threadId,
    sidebarCollapsed: isSidebarCollapsed.value,
    canExport: Boolean(threadId && filteredMessages.value.length),
    canRename: Boolean(threadId),
  }, t) : []
  const items = buildGlobalContextMenuItems(details, capabilities, t, contextualItems)
  globalContextMenu.value = hasEnabledContextMenuActions(items) ? { details, items, threadId } : null
}

function onGlobalContextMenu(event: MouseEvent): void {
  dispatchGlobalContextMenu(event, openGlobalContextMenu)
}

function onGlobalContextMenuKeydown(event: KeyboardEvent): void {
  if (isGlobalContextMenuKey(event)) dispatchGlobalContextMenu(event, openGlobalContextMenu)
}

async function selectGlobalContextAction(id: string): Promise<void> {
  const state = globalContextMenu.value
  if (!state || !state.details.anchor.target.isConnected) return
  if (id.startsWith('app-')) {
    const action = state.items.find(item => item.id === id && !item.disabled)
    if (!action) return
    await runAppContextAction(id, state.threadId)
    return
  }
  const details = state.details
  const revision = ++contextActionRevision
  const originDialog = details.anchor.target.closest<HTMLDialogElement>('dialog[open]')
  let succeeded = false
  if (id === 'copy-selection') {
    succeeded = await copyText(details.selectionText)
  } else if (id === 'open-link' && details.link) {
    window.open(details.link.href, '_blank', 'noopener,noreferrer')
    return
  } else if (id === 'copy-link' && details.link) {
    succeeded = await copyText(details.link.href)
  } else if (id === 'copy-path' && details.link?.filePath) {
    succeeded = await copyText(details.link.filePath)
  } else if (id === 'copy-image' && details.image?.canCopy) {
    succeeded = await copyImage(details.image.source)
  } else if (id === 'download-image' && details.image?.canDownload) {
    triggerDownload(details.image.source, details.image.name)
    return
  } else if (details.editable) {
    succeeded = await runGlobalEditableContextAction(details.editable, id)
  }
  if (!succeeded && revision === contextActionRevision) {
    contextActionErrorDialog.value = originDialog?.isConnected && originDialog.open ? originDialog : null
    contextActionError.value = id === 'paste'
      ? 'Could not paste. Use the keyboard shortcut to paste into the focused field.'
      : id === 'cut' || id.startsWith('copy-')
        ? 'Could not access the clipboard. Try the keyboard shortcut.'
        : 'This editing action is no longer available.'
  }
}

function onQuoteContextText(payload: { threadId: string; text: string }, onAccepted?: () => void): void {
  const composer = threadComposerRef.value
  if (!composer || !canQuoteToComposer.value || selectedThreadId.value !== payload.threadId) return
  const quote = formatContextQuote(payload.text)
  if (!quote) return
  composer.appendTextToDraft(quote, { preserveTrailing: true })
  onAccepted?.()
}

function focusConversationSearch(): void {
  if (isSidebarCollapsed.value) setSidebarCollapsed(false)
  isSidebarSearchVisible.value = true
  void nextTick(() => document.querySelector<HTMLInputElement>('.sidebar-search-input')?.focus())
}

async function runAppContextAction(action: string, threadId: string): Promise<void> {
  if (action === 'app-search-settings') {
    appSidebarRef.value?.focusSettingsSearch()
    return
  }
  if (action === 'app-close-settings') {
    appSidebarRef.value?.requestSettingsClose()
    return
  }
  if (action === 'app-new-chat') return onStartNewThreadFromToolbar()
  if (action === 'app-add-project') return onOpenExistingFolder()
  if (action === 'app-search') return focusConversationSearch()
  if (action === 'app-toggle-activity-view') {
    if (isSidebarCollapsed.value) setSidebarCollapsed(false)
    await nextTick()
    appSidebarRef.value?.toggleActivityView()
    return
  }
  if (action === 'app-toggle-sidebar') return setSidebarCollapsed(!isSidebarCollapsed.value)
  if (action === 'app-settings') return openSettingsSection('settings-general-section')
  if (!threadId || route.name !== 'thread' || routeThreadId.value !== threadId
    || selectedThreadId.value !== threadId) return
  if (action === 'app-copy-conversation-link') {
    const revision = ++contextActionRevision
    const copied = await copyText(threadContextLink(threadId, window.location.href))
    if (!copied && revision === contextActionRevision) {
      contextActionError.value = 'Could not access the clipboard. Try the keyboard shortcut.'
    }
  } else if (action === 'app-rename-conversation') {
    // The sidebar is the owning dialog host; mount it before opening when collapsed.
    if (isSidebarCollapsed.value) setSidebarCollapsed(false)
    await nextTick()
    if (routeThreadId.value === threadId && selectedThreadId.value === threadId) {
      appSidebarRef.value?.openThreadActionDialog('rename', threadId, selectedThread.value?.title || threadId)
    }
  } else if (action === 'app-export-conversation') await onExportChat()
  else if (action === 'app-copy-conversation-markdown') await onCopyThreadMarkdown(threadId)
}

function onConversationContextAction(payload: { threadId: string; action: string }): void {
  const threadId = payload.threadId.trim()
  if (!threadId || route.name !== 'thread' || routeThreadId.value !== threadId || selectedThreadId.value !== threadId) return
  const action = ({
    'copy-link': 'app-copy-conversation-link',
    'copy-conversation-link': 'app-copy-conversation-link',
    'copy-markdown': 'app-copy-conversation-markdown',
    'copy-conversation-markdown': 'app-copy-conversation-markdown',
    export: 'app-export-conversation',
    'export-chat': 'app-export-conversation',
    rename: 'app-rename-conversation',
    'new-chat': 'app-new-chat',
  } as Record<string, string>)[payload.action]
  if (action) void runAppContextAction(action, threadId)
}

function clearThreadClipboardStatus(): void {
  threadClipboardRead?.abort()
  threadClipboardRead = undefined
  threadClipboardStatus.value = ''
  clearTimeout(threadClipboardStatusTimer)
  threadClipboardStatusTimer = undefined
}

async function onCopyThreadMarkdown(threadId: string): Promise<void> {
  const id = threadId.trim()
  if (!id) return
  const selected = selectedThread.value?.id === id ? selectedThread.value : null
  const thread = selected ?? getListedThread(id)
  if (!thread) return
  clearContextActionError()
  clearThreadClipboardStatus()
  const controller = new AbortController()
  threadClipboardRead = controller
  threadClipboardStatus.value = 'Copying conversation…'
  try {
    const markdown = await readThreadClipboardMarkdown(thread, {
      signal: controller.signal,
      snapshot: conversationSnapshot(id),
    })
    if (controller.signal.aborted || threadClipboardRead !== controller) return
    if (!await copyText(markdown)) throw new Error('Clipboard write failed')
    if (controller.signal.aborted || threadClipboardRead !== controller) return
    threadClipboardStatus.value = 'Conversation copied'
    threadClipboardStatusTimer = setTimeout(() => {
      if (threadClipboardRead === controller) clearThreadClipboardStatus()
    }, 3000)
  } catch {
    if (!controller.signal.aborted && threadClipboardRead === controller) {
      threadClipboardStatus.value = ''
      contextActionError.value = 'Could not copy this conversation. Try again.'
    }
  }
}

onUnmounted(clearThreadClipboardStatus)

function clearContextActionError(): void {
  contextActionRevision++
  contextActionError.value = ''
  contextActionErrorDialog.value = null
}

function shouldInterruptSelectedTurnFromEscape(event: KeyboardEvent): boolean {
  if (event.key !== 'Escape') return false
  if (selectedThreadWriterLocked.value) return false
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false
  if (!isSelectedThreadInProgress.value) return false
  if (selectedThreadCompactionPending.value || isSelectedThreadInterruptPending.value || isInterruptingTurn.value) return false

  const target = event.target
  if (target instanceof Element) {
    // Editors, selects, and controls get first refusal for Escape. This keeps
    // a menu or an in-progress edit from stopping the active turn underneath.
    if (isEditableShortcutTarget(target)) return false
    if (target.closest(
      '[role="dialog"], [role="menu"], [role="listbox"], [role="tooltip"], '
      + '[data-codex-approval-surface], details[open], '
      + '.composer-dropdown-menu-wrap, .composer-permission-menu, '
      + '.thread-pending-request-allow-menu-items, .context-action-menu',
    )) return false
  }

  // A focus transition can leave the event target on <body> while a floating
  // menu is still open. Check visible escape surfaces once more before the
  // global stop shortcut gets a chance to fire.
  if (typeof document !== 'undefined') {
    const openSurface = document.querySelector<HTMLElement>(
      '[role="dialog"], [role="menu"], [role="listbox"], '
      + '[data-codex-approval-surface], details[open], '
      + '.composer-dropdown-menu-wrap, .composer-permission-menu, '
      + '.thread-pending-request-allow-menu-items, .context-action-menu',
    )
    if (openSurface && openSurface.getClientRects().length > 0) return false
  }
  return true
}

function onWindowFocus(): void {
  if (route.name === 'home') {
    void loadWorkspaceRootOptionsState()
  }
}

function createEmptyComposerDraftPayload(): ComposerDraftPayload {
  return {
    text: '',
    imageUrls: [],
    fileAttachments: [],
    skills: [],
  }
}

function readUndoneTurnStack(threadId: string): UndoneTurnState[] {
  return undoneTurnsByThreadId.value[threadId] ?? []
}

function appendUndoneTurn(state: UndoneTurnState): void {
  const previous = readUndoneTurnStack(state.threadId)
  undoneTurnsByThreadId.value = {
    ...undoneTurnsByThreadId.value,
    [state.threadId]: [...previous, state],
  }
}

function clearUndoneTurns(threadId: string): void {
  if (!threadId || !undoneTurnsByThreadId.value[threadId]) return
  const next = { ...undoneTurnsByThreadId.value }
  delete next[threadId]
  undoneTurnsByThreadId.value = next
}

function removeUndoneTurn(threadId: string, turnId: string): void {
  const previous = readUndoneTurnStack(threadId)
  let index = -1
  for (let cursor = previous.length - 1; cursor >= 0; cursor -= 1) {
    if (previous[cursor]?.turnId === turnId) {
      index = cursor
      break
    }
  }
  if (index < 0) return
  const nextStack = previous.slice(0, index)
  if (nextStack.length === 0) {
    clearUndoneTurns(threadId)
    return
  }
  undoneTurnsByThreadId.value = {
    ...undoneTurnsByThreadId.value,
    [threadId]: nextStack,
  }
}

async function prepareHistoryDraft(threadId: string, message: UiMessage): Promise<TurnDraft | null> {
  const turnId = message.turnId
  if (!turnId || routeThreadId.value !== threadId || selectedThreadWriterLocked.value) return null
  const controller = new AbortController()
  historyImageError.value = false
  try {
    const draft = await draftFromUserMessage(message, composerCwd.value, image => {
      historyImageRead.value = controller
      return fetchThreadUserImage(threadId, turnId, message.id, image, controller.signal)
    })
    if (controller.signal.aborted || selectedThreadId.value !== threadId || routeThreadId.value !== threadId
      || selectedThreadWriterLocked.value || !filteredMessages.value.includes(message)) return null
    return draft
  } catch {
    if (!controller.signal.aborted) historyImageError.value = true
    controller.abort()
    return null
  } finally {
    historyImageRead.value = undefined
  }
}

// Capture the reader before the optimistic prompt is inserted. A late response
// must not move a different transcript, even after navigating away and back.
function prepareTranscriptScroll(threadId: string, action: 'submit' | 'history'): (() => void) | undefined {
  const conversation = threadConversationRef.value
  if (!conversation || routeThreadId.value !== threadId) return
  if (action === 'submit' && isSelectedThreadInProgress.value) return
  const sourceRoute = router.currentRoute.value
  const reveal = action === 'history' ? conversation.jumpToLatest : conversation.prepareForSubmit()
  return () => {
    void nextTick(() => {
      if (sourceRoute === router.currentRoute.value && selectedThreadId.value === threadId
        && conversation === threadConversationRef.value) reveal()
    })
  }
}

async function submitEditedHistoryMessage(payload: TurnDraft): Promise<void> {
  const threadId = selectedThreadId.value
  const edit = historyEdit.value
  if (!edit || edit.sending || !canSendHistoryEdit.value) return
  const revealEdit = prepareTranscriptScroll(threadId, 'history')
  edit.draft = payload
  edit.sending = true
  isHistoryActionInFlight.value = true
  try {
    const sent = await submitWithPermissions(async runConfig => {
      if (!edit.reverted) {
        if (!await rollbackSelectedThread(edit.turnId)) return false
        edit.reverted = true
        clearUndoneTurns(threadId)
      }
      return sendMessageToThread(threadId, payload.text, payload.imageUrls, payload.skills, payload.fileAttachments,
        payload.imageFiles ? { ...runConfig, imageFiles: payload.imageFiles } : runConfig)
    })
    if (sent) historyEdits.value.delete(threadId)
  } catch (error) {
    if (!isActiveWriterError(error)) desktopError.value = error instanceof Error ? error.message : t('Failed to send message')
  } finally {
    edit.sending = false
    isHistoryActionInFlight.value = false
    if (edit.reverted) revealEdit?.()
  }
}

function reportHistoryActionError(message: string): void {
  const normalizedMessage = message.trim() || t('Unable to update conversation history.')
  desktopError.value = normalizedMessage
  if (typeof window !== 'undefined') window.alert(normalizedMessage)
}

async function undoLatestTurn(): Promise<void> {
  if (isHistoryActionInFlight.value) {
    reportHistoryActionError(t('Wait for the current history action to finish.'))
    return
  }
  const threadId = selectedThreadId.value.trim()
  if (isHomeRoute.value || !threadId) {
    reportHistoryActionError(t('Open a conversation before undoing a turn.'))
    return
  }
  if (isRollingBack.value || isSelectedThreadInProgress.value || isSendingMessage.value) {
    reportHistoryActionError(t('Wait for the current turn to finish before undoing it.'))
    return
  }
  const latestUser = findLatestUserTurn(filteredMessages.value)
  if (!latestUser?.turnId) {
    reportHistoryActionError(t('There is no completed turn to undo.'))
    return
  }

  // A new turn can arrive while images are being read. Only undo the exact
  // message that was last when the user invoked the action.
  const turnId = latestUser.turnId.trim()
  const revealUndo = isMobile.value ? prepareTranscriptScroll(threadId, 'history') : undefined
  isHistoryActionInFlight.value = true
  try {
    const draft = await prepareHistoryDraft(threadId, latestUser)
    if (!draft || selectedThreadId.value !== threadId || isSelectedThreadInProgress.value || isSendingMessage.value
      || isRollingBack.value || draftSubmissions.isPending(threadId) || latestUser !== findLatestUserTurn(filteredMessages.value)) return
    const rolledBack = await rollbackSelectedThread(turnId)
    if (!rolledBack) {
      reportHistoryActionError(desktopError.value || t('Failed to undo the latest turn.'))
      return
    }
    appendUndoneTurn({ threadId, turnId, draft })
    revealUndo?.()
  } finally {
    isHistoryActionInFlight.value = false
  }
}

async function redoUndoneTurn(): Promise<void> {
  const threadId = selectedThreadId.value.trim()
  const undone = readUndoneTurnStack(threadId).at(-1)
  if (isHistoryActionInFlight.value) {
    reportHistoryActionError(t('Wait for the current history action to finish.'))
    return
  }
  if (!undone || undone.threadId !== threadId || isHomeRoute.value) {
    reportHistoryActionError(t('There is no undone turn to redo.'))
    return
  }
  if (isRollingBack.value || isSelectedThreadInProgress.value || isSendingMessage.value) {
    reportHistoryActionError(t('Wait for the current turn to finish before redoing the undone turn.'))
    return
  }
  const hasContent = undone.draft.text.trim().length > 0
    || undone.draft.imageUrls.length > 0
    || Boolean(undone.draft.imageFiles?.length)
    || undone.draft.fileAttachments.length > 0
    || undone.draft.skills.length > 0
  if (!hasContent) {
    reportHistoryActionError(t('The undone turn has no content to resend.'))
    return
  }
  if (isUpdatingSpeedMode.value) {
    reportHistoryActionError(t('Wait for the speed setting to finish before redoing the turn.'))
    return
  }
  if (!isModelSelectableForThread(undone.threadId)) {
    reportHistoryActionError(t('Select an available model before redoing the turn.'))
    return
  }
  if (selectedThreadServerRequests.value.some((request) => request.method === 'item/tool/requestUserInput')) {
    reportHistoryActionError(t('Answer the pending question before redoing the turn.'))
    return
  }

  const draft = cloneTurnDraft(undone.draft)
  const revealRedo = isMobile.value ? prepareTranscriptScroll(threadId, 'history') : undefined
  isHistoryActionInFlight.value = true
  try {
    const sent = await submitWithPermissions(runConfig => sendMessageToThread(
      undone.threadId,
      draft.text,
      draft.imageUrls,
      draft.skills,
      draft.fileAttachments,
      draft.imageFiles ? { ...runConfig, imageFiles: draft.imageFiles } : runConfig,
    ))
    if (!sent) return
    removeUndoneTurn(threadId, undone.turnId)
    revealRedo?.()
  } catch (error) {
    reportHistoryActionError(error instanceof Error ? error.message : t('Failed to redo the undone turn'))
  } finally {
    isHistoryActionInFlight.value = false
  }
}

async function onContinueInterruptedTurn(source: 'manual' | 'restart'): Promise<void> {
  const threadId = selectedThreadId.value
  if (threadId !== composerThreadContextId.value || isContinuingInterruptedTurn.value
    || draftSubmissions.isPending(threadId) || isGoalBusy.value || isHistoryActionInFlight.value) return
  if (source === 'manual' && !canResumeManuallyInterruptedTurn.value) return
  if (source === 'restart' && (!selectedInterruptedTurnId.value || selectedManualInterruptedTurnId.value)) return
  const revealPrompt = prepareTranscriptScroll(threadId, 'submit')
  try {
    const sent = await submitWithPermissions(runConfig => continueInterruptedTurn(t('Continue the interrupted task from where you left off.'), runConfig))
    if (sent) {
      clearUndoneTurns(threadId)
      revealPrompt?.()
    }
  } catch (error) {
    if (!isActiveWriterError(error)) desktopError.value = error instanceof Error ? error.message : t('Failed to send message')
  }
}

// Only offer the exact draft validated by the composer. Edits (including a
// new upload) can arrive while the feature check is still in flight.
const steerDraft = shallowRef<ThreadSubmitPayload>()
let threadDraftRevision = 0
function invalidateSteerDraft(): void {
  threadDraftRevision++
  if (steerDraft.value) dismissSteerConflict()
}
function onThreadDraftEdited(draftId: string): void {
  draftSubmissions.noteEdit(draftId)
  invalidateSteerDraft()
}
watch(selectedSteerConflict, () => { steerDraft.value = undefined }, { flush: 'sync' })
watch([composerDraftId, routeThreadId, threadComposerRef, composerSelectedModelId, composerSelectedReasoningEffort, selectedSpeedMode],
  invalidateSteerDraft, { flush: 'sync' })
const canSteerWithCurrentSettings = computed(() => selectedSteerConflict.value?.threadId === routeThreadId.value
  && !selectedQueueBusy.value && !selectedThreadPendingRequest.value && !selectedThreadWriterLocked.value
  && !isContinuingInterruptedTurn.value && !isUpdatingSpeedMode.value && !selectedThreadCompactionPending.value
  && permissionsReady.value && !draftSubmissions.isPending(composerThreadContextId.value))
function steerWithCurrentSettings(): void {
  if (!canSteerWithCurrentSettings.value) return
  const queueId = selectedSteerConflict.value?.queueId
  if (queueId) void steerQueuedMessage(queueId, true)
  else if (steerDraft.value) void onSubmitThreadMessage(steerDraft.value, true)
}

async function onSubmitThreadMessage(payload: ThreadSubmitPayload, useCurrentTurnSettings = false): Promise<void> {
  if (payload.goalMode) {
    await onComposerCommand({
      id: 'goal',
      name: '/goal',
      label: t('Goal'),
      description: '',
      goalObjective: payload.text.trim(),
    })
    return
  }
  const contextId = composerDraftId.value
  if (!isHomeRoute.value && (isContinuingInterruptedTurn.value || historyEdit.value?.sending)) return
  const composer = isHomeRoute.value ? homeThreadComposerRef : threadComposerRef
  const submitted = composer.value?.getDraftPayload()
  if (!submitted) return
  const revision = threadDraftRevision
  try {
    const sent = await draftSubmissions.submit(contextId, () => submitThreadMessage(payload, useCurrentTurnSettings), () => {
      if (composerDraftId.value === contextId && composer.value) composer.value.clearDraft()
      else discardStoredDraft(contextId, submitted)
    })
    const conflict = selectedSteerConflict.value
    if (!sent && payload.mode === 'steer' && conflict?.threadId === contextId && !conflict.queueId) {
      if (revision === threadDraftRevision) steerDraft.value = payload
      else dismissSteerConflict()
    }
  } catch (error) {
    if (isActiveWriterError(error)) return
    // Keep the composer payload intact on transport failures. The shared state
    // already exposes the error; swallowing here prevents an unhandled Vue
    // event rejection from becoming a page error.
    desktopError.value = error instanceof Error ? error.message : t('Failed to send message')
  }
}

async function submitThreadMessage(payload: ThreadSubmitPayload, useCurrentTurnSettings: boolean): Promise<boolean> {
  const text = payload.text
  if (isHomeRoute.value) {
    return submitFirstMessageForNewThread(text, payload.imageUrls, payload.skills, payload.fileAttachments)
  }
  const threadId = selectedThreadId.value
  if (!threadId) return false
  const revealPrompt = prepareTranscriptScroll(threadId, 'submit')
  const queueInsertIndex = payload.mode === 'queue' ? editingQueueIndices.get(threadId) : undefined
  const sent = await submitWithPermissions(runConfig => sendMessageToThread(
    threadId,
    text,
    payload.imageUrls,
    payload.skills,
    payload.fileAttachments,
    {
      ...runConfig,
      mode: payload.mode,
      queueInsertIndex,
      useCurrentTurnSettings,
    },
  ))
  if (!sent) return false
  revealPrompt?.()
  clearUndoneTurns(threadId)
  editingQueueIndices.delete(threadId)
  return true
}

async function onEditHistoryMessage(payload: { messageId: string; turnId: string }): Promise<void> {
  const threadId = selectedThreadId.value
  if (isHomeRoute.value || !threadId || !payload.turnId.trim() || historyEdit.value || isHistoryActionInFlight.value
    || isRollingBack.value || draftSubmissions.isPending(threadId)) return
  const message = filteredMessages.value.find((candidate) => candidate.role === 'user'
    && candidate.id === payload.messageId && candidate.turnId === payload.turnId)
  if (!message) return
  isHistoryActionInFlight.value = true
  try {
    const draft = await prepareHistoryDraft(threadId, message)
    if (!draft || selectedThreadId.value !== threadId || historyEdit.value || draftSubmissions.isPending(threadId)) return
    historyEdits.value.set(threadId, { ...payload, draft, reverted: false, sending: false })
  } finally {
    isHistoryActionInFlight.value = false
  }
}

async function onEditQueuedMessage(messageId: string): Promise<void> {
  const threadId = selectedThreadId.value
  const composer = threadComposerRef.value
  if (!composer || !threadId || selectedQueueBusy.value || draftSubmissions.isPending(threadId)) return
  if (composer.hasUnsavedDraft() && !window.confirm(t('Replace the current draft with this message for editing?'))) return

  // An edit takes ownership only after the queue processor confirms it lost the race.
  // The existing draft guard also detects typing, pastes and image changes while waiting.
  const stop = watch(composerDraftId, () => draftSubmissions.noteEdit(threadId), { flush: 'sync' })
  try {
    await draftSubmissions.submit(threadId, async () => {
      const removed = await removeQueuedMessage(messageId, threadId)
      if (!removed) return false
      deferredQueueEdits.value.set(threadId, [...(deferredQueueEdits.value.get(threadId) ?? []), removed])
      return true
    }, () => {
      if (composerDraftId.value !== threadId || threadComposerRef.value !== composer || selectedThreadWriterLocked.value) return
      const edit = deferredQueueEdits.value.get(threadId)?.find(item => item.message.id === messageId)
      if (edit) restoreQueuedDraft(edit, true)
    })
  } finally {
    stop()
  }
}

function dismissQueuedDraft(edit: ThreadQueueRemoval): void {
  const threadId = selectedThreadId.value
  const remaining = deferredQueueEdits.value.get(threadId)?.filter(item => item.message.id !== edit.message.id)
  if (remaining?.length) deferredQueueEdits.value.set(threadId, remaining)
  else deferredQueueEdits.value.delete(threadId)
}

function restoreQueuedDraft(edit: ThreadQueueRemoval, confirmed = false): void {
  const composer = threadComposerRef.value
  const threadId = selectedThreadId.value
  if (!composer || !deferredQueueEdits.value.get(threadId)?.includes(edit)) return
  if (!confirmed && composer.hasUnsavedDraft() && !window.confirm(t('Replace the current draft with this message for editing?'))) return
  const { message, index } = edit
  editingQueueIndices.set(threadId, index)
  const payload: ComposerDraftPayload = {
    text: message.text,
    imageUrls: [...message.imageUrls],
    fileAttachments: message.fileAttachments.map((attachment) => ({ ...attachment })),
    skills: message.skills.map((skill) => ({ ...skill })),
  }
  const queuedModel = availableModelOptions.value.find((model) => model.id === message.modelId && model.isSelectable)
  if (queuedModel) {
    onSelectModel(queuedModel.id)
    if (message.reasoningEffort && queuedModel.reasoningEfforts.includes(message.reasoningEffort)) {
      onSelectReasoningEffort(message.reasoningEffort)
    }
  }
  restoreQueuedServiceTier(composerThreadContextId.value, message.serviceTier)
  setSelectedCollaborationMode(message.collaborationMode)
  composer.hydrateDraft(payload)
  dismissQueuedDraft(edit)
}

function onSelectNewThreadFolder(cwd: string): void {
  if (isHomeRoute.value && !newThreadCwd.value && cwd.trim()
    && !draftSubmissions.isPending(composerDraftId.value) && !draftSubmissions.isPending(newThreadDraftId(cwd))) {
    homeThreadComposerRef.value?.assignDraftToProject(cwd)
  }
  newThreadCwd.value = cwd.trim()
}

function onSelectNewWorktreeBranch(branch: string): void {
  newWorktreeBaseBranch.value = branch.trim()
}

function canLoadBranchStateForCwd(cwd: string): boolean {
  const currentCwd = composerCwd.value.trim()
  if (!cwd || currentCwd !== cwd) return false
  return route.name === 'thread' || (route.name === 'home' && isNewThreadCwdGitRepo.value)
}

function resetThreadBranchState(): void {
  threadBranchesRequestId += 1
  currentThreadBranch.value = null
  currentThreadHeadSha.value = null
  currentThreadHeadSubject.value = null
  isThreadDetachedHead.value = false
  isThreadWorktreeDirty.value = false
  isLoadingThreadBranches.value = false
}

async function loadThreadBranches(cwd: string): Promise<void> {
  const targetCwd = cwd.trim()
  if (!targetCwd) {
    resetThreadBranchState()
    return
  }
  const requestId = ++threadBranchesRequestId
  isLoadingThreadBranches.value = true
  try {
    const state = await getGitBranchState(targetCwd)
    if (requestId !== threadBranchesRequestId || !canLoadBranchStateForCwd(targetCwd)) return
    currentThreadBranch.value = state.currentBranch
    currentThreadHeadSha.value = state.headSha
    currentThreadHeadSubject.value = state.headSubject
    isThreadDetachedHead.value = state.detached
    isThreadWorktreeDirty.value = state.dirty
  } catch {
    if (requestId !== threadBranchesRequestId || !canLoadBranchStateForCwd(targetCwd)) return
    currentThreadBranch.value = null
    currentThreadHeadSha.value = null
    currentThreadHeadSubject.value = null
    isThreadDetachedHead.value = false
    isThreadWorktreeDirty.value = false
  } finally {
    if (requestId === threadBranchesRequestId) {
      isLoadingThreadBranches.value = false
    }
  }
}

async function onOpenProjectSetupModal(): Promise<void> {
  const baseDir = await resolveProjectBaseDirectory()
  if (!baseDir) return

  const suggestion = await getProjectRootSuggestion(baseDir).catch(() => null)
  projectSetupBaseDir.value = baseDir
  projectNameDraft.value = suggestion?.name || 'New Project (1)'
  githubCloneUrlDraft.value = ''
  projectSetupError.value = ''
  projectSetupMode.value = 'create'
  isProjectSetupModalOpen.value = true
  void nextTick(() => projectSetupPrimaryInputRef.value?.focus())
}

function onCloseProjectSetupModal(): void {
  if (isProjectSetupSubmitting.value) return
  isProjectSetupModalOpen.value = false
  projectSetupError.value = ''
}

async function createProjectFromSetupModal(): Promise<string> {
  const baseDir = projectSetupBaseDir.value.trim()
  const normalizedProjectName = projectNameDraft.value.trim()
  if (!isProjectNameDraftValid.value) {
    throw new Error('Enter a single project folder name.')
  }
  const targetPath = normalizeAbsolutePath(joinPath(baseDir, normalizedProjectName))
  if (!targetPath) return ''

  return openProjectRoot(targetPath, {
    createIfMissing: true,
    label: '',
  })
}

async function cloneGithubRepositoryFromSetupModal(): Promise<string> {
  const baseDir = projectSetupBaseDir.value.trim()
  const normalizedRepoUrl = githubCloneUrlDraft.value.trim()
  if (!normalizedRepoUrl) return ''

  return cloneGithubRepository(normalizedRepoUrl, baseDir)
}

async function onSubmitProjectSetup(): Promise<void> {
  if (!canSubmitProjectSetup.value || isProjectSetupSubmitting.value) return

  projectSetupError.value = ''
  isProjectSetupSubmitting.value = true
  try {
    const normalizedPath =
      projectSetupMode.value === 'clone'
        ? await cloneGithubRepositoryFromSetupModal()
        : await createProjectFromSetupModal()
    if (!normalizedPath) return

    onSelectNewThreadFolder(normalizedPath)
    pinProjectToTop(normalizedPath)
    await loadWorkspaceRootOptionsState()
    isProjectSetupModalOpen.value = false
  } catch (error) {
    projectSetupError.value = error instanceof Error ? error.message : 'Failed to create or clone project.'
  } finally {
    isProjectSetupSubmitting.value = false
  }
}

function onProjectSetupInputKeydown(event: KeyboardEvent): void {
  if (isImeComposingKeydown(event)) {
    event.stopPropagation()
    return
  }
  if (!shouldHandleEnterKeydown(event)) return
  event.preventDefault()
  void onSubmitProjectSetup()
}

async function onOpenExistingFolder(fromComposer = false): Promise<void> {
  if (existingFolderPicker.value) return
  const picker = { fromComposer, initialPath: null }
  existingFolderPicker.value = picker
  const initialPath = newThreadCwd.value.trim() || await resolveProjectBaseDirectory()
  if (existingFolderPicker.value === picker) existingFolderPicker.value = { fromComposer, initialPath }
}

function onCloseExistingFolderPanel(): void {
  existingFolderPicker.value = null
}

async function onConfirmExistingFolder(path: string): Promise<void> {
  const picker = existingFolderPicker.value
  if (!picker) return
  const normalizedPath = await openProjectRoot(path, { createIfMissing: false, label: '' })
  if (existingFolderPicker.value !== picker) return
  if (!normalizedPath) throw new Error('Failed to open the selected folder.')

  if (picker.fromComposer) onSelectNewThreadFolder(normalizedPath)
  else newThreadCwd.value = normalizedPath
  pinProjectToTop(normalizedPath)
  await loadWorkspaceRootOptionsState()
  if (existingFolderPicker.value !== picker) return
  if (isMobile.value) setSidebarCollapsed(true)
  if (!isHomeRoute.value) await router.push({ name: 'home' })
}

async function applyLaunchProjectPathFromUrl(): Promise<boolean> {
  if (typeof window === 'undefined') return false
  const launchProjectPath = new URLSearchParams(window.location.search).get('openProjectPath')?.trim() ?? ''
  if (!launchProjectPath) return false
  try {
    const normalizedPath = await openProjectRoot(launchProjectPath, {
      createIfMissing: false,
      label: '',
    })
    if (!normalizedPath) return false
    newThreadCwd.value = normalizedPath
    pinProjectToTop(normalizedPath)
    await router.replace({ name: 'home' })
    await loadWorkspaceRootOptionsState()
    const nextUrl = new URL(window.location.href)
    nextUrl.searchParams.delete('openProjectPath')
    window.history.replaceState({}, '', nextUrl.toString())
    return true
  } catch {
    // If launch path is invalid, keep normal startup behavior.
    return false
  }
}

async function resolveProjectBaseDirectory(): Promise<string> {
  const project = newThreadCwd.value.trim() || newThreadFolderOptions.value[0]?.value?.trim()
  if (project) return normalizeAbsolutePath(joinPath(project, '..'))
  return homeDirectory.value.trim() || loadHomeDirectory()
}

function onReorderQueuedMessage(payload: { draggedId: string; targetId: string }): void {
  reorderQueuedMessage(payload.draggedId, payload.targetId)
}

function onSelectModel(modelId: string): void {
  setSelectedModelIdForThread(composerThreadContextId.value, modelId)
}

function onSelectReasoningEffort(effort: ReasoningEffort | ''): void {
  setSelectedReasoningEffort(effort, composerThreadContextId.value)
}

function onSelectSpeedMode(mode: SpeedMode): void {
  void updateSelectedSpeedMode(mode, composerThreadContextId.value)
}

async function onComposerCommand(command: ComposerSlashCommand): Promise<void> {
  const hasActiveThread = !isHomeRoute.value && Boolean(selectedThreadId.value.trim())
  if (hasActiveThread && selectedThreadWriterLocked.value) return
  if (command.requiresThread && !hasActiveThread) {
    reportHistoryActionError(t('This command requires an open conversation.'))
    return
  }

  switch (command.id) {
    case 'rename':
    case 'archive':
    case 'delete': {
      const threadId = selectedThreadId.value
      if (!hasActiveThread) return
      if (isSidebarCollapsed.value) setSidebarCollapsed(false)
      await nextTick()
      if (selectedThreadId.value !== threadId || isHomeRoute.value || selectedThreadWriterLocked.value) return
      appSidebarRef.value?.openThreadActionDialog(command.id, threadId, selectedThread.value?.title || threadId)
      return
    }
    case 'fork':
      if (hasActiveThread) await onForkThread(selectedThreadId.value)
      return
    case 'goal': {
      const contextId = composerDraftId.value
      if ((!hasActiveThread && !isHomeRoute.value) || isGoalBusy.value || draftSubmissions.isPending(contextId)) return
      const objective = command.goalObjective ?? ''
      const validationError = goalObjectiveError(objective)
      if (validationError) {
        goalError.value = { contextId, message: t(validationError) }
        return
      }
      if (hasActiveThread && !selectedThreadGoal.value) {
        const ready = await runGoalAction(async () => {
          if (await ensureThreadGoal(contextId) === undefined) throw new Error(t('Failed to load goal'))
        })
        if (!ready || contextId !== composerDraftId.value || selectedThreadWriterLocked.value) return
        const currentDraft = threadComposerRef.value?.getDraftPayload()
        const currentObjective = currentDraft?.goalMode === true
          ? currentDraft.text.trim()
          : parseGoalCommand(currentDraft?.text ?? '')?.objective
        if (currentObjective !== objective) return
      }
      if (selectedCollaborationMode.value === 'plan') onSelectCollaborationMode('default')
      if (!hasActiveThread || goalCommandAction(selectedThreadGoal.value, objective) !== 'replace') {
        await submitComposerGoal(objective)
        return
      }
      goalReplacement.value = objective
      return
    }
    case 'persistent':
      onSelectReasoningEffort('persistent')
      return
    case 'plan':
      onSelectCollaborationMode(selectedCollaborationMode.value === 'plan' ? 'default' : 'plan')
      return
    case 'default':
      onSelectCollaborationMode('default')
      return
    case 'fast':
      onSelectSpeedMode(selectedSpeedMode.value === 'fast' ? 'standard' : 'fast')
      return
    case 'standard':
      onSelectSpeedMode('standard')
      return
    case 'new': {
      const cwd = composerCwd.value
      onStartNewThreadFromToolbar()
      newThreadCwd.value = cwd
      return
    }
    case 'settings':
      openSettingsSection()
      return
    case 'skills':
      onNavigateSkills()
      return
    case 'mcp':
      openSettingsSection('settings-mcp-section')
      return
    case 'automations':
      if (!isHomeRoute.value && selectedThreadId.value && composerCwd.value) {
        openAutomationsSettings({ scope: 'thread', threadId: selectedThreadId.value, cwd: composerCwd.value })
      } else if (newThreadCwd.value.trim()) {
        openAutomationsSettings({ scope: 'project', threadId: '', cwd: newThreadCwd.value.trim() })
      } else {
        openSettingsSection('settings-automations-section')
      }
      return
    case 'undo': {
      await undoLatestTurn()
      return
    }
    case 'redo': {
      await redoUndoneTurn()
      return
    }
    case 'copy': {
      const latestAssistantMessage = findFinalAssistantResponse(filteredMessages.value)
      if (!latestAssistantMessage) {
        reportHistoryActionError(t('There is no completed assistant response to copy.'))
        return
      }
      try {
        await navigator.clipboard.writeText(latestAssistantMessage.text)
      } catch {
        reportHistoryActionError(t('Clipboard access is unavailable'))
      }
      return
    }
    case 'export':
      await onExportChat()
      return
    case 'prompt':
      if (isHomeRoute.value) {
        homeThreadComposerRef.value?.openPromptPicker()
      } else {
        threadComposerRef.value?.openPromptPicker()
      }
      return
    case 'compact': {
      if (!hasActiveThread || isSelectedThreadInProgress.value) return
      threadConversationRef.value?.jumpToLatest()
      await compactSelectedThread()
      return
    }
    case 'review': {
      const threadId = selectedThreadId.value.trim()
      if (isHomeRoute.value || !threadId || !composerCwd.value.trim()) return
      isReviewPaneOpen.value = true
      void startThreadReview(threadId, 'workspace', 'unstaged').catch((error: unknown) => {
        if (lockThreadForActiveWriter(threadId, error)) return
        desktopError.value = error instanceof Error ? error.message : t('Failed to start review')
      })
      return
    }
  }
}

function onInterruptTurn(): void {
  if (goalRetry.value) return onCancelGoalRetry()
  void interruptSelectedThreadTurn()
}

function onSelectModelFromError(): void {
  if (isHomeRoute.value || selectedThreadWriterLocked.value) return
  threadComposerRef.value?.openModelPicker()
}

function onRetryTurn(turnId?: string): void {
  const threadId = selectedThreadId.value.trim()
  const stableTurnId = turnId?.trim() ?? ''
  if (!threadId || isHomeRoute.value || !stableTurnId || selectedThreadWriterLocked.value
    || isSelectedThreadInProgress.value || isRollingBack.value || isHistoryActionInFlight.value
    || draftSubmissions.isPending(threadId) || historyEdit.value) return

  const failedUserMessage = failedPrompt.value
  if (failedUserMessage?.turnId !== stableTurnId) return

  void onEditHistoryMessage({
    messageId: failedUserMessage.id,
    turnId: stableTurnId,
  })
}

async function onImplementPlan(payload: { turnId: string }): Promise<void> {
  const threadId = selectedThreadId.value
  if (isHomeRoute.value || !threadId || selectedThreadWriterLocked.value || !permissionsReady.value) return
  const revealPrompt = prepareTranscriptScroll(threadId, 'submit')
  setSelectedCollaborationMode('default')
  try {
    const sent = await submitWithPermissions(runConfig => sendMessageToThread(threadId, 'Implement', [], [], [], runConfig))
    if (sent) revealPrompt?.()
  } catch {
    // The shared send path already reports the failure or locks the thread.
  }
}

async function exportThread(thread: UiThread): Promise<void> {
  if (typeof document === 'undefined') return
  clearContextActionError()
  const exportedAt = new Date()
  exportRead?.abort()
  const controller = new AbortController()
  exportRead = controller
  try {
    const { messages } = await readThreadHistory(thread.id, {
      signal: controller.signal, snapshot: conversationSnapshot(thread.id),
    })
    if (controller.signal.aborted || exportRead !== controller) return
    const exportMessages = await resolveExportMessages(messages, {
      user: (turnId, itemId, image) => fetchThreadUserImage(thread.id, turnId, itemId, image, controller.signal),
      generated: (turnId, itemId) => fetchThreadGeneratedImage(thread.id, turnId, itemId, controller.signal),
      item: (turnId, itemId) => getThreadItem(thread.id, turnId, itemId, controller.signal),
    }, controller.signal)
    if (!exportMessages || controller.signal.aborted || exportRead !== controller) return
    const markdown = buildThreadMarkdown(thread, exportMessages, exportedAt)
    const fileName = buildExportFileName(thread.title, exportedAt)
    const objectUrl = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = objectUrl
    link.download = fileName
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0)
  } catch {
    if (!controller.signal.aborted && exportRead === controller) contextActionError.value = 'Could not export chat. Try again.'
  } finally {
    if (exportRead === controller) exportRead = undefined
  }
}

async function onExportChat(): Promise<void> {
  if (route.name !== 'thread' || typeof document === 'undefined') return
  const thread = selectedThread.value
  if (!thread || routeThreadId.value !== thread.id || filteredMessages.value.length === 0) return
  await exportThread(thread)
}

function normalizeMessageType(rawType: string | undefined, role: string): string {
  const normalized = (rawType ?? '').trim()
  if (normalized.length > 0) {
    return normalized
  }
  return role.trim() || 'message'
}

function onSelectCollaborationMode(mode: 'default' | 'plan'): void {
  setSelectedCollaborationMode(mode)
}

function closeGoalEditor(): void {
  goalReplacement.value = ''
}

async function runGoalAction(action: () => Promise<unknown>): Promise<boolean> {
  const contextId = composerDraftId.value
  if (!contextId || isGoalBusy.value || (!isHomeRoute.value && selectedThreadWriterLocked.value)) return false
  busyGoalContexts.value.add(contextId)
  goalError.value = null
  try {
    return await action() !== false
  } catch (error) {
    if (!isActiveWriterError(error)) {
      const message = error instanceof Error ? t(error.message) : t('Failed to update goal')
      goalError.value = { contextId, message }
      if (composerDraftId.value === contextId) desktopError.value = message
    }
    return false
  } finally {
    busyGoalContexts.value.delete(contextId)
  }
}

function onToggleThreadGoal(status: 'paused' | 'active'): void {
  const goal = selectedThreadGoal.value
  if (!goal) return
  if (status === 'paused') void runGoalAction(() => updateThreadGoal(goal.threadId, { status }))
  else void runGoalAction(() => activateThreadGoal(goal.threadId))
}

function activateThreadGoal(threadId: string, objective?: string, edit?: ThreadGoalEdit): Promise<boolean> {
  return submitWithPermissions(async runConfig => {
    await updateThreadGoal(threadId, { ...(objective ? { objective } : {}), status: 'active' }, runConfig, edit)
    return true
  })
}

async function onResumeThreadGoalBudget(tokenBudget: number | null, saved: () => void, expected: ThreadGoal): Promise<void> {
  const contextId = composerThreadContextId.value
  if (contextId !== expected.threadId || isRollingBack.value || isContinuingInterruptedTurn.value) return
  const success = await runGoalAction(async () => {
    const goal = selectedThreadGoal.value
    if (!goal || goal.threadId !== expected.threadId || goal.createdAt !== expected.createdAt
      || goal.objective !== expected.objective || goal.tokenBudget !== expected.tokenBudget || goal.status !== 'budgetLimited') {
      throw new Error('The goal has changed. Reopen the editor to review it.')
    }
    return updateThreadGoal(contextId, { status: 'active', tokenBudget }, undefined, { expected })
  })
  if (success && composerThreadContextId.value === contextId) saved()
}

function onClearThreadGoal(): void {
  const threadId = selectedThreadId.value.trim()
  if (!threadId) return
  void runGoalAction(() => clearThreadGoalForThread(threadId))
}

async function submitComposerGoal(objective: string, edit: ThreadGoalEdit = { expected: selectedThreadGoal.value }): Promise<boolean> {
  const contextId = composerDraftId.value
  const home = isHomeRoute.value
  const composer = home ? homeThreadComposerRef : threadComposerRef
  const submitted = composer.value?.getDraftPayload()
  if (!submitted) return false
  const fromCommand = parseGoalCommand(submitted.text)?.objective === objective
  const useDraft = fromCommand || submitted.goalMode === true || !submitted.text.trim()
  const send = async () => {
    if (!home) return submitWithPermissions(async runConfig => {
      await submitGoalCommand(contextId, objective, { ...edit, appendTranscriptItem: true }, runConfig)
      return true
    })
    const goalDraft = useDraft ? submitted : createEmptyComposerDraftPayload()
    return submitFirstMessageForNewThread(objective, goalDraft.imageUrls, goalDraft.skills, goalDraft.fileAttachments, goalDraft)
  }
  return runGoalAction(() => draftSubmissions.submit(contextId, send, () => {
    if (!useDraft) return
    if (composerDraftId.value === contextId && composer.value) composer.value.clearDraft(!home)
    else discardStoredDraft(contextId, submitted, !home)
  }))
}

async function onEditThreadGoal(objective: string, saved: () => void, edit: ThreadGoalEdit): Promise<void> {
  const contextId = composerThreadContextId.value
  const success = goalReplacement.value
    ? await submitComposerGoal(objective, edit)
    : await runGoalAction(() => activateThreadGoal(contextId, objective, edit))
  if (success && composerThreadContextId.value === contextId) saved()
}

async function initialize(): Promise<void> {
  await router.isReady()
  const startupRoute = route.fullPath
  const savedChat = restoreLastChat.value && isHomeRoute.value ? loadLastChatId() : ''

  if (route.name === 'thread' && routeThreadId.value) {
    primeSelectedThread(routeThreadId.value)
  }

  await refreshAll({
    includeSelectedThreadMessages: route.name === 'thread',
  })
  void loadAccountsState({ silent: true })
  const launchedProject = await applyLaunchProjectPathFromUrl()
  const canRestore = () => route.fullPath === startupRoute && !newThreadCwd.value && restoreLastChat.value
  if (!launchedProject && savedChat && canRestore() && await ensureThreadSummaryLoaded(savedChat) && canRestore()) {
    await router.replace({ name: 'thread', params: { threadId: savedChat } })
  }
  hasInitialized.value = true
  await syncThreadSelectionWithRoute()
  if (selectedThreadId.value) void continueActiveGoalOnOpen(selectedThreadId.value)
}

function threadExistsInSidebar(threadId: string): boolean {
  return Boolean(threadId && getListedThread(threadId))
}

watch([hasInitialized, routeThreadId, selectedThreadId], ([initialized, routeId, threadId]) => {
  if (initialized && threadId && routeId === threadId && threadExistsInSidebar(threadId)) saveLastChatId(threadId)
}, { flush: 'post' })

function retryThreadRoute(): void {
  unavailableThreadId.value = ''
  void syncThreadSelectionWithRoute()
}

async function syncThreadSelectionWithRoute(): Promise<void> {
  if (isRouteSyncInProgress.value) {
    hasPendingRouteSync = true
    return
  }
  isRouteSyncInProgress.value = true

  try {
    do {
      hasPendingRouteSync = false

      if (isHomeRoute.value || isDirectoryRoute.value) {
        unavailableThreadId.value = ''
        if (selectedThreadId.value !== '') {
          await selectThread('')
        }
        continue
      }

      if (route.name === 'thread') {
        const threadId = routeThreadId.value
        if (!threadId) continue

        // Canonicalize bookmarked child URLs and search results. A child
        // doesn't have to be listed, and we never select it as the writer.
        if (!parentOfThread(threadId) && !threadExistsInSidebar(threadId) && unavailableThreadId.value !== threadId) {
          await ensureThreadSummaryLoaded(threadId)
          if (threadId !== routeThreadId.value) continue
        }
        const agentQuery = typeof route.query.agent === 'string' ? route.query.agent.trim() : ''
        const subagentRoute = canonicalSubagentRoute(
          threadId,
          parentOfThread(threadId),
          route.query.agent,
          agentQuery ? parentOfThread(agentQuery) : '',
        )
        if (subagentRoute) {
          await router.replace(subagentRoute)
          hasPendingRouteSync = true
          continue
        }
        if (!threadExistsInSidebar(threadId)) {
          unavailableThreadId.value = threadId
          continue
        }
        unavailableThreadId.value = ''
        if (selectedThreadId.value !== threadId) {
          await selectThread(threadId)
        } else {
          void ensureThreadMessagesLoaded(threadId, { silent: true })
        }
      }
    } while (hasPendingRouteSync)

  } finally {
    isRouteSyncInProgress.value = false
  }
}

watch(
  [() => route.name, routeThreadId],
  async () => {
    if (!hasInitialized.value) return
    await syncThreadSelectionWithRoute()
  },
)

watch(
  () => [route.name, composerCwd.value] as const,
  ([routeName, cwd]) => {
    if (routeName !== 'thread') return
    void loadGitRepoStatus(cwd)
  },
  { immediate: true },
)

watch(
  selectedThreadId,
  async (threadId, previousThreadId) => {
    if (route.name !== 'thread') return
    if (routeThreadId.value !== threadId && routeThreadId.value !== previousThreadId) return
    if (threadId && hasInitialized.value) void continueActiveGoalOnOpen(threadId)
    if (routeThreadId.value === previousThreadId) {
      await router.replace(threadId ? { name: 'thread', params: { threadId } } : { name: 'home' })
    }
  },
)

watch(
  () => route.name,
  (routeName) => {
    if (!hasInitialized.value || routeName !== 'home') return
    resetNewThreadRunConfig()
  },
)

watch(
  () => newThreadFolderOptions.value,
  (options) => {
    const selected = newThreadCwd.value.trim()
    if (selected && !options.some((option) => option.value === selected)) newThreadCwd.value = ''
  },
  { immediate: true },
)

watch(
  () => newThreadCwd.value,
  () => {
    worktreeInitStatus.value = { phase: 'idle', title: '', message: '' }
  },
)

watch(
  () => [route.name, newThreadCwd.value] as const,
  ([routeName, cwd]) => {
    if (routeName !== 'home') return
    void loadGitRepoStatus(cwd)
  },
  { immediate: true },
)

watch(
  isNewThreadCwdGitRepo,
  (isGitRepo) => {
    if (!isGitRepo && newThreadRuntime.value === 'worktree') {
      newThreadRuntime.value = 'local'
    }
  },
  { immediate: true },
)

watch(
  () => [newThreadRuntime.value, newThreadCwd.value] as const,
  ([runtime, cwd]) => {
    if (runtime !== 'worktree' || !isNewThreadCwdGitRepo.value) return
    void loadWorktreeBranches(cwd)
  },
  { immediate: true },
)

watch(
  () => newThreadRuntime.value,
  (runtime) => {
    if (runtime !== 'local') return
    worktreeInitStatus.value = { phase: 'idle', title: '', message: '' }
  },
)

watch(
  () => route.name,
  (name) => {
    if (name !== 'home') {
      worktreeInitStatus.value = { phase: 'idle', title: '', message: '' }
    }
    if (name !== 'thread') {
      isReviewPaneOpen.value = false
    }
  },
)

watch(selectedThreadWriterLocked, (locked) => {
  if (locked) isReviewPaneOpen.value = false
})

watch(
  () => selectedThreadId.value,
  () => {
    worktreeInitStatus.value = { phase: 'idle', title: '', message: '' }
  },
)

watch(
  () => [route.name, composerCwd.value, isNewThreadCwdGitRepo.value] as const,
  ([routeName, cwd, isNewThreadGitRepo]) => {
    const shouldLoadBranches = routeName === 'thread' || (routeName === 'home' && isNewThreadGitRepo)
    if (!shouldLoadBranches) {
      resetThreadBranchState()
      return
    }
    void loadThreadBranches(cwd)
  },
  { immediate: true },
)

watch(
  pageTitle,
  (value) => {
    if (typeof document === 'undefined') return
    const isPwaWindow = typeof window !== 'undefined' && typeof navigator !== 'undefined'
      && isPwaDisplayMode(window, navigator)
    document.title = isPwaWindow ? 'CodeS Plus' : value
  },
  { immediate: true },
)


watch(isMobile, (mobile) => {
  if (mobile && !isSidebarCollapsed.value) {
    setSidebarCollapsed(true)
  }
}, { immediate: true })

async function submitFirstMessageForNewThread(
  text: string,
  imageUrls: string[] = [],
  skills: Array<{ name: string; path: string }> = [],
  fileAttachments: Array<{ label: string; path: string; fsPath: string }> = [],
  goalDraft?: ComposerDraftPayload,
): Promise<boolean> {
  if (!permissionsReady.value) return false
  // Different projects share the home URL. A late send must not navigate
  // away from a new draft, even if the user has since switched back.
  const revision = homeDraftRevision
  const draftId = composerDraftId.value
  const runConfig = captureNewThreadSendOptions()
  try {
    worktreeInitStatus.value = { phase: 'idle', title: '', message: '' }
    // Generated workspaces belong to this request, not the open composer.
    let targetCwd = newThreadCwd.value
    if (newThreadRuntime.value === 'worktree') {
      worktreeInitStatus.value = {
        phase: 'running',
        title: t('Creating worktree'),
        message: t('Creating a worktree and running setup.'),
      }
      try {
        const created = await createWorktree(targetCwd, newWorktreeBaseBranch.value)
        targetCwd = created.cwd
        if (homeDraftRevision === revision) worktreeInitStatus.value = { phase: 'idle', title: '', message: '' }
      } catch {
        if (homeDraftRevision === revision) worktreeInitStatus.value = {
          phase: 'error',
          title: t('Worktree setup failed'),
          message: t('Unable to create worktree. Try again or switch to Local project.'),
        }
        return false
      }
    } else if (!targetCwd.trim()) {
      const directory = await createProjectlessThreadDirectory(text)
      targetCwd = directory.cwd
    }
    const threadId = await sendMessageToNewThread(text, targetCwd, imageUrls, skills, fileAttachments,
      goalDraft ? {
        ...runConfig, goalObjective: text, collaborationMode: 'default',
        onThreadCreated: id => newGoalThreads.value.set(draftId, id),
      } : runConfig)
    if (!threadId) return false
    pendingPermissions.consume(runConfig.permissionOverrides)
    if (homeDraftRevision !== revision) return true
    await router.replace({ name: 'thread', params: { threadId } })
    return true
  } catch (error) {
    if (goalDraft && error instanceof ThreadGoalSubmissionError) {
      // The first turn was accepted; only saving its goal failed.
      pendingPermissions.consume(runConfig.permissionOverrides)
      const { threadId, message } = error
      const retryText = goalDraft.goalMode || parseGoalCommand(goalDraft.text)?.objective === text ? goalDraft.text : '/goal ' + text
      persistDraftForThread(threadId, {
        text: retryText,
        goalMode: goalDraft.goalMode === true,
        imageUrls: [],
        fileAttachments: [],
        skills: [],
      })
      goalError.value = { contextId: threadId, message }
      if (homeDraftRevision === revision) await router.replace({ name: 'thread', params: { threadId } })
      return true
    }
    if (goalDraft) throw error
    // Error is already reflected in state.
    return false
  } finally {
    if (goalDraft) newGoalThreads.value.delete(draftId)
  }
}

async function onTryDirectoryItem(payload: DirectoryTryItemPayload): Promise<void> {
  if (directoryTryInFlightKey.value) return
  const routeFullPathAtSubmit = route.fullPath
  const runConfig = captureNewThreadSendOptions()
  directoryTryInFlightKey.value = getDirectoryTryItemKey(payload)
  const text = buildDirectoryTryPrompt(payload)
  const skills = payload.attachedSkills?.length
    ? payload.attachedSkills
    : payload.kind === 'skill' && payload.skillPath
    ? [{ name: payload.name, path: payload.skillPath }]
    : []
  try {
    const targetCwd = composerCwd.value.trim() || await resolveProjectBaseDirectory()
    const threadId = await sendMessageToNewThread(text, targetCwd, [], skills, [], runConfig)
    if (!threadId || route.fullPath !== routeFullPathAtSubmit) return
    await router.replace({ name: 'thread', params: { threadId } })
  } catch {
    // Error is already reflected in shared thread state.
  } finally {
    directoryTryInFlightKey.value = ''
  }
}

async function loadWorktreeBranches(sourceCwd: string): Promise<void> {
  const normalizedSourceCwd = sourceCwd.trim()
  if (!normalizedSourceCwd) {
    worktreeBranchOptions.value = []
    newWorktreeBaseBranch.value = ''
    return
  }

  isLoadingWorktreeBranches.value = true
  try {
    const options = await getWorktreeBranchOptions(normalizedSourceCwd)
    worktreeBranchOptions.value = options
    const currentSelection = newWorktreeBaseBranch.value.trim()
    const hasCurrentSelection = currentSelection.length > 0 && options.some((option) => option.value === currentSelection)
    if (!hasCurrentSelection) {
      const preferredMainOption = options.find((option) => option.value.trim() === 'main')
      newWorktreeBaseBranch.value = preferredMainOption?.value ?? options[0]?.value ?? ''
    }
  } catch {
    worktreeBranchOptions.value = []
    newWorktreeBaseBranch.value = ''
  } finally {
    isLoadingWorktreeBranches.value = false
  }
}
</script>

<style scoped>
@reference "tailwindcss";

.content-root {
  @apply h-full min-h-0 min-w-0 w-full flex flex-col overflow-y-hidden overflow-x-hidden transition-colors;
  background-color: var(--codex-bg);
}

.content-root.is-virtual-keyboard-open {
  height: var(--visual-viewport-height);
  max-height: var(--visual-viewport-height);
  transform: translateY(var(--visual-viewport-offset-top));
}

.content-workspace {
  @apply flex min-h-0 min-w-0 flex-1 overflow-hidden;
}

.sidebar-thread-controls-header-host {
  @apply ml-1;
}

.skills-route-header-icon {
  @apply flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl text-white;
  background-color: var(--codex-skill);
  box-shadow: 0 16px 32px -20px color-mix(in srgb, var(--codex-skill) 90%, transparent);
}

.skills-route-header-icon :deep(svg) {
  @apply h-4.5 w-4.5;
}

.content-body {
  @apply flex-1 min-h-0 min-w-0 w-full flex flex-col gap-2 sm:gap-3 pt-1 pb-2 sm:pb-4 overflow-x-hidden;
}

.content-root.is-virtual-keyboard-open .content-body {
  padding-bottom: max(0.5rem, env(safe-area-inset-bottom));
}

.content-root.is-virtual-keyboard-open .content-grid {
  gap: 0.5rem;
}

.content-root.is-virtual-keyboard-open .content-thread {
  min-height: 0;
}

.content-root.is-virtual-keyboard-open .composer-with-queue {
  --composer-stack-gap: 0.375rem;
  padding-bottom: max(0.25rem, env(safe-area-inset-bottom));
}

.content-root.is-virtual-keyboard-open .content-keyboard-spacer {
  display: none;
}



.content-error {
  @apply m-0 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-zinc-700;
}

.thread-unavailable {
  @apply m-auto flex items-center gap-3 text-sm;
  color: var(--codex-muted-text);
}
.thread-unavailable button { color: var(--codex-text); text-decoration: underline; }

.conversation-action-toast {
  @apply fixed bottom-5 left-1/2 z-[70] flex -translate-x-1/2 items-center gap-3 rounded-xl border px-3 py-2 text-sm shadow-lg;
  border-color: var(--codex-border-heavy);
  background: var(--codex-surface);
  color: var(--codex-text);
}

.conversation-action-toast button {
  @apply rounded-md px-2 py-1 text-sm font-medium;
  color: var(--codex-primary);
}

.conversation-action-toast button:hover {
  background: var(--codex-control-hover);
}

.conversation-action-toast-modal {
  position: absolute;
  bottom: 16px;
  width: max-content;
  max-width: calc(100% - 32px);
}
.conversation-action-toast-modal button { flex-shrink: 0; }

.content-grid {
  @apply flex-1 min-h-0 flex flex-col gap-3;
}

.content-grid-home {
  @apply gap-0;
  container-type: inline-size;
}

.home-header {
  padding-right: 12px;
}

.home-header :deep(.content-title) {
  display: none;
}

.home-header .content-header-inspector-toggle-icon {
  transform: scaleX(-1);
}

.content-thread {
  @apply flex-1 min-h-0;
}

.composer-with-queue {
  @apply w-full shrink-0 px-2 sm:px-6 flex flex-col;
  --composer-stack-gap: 0.5rem;
  --composer-rail-inset: 13px;
  --composer-rail-width: calc(min(var(--chat-column-max, 48rem), 100%) - 2 * var(--composer-rail-inset));
  --composer-rail-overlap: calc(var(--codex-radius-2xl) + var(--codex-spacing));
  gap: var(--composer-stack-gap);
}

.composer-with-queue :deep(.persistent-turn-status-pill) {
  margin-bottom: 0;
}

.composer-with-queue :deep(.thread-goal-error) {
  order: -1;
}

.composer-with-queue :deep(.queued-messages:has(~ .thread-goal-row)) {
  --queue-overlap: 0px;
}

.composer-with-queue :deep(.queued-messages ~ .thread-goal-row) {
  border-radius: 0;
  border-top: 1px solid var(--codex-border);
}

.composer-with-queue :deep(:is(.thread-goal-row, .queued-messages) ~ .thread-pending-request),
.composer-with-queue :deep(:is(.thread-goal-row, .queued-messages) ~ .history-edit-composer-stack) {
  position: relative;
}

.thread-writer-lock {
  @apply mx-auto flex w-full max-w-[min(var(--chat-column-max,72rem),100%)] items-center justify-center gap-2 px-2 py-2 text-sm;
  color: var(--codex-muted-text);
}

.thread-writer-lock svg {
  @apply size-4 shrink-0;
}

.thread-writer-lock button {
  @apply shrink-0 rounded-lg px-2 py-1 font-medium disabled:opacity-50;
  color: var(--codex-text);
}

.thread-writer-lock button:hover:not(:disabled) {
  background: var(--codex-control-hover);
}

.steer-choice {
  @apply flex-wrap justify-start gap-y-0 py-0 text-[13px] leading-5;
  width: var(--composer-rail-width);
}

.history-edit-composer-stack {
  @apply mx-auto flex w-full max-w-[min(var(--chat-column-max,72rem),100%)] flex-col gap-0;
}

.history-edit-composer-stack :deep(.thread-composer) {
  @apply max-w-none;
}

.composer-runtime-error {
  @apply flex w-full items-start justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-medium text-zinc-800 shadow-sm;
}

.new-thread-live-overlay {
  @apply mx-auto flex w-full max-w-[min(var(--chat-column-max,72rem),100%)] flex-col gap-1 px-0 py-1;
}

.new-thread-live-overlay-label {
  @apply m-0 text-sm leading-5 font-medium;
  color: var(--codex-muted-text);
}

.content-header-inspector-toggle {
  @apply inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-transparent bg-transparent transition focus-visible:outline-none focus-visible:ring-2;
  color: var(--codex-muted-text);
  --tw-ring-color: var(--codex-focus-ring);
}

.content-header-inspector-toggle:hover {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.content-header-inspector-toggle.is-active {
  background-color: var(--codex-selected-surface);
  color: var(--codex-text);
}

.content-header-inspector-toggle-icon {
  @apply h-4.5 w-4.5;
}

@media (max-width: 920px) {
  .content-workspace {
    @apply relative;
  }
}

.new-thread-empty {
  @apply flex min-h-0 flex-1 flex-col items-center justify-center gap-6 overflow-hidden px-3 text-center;
  container-type: size;
  padding-bottom: min(38px, 5svh);
}

.new-thread-logo {
  @apply size-[60px] shrink-0 opacity-30 transition-opacity hover:opacity-40;
}

.new-thread-hero {
  @apply m-0 font-normal;
  color: var(--codex-text);
  font-size: 28px;
  line-height: 1.2;
}

.new-thread-workspace {
  @apply mx-auto flex min-w-0 items-center gap-3;
  width: calc(min(768px, 100%) - 2 * var(--composer-rail-inset));
  padding: 7px 8px calc(7px + var(--composer-rail-overlap));
  margin-bottom: calc(-1 * (var(--composer-rail-overlap) + var(--composer-stack-gap)));
  border-radius: var(--codex-radius-2xl) var(--codex-radius-2xl) 0 0;
  background-color: var(--codex-subtle-surface);
}

.new-thread-workspace :deep(.runtime-local),
.new-thread-workspace :deep(.composer-dropdown-trigger) {
  @apply inline-flex h-7 min-w-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2 py-0;
  color: var(--codex-text);
  font-size: var(--codex-ui-font-size);
}

.new-thread-workspace :deep(.runtime-local),
.new-thread-workspace :deep(.new-thread-runtime-dropdown) {
  @apply shrink-0;
}

.new-thread-workspace :deep(.runtime-local svg),
.new-thread-workspace :deep(.composer-dropdown-prefix-icon) {
  @apply size-4 shrink-0;
  color: inherit;
}

.new-thread-workspace :deep(.composer-dropdown-value) {
  padding-bottom: 0;
}

.new-thread-workspace :deep(.composer-dropdown-chevron) {
  display: none;
}

.new-thread-workspace .is-empty :deep(.composer-dropdown-trigger) {
  color: color-mix(in srgb, var(--codex-text) 55%, transparent);
}

.new-thread-workspace :deep(.composer-dropdown-trigger:is(:hover, :focus-visible):enabled) {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.new-thread-branch-dropdown {
  @apply ml-auto;
  max-width: 45%;
}

.new-thread-folder-actions {
  @apply mt-1 flex flex-col border-t pt-1;
  border-color: var(--codex-border);
}

.new-thread-folder-actions button {
  @apply flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm;
  color: var(--codex-text);
}

.new-thread-folder-actions button:is(:hover, :focus-visible) {
  background-color: var(--codex-control-hover);
}

.new-thread-folder-actions svg {
  @apply size-4 shrink-0;
}

@container (max-width: 480px) {
  .new-thread-workspace {
    @apply gap-1;
  }

  .new-thread-workspace:has(.new-thread-branch-dropdown) :deep(.new-thread-runtime-dropdown .composer-dropdown-value) {
    display: none;
  }

  .new-thread-hero {
    font-size: 24px;
  }
}

@container (max-height: 128px) {
  .new-thread-logo {
    display: none;
  }
}

@container (max-height: 36px) {
  .new-thread-hero {
    display: none;
  }
}

.new-thread-launch-card {
  @apply mt-4 w-full max-w-3xl rounded-[28px] border px-5 py-5 text-left;
  border-color: var(--codex-border-heavy);
  background:
    radial-gradient(circle at top left, var(--codex-primary-subtle-bg), transparent 42%),
    linear-gradient(135deg, var(--codex-panel-surface), var(--codex-subtle-surface) 70%);
  box-shadow: 0 18px 50px -32px color-mix(in srgb, var(--codex-text) 28%, transparent);
}

.new-thread-launch-card-copy {
  @apply flex flex-col gap-2;
}

.new-thread-launch-card-topline {
  @apply flex items-center gap-2;
}

.new-thread-launch-card-badge {
  @apply flex h-8 w-8 shrink-0 items-center justify-center rounded-2xl;
  background-color: var(--codex-primary);
  color: var(--codex-primary-fg);
  box-shadow: 0 12px 28px -18px color-mix(in srgb, var(--codex-primary) 90%, transparent);
}

.new-thread-launch-card-badge :deep(svg) {
  @apply h-4 w-4;
}

.new-thread-launch-card-eyebrow {
  @apply m-0 text-[11px] font-semibold uppercase tracking-[0.24em];
  color: var(--codex-muted-text);
}

.new-thread-launch-card-title {
  @apply m-0 text-xl font-semibold leading-tight sm:text-2xl;
  color: var(--codex-text);
}

.new-thread-launch-card-text {
  @apply m-0 max-w-2xl text-sm leading-6 sm:text-[15px];
  color: var(--codex-muted-text);
}

.new-thread-launch-card-actions {
  @apply mt-4 flex flex-wrap items-center gap-2;
}

.new-thread-launch-card-pills {
  @apply mt-1 flex flex-wrap gap-2;
}

.new-thread-launch-card-pill {
  @apply inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.12em];
  border-color: var(--codex-border);
  background-color: var(--codex-control-bg);
  color: var(--codex-muted-text);
}

.new-thread-launch-card-button {
  @apply inline-flex h-10 items-center justify-center rounded-full border px-4 text-sm font-medium transition;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-surface);
  color: var(--codex-text);
}

.new-thread-launch-card-button:hover {
  background-color: var(--codex-control-hover);
}

.new-thread-launch-card-button-primary {
  border-color: var(--codex-primary);
  background-color: var(--codex-primary);
  color: var(--codex-primary-fg);
}

.new-thread-launch-card-button-primary:hover {
  background-color: var(--codex-primary-hover);
}

.new-thread-folder-action {
  @apply inline-flex h-9 items-center justify-center rounded-full border px-4 text-sm font-medium transition disabled:cursor-default disabled:opacity-60;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-control-bg);
  color: var(--codex-text);
}

.new-thread-folder-action:hover {
  background-color: var(--codex-control-hover);
}

.new-thread-folder-action-primary {
  border-color: var(--codex-primary);
  background-color: var(--codex-primary);
  color: var(--codex-primary-fg);
}

.new-thread-folder-action-primary:hover {
  background-color: var(--codex-primary-hover);
}

.new-thread-open-folder-overlay {
  @apply fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4;
}

.new-thread-project-modal {
  @apply flex w-full max-w-xl max-h-[90vh] flex-col gap-3 overflow-y-auto rounded-2xl border px-4 py-4 text-left shadow-xl;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-panel-surface);
  color: var(--codex-text);
}

.new-thread-open-folder-header {
  @apply flex items-center justify-between gap-3;
}

.new-thread-open-folder-title {
  @apply m-0 text-sm font-semibold;
  color: var(--codex-text);
}

.new-thread-open-folder-close {
  @apply border-0 bg-transparent p-0 text-sm transition;
  color: var(--codex-muted-text);
}

.new-thread-open-folder-close:hover {
  color: var(--codex-text);
}

.new-thread-open-folder-label {
  @apply m-0 text-xs font-medium uppercase tracking-wide;
  color: var(--codex-muted-text);
}

.new-thread-open-folder-path {
  @apply min-w-0 flex-1 rounded-xl border px-3 py-2 font-mono text-xs outline-none transition;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-control-bg);
  color: var(--codex-text);
}

.new-thread-open-folder-path:focus {
  box-shadow: 0 0 0 2px var(--codex-focus-ring);
}

.new-thread-project-mode-tabs {
  @apply grid grid-cols-2 rounded-xl border p-1;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-control-bg);
}

.new-thread-project-mode-tab {
  @apply inline-flex h-9 items-center justify-center rounded-lg border-0 bg-transparent px-3 text-sm font-medium transition disabled:cursor-default disabled:opacity-60;
  color: var(--codex-muted-text);
}

.new-thread-project-mode-tab:hover {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.new-thread-project-mode-tab.is-active {
  background-color: var(--codex-selected-surface);
  color: var(--codex-text);
  box-shadow: var(--codex-shadow);
}

.new-thread-project-field {
  @apply flex flex-col gap-1.5;
}

.new-thread-project-modal-actions {
  @apply mt-1 flex flex-wrap justify-end gap-2;
}

.new-thread-open-folder-create-input {
  @apply w-full min-w-0 flex-1 rounded-xl border px-3 py-2 text-sm outline-none transition;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-control-bg);
  color: var(--codex-text);
}

.new-thread-open-folder-create-input:focus {
  box-shadow: 0 0 0 2px var(--codex-focus-ring);
}

.new-thread-open-folder-error {
  @apply m-0 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-zinc-700;
}

.worktree-init-status {
  @apply mx-auto flex w-full max-w-3xl flex-col gap-1 rounded-xl border px-3 py-2 text-sm;
}

.worktree-init-status.is-running {
  @apply border-zinc-300 bg-zinc-50 text-zinc-700;
}

.worktree-init-status.is-error {
  @apply border-rose-300 bg-rose-50 text-zinc-800;
}

.worktree-init-status-title {
  @apply font-medium;
}

.worktree-init-status-message {
  @apply break-all;
}

</style>
