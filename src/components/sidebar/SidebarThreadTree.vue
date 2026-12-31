<template>
  <section
    ref="tree"
    class="thread-tree-root"
    data-context-menu-surface="sidebar-tree"
    tabindex="-1"
    :class="{ 'chats-first': showChatsFirst, 'activity-view': isActivityView }"
    @contextmenu="openSidebarBackgroundMenu"
    @keydown="openSidebarBackgroundMenu"
  >
    <div v-if="copyActionError" class="sidebar-context-error" role="alert">
      <span>{{ copyActionError }}</span>
      <button type="button" :aria-label="t('Close')" @click="copyActionError = ''">
        <IconCodexX aria-hidden="true" />
      </button>
    </div>
    <form v-if="sectionEditor?.mode === 'create'" class="thread-section-editor thread-section-create-editor" :aria-label="t('Create section')" @submit.prevent="saveThreadSectionEditor">
      <p v-if="sectionEditor.threadTitle" class="thread-section-editor-label">{{ t('Move “{title}” to a new section', { title: sectionEditor.threadTitle }) }}</p>
      <input
        ref="sectionCreateInputRef"
        v-model="sectionNameDraft"
        class="thread-section-input"
        type="text"
        maxlength="80"
        :aria-label="t('Section name')"
        :placeholder="t('Section name')"
        :disabled="sectionActionBusy || Boolean(sectionEditor.createdSectionId)"
        @keydown.esc.stop.prevent="cancelThreadSectionEditor"
      />
      <button class="thread-section-editor-action is-primary" type="submit" :disabled="sectionActionBusy || !sectionNameDraft.trim()">{{ t(sectionEditor.createdSectionId ? 'Retry move' : 'Save') }}</button>
      <button class="thread-section-editor-action" type="button" :disabled="sectionActionBusy" @click="cancelThreadSectionEditor">{{ t('Cancel') }}</button>
    </form>
    <p v-if="sectionActionError" class="thread-section-error thread-section-operation-error" role="alert">{{ sectionActionError }}</p>
    <template v-if="isActivityView">
      <section
        v-for="(section, index) in activityGroups"
        :key="index === 0 ? 'first' : section.label"
        class="activity-section"
        :data-group="section.label"
        :aria-label="t(section.label)"
      >
        <div class="sidebar-section-heading">
          <h2 class="activity-section-title">{{ t(section.label) }}</h2>
          <div
            v-if="index === 0"
            :ref="element => organizeMenuWrapRef = element as HTMLElement | null"
            class="organize-menu-wrap"
            @keydown.esc="onOrganizeMenuEscape"
          >
            <button
              :ref="element => organizeTriggerRef = element as HTMLButtonElement | null"
              type="button"
              class="sidebar-section-action activity-view-options"
              aria-haspopup="menu"
              :aria-expanded="isOrganizeMenuOpen"
              :aria-label="t('Activity view options')"
              @click="toggleOrganizeMenu"
              @keydown.down.prevent="toggleOrganizeMenu"
            >
              <SidebarNavIcon name="organize" class="thread-icon" />
            </button>
            <OverlayTransition kind="menu" inline>
              <div
                v-if="isOrganizeMenuOpen"
                :ref="element => organizePanelRef = element as HTMLElement | null"
                class="organize-menu-panel activity-options-menu"
                :style="organizeMenuStyle"
                role="menu"
                :aria-label="t('Activity view options')"
                @keydown="onActivityOptionsKeydown"
              >
                <button class="organize-menu-item" type="button" role="menuitemcheckbox" :aria-checked="showActivityPriority" @click="showActivityPriority = !showActivityPriority">
                  {{ t('Priority section') }}
                  <IconCodexCheckMd v-if="showActivityPriority" />
                </button>
                <button class="organize-menu-item" type="button" role="menuitemcheckbox" :aria-checked="showActivityPinned" @click="showActivityPinned = !showActivityPinned">
                  {{ t('Pinned section') }}
                  <IconCodexCheckMd v-if="showActivityPinned" />
                </button>
              </div>
            </OverlayTransition>
          </div>
        </div>
        <p v-if="!section.threads.length" class="activity-empty">
          {{ activityEmptyText }}
        </p>
        <SidebarThreadList v-else
          activity
          :threads="section.threads"
          v-bind="rowProps"
          @select="emit('select', $event)"
          @pin="onTogglePinFromMenu"
          @archive="openArchiveThreadDialog"
          @menu="onThreadRowContextMenu"
        />
      </section>
    </template>

    <section v-if="!isActivityView && visiblePinnedThreads.length > 0" class="pinned-section">
      <button
        type="button"
        class="sidebar-section-title"
        :aria-expanded="isPinnedSectionExpanded"
        @click="togglePinnedSection"
      >
        {{ t('Pinned') }}
        <SidebarNavIcon name="chevron" class="thread-icon" />
      </button>

      <SidebarThreadList v-if="isPinnedSectionExpanded"
        :threads="visiblePinnedThreads"
        v-bind="rowProps"
        @select="emit('select', $event)"
        @pin="onTogglePinFromMenu"
        @archive="openArchiveThreadDialog"
        @menu="onThreadRowContextMenu"
      />
    </section>

    <section v-if="!isActivityView && !isChronologicalView" class="thread-sections-section">
      <div class="sidebar-section-heading">
        <h2 class="sidebar-section-title thread-sections-heading">{{ t('Sections') }}</h2>
        <button
          class="sidebar-section-action"
          type="button"
          :aria-label="t('Create section')"
          :data-tooltip="t('Create section')"
          :disabled="sectionLoading || sectionActionBusy"
          @click="startCreateThreadSection"
        >
          <IconCodexPlus class="thread-icon" />
        </button>
      </div>
      <div v-if="sectionLoading && !threadSectionState.sections.length" class="thread-tree-loading">{{ t('Loading...') }}</div>
      <div v-else-if="sectionLoadError" class="thread-section-load-error" role="alert">
        <span>{{ sectionLoadError }}</span>
        <button type="button" @click="loadThreadSections">{{ t('Retry') }}</button>
      </div>
      <div v-else-if="!threadSectionDisplayGroups.length && !sectionEditor" class="thread-section-empty">
        {{ t(isSearchActive ? 'No sections match this search.' : 'No sections yet.') }}
      </div>
      <article v-for="group in threadSectionDisplayGroups" :key="group.section.id" class="thread-section-group">
        <div
          class="thread-section-row"
          :data-menu-open="sectionMenu?.sectionId === group.section.id"
          @contextmenu="openThreadSectionMenu($event, group.section.id)"
          @keydown="openThreadSectionMenu($event, group.section.id)"
        >
          <button
            class="thread-section-toggle"
            type="button"
            :aria-expanded="!isThreadSectionCollapsed(group.section.id)"
            @click="toggleThreadSection(group.section.id)"
          >
            <SidebarNavIcon name="chevron" class="thread-icon thread-section-chevron" :data-collapsed="isThreadSectionCollapsed(group.section.id)" />
            <IconCodexFolders class="thread-icon thread-section-icon" aria-hidden="true" />
            <span class="thread-section-title">{{ group.section.name }}</span>
            <span v-if="isThreadListFullyLoaded" class="thread-section-count">{{ group.threads.length }}</span>
          </button>
          <button
            class="thread-section-menu-trigger"
            type="button"
            aria-haspopup="menu"
            :aria-expanded="sectionMenu?.sectionId === group.section.id"
            :aria-label="t('Section actions for {name}', { name: group.section.name })"
            :data-tooltip="t('Section actions')"
            @click="openThreadSectionMenu($event, group.section.id)"
          >
            <IconCodexThreeDots class="thread-icon" />
          </button>
        </div>
        <form v-if="sectionEditor?.mode === 'rename' && sectionEditor.sectionId === group.section.id" class="thread-section-editor" @submit.prevent="saveThreadSectionEditor">
          <input
            :ref="setSectionRenameInputRef"
            v-model="sectionNameDraft"
            class="thread-section-input"
            type="text"
            maxlength="80"
            :aria-label="t('Section name')"
            :disabled="sectionActionBusy"
            @keydown.esc.stop.prevent="cancelThreadSectionEditor"
          />
          <button class="thread-section-editor-action is-primary" type="submit" :disabled="sectionActionBusy || !sectionNameDraft.trim()">{{ t('Save') }}</button>
          <button class="thread-section-editor-action" type="button" :disabled="sectionActionBusy" @click="cancelThreadSectionEditor">{{ t('Cancel') }}</button>
        </form>
        <SidebarThreadList v-if="!isThreadSectionCollapsed(group.section.id) && !(sectionEditor?.mode === 'rename' && sectionEditor.sectionId === group.section.id)" class="thread-section-list"
          :threads="group.threads"
          v-bind="rowProps"
          @select="emit('select', $event)"
          @pin="onTogglePinFromMenu"
          @archive="openArchiveThreadDialog"
          @menu="onThreadRowContextMenu"
        >
          <li v-if="!group.threads.length" class="thread-section-empty-row">
            <span v-if="isThreadListFullyLoaded">{{ t('No conversations in this section.') }}</span>
            <template v-else>
              <span>{{ t('No loaded conversations in this section.') }}</span>
              <button type="button" :disabled="isLoadingMoreThreadHistory" @click="emit('load-more-thread-history')">{{ isLoadingMoreThreadHistory ? t('Loading...') : t('Load more') }}</button>
            </template>
          </li>
        </SidebarThreadList>
      </article>
    </section>

    <section v-if="!isActivityView && !isChronologicalView" class="projects-section">
      <div class="sidebar-section-heading">
        <button
          class="sidebar-section-title"
          type="button"
          :aria-expanded="isProjectsSectionExpanded"
          @click="toggleProjectsSection"
        >
          {{ t('Projects') }}
          <SidebarNavIcon name="chevron" class="thread-icon" />
        </button>
        <button
          class="sidebar-section-action"
          type="button"
          :aria-label="t('Add project')"
          :data-tooltip="t('Add project')"
          @click="$emit('add-project')"
        >
          <IconCodexPlus class="thread-icon" />
        </button>
      </div>
      <template v-if="isProjectsSectionExpanded">
        <p v-if="isLoading && !groups.length" class="thread-tree-loading">{{ t('Loading threads...') }}</p>
        <p v-else-if="!filteredGroups.length" class="thread-tree-no-results">
          {{ isSearchActive ? t('No matching projects') : t('No projects') }}
        </p>

        <div v-else ref="groupsContainerRef" class="thread-tree-groups" :style="groupsContainerStyle">
          <article
            v-for="group in filteredGroups"
            :key="group.projectName"
            :ref="(el) => setProjectGroupRef(group.projectName, el)"
            class="project-group"
            :data-project-name="group.projectName"
            :data-expanded="!isCollapsed(group.projectName)"
            :data-dragging="isDraggingProject(group.projectName)"
            :style="projectGroupStyle(group.projectName)"
          >
            <div
              class="project-row"
              :data-menu-open="isProjectMenuOpen(group.projectName)"
              @contextmenu="openProjectContextMenu($event, group.projectName)"
              @keydown="openProjectContextMenu($event, group.projectName)"
            >
              <button
                type="button"
                class="project-header-row project-main-button"
                :aria-expanded="!isCollapsed(group.projectName)"
                :data-tooltip="isProjectMenuOpen(group.projectName) ? undefined : getProjectTooltipTitle(group.projectName)"
                :data-dragging-handle="isDraggingProject(group.projectName)"
                @mousedown="onProjectHandleMouseDown($event, group.projectName)"
                @click="onProjectHeaderClick(group.projectName)"
              >
                <span class="project-icon-stack" aria-hidden="true">
                  <IconFolder v-if="isCollapsed(group.projectName)" stroke="1.6" />
                  <IconFolderOpen v-else stroke="1.6" />
                </span>
                <span class="project-title">
                  {{ getProjectDisplayName(group.projectName) }}
                </span>
                <IconPinFilled v-if="projectPinRanks.has(group.projectName)" class="project-pin-icon" aria-hidden="true" />
              </button>
              <div class="project-hover-controls">
                <button
                  class="project-menu-trigger"
                  type="button"
                  aria-haspopup="menu"
                  :aria-expanded="isProjectMenuOpen(group.projectName)"
                  :aria-label="t('Project actions for {name}', { name: getProjectDisplayName(group.projectName) })"
                  :data-tooltip="isProjectMenuOpen(group.projectName) ? undefined : t('Project actions')"
                  @click="openProjectContextMenu($event, group.projectName)"
                >
                  <IconCodexThreeDots class="thread-icon" />
                </button>
                <button
                  class="thread-start-button"
                  type="button"
                  :aria-label="getNewThreadButtonAriaLabel(group.projectName)"
                  :data-tooltip="getNewThreadButtonAriaLabel(group.projectName)"
                  @click="onStartNewThread(group.projectName)"
                >
                  <SidebarNavIcon name="compose" class="thread-icon" />
                </button>
              </div>
            </div>

            <SidebarThreadList v-if="hasThreads(group)"
              project
              :threads="visibleThreads(group)"
              v-bind="rowProps"
              @select="emit('select', $event)"
              @pin="onTogglePinFromMenu"
              @archive="openArchiveThreadDialog"
              @menu="onThreadRowContextMenu"
            />

            <SidebarMenuRow v-if="hasHiddenThreads(group)" class="thread-show-more-row">
              <template #left>
                <span class="thread-show-more-spacer" />
              </template>
              <button class="thread-show-more-button" type="button" @click="toggleProjectExpansion(group.projectName)">
                {{ isExpanded(group.projectName) ? t('Show less') : t('Show more') }}
              </button>
            </SidebarMenuRow>
          </article>
        </div>
      </template>
    </section>

    <section v-if="!isActivityView" class="chats-section">
      <div class="sidebar-section-heading">
        <button
          class="sidebar-section-title"
          type="button"
          :aria-expanded="isChatsSectionExpanded"
          :data-tooltip="isChatsSectionExpanded ? t('Collapse recents') : t('Expand recents')"
          @click="toggleChatsSection"
        >
          {{ t('Recents') }}
          <SidebarNavIcon name="chevron" class="thread-icon" />
        </button>
        <div ref="organizeMenuWrapRef" class="organize-menu-wrap" @keydown.esc="onOrganizeMenuEscape">
          <button
            ref="organizeTriggerRef"
            class="sidebar-section-action organize-menu-trigger"
            type="button"
            :aria-expanded="isOrganizeMenuOpen"
            :aria-label="t('Organize threads')"
            :data-tooltip="isOrganizeMenuOpen ? undefined : t('Organize threads')"
            @click="toggleOrganizeMenu"
          >
            <SidebarNavIcon name="organize" class="thread-icon" />
          </button>
          <OverlayTransition kind="menu" inline>
            <div
              v-if="isOrganizeMenuOpen"
              ref="organizePanelRef"
              class="organize-menu-panel"
              :style="organizeMenuStyle"
              @click="closeOrganizeMenu"
            >
              <p class="organize-menu-title">{{ t('Sort by') }}</p>
              <button
                v-for="mode in sortOptions"
                :key="mode.value"
                class="organize-menu-item"
                type="button"
                :aria-pressed="chatSortMode === mode.value"
                @click="setChatSortMode(mode.value)"
              >
                {{ t(mode.label) }}
                <IconCodexCheckMd v-if="chatSortMode === mode.value" />
              </button>
              <div class="organize-menu-separator" />
              <p class="organize-menu-title">{{ t('Organize') }}</p>
              <button
                v-for="mode in viewOptions"
                :key="mode.value"
                class="organize-menu-item"
                type="button"
                :aria-pressed="threadViewMode === mode.value"
                @click="setThreadViewMode(mode.value)"
              >
                {{ t(mode.label) }}
                <IconCodexCheckMd v-if="threadViewMode === mode.value" />
              </button>
              <template v-if="!isChronologicalView">
                <button class="organize-menu-item" type="button" :aria-pressed="showProjectsInRecents" @click="showProjectsInRecents = !showProjectsInRecents">
                  {{ t('Show project chats') }}
                  <IconCodexCheckMd v-if="showProjectsInRecents" />
                </button>
                <button class="organize-menu-item" type="button" :aria-pressed="showChatsFirst" @click="toggleShowChatsFirst">
                  {{ t('Chats first') }}
                  <IconCodexCheckMd v-if="showChatsFirst" />
                </button>
              </template>
              <div class="organize-menu-separator" />
              <button class="organize-menu-item" type="button" @click="openArchivedThreadsDialog">{{ t('Archived') }}</button>
            </div>
          </OverlayTransition>
        </div>
        <button
          class="sidebar-section-action"
          type="button"
          :aria-label="t('New chat')"
          :data-tooltip="t('New chat')"
          @click="$emit('start-new-chat')"
        >
          <SidebarNavIcon name="compose" class="thread-icon" />
        </button>
      </div>
      <p v-if="isChatsSectionExpanded && !chatThreads.length" class="thread-tree-no-results">
        {{ isLoading ? t('Loading threads...') : isSearchActive ? t('No matching threads') : t('No chats') }}
      </p>
      <SidebarThreadList v-else-if="isChatsSectionExpanded" class="thread-list-global"
        :threads="visibleChatThreads"
        v-bind="rowProps"
        @select="emit('select', $event)"
        @pin="onTogglePinFromMenu"
        @archive="openArchiveThreadDialog"
        @menu="onThreadRowContextMenu"
      />

      <SidebarMenuRow v-if="isChatsSectionExpanded && hasHiddenChatThreads" class="thread-show-more-row">
        <template #left>
          <span class="thread-show-more-spacer" />
        </template>
        <button class="thread-show-more-button" type="button" @click="toggleChatsListExpansion">
          {{ isChatsListExpanded ? t('Show less') : t('Show more') }}
        </button>
      </SidebarMenuRow>
    </section>

    <div v-if="hasMoreThreadHistory && !isSearchActive" class="thread-history-more">
      <span class="thread-history-more-text">{{ t('More history is available.') }}</span>
      <button
        class="thread-history-more-button"
        type="button"
        :disabled="isLoadingMoreThreadHistory"
        @click="loadMoreHistory"
      >
        {{ isLoadingMoreThreadHistory ? t('Loading...') : t('Load more') }}
      </button>
    </div>

    <SidebarProjectMenu
      v-if="projectMenu"
      :key="projectMenu.projectName"
      :anchor="projectMenu.anchor"
      :pinned="projectPinRanks.has(projectMenu.projectName)"
      :archive-disabled="isThreadListFullyLoaded && !projectHasChats"
      :path-available="Boolean(projectCwdByName[projectMenu.projectName]?.trim())"
      @select="onProjectMenuSelect"
      @close="closeProjectMenu"
    />
    <SidebarProjectActions
      ref="projectActions"
      :groups="sidebarGroups.actionGroups"
      :project-display-name-by-id="projectDisplayNameById"
      :project-git-repo-by-name="projectGitRepoByName"
      :project-cwd-by-name="projectCwdByName"
      :archive-thread="archiveThread"
      :is-thread-list-fully-loaded="isThreadListFullyLoaded"
      :has-more-thread-history="hasMoreThreadHistory"
      :is-loading-more-thread-history="isLoadingMoreThreadHistory"
      @load-more-thread-history="emit('load-more-thread-history')"
      @request-project-git-status="emit('request-project-git-status', $event)"
      @rename-project="emit('rename-project', $event)"
      @browse-project-files="emit('browse-project-files', $event)"
      @create-project-worktree="emit('create-project-worktree', $event)"
      @manage-project-automations="emit('manage-project-automations', $event)"
      @delete-project="emit('delete-project', $event)"
    />

    <ContextActionMenu
      v-if="sidebarBackgroundMenu"
      :anchor="sidebarBackgroundMenu"
      :items="sidebarBackgroundMenuItems"
      :aria-label="t('Sidebar actions')"
      @select="onSidebarBackgroundMenuSelect"
      @close="sidebarBackgroundMenu = null"
    />

    <ContextActionMenu
      v-if="threadMenu && menuThread"
      :key="threadMenu.threadId"
      :anchor="threadMenu.anchor"
      :items="threadMenuItems"
      :aria-label="t('Thread actions')"
      @select="onThreadMenuSelect"
      @close="closeThreadMenu"
    />

    <ContextActionMenu
      v-if="sectionMenu"
      :key="sectionMenu.sectionId"
      :anchor="sectionMenu.anchor"
      :items="threadSectionMenuItems"
      :aria-label="t('Section actions')"
      @select="onThreadSectionMenuSelect"
      @close="sectionMenu = null"
    />

    <OverlayTransition kind="dialog">
      <dialog
        v-if="sectionDeleteTarget"
        ref="sectionDeleteDialogRef"
        class="rename-thread-panel section-delete-panel"
        aria-modal="true"
        aria-labelledby="section-delete-title"
        :aria-busy="sectionDeleteBusy"
        @keydown.esc.stop.prevent="closeThreadSectionDelete"
        @cancel.prevent="closeThreadSectionDelete"
      >
        <h3 id="section-delete-title" class="rename-thread-title">{{ t('Delete section?') }}</h3>
        <p class="rename-thread-subtitle">{{ t('Delete the section “{name}”? Conversations remain available in history.', { name: sectionDeleteTarget.name }) }}</p>
        <p v-if="sectionDeleteError" class="thread-dialog-error" role="alert">{{ sectionDeleteError }}</p>
        <div class="rename-thread-actions">
          <button class="rename-thread-button" type="button" :disabled="sectionDeleteBusy" @click="closeThreadSectionDelete">{{ t('Cancel') }}</button>
          <button class="rename-thread-button rename-thread-button-danger" type="button" :disabled="sectionDeleteBusy" @click="confirmDeleteThreadSection">
            {{ sectionDeleteBusy ? t('Deleting…') : t('Delete section') }}
          </button>
        </div>
      </dialog>
    </OverlayTransition>

    <OverlayTransition kind="dialog">
      <dialog
        v-if="threadDialog"
        ref="dialogRef"
        class="rename-thread-panel"
        :class="{ 'archived-thread-panel': threadDialog.action === 'archived' }"
        aria-modal="true"
        aria-labelledby="thread-dialog-title"
        :aria-busy="threadDialog.busy || (threadDialog.action === 'archived' && threadDialog.loading)"
        @keydown.esc.stop.prevent="onThreadDialogEscape"
        @cancel.prevent="closeThreadDialog"
        @click.self="onThreadDialogBackdrop"
      >
        <template v-if="threadDialog.action === 'archived'">
          <div class="archived-thread-header">
            <h3 id="thread-dialog-title" class="rename-thread-title">{{ t('Archived threads') }}</h3>
            <button class="rename-thread-button" type="button" :disabled="threadDialog.busy" @click="closeThreadDialog">{{ t('Close') }}</button>
          </div>
          <ul v-if="threadDialog.threads.length" class="archived-thread-list">
            <li
              v-for="(thread, index) in threadDialog.threads"
              :key="thread.id"
              class="archived-thread-row"
              @contextmenu="openArchivedThreadMenu($event, thread)"
              @keydown="openArchivedThreadMenu($event, thread)"
            >
              <span class="archived-thread-name" :data-tooltip="thread.title">{{ thread.title }}</span>
              <button
                class="rename-thread-button rename-thread-button-primary"
                type="button"
                :disabled="threadDialog.busy || threadDialog.loading"
                @click="restoreArchivedThread(thread, index)"
              >{{ t('Restore') }}</button>
            </li>
          </ul>
          <p v-else-if="!threadDialog.loading && !threadDialog.loadError" class="rename-thread-subtitle">{{ t('No archived threads') }}</p>
          <p v-if="threadDialog.loading" class="rename-thread-subtitle" role="status">{{ t('Loading threads...') }}</p>
          <template v-else>
            <p v-if="threadDialog.loadError" class="thread-dialog-error" role="alert">{{ t(threadDialog.loadError) }}</p>
            <button
              v-if="threadDialog.loadError || threadDialog.cursor"
              class="rename-thread-button archived-thread-more"
              type="button"
              :disabled="threadDialog.busy"
              @click="loadArchivedThreads"
            >
              {{ t(threadDialog.loadError ? 'Retry' : 'Load more') }}
            </button>
          </template>
        </template>
        <template v-else>
          <h3 id="thread-dialog-title" class="rename-thread-title">{{ t(threadActionLabels[threadDialog.action].heading) }}</h3>
          <p class="rename-thread-subtitle">{{ t(threadActionLabels[threadDialog.action].description, { title: threadDialog.title }) }}</p>
          <input
            v-if="threadDialog.action === 'rename'"
            ref="renameThreadInputRef"
            v-model="threadDialog.title"
            class="rename-thread-input"
            type="text"
            :aria-label="t('Thread title')"
            :placeholder="t('Add title...')"
            :readonly="threadDialog.busy"
            @keydown="onRenameThreadInputKeydown"
          />
        </template>
        <p v-if="threadDialog.error" class="thread-dialog-error" role="alert">{{ t(threadDialog.error) }}</p>
        <div v-if="threadDialog.action !== 'archived'" class="rename-thread-actions">
          <button class="rename-thread-button" type="button" :disabled="threadDialog.busy" @click="closeThreadDialog">{{ t('Cancel') }}</button>
          <button
            class="rename-thread-button"
            :class="threadDialog.action === 'rename' ? 'rename-thread-button-primary' : 'rename-thread-button-danger'"
            type="button"
            :disabled="threadDialog.busy || (threadDialog.action === 'rename' && !threadDialog.title.trim())"
            @click="submitThreadAction"
          >{{ t(threadActionLabels[threadDialog.action].confirm) }}</button>
        </div>
      </dialog>
    </OverlayTransition>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, ref, shallowRef, watch } from 'vue'
import type { ComponentPublicInstance } from 'vue'
import { autoUpdate, flip, offset, shift, size, useFloating } from '@floating-ui/vue'
import { loadBoolPref, saveBoolPref } from '../../app/preferences'
import { IconFolder, IconFolderOpen, IconPin, IconPinFilled } from '@tabler/icons-vue'
import ContextActionMenu from '../common/ContextActionMenu.vue'
import type { ContextMenuAnchor, ContextMenuItem } from '../common/contextActionMenu'
import SidebarNavIcon from './SidebarNavIcon.vue'
import { getArchivedThreadGroupsPage, unarchiveThread } from '../../api/codexGateway'
import type { UiProjectGroup, UiThread } from '../../types/codex'
import { subscribeCodexNotifications } from '../../api/codexGateway'
import {
  createThreadSection,
  deleteThreadSection,
  listThreadSections,
  moveThreadToSection,
  updateThreadSection,
  type ThreadSection,
} from '../../api/threadSections'
import {
  applyThreadSectionChanged,
  emptyThreadSectionState,
  removeThreadSection,
  replaceThreadSections,
  sectionIdForThread,
  type ThreadSectionState,
} from '../../api/threadSectionState'
import { loadedThreadSectionGroups } from './threadSectionsSidebar'
import { createThreadPreviewReader } from '../../api/threadPreview'
import {
  IconCodexArchive,
  IconCodexBranch,
  IconCodexCheckCircle,
  IconCodexCheckMd,
  IconCodexClock,
  IconCodexCopy,
  IconCodexDownload,
  IconCodexFolder,
  IconCodexFolders,
  IconCodexLinkExternal,
  IconCodexPencil,
  IconCodexPlus,
  IconCodexThreeDots,
  IconCodexTrash,
  IconCodexUndo,
  IconCodexUnselectedCircle,
  IconCodexX,
} from '../icons/codex'
import { useUiLanguage } from '../../composables/useUiLanguage'
import OverlayTransition from '../ui/OverlayTransition.vue'
import { projectTitles, type ProjectRootPaths, type ThreadSortMode } from '../../utils/threadOrder'
import { createSidebarProjectProjection, createThreadOrderProjection, createThreadPreviewProjection, retainThreadGroups, retainThreadRows } from './sidebarThreadProjection'
import { createSidebarThreadVisibilityProjection } from './sidebarThreadVisibility'
import { isImeComposingKeydown, shouldHandleEnterKeydown } from '../../utils/keyboard'
import SidebarMenuRow from './SidebarMenuRow.vue'
import SidebarProjectActions from './SidebarProjectActions.vue'
import SidebarProjectMenu, { type ProjectMenuAction } from './SidebarProjectMenu.vue'
import { sidebarBackgroundMenuAnchor, sidebarMenuAnchor, threadContextLink } from './sidebarContextMenu'
import { copyText } from '../content/threadConversationContext'
import SidebarThreadList from './SidebarThreadList.vue'
import { useSidebarViewport } from './useSidebarViewport'
import type { usePinnedThreads } from './pinnedThreadUtils'
import { activitySections } from './sidebarActivity'

export type ThreadAction = 'rename' | 'archive' | 'delete'
export type ThreadActionHandler = (action: ThreadAction, threadId: string, title: string) => Promise<void>
type ThreadReadAction = { operation: 'read' | 'unread'; revision: string }
export type ThreadReadStateHandler = (threadId: string, operation: ThreadReadAction['operation'], expectedRevision: string) => Promise<void>

const props = defineProps<{
  isActivityView: boolean
  groups: UiProjectGroup[]
  configuredProjectRoots: string[]
  projectRootRealPaths: ProjectRootPaths
  threadSortMode: ThreadSortMode
  projectDisplayNameById: Record<string, string>
  projectGitRepoByName: Record<string, boolean>
  projectCwdByName: Record<string, string>
  selectedThreadId: string
  pinnedThreads: ReturnType<typeof usePinnedThreads>
  ensureThreadSummaryLoaded: (id: string) => Promise<boolean>
  archiveThread: (threadId: string) => Promise<boolean>
  performThreadAction: ThreadActionHandler
  setThreadReadState?: ThreadReadStateHandler
  getThreadReply: (threadId: string) => string
  isLoading: boolean
  isThreadListFullyLoaded: boolean
  hasMoreThreadHistory: boolean
  isLoadingMoreThreadHistory: boolean
  searchQuery: string
  searchMatchedThreadIds: string[] | null
}>()

const { t } = useUiLanguage()
const readPreview = createThreadPreviewReader()

const emit = defineEmits<{
  'set-thread-sort-mode': [mode: ThreadSortMode]
  'reorder-projects': [names: string[]]
  select: [threadId: string]
  'start-new-thread': [projectName: string]
  'browse-project-files': [projectName: string]
  'request-project-git-status': [projectName: string]
  'create-project-worktree': [projectName: string]
  'rename-project': [payload: { projectName: string; displayName: string }]
  'hide-project': [projectName: string]
  'delete-project': [projectName: string]
  'load-more-thread-history': []
  'export-thread': [threadId: string]
  'copy-thread-markdown': [threadId: string]
  'fork-thread': [threadId: string]
  'manage-thread-automations': [payload: { threadId: string; cwd: string }]
  'manage-project-automations': [payload: { projectName: string; cwd: string }]
  'start-new-chat': []
  'add-project': []
  'refresh-thread-list': []
}>()

type PendingProjectDrag = {
  projectName: string
  fromIndex: number
  startClientX: number
  startClientY: number
  pointerOffsetY: number
  groupLeft: number
  groupWidth: number
  groupHeight: number
  groupOuterHeight: number
}

type ActiveProjectDrag = {
  projectName: string
  fromIndex: number
  pointerOffsetY: number
  groupLeft: number
  groupWidth: number
  groupHeight: number
  groupOuterHeight: number
  ghostTop: number
  dropTargetIndex: number | null
}

type DragPointerSample = {
  clientX: number
  clientY: number
}

const DRAG_START_THRESHOLD_PX = 4
const PROJECT_GROUP_EXPANDED_GAP_PX = 6
const SECTION_EXPANSION_STORAGE_KEY = 'codex-web-local.sidebar-section-expansion.v1'
const CHATS_FIRST_STORAGE_KEY = 'codex-web-local.sidebar-chats-first.v1'
const INCLUDE_PROJECTS_STORAGE_KEY = 'sidebar-keep-projects-in-recent-v1'
const PINNED_PROJECTS_STORAGE_KEY = 'codes.sidebar.pinned-projects.v1'
const expandedProjects = ref<Record<string, boolean>>({})
const collapsedProjects = ref<Record<string, boolean>>({})
const collapsedSearchProjects = ref<Record<string, boolean>>({})
const isPinnedSectionExpanded = ref(true)
const isProjectsSectionExpanded = ref(true)
const isChatsSectionExpanded = ref(true)
const isChatsListExpanded = ref(false)
const showChatsFirst = ref(loadBooleanStorage(CHATS_FIRST_STORAGE_KEY, false))
const chatSortMode = computed(() => props.threadSortMode)
const showProjectsInRecents = ref(loadBooleanStorage(INCLUDE_PROJECTS_STORAGE_KEY, false))
const pinnedThreadIds = computed(() => props.pinnedThreads.ids.value)
const pinnedProjects = ref(loadPinnedProjects())
const projectPinRanks = computed(() => new Map(pinnedProjects.value.map((name, index) => [name, index])))
const projectMenu = shallowRef<{ projectName: string; anchor: ContextMenuAnchor } | null>(null)
const copyActionError = ref('')
const projectActions = ref<InstanceType<typeof SidebarProjectActions> | null>(null)
const threadMenu = shallowRef<{
  threadId: string
  anchor: ContextMenuAnchor
  archived: boolean
  readAction?: ThreadReadAction
} | null>(null)
const sidebarBackgroundMenu = shallowRef<ContextMenuAnchor | null>(null)
const threadActionLabels = {
  rename: { heading: 'Rename thread', description: 'Make it short and recognizable.', confirm: 'Save' },
  archive: {
    heading: 'Archive thread?',
    description: 'This will archive the thread "{title}". You can find it later in archived threads.',
    confirm: 'Archive',
  },
  delete: {
    heading: 'Delete thread?',
    description: 'This will permanently delete the thread "{title}" from disk. It cannot be restored in Codex CLI.',
    confirm: 'Delete',
  },
}
type ThreadDialog = { busy: boolean; error: string } & (
  | { action: ThreadAction; threadId: string; title: string }
  | { action: 'archived'; threads: UiThread[]; seen: Set<string>; cursor: string | null; loading: boolean; loadError: string }
)
const threadDialog = ref<ThreadDialog | null>(null)
const dialogRef = ref<HTMLDialogElement | null>(null)
const renameThreadInputRef = ref<HTMLInputElement | null>(null)
let dialogTrigger: { element: HTMLElement; threadId?: string } | null = null
const groupsContainerRef = ref<HTMLElement | null>(null)
const pendingProjectDrag = ref<PendingProjectDrag | null>(null)
const activeProjectDrag = ref<ActiveProjectDrag | null>(null)
let pendingDragPointerSample: DragPointerSample | null = null
let dragPointerRafId: number | null = null
const suppressNextProjectToggleId = ref('')
const measuredHeightByProject = ref<Record<string, number>>({})
const projectGroupElementByName = new Map<string, HTMLElement>()
const projectNameByElement = new WeakMap<HTMLElement, string>()
const organizeMenuWrapRef = ref<HTMLElement | null>(null)
const organizeTriggerRef = ref<HTMLButtonElement | null>(null)
const organizePanelRef = ref<HTMLElement | null>(null)
const { floatingStyles: organizeMenuStyle } = useFloating(organizeTriggerRef, organizePanelRef, {
  strategy: 'fixed',
  placement: 'bottom-end',
  whileElementsMounted: autoUpdate,
  middleware: [
    offset(4),
    flip({ padding: 6 }),
    shift({ padding: 6 }),
    size({ padding: 6, apply({ availableHeight, elements }) {
      elements.floating.style.maxHeight = Math.max(0, availableHeight) + 'px'
    } }),
  ],
})
const sortOptions = [{ value: 'updated', label: 'Updated' }, { value: 'created', label: 'Created date' }] as const
const viewOptions = [{ value: 'project', label: 'By project' }, { value: 'chronological', label: 'Chronological list' }] as const
const isOrganizeMenuOpen = ref(false)
const THREAD_VIEW_MODE_STORAGE_KEY = 'codex-web-local.thread-view-mode.v1'
const threadViewMode = ref<'project' | 'chronological'>(loadThreadViewMode())
const projectGroupResizeObserver =
  typeof window !== 'undefined'
    ? new ResizeObserver((entries) => {
        for (const entry of entries) {
          const element = entry.target as HTMLElement
          const projectName = projectNameByElement.get(element)
          if (!projectName) continue
          const height = entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height
          const previous = measuredHeightByProject.value[projectName] ?? 0
          if (height > 0 && Math.abs(height - previous) >= 0.5) measuredHeightByProject.value[projectName] = height
        }
      })
    : null
const COLLAPSED_STORAGE_KEY = 'codex-web-local.collapsed-projects.v1'

function loadPinnedProjects(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(PINNED_PROJECTS_STORAGE_KEY) || '[]')
    if (!Array.isArray(saved)) return []
    return [...new Set(saved.filter((name): name is string => typeof name === 'string' && name !== ''))]
  } catch {
    return []
  }
}

function loadCollapsedState(): Record<string, boolean> {
  if (typeof window === 'undefined') return {}

  try {
    const raw = window.localStorage.getItem(COLLAPSED_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, boolean>
  } catch {
    return {}
  }
}

function loadThreadViewMode(): 'project' | 'chronological' {
  if (typeof window === 'undefined') return 'project'

  const raw = window.localStorage.getItem(THREAD_VIEW_MODE_STORAGE_KEY)
  return raw === 'chronological' ? 'chronological' : 'project'
}

function loadBooleanStorage(key: string, fallback: boolean): boolean {
  if (typeof window === 'undefined') return fallback
  const raw = window.localStorage.getItem(key)
  if (raw === 'true') return true
  if (raw === 'false') return false
  return fallback
}

collapsedProjects.value = loadCollapsedState()

function loadSectionExpansionState(): void {
  if (typeof window === 'undefined') return

  try {
    const parsed = JSON.parse(window.localStorage.getItem(SECTION_EXPANSION_STORAGE_KEY) || '{}') as {
      pinned?: unknown
      projects?: unknown
      chats?: unknown
    }
    if (typeof parsed.pinned === 'boolean') isPinnedSectionExpanded.value = parsed.pinned
    if (typeof parsed.projects === 'boolean') isProjectsSectionExpanded.value = parsed.projects
    if (typeof parsed.chats === 'boolean') isChatsSectionExpanded.value = parsed.chats
  } catch {
    // Keep default expanded state when saved state is invalid.
  }
}

function persistSectionExpansionState(): void {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(
    SECTION_EXPANSION_STORAGE_KEY,
    JSON.stringify({
      pinned: isPinnedSectionExpanded.value,
      projects: isProjectsSectionExpanded.value,
      chats: isChatsSectionExpanded.value,
    }),
  )
}

loadSectionExpansionState()

watch(pinnedProjects, (value) => {
  window.localStorage.setItem(PINNED_PROJECTS_STORAGE_KEY, JSON.stringify(value))
})

watch(
  collapsedProjects,
  (value) => {
    if (typeof window === 'undefined') return
    window.localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(value))
  },
  { deep: true },
)

watch(threadViewMode, (value) => {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(THREAD_VIEW_MODE_STORAGE_KEY, value)
})

watch(showChatsFirst, (value) => {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(CHATS_FIRST_STORAGE_KEY, String(value))
})

watch(showProjectsInRecents, (value) => {
  if (typeof window === 'undefined') return
  window.localStorage.setItem(INCLUDE_PROJECTS_STORAGE_KEY, String(value))
})

watch([isPinnedSectionExpanded, isProjectsSectionExpanded, isChatsSectionExpanded], persistSectionExpansionState)

const normalizedSearchQuery = computed(() => props.searchQuery.trim().toLowerCase())
watch(normalizedSearchQuery, () => { collapsedSearchProjects.value = {} })

const isSearchActive = computed(() => normalizedSearchQuery.value.length > 0)
const projectCollapseState = computed(() => isSearchActive.value ? collapsedSearchProjects.value : collapsedProjects.value)
const matchedThreadIdSet = computed(() => {
  if (!props.searchMatchedThreadIds) return null
  return new Set(props.searchMatchedThreadIds)
})
const pinnedThreadIdSet = computed(() => new Set(pinnedThreadIds.value))
const { tree, observeList } = useSidebarViewport()
const projectThreadOrder = createThreadOrderProjection()
const projectSidebarGroups = createSidebarProjectProjection()
const projectThreadPreview = createThreadPreviewProjection()
const rowProps = computed(() => ({
  observeList,
  windowShortLists: props.groups.reduce((sum, group) => sum + group.threads.length, 0) > 120,
  selectedThreadId: props.selectedThreadId,
  pinnedIds: pinnedThreadIdSet.value,
  menu: threadMenu.value,
  projectDisplayNameById: props.projectDisplayNameById,
  getThreadReply: props.getThreadReply,
  readPreview,
}))
const orderedThreads = computed<UiThread[]>(() =>
  projectThreadOrder(props.groups, chatSortMode.value),
)

function threadMatchesSearch(thread: UiThread): boolean {
  if (!isSearchActive.value || matchedThreadIdSet.value?.has(thread.id)) return true
  const q = normalizedSearchQuery.value
  return thread.title.toLowerCase().includes(q) || thread.preview.toLowerCase().includes(q)
}

function isVisibleConversation(thread: UiThread): boolean {
  return !pinnedThreadIdSet.value.has(thread.id) && (isSearchActive.value ? threadMatchesSearch(thread) : !thread.parentThreadId)
}

const sidebarGroups = computed(() =>
  projectSidebarGroups(props.groups, props.configuredProjectRoots, props.projectRootRealPaths, chatSortMode.value),
)
const configuredGroups = computed(() => sidebarGroups.value.projects)
type SectionGroup = ReturnType<typeof loadedThreadSectionGroups>[number]
function retainSectionGroups(previous: SectionGroup[] | undefined, next: SectionGroup[]): SectionGroup[] {
  const byId = new Map(previous?.map(group => [group.section.id, group]))
  const groups = next.map(group => {
    const old = byId.get(group.section.id)
    const threads = retainThreadRows(old?.threads, group.threads)
    return old && old.section === group.section && old.threads === threads ? old : { section: group.section, threads }
  })
  return previous?.length === groups.length && groups.every((group, index) => group === previous[index]) ? previous : groups
}
const loadedSectionGroups = computed<SectionGroup[]>((previous) => retainSectionGroups(previous, threadSectionState.value.sections.length
  ? loadedThreadSectionGroups(threadSectionState.value, orderedThreads.value, pinnedThreadIdSet.value)
  : []))
const threadSectionDisplayGroups = computed<SectionGroup[]>((previous) => {
  if (!isSearchActive.value) return loadedSectionGroups.value
  return retainSectionGroups(previous, loadedSectionGroups.value
    .map(group => ({ section: group.section, threads: group.threads.filter(threadMatchesSearch) }))
    .filter(group => group.threads.length > 0))
})
const sectionedThreadIdSet = computed<Set<string>>((previous) => {
  const ids = new Set(loadedSectionGroups.value.flatMap(group => group.threads.map(thread => thread.id)))
  return previous?.size === ids.size && [...ids].every(id => previous.has(id)) ? previous : ids
})
const projectThreadVisibility = createSidebarThreadVisibilityProjection(thread =>
  isVisibleConversation(thread) && !sectionedThreadIdSet.value.has(thread.id),
)
const filteredGroups = computed<UiProjectGroup[]>((previous) => {
  const groups = configuredGroups.value.flatMap((group) => {
    const threads = projectThreadVisibility(group)
    return threads.length || !isSearchActive.value ? [{ ...group, threads }] : []
  })
  const ranks = projectPinRanks.value
  groups.sort((first, second) => (ranks.get(first.projectName) ?? ranks.size) - (ranks.get(second.projectName) ?? ranks.size))
  return retainThreadGroups(previous, groups)
})

const isChronologicalView = computed(() => threadViewMode.value === 'chronological')
const globalThreads = computed<UiThread[]>((previous) => retainThreadRows(previous, orderedThreads.value.filter(isVisibleConversation)))

const chatThreads = computed<UiThread[]>((previous) => {
  if (isChronologicalView.value) return globalThreads.value
  // Search shows each hit once. A collapsed project still needs a place
  // for its matches; outside search, respect the user's Recents preference.
  const searching = isSearchActive.value
  const registered = new Set<string>()
  if (searching ? isProjectsSectionExpanded.value : !showProjectsInRecents.value) {
    for (const group of searching ? filteredGroups.value : configuredGroups.value) {
      if (searching && isCollapsed(group.projectName)) continue
      for (const thread of group.threads) registered.add(thread.id)
    }
  }
  return retainThreadRows(previous, globalThreads.value.filter((thread) => !registered.has(thread.id) && !sectionedThreadIdSet.value.has(thread.id)))
})

const visibleChatThreads = computed(() => {
  return projectThreadPreview(chatThreads.value, { collapsed: false, expanded: isChatsListExpanded.value || isChronologicalView.value, searching: isSearchActive.value })
})

const hasHiddenChatThreads = computed(() => {
  if (isChronologicalView.value || isSearchActive.value) return false
  return chatThreads.value.length > 10
})

const threadById = computed(() => {
  const map = new Map<string, UiThread>()

  for (const group of props.groups) {
    for (const thread of group.threads) {
      map.set(thread.id, thread)
    }
  }

  return map
})

function threadReadAction(thread: UiThread | undefined): ThreadReadAction | undefined {
  if (!props.setThreadReadState || !thread?.readState || thread.parentThreadId) return
  return { operation: thread.readState.firstUnread ? 'read' : 'unread', revision: thread.readState.revision }
}

const threadMenuItems = computed<ContextMenuItem[]>(() => {
  const thread = menuThread.value
  if (!thread) return []
  const copy: ContextMenuItem[] = [{
    id: 'copy',
    label: t('Copy'),
    icon: IconCodexCopy,
    dividerBefore: true,
    children: [
      ...threadMenu.value?.archived ? [] : [{ id: 'copy-markdown', label: t('Copy conversation as Markdown') }],
      ...thread.parentThreadId ? [] : [{ id: 'copy-link', label: t('Copy link') }],
      { id: 'copy-cwd', label: t('Copy working directory'), disabled: !thread.cwd?.trim() },
      { id: 'copy-id', label: t('Copy ID') },
    ],
  }]
  if (threadMenu.value?.archived) {
    const dialog = threadDialog.value
    const disabled = dialog?.action !== 'archived' || dialog.busy || dialog.loading
    return [{ id: 'restore', label: t('Restore'), icon: IconCodexUndo, disabled }, ...copy]
  }
  const pinned = isPinned(thread.id)
  const readAction = threadMenu.value?.readAction
  const currentSectionId = sectionIdForThread(threadSectionState.value, thread.id)
  const sectionActions: ContextMenuItem[] = !thread.parentThreadId
    ? [{
        id: 'move-to-section',
        label: t('Move to section'),
        icon: IconCodexFolder,
        disabled: sectionLoading.value || sectionActionBusy.value || sectionDeleteBusy.value,
        dividerBefore: true,
        children: [
          ...threadSectionState.value.sections.length ? [{
            id: 'remove-from-section',
            label: t('No section'),
            checked: !currentSectionId,
            disabled: !currentSectionId,
          }] : [],
          ...threadSectionState.value.sections.map((section, index) => ({
            id: 'move-to-section:' + section.id,
            label: section.name,
            checked: currentSectionId === section.id,
            disabled: currentSectionId === section.id,
            dividerBefore: index === 0,
          })),
          { id: 'create-section-and-move', label: t('New section…'), icon: IconCodexPlus, dividerBefore: threadSectionState.value.sections.length > 0 },
        ],
      }]
    : []
  return [
    ...thread.parentThreadId ? [] : [{ id: 'open-new-tab', label: t('Open in new tab'), icon: IconCodexLinkExternal }],
    ...owningProjectForThread(thread.id) ? [{ id: 'new-chat-in-project', label: t('New chat in this project'), icon: IconCodexPlus }] : [],
    { id: 'rename', label: t('Rename thread'), icon: IconCodexPencil, shortcut: 'R' },
    { id: 'pin', label: t(pinned ? 'Unpin thread' : 'Pin thread'), icon: pinned ? IconPinFilled : IconPin, shortcut: 'P' },
    ...readAction ? [{
      id: 'mark-' + readAction.operation,
      label: t(readAction.operation === 'read' ? 'Mark as read' : 'Mark as unread'),
      icon: readAction.operation === 'read' ? IconCodexCheckCircle : IconCodexUnselectedCircle,
      shortcut: 'U',
      disabled: thread.readStatePending,
    }] : [],
    { id: 'automations', label: t('Manage automations'), icon: IconCodexClock, dividerBefore: true },
    ...thread.parentThreadId ? [] : [{ id: 'fork', label: t('Create chat fork'), icon: IconCodexBranch }],
    { id: 'export', label: t('Export chat'), icon: IconCodexDownload },
    ...sectionActions,
    ...copy,
    { id: 'archive', label: t('Archive thread'), icon: IconCodexArchive, shortcut: 'A', dividerBefore: true },
    { id: 'delete', label: t('Delete thread'), icon: IconCodexTrash, danger: true },
  ]
})

watch([pinnedThreadIds, () => props.isLoading], ([ids, loading]) => {
  if (loading) return
  for (const id of ids) {
    if (!threadById.value.has(id)) void props.ensureThreadSummaryLoaded(id)
  }
}, { immediate: true })

const projectHasChats = computed(() => sidebarGroups.value.actionGroups
  .find(group => group.projectName === projectMenu.value?.projectName)?.threads.some(thread => !thread.parentThreadId))

const menuThread = computed(() => {
  const menu = threadMenu.value
  if (!menu) return null
  if (!menu.archived) {
    const thread = threadById.value.get(menu.threadId)
    const current = threadReadAction(thread)
    if (current?.revision !== menu.readAction?.revision || current?.operation !== menu.readAction?.operation) return null
    return thread
  }
  const dialog = threadDialog.value
  return dialog?.action === 'archived' ? dialog.threads.find(thread => thread.id === menu.threadId) : null
})

watch(menuThread, thread => {
  if (!thread) closeThreadMenu()
})

function rowThreadId(element: HTMLElement): string | undefined {
  return element.closest<HTMLElement>('.thread-row')?.dataset.threadId
}

function hasThreadMenuAnchor(): boolean {
  const menu = threadMenu.value
  return !!menu && menu.anchor.target.isConnected
    && (menu.archived || rowThreadId(menu.anchor.target) === menu.threadId)
}

// A rename or regroup can remove the row without removing the thread.
onUpdated(() => {
  if (threadMenu.value && !hasThreadMenuAnchor()) closeThreadMenu()
})

const visiblePinnedThreads = computed(() =>
  pinnedThreadIds.value
    .map((threadId) => threadById.value.get(threadId))
    .filter((thread): thread is UiThread => thread !== undefined)
    .filter(threadMatchesSearch),
)

const activityPriorityKey = 'codes.sidebar.activity.priority.v1'
const activityPinnedKey = 'codes.sidebar.activity.pinned.v1'
const showActivityPriority = ref(loadBoolPref(activityPriorityKey, true))
const showActivityPinned = ref(loadBoolPref(activityPinnedKey, false))
watch(showActivityPriority, value => saveBoolPref(activityPriorityKey, value))
watch(showActivityPinned, value => saveBoolPref(activityPinnedKey, value))
const activityDate = ref(new Date())
const threadSectionState = shallowRef<ThreadSectionState>(emptyThreadSectionState())
const sectionLoading = ref(false)
const sectionLoadError = ref('')
const sectionActionError = ref('')
const sectionActionBusy = ref(false)
const sectionEditor = ref<{ mode: 'create'; threadId?: string; threadTitle?: string; createdSectionId?: string } | { mode: 'rename'; sectionId: string } | null>(null)
const sectionNameDraft = ref('')
const sectionCreateInputRef = ref<HTMLInputElement | null>(null)
const sectionRenameInputRef = ref<HTMLInputElement | null>(null)
const sectionDeleteTarget = ref<ThreadSection | null>(null)
const sectionDeleteBusy = ref(false)
const sectionDeleteError = ref('')
const sectionDeleteDialogRef = ref<HTMLDialogElement | null>(null)
const sectionMenu = shallowRef<{ sectionId: string; anchor: ContextMenuAnchor } | null>(null)
const collapsedThreadSections = ref<Record<string, boolean>>({})
const sectionNotifiedThreadIds = new Set<string>()
let stopSectionNotificationStream: (() => void) | null = null
let sectionFocusListeners: AbortController | null = null
const threadSectionMenuItems = computed<ContextMenuItem[]>(() => [
  { id: 'toggle-section', label: t(sectionMenu.value && isThreadSectionCollapsed(sectionMenu.value.sectionId) ? 'Expand section' : 'Collapse section'), icon: IconCodexFolders },
  { id: 'create-section', label: t('Create section'), icon: IconCodexPlus, disabled: sectionLoading.value || sectionActionBusy.value || sectionDeleteBusy.value },
  { id: 'rename-section', label: t('Rename section'), icon: IconCodexPencil, dividerBefore: true, disabled: sectionActionBusy.value || sectionDeleteBusy.value },
  { id: 'delete-section', label: t('Delete section'), icon: IconCodexTrash, danger: true, dividerBefore: true, disabled: sectionActionBusy.value || sectionDeleteBusy.value },
])

watch(() => sectionMenu.value && threadSectionState.value.sections.some(section => section.id === sectionMenu.value?.sectionId), available => {
  if (available === false) sectionMenu.value = null
})

const sidebarBackgroundMenuItems = computed<ContextMenuItem[]>(() => [
  { id: 'new-chat', label: t('New chat'), icon: IconCodexPlus },
  { id: 'add-project', label: t('Add project'), icon: IconCodexFolder },
  { id: 'create-section', label: t('Create section'), icon: IconCodexFolders, disabled: sectionLoading.value || sectionActionBusy.value || sectionDeleteBusy.value },
  {
    id: 'sidebar-view', label: t('View'), dividerBefore: true,
    children: props.isActivityView
      ? [
          { id: 'show-activity-priority', label: t('Priority section'), checked: showActivityPriority.value },
          { id: 'show-activity-pinned', label: t('Pinned section'), checked: showActivityPinned.value },
        ]
      : [
          ...viewOptions.map(mode => ({ id: 'view:' + mode.value, label: t(mode.label), checked: threadViewMode.value === mode.value })),
          ...isChronologicalView.value ? [] : [
            { id: 'show-project-chats', label: t('Show project chats'), checked: showProjectsInRecents.value, dividerBefore: true },
            { id: 'chats-first', label: t('Chats first'), checked: showChatsFirst.value },
          ],
        ],
  },
  {
    id: 'sidebar-sort', label: t('Sort by'),
    children: sortOptions.map(mode => ({ id: 'sort:' + mode.value, label: t(mode.label), checked: chatSortMode.value === mode.value })),
  },
  ...props.isActivityView || isChronologicalView.value || !filteredGroups.value.length ? [] : [
    { id: 'expand-all-projects', label: t('Expand all projects'), icon: IconCodexFolders, dividerBefore: true, disabled: filteredGroups.value.every(group => !isCollapsed(group.projectName)) },
    { id: 'collapse-all-projects', label: t('Collapse all projects'), icon: IconCodexFolders, disabled: filteredGroups.value.every(group => isCollapsed(group.projectName)) },
  ],
  { id: 'archived', label: t('Archived'), icon: IconCodexArchive, dividerBefore: true },
])

function openSidebarBackgroundMenu(event: MouseEvent | KeyboardEvent): void {
  const anchor = sidebarBackgroundMenuAnchor(event)
  if (!anchor) return
  closeThreadMenu()
  closeProjectMenu()
  sectionMenu.value = null
  isOrganizeMenuOpen.value = false
  copyActionError.value = ''
  sidebarBackgroundMenu.value = anchor
}

function onSidebarBackgroundMenuSelect(action: string): void {
  if (!sidebarBackgroundMenu.value) return
  sidebarBackgroundMenu.value = null
  switch (action) {
    case 'new-chat': emit('start-new-chat'); return
    case 'add-project': emit('add-project'); return
    case 'create-section': void startCreateThreadSection(); return
    case 'view:project': setThreadViewMode('project'); return
    case 'view:chronological': setThreadViewMode('chronological'); return
    case 'sort:updated': setChatSortMode('updated'); return
    case 'sort:created': setChatSortMode('created'); return
    case 'show-project-chats': showProjectsInRecents.value = !showProjectsInRecents.value; return
    case 'chats-first': toggleShowChatsFirst(); return
    case 'show-activity-priority': showActivityPriority.value = !showActivityPriority.value; return
    case 'show-activity-pinned': showActivityPinned.value = !showActivityPinned.value; return
    case 'expand-all-projects':
      isProjectsSectionExpanded.value = true
      for (const group of filteredGroups.value) setProjectCollapsed(group.projectName, false)
      return
    case 'collapse-all-projects': collapseAllProjects(); return
    case 'archived': openArchivedThreadsDialog(); return
  }
}

function setSectionRenameInputRef(element: Element | ComponentPublicInstance | null): void {
  sectionRenameInputRef.value = element instanceof HTMLInputElement ? element : null
}

// Group snapshots are immutable. Reconcile only replaced groups, retaining
// assignments from live notifications even if an older page arrives later.
watch(() => props.groups, (groups, previous) => {
  const unchanged = new Set(previous)
  const current = threadSectionState.value.sectionIdByThreadId
  let next: Record<string, string> | undefined
  for (const group of groups) {
    if (unchanged.has(group)) continue
    for (const { id, sectionId } of group.threads) {
      if (sectionNotifiedThreadIds.has(id)) continue
      const assignment = sectionId?.trim() || undefined
      if ((next ?? current)[id] === assignment) continue
      next ??= { ...current }
      if (assignment) next[id] = assignment
      else delete next[id]
    }
  }
  if (next) threadSectionState.value = { ...threadSectionState.value, sectionIdByThreadId: next }
}, { immediate: true })

watch(sectionDeleteTarget, async target => {
  if (!target) return
  await nextTick()
  if (sectionDeleteTarget.value === target && !sectionDeleteDialogRef.value?.open) sectionDeleteDialogRef.value?.showModal()
})

onMounted(() => {
  stopSectionNotificationStream = subscribeCodexNotifications(notification => {
    if (notification.method !== 'thread/section/changed' || !notification.params || typeof notification.params !== 'object') return
    const params = notification.params as Record<string, unknown>
    if (typeof params.threadId !== 'string' || !(params.sectionId === null || typeof params.sectionId === 'string')) return
    const threadId = params.threadId.trim()
    if (!threadId || (typeof params.sectionId === 'string' && !params.sectionId.trim())) return
    sectionNotifiedThreadIds.add(threadId)
    threadSectionState.value = applyThreadSectionChanged(threadSectionState.value, {
      threadId,
      sectionId: params.sectionId,
    })
  })
  sectionFocusListeners = new AbortController()
  const refreshIfVisible = () => {
    if (document.visibilityState === 'visible') void loadThreadSections()
  }
  window.addEventListener('focus', refreshIfVisible, { signal: sectionFocusListeners.signal })
  document.addEventListener('visibilitychange', refreshIfVisible, { signal: sectionFocusListeners.signal })
  void loadThreadSections()
})

async function loadThreadSections(): Promise<void> {
  if (sectionLoading.value || sectionActionBusy.value || sectionDeleteBusy.value) return
  sectionLoading.value = true
  sectionLoadError.value = ''
  try {
    const sections = await listThreadSections()
    threadSectionState.value = replaceThreadSections(threadSectionState.value, sections)
    sectionLoadError.value = ''
  } catch (error) {
    sectionLoadError.value = error instanceof Error && error.message ? error.message : t('Failed to load sections')
  } finally {
    sectionLoading.value = false
  }
}

function isThreadSectionCollapsed(sectionId: string): boolean {
  return collapsedThreadSections.value[sectionId] === true
}

function toggleThreadSection(sectionId: string): void {
  collapsedThreadSections.value = {
    ...collapsedThreadSections.value,
    [sectionId]: !isThreadSectionCollapsed(sectionId),
  }
}

async function startCreateThreadSectionForThread(thread?: UiThread): Promise<void> {
  if (sectionLoading.value || sectionActionBusy.value || sectionDeleteBusy.value || (thread && thread.parentThreadId)) return
  closeThreadMenu()
  closeProjectMenu()
  sectionMenu.value = null
  sidebarBackgroundMenu.value = null
  sectionActionError.value = ''
  sectionNameDraft.value = ''
  sectionEditor.value = { mode: 'create', ...(thread ? { threadId: thread.id, threadTitle: thread.title } : {}) }
  await nextTick()
  sectionCreateInputRef.value?.focus({ preventScroll: true })
  sectionCreateInputRef.value?.scrollIntoView({ block: 'nearest' })
}

function startCreateThreadSection(): Promise<void> {
  return startCreateThreadSectionForThread()
}

async function startRenameThreadSection(sectionId: string): Promise<void> {
  const section = threadSectionState.value.sections.find(item => item.id === sectionId)
  if (!section || sectionActionBusy.value) return
  sectionActionError.value = ''
  sidebarBackgroundMenu.value = null
  sectionNameDraft.value = section.name
  sectionEditor.value = { mode: 'rename', sectionId }
  collapsedThreadSections.value = { ...collapsedThreadSections.value, [sectionId]: false }
  await nextTick()
  sectionRenameInputRef.value?.focus()
  sectionRenameInputRef.value?.select()
}

function cancelThreadSectionEditor(): void {
  if (sectionActionBusy.value) return
  sectionEditor.value = null
  sectionNameDraft.value = ''
  sectionActionError.value = ''
}

async function saveThreadSectionEditor(): Promise<void> {
  const editor = sectionEditor.value
  const name = sectionNameDraft.value.trim()
  if (!editor || !name || sectionActionBusy.value) return
  sectionActionBusy.value = true
  sectionActionError.value = ''
  try {
    if (editor.mode === 'create') {
      if (editor.threadId) {
        const target = threadById.value.get(editor.threadId)
        if (!target || target.parentThreadId) throw new Error(t('This conversation is no longer available.'))
      }
      let sectionId = editor.createdSectionId
      if (!sectionId) {
        const created = await createThreadSection(name)
        sectionId = created.id
        editor.createdSectionId = sectionId
        threadSectionState.value = replaceThreadSections(threadSectionState.value, [...threadSectionState.value.sections, created])
      } else if (!threadSectionState.value.sections.some(section => section.id === sectionId)) {
        throw new Error(t('This section is no longer available.'))
      }
      collapsedThreadSections.value = { ...collapsedThreadSections.value, [sectionId]: false }
      sectionLoadError.value = ''
      if (editor.threadId) {
        const target = threadById.value.get(editor.threadId)
        if (!target || target.parentThreadId) throw new Error(t('The section was created, but this conversation is no longer available.'))
        // Keep ownership in this transaction. changeThreadSection has its
        // own busy guard and would skip the move while this save is pending.
        await moveThreadToSection(editor.threadId, sectionId)
        sectionNotifiedThreadIds.add(editor.threadId)
        threadSectionState.value = applyThreadSectionChanged(threadSectionState.value, { threadId: editor.threadId, sectionId })
      }
    } else {
      const current = threadSectionState.value.sections.find(section => section.id === editor.sectionId)
      if (!current) throw new Error(t('This section is no longer available.'))
      const updated = await updateThreadSection(editor.sectionId, name, current.appearance)
      threadSectionState.value = replaceThreadSections(threadSectionState.value,
        threadSectionState.value.sections.map(section => section.id === updated.id ? updated : section))
    }
    sectionEditor.value = null
    sectionNameDraft.value = ''
  } catch (error) {
    const detail = error instanceof Error && error.message ? error.message : t('Failed to save section')
    sectionActionError.value = editor.mode === 'create' && editor.createdSectionId && editor.threadId
      ? t('Section created. Could not move the conversation: {error}', { error: detail })
      : detail
  } finally {
    sectionActionBusy.value = false
  }
}

function openThreadSectionMenu(event: MouseEvent | KeyboardEvent, sectionId: string): void {
  const anchor = sidebarMenuAnchor(event)
  if (!anchor) return
  closeThreadMenu()
  closeProjectMenu()
  sidebarBackgroundMenu.value = null
  isOrganizeMenuOpen.value = false
  if (sectionMenu.value?.sectionId === sectionId && event.type === 'click') {
    sectionMenu.value = null
    return
  }
  sectionMenu.value = { sectionId, anchor }
}

function onThreadSectionMenuSelect(action: string): void {
  const sectionId = sectionMenu.value?.sectionId
  const section = threadSectionState.value.sections.find(item => item.id === sectionId)
  sectionMenu.value = null
  if (!section) return
  if (action === 'toggle-section') return toggleThreadSection(section.id)
  if (action === 'create-section') return void startCreateThreadSection()
  if (sectionActionBusy.value || sectionDeleteBusy.value) return
  if (action === 'rename-section') void startRenameThreadSection(section.id)
  if (action === 'delete-section') {
    sectionDeleteError.value = ''
    sectionDeleteTarget.value = section
  }
}

async function changeThreadSection(threadId: string, sectionId: string | null): Promise<void> {
  if (sectionActionBusy.value) return
  sectionActionBusy.value = true
  sectionActionError.value = ''
  try {
    await moveThreadToSection(threadId, sectionId)
    sectionNotifiedThreadIds.add(threadId)
    threadSectionState.value = applyThreadSectionChanged(threadSectionState.value, { threadId, sectionId })
  } catch (error) {
    sectionActionError.value = error instanceof Error && error.message ? error.message : t('Failed to move conversation')
  } finally {
    sectionActionBusy.value = false
  }
}

function closeThreadSectionDelete(): void {
  if (sectionDeleteBusy.value) return
  sectionDeleteTarget.value = null
  sectionDeleteError.value = ''
}

async function confirmDeleteThreadSection(): Promise<void> {
  const section = sectionDeleteTarget.value
  if (!section || sectionDeleteBusy.value) return
  sectionDeleteBusy.value = true
  sectionDeleteError.value = ''
  try {
    await deleteThreadSection(section.id)
    for (const [threadId, assignedSectionId] of Object.entries(threadSectionState.value.sectionIdByThreadId)) {
      if (assignedSectionId === section.id) sectionNotifiedThreadIds.add(threadId)
    }
    threadSectionState.value = removeThreadSection(threadSectionState.value, section.id)
    const nextCollapsed = { ...collapsedThreadSections.value }
    delete nextCollapsed[section.id]
    collapsedThreadSections.value = nextCollapsed
    sectionDeleteTarget.value = null
    emit('refresh-thread-list')
  } catch (error) {
    sectionDeleteError.value = error instanceof Error && error.message ? error.message : t('Failed to delete section')
  } finally {
    sectionDeleteBusy.value = false
  }
}

// Activity always follows updated recency, independent of the project's
// created/updated setting. Metadata replacements reuse this order.
const projectActivityThreadOrder = createThreadOrderProjection()
const activityOrderedThreads = computed(() => projectActivityThreadOrder([{
  projectName: '',
  threads: showActivityPinned.value ? globalThreads.value : [...globalThreads.value, ...visiblePinnedThreads.value],
}], 'updated'))
const activityGroups = computed<ReturnType<typeof activitySections>>((previous) => activitySections(globalThreads.value, visiblePinnedThreads.value, {
  showPriority: showActivityPriority.value,
  showPinned: showActivityPinned.value,
  now: activityDate.value,
  orderedThreads: activityOrderedThreads.value,
}, previous))
const activityEmptyText = computed(() => {
  if (props.isLoading) return t('Loading threads...')
  if (isSearchActive.value && !activityGroups.value.some(group => group.threads.length)) return t('No matching threads')
  return showActivityPriority.value ? t('Nothing needs attention') : t('No chats')
})

watch(() => props.isActivityView, (active, previous, onCleanup) => {
  if (previous !== undefined) {
    closeThreadMenu()
    closeProjectMenu()
    isOrganizeMenuOpen.value = false
    resetProjectDragState()
  }
  if (!active) return
  let timer: number
  function updateActivityDate(): void {
    const now = new Date()
    activityDate.value = now
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    timer = window.setTimeout(updateActivityDate, midnight.getTime() - now.getTime())
  }
  updateActivityDate()
  onCleanup(() => window.clearTimeout(timer))
}, { immediate: true })

function togglePinnedSection(): void {
  isPinnedSectionExpanded.value = !isPinnedSectionExpanded.value
}

function toggleProjectsSection(): void {
  isProjectsSectionExpanded.value = !isProjectsSectionExpanded.value
}

function toggleChatsSection(): void {
  isChatsSectionExpanded.value = !isChatsSectionExpanded.value
}

const projectedDropProjectIndex = computed<number | null>(() => {
  const drag = activeProjectDrag.value
  const projectCount = visibleProjectNames.value.length
  if (!drag || drag.dropTargetIndex === null || projectCount === 0) return null

  const boundedDropIndex = Math.max(0, Math.min(drag.dropTargetIndex, projectCount))
  const projectedIndex = boundedDropIndex > drag.fromIndex ? boundedDropIndex - 1 : boundedDropIndex
  const boundary = visiblePinCount.value
  const boundedProjectedIndex = drag.fromIndex < boundary
    ? clamp(projectedIndex, 0, boundary - 1)
    : clamp(projectedIndex, boundary, projectCount - 1)
  return boundedProjectedIndex === drag.fromIndex ? null : boundedProjectedIndex
})

const visibleProjectNames = computed<string[]>(() => filteredGroups.value.map((group) => group.projectName))
const visiblePinCount = computed(() => visibleProjectNames.value.filter((name) => projectPinRanks.value.has(name)).length)

const layoutProjectOrder = computed<string[]>(() => {
  const names = visibleProjectNames.value
  const drag = activeProjectDrag.value
  const projectedIndex = projectedDropProjectIndex.value

  if (!drag || projectedIndex === null) {
    return names
  }

  const next = [...names]
  const [movedProject] = next.splice(drag.fromIndex, 1)
  if (!movedProject) {
    return names
  }
  next.splice(projectedIndex, 0, movedProject)
  return next
})

const layoutTopByProject = computed<Record<string, number>>(() => {
  const topByProject: Record<string, number> = {}
  let currentTop = 0

  for (const projectName of layoutProjectOrder.value) {
    topByProject[projectName] = currentTop
    currentTop += getProjectOuterHeight(projectName)
  }

  return topByProject
})

const groupsContainerStyle = computed<Record<string, string>>(() => {
  let totalHeight = 0
  for (const projectName of layoutProjectOrder.value) {
    totalHeight += getProjectOuterHeight(projectName)
  }

  return {
    height: `${Math.max(0, totalHeight)}px`,
  }
})

function isPinned(threadId: string): boolean {
  return pinnedThreadIdSet.value.has(threadId)
}

function onTogglePinFromMenu(threadId: string): void {
  props.pinnedThreads.toggleThreadPin(threadId)
  closeThreadMenu()
}

function getNewThreadButtonAriaLabel(projectName: string): string {
  return `${t('Start new thread')} ${getProjectDisplayName(projectName)}`
}

function onStartNewThread(projectName: string): void {
  closeProjectMenu()
  closeThreadMenu()
  sidebarBackgroundMenu.value = null
  collapsedProjects.value[projectName] = false
  if (isSearchActive.value) collapsedSearchProjects.value[projectName] = false
  emit('start-new-thread', projectName)
}

function owningProjectForThread(threadId: string): string | undefined {
  const thread = threadById.value.get(threadId)
  if (!thread || thread.parentThreadId) return
  return configuredGroups.value.find(group => group.threads.some(item => item.id === threadId))?.projectName
}

async function copyTextToClipboard(text: string): Promise<void> {
  const value = text.trim()
  if (!value) return
  const archivedDialog = threadMenu.value?.archived && threadDialog.value?.action === 'archived'
    ? threadDialog.value
    : null
  copyActionError.value = ''
  if (archivedDialog) archivedDialog.error = ''
  if (await copyText(value)) return
  if (archivedDialog && threadDialog.value === archivedDialog) {
    archivedDialog.error = t('Could not copy to clipboard')
    return
  }
  copyActionError.value = t('Could not copy to clipboard')
}

function closeThreadMenu(): void {
  threadMenu.value = null
}

function onThreadRowContextMenu(anchor: ContextMenuAnchor | null, threadId: string): void {
  if (!anchor) return closeThreadMenu()
  closeProjectMenu()
  sidebarBackgroundMenu.value = null
  sectionMenu.value = null
  isOrganizeMenuOpen.value = false
  copyActionError.value = ''
  threadMenu.value = { threadId, anchor, archived: false, readAction: threadReadAction(threadById.value.get(threadId)) }
}

function openArchivedThreadMenu(event: MouseEvent | KeyboardEvent, thread: UiThread): void {
  const anchor = sidebarMenuAnchor(event)
  if (!anchor) return
  closeProjectMenu()
  sidebarBackgroundMenu.value = null
  sectionMenu.value = null
  copyActionError.value = ''
  isOrganizeMenuOpen.value = false
  threadMenu.value = { threadId: thread.id, anchor, archived: true }
}

function onThreadMenuSelect(action: string): void {
  const thread = menuThread.value
  if (!thread || !hasThreadMenuAnchor()) return closeThreadMenu()
  if (action === 'copy-id') return void copyTextToClipboard(thread.id)
  if (action === 'copy-link' && !thread.parentThreadId) return void copyTextToClipboard(threadContextLink(thread.id, window.location.href))
  if (action === 'copy-cwd') return void copyTextToClipboard(thread.cwd)
  if (action === 'copy-markdown') return emit('copy-thread-markdown', thread.id)
  if (threadMenu.value?.archived) {
    const dialog = threadDialog.value
    if (action === 'restore' && dialog?.action === 'archived') {
      void restoreArchivedThread(thread, dialog.threads.indexOf(thread))
    }
    return
  }
  const readAction = threadMenu.value?.readAction
  if (readAction && action === 'mark-' + readAction.operation && !thread.readStatePending) {
    return void props.setThreadReadState?.(thread.id, readAction.operation, readAction.revision)
  }
  if (action === 'remove-from-section') {
    if (!thread.parentThreadId && sectionIdForThread(threadSectionState.value, thread.id)) {
      closeThreadMenu()
      void changeThreadSection(thread.id, null)
    }
    return
  }
  if (action === 'create-section-and-move') {
    if (!thread.parentThreadId) void startCreateThreadSectionForThread(thread)
    return
  }
  if (action.startsWith('move-to-section:')) {
    const sectionId = action.slice('move-to-section:'.length)
    if (!thread.parentThreadId && !sectionActionBusy.value && !sectionLoading.value && !sectionDeleteBusy.value
      && sectionIdForThread(threadSectionState.value, thread.id) !== sectionId
      && threadSectionState.value.sections.some(section => section.id === sectionId)) {
      closeThreadMenu()
      void changeThreadSection(thread.id, sectionId)
    }
    return
  }
  switch (action) {
    case 'open-new-tab':
      if (!thread.parentThreadId) window.open(threadContextLink(thread.id, window.location.href), '_blank', 'noopener,noreferrer')
      break
    case 'new-chat-in-project': {
      const project = owningProjectForThread(thread.id)
      if (project) onStartNewThread(project)
      break
    }
    case 'rename':
    case 'archive':
    case 'delete':
      openThreadActionDialog(action, thread.id, thread.title)
      break
    case 'pin':
      onTogglePinFromMenu(thread.id)
      break
    case 'automations':
      emit('manage-thread-automations', { threadId: thread.id, cwd: thread.cwd?.trim() ?? '' })
      break
    case 'fork':
      if (!thread.parentThreadId) emit('fork-thread', thread.id)
      break
    case 'export':
      emit('export-thread', thread.id)
      break
  }
}

defineExpose({ openThreadActionDialog, openArchivedThreadsDialog })

function showThreadDialog(dialog: ThreadDialog): void {
  const active = document.activeElement
  const navTrigger = active?.closest('.sidebar-primary-nav')?.querySelector<HTMLElement>('[aria-expanded="true"]')
  const trigger = threadMenu.value?.anchor.target.closest<HTMLElement>('.thread-row')?.querySelector<HTMLElement>('.thread-main-button')
    ?? (isOrganizeMenuOpen.value ? organizeTriggerRef.value : navTrigger)
    ?? (active instanceof HTMLElement ? active : null)
  dialogTrigger = trigger && { element: trigger, threadId: rowThreadId(trigger) }
  closeProjectMenu()
  closeThreadMenu()
  sidebarBackgroundMenu.value = null
  isOrganizeMenuOpen.value = false
  threadDialog.value = dialog
  void nextTick(() => {
    dialogRef.value?.showModal()
    renameThreadInputRef.value?.select()
  })
}

function openThreadActionDialog(action: ThreadAction, threadId: string, title: string): void {
  if (!threadId || threadDialog.value) return
  showThreadDialog({ action, threadId, title, busy: false, error: '' })
}

function openArchiveThreadDialog(threadId: string, title: string): void {
  openThreadActionDialog('archive', threadId, title)
}

function closeThreadDialog(): void {
  if (threadDialog.value?.busy) return
  closeThreadMenu()
  const trigger = dialogTrigger
  dialogTrigger = null
  dialogRef.value?.close()
  threadDialog.value = null
  void nextTick(() => {
    const target = trigger?.element.isConnected && rowThreadId(trigger.element) === trigger.threadId ? trigger.element
      : tree.value?.querySelector<HTMLElement>('.thread-main-button[aria-current="page"]') ?? organizeTriggerRef.value ?? tree.value
    target?.focus({ preventScroll: true })
  })
}

function onThreadDialogBackdrop(event: MouseEvent): void {
  const bounds = dialogRef.value?.getBoundingClientRect()
  if (bounds && (event.clientX < bounds.left || event.clientX >= bounds.right
    || event.clientY < bounds.top || event.clientY >= bounds.bottom)) closeThreadDialog()
}

function onThreadDialogEscape(event: KeyboardEvent): void {
  if (!event.repeat && !isImeComposingKeydown(event)) closeThreadDialog()
}

function onRenameThreadInputKeydown(event: KeyboardEvent): void {
  if (!shouldHandleEnterKeydown(event)) return
  event.preventDefault()
  if (!event.repeat) void submitThreadAction()
}

async function submitThreadAction(): Promise<void> {
  const dialog = threadDialog.value
  if (!dialog || dialog.action === 'archived' || dialog.busy) return
  const { action, threadId } = dialog
  const title = dialog.title.trim()
  if (action === 'rename' && !title) return
  dialog.busy = true
  dialog.error = ''
  try {
    await props.performThreadAction(action, threadId, title)
  } catch (error) {
    dialog.error = error instanceof Error && error.message ? error.message : 'Error'
    void nextTick(() => (renameThreadInputRef.value ?? dialogRef.value?.querySelector('button'))?.focus())
    return
  } finally {
    dialog.busy = false
  }
  closeThreadDialog()
}

const configuredProjectTitles = computed(() => projectTitles(props.configuredProjectRoots, props.projectDisplayNameById))

function getProjectDisplayName(projectName: string): string {
  return configuredProjectTitles.value.get(projectName) ?? projectName
}

function isPathLikeProjectName(value: string): boolean {
  return value.includes('/') || value.includes('\\')
}

function getProjectTooltipTitle(projectName: string): string {
  return isPathLikeProjectName(projectName) ? projectName : getProjectDisplayName(projectName)
}

function isProjectMenuOpen(projectName: string): boolean {
  return projectMenu.value?.projectName === projectName
}

function closeProjectMenu(): void {
  projectMenu.value = null
}

function toggleOrganizeMenu(): void {
  const nextValue = !isOrganizeMenuOpen.value
  if (nextValue) {
    closeProjectMenu()
    closeThreadMenu()
    sectionMenu.value = null
    sidebarBackgroundMenu.value = null
  }
  isOrganizeMenuOpen.value = nextValue
  if (nextValue) void nextTick(() => organizePanelRef.value?.querySelector('button')?.focus({ preventScroll: true }))
}

function closeOrganizeMenu(): void {
  isOrganizeMenuOpen.value = false
  organizeTriggerRef.value?.focus({ preventScroll: true })
}

function onOrganizeMenuEscape(event: KeyboardEvent): void {
  if (!isOrganizeMenuOpen.value) return
  event.stopPropagation()
  event.preventDefault()
  if (!event.repeat && !isImeComposingKeydown(event)) closeOrganizeMenu()
}

function onActivityOptionsKeydown(event: KeyboardEvent): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const buttons = Array.from(organizePanelRef.value?.querySelectorAll('button') ?? [])
  event.preventDefault()
  const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
  const offset = event.key === 'ArrowDown' ? 1 : -1
  buttons[(current + offset + buttons.length) % buttons.length]?.focus()
}

function openArchivedThreadsDialog(): void {
  if (threadDialog.value) return
  showThreadDialog({ action: 'archived', threads: [], seen: new Set(), cursor: null, loading: false, loadError: '', busy: false, error: '' })
  void loadArchivedThreads()
}

function focusArchivedAction(index: number): void {
  const panel = dialogRef.value
  if (!panel || panel.contains(document.activeElement)) return
  const buttons = panel.querySelectorAll<HTMLButtonElement>('.archived-thread-row button')
  const target = buttons[index] ?? panel.querySelector<HTMLButtonElement>('.archived-thread-more')
    ?? buttons[buttons.length - 1] ?? panel.querySelector('button')
  target?.focus()
}

async function loadArchivedThreads(): Promise<void> {
  const dialog = threadDialog.value
  if (dialog?.action !== 'archived' || dialog.loading || dialog.busy) return
  const firstNewIndex = dialog.threads.length
  dialog.loading = true
  dialog.loadError = ''
  try {
    const page = await getArchivedThreadGroupsPage(dialog.cursor)
    if (threadDialog.value !== dialog) return
    for (const group of page.groups) {
      for (const thread of group.threads) {
        if (dialog.seen.has(thread.id)) continue
        dialog.seen.add(thread.id)
        dialog.threads.push(thread)
      }
    }
    dialog.cursor = page.nextCursor === dialog.cursor ? null : page.nextCursor
  } catch (error) {
    dialog.loadError = error instanceof Error && error.message ? error.message : 'Failed to load archived threads'
  } finally {
    dialog.loading = false
    await nextTick()
    if (threadDialog.value === dialog) focusArchivedAction(firstNewIndex)
  }
}

async function restoreArchivedThread(thread: UiThread, index: number): Promise<void> {
  const dialog = threadDialog.value
  if (dialog?.action !== 'archived' || dialog.busy || dialog.loading) return
  dialog.busy = true
  dialog.error = ''
  try {
    await unarchiveThread(thread.id)
    dialog.threads = dialog.threads.filter(row => row.id !== thread.id)
    emit('refresh-thread-list')
  } catch (error) {
    dialog.error = error instanceof Error && error.message ? error.message : 'Failed to restore thread'
  } finally {
    dialog.busy = false
    await nextTick()
    if (threadDialog.value === dialog) focusArchivedAction(index)
  }
}

function setThreadViewMode(mode: 'project' | 'chronological'): void {
  threadViewMode.value = mode
  isOrganizeMenuOpen.value = false
}

function toggleShowChatsFirst(): void {
  showChatsFirst.value = !showChatsFirst.value
}

function setChatSortMode(mode: ThreadSortMode): void {
  emit('set-thread-sort-mode', mode)
}

function openProjectContextMenu(event: MouseEvent | KeyboardEvent, projectName: string): void {
  const anchor = sidebarMenuAnchor(event)
  if (!anchor) return
  if (event.type === 'click' && isProjectMenuOpen(projectName)) {
    closeProjectMenu()
    return
  }
  closeThreadMenu()
  sidebarBackgroundMenu.value = null
  sectionMenu.value = null
  isOrganizeMenuOpen.value = false
  copyActionError.value = ''
  projectMenu.value = { projectName, anchor }
}

function onProjectMenuSelect(action: ProjectMenuAction): void {
  const menu = projectMenu.value
  const projectName = menu?.projectName
  if (!projectName) return
  // The three-dot control is hover-only on pointer devices and is hidden as
  // soon as the menu closes. Restore focus to the always-visible project row
  // instead, so closing a dialog never leaves focus on document.body.
  const trigger = menu.anchor.target.closest('.project-row')?.querySelector<HTMLElement>('.project-main-button') ?? menu.anchor.target
  closeProjectMenu()
  switch (action) {
    case 'new-thread':
      onStartNewThread(projectName)
      break
    case 'collapse-all-projects':
      collapseAllProjects()
      break
    case 'pin':
      pinnedProjects.value = projectPinRanks.value.has(projectName)
        ? pinnedProjects.value.filter((name) => name !== projectName)
        : [projectName, ...pinnedProjects.value]
      break
    case 'settings':
      projectActions.value?.openSettings(projectName, trigger)
      break
    case 'open':
      emit('browse-project-files', projectName)
      break
    case 'copy-path':
      void copyTextToClipboard(props.projectCwdByName[projectName] ?? '')
      break
    case 'archive':
      projectActions.value?.openArchive(projectName, trigger)
      break
    case 'remove':
      if (projectPinRanks.value.has(projectName)) pinnedProjects.value = pinnedProjects.value.filter((name) => name !== projectName)
      emit('hide-project', projectName)
      break
  }
}

function isExpanded(projectName: string): boolean {
  return expandedProjects.value[projectName] === true
}

function isCollapsed(projectName: string): boolean {
  return projectCollapseState.value[projectName] === true
}

function toggleProjectExpansion(projectName: string): void {
  expandedProjects.value = {
    ...expandedProjects.value,
    [projectName]: !isExpanded(projectName),
  }
}

function setProjectCollapsed(projectName: string, collapsed: boolean): void {
  projectCollapseState.value[projectName] = collapsed
}

function toggleProjectCollapsed(projectName: string): void {
  setProjectCollapsed(projectName, !isCollapsed(projectName))
}

function collapseAllProjects(): void {
  for (const projectName of filteredGroups.value.map(group => group.projectName)) {
    setProjectCollapsed(projectName, true)
  }
}

function toggleChatsListExpansion(): void {
  isChatsListExpanded.value = !isChatsListExpanded.value
}

function loadMoreHistory(): void {
  isChatsSectionExpanded.value = true
  isChatsListExpanded.value = true
  emit('load-more-thread-history')
}

function onProjectHeaderClick(projectName: string): void {
  closeProjectMenu()
  if (suppressNextProjectToggleId.value === projectName) {
    suppressNextProjectToggleId.value = ''
    return
  }
  toggleProjectCollapsed(projectName)
}

const nonemptyProjects = computed(() => new Set(filteredGroups.value.filter(hasThreads).map((group) => group.projectName)))

function projectGroupGap(projectName: string): number {
  return nonemptyProjects.value.has(projectName) && !isCollapsed(projectName) ? PROJECT_GROUP_EXPANDED_GAP_PX : 0
}

function getProjectOuterHeight(projectName: string): number {
  const measuredHeight = measuredHeightByProject.value[projectName] ?? 0
  const drag = activeProjectDrag.value
  const dragHeight = drag?.projectName === projectName ? drag.groupHeight : null
  const baseHeight = dragHeight ?? measuredHeight
  return Math.max(0, baseHeight + projectGroupGap(projectName))
}

function clamp(value: number, minValue: number, maxValue: number): number {
  return Math.min(Math.max(value, minValue), maxValue)
}

function dismissOutsideOrganizeMenu(event: Event): void {
  if (!(event.target instanceof Node) || !organizeMenuWrapRef.value?.contains(event.target)) isOrganizeMenuOpen.value = false
}

function setProjectGroupRef(projectName: string, element: Element | ComponentPublicInstance | null): void {
  const previousElement = projectGroupElementByName.get(projectName)
  if (previousElement && previousElement !== element && projectGroupResizeObserver) {
    projectGroupResizeObserver.unobserve(previousElement)
  }

  const htmlElement =
    element instanceof HTMLElement
      ? element
      : element && '$el' in element && element.$el instanceof HTMLElement
        ? element.$el
        : null

  if (htmlElement) {
    if (previousElement === htmlElement) return
    projectGroupElementByName.set(projectName, htmlElement)
    projectNameByElement.set(htmlElement, projectName)
    projectGroupResizeObserver?.observe(htmlElement)
    return
  }

  if (previousElement) {
    projectGroupResizeObserver?.unobserve(previousElement)
  }

  projectGroupElementByName.delete(projectName)
}

function onProjectHandleMouseDown(event: MouseEvent, projectName: string): void {
  if (event.button !== 0) return
  if (isSearchActive.value) return
  if (pendingProjectDrag.value || activeProjectDrag.value) return

  const fromIndex = visibleProjectNames.value.indexOf(projectName)
  const projectGroupElement = projectGroupElementByName.get(projectName)
  if (fromIndex < 0 || !projectGroupElement) return

  const groupRect = projectGroupElement.getBoundingClientRect()
  pendingProjectDrag.value = {
    projectName,
    fromIndex,
    startClientX: event.clientX,
    startClientY: event.clientY,
    pointerOffsetY: event.clientY - groupRect.top,
    groupLeft: groupRect.left,
    groupWidth: groupRect.width,
    groupHeight: groupRect.height,
    groupOuterHeight: groupRect.height + projectGroupGap(projectName),
  }

  event.preventDefault()
  bindProjectDragListeners()
}

function bindProjectDragListeners(): void {
  window.addEventListener('mousemove', onProjectDragMouseMove)
  window.addEventListener('mouseup', onProjectDragMouseUp)
  window.addEventListener('keydown', onProjectDragKeyDown)
}

function unbindProjectDragListeners(): void {
  window.removeEventListener('mousemove', onProjectDragMouseMove)
  window.removeEventListener('mouseup', onProjectDragMouseUp)
  window.removeEventListener('keydown', onProjectDragKeyDown)
}

function onProjectDragMouseMove(event: MouseEvent): void {
  pendingDragPointerSample = {
    clientX: event.clientX,
    clientY: event.clientY,
  }
  scheduleProjectDragPointerFrame()
}

function onProjectDragMouseUp(event: MouseEvent): void {
  processProjectDragPointerSample({
    clientX: event.clientX,
    clientY: event.clientY,
  })

  const drag = activeProjectDrag.value
  if (drag && projectedDropProjectIndex.value !== null) {
    const currentProjectIndex = visibleProjectNames.value.indexOf(drag.projectName)
    if (currentProjectIndex >= 0) {
      const toIndex = projectedDropProjectIndex.value
      if (toIndex !== currentProjectIndex) {
        if (projectPinRanks.value.has(drag.projectName)) {
          const reordered = layoutProjectOrder.value.slice(0, visiblePinCount.value)
          pinnedProjects.value = [...reordered, ...pinnedProjects.value.filter((name) => !reordered.includes(name))]
        } else {
          emit('reorder-projects', layoutProjectOrder.value.slice(visiblePinCount.value))
        }
        resetProjectDragState({ preserveToggleSuppression: true })
        return
      }
    }
  }

  resetProjectDragState({ preserveToggleSuppression: Boolean(drag) })
}

function onProjectDragKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  if (!pendingProjectDrag.value && !activeProjectDrag.value) return

  event.preventDefault()
  resetProjectDragState()
}

function resetProjectDragState(options: { preserveToggleSuppression?: boolean } = {}): void {
  if (dragPointerRafId !== null) {
    window.cancelAnimationFrame(dragPointerRafId)
    dragPointerRafId = null
  }
  pendingDragPointerSample = null
  pendingProjectDrag.value = null
  activeProjectDrag.value = null
  if (!options.preserveToggleSuppression) {
    suppressNextProjectToggleId.value = ''
  }
  unbindProjectDragListeners()
}

function scheduleProjectDragPointerFrame(): void {
  if (dragPointerRafId !== null) return

  dragPointerRafId = window.requestAnimationFrame(() => {
    dragPointerRafId = null
    if (!pendingDragPointerSample) return

    const sample = pendingDragPointerSample
    pendingDragPointerSample = null
    processProjectDragPointerSample(sample)
  })
}

function processProjectDragPointerSample(sample: DragPointerSample): void {
  const pending = pendingProjectDrag.value
  if (!activeProjectDrag.value && pending) {
    const deltaX = sample.clientX - pending.startClientX
    const deltaY = sample.clientY - pending.startClientY
    const distance = Math.hypot(deltaX, deltaY)
    if (distance < DRAG_START_THRESHOLD_PX) {
      return
    }

    closeProjectMenu()
    suppressNextProjectToggleId.value = pending.projectName
    activeProjectDrag.value = {
      projectName: pending.projectName,
      fromIndex: pending.fromIndex,
      pointerOffsetY: pending.pointerOffsetY,
      groupLeft: pending.groupLeft,
      groupWidth: pending.groupWidth,
      groupHeight: pending.groupHeight,
      groupOuterHeight: pending.groupOuterHeight,
      ghostTop: sample.clientY - pending.pointerOffsetY,
      dropTargetIndex: null,
    }
  }

  if (!activeProjectDrag.value) return
  updateProjectDropTarget(sample)
}

function updateProjectDropTarget(sample: DragPointerSample): void {
  const drag = activeProjectDrag.value
  if (!drag) return

  drag.ghostTop = sample.clientY - drag.pointerOffsetY
  if (!isPointerInProjectDropZone(sample)) {
    drag.dropTargetIndex = null
    return
  }

  const cursorY = sample.clientY
  const groupsContainer = groupsContainerRef.value
  if (!groupsContainer) {
    drag.dropTargetIndex = null
    return
  }

  const containerRect = groupsContainer.getBoundingClientRect()
  const projectNames = visibleProjectNames.value
  const nonDraggedProjectNames = projectNames.filter((projectName) => projectName !== drag.projectName)

  let accumulatedTop = 0
  let nextDropTarget = projectNames.length

  for (const projectName of nonDraggedProjectNames) {
    const groupOuterHeight = getProjectOuterHeight(projectName)
    const groupMiddleY = containerRect.top + accumulatedTop + groupOuterHeight / 2
    if (cursorY < groupMiddleY) {
      nextDropTarget = projectNames.indexOf(projectName)
      break
    }

    accumulatedTop += groupOuterHeight
  }

  drag.dropTargetIndex = nextDropTarget
}

function isPointerInProjectDropZone(sample: DragPointerSample): boolean {
  const groupsContainer = groupsContainerRef.value
  if (!groupsContainer) return false

  const bounds = groupsContainer.getBoundingClientRect()
  const xInBounds = sample.clientX >= bounds.left && sample.clientX <= bounds.right
  const yInBounds = sample.clientY >= bounds.top - 32 && sample.clientY <= bounds.bottom + 32
  return xInBounds && yInBounds
}

function isDraggingProject(projectName: string): boolean {
  return activeProjectDrag.value?.projectName === projectName
}

function projectGroupStyle(projectName: string): Record<string, string> | undefined {
  const drag = activeProjectDrag.value
  const targetTop = layoutTopByProject.value[projectName] ?? 0

  if (!drag || drag.projectName !== projectName) {
    return {
      position: 'absolute',
      top: '0',
      left: '0',
      right: '0',
      zIndex: '1',
      transform: `translate3d(0, ${targetTop}px, 0)`,
    }
  }

  return {
    position: 'fixed',
    top: '0',
    left: `${drag.groupLeft}px`,
    width: `${drag.groupWidth}px`,
    height: `${drag.groupHeight}px`,
    zIndex: '50',
    pointerEvents: 'none',
    transform: `translate3d(0, ${drag.ghostTop}px, 0)`,
    willChange: 'transform',
  }
}

function projectThreads(group: UiProjectGroup): UiThread[] {
  return group.threads
}

function visibleThreads(group: UiProjectGroup): UiThread[] {
  return projectThreadPreview(projectThreads(group), {
    collapsed: isCollapsed(group.projectName), expanded: isExpanded(group.projectName), searching: isSearchActive.value,
  })
}

function hasHiddenThreads(group: UiProjectGroup): boolean {
  if (isSearchActive.value) return false
  return !isCollapsed(group.projectName) && projectThreads(group).length > 10
}

function hasThreads(group: UiProjectGroup): boolean {
  return projectThreads(group).length > 0
}

watch(
  visibleProjectNames,
  (projectNames) => {
    if (projectMenu.value && !projectNames.includes(projectMenu.value.projectName)) closeProjectMenu()
    const dragProjectName = activeProjectDrag.value?.projectName ?? pendingProjectDrag.value?.projectName ?? ''
    if (dragProjectName && !projectNames.includes(dragProjectName)) {
      resetProjectDragState()
    }

    const projectNameSet = new Set(projectNames)
    const nextMeasuredHeights = Object.fromEntries(
      Object.entries(measuredHeightByProject.value).filter(([projectName]) => projectNameSet.has(projectName)),
    ) as Record<string, number>

    if (Object.keys(nextMeasuredHeights).length !== Object.keys(measuredHeightByProject.value).length) {
      measuredHeightByProject.value = nextMeasuredHeights
    }
  },
)

watch(isOrganizeMenuOpen, (isOpen, _, onCleanup) => {
  if (!isOpen) return
  const listeners = new AbortController()
  const options = { capture: true, signal: listeners.signal }
  window.addEventListener('pointerdown', dismissOutsideOrganizeMenu, options)
  window.addEventListener('focusin', dismissOutsideOrganizeMenu, options)
  window.addEventListener('blur', dismissOutsideOrganizeMenu, { signal: listeners.signal })
  onCleanup(() => listeners.abort())
})

onBeforeUnmount(() => {
  stopSectionNotificationStream?.()
  sectionFocusListeners?.abort()
  for (const element of projectGroupElementByName.values()) {
    projectGroupResizeObserver?.unobserve(element)
  }
  projectGroupElementByName.clear()
  resetProjectDragState()
})
</script>

<style scoped>
@reference "tailwindcss";

.thread-tree-root {
  @apply flex flex-col gap-[15px];
}

.thread-tree-root:focus { outline: none; }
.thread-section-create-editor,
.thread-section-operation-error { order: -1; }
.thread-section-editor-label {
  @apply m-0 w-full min-w-0 truncate text-xs;
  color: var(--codex-muted-text);
}
.thread-section-create-editor { flex-wrap: wrap; }

.thread-tree-root.activity-view {
  @apply gap-4;
}

.sidebar-context-error {
  @apply order-first flex items-center gap-2 px-2 py-1.5 text-xs;
  color: var(--codex-danger-text, light-dark(#c62c33, #ff8585));
}

.sidebar-context-error span { @apply min-w-0 flex-1; }
.sidebar-context-error button { @apply flex size-6 shrink-0 items-center justify-center rounded-md; }
.sidebar-context-error button:hover { background: var(--codex-control-hover); }
.sidebar-context-error button svg { @apply size-3.5; }

.activity-section .sidebar-section-heading {
  @apply sticky top-0 z-10 h-[30px];
  background: var(--codex-sidebar-bg);
}

.activity-section-title {
  @apply m-0 min-w-0 truncate px-2 text-sm font-medium;
  color: var(--codex-activity-text);
}

.activity-section :deep(.thread-row-status) {
  @apply order-last;
}

.activity-section :deep(.thread-row-status:not(:has(.thread-status-indicator))),
.activity-section :deep(.thread-row-time) {
  @apply hidden;
}

.activity-section :deep(.thread-row:hover) {
  background-color: var(--codex-control-hover);
}

.activity-empty {
  @apply m-0 select-none p-2 text-start opacity-50;
  color: var(--codex-activity-text);
}

.activity-view-options[aria-expanded='true'] {
  background-color: var(--codex-control-hover);
}

.activity-section .sidebar-section-heading:has(.activity-view-options[aria-expanded='true']) {
  z-index: 11;
}

.organize-menu-panel.activity-options-menu {
  @apply w-auto min-w-[172px] max-w-[240px];
}

@media (prefers-reduced-motion: no-preference) {
  .project-group:not([data-dragging='true']) { transition: transform 180ms ease; }
  .sidebar-section-title .thread-icon { transition: rotate 145ms ease-out; }
  .thread-tree-root > section {
    transition: opacity 130ms ease-out;
    @starting-style { opacity: 0; }
  }
}

.pinned-section {
  @apply order-1;
}

.thread-sections-section {
  @apply order-2;
}

.projects-section,
.thread-tree-root.chats-first .chats-section {
  @apply order-3;
}

.chats-section,
.thread-tree-root.chats-first .projects-section {
  @apply order-4;
}

.sidebar-section-heading {
  @apply flex h-[34px] items-center justify-between pr-1;
}

.sidebar-section-title[aria-expanded='false'] .thread-icon {
  @apply -rotate-90;
}

.organize-menu-wrap {
  @apply ms-auto;
}

.sidebar-section-title,
.sidebar-section-action,
.project-hover-controls button {
  @apply flex h-7 items-center gap-1 rounded-lg border-0 bg-transparent px-2 text-sm font-normal transition-colors;
  color: var(--codex-activity-text);
}

.sidebar-section-title {
  @apply ms-6;
}

.thread-sections-heading {
  margin-block: 0;
  cursor: default;
}

.sidebar-section-action,
.project-hover-controls button {
  @apply w-7 justify-center p-0;
}

.sidebar-section-title:hover,
.organize-menu-trigger[aria-expanded='true'],
.sidebar-section-action:hover,
.project-hover-controls button:hover,
.project-menu-trigger[aria-expanded='true'] {
  background-color: var(--codex-control-hover);
  color: var(--codex-text);
}

.sidebar-section-title:focus-visible,
.sidebar-section-action:focus-visible,
.project-row button:focus-visible {
  outline: 1px solid var(--codex-focus-ring);
  outline-offset: -1px;
  color: var(--codex-text);
}

@media (hover: hover) and (pointer: fine) {
  .projects-section .sidebar-section-heading:not(:hover, :focus-within) .sidebar-section-action {
    opacity: 0;
  }
}

.organize-menu-panel {
  @apply z-50 w-52 overflow-y-auto rounded-xl p-1 shadow-lg;
  border: 1px solid var(--codex-border);
  background: var(--codex-popover-surface);
}

.organize-menu-title {
  @apply m-0 px-2 py-1 text-xs;
  color: var(--codex-muted-text);
}

.organize-menu-separator {
  @apply my-1 h-px;
  background-color: var(--codex-border);
}

.organize-menu-item {
  @apply flex min-h-8 w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-sm;
  color: var(--codex-text);
}

.organize-menu-item:hover,
.organize-menu-item:focus-visible {
  background-color: var(--codex-control-hover);
}

.organize-menu-item svg {
  @apply size-4 shrink-0;
}

.thread-tree-loading,
.thread-tree-no-results {
  @apply m-0 flex h-[42px] items-center ps-8 pe-2 text-sm;
  color: color-mix(in srgb, var(--codex-text) 28%, transparent);
}

.thread-history-more {
  @apply order-4 mx-2 my-2 flex items-center justify-between gap-2 rounded-md border px-2.5 py-2 text-xs;
  border-color: var(--codex-border-heavy);
  background-color: color-mix(in srgb, var(--codex-control-bg) 78%, transparent);
  color: var(--codex-muted-text);
}

.thread-history-more-text {
  @apply min-w-0 truncate;
}

.thread-history-more-button {
  @apply shrink-0 rounded-md px-2 py-1 text-xs font-medium transition disabled:cursor-default disabled:opacity-60;
  color: var(--codex-text);
}

.thread-history-more-button:not(:disabled):hover {
  background-color: var(--codex-control-hover);
}

.thread-history-more-button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px var(--codex-focus-ring);
}

.thread-history-more-button:disabled {
  color: var(--codex-muted-text);
}

.thread-section-row {
  @apply flex h-[34px] min-w-0 items-center rounded-[10px] transition-colors;
}

.thread-section-row:is(:hover, :focus-within, [data-menu-open='true']) {
  background: var(--codex-control-hover);
}

.thread-section-toggle {
  @apply flex h-full min-w-0 flex-1 items-center gap-2 rounded-[inherit] px-2 ps-6 text-left;
  color: var(--codex-text);
}

.thread-section-toggle:focus-visible,
.thread-section-menu-trigger:focus-visible {
  outline: 1px solid var(--codex-focus-ring);
  outline-offset: -1px;
}

.thread-section-chevron {
  @apply size-3.5 shrink-0 transition-transform duration-150;
  color: var(--codex-muted-text);
}

.thread-section-chevron[data-collapsed='true'] {
  transform: rotate(-90deg);
}

.thread-section-icon {
  @apply size-4 shrink-0;
  color: var(--codex-muted-text);
}

.thread-section-title {
  @apply min-w-0 flex-1 truncate text-sm;
}

.thread-section-count {
  @apply shrink-0 rounded-md px-1.5 text-[11px] tabular-nums;
  color: var(--codex-muted-text);
  background: color-mix(in srgb, var(--codex-muted-surface) 68%, transparent);
}

.thread-section-menu-trigger {
  @apply me-1 flex size-6 shrink-0 items-center justify-center rounded-full border-0 bg-transparent p-0;
  color: var(--codex-activity-text);
}

.thread-section-menu-trigger:hover,
.thread-section-menu-trigger[aria-expanded='true'] {
  color: var(--codex-text);
  background: var(--codex-control-hover);
}

.thread-section-list {
  @apply ps-1;
}

.thread-section-empty,
.thread-section-empty-row,
.thread-section-load-error {
  @apply flex min-h-8 items-center gap-2 px-2 ps-8 text-xs;
  color: var(--codex-muted-text);
}

.thread-section-load-error {
  @apply justify-between;
  color: var(--codex-error-text, #b42318);
}

.thread-section-load-error button,
.thread-section-empty-row button {
  @apply shrink-0 rounded-md px-1.5 py-1 text-xs;
  color: var(--codex-text);
}

.thread-section-load-error button:hover,
.thread-section-empty-row button:hover:not(:disabled) {
  background: var(--codex-control-hover);
}

.thread-section-empty-row button:disabled {
  @apply opacity-60;
}

.thread-section-editor {
  @apply flex min-w-0 items-center gap-1 px-2 ps-6 py-1;
}

.thread-section-input {
  @apply h-8 min-w-0 flex-1 rounded-md border bg-transparent px-2 text-sm outline-none;
  border-color: var(--codex-border-heavy);
  color: var(--codex-text);
}

.thread-section-input:focus {
  border-color: var(--codex-focus-ring);
  box-shadow: 0 0 0 1px var(--codex-focus-ring);
}

.thread-section-editor-action {
  @apply shrink-0 rounded-md px-2 py-1 text-xs disabled:cursor-not-allowed disabled:opacity-50;
  color: var(--codex-text);
}

.thread-section-editor-action:hover:not(:disabled) {
  background: var(--codex-control-hover);
}

.thread-section-editor-action.is-primary {
  background: var(--codex-control-bg);
  box-shadow: inset 0 0 0 1px var(--codex-border-heavy);
}

.thread-section-error {
  @apply mx-2 my-1 break-words rounded-md px-2 py-1 text-xs;
  color: var(--codex-error-text, #b42318);
  background: color-mix(in srgb, var(--codex-error-text, #b42318) 8%, transparent);
}

.section-delete-panel {
  background: var(--codex-popover-surface, light-dark(#fff, #242424));
  color: var(--codex-text, light-dark(#181818, #f2f2f2));
}

.thread-tree-action-error {
  @apply mx-2 my-1 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-zinc-700;
}

.thread-tree-groups {
  @apply relative;
}

.project-group {
  @apply m-0 transition-shadow;
}

.project-group[data-dragging='true'] {
  @apply shadow-lg;
}

.project-row {
  @apply flex h-[34px] min-w-0 items-center rounded-[10px] transition-colors;
}

.project-row:is(:hover, :focus-within, [data-menu-open='true']) {
  background: var(--codex-control-hover);
}

.project-main-button {
  @apply flex h-full min-w-0 flex-1 items-center gap-2 rounded-[inherit] px-2 text-left;
}

.project-main-button[data-dragging-handle='true'] {
  @apply cursor-grabbing;
}

.project-icon-stack {
  @apply flex size-4 shrink-0 items-center justify-center;
  color: var(--codex-muted-text);
}

.project-icon-stack svg {
  @apply size-[17px] shrink-0;
}

.project-title {
  @apply min-w-0 flex-1 truncate select-none;
  color: var(--codex-text);
}

.project-pin-icon {
  @apply size-3.5 shrink-0;
  color: var(--codex-activity-text);
}

.project-hover-controls {
  @apply me-1 flex shrink-0 items-center gap-1;
}

.project-hover-controls button {
  @apply size-6 rounded-full;
}

@media (hover: hover) and (pointer: fine) {
  .project-row:not(:hover, :focus-within, [data-menu-open='true']) .project-hover-controls {
    display: none;
  }

  .project-row:is(:hover, :focus-within, [data-menu-open='true']) .project-pin-icon {
    display: none;
  }
}

@media (hover: none), (pointer: coarse) {
  .project-hover-controls {
    @apply me-0 gap-0;
  }

  .project-hover-controls button {
    @apply size-[34px];
  }
}

.thread-list {
  @apply list-none m-0 p-0 flex flex-col;
}

.thread-icon {
  @apply w-4 h-4;
}

.thread-show-more-row {
  @apply mt-1;
}

.thread-show-more-spacer {
  @apply block w-4 h-4;
}

.thread-show-more-button {
  @apply block mx-auto rounded-lg px-2 py-0.5 text-sm font-normal transition;
  color: var(--codex-muted-text);
}

.thread-show-more-button:hover {
  background: var(--codex-control-hover);
  color: var(--codex-text);
}

.rename-thread-panel {
  @apply fixed m-auto max-w-sm rounded-xl bg-white p-4 shadow-xl max-h-[90dvh] flex-col overflow-hidden border-0;
  width: calc(100vw - 2rem);
}

.rename-thread-panel[open] { display: flex; }
.rename-thread-panel::backdrop { background: rgb(0 0 0 / 40%); }

.archived-thread-panel {
  @apply max-w-lg;
}

.archived-thread-header {
  @apply mb-2 flex shrink-0 items-center justify-between gap-3;
}

.archived-thread-list {
  @apply m-0 min-h-0 flex max-h-[60vh] flex-col gap-1 overflow-y-auto p-0 list-none;
}

.archived-thread-row {
  @apply flex min-w-0 items-center gap-3 rounded-lg px-2 py-1.5;
  background: var(--codex-muted-surface);
}

.archived-thread-name {
  @apply min-w-0 flex-1 truncate text-sm;
  color: var(--codex-text);
}

.archived-thread-more {
  @apply mt-2 shrink-0;
}

.thread-dialog-error {
  @apply mt-2 max-h-28 overflow-y-auto text-sm break-words;
  color: light-dark(#b42318, #ff8585);
}

.rename-thread-title {
  @apply m-0 text-base font-semibold text-zinc-900 shrink-0;
}

.rename-thread-subtitle {
  @apply mt-1 mb-3 text-sm text-zinc-500 overflow-y-auto flex-1 min-h-0 min-w-0 break-words;
}

.rename-thread-input {
  @apply w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-500 shrink-0;
}

.rename-thread-actions {
  @apply mt-3 flex items-center justify-end gap-2 shrink-0;
}

.rename-thread-button {
  @apply rounded-md px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-100 disabled:opacity-50;
}

.rename-thread-button-primary {
  @apply bg-zinc-900 text-white hover:bg-black;
}

.rename-thread-button-danger {
  @apply bg-rose-600 text-white hover:bg-rose-700;
}

</style>
