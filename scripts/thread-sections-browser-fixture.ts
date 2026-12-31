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
const selectedThreadId = ref('')
const configuredProjectRoots = ref(['/work/alpha', '/work/beta'])
const searchQuery = ref('')

declare global {
  interface Window {
    __threadSectionFixture: {
      replace(groups: UiProjectGroup[], mode: ThreadSortMode): void
      reverseProjects(): void
      setSortMode(mode: ThreadSortMode): void
      setActivityView(active: boolean): void
      setViewport(height: number): void
      setRoots(roots: string[]): void
      search(query: string): void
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
  setViewport(height) {
    const viewport = document.getElementById('app')!
    viewport.classList.toggle('sidebar-scrollable', height > 0)
    viewport.style.height = height > 0 ? height + 'px' : ''
    viewport.style.overflowY = height > 0 ? 'auto' : ''
    window.scrollTo(0, 0)
  },
  setRoots(roots) {
    configuredProjectRoots.value = roots
  },
  search(query) {
    searchQuery.value = query
  },
}

const app = createApp({
  setup() {
    const pinnedThreads = usePinnedThreads()
    return () => h(SidebarThreadTree, {
      isActivityView: isActivityView.value,
      groups: groups.value,
      configuredProjectRoots: configuredProjectRoots.value,
      projectRootRealPaths: {},
      threadSortMode: threadSortMode.value,
      projectDisplayNameById: {},
      projectGitRepoByName: {},
      projectCwdByName: { alpha: '/work/alpha', beta: '/work/beta' },
      selectedThreadId: selectedThreadId.value,
      onSelect: id => { selectedThreadId.value = id },
      pinnedThreads,
      ensureThreadSummaryLoaded: async () => true,
      archiveThread: async () => true,
      performThreadAction: async () => undefined,
      getThreadReply: () => '',
      isLoading: false,
      isThreadListFullyLoaded: true,
      hasMoreThreadHistory: false,
      isLoadingMoreThreadHistory: false,
      searchQuery: searchQuery.value,
      searchMatchedThreadIds: null,
      'onSet-thread-sort-mode': mode => { threadSortMode.value = mode },
    })
  },
})

app.mount('#app')
