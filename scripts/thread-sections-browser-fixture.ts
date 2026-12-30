import { createApp, h, ref } from 'vue'
import SidebarThreadTree from '../src/components/sidebar/SidebarThreadTree.vue'
import { usePinnedThreads } from '../src/components/sidebar/pinnedThreadUtils'
import type { UiProjectGroup, UiThread } from '../src/types/codex'
import type { ThreadSortMode } from '../src/utils/threadOrder'

const project = (
  projectName: string,
  id: string,
  title: string,
  sectionId?: string | null,
  createdAtIso = '2026-12-28T10:00:00.000Z',
  updatedAtIso = '2026-12-29T10:00:00.000Z',
): UiProjectGroup => ({
  projectName,
  threads: [{
    id, title, projectName, path: '', cwd: `/work/${projectName}`, ...(sectionId !== undefined ? { sectionId } : {}),
    hasWorktree: false, createdAtIso, updatedAtIso,
    preview: title, unread: false, inProgress: false, runtimeStatus: 'ready',
  } satisfies UiThread],
})

const groups = ref([
  project('alpha', 'thread-a', 'Alpha conversation', 'section-work'),
  project('beta', 'thread-b', 'Beta conversation'),
])
const threadSortMode = ref<ThreadSortMode>('updated')
const isActivityView = ref(false)

declare global {
  interface Window {
    __threadSectionFixture: {
      replace(groups: UiProjectGroup[], mode: ThreadSortMode): void
      reverseProjects(): void
      setSortMode(mode: ThreadSortMode): void
      setActivityView(active: boolean): void
    }
  }
}

window.__threadSectionFixture = {
  replace(nextGroups, mode) {
    groups.value = nextGroups
    threadSortMode.value = mode
  },
  reverseProjects() {
    groups.value = groups.value.slice().reverse()
  },
  setSortMode(mode) {
    threadSortMode.value = mode
  },
  setActivityView(active) {
    isActivityView.value = active
  },
}

const app = createApp({
  setup() {
    const pinnedThreads = usePinnedThreads()
    return () => h(SidebarThreadTree, {
      isActivityView: isActivityView.value,
      groups: groups.value,
      configuredProjectRoots: ['/work/alpha', '/work/beta'],
      projectRootRealPaths: {},
      threadSortMode: threadSortMode.value,
      projectDisplayNameById: {},
      projectGitRepoByName: {},
      projectCwdByName: { alpha: '/work/alpha', beta: '/work/beta' },
      selectedThreadId: '',
      pinnedThreads,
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
      'onSet-thread-sort-mode': mode => { threadSortMode.value = mode },
    })
  },
})

app.mount('#app')
