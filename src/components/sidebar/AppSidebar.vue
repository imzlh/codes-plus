<template>
  <section class="sidebar-root" :class="{ 'is-activity-view': isActivityView }">
    <div v-if="!isSidebarCollapsed" class="sidebar-nav-sticky">
      <SidebarPrimaryNav
        :groups="groups"
        :is-home-active="isHomeActive"
        :is-plugins-active="isPluginsActive"
        :is-skills-active="isSkillsActive"
        :is-search-visible="isSearchVisible"
        :is-activity-view="isActivityView"
        @collapse-sidebar="$emit('set-sidebar-collapsed', true)"
        @start-new-thread-toolbar="$emit('start-new-thread-toolbar')"
        @add-project="$emit('add-project')"
        @navigate-plugins="$emit('navigate-plugins')"
        @navigate-skills="$emit('navigate-skills')"
        @toggle-search="toggleSidebarSearch"
        @toggle-activity-view="toggleActivityView"
        @open-automations="openAutomations"
        @open-archived="threadTreeRef?.openArchivedThreadsDialog()"
      />

      <div v-if="isSearchVisible" class="sidebar-search-bar">
        <IconCodexSearch class="sidebar-search-bar-icon" />
        <input
          ref="sidebarSearchInputRef"
          class="sidebar-search-input"
          type="text"
          :value="searchQuery"
          :placeholder="t('Filter threads...')"
          @input="$emit('update:searchQuery', ($event.target as HTMLInputElement).value)"
          @keydown="onSidebarSearchKeydown"
        />
        <button
          v-if="searchQuery.length > 0"
          class="sidebar-search-clear"
          type="button"
          :aria-label="t('Clear search')"
          @click="clearSidebarSearch"
        >
          <IconCodexX class="sidebar-search-clear-icon" />
        </button>
      </div>
    </div>

    <div ref="scrollable" class="sidebar-scrollable">
      <SidebarThreadTree
        v-if="!isSidebarCollapsed"
        ref="threadTreeRef"
        :is-activity-view="isActivityView"
        :groups="groups"
        :configured-project-roots="configuredProjectRoots"
        :project-root-real-paths="projectRootRealPaths"
        :thread-sort-mode="threadSortMode"
        @set-thread-sort-mode="$emit('set-thread-sort-mode', $event)"
        @reorder-projects="$emit('reorder-projects', $event)"
        :project-display-name-by-id="projectDisplayNameById"
        :project-git-repo-by-name="projectGitRepoByName"
        :project-cwd-by-name="projectCwdByName"
        :selected-thread-id="selectedThreadId"
        :get-thread-reply="getThreadReply"
        :pinned-threads="pinnedThreads"
        :ensure-thread-summary-loaded="ensureThreadSummaryLoaded"
        :archive-thread="archiveThread"
        :perform-thread-action="performThreadAction"
        :set-thread-read-state="setThreadReadState"
        :is-loading="isLoadingThreads"
        :is-thread-list-fully-loaded="isThreadListFullyLoaded"
        :has-more-thread-history="hasMoreThreadHistory"
        :is-loading-more-thread-history="isLoadingMoreThreadHistory"
        :search-query="searchQuery"
        :search-matched-thread-ids="searchMatchedThreadIds"
        @select="$emit('select-thread', $event)"
        @add-project="$emit('add-project')"
        @start-new-thread="$emit('start-new-thread', $event)"
        @rename-project="$emit('rename-project', $event)"
        @browse-project-files="$emit('browse-project-files', $event)"
        @request-project-git-status="$emit('request-project-git-status', $event)"
        @create-project-worktree="$emit('create-project-worktree', $event)"
        @fork-thread="$emit('fork-thread', $event)"
        @manage-thread-automations="$emit('manage-thread-automations', $event)"
        @manage-project-automations="$emit('manage-project-automations', $event)"
        @hide-project="$emit('hide-project', $event)"
        @delete-project="$emit('delete-project', $event)"
        @load-more-thread-history="$emit('load-more-thread-history')"
        @export-thread="$emit('export-thread', $event)"
        @copy-thread-markdown="$emit('copy-thread-markdown', $event)"
        @start-new-chat="$emit('start-new-thread-toolbar')"
        @refresh-thread-list="$emit('refresh-thread-list')"
      />
    </div>

    <div
      v-if="!isSidebarCollapsed"
      class="sidebar-settings-area"
    >
      <OverlayTransition kind="layer">
          <div
            v-if="isSettingsOpen"
            class="settings-modal-layer"
            role="presentation"
            @click.self="requestSettingsClose"
          >
            <div
              ref="settingsPanelRef"
              class="settings-workspace"
              role="dialog"
              aria-modal="true"
              :aria-label="t('Settings')"
              tabindex="-1"
              @keydown="onSettingsPanelKeydown"
              @click.stop
            >
              <div class="settings-workspace-body">
                <nav class="settings-workspace-nav" :aria-label="t('Settings sections')" @keydown="onSettingsNavKeydown">
                  <button class="settings-workspace-back" type="button" @click="requestSettingsClose">
                    <IconCodexArrowLeft aria-hidden="true" />
                    {{ t('Back to app') }}
                  </button>
                  <label class="settings-search">
                    <IconCodexSearch aria-hidden="true" />
                    <input
                      v-model="settingsQuery"
                      type="search"
                      :aria-label="t('Search settings')"
                      :placeholder="t('Search')"
                      @keydown.enter="onSettingsSearchEnter"
                    />
                  </label>
                  <div class="settings-nav-items">
                    <template v-for="(section, index) in visibleSections" :key="section.id">
                      <p v-if="section.group && (index === 0 || visibleSections[index - 1]?.group !== section.group)" class="settings-nav-group">
                        {{ t(section.group) }}
                      </p>
                      <button
                        class="settings-workspace-nav-item"
                        :class="{ 'is-active': activeSettingsSection === section.id }"
                        :aria-current="activeSettingsSection === section.id ? 'location' : undefined"
                        type="button"
                        @click="scrollSettingsTo(section.id)"
                      >
                        <component :is="section.icon" aria-hidden="true" />
                        {{ t(section.label) }}
                      </button>
                    </template>
                    <p v-if="!visibleSections.length" class="settings-search-empty" role="status">{{ t('No results') }}</p>
                  </div>
                </nav>
                <div class="settings-workspace-content">
                  <div class="sidebar-settings-panel">
          <section v-if="activeSettingsSection === 'settings-account-section'" id="settings-account-section" class="sidebar-settings-section sidebar-settings-account-section" aria-labelledby="settings-account-heading">
            <h3 id="settings-account-heading" class="settings-section-heading" tabindex="-1">{{ t('Account') }}</h3>
            <slot name="account" />
          </section>
          <section v-if="activeSettingsSection === 'settings-automations-section'" id="settings-automations-section" class="sidebar-settings-section" aria-labelledby="settings-automations-heading">
            <h3 id="settings-automations-heading" class="settings-section-heading" tabindex="-1">{{ t('Automations') }}</h3>
            <AutomationsPanel
              :thread-id="automationThreadId"
              :cwd="automationCwd"
              :initial-scope="automationScope"
            />
          </section>
          <section v-if="activeSettingsSection === 'settings-model-section'" id="settings-model-section" class="sidebar-settings-section sidebar-settings-model-catalog" aria-labelledby="settings-model-heading">
            <h3 id="settings-model-heading" class="settings-section-heading" tabindex="-1">{{ t('Models') }}</h3>
            <button
              class="settings-group-header sidebar-settings-model-catalog-toggle"
              type="button"
              :aria-expanded="isModelCatalogOpen"
              @click="isModelCatalogOpen = !isModelCatalogOpen"
            >
              <span class="settings-group-main">
                <span class="settings-group-disclosure">{{ isModelCatalogOpen ? '▾' : '▸' }}</span>
                <span class="settings-group-title">{{ t('Model catalog') }}</span>
              </span>
              <span class="sidebar-settings-value">{{ modelCatalogStatusText }}</span>
            </button>
            <div v-if="isModelCatalogOpen" class="sidebar-settings-model-catalog-panel">
              <label class="sidebar-settings-field">
                <span class="sidebar-settings-field-label">{{ t('Catalog JSON') }}</span>
                <textarea
                  class="sidebar-settings-textarea sidebar-settings-model-catalog-textarea"
                  rows="8"
                  :value="modelCatalogConfigText"
                  spellcheck="false"
                  @input="$emit('update:modelCatalogConfigText', ($event.target as HTMLTextAreaElement).value)"
                />
              </label>
              <div v-if="modelCatalogConfigPath" class="sidebar-settings-model-catalog-path" :data-tooltip="modelCatalogConfigPath">
                {{ modelCatalogConfigPath }}
              </div>
              <div v-if="modelCatalogConfigError" class="sidebar-settings-telegram-error">
                <span>{{ modelCatalogConfigError }}</span>
              </div>
              <div class="sidebar-settings-model-catalog-actions">
                <button
                  class="sidebar-settings-telegram-save"
                  type="button"
                  :disabled="isModelCatalogSaving"
                  @click="$emit('save-model-catalog-config')"
                >
                  {{ isModelCatalogSaving ? t('Saving…') : t('Save catalog') }}
                </button>
              </div>
              <div class="sidebar-settings-model-catalog-preview">
                <div
                  v-for="option in modelCatalogVisibleOptions"
                  :key="option.id"
                  class="sidebar-settings-model-catalog-item"
                  :class="{ 'is-hidden': option.isHidden }"
                >
                  <span class="sidebar-settings-model-catalog-label">{{ option.label }}</span>
                  <span class="sidebar-settings-model-catalog-meta">
                    {{ option.id }} · {{ option.source }}{{ option.isHidden ? ` · ${t('hidden')}` : '' }}
                  </span>
                </div>
                <div v-if="modelCatalogOptions.length > modelCatalogVisibleOptions.length" class="sidebar-settings-model-catalog-more">
                  {{ t('{count} more', { count: modelCatalogOptions.length - modelCatalogVisibleOptions.length }) }}
                </div>
              </div>
            </div>
          </section>
          <section v-if="activeSettingsSection === 'settings-general-section'" id="settings-general-section" class="sidebar-settings-section" aria-labelledby="settings-general-heading">
            <h3 id="settings-general-heading" class="settings-section-heading" tabindex="-1">{{ t('General') }}</h3>
            <p class="settings-section-description">{{ t('Set your app language and other preferences') }}</p>
            <ExecutionSettingsPanel :cwd="automationCwd" />
            <h4 class="settings-group-label">{{ t('General') }}</h4>
            <label class="sidebar-settings-row sidebar-settings-row--select">
              <span class="sidebar-settings-label">
                {{ t('App language') }}
                <small>{{ t('Choose the language for menus and controls') }}</small>
              </span>
              <select
                class="sidebar-settings-language-select"
                :aria-label="t('App language')"
                :value="uiLanguage"
                @change="$emit('set-ui-language', ($event.target as HTMLSelectElement).value as UiLanguagePreference)"
              >
                <option value="auto">{{ t('Auto-detect') }}</option>
                <option v-for="option in uiLanguageOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
              </select>
            </label>
            <label class="sidebar-settings-row sidebar-settings-row--select">
              <span class="sidebar-settings-label">
                {{ t('Startup screen') }}
                <small>{{ t('Choose what opens when you start the app') }}</small>
              </span>
              <select
                class="sidebar-settings-language-select"
                :aria-label="t('Startup screen')"
                :value="restoreLastChat ? 'last' : 'new'"
                @change="$emit('update:restoreLastChat', ($event.target as HTMLSelectElement).value === 'last')"
              >
                <option value="new">{{ t('New chat') }}</option>
                <option value="last">{{ t('Last opened chat') }}</option>
              </select>
            </label>
            <div class="sidebar-settings-row sidebar-settings-row--switch">
              <span class="sidebar-settings-label">
                {{ t('Show context usage') }}
                <small>{{ t('See how close the current chat is to its context limit') }}</small>
              </span>
              <CodexSwitch
                :checked="showContextWindowUsage"
                :ariaLabel="t('Show context usage')"
                @update:checked="$emit('update:showContextWindowUsage', $event)"
              />
            </div>
            <div class="sidebar-settings-row sidebar-settings-row--switch">
              <span class="sidebar-settings-label">
                {{ t('Keep screen awake while running') }}
                <small v-if="!screenWakeLockSupported">{{ t('Screen wake lock is unavailable in this browser.') }}</small>
                <small v-else-if="screenWakeLockUnavailable" role="status">{{ t('The browser could not keep the screen awake.') }}</small>
                <small v-else>{{ t('Ask the browser to keep the screen awake while tasks run and the app is visible') }}</small>
              </span>
              <CodexSwitch
                :checked="screenWakeLockSupported && keepScreenAwake"
                :disabled="!screenWakeLockSupported"
                :ariaLabel="t('Keep screen awake while running')"
                @update:checked="$emit('update:keepScreenAwake', $event)"
              />
            </div>
            <h4 class="settings-group-label">{{ t('Goal') }}</h4>
            <div class="sidebar-settings-row sidebar-settings-row--switch">
              <span class="sidebar-settings-label">
                {{ t('Goal auto retry') }}
                <small id="goal-auto-retry-help">{{ t(goalRetryHelp) }}</small>
              </span>
              <CodexSwitch
                id="goal-auto-retry-switch"
                :checked="goalAutoRetryEnabled"
                :ariaLabel="t('Goal auto retry')"
                aria-describedby="goal-auto-retry-help"
                @update:checked="$emit('toggle-goal-auto-retry')"
              />
            </div>
            <label class="sidebar-settings-row sidebar-settings-row--select">
              <span class="sidebar-settings-label">
                {{ t('Maximum retry attempts') }}
                <small id="goal-auto-retry-limit-help">{{ t('Retries are counted per Goal request. The first attempt does not count. Choose 0 to turn off retries.') }}</small>
              </span>
              <select
                class="sidebar-settings-language-select"
                :aria-label="t('Maximum retry attempts')"
                aria-describedby="goal-auto-retry-limit-help"
                :disabled="!goalAutoRetryEnabled"
                :value="goalAutoRetryMaxAttempts"
                @change="$emit('set-goal-auto-retry-max-attempts', Number(($event.target as HTMLSelectElement).value))"
              >
                <option value="0">{{ t('0 (off)') }}</option>
                <option v-for="count in GOAL_AUTO_RETRY_MAX_ATTEMPTS" :key="count" :value="count">
                  {{ count === 1 ? t('1 retry') : t('{count} retries', { count }) }}
                </option>
              </select>
            </label>
          </section>
          <section v-if="activeSettingsSection === 'settings-appearance-section'" id="settings-appearance-section" class="sidebar-settings-section" aria-labelledby="settings-appearance-heading">
            <h3 id="settings-appearance-heading" class="settings-section-heading" tabindex="-1">{{ t('Appearance') }}</h3>
            <label class="sidebar-settings-row sidebar-settings-row--select">
              <span class="sidebar-settings-label">{{ t('Theme') }}<small>{{ settingsHelp.appearance }}</small></span>
              <select class="sidebar-settings-language-select" :aria-label="t('Theme')" :value="darkMode" @change="$emit('set-dark-mode', ($event.target as HTMLSelectElement).value as DarkModePreference)">
                <option value="system">{{ t('System') }}</option>
                <option value="light">{{ t('Light') }}</option>
                <option value="dark">{{ t('Dark') }}</option>
              </select>
            </label>
            <button class="sidebar-settings-row" type="button" @click="$emit('cycle-chat-width')">
              <span class="sidebar-settings-label">{{ t('Chat width') }}<small>{{ settingsHelp.chatWidth }}</small></span>
              <span class="sidebar-settings-value">{{ chatWidthLabel }}</span>
            </button>
            <div class="sidebar-settings-row sidebar-settings-row--switch">
              <span class="sidebar-settings-label">{{ t('Code block scrollbars') }}<small>{{ settingsHelp.codeBlockScrollbars }}</small></span>
              <CodexSwitch :checked="codeBlockScrollbarsEnabled" :ariaLabel="t('Code block scrollbars')" @update:checked="$emit('toggle-code-block-scrollbars')" />
            </div>
            <div class="sidebar-settings-row sidebar-settings-row--switch">
              <span class="sidebar-settings-label">{{ t('Text shimmer animations') }}<small>{{ settingsHelp.textAnimations }}</small></span>
              <CodexSwitch :checked="textAnimationsEnabled" :ariaLabel="t('Text shimmer animations')" @update:checked="$emit('toggle-text-animations')" />
            </div>
          </section>
          <section v-if="activeSettingsSection === 'settings-configuration-section'" id="settings-configuration-section" class="sidebar-settings-section" aria-labelledby="settings-configuration-heading">
            <h3 id="settings-configuration-heading" class="settings-section-heading" tabindex="-1">{{ t('Configuration') }}</h3>
            <WebSearchSettings :cwd="automationCwd" />
            <div class="sidebar-settings-codex-cli">
              <div class="settings-group-header">
                <span class="settings-group-title">{{ t('Codex CLI') }}</span>
                <button
                  class="sidebar-settings-codex-cli-restart"
                  :class="{ 'is-confirming': isCodexCliRestartConfirming }"
                  type="button"
                  :disabled="isRestartingCodexCli"
                  @click="$emit('restart-codex-cli')"
                >
                  {{ isRestartingCodexCli ? t('Restarting…') : isCodexCliRestartConfirming ? t('Confirm restart') : t('Restart Codex CLI') }}
                </button>
              </div>
              <div
                v-if="codexCliRestartError || codexCliRestartMessage"
                class="sidebar-settings-codex-cli-message"
                :data-state="codexCliRestartError ? 'error' : isCodexCliRestartConfirming ? 'warning' : 'success'"
              >
                {{ t(codexCliRestartError || codexCliRestartMessage) }}
              </div>
            </div>
          </section>
          <section v-if="activeSettingsSection === 'settings-personalization-section'" id="settings-personalization-section" class="sidebar-settings-section" aria-labelledby="settings-personalization-heading">
            <h3 id="settings-personalization-heading" class="settings-section-heading" tabindex="-1">{{ t('Personalization') }}</h3>
            <div class="sidebar-settings-row sidebar-settings-row--switch">
              <span class="sidebar-settings-label">{{ t('Require ⌘ + enter to send') }}</span>
              <CodexSwitch :checked="!sendWithEnter" :ariaLabel="t('Require ⌘ + enter to send')" @update:checked="$emit('toggle-send-with-enter')" />
            </div>
            <button class="sidebar-settings-row" type="button" @click="$emit('cycle-in-progress-send-mode')">
              <span class="sidebar-settings-label">{{ t('When busy, send as') }}<small>{{ settingsHelp.inProgressSendMode }}</small></span>
              <span class="sidebar-settings-value">{{ inProgressSendMode === 'steer' ? t('Steer') : t('Queue') }}</span>
            </button>
          </section>
          <section v-if="activeSettingsSection === 'settings-voice-section'" id="settings-voice-section" class="sidebar-settings-section" aria-labelledby="settings-voice-heading">
            <h3 id="settings-voice-heading" class="settings-section-heading" tabindex="-1">{{ t('Voice & input') }}</h3>
          <div class="sidebar-settings-row sidebar-settings-row--switch" :data-tooltip="settingsHelp.dictationEnabled">
            <span class="sidebar-settings-label">{{ t('Voice input') }}</span>
            <CodexSwitch
              :checked="dictationEnabled"
              :ariaLabel="t('Voice input')"
              @update:checked="$emit('toggle-dictation-enabled')"
            />
          </div>
          <div class="sidebar-settings-row sidebar-settings-row--switch" :data-tooltip="settingsHelp.dictationClickToToggle">
            <span class="sidebar-settings-label">{{ t('Click to toggle dictation') }}</span>
            <CodexSwitch
              :checked="dictationClickToToggle"
              :ariaLabel="t('Click to toggle dictation')"
              @update:checked="$emit('toggle-dictation-click-to-toggle')"
            />
          </div>
          <div class="sidebar-settings-row sidebar-settings-row--switch" :data-tooltip="settingsHelp.dictationAutoSend">
            <span class="sidebar-settings-label">{{ t('Auto send dictation') }}</span>
            <CodexSwitch
              :checked="dictationAutoSend"
              :ariaLabel="t('Auto send dictation')"
              @update:checked="$emit('toggle-dictation-auto-send')"
            />
          </div>
          <div class="sidebar-settings-row sidebar-settings-row--select" :data-tooltip="settingsHelp.dictationLanguage">
            <span class="sidebar-settings-label">{{ t('Dictation language') }}</span>
            <ComposerDropdown
              class="sidebar-settings-language-dropdown"
              :model-value="dictationLanguage"
              :options="dictationLanguageOptions"
              :placeholder="t('Auto-detect')"
              open-direction="up"
              :enable-search="true"
              :search-placeholder="t('Search language...')"
              @update:model-value="$emit('update:dictationLanguage', $event)"
            />
          </div>
          </section>
          <section v-if="activeSettingsSection === 'settings-mcp-section'" id="settings-mcp-section" class="sidebar-settings-section" aria-labelledby="settings-mcp-heading">
            <h3 id="settings-mcp-heading" class="settings-section-heading" tabindex="-1">{{ t('MCP') }}</h3>
            <McpServersPanel />
          </section>
          <section v-if="activeSettingsSection === 'settings-experimental-section'" id="settings-experimental-section" class="sidebar-settings-section" aria-labelledby="settings-experimental-heading">
            <h3 id="settings-experimental-heading" class="settings-section-heading" tabindex="-1">{{ t('Experimental') }}</h3>
            <ExperimentalFeaturesPanel />
          </section>
          <section v-if="activeSettingsSection === 'settings-integrations-section'" id="settings-integrations-section" class="sidebar-settings-section" aria-labelledby="settings-integrations-heading">
            <h3 id="settings-integrations-heading" class="settings-section-heading" tabindex="-1">{{ t('Apps and Telegram') }}</h3>
          <AppsSettingsPanel />
          <button class="sidebar-settings-row" type="button" aria-live="polite" @click="$emit('update:isTelegramConfigOpen', !isTelegramConfigOpen)">
            <span class="sidebar-settings-label">{{ t('Telegram') }}</span>
            <span class="sidebar-settings-value">{{ telegramStatusText }}</span>
          </button>
          <div v-if="isTelegramConfigOpen" class="sidebar-settings-telegram-panel">
            <label class="sidebar-settings-field">
              <span class="sidebar-settings-field-label">{{ t('Bot token') }}</span>
              <input
                class="sidebar-settings-input"
                type="password"
                :value="telegramBotTokenDraft"
                placeholder="123456:ABCDEF"
                autocomplete="off"
                spellcheck="false"
                @input="$emit('update:telegramBotTokenDraft', ($event.target as HTMLInputElement).value)"
              >
            </label>
            <label class="sidebar-settings-field">
              <span class="sidebar-settings-field-label">{{ t('Allowed Telegram user IDs') }}</span>
              <textarea
                class="sidebar-settings-textarea"
                rows="3"
                :value="telegramAllowedUserIdsDraft"
                placeholder="123456789&#10;987654321"
                spellcheck="false"
                @input="$emit('update:telegramAllowedUserIdsDraft', ($event.target as HTMLTextAreaElement).value)"
              />
            </label>
            <div class="sidebar-settings-field-help">
              {{ t('Put one Telegram user ID per line or separate them with commas. Use `*` to allow all Telegram users. Unauthorized users will see their own ID in the rejection message so they can copy it here.') }}
            </div>
            <div v-if="telegramConfigError" class="sidebar-settings-telegram-error">
              <span>{{ telegramConfigError }}</span>
            </div>
            <div class="sidebar-settings-telegram-actions">
              <button
                class="sidebar-settings-telegram-save"
                type="button"
                :disabled="isTelegramSaving"
                @click="$emit('save-telegram-config')"
              >
                {{ isTelegramSaving ? t('Saving…') : t('Save Telegram config') }}
              </button>
            </div>
          </div>
          </section>
          <div
            v-if="showThreadContextBadge"
            v-show="activeSettingsSection === 'settings-general-section'"
            class="sidebar-settings-row sidebar-settings-context-row"
            :data-state="threadContextBadgeState"
            :data-tooltip="threadContextTooltip"
          >
            <span class="sidebar-settings-label">{{ t('Context') }}</span>
            <span class="sidebar-settings-context-value" :data-state="threadContextBadgeState">
              {{ threadContextPrimaryText }}
              <span class="sidebar-settings-context-meta">{{ threadContextSecondaryText }}</span>
            </span>
          </div>
          <div v-show="activeSettingsSection === 'settings-general-section'" class="sidebar-settings-build-label" :aria-label="t('Worktree name and version')">
            WT {{ worktreeName }} · v{{ appVersion }}
          </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
      </OverlayTransition>
      <button
        ref="settingsButtonRef"
        class="sidebar-settings-button"
        type="button"
        aria-haspopup="dialog"
        :aria-expanded="isSettingsOpen"
        @click.stop="isSettingsOpen ? requestSettingsClose() : $emit('update:isSettingsOpen', true)"
      >
        <IconCodexSettingsCog class="sidebar-settings-icon" />
        <span>{{ t('Settings') }}</span>
      </button>
      <SettingsDiscardDialog
        v-if="settingsNavigation.pending.value"
        :saving="settingsNavigation.saving.value"
        @cancel="settingsNavigation.cancel"
        @discard="settingsNavigation.proceed"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue'
import { loadBoolPref, saveBoolPref } from '../../app/preferences'
import { GOAL_AUTO_RETRY_MAX_ATTEMPTS, type buildSettingsHelp } from '../../app/appConfig'
import type { DarkModePreference, InProgressSendMode } from '../../app/appTypes'
import type { UiLanguage, UiLanguagePreference } from '../../composables/useUiLanguage'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import type { UiModelOption, UiProjectGroup } from '../../types/codex'
import type { ThreadSortMode } from '../../utils/threadOrder'
import { isImeComposingKeydown } from '../../utils/keyboard'
import ComposerDropdown from '../content/ComposerDropdown.vue'
import {
  IconCodexArrowLeft,
  IconCodexAvatar,
  IconCodexAppWindow,
  IconCodexClock,
  IconCodexCodex,
  IconCodexFlask,
  IconCodexFace,
  IconCodexKeyboard,
  IconCodexMcp,
  IconCodexSearch,
  IconCodexSettingsCog,
  IconCodexShieldCode,
  IconCodexSun,
  IconCodexX,
} from '../icons/codex'
import CodexSwitch from '../ui/CodexSwitch.vue'
import SidebarPrimaryNav from './SidebarPrimaryNav.vue'
import SidebarThreadTree, { type ThreadAction, type ThreadActionHandler, type ThreadReadStateHandler } from './SidebarThreadTree.vue'
import type { usePinnedThreads } from './pinnedThreadUtils'
import SettingsDiscardDialog from './SettingsDiscardDialog.vue'
import { useSettingsNavigationGuard } from './settingsNavigationGuard'

const AppsSettingsPanel = defineAsyncComponent(() => import('../content/AppsSettingsPanel.vue'))
const AutomationsPanel = defineAsyncComponent(() => import('../content/AutomationsPanel.vue'))
const ExecutionSettingsPanel = defineAsyncComponent(() => import('../content/ExecutionSettingsPanel.vue'))
const ExperimentalFeaturesPanel = defineAsyncComponent(() => import('../content/ExperimentalFeaturesPanel.vue'))
const McpServersPanel = defineAsyncComponent(() => import('../content/McpServersPanel.vue'))
const WebSearchSettings = defineAsyncComponent(() => import('../content/WebSearchSettings.vue'))

const props = defineProps<{
  isSidebarCollapsed: boolean
  groups: UiProjectGroup[]
  configuredProjectRoots: string[]
  projectRootRealPaths: Record<string, string | null>
  threadSortMode: ThreadSortMode
  projectDisplayNameById: Record<string, string>
  projectGitRepoByName: Record<string, boolean>
  projectCwdByName: Record<string, string>
  selectedThreadId: string
  getThreadReply: (threadId: string) => string
  pinnedThreads: ReturnType<typeof usePinnedThreads>
  ensureThreadSummaryLoaded: (id: string) => Promise<boolean>
  archiveThread: (id: string) => Promise<boolean>
  performThreadAction: ThreadActionHandler
  setThreadReadState?: ThreadReadStateHandler
  isHomeActive?: boolean
  isPluginsActive?: boolean
  automationThreadId: string
  automationCwd: string
  automationScope?: 'thread' | 'project'
  isSkillsActive?: boolean
  isLoadingThreads: boolean
  isThreadListFullyLoaded: boolean
  hasMoreThreadHistory: boolean
  isLoadingMoreThreadHistory: boolean
  searchQuery: string
  isSearchVisible: boolean
  searchMatchedThreadIds: string[] | null
  isSettingsOpen: boolean
  settingsHelp: ReturnType<typeof buildSettingsHelp>
  sendWithEnter: boolean
  inProgressSendMode: InProgressSendMode
  darkMode: DarkModePreference
  uiLanguage: UiLanguagePreference
  restoreLastChat: boolean
  showContextWindowUsage: boolean
  keepScreenAwake: boolean
  goalAutoRetryEnabled: boolean
  goalAutoRetryMaxAttempts: number
  screenWakeLockSupported: boolean
  screenWakeLockUnavailable: boolean
  uiLanguageOptions: Array<{ value: UiLanguage; label: string }>
  chatWidthLabel: string
  codeBlockScrollbarsEnabled: boolean
  textAnimationsEnabled: boolean
  dictationEnabled: boolean
  dictationClickToToggle: boolean
  dictationAutoSend: boolean
  dictationLanguage: string
  dictationLanguageOptions: Array<{ value: string; label: string }>
  isTelegramConfigOpen: boolean
  telegramBotTokenDraft: string
  telegramAllowedUserIdsDraft: string
  telegramConfigError: string
  isTelegramSaving: boolean
  telegramStatusText: string
  modelCatalogConfigText: string
  modelCatalogConfigPath: string
  modelCatalogConfigError: string
  modelCatalogOptions: UiModelOption[]
  isModelCatalogSaving: boolean
  isCodexCliRestartConfirming: boolean
  isRestartingCodexCli: boolean
  codexCliRestartMessage: string
  codexCliRestartError: string
  showThreadContextBadge: boolean
  threadContextBadgeState: string
  threadContextTooltip: string
  threadContextPrimaryText: string
  threadContextSecondaryText: string
  worktreeName: string
  appVersion: string
}>()

const emit = defineEmits<{
  'set-thread-sort-mode': [mode: ThreadSortMode]
  'reorder-projects': [names: string[]]
  'set-sidebar-collapsed': [value: boolean]
  'start-new-thread-toolbar': []
  'add-project': []
  'navigate-plugins': []
  'update:searchQuery': [value: string]
  'update:isSearchVisible': [value: boolean]
  'select-thread': [threadId: string]
  'start-new-thread': [projectName: string]
  'rename-project': [payload: { projectName: string; displayName: string }]
  'browse-project-files': [projectName: string]
  'request-project-git-status': [projectName: string]
  'create-project-worktree': [projectName: string]
  'fork-thread': [threadId: string]
  'manage-thread-automations': [payload: { threadId: string; cwd: string }]
  'manage-project-automations': [payload: { projectName: string; cwd: string }]
  'navigate-skills': []
  'hide-project': [projectName: string]
  'delete-project': [projectName: string]
  'load-more-thread-history': []
  'export-thread': [threadId: string]
  'copy-thread-markdown': [threadId: string]
  'refresh-thread-list': []
  'update:isSettingsOpen': [value: boolean]
  'toggle-send-with-enter': []
  'cycle-in-progress-send-mode': []
  'set-dark-mode': [mode: DarkModePreference]
  'set-ui-language': [value: UiLanguagePreference]
  'toggle-goal-auto-retry': []
  'set-goal-auto-retry-max-attempts': [value: number]
  'update:restoreLastChat': [value: boolean]
  'update:showContextWindowUsage': [value: boolean]
  'update:keepScreenAwake': [value: boolean]
  'cycle-chat-width': []
  'toggle-code-block-scrollbars': []
  'toggle-text-animations': []
  'toggle-dictation-enabled': []
  'toggle-dictation-click-to-toggle': []
  'toggle-dictation-auto-send': []
  'update:dictationLanguage': [value: string]
  'update:isTelegramConfigOpen': [value: boolean]
  'update:telegramBotTokenDraft': [value: string]
  'update:telegramAllowedUserIdsDraft': [value: string]
  'update:modelCatalogConfigText': [value: string]
  'save-model-catalog-config': []
  'restart-codex-cli': []
  'save-telegram-config': []
}>()

const { t } = useUiLanguage()
const activityPreference = 'codes.sidebar.activity.v1'
const isActivityView = ref(loadBoolPref(activityPreference, false))
const scrollable = ref<HTMLElement | null>(null)
let projectScrollTop = 0

function toggleActivityView(): void {
  isActivityView.value = !isActivityView.value
}

watch(isActivityView, async (active) => {
  saveBoolPref(activityPreference, active)
  if (active) projectScrollTop = scrollable.value?.scrollTop ?? 0
  await nextTick()
  if (scrollable.value) scrollable.value.scrollTop = active ? 0 : projectScrollTop
})

const sidebarSearchInputRef = ref<HTMLInputElement | null>(null)
const settingsPanelRef = ref<HTMLElement | null>(null)
const settingsButtonRef = ref<HTMLElement | null>(null)
const isModelCatalogOpen = ref(false)
const activeSettingsSection = ref('settings-general-section')
const settingsNavigation = useSettingsNavigationGuard()

const settingsQuery = ref('')
const goalRetryHelp = 'Retry goal requests that hit temporary errors before a final answer. Only goals started or resumed in this tab can continue automatically if blocked.'
const goalRetryKeywords = ['Goal auto retry', 'Maximum retry attempts', 'recoverable error', goalRetryHelp]
const settingsSections = [
  { id: 'settings-general-section', group: 'Application', label: 'General', icon: IconCodexSettingsCog, keywords: ['UI language', 'App language', 'Startup screen', 'Last opened chat', 'Show context usage', 'Keep screen awake while running', 'Permissions', 'Approval policy', 'Sandbox mode', ...goalRetryKeywords] },
  { id: 'settings-appearance-section', group: 'Application', label: 'Appearance', icon: IconCodexSun, keywords: ['Theme', 'Dark', 'Light', 'Chat width', 'Code block scrollbars', 'Text shimmer animations'] },
  { id: 'settings-configuration-section', group: 'Application', label: 'Configuration', icon: IconCodexShieldCode, keywords: ['Web search', 'Codex CLI', 'Restart Codex CLI'] },
  { id: 'settings-personalization-section', group: 'Application', label: 'Personalization', icon: IconCodexFace, keywords: ['Require ⌘ + enter to send', 'When busy, send as', 'Steer', 'Queue'] },
  { id: 'settings-voice-section', group: 'Application', label: 'Voice & input', icon: IconCodexKeyboard, keywords: ['Voice input', 'Dictation language'] },
  { id: 'settings-account-section', group: 'Data & privacy', label: 'Account', icon: IconCodexAvatar, keywords: ['Plan limits', 'Usage'] },
  { id: 'settings-integrations-section', group: 'Integrations', label: 'Apps and Telegram', icon: IconCodexAppWindow, keywords: ['Apps', 'Telegram'] },
  { id: 'settings-mcp-section', group: 'Integrations', label: 'MCP', icon: IconCodexMcp },
  { id: 'settings-model-section', group: 'Coding', label: 'Models', icon: IconCodexCodex, keywords: ['Model catalog'] },
  { id: 'settings-automations-section', group: 'Coding', label: 'Automations', icon: IconCodexClock },
  { id: 'settings-experimental-section', group: 'Coding', label: 'Experimental', icon: IconCodexFlask },
]
function matchingSetting(section: typeof settingsSections[number]): string | undefined {
  const query = settingsQuery.value.trim().toLowerCase()
  return [section.group, section.label, ...(section.keywords ?? [])]
    .find(name => name.toLowerCase().includes(query) || t(name).toLowerCase().includes(query))
}
const visibleSections = computed(() => settingsSections.filter(matchingSetting))
const modelCatalogVisibleOptions = computed(() => props.modelCatalogOptions.slice(0, 8))
const modelCatalogHiddenCount = computed(() => props.modelCatalogOptions.filter((option) => option.isHidden).length)
const modelCatalogStatusText = computed(() =>
  `${props.modelCatalogOptions.length} ${t('models')}${modelCatalogHiddenCount.value > 0 ? `, ${modelCatalogHiddenCount.value} ${t('hidden')}` : ''}`,
)

watch(() => props.isSettingsOpen, async (isOpen) => {
  if (!isOpen) settingsNavigation.cancel()
  await nextTick()
  if (isOpen) settingsPanelRef.value?.querySelector<HTMLInputElement>('.settings-search input')?.focus({ preventScroll: true })
  else {
    settingsQuery.value = ''
    settingsButtonRef.value?.focus()
  }
}, { immediate: props.isSettingsOpen })
watch(() => props.automationCwd.trim(), settingsNavigation.cancel, { flush: 'sync' })

function toggleSidebarSearch(): void {
  const nextValue = !props.isSearchVisible
  emit('update:isSearchVisible', nextValue)
  if (nextValue) {
    void nextTick(() => sidebarSearchInputRef.value?.focus())
  } else {
    emit('update:searchQuery', '')
  }
}

function clearSidebarSearch(): void {
  emit('update:searchQuery', '')
  sidebarSearchInputRef.value?.focus()
}

function onSidebarSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && !event.isComposing) {
    event.preventDefault()
    event.stopPropagation()
    emit('update:isSearchVisible', false)
    emit('update:searchQuery', '')
  }
}

function openAutomations(): void {
  emit('update:isSettingsOpen', true)
  scrollSettingsTo('settings-automations-section')
}

function selectFirstSection(event: KeyboardEvent): void {
  if (event.isComposing) return
  event.preventDefault()
  const section = visibleSections.value[0]
  if (section) scrollSettingsTo(section.id)
}

function onSettingsSearchEnter(event: KeyboardEvent): void {
  if (event.defaultPrevented || isImeComposingKeydown(event)) return
  selectFirstSection(event)
}

function onSettingsNavKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || isImeComposingKeydown(event)) return
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  event.preventDefault()
  const buttons = Array.from(settingsPanelRef.value?.querySelectorAll<HTMLButtonElement>('.settings-workspace-nav-item') ?? [])
  if (buttons.length === 0) return
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const next = event.key === 'ArrowDown' ? index + 1 : index < 0 ? buttons.length - 1 : index - 1
  buttons[(next + buttons.length) % buttons.length]?.focus()
}

function scrollSettingsTo(sectionId: string): void {
  if (!settingsSections.some(section => section.id === sectionId)) return
  if (activeSettingsSection.value === sectionId) { showSettingsSection(sectionId); return }
  settingsNavigation.request(() => showSettingsSection(sectionId))
}

function requestSettingsClose(): void {
  if (props.isSettingsOpen) settingsNavigation.request(() => emit('update:isSettingsOpen', false))
}

function showSettingsSection(sectionId: string): void {
  activeSettingsSection.value = sectionId
  void nextTick(() => {
    const section = document.getElementById(sectionId)
    settingsPanelRef.value?.querySelector('[aria-current="location"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const entry = settingsSections.find(item => item.id === sectionId)
    const match = entry && matchingSetting(entry)
    if (match && goalRetryKeywords.includes(match)) {
      const retrySwitch = section?.querySelector<HTMLElement>('#goal-auto-retry-switch')
      retrySwitch?.scrollIntoView({ block: 'center' })
      retrySwitch?.focus({ preventScroll: true })
      return
    }
    settingsPanelRef.value?.querySelector('.settings-workspace-content')?.scrollTo(0, 0)
    section?.querySelector<HTMLElement>('.settings-section-heading')?.focus({ preventScroll: true })
  })
}

function focusSettingsSearch(): void {
  void nextTick(() => settingsPanelRef.value?.querySelector<HTMLInputElement>('.settings-search input')?.focus())
}

const threadTreeRef = ref<InstanceType<typeof SidebarThreadTree> | null>(null)

function openThreadActionDialog(action: ThreadAction, threadId: string, title: string): void {
  threadTreeRef.value?.openThreadActionDialog(action, threadId, title)
}

defineExpose({ scrollSettingsTo, focusSettingsSearch, requestSettingsClose, openThreadActionDialog, toggleActivityView })

function onSettingsPanelKeydown(event: KeyboardEvent): void {
  if (event.defaultPrevented || isImeComposingKeydown(event)) return
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey
    && !event.getModifierState('AltGraph') && event.key.toLowerCase() === 'f') {
    event.preventDefault()
    event.stopPropagation()
    const input = settingsPanelRef.value?.querySelector<HTMLInputElement>('.settings-search input')
    input?.focus({ preventScroll: true })
    input?.select()
    return
  }
  if (event.key === 'Escape') {
    if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    event.stopPropagation()
    if (settingsQuery.value) {
      settingsQuery.value = ''
      return
    }
    requestSettingsClose()
    return
  }
  if (event.key !== 'Tab') return
  const panel = settingsPanelRef.value
  if (!panel) return
  const focusable = Array.from(panel.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
    .filter(element => element.getAttribute('aria-hidden') !== 'true' && element.getClientRects().length > 0)
  if (focusable.length === 0) {
    event.preventDefault()
    panel.focus()
    return
  }
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  const active = document.activeElement
  if (event.shiftKey && (active === first || active === panel || !panel.contains(active))) {
    event.preventDefault()
    last?.focus()
  } else if (!event.shiftKey && (active === last || !panel.contains(active))) {
    event.preventDefault()
    first?.focus()
  }
}

</script>

<style scoped>
@reference "tailwindcss";

.sidebar-root {
  @apply h-full flex flex-col select-none transition-colors;
  background-color: transparent;
}

.sidebar-root input,
.sidebar-root textarea {
  @apply select-text;
}

.sidebar-scrollable,
.sidebar-settings-area {
  padding-inline: 5px 17px;
}

.sidebar-nav-sticky,
.is-activity-view .sidebar-scrollable {
  padding-inline: 11px 20px;
}

@media (max-width: 767px) {
  .sidebar-nav-sticky,
  .is-activity-view .sidebar-scrollable {
    padding-inline-end: 11px;
  }

  .sidebar-scrollable,
  .sidebar-settings-area {
    padding-inline-end: 5px;
  }
}

.sidebar-nav-sticky {
  @apply relative z-10 flex shrink-0 flex-col gap-2 pb-[13px];
}

.sidebar-scrollable {
  @apply flex min-h-0 flex-1 flex-col overflow-y-auto pb-4;
  background-color: transparent;
}

@media (min-width: 768px) and (pointer: fine) {
  .sidebar-scrollable {
    /* Keep the scrollbar clear of the sidebar resize handle. */
    margin-inline-end: 8px;
    padding-inline-end: 0;
    scrollbar-gutter: stable;
    scrollbar-width: thin;
  }
  .is-activity-view .sidebar-scrollable { padding-inline-end: 2px; }
}

@media (pointer: fine) and (prefers-contrast: no-preference) and (forced-colors: none) {
  :is(.sidebar-scrollable, .settings-nav-items, .settings-workspace-content) {
    scrollbar-color: var(--codex-border) transparent;
  }
  :is(.sidebar-scrollable, .settings-nav-items, .settings-workspace-content):is(:hover, :active, :focus-within) {
    scrollbar-color: var(--codex-border-heavy) transparent;
  }
}

@media (prefers-contrast: more), (forced-colors: active) {
  :is(.sidebar-scrollable, .settings-nav-items, .settings-workspace-content) { scrollbar-color: CanvasText Canvas; }
}

.sidebar-search-bar {
  @apply flex items-center gap-1.5 mx-2 px-2 py-1 rounded-md border border-zinc-200 bg-white transition-colors focus-within:border-zinc-400;
}

.sidebar-search-bar-icon {
  @apply w-3.5 h-3.5 text-zinc-400 shrink-0;
}

.sidebar-search-input {
  @apply flex-1 min-w-0 bg-transparent text-sm text-zinc-800 placeholder-zinc-400 outline-none border-none p-0;
}

.sidebar-search-clear {
  @apply w-4 h-4 rounded text-zinc-400 flex items-center justify-center transition hover:text-zinc-600;
}

.sidebar-search-clear-icon {
  @apply w-3.5 h-3.5;
}

.sidebar-settings-area {
  @apply shrink-0 pt-2 pb-1.5;
  background-color: transparent;
}

.sidebar-settings-button {
  @apply flex h-8 items-center gap-2 w-full rounded-[10px] border-0 bg-transparent px-2 text-sm transition cursor-pointer;
  color: var(--codex-activity-text);
}

.sidebar-settings-button:hover {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.sidebar-settings-icon {
  @apply size-4;
}

.settings-modal-layer {
  @apply fixed inset-0 z-[100] grid place-items-center p-6;
  background: rgb(0 0 0 / 36%);
}

.settings-workspace {
  @apply relative overflow-hidden outline-none;
  width: min(1040px, calc(100vw - 48px));
  height: min(720px, calc(100dvh - 48px));
  border-radius: 22px;
  background: var(--codex-surface-under);
  box-shadow: 0 0 0 1px var(--codex-border), 0 20px 64px rgb(0 0 0 / 24%);
  color: var(--codex-text);
  --codex-switch-checked-bg: var(--accent-blue-icon, #0084ff);
  --codex-switch-checked-thumb-bg: white;
  --codex-switch-thumb-bg: white;
}

.settings-workspace-back {
  @apply flex h-8 shrink-0 items-center gap-2 rounded-[10px] bg-transparent px-2 text-left text-sm transition;
  color: var(--codex-text);
}

.settings-workspace-back:hover,
.settings-workspace-nav-item:hover {
  background: var(--codex-control-hover);
}

.settings-workspace-back svg,
.settings-workspace-nav-item svg,
.settings-search svg {
  @apply size-[18px] shrink-0;
}

.settings-workspace-body {
  display: grid;
  height: 100%;
  grid-template-columns: clamp(216px, 22vw, 248px) minmax(0, 1fr);
}

.settings-workspace-nav {
  @apply flex min-h-0 flex-col gap-3 px-2.5 py-3;
  background: var(--codex-surface-under);
}

.settings-nav-group {
  @apply m-0 px-2 pb-1.5 pt-5 text-[13px];
  color: var(--codex-muted-text);
}

.settings-nav-group:first-child { padding-top: 0; }

.settings-search {
  @apply flex h-9 shrink-0 items-center gap-2 rounded-full border px-3;
  color: var(--codex-muted-text);
  border-color: var(--codex-border-heavy);
}

.settings-search input {
  @apply min-w-0 flex-1 bg-transparent text-sm outline-none;
  color: var(--codex-text);
}

.settings-search input::placeholder,
.settings-search-empty {
  color: var(--codex-muted-text);
}

.settings-search-empty {
  @apply px-2 py-1.5 text-sm;
}

.settings-nav-items {
  @apply flex min-h-0 flex-col gap-px overflow-y-auto pb-4;
  scrollbar-width: thin;
}

.settings-workspace-nav-item {
  @apply flex h-9 w-full shrink-0 items-center gap-2 rounded-[10px] border-0 bg-transparent px-2.5 text-left text-sm font-normal transition;
  white-space: nowrap;
  color: var(--codex-text);
}

.settings-workspace-nav-item.is-active { background: var(--codex-control-hover); }
.settings-workspace-nav-item:focus-visible,
.settings-workspace-back:focus-visible,
.settings-search:focus-within {
  outline: 2px solid var(--codex-focus-ring);
  outline-offset: -2px;
}

.settings-workspace-content {
  @apply m-2 min-h-0 min-w-0 overflow-y-auto overscroll-contain pb-8;
  padding-inline: clamp(20px, 4.3vw, 48px);
  border-radius: 18px;
  background: var(--codex-surface);
  scrollbar-width: thin;
}

.sidebar-settings-panel {
  @apply min-w-0;
  max-width: 800px;
  margin: 0 auto;
}

.settings-section-heading {
  @apply m-0 pb-2 pt-7 text-2xl font-normal leading-tight tracking-tight outline-none;
  color: var(--codex-text);
}

.settings-section-description {
  @apply m-0 mb-10 text-sm;
  color: var(--codex-muted-text);
}

.settings-group-label {
  @apply mb-0 mt-8 pb-4 text-sm font-medium;
}

.settings-group-label + .sidebar-settings-row,
.sidebar-settings-panel :deep(.execution-settings-field) {
  border-top: 1px solid var(--codex-border);
}

.sidebar-settings-panel :deep(.execution-settings-panel),
.sidebar-settings-panel :deep(.web-search-settings) {
  @apply border-0 p-0;
}

.sidebar-settings-panel :deep(.execution-settings-header h3) {
  @apply text-sm font-medium;
}

.sidebar-settings-panel :deep(.execution-settings-fields) {
  @apply gap-0;
}

.sidebar-settings-panel :deep(.execution-settings-field) {
  @apply py-3.5 text-sm;
}

.sidebar-settings-panel :deep(.execution-settings-field strong) {
  display: block;
  margin-bottom: 4px;
  font-weight: var(--codex-ui-font-weight);
}

.sidebar-settings-panel :deep(.execution-settings-field span) {
  display: block;
}

.sidebar-settings-panel :deep(.execution-settings-field small) {
  @apply text-[13px] leading-5;
}

.sidebar-settings-label small {
  @apply block text-[13px] leading-5;
  color: var(--codex-muted-text);
}

.sidebar-settings-panel :deep(.execution-settings-field select) {
  @apply h-[30px] min-w-0 shrink-0 rounded-[10px] py-0 text-[13px];
  field-sizing: content;
  background-color: var(--codex-panel-surface);
}

.sidebar-settings-panel :deep(.web-search-settings) {
  @apply mb-5 mt-6;
}

.sidebar-settings-panel :deep(.web-search-settings-header p) {
  @apply mx-0;
}

.sidebar-settings-panel :deep(.web-search-settings-field) {
  @apply text-sm;
}

.settings-workspace-content .sidebar-settings-model-catalog {
  @apply border-0 p-0;
}

.settings-workspace-content .sidebar-settings-codex-cli {
  @apply border-0 px-0 py-4;
}

.settings-workspace-content .sidebar-settings-row {
  @apply gap-4 px-0 py-3.5;
}

@media (max-width: 680px) {
  .settings-modal-layer { @apply place-items-stretch p-0; }

  .settings-workspace {
    @apply h-dvh w-full rounded-none shadow-none;
    border-radius: 0;
  }

  .settings-workspace-body {
    @apply flex flex-col;
  }

  .settings-workspace-nav {
    @apply grid shrink-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2 px-3 pt-3;
  }

  .settings-nav-group { display: none; }
  .settings-search input { font-size: 16px; }
  .settings-nav-items {
    @apply col-span-2 flex-row overflow-x-auto overflow-y-hidden pb-1;
    scrollbar-width: none;
  }
  .settings-workspace-nav-item {
    @apply w-auto whitespace-nowrap px-3 py-1.5;
  }
  .settings-workspace-nav-item svg { display: none; }
  .settings-workspace-content {
    @apply mx-0 mb-0 flex-1 rounded-none px-4;
    border-radius: 0;
  }
  .settings-section-heading { @apply pt-5; }
  .settings-section-description { @apply mb-5; }
  .settings-workspace-content .sidebar-settings-row { @apply gap-2; }
  .settings-workspace-content .sidebar-settings-language-select { max-width: 45%; }
}

.sidebar-settings-row {
  @apply flex w-full items-center justify-between border-0 bg-transparent text-sm transition;
  color: var(--codex-text);
}

button.sidebar-settings-row:hover {
  background-color: var(--codex-control-hover);
}

.sidebar-settings-row--select {
  @apply cursor-default items-center gap-2;
}

.sidebar-settings-row--switch {
  @apply cursor-default;
}

.sidebar-settings-language-dropdown {
  @apply min-w-0 max-w-52;
}

.sidebar-settings-language-dropdown :deep(.composer-dropdown-trigger) {
  @apply h-auto rounded-md border px-2 py-1 text-xs;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-control-bg);
  color: var(--codex-text);
}

.sidebar-settings-language-dropdown :deep(.composer-dropdown-value) {
  @apply max-w-32;
}

.sidebar-settings-row + .sidebar-settings-row {
  @apply border-t;
  border-color: var(--codex-border);
}

.sidebar-settings-telegram-panel {
  @apply border-t px-3 py-3;
  border-color: var(--codex-border);
  background-color: var(--codex-surface);
}

.sidebar-settings-field {
  @apply flex flex-col gap-1.5;
}

.sidebar-settings-field + .sidebar-settings-field {
  @apply mt-3;
}

.sidebar-settings-field-label {
  @apply text-xs font-medium;
  color: var(--codex-text);
}

.sidebar-settings-input,
.sidebar-settings-textarea {
  @apply w-full rounded-md border px-2.5 py-2 text-sm outline-none transition;
  color-scheme: light dark;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-control-bg);
  color: var(--codex-text);
}

.sidebar-settings-input:focus,
.sidebar-settings-textarea:focus {
  border-color: var(--codex-border-heavy);
  box-shadow: 0 0 0 2px var(--codex-focus-ring);
}

.sidebar-settings-textarea {
  @apply min-h-20 resize-y font-mono text-xs;
}

.sidebar-settings-field-help {
  @apply mt-2 text-xs leading-5;
  color: var(--codex-muted-text);
}

.sidebar-settings-telegram-error {
  @apply mt-2 rounded-md bg-rose-50 px-2.5 py-2 text-xs text-zinc-700;
}

.sidebar-settings-telegram-actions {
  @apply mt-3 flex items-center justify-end;
}

.sidebar-settings-model-catalog {
  @apply border-t px-3 py-3;
  border-color: var(--codex-border);
  background-color: var(--codex-surface);
}

.sidebar-settings-model-catalog-toggle {
  @apply mb-0 w-full border-0 bg-transparent p-0 text-left cursor-pointer;
}

.sidebar-settings-model-catalog-panel {
  @apply mt-3;
}

.sidebar-settings-model-catalog-textarea {
  @apply min-h-36;
}

.sidebar-settings-model-catalog-path {
  @apply mt-2 truncate text-[11px];
  color: var(--codex-muted-text);
}

.sidebar-settings-model-catalog-actions {
  @apply mt-3 flex items-center justify-end;
}

.sidebar-settings-model-catalog-preview {
  @apply mt-3 flex flex-col gap-1.5;
}

.sidebar-settings-model-catalog-item {
  @apply min-w-0 rounded-md border px-2 py-1.5;
  border-color: var(--codex-border);
  background-color: var(--codex-panel-surface);
}

.sidebar-settings-model-catalog-item.is-hidden {
  @apply opacity-75;
  border-color: var(--codex-border);
  background-color: var(--codex-subtle-surface);
}

.sidebar-settings-codex-cli {
  @apply border-t px-3 py-3;
  border-color: var(--codex-border);
  background-color: var(--codex-surface);
}

.sidebar-settings-codex-cli-restart {
  @apply shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition disabled:cursor-default disabled:opacity-60;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-control-bg);
  color: var(--codex-text);
}

.sidebar-settings-codex-cli-restart:hover {
  background-color: var(--codex-control-hover);
}

.sidebar-settings-codex-cli-restart.is-confirming {
  @apply border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100;
}

.sidebar-settings-codex-cli-message {
  @apply rounded-md px-2.5 py-2 text-xs leading-5 text-zinc-700;
}

.sidebar-settings-codex-cli-message[data-state='success'] {
  background-color: var(--codex-success-bg);
  color: var(--codex-success-fg);
}

.sidebar-settings-codex-cli-message[data-state='warning'] {
  @apply bg-amber-50 text-amber-800;
}

.sidebar-settings-codex-cli-message[data-state='error'] {
  @apply bg-rose-50 text-zinc-700;
}

.sidebar-settings-model-catalog-label {
  @apply block truncate text-xs font-medium;
  color: var(--codex-text);
}

.sidebar-settings-model-catalog-meta,
.sidebar-settings-model-catalog-more {
  @apply block truncate text-[11px];
  color: var(--codex-muted-text);
}

.sidebar-settings-telegram-save {
  @apply rounded-full border px-3 py-1.5 text-xs font-medium transition disabled:cursor-default disabled:opacity-60;
  border-color: var(--codex-border-heavy);
  background-color: var(--codex-control-bg);
  color: var(--codex-text);
}

.sidebar-settings-telegram-save:hover {
  background-color: var(--codex-control-hover);
}

.settings-group-header {
  @apply mb-4 flex items-center justify-between gap-3;
}

.settings-group-main {
  @apply flex items-center gap-2;
}

.settings-group-disclosure {
  @apply text-[11px] leading-none;
}

.settings-group-title {
  @apply text-base font-semibold;
  color: var(--codex-text);
}

.sidebar-settings-label {
  @apply flex min-w-0 flex-col gap-1 text-left;
}

.sidebar-settings-value {
  @apply shrink-0 rounded-[10px] px-3 py-1.5 text-[13px];
  background-color: var(--codex-subtle-surface);
  color: var(--codex-muted-text);
}

.sidebar-settings-language-select {
  @apply h-[30px] min-w-0 max-w-48 shrink-0 cursor-pointer rounded-[10px] border px-2 text-[13px] outline-none transition-colors;
  field-sizing: content;
  border-color: var(--codex-border);
  background-color: var(--codex-panel-surface);
  color: var(--codex-text);
}

.sidebar-settings-language-select:focus {
  border-color: var(--codex-border-heavy);
  box-shadow: 0 0 0 2px var(--codex-focus-ring);
}

.sidebar-settings-language-select option {
  background-color: var(--codex-popover-surface);
  color: var(--codex-text);
}

.sidebar-settings-language-select:disabled {
  @apply cursor-default opacity-50;
}

.sidebar-settings-context-row {
  @apply cursor-default border-t;
  border-color: var(--codex-border);
}

.sidebar-settings-context-value {
  @apply text-xs font-semibold text-right;
  color: var(--codex-text);
}

.sidebar-settings-context-value[data-state='ok'] {
  color: var(--codex-success-fg);
}

.sidebar-settings-context-value[data-state='warning'] {
  @apply text-amber-700;
}

.sidebar-settings-context-value[data-state='danger'] {
  @apply text-zinc-700;
}

.sidebar-settings-context-meta {
  @apply block text-[11px] font-normal;
  color: var(--codex-muted-text);
}

.sidebar-settings-build-label {
  @apply border-t py-3 text-xs;
  border-color: var(--codex-border);
  color: var(--codex-muted-text);
}
</style>
