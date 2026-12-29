import { createApp, h } from 'vue'
import SidebarThreadTree from '../src/components/sidebar/SidebarThreadTree.vue'
import { usePinnedThreads } from '../src/components/sidebar/pinnedThreadUtils'
import type { UiProjectGroup, UiThread } from '../src/types/codex'

const project = (projectName: string, id: string, title: string, sectionId?: string | null): UiProjectGroup => ({
  projectName,
  threads: [{
    id, title, projectName, path: '', cwd: `/work/${projectName}`, ...(sectionId !== undefined ? { sectionId } : {}),
    hasWorktree: false, createdAtIso: '2026-12-28T10:00:00.000Z', updatedAtIso: '2026-12-29T10:00:00.000Z',
    preview: title, unread: false, inProgress: false, runtimeStatus: 'ready',
  } satisfies UiThread],
})

const app = createApp({
  setup() {
    return () => h(SidebarThreadTree, {
      isActivityView: false,
      groups: [project('alpha', 'thread-a', 'Alpha conversation', 'section-work'), project('beta', 'thread-b', 'Beta conversation')],
      configuredProjectRoots: ['/work/alpha', '/work/beta'],
      projectRootRealPaths: {},
      threadSortMode: 'updated',
      projectDisplayNameById: {},
      projectGitRepoByName: {},
      projectCwdByName: { alpha: '/work/alpha', beta: '/work/beta' },
      selectedThreadId: '',
      pinnedThreads: usePinnedThreads(),
      ensureThreadSummaryLoaded: async () => true,
      archiveThread: async () => true,
      performThreadAction: async () => undefined,
      getThreadReply: () => '',
      isLoading: false,
      isThreadListFullyLoaded: true,
      hasMoreThreadHistory: false,
      isLoadingMoreThreadHistory: false,
      searchQuery: '',
      searchMatchedThreadIds: null,
    })
  },
})

app.mount('#app')
