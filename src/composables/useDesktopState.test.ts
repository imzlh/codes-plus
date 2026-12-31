import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildWorkspaceRootsProjectOrderState,
  collectWorkspaceRootPathsForProjectRemoval,
  filterGroupsByWorkspaceRoots,
  findAdjacentThreadId,
  insertTurnSummaryMessages,
  removeThreadFromGroups,
  isThreadUnreadByLastRead,
  expectedActiveTurnMismatch,
  ThreadGoalSubmissionError,
  useDesktopState,
} from './useDesktopState'
import type { ReasoningEffort, UiMessage, UiModelOption, UiProjectGroup } from '../types/codex'
import type { WorkspaceRootsState } from '../api/codexGateway'
import { normalizeThreadGroupsV2, normalizeThreadMessagesV2, readThreadRuntimeStatus } from '../api/normalizers/v2'
import { turnErrorAttemptMessage, turnErrorMessage } from '../api/threadErrors'
import { projectTitle, sidebarProjects } from '../utils/threadOrder'
import { transcriptItemKey } from '../utils/turnActivity'
import { buildConversationEntries } from '../components/content/threadWorkedGrouping'
import { retryablePrompt, threadErrorAction } from '../components/content/threadErrorPresentation'
import { subagentPanelRows } from '../components/content/subagentStatus'
import { createDraftSubmissions } from '../components/content/threadComposerDraft'
import { ToolNotificationPreview } from '../server/toolOutputProjection'

const gatewayMocks = vi.hoisted(() => ({
  archiveThread: vi.fn(),
  compactThread: vi.fn(),
  deleteProjectSessions: vi.fn(),
  deleteThreadSession: vi.fn(),
  forkThread: vi.fn(),
  getAccountRateLimits: vi.fn(),
  getAvailableCollaborationModes: vi.fn(),
  getAvailableModelIds: vi.fn(),
  getEffectiveModelCatalog: vi.fn(),
  getCurrentModelConfig: vi.fn(),
  getOlderThreadMessages: vi.fn(),
  getPendingServerRequests: vi.fn(),
  getSkillsList: vi.fn(),
  getThreadDetail: vi.fn(),
  getThreadTurnChanges: vi.fn(),
  getThreadSummary: vi.fn(),
  getThreadGroupsPage: vi.fn(),
  getThreadQueueState: vi.fn(),
  getThreadTitleCache: vi.fn(),
  getWorkspaceRootsState: vi.fn(),
  generateThreadTitle: vi.fn(),
  interruptThreadTurn: vi.fn(),
  isStepModelSwitchingEnabled: vi.fn(),
  listLoadedThreads: vi.fn(),
  persistThreadTitle: vi.fn(),
  renameThread: vi.fn(),
  replyToServerRequest: vi.fn(),
  restartCodexCli: vi.fn(),
  resumeThread: vi.fn(),
  revertThreadFileChanges: vi.fn(),
  revertThread: vi.fn(),
  setCodexSpeedMode: vi.fn(),
  saveModelCatalogConfig: vi.fn(),
  addQueuedThreadMessage: vi.fn(),
  reorderQueuedThreadMessage: vi.fn(),
  removeQueuedThreadMessage: vi.fn(),
  setWorkspaceRootsState: vi.fn(),
  startThread: vi.fn(),
  startThreadTurn: vi.fn(),
  steerThreadTurn: vi.fn(),
  updateThreadReadState: vi.fn(),
  updateThreadRunSettings: vi.fn(),
  updateTurnRunSettings: vi.fn(),
  updateThreadGoalSettings: vi.fn(),
  subscribeCodexNotifications: vi.fn(),
}))

const goalMocks = vi.hoisted(() => ({
  getThreadGoal: vi.fn(),
  setThreadGoal: vi.fn(),
  clearThreadGoal: vi.fn(),
}))

vi.mock('../api/codexGateway', async (importOriginal) => {
  const { getThreadHistoryPageLimit, pickCodexRateLimitSnapshot } = await importOriginal<typeof import('../api/codexGateway')>()
  return { ...gatewayMocks, getThreadHistoryPageLimit, pickCodexRateLimitSnapshot }
})

vi.mock('../api/threadGoal', async () => {
  const actual = await vi.importActual<typeof import('../api/threadGoal')>('../api/threadGoal')
  return {
    ...actual,
    getThreadGoal: goalMocks.getThreadGoal,
    setThreadGoal: goalMocks.setThreadGoal,
    clearThreadGoal: goalMocks.clearThreadGoal,
  }
})

function thread(id: string, cwd: string, options: { hasWorktree?: boolean } = {}) {
  return {
    id,
    title: id,
    projectName: cwd ? cwd.split('/').at(-1) || cwd : 'Projectless',
    path: '',
    cwd,
    hasWorktree: options.hasWorktree ?? false,
    createdAtIso: '2026-04-28T00:00:00.000Z',
    updatedAtIso: '2026-04-28T00:00:00.000Z',
    preview: '',
    unread: false,
    inProgress: false,
  }
}

function goalSnapshot(threadId: string, objective: string): import('../api/threadGoal').ThreadGoal {
  return {
    threadId,
    objective,
    status: 'active',
    tokenBudget: null,
    tokensUsed: 12,
    timeUsedSeconds: 30,
    createdAt: 1_798_000_000,
    updatedAt: 1_798_000_030,
  }
}

describe('expected active turn mismatch parsing', () => {
  it.each([
    [new Error('expected active turn id `expected` but found `actual`'), 'expected', 'actual'],
    [new Error('ExpectedTurnMismatch { actual: "actual" }'), 'expected-from-request', 'actual'],
    [new Error('ExpectedTurnMismatch { expected: "expected", actual: "actual" }'), 'expected', 'actual'],
  ])('extracts only the actual active turn and validates the submitted id (%s)', (cause, submittedExpectedTurnId, actual) => {
    expect(expectedActiveTurnMismatch(cause, submittedExpectedTurnId)).toEqual({
      expected: submittedExpectedTurnId === 'expected-from-request' ? submittedExpectedTurnId : 'expected',
      actual,
    })
  })

  it.each([
    'expected turn id expected but found actual',
    'the active turn changed to actual',
    'ExpectedTurnMismatch { expected: "expected" }',
    'ExpectedTurnMismatch { actual: "actual" }',
  ])('rejects ambiguous or non-mismatch errors: %s', message => {
    expect(expectedActiveTurnMismatch(new Error(message))).toBeNull()
  })
})

describe('sidebar ordering', () => {
  const refresh = { includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true }

  it('recovers the unique moved project in saved order without registering historical working directories', async () => {
    installTestWindow()
    const current = '/fixtures/user/editor'
    const old = '/fixtures/user/文档/notes'
    const moved = '/fixtures/user/notes'
    const history = '/fixtures/user/client'
    const roots = {
      order: [current, old], projectOrder: [current, history, moved, old], labels: { [old]: 'Notes' }, active: [current, old],
      rootRealPaths: { [old]: null, [current]: current, [moved]: moved, [history]: history },
    }
    gatewayMocks.getWorkspaceRootsState.mockResolvedValue(roots)
    gatewayMocks.setWorkspaceRootsState.mockImplementation(async (next) => { Object.assign(roots, next) })
    setupRefreshMocks([{ projectName: 'mixed', threads: [
      thread('other', history), thread('main', current), thread('latest', moved), thread('same-name', '/somewhere/notes'),
    ] }])
    const state = useDesktopState()
    await state.refreshAll(refresh)
    expect(state.configuredProjectRoots.value).toEqual([current, moved])
    expect(state.projectDisplayNameById.value[moved]).toBe('Notes')
    const projects = sidebarProjects(state.projectGroups.value, state.configuredProjectRoots.value, state.projectRootRealPaths.value)
    expect(projects.map((group) => group.threads.map((item) => item.id))).toEqual([['main'], ['latest']])
    expect(gatewayMocks.setWorkspaceRootsState).not.toHaveBeenCalled()
    state.reorderProjects([moved, current])
    await state.refreshAll(refresh)
    expect(roots.order).toEqual([current, old])
    expect(roots.projectOrder).toEqual([moved, history, current, old])
    await state.removeProject(moved)
    expect(roots.projectOrder).toEqual([history, current])
    expect(roots.order).toEqual([current])
    expect(roots.active).toEqual([current])
    const reloaded = useDesktopState()
    await reloaded.refreshAll(refresh)
    expect(reloaded.configuredProjectRoots.value).toEqual([current])
    expect(reloaded.projectGroups.value.flatMap((group) => group.threads)).toHaveLength(4)
    gatewayMocks.setWorkspaceRootsState.mockReset()
  })

  it('does not guess between same-named replacements or register projects from history alone', async () => {
    installTestWindow()
    const old = '/old/api'
    const left = '/one/api'
    const right = '/two/api'
    const tagged = '/three/api'
    const explicit = '/four/app'
    const cwdOnly = '/elsewhere/library'
    const roots = {
      order: [old], projectOrder: [right, left, tagged, explicit, old], labels: { [tagged]: 'API' }, active: [explicit],
      rootRealPaths: { [old]: null, [left]: left, [right]: right, [tagged]: tagged, [explicit]: explicit },
    }
    gatewayMocks.getWorkspaceRootsState.mockResolvedValue(roots)
    setupRefreshMocks([{ projectName: 'api', threads: [thread('one', left), thread('two', right), thread('other', cwdOnly)] }])
    const state = useDesktopState()
    await state.refreshAll(refresh)
    expect(state.configuredProjectRoots.value).toEqual([tagged, explicit])
    state.pinProjectToTop(explicit)
    await state.refreshAll(refresh)
    expect(gatewayMocks.setWorkspaceRootsState).toHaveBeenCalledWith(expect.objectContaining({
      order: [old], active: [explicit], projectOrder: [explicit, right, left, tagged, old],
    }))
    await state.removeProject(tagged)
    expect(gatewayMocks.setWorkspaceRootsState).toHaveBeenLastCalledWith(expect.objectContaining({
      order: [old], labels: {}, projectOrder: [right, left, explicit, old],
    }))
  })

  it('hides missing folders while keeping their history and preserving unshown roots on reorder', async () => {
    installTestWindow()
    const current = '/fixtures/user/editor'
    const missing = '/fixtures/user/文档/editor'
    const empty = '/fixtures/user/notes'
    const remote = { id: 'remote', label: 'Remote', hostId: 'other', remotePath: '/other/editor' }
    const roots = {
      order: [current, missing, empty], labels: { [missing]: 'Old' }, active: [current],
      projectOrder: [current, remote.id, missing, empty], remoteProjects: [remote],
      rootRealPaths: { [current]: current, [missing]: null, [empty]: empty },
    }
    gatewayMocks.getWorkspaceRootsState.mockResolvedValue(roots)
    setupRefreshMocks([{ projectName: 'editor', threads: [thread('live', current), thread('old', missing), thread('external', '/other/editor')] }])
    const state = useDesktopState()
    await state.refreshAll(refresh)
    expect(state.configuredProjectRoots.value).toEqual([current, empty])
    expect(projectTitle(current, state.configuredProjectRoots.value, state.projectDisplayNameById.value)).toBe('editor')
    expect(state.projectGroups.value.flatMap((group) => group.threads.map((item) => item.id))).toEqual(['live', 'old', 'external'])
    expect(gatewayMocks.setWorkspaceRootsState).not.toHaveBeenCalled()
    state.reorderProjects([empty, current])
    await state.refreshAll(refresh)
    expect(state.configuredProjectRoots.value).toEqual([empty, current])
    expect(gatewayMocks.setWorkspaceRootsState).toHaveBeenCalledWith({
      order: [empty, missing, current], active: [current], labels: roots.labels,
      projectOrder: [empty, remote.id, missing, current], remoteProjects: [remote],
    })
  })

  it('combines aliases for display without merging history or unrelated folders with the same name', async () => {
    installTestWindow()
    const project = '/work/first/api'
    const alias = '/links/api'
    const other = '/work/second/api'
    const order = [project, alias, other]
    const paths = { [project]: project, [alias]: project, [other]: other }
    gatewayMocks.getWorkspaceRootsState.mockResolvedValue({ order, rootRealPaths: paths, labels: {}, active: [], projectOrder: order })
    const latest = { ...thread('latest', alias), updatedAtIso: '2026-07-11T12:00:00.000Z' }
    setupRefreshMocks([{ projectName: 'api', threads: [thread('first', project), latest, thread('second', other)] }])
    const state = useDesktopState()
    await state.refreshAll(refresh)
    const roots = state.configuredProjectRoots.value
    expect(roots).toEqual([project, other])
    expect(roots.map((root) => projectTitle(root, roots, {}))).toEqual(['first/api', 'second/api'])
    const projects = sidebarProjects(state.projectGroups.value, roots, paths)
    expect(projects.map((group) => group.threads.map((item) => item.id))).toEqual([['latest', 'first'], ['second']])
    expect(state.projectGroups.value.map((group) => group.projectName)).toEqual(order)
    expect(projects[0].threads[0].cwd).toBe(alias)
    state.reorderProjects([other, project])
    await state.refreshAll(refresh)
    expect(state.configuredProjectRoots.value).toEqual([other, project])
    expect(gatewayMocks.setWorkspaceRootsState).toHaveBeenCalledWith(expect.objectContaining({
      order: [other, project, alias], projectOrder: [other, project, alias],
    }))
    await state.removeProject(project)
    expect(state.configuredProjectRoots.value).toEqual([other])
    expect(gatewayMocks.setWorkspaceRootsState).toHaveBeenLastCalledWith(expect.objectContaining({
      order: [other], projectOrder: [other],
    }))
  })

  it('keeps named projects in workspace order across status changes, search, and tied list updates', async () => {
    installTestWindow()
    const first = '/projects/first/api'
    const second = '/projects/second/api'
    const empty = '/projects/empty'
    const primary = { ...thread('z', first), recencyAtIso: '2026-07-10T12:00:00.000Z' }
    const peer = { ...primary, id: 'a', title: 'a' }
    const other = thread('other', second)
    const history = thread('outside', '/history')
    const roots = { order: [first, second, empty], labels: {}, active: [second], projectOrder: [second, empty, first] }
    gatewayMocks.getWorkspaceRootsState.mockResolvedValue(roots)
    setupRefreshMocks([{ projectName: first, threads: [primary, peer] }, { projectName: second, threads: [other] }])
    const state = useDesktopState()
    await state.refreshAll(refresh)
    expect(state.configuredProjectRoots.value).toEqual([second, empty, first])
    expect(state.projectGroups.value.map((group) => group.projectName)).toEqual([second, first])
    state.primeSelectedThread('z')
    state.insertThreadSummaries([history, { ...thread('child', second), parentThreadId: 'other' }])
    const newest = { ...thread('new', first), recencyAtIso: '2026-07-10T12:04:00.000Z' }
    setupRefreshMocks([{ projectName: first, threads: [
      { ...peer, updatedAtIso: '2026-07-11T12:00:00.000Z', inProgress: true }, newest, primary,
    ] }])
    await state.refreshAll(refresh)
    expect(state.projectGroups.value.map((group) => group.projectName)).toEqual([second, first, '/history'])
    expect(state.projectGroups.value[1]?.threads.map((item) => item.id)).toEqual(['new', 'a', 'z'])
    expect(state.configuredProjectRoots.value).toEqual([second, empty, first])
    expect(gatewayMocks.setWorkspaceRootsState).not.toHaveBeenCalled()
    state.reorderProjects([first, second, empty])
    await state.refreshAll(refresh)
    expect(state.configuredProjectRoots.value).toEqual([first, second, empty])
    expect(gatewayMocks.setWorkspaceRootsState).toHaveBeenCalledWith(expect.objectContaining({
      order: [first, second, empty], projectOrder: [first, second, empty],
    }))
    await state.removeProject(first)
    expect(state.configuredProjectRoots.value).toEqual([second, empty])
    expect(state.selectedThread.value?.id).toBe('z')
  })

  it.each(['updated', 'created'] as const)('keeps live updates on the right rows after paging and a background turn (%s)', async mode => {
    const { emit } = installRealtimeWindow()
    vi.setSystemTime(new Date('2026-07-11T00:00:00.000Z'))
    const cwd = '/tmp/project'
    const selected = { ...thread('selected', cwd), createdAtIso: '2026-05-01T00:00:00.000Z',
      recencyAtIso: '2026-05-01T00:00:00.000Z' }
    const background = thread('background', cwd)
    const other = thread('other', '/tmp/other')
    const groups = [{ projectName: cwd, threads: [selected] }, { projectName: other.cwd, threads: [other] }]
    setupRefreshMocks(groups)
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups, nextCursor: 'older' })
    const state = useDesktopState()
    state.primeSelectedThread(selected.id)
    expect(state.selectedThread.value).toBeNull()
    await state.refreshAll(refresh)
    if (mode === 'created') await state.setThreadSortMode(mode)
    gatewayMocks.getThreadGroupsPage.mockResolvedValueOnce({
      groups: [{ projectName: cwd, threads: [background] }], nextCursor: null,
    })
    await state.loadMoreThreadHistory()
    state.startRealtimeSync()
    const before = state.projectGroups.value
    expect(state.selectedThread.value).toBe(before[0].threads[0])
    expect(before[0].threads.map(row => row.id)).toEqual(['selected', 'background'])
    emit('turn/started', { threadId: background.id, turn: { id: 'bg-turn', status: 'inProgress' } })
    expect(state.getListedThread(background.id)?.runtimeStatus).toBe('working')
    emit('turn/completed', { threadId: background.id, turn: { id: 'bg-turn', status: 'completed' } })
    const after = state.projectGroups.value
    expect(after[0].threads.map(row => row.id)).toEqual(mode === 'updated' ? ['background', 'selected'] : ['selected', 'background'])
    expect(before[0].threads[1]).toMatchObject({ id: 'background', inProgress: false, runtimeStatus: 'idle' })
    expect(after[1]).toBe(before[1])
    expect(state.selectedThread.value).toBe(before[0].threads[0])
    emit('thread/name/updated', { threadId: selected.id, threadName: 'Renamed' })
    expect(state.selectedThread.value).toMatchObject({ id: selected.id, title: 'Renamed' })
    expect(state.getListedThread(background.id)).toMatchObject({ id: background.id, runtimeStatus: 'ready', unread: true })
    emit('thread/archived', { threadId: background.id })
    expect(state.getListedThread(background.id)).toBeUndefined()
    expect(state.selectedThread.value).toBe(state.projectGroups.value[0].threads[0])
  })

  it('changes page sort keys without adopting late pages or reusing their cursor', async () => {
    installTestWindow()
    const a = { ...thread('recent', '/tmp/app'), recencyAtIso: '2026-07-11T00:00:00.000Z' }
    const b = { ...thread('created', '/tmp/app'), createdAtIso: '2026-07-10T00:00:00.000Z' }
    const groups = [{ projectName: '/tmp/app', threads: [a, b] }]
    setupRefreshMocks(groups)
    let finishOldPage!: (page: { groups: UiProjectGroup[]; nextCursor: string }) => void
    gatewayMocks.getThreadGroupsPage
      .mockResolvedValueOnce({ groups, nextCursor: 'recent-page' })
      .mockReturnValueOnce(new Promise((resolve) => { finishOldPage = resolve }))
      .mockResolvedValueOnce({ groups, nextCursor: 'created-page' })
    const state = useDesktopState()
    await state.refreshAll(refresh)
    expect(state.projectGroups.value[0]?.threads[0]?.id).toBe('recent')
    const pending = state.loadMoreThreadHistory()
    await state.setThreadSortMode('created')
    finishOldPage({ groups: [{ projectName: 'stale', threads: [thread('stale', '/tmp/stale')] }], nextCursor: 'stale-cursor' })
    await pending
    await state.loadMoreThreadHistory()
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenLastCalledWith('created-page', 100, 'created')
    expect(state.projectGroups.value.flatMap((group) => group.threads.map((item) => item.id))).toEqual(['created', 'recent'])
    expect(useDesktopState().threadSortMode.value).toBe('created')
  })
})

describe('realtime plan items', () => {
  it('replaces streamed plan deltas with the authoritative completed plan item', async () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startRealtimeSync()

    emitNotification({
      method: 'item/plan/delta',
      params: {
        threadId: 'thread-a',
        turnId: 'turn-1',
        itemId: 'plan-item-1',
        delta: '## Plan\n- [ ] Old step',
      },
      atIso: '2026-12-17T10:00:00.000Z',
    })

    expect(state.messages.value).toEqual([
      expect.objectContaining({
        id: 'turn-1:plan',
        messageType: 'plan.live',
        text: '## Plan\n- [ ] Old step',
      }),
    ])

    emitNotification({
      method: 'item/completed',
      params: {
        threadId: 'thread-a',
        turnId: 'turn-1',
        item: {
          type: 'plan',
          id: 'plan-item-1',
          text: '## Final plan\n- [x] Corrected step\n- [ ] Added step',
        },
      },
      atIso: '2026-12-17T10:00:01.000Z',
    })

    expect(state.messages.value).toHaveLength(1)
    expect(state.messages.value[0]).toMatchObject({
      id: 'turn-1:plan',
      messageType: 'plan',
      text: '## Final plan\n- [x] Corrected step\n- [ ] Added step',
      turnId: 'turn-1',
      plan: {
        explanation: '## Final plan',
        steps: [
          { step: 'Corrected step', status: 'completed' },
          { step: 'Added step', status: 'pending' },
        ],
        isStreaming: false,
        presentation: 'dock',
      },
    })
  })
})

describe('thread goal state races', () => {
  beforeEach(() => {
    gatewayMocks.listLoadedThreads.mockResolvedValue([])
    goalMocks.getThreadGoal.mockResolvedValue(null)
  })

  const idleThread = {
    model: 'gpt-5.4', reasoningEffort: 'high', messages: [], runtimeStatus: 'idle', inProgress: false,
    activeTurnId: '', activeTurnReasoningEffort: '', activeTurnStartedAtMs: null,
    activeTurnReasoningSummary: '', hasMoreOlder: false, turnIndexByTurnId: {},
  }

  function budgetLimitedGoal(threadId: string) {
    return { ...goalSnapshot(threadId, 'Finish the pending tests'), status: 'budgetLimited' as const,
      tokenBudget: 12_000, tokensUsed: 2_100_000 }
  }

  it.each([null, 2_200_000])('resumes the same exhausted goal with the explicitly chosen budget %s and no turn or settings mutation', async (tokenBudget) => {
    const { emit } = installRealtimeWindow()
    const id = 'goal-budget-resume'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    state.startRealtimeSync()
    emit('turn/started', { threadId: id, turn: { id: 'persistent-turn', status: 'inProgress' } })
    const limited = budgetLimitedGoal(id)
    emit('thread/goal/updated', { threadId: id, goal: limited })
    const active = { ...limited, status: 'active' as const, tokenBudget }
    goalMocks.getThreadGoal.mockResolvedValueOnce(limited)
    goalMocks.setThreadGoal.mockResolvedValueOnce(active)

    await expect(state.updateThreadGoal(id, { status: 'active', tokenBudget }, {
      modelId: 'different-model', reasoningEffort: 'high', permissionOverrides: { permissions: ':danger-full-access' },
    }, { expected: limited })).resolves.toEqual(active)

    expect(goalMocks.getThreadGoal).toHaveBeenCalledExactlyOnceWith(id)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledExactlyOnceWith(id, { status: 'active', tokenBudget })
    expect(state.selectedThreadGoal.value).toEqual(active)
    expect(gatewayMocks.listLoadedThreads).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.updateThreadGoalSettings).not.toHaveBeenCalled()
    expect(gatewayMocks.startThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.interruptThreadTurn).not.toHaveBeenCalled()
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedThreadGoal.value?.tokensUsed).toBe(limited.tokensUsed)
    state.stopRealtimeSync()
  })

  async function openBudgetGoal() {
    const { emit } = installRealtimeWindow()
    const id = 'goal-budget-cold'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    state.startRealtimeSync()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...idleThread, runtimeStatus: 'notLoaded' })
    await state.loadMessages(id)
    const limited = budgetLimitedGoal(id)
    const patch = { status: 'active' as const, tokenBudget: 2_200_000 }
    const active = { ...limited, ...patch }
    emit('thread/goal/updated', { threadId: id, goal: limited })
    goalMocks.getThreadGoal.mockResolvedValueOnce(limited)
    goalMocks.setThreadGoal.mockResolvedValueOnce(active)
    const resume = () => state.updateThreadGoal(id, patch, undefined, { expected: limited })
    return { id, state, emit, resume, active, patch }
  }

  it('loads a cold writer once after budget confirmation even when the matching SSE echo follows the ACK', async () => {
    const { id, state, emit, resume, active, patch } = await openBudgetGoal()
    gatewayMocks.listLoadedThreads.mockImplementationOnce(async () => {
      emit('thread/goal/updated', { threadId: id, goal: active })
      return []
    })
    gatewayMocks.resumeThread.mockImplementationOnce(async () => {
      emit('turn/started', { threadId: id, turn: { id: 'continued', status: 'inProgress' } })
      return idleThread
    })
    await expect(resume()).resolves.toEqual(active)
    expect(goalMocks.getThreadGoal).toHaveBeenCalledExactlyOnceWith(id)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledExactlyOnceWith(id, patch)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.listLoadedThreads).toHaveBeenCalledTimes(1)
    expect(goalMocks.setThreadGoal.mock.invocationCallOrder[0]).toBeLessThan(gatewayMocks.listLoadedThreads.mock.invocationCallOrder[0])
    expect(gatewayMocks.listLoadedThreads.mock.invocationCallOrder[0]).toBeLessThan(gatewayMocks.resumeThread.mock.invocationCallOrder[0])
    expect(gatewayMocks.resumeThread).toHaveBeenCalledExactlyOnceWith(id)
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(gatewayMocks.updateThreadGoalSettings).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each(['loaded', 'started', 'approval', 'switched'])('skips the cold writer if the thread is %s during the ownership check', async (event) => {
    const { id, state, emit, resume } = await openBudgetGoal()
    gatewayMocks.listLoadedThreads.mockImplementationOnce(async () => {
      if (event === 'loaded') return [id]
      if (event === 'started') emit('turn/started', { threadId: id, turn: { id: 'existing', status: 'inProgress' } })
      if (event === 'approval') emit('server/request', {
        id: 11, method: 'item/commandExecution/requestApproval', params: { threadId: id, turnId: 'existing', itemId: 'cmd' },
      })
      if (event === 'switched') {
        state.primeSelectedThread('another-thread')
        state.primeSelectedThread(id)
      }
      return []
    })
    await resume()
    expect(gatewayMocks.listLoadedThreads).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each(['replaced', 'cleared', 'exhausted'])('honours a newer %s goal while verifying a cold writer', async (event) => {
    const { id, state, emit, resume, active } = await openBudgetGoal()
    const latest = event === 'cleared' ? null : event === 'replaced'
      ? { ...active, objective: 'Different objective' }
      : { ...active, status: 'budgetLimited', tokensUsed: active.tokenBudget }
    gatewayMocks.listLoadedThreads.mockImplementationOnce(async () => {
      emit('thread/goal/updated', { threadId: id, goal: active })
      if (latest) emit('thread/goal/updated', { threadId: id, goal: latest })
      else emit('thread/goal/cleared', { threadId: id })
      return []
    })
    await expect(resume()).rejects.toThrow(event === 'exhausted' ? 'budget is still exhausted' : 'goal has changed')
    expect(state.selectedThreadGoal.value).toEqual(latest)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('keeps the saved budget and reports a cold writer failure', async () => {
    const { state, resume, active } = await openBudgetGoal()
    gatewayMocks.resumeThread.mockRejectedValueOnce(new Error('Unavailable'))
    await expect(resume()).rejects.toThrow('budget was updated, but the thread could not resume: Unavailable')
    expect(state.selectedThreadGoal.value).toEqual(active)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('preserves the saved budget when editing the wording of an exhausted goal', async () => {
    installTestWindow()
    const id = 'goal-budget-replace'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    const limited = budgetLimitedGoal(id)
    const patch = { objective: 'New objective', status: 'active' as const }
    const updated = { ...limited, objective: patch.objective }
    gatewayMocks.listLoadedThreads.mockResolvedValueOnce([id])
    goalMocks.getThreadGoal.mockResolvedValueOnce(limited)
    goalMocks.setThreadGoal.mockResolvedValueOnce(updated)
    await expect(state.updateThreadGoal(id, patch, undefined, { expected: limited })).resolves.toEqual(updated)
    expect(state.selectedThreadGoal.value).toEqual(updated)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledExactlyOnceWith(id, patch)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
  })

  it.each(['active', 'paused', 'budgetLimited', 'complete'] as const)('starts a different /goal without inheriting the %s goal cap', async status => {
    installTestWindow()
    const id = 'capped-goal-command'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    const previous = { ...budgetLimitedGoal(id), status }
    const objective = 'Verify the new design'
    gatewayMocks.listLoadedThreads.mockResolvedValueOnce([id])
    goalMocks.getThreadGoal.mockResolvedValueOnce(previous)
    goalMocks.setThreadGoal.mockResolvedValueOnce({ ...previous, objective, status: 'active', tokenBudget: null })
    await state.submitGoalCommand(id, objective, { expected: previous, appendTranscriptItem: true })
    expect(goalMocks.setThreadGoal).toHaveBeenCalledExactlyOnceWith(id, { objective, status: 'active', tokenBudget: null })
    expect(state.selectedThreadGoal.value).toMatchObject({ objective, tokenBudget: null, tokensUsed: previous.tokensUsed })
    expect(goalMocks.clearThreadGoal).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
  })

  it('starts a fresh goal after completion without clearing the thread or reusing a previous limit', async () => {
    installTestWindow()
    const id = 'same-completed-goal'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    const previous = { ...budgetLimitedGoal(id), status: 'complete' as const }
    const next = { ...goalSnapshot(id, previous.objective), createdAt: previous.createdAt + 100 }
    gatewayMocks.listLoadedThreads.mockResolvedValueOnce([id])
    goalMocks.getThreadGoal.mockResolvedValueOnce(previous)
    goalMocks.setThreadGoal.mockResolvedValueOnce(next)
    await state.submitGoalCommand(id, previous.objective, { expected: previous, appendTranscriptItem: true })
    expect(goalMocks.setThreadGoal).toHaveBeenCalledExactlyOnceWith(id, {
      objective: previous.objective, status: 'active', tokenBudget: null,
    })
    expect(goalMocks.clearThreadGoal).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(state.selectedThreadGoal.value).toEqual(next)
    expect(state.selectedThreadGoalDisplay.value?.answerMessageKey).toBeNull()
  })

  it('preserves a paused budget when resubmitting the same /goal and rejects a stale replacement', async () => {
    installTestWindow()
    const id = 'same-goal-command'
    const state = useDesktopState()
    const active = { ...goalSnapshot(id, 'Keep testing'), tokenBudget: 42_000 }
    const paused = { ...active, status: 'paused' as const }
    gatewayMocks.listLoadedThreads.mockResolvedValueOnce([id]).mockResolvedValueOnce([id])
    goalMocks.getThreadGoal.mockResolvedValueOnce(paused).mockResolvedValueOnce({ ...active, tokenBudget: 55_000 })
    goalMocks.setThreadGoal.mockResolvedValueOnce(active)
    await state.submitGoalCommand(id, ' Keep testing ', { expected: paused, appendTranscriptItem: true })
    await expect(state.submitGoalCommand(id, 'Another goal', { expected: active, appendTranscriptItem: true }))
      .rejects.toThrow('goal has changed')
    expect(goalMocks.setThreadGoal).toHaveBeenCalledExactlyOnceWith(id, { objective: active.objective, status: 'active' })
  })

  it('refuses status-only and insufficient-budget resumes before any writer action', async () => {
    const { emit } = installRealtimeWindow()
    const id = 'goal-budget-noop'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    state.startRealtimeSync()
    const limited = budgetLimitedGoal(id)
    emit('thread/goal/updated', { threadId: id, goal: limited })
    await expect(state.submitGoalCommand(id, limited.objective, { expected: limited, appendTranscriptItem: true }))
      .rejects.toThrow('budget is still exhausted')
    await expect(state.updateThreadGoal(id, { status: 'active' })).rejects.toThrow('budget is still exhausted')
    await expect(state.updateThreadGoal(id, { status: 'active', tokenBudget: 15_000 }, {}, { expected: limited }))
      .rejects.toThrow('budget is still exhausted')
    expect(goalMocks.getThreadGoal).not.toHaveBeenCalled()
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.updateThreadGoalSettings).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('refuses an unchanged usage-limited goal before touching writer state', async () => {
    installTestWindow()
    const id = 'goal-usage-limited'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    const limited = { ...goalSnapshot(id, 'Wait for usage reset'), status: 'usageLimited' as const }
    goalMocks.getThreadGoal.mockResolvedValueOnce(limited)
    await state.refreshThreadGoal(id)
    await expect(state.updateThreadGoal(id, { status: 'active' }, {}, { expected: limited }))
      .rejects.toThrow('account usage')
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.updateThreadGoalSettings).not.toHaveBeenCalled()
  })

  it('rechecks the goal identity and current usage before raising an exhausted budget', async () => {
    const { emit } = installRealtimeWindow()
    const id = 'goal-budget-stale'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    state.startRealtimeSync()
    const limited = budgetLimitedGoal(id)
    emit('thread/goal/updated', { threadId: id, goal: limited })
    const latest = { ...limited, tokensUsed: 2_300_000 }
    goalMocks.getThreadGoal.mockResolvedValueOnce(latest)
    await expect(state.updateThreadGoal(id, { status: 'active', tokenBudget: 2_200_000 }, {}, { expected: limited }))
      .rejects.toThrow('budget is still exhausted')
    expect(state.selectedThreadGoal.value?.tokensUsed).toBe(latest.tokensUsed)

    const replaced = { ...latest, objective: 'A different goal with the same timestamp' }
    goalMocks.getThreadGoal.mockResolvedValueOnce(replaced)
    await expect(state.updateThreadGoal(id, { status: 'active', tokenBudget: null }, {}, { expected: limited }))
      .rejects.toThrow('goal has changed')
    expect(state.selectedThreadGoal.value).toEqual(replaced)
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('keeps a newer goal notification when the budget resume acknowledgement is stale', async () => {
    const { emit } = installRealtimeWindow()
    const id = 'goal-budget-stream'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    state.startRealtimeSync()
    const limited = budgetLimitedGoal(id)
    emit('thread/goal/updated', { threadId: id, goal: limited })
    const active = { ...limited, status: 'active' as const, tokenBudget: null }
    goalMocks.getThreadGoal.mockResolvedValueOnce(limited)
    goalMocks.setThreadGoal.mockImplementationOnce(async () => {
      emit('thread/goal/updated', { threadId: id, goal: active })
      emit('turn/started', { threadId: id, turn: { id: 'existing-goal-turn', status: 'inProgress' } })
      return limited
    })
    await expect(state.updateThreadGoal(id, { status: 'active', tokenBudget: null }, {}, { expected: limited }))
      .resolves.toEqual(active)
    expect(state.selectedThreadGoal.value).toEqual(active)
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('blocks a budget increase already exhausted by a newer usage notification', async () => {
    const { emit } = installRealtimeWindow()
    const id = 'goal-budget-recheck'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    state.startRealtimeSync()
    const limited = budgetLimitedGoal(id)
    const newer = { ...limited, tokensUsed: 2_300_000 }
    emit('thread/goal/updated', { threadId: id, goal: limited })
    goalMocks.getThreadGoal.mockImplementationOnce(async () => {
      emit('thread/goal/updated', { threadId: id, goal: newer })
      return limited
    })
    await expect(state.updateThreadGoal(id, { status: 'active', tokenBudget: 2_200_000 }, undefined, { expected: limited }))
      .rejects.toThrow('budget is still exhausted')
    expect(state.selectedThreadGoal.value).toEqual(newer)
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
    expect(gatewayMocks.listLoadedThreads).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each(['budgetLimited', 'usageLimited'] as const)('reports an unchanged %s result instead of claiming the goal resumed', async (status) => {
    const { emit } = installRealtimeWindow()
    const id = 'goal-budget-rejected'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    state.startRealtimeSync()
    const limited = budgetLimitedGoal(id)
    const stillLimited = { ...limited, status, tokenBudget: null }
    emit('thread/goal/updated', { threadId: id, goal: limited })
    goalMocks.getThreadGoal.mockResolvedValueOnce(limited)
    goalMocks.setThreadGoal.mockResolvedValueOnce(stillLimited)
    await expect(state.updateThreadGoal(id, { status: 'active', tokenBudget: null }, {}, { expected: limited }))
      .rejects.toThrow(status === 'budgetLimited' ? 'budget is still exhausted' : 'account usage')
    expect(state.selectedThreadGoal.value).toEqual(stillLimited)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('loads the runtime before activating a goal, then lets the server run it without an extra turn', async () => {
    installTestWindow()
    const id = 'thread-goal-existing'
    const goal = goalSnapshot(id, '继续推进开发')
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.resumeThread.mockResolvedValueOnce(idleThread)
    goalMocks.setThreadGoal.mockResolvedValueOnce(goal)

    await state.updateThreadGoal(id, { objective: goal.objective, status: 'active' }, {
      modelId: 'gpt-5.4', reasoningEffort: 'medium', serviceTier: null, permissionOverrides: { permissions: ':read-only' },
    })
    expect(gatewayMocks.resumeThread).toHaveBeenCalledWith(id, expect.objectContaining({
      modelId: 'gpt-5.4', reasoningEffort: 'medium', serviceTier: null, permissionOverrides: { permissions: ':read-only' },
    }))
    expect(gatewayMocks.updateThreadGoalSettings).toHaveBeenCalledExactlyOnceWith(id, 'gpt-5.4', 'medium', { permissions: ':read-only', serviceTier: null })
    expect(gatewayMocks.resumeThread.mock.invocationCallOrder[0]).toBeLessThan(gatewayMocks.updateThreadGoalSettings.mock.invocationCallOrder[0])
    expect(gatewayMocks.updateThreadGoalSettings.mock.invocationCallOrder[0]).toBeLessThan(goalMocks.setThreadGoal.mock.invocationCallOrder[0])
    expect(state.selectedThreadGoal.value).toEqual(goal)

    goalMocks.setThreadGoal.mockResolvedValueOnce({ ...goal, status: 'paused' }).mockResolvedValueOnce(goal)
    await state.updateThreadGoal(id, { status: 'paused' })
    goalMocks.getThreadGoal.mockResolvedValueOnce({ ...goal, status: 'paused' })
    await state.updateThreadGoal(id, { status: 'active' })
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
  })

  it('keeps the goal user bubble separate and maps completion to the last completed eligible turn', async () => {
    installTestWindow()
    const id = 'thread-goal-display'
    const goal = goalSnapshot(id, 'Review the project')
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.resumeThread.mockResolvedValueOnce(idleThread)
    goalMocks.setThreadGoal.mockResolvedValueOnce(goal)
    await state.submitGoalCommand(id, goal.objective, { expected: null, appendTranscriptItem: true }, {})
    expect(goalMocks.setThreadGoal).toHaveBeenCalledExactlyOnceWith(id, {
      objective: goal.objective, status: 'active', tokenBudget: null,
    })
    expect(state.selectedThreadGoalDisplay.value).toMatchObject({
      userMessageKey: null,
      answerMessageKey: null,
      synthetic: { message: { role: 'user', text: goal.objective }, index: 0 },
    })

    const completed = { ...goal, status: 'complete' as const, updatedAt: 1_798_000_030 }
    goalMocks.setThreadGoal.mockResolvedValueOnce(completed)
    await state.updateThreadGoal(id, { status: 'complete' })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...idleThread,
      messages: [
        { id: 'earlier-answer', role: 'assistant', text: 'Earlier answer', phase: 'final_answer', turnId: 'earlier', turnIndex: 0 },
        { id: 'goal-answer', role: 'assistant', text: 'Done', phase: 'final_answer', turnId: 'goal-turn', turnIndex: 2 },
      ],
      turnIndexByTurnId: { earlier: 0, unrelated: 1, 'goal-turn': 2 },
      turnTimingById: {
        earlier: { startedAt: 1_798_000_020, completedAt: 1_798_000_021, status: 'completed' },
        unrelated: { startedAt: 1_798_000_031, completedAt: 1_798_000_032, status: 'completed' },
        'goal-turn': { startedAt: 1_798_000_020, completedAt: 1_798_000_030, status: 'completed' },
      },
    })
    await state.loadMessages(id, { force: true })
    expect(state.selectedThreadGoalDisplay.value).toMatchObject({
      answerMessageKey: transcriptItemKey({ id: 'goal-answer', turnId: 'goal-turn' }),
      timeUsedSeconds: completed.timeUsedSeconds,
      synthetic: { message: { text: goal.objective }, index: 0 },
    })
  })

  it('rejects an oversized goal before creating, resuming or changing a thread', async () => {
    installTestWindow()
    const state = useDesktopState()
    const objective = '🧭'.repeat(4001)
    await expect(state.updateThreadGoal('existing', { objective, status: 'active' }, { modelId: 'gpt-5.4' })).rejects.toThrow('4000')
    await expect(state.sendMessageToNewThread(objective, '/tmp/project', [], [], [], { goalObjective: objective })).rejects.toThrow('4000')
    expect(gatewayMocks.startThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.updateThreadGoalSettings).not.toHaveBeenCalled()
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
  })

  it('anchors a goal after the correct repeated item and keeps it on a rejected replacement', async () => {
    installTestWindow()
    const id = 'thread-goal-repeated-id'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    const goal = goalSnapshot(id, 'Check the current build')
    const previous = ['first', 'second'].map((turnId, turnIndex) => ({
      id: 'answer', role: 'assistant', phase: 'final_answer', text: turnId, turnId, turnIndex,
    }))
    gatewayMocks.resumeThread.mockResolvedValueOnce({
      ...idleThread, messages: previous, turnIndexByTurnId: { first: 0, second: 1 },
    })
    goalMocks.setThreadGoal.mockResolvedValueOnce(goal)
    await state.updateThreadGoal(id, { objective: goal.objective, status: 'active' }, {}, {
      expected: null, appendTranscriptItem: true,
    })
    expect(state.selectedThreadGoalDisplay.value?.synthetic?.index).toBe(2)
    goalMocks.getThreadGoal.mockResolvedValueOnce(goal)
    goalMocks.setThreadGoal.mockRejectedValueOnce(new Error('Could not save'))
    await expect(state.updateThreadGoal(id, { objective: 'New', status: 'active' }, {}, {
      expected: goal, appendTranscriptItem: true,
    })).rejects.toThrow('Could not save')
    expect(state.selectedThreadGoalDisplay.value?.synthetic).toMatchObject({ index: 2, message: { text: goal.objective } })
  })

  it('waits for a live goal turn before marking its reused answer ID, even without a completion turnId', async () => {
    installTestWindow()
    const id = 'thread-goal-live-duplicate'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    let notify!: (notification: { method: string; params: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => { notify = callback; return vi.fn() })
    state.startRealtimeSync()
    const goal = goalSnapshot(id, 'Run tests')
    const earlier = { id: 'same', role: 'assistant', phase: 'final_answer', text: 'Earlier', turnId: 'first', turnIndex: 0 }
    gatewayMocks.resumeThread.mockResolvedValueOnce({
      ...idleThread, messages: [earlier], turnIndexByTurnId: { first: 0 },
      turnTimingById: { first: { startedAt: goal.createdAt, completedAt: goal.createdAt + 1, status: 'completed' } },
    })
    goalMocks.setThreadGoal.mockResolvedValueOnce(goal)
    await state.updateThreadGoal(id, { objective: goal.objective, status: 'active' }, {}, {
      expected: null, appendTranscriptItem: true,
    })
    const turn = { id: 'second', startedAt: goal.createdAt + 2, status: 'inProgress' }
    notify({ method: 'turn/started', params: { threadId: id, turn } })
    notify({ method: 'thread/goal/updated', params: { threadId: id, turnId: null, goal: { ...goal, status: 'complete' } } })
    expect(state.selectedThreadGoalDisplay.value?.answerMessageKey).toBeNull()
    notify({ method: 'item/completed', params: { threadId: id, turnId: turn.id,
      item: { id: 'same', type: 'agentMessage', phase: 'final_answer', text: 'Done' },
    } })
    notify({ method: 'turn/completed', params: { threadId: id, turn: { ...turn, status: 'completed', completedAt: goal.updatedAt + 7 } } })
    const display = state.selectedThreadGoalDisplay.value
    expect(display?.answerMessageKey).toBe(transcriptItemKey({ id: 'same', turnId: turn.id }))
    expect(display?.answerMessageKey).not.toBe(transcriptItemKey(earlier))
    expect(display?.synthetic?.index).toBe(1)
  })

  it('edits an already loaded active goal without a resume that could start the old goal', async () => {
    installTestWindow()
    const id = 'loaded-goal'
    const state = useDesktopState()
    const previous = goalSnapshot(id, 'Previous')
    const updated = goalSnapshot(id, 'New')
    gatewayMocks.listLoadedThreads.mockResolvedValueOnce([id])
    goalMocks.getThreadGoal.mockResolvedValueOnce(previous)
    goalMocks.setThreadGoal.mockResolvedValueOnce(updated)
    await state.updateThreadGoal(id, { objective: updated.objective, status: 'active' }, { modelId: 'gpt-5.4' }, { expected: previous })
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.updateThreadGoalSettings).toHaveBeenCalledTimes(1)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledExactlyOnceWith(id, { objective: updated.objective, status: 'active' })
  })

  it('refuses to pause a different goal that kept the original creation time', async () => {
    installTestWindow()
    const id = 'changed-before-confirm'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    const previous = goalSnapshot(id, 'Previous')
    const external = goalSnapshot(id, 'Updated elsewhere')
    goalMocks.getThreadGoal.mockResolvedValueOnce(external)
    await expect(state.updateThreadGoal(id, { objective: 'New', status: 'active' }, {}, { expected: previous })).rejects.toThrow('goal has changed')
    expect(state.selectedThreadGoal.value).toEqual(external)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.updateThreadGoalSettings).not.toHaveBeenCalled()
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
  })

  it.each([true, false])('pauses a confirmed unloaded goal before resuming it for replacement (allowed: %s)', async (allowed) => {
    installTestWindow()
    const id = 'unloaded-goal'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    const previous = goalSnapshot(id, 'Original')
    const paused = { ...previous, status: 'paused' as const }
    const next = { ...previous, objective: 'New' }
    const config = { permissionOverrides: { permissions: ':read-only' } }
    goalMocks.getThreadGoal.mockResolvedValueOnce({ ...previous, tokensUsed: 42 })
    goalMocks.setThreadGoal.mockResolvedValueOnce(paused)
    if (allowed) {
      gatewayMocks.resumeThread.mockResolvedValueOnce(idleThread)
      goalMocks.setThreadGoal.mockResolvedValueOnce(next)
    } else gatewayMocks.resumeThread.mockRejectedValueOnce(new Error('Permission rejected'))
    const onPaused = vi.fn()
    const pending = state.updateThreadGoal(id, { objective: next.objective, status: 'active' }, config, { expected: previous, onPaused })
    if (allowed) {
      await expect(pending).resolves.toEqual(next)
      expect(state.selectedThreadGoal.value).toEqual(next)
      expect(goalMocks.setThreadGoal).toHaveBeenLastCalledWith(id, { objective: next.objective, status: 'active' })
    } else {
      await expect(pending).rejects.toThrow('previous goal was paused. The replacement failed: Permission rejected')
      expect(state.selectedThreadGoal.value).toEqual(paused)
      expect(goalMocks.setThreadGoal).toHaveBeenCalledTimes(1)
      expect(gatewayMocks.updateThreadGoalSettings).not.toHaveBeenCalled()
    }
    expect(goalMocks.setThreadGoal).toHaveBeenNthCalledWith(1, id, { status: 'paused' })
    expect(onPaused).toHaveBeenCalledExactlyOnceWith(paused)
    expect(goalMocks.setThreadGoal.mock.invocationCallOrder[0]).toBeLessThan(gatewayMocks.resumeThread.mock.invocationCallOrder[0])
    expect(gatewayMocks.resumeThread).toHaveBeenCalledWith(id, expect.objectContaining(config))
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
  })

  it('waits for the opening goal read before deciding whether a command would replace a goal', async () => {
    installTestWindow()
    const id = 'thread-goal-before-open'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    const goal = goalSnapshot(id, 'Existing goal')
    goalMocks.getThreadGoal.mockResolvedValueOnce(goal)
    const initialRead = state.refreshThreadGoal(id, { silent: true })
    await expect(state.ensureThreadGoal(id)).resolves.toEqual(goal)
    await initialRead
    await expect(state.ensureThreadGoal(id)).resolves.toEqual(goal)
    expect(goalMocks.getThreadGoal).toHaveBeenCalledTimes(1)
    goalMocks.getThreadGoal.mockRejectedValueOnce(new Error('Failed to read goal'))
    await expect(state.ensureThreadGoal('unavailable')).resolves.toBeUndefined()
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
  })

  it('does not activate the goal if the requested permissions were rejected', async () => {
    installTestWindow()
    const id = 'thread-goal-permission'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.resumeThread.mockResolvedValueOnce(idleThread)
    gatewayMocks.updateThreadGoalSettings.mockRejectedValueOnce(new Error('Permissions unavailable'))
    await expect(state.updateThreadGoal(id, { status: 'active' }, { permissionOverrides: { permissions: ':read-only' } }))
      .rejects.toThrow('Permissions unavailable')
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
  })

  it('protects a live turn that started while the goal resume reply was in flight', async () => {
    installTestWindow()
    const id = 'thread-goal-live'
    const goal = goalSnapshot(id, 'Active goal')
    const state = useDesktopState()
    state.primeSelectedThread(id)
    let notify!: (notification: { method: string; params: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => { notify = callback; return vi.fn() })
    state.startRealtimeSync()
    gatewayMocks.resumeThread.mockImplementationOnce(async () => {
      notify({ method: 'turn/started', params: { threadId: id, turn: { id: 'live', status: 'inProgress' } } })
      return idleThread
    })
    goalMocks.setThreadGoal.mockResolvedValueOnce(goal)
    await state.updateThreadGoal(id, { status: 'active' })
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('does not change the goal when an external writer blocks resume', async () => {
    installTestWindow()
    const id = 'thread-other-owner'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.resumeThread.mockRejectedValueOnce(new Error('thread already has an active writer'))
    await expect(state.updateThreadGoal(id, { status: 'active' })).rejects.toThrow('active writer')
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
  })

  it('recovers the same locally activated goal on reload even when history says notLoaded', async () => {
    installTestWindow()
    const id = 'thread-goal-reload'
    const goal = goalSnapshot(id, 'Local goal')
    const before = useDesktopState()
    before.primeSelectedThread(id)
    gatewayMocks.resumeThread.mockResolvedValue(idleThread)
    goalMocks.setThreadGoal.mockResolvedValueOnce(goal)
    await before.updateThreadGoal(id, { objective: goal.objective, status: 'active' })
    expect(window.localStorage.getItem('codes.activeGoal.' + id)).not.toContain(goal.objective)
    gatewayMocks.resumeThread.mockClear()
    gatewayMocks.listLoadedThreads.mockResolvedValue([])
    gatewayMocks.getThreadDetail.mockResolvedValue({ ...idleThread, runtimeStatus: 'notLoaded' })
    goalMocks.getThreadGoal.mockResolvedValue(goal)
    const after = useDesktopState()
    after.primeSelectedThread(id)
    await Promise.all([after.continueActiveGoalOnOpen(id), after.continueActiveGoalOnOpen(id)])
    await after.continueActiveGoalOnOpen(id)
    expect(gatewayMocks.resumeThread).toHaveBeenCalledExactlyOnceWith(id)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()

    const external = useDesktopState()
    external.primeSelectedThread(id)
    goalMocks.getThreadGoal.mockResolvedValueOnce({ ...goal, createdAt: goal.createdAt + 30 })
    await external.continueActiveGoalOnOpen(id)
    for (const runtimeStatus of ['notLoaded', 'interrupted']) {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...idleThread, runtimeStatus })
      goalMocks.getThreadGoal.mockResolvedValueOnce({ ...goal, objective: 'Modified by another client' })
      await external.continueActiveGoalOnOpen(id)
    }
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
  })

  it('does not cancel startup recovery when a silent read overlaps the loaded thread check', async () => {
    installTestWindow()
    const id = 'thread-on-open-read'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    goalMocks.getThreadGoal.mockResolvedValue(goalSnapshot(id, 'Active goal'))
    gatewayMocks.listLoadedThreads.mockImplementationOnce(async () => {
      await state.refreshThreadGoal(id, { silent: true })
      return []
    })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...idleThread, runtimeStatus: 'interrupted' })
    gatewayMocks.resumeThread.mockResolvedValueOnce(idleThread)
    await state.continueActiveGoalOnOpen(id)
    expect(gatewayMocks.resumeThread).toHaveBeenCalledExactlyOnceWith(id)
    expect(goalMocks.getThreadGoal).toHaveBeenCalledTimes(1)
  })

  it('lets a newer goal notification win over an in-flight read', async () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })
    let resolveRead: ((value: import('../api/threadGoal').ThreadGoal) => void) | undefined
    goalMocks.getThreadGoal.mockReturnValueOnce(new Promise((resolve) => { resolveRead = resolve }))

    const state = useDesktopState()
    state.primeSelectedThread('thread-goal-race')
    state.startRealtimeSync()
    const read = state.refreshThreadGoal('thread-goal-race')
    const notified = goalSnapshot('thread-goal-race', 'Goal from notification')
    emitNotification({
      method: 'thread/goal/updated',
      params: { threadId: notified.threadId, turnId: null, goal: notified },
      atIso: '2026-12-24T00:00:01.000Z',
    })
    const refreshed = goalSnapshot('thread-goal-race', 'Goal from follow-up read')
    const callsBeforeFollowUp = goalMocks.getThreadGoal.mock.calls.length
    goalMocks.getThreadGoal.mockResolvedValue(refreshed)
    await state.refreshThreadGoal('thread-goal-race')
    expect(goalMocks.getThreadGoal.mock.calls.length).toBeGreaterThan(callsBeforeFollowUp)
    expect(state.selectedThreadGoal.value).toEqual(refreshed)
    resolveRead?.(goalSnapshot('thread-goal-race', 'Stale read'))
    await read

    expect(state.selectedThreadGoal.value).toEqual(refreshed)
    state.stopRealtimeSync()
  })

  it('clears cached goals on archive and rejects a read that finishes after deletion', async () => {
    installTestWindow()
    const target = thread('thread-goal-delete', '/tmp/project')
    setupRefreshMocks([{ projectName: 'project', threads: [target] }])
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })
    const initial = goalSnapshot(target.id, 'Cached goal')
    goalMocks.getThreadGoal.mockResolvedValueOnce(initial)

    const state = useDesktopState()
    state.primeSelectedThread(target.id)
    state.startRealtimeSync()
    await state.refreshThreadGoal(target.id)
    expect(state.selectedThreadGoal.value).toEqual(initial)

    let resolveRead: ((value: import('../api/threadGoal').ThreadGoal) => void) | undefined
    goalMocks.getThreadGoal.mockReturnValueOnce(new Promise((resolve) => { resolveRead = resolve }))
    const staleRead = state.refreshThreadGoal(target.id)
    emitNotification({
      method: 'thread/archived',
      params: { threadId: target.id },
      atIso: '2026-12-24T00:00:02.000Z',
    })
    state.primeSelectedThread(target.id)
    resolveRead?.(goalSnapshot(target.id, 'Stale after archive'))
    await staleRead

    expect(state.selectedThreadGoal.value).toBeNull()
    state.stopRealtimeSync()
  })

  it('does not start a silent read while an explicit goal mutation is pending', async () => {
    installTestWindow()
    const state = useDesktopState()
    state.primeSelectedThread('thread-goal-mutation')
    const updated = goalSnapshot('thread-goal-mutation', 'Edited goal')
    let resolveSet: ((value: import('../api/threadGoal').ThreadGoal) => void) | undefined
    goalMocks.setThreadGoal.mockReturnValueOnce(new Promise((resolve) => { resolveSet = resolve }))

    const update = state.updateThreadGoal('thread-goal-mutation', { objective: updated.objective })
    await state.refreshThreadGoal('thread-goal-mutation', { silent: true })
    expect(goalMocks.getThreadGoal).not.toHaveBeenCalled()

    resolveSet?.(updated)
    await update
    goalMocks.getThreadGoal.mockResolvedValueOnce(updated)
    await state.refreshThreadGoal('thread-goal-mutation', { silent: true })
    expect(goalMocks.getThreadGoal).toHaveBeenCalledTimes(1)
    expect(state.selectedThreadGoal.value).toEqual(updated)
  })

  it('resumes an active goal after the app-server exits with an interrupted last turn and no loaded runtime', async () => {
    installTestWindow()
    goalMocks.getThreadGoal.mockResolvedValue(goalSnapshot('thread-goal-resume', 'Continue the goal'))
    gatewayMocks.listLoadedThreads.mockResolvedValue([])
    const runtimeStatus = readThreadRuntimeStatus({
      status: { type: 'notLoaded' }, turns: [{ id: 'before-restart', status: 'interrupted' }],
    } as Parameters<typeof readThreadRuntimeStatus>[0])
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...idleThread, runtimeStatus })
    gatewayMocks.resumeThread.mockResolvedValueOnce(idleThread)

    const state = useDesktopState()
    state.primeSelectedThread('thread-goal-resume')
    await state.continueActiveGoalOnOpen('thread-goal-resume')

    expect(gatewayMocks.listLoadedThreads).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.resumeThread).toHaveBeenCalledWith('thread-goal-resume')
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
  })

  it('never resumes from a cached active goal if the latest goal or loaded thread read failed', async () => {
    installTestWindow()
    const id = 'thread-goal-cached'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    goalMocks.getThreadGoal.mockResolvedValue(goalSnapshot(id, 'Active goal'))
    await state.refreshThreadGoal(id)
    goalMocks.getThreadGoal.mockRejectedValueOnce(new Error('unavailable'))
    await state.continueActiveGoalOnOpen(id)
    expect(state.selectedThreadGoal.value?.status).toBe('active')
    expect(gatewayMocks.listLoadedThreads).not.toHaveBeenCalled()
    gatewayMocks.listLoadedThreads.mockRejectedValueOnce(new Error('unavailable'))
    await state.continueActiveGoalOnOpen(id)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
  })

  it.each(['notLoaded', 'working', 'awaiting-approval', 'error'])('does not claim an externally owned goal thread (%s)', async (runtimeStatus) => {
    installTestWindow()
    const id = 'thread-goal-external'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    goalMocks.getThreadGoal.mockResolvedValueOnce(goalSnapshot(id, 'Active goal'))
    gatewayMocks.listLoadedThreads.mockResolvedValueOnce([])
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ runtimeStatus, inProgress: runtimeStatus === 'working' })
    await state.continueActiveGoalOnOpen(id)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
  })

  it('does not continue a goal paused while ownership was being checked', async () => {
    installTestWindow()
    const id = 'thread-goal-paused-during-load'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    const goal = goalSnapshot(id, 'Active goal')
    goalMocks.getThreadGoal.mockResolvedValueOnce(goal)
    goalMocks.setThreadGoal.mockResolvedValueOnce({ ...goal, status: 'paused' })
    gatewayMocks.listLoadedThreads.mockImplementationOnce(async () => {
      await state.updateThreadGoal(id, { status: 'paused' })
      return []
    })
    await Promise.all([state.continueActiveGoalOnOpen(id), state.continueActiveGoalOnOpen(id)])
    expect(goalMocks.getThreadGoal).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.listLoadedThreads).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
  })

  it('does not resume an active goal thread that is already loaded', async () => {
    installTestWindow()
    goalMocks.getThreadGoal.mockResolvedValue(goalSnapshot('thread-goal-loaded', 'Continue the goal'))
    gatewayMocks.listLoadedThreads.mockResolvedValue(['thread-goal-loaded'])

    const state = useDesktopState()
    state.primeSelectedThread('thread-goal-loaded')
    await state.continueActiveGoalOnOpen('thread-goal-loaded')

    expect(gatewayMocks.listLoadedThreads).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
  })

  it.each(['paused', 'complete', 'budgetLimited', 'usageLimited', 'blocked'])('does not resume a %s goal when it is opened', async (status) => {
    installTestWindow()
    goalMocks.getThreadGoal.mockResolvedValue({
      ...goalSnapshot('thread-goal-paused', 'Paused goal'),
      status,
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-goal-paused')
    await state.continueActiveGoalOnOpen('thread-goal-paused')

    expect(gatewayMocks.listLoadedThreads).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
  })

  it('cancels an automatic resume when the user opens another thread during the detail read', async () => {
    installTestWindow()
    const id = 'thread-on-open'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    goalMocks.getThreadGoal.mockResolvedValueOnce(goalSnapshot(id, 'Active goal'))
    gatewayMocks.listLoadedThreads.mockResolvedValueOnce([])
    gatewayMocks.getThreadDetail.mockImplementationOnce(async () => {
      state.primeSelectedThread('other')
      return { ...idleThread, runtimeStatus: 'interrupted' }
    })
    await state.continueActiveGoalOnOpen(id)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(state.selectedThreadGoal.value).toBeNull()
  })

  it.each([true, false])('stops a running goal and prevents an automatic restart (pause accepted: %s)', async (accepted) => {
    installTestWindow()
    const id = 'thread-goal-stop'
    const goal = goalSnapshot(id, 'Do the work')
    const paused = { ...goal, status: 'paused' }
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValue({ ...idleThread, runtimeStatus: 'interrupted' })
      .mockResolvedValueOnce({ ...idleThread, runtimeStatus: 'working', inProgress: true, activeTurnId: 'active' })
    await state.loadMessages(id)
    goalMocks.getThreadGoal.mockResolvedValueOnce(goal).mockResolvedValueOnce(accepted ? paused : goal)
    await state.refreshThreadGoal(id)
    if (accepted) goalMocks.setThreadGoal.mockResolvedValueOnce(paused)
    else goalMocks.setThreadGoal.mockRejectedValueOnce(new Error('Could not pause'))
    await state.interruptSelectedThreadTurn()
    expect(goalMocks.setThreadGoal).toHaveBeenCalledWith(id, { status: 'paused' })
    expect(gatewayMocks.interruptThreadTurn).toHaveBeenCalledWith(id, 'active')
    expect(goalMocks.setThreadGoal.mock.invocationCallOrder[0]).toBeLessThan(gatewayMocks.interruptThreadTurn.mock.invocationCallOrder[0])
    const after = useDesktopState()
    after.primeSelectedThread(id)
    gatewayMocks.listLoadedThreads.mockResolvedValueOnce([])
    await after.continueActiveGoalOnOpen(id)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
  })
})

describe('thread lifecycle notifications', () => {
  it('keeps TUI progress and the current summary when an unloaded read is empty or only includes old history', async () => {
    installTestWindow()
    const row = { ...thread('tui', '/tmp/project'), inProgress: true, runtimeStatus: 'working' as const }
    setupRefreshMocks([{ projectName: 'project', threads: [row] }])
    const state = useDesktopState()
    state.primeSelectedThread(row.id)
    const shell = { messages: [], activeTurnId: '', inProgress: false, runtimeStatus: 'notLoaded', turnIndexByTurnId: {} }
    gatewayMocks.getThreadDetail.mockResolvedValue(shell)
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    expect(state.selectedThreadInProgress.value).toBe(true)

    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...shell, inProgress: true, runtimeStatus: 'working', activeTurnId: 'new',
      activeTurnReasoningSummary: 'Checking the layout', turnIndexByTurnId: { old: 0, new: 1 },
    })
    await state.reloadThreadMessages(row.id)
    const summary = { activityLabel: 'Checking the layout', turnId: 'new' }
    expect(state.selectedLiveOverlay.value).toMatchObject(summary)
    await state.reloadThreadMessages(row.id)
    expect(state.selectedLiveOverlay.value).toMatchObject(summary)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...shell, turnIndexByTurnId: { old: 0 } })
    await state.reloadThreadMessages(row.id)
    expect(state.selectedLiveOverlay.value).toMatchObject(summary)

    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...shell, turnIndexByTurnId: { old: 0, new: 1 } })
    await state.reloadThreadMessages(row.id)
    expect(state.selectedLiveOverlay.value).toMatchObject(summary)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...shell, turnIndexByTurnId: { old: 0, new: 1 },
      turnTimingById: { new: { startedAt: 1, completedAt: 2, status: 'completed' } },
      messages: [uiMessage({ id: 'result', role: 'assistant', text: 'Checked', turnId: 'new', turnIndex: 1 })],
    })
    await state.reloadThreadMessages(row.id)
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
  })

  it.each([
    ['completed', 'notLoaded'], ['failed', 'error'], ['interrupted', 'interrupted'],
  ])('keeps a running turn when the list and first page still show the previous %s turn', async (turnStatus, runtimeStatus) => {
    const { emit } = installRealtimeWindow()
    const threadId = 'unloaded-old-sidebar'
    const listed = {
      id: threadId, cwd: '/fixture/project', preview: 'Earlier', path: null, createdAt: 1, updatedAt: 2,
      cliVersion: 'test', source: 'cli' as const, gitInfo: null, modelProvider: 'openai', turns: [],
      status: { type: 'notLoaded' }, turnStatus,
    }
    setupRefreshMocks(normalizeThreadGroupsV2({ data: [listed], nextCursor: null }))
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('codes/thread/activity', { threadId, turnId: 'new', status: { type: 'active' } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      unloaded: true, runtimeStatus, inProgress: false, activeTurnId: '', hasMoreOlder: false,
      messages: [uiMessage({ id: 'reply', role: 'assistant', text: 'Done', turnId: 'old', turnIndex: 0 })],
      turnIndexByTurnId: { old: 0 }, turnTimingById: { old: { startedAt: 1, completedAt: 2, status: turnStatus } },
    })
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    expect(state.selectedThread.value?.runtimeStatus).toBe('working')
    expect(state.selectedLiveOverlay.value?.turnId).toBe('new')
    expect(state.messages.value).toMatchObject([{ id: 'reply', turnId: 'old' }])
    // A thread-level failure is authoritative even when the last turn is stale.
    listed.status = { type: 'systemError' }
    setupRefreshMocks(normalizeThreadGroupsV2({ data: [listed], nextCursor: null }))
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    state.stopRealtimeSync()
  })

  it.each(['manual send', 'Goal SSE', 'Goal resume snapshot'])('retires a listed system error on a new turn via %s', async source => {
    const { emit } = installRealtimeWindow()
    const threadId = 'failed-thread'
    const groups = normalizeThreadGroupsV2({ data: [{
      id: threadId, cwd: '/tmp/project', preview: 'Earlier', path: null, createdAt: 1, updatedAt: 2,
      cliVersion: 'test', source: 'cli', gitInfo: null, modelProvider: 'openai', turns: [],
      status: { type: 'systemError' },
    }], nextCursor: null })
    setupRefreshMocks(groups)
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    const refresh = (duringRead?: () => void) => {
      gatewayMocks.getThreadGroupsPage.mockImplementationOnce(async () => {
        duringRead?.()
        return { groups: structuredClone(groups), nextCursor: null }
      })
      return state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    }
    await refresh()
    state.startRealtimeSync()
    const row = () => state.projectGroups.value[0]?.threads[0]
    expect(row()).toMatchObject({ runtimeStatus: 'error', systemError: true })

    const resumedActive = source === 'Goal resume snapshot'
    gatewayMocks.resumeThread.mockResolvedValueOnce({
      model: 'gpt-5.4', historyExcluded: true, messages: [], inProgress: resumedActive,
      runtimeStatus: resumedActive ? 'working' : 'idle', activeTurnId: resumedActive ? 'retry' : '',
    })
    if (source === 'manual send') {
      gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('retry')
      await expect(state.sendMessageToThread(threadId, 'Continue')).rejects.toThrow('offline')
      expect(row()).toMatchObject({ runtimeStatus: 'error', inProgress: false, systemError: true })
      await expect(state.sendMessageToThread(threadId, 'Continue')).resolves.toBe(true)
    } else {
      const goal = goalSnapshot(threadId, 'Finish the task')
      const paused = { ...goal, status: 'paused' as const }
      emit('thread/goal/updated', { threadId, goal: paused })
      gatewayMocks.listLoadedThreads.mockResolvedValueOnce([])
      goalMocks.getThreadGoal.mockResolvedValueOnce(paused)
      goalMocks.setThreadGoal.mockResolvedValueOnce(goal)
      await state.updateThreadGoal(threadId, { status: 'active' })
      if (!resumedActive) {
        expect(row()).toMatchObject({ runtimeStatus: 'error', systemError: true })
        // The Goal starts work while a list response for the old failure is in flight.
        await refresh(() => emit('turn/started', { threadId, turn: { id: 'retry' } }))
      }
    }
    expect(state.selectedLiveOverlay.value?.turnId).toBe('retry')
    expect(row()).toMatchObject({ runtimeStatus: 'working', inProgress: true })
    expect(row()?.systemError).not.toBe(true)
    // A newly issued list can still serve the same old version.
    await refresh()
    expect(row()).toMatchObject({ runtimeStatus: 'working', inProgress: true })
    expect(row()?.systemError).not.toBe(true)
    emit('turn/completed', { threadId, turn: { id: 'retry', status: 'completed' } })
    await refresh()
    expect(row()).toMatchObject({ runtimeStatus: 'ready', inProgress: false })
    expect(row()?.systemError).not.toBe(true)
    const newer = { ...groups[0].threads[0], updatedAtIso: new Date(Date.now() + 1000).toISOString() }
    state.insertThreadSummaries([newer])
    expect(row()).toMatchObject({ runtimeStatus: 'error', systemError: true })
    if (source === 'manual send') {
      // The next retry may finish before the RPC responds, without turn/started.
      gatewayMocks.startThreadTurn.mockImplementationOnce(async () => {
        emit('turn/completed', { threadId, turn: { id: 'quick', status: 'completed' } })
        return 'quick'
      })
      await state.sendMessageToThread(threadId, 'Retry')
      expect(row()?.runtimeStatus).toBe('ready')
      expect(row()?.systemError).not.toBe(true)
    }
    state.stopRealtimeSync()
  })

  it.each(['notification', 'list', 'first page'])('ignores a previous failed page after recovery without a turn ID via %s', async source => {
    const { emit } = installRealtimeWindow()
    const threadId = 'status-only-recovery'
    const failed = {
      ...thread(threadId, '/tmp/project'), runtimeStatus: 'error' as const, systemError: true,
      updatedAtIso: new Date(2000).toISOString(),
    }
    setupRefreshMocks([{ projectName: 'project', threads: [failed] }])
    const oldPage = {
      runtimeStatus: 'error', inProgress: false, activeTurnId: '', hasMoreOlder: false,
      messages: [uiMessage({ id: 'old-result', role: 'assistant', text: 'Previous failure', turnId: 'old', turnIndex: 0 })],
      turnIndexByTurnId: { old: 0 }, turnTimingById: { old: { startedAt: 1, completedAt: 2, status: 'failed' } },
    }
    if (source !== 'first page') gatewayMocks.getThreadDetail.mockResolvedValueOnce(oldPage)
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: source !== 'first page', awaitAncillaryRefreshes: true })
    expect(state.selectedThread.value?.systemError).toBe(true)
    state.startRealtimeSync()
    emit('error', { threadId, error: { message: 'Previous failure' }, willRetry: false })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Previous failure')
    if (source === 'list') {
      state.insertThreadSummaries([{ ...failed, runtimeStatus: 'working', inProgress: true, systemError: undefined }])
    } else {
      emit('thread/status/changed', { threadId, status: { type: 'active' } })
    }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(oldPage)
    await state.reloadThreadMessages(threadId)
    expect(state.selectedThread.value?.runtimeStatus).toBe('working')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(state.selectedThread.value?.systemError).not.toBe(true)
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(oldPage)
    await state.reloadThreadMessages(threadId)
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
    expect(state.selectedThread.value?.systemError).not.toBe(true)
    // Both attempts may have the same second-resolution timestamp. Their
    // distinct turn IDs are enough to identify a genuinely new failure.
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...oldPage, turnIndexByTurnId: { old: 0, retry: 1 },
      turnTimingById: { ...oldPage.turnTimingById, retry: { startedAt: 2, completedAt: 2, status: 'failed' } },
    })
    await state.reloadThreadMessages(threadId)
    expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    state.stopRealtimeSync()
  })

  it.each([
    'ready', 'notLoaded', 'completion first', 'undated completion', 'end time only', 'cold ready', 'cold notLoaded',
    'cold same second ready', 'cold same second notLoaded',
  ])('retires a listed error when history confirms a missed retry (%s)', async mode => {
    const { emit } = installRealtimeWindow()
    const threadId = 'missed-retry'
    const failure = {
      ...thread(threadId, '/tmp/project'), runtimeStatus: 'error' as const, systemError: true,
      updatedAtIso: new Date(2000).toISOString(),
    }
    setupRefreshMocks([{ projectName: 'project', threads: [failure] }])
    const oldPage = {
      runtimeStatus: 'error', inProgress: false, activeTurnId: '', hasMoreOlder: false, messages: [],
      turnIndexByTurnId: { old: 0 }, turnTimingById: { old: { startedAt: 1, completedAt: 2, status: 'failed' } },
    }
    const cold = mode.startsWith('cold')
    if (!cold) gatewayMocks.getThreadDetail.mockResolvedValueOnce(oldPage)
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: !cold, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    expect(state.selectedThread.value?.systemError).toBe(true)

    const incompleteTiming = mode === 'undated completion' || mode === 'end time only'
    if (mode === 'completion first') {
      emit('turn/completed', { threadId, turn: { id: 'retry', status: 'completed', startedAt: 3, completedAt: 4 } })
      expect(state.selectedThread.value?.systemError).not.toBe(true)
      expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
    } else if (incompleteTiming) {
      const timing = mode === 'end time only' ? { completedAt: 4 } : {}
      emit('turn/completed', { threadId, turn: { id: 'retry', status: 'completed', ...timing } })
      expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    } else if (!cold) {
      emit('error', { threadId, error: { message: 'Old failure' }, willRetry: false })
      expect(state.selectedLiveOverlay.value?.errorText).toBe('Old failure')
    }
    const unloaded = mode.endsWith('notLoaded')
    const tied = mode.includes('same second')
    const retryTiming = tied ? { startedAt: 2, completedAt: 2 } : { startedAt: 3, completedAt: 4 }
    const completedPage = {
      ...oldPage, runtimeStatus: unloaded ? 'notLoaded' : 'ready', unloaded,
      messages: [uiMessage({ id: 'answer', role: 'assistant', text: 'Done', turnId: 'retry', turnIndex: 1 })],
      turnIndexByTurnId: { old: 0, retry: 1 },
      turnTimingById: { ...oldPage.turnTimingById, retry: { ...retryTiming, status: 'completed' } },
    }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(completedPage)
    if (incompleteTiming) {
      await vi.advanceTimersByTimeAsync(1000)
      expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2) // Initial page plus one automatic reconciliation.
      expect(state.messages.value).toContainEqual(expect.objectContaining({ turnId: 'retry', text: 'Done' }))
    } else await state.reloadThreadMessages(threadId)
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
    expect(state.selectedThread.value?.systemError).not.toBe(true)
    expect(state.selectedLiveOverlay.value).toBeNull()
    state.insertThreadSummaries([failure])
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
    expect(state.selectedThread.value?.systemError).not.toBe(true)

    // The same history is insufficient to dismiss a newer system error.
    state.insertThreadSummaries([{ ...failure, updatedAtIso: new Date(5000).toISOString() }])
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(completedPage)
    await state.reloadThreadMessages(threadId)
    expect(state.selectedThread.value).toMatchObject({ runtimeStatus: 'error', systemError: true })
    state.stopRealtimeSync()
  })

  it.each([{ startedAt: 1, completedAt: 2 }, { startedAt: 2, completedAt: 2 }, { startedAt: 3 }, { completedAt: 4 }])(
    'does not date an unconfirmed retry by the time its notification arrived (%o)', async timing => {
      const { emit } = installRealtimeWindow()
      const threadId = 'unconfirmed-retry'
      const failure = {
        ...thread(threadId, '/tmp/project'), runtimeStatus: 'error' as const, systemError: true,
        updatedAtIso: new Date(2000).toISOString(),
      }
      setupRefreshMocks([{ projectName: 'project', threads: [failure] }])
      const state = useDesktopState()
      state.primeSelectedThread(threadId)
      await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
      state.startRealtimeSync()
      emit('turn/completed', { threadId, turn: { id: 'uncertain', status: 'completed', ...timing } })
      expect(state.selectedThread.value).toMatchObject({ runtimeStatus: 'error', systemError: true })
      if (timing.startedAt === 2) {
        // A replay in the same second with only an unrelated earlier failure
        // cannot establish that the newly listed error has cleared.
        gatewayMocks.getThreadDetail.mockResolvedValueOnce({
          runtimeStatus: 'ready', inProgress: false, activeTurnId: '', hasMoreOlder: false, messages: [],
          turnIndexByTurnId: { old: 0, uncertain: 1 },
          turnTimingById: {
            old: { startedAt: 1, completedAt: 1, status: 'failed' },
            uncertain: { ...timing, status: 'completed' },
          },
        })
        await state.reloadThreadMessages(threadId)
        expect(state.selectedThread.value).toMatchObject({ runtimeStatus: 'error', systemError: true })
      }
      state.stopRealtimeSync()
    },
  )

  it('rejects a previously failed page after a successful retry without a listed error', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'retried'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/tmp/project')] }])
    const failedPage = {
      runtimeStatus: 'error', inProgress: false, activeTurnId: '', hasMoreOlder: false, messages: [],
      turnIndexByTurnId: { old: 0 }, turnTimingById: { old: { startedAt: 1, completedAt: 2, status: 'failed' } },
    }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(failedPage).mockResolvedValueOnce(failedPage)
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: 'retry' } })
    emit('turn/completed', { threadId, turn: { id: 'retry', status: 'completed' } })
    await state.reloadThreadMessages(threadId)
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
    state.stopRealtimeSync()
  })

  it.each(['notLoaded', 'ready'] as const)('keeps a completed external thread checked through a %s list, refresh and reconnect without claiming its goal', async initialStatus => {
    const { emit } = installRealtimeWindow()
    const id = 'cold-completed-unloaded'
    setupRefreshMocks([{ projectName: 'project', threads: [{ ...thread(id, '/tmp/project'), runtimeStatus: 'notLoaded' }] }])
    gatewayMocks.getThreadGroupsPage.mockResolvedValueOnce({
      groups: [{ projectName: 'project', threads: [{ ...thread(id, '/tmp/project'), runtimeStatus: initialStatus }] }], nextCursor: null,
    })
    const page = {
      unloaded: true, runtimeStatus: 'notLoaded', inProgress: false, activeTurnId: '', hasMoreOlder: false,
      messages: [uiMessage({ id: 'answer', role: 'assistant', text: 'Finished', turnId: 'done', turnIndex: 1 })],
      turnIndexByTurnId: { done: 1, old: 0 },
      turnTimingById: {
        done: { startedAt: 3, completedAt: null, status: 'completed' },
        old: { startedAt: 1, completedAt: 2, status: 'failed' },
      },
    }
    gatewayMocks.getThreadDetail.mockResolvedValue(page)
    goalMocks.getThreadGoal.mockResolvedValueOnce(goalSnapshot(id, 'Externally owned goal'))
    gatewayMocks.listLoadedThreads.mockResolvedValueOnce([])
    const state = useDesktopState()
    state.primeSelectedThread(id)
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
    expect(state.selectedThreadInProgress.value).toBe(false)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(state.projectGroups.value[0]?.threads[0]).toMatchObject({ id, runtimeStatus: 'ready', inProgress: false })
    state.startRealtimeSync()
    emit('ready', { runtimeId: 'same' })
    emit('ready', { runtimeId: 'same' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.projectGroups.value[0]?.threads[0]).toMatchObject({ id, runtimeStatus: 'ready', inProgress: false })
    expect(gatewayMocks.listLoadedThreads).toHaveBeenCalledOnce()
    expect(page.runtimeStatus).toBe('notLoaded')
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each([
    ['failed', 'error'], ['interrupted', 'interrupted'], ['unknown', 'notLoaded'],
  ])('uses the latest unloaded turn (%s) instead of a completed predecessor or preview', async (status, runtimeStatus) => {
    installTestWindow()
    const id = 'unloaded-latest-outcome'
    const listed = { ...thread(id, '/tmp/project'), preview: 'Looks done', runtimeStatus: 'notLoaded' as const }
    setupRefreshMocks([{ projectName: 'project', threads: [listed] }])
    const page = {
      unloaded: true, runtimeStatus, inProgress: false, activeTurnId: '', hasMoreOlder: false,
      messages: [uiMessage({ id: 'old-reply', role: 'assistant', text: 'Earlier', turnId: 'old', turnIndex: 0 }),
        uiMessage({ id: 'prompt', role: 'user', text: 'Next', turnId: 'latest', turnIndex: 1 })],
      turnIndexByTurnId: { latest: 1, old: 0 },
      turnTimingById: {
        latest: { startedAt: 3, completedAt: 4, status },
        old: { startedAt: 1, completedAt: 2, status: 'completed' },
      },
    }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page)
    const state = useDesktopState()
    state.primeSelectedThread(id)
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    expect(state.selectedThread.value?.runtimeStatus).toBe(runtimeStatus)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...page, runtimeStatus: 'notLoaded',
      messages: [...page.messages, uiMessage({ id: 'next-reply', role: 'assistant', text: 'Done', turnId: 'next', turnIndex: 2 })],
      turnIndexByTurnId: { ...page.turnIndexByTurnId, next: 2 },
      turnTimingById: { ...page.turnTimingById, next: { startedAt: 5, completedAt: 6, status: 'completed' } },
    })
    await state.reloadThreadMessages(id)
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
  })

  it.each(['approval', 'failed', 'interrupted', 'writer lock'])('keeps a real %s when an unloaded page reports the same turn completed', async mode => {
    const { emit } = installRealtimeWindow()
    const threadId = 'unloaded-conflicting-outcome'
    const turnId = 'same'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/tmp/project')] }])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    if (mode === 'approval') {
      emit('thread/status/changed', { threadId, status: { type: 'active', activeFlags: ['waitingOnApproval'] } })
    } else if (mode === 'writer lock') {
      state.lockThreadForActiveWriter(threadId, new Error('thread already has an active writer'))
    } else {
      if (mode === 'interrupted') {
        goalMocks.getThreadGoal.mockResolvedValueOnce(null)
        await state.refreshThreadGoal(threadId)
        await state.interruptSelectedThreadTurn()
      }
      emit('turn/completed', { threadId, turn: { id: turnId, status: mode, error: null } })
    }
    const previous = state.selectedThread.value?.runtimeStatus
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      unloaded: true, runtimeStatus: 'notLoaded', inProgress: false, activeTurnId: '', hasMoreOlder: false,
      messages: [uiMessage({ id: 'result', role: 'assistant', text: 'Done', turnId, turnIndex: 0 })],
      turnIndexByTurnId: { [turnId]: 0 }, turnTimingById: { [turnId]: { startedAt: 1, completedAt: 2, status: 'completed' } },
    })
    await state.reloadThreadMessages(threadId)
    expect(state.selectedThread.value?.runtimeStatus).toBe(previous)
    if (mode === 'writer lock') expect(state.selectedThreadWriterLocked.value).toBe(true)
    if (mode === 'interrupted') expect(state.selectedManualInterruptedTurnId.value).toBe(turnId)
    if (mode === 'approval') expect(state.selectedLiveOverlay.value?.turnId).toBe(turnId)
    state.stopRealtimeSync()
  })

  it.each([true, false])('keeps an empty unloaded page unmarked and preserves a running turn through an old failed page (unloaded: %s)', async unloaded => {
    const { emit } = installRealtimeWindow()
    const id = 'unloaded-old-failure'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(id, '/tmp/project')] }])
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      unloaded: true, runtimeStatus: 'notLoaded', inProgress: false, activeTurnId: '', hasMoreOlder: false,
      messages: [], turnIndexByTurnId: {},
    })
    const state = useDesktopState()
    state.primeSelectedThread(id)
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    expect(state.selectedThread.value?.runtimeStatus).not.toBe('ready')

    state.startRealtimeSync()
    emit('codes/thread/activity', { threadId: id, turnId: 'new', status: { type: 'active' } })
    const lockError = new Error('thread already has an active writer')
    state.lockThreadForActiveWriter(id, lockError)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      unloaded, runtimeStatus: 'error', inProgress: false, activeTurnId: '', hasMoreOlder: false,
      messages: [uiMessage({ id: 'old-error', role: 'assistant', text: 'Old failure', turnId: 'old', turnIndex: 0 })],
      turnIndexByTurnId: { old: 0 },
      turnTimingById: { old: { startedAt: 1, completedAt: 2, status: 'failed' } },
    })
    await state.reloadThreadMessages(id)
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(state.selectedThread.value?.runtimeStatus).toBe('working')
    state.stopRealtimeSync()
  })

  it.each(['same-turn failure', 'newer completed turn'])('requires a later unloaded completion to supersede a failure (%s)', async mode => {
    const { emit } = installRealtimeWindow()
    const id = 'unloaded-error-race'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(id, '/tmp/project')] }])
    const state = useDesktopState()
    state.primeSelectedThread(id)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    const failedTurn = mode === 'same-turn failure' ? 'failed' : 'old'
    emit('error', { threadId: id, turnId: failedTurn, error: { message: 'Old failure' }, willRetry: false })
    const latest = mode === 'same-turn failure' ? 'failed' : 'new'
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      unloaded: true, runtimeStatus: 'notLoaded',
      inProgress: false, activeTurnId: '', hasMoreOlder: false,
      messages: [uiMessage({ id: 'result', role: 'assistant', text: latest, turnId: latest, turnIndex: 1 })],
      turnIndexByTurnId: { old: 0, [latest]: 1 },
      turnTimingById: {
        old: { startedAt: 1, completedAt: 2, status: 'failed' },
        [latest]: { startedAt: 3, completedAt: 4, status: 'completed' },
      },
    })
    await state.reloadThreadMessages(id)
    if (mode === 'same-turn failure') {
      expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    } else {
      expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
      expect(state.selectedLiveOverlay.value).toBeNull()
    }
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('does not let an older unloaded completion hide a newer SSE failure', async () => {
    const { emit } = installRealtimeWindow()
    const id = 'unloaded-old-completion'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(id, '/tmp/project')] }])
    const state = useDesktopState()
    state.primeSelectedThread(id)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    emit('turn/started', { threadId: id, turn: { id: 'old' } })
    emit('turn/started', { threadId: id, turn: { id: 'new' } })
    emit('error', { threadId: id, turnId: 'new', error: { message: 'New failure' }, willRetry: false })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      unloaded: true, runtimeStatus: 'notLoaded', inProgress: false, activeTurnId: '', hasMoreOlder: false,
      messages: [uiMessage({ id: 'old-result', role: 'assistant', text: 'Old result', turnId: 'old', turnIndex: 0 })],
      turnIndexByTurnId: { old: 0 },
      turnTimingById: { old: { startedAt: 1, completedAt: 2, status: 'completed' } },
    })
    await state.reloadThreadMessages(id)
    expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    expect(state.messages.value).toContainEqual(expect.objectContaining({ messageType: 'turnError', turnId: 'new', text: 'New failure' }))
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('updates status-only changes for waiting, completed and failed turns and rejects a stale completion', async () => {
    installTestWindow()
    const row = thread('live', '/tmp/project')
    setupRefreshMocks([{ projectName: 'project', threads: [row] }])
    const state = useDesktopState()
    state.primeSelectedThread(row.id)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    let emit: (method: string, params: object) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emit = (method, params) => callback({ method, params: { ...params, threadId: row.id } })
      return vi.fn()
    })
    state.startRealtimeSync()
    const status = () => state.selectedThread.value?.runtimeStatus
    emit('turn/started', { turn: { id: 'turn-1' } })
    expect(status()).toBe('working')
    emit('thread/status/changed', { status: { type: 'active', activeFlags: ['waitingOnApproval'] } })
    expect(status()).toBe('awaiting-approval')
    emit('thread/status/changed', { status: { type: 'active', activeFlags: ['waitingOnUserInput'] } })
    expect(status()).toBe('awaiting-response')
    expect(state.selectedThreadInProgress.value).toBe(true)
    emit('turn/completed', { turn: { id: 'turn-1', status: 'completed' } })
    expect(status()).toBe('ready')
    emit('turn/started', { turn: { id: 'turn-2' } })
    emit('turn/completed', { turn: { id: 'turn-1', status: 'completed' } })
    expect(status()).toBe('working')
    emit('error', { error: { message: 'Retrying' }, willRetry: true })
    expect(status()).toBe('working')
    emit('turn/completed', { turn: { id: 'turn-2', status: 'failed', error: null } })
    emit('thread/status/changed', { status: { type: 'idle' } })
    expect(status()).toBe('error')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(status()).toBe('error')
    emit('thread/status/changed', { status: { type: 'active', activeFlags: [] } })
    expect(status()).toBe('working')
    emit('thread/status/changed', { status: { type: 'idle' } })
    expect(status()).toBe('ready')
    emit('thread/status/changed', { status: { type: 'systemError' } })
    expect(status()).toBe('error')
    state.stopRealtimeSync()
  })

  it('shows a request error in the overlay only, and an item failure once in the transcript', () => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    const threadId = 'no-turn'
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('error', { threadId, error: '{"error":{"message":"bad request"}}', willRetry: false })
    expect(state.selectedLiveOverlay.value?.error).toMatchObject({ message: 'bad request', willRetry: false })
    expect(state.messages.value).toHaveLength(0)
    const itemFailure = { threadId, itemId: 'tool-7', error: { message: 'Tool failed' }, willRetry: false }
    emit('error', itemFailure)
    emit('error', itemFailure)
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(state.messages.value).toMatchObject([{ id: 'turn-error:item:tool-7', text: 'Tool failed' }])
    state.stopRealtimeSync()
  })

  it('keeps willRetry errors until real output resumes and ignores empty starts and late tool completions', () => {
    installTestWindow()
    const row = thread('retrying', '/tmp/project')
    setupRefreshMocks([{ projectName: 'project', threads: [row] }])
    const state = useDesktopState()
    state.primeSelectedThread(row.id)
    let emit: (method: string, params: object) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emit = (method, params) => callback({ method, params: { ...params, threadId: row.id } })
      return vi.fn()
    })
    state.startRealtimeSync()
    emit('turn/started', { turn: { id: 'turn-retry' } })
    emit('item/started', { turnId: 'turn-retry', item: { id: 'late-command', type: 'commandExecution', command: 'cat', cwd: '/tmp' } })
    emit('error', {
      turnId: 'turn-retry', willRetry: true,
      error: { message: 'Reconnecting 1/5', codexErrorInfo: 'serverOverloaded', additionalDetails: 'private details' },
    })
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.error.value).toBe('')
    expect(state.selectedLiveOverlay.value?.error).toMatchObject({
      message: 'Reconnecting 1/5', turnId: 'turn-retry', willRetry: true,
      codexErrorInfo: 'serverOverloaded', additionalDetails: 'private details',
    })
    expect(state.messages.value.some(message => message.messageType === 'turnError')).toBe(false)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()

    emit('item/started', { turnId: 'turn-retry', item: { id: 'reasoning-resumed', type: 'reasoning' } })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    emit('item/started', { turnId: 'turn-retry', item: { id: 'empty-message', type: 'agentMessage', phase: 'commentary', text: '' } })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    emit('item/started', { turnId: 'turn-retry', item: { id: 'late-command', type: 'commandExecution', command: 'cat', cwd: '/tmp' } })
    emit('item/completed', {
      turnId: 'turn-retry',
      item: { id: 'late-command', type: 'commandExecution', command: 'cat', cwd: '/tmp', status: 'completed', aggregatedOutput: 'old output', exitCode: 0 },
    })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    emit('item/agentMessage/delta', { turnId: 'turn-retry', itemId: 'new-reply', phase: 'commentary', delta: 'Recovered response' })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(state.messages.value).toContainEqual(expect.objectContaining({ id: 'new-reply', text: 'Recovered response' }))
    state.stopRealtimeSync()
  })

  it('deduplicates realtime terminal errors with turn/completed and retains preceding tool history', () => {
    installTestWindow()
    const row = thread('terminal-error', '/tmp/project')
    setupRefreshMocks([{ projectName: 'project', threads: [row] }])
    const state = useDesktopState()
    state.primeSelectedThread(row.id)
    let emit: (method: string, params: object) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emit = (method, params) => callback({ method, params: { ...params, threadId: row.id } })
      return vi.fn()
    })
    state.startRealtimeSync()
    emit('turn/started', { turn: { id: 'turn-failed' } })
    emit('item/started', {
      turnId: 'turn-failed', item: { type: 'commandExecution', id: 'cmd-before-error', command: 'bun test', cwd: '/tmp' },
    })
    emit('item/completed', {
      turnId: 'turn-failed', item: {
        type: 'commandExecution', id: 'cmd-before-error', command: 'bun test', cwd: '/tmp',
        status: 'completed', aggregatedOutput: 'PASS', exitCode: 0,
      },
    })
    const failed = {
      message: 'Upstream failed', codexErrorInfo: 'other', additionalDetails: 'response request failed',
    }
    emit('error', { turnId: 'turn-failed', willRetry: false, error: failed })
    emit('turn/completed', { turn: { id: 'turn-failed', status: 'failed', error: failed } })

    expect(state.messages.value.filter(message => message.messageType === 'turnError')).toHaveLength(1)
    expect(state.messages.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'cmd-before-error', commandExecution: expect.objectContaining({ aggregatedOutput: 'PASS' }) }),
      expect.objectContaining({
        id: 'turn-error:turn:turn-failed', turnIndex: 0,
        turnError: expect.objectContaining({ codexErrorInfo: 'other', additionalDetails: 'response request failed', willRetry: false }),
      }),
    ]))
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  describe('history-only retry reconciliation', () => {
    const threadId = 'history-only-retry'
    const turnId = 'failed-capacity'
    const error = { message: 'Capacity reached', codexErrorInfo: 'policyCapacityUnavailable' }
    const prompt = uiMessage({ id: 'prompt', role: 'user', text: 'run', turnId, turnIndex: 0 })
    const page = { messages: [prompt], inProgress: false, activeTurnId: '', turnIndexByTurnId: { [turnId]: 0 } }

    function startRetry(message: string) {
      const { emit } = installRealtimeWindow()
      const state = useDesktopState()
      state.primeSelectedThread(threadId)
      state.startRealtimeSync()
      emit('turn/started', { threadId, turn: { id: turnId } })
      const retry = message === error.message ? error : { ...error, message, additionalDetails: error.message }
      emit('error', { threadId, turnId, error: retry, willRetry: true })
      expect(state.selectedLiveOverlay.value?.errorText).toBe(message)
      return state
    }

    describe.each([false, true])('replace=%s', replace => {
      it.each(['Reconnecting 1/5', 'Retrying', error.message])('merges %s into the matching final failure', async message => {
        const state = startRetry(message)
        gatewayMocks.getThreadDetail.mockResolvedValueOnce({
          ...page, runtimeStatus: 'error',
          messages: [prompt, {
            id: 'turn-error:turn:' + turnId, role: 'system', turnId, turnIndex: 0, text: error.message,
            messageType: 'turnError', turnError: { ...error, turnId, willRetry: false },
          }],
          turnTimingById: { [turnId]: { status: 'failed', startedAt: 1, completedAt: 2 } },
        })
        await state.loadMessages(threadId, { force: true, replace })
        expect(state.selectedThreadInProgress.value).toBe(false)
        expect(state.messages.value.filter(row => row.turnError)).toMatchObject([{ turnError: { ...error, willRetry: false } }])
        expect(retryablePrompt(state.messages.value)?.id).toBe(prompt.id)
        expect(state.selectedLiveOverlay.value).toBeNull()
        state.stopRealtimeSync()
      })

      it.each([
        ['completed', 'ready'], ['interrupted', 'interrupted'], ['failed', 'error'],
      ])('retains raw diagnostic metadata while omitting it from %s history', async (status, runtimeStatus) => {
        const state = startRetry('Retrying')
        const answer = uiMessage({ id: 'answer', role: 'assistant', phase: 'final_answer', text: 'Done', turnId, turnIndex: 0 })
        gatewayMocks.getThreadDetail.mockResolvedValueOnce({
          ...page, runtimeStatus, messages: [prompt, answer],
          turnTimingById: { [turnId]: { status, startedAt: 1, completedAt: 2 } },
        })
        await state.loadMessages(threadId, { force: true, replace })
        expect(state.selectedLiveOverlay.value).toBeNull()
        expect(state.messages.value.filter(row => row.turnError)).toMatchObject([{ turnError: { ...error, willRetry: true } }])
        const entries = buildConversationEntries(state.messages.value)
        expect(entries.flatMap(entry => entry.groups.flatMap(group => group.messages)).map(message => message.id))
          .toEqual([prompt.id, answer.id])
        expect(entries.some(entry => entry.worked)).toBe(false)
        if (status === 'completed') expect(state.messages.value.at(-1)?.id).toBe(answer.id)
        expect(retryablePrompt(state.messages.value)).toBeUndefined()
        state.stopRealtimeSync()
      })
    })

    it.each([
      { runtimeStatus: 'working', activeTurnId: turnId, status: 'completed', completedAt: 2 },
      { runtimeStatus: 'notLoaded', activeTurnId: '', status: 'failed', completedAt: 2 },
      { runtimeStatus: 'interrupted', activeTurnId: '', status: 'interrupted', completedAt: null },
    ])('keeps a pending retry on a $runtimeStatus page without a confirmed end', async ({ runtimeStatus, activeTurnId, status, completedAt }) => {
      const state = startRetry('Retrying')
      gatewayMocks.getThreadDetail.mockResolvedValueOnce({
        ...page, runtimeStatus, activeTurnId, inProgress: !!activeTurnId,
        turnTimingById: { [turnId]: { status, startedAt: 1, completedAt } },
      })
      await state.loadMessages(threadId, { force: true })
      expect(state.selectedLiveOverlay.value?.errorText).toBe('Retrying')
      expect(state.messages.value.some(row => row.turnError)).toBe(false)
      state.stopRealtimeSync()
    })
  })

  it.each(['turn/completed', 'history'])('keeps each retry failure and final action through %s and history refreshes', async source => {
    installTestWindow()
    const threadId = 'retry-error-history'
    const turnId = 'turn-retry-error-history'
    const prompt: UiMessage = { id: 'prompt', role: 'user', text: 'run', messageType: 'userMessage', turnId, turnIndex: 0 }
    const upstream = {
      message: 'Selected model is at capacity. Please try a different model.',
      codexErrorInfo: 'policyCapacityUnavailable',
      additionalDetails: 'provider: gateway\nretry-after: 2',
    }
    const terminal = {
      id: 'turn-error:turn:' + turnId,
      role: 'system' as const,
      text: upstream.message,
      messageType: 'turnError',
      turnId,
      turnIndex: 0,
      turnError: { ...upstream, turnId, willRetry: false },
    }
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [prompt, terminal], inProgress: false, activeTurnId: '', hasMoreOlder: false,
      turnIndexByTurnId: { [turnId]: 0 }, runtimeStatus: 'error',
    })
    let notify!: (event: { method: string; params: object; atIso: string }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce(callback => {
      notify = callback
      return vi.fn()
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    notify({ method: 'turn/started', params: { threadId, turn: { id: turnId } }, atIso: '2026-12-28T03:00:00.000Z' })
    notify({
      method: 'item/started', atIso: '2026-12-28T03:00:00.000Z',
      params: { threadId, turnId, item: { type: 'userMessage', id: prompt.id, content: [{ type: 'text', text: prompt.text }] } },
    })
    notify({ method: 'error', params: { threadId, turnId, error: upstream, willRetry: true }, atIso: '2026-12-28T03:00:00.001Z' })
    notify({ method: 'error', params: { threadId, turnId, error: upstream, willRetry: true }, atIso: '2026-12-28T03:00:00.002Z' })
    // Re-delivery preserves the event key and updates that row in place.
    notify({ method: 'error', params: { threadId, turnId, error: upstream, willRetry: true }, atIso: '2026-12-28T03:00:00.001Z' })

    const retryRows = () => state.messages.value.filter(message => message.messageType === 'turnError')
    expect(retryRows()).toHaveLength(2)
    expect(new Set(retryRows().map(message => message.id)).size).toBe(2)
    expect(retryRows().every(message => message.turnError?.willRetry)).toBe(true)
    expect(retryRows()[0]?.turnError?.additionalDetails).toBe('provider: gateway\nretry-after: 2')
    const attemptIds = retryRows().map(message => message.id)
    const expectTerminalAction = () => {
      expect(retryRows().map(message => message.id)).toEqual(attemptIds)
      expect(retryRows().map(message => message.turnError?.willRetry)).toEqual([true, false])
      expect(retryRows().map(message => threadErrorAction(message.turnError!, false))).toEqual([null, 'retry'])
      expect(retryablePrompt(state.messages.value)?.id).toBe(prompt.id)
    }

    if (source === 'history') {
      await state.loadMessages(threadId, { silent: true, force: true, replace: true })
      expect(state.selectedLiveOverlay.value).toBeNull()
    } else {
      notify({
        method: 'turn/completed',
        params: { threadId, turn: { id: turnId, status: 'failed', error: upstream, items: [] } },
        atIso: '2026-12-28T03:00:01.000Z',
      })
    }
    expectTerminalAction()
    notify({ method: 'error', params: { threadId, turnId, error: upstream, willRetry: true }, atIso: '2026-12-28T03:00:00.002Z' })
    expectTerminalAction()
    await state.loadMessages(threadId, { silent: true, force: true })
    expectTerminalAction()
    await state.loadMessages(threadId, { silent: true, force: true, replace: true })
    expectTerminalAction()
    expect(retryRows().map(message => message.text)).toEqual([upstream.message, upstream.message])
    state.stopRealtimeSync()
  })

  it('keeps the final action after a delayed retry and distinct diagnostics across a history refresh', async () => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    const threadId = 'late-retry'
    const turnId = 'model-error'
    const failure = { message: 'Model removed', codexErrorInfo: 'modelNotFound' }
    const attempt = { message: 'Connection lost' }
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    emit('error', { threadId, turnId, error: failure, willRetry: true })
    emit('error', { threadId, turnId, error: failure, willRetry: false })
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error: failure } })
    emit('error', { threadId, turnId, error: attempt, willRetry: true })
    const check = () => {
      const rows = state.messages.value.filter(message => message.turnError)
      expect(rows.map(message => message.text)).toEqual([attempt.message, failure.message])
      expect(rows.map(message => threadErrorAction(message.turnError!, false))).toEqual([null, 'select-model'])
    }
    check()
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [{ id: 'turn-error:turn:' + turnId, turnId, role: 'system', text: failure.message,
        messageType: 'turnError', turnIndex: 0, turnError: { ...failure, turnId, willRetry: false } }],
      inProgress: false, activeTurnId: '', turnIndexByTurnId: { [turnId]: 0 }, runtimeStatus: 'error',
    })
    await state.loadMessages(threadId, { silent: true, force: true })
    check()
    await state.loadMessages(threadId, { silent: true, force: true, replace: true })
    check()
    state.stopRealtimeSync()
  })

  it.each(['serverOverloaded', 'policyCapacityUnavailable', 'modelNotFound'])('does not model-fallback on %s terminal errors', async (codexErrorInfo) => {
    installTestWindow()
    const row = thread('capacity-error', '/tmp/project')
    setupRefreshMocks([{ projectName: 'project', threads: [row] }])
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-capacity')
    const state = useDesktopState()
    state.primeSelectedThread(row.id)
    let emit: (method: string, params: object) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emit = (method, params) => callback({ method, params: { ...params, threadId: row.id } })
      return vi.fn()
    })
    state.startRealtimeSync()
    await state.sendMessageToThread(row.id, 'run')
    emit('turn/completed', {
      turn: {
        id: 'turn-capacity', status: 'failed',
        error: { message: 'Model is not supported', codexErrorInfo },
      },
    })
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    expect(state.messages.value.filter(message => message.messageType === 'turnError')).toHaveLength(1)
    state.stopRealtimeSync()
  })

  it('hydrates context usage on entry without overwriting newer live counts or mixing up chats', async () => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    const threadId = 'chat-with-usage'
    const usage = (totalTokens: number) => {
      const last = { totalTokens, inputTokens: totalTokens, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }
      return { last, total: { ...last, totalTokens: 460000 }, modelContextWindow: 100000 }
    }
    const snapshot = { messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {}, tokenUsage: usage(7000) }
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot)
    await state.loadMessages(threadId)
    expect(state.selectedThreadTokenUsage.value).toMatchObject({ currentContextTokens: 7000, remainingContextPercent: 93 })
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()

    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot)
    const read = state.reloadThreadMessages(threadId)
    emit('thread/tokenUsage/updated', { threadId, tokenUsage: usage(48000) })
    await read
    expect(state.selectedThreadTokenUsage.value?.currentContextTokens).toBe(48000)
    state.primeSelectedThread('other-chat')
    expect(state.selectedThreadTokenUsage.value).toBeNull()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...snapshot, tokenUsage: usage(23500) })
    await state.loadMessages('other-chat')
    expect(state.selectedThreadTokenUsage.value?.currentContextTokens).toBe(23500)
    state.stopRealtimeSync()

    const reopened = useDesktopState()
    reopened.primeSelectedThread(threadId)
    expect(reopened.selectedThreadTokenUsage.value?.currentContextTokens).toBe(48000)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...snapshot, tokenUsage: usage(1800) })
    await reopened.loadMessages(threadId)
    expect(reopened.selectedThreadTokenUsage.value?.currentContextTokens).toBe(1800)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...snapshot, tokenUsage: undefined })
    await reopened.reloadThreadMessages(threadId)
    expect(reopened.selectedThreadTokenUsage.value?.currentContextTokens).toBe(1800)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...snapshot, tokenUsage: null })
    await reopened.reloadThreadMessages(threadId)
    expect(reopened.selectedThreadTokenUsage.value).toBeNull()
  })

  it('shows and clears a TUI public summary recovered by a thread snapshot', async () => {
    installTestWindow()
    const state = useDesktopState()
    state.primeSelectedThread('thread-summary-tui')
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: true, activeTurnId: 'turn-summary-tui',
      activeTurnReasoningSummary: 'Checking tool groups', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    await state.loadMessages('thread-summary-tui', { force: true })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Checking tool groups')
    expect(state.messages.value).toEqual([])

    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: true, activeTurnId: 'turn-summary-tui',
      activeTurnReasoningSummary: '', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    await state.loadMessages('thread-summary-tui', { force: true })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Working')
  })

  it('keeps newer live progress ahead of a snapshot public summary', async () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => { emitNotification = callback; return vi.fn() })
    let resolveRead: ((value: unknown) => void) | undefined
    gatewayMocks.getThreadDetail.mockImplementation(() => new Promise((resolve) => { resolveRead = resolve }))
    const state = useDesktopState()
    state.primeSelectedThread('thread-summary-live')
    state.startRealtimeSync()
    const read = state.loadMessages('thread-summary-live', { force: true })
    emitNotification({
      method: 'item/reasoning/summaryTextDelta',
      params: { threadId: 'thread-summary-live', turnId: 'turn-summary-live', itemId: 'reasoning-live', summaryIndex: 0, delta: '**Checking the latest results**' },
    })
    resolveRead?.({
      messages: [], inProgress: true, activeTurnId: 'turn-summary-live',
      activeTurnReasoningSummary: 'Older snapshot summary', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    await read
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Checking the latest results')
    state.stopRealtimeSync()
  })

  it('shows Persistent working and sleeping status only for a persistent turn', () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-persistent')
    state.startRealtimeSync()
    state.setSelectedReasoningEffort('high')
    expect(state.selectedPersistentTurnStatus.value).toBeNull()

    state.setSelectedReasoningEffort('persistent')
    emitNotification({
      method: 'turn/started',
      params: { threadId: 'thread-persistent', turn: { id: 'turn-persistent', effort: 'persistent' } },
      atIso: '2026-12-24T10:00:00.000Z',
    })
    expect(state.selectedPersistentTurnStatus.value).toMatchObject({ isSleeping: false, durationMs: null })
    state.setSelectedReasoningEffort('high')
    expect(state.selectedPersistentTurnStatus.value).toMatchObject({ isSleeping: false, durationMs: null })

    emitNotification({
      method: 'item/reasoning/summaryTextDelta',
      params: { threadId: 'thread-persistent', turnId: 'turn-persistent', itemId: 'reason-1', delta: '**Checking the latest updates**' },
    })
    emitNotification({
      method: 'item/started',
      params: {
        threadId: 'thread-persistent', turnId: 'turn-persistent',
        item: { id: 'sleep-1', type: 'sleep', durationMs: 90_000 },
      },
      atIso: '2026-12-24T10:00:10.000Z',
    })
    expect(state.selectedPersistentTurnStatus.value).toMatchObject({
      isSleeping: true, startedAtMs: Date.parse('2026-12-24T10:00:10.000Z'), durationMs: 90_000,
    })
    emitNotification({
      method: 'item/completed',
      params: {
        threadId: 'thread-persistent', turnId: 'turn-persistent',
        item: { id: 'sleep-1', type: 'sleep', durationMs: 90_000 },
      },
      atIso: '2026-12-24T10:00:20.000Z',
    })
    expect(state.selectedPersistentTurnStatus.value).toMatchObject({ isSleeping: false })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Checking the latest updates')

    emitNotification({
      method: 'item/started',
      params: {
        threadId: 'thread-persistent', turnId: 'turn-persistent',
        item: { id: 'answer-1', type: 'agentMessage' },
      },
      atIso: '2026-12-24T10:00:20.000Z',
    })
    expect(state.selectedPersistentTurnStatus.value).toMatchObject({ isSleeping: false })
    state.stopRealtimeSync()
  })

  it('uses the externally running turn effort and timestamp instead of composer selection', async () => {
    installTestWindow()
    const runningThread = thread('thread-persistent-tui', '/tmp/project')
    setupRefreshMocks([{ projectName: 'project', threads: [runningThread] }])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: true, activeTurnId: 'turn-tui-persist',
      activeTurnReasoningEffort: 'persistent', activeTurnStartedAtMs: 1798106400000,
      hasMoreOlder: false, turnIndexByTurnId: { 'turn-tui-persist': 0 },
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-persistent-tui')
    state.setSelectedReasoningEffort('high')
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    expect(state.selectedPersistentTurnStatus.value).toEqual({
      isSleeping: false, startedAtMs: 1798106400000, durationMs: null,
    })

    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: true, activeTurnId: 'turn-tui-ordinary',
      activeTurnReasoningEffort: 'high', activeTurnStartedAtMs: 1798106500000,
      hasMoreOlder: false, turnIndexByTurnId: { 'turn-tui-ordinary': 1 },
    })
    state.setSelectedReasoningEffort('persistent')
    await state.loadMessages('thread-persistent-tui', { force: true })
    expect(state.selectedPersistentTurnStatus.value).toBeNull()
  })

  it('recovers a current unfinished sleep timer and ignores completed sleep history', async () => {
    installTestWindow()
    const runningThread = thread('thread-persistent-sleep-tui', '/tmp/project')
    setupRefreshMocks([{ projectName: 'project', threads: [runningThread] }])
    const sleepingMessage = uiMessage({
      id: 'sleep-tui', role: 'system', text: 'Sleep', messageType: 'sleep', turnId: 'turn-sleep-tui',
      sleep: { startedAtMs: 1798106405000, completedAtMs: null, durationMs: 90_000 },
      toolCall: { kind: 'generic', name: 'Sleep', status: 'inProgress' },
    })
    const detail = {
      messages: [sleepingMessage], inProgress: true, activeTurnId: 'turn-sleep-tui',
      activeTurnReasoningEffort: 'persistent', activeTurnStartedAtMs: 1798106400000,
      hasMoreOlder: false, turnIndexByTurnId: { 'turn-sleep-tui': 0 },
    }
    gatewayMocks.getThreadDetail.mockResolvedValue(detail)
    const state = useDesktopState()
    state.primeSelectedThread('thread-persistent-sleep-tui')
    await state.loadMessages('thread-persistent-sleep-tui', { force: true })
    expect(state.selectedPersistentTurnStatus.value).toEqual({
      isSleeping: true, startedAtMs: 1798106405000, durationMs: 90_000,
    })

    gatewayMocks.getThreadDetail.mockResolvedValue({
      ...detail,
      messages: [{
        ...sleepingMessage,
        sleep: { ...sleepingMessage.sleep, completedAtMs: 1798106495000 },
        toolCall: { ...sleepingMessage.toolCall, status: 'completed' },
      }],
    })
    await state.loadMessages('thread-persistent-sleep-tui', { force: true })
    expect(state.selectedPersistentTurnStatus.value).toEqual({
      isSleeping: false, startedAtMs: 1798106400000, durationMs: null,
    })
  })

  it('updates the live thread progress flag from thread/status/changed', () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startRealtimeSync()

    emitNotification({
      method: 'thread/status/changed',
      params: { threadId: 'thread-a', status: { type: 'active', activeFlags: ['等待'] } },
      atIso: '2026-12-18T10:00:00.000Z',
    })
    expect(state.selectedThreadInProgress.value).toBe(true)

    // An external TUI-owned thread is reported as notLoaded by app-server;
    // that status must not make the composer look idle.
    emitNotification({
      method: 'thread/status/changed',
      params: { threadId: 'thread-a', status: { type: 'notLoaded' } },
      atIso: '2026-12-18T10:00:00.500Z',
    })
    expect(state.selectedThreadInProgress.value).toBe(true)

    emitNotification({
      method: 'thread/status/changed',
      params: { threadId: 'thread-a', status: { type: 'idle' } },
      atIso: '2026-12-18T10:00:01.000Z',
    })
    expect(state.selectedThreadInProgress.value).toBe(false)

    emitNotification({
      method: 'thread/status/changed',
      params: { threadId: 'thread-a', status: { type: 'active', activeFlags: [] } },
      atIso: '2026-12-18T10:00:02.000Z',
    })
    expect(state.selectedThreadInProgress.value).toBe(true)
    emitNotification({
      method: 'thread/status/changed',
      params: { threadId: 'thread-a', status: { type: 'systemError' } },
      atIso: '2026-12-18T10:00:03.000Z',
    })
    expect(state.selectedThreadInProgress.value).toBe(false)
  })

  it('lets a newer local idle status override a stale active sidebar summary', async () => {
    installTestWindow()
    const activeSummary = { ...thread('thread-status-race', '/tmp/project'), inProgress: true }
    setupRefreshMocks([{ projectName: 'project', threads: [activeSummary] }])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-active',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-active': 0 },
    })
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-status-race')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(true)
    state.startRealtimeSync()
    emitNotification({
      method: 'thread/status/changed',
      params: { threadId: 'thread-status-race', status: { type: 'idle' } },
    })
    expect(state.projectGroups.value[0]?.threads[0]?.inProgress).toBe(false)
    state.stopRealtimeSync()
  })

  it('updates an external turn from SSE and reads its completed transcript once', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'thread-tui'
    const turnId = 'turn-tui'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/tmp/project')] }])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [uiMessage({ id: 'external-final', role: 'assistant', text: 'Finished in TUI.', turnId, phase: 'final_answer' })],
      inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 0 },
    })
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'active' } })
    emit('codes/thread/activity', {
      threadId, turnId, status: { type: 'active' }, activeTurnReasoningEffort: 'persistent', activeTurnStartedAtMs: 3000,
    })
    emit('codes/thread/activity', { threadId, turnId: 'old', status: { type: 'idle' } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedPersistentTurnStatus.value?.startedAtMs).toBe(3000)
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'idle' } })
    expect(state.selectedThreadInProgress.value).toBe(false)
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.messages.value).toEqual([expect.objectContaining({ id: 'external-final', text: 'Finished in TUI.' })])
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })

  it.each(['notLoaded', 'ready'])('keeps a delayed %s first page beneath a newer external turn', async runtimeStatus => {
    const { emit } = installRealtimeWindow()
    const threadId = 'external-cold-read'
    const turnId = 'live'
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    const earlier = uiMessage({ id: 'previous', role: 'assistant', text: 'Earlier reply', turnId: 'old', turnIndex: 4 })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [earlier], inProgress: false, runtimeStatus, activeTurnId: '',
      hasMoreOlder: true, startTurnIndex: 4, turnIndexByTurnId: { old: 4 },
    })
    const pending = state.loadMessages(threadId)
    emit('codes/thread/activity', {
      threadId, turnId, status: { type: 'active' }, activeTurnReasoningEffort: 'persistent', activeTurnStartedAtMs: 3000,
    })
    emit('item/agentMessage/delta', { threadId, turnId, itemId: 'reply', delta: 'New reply' })
    await pending
    expect(state.messages.value).toMatchObject([earlier, { id: 'reply', text: 'New reply', turnId, turnIndex: 5 }])
    expect(state.hasMoreOlderMessages.value).toBe(true)
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedLiveOverlay.value?.turnId).toBe(turnId)
    expect(state.selectedPersistentTurnStatus.value?.startedAtMs).toBe(3000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('uses history from a stale active page without restarting a finished external turn', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'external-finished'
    const turnId = 'finished'
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'active' } })
    const reply = uiMessage({ id: 'reply', role: 'assistant', text: 'Finished', turnId, turnIndex: 0 })
    const stale = {
      messages: [reply], inProgress: true, activeTurnId: turnId, runtimeStatus: 'working',
      hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 0 }, activeTurnReasoningSummary: 'Still working',
    }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(stale)
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'idle' } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.messages.value).toMatchObject([reply])
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedLiveOverlay.value).toBeNull()
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'active' } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith(threadId)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...stale, activeTurnId: 'next' })
    await state.reloadThreadMessages(threadId)
    expect(state.selectedLiveOverlay.value?.turnId).toBe('next')
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('streams through an undated interrupted header only for the confirmed running turn', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'external-interrupted'
    const turnId = 'live'
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    const interrupted = { status: 'interrupted', startedAt: 1, completedAt: null }
    const page = {
      messages: [], inProgress: true, activeTurnId: turnId, runtimeStatus: 'working', hasMoreOlder: false,
      turnIndexByTurnId: { old: 0, [turnId]: 1 }, turnTimingById: { old: interrupted, [turnId]: interrupted },
    }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page)
    await state.loadMessages(threadId)
    const delta = (id: string, text: string) => emit('item/agentMessage/delta', { threadId, turnId: id, itemId: 'reply', delta: text })
    delta('old', 'Stale')
    delta(turnId, 'Live')
    expect(state.messages.value).toMatchObject([{ id: 'reply', text: 'Live', turnId }])
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...page, inProgress: false, activeTurnId: '', runtimeStatus: 'interrupted',
      turnTimingById: { old: interrupted, [turnId]: { ...interrupted, completedAt: 2 } },
    })
    await state.reloadThreadMessages(threadId)
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'active' } })
    delta(turnId, 'Stale')
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.messages.value).toMatchObject([{ id: 'reply', text: 'Live', turnId }])
    state.stopRealtimeSync()
  })

  it.each(['list', 'page'])('keeps a finished external turn idle on reconnect when the stale %s arrives first', async first => {
    const threadId = 'external-reconnect'
    const turnId = 'finished'
    const { state, emit, runtimeId } = openKeeperStream(threadId)
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'active' } })
    const reply = uiMessage({ id: 'answer', role: 'assistant', text: 'Done', turnId, turnIndex: 0 })
    const page = { messages: [reply], hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 0 } }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page, inProgress: false, activeTurnId: '', runtimeStatus: 'ready' })
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'idle' } })
    await vi.advanceTimersByTimeAsync(1000)
    const stale = { ...page, activeTurnId: turnId, runtimeStatus: 'working', inProgress: true }
    const summary = { ...thread(threadId, '/fixture/project'), inProgress: true, runtimeStatus: 'working' }
    const list = { groups: [{ projectName: 'project', threads: [summary] }], nextCursor: null }
    let release!: () => void
    const delayed = new Promise<void>(resolve => { release = resolve })
    gatewayMocks.getThreadGroupsPage.mockReturnValueOnce(first === 'list' ? Promise.resolve(list) : delayed.then(() => list))
    gatewayMocks.getThreadDetail.mockReturnValueOnce(first === 'page' ? Promise.resolve(stale) : delayed.then(() => stale))
    emit('ready', { runtimeId })
    await vi.advanceTimersByTimeAsync(1000)
    release()
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.messages.value).toMatchObject([reply])
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('keeps pushed account limits in both views without reading them again or accepting an older response', async () => {
    const { emit } = installRealtimeWindow()
    setupRefreshMocks([])
    let finishRead!: (snapshot: null) => void
    gatewayMocks.getAccountRateLimits.mockReturnValueOnce(new Promise(resolve => { finishRead = resolve }))
    const state = useDesktopState()
    state.startRealtimeSync()
    const refresh = state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(gatewayMocks.getAccountRateLimits).toHaveBeenCalledOnce()
    for (const usedPercent of [12, 24]) {
      emit('account/rateLimits/updated', { rateLimits: { limitId: 'codex', primary: { usedPercent, windowDurationMins: 300 } } })
      await vi.advanceTimersByTimeAsync(1000)
    }
    finishRead(null)
    await refresh
    expect(gatewayMocks.getAccountRateLimits).toHaveBeenCalledOnce()
    expect(state.codexQuota.value?.primary?.usedPercent).toBe(24)
    expect(state.accountRateLimitSnapshots.value).toEqual([state.codexQuota.value])
    state.stopRealtimeSync()
    expect(state.accountRateLimitSnapshots.value).toEqual([])
  })

  it('never polls on idle or streaming turns and coalesces final SSE notifications', async () => {
    const { emit, stop } = installRealtimeWindow()
    const threadId = 'streaming'
    const turnId = 'turn-new'
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/tmp/project')] }])
    const detail = { messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} }
    gatewayMocks.getThreadDetail.mockResolvedValue(detail)
    await state.refreshAll({ awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    state.startRealtimeSync()
    emit('ready', { ok: true, runtimeId: 'initial' })
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    await vi.advanceTimersByTimeAsync(120_000)
    emit('turn/started', { threadId, turn: { id: turnId } })
    const item = { id: 'reply', type: 'agentMessage', text: '' }
    emit('item/started', { threadId, turnId, item })
    for (const delta of ['one', ' two', ' three']) {
      emit('item/agentMessage/delta', { threadId, turnId, itemId: item.id, delta })
      await vi.advanceTimersByTimeAsync(500)
    }
    emit('item/completed', { threadId, turnId, item: { ...item, text: 'one two three' } })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(state.messages.value.at(-1)?.text).toBe('one two three')
    expect(gatewayMocks.subscribeCodexNotifications).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getThreadQueueState).toHaveBeenCalledTimes(1)
    expect(goalMocks.getThreadGoal).not.toHaveBeenCalled()
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
    expect(state.messages.value.at(-1)).toMatchObject({ messageType: 'agentMessage', text: 'one two three' })
    emit('thread/compacted', { threadId })
    await vi.advanceTimersByTimeAsync(1000)
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('keeps each prompt’s work separate through an early idle and delayed completion without pulling history', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'steering'
    const turnId = 'active'
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    const command = { type: 'commandExecution', command: 'ls', status: 'completed', exitCode: 0 }
    const items = [
      { id: 'a', type: 'agentMessage', phase: 'commentary', text: 'Before' },
      { ...command, id: 'first' }, { ...command, id: 'second' },
      { id: 'steer', type: 'userMessage', content: [{ type: 'text', text: 'Also check here' }] },
      { id: 'b', type: 'agentMessage', phase: 'commentary', text: 'After' },
      { ...command, id: 'third' },
      { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done.' },
    ]
    for (const item of items) emit('item/completed', { threadId, turnId, item })
    const groups = () => buildConversationEntries(state.messages.value, state.selectedLiveOverlay.value)
      .map(entry => ({
        id: entry.id,
        items: entry.groups.flatMap(group => group.messages.map(message => message.id)),
        folded: entry.groups.filter(group => group.collapsible).flatMap(group => group.messages.map(message => message.id)),
      }))
    const before = groups()
    expect(before.map(entry => entry.items)).toEqual([['a', 'first', 'second'], ['steer'], ['b', 'third'], ['final']])
    expect(before.map(entry => entry.folded)).toEqual([['a', 'first', 'second'], [], ['b', 'third'], []])
    expect(before[0]?.id).not.toBe(before[2]?.id)
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(groups()).toEqual(before)
    expect(state.selectedLiveOverlay.value).toBeNull()
    await vi.advanceTimersByTimeAsync(250)
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed' }, durationMs: 6000 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    expect(groups()).toEqual(before)
    expect(state.messages.value.find(item => item.messageType === 'worked')?.text).toBe('Worked for 6s')
    expect(state.selectedLiveOverlay.value).toBeNull()
    state.stopRealtimeSync()
  })

  it('keeps late tool results and a final reply ahead of a slow idle fallback page', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'slow-fallback'
    const turnId = 'finishing'
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    const command = { id: 'cmd', type: 'commandExecution', command: 'ls' }
    const answer = { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done.' }
    let release!: (detail: unknown) => void
    gatewayMocks.getThreadDetail.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    emit('turn/started', { threadId, turn: { id: turnId } })
    emit('item/started', { threadId, turnId, item: command })
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(state.messages.value.some(item => item.messageType === 'worked')).toBe(false)
    emit('item/agentMessage/delta', { threadId, turnId, itemId: answer.id, phase: answer.phase, delta: answer.text })
    expect(state.messages.value.at(-1)?.text).toBe('Done.')
    expect(state.messages.value.some(item => item.messageType === 'worked')).toBe(false)
    emit('item/completed', { threadId, turnId, item: { ...command, status: 'completed', aggregatedOutput: 'ok' } })
    emit('item/completed', { threadId, turnId, item: answer })
    expect(state.selectedLiveOverlay.value).toBeNull()
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.messages.value.map(item => item.id)).toEqual(['cmd', 'turn-summary:finishing', 'final'])
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed' }, durationMs: 6000 })
    release({ messages: [], inProgress: true, activeTurnId: turnId, hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 0 } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.messages.value.map(item => item.id)).toEqual(['cmd', 'turn-summary:finishing', 'final'])
    expect(state.messages.value[0]?.commandExecution?.aggregatedOutput).toBe('ok')
    expect(state.messages.value[1]?.text).toBe('Worked for 6s')
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    state.stopRealtimeSync()
  })

  it('recovers one missing terminal event after idle, including the confirmed duration', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'missing-completion'
    const turnId = 'done'
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    emit('item/completed', { threadId, turnId, item: { id: 'cmd', type: 'commandExecution', status: 'completed', command: 'ls' } })
    emit('item/completed', { threadId, turnId, item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done.' } })
    const [cmd, final] = state.messages.value
    const worked = uiMessage({ id: 'turn-summary:done', role: 'system', messageType: 'worked', turnId, text: 'Worked for 4s' })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [cmd, worked, final], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 0 },
    })
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    expect(state.messages.value[1]?.text).toBe('Worked')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(state.messages.value.map(item => item.text)).toEqual([cmd.text, 'Worked for 4s', 'Done.'])
    expect(state.selectedThreadInProgress.value).toBe(false)
    state.stopRealtimeSync()
  })

  it.each(['finishing', '', 'new'])('does not resurrect an idle turn when the fallback page reports active id "%s"', async activeTurnId => {
    const { emit } = installRealtimeWindow()
    const threadId = 'stale-recovery'
    const turnId = 'finishing'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/fixture/project')] }])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    emit('item/completed', { threadId, turnId, item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Done.' } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [], activeTurnId, inProgress: !!activeTurnId, runtimeStatus: activeTurnId ? 'working' : 'idle',
      hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 0 },
    })
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith(threadId)
    const next = activeTurnId === 'new'
    expect(state.selectedThread.value?.runtimeStatus).toBe(next ? 'working' : 'ready')
    expect(state.selectedThreadInProgress.value).toBe(next)
    expect(state.selectedLiveOverlay.value?.turnId).toBe(next ? 'new' : undefined)
    expect(state.messages.value.at(-1)?.text).toBe('Done.')
    state.stopRealtimeSync()
  })

  it('ignores external echoes of an idle turn and accepts its delayed failure', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'late-failure'
    const turnId = 'failing'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/fixture/project')] }])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    emit('item/completed', { threadId, turnId, item: { id: 'cmd', type: 'commandExecution', command: 'ls', status: 'completed' } })
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'active' } })
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'idle' } })
    await vi.advanceTimersByTimeAsync(250)
    expect(state.messages.value.map(item => item.id)).toEqual(['cmd'])
    const error = { message: 'Capacity exhausted', codexErrorInfo: 'serverOverloaded' }
    emit('error', { threadId, turnId, error, willRetry: false })
    expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.messages.value.map(item => item.messageType)).toEqual(['commandExecution', 'turnError'])
    expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('shows a failed turn after the idle grace even when its only error is turn/completed', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'idle-then-terminal'
    const turnId = 'failed-after-idle'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/fixture/project')] }])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    emit('error', { threadId, turnId, error: { message: 'Reconnecting 1/5' }, willRetry: true })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [], activeTurnId: turnId, inProgress: true, runtimeStatus: 'working',
      hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 0 },
    })
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    await vi.advanceTimersByTimeAsync(750)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
    expect(state.selectedLiveOverlay.value).toBeNull()

    const failure = { message: 'The provider ended this turn.', codexErrorInfo: 'other' }
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error: failure } })
    expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    expect(state.messages.value.filter(message => message.turnError)).toMatchObject([
      { turnId, text: failure.message, turnError: { willRetry: false } },
    ])
    expect(state.selectedLiveOverlay.value).toBeNull()
    state.stopRealtimeSync()
  })

  it.each(['failed', 'completed'])('ignores a replayed failure after a confirmed %s completion', async status => {
    const { emit } = installRealtimeWindow()
    const threadId = 'settled-replay'
    const turnId = 'settled-turn'
    const error = { message: 'Terminal failure' }
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/fixture/project')] }])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    emit('item/completed', { threadId, turnId, item: { id: 'cmd', type: 'commandExecution', command: 'ls', status: 'completed' } })
    if (status === 'completed') {
      emit('item/completed', { threadId, turnId, item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Done.' } })
    }
    emit('turn/completed', { threadId, turn: { id: turnId, status, error: status === 'failed' ? error : null } })
    const recency = state.selectedThread.value?.recencyAtIso
    const rows = state.messages.value
    await vi.advanceTimersByTimeAsync(1000)
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error } })
    expect(state.selectedThread.value?.runtimeStatus).toBe(status === 'failed' ? 'error' : 'ready')
    expect(state.selectedThread.value?.recencyAtIso).toBe(recency)
    expect(state.messages.value).toEqual(rows)
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('does not revive the retry banner after a turn reported its terminal error', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'terminal-before-retry-replay'
    const turnId = 'terminal-turn'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/fixture/project')] }])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    const failure = { message: 'The provider ended this turn.', codexErrorInfo: 'other' }
    emit('error', { threadId, turnId, error: failure, willRetry: false })
    expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    expect(state.messages.value.filter(message => message.turnError?.willRetry === false)).toHaveLength(1)
    expect(buildConversationEntries(state.messages.value, state.selectedLiveOverlay.value)
      .flatMap(entry => entry.groups.flatMap(group => group.messages))
      .filter(message => message.turnError)).toMatchObject([
        { turnId, turnError: { willRetry: false } },
      ])

    emit('error', { threadId, turnId, error: { message: 'Reconnecting 2/5' }, willRetry: true })
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    expect(state.messages.value.filter(message => message.turnError?.willRetry === false)).toHaveLength(1)
    expect(state.messages.value.some(message => message.turnError?.willRetry === true)).toBe(false)
    expect(buildConversationEntries(state.messages.value, state.selectedLiveOverlay.value)
      .flatMap(entry => entry.groups.flatMap(group => group.messages))
      .filter(message => message.turnError)).toMatchObject([
        { turnId, turnError: { willRetry: false } },
      ])
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error: failure } })
    expect(state.messages.value.filter(message => message.turnError?.willRetry === false)).toHaveLength(1)
    expect(state.selectedLiveOverlay.value).toBeNull()
    emit('turn/started', { threadId, turn: { id: 'next-turn' } })
    emit('error', { threadId, turnId: 'next-turn', error: { message: 'Reconnecting 1/5' }, willRetry: true })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    state.stopRealtimeSync()
  })

  it('keeps a terminal error stopped while the initial page still lists that turn as active', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'terminal-during-open'
    const turnId = 'rejected'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/fixture/project')] }])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    emit('thread/status/changed', { threadId, status: { type: 'active', activeFlags: [] } })
    emit('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } })
    const prompt = { id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: 'Run' }] }
    emit('item/completed', { threadId, turnId, item: prompt })
    const failure = { message: 'The provider ended this turn.', codexErrorInfo: 'other' }
    emit('error', { threadId, turnId, error: failure, willRetry: false })
    expect(state.selectedThreadInProgress.value).toBe(false)

    // The first detail request can start after the terminal SSE event, while
    // the provider has not yet persisted its corresponding turn/completed.
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [uiMessage({ id: 'history', role: 'assistant', text: 'Earlier answer', turnId: 'earlier', turnIndex: 0 }),
        uiMessage({ id: prompt.id, role: 'user', text: 'Run', turnId, turnIndex: 1 })],
      inProgress: true, activeTurnId: turnId, runtimeStatus: 'working', hasMoreOlder: false,
      turnIndexByTurnId: { earlier: 0, [turnId]: 1 },
      turnTimingById: { [turnId]: { status: 'inProgress', startedAt: 1, completedAt: null } },
    })
    const opening = state.ensureThreadMessagesLoaded(threadId)
    emit('error', { threadId, turnId, error: { message: 'Reconnecting 2/5' }, willRetry: true })
    emit('thread/name/updated', { threadId, threadName: 'Late retry delivered' })
    await opening
    expect(state.selectedThread.value).toMatchObject({ title: 'Late retry delivered', runtimeStatus: 'error', inProgress: false })
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(state.messages.value.map(row => row.text)).toEqual(['Earlier answer', 'Run', failure.message])
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith(threadId)

    emit('thread/status/changed', { threadId, status: { type: 'systemError' } })
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error: failure } })
    emit('thread/status/changed', { threadId, status: { type: 'active', activeFlags: [] } })
    emit('turn/started', { threadId, turn: { id: 'next' } })
    emit('error', { threadId, turnId: 'next', error: { message: 'Reconnecting 1/5' }, willRetry: true })
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedLiveOverlay.value).toMatchObject({ turnId: 'next', errorText: 'Reconnecting 1/5' })
    emit('item/completed', { threadId, turnId: 'next', item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Recovered' } })
    emit('turn/completed', { threadId, turn: { id: 'next', status: 'completed' } })
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(state.messages.value.filter(row => row.turnError)).toMatchObject([{ turnId, text: failure.message }])
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each(['terminal notification', 'completed failure'])('keeps a named %s stopped through a later active list and same-turn replays', async outcome => {
    const { emit } = installRealtimeWindow()
    const threadId = 'terminal-before-list'
    const turnId = 'failed'
    const row = thread(threadId, '/fixture/project')
    setupRefreshMocks([{ projectName: 'project', threads: [row] }])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    const failure = { message: 'The provider ended this turn.', codexErrorInfo: 'other' }
    emit('error', { threadId, turnId, error: failure, willRetry: false })
    if (outcome === 'completed failure') {
      emit('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error: failure } })
    }

    // This request starts after the failure, so the progress-revision guard
    // alone cannot distinguish the stale turn-less list from a real recovery.
    const discovered = { ...thread('newly-discovered', row.cwd), runtimeStatus: 'working' as const, inProgress: true }
    gatewayMocks.getThreadGroupsPage.mockResolvedValueOnce({
      groups: [{ projectName: 'project', threads: [{ ...row, runtimeStatus: 'working', inProgress: true }, discovered] }],
      nextCursor: null,
    })
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(2)
    expect(state.selectedThread.value).toMatchObject({ runtimeStatus: 'error', inProgress: false })
    expect(state.getListedThread(discovered.id)).toMatchObject({ runtimeStatus: 'working', inProgress: true })

    emit('error', { threadId, turnId, error: { message: 'Reconnecting 2/5' }, willRetry: true })
    emit('turn/started', { threadId, turn: { id: turnId } })
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'active' } })
    expect(state.selectedThread.value).toMatchObject({ runtimeStatus: 'error', inProgress: false })
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(state.messages.value.filter(message => message.turnError)).toMatchObject([{ turnId, text: failure.message }])

    // A scoped new owner can resume work, including a native Goal wake whose
    // first public evidence is the bridge activity rather than turn/started.
    emit('codes/thread/activity', { threadId, turnId: 'next', status: { type: 'active' } })
    emit('turn/started', { threadId, turn: { id: 'next' } })
    emit('error', { threadId, turnId: 'next', error: { message: 'Reconnecting 1/5' }, willRetry: true })
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedLiveOverlay.value).toMatchObject({ turnId: 'next', errorText: 'Reconnecting 1/5' })
    emit('item/completed', { threadId, turnId: 'next', item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Recovered' } })
    emit('turn/completed', { threadId, turn: { id: 'next', status: 'completed' } })
    expect(state.selectedThread.value).toMatchObject({ runtimeStatus: 'ready', inProgress: false })
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(state.messages.value.filter(message => message.turnError)).toMatchObject([{ turnId, text: failure.message }])
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('recovers a named terminal error when a detail page proves a different turn is active', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'terminal-before-new-detail'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/fixture/project')] }])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: 'failed' } })
    const failure = { message: 'The provider ended this turn.', codexErrorInfo: 'other' }
    emit('error', { threadId, turnId: 'failed', error: failure, willRetry: false })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [uiMessage({ id: 'next-prompt', role: 'user', text: 'Retry', turnId: 'next', turnIndex: 1 })],
      inProgress: true, activeTurnId: 'next', runtimeStatus: 'working', hasMoreOlder: false,
      turnIndexByTurnId: { failed: 0, next: 1 },
      turnTimingById: { failed: { status: 'failed', startedAt: 1, completedAt: 2 },
        next: { status: 'inProgress', startedAt: 3, completedAt: null } },
    })
    await state.ensureThreadMessagesLoaded(threadId)
    expect(state.selectedThread.value).toMatchObject({ runtimeStatus: 'working', inProgress: true })
    expect(state.selectedLiveOverlay.value).toMatchObject({ turnId: 'next', errorText: '' })
    emit('item/completed', { threadId, turnId: 'next', item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Recovered' } })
    emit('turn/completed', { threadId, turn: { id: 'next', status: 'completed' } })
    expect(state.selectedThread.value).toMatchObject({ runtimeStatus: 'ready', inProgress: false })
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each(['error', 'turn/completed', 'codes/thread/activity'])('keeps a successful recovery through a replayed %s failure', async method => {
    const { emit } = installRealtimeWindow()
    const threadId = 'recovered'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/fixture/project')] }])
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    const error = { message: 'Capacity exhausted' }
    const fail = (turnId: string) => {
      if (method === 'error') emit(method, { threadId, turnId, error, willRetry: false })
      else if (method === 'turn/completed') emit(method, { threadId, turn: { id: turnId, status: 'failed', error } })
      else emit(method, { threadId, turnId, status: { type: 'systemError' } })
    }
    emit('turn/started', { threadId, turn: { id: 'z-old' } })
    emit('turn/completed', { threadId, turn: { id: 'z-old', status: 'failed', error } })
    expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    if (method === 'codes/thread/activity') {
      emit(method, { threadId, turnId: 'a-retry', status: { type: 'active' } })
      emit(method, { threadId, turnId: 'a-retry', status: { type: 'idle' } })
    } else {
      emit('turn/started', { threadId, turn: { id: 'a-retry' } })
      emit('item/completed', { threadId, turnId: 'a-retry', item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done.' } })
      emit('turn/completed', { threadId, turn: { id: 'a-retry', status: 'completed' } })
    }
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
    fail('z-old')
    expect(state.selectedThread.value?.runtimeStatus).toBe('ready')
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(state.messages.value.filter(message => message.messageType === 'turnError')).toMatchObject([
      { turnId: 'z-old', text: error.message },
    ])
    fail('unseen')
    expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    state.stopRealtimeSync()
  })

  it('keeps the next submission active through delayed events from the previous idle turn', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'rapid-submit'
    const turnId = 'previous'
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    emit('item/completed', { threadId, turnId, item: { id: 'cmd', type: 'commandExecution', command: 'ls', status: 'completed' } })
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    gatewayMocks.resumeThread.mockResolvedValueOnce({ model: 'gpt-5.4', historyExcluded: true })
    let accept!: (turnId: string) => void
    gatewayMocks.startThreadTurn.mockReturnValueOnce(new Promise(resolve => { accept = resolve }))
    const sent = state.sendMessageToThread(threadId, 'Next')
    await vi.advanceTimersByTimeAsync(1)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledOnce()
    expect(gatewayMocks.steerThreadTurn).not.toHaveBeenCalled()
    emit('error', { threadId, turnId, error: { message: 'Previous failure' }, willRetry: false })
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedLiveOverlay.value?.turnId).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1000)
    emit('turn/started', { threadId, turn: { id: turnId } })
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'active' } })
    expect(state.selectedLiveOverlay.value?.turnId).toBeUndefined()
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'failed' } })
    expect(state.selectedThreadInProgress.value).toBe(true)
    accept('next')
    expect(await sent).toBe(true)
    emit('turn/started', { threadId, turn: { id: 'next' } })
    emit('codes/thread/activity', { threadId, turnId, status: { type: 'active' } })
    emit('turn/started', { threadId, turn: { id: turnId } })
    expect(state.selectedLiveOverlay.value?.turnId).toBe('next')
    expect(state.messages.value.filter(item => item.messageType === 'turnError')).toMatchObject([{ turnId }])
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('settles a streamed turn with distinct sub-agent activity records without rereading history', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'parent'
    const turnId = 'turn-with-agent'
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    const items = [
      { type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['worker'] },
      { type: 'subAgentActivity', id: 'worker-start', kind: 'started', agentThreadId: 'worker', agentPath: '/root/worker' },
      { type: 'subAgentActivity', id: 'worker-end', kind: 'completed', agentThreadId: 'worker', agentPath: '/root/worker' },
      { type: 'agentMessage', id: 'final', phase: 'final_answer', text: 'Done.' },
    ]
    for (const item of items) emit('item/completed', { threadId, turnId, item })
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items }, durationMs: 1000 })
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadGroupsPage).not.toHaveBeenCalled()
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.messages.value.map((message) => message.id)).toEqual(['spawn', 'turn-summary:' + turnId, 'final'])
    expect(state.messages.value[0]?.toolCall?.turnSubagentStatuses).toEqual({ worker: 'done' })
    state.stopRealtimeSync()
  })

  it('reads one recent page when a completed turn is missing its final item', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'missing-final'
    const turnId = 'active'
    const final = uiMessage({ id: 'missing', role: 'assistant', phase: 'final_answer', text: 'Recovered.', turnId })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [final], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 0 },
    })
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    emit('item/completed', { threadId, turnId, item: { id: 'note', type: 'agentMessage', phase: 'commentary', text: 'Checking' } })
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(gatewayMocks.getThreadGroupsPage).not.toHaveBeenCalled()
    expect(state.messages.value).toContainEqual(final)
    state.stopRealtimeSync()
  })

  it.each([
    { earlierPhase: undefined, hasLastReply: false },
    { earlierPhase: 'final_answer', hasLastReply: false },
    { earlierPhase: 'final_answer', hasLastReply: true },
  ])('recovers only a missing post-steer answer (earlier phase: $earlierPhase, last reply: $hasLastReply)', async ({ earlierPhase, hasLastReply }) => {
    const { emit } = installRealtimeWindow()
    const threadId = 'steered'
    const turnId = 'active'
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('turn/started', { threadId, turn: { id: turnId } })
    const items = [
      { id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: 'Start' }] },
      { id: 'earlier', type: 'agentMessage', phase: earlierPhase, text: 'Early response.' },
      { id: 'steer', type: 'userMessage', content: [{ type: 'text', text: 'Continue' }] },
      { id: 'working', type: 'agentMessage', phase: 'commentary', text: 'Checking.' },
      { id: 'cmd', type: 'commandExecution', command: 'ls', status: 'completed', exitCode: 0 },
    ]
    for (const item of items) emit('item/completed', { threadId, turnId, item })
    const done = { id: 'done', type: 'agentMessage', phase: 'final_answer', text: 'Done.' }
    if (hasLastReply) emit('item/completed', { threadId, turnId, item: done })
    else gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [...state.messages.value, uiMessage({ id: done.id, role: 'assistant', phase: done.phase, text: done.text, turnId })],
      inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 0 },
    })
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items: [], itemsView: 'notLoaded', durationMs: 6000 } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(hasLastReply ? 0 : 1)
    expect(state.messages.value.map(message => message.id)).toEqual([
      'prompt', 'earlier', 'steer', 'working', 'cmd', 'turn-summary:active', 'done',
    ])
    expect(state.messages.value.at(-2)?.text).toBe('Worked for 6s')
    state.stopRealtimeSync()
  })

  it('refreshes sidebar changes in one batch without loading any transcripts', async () => {
    const { emit } = installRealtimeWindow()
    const first = thread('thread-first', '/tmp/project')
    const second = thread('thread-new', '/tmp/project')
    setupRefreshMocks([{ projectName: 'project', threads: [first, second] }])
    gatewayMocks.getThreadGroupsPage.mockResolvedValueOnce({ groups: [{ projectName: 'project', threads: [first] }], nextCursor: null })
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    emit('thread/started', { thread: { id: second.id } })
    emit('codes/thread/activity', { threadId: second.id, newThread: true, status: { type: 'idle' }, turnId: '' })
    emit('thread/unarchived', { threadId: second.id })
    emit('turn/completed', { threadId: second.id, turn: { id: 'background', status: 'completed' } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.projectGroups.value.flatMap((group) => group.threads).map((item) => item.id)).toEqual(
      expect.arrayContaining(['thread-first', 'thread-new']),
    )
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('inserts complete thread summaries from SSE without refetching the list or overriding an active turn', async () => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    const row = { id: 'existing', cwd: '/tmp/project', createdAt: 1_800_000_000, updatedAt: 1_800_000_100, preview: 'New request' }
    state.primeSelectedThread(row.id)
    state.startRealtimeSync()
    emit('thread/started', { thread: row })
    expect(state.selectedThread.value).toMatchObject({
      id: row.id, title: row.preview, projectName: row.cwd, createdAtIso: new Date(row.createdAt * 1000).toISOString(),
    })
    emit('turn/started', { threadId: row.id, turn: { id: 'active' } })
    emit('thread/started', { thread: { ...row, preview: '', status: { type: 'idle' } } })
    emit('thread/started', { thread: { ...row, id: 'temporary', ephemeral: true } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.projectGroups.value.flatMap((group) => group.threads)).toEqual([
      expect.objectContaining({ id: row.id, title: row.preview, preview: row.preview, inProgress: true }),
    ])
    expect(gatewayMocks.getThreadGroupsPage).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('moves the completed conversation up with its last answer and keeps the local snapshot read', async () => {
    const { emit } = installRealtimeWindow()
    const first = thread('earlier', '/tmp/project')
    const second = { ...thread('later', first.cwd), updatedAtIso: '2026-04-29T00:00:00.000Z' }
    setupRefreshMocks([{ projectName: first.cwd, threads: [second, first] }])
    const detail = { messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} }
    gatewayMocks.getThreadDetail.mockResolvedValue(detail)
    const state = useDesktopState()
    state.primeSelectedThread(first.id)
    await state.refreshAll({ awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    const turn = { threadId: first.id, turnId: 'latest' }
    emit('turn/started', { ...turn, turn: { id: turn.turnId } })
    const item = { id: 'reply', type: 'agentMessage', phase: 'final_answer', text: 'Completed locally.' }
    emit('item/started', { ...turn, item: { ...item, text: '' } })
    emit('item/completed', { ...turn, item })
    emit('turn/completed', { ...turn, turn: { id: turn.turnId, status: 'completed' } })
    await vi.advanceTimersByTimeAsync(5000)
    emit('thread/started', { thread: {
      id: first.id, cwd: first.cwd, preview: 'Outdated request', updatedAt: Date.parse(first.updatedAtIso) / 1000,
    } })
    expect(state.projectGroups.value[0]?.threads[0]).toMatchObject({
      id: first.id, preview: item.text, title: first.title, inProgress: false, unread: false,
    })
    expect(state.getThreadReply(first.id)).toBe(item.text)
    state.primeSelectedThread(second.id)
    await state.selectThread(first.id)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })

  it('keeps a selected thread read when another agent changes progress', async () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })
    let resolveRead: ((value: unknown) => void) | undefined
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise((resolve) => { resolveRead = resolve }))
    const state = useDesktopState()
    state.primeSelectedThread('thread-main')
    state.startRealtimeSync()

    const pendingRead = state.loadMessages('thread-main')
    emitNotification({
      method: 'turn/started',
      params: { threadId: 'thread-agent', turn: { id: 'turn-agent' } },
    })
    resolveRead?.({
      messages: [uiMessage({ id: 'main-recovered', role: 'assistant', text: 'Recovered main transcript.' })],
      inProgress: true,
      activeTurnId: 'turn-main',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-main': 0 },
    })
    await pendingRead

    expect(state.messages.value).toEqual([expect.objectContaining({ id: 'main-recovered' })])
    expect(state.selectedThreadInProgress.value).toBe(true)
    state.stopRealtimeSync()
  })

  it('keeps a selected thread read across a concurrent sidebar refresh', async () => {
    installTestWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread('thread-main', '/tmp/project')] }])
    let resolveRead: ((value: unknown) => void) | undefined
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise((resolve) => { resolveRead = resolve }))
    const state = useDesktopState()
    state.primeSelectedThread('thread-main')

    const pendingRead = state.loadMessages('thread-main')
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    resolveRead?.({
      messages: [uiMessage({ id: 'main-during-refresh', role: 'assistant', text: 'Loaded while sidebar refreshed.' })],
      inProgress: true,
      activeTurnId: 'turn-main',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-main': 0 },
    })
    await pendingRead

    expect(state.messages.value).toEqual([expect.objectContaining({ id: 'main-during-refresh' })])
    expect(state.selectedThreadInProgress.value).toBe(true)
  })

  it('rejects an older read when the selected thread starts a newer turn', async () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })
    let resolveRead: ((value: unknown) => void) | undefined
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise((resolve) => { resolveRead = resolve }))
    const state = useDesktopState()
    state.primeSelectedThread('thread-main')
    state.startRealtimeSync()
    emitNotification({ method: 'turn/started', params: { threadId: 'thread-main', turn: { id: 'turn-old' } } })

    const pendingRead = state.loadMessages('thread-main')
    emitNotification({ method: 'turn/started', params: { threadId: 'thread-main', turn: { id: 'turn-new' } } })
    resolveRead?.({
      messages: [uiMessage({ id: 'old-read', role: 'assistant', text: 'An older snapshot.' })],
      inProgress: true,
      activeTurnId: 'turn-old',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-old': 0 },
    })
    await pendingRead

    expect(state.messages.value).toEqual([])
    expect(state.selectedLiveOverlay.value?.turnId).toBe('turn-new')
    expect(state.selectedThreadInProgress.value).toBe(true)
    state.stopRealtimeSync()
  })

  it('ignores an in-flight thread read after the SSE subscription is stopped', async () => {
    const { emit } = installRealtimeWindow()
    const current = thread('thread-race', '/tmp/project')
    setupRefreshMocks([{ projectName: 'project', threads: [current] }])
    let resolveRead: ((value: {
      messages: UiMessage[]
      inProgress: boolean
      activeTurnId: string
      hasMoreOlder: boolean
      turnIndexByTurnId: Record<string, number>
    }) => void) | undefined
    gatewayMocks.getThreadDetail.mockImplementation(() => new Promise((resolve) => {
      resolveRead = resolve
    }))
    const state = useDesktopState()
    state.primeSelectedThread('thread-race')
    state.startRealtimeSync()
    emit('turn/completed', { threadId: current.id, turn: { id: 'last', status: 'completed' } })
    await vi.advanceTimersByTimeAsync(1000)
    expect(resolveRead).toBeDefined()
    state.stopRealtimeSync()
    resolveRead?.({
      messages: [uiMessage({ id: 'late', role: 'assistant', text: 'Late response.' })],
      inProgress: true,
      activeTurnId: 'turn-late',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-late': 0 },
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(state.messages.value).toEqual([])
  })

  function openKeeperStream(threadId: string, runtimeId = 'keeper') {
    const { emit } = installRealtimeWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/tmp/project')] }])
    goalMocks.getThreadGoal.mockResolvedValue(null)
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('ready', { runtimeId })
    return { state, emit, runtimeId }
  }

  it('reattaches after a keeper proxy exits without losing the running turn or its streamed prefix', async () => {
    const threadId = 'proxy-exit'
    const turnId = 'running'
    const { state, emit, runtimeId } = openKeeperStream(threadId)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: true, activeTurnId: turnId, hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 0 },
    })
    goalMocks.getThreadGoal.mockResolvedValueOnce(goalSnapshot(threadId, 'Continue the running task'))
    emit('turn/started', { threadId, turn: { id: turnId } })
    const item = { threadId, turnId, itemId: 'reply' }
    emit('item/agentMessage/delta', { ...item, delta: 'Before' })
    gatewayMocks.getPendingServerRequests.mockResolvedValueOnce([{
      id: 17, runtimeId, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId: 'cmd' },
    }])
    emit('codes/appServer/exited', { runtimeId })
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.selectedThreadServerRequests.value).toMatchObject([{ id: 17, runtimeId }])
    emit('item/agentMessage/delta', { ...item, delta: ' after' })
    expect(state.messages.value).toMatchObject([{ text: 'Before after', turnId }])
    expect(state.selectedThreadInProgress.value).toBe(true)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    expect(gatewayMocks.listLoadedThreads).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('recovers approvals, queue and history after another disconnect during a slow recovery', async () => {
    const threadId = 'slow-recovery'
    const turnId = 'running'
    const { state, emit, runtimeId } = openKeeperStream(threadId)
    const running = { messages: [], inProgress: true, activeTurnId: turnId, hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 0 } }
    let finishRead!: () => void
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise((resolve) => { finishRead = () => resolve(running) }))
    emit('ready', { runtimeId })
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(2)
    const approval = { id: 42, runtimeId, method: 'item/commandExecution/requestApproval', params: { threadId, turnId, itemId: 'cmd' } }
    gatewayMocks.getPendingServerRequests.mockResolvedValueOnce([approval])
    gatewayMocks.getThreadQueueState.mockResolvedValueOnce({ [threadId]: [{ id: 'new', text: 'queued while disconnected' }] })
    const message = uiMessage({ id: 'reply', role: 'assistant', text: 'Waiting for approval', turnId, turnIndex: 0 })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...running, messages: [message] })
    emit('ready', { runtimeId })
    emit('ready', { runtimeId })
    finishRead()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(state.selectedThreadServerRequests.value).toMatchObject([{ id: approval.id, runtimeId }])
    expect(state.selectedThreadQueuedMessages.value).toMatchObject([{ id: 'new' }])
    expect(state.messages.value).toMatchObject([message])
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.getThreadQueueState).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(3)
    expect(goalMocks.getThreadGoal).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('rereads the visible page after a pre-disconnect history request settles', async () => {
    const threadId = 'pre-disconnect'
    const turnId = 'old-turn'
    const { state, emit, runtimeId } = openKeeperStream(threadId)
    const page = { inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 0 } }
    let finishRead!: () => void
    const final = uiMessage({ id: 'reply', role: 'assistant', text: 'Finished offline', turnId, turnIndex: 0 })
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise((resolve) => {
      finishRead = () => resolve({ ...page, messages: [], activeTurnId: turnId, inProgress: true })
    })).mockResolvedValueOnce({ ...page, messages: [final] })
    const initial = state.loadMessages(threadId)
    emit('ready', { runtimeId })
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    finishRead()
    await initial
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.messages.value).toMatchObject([final])
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    state.stopRealtimeSync()
  })

  it.each(['stop', 'replacement'])('cancels a trailing keeper recovery on %s', async (reason) => {
    const threadId = 'replacement'
    const { state, emit, runtimeId } = openKeeperStream(threadId, 'original')
    const page = { inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} }
    const final = uiMessage({ id: 'reply', role: 'assistant', text: 'Replacement' })
    let finishRead!: () => void
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise((resolve) => {
      finishRead = () => resolve({ ...page, messages: [{ ...final, text: 'Old runtime' }] })
    })).mockResolvedValue({ ...page, messages: [final] })
    emit('codes/appServer/exited', { runtimeId })
    await vi.advanceTimersByTimeAsync(1)
    emit('ready', { runtimeId })
    if (reason === 'stop') state.stopRealtimeSync()
    else emit('codes/appServer/restarted', { runtimeId: 'replacement' })
    await vi.advanceTimersByTimeAsync(1)
    const expected = reason === 'stop' ? [] : [final]
    expect(state.messages.value).toMatchObject(expected)
    finishRead()
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.messages.value).toMatchObject(expected)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(reason === 'stop' ? 1 : 2)
    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(reason === 'stop' ? 2 : 3)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('keeps an external turn active through stale sidebar data and refreshes once per SSE reconnect', async () => {
    const { emit } = installRealtimeWindow()
    const listed = thread('thread-external', '/tmp/project')
    setupRefreshMocks([{ projectName: 'project', threads: [listed] }])
    goalMocks.getThreadGoal.mockResolvedValue(null)
    const detail = {
      messages: [], inProgress: true, activeTurnId: 'turn-external', hasMoreOlder: false, turnIndexByTurnId: { 'turn-external': 0 },
    }
    gatewayMocks.getThreadDetail.mockResolvedValue(detail)
    const state = useDesktopState()
    state.primeSelectedThread(listed.id)
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    const ready = (runtimeId: string) => emit('ready', { ok: true, runtimeId })
    state.startRealtimeSync()
    ready('first')
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
    let resolveStaleRead!: (value: typeof detail) => void
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise((resolve) => { resolveStaleRead = resolve }))
    ready('first')
    ready('first')
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(2)
    expect(state.selectedThreadInProgress.value).toBe(true)
    resolveStaleRead(detail)
    await Promise.resolve()
    state.lockThreadForActiveWriter(listed.id, new Error('thread already has an active writer'))
    emit('codes/appServer/restarted', { runtimeId: 'next' })
    emit('codes/appServer/restarted', { runtimeId: 'next' })
    ready('next')
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(3)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(3)
    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(3)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    ready('another')
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(4)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(4)
    state.stopRealtimeSync()
  })

  it('skips a pending completion on thread switch and replaces reverted history on the visible thread', async () => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    state.primeSelectedThread('first')
    state.startRealtimeSync()
    emit('turn/completed', { threadId: 'first', turn: { id: 'turn', status: 'completed' } })
    const removed = uiMessage({ id: 'removed', role: 'user', text: 'obsolete', turnId: 'old' })
    const empty = { messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {} }
    gatewayMocks.getThreadDetail.mockResolvedValue(empty).mockResolvedValueOnce({ ...empty, messages: [removed], turnIndexByTurnId: { old: 0 } })
    await state.selectThread('second')
    expect(state.messages.value).toHaveLength(1)
    emit('thread/reverted', { threadId: 'second' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getThreadDetail.mock.calls).toEqual([['second'], ['second']])
    expect(state.messages.value).toEqual([])
    state.stopRealtimeSync()
  })

  it('surfaces model and hook lifecycle notifications in the live activity label', () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startRealtimeSync()

    emitNotification({
      method: 'model/rerouted',
      params: { threadId: 'thread-a', fromModel: 'gpt-5.4', toModel: 'gpt-5.4-mini', reason: 'highRiskCyberActivity' },
      atIso: '2026-12-18T10:00:00.000Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Model rerouted')

    emitNotification({
      method: 'hook/started',
      params: { threadId: 'thread-a', turnId: 'turn-1', run: { eventName: 'afterTurn', handlerType: 'command', statusMessage: null } },
      atIso: '2026-12-18T10:00:01.000Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Running hook')
  })

  it('keeps reasoning deltas out of the live overlay while showing thinking activity', () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startRealtimeSync()

    emitNotification({
      method: 'item/started',
      params: { threadId: 'thread-a', item: { id: 'reason-1', type: 'reasoning' } },
      atIso: '2026-12-18T10:00:00.000Z',
    })
    emitNotification({
      method: 'item/reasoning/textDelta',
      params: { threadId: 'thread-a', itemId: 'reason-1', delta: 'private chain of thought' },
      atIso: '2026-12-18T10:00:01.000Z',
    })

    expect(state.selectedLiveOverlay.value).toMatchObject({
      activityLabel: 'Thinking',
      errorText: '',
    })
    expect(state.selectedLiveOverlay.value).not.toHaveProperty('reasoningText')
  })

  it('accumulates public reasoning summary fragments and resets them per turn', () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startRealtimeSync()

    emitNotification({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-1' } },
      atIso: '2026-12-18T10:00:00.000Z',
    })
    emitNotification({
      method: 'item/started',
      params: { threadId: 'thread-a', turnId: 'turn-1', item: { id: 'reason-1', type: 'reasoning' } },
      atIso: '2026-12-18T10:00:00.100Z',
    })
    emitNotification({
      method: 'item/reasoning/summaryTextDelta',
      params: { threadId: 'thread-a', turnId: 'turn-1', itemId: 'reason-1', summaryIndex: 0, delta: 'Checking ' },
      atIso: '2026-12-18T10:00:00.200Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Checking')

    emitNotification({
      method: 'item/reasoning/summaryTextDelta',
      params: { threadId: 'thread-a', turnId: 'turn-1', itemId: 'reason-1', summaryIndex: 0, delta: 'the grouped files' },
      atIso: '2026-12-18T10:00:00.300Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Checking the grouped files')

    emitNotification({
      method: 'item/reasoning/textDelta',
      params: { threadId: 'thread-a', turnId: 'turn-1', itemId: 'reason-1', delta: 'private chain of thought' },
      atIso: '2026-12-18T10:00:00.400Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Checking the grouped files')

    emitNotification({
      method: 'item/reasoning/summaryTextDelta',
      params: { threadId: 'thread-a', turnId: 'turn-1', itemId: 'reason-1', summaryIndex: 1, delta: 'Now checking tests' },
      atIso: '2026-12-18T10:00:00.500Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Now checking tests')
    emitNotification({
      method: 'item/reasoning/summaryTextDelta',
      params: { threadId: 'thread-a', turnId: 'turn-1', itemId: 'reason-1', summaryIndex: 0, delta: ' (earlier part)' },
      atIso: '2026-12-18T10:00:00.600Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Now checking tests')

    emitNotification({
      method: 'item/started',
      params: { threadId: 'thread-a', turnId: 'turn-1', item: { id: 'reason-2', type: 'reasoning' } },
      atIso: '2026-12-18T10:00:00.650Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Thinking')
    emitNotification({
      method: 'item/reasoning/summaryTextDelta',
      params: { threadId: 'thread-a', turnId: 'turn-1', itemId: 'reason-1', summaryIndex: 2, delta: 'Late stale text' },
      atIso: '2026-12-18T10:00:00.660Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Thinking')
    emitNotification({
      method: 'item/reasoning/summaryTextDelta',
      params: { threadId: 'thread-a', turnId: 'turn-1', itemId: 'reason-2', summaryIndex: 0, delta: 'Reviewing the changed files' },
      atIso: '2026-12-18T10:00:00.670Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Reviewing the changed files')

    emitNotification({
      method: 'item/completed',
      params: {
        threadId: 'thread-a', turnId: 'turn-1',
        item: { id: 'reason-2', type: 'reasoning', summary: ['Reviewing the changed files'], content: [] },
      },
      atIso: '2026-12-18T10:00:00.700Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Thinking')
    emitNotification({
      method: 'item/started',
      params: { threadId: 'thread-a', turnId: 'turn-1', item: { id: 'answer-1', type: 'agentMessage' } },
      atIso: '2026-12-18T10:00:00.800Z',
    })
    expect(state.selectedLiveOverlay.value).toMatchObject({
      activityLabel: 'Writing response',
      activityDetails: [],
    })
    emitNotification({
      method: 'item/reasoning/summaryTextDelta',
      params: { threadId: 'thread-a', turnId: 'turn-1', itemId: 'reason-2', summaryIndex: 1, delta: 'Late reasoning text' },
      atIso: '2026-12-18T10:00:00.900Z',
    })
    expect(state.selectedLiveOverlay.value).toMatchObject({
      activityLabel: 'Writing response',
      activityDetails: [],
    })

    emitNotification({
      method: 'turn/started',
      params: { threadId: 'thread-a', turn: { id: 'turn-2' } },
      atIso: '2026-12-18T10:01:00.000Z',
    })
    emitNotification({
      method: 'item/reasoning/summaryPartAdded',
      params: { threadId: 'thread-a', turnId: 'turn-2', itemId: 'reason-2', summaryIndex: 0 },
      atIso: '2026-12-18T10:01:00.100Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Thinking')
    emitNotification({
      method: 'item/reasoning/summaryTextDelta',
      params: { threadId: 'thread-a', turnId: 'turn-2', itemId: 'reason-2', summaryIndex: 0, delta: 'Inspecting the new request' },
      atIso: '2026-12-18T10:01:00.200Z',
    })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Inspecting the new request')
  })

  it('updates live file changes from item/fileChange/patchUpdated', () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startRealtimeSync()

    emitNotification({
      method: 'item/fileChange/patchUpdated',
      params: {
        threadId: 'thread-a',
        turnId: 'turn-1',
        itemId: 'file-change-1',
        changes: [{ path: 'src/app.ts', kind: { type: 'update' }, diff: '-old\n+new\n' }],
      },
      atIso: '2026-12-18T10:00:00.000Z',
    })

    expect(state.messages.value).toEqual([expect.objectContaining({
      id: 'file-change-1',
      messageType: 'fileChange',
      fileChangeStatus: 'inProgress',
      fileChanges: [expect.objectContaining({ path: 'src/app.ts', diff: '-old\n+new\n' })],
    })])
  })

  it('refreshes installed skills when the app-server emits skills/changed', async () => {
    installTestWindow()
    gatewayMocks.getSkillsList.mockResolvedValue([{ name: 'new-skill', path: '/tmp/new-skill/SKILL.md' }])
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })

    const state = useDesktopState()
    state.startRealtimeSync()
    emitNotification({ method: 'skills/changed', params: {}, atIso: '2026-12-18T10:00:00.000Z' })
    await Promise.resolve()
    await Promise.resolve()

    expect(gatewayMocks.getSkillsList).toHaveBeenCalled()
    expect(state.installedSkills.value).toEqual([{ name: 'new-skill', path: '/tmp/new-skill/SKILL.md' }])
  })

  it('keeps a restored approval tied to its Codex instance even if a replacement reuses the ID', async () => {
    installTestWindow()
    let notify!: (event: { method: string; params: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => { notify = callback; return vi.fn() })
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    const approval = {
      id: 1, runtimeId: 'codex-a', method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thread-a', turnId: 'turn-1', itemId: 'cmd', kind: 'humanCommand', command: 'echo A' },
    }
    gatewayMocks.getPendingServerRequests.mockResolvedValueOnce([approval])
    state.startRealtimeSync()
    notify({ method: 'ready', params: { runtimeId: 'codex-a' } })
    await vi.waitFor(() => expect(state.selectedThreadServerRequests.value[0]?.runtimeId).toBe('codex-a'))

    let acknowledge!: () => void
    gatewayMocks.replyToServerRequest.mockImplementationOnce(() => new Promise<void>((resolve) => { acknowledge = resolve }))
    const answer = state.respondToPendingServerRequest({ id: 1, result: { decision: 'decline' } })
    expect(gatewayMocks.replyToServerRequest).toHaveBeenCalledWith(1, expect.objectContaining({
      runtimeId: 'codex-a', result: { decision: 'decline' },
    }))
    notify({ method: 'server/request', params: { ...approval, runtimeId: 'codex-b', params: { ...approval.params, command: 'echo B' } } })
    acknowledge()
    await answer
    expect(state.selectedThreadServerRequests.value[0]?.runtimeId).toBe('codex-b')
    await expect(state.respondToPendingServerRequest({ id: 1, runtimeId: 'codex-a', result: { decision: 'accept' } })).resolves.toBe(false)
    expect(gatewayMocks.replyToServerRequest).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })

  it('removes pending requests for both serverRequest/resolved requestId variants', () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startRealtimeSync()
    emitNotification({
      method: 'server/request',
      params: {
        id: 42,
        method: 'item/tool/requestUserInput',
        params: { threadId: 'thread-a', turnId: 'turn-1', itemId: 'item-1', questions: [] },
      },
      atIso: '2026-12-18T10:00:00.000Z',
    })
    expect(state.selectedThreadServerRequests.value).toHaveLength(1)

    emitNotification({
      method: 'serverRequest/resolved',
      params: { requestId: '42', threadId: 'thread-a' },
      atIso: '2026-12-18T10:00:01.000Z',
    })
    expect(state.selectedThreadServerRequests.value).toHaveLength(0)
  })

  it('exposes pending requests for an inspected child thread while the parent remains selected', async () => {
    installTestWindow()
    let notify!: (event: { method: string; params: object }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => {
      notify = callback
      return vi.fn()
    })

    const state = useDesktopState()
    state.primeSelectedThread('parent-thread')
    state.startRealtimeSync()
    const request = {
      id: 43,
      runtimeId: 'codex-child',
      method: 'item/tool/requestUserInput',
      receivedAtIso: '2026-12-18T10:00:00.000Z',
      params: {
        threadId: 'child-thread',
        turnId: 'child-turn',
        itemId: 'question',
        questions: [],
      },
    }
    notify({ method: 'server/request', params: request })

    expect(state.selectedThreadServerRequests.value).toEqual([])
    expect(state.getThreadPendingRequests('child-thread')).toMatchObject([{
      id: request.id,
      runtimeId: request.runtimeId,
      threadId: 'child-thread',
      turnId: 'child-turn',
      itemId: 'question',
      params: request.params,
    }])

    await expect(state.respondToPendingServerRequest({
      id: request.id,
      runtimeId: request.runtimeId,
      result: { answers: {} },
    })).resolves.toBe(true)
    expect(gatewayMocks.replyToServerRequest).toHaveBeenCalledWith(request.id, expect.objectContaining({
      runtimeId: request.runtimeId,
      result: { answers: {} },
    }))
    state.stopRealtimeSync()
  })
})

describe('external turn item changes', () => {
  const threadId = 'tui'
  const turnId = 'running'
  const ids = { threadId, turnId }
  const activity = 'codes/thread/activity'
  const changed = 'codes/thread/itemsChanged'
  const active = { ...ids, status: { type: 'active' } }
  const initial = {
    messages: [], inProgress: true, runtimeStatus: 'working', activeTurnId: turnId,
    turnIndexByTurnId: { [turnId]: 3 }, hasMoreOlder: true, startTurnIndex: 3,
  }

  function reply(id: string, text = id): UiMessage {
    return uiMessage({ id, turnId, role: 'assistant', text, phase: 'commentary' })
  }

  afterEach(() => {
    expect(gatewayMocks.getThreadTurnChanges).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
  })

  function open() {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    return { state, emit }
  }

  it('streams external text once and ignores duplicate snapshots and late deltas', async () => {
    const { state, emit } = open()
    const item = { id: 'reply', type: 'agentMessage', phase: 'commentary', text: 'Hello from TUI' }
    emit(activity, active)
    emit('item/started', { ...ids, item: { ...item, text: '' } })
    for (const delta of ['Hello', ' from TUI']) emit('item/agentMessage/delta', { ...ids, itemId: item.id, delta })
    await vi.advanceTimersByTimeAsync(100)
    expect(state.messages.value).toMatchObject([{ id: item.id, turnId, text: item.text, phase: item.phase }])
    emit('item/completed', { ...ids, item })
    emit('item/completed', { ...ids, item })
    emit('item/agentMessage/delta', { ...ids, itemId: item.id, delta: ' stale' })
    for (let index = 0; index < 20; index++) emit(changed, ids)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.messages.value).toMatchObject([{ id: item.id, turnId, text: item.text }])
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('keeps a streamed command preview when only the final output is deferred', async () => {
    const { state, emit } = open()
    const item = { id: 'cmd', type: 'commandExecution', command: 'pwd', status: 'inProgress', aggregatedOutput: '' }
    emit(activity, active)
    emit('item/commandExecution/outputDelta', { ...ids, itemId: item.id, delta: '/tmp\n' })
    emit('item/started', { ...ids, item })
    expect(state.messages.value[0]?.commandExecution?.aggregatedOutput).toBe('/tmp\n')
    emit('item/completed', { ...ids, item: { ...item, status: 'completed', outputDeferred: true, exitCode: 0 } })
    emit('item/started', { ...ids, item })
    emit('item/commandExecution/outputDelta', { ...ids, itemId: item.id, delta: 'stale' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.messages.value).toMatchObject([{
      id: item.id, outputDeferred: true, commandExecution: { status: 'completed', aggregatedOutput: '/tmp\n' },
    }])
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('merges external command completion and new text with a delayed initial page and earlier turns', async () => {
    const { state, emit } = open()
    const earlier = { ...reply('previous'), turnId: 'before', turnIndex: 2 }
    const command = { command: 'pwd', cwd: null, status: 'inProgress' as const, aggregatedOutput: '', exitCode: null }
    const prompt = uiMessage({ id: 'prompt', role: 'user', text: 'Start', turnId })
    const cmd = uiMessage({ id: 'cmd', turnId, role: 'system', messageType: 'commandExecution', text: 'pwd', commandExecution: command })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...initial, messages: [prompt, cmd, reply('note')] })
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce({
      messages: [earlier], turnIndexByTurnId: { before: 2 }, hasMoreOlder: true, startTurnIndex: 2,
    })
    const loading = state.loadMessages(threadId)
    emit(activity, active)
    emit('item/completed', { ...ids, item: {
      type: 'commandExecution', id: 'cmd', command: 'pwd', status: 'completed', aggregatedOutput: 'Output', exitCode: 0,
    } })
    emit('item/agentMessage/delta', { ...ids, itemId: 'tail', delta: 'Writing' })
    await loading
    await state.loadOlderMessages()
    emit('item/agentMessage/delta', { ...ids, itemId: 'tail', delta: ' done' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.messages.value.map(row => row.id)).toEqual(['previous', 'prompt', 'cmd', 'note', 'tail'])
    expect(state.messages.value[2]?.commandExecution).toMatchObject({ status: 'completed', aggregatedOutput: 'Output' })
    expect(state.messages.value[4]).toMatchObject({ text: 'Writing done', turnIndex: 3 })
    expect(state.hasMoreOlderMessages.value).toBe(true)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    state.stopRealtimeSync()
  })

  it.each(['reply', 'command', 'live summary'])('retires only the snapshot summary on a newly completed external item (%s)', async mode => {
    const { state, emit } = open()
    const summary = 'Checking earlier work'
    const command = { command: 'pwd', cwd: null, status: 'inProgress' as const, aggregatedOutput: '', exitCode: null }
    const old = uiMessage({ id: 'old', turnId, role: 'system', messageType: 'commandExecution', text: 'pwd', commandExecution: command })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...initial, messages: [old], activeTurnReasoningSummary: summary })
    await state.loadMessages(threadId)
    emit(activity, active)
    const completed = { type: 'commandExecution', command: 'pwd', status: 'completed', exitCode: 0 }
    emit('item/completed', { ...ids, item: { ...completed, id: 'old' } })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe(summary)
    if (mode === 'live summary') {
      emit('item/reasoning/summaryTextDelta', { ...ids, itemId: 'live', summaryIndex: 0, delta: 'New live progress' })
    }
    const next = mode === 'command' ? completed : { type: 'agentMessage', phase: 'commentary', text: 'New reply' }
    emit('item/completed', { ...ids, item: { ...next, id: 'new' } })
    expect(state.messages.value.map(message => message.id)).toEqual(['old', 'new'])
    expect(state.selectedLiveOverlay.value).toMatchObject({ turnId, activityLabel: mode === 'live summary' ? 'New live progress' : 'Working' })
    state.stopRealtimeSync()
  })

  it.each(['before', 'during', 'after'])('keeps SSE output and activity arriving %s a stale interrupted page', async timing => {
    const { state, emit } = open()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...initial, messages: [reply('visible')], inProgress: false, activeTurnId: '', runtimeStatus: 'interrupted',
      turnTimingById: { [turnId]: { status: 'interrupted', startedAt: 1, completedAt: null } },
      interruptedTurnCursor: { turnId, lastItemId: 'raw-end' },
    })
    function notify() {
      emit(activity, active)
      emit('item/agentMessage/delta', { ...ids, itemId: 'fresh', delta: 'New text' })
    }
    if (timing === 'before') notify()
    const loading = state.loadMessages(threadId)
    if (timing === 'during') notify()
    await loading
    if (timing === 'after') {
      expect(state.selectedThreadInProgress.value).toBe(false)
      notify()
    }
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.messages.value.map(row => row.id)).toEqual(['visible', 'fresh'])
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    state.stopRealtimeSync()
  })

  it.each(['before', 'during', 'after'])('restores only provisional pending work when owning external activity arrives %s an uncertain interrupted page', async timing => {
    const { state, emit } = open()
    const mcp: UiMessage = { id: 'pending-mcp', role: 'system', text: 'fixture · inspect', messageType: 'mcpToolCall', turnId, turnIndex: 3, interruptedByTurn: true, toolCall: { kind: 'mcp', name: 'fixture · inspect', status: 'interrupted', output: 'partial MCP' } }
    const edit: UiMessage = { id: 'pending-edit', role: 'system', text: '', messageType: 'fileChange', turnId, turnIndex: 3, interruptedByTurn: true, fileChangeStatus: 'interrupted', fileChanges: [] }
    const done: UiMessage = { ...mcp, id: 'done-mcp', interruptedByTurn: undefined, toolCall: { ...mcp.toolCall!, status: 'completed', output: 'already done' } }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...initial, messages: [mcp, edit, done], inProgress: false, activeTurnId: '', runtimeStatus: 'interrupted',
      turnTimingById: { [turnId]: { status: 'interrupted', startedAt: 1, completedAt: null } },
      interruptedTurnCursor: { turnId, lastItemId: 'raw-end' },
    })
    const notify = () => emit(activity, active)
    if (timing === 'before') notify()
    const loading = state.loadMessages(threadId)
    if (timing === 'during') notify()
    await loading
    if (timing === 'after') notify()
    emit('item/mcpToolCall/progress', { ...ids, itemId: mcp.id, message: 'New live progress' })
    const changes = [{ path: 'src/live.ts', kind: { type: 'update', move_path: null }, diff: '-old\n+live\n' }]
    emit('item/fileChange/patchUpdated', { ...ids, itemId: edit.id, changes })
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.messages.value.find(message => message.id === mcp.id)).toMatchObject({ toolCall: { status: 'inProgress', progress: ['New live progress'], output: 'partial MCP' } })
    expect(state.messages.value.find(message => message.id === edit.id)).toMatchObject({ fileChangeStatus: 'inProgress', fileChanges: [{ path: 'src/live.ts' }] })
    expect(state.messages.value.find(message => message.id === done.id)?.toolCall?.status).toBe('completed')
    expect(state.messages.value.some(message => message.interruptedByTurn)).toBe(false)
    state.stopRealtimeSync()
  })

  it('isolates a read-only agent pane from its parent even with matching item and turn IDs', async () => {
    const { state, emit } = open()
    const child = { threadId: 'child', turnId }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(initial).mockResolvedValueOnce(initial)
    await state.loadMessages(threadId)
    await state.inspectAgent(child.threadId)
    for (const target of [ids, child]) {
      emit(activity, { ...target, status: { type: 'active' } })
      emit('item/agentMessage/delta', { ...target, itemId: 'identical-id', delta: target.threadId })
    }
    await vi.advanceTimersByTimeAsync(500)
    expect(state.messages.value).toMatchObject([{ text: threadId }])
    expect(state.agentTranscript.value.messages).toMatchObject([{ text: child.threadId }])
    await state.inspectAgent('')
    emit('item/agentMessage/delta', { ...child, itemId: 'identical-id', delta: ' hidden' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.messages.value).toMatchObject([{ text: threadId }])
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    state.stopRealtimeSync()
  })

  it('receives external items after a blocked first page without claiming the writer', async () => {
    const { state, emit } = open()
    gatewayMocks.getThreadDetail.mockRejectedValueOnce(new Error('thread already has an active writer'))
    await state.loadMessages(threadId)
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    emit(activity, active)
    emit('item/agentMessage/delta', { ...ids, itemId: 'fresh', delta: 'Fresh' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(state.messages.value).toMatchObject([{ text: 'Fresh' }])
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('tracks a loaded thread while hidden without rereading it on a quick return', async () => {
    const { state, emit } = open()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...initial, messages: [reply('first')] })
    await state.loadMessages(threadId)
    emit(activity, active)
    state.primeSelectedThread('other')
    emit('item/agentMessage/delta', { ...ids, itemId: 'second', delta: 'While hidden' })
    await vi.advanceTimersByTimeAsync(100)
    expect(state.messages.value).toEqual([])
    await state.selectThread(threadId)
    expect(state.messages.value.map(message => message.text)).toEqual(['first', 'While hidden'])
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    state.stopRealtimeSync()
  })

  it.each([true, false])('coalesces unresolved external changes into one page correction (active: %s)', async running => {
    const { state, emit } = open()
    const page = running ? initial : { ...initial, inProgress: false, activeTurnId: '', runtimeStatus: 'ready' }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page, messages: [reply('first')] })
      .mockResolvedValueOnce({ ...page, messages: [reply('first'), reply('second')] })
    await state.loadMessages(threadId)
    if (running) emit(activity, active)
    for (let index = 0; index < 20; index++) emit(changed, { ...ids, unresolved: true })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    expect(state.messages.value.map(message => message.id)).toEqual(['first', 'second'])
    expect(state.selectedThreadInProgress.value).toBe(running)
    if (running) {
      emit(changed, { ...ids, unresolved: true })
      await vi.advanceTimersByTimeAsync(1000)
      expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
      emit('item/agentMessage/delta', { ...ids, itemId: 'third', delta: 'Still running' })
      await vi.advanceTimersByTimeAsync(100)
      expect(state.messages.value.at(-1)?.text).toBe('Still running')
    }
    state.stopRealtimeSync()
  })
})

describe('terminal interaction notifications', () => {
  it('retains stdin through command completion and history refreshes', async () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-terminal')
    state.startRealtimeSync()

    emitNotification({
      method: 'item/started',
      params: {
        threadId: 'thread-terminal',
        turnId: 'turn-terminal',
        item: { type: 'commandExecution', id: 'command-terminal', command: 'cat', cwd: '/tmp', processId: 'proc-1' },
      },
      atIso: '2026-12-17T10:00:00.000Z',
    })
    emitNotification({
      method: 'item/commandExecution/terminalInteraction',
      params: {
        threadId: 'thread-terminal',
        turnId: 'turn-terminal',
        itemId: 'command-terminal',
        processId: 'proc-1',
        stdin: 'hello\n',
      },
      atIso: '2026-12-17T10:00:01.000Z',
    })

    expect(state.messages.value).toEqual([expect.objectContaining({
      id: 'command-terminal',
      commandExecution: expect.objectContaining({
        processId: 'proc-1',
        terminalInteractions: [{ processId: 'proc-1', stdin: 'hello\n' }],
      }),
    })])

    emitNotification({
      method: 'item/completed',
      params: {
        threadId: 'thread-terminal',
        turnId: 'turn-terminal',
        item: { type: 'commandExecution', id: 'command-terminal', command: 'cat', cwd: '/tmp', processId: 'proc-1', status: 'completed', aggregatedOutput: 'hello\n', exitCode: 0 },
      },
      atIso: '2026-12-17T10:00:02.000Z',
    })

    const command = state.messages.value[0]
    expect(command?.commandExecution?.terminalInteractions).toEqual([{ processId: 'proc-1', stdin: 'hello\n' }])
    emitNotification({
      method: 'turn/completed',
      params: { threadId: 'thread-terminal', turnId: 'turn-terminal' },
      atIso: '2026-12-17T10:00:03.000Z',
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [{ ...command, commandExecution: { ...command?.commandExecution, terminalInteractions: undefined } }],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-terminal': 0 },
    })
    await state.loadMessages('thread-terminal', { force: true })
    await state.loadMessages('thread-terminal', { force: true })

    expect(state.messages.value.filter((message) => message.id === 'command-terminal')).toHaveLength(1)
    expect(state.messages.value[0]?.commandExecution).toMatchObject({
      status: 'completed',
      aggregatedOutput: 'hello\n',
      terminalInteractions: [{ processId: 'proc-1', stdin: 'hello\n' }],
    })
    emitNotification({
      method: 'item/completed',
      params: {
        threadId: 'thread-terminal',
        turnId: 'turn-terminal',
        item: { type: 'commandExecution', id: 'command-terminal', command: 'cat', cwd: '/tmp', processId: 'proc-1', status: 'completed', aggregatedOutput: 'hello\n', exitCode: 0 },
      },
      atIso: '2026-12-17T10:00:04.000Z',
    })
    expect(state.messages.value.filter((message) => message.id === 'command-terminal')).toHaveLength(1)
    expect(state.messages.value[0]?.commandExecution?.terminalInteractions).toHaveLength(1)
  })
})

describe('live transcript continuity', () => {
  function startThreadStream(startedAt?: string | number) {
    installTestWindow()
    let notify: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      notify = callback
      return vi.fn()
    })
    const state = useDesktopState()
    state.primeSelectedThread('thread-stream')
    state.startRealtimeSync()
    const emit = (method: string, params: Record<string, unknown> = {}) => notify({
      method, params: { threadId: 'thread-stream', turnId: 'turn-stream', ...params }, atIso: '2026-12-23T10:00:00.000Z',
    })
    const snapshot = (messages: UiMessage[], inProgress = true) => ({
      messages, inProgress, activeTurnId: inProgress ? 'turn-stream' : '', hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-stream': 0 },
    })
    emit('turn/started', { turn: { id: 'turn-stream', startedAt } })
    return { state, emit, snapshot, notify }
  }

  function userItem(id: string, text: string, clientId?: string) {
    return { item: { id, type: 'userMessage', clientId, content: [{ type: 'text', text }] } }
  }

  it('settles interrupted ordinary work in place and accepts definitive late results without reviving the stopped turn', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const changes = [{ path: 'src/stopped.ts', kind: { type: 'update', move_path: null }, diff: '-old\n+pending\n' }]
    emit('item/completed', userItem('prompt', 'Inspect the current project'))
    const mcp = { id: 'pending-mcp', type: 'mcpToolCall', server: 'fixture', tool: 'inspect', arguments: { path: 'src' }, status: 'inProgress', result: { content: [{ text: 'partial MCP result' }] } }
    const dynamic = { id: 'pending-dynamic', type: 'dynamicToolCall', namespace: 'fixture', tool: 'inspect', arguments: {}, status: 'inProgress', contentItems: [{ text: 'partial dynamic result' }] }
    const edit = { id: 'pending-edit', type: 'fileChange', status: 'inProgress', changes }
    const web = { id: 'pending-web', type: 'webSearch', query: 'current documentation', action: { type: 'search', query: 'current documentation' } }
    for (const item of [mcp, dynamic, edit, web]) emit('item/started', { item })
    emit('item/mcpToolCall/progress', { itemId: mcp.id, message: 'Partial progress retained' })
    emit('item/completed', userItem('steer', 'Keep the intermediate results'))
    emit('item/started', { item: { id: 'partial', type: 'agentMessage', phase: 'commentary', text: 'Public progress before stopping' } })
    const beforeIds = state.messages.value.map(message => message.id)
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'interrupted', items: [] } })
    const stopped = () => state.messages.value.filter(message => message.turnId === 'turn-stream')
    expect(stopped().filter(message => message.id !== 'turn-summary:turn-stream').map(message => message.id)).toEqual(beforeIds)
    const byId = (id: string) => state.messages.value.find(message => message.id === id && message.turnId === 'turn-stream')!
    expect(byId(mcp.id)).toMatchObject({ interruptedByTurn: true, toolCall: { status: 'interrupted', output: 'partial MCP result', progress: ['Partial progress retained'] } })
    expect(byId(dynamic.id)).toMatchObject({ interruptedByTurn: true, toolCall: { status: 'interrupted', output: 'partial dynamic result' } })
    expect(byId(edit.id)).toMatchObject({ interruptedByTurn: true, fileChangeStatus: 'interrupted', fileChanges: [{ path: 'src/stopped.ts' }] })
    expect(byId(web.id).toolCall?.status).toBe('interrupted')
    expect(state.messages.value.at(-1)?.text).toBe('You stopped')
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    emit('codes/thread/activity', { status: { type: 'active' } })
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(byId(mcp.id).toolCall?.status).toBe('interrupted')
    const stale: UiMessage[] = JSON.parse(JSON.stringify(stopped()))
    for (const item of [mcp, dynamic, edit, web]) emit('item/started', { item })
    emit('item/mcpToolCall/progress', { itemId: mcp.id, message: 'stale progress' })
    expect(byId(mcp.id).toolCall?.status).toBe('interrupted')
    expect(byId(mcp.id).toolCall?.progress).toEqual(['Partial progress retained'])
    emit('turn/started', { turnId: 'new-turn', turn: { id: 'new-turn', status: 'inProgress' } })
    emit('item/started', { turnId: 'new-turn', item: { ...mcp, id: mcp.id } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'interrupted', items: [] } })
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.messages.value.find(message => message.turnId === 'new-turn' && message.id === mcp.id)?.toolCall?.status).toBe('inProgress')
    emit('item/completed', { item: { ...mcp, status: 'completed', result: { content: [{ text: 'final MCP result' }] } } })
    emit('item/completed', { item: { ...dynamic, status: 'failed', contentItems: [{ text: 'definitive dynamic failure' }] } })
    emit('item/completed', { item: { ...edit, status: 'completed' } })
    expect(byId(mcp.id)).toMatchObject({ toolCall: { status: 'completed', output: 'final MCP result', progress: ['Partial progress retained'] } })
    expect(byId(mcp.id).interruptedByTurn).toBeUndefined()
    expect(byId(dynamic.id).toolCall).toMatchObject({ status: 'failed', output: 'definitive dynamic failure' })
    expect(byId(edit.id).fileChangeStatus).toBe('completed')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...snapshot(stale), activeTurnId: 'new-turn', runtimeStatus: 'working',
      turnIndexByTurnId: { 'turn-stream': 0, 'new-turn': 1 },
    })
    await state.reloadThreadMessages('thread-stream')
    expect(byId(mcp.id).toolCall).toMatchObject({ status: 'completed', output: 'final MCP result' })
    expect(byId(dynamic.id).toolCall?.status).toBe('failed')
    expect(byId(edit.id).fileChangeStatus).toBe('completed')
    expect(state.selectedThreadInProgress.value).toBe(true)
    emit('turn/completed', { turnId: 'new-turn', turn: { id: 'new-turn', status: 'completed', items: [] } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...snapshot(stale.filter(message => message.id !== dynamic.id), false), runtimeStatus: 'interrupted',
      turnTimingById: { 'turn-stream': { status: 'interrupted', startedAt: 1, completedAt: 2 } },
    })
    await state.loadMessages('thread-stream', { force: true, replace: true })
    expect(byId(mcp.id).toolCall).toMatchObject({ status: 'completed', output: 'final MCP result' })
    expect(byId(edit.id).fileChangeStatus).toBe('completed')
    expect(state.messages.value.some(message => message.id === dynamic.id || message.turnId === 'new-turn')).toBe(false)
    expect(state.messages.value.some(message => message.id === mcp.id && message.interruptedByTurn)).toBe(false)
    expect(state.selectedThreadInProgress.value).toBe(false)
    state.stopRealtimeSync()
  })

  it.each([
    ['item/plan/delta', { itemId: 'plan', delta: '- [ ] Check the patch' }],
    ['item/reasoning/summaryTextDelta', { itemId: 'summary', summaryIndex: 0, delta: 'Checking the patch' }],
  ])('clears a reconnect message after public %s output without adding private reasoning items', (method, params) => {
    const { state, emit } = startThreadStream()
    emit('error', { error: { message: 'Reconnecting 2/5' }, willRetry: true })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 2/5')
    emit(method, params)
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(state.messages.value.some(message => message.messageType === 'reasoning')).toBe(false)
    state.stopRealtimeSync()
  })

  it('keeps a reconnect through stale public summary parts until the current item advances', () => {
    const { state, emit } = startThreadStream()
    const start = (id: string) => emit('item/started', { item: { id, type: 'reasoning' } })
    const part = (itemId: string, summaryIndex: number, delta: string) =>
      emit('item/reasoning/summaryTextDelta', { itemId, summaryIndex, delta })
    start('old')
    emit('item/completed', { item: { id: 'old', type: 'reasoning' } })
    emit('error', { willRetry: true, error: { message: 'Reconnecting 1/5' } })
    part('old', 0, 'After completion')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    start('new')
    part('old', 1, 'Superseded')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    part('new', 1, 'Reviewing')
    expect(state.selectedLiveOverlay.value).toMatchObject({ activityLabel: 'Reviewing', errorText: '' })
    emit('error', { willRetry: true, error: { message: 'Reconnecting 2/5' } })
    part('new', 0, 'Older part')
    expect(state.selectedLiveOverlay.value).toMatchObject({ activityLabel: 'Reviewing', errorText: 'Reconnecting 2/5' })
    part('new', 1, ' changes')
    expect(state.selectedLiveOverlay.value).toMatchObject({ activityLabel: 'Reviewing changes', errorText: '' })
    expect(state.messages.value.some(row => row.messageType === 'reasoning')).toBe(false)
    state.stopRealtimeSync()
  })

  it('keeps a reconnect through repeated plan updates and ignores deltas after plan completion', () => {
    const { state, emit } = startThreadStream()
    const update = (status: string) => emit('turn/plan/updated', { plan: [{ step: 'Review', status }] })
    update('pending')
    emit('error', { willRetry: true, error: { message: 'Reconnecting 1/5' } })
    update('pending')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    update('inProgress')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    emit('error', { willRetry: true, error: { message: 'Reconnecting 2/5' } })
    const item = { id: 'native-plan', type: 'plan', text: '- [~] Review' }
    emit('item/completed', { item })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 2/5')
    emit('item/plan/delta', { itemId: item.id, delta: 'Ignored' })
    update('completed')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 2/5')
    expect(state.messages.value.find(row => row.messageType === 'plan')?.text).toBe(item.text)
    emit('item/completed', { item: { ...item, text: '- [x] Review' } })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    state.stopRealtimeSync()
  })

  it('matches a streamed plan to its native history ID before clearing a retry', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const item = { id: 'native-plan', type: 'plan', text: '- [ ] Review' }
    emit('item/plan/delta', { itemId: item.id, delta: item.text })
    emit('error', { willRetry: true, error: { message: 'Reconnecting 1/5' } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(activePageRows([item])))
    await state.loadMessages('thread-stream', { force: true })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    emit('item/plan/delta', { itemId: item.id, delta: 'Late text' })
    emit('item/completed', { item })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(activePageRows([{ ...item, text: item.text + ' changes' }])))
    await state.loadMessages('thread-stream', { force: true })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    state.stopRealtimeSync()
  })

  it('clears a retry only when its owning turn terminates and ignores late retry notifications from it', () => {
    const { state, emit } = startThreadStream()
    emit('error', { error: { message: 'Reconnecting 1/5' }, willRetry: true })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    expect(state.selectedLiveOverlay.value).toBeNull()
    emit('error', { error: { message: 'Reconnecting 2/5' }, willRetry: true })
    expect(state.selectedLiveOverlay.value).toBeNull()
    state.stopRealtimeSync()
  })

  it('does not resurrect a resolved retry when the same error is replayed into the still-active turn', () => {
    const { state, notify } = startThreadStream()
    const params = { threadId: 'thread-stream', turnId: 'turn-stream' }
    const firstAt = '2026-12-23T10:00:00.010Z'
    const retry = (message: string, atIso = firstAt) => notify({
      method: 'error', params: { ...params, error: { message }, willRetry: true }, atIso,
    })
    const progress = (itemId: string) => notify({
      method: 'item/agentMessage/delta', params: { ...params, itemId, delta: 'Resumed' }, atIso: '2026-12-23T10:00:00.011Z',
    })
    retry('Reconnecting 1/5')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    retry('Reconnecting 2/5')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 2/5')
    progress('reply')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    retry('Reconnecting 1/5')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    // Distinct retries may share a millisecond; this one still belongs to the stream.
    retry('Reconnecting 3/5')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 3/5')
    progress('another-reply')
    retry('Reconnecting 1/5')
    retry('Reconnecting 2/5')
    retry('Reconnecting 3/5')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    retry('Reconnecting 1/5', '2026-12-23T10:00:00.012Z')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    state.stopRealtimeSync()
  })

  it('clears a retry when an accepted active page has new text from its turn', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const reply = uiMessage({
      id: 'reply', role: 'assistant', phase: 'commentary', text: 'Existing', turnId: 'turn-stream', turnIndex: 0,
    })
    emit('item/started', { item: { id: reply.id, type: 'agentMessage', text: reply.text, phase: reply.phase } })
    let finishOldRead!: (page: ReturnType<typeof snapshot>) => void
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise(resolve => { finishOldRead = resolve }))
    const earlierRequest = state.loadMessages('thread-stream', { force: true })
    emit('error', { willRetry: true, error: { message: 'Reconnecting 1/5' } })
    finishOldRead(snapshot([reply]))
    await earlierRequest
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...snapshot([
        reply,
        { ...reply, id: 'empty-reply', text: '' },
        { ...reply, id: 'other-turn-reply', turnId: 'other-turn', text: 'Unrelated turn output' },
        uiMessage({ id: 'steer', role: 'user', text: 'Keep going', turnId: reply.turnId, turnIndex: 0 }),
      ]), runtimeStatus: 'working',
    })
    await state.loadMessages('thread-stream', { force: true })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...snapshot([{ ...reply, text: 'Existing, then resumed from the snapshot' }]), runtimeStatus: 'working',
    })
    await state.loadMessages('thread-stream', { force: true })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.messages.value.find(message => message.id === reply.id)?.text).toContain('resumed from the snapshot')
    state.stopRealtimeSync()
  })

  it.each(['split delta', 'mixed suffix', 'completion'])('keeps a retry as a %s catches up to the displayed snapshot', async mode => {
    const { state, emit, snapshot } = startThreadStream()
    const item = { id: 'reply', type: 'agentMessage', phase: 'commentary', text: 'Hello world' }
    const send = (delta: string) => emit('item/agentMessage/delta', { itemId: item.id, delta })
    emit('item/started', { item: { ...item, text: '' } })
    send('Hello')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(activePageRows([item])))
    await state.loadMessages('thread-stream', { force: true })
    const retry = { willRetry: true, error: { message: 'Reconnecting 1/5' } }
    emit('error', retry)
    if (mode === 'completion') emit('item/completed', { item })
    else send(' wo')
    expect(state.messages.value.map(row => row.text)).toEqual([item.text])
    expect(state.selectedLiveOverlay.value?.errorText).toBe(retry.error.message)
    if (mode === 'split delta') {
      send('rld')
      expect(state.selectedLiveOverlay.value?.errorText).toBe(retry.error.message)
    }
    if (mode === 'completion') emit('item/completed', { item: { ...item, text: 'Hello world!' } })
    else send(mode === 'mixed suffix' ? 'rld!' : '!')
    expect(state.messages.value.map(row => row.text)).toEqual(['Hello world!'])
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    state.stopRealtimeSync()
  })

  it('keeps a retry while a refreshed page only catches up to live text', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const page = async (text: string) => {
      const item = { id: 'reply', type: 'agentMessage', phase: 'commentary', text }
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(activePageRows([item])))
      await state.loadMessages('thread-stream', { force: true })
    }
    await page('Hello')
    emit('item/agentMessage/delta', { itemId: 'reply', delta: ' world' })
    expect(state.messages.value[0]?.text).toBe('Hello world')
    emit('error', { willRetry: true, error: { message: 'Reconnecting 1/5' } })
    for (const text of ['Hello wo', 'Hello world']) {
      await page(text)
      expect(state.messages.value[0]?.text).toBe('Hello world')
      expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    }
    await page('Hello world!')
    expect(state.messages.value[0]?.text).toBe('Hello world!')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    state.stopRealtimeSync()
  })

  it('clears a retry when an accepted active page contains a new public assistant item', async () => {
    const { state, emit, snapshot } = startThreadStream()
    emit('error', { willRetry: true, error: { message: 'Reconnecting 1/5' } })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    const answer = uiMessage({
      id: 'answer-missed-by-sse', role: 'assistant', phase: 'commentary',
      text: 'The response resumed while the event stream was disconnected.', turnId: 'turn-stream', turnIndex: 0,
    })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...snapshot([answer]), runtimeStatus: 'working' })
    await state.loadMessages('thread-stream', { force: true })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.messages.value.find(message => message.id === answer.id)?.text).toBe(answer.text)
    state.stopRealtimeSync()
  })

  function activePageRows(items: object[]) {
    return normalizeThreadMessagesV2({
      thread: {
        id: 'thread-stream', preview: '', modelProvider: 'openai', createdAt: 1, updatedAt: 2,
        path: null, cwd: '/tmp/project', cliVersion: 'test', source: 'appServer', gitInfo: null,
        turns: [{ id: 'turn-stream', status: 'inProgress', error: null, items: items as never }],
      },
    })
  }

  it.each([
    { id: 'next-command', type: 'commandExecution', command: 'bun verify', status: 'inProgress' },
    { id: 'next-tool', type: 'mcpToolCall', server: 'fixture', tool: 'verify', status: 'completed' },
    { id: 'next-image', type: 'imageGeneration', status: 'inProgress' },
  ])('retires a retry when a fresh active page restores missed $type work without new prose', async next => {
    const { state, emit, snapshot } = startThreadStream()
    const partial = { id: 'comment', type: 'agentMessage', text: 'Checking', phase: 'commentary' }
    const command = { id: 'running', type: 'commandExecution', command: 'bun inspect', status: 'inProgress' }
    const retry = { willRetry: true, error: { message: 'Reconnecting 1/5', additionalDetails: 'HTTP 503' } }
    emit('item/started', { item: partial })
    emit('item/started', { item: command })
    emit('error', retry)
    const completed = { ...command, status: 'completed', aggregatedOutput: 'Previous work finished' }
    const prior = [partial, completed, userItem('steer', 'Keep going').item, { id: 'diff', type: 'turnDiff', diff: '+updated' }]
    const unrelated = { ...activePageRows([next])[0]!, turnId: 'other-turn' }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([...activePageRows(prior), unrelated]))
    await state.loadMessages('thread-stream', { force: true })
    expect(state.selectedLiveOverlay.value?.errorText).toBe(retry.error.message)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(activePageRows([...prior, next])))
    await state.loadMessages('thread-stream', { force: true })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    emit('error', retry)
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.messages.value.find(row => row.id === partial.id)?.text).toBe(partial.text)
    expect(state.messages.value.find(row => row.id === command.id)?.commandExecution?.aggregatedOutput).toBe(completed.aggregatedOutput)
    expect(state.messages.value.some(row => row.id === next.id && row.turnId === 'turn-stream')).toBe(true)
    state.stopRealtimeSync()
  })

  it.each(['history', 'SSE'])('keeps retries through %s shell activity and async replies until an agent command', async source => {
    const { state, emit, snapshot } = startThreadStream()
    const items: object[] = []
    const receive = async (item: object) => {
      if (source === 'SSE') {
        emit('item/completed', { item })
        return
      }
      items.push(item)
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(activePageRows(items)))
      await state.loadMessages('thread-stream', { force: true })
    }
    const command = { type: 'commandExecution', command: 'bun inspect', status: 'completed', aggregatedOutput: 'result' }
    emit('error', { willRetry: true, error: { message: 'Reconnecting 1/5' } })
    for (const origin of ['userShell', 'unifiedExecStartup', 'unifiedExecInteraction']) {
      await receive({ ...command, id: origin, source: origin })
      expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
      expect(state.messages.value.find(row => row.id === origin)?.commandExecution?.aggregatedOutput).toBe('result')
    }
    await receive({ type: 'agentMessage', id: 'notice', delivery: 'async', text: 'Background update' })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    expect(state.messages.value.find(row => row.id === 'notice')?.text).toBe('Background update')
    await receive({ ...command, id: 'model-command', source: 'agent' })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(state.selectedThreadInProgress.value).toBe(true)
    state.stopRealtimeSync()
  })

  it.each(['history', 'SSE'])('distinguishes new grouped agent actions from late %s status updates during a retry', async source => {
    const { state, emit, snapshot } = startThreadStream()
    const spawn = { type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['child'] }
    const status = { type: 'subAgentActivity', id: 'status', kind: 'completed', agentThreadId: 'child', agentPath: '/root/child' }
    const resume = { ...spawn, id: 'resume', tool: 'resumeAgent' }
    const receive = async (items: object[]) => {
      if (source === 'SSE') {
        emit('item/completed', { item: items.at(-1) })
        return
      }
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(activePageRows(items)))
      await state.loadMessages('thread-stream', { force: true })
    }
    emit('item/completed', { item: spawn })
    emit('error', { willRetry: true, error: { message: 'HTTP 429' } })
    await receive([spawn, status])
    expect(state.selectedLiveOverlay.value?.errorText).toBe('HTTP 429')
    await receive([spawn, status, resume])
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(state.messages.value.find(row => row.id === spawn.id)?.toolCall?.collabEvents?.map(event => event.id))
      .toEqual([spawn.id, status.id, resume.id])
    state.stopRealtimeSync()
  })

  it('ignores a replay of a nested action but accepts new visible activity from another agent', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const spawn = { type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['child'] }
    const wait = { ...spawn, id: 'wait', tool: 'wait' }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(activePageRows([spawn, wait])))
    await state.loadMessages('thread-stream', { force: true })
    emit('error', { willRetry: true, error: { message: 'HTTP 429' } })
    emit('item/completed', { item: wait })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('HTTP 429')
    emit('item/started', { item: { type: 'subAgentActivity', id: 'other', kind: 'started', agentThreadId: 'other', agentPath: '/root/other' } })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    state.stopRealtimeSync()
  })

  it.each(['ing files', 'ing files now'])('keeps the retry through replayed assistant text after steering (%s)', last => {
    const { state, emit } = startThreadStream()
    const item = { id: 'reply', type: 'agentMessage', phase: 'commentary', text: '' }
    const send = (delta: string) => emit('item/agentMessage/delta', { itemId: item.id, delta })
    const retry = { error: { message: 'HTTP 429' }, willRetry: true }
    emit('item/started', { item })
    send('Checking files')
    emit('item/completed', userItem('steer', 'Continue'))
    emit('error', retry)
    emit('item/started', { item })
    send('Check')
    expect(state.selectedLiveOverlay.value?.errorText).toBe('HTTP 429')
    send(last)
    if (last === 'ing files') {
      expect(state.selectedLiveOverlay.value?.errorText).toBe('HTTP 429')
      send(' now')
    }
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    emit('error', retry)
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(state.messages.value.filter(row => !row.turnError)).toMatchObject([
      { id: 'reply', text: 'Checking files now' }, { id: 'steer', text: 'Continue' },
    ])
    state.stopRealtimeSync()
  })

  it.each(['Reconnecting 2/5', 'Retrying', 'HTTP 429 temporarily limited'])('keeps %s until substantive same-turn output rather than empty or replayed starts', message => {
    const { state, emit } = startThreadStream()
    emit('item/started', { item: { type: 'agentMessage', id: 'answer', text: 'Already displayed', phase: 'commentary' } })
    emit('error', { error: { message }, willRetry: true })
    emit('item/started', { item: { type: 'agentMessage', id: 'empty', text: '', phase: 'commentary' } })
    emit('item/completed', { item: { type: 'agentMessage', id: 'answer', text: 'Already', phase: 'commentary' } })
    emit('item/started', { turnId: 'unrelated', item: { type: 'commandExecution', id: 'other', command: 'bun other' } })
    expect(state.selectedLiveOverlay.value?.errorText).toBe(message)
    emit('item/agentMessage/delta', { itemId: 'resumed-answer', delta: 'A new response continues', phase: 'commentary' })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(buildConversationEntries(state.messages.value).flatMap(entry => entry.groups.flatMap(group => group.messages))
      .some(row => row.turnError)).toBe(false)
    state.stopRealtimeSync()
  })

  it.each([
    { id: 'new-command', type: 'commandExecution', command: 'bun verify', cwd: '/tmp' },
    { id: 'new-tool', type: 'mcpToolCall', server: 'fixture', tool: 'verify', arguments: {}, status: 'inProgress' },
    { id: 'new-image', type: 'imageGeneration', status: 'inProgress' },
  ])('clears a retry when accepted new $type work starts without waiting for prose', item => {
    const { state, emit } = startThreadStream()
    emit('error', { willRetry: true, error: { message: 'Reconnecting 1/5', additionalDetails: 'HTTP 503' } })
    emit('item/started', { item })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    state.stopRealtimeSync()
  })

  it('keeps the provider cause after a reconnect without repeating it beside the live status', async () => {
    const { state, notify, emit, snapshot } = startThreadStream()
    const rows = () => state.messages.value.filter(message => message.messageType === 'turnError')
    const retry = (attempt: number) => notify({
      method: 'error', atIso: '2026-12-23T10:00:0' + attempt + '.000Z',
      params: {
        threadId: 'thread-stream', turnId: 'turn-stream', willRetry: true,
        error: { message: 'Reconnecting... ' + attempt + '/5', additionalDetails: 'HTTP 503 unavailable\nrequest id: ' + attempt },
      },
    })
    retry(1)
    expect(rows()).toHaveLength(0)
    retry(2)
    retry(2)
    retry(1)
    expect(rows()).toHaveLength(1)
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting... 2/5')
    emit('item/agentMessage/delta', { itemId: 'answer', delta: 'Recovered' })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(rows().map(row => row.text)).toEqual(['HTTP 503 unavailable', 'HTTP 503 unavailable'])
    expect(rows().map(row => row.turnError?.additionalDetails)).toEqual(['request id: 1', 'request id: 2'])
    const ids = rows().map(row => row.id)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([
      { id: 'answer', text: 'Recovered', role: 'assistant', phase: 'final_answer', turnId: 'turn-stream', turnIndex: 0 },
    ], false))
    await state.loadMessages('thread-stream', { force: true, replace: true })
    expect(rows().map(row => row.id)).toEqual(ids)
    state.stopRealtimeSync()
  })

  it.each([false, true])('keeps the recovered diagnostic ahead of the answer and any later steer (steer=%s)', async steer => {
    const { state, emit, snapshot } = startThreadStream()
    const prompt = userItem('prompt', 'Run')
    const followup = userItem('steer', 'Keep going')
    emit('item/started', prompt)
    emit('error', { willRetry: true, error: { message: 'Reconnecting 1/5', additionalDetails: 'HTTP 503' } })
    if (steer) emit('item/started', followup)
    const reply = { type: 'agentMessage', id: 'answer', phase: 'final_answer', text: 'Recovered' }
    emit('item/started', { item: { ...reply, text: '' } })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Reconnecting 1/5')
    emit('item/agentMessage/delta', { itemId: reply.id, phase: reply.phase, delta: reply.text })
    const check = () => expect(state.messages.value.filter(row => row.messageType !== 'worked').map(row => row.text))
      .toEqual(['Run', 'HTTP 503', ...(steer ? ['Keep going'] : []), 'Recovered'])
    check()
    emit('item/completed', { item: reply })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    check()
    const history = state.messages.value.filter(row => !row.turnError && row.messageType !== 'worked')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(history, false))
    await state.loadMessages('thread-stream', { force: true, replace: true })
    check()
    state.stopRealtimeSync()
  })

  it('retains only nonempty provider details when retry status ends without another delta', () => {
    const { state, emit } = startThreadStream()
    emit('error', { willRetry: true, error: { message: 'Reconnecting 1/3' } })
    emit('error', { willRetry: true, error: { message: 'Retrying', additionalDetails: 'HTTP 504 timeout' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    const rows = state.messages.value.filter(message => message.messageType === 'turnError')
    expect(rows.map(row => row.text)).toEqual(['HTTP 504 timeout'])
    expect(rows[0]?.turnError?.additionalDetails).toBeUndefined()
    state.stopRealtimeSync()
  })

  it.each([false, true])('retains detailed terminal errors through sparse completion and history (promoted=%s)', async promoted => {
    const { state, emit, snapshot } = startThreadStream()
    const message = 'Request failed'
    const error = {
      message, additionalDetails: 'request id: 34', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } },
    }
    if (promoted) emit('error', { error, willRetry: true })
    emit('error', { error, willRetry: false })
    const id = state.messages.value.at(-1)?.id
    const check = () => expect(state.messages.value.filter(row => row.turnError)).toMatchObject([
      { id, turnError: { ...error, willRetry: false } },
    ])
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'failed', error: { message } } })
    check()
    const terminal = turnErrorMessage({ turnId: 'turn-stream', message, willRetry: false }, 0)
    for (const replace of [false, true]) {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([terminal], false))
      await state.loadMessages('thread-stream', { force: true, replace })
      check()
    }
    if (promoted) {
      // The page cannot tell that this retry became terminal: only the live
      // error event included the request ID and status of the final attempt.
      const retry = turnErrorAttemptMessage({ ...error, turnId: 'turn-stream', willRetry: true }, '2026-12-23T10:00:00.000Z', 0)
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([retry, terminal], false))
      await state.loadMessages('thread-stream', { force: true })
      check()
    }
    state.stopRealtimeSync()
  })

  it('does not borrow the previous request’s status when the terminal detail changes', () => {
    const { state, emit } = startThreadStream()
    const message = 'Request failed'
    emit('error', { willRetry: false, error: { message, additionalDetails: 'request id: old', codexErrorInfo: 'serverOverloaded' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'failed', error: { message, additionalDetails: 'request id: new' } } })
    expect(state.messages.value.at(-1)?.turnError).toEqual({
      turnId: 'turn-stream', willRetry: false, message, additionalDetails: 'request id: new',
    })
    state.stopRealtimeSync()
  })

  it('keeps the original diagnostic in a repeated unbound failure notice', () => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    state.primeSelectedThread('no-turn')
    state.startRealtimeSync()
    const message = 'Service unavailable'
    const error = { message, additionalDetails: 'HTTP 503' }
    emit('error', { threadId: 'no-turn', error, willRetry: false })
    emit('error', { threadId: 'no-turn', error: { message }, willRetry: false })
    expect(state.selectedLiveOverlay.value?.error).toMatchObject(error)
    state.stopRealtimeSync()
  })

  it('keeps the provider cause when a runtime change clears the reconnect overlay', () => {
    const { state, emit } = startThreadStream()
    emit('ready', { runtimeId: 'before' })
    emit('error', { willRetry: true, error: { message: 'Reconnecting 1/5', additionalDetails: 'HTTP 504 timeout' } })
    emit('ready', { runtimeId: 'after' })
    expect(state.selectedLiveOverlay.value?.error).toBeUndefined()
    expect(state.messages.value.filter(row => row.turnError)).toMatchObject([
      { turnId: 'turn-stream', text: 'HTTP 504 timeout', turnError: { willRetry: true } },
    ])
    state.stopRealtimeSync()
  })

  it.each(['early retry', 'terminal only'])('adopts the full page’s last attempt identity after seeing the %s', async seen => {
    const { state, emit, snapshot } = startThreadStream()
    const error = { message: 'Capacity reached', codexErrorInfo: 'policyCapacityUnavailable' }
    emit('error', { error, willRetry: seen === 'early retry' })
    const retry = { ...error, turnId: 'turn-stream', willRetry: true }
    const first = turnErrorAttemptMessage(retry, '2026-12-23T10:00:00.000Z', 0)
    const last = turnErrorAttemptMessage(retry, '2026-12-23T10:00:01.000Z', 0)
    const terminal = { ...last, turnError: { ...retry, willRetry: false } }
    for (const replace of [false, true]) {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([first, terminal], false))
      await state.loadMessages('thread-stream', { force: true, replace })
      expect(state.messages.value.filter(row => row.turnError).map(row => [row.id, row.turnError?.willRetry]))
        .toEqual([[first.id, true], [last.id, false]])
    }
    state.stopRealtimeSync()
  })

  it.each(['settled', 'superseded'])('archives a late reconnect cause in its %s turn without changing current activity', mode => {
    const { state, emit } = startThreadStream()
    emit('item/completed', { item: { type: 'agentMessage', id: 'reply', phase: 'final_answer', text: 'Recovered' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    if (mode === 'superseded') emit('turn/started', { turnId: 'next', turn: { id: 'next' } })
    const error = { message: 'Reconnecting 1/5', additionalDetails: 'HTTP 503 unavailable\nrequest id: 3' }
    for (let replay = 0; replay < 2; replay++) emit('error', { willRetry: true, error })
    expect(state.messages.value.filter(row => row.messageType !== 'worked')).toMatchObject([
      { turnId: 'turn-stream', text: 'HTTP 503 unavailable', turnError: { willRetry: true, additionalDetails: 'request id: 3' } },
      { text: 'Recovered' },
    ])
    expect(state.selectedThreadInProgress.value).toBe(mode === 'superseded')
    expect(state.selectedLiveOverlay.value?.error).toBeUndefined()
    state.stopRealtimeSync()
  })

  it('keeps a late retry in the finished turn ahead of its answer without replacing the next turn', () => {
    const { state, emit } = startThreadStream()
    emit('item/completed', userItem('prompt', 'Run'))
    emit('item/completed', { item: { type: 'agentMessage', id: 'reply', phase: 'final_answer', text: 'Recovered' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    emit('turn/started', { turnId: 'next', turn: { id: 'next' } })
    emit('item/completed', { turnId: 'next', ...userItem('followup', 'Keep going') })
    emit('error', { willRetry: true, error: { message: 'HTTP 503' } })
    expect(state.messages.value.filter(row => row.messageType !== 'worked').map(row => row.text))
      .toEqual(['Run', 'HTTP 503', 'Recovered', 'Keep going'])
    expect(state.selectedLiveOverlay.value?.turnId).toBe('next')
    state.stopRealtimeSync()
  })

  it.each([
    'expected active turn id `turn-stream` but found `actual-turn`',
    'ExpectedTurnMismatch { actual: "actual-turn" }',
  ])('retries a follow-up once against the actual active turn and keeps its optimistic ID (%s)', async mismatch => {
    const { state } = startThreadStream()
    gatewayMocks.steerThreadTurn.mockRejectedValueOnce(new Error(mismatch)).mockResolvedValueOnce('actual-turn')
    expect(await state.sendMessageToThread('thread-stream', 'Continue after reconnect')).toBe(true)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(2)
    const first = gatewayMocks.steerThreadTurn.mock.calls[0]!
    const second = gatewayMocks.steerThreadTurn.mock.calls[1]!
    expect(first[0]).toBe('thread-stream')
    expect(first[1]).toBe('turn-stream')
    expect(second[0]).toBe('thread-stream')
    expect(second[1]).toBe('actual-turn')
    expect(second[2]).toEqual(first[2])
    expect(second[2].clientUserMessageId).toBe(state.messages.value.at(-1)?.id)
    expect(state.messages.value).toMatchObject([{
      text: 'Continue after reconnect', messageType: 'userMessage.optimistic', turnId: 'actual-turn',
    }])
    expect(state.selectedLiveOverlay.value?.turnId).toBe('actual-turn')
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('does not retry a mismatch for another expected turn, a settled actual turn, or a turn that moved during the request', async () => {
    const { state, emit } = startThreadStream()
    gatewayMocks.steerThreadTurn.mockRejectedValueOnce(new Error('expected active turn id stale but found next'))
    await expect(state.sendMessageToThread('thread-stream', 'Keep this draft')).rejects.toThrow(/expected active turn/u)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.messages.value).toEqual([])
    expect(state.selectedLiveOverlay.value?.errorText).toContain('expected active turn id stale')

    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    emit('turn/started', { turn: { id: 'new-active' } })
    gatewayMocks.steerThreadTurn.mockRejectedValueOnce(new Error('expected active turn id new-active but found turn-stream'))
    await expect(state.sendMessageToThread('thread-stream', 'This actual turn is settled')).rejects.toThrow(/expected active turn/u)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.messages.value.filter(message => message.role === 'user')).toEqual([])
    state.stopRealtimeSync()
  })

  it('does not retry a second mismatch and removes only the failed optimistic follow-up', async () => {
    const { state } = startThreadStream()
    gatewayMocks.steerThreadTurn.mockRejectedValueOnce(
      new Error('expected active turn id turn-stream but found actual-turn'),
    ).mockRejectedValueOnce(
      new Error('expected active turn id actual-turn but found another-turn'),
    )
    await expect(state.sendMessageToThread('thread-stream', 'Retry once only')).rejects.toThrow(/another-turn/u)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.messages.value).toEqual([])
    expect(state.selectedLiveOverlay.value?.errorText).toContain('another-turn')
    state.stopRealtimeSync()
  })

  it('does not retarget an in-flight steer after the thread advances to a new turn', async () => {
    const { state, emit } = startThreadStream()
    let rejectSteer!: (error: Error) => void
    gatewayMocks.steerThreadTurn.mockImplementationOnce(() => new Promise((_, reject) => { rejectSteer = reject }))
    const submission = state.sendMessageToThread('thread-stream', 'Do not send to the next turn')
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'interrupted' } })
    emit('turn/started', { turn: { id: 'next-turn' } })
    rejectSteer(new Error('expected active turn id turn-stream but found another-turn'))
    await expect(submission).resolves.toBe(false)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.messages.value).toEqual([])
    state.stopRealtimeSync()
  })

  it('does not retry an in-flight mismatch after switching to another composer thread', async () => {
    const { state } = startThreadStream()
    let rejectSteer!: (error: Error) => void
    gatewayMocks.steerThreadTurn.mockImplementationOnce(() => new Promise((_, reject) => { rejectSteer = reject }))
    const submission = state.sendMessageToThread('thread-stream', 'Stay in this thread')
    state.primeSelectedThread('other-thread')
    rejectSteer(new Error('expected active turn id turn-stream but found actual-turn'))
    await expect(submission).resolves.toBe(false)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.messages.value).toEqual([])
    expect(state.error.value).toBe('')
    state.stopRealtimeSync()
  })

  it('binds deferred user images to the live turn and keeps stable references through duplicate receipts', () => {
    const { state, emit } = startThreadStream()
    const ref = { itemId: 'photo', turnId: 'turn-stream', index: 1, sourceKey: 'client:0' }
    const send = (imageRef: typeof ref) => emit('item/completed', { item: {
      type: 'userMessage', id: 'photo', content: [{ type: 'text', text: '' }, { type: 'image', imageRef }],
    } })
    send({ ...ref, turnId: 'another-turn' })
    expect(state.messages.value).toEqual([])
    send(ref)
    const first = state.messages.value[0]
    expect(first).toMatchObject({ id: 'photo', turnId: 'turn-stream', images: [{ index: 1, sourceKey: 'client:0' }] })
    send({ ...ref })
    expect(state.messages.value[0]).toBe(first)
    send({ ...ref, sourceKey: 'changed' })
    expect(state.messages.value).toMatchObject([{ images: [{ index: 1, sourceKey: 'changed' }] }])
    state.stopRealtimeSync()
  })

  it('keeps live image URLs across deferred history replays only for the same attachment owner', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const url = '/codex-local-image?path=%2Ftmp%2Fcodes-inline-media%2Finline-image-1.png'
    const item = { id: 'photo', type: 'userMessage', content: [{ type: 'image', url }] }
    emit('item/completed', { item })
    const replay = { ...state.messages.value[0], images: [{ index: 0 }] }
    const steer = { ...replay, id: 'steer' }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([replay, steer]))
    await state.reloadThreadMessages('thread-stream')
    emit('item/completed', { item: { ...item, content: [{ type: 'image', imageRef: { turnId: 'turn-stream', itemId: 'photo', index: 0 } }] } })
    expect(state.messages.value.map(message => message.images)).toEqual([[url], [{ index: 0 }]])
    emit('item/completed', { item: { ...item, content: [{ type: 'image', imageRef: { turnId: 'turn-stream', itemId: 'photo', index: 0, sourceKey: 'expected' } }] } })
    expect(state.messages.value[0].images).toEqual([{ index: 0, sourceKey: 'expected' }])
    emit('turn/started', { turnId: 'next', turn: { id: 'next' } })
    emit('item/completed', { turnId: 'next', item: { ...item, content: [{ type: 'image', imageRef: { turnId: 'next', itemId: 'photo', index: 0 } }] } })
    expect(state.messages.value.at(-1)).toMatchObject({ turnId: 'next', images: [{ index: 0 }] })
    state.stopRealtimeSync()
  })

  it('steers with stored images in selection order, refuses queueing them, and reconciles only their receipt', async () => {
    const { state, emit } = startThreadStream()
    const url = '/codex-local-image?path=%2Ftmp%2Fphoto.png'
    const imageFiles = [{ index: 2, fileId: 'last' }, { index: 0, fileId: 'first' }]
    gatewayMocks.steerThreadTurn.mockResolvedValueOnce('turn-stream')
    expect(await state.sendMessageToThread('thread-stream', '', [url], [], [], { imageFiles, mode: 'queue' })).toBe(false)
    expect(gatewayMocks.addQueuedThreadMessage).not.toHaveBeenCalled()
    expect(await state.sendMessageToThread('thread-stream', '', [url], [], [], { imageFiles })).toBe(true)
    const local = state.messages.value[0]
    expect(local.images).toEqual([{ index: 1, fileId: 'first' }, url, { index: 3, fileId: 'last' }])
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledExactlyOnceWith('thread-stream', 'turn-stream', {
      text: '', imageUrls: [url], imageFiles: [imageFiles[1], imageFiles[0]], skills: [], fileAttachments: [], clientUserMessageId: local.id,
    }, undefined)
    const content = [{ type: 'text', text: '' }, { type: 'image', fileId: 'other' }, { type: 'image', url }, { type: 'image', fileId: 'last' }]
    emit('item/completed', { item: { type: 'userMessage', id: 'other', content } })
    expect(state.messages.value.map(message => message.id)).toEqual(['other', local.id])
    emit('item/completed', { item: { type: 'userMessage', id: 'saved', clientId: local.id,
      content: [content[0], { type: 'image', fileId: 'first' }, ...content.slice(2)] } })
    expect(state.messages.value.map(message => message.id)).toEqual(['other', 'saved'])
    expect(state.messages.value.at(-1)?.images).toEqual(local.images)
    state.stopRealtimeSync()
  })

  it('keeps commands and comments on each side of user notifications within a single turn', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const command = { id: 'before', type: 'commandExecution', command: 'ls', status: 'completed', exitCode: 0 }
    emit('item/completed', userItem('user', 'Start'))
    emit('item/completed', { item: command })
    emit('item/agentMessage/delta', { itemId: 'comment', delta: 'Checking', phase: 'commentary' })
    emit('item/started', userItem('steer', 'Also run checks'))
    emit('item/completed', { item: { ...command, id: 'after' } })
    emit('item/completed', userItem('steer', 'Also run checks'))
    emit('item/completed', userItem('steer-2', 'Report the result'))
    emit('item/agentMessage/delta', { itemId: 'response', delta: 'Done', phase: 'final_answer' })
    const ids = ['user', 'before', 'comment', 'steer', 'after', 'steer-2', 'response']
    expect(state.messages.value.map((message) => message.id)).toEqual(ids)
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(state.messages.value.filter((message) => message.role === 'user')))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value.map((message) => message.id)).toEqual(ids)
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    expect(state.messages.value.map((message) => message.id)).toEqual([...ids.slice(0, -1), 'turn-summary:turn-stream', 'response'])
    state.stopRealtimeSync()
  })

  it.each(['mcpToolCall', 'dynamicToolCall'] as const)('retains a failed %s between comments through steering, stale pages and late starts', async (type) => {
    const { state, emit, snapshot } = startThreadStream()
    const tool = { id: 'lookup', type, tool: 'inspect', namespace: 'sculta', server: 'sculta', status: 'inProgress', arguments: {} }
    const failure = type === 'mcpToolCall'
      ? { error: { message: 'fixture failure' }, result: null }
      : { success: false, contentItems: [{ type: 'inputText', text: 'fixture failure' }] }
    emit('item/completed', { item: { id: 'before', type: 'agentMessage', text: 'Checking', phase: 'commentary' } })
    emit('item/started', { item: tool })
    emit('item/completed', { item: { id: 'after', type: 'agentMessage', text: 'Still running', phase: 'commentary' } })
    emit('item/started', userItem('steer', 'Continue'))
    const stale = state.messages.value.slice()
    emit('item/completed', { item: { ...tool, ...failure, status: 'failed' } })
    const settled = state.messages.value.slice()
    const check = () => {
      expect(state.messages.value.map((message) => message.id)).toEqual(['before', 'lookup', 'after', 'steer'])
      expect(state.messages.value[1]?.toolCall).toMatchObject({ status: 'failed', output: 'fixture failure' })
    }
    check()
    for (const page of [stale, settled, stale]) {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(page))
      await state.reloadThreadMessages('thread-stream')
      check()
    }
    emit('item/started', { item: { type: 'reasoning', id: 'new' } })
    emit('item/reasoning/summaryTextDelta', { itemId: 'new', delta: 'Checking another approach' })
    emit('item/started', { item: tool })
    if (type === 'mcpToolCall') emit('item/mcpToolCall/progress', { itemId: 'lookup', message: 'late progress' })
    check()
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Checking another approach')
    emit('item/completed', { item: { type: 'agentMessage', id: 'final', text: 'Done', phase: 'final_answer' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    expect(state.messages.value.map((message) => message.id)).toEqual(['before', 'lookup', 'after', 'steer', 'turn-summary:turn-stream', 'final'])
    expect(state.messages.value[1]?.toolCall?.status).toBe('failed')
    state.stopRealtimeSync()
  })

  it('keeps post-steer work together when consecutive snapshots each omit different rows', async () => {
    const { state, emit, snapshot } = startThreadStream()
    emit('item/completed', userItem('question', 'Start'))
    emit('item/completed', userItem('steer', 'Check the build'))
    emit('item/completed', { item: { type: 'agentMessage', id: 'note', phase: 'commentary', text: 'Checking the build.' } })
    emit('item/completed', { item: { type: 'commandExecution', id: 'build', command: 'bun run build', status: 'completed', exitCode: 0 } })
    const [question, steer, note, command] = state.messages.value
    const comment = { ...note, messageType: 'agentMessage' }
    for (const partial of [[question, steer, comment], [question, steer, command], [question]]) {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(partial))
      await state.reloadThreadMessages('thread-stream')
      expect(state.messages.value.map(row => row.id)).toEqual(['question', 'steer', 'note', 'build'])
    }
    emit('item/completed', { item: { type: 'agentMessage', id: 'answer', phase: 'final_answer', text: 'Done.' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    const entries = buildConversationEntries(state.messages.value)
    expect(entries.map(entry => entry.groups.flatMap(group => group.messages.map(row => row.id))))
      .toEqual([['question'], ['steer'], ['note', 'build'], ['answer']])
    expect(entries.map(entry => !!entry.worked)).toEqual([false, false, true, false])
    state.stopRealtimeSync()
  })

  it('inserts a late user receipt before its own final without moving the next turn’s live work', () => {
    const { state, emit } = startThreadStream()
    emit('item/completed', userItem('prompt', 'First'))
    emit('item/completed', { item: { type: 'commandExecution', id: 'build', command: 'ls', status: 'completed' } })
    emit('item/completed', { item: { type: 'agentMessage', id: 'reply', text: 'Done.', phase: 'final_answer' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    emit('turn/started', { turnId: 'next', turn: { id: 'next' } })
    emit('item/completed', { turnId: 'next', ...userItem('prompt', 'Second') })
    emit('item/completed', { turnId: 'next', item: { type: 'agentMessage', id: 'reply', phase: 'commentary', text: 'Working.' } })
    emit('item/started', userItem('steer', 'Extra'))
    emit('item/completed', userItem('steer', 'Extra detail'))
    expect(state.messages.value.map(row => [row.turnId, row.id])).toEqual([
      ['turn-stream', 'prompt'], ['turn-stream', 'build'], ['turn-stream', 'steer'],
      ['turn-stream', 'turn-summary:turn-stream'], ['turn-stream', 'reply'], ['next', 'prompt'], ['next', 'reply'],
    ])
    expect(state.messages.value[2]).toMatchObject({ text: 'Extra detail', turnIndex: 0 })
    expect(state.selectedLiveOverlay.value?.turnId).toBe('next')
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('puts a delayed opening prompt before the work already recorded in its turn', () => {
    const { state, emit } = startThreadStream()
    emit('item/completed', { item: { type: 'commandExecution', id: 'build', command: 'ls', status: 'completed' } })
    emit('item/completed', { item: { type: 'agentMessage', id: 'reply', text: 'Done.', phase: 'final_answer' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    emit('item/completed', userItem('prompt', 'First'))
    expect(state.messages.value.map(row => row.id)).toEqual(['prompt', 'build', 'turn-summary:turn-stream', 'reply'])
    state.stopRealtimeSync()
  })

  it('keeps reused tool and text IDs separate across turns in live updates and page refreshes', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const tool = { id: 'shared', type: 'mcpToolCall', server: 'sculta', tool: 'inspect', arguments: {} }
    const command = { id: 'command', type: 'commandExecution', command: 'cat' }
    emit('item/completed', { item: { ...tool, status: 'failed', error: { message: 'First result' } } })
    emit('item/completed', { item: { ...command, status: 'completed', aggregatedOutput: 'First output' } })
    emit('item/completed', { item: { id: 'text', type: 'agentMessage', phase: 'final_answer', text: 'First' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    const firstTurn = state.messages.value.slice()
    emit('turn/started', { turnId: 'second', turn: { id: 'second' } })
    emit('item/agentMessage/delta', { turnId: 'second', itemId: 'text', delta: 'Second', phase: 'commentary' })
    emit('item/started', { turnId: 'second', item: { ...tool, status: 'inProgress' } })
    emit('item/started', { turnId: 'second', item: command })
    emit('item/commandExecution/outputDelta', { turnId: 'second', itemId: 'command', delta: 'Second output' })
    const check = () => {
      expect(state.messages.value.slice(0, firstTurn.length)).toEqual(firstTurn)
      expect(state.messages.value.slice(firstTurn.length)).toMatchObject([
        { turnId: 'second', id: 'text', text: 'Second' },
        { turnId: 'second', id: 'shared', toolCall: { status: 'inProgress' } },
        { turnId: 'second', id: 'command', commandExecution: { status: 'inProgress', aggregatedOutput: 'Second output' } },
      ])
    }
    check()
    for (const page of [firstTurn, state.messages.value.slice()]) {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...snapshot(page), activeTurnId: 'second', turnIndexByTurnId: { 'turn-stream': 0, second: 1 } })
      await state.reloadThreadMessages('thread-stream')
      check()
    }
    state.stopRealtimeSync()
  })

  it('keeps replayed items out of settled text and the next active summary after a history read', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const answer = { id: 'reply', type: 'agentMessage', text: 'Final answer', phase: 'final_answer' }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...snapshot([uiMessage({ ...answer, role: 'assistant', messageType: 'agentMessage', turnId: 'first', turnIndex: 0 })]),
      turnIndexByTurnId: { first: 0, 'turn-stream': 1 },
      turnTimingById: { first: { status: 'completed', startedAt: 1, completedAt: 2 } },
    })
    await state.reloadThreadMessages('thread-stream')
    emit('item/agentMessage/delta', { itemId: 'reply', delta: 'Next reply', phase: 'commentary' })
    emit('item/started', { item: { type: 'reasoning', id: 'reason' } })
    emit('item/reasoning/summaryTextDelta', { itemId: 'reason', delta: 'Checking changes' })
    const check = () => {
      expect(state.messages.value.map(({ text }) => text)).toEqual(['Final answer', 'Next reply'])
      expect(state.selectedLiveOverlay.value).toMatchObject({ turnId: 'turn-stream', activityLabel: 'Checking changes' })
    }
    emit('item/agentMessage/delta', { turnId: 'first', itemId: 'reply', delta: 'Final answer' })
    check()
    emit('item/started', { turnId: 'first', item: { ...answer, text: 'Final' } })
    check()
    emit('item/commandExecution/outputDelta', { turnId: 'first', itemId: 'cmd', delta: 'obsolete' })
    check()
    emit('item/mcpToolCall/progress', { turnId: undefined, turn_id: 'first', itemId: 'lookup', message: 'obsolete' })
    check()
    emit('item/started', { turnId: 'first', item: { type: 'reasoning', id: 'reason' } })
    check()
    emit('item/reasoning/summaryTextDelta', { itemId: 'reason', delta: ' now' })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Checking changes now')
    state.stopRealtimeSync()
  })

  it('ignores replayed starts and output for a completed command restored in the current turn', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const command = { id: 'cmd', type: 'commandExecution', command: 'cat' }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([{
      id: 'cmd', role: 'system', text: 'cat', turnId: 'turn-stream', turnIndex: 0, messageType: 'commandExecution',
      commandExecution: { command: 'cat', cwd: '/tmp', status: 'completed', aggregatedOutput: 'saved', exitCode: 0 },
    }]))
    await state.reloadThreadMessages('thread-stream')
    emit('item/started', { item: { type: 'reasoning', id: 'reason' } })
    emit('item/reasoning/summaryTextDelta', { itemId: 'reason', delta: 'Checking' })
    emit('item/started', { item: command })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'replay' })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Checking')
    emit('item/reasoning/summaryTextDelta', { itemId: 'reason', delta: ' changes' })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Checking changes')
    expect(state.messages.value[0]?.commandExecution).toMatchObject({ status: 'completed', aggregatedOutput: 'saved' })
    state.stopRealtimeSync()
  })

  it('keeps unfinished tools in their own turn without displacing a newer summary or retry', () => {
    const { state, emit } = startThreadStream()
    const command = { id: 'cmd', type: 'commandExecution', command: 'cat' }
    const lookup = { id: 'lookup', type: 'mcpToolCall', server: 'fixture', tool: 'inspect', status: 'inProgress' }
    emit('item/started', { item: command })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'early' })
    emit('item/started', { item: lookup })
    const next = { turnId: 'next' }
    emit('turn/started', { ...next, turn: { id: next.turnId } })
    emit('item/started', { ...next, item: command })
    emit('item/commandExecution/outputDelta', { ...next, itemId: 'cmd', delta: 'new' })
    emit('item/started', { ...next, item: { type: 'reasoning', id: 'reason' } })
    emit('item/reasoning/summaryTextDelta', { ...next, itemId: 'reason', delta: 'Reviewing' })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: ' tail' })
    emit('item/mcpToolCall/progress', { itemId: 'lookup', message: 'Older progress' })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Reviewing')
    emit('error', { ...next, error: { message: 'Retrying' }, willRetry: true })
    emit('item/completed', { item: { ...command, status: 'completed', outputDeferred: true } })
    emit('item/completed', { item: { ...lookup, status: 'failed', error: { message: 'Old failure' } } })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Retrying')
    expect(state.messages.value).toMatchObject([
      { turnId: 'turn-stream', commandExecution: { status: 'completed', aggregatedOutput: 'early tail' } },
      { turnId: 'turn-stream', toolCall: { status: 'failed', progress: ['Older progress'], output: 'Old failure' } },
      { turnId: 'next', commandExecution: { status: 'inProgress', aggregatedOutput: 'new' } },
    ])
    state.stopRealtimeSync()
  })

  it('keeps early and untagged output while blocking replays of completed items', () => {
    const { state, emit } = startThreadStream()
    emit('item/completed', { item: { type: 'agentMessage', id: 'reply', text: 'First', phase: 'final_answer' } })
    emit('item/agentMessage/delta', { itemId: 'reply', delta: 'First' })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    emit('item/agentMessage/delta', { itemId: 'reply', delta: 'First' })
    expect(state.selectedLiveOverlay.value).toBeNull()
    const next = { turnId: 'next' }
    const command = { id: 'cmd', type: 'commandExecution', command: 'cat' }
    emit('item/started', { ...next, item: command })
    emit('item/commandExecution/outputDelta', { ...next, itemId: 'cmd', delta: 'early' })
    emit('item/agentMessage/delta', { ...next, itemId: 'reply', delta: 'Second', phase: 'final_answer' })
    emit('turn/started', { ...next, turn: { id: next.turnId } })
    emit('item/commandExecution/outputDelta', { turnId: undefined, itemId: 'cmd', delta: ' tail' })
    emit('item/completed', { ...next, item: { ...command, status: 'completed', outputDeferred: true } })
    emit('item/agentMessage/delta', { turnId: undefined, itemId: 'reply', delta: ' answer' })
    expect(state.messages.value).toMatchObject([
      { turnId: 'turn-stream', text: 'First' },
      { turnId: 'next', commandExecution: { aggregatedOutput: 'early tail' } },
      { turnId: 'next', text: 'Second answer' },
    ])
    state.stopRealtimeSync()
  })

  it.each(['steer', 'queue'] as const)('positions a %s submission after pending deltas and before later tools', async (mode) => {
    const { state, emit } = startThreadStream()
    gatewayMocks.steerThreadTurn.mockResolvedValueOnce('turn-stream')
    emit('item/completed', userItem('user', 'Start'))
    emit('item/completed', { item: { id: 'cmd', type: 'commandExecution', command: 'ls', status: 'completed', exitCode: 0 } })
    if (mode === 'queue') {
      await state.sendMessageToSelectedThread('Follow up', [], [], 'queue')
      expect(state.messages.value.map((message) => message.id)).toEqual(['user', 'cmd'])
    }
    vi.stubGlobal('window', { ...window, requestAnimationFrame: vi.fn(() => 1), cancelAnimationFrame: vi.fn() })
    emit('item/agentMessage/delta', { itemId: 'comment', delta: 'Reading', phase: 'commentary' })
    const queueId = state.selectedThreadQueuedMessages.value[0]?.id
    const submission = queueId
      ? state.steerQueuedMessage(queueId)
      : state.sendMessageToSelectedThread('Follow up', [], [], 'steer')
    const order = () => state.messages.value.map((message) => message.role === 'user' ? message.text : message.id)
    expect(order()).toEqual(['Start', 'cmd', 'comment', 'Follow up'])
    await submission
    const clientId = state.messages.value.at(-1)!.id
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledExactlyOnceWith('thread-stream', 'turn-stream', {
      text: 'Follow up', imageUrls: [], skills: [], fileAttachments: [], clientUserMessageId: clientId,
    }, queueId)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.addQueuedThreadMessage).toHaveBeenCalledTimes(mode === 'queue' ? 1 : 0)
    expect(state.selectedThreadQueuedMessages.value).toEqual([])
    emit('item/started', userItem('steer', 'Follow up', clientId))
    emit('item/completed', { item: { id: 'search', type: 'webSearch', query: 'follow up' } })
    emit('item/completed', userItem('steer', 'Follow up', clientId))
    expect(order()).toEqual(['Start', 'cmd', 'comment', 'Follow up', 'search'])
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('retains the second identical steer until its own user event arrives', async () => {
    const { state, emit } = startThreadStream()
    gatewayMocks.steerThreadTurn.mockResolvedValueOnce('turn-stream').mockResolvedValueOnce('turn-stream')
    emit('item/completed', userItem('user', 'Start'))
    await state.sendMessageToSelectedThread('Continue')
    emit('item/completed', { item: { id: 'search', type: 'webSearch', query: 'follow up' } })
    await state.sendMessageToSelectedThread('Continue')
    emit('item/started', userItem('first', 'Continue'))
    emit('item/completed', userItem('first', 'Continue'))
    expect(state.messages.value.map((message) => message.messageType)).toEqual(['userMessage', 'webSearch', 'userMessage', 'userMessage.optimistic'])
    emit('item/completed', userItem('second', 'Continue'))
    expect(state.messages.value.map((message) => message.id)).toEqual(['user', 'search', 'first', 'second'])
    state.stopRealtimeSync()
  })

  it('uses the confirmed client id even for rewritten input and never consumes another client’s text', async () => {
    const { state, emit, snapshot } = startThreadStream()
    gatewayMocks.steerThreadTurn.mockResolvedValue('turn-stream')
    await state.sendMessageToSelectedThread('Continue')
    await state.sendMessageToSelectedThread('Continue')
    const [first, second] = state.messages.value.map((message) => message.id)
    expect(first).not.toBe(second)
    emit('item/started', userItem('theirs', 'Continue', 'other-client'))
    emit('item/completed', userItem('mine-2', 'Continue', second))
    expect(state.messages.value.map((message) => message.id)).toEqual(['theirs', 'mine-2', first])
    const original = uiMessage({ id: 'mine-1', role: 'user', text: 'Rewritten request', turnId: 'turn-stream', clientId: first })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([original, ...state.messages.value.slice(0, 2)]))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value.map((message) => message.id)).toEqual(['mine-1', 'theirs', 'mine-2'])
    state.stopRealtimeSync()
  })

  it('orders late parallel commands and comments by the first user event, even after a stale page', async () => {
    const { state, emit, snapshot } = startThreadStream()
    gatewayMocks.steerThreadTurn.mockResolvedValueOnce('turn-stream')
    emit('item/completed', userItem('user', 'Start'))
    const initial = state.messages.value.slice()
    const command = { id: 'first', type: 'commandExecution', command: 'ls' }
    emit('item/started', { item: command })
    await state.sendMessageToSelectedThread('Continue')
    const clientId = state.messages.value.at(-1)!.id
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(initial))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value.map((message) => message.id)).toEqual(['user', 'first', clientId])
    emit('item/completed', { item: { ...command, status: 'completed' } })
    emit('item/started', { item: { ...command, id: 'parallel' } })
    emit('item/completed', { item: { ...command, id: 'parallel', status: 'completed' } })
    emit('item/completed', { item: { id: 'comment', type: 'agentMessage', text: 'One more result', phase: 'commentary' } })
    emit('item/started', userItem('confirmed', 'Continue', clientId))
    emit('item/completed', { item: { ...command, id: 'later', status: 'completed' } })
    emit('item/completed', userItem('confirmed', 'Continue', clientId))
    const ids = ['user', 'first', 'parallel', 'comment', 'confirmed', 'later']
    expect(state.messages.value.map((message) => message.id)).toEqual(ids)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(initial))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value.map((message) => message.id)).toEqual(ids)
    emit('item/completed', { item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'Done' } })
    emit('thread/status/changed', { status: { type: 'idle' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed', items: [], itemsView: 'notLoaded' } })
    expect(state.messages.value.map((message) => message.id)).toEqual([...ids, 'turn-summary:turn-stream', 'answer'])
    state.stopRealtimeSync()
  })

  it('keeps previous work above the submission if the RPC returns a new turn before its start event', async () => {
    const { state, emit } = startThreadStream()
    gatewayMocks.resumeThread.mockResolvedValueOnce({ model: 'gpt-5.4', historyExcluded: true })
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('next')
    emit('item/completed', userItem('user', 'Start'))
    emit('item/completed', { item: { id: 'search', type: 'webSearch', query: 'docs' } })
    emit('thread/status/changed', { status: { type: 'idle' } })
    await state.sendMessageToSelectedThread('Continue')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.steerThreadTurn).not.toHaveBeenCalled()
    const order = () => state.messages.value.map((message) => message.role === 'user' ? message.text : message.id)
    expect(order()).toEqual(['Start', 'search', 'Continue'])
    emit('turn/started', { turn: { id: 'next' }, turnId: 'next' })
    emit('item/completed', { ...userItem('next-user', 'Continue'), turnId: 'next' })
    expect(order()).toEqual(['Start', 'search', 'Continue'])
    state.stopRealtimeSync()
  })

  it('keeps commentary across a repeated nonempty start after steering, then accepts a corrected completion', async () => {
    const { state, emit } = startThreadStream()
    gatewayMocks.steerThreadTurn.mockResolvedValueOnce('turn-stream')
    const item = { id: 'reply', type: 'agentMessage', phase: 'commentary', text: 'Checking' }
    emit('item/started', { item })
    emit('item/agentMessage/delta', { itemId: item.id, delta: ' files' })
    await state.sendMessageToSelectedThread('Continue')
    emit('item/started', userItem('steer', 'Continue', state.messages.value.at(-1)!.id))
    emit('item/started', { item })
    emit('item/agentMessage/delta', { itemId: item.id, delta: ' now' })
    expect(state.messages.value).toMatchObject([{ id: 'reply', text: 'Checking files now' }, { id: 'steer' }])
    emit('item/completed', { item: { ...item, text: 'Checked' } })
    emit('item/started', { item })
    emit('item/agentMessage/delta', { itemId: item.id, delta: ' late' })
    expect(state.messages.value[0]?.text).toBe('Checked')
    state.stopRealtimeSync()
  })

  it.each([['Checking files'], ['Check', 'ing files'], ['Check', 'ing files!']])(
    'does not append a replay of the same assistant item after steering (%#)', (...chunks) => {
      const { state, emit } = startThreadStream()
      const item = { id: 'reply', type: 'agentMessage', phase: 'commentary', text: '', startedAtMs: 12345 }
      const send = (delta: string) => emit('item/agentMessage/delta', { itemId: item.id, delta })
      emit('item/started', { item })
      send('Checking files')
      emit('item/completed', userItem('steer', 'Continue'))
      emit('item/started', { item })
      for (const delta of chunks) send(delta)
      const replay = chunks.join('')
      expect(state.messages.value).toMatchObject([{ id: 'reply', text: replay }, { id: 'steer' }])
      send('Checking files')
      expect(state.messages.value[0]?.text).toBe(replay + 'Checking files')
      state.stopRealtimeSync()
    },
  )

  it('keeps genuine repeats around a late first header and fresh deltas with a common prefix', () => {
    const { state, emit } = startThreadStream()
    const item = { id: 'reply', type: 'agentMessage', phase: 'commentary', text: '' }
    const send = (delta: string) => emit('item/agentMessage/delta', { itemId: item.id, delta, phase: item.phase })
    send('ha')
    emit('item/started', { item })
    send('ha')
    expect(state.messages.value[0]?.text).toBe('haha')
    emit('item/started', { item })
    send('ha')
    send('!')
    expect(state.messages.value[0]?.text).toBe('hahaha!')
    state.stopRealtimeSync()
  })

  it('joins an initial commentary prefix arriving after its first delta without a history read', () => {
    const { state, emit } = startThreadStream()
    emit('item/agentMessage/delta', { itemId: 'reply', delta: 'cking' })
    emit('item/started', userItem('steer', 'Continue'))
    emit('item/started', { item: { id: 'reply', type: 'agentMessage', text: 'Check', phase: 'commentary' } })
    emit('item/agentMessage/delta', { itemId: 'reply', delta: '!!' })
    expect(state.messages.value).toMatchObject([
      { id: 'reply', phase: 'commentary', text: 'Checking!!' }, { id: 'steer' },
    ])
    state.stopRealtimeSync()
  })

  it('retains output through a null completion after steering and honors a revised command result', () => {
    const { state, emit } = startThreadStream()
    const item = { id: 'cmd', type: 'commandExecution', command: 'cat', aggregatedOutput: null }
    emit('item/started', { item })
    emit('item/commandExecution/outputDelta', { itemId: item.id, delta: 'preview' })
    emit('item/completed', userItem('steer', 'Continue'))
    emit('item/completed', { item: { ...item, status: 'completed', exitCode: 0 } })
    expect(state.messages.value[0]?.commandExecution).toMatchObject({ status: 'completed', aggregatedOutput: 'preview' })
    emit('item/completed', { item: { ...item, status: 'failed', exitCode: 1, aggregatedOutput: 'error' } })
    expect(state.messages.value[0]?.commandExecution).toMatchObject({ status: 'failed', aggregatedOutput: 'error' })
    state.stopRealtimeSync()
  })

  it('keeps the visible snapshot prefix if completion omits output while deltas are behind', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const item = { id: 'cmd', type: 'commandExecution', command: 'cat' }
    emit('item/started', { item })
    emit('item/commandExecution/outputDelta', { itemId: item.id, delta: 'first' })
    const command = state.messages.value[0]!
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([{
      ...command, commandExecution: { ...command.commandExecution!, aggregatedOutput: 'first second' },
    }]))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value[0]?.commandExecution?.aggregatedOutput).toBe('first second')
    emit('item/completed', { item: { ...item, status: 'completed', aggregatedOutput: null } })
    expect(state.messages.value[0]?.commandExecution).toMatchObject({ status: 'completed', aggregatedOutput: 'first second' })
    state.stopRealtimeSync()
  })

  it('orders parallel commands by their first output before steer confirmation even if starts arrive late', async () => {
    const { state, emit } = startThreadStream()
    gatewayMocks.steerThreadTurn.mockResolvedValueOnce('turn-stream')
    emit('item/completed', userItem('user', 'Run'))
    emit('item/commandExecution/outputDelta', { itemId: 'first', delta: 'BC' })
    emit('item/commandExecution/outputDelta', { itemId: 'second', delta: 'x'.repeat(13_000) })
    emit('item/commandExecution/outputDelta', { itemId: 'first', delta: 'D' })
    await state.sendMessageToSelectedThread('Continue')
    emit('item/started', userItem('steer', 'Continue', state.messages.value.at(-1)!.id))
    const item = { type: 'commandExecution', command: 'cat', aggregatedOutput: null }
    emit('item/completed', { item: { ...item, id: 'second', status: 'completed' } })
    emit('item/started', { item: { ...item, id: 'first', aggregatedOutput: 'AB' } })
    emit('item/commandExecution/outputDelta', { itemId: 'first', delta: 'E' })
    emit('item/started', { item: { ...item, id: 'second' } })
    emit('item/commandExecution/outputDelta', { itemId: 'second', delta: 'late' })
    expect(state.messages.value.map(message => message.id)).toEqual(['user', 'first', 'second', 'steer'])
    expect(state.messages.value[1]?.commandExecution?.aggregatedOutput).toBe('ABCDE')
    expect(state.messages.value[2]).toMatchObject({ outputDeferred: true, commandExecution: { status: 'completed' } })
    expect(state.messages.value[2]?.commandExecution?.aggregatedOutput).toBe('x'.repeat(12_000))
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each(['AB', 'ABCD'])('joins the %s snapshot to early output before a late start and keeps repeated deltas', async (prefix) => {
    const { state, emit, snapshot } = startThreadStream()
    const command: UiMessage = {
      id: 'cmd', role: 'system', text: 'cat', turnId: 'turn-stream', turnIndex: 0, messageType: 'commandExecution',
      commandExecution: { command: 'cat', cwd: null, status: 'inProgress', aggregatedOutput: prefix, exitCode: null },
    }
    const reply = uiMessage({ id: 'reply', role: 'assistant', text: prefix, turnId: command.turnId, turnIndex: 0 })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([command, reply]))
    const read = state.loadMessages('thread-stream')
    emit('item/commandExecution/outputDelta', { itemId: command.id, delta: 'BCD' })
    emit('item/agentMessage/delta', { itemId: reply.id, delta: 'BCD' })
    emit('item/started', { item: { type: 'agentMessage', id: reply.id, phase: 'commentary', text: 'AB' } })
    emit('item/started', { item: { type: 'commandExecution', id: command.id, command: 'cat' } })
    emit('item/commandExecution/outputDelta', { itemId: command.id, delta: 'D' })
    emit('item/agentMessage/delta', { itemId: reply.id, delta: 'D' })
    await read
    emit('item/commandExecution/outputDelta', { itemId: command.id, delta: 'DD' })
    emit('item/agentMessage/delta', { itemId: reply.id, delta: 'DD' })
    expect(state.messages.value).toMatchObject([
      { id: command.id, commandExecution: { aggregatedOutput: 'ABCDDDD' } },
      { id: reply.id, phase: 'commentary', text: 'ABCDDDD' },
    ])
    state.stopRealtimeSync()
  })

  it('keeps command output streaming across a repeated start of the steered turn', () => {
    const { state, emit } = startThreadStream()
    emit('item/started', { item: { id: 'cmd', type: 'commandExecution', command: 'cat', cwd: '/tmp' } })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'before' })
    emit('turn/started', { turn: { id: 'turn-stream' } })
    emit('item/completed', userItem('steer', 'Continue'))
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: ' after' })
    expect(state.messages.value.map((message) => message.id)).toEqual(['cmd', 'steer'])
    expect(state.messages.value[0]?.commandExecution?.aggregatedOutput).toBe('before after')
    state.stopRealtimeSync()
  })

  it('keeps work after an existing history prompt when a late user completion repeats it', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const user = uiMessage({ id: 'user', role: 'user', text: 'Start', turnId: 'turn-stream', turnIndex: 0 })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([user]))
    await state.reloadThreadMessages('thread-stream')
    emit('item/completed', { item: { id: 'search', type: 'webSearch', query: 'docs' } })
    emit('item/completed', userItem('user', 'Start'))
    emit('item/completed', userItem('steer', 'Continue'))
    expect(state.messages.value.map((message) => message.id)).toEqual(['user', 'search', 'steer'])
    state.stopRealtimeSync()
  })

  it.each(['status', 'unknown', 'item'])('keeps the draft until a real turn id arrives after %s', async (source) => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    const threadId = 'thread-no-turn-id'
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    if (source === 'status') emit('thread/status/changed', { threadId, status: { type: 'active' } })
    else emit('turn/started', { threadId, turn: {} })
    expect(state.selectedThreadInProgress.value).toBe(true)
    const send = () => state.sendMessageToThread(threadId, 'Follow current work')
    expect(await send()).toBe(false)
    expect(state.selectedLiveOverlay.value?.errorText).toBe('The current turn is not ready for steering. Try again shortly.')
    expect(state.selectedLiveOverlay.value?.error?.willRetry).toBe(false)
    expect(state.messages.value).toEqual([])
    expect(gatewayMocks.steerThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    if (source === 'item') {
      emit('item/started', { threadId, turnId: 'real-turn', item: { id: 'tool', type: 'commandExecution', command: 'ls' } })
    } else {
      emit('turn/started', { threadId, turn: { id: 'real-turn' } })
    }
    gatewayMocks.steerThreadTurn.mockResolvedValueOnce('real-turn')
    expect(await send()).toBe(true)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledExactlyOnceWith(threadId, 'real-turn', {
      text: 'Follow current work', imageUrls: [], skills: [], fileAttachments: [], clientUserMessageId: state.messages.value.at(-1)!.id,
    }, undefined)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)
    expect(state.messages.value.at(-1)).toMatchObject({ text: 'Follow current work', messageType: 'userMessage.optimistic' })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('ignores late starts and steer failures for an old turn while another command runs', async () => {
    const { state, emit } = startThreadStream()
    let rejectSteer!: (cause: Error) => void
    gatewayMocks.steerThreadTurn.mockImplementationOnce(() => new Promise((_, reject) => { rejectSteer = reject }))
    const submission = state.sendMessageToThread('thread-stream', 'Follow up')
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'interrupted' } })
    emit('turn/started', { turn: { id: 'next' } })
    emit('item/started', { turnId: 'next', item: { id: 'cmd', type: 'commandExecution', command: 'ls' } })
    emit('turn/started', { turn: { id: 'turn-stream' } })
    emit('item/commandExecution/outputDelta', { turnId: 'next', itemId: 'cmd', delta: 'file' })
    rejectSteer(new Error('Unexpected active turn'))
    expect(await submission).toBe(false)
    expect(state.selectedLiveOverlay.value).toMatchObject({ turnId: 'next', errorText: '' })
    expect(state.messages.value).toHaveLength(1)
    expect(state.messages.value[0]?.commandExecution?.aggregatedOutput).toBe('file')
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('does not remove another queued message when a steer succeeds after a queue update', async () => {
    const { state, emit } = startThreadStream()
    const first = { id: 'queued-first', text: 'First', imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' as const }
    const second = { id: 'queued-second', text: 'Second', imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' as const }
    emit('thread/queue/changed', { queue: [first, second] })
    emit('server/request', { id: 31, method: 'item/tool/requestUserInput', params: {
      threadId: 'thread-stream', turnId: 'turn-stream', itemId: 'question', questions: [{ id: 'answer' }],
    } })
    let resolveSteer!: (turnId: string) => void
    gatewayMocks.steerThreadTurn.mockImplementationOnce(() => new Promise((resolve) => { resolveSteer = resolve }))
    const steering = state.steerQueuedMessage(first.id)
    await state.steerQueuedMessage(first.id)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.replyToServerRequest).not.toHaveBeenCalled()
    expect(state.selectedThreadServerRequests.value).toHaveLength(1)
    const added = { ...second, id: 'queued-third', text: 'Third' }
    emit('thread/queue/changed', { queue: [second, added] })
    resolveSteer('turn-stream')
    await steering
    expect(state.selectedThreadQueuedMessages.value.map((message) => message.id)).toEqual([second.id, added.id])
    expect(gatewayMocks.addQueuedThreadMessage).not.toHaveBeenCalled()
    expect(gatewayMocks.removeQueuedThreadMessage).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('does not bring a queued image back if the server already echoed and drained it before acknowledging the add', async () => {
    const { state, emit } = startThreadStream()
    const other = { id: 'live', text: 'Concurrent', imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' }
    const image = 'data:image/png;base64,AA=='
    gatewayMocks.addQueuedThreadMessage.mockImplementationOnce(async (threadId, message) => {
      expect(threadId).toBe('thread-stream')
      expect(message.imageUrls).toEqual([image])
      emit('thread/queue/changed', { queue: [message, other] })
      emit('thread/queue/changed', { queue: [other] })
    })
    await expect(state.sendMessageToThread('thread-stream', '', [image], [], [], { mode: 'queue' })).resolves.toBe(true)
    expect(state.selectedThreadQueuedMessages.value).toEqual([other])
    expect(gatewayMocks.getThreadQueueState).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('edits only the confirmed server item and keeps newer SSE changes and the new thread intact', async () => {
    const { state, emit } = startThreadStream()
    const first = { id: 'row', text: 'Old', imageUrls: ['old.png'], skills: [], fileAttachments: [], collaborationMode: 'default' }
    const added = { ...first, id: 'new', text: 'Other tab', imageUrls: [] }
    const confirmed = { message: { ...first, text: 'Confirmed', imageUrls: [] }, index: 2 }
    emit('thread/queue/changed', { queue: [first] })
    let confirm!: (result: typeof confirmed) => void
    gatewayMocks.removeQueuedThreadMessage.mockImplementationOnce(() => new Promise(resolve => { confirm = resolve }))
    const pending = state.removeQueuedMessage(first.id)
    expect(state.selectedQueueBusy.value).toBe(true)
    expect(state.selectedThreadQueuedMessages.value).toEqual([first])
    await state.removeQueuedMessage(first.id)
    await state.steerQueuedMessage(first.id)
    expect(gatewayMocks.removeQueuedThreadMessage).toHaveBeenCalledExactlyOnceWith('thread-stream', 'row')
    expect(gatewayMocks.steerThreadTurn).not.toHaveBeenCalled()
    emit('thread/queue/changed', { queue: [added] })
    state.primeSelectedThread('other')
    emit('thread/queue/changed', { threadId: 'other', queue: [first] })
    expect(state.selectedQueueBusy.value).toBe(false)
    confirm(confirmed)
    await expect(pending).resolves.toEqual(confirmed)
    expect(state.selectedThreadQueuedMessages.value).toEqual([first])
    state.primeSelectedThread('thread-stream')
    expect(state.selectedThreadQueuedMessages.value).toEqual([added])
    expect(gatewayMocks.getThreadQueueState).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('keeps a queued image on failure and only refreshes the queue on an unavailable item conflict', async () => {
    const { state, emit } = startThreadStream()
    const queued = { id: 'row', text: 'Queued', imageUrls: ['old.png'], skills: [], fileAttachments: [], collaborationMode: 'default' }
    emit('thread/queue/changed', { queue: [queued] })
    gatewayMocks.removeQueuedThreadMessage.mockRejectedValueOnce(new Error('disconnected'))
      .mockRejectedValueOnce(Object.assign(new Error('no longer queued'), { status: 409 }))
    await expect(state.removeQueuedMessage('row')).resolves.toBeNull()
    expect(state.selectedQueueError.value).toContain('may still be sent')
    expect(state.selectedQueueBusy.value).toBe(false)
    expect(state.selectedThreadQueuedMessages.value).toEqual([queued])
    expect(gatewayMocks.getThreadQueueState).not.toHaveBeenCalled()
    state.primeSelectedThread('other')
    expect(state.selectedQueueError.value).toBeUndefined()
    state.primeSelectedThread('thread-stream')
    await expect(state.removeQueuedMessage('row')).resolves.toBeNull()
    expect(state.selectedQueueError.value).toContain('no longer queued')
    expect(state.selectedThreadQueuedMessages.value).toEqual([])
    expect(gatewayMocks.getThreadQueueState).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    expect(gatewayMocks.addQueuedThreadMessage).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('does not replay a queue move on top of a newer SSE order or show an unconfirmed move', async () => {
    const { state, emit } = startThreadStream()
    const rows = ['a', 'b', 'c'].map(id => ({ id, text: id, imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' }))
    emit('thread/queue/changed', { queue: rows })
    gatewayMocks.reorderQueuedThreadMessage.mockRejectedValueOnce(new Error('save failed'))
    await state.reorderQueuedMessage('a', 'b')
    expect(state.selectedThreadQueuedMessages.value).toEqual(rows)
    expect(state.selectedQueueError.value).toContain('Could not update')
    const fromServer = [rows[2], rows[1], rows[0]]
    gatewayMocks.reorderQueuedThreadMessage.mockImplementationOnce(async () => emit('thread/queue/changed', { queue: fromServer }))
    await state.reorderQueuedMessage('a', 'b')
    expect(state.selectedThreadQueuedMessages.value).toEqual(fromServer)
    expect(state.selectedQueueError.value).toBeUndefined()
    expect(gatewayMocks.reorderQueuedThreadMessage).toHaveBeenLastCalledWith('thread-stream', 'a', 'b')
    state.stopRealtimeSync()
  })

  it('keeps page actions live through active snapshots, then retains their targets on sparse completion and replay', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const url = 'https://example.org/docs?q=rpc#v2'
    const open = { type: 'webSearch' as const, id: 'open', query: url, action: { type: 'openPage' as const, url } }
    const find = { ...open, id: 'find', query: 'needle', action: { type: 'findInPage' as const, pattern: 'needle', url } }
    const search = { ...open, id: 'search', action: { type: 'search' as const, query: url, queries: [url, 'second'] } }
    const sparse = [open, find, search].map(item => ({ ...item, action: null }))
    const history = normalizeThreadMessagesV2({
      thread: {
        id: 'thread-stream', preview: '', modelProvider: 'openai', createdAt: 1, updatedAt: 2,
        path: null, cwd: '/tmp/project', cliVersion: 'test', source: 'appServer', gitInfo: null,
        turns: [{ id: 'turn-stream', status: 'inProgress', error: null, items: sparse }],
      },
    })
    const calls = () => state.messages.value.filter(row => row.toolCall).map(row => row.toolCall)
    const check = (status: string) => expect(calls()).toMatchObject([
      { action: 'openPage', status, url },
      { action: 'findInPage', status, url, pattern: 'needle', detail: 'needle\n' + url },
      { action: 'search', status: 'completed', queries: [url, 'second'] },
    ])
    emit('item/started', { item: open })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Opening page')
    emit('item/started', { item: find })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Finding in page')
    emit('item/completed', { item: search })
    for (let i = 0; i < 2; i++) {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(history))
      await state.reloadThreadMessages('thread-stream')
      check('inProgress')
    }
    emit('item/completed', { item: sparse[0] })
    emit('item/completed', { item: { ...find, action: { ...find.action, url: null } } })
    check('completed')
    emit('item/completed', { item: { type: 'agentMessage', id: 'answer', text: 'Done', phase: 'final_answer' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(history, false))
    await state.reloadThreadMessages('thread-stream')
    check('completed')
    expect(state.messages.value.find(row => row.id === find.id)?.text).toBe('needle\n' + url)
    state.stopRealtimeSync()
  })

  it('accepts explicit web action corrections and settles missed item completions from the final page', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const url = 'https://example.org/page'
    const item = { type: 'webSearch', id: 'work', query: url }
    emit('item/started', { item: { ...item, action: null } })
    emit('item/completed', { item: { ...item, action: { type: 'openPage', url } } })
    expect(state.messages.value[0]?.toolCall).toMatchObject({ status: 'completed', action: 'openPage', url })
    emit('item/completed', { item: { ...item, action: { type: 'search', query: url, queries: null } } })
    expect(state.messages.value[0]?.toolCall).toMatchObject({ action: 'search', query: url })
    expect(state.messages.value[0]?.toolCall?.url).toBeUndefined()
    emit('item/started', { item: { ...item, id: 'open', action: { type: 'openPage', url } } })
    const final = state.messages.value.map(row => ({ ...row, toolCall: { ...row.toolCall!, status: 'completed' as const } }))
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(final, false))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value[1]?.toolCall).toMatchObject({ status: 'completed', action: 'openPage', url })
    state.stopRealtimeSync()
  })

  it.each([
    {
      name: 'page URL',
      before: { type: 'openPage' as const, url: 'https://example.org/old' },
      completed: { type: 'openPage' as const, url: 'https://example.org/completed' },
      persisted: { type: 'openPage' as const, url: 'https://example.org/persisted' },
      expected: { action: 'openPage', url: 'https://example.org/completed' },
      later: { action: 'openPage', url: 'https://example.org/persisted' },
    },
    {
      name: 'page match and URL',
      before: { type: 'findInPage' as const, url: 'https://example.org/old', pattern: 'old match' },
      completed: { type: 'findInPage' as const, url: 'https://example.org/completed', pattern: 'new match' },
      persisted: { type: 'findInPage' as const, url: 'https://example.org/persisted', pattern: 'saved match' },
      expected: { action: 'findInPage', url: 'https://example.org/completed', pattern: 'new match' },
      later: { action: 'findInPage', url: 'https://example.org/persisted', pattern: 'saved match' },
    },
    {
      name: 'explicit URL search classification',
      before: { type: 'openPage' as const, url: 'https://example.org/old' },
      completed: { type: 'search' as const, query: 'https://example.org/old', queries: ['https://example.org/old', 'guide'] },
      persisted: { type: 'search' as const, query: 'https://example.org/persisted', queries: ['https://example.org/persisted'] },
      expected: { action: 'search', query: 'https://example.org/old', queries: ['https://example.org/old', 'guide'] },
      later: { action: 'search', query: 'https://example.org/persisted', queries: ['https://example.org/persisted'] },
    },
  ])('preserves a live $name correction over a pending explicit page, accepting a later authoritative read', async ({ before, completed, persisted, expected, later }) => {
    const { state, emit, snapshot } = startThreadStream()
    const item = { type: 'webSearch' as const, id: 'web-correction', query: 'display fallback', action: before }
    const history = normalizeThreadMessagesV2({
      thread: {
        id: 'thread-stream', preview: '', modelProvider: 'openai', createdAt: 1, updatedAt: 2,
        path: null, cwd: '/tmp/project', cliVersion: 'test', source: 'appServer', gitInfo: null,
        turns: [{ id: 'turn-stream', status: 'inProgress', error: null, items: [item] }],
      },
    })
    const pageOnly = uiMessage({ id: 'page-only', role: 'user', text: 'Keep the page contents', turnId: 'turn-stream', turnIndex: 0 })
    const otherTurn = { ...history[0]!, turnId: 'older-turn', turnIndex: 0 }
    const oldPage = { ...snapshot([otherTurn, pageOnly, ...history.map(row => ({ ...row, turnIndex: 1 }))]),
      turnIndexByTurnId: { 'older-turn': 0, 'turn-stream': 1 } }
    emit('item/started', { item })
    let finishRead!: (page: typeof oldPage) => void
    gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve }))
    const pendingRead = state.reloadThreadMessages('thread-stream')
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
    emit('item/completed', { item: { ...item, action: completed } })
    const live = () => state.messages.value.find(row => row.id === item.id && row.turnId === 'turn-stream')!
    expect(live().toolCall).toMatchObject({ status: 'completed', ...expected })
    const completedText = live().text
    finishRead(oldPage)
    await pendingRead
    expect(live()).toMatchObject({ turnIndex: 1, text: completedText, toolCall: { status: 'completed', ...expected } })
    if (expected.action === 'search') expect(live().toolCall?.url).toBeUndefined()
    expect(state.messages.value.find(row => row.id === item.id && row.turnId === 'older-turn')?.toolCall).toEqual(otherTurn.toolCall)
    expect(state.messages.value.find(row => row.id === pageOnly.id)?.text).toBe(pageOnly.text)
    expect(state.messages.value.filter(row => row.id === item.id && row.turnId === 'turn-stream')).toHaveLength(1)
    expect(state.selectedThreadInProgress.value).toBe(true)

    // The protected result has now been persisted and left the live set. A
    // request begun afterwards must still accept a real saved correction.
    const corrected = normalizeThreadMessagesV2({
      thread: {
        id: 'thread-stream', preview: '', modelProvider: 'openai', createdAt: 1, updatedAt: 2,
        path: null, cwd: '/tmp/project', cliVersion: 'test', source: 'appServer', gitInfo: null,
        turns: [{ id: 'turn-stream', status: 'inProgress', error: null, items: [{ ...item, action: persisted }] }],
      },
    })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...oldPage, messages: [otherTurn, pageOnly, ...corrected.map(row => ({ ...row, turnIndex: 1 }))] })
    await state.reloadThreadMessages('thread-stream')
    expect(live().toolCall).toMatchObject({ status: 'completed', ...later })
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    state.stopRealtimeSync()
  })

  it('accepts a later explicit page correction for an unchanged live web item', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const item = { type: 'webSearch' as const, id: 'web-correction', query: 'display fallback',
      action: { type: 'openPage' as const, url: 'https://example.org/live' } }
    emit('item/completed', { item })
    const live = state.messages.value.find(row => row.id === item.id)!
    const corrected: UiMessage = { ...live, text: 'https://example.org/persisted', toolCall: {
      ...live.toolCall!, url: 'https://example.org/persisted', detail: 'https://example.org/persisted',
    } }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([corrected]))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value.find(row => row.id === item.id)?.toolCall).toMatchObject({
      status: 'completed', action: 'openPage', url: 'https://example.org/persisted',
    })
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })

  it('keeps explicit web targets through typed sparse updates and accepts later corrections', () => {
    const { state, emit } = startThreadStream()
    const url = 'https://example.org/page'
    const item = { type: 'webSearch', query: 'display summary' }
    const open = { ...item, id: 'open', action: { type: 'openPage', url } }
    const find = { ...item, id: 'find', query: url, action: { type: 'findInPage', pattern: 'API', url } }
    const search = { ...item, id: 'search', action: { type: 'search', query: url, queries: [url, 'guide'] } }
    for (const row of [open, find, search]) emit('item/started', { item: row })
    emit('item/completed', { item: { ...open, action: { type: 'openPage', url: null } } })
    emit('item/completed', { item: { ...find, action: { type: 'findInPage', pattern: null, url: null } } })
    emit('item/completed', { item: { ...search, action: { type: 'search', query: null, queries: null } } })
    expect(state.messages.value.map(row => row.text)).toEqual([url, 'API\n' + url, url + '\nguide'])
    emit('item/completed', { item: { ...search, action: { ...search.action, queries: null } } })
    expect(state.messages.value[2]?.toolCall?.queries).toEqual([url, 'guide'])
    emit('item/completed', { item: { ...open, action: { ...open.action, url: url + '/corrected' } } })
    emit('item/completed', { item: { ...find, action: { ...find.action, pattern: 'RPC' } } })
    emit('item/completed', { item: { ...search, action: { ...search.action, queries: [url] } } })
    expect(state.messages.value.map(row => row.text)).toEqual([url + '/corrected', 'RPC\n' + url, url])
    state.stopRealtimeSync()
  })

  it.each(['interrupted', 'failed', 'completed'])('settles observed web actions after a missed %s turn, including omitted items', async status => {
    const { state, emit, snapshot } = startThreadStream()
    const url = 'https://example.org/page'
    const item = { type: 'webSearch', query: url, action: { type: 'openPage', url } }
    const result = (id: string) => state.messages.value.find(row => row.id === id)?.toolCall?.status
    for (const id of ['present', 'omitted', 'done']) emit('item/started', { item: { ...item, id } })
    emit('item/completed', { item: { ...item, id: 'done' } })
    const history = state.messages.value.filter(row => row.id !== 'omitted').map(row => ({
      ...row, toolCall: { ...row.toolCall!, status: 'completed' as const },
    }))
    history.push({ ...history[0], id: 'history-only' })
    const page = { ...snapshot(history, false), turnTimingById: { 'turn-stream': { status, startedAt: 1, completedAt: 2 } } }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page)
    await state.reloadThreadMessages('thread-stream')
    const expected = status === 'completed' ? 'completed' : 'interrupted'
    expect(result('present')).toBe(expected)
    expect(result('omitted')).toBe(expected)
    expect(result('done')).toBe('completed')
    expect(result('history-only')).toBe('completed')
    emit('item/started', { item: { ...item, id: 'delayed-start' } })
    expect(result('delayed-start')).toBeUndefined()
    emit('item/completed', { item: { ...item, id: 'omitted' } })
    expect(result('omitted')).toBe('completed')
    expect(state.selectedThreadInProgress.value).toBe(false)
    state.stopRealtimeSync()
  })

  it('keeps observed web search interruptions through history correction until actual completion', async () => {
    vi.useFakeTimers()
    const { state, emit, snapshot } = startThreadStream()
    vi.stubGlobal('window', { ...window, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout })
    const pending = { id: 'search-pending', type: 'webSearch' as const, query: 'Pending docs', action: null }
    const complete = { ...pending, id: 'search-completed', query: 'Completed docs' }
    const historyOnly = { ...pending, id: 'search-history-only', query: 'History docs' }
    const wait = { id: 'wait', type: 'collabAgentToolCall', tool: 'wait', status: 'inProgress', receiverThreadIds: ['child'] }
    const rows = () => state.messages.value.filter(message => message.toolCall?.kind === 'webSearch')
    const status = (id: string) => rows().find(message => message.id === id)?.toolCall?.status
    emit('item/started', { item: pending })
    emit('item/started', { item: complete })
    emit('item/completed', { item: complete })
    emit('item/started', { item: wait })
    expect(status(pending.id)).toBe('inProgress')
    expect(status(complete.id)).toBe('completed')

    // The pending child wait causes a correction read. WebSearchItem does
    // not contain outcome status, even in an explicitly interrupted turn.
    const history = normalizeThreadMessagesV2({
      thread: {
        id: 'thread-stream', preview: '', modelProvider: 'openai', createdAt: 1, updatedAt: 2,
        path: null, cwd: '/tmp/project', cliVersion: 'test', source: 'appServer', gitInfo: null,
        turns: [{ id: 'turn-stream', status: 'interrupted', error: null, items: [pending, complete, historyOnly] }],
      },
    })
    expect(history.find(message => message.id === pending.id)?.toolCall?.status).toBe('completed')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...snapshot(history, false), runtimeStatus: 'interrupted',
      turnTimingById: { 'turn-stream': { status: 'interrupted', startedAt: 1, completedAt: 2 } },
    })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'interrupted', items: [] } })
    expect(status(pending.id)).toBe('interrupted')
    await vi.advanceTimersByTimeAsync(300)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    expect(status(pending.id)).toBe('interrupted')
    expect(status(complete.id)).toBe('completed')
    expect(status(historyOnly.id)).toBe('completed')

    const order = rows().map(message => message.id)
    emit('item/completed', { item: { ...pending, query: 'Final search query' } })
    expect(rows().map(message => message.id)).toEqual(order)
    expect(rows().find(message => message.id === pending.id)).toMatchObject({
      toolCall: { status: 'completed', query: 'Final search query' },
    })
    expect(rows().find(message => message.id === pending.id)?.interruptedByTurn).toBeUndefined()
    state.stopRealtimeSync()
  })

  it('keeps late summaries out of tool activity and chooses the current plan step', () => {
    const { state, emit } = startThreadStream()
    emit('item/started', { item: { id: 'r', type: 'reasoning' } })
    emit('item/reasoning/summaryTextDelta', { itemId: 'r', delta: 'Inspecting the project' })
    const item = { id: 'search', type: 'webSearch', query: 'Vue docs' }
    emit('item/started', { item })
    emit('item/reasoning/summaryPartAdded', { itemId: 'r', summaryIndex: 1 })
    emit('item/reasoning/summaryTextDelta', { itemId: 'r', delta: 'Old heading' })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Searching the web')
    expect(state.messages.value[0]?.toolCall).toMatchObject({ status: 'inProgress', query: 'Vue docs' })
    emit('item/completed', { item })
    expect(state.messages.value[0]?.toolCall?.status).toBe('completed')
    const steps = [
      { status: 'completed', step: 'Read docs' },
      { status: 'completed', step: 'Find source' },
      { status: 'inProgress', step: 'Check layout' },
    ]
    emit('turn/plan/updated', { plan: steps })
    expect(state.selectedLiveOverlay.value?.activityDetails).toEqual(['Check layout'])
    emit('turn/plan/updated', { plan: steps.slice(0, 2) })
    expect(state.selectedLiveOverlay.value?.activityDetails).toEqual([])
    state.stopRealtimeSync()
  })

  it('retains command actions, live order, and phase through an early history snapshot', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const commandActions = [{ type: 'read', command: 'cat a.ts', name: 'a.ts', path: '/tmp/a.ts' }]
    const command = { id: 'cmd-1', type: 'commandExecution', command: 'cat a.ts', cwd: '/tmp', commandActions }
    emit('item/started', { item: command })
    emit('item/started', { item: { id: 'progress', type: 'agentMessage', phase: 'commentary', text: '' } })
    emit('item/agentMessage/delta', { itemId: 'progress', delta: 'Checking' })
    emit('item/started', { item: { ...command, id: 'cmd-2' } })
    emit('item/completed', { item: { ...command, id: 'cmd-2', status: 'completed', aggregatedOutput: 'ok', exitCode: 0 } })
    expect(state.messages.value.map((item) => item.id)).toEqual(['cmd-1', 'progress', 'cmd-2'])
    expect(state.messages.value[0]?.commandExecution?.actions).toEqual(commandActions)
    const second = state.messages.value[2]!
    gatewayMocks.getThreadDetail.mockResolvedValue(snapshot([second]))
    await state.loadMessages('thread-stream', { force: true })
    expect(state.messages.value.map((item) => item.id)).toEqual(['cmd-1', 'progress', 'cmd-2'])
    expect(state.messages.value[1]).toMatchObject({ text: 'Checking', phase: 'commentary', turnId: 'turn-stream', turnIndex: 0 })
    emit('item/completed', { item: { ...command, status: 'completed', aggregatedOutput: 'ok', exitCode: 0 } })
    expect(state.messages.value[0]?.commandExecution?.actions).toEqual(commandActions)
  })

  it.each(['failed', 'declined', 'completed'] as const)('keeps a %s file change in order through stale updates and history', async (status) => {
    const { state, emit, snapshot } = startThreadStream()
    const change = { path: 'app.ts', kind: { type: 'update' }, diff: '-old\n+new\n' }
    const start = { item: { id: 'edit', type: 'fileChange', status: 'inProgress', changes: [{ path: change.path }] } }
    const patch = { itemId: 'edit', changes: [change] }
    emit('item/started', start)
    expect(state.messages.value).toMatchObject([{ id: 'edit', fileChangeStatus: 'inProgress', fileChanges: [] }])
    emit('item/completed', { item: { id: 'comment', type: 'agentMessage', phase: 'commentary', text: 'Checking' } })
    emit('item/fileChange/patchUpdated', patch)
    emit('item/started', start)
    const pending = state.messages.value.slice()
    expect(pending.map(message => message.id)).toEqual(['edit', 'comment'])
    expect(pending[0]).toMatchObject({ fileChangeStatus: 'inProgress', fileChanges: [{ path: change.path, diff: change.diff }] })

    const changes = status === 'declined' ? [] : [change]
    emit('item/completed', { item: { ...start.item, status, changes } })
    const check = () => {
      const edits = state.messages.value.filter(message => message.messageType === 'fileChange')
      expect(edits).toMatchObject([{
        id: 'edit', fileChangeStatus: status, turnId: 'turn-stream', turnIndex: 0,
        fileChanges: changes.map(({ path, diff }) => ({ path, diff })),
      }])
    }
    check()
    const settled = state.messages.value.slice()
    for (const page of [pending, settled, pending]) {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(page))
      await state.loadMessages('thread-stream', { force: true })
      check()
    }
    emit('item/started', { item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: '' } })
    const activity = state.selectedLiveOverlay.value?.activityLabel
    emit('item/started', start)
    emit('item/fileChange/patchUpdated', patch)
    emit('item/fileChange/outputDelta', { itemId: 'edit', delta: 'late' })
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe(activity)
    check()
    emit('item/completed', { item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    emit('item/fileChange/patchUpdated', { ...patch, itemId: 'late' })
    check()
    emit('turn/started', { turnId: 'next', turn: { id: 'next' } })
    emit('item/fileChange/patchUpdated', { ...patch, turnId: 'next' })
    expect(state.messages.value.filter(message => message.id === 'edit').map(message => message.fileChangeStatus))
      .toEqual([status, 'inProgress'])
    state.stopRealtimeSync()
  })

  it('keeps a streamed comment before a file change persisted by a partial snapshot', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const user = uiMessage({ id: 'user', role: 'user', text: 'Edit', turnId: 'turn-stream', turnIndex: 0 })
    emit('item/agentMessage/delta', { itemId: 'comment', delta: 'Editing', phase: 'commentary' })
    emit('item/fileChange/patchUpdated', {
      itemId: 'file', changes: [{ path: 'app.ts', kind: { type: 'update' }, diff: '-old\n+new\n' }],
    })
    const file = { ...state.messages.value[1]!, fileChangeStatus: 'completed' as const }
    gatewayMocks.getThreadDetail.mockResolvedValue(snapshot([user, file]))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value.map((message) => message.id)).toEqual(['user', 'comment', 'file'])
    expect(state.messages.value[2]?.fileChangeStatus).toBe('completed')
    emit('item/agentMessage/delta', { itemId: 'comment', delta: ' app.ts' })
    emit('item/agentMessage/delta', { itemId: 'later', delta: 'Testing' })
    gatewayMocks.getThreadDetail.mockResolvedValue(snapshot([user, file], false))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value.map((message) => message.id)).toEqual(['user', 'comment', 'file', 'later'])
    expect(state.messages.value[1]?.text).toBe('Editing app.ts')
    state.stopRealtimeSync()
  })

  const firstReads = ['ABC', 'ABCD', 'ABCDEF'].flatMap(prefix => ['immediate', 'delayed'].flatMap(timing =>
    ['no start', 'empty start'].map(start => ({ prefix, timing, start })),
  ))
  it.each(firstReads)('joins deltas received during the first read to the $prefix snapshot only once ($timing frame, $start)', async ({ prefix, timing, start }) => {
    const { state, emit, snapshot } = startThreadStream()
    let frame: FrameRequestCallback | undefined
    if (timing === 'delayed') {
      vi.stubGlobal('window', {
        ...window,
        requestAnimationFrame: (callback: FrameRequestCallback) => {
          frame = callback
          return 1
        },
        cancelAnimationFrame: () => { frame = undefined },
      })
    }
    const context = { turnId: 'turn-stream', turnIndex: 0 }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([
      uiMessage({ ...context, id: 'reply', role: 'assistant', text: prefix }),
      { ...context, id: 'cmd', role: 'system', messageType: 'commandExecution', text: 'cat',
        commandExecution: { command: 'cat', status: 'inProgress', cwd: null, exitCode: null, aggregatedOutput: prefix } },
    ]))
    const read = state.loadMessages('thread-stream')
    if (start === 'empty start') {
      emit('item/started', { item: { id: 'reply', type: 'agentMessage', phase: 'commentary', text: '' } })
      emit('item/started', { item: { id: 'cmd', type: 'commandExecution', command: 'cat', aggregatedOutput: null } })
    }
    emit('item/agentMessage/delta', { itemId: 'reply', delta: 'DEF' })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'DEF' })
    if (timing === 'delayed') expect(state.messages.value).toHaveLength(start === 'empty start' ? 2 : 0)
    await read
    emit('item/agentMessage/delta', { itemId: 'reply', delta: '!' })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: '!' })
    frame?.(0)
    expect(state.messages.value).toMatchObject([
      { id: 'reply', text: 'ABCDEF!' }, { id: 'cmd', commandExecution: { aggregatedOutput: 'ABCDEF!' } },
    ])
    state.stopRealtimeSync()
  })

  it.each(['world', 'recovered world'])('keeps missing text and output through an old page and a %s continuation', async (delta) => {
    const { state, emit, snapshot } = startThreadStream()
    emit('item/agentMessage/delta', { itemId: 'reply', delta: 'Hello ' })
    emit('item/started', { item: { id: 'cmd', type: 'commandExecution', command: 'cat' } })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'Hello ' })
    const [reply, command] = state.messages.value
    for (const text of ['Hello recovered ', 'Hello ']) {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([
        { ...reply, messageType: 'agentMessage', text },
        { ...command, commandExecution: { ...command.commandExecution!, aggregatedOutput: text } },
      ]))
      await state.reloadThreadMessages('thread-stream')
      expect(state.messages.value).toMatchObject([{ text: 'Hello recovered ' }, { commandExecution: { aggregatedOutput: 'Hello recovered ' } }])
    }
    emit('item/agentMessage/delta', { itemId: 'reply', delta })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta })
    expect(state.messages.value).toMatchObject([{ text: 'Hello recovered world' }, { commandExecution: { aggregatedOutput: 'Hello recovered world' } }])
    state.stopRealtimeSync()
  })

  it('accepts corrected final text and a revised command result after a live completion', async () => {
    const { state, emit, snapshot } = startThreadStream()
    emit('item/completed', { item: { id: 'cmd', type: 'commandExecution', command: 'cat', status: 'completed', aggregatedOutput: 'preview' } })
    emit('item/completed', { item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: 'first draft' } })
    const [command, answer] = state.messages.value
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([
      { ...command, commandExecution: { ...command.commandExecution!, status: 'failed', aggregatedOutput: 'error' } },
      { ...answer, messageType: 'agentMessage', text: 'fixed' },
    ]))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value).toMatchObject([
      { commandExecution: { status: 'failed', aggregatedOutput: 'error' } }, { text: 'fixed' },
    ])
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([
      { ...command, commandExecution: { ...command.commandExecution!, status: 'inProgress', aggregatedOutput: 'pre' } },
      { ...answer, messageType: 'agentMessage', text: 'fix' },
    ]))
    await state.loadMessages('thread-stream', { replace: true })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'view' })
    emit('item/agentMessage/delta', { itemId: 'answer', delta: 'es' })
    expect(state.messages.value).toMatchObject([
      { commandExecution: { status: 'inProgress', aggregatedOutput: 'preview' } }, { text: 'fixes' },
    ])
    state.stopRealtimeSync()
  })

  it('keeps streamed prefixes across newer snapshots and late empty started records', async () => {
    const { state, emit, snapshot } = startThreadStream()
    emit('item/started', { item: { id: 'reply', type: 'agentMessage', text: '', phase: 'commentary' } })
    emit('item/agentMessage/delta', { itemId: 'reply', delta: 'Hello' })
    const reply = state.messages.value[0]!
    gatewayMocks.getThreadDetail.mockResolvedValue(snapshot([{ ...reply, text: 'Hello world', messageType: 'agentMessage' }]))
    await state.loadMessages('thread-stream', { force: true })
    expect(state.messages.value[0]?.text).toBe('Hello world')
    emit('item/agentMessage/delta', { itemId: 'reply', delta: ' world' })
    expect(state.messages.value[0]?.text).toBe('Hello world')
    emit('item/started', { item: { id: 'reply', type: 'agentMessage', text: '', phase: 'commentary' } })
    emit('item/agentMessage/delta', { itemId: 'reply', delta: '!' })
    expect(state.messages.value[0]).toMatchObject({ text: 'Hello world!', phase: 'commentary' })
  })

  it('keeps command output relative to its delta stream after a newer snapshot', async () => {
    const { state, emit, snapshot } = startThreadStream()
    emit('item/started', { item: { id: 'cmd', type: 'commandExecution', command: 'cat', cwd: '/tmp' } })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'one' })
    const command = state.messages.value[0]!
    gatewayMocks.getThreadDetail.mockResolvedValue(snapshot([{
      ...command, commandExecution: { ...command.commandExecution!, aggregatedOutput: 'one two' },
    }]))
    await state.loadMessages('thread-stream', { force: true })
    expect(state.messages.value[0]?.commandExecution?.aggregatedOutput).toBe('one two')
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: ' two' })
    expect(state.messages.value[0]?.commandExecution?.aggregatedOutput).toBe('one two')
  })

  it('continues a command restored mid-turn through steering, stale pages and late starts', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const command: UiMessage = {
      id: 'cmd', role: 'system', text: 'cat', turnId: 'turn-stream', turnIndex: 0, messageType: 'commandExecution',
      commandExecution: { command: 'cat', cwd: '/tmp', status: 'inProgress', aggregatedOutput: 'previous', exitCode: null },
    }
    gatewayMocks.getThreadDetail.mockResolvedValue(snapshot([command]))
    await state.reloadThreadMessages('thread-stream')
    emit('item/agentMessage/delta', { itemId: 'comment', delta: 'Reading', phase: 'commentary' })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: ' new' })
    expect(state.messages.value[0]?.commandExecution?.aggregatedOutput).toBe('previous new')
    const item = { type: 'commandExecution', id: 'cmd', command: 'cat', cwd: '/tmp' }
    emit('item/started', { item })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: ' tail' })
    emit('item/completed', { item: { ...item, status: 'completed', exitCode: 0, outputDeferred: true } })
    emit('item/started', userItem('steer', 'Continue'))
    await state.reloadThreadMessages('thread-stream')
    emit('item/started', { item })
    emit('item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'stale' })
    expect(state.messages.value.map((message) => message.id)).toEqual(['cmd', 'comment', 'steer'])
    expect(state.messages.value[0]).toMatchObject({
      outputDeferred: true, commandExecution: { status: 'completed', aggregatedOutput: 'previous new tail' },
    })
    state.stopRealtimeSync()
  })

  it('retains snapshot output when a restored command completes with no further deltas', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const command: UiMessage = {
      id: 'restored', role: 'system', text: 'cat', turnId: 'turn-stream', turnIndex: 0, messageType: 'commandExecution',
      commandExecution: { command: 'cat', cwd: '/tmp', status: 'inProgress', aggregatedOutput: 'partial', exitCode: null },
    }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([command]))
    await state.reloadThreadMessages('thread-stream')
    emit('item/completed', { item: {
      id: command.id, type: 'commandExecution', command: 'cat', status: 'completed', outputDeferred: true,
    } })
    expect(state.messages.value[0]?.commandExecution).toMatchObject({ status: 'completed', aggregatedOutput: 'partial' })
    state.stopRealtimeSync()
  })

  it('keeps a bounded command tail through an omitted output in the completion event', () => {
    const { state, emit } = startThreadStream()
    const item = { id: 'cmd', type: 'commandExecution', command: 'run', cwd: '/tmp' }
    emit('item/started', { item })
    emit('item/commandExecution/outputDelta', { itemId: item.id, delta: 'x'.repeat(13_000) })
    expect(state.messages.value[0]?.outputPreviewOrigin).toBe('suffix')
    emit('item/commandExecution/outputDelta', { itemId: item.id, delta: ' tail' })
    emit('item/commandExecution/outputDelta', { itemId: item.id, delta: '', outputDeferred: true })
    emit('item/completed', { item: { ...item, status: 'completed', outputDeferred: true, aggregatedOutput: '' } })
    emit('item/completed', { item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done.' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    const command = state.messages.value[0]
    expect(command).toMatchObject({ outputDeferred: true, outputPreviewOrigin: 'suffix', commandExecution: { status: 'completed' } })
    expect(command?.commandExecution?.aggregatedOutput).toBe('x'.repeat(11_995) + ' tail')
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
  })

  it('keeps the real server 32-delta deferred repeated preview as a prefix through completion', () => {
    const { state, emit } = startThreadStream()
    const preview = new ToolNotificationPreview()
    const project = (method: string, params: Record<string, unknown>) => {
      const projected = preview.project({ method, params: { threadId: 'thread-stream', turnId: 'turn-stream', ...params } }, 'thread-stream')
      if (projected) emit(projected.method, projected.params as Record<string, unknown>)
      return projected
    }
    const item = { id: 'server-prefix', type: 'commandExecution', command: 'cat repeated.log', aggregatedOutput: null }
    project('item/started', { item })
    const row = 'repeated output row\n'
    for (let index = 0; index < 32; index++) project('item/commandExecution/outputDelta', { itemId: item.id, delta: row })
    const deferred = project('item/commandExecution/outputDelta', { itemId: item.id, delta: row })
    expect(deferred).toMatchObject({ params: { delta: '', outputDeferred: true } })
    expect(project('item/commandExecution/outputDelta', { itemId: item.id, delta: row })).toBeNull()
    expect(state.messages.value[0]).toMatchObject({
      outputDeferred: true, outputPreviewOrigin: 'prefix',
      commandExecution: { status: 'inProgress', aggregatedOutput: row.repeat(32) },
    })
    const completeOutput = row.repeat(1000)
    const completed = project('item/completed', { item: { ...item, status: 'completed', exitCode: 0, aggregatedOutput: completeOutput } })
    // The delta count and byte budgets are separate. Completion may supply
    // a longer initial preview using its remaining bytes, still a prefix.
    const completedPreview = (completed!.params as { item: { aggregatedOutput: string } }).item.aggregatedOutput
    expect(completedPreview.length).toBeGreaterThan(row.length * 32)
    expect(completedPreview.length).toBeLessThan(completeOutput.length)
    expect(completeOutput.startsWith(completedPreview)).toBe(true)
    expect(state.messages.value[0]).toMatchObject({
      outputDeferred: true, outputPreviewOrigin: 'prefix',
      commandExecution: { status: 'completed', aggregatedOutput: completedPreview },
    })
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each(['start', 'history'] as const)('carries a locally truncated early suffix into its delayed %s and completion', async source => {
    const { state, emit, snapshot } = startThreadStream()
    const item = { id: 'early-tail', type: 'commandExecution', command: 'cat log', aggregatedOutput: null }
    const full = 'original prefix\n' + 'x'.repeat(13_000) + ' unique end'
    emit('item/commandExecution/outputDelta', { itemId: item.id, delta: full })
    emit('item/commandExecution/outputDelta', { itemId: item.id, delta: '', outputDeferred: true })
    expect(state.messages.value).toHaveLength(0)
    if (source === 'start') emit('item/started', { item })
    else {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([{
        id: item.id, turnId: 'turn-stream', turnIndex: 0, role: 'system', messageType: 'commandExecution', text: item.command,
        commandExecution: { command: item.command, status: 'inProgress', aggregatedOutput: '', exitCode: null },
      }]))
      await state.loadMessages('thread-stream')
    }
    expect(state.messages.value[0]).toMatchObject({
      outputDeferred: true, outputPreviewOrigin: 'suffix', commandExecution: { aggregatedOutput: full.slice(-12_000) },
    })
    emit('item/completed', { item: { ...item, status: 'completed', outputDeferred: true } })
    expect(state.messages.value[0]).toMatchObject({
      outputPreviewOrigin: 'suffix', commandExecution: { status: 'completed', aggregatedOutput: full.slice(-12_000) },
    })
    state.stopRealtimeSync()
  })

  it('uses completion output provenance from the selected snapshot and accepts an equal-text prefix correction', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const item = { id: 'snapshot-origin', type: 'commandExecution', command: 'cat log' }
    emit('item/started', { item })
    emit('item/commandExecution/outputDelta', { itemId: item.id, delta: 'repeat\n' })
    const original = state.messages.value[0]!
    const output = 'repeat\n'.repeat(100)
    const saved: UiMessage = {
      ...original, outputDeferred: true, outputPreviewOrigin: 'suffix',
      commandExecution: { ...original.commandExecution!, aggregatedOutput: output },
    }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([saved]))
    await state.loadMessages('thread-stream', { force: true })
    emit('item/completed', { item: { ...item, status: 'completed', outputDeferred: true, aggregatedOutput: '' } })
    expect(state.messages.value[0]).toMatchObject({
      outputPreviewOrigin: 'suffix', commandExecution: { status: 'completed', aggregatedOutput: output },
    })
    const completed = state.messages.value[0]!
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([{ ...completed, outputPreviewOrigin: 'prefix' }], false))
    await state.loadMessages('thread-stream', { replace: true })
    expect(state.messages.value[0]).toMatchObject({ outputPreviewOrigin: 'prefix', commandExecution: { aggregatedOutput: output } })
    state.stopRealtimeSync()
  })

  it('keeps suffix provenance with retained stale-page text but replaces it when a complete item wins', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const item = { id: 'revised-origin', type: 'commandExecution', command: 'cat log' }
    emit('item/started', { item })
    const full = 'leading old content' + 'x'.repeat(13_000)
    emit('item/commandExecution/outputDelta', { itemId: item.id, delta: full })
    const command = state.messages.value[0]!
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([{
      ...command, outputPreviewOrigin: 'prefix',
      commandExecution: { ...command.commandExecution!, aggregatedOutput: 'x'.repeat(100) },
    }]))
    await state.loadMessages('thread-stream', { force: true })
    expect(state.messages.value[0]).toMatchObject({
      outputPreviewOrigin: 'suffix', commandExecution: { aggregatedOutput: full.slice(-12_000) },
    })
    emit('item/completed', { item: { ...item, status: 'completed', aggregatedOutput: 'x'.repeat(12_000), exitCode: 0 } })
    expect(state.messages.value[0]).toMatchObject({
      outputPreviewOrigin: 'prefix', commandExecution: { status: 'completed', aggregatedOutput: 'x'.repeat(12_000) },
    })
    state.stopRealtimeSync()
  })

  it('keeps the server deferred-output marker when the preview delta is empty', () => {
    const { state, emit } = startThreadStream()
    const item = { id: 'cmd-deferred-delta', type: 'commandExecution', command: 'cat huge.log', cwd: '/tmp' }
    emit('item/started', { item })
    emit('item/commandExecution/outputDelta', { itemId: item.id, delta: 'tail preview', outputDeferred: true })
    emit('item/commandExecution/outputDelta', { itemId: item.id, delta: '', outputDeferred: true })
    expect(state.messages.value[0]).toMatchObject({
      id: item.id,
      outputDeferred: true,
      outputPreviewOrigin: 'prefix',
      commandExecution: { aggregatedOutput: 'tail preview', status: 'inProgress' },
    })
    state.stopRealtimeSync()
  })

  it('replaces deferred live patches when just the content reference changes and clears the turn snapshot on undo', () => {
    const { state, emit } = startThreadStream()
    for (const diffRef of ['a'.repeat(64), 'b'.repeat(64)]) {
      const edit = { path: 'app.ts', diff: '', diffRef, addedLineCount: 300, removedLineCount: 1 }
      emit('item/fileChange/patchUpdated', { itemId: 'file', changes: [{ ...edit, kind: { type: 'update' } }] })
      emit('turn/diff/updated', { diff: '', fileChanges: [{ ...edit, operation: 'update' }] })
      expect(state.messages.value).toMatchObject([
        { messageType: 'fileChange', fileChanges: [edit] },
        { messageType: 'turnDiff', fileChanges: [edit] },
      ])
    }
    emit('turn/diff/updated', { diff: '' })
    expect(state.messages.value.at(-1)).toMatchObject({ messageType: 'turnDiff', fileChanges: [] })
    state.stopRealtimeSync()
  })

  it('ignores delayed replacements and clears of a settled turn diff but keeps an early next snapshot', () => {
    const { state, emit } = startThreadStream()
    const edit = (ref: string) => ({
      path: 'app.ts', operation: 'update', diff: '', diffRef: ref.repeat(64), addedLineCount: 300, removedLineCount: 1,
    })
    const diffs = () => state.messages.value.filter(message => message.messageType === 'turnDiff')
    emit('turn/diff/updated', { diff: '', fileChanges: [edit('a')] })
    emit('item/completed', { item: { type: 'agentMessage', id: 'final', phase: 'final_answer', text: 'Done.' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    emit('turn/diff/updated', { diff: '', fileChanges: [edit('b')] })
    expect(diffs()).toMatchObject([{ turnId: 'turn-stream', fileChanges: [edit('a')] }])
    emit('turn/diff/updated', { turnId: 'next', diff: '', fileChanges: [edit('c')] })
    emit('turn/started', { turnId: 'next', turn: { id: 'next' } })
    emit('turn/diff/updated', { diff: '' })
    expect(diffs()).toMatchObject([
      { turnId: 'turn-stream', fileChanges: [edit('a')] },
      { turnId: 'next', fileChanges: [edit('c')] },
    ])
    emit('turn/diff/updated', { turnId: 'next', diff: '' })
    expect(diffs().at(-1)?.fileChanges).toEqual([])
    state.stopRealtimeSync()
  })

  it('protects the previous turn diff if the next turn starts before the old completion', () => {
    const { state, emit } = startThreadStream()
    const diff = '--- a/app.ts\n+++ b/app.ts\n@@ -1 +1 @@\n-old\n+new\n'
    emit('turn/diff/updated', { diff })
    emit('turn/diff/updated', { turnId: 'next', diff: diff.replace('new', 'second') })
    emit('turn/started', { turnId: 'next', turn: { id: 'next' } })
    emit('turn/diff/updated', { diff: '' })
    expect(state.messages.value.filter(message => message.messageType === 'turnDiff')).toMatchObject([
      { turnId: 'turn-stream', fileChanges: [{ diff }] },
      { turnId: 'next', fileChanges: [{ diff: diff.replace('new', 'second') }] },
    ])
    state.stopRealtimeSync()
  })

  it('settles live plan, changes, diff and final reply with their turn context and one Worked row', async () => {
    const { state, emit, snapshot } = startThreadStream()
    emit('item/plan/delta', { itemId: 'plan-1', delta: '- [x] Edit app.ts' })
    emit('item/completed', { item: {
      id: 'file', type: 'fileChange', status: 'completed',
      changes: [{ path: 'app.ts', kind: { type: 'update' }, diff: '-old\n+new\n' }],
    } })
    emit('turn/diff/updated', { diff: '--- a/app.ts\n+++ b/app.ts\n@@ -1 +1 @@\n-old\n+new\n' })
    emit('item/completed', { item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done.' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' }, durationMs: 1500 })
    const messages = state.messages.value
    expect(messages.map((message) => message.messageType)).toEqual(['plan', 'fileChange', 'turnDiff', 'worked', 'agentMessage'])
    expect(messages[0]).toMatchObject({ turnId: 'turn-stream', turnIndex: 0, plan: { isStreaming: false } })
    expect(messages[2]).toMatchObject({ turnIndex: 0, fileChanges: [{ path: 'app.ts' }] })
    expect(messages[4]).toMatchObject({ turnId: 'turn-stream', turnIndex: 0, text: 'Done.' })
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([{ ...messages[0]!, id: 'plan-1' }, ...messages.slice(1)], false))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value.map((message) => message.messageType)).toEqual(messages.map((message) => message.messageType))
    state.stopRealtimeSync()
  })

  it('retains completed live content until history takes over and keeps Worked before the final', async () => {
    const { state, emit, snapshot } = startThreadStream()
    emit('item/completed', { item: { id: 'cmd', type: 'commandExecution', command: 'ls', status: 'completed', exitCode: 0 } })
    emit('item/completed', { item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done.' } })
    const live = state.messages.value.slice()
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' }, durationMs: 1500 })
    const ids = ['cmd', 'turn-summary:turn-stream', 'final']
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.messages.value.map((item) => item.id)).toEqual(ids)
    gatewayMocks.getThreadDetail.mockResolvedValue(snapshot([], false))
    await state.loadMessages('thread-stream', { force: true })
    expect(state.messages.value.map((item) => item.id)).toEqual(ids)
    const worked = state.messages.value[1]!
    gatewayMocks.getThreadDetail.mockResolvedValue(snapshot([live[0]!, worked, { ...live[1]!, messageType: 'agentMessage' }], false))
    await state.loadMessages('thread-stream', { force: true, silent: true })
    expect(state.messages.value.map((item) => item.id)).toEqual(ids)
  })

  it.each([
    { clock: 'Unix seconds on completion', timing: { startedAt: 1_798_000_000, completedAt: 1_798_000_043 }, expected: '43s' },
    { clock: 'Unix milliseconds across events', start: 1_798_000_000_000, timing: { completedAt: 1_798_000_043_000 }, expected: '43s' },
    { clock: 'ISO timestamps', timing: { startedAt: '2026-12-23T10:00:00Z', completedAt: '2026-12-23T10:00:43Z' }, expected: '43s' },
    { clock: 'explicit duration', timing: { startedAt: 1_798_000_000, completedAt: 1_798_000_043, durationMs: 5_000 }, expected: '5s' },
  ])('uses the server clock for Worked with $clock, independent of SSE delivery time', ({ start, timing, expected }) => {
    const { state, emit } = startThreadStream(start)
    emit('item/completed', { item: { id: 'cmd', type: 'commandExecution', command: 'ls', status: 'completed', exitCode: 0 } })
    emit('item/completed', { item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done.' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed', ...timing } })
    expect(state.messages.value.find((item) => item.messageType === 'worked')?.text).toBe('Worked for ' + expected)
    state.stopRealtimeSync()
  })

  it('shows You stopped when an interrupted turn already emitted a final-looking item', () => {
    const { state, emit } = startThreadStream()
    emit('item/completed', { item: { id: 'cmd', type: 'commandExecution', command: 'ls', status: 'completed', exitCode: 0 } })
    emit('item/completed', { item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Partial answer.' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'interrupted' } })
    expect(state.messages.value.map((item) => item.id)).toEqual(['cmd', 'final', 'turn-summary:turn-stream'])
    expect(state.messages.value.at(-1)).toMatchObject({
      text: 'You stopped', messageType: 'worked', turnId: 'turn-stream',
    })
    state.stopRealtimeSync()
  })

  it('uses the server-reported duration in the live stopped status', () => {
    const { state, emit } = startThreadStream()
    emit('item/completed', { item: { id: 'progress', type: 'agentMessage', phase: 'commentary', text: 'Checking.' } })
    emit('turn/completed', {
      turn: { id: 'turn-stream', status: 'interrupted', startedAt: 1_798_000_000, completedAt: 1_798_000_012, durationMs: 12_000 },
    })
    expect(state.messages.value.at(-1)).toMatchObject({
      id: 'turn-summary:turn-stream', text: 'You stopped after 12s', messageType: 'worked', turnId: 'turn-stream',
    })
    state.stopRealtimeSync()
  })

  it.each(['imageGeneration', 'imageView'] as const)('keeps one generated image call in place through steering, %s completion and stale history', async type => {
    const { state, emit, snapshot } = startThreadStream()
    const id = 'draw'
    const path = '/fixture/final image.png'
    const start = { type: 'imageGeneration', id, result: type === 'imageView' ? '/codex-local-image?path=preview.png' : '' }
    const result = type === 'imageView'
      ? { type, id, generatedImage: true, path }
      : { type, id, status: 'completed', savedPath: path, fileId: 'file-image' }
    emit('item/completed', { item: { id: 'before', type: 'agentMessage', phase: 'commentary', text: 'Drawing' } })
    emit('item/started', { item: start })
    expect(state.messages.value[1]?.toolCall).toMatchObject({ kind: 'generic', name: 'Image generation', status: 'inProgress' })
    emit('item/completed', userItem('steer', 'Continue'))
    const pending = state.messages.value.slice()
    const check = () => {
      expect(state.messages.value.map(message => message.id)).toEqual(['before', id, 'steer'])
      expect(state.messages.value[1]).toMatchObject({
        turnId: 'turn-stream', turnIndex: 0, messageType: 'imageView', generatedImage: true,
        images: ['/codex-local-image?path=%2Ffixture%2Ffinal%20image.png'],
        toolCall: { name: 'Image generation', status: 'completed' },
      })
    }
    emit('item/completed', { item: result })
    check()
    emit('item/completed', { item: result })
    emit('item/started', { item: start })
    check()
    for (const page of [pending, state.messages.value.slice(), pending]) {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(page))
      await state.reloadThreadMessages('thread-stream')
      check()
    }
    state.stopRealtimeSync()
  })

  it('keeps MCP image progress on its own row, replacing it in place before a steer through stale replay', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const item = { id: 'draw', type: 'mcpToolCall', server: 'art', tool: 'generate_image', status: 'inProgress' }
    const url = '/codex-local-image?path=%2Ffixture%2Fproof.png'
    emit('item/started', { item })
    emit('item/mcpToolCall/progress', { itemId: item.id, message: 'Rendering variations' })
    expect(state.messages.value[0]).toMatchObject({ messageType: 'imageGeneration', toolCall: { status: 'inProgress', progress: ['Rendering variations'] } })
    emit('item/completed', userItem('steer', 'Keep both.'))
    const pending = state.messages.value.slice()
    const completed = { ...item, status: 'completed' }
    emit('item/completed', { item: { ...completed, generatedImageUrls: [url], result: { content: [{ type: 'text', text: 'Variation A' }] } } })
    emit('item/mcpToolCall/progress', { itemId: item.id, message: 'Obsolete update' })
    emit('item/completed', { item: { ...completed, result: null, outputDeferred: true } })
    expect(state.selectedLiveOverlay.value?.activityDetails).toEqual([])
    for (const page of [pending, state.messages.value.slice(), pending]) {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(page))
      await state.reloadThreadMessages('thread-stream')
      expect(state.messages.value).toMatchObject([
        { id: 'draw', turnId: 'turn-stream', messageType: 'imageView', generatedImage: true, images: [url], toolCall: { status: 'completed', output: 'Variation A' } },
        { id: 'steer', role: 'user' },
      ])
      expect(JSON.stringify(state.messages.value)).not.toContain('Obsolete update')
    }
    state.stopRealtimeSync()
  })

  it('accepts a late dynamic generation only after successful turn completion and only for its own item', () => {
    const { state, emit } = startThreadStream()
    const item = { id: 'draw', type: 'dynamicToolCall', namespace: 'image_gen', tool: 'imagegen', status: 'inProgress' }
    const url = 'https://images.example.test/result.png'
    const result = { ...item, status: 'completed', success: true, contentItems: [{ type: 'inputImage', imageUrl: url }] }
    emit('item/started', { item })
    emit('item/completed', { item: { type: 'agentMessage', id: 'final', text: 'Done.', phase: 'final_answer' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    emit('item/completed', { item: { ...result, id: 'another' } })
    expect(state.messages.value).toMatchObject([{ messageType: 'imageGeneration', toolCall: { status: 'interrupted' } }, { id: 'final' }])
    emit('item/completed', { item: result })
    expect(state.messages.value).toMatchObject([
      { id: 'draw', messageType: 'imageView', generatedImage: true, images: [url] },
      { id: 'final' },
    ])
    expect(state.selectedThreadInProgress.value).toBe(false)
    state.stopRealtimeSync()
  })

  it.each(['interrupted', 'failed'])('keeps a generation %s when its tool completes twice before the turn ends', status => {
    const { state, emit } = startThreadStream()
    const item = { id: 'draw', type: 'dynamicToolCall', tool: 'generate_image' }
    emit('item/started', { item })
    emit('item/completed', { item: { ...item, status } })
    emit('item/completed', { item: { ...item, status: 'completed', generatedImageUrls: ['https://images.example.test/discarded.png'] } })
    expect(state.messages.value).toMatchObject([{ id: 'draw', messageType: 'imageGeneration', toolCall: { status } }])
    expect(state.messages.value[0]?.images).toBeUndefined()
    state.stopRealtimeSync()
  })

  it('keeps the delivered image when an older page only knew that its owning turn had finished', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const item = { id: 'draw', type: 'dynamicToolCall', tool: 'generate_image' }
    const url = 'https://images.example.test/proof.png'
    emit('item/started', { item })
    const [start] = state.messages.value
    emit('item/completed', { item: { ...item, status: 'completed', generatedImageUrls: [url] } })
    emit('item/completed', { item: { type: 'agentMessage', id: 'final', phase: 'final_answer', text: 'Done.' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([{ ...start, toolCall: { ...start.toolCall!, status: 'interrupted' } }], false))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value[0]).toMatchObject({ id: 'draw', generatedImage: true, images: [url] })
    state.stopRealtimeSync()
  })

  it('keeps a text-only tool completion through a stale in-progress snapshot', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const item = { id: 'draw', type: 'dynamicToolCall', tool: 'generate_image', status: 'inProgress' }
    emit('item/started', { item })
    const pending = state.messages.value.slice()
    emit('item/completed', { item: { ...item, status: 'completed', contentItems: [{ type: 'inputText', text: 'Saved to disk' }] } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(pending))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value).toMatchObject([{ id: 'draw', messageType: 'dynamicToolCall', toolCall: { status: 'completed', output: 'Saved to disk' } }])
    state.stopRealtimeSync()
  })

  it('preserves an image generation reference through incomplete replays until a saved image arrives', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const item = { type: 'imageGeneration', id: 'draw', status: 'completed' }
    emit('item/completed', { item: { ...item, fileId: 'opaque' } })
    const completed = state.messages.value[0]!
    expect(completed.generatedImageRef).toBe(true)
    expect(JSON.stringify(completed)).not.toContain('opaque')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot([{ ...completed, generatedImageRef: undefined }]))
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value[0]?.generatedImageRef).toBe(true)
    emit('item/completed', { item })
    expect(state.messages.value[0]?.generatedImageRef).toBe(true)
    emit('item/completed', { item: { ...item, savedPath: '/fixture/dot.png' } })
    expect(state.messages.value).toMatchObject([{
      id: 'draw', messageType: 'imageView', generatedImage: true, images: ['/codex-local-image?path=%2Ffixture%2Fdot.png'],
    }])
    expect(state.messages.value[0]?.generatedImageRef).toBeUndefined()
    state.stopRealtimeSync()
  })

  it('uses the containing turn for a deferred image generation reference', () => {
    const { state, emit } = startThreadStream()
    for (const turnId of ['other', 'turn-stream']) {
      const imageRef = { itemId: 'draw', index: 0, turnId, sourceKey: 'opaque' }
      emit('item/completed', { item: { id: 'draw', type: 'imageGeneration', status: 'completed', imageRef } })
      expect(state.messages.value[0]?.generatedImageRef).toBe(turnId === 'turn-stream' ? true : undefined)
      expect(JSON.stringify(state.messages.value)).not.toContain('opaque')
    }
    state.stopRealtimeSync()
  })

  it.each(['failed', 'interrupted'] as const)('shows image generation as %s without rendering a partial image as the result', status => {
    const { state, emit } = startThreadStream()
    const item = { type: 'imageGeneration', id: 'draw', result: 'data:image/png;base64,aGVsbG8=' }
    emit('item/started', { item })
    emit('item/completed', { item: { ...item, status, failure: status === 'failed' ? { type: 'usageLimitExceeded' } : null } })
    expect(state.messages.value).toMatchObject([{
      id: 'draw', messageType: 'imageGeneration', toolCall: { name: 'Image generation', status },
    }])
    expect(state.messages.value[0]?.images?.length ?? 0).toBe(0)
    expect(JSON.stringify(state.messages.value)).not.toContain(item.result)
    state.stopRealtimeSync()
  })

  it.each(['interrupted', 'failed'] as const)('keeps a truly %s image generation closed even after a late result', status => {
    const { state, emit } = startThreadStream()
    const item = { type: 'imageGeneration', id: 'draw' }
    emit('item/started', { item: { ...item, status: 'in_progress' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status } })
    emit('item/completed', { item: { ...item, status: 'completed', savedPath: '/fixture/stale.png' } })
    expect(state.messages.value[0]).toMatchObject({ id: 'draw', toolCall: { status } })
    expect(state.messages.value[0]?.images).toBeUndefined()
    state.stopRealtimeSync()
  })

  it('does not claim an image was generated when only the turn finished, but accepts the late result in place', () => {
    const { state, emit } = startThreadStream()
    emit('item/started', { item: { type: 'imageGeneration', id: 'draw', status: 'in_progress' } })
    emit('item/completed', { item: { id: 'final', type: 'agentMessage', phase: 'final_answer', text: 'Done.' } })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    emit('item/completed', { item: { type: 'imageGeneration', id: 'unknown', status: 'completed', fileId: 'another' } })
    emit('item/completed', { item: { type: 'imageGeneration', id: 'draw', status: 'completed', result: '' } })
    expect(state.messages.value).toMatchObject([{ id: 'draw', toolCall: { status: 'interrupted' } }, { id: 'final' }])
    expect(state.messages.value[0]?.images?.length ?? 0).toBe(0)
    emit('item/completed', { item: { type: 'imageGeneration', id: 'draw', status: 'completed', savedPath: '/fixture/final.png' } })
    expect(state.messages.value).toMatchObject([
      { id: 'draw', toolCall: { status: 'completed' }, generatedImage: true, images: ['/codex-local-image?path=%2Ffixture%2Ffinal.png'] },
      { id: 'final' },
    ])
    expect(state.selectedThreadInProgress.value).toBe(false)
    state.stopRealtimeSync()
  })

  it('does not let a late image result cross into a newer turn with the same item ID', () => {
    const { state, emit } = startThreadStream()
    const item = { type: 'imageGeneration', id: 'draw', status: 'in_progress' }
    emit('item/started', { item })
    emit('turn/completed', { turn: { id: 'turn-stream', status: 'completed' } })
    emit('turn/started', { turnId: 'next', turn: { id: 'next' } })
    emit('item/started', { turnId: 'next', item })
    emit('item/completed', { item: { ...item, status: 'completed', savedPath: '/fixture/stale.png' } })
    expect(state.messages.value).toMatchObject([
      { turnId: 'turn-stream', id: 'draw', toolCall: { status: 'interrupted' } },
      { turnId: 'next', id: 'draw', toolCall: { status: 'inProgress' } },
    ])
    state.stopRealtimeSync()
  })

  it('adds image turn context while preserving the distinction between viewed and generated images', () => {
    const { state, emit } = startThreadStream()
    emit('item/completed', { item: { id: 'viewed', type: 'imageView', path: '/tmp/viewed.png' } })
    emit('item/completed', { item: { id: 'generated-path', type: 'imageView', path: '/tmp/generated.png', generatedImage: true } })
    emit('item/completed', { item: { id: 'generated', type: 'imageGeneration', result: 'aGVsbG8=' } })
    expect(state.messages.value).toHaveLength(3)
    expect(state.messages.value[0]).toMatchObject({ turnId: 'turn-stream', turnIndex: 0, images: ['/codex-local-image?path=%2Ftmp%2Fviewed.png'] })
    expect(state.messages.value[0]?.generatedImage).not.toBe(true)
    expect(state.messages.value[1]).toMatchObject({ turnId: 'turn-stream', turnIndex: 0, generatedImage: true })
    expect(state.messages.value[2]).toMatchObject({ turnId: 'turn-stream', turnIndex: 0, generatedImage: true, images: ['data:image/png;base64,aGVsbG8='] })
  })

  it('syncs an unlisted subagent from its own lifecycle without reading a thread or changing the parent', () => {
    const { state, emit } = startThreadStream()
    const threadId = 'worker'
    emit('item/completed', { item: {
      type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', status: 'completed',
      receiverThreadIds: [threadId], model: 'gpt-5', prompt: 'Verify the change',
    } })
    const panel = () => subagentPanelRows(state.messages.value, state.selectedThreadId.value)
    const worker = () => panel().agents.get(threadId)
    expect(worker()?.status).toBe('working')
    emit('turn/started', { threadId, turn: { id: 'first' } })
    emit('thread/status/changed', { threadId, turnId: 'first', status: { type: 'active', activeFlags: ['waitingOnApproval'] } })
    expect(worker()?.status).toBe('waiting')
    emit('turn/completed', { threadId, turn: { id: 'first', status: 'completed' } })
    emit('thread/status/changed', { threadId, status: { type: 'notLoaded' } })
    expect(worker()).toMatchObject({ status: 'done', preview: 'Verify the change', model: 'gpt-5' })
    expect(panel().sections.map(section => section.label)).toEqual(['Completed'])
    emit('turn/started', { threadId, turn: { id: 'second' } })
    emit('turn/completed', { threadId, turn: { id: 'first', status: 'failed' } })
    expect(worker()?.status).toBe('working')
    emit('error', { threadId, turnId: 'second', message: 'Retrying', willRetry: true })
    expect(worker()?.status).toBe('working')
    emit('error', { threadId, turnId: 'second', message: 'Failed' })
    expect(worker()?.status).toBe('failed')
    emit('turn/started', { threadId, turn: { id: 'third' } })
    emit('turn/completed', { threadId, turn: { id: 'third', status: 'interrupted' } })
    emit('turn/completed', { threadId, turn: { id: 'first', status: 'completed' } })
    emit('thread/status/changed', { threadId, turnId: 'first', status: { type: 'active' } })
    expect(worker()?.status).toBe('interrupted')
    expect(state.selectedThreadId.value).toBe('thread-stream')
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('orders second-precision subagent turns with status events and ignores replayed parent actions', () => {
    const { state, emit, notify } = startThreadStream()
    const threadId = 'worker'
    const status = () => subagentPanelRows(state.messages.value, 'thread-stream').agents.get(threadId)?.status
    const item = {
      type: 'collabAgentToolCall', id: 'wait', tool: 'wait', status: 'completed', receiverThreadIds: [threadId],
      agentsStates: { worker: { status: 'running' } },
    }
    const startedAt = Date.parse('2026-12-23T10:00:00Z') / 1000
    const send = (method: string, params: Record<string, unknown>, ms: number) => notify({
      method, params: { threadId, ...params }, atIso: new Date(startedAt * 1000 + ms).toISOString(),
    })
    emit('item/completed', { item })
    send('turn/started', { turn: { id: 'first', startedAt } }, 50)
    send('thread/status/changed', { status: { type: 'active', activeFlags: ['waitingOnUserInput'] } }, 150)
    expect(status()).toBe('waiting')
    send('turn/completed', { turn: { id: 'first', status: 'completed', completedAt: startedAt } }, 200)
    expect(status()).toBe('done')
    emit('item/completed', { item })
    expect(status()).toBe('done')
    emit('item/completed', { item: { ...item, agentsStates: { worker: { status: 'interrupted' } } } })
    expect(status()).toBe('interrupted')
    send('turn/started', { turn: { id: 'second', startedAt } }, 300)
    send('error', { turnId: 'second', message: 'Failed' }, 350)
    expect(status()).toBe('failed')
    send('turn/started', { turn: { id: 'third', startedAt } }, 400)
    expect(status()).toBe('working')
    state.stopRealtimeSync()
  })

  it('keeps the latest subagent outcome when a list refresh removes background thread state', async () => {
    const { state, emit } = startThreadStream()
    const threadId = 'worker'
    const status = () => subagentPanelRows(state.messages.value, 'thread-stream').agents.get(threadId)?.status
    setupRefreshMocks([{ projectName: 'project', threads: [thread('thread-stream', '/tmp/project')] }])
    emit('item/completed', { item: {
      type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', status: 'completed', receiverThreadIds: [threadId],
    } })
    emit('turn/started', { threadId, turn: { id: 'active' } })
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    emit('turn/completed', { threadId, turn: { id: 'old', status: 'failed' } })
    expect(status()).toBe('working')
    emit('turn/completed', { threadId, turn: { id: 'active', status: 'completed' } })
    expect(status()).toBe('done')
    emit('item/completed', { item: {
      type: 'collabAgentToolCall', id: 'close', tool: 'closeAgent', status: 'completed',
      receiverThreadIds: [threadId], agentsStates: { worker: { status: 'notFound' } },
    } })
    expect(status()).toBe('done')
    state.stopRealtimeSync()
  })

  it('accepts subagent completion after an intermediate parent wait without reviving a settled turn', () => {
    const { state, emit } = startThreadStream()
    const threadId = 'worker'
    const action = { type: 'collabAgentToolCall', status: 'completed', receiverThreadIds: [threadId] }
    const status = () => subagentPanelRows(state.messages.value, 'thread-stream').agents.get(threadId)?.status
    emit('item/completed', { item: { ...action, id: 'spawn', tool: 'spawnAgent' } })
    emit('turn/started', { threadId, turn: { id: 'job' } })
    emit('item/completed', { item: { ...action, id: 'wait', tool: 'wait', agentsStates: { worker: { status: 'running' } } } })
    emit('turn/completed', { threadId, turn: { id: 'job', status: 'completed' } })
    expect(status()).toBe('done')
    emit('item/completed', { item: { ...action, id: 'resume', tool: 'resumeAgent' } })
    emit('turn/completed', { threadId, turn: { id: 'job', status: 'completed' } })
    expect(status()).toBe('working')
    state.stopRealtimeSync()
  })

  it('keeps a child turn terminal outcome against late running and conflicting terminal echoes, then accepts the next turn', () => {
    const { state, emit, notify } = startThreadStream()
    const threadId = 'worker'
    const status = () => subagentPanelRows(state.messages.value, 'thread-stream').agents.get(threadId)?.status
    const renderedStatus = () => state.messages.value.find(message => message.toolCall?.kind === 'collab')
      ?.toolCall?.turnSubagentStatuses?.[threadId]
    const base = Date.parse('2026-12-23T10:00:00.000Z')
    const send = (method: string, params: Record<string, unknown>, offset: number) => notify({
      method,
      params: { threadId, ...params },
      atIso: new Date(base + offset).toISOString(),
    })

    emit('item/completed', { item: {
      type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', status: 'completed', receiverThreadIds: [threadId],
    } })
    send('turn/started', { turn: { id: 'child-one', startedAt: base / 1000 } }, 0)
    send('turn/completed', { turn: { id: 'child-one', status: 'completed', completedAt: (base + 1000) / 1000 } }, 1000)
    expect(status()).toBe('done')
    expect(renderedStatus()).toBe('done')

    // Handoffs can replay a delayed start or stale runtime status after the
    // child turn has already emitted its authoritative completion.
    send('turn/started', { turn: { id: 'child-one', startedAt: base / 1000 } }, 2000)
    send('thread/status/changed', { turnId: 'child-one', status: { type: 'active' } }, 3000)
    send('turn/completed', { turn: { id: 'child-one', status: 'interrupted', completedAt: (base + 4000) / 1000 } }, 4000)
    expect(status()).toBe('done')
    expect(renderedStatus()).toBe('done')

    // A genuinely new child turn owns a new outcome, so the old terminal
    // result must not prevent the child from running and later being stopped.
    send('turn/started', { turn: { id: 'child-two', startedAt: (base + 5000) / 1000 } }, 5000)
    expect(status()).toBe('working')
    expect(renderedStatus()).toBe('working')
    send('turn/completed', { turn: { id: 'child-two', status: 'interrupted', completedAt: (base + 6000) / 1000 } }, 6000)
    expect(status()).toBe('interrupted')
    expect(renderedStatus()).toBe('interrupted')
    state.stopRealtimeSync()
  })

  it('keeps a known subagent current when it finishes while another thread is open', () => {
    const { state, emit } = startThreadStream()
    const threadId = 'worker'
    const status = () => subagentPanelRows(state.messages.value, 'thread-stream').agents.get(threadId)?.status
    emit('item/completed', { item: {
      type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', status: 'completed', receiverThreadIds: [threadId],
    } })
    emit('turn/started', { threadId, turn: { id: 'active' } })
    expect(status()).toBe('working')
    state.primeSelectedThread('another-thread')
    emit('turn/completed', { threadId, turn: { id: 'active', status: 'completed' } })
    expect(state.messages.value).toEqual([])
    state.primeSelectedThread('thread-stream')
    expect(status()).toBe('done')
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('uses a timed subagent detail that loaded before its parent without overriding a later action', async () => {
    const { state, emit } = startThreadStream()
    const threadId = 'worker'
    const now = Date.parse('2026-12-23T10:00:00Z')
    const status = () => subagentPanelRows(state.messages.value, 'thread-stream').agents.get(threadId)?.status
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, runtimeStatus: 'ready',
      turnIndexByTurnId: { child: 0 },
      turnTimingById: { child: { startedAt: now / 1000 - 3, completedAt: now / 1000 - 1, status: 'completed' } },
    })
    await state.inspectAgent(threadId)
    await state.inspectAgent('')
    emit('item/completed', { item: {
      id: 'started', type: 'subAgentActivity', agentThreadId: threadId, agentPath: '/root/worker',
      kind: 'started', startedAtMs: now - 3000,
    } })
    expect(status()).toBe('done')
    emit('item/completed', { item: {
      id: 'resume', type: 'collabAgentToolCall', tool: 'resumeAgent', status: 'completed', receiverThreadIds: [threadId],
    } })
    expect(status()).toBe('working')
    state.stopRealtimeSync()
  })

  it('updates only the latest subagent summary and respects a newer parent outcome or resume', () => {
    const { state, emit } = startThreadStream()
    const threadId = 'worker'
    const action = { type: 'collabAgentToolCall', status: 'completed', receiverThreadIds: [threadId] }
    const statuses = () => state.messages.value.flatMap(message => message.toolCall?.turnSubagentStatuses?.worker ?? [])
    emit('item/completed', { item: { ...action, id: 'spawn', tool: 'spawnAgent' } })
    emit('item/completed', { item: { id: 'break', type: 'agentMessage', phase: 'commentary', text: 'Still checking' } })
    emit('item/completed', { item: { ...action, id: 'send', tool: 'sendInput' } })
    emit('turn/completed', { threadId, turn: { id: 'first', status: 'completed' } })
    expect(statuses()).toEqual(['working', 'done'])
    emit('item/completed', { item: { ...action, id: 'wait', tool: 'wait', agentsStates: { worker: { status: 'errored' } } } })
    expect(statuses()).toEqual(['working', 'failed'])
    emit('item/completed', { item: { ...action, id: 'resume', tool: 'resumeAgent' } })
    emit('turn/completed', { threadId, turn: { id: 'first', status: 'completed' } })
    expect(statuses()).toEqual(['working', 'working'])
    emit('turn/completed', { threadId, turn: { id: 'second', status: 'completed' } })
    expect(statuses()).toEqual(['working', 'done'])
    state.stopRealtimeSync()
  })

  it('ignores stale or ambiguous subagent state and uses dated child history after inspection', async () => {
    const { state, emit } = startThreadStream()
    const threadId = 'worker'
    const time = Date.parse('2026-12-23T10:00:00Z') / 1000
    const status = () => subagentPanelRows(state.messages.value, 'thread-stream').agents.get(threadId)?.status
    emit('item/completed', { item: {
      id: 'job', type: 'subAgentActivity', agentThreadId: threadId, agentPath: '/root/worker', kind: 'completed',
      startedAtMs: (time - 10) * 1000, completedAtMs: (time - 5) * 1000,
    } })
    emit('turn/started', { threadId, turn: { id: 'old', startedAt: time - 9 } })
    emit('turn/completed', { threadId, turn: { id: 'old', completedAt: time - 7, status: 'failed' } })
    emit('turn/completed', { threadId, turn: { id: 'unknown', status: 'unknown' } })
    expect(status()).toBe('done')
    const inspect = async (runtimeStatus: string, completedAt: number | null) => {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce({
        messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, runtimeStatus,
        turnIndexByTurnId: { failed: 1, earlier: 0 },
        turnTimingById: {
          failed: { startedAt: time - 3, completedAt, status: 'failed' },
          earlier: { startedAt: time - 20, completedAt: time - 10, status: 'completed' },
        },
      })
      await state.inspectAgent(threadId)
      await state.inspectAgent('')
    }
    await inspect('error', null)
    await inspect('notLoaded', time - 1)
    expect(status()).toBe('done')
    await inspect('error', time - 1)
    expect(status()).toBe('failed')
    emit('turn/started', { threadId, turn: { id: 'new', startedAt: time } })
    expect(status()).toBe('working')
    await inspect('error', time - 1)
    expect(status()).toBe('working')
    state.stopRealtimeSync()
  })

  it('keeps child completion across old pages but accepts a later resume and explicit replacement', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const action = { type: 'collabAgentToolCall', status: 'completed', receiverThreadIds: ['child'], agentsStates: {} }
    const read = async (messages: UiMessage[], replace = false) => {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot(messages))
      await state.loadMessages('thread-stream', { force: true, replace })
    }
    emit('item/completed', { item: { ...action, id: 'spawn', tool: 'spawnAgent' } })
    const stale = state.messages.value.slice()
    await read(stale)
    emit('item/completed', { item: { id: 'job', type: 'subAgentActivity', kind: 'completed', agentThreadId: 'child', agentPath: '/root/child' } })
    const finished = state.messages.value.slice()
    for (const page of [finished, stale]) {
      await read(page)
      expect(state.messages.value[0]?.toolCall?.collabEvents?.map(event => event.id)).toEqual(['spawn', 'job'])
      expect(state.messages.value[0]?.toolCall?.turnSubagentStatuses?.child).toBe('done')
    }
    emit('item/completed', { item: { ...action, id: 'resume', tool: 'resumeAgent' } })
    await read(state.messages.value.slice())
    expect(state.messages.value[0]?.toolCall?.turnSubagentStatuses?.child).toBe('working')
    await read(stale, true)
    expect(state.messages.value[0]?.toolCall?.collabEvents?.map(event => event.id)).toEqual(['spawn'])
    state.stopRealtimeSync()
  })

  it('updates nested collaboration events without duplicating or dropping sibling actions', async () => {
    const { state, emit, snapshot } = startThreadStream()
    const action = { type: 'collabAgentToolCall', tool: 'spawnAgent', status: 'completed', receiverThreadIds: ['agent-a'], agentsStates: { 'agent-a': { status: 'running' } } }
    emit('item/completed', { item: { ...action, id: 'spawn' } })
    emit('item/completed', { item: { ...action, id: 'message', tool: 'sendMessage', prompt: 'Keep going.' } })
    const grouped = state.messages.value.slice()
    expect(grouped).toHaveLength(1)
    gatewayMocks.getThreadDetail.mockResolvedValue(snapshot(grouped))
    await state.loadMessages('thread-stream', { force: true })
    emit('item/completed', { item: { ...action, id: 'message', tool: 'sendMessage', prompt: 'Keep going.', agentsStates: { 'agent-a': { status: 'completed' } } } })
    await state.reloadThreadMessages('thread-stream')
    expect(state.messages.value).toHaveLength(1)
    expect(state.messages.value[0]?.toolCall?.collabEvents?.map((event) => event.id)).toEqual(['spawn', 'message'])
    expect(state.messages.value[0]?.toolCall?.turnSubagentStatuses?.['agent-a']).toBe('done')
  })
})

describe('batched realtime deltas', () => {
  it('coalesces same-item deltas per frame and keeps command and summary keys separate', () => {
    installTestWindow()
    let callback: ((notification: { method: string; params: unknown; atIso: string }) => void) | undefined
    let nextFrame = 0
    const frames = new Map<number, FrameRequestCallback>()
    const requestAnimationFrame = vi.fn((frame: FrameRequestCallback) => {
      const id = ++nextFrame
      frames.set(id, frame)
      return id
    })
    const cancelAnimationFrame = vi.fn((id: number) => {
      frames.delete(id)
    })
    vi.stubGlobal('window', {
      ...window,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      requestAnimationFrame,
      cancelAnimationFrame,
    })
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((listener) => {
      callback = listener
      return vi.fn()
    })
    const state = useDesktopState()
    state.primeSelectedThread('thread-batch')
    state.startRealtimeSync()
    const emit = (method: string, params: Record<string, unknown> = {}) => callback?.({
      method,
      params: { threadId: 'thread-batch', turnId: 'turn-batch', ...params },
      atIso: '2026-12-25T00:00:00.000Z',
    })

    emit('turn/started', { turn: { id: 'turn-batch' } })
    emit('item/started', { item: { id: 'reply', type: 'agentMessage', text: '', phase: 'final_answer' } })
    emit('item/started', { item: { id: 'command', type: 'commandExecution', command: 'echo', cwd: '/tmp' } })
    emit('item/started', { item: { id: 'reason', type: 'reasoning' } })
    emit('item/reasoning/summaryTextDelta', { itemId: 'reason', summaryIndex: 0, delta: 'first' })
    emit('item/reasoning/summaryTextDelta', { itemId: 'reason', summaryIndex: 0, delta: ' part' })
    emit('item/reasoning/summaryTextDelta', { itemId: 'reason', summaryIndex: 1, delta: 'second' })

    expect(state.messages.value.find((message) => message.id === 'reply')?.text).toBe('')
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
    for (const [id, callback] of [...frames]) {
      frames.delete(id)
      callback(0)
    }
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('second')

    emit('item/agentMessage/delta', { itemId: 'reply', delta: 'one' })
    emit('item/agentMessage/delta', { itemId: 'reply', delta: ' two' })
    emit('item/commandExecution/outputDelta', { itemId: 'command', delta: 'A' })
    emit('item/commandExecution/outputDelta', { itemId: 'command', delta: 'B' })
    emit('item/commandExecution/outputDelta', { itemId: 'command', delta: '', outputDeferred: true })
    for (const [id, callback] of [...frames]) {
      frames.delete(id)
      callback(0)
    }
    expect(state.messages.value.find((message) => message.id === 'reply')?.text).toBe('one two')
    expect(state.messages.value.find((message) => message.id === 'command')).toMatchObject({
      outputDeferred: true,
      commandExecution: { aggregatedOutput: 'AB' },
    })

    state.stopRealtimeSync()
  })

  it('flushes before switching and drops a queued frame on stop', () => {
    installTestWindow()
    let callback: ((notification: { method: string; params: unknown; atIso: string }) => void) | undefined
    let frame: FrameRequestCallback | undefined
    const requestAnimationFrame = vi.fn((next: FrameRequestCallback) => {
      frame = next
      return 1
    })
    const cancelAnimationFrame = vi.fn(() => { frame = undefined })
    vi.stubGlobal('window', {
      ...window,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      requestAnimationFrame,
      cancelAnimationFrame,
    })
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((listener) => {
      callback = listener
      return vi.fn()
    })
    const state = useDesktopState()
    state.primeSelectedThread('thread-batch')
    state.startRealtimeSync()
    const emit = (method: string, params: Record<string, unknown> = {}) => callback?.({
      method,
      params: { threadId: 'thread-batch', turnId: 'turn-batch', ...params },
      atIso: '2026-12-25T00:00:00.000Z',
    })
    emit('turn/started', { turn: { id: 'turn-batch' } })
    emit('item/started', { item: { id: 'reply', type: 'agentMessage', text: '' } })
    emit('item/agentMessage/delta', { itemId: 'reply', delta: 'flush me' })
    state.primeSelectedThread('other-thread')
    state.primeSelectedThread('thread-batch')
    expect(state.messages.value.find((message) => message.id === 'reply')?.text).toBe('flush me')

    state.primeSelectedThread('thread-batch')
    emit('item/agentMessage/delta', { itemId: 'reply', delta: 'drop me' })
    state.stopRealtimeSync()
    frame?.(0)
    expect(state.messages.value).toEqual([])
  })
})

describe('unknown realtime items', () => {
  it('replaces an unknown started item with its completed raw payload', () => {
    installTestWindow()
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })
    const state = useDesktopState()
    state.primeSelectedThread('thread-future')
    state.startRealtimeSync()

    for (const status of ['inProgress', 'completed']) {
      emitNotification({
        method: status === 'completed' ? 'item/completed' : 'item/started',
        params: {
          threadId: 'thread-future',
          turnId: 'turn-future',
          item: { id: 'future-1', type: 'futureTool', status, output: { detail: status } },
        },
        atIso: '2026-12-17T10:00:00.000Z',
      })
    }

    expect(state.messages.value).toEqual([expect.objectContaining({
      id: 'future-1',
      messageType: 'futureTool',
      isUnhandled: true,
      turnId: 'turn-future',
    })])
    expect(JSON.parse(state.messages.value[0]?.rawPayload ?? '{}')).toMatchObject({ status: 'completed', output: { detail: 'completed' } })
  })
})

function modelOption(
  id: string,
  options: Partial<Omit<UiModelOption, 'id'>> = {},
): UiModelOption {
  const reasoningEfforts = options.reasoningEfforts ?? ['low', 'medium', 'high', 'xhigh']
  return {
    id,
    label: options.label ?? id,
    source: options.source ?? 'codex',
    isHidden: options.isHidden ?? false,
    isSelectable: options.isSelectable ?? true,
    supportsFastMode: options.supportsFastMode,
    reasoningEfforts,
    defaultReasoningEffort: options.defaultReasoningEffort ?? (reasoningEfforts.includes('medium' as ReasoningEffort) ? 'medium' : reasoningEfforts[0]),
  }
}

function installTestWindow(initialStorage: Record<string, string> = {}) {
  const store = new Map(Object.entries(initialStorage))
  vi.stubGlobal('window', {
    localStorage: {
      getItem: vi.fn((key: string) => store.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        store.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        store.delete(key)
      }),
    },
    setTimeout: vi.fn(),
    clearTimeout: vi.fn(),
  })
}

function setupRefreshMocks(groups: UiProjectGroup[]): void {
  gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups, nextCursor: null })
  gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
  gatewayMocks.getSkillsList.mockResolvedValue([])
  gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
  gatewayMocks.getCurrentModelConfig.mockResolvedValue({
    model: 'gpt-5.4',
    providerId: 'codex',
    reasoningEffort: 'medium',
    speedMode: 'standard',
  })
  gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
    options: [modelOption('gpt-5.4')],
    configText: '{\n  "models": [],\n  "order": []\n}\n',
    configPath: '/tmp/codes-model-catalog.json',
    configError: '',
  })
  gatewayMocks.getAvailableModelIds.mockResolvedValue(['gpt-5.4'])
}

function uiMessage(overrides: Partial<UiMessage> & Pick<UiMessage, 'id' | 'role' | 'text'>): UiMessage {
  return {
    messageType: overrides.role === 'user' ? 'userMessage' : 'agentMessage',
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  gatewayMocks.isStepModelSwitchingEnabled.mockResolvedValue(true)
  gatewayMocks.getThreadQueueState.mockResolvedValue({})
  gatewayMocks.getThreadTitleCache.mockResolvedValue({ titles: {} })
  gatewayMocks.getWorkspaceRootsState.mockRejectedValue(new Error('no workspace roots state'))
  gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
    options: [modelOption('gpt-5.4')],
    configText: '{\n  "models": [],\n  "order": []\n}\n',
    configPath: '/tmp/codes-model-catalog.json',
    configError: '',
  })
  gatewayMocks.saveModelCatalogConfig.mockResolvedValue({
    options: [modelOption('gpt-5.4')],
    configText: '{\n  "models": [],\n  "order": []\n}\n',
    configPath: '/tmp/codes-model-catalog.json',
    configError: '',
  })
  gatewayMocks.restartCodexCli.mockResolvedValue(undefined)
  gatewayMocks.addQueuedThreadMessage.mockResolvedValue(undefined)
  gatewayMocks.reorderQueuedThreadMessage.mockResolvedValue(undefined)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function installRealtimeWindow(initialStorage: Record<string, string> = {}) {
  vi.useFakeTimers()
  installTestWindow(initialStorage)
  vi.stubGlobal('window', { ...window, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout })
  let notify!: (event: { method: string; params: object }) => void
  const stop = vi.fn()
  gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => {
    notify = callback
    return stop
  })
  gatewayMocks.getPendingServerRequests.mockResolvedValue([])
  return { emit: (method: string, params: object) => notify({ method, params }), stop }
}

describe('context compaction', () => {
  const threadId = 'compact-chat'
  const turnId = 'compact-turn'
  const item = { id: 'compact-item', type: 'contextCompaction', startedAtMs: 1_798_208_755_300, completedAtMs: null }
  const running = { messages: [], inProgress: true, activeTurnId: turnId, activeTurnCompactionId: item.id,
    hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 1 } }
  function open() {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    function started() {
      emit('thread/status/changed', { threadId, status: { type: 'active', activeFlags: [] } })
      emit('turn/started', { threadId, turn: { id: turnId, status: 'inProgress', items: [] } })
      emit('item/started', { threadId, turnId, item })
    }
    return { state, emit, started }
  }

  it('updates the selected model before compacting a loaded thread and reuses the acknowledged settings', async () => {
    installTestWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/tmp/project')] }])
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({ options: [modelOption('gpt-5.4'), modelOption('new-model')] })
    gatewayMocks.getThreadDetail.mockResolvedValue({ messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false,
      turnIndexByTurnId: {}, context: { model: 'gpt-5.4', effort: 'medium', cwd: '/tmp/project', parentThreadId: '', agentNickname: '' } })
    gatewayMocks.updateThreadRunSettings.mockResolvedValue(undefined)
    gatewayMocks.compactThread.mockResolvedValue(undefined)
    const state = useDesktopState()
    await state.refreshAll({ awaitAncillaryRefreshes: true })
    state.setSelectedModelId('new-model')
    await state.compactSelectedThread()
    expect(gatewayMocks.updateThreadRunSettings).toHaveBeenCalledExactlyOnceWith(threadId, {
      modelId: 'new-model', reasoningEffort: 'medium', collaborationMode: 'default',
    })
    expect(gatewayMocks.compactThread).toHaveBeenCalledExactlyOnceWith(threadId)
    await state.compactSelectedThread()
    expect(gatewayMocks.updateThreadRunSettings).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.compactThread).toHaveBeenCalledTimes(1)
  })

  it('does not compact when applying the selected model settings fails', async () => {
    installTestWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/tmp/project')] }])
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({ options: [modelOption('gpt-5.4'), modelOption('new-model')] })
    gatewayMocks.getThreadDetail.mockResolvedValue({ messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false,
      turnIndexByTurnId: {}, context: { model: 'gpt-5.4', effort: 'medium', cwd: '/tmp/project', parentThreadId: '', agentNickname: '' } })
    gatewayMocks.updateThreadRunSettings.mockRejectedValueOnce(new Error('settings unavailable'))
    const state = useDesktopState()
    await state.refreshAll({ awaitAncillaryRefreshes: true })
    state.setSelectedModelId('new-model')
    await state.compactSelectedThread()
    expect(gatewayMocks.compactThread).not.toHaveBeenCalled()
    expect(state.selectedThreadCompactionPending.value).toBe(false)
  })

  it('keeps /compact pending through a cold resume and the empty start ACK, then renders just one confirmed result', async () => {
    const { state, emit, started } = open()
    gatewayMocks.resumeThread.mockImplementationOnce(async () => {
      emit('thread/status/changed', { threadId, status: { type: 'idle' } })
      return { historyExcluded: true, inProgress: false }
    })
    gatewayMocks.compactThread.mockResolvedValueOnce(undefined)
    const start = state.compactSelectedThread()
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedThreadCompactionPending.value).toBe(true)
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Compacting context')
    await state.compactSelectedThread()
    await start
    await state.interruptSelectedThreadTurn()
    expect(gatewayMocks.interruptThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(gatewayMocks.compactThread).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Compacting context')
    started()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    expect(state.selectedThreadCompactionPending.value).toBe(false)
    expect(state.selectedLiveOverlay.value).toMatchObject({ turnId, activityLabel: 'Compacting context' })
    expect(state.messages.value).toEqual([])
    const usage = { totalTokens: 5661, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }
    emit('thread/tokenUsage/updated', { threadId, turnId, tokenUsage: { last: usage, total: usage, modelContextWindow: 258400 } })
    const completed = { ...item, completedAtMs: item.startedAtMs + 10_000 }
    emit('item/completed', { threadId, turnId, item: completed })
    emit('item/started', { threadId, turnId, item })
    expect(state.selectedLiveOverlay.value?.activityLabel).not.toBe('Compacting context')
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items: [] } })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    expect(state.selectedThreadTokenUsage.value?.currentContextTokens).toBe(5661)
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(state.messages.value).toMatchObject([{ id: item.id, messageType: 'contextCompaction', toolCall: { status: 'completed' } }])
    state.stopRealtimeSync()
  })

  it('recovers the context meter once when the usage event is missing after a confirmed compaction', async () => {
    const { state, emit, started } = open()
    const usage = (totalTokens: number) => {
      const last = { totalTokens, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 }
      return { last, total: last, modelContextWindow: 258400 }
    }
    emit('thread/tokenUsage/updated', { threadId, turnId: 'old-turn', tokenUsage: usage(80000) })
    gatewayMocks.resumeThread.mockResolvedValueOnce({ historyExcluded: true, inProgress: false })
    await state.compactSelectedThread()
    started()
    emit('item/completed', { threadId, turnId, item: { ...item, completedAtMs: item.startedAtMs + 10_000 } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [...state.messages.value], tokenUsage: usage(3000), inProgress: false, activeTurnId: '',
      hasMoreOlder: false, turnIndexByTurnId: { [turnId]: 1 },
    })
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed', items: [] } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(state.selectedThreadTokenUsage.value?.currentContextTokens).toBe(3000)
    expect(state.messages.value).toMatchObject([{ id: item.id, messageType: 'contextCompaction' }])
    state.stopRealtimeSync()
  })

  it.each(['failed', 'interrupted'])('does not claim success for a %s manual compaction', async (status) => {
    const { state, emit, started } = open()
    gatewayMocks.resumeThread.mockResolvedValueOnce({ historyExcluded: true, inProgress: false })
    await state.compactSelectedThread()
    started()
    const error = status === 'failed' ? { message: 'Compaction rejected', codexErrorInfo: 'other' } : null
    if (error) {
      emit('thread/status/changed', { threadId, status: { type: 'systemError' } })
      emit('error', { threadId, turnId, error, willRetry: false })
    } else {
      await state.interruptSelectedThreadTurn()
      expect(gatewayMocks.interruptThreadTurn).toHaveBeenCalledExactlyOnceWith(threadId, turnId)
      emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    }
    emit('turn/completed', { threadId, turn: { id: turnId, status, error, items: [] } })
    expect(state.messages.value.some((message) => message.messageType === 'contextCompaction')).toBe(false)
    expect(state.messages.value.filter((message) => message.messageType === 'turnError')).toHaveLength(error ? 1 : 0)
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedManualInterruptedTurnId.value).toBe('')
    state.stopRealtimeSync()
  })

  it('restores the status from an active page and keeps retries and sibling activity scoped to the right turn', async () => {
    const { state, emit } = open()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(running)
    await state.loadMessages(threadId)
    expect(state.selectedLiveOverlay.value).toMatchObject({ turnId, activityLabel: 'Compacting context' })
    expect(state.messages.value).toEqual([])
    emit('error', { threadId, turnId, error: { message: 'Retrying' }, willRetry: true })
    expect(state.selectedLiveOverlay.value?.error?.willRetry).toBe(true)
    emit('turn/completed', { threadId: 'other', turn: { id: 'other', status: 'completed' } })
    emit('item/started', { threadId, turnId, item })
    expect(state.selectedLiveOverlay.value).toMatchObject({ activityLabel: 'Compacting context', errorText: '' })
    emit('error', { threadId, turnId, error: { message: 'Compaction failed' }, willRetry: false })
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(state.selectedThreadInProgress.value).toBe(false)
    state.stopRealtimeSync()
  })

  it('clears a rejected start and surfaces writer conflicts separately from RPC errors', async () => {
    const { state } = open()
    gatewayMocks.resumeThread.mockResolvedValueOnce({ historyExcluded: true, inProgress: false })
    gatewayMocks.compactThread.mockRejectedValueOnce(new Error('Start declined'))
    await state.compactSelectedThread()
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Start declined')
    gatewayMocks.compactThread.mockRejectedValueOnce(new Error('thread compact-chat already has an active writer'))
    await state.compactSelectedThread()
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedLiveOverlay.value).toBeNull()
    state.stopRealtimeSync()
  })

  it('converges a request-only marker to a settled history snapshot after the SSE stream missed every compact event', async () => {
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/tmp/project')] }])
    goalMocks.getThreadGoal.mockResolvedValue(null)
    const { state, emit } = open()
    emit('ready', { runtimeId: 'same-runtime' })
    gatewayMocks.resumeThread.mockResolvedValueOnce({ historyExcluded: true, inProgress: false })
    gatewayMocks.compactThread.mockResolvedValueOnce(undefined)
    await state.compactSelectedThread()
    expect(state.selectedThreadCompactionPending.value).toBe(true)

    // Simulate reconnect recovery: no turn/started or item notifications were
    // observed, and thread/turn-page now returns the completed compacted turn.
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [uiMessage({ id: 'compact-item', role: 'system', text: 'Context compacted', messageType: 'contextCompaction' })],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'compact-turn': 1 },
      runtimeStatus: 'ready',
    })
    emit('ready', { runtimeId: 'same-runtime' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedThreadCompactionPending.value).toBe(false)
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(state.messages.value).toMatchObject([{ messageType: 'contextCompaction' }])
    state.stopRealtimeSync()
  })

  it('ignores idle reads begun before the ACK and can stop once the first live item supplies the turn id', async () => {
    const { state, emit } = open()
    let release!: () => void
    gatewayMocks.resumeThread.mockResolvedValueOnce({ historyExcluded: true, inProgress: false })
    gatewayMocks.compactThread.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve }))
    const start = state.compactSelectedThread()
    await Promise.resolve()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    const stale = state.reloadThreadMessages(threadId)
    release()
    await Promise.all([start, stale])
    expect(state.selectedThreadCompactionPending.value).toBe(true)
    emit('item/started', { threadId, turnId, item })
    expect(state.selectedThreadCompactionPending.value).toBe(false)
    await state.interruptSelectedThreadTurn()
    expect(gatewayMocks.interruptThreadTurn).toHaveBeenCalledExactlyOnceWith(threadId, turnId)
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted' } })
    expect(state.selectedLiveOverlay.value).toBeNull()
    state.stopRealtimeSync()
  })
})

describe('filterGroupsByWorkspaceRoots', () => {
  it('keeps all historical projects visible when workspace roots are configured', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'Projectless',
        threads: [thread('projectless-chat', '')],
      },
      {
        projectName: 'allowed-project',
        threads: [thread('allowed-chat', '/tmp/allowed-project')],
      },
      {
        projectName: 'other-project',
        threads: [thread('other-chat', '/tmp/other-project')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/allowed-project'],
      labels: {},
      active: ['/tmp/allowed-project'],
      projectOrder: [],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => group.projectName)).toEqual([
      'Projectless',
      '/tmp/allowed-project',
      '/tmp/other-project',
    ])
  })

  it('keeps workspace roots with the same folder name as separate projects', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'api',
        threads: [
          thread('first-api-chat', '/tmp/first/api'),
          thread('second-api-chat', '/tmp/second/api'),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/first/api', '/tmp/second/api'],
      labels: {},
      active: ['/tmp/first/api', '/tmp/second/api'],
      projectOrder: [],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => group.projectName)).toEqual([
      '/tmp/first/api',
      '/tmp/second/api',
    ])
  })

  it('uses Codex project-order without changing cwd project identity', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('alpha-chat', '/tmp/alpha')],
      },
      {
        projectName: 'beta',
        threads: [thread('beta-chat', '/tmp/beta')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/alpha', '/tmp/beta'],
      labels: {},
      active: ['/tmp/alpha'],
      projectOrder: ['/tmp/beta', '/tmp/alpha'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => group.projectName)).toEqual([
      '/tmp/beta',
      '/tmp/alpha',
    ])
  })

  it('does not create empty workspace-root placeholder projects', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'TestChat',
        threads: [thread('testchat-chat', '/Users/igor/temp/TestChat')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/Users/igor/Documents/New project 2/TestChat', '/Users/igor/temp/TestChat'],
      labels: {},
      active: ['/Users/igor/Documents/New project 2/TestChat', '/Users/igor/temp/TestChat'],
      projectOrder: ['/Users/igor/Documents/New project 2/TestChat', '/Users/igor/temp/TestChat'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.length])).toEqual([
      ['/Users/igor/temp/TestChat', 1],
    ])
  })

  it('does not show remote projects without historical threads', () => {
    const groups: UiProjectGroup[] = []
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/local-project'],
      labels: {},
      active: ['/tmp/local-project'],
      projectOrder: ['remote-project-id', '/tmp/local-project'],
      remoteProjects: [{
        id: 'remote-project-id',
        hostId: 'remote-ssh-discovered:a1',
        remotePath: '/home/ubuntu',
        label: 'ubuntu',
      }],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState)).toEqual([])
  })

  it('keeps managed worktree threads as separate cwd projects', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'codex-web-local',
        threads: [
          thread('main-chat', '/Users/igor/Git-projects/codex-web-local'),
          thread('worktree-chat', '/Users/igor/.codex/worktrees/53e7/codex-web-local', { hasWorktree: true }),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/Users/igor/Git-projects/codex-web-local'],
      labels: {},
      active: ['/Users/igor/Git-projects/codex-web-local'],
      projectOrder: ['/Users/igor/Git-projects/codex-web-local'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/Users/igor/Git-projects/codex-web-local', ['main-chat']],
      ['/Users/igor/.codex/worktrees/53e7/codex-web-local', ['worktree-chat']],
    ])
  })

  it('keeps unregistered managed worktrees as their own cwd projects', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'codex-web-local',
        threads: [
          thread('main-chat', '/Users/igor/Git-projects/codex-web-local'),
          thread('registered-worktree-chat', '/Users/igor/.codex/worktrees/a77f/codex-web-local', { hasWorktree: true }),
          thread('unregistered-worktree-chat', '/Users/igor/.codex/worktrees/53e7/codex-web-local', { hasWorktree: true }),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: [
        '/Users/igor/Git-projects/codex-web-local',
        '/Users/igor/.codex/worktrees/a77f/codex-web-local',
      ],
      labels: {
        '/Users/igor/.codex/worktrees/a77f/codex-web-local': 'codex-web-local2',
      },
      active: ['/Users/igor/Git-projects/codex-web-local'],
      projectOrder: ['/Users/igor/Git-projects/codex-web-local'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/Users/igor/Git-projects/codex-web-local', ['main-chat']],
      ['/Users/igor/.codex/worktrees/a77f/codex-web-local', ['registered-worktree-chat']],
      ['/Users/igor/.codex/worktrees/53e7/codex-web-local', ['unregistered-worktree-chat']],
    ])
  })

  it('keeps unrelated git worktrees visible as separate cwd projects', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'codex-web-local',
        threads: [
          thread('main-chat', '/Users/igor/Git-projects/codex-web-local'),
          thread('other-git-worktree-chat', '/tmp/other/.git/worktrees/codex-web-local', { hasWorktree: true }),
        ],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/Users/igor/Git-projects/codex-web-local'],
      labels: {},
      active: ['/Users/igor/Git-projects/codex-web-local'],
      projectOrder: ['/Users/igor/Git-projects/codex-web-local'],
    }

    expect(filterGroupsByWorkspaceRoots(groups, rootsState).map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/Users/igor/Git-projects/codex-web-local', ['main-chat']],
      ['/tmp/other/.git/worktrees/codex-web-local', ['other-git-worktree-chat']],
    ])
  })
})

describe('removeThreadFromGroups', () => {
  it('removes an archived thread and drops the now-empty project group', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('keep-alpha', '/tmp/alpha')],
      },
      {
        projectName: 'archived-project',
        threads: [thread('archive-me', '/tmp/archived-project')],
      },
      {
        projectName: 'beta',
        threads: [thread('keep-beta', '/tmp/beta')],
      },
      {
        projectName: 'empty-workspace-root',
        threads: [],
      },
    ]

    expect(removeThreadFromGroups(groups, 'archive-me').map((group) => [
      group.projectName,
      group.threads.map((row) => row.id),
    ])).toEqual([
      ['alpha', ['keep-alpha']],
      ['beta', ['keep-beta']],
      ['empty-workspace-root', []],
    ])
  })

  it('preserves referential identity when the thread is absent', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('keep-alpha', '/tmp/alpha')],
      },
    ]

    expect(removeThreadFromGroups(groups, 'missing-thread')).toBe(groups)
  })
})

describe('destructive session deletion state', () => {
  const refresh = { includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true }
  const groups = (...ids: string[]): UiProjectGroup[] => [{
    projectName: 'alpha',
    threads: ids.map((id, index) => ({ ...thread(id, '/tmp/alpha'), updatedAtIso: new Date(1_800_000_000_000 - index * 1000).toISOString() })),
  }]

  it.each(['thread/archived', 'thread/deleted'])('opens the adjacent conversation exactly once on %s', async (method) => {
    const { emit } = installRealtimeWindow()
    const initial = groups('first', 'current', 'child', 'next')
    initial[0]!.threads[2]!.parentThreadId = 'current'
    setupRefreshMocks(initial)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [uiMessage({ id: 'reply', role: 'assistant', text: 'Next response' })],
      inProgress: false, activeTurnId: '', turnIndexByTurnId: {},
    })
    const state = useDesktopState()
    state.primeSelectedThread('current')
    await state.refreshAll(refresh)
    state.startRealtimeSync()
    emit(method, { threadId: 'current' })
    emit(method, { threadId: 'current' })
    await vi.advanceTimersByTimeAsync(0)

    expect(state.selectedThreadId.value).toBe('next')
    expect(state.messages.value.map((message) => message.text)).toEqual(['Next response'])
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledExactlyOnceWith('next')
    expect(gatewayMocks.getThreadSummary).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each(['other', ''])('keeps the newer selection "%s" when deletion finishes late', async (selection) => {
    installTestWindow()
    setupRefreshMocks(groups('current', 'next', 'other'))
    let finish!: () => void
    gatewayMocks.deleteThreadSession.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { finish = resolve })
      return { deletedThreadIds: ['current'] }
    })
    const state = useDesktopState()
    state.primeSelectedThread('current')
    await state.refreshAll(refresh)
    const deletion = state.deleteThreadSessionById('current')
    state.primeSelectedThread(selection)
    setupRefreshMocks(groups('next', 'other'))
    finish()

    expect(await deletion).toBe(true)
    expect(state.selectedThreadId.value).toBe(selection)
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
  })

  it('keeps a rejected deletion visible and accepts a committed deletion even if refresh fails', async () => {
    installTestWindow()
    setupRefreshMocks(groups('current'))
    gatewayMocks.deleteThreadSession.mockRejectedValueOnce(new Error('Delete failed'))
      .mockResolvedValueOnce({ deletedThreadIds: ['current'] })
    const state = useDesktopState()
    await state.refreshAll(refresh)
    expect(await state.deleteThreadSessionById('current')).toBe(false)
    expect(state.selectedThread.value?.id).toBe('current')

    gatewayMocks.getThreadGroupsPage.mockRejectedValueOnce(new Error('Refresh failed'))
    expect(await state.deleteThreadSessionById('current')).toBe(true)
    expect(state.selectedThreadId.value).toBe('')
    expect(state.projectGroups.value).toEqual([])
  })

  it('discards stale history and summary responses without blocking later direct links', async () => {
    const { emit } = installRealtimeWindow()
    setupRefreshMocks(groups('keep'))
    gatewayMocks.getThreadGroupsPage.mockResolvedValueOnce({ groups: groups('keep'), nextCursor: 'older' })
    const state = useDesktopState()
    await state.refreshAll(refresh)
    state.startRealtimeSync()
    gatewayMocks.getThreadGroupsPage.mockResolvedValueOnce({ groups: groups('stale', 'older'), nextCursor: null })
    gatewayMocks.getThreadSummary.mockResolvedValueOnce(thread('stale', '/tmp/alpha'))
    const page = state.loadMoreThreadHistory()
    const summary = state.ensureThreadSummaryLoaded('stale')
    emit('thread/archived', { threadId: 'stale' })
    await page
    expect(await summary).toBe(false)
    expect(state.projectGroups.value.flatMap((group) => group.threads.map((row) => row.id))).toEqual(['keep', 'older'])

    gatewayMocks.getThreadSummary.mockResolvedValueOnce(thread('stale', '/tmp/alpha'))
    expect(await state.ensureThreadSummaryLoaded('stale')).toBe(true)
    state.stopRealtimeSync()
  })

  it('shares a pinned summary lookup and applies names received while it is loading', async () => {
    const { emit } = installRealtimeWindow()
    setupRefreshMocks(groups('keep'))
    let finish!: (summary: ReturnType<typeof thread>) => void
    gatewayMocks.getThreadSummary.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const state = useDesktopState()
    await state.refreshAll(refresh)
    state.startRealtimeSync()
    const firstLoad = state.ensureThreadSummaryLoaded('pin')
    const repeatedLoad = state.ensureThreadSummaryLoaded('pin')
    emit('thread/name/updated', { threadId: 'pin', threadName: 'Renamed while loading' })
    finish(thread('pin', '/tmp/alpha'))

    expect(await firstLoad).toBe(true)
    expect(await repeatedLoad).toBe(true)
    expect(gatewayMocks.getThreadSummary).toHaveBeenCalledExactlyOnceWith('pin')
    expect(state.projectGroups.value.flatMap((group) => group.threads).find((item) => item.id === 'pin')?.title)
      .toBe('Renamed while loading')
    state.stopRealtimeSync()
  })

  it('hydrates the complete title cache when a live name arrived before thread list loading', async () => {
    const { emit } = installRealtimeWindow()
    const groups: UiProjectGroup[] = [{
      projectName: '/tmp/alpha',
      threads: [thread('cached-title-a', '/tmp/alpha'), thread('cached-title-b', '/tmp/alpha')],
    }]
    setupRefreshMocks(groups)
    gatewayMocks.getThreadTitleCache.mockResolvedValue({
      titles: { 'cached-title-a': 'Old cached A', 'cached-title-b': 'Cached B' },
      order: ['cached-title-a', 'cached-title-b'],
    })
    const state = useDesktopState()
    state.startRealtimeSync()
    emit('thread/name/updated', { threadId: 'cached-title-a', threadName: 'Live A' })

    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    const titles = state.projectGroups.value.flatMap(group => group.threads).map(row => [row.id, row.title])
    expect(titles).toEqual([['cached-title-a', 'Live A'], ['cached-title-b', 'Cached B']])
    expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledExactlyOnceWith()
    state.stopRealtimeSync()
  })

  it('retries title cache hydration after a transient cache read failure', async () => {
    installTestWindow()
    const groups: UiProjectGroup[] = [{
      projectName: '/tmp/alpha',
      threads: [thread('retry-title-cache', '/tmp/alpha')],
    }]
    setupRefreshMocks(groups)
    gatewayMocks.getThreadTitleCache
      .mockRejectedValueOnce(new Error('temporary title cache read failure'))
      .mockResolvedValueOnce({ titles: { 'retry-title-cache': 'Recovered title' }, order: ['retry-title-cache'] })
    const state = useDesktopState()

    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('retry-title-cache')
    expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(1)

    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(state.projectGroups.value[0]?.threads[0]?.title).toBe('Recovered title')
    expect(gatewayMocks.getThreadTitleCache).toHaveBeenCalledTimes(2)
  })

  it('deletes a thread session and removes it from loaded groups', async () => {
    installTestWindow()
    const initialGroups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [
          thread('keep-alpha', '/tmp/alpha'),
          thread('delete-alpha', '/tmp/alpha'),
        ],
      },
    ]
    const nextGroups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('keep-alpha', '/tmp/alpha')],
      },
    ]
    setupRefreshMocks(initialGroups)
    gatewayMocks.getThreadGroupsPage
      .mockResolvedValueOnce({ groups: initialGroups, nextCursor: null })
      .mockResolvedValue({ groups: nextGroups, nextCursor: null })
    gatewayMocks.deleteThreadSession.mockResolvedValue({ deletedThreadIds: ['delete-alpha'] })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    await state.deleteThreadSessionById('delete-alpha')

    expect(gatewayMocks.deleteThreadSession).toHaveBeenCalledWith('delete-alpha')
    expect(state.projectGroups.value.map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/tmp/alpha', ['keep-alpha']],
    ])
  })

  it('deletes exact-cwd project sessions and hides the project row', async () => {
    installTestWindow()
    const initialGroups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('delete-alpha', '/tmp/alpha')],
      },
      {
        projectName: 'beta',
        threads: [thread('keep-beta', '/tmp/beta')],
      },
    ]
    const nextGroups: UiProjectGroup[] = [
      {
        projectName: 'beta',
        threads: [thread('keep-beta', '/tmp/beta')],
      },
    ]
    setupRefreshMocks(initialGroups)
    gatewayMocks.getThreadGroupsPage
      .mockResolvedValueOnce({ groups: initialGroups, nextCursor: null })
      .mockResolvedValue({ groups: nextGroups, nextCursor: null })
    gatewayMocks.deleteProjectSessions.mockResolvedValue({ deletedThreadIds: ['delete-alpha'] })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    await state.deleteProjectSessionsByCwd('alpha', '/tmp/alpha')

    expect(gatewayMocks.deleteProjectSessions).toHaveBeenCalledWith('/tmp/alpha')
    expect(state.projectGroups.value.map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/tmp/beta', ['keep-beta']],
    ])
  })
})

describe('thread history hydration', () => {
  it('loads existing thread messages without resuming the thread', async () => {
    installTestWindow()
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        uiMessage({
          id: 'message-a',
          role: 'assistant',
          text: 'loaded',
          turnId: 'turn-1',
        }),
      ],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-1': 0 },
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.loadMessages('thread-a')

    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledWith('thread-a')
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(state.messages.value.map((message) => message.text)).toEqual(['loaded'])
  })

  it('inserts searched thread summaries as separate cwd projects', () => {
    installTestWindow()
    const state = useDesktopState()

    state.insertThreadSummaries([
      thread('main-chat', '/Users/igor/Git-projects/codex-web-local'),
      thread('worktree-chat', '/Users/igor/.codex/worktrees/53e7/codex-web-local', { hasWorktree: true }),
    ])

    expect(state.projectGroups.value.map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/Users/igor/Git-projects/codex-web-local', ['main-chat']],
      ['/Users/igor/.codex/worktrees/53e7/codex-web-local', ['worktree-chat']],
    ])
  })

  it('loads remaining thread history pages on demand', async () => {
    installTestWindow()
    setupRefreshMocks([])
    gatewayMocks.getThreadGroupsPage.mockReset()
    gatewayMocks.getThreadGroupsPage
      .mockResolvedValueOnce({
        groups: [
          {
            projectName: '/tmp/alpha',
            threads: [thread('alpha-chat', '/tmp/alpha')],
          },
        ],
        nextCursor: 'cursor-1',
      })
      .mockResolvedValueOnce({
        groups: [
          {
            projectName: '/tmp/beta',
            threads: [thread('beta-chat', '/tmp/beta')],
          },
        ],
        nextCursor: null,
      })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.hasMoreThreadHistory.value).toBe(true)
    await state.loadMoreThreadHistory()

    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenLastCalledWith('cursor-1', 100, 'updated')
    expect(state.hasMoreThreadHistory.value).toBe(false)
    expect(state.projectGroups.value.map((group) => [group.projectName, group.threads.map((row) => row.id)])).toEqual([
      ['/tmp/alpha', ['alpha-chat']],
      ['/tmp/beta', ['beta-chat']],
    ])
  })

  it('only requests history on demand, including after idle transitions and failed page loads', async () => {
    const { emit } = installRealtimeWindow()
    const groups = [{ projectName: '/tmp/alpha', threads: [thread('first', '/tmp/alpha')] }]
    setupRefreshMocks(groups)
    gatewayMocks.getThreadGroupsPage
      .mockResolvedValueOnce({ groups, nextCursor: 'cursor-1' })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ groups: [], nextCursor: 'cursor-2' })
      .mockResolvedValueOnce({ groups: [], nextCursor: 'cursor-1' })
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    await vi.advanceTimersByTimeAsync(60_000)
    emit('thread/status/changed', { threadId: 'other', status: { type: 'active' } })
    emit('thread/status/changed', { threadId: 'other', status: { type: 'idle' } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledOnce()

    await Promise.all([state.loadMoreThreadHistory(), state.loadMoreThreadHistory()])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(2)
    expect(state.hasMoreThreadHistory.value).toBe(true)
    expect(state.isLoadingMoreThreadHistory.value).toBe(false)

    await state.loadMoreThreadHistory()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalledTimes(3)
    await state.loadMoreThreadHistory()
    await state.loadMoreThreadHistory()
    expect(gatewayMocks.getThreadGroupsPage.mock.calls.map(([cursor]) => cursor)).toEqual([null, 'cursor-1', 'cursor-1', 'cursor-2'])
    expect(state.hasMoreThreadHistory.value).toBe(false)
    expect(state.isThreadListFullyLoaded.value).toBe(false)
    state.stopRealtimeSync()
  })
})

describe('workspace roots project persistence helpers', () => {
  it('collects duplicate-path project roots by full path when removing a project', () => {
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/first/api', '/tmp/second/api'],
      labels: {
        '/tmp/first/api': 'First API',
        '/tmp/second/api': 'Second API',
      },
      active: ['/tmp/first/api'],
      projectOrder: ['/tmp/first/api', '/tmp/second/api'],
    }

    expect([...collectWorkspaceRootPathsForProjectRemoval(rootsState, '/tmp/first/api')]).toEqual([
      '/tmp/first/api',
    ])
  })

  it('preserves remote project ids in explicit project order when persisting workspace roots', () => {
    const groups: UiProjectGroup[] = [
      {
        projectName: 'local-project',
        threads: [thread('local-chat', '/tmp/local-project')],
      },
    ]
    const rootsState: WorkspaceRootsState = {
      order: ['/tmp/local-project'],
      labels: {},
      active: ['/tmp/local-project'],
      projectOrder: ['remote-project-id', '/tmp/local-project'],
      remoteProjects: [{
        id: 'remote-project-id',
        hostId: 'remote-ssh-discovered:a1',
        remotePath: '/home/ubuntu',
        label: 'ubuntu',
      }],
    }

    expect(buildWorkspaceRootsProjectOrderState(rootsState, ['remote-project-id', 'local-project'], groups)).toEqual({
      order: ['/tmp/local-project'],
      active: ['/tmp/local-project'],
      projectOrder: ['remote-project-id', '/tmp/local-project'],
    })
  })
})

describe('durable thread read state', () => {
  const selected = thread('selected', '/tmp/project')
  const background = thread('background', '/tmp/project')
  const read = { revision: ' opaque / 99 ', firstUnread: null }
  const unread = { revision: 'a1', firstUnread: { type: 'threadStart' as const } }
  const newer = { revision: '03', firstUnread: { type: 'turn' as const, turnId: 'next' } }
  const detail = { messages: [], runtimeStatus: 'idle', inProgress: false, activeTurnId: '', turnIndexByTurnId: {}, hasMoreOlder: false }
  const refresh = { includeSelectedThreadMessages: false }

  async function open(threads: UiProjectGroup['threads']) {
    const { emit } = installRealtimeWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [selected, ...threads] }])
    gatewayMocks.getThreadDetail.mockResolvedValue(detail)
    const state = useDesktopState()
    state.primeSelectedThread(selected.id)
    await state.refreshAll(refresh)
    state.startRealtimeSync()
    const row = (id = background.id) => state.projectGroups.value.flatMap(group => group.threads).find(item => item.id === id)!
    const changed = (readState: unknown) => emit('thread/readState/changed', { threadId: background.id, readState })
    return { state, row, changed }
  }

  it('applies durable unread positions from thread/readState/changed independently of local times', async () => {
    const future = '2099-01-01T00:00:00.000Z'
    const { row, changed } = await open([
      { ...background, updatedAtIso: future, readState: read },
      { ...thread('old', '/tmp/project'), readState: unread },
      { ...thread('local', '/tmp/project'), updatedAtIso: future },
    ])
    expect(row().unread).toBe(false)
    expect(row('old').unread).toBe(true)
    expect(row('local').unread).toBe(true)
    changed(unread)
    expect(row().unread).toBe(true)
    changed(newer)
    expect(row().readState).toEqual(newer)
    changed({ revision: 'bad' })
    expect(row().readState).toEqual(newer)
    changed({ ...read, revision: 'read-after' })
    expect(row().unread).toBe(false)
    expect(gatewayMocks.updateThreadReadState).not.toHaveBeenCalled()
  })

  it('restores a temporarily unavailable receipt even when its revision has not changed', async () => {
    const { state, row } = await open([{ ...background, readState: unread }])
    gatewayMocks.getThreadGroupsPage.mockResolvedValueOnce({
      groups: [{ projectName: 'project', threads: [selected, background] }], nextCursor: null,
    })
    await state.refreshAll(refresh)
    expect(row().readState).toBeUndefined()
    await state.refreshAll(refresh)
    expect(row()).toMatchObject({ unread: true, readState: unread })
    expect(gatewayMocks.updateThreadReadState).not.toHaveBeenCalled()
    gatewayMocks.updateThreadReadState.mockResolvedValueOnce(read)
    await state.setThreadReadState(background.id, 'read', unread.revision)
    expect(row().readState).toEqual(read)
  })

  it('waits for confirmation and prevents stale or duplicate writes without reading the conversation', async () => {
    const { state, row } = await open([{ ...background, readState: read }])
    let finish!: () => void
    gatewayMocks.updateThreadReadState.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(unread) }))
    const pending = state.setThreadReadState(background.id, 'unread', read.revision)
    expect(row()).toMatchObject({ readStatePending: true, unread: false, readState: read })
    await expect(state.setThreadReadState(background.id, 'unread', read.revision)).rejects.toThrow()
    finish()
    await pending
    expect(row()).toMatchObject({ unread: true, readState: unread })
    expect(row().readStatePending).toBeFalsy()
    await expect(state.setThreadReadState(background.id, 'unread', read.revision)).rejects.toThrow()
    await expect(state.setThreadReadState(selected.id, 'unread', read.revision)).rejects.toThrow()
    expect(gatewayMocks.updateThreadReadState.mock.calls).toEqual([[background.id, 'unread', read.revision]])
    expect(state.selectedThreadId.value).toBe(selected.id)
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadSummary).not.toHaveBeenCalled()
  })

  it('keeps a newer receipt over a late write, page and search summary', async () => {
    const { state, row, changed } = await open([{ ...background, readState: unread }])
    let finish!: () => void
    gatewayMocks.updateThreadReadState.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(read) }))
    const pending = state.setThreadReadState(background.id, 'read', unread.revision)
    let listStarted!: () => void
    const started = new Promise<void>(resolve => { listStarted = resolve })
    let finishPage!: () => void
    const stale = { ...background, readState: read }
    gatewayMocks.getThreadGroupsPage.mockImplementationOnce(() => new Promise(resolve => {
      listStarted()
      finishPage = () => resolve({ groups: [{ projectName: 'project', threads: [stale] }], nextCursor: null })
    }))
    const page = state.refreshAll(refresh)
    await started
    changed(newer)
    finish()
    await expect(pending).rejects.toThrow()
    finishPage()
    await page
    state.insertThreadSummaries([stale])
    expect(row()).toMatchObject({ unread: true, readState: newer })
    expect(row().readStatePending).toBeFalsy()
    expect(gatewayMocks.updateThreadReadState).toHaveBeenCalledTimes(1)
  })

  it('accepts a matching notification before the reply and ignores an older linked summary', async () => {
    const { state, row, changed } = await open([])
    let finishSummary!: () => void
    gatewayMocks.getThreadSummary.mockReturnValueOnce(new Promise(resolve => {
      finishSummary = () => resolve({ ...background, readState: read })
    }))
    const summary = state.ensureThreadSummaryLoaded(background.id)
    changed(newer)
    finishSummary()
    await summary
    expect(row()).toMatchObject({ unread: true, readState: newer })
    gatewayMocks.updateThreadReadState.mockResolvedValueOnce(read)
    const confirming = state.setThreadReadState(background.id, 'read', newer.revision)
    changed(read)
    await confirming
    expect(row()).toMatchObject({ unread: false, readState: read })
    expect(row().readStatePending).toBeFalsy()
    expect(gatewayMocks.getThreadSummary).toHaveBeenCalledTimes(1)
  })

  it('does not acknowledge a revision that arrived after the transcript load started', async () => {
    const { state, row, changed } = await open([{ ...background, readState: unread }])
    let finish!: () => void
    gatewayMocks.getThreadDetail.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(detail) }))
    const opening = state.selectThread(background.id)
    changed(newer)
    finish()
    await opening
    await state.reloadThreadMessages(background.id)
    await state.selectThread('')
    expect(row()).toMatchObject({ unread: true, readState: newer })
    expect(gatewayMocks.updateThreadReadState).not.toHaveBeenCalled()
  })

  it.each(['select', 'route'])('loads an unread turn missing from a recent cache before marking it read on %s', async mode => {
    const { state, changed } = await open([{ ...background, readState: read }])
    await state.selectThread(background.id)
    await state.selectThread('')
    changed(newer)
    let finish!: () => void
    gatewayMocks.getThreadDetail.mockReturnValueOnce(new Promise(resolve => {
      finish = () => resolve({ ...detail, turnIndexByTurnId: { next: 0 },
        messages: [uiMessage({ id: 'reply', role: 'assistant', text: 'Missed reply', turnId: 'next', turnIndex: 0 })] })
    }))
    gatewayMocks.updateThreadReadState.mockResolvedValueOnce(read)
    if (mode === 'route') state.primeSelectedThread(background.id)
    const opening = mode === 'route' ? state.ensureThreadMessagesLoaded(background.id) : state.selectThread(background.id)
    expect(gatewayMocks.updateThreadReadState).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    finish()
    await opening
    expect(state.messages.value.map(message => message.text)).toContain('Missed reply')
    expect(gatewayMocks.updateThreadReadState).toHaveBeenCalledExactlyOnceWith(background.id, 'read', newer.revision)
  })

  it.each(['stale', 'rejected'])('does not mark a missing unread turn after a %s shared background load', async outcome => {
    const { state, row, changed } = await open([{ ...background, readState: read }])
    await state.loadMessages(background.id)
    let finish!: () => void
    gatewayMocks.getThreadDetail.mockReturnValueOnce(new Promise((resolve, reject) => {
      finish = () => outcome === 'stale' ? resolve({ ...detail, turnIndexByTurnId: { next: 0 } }) : reject(new Error('offline'))
    }))
    const loading = state.reloadThreadMessages(background.id)
    changed(newer)
    const opening = state.selectThread(background.id)
    finish()
    if (outcome === 'rejected') await expect(loading).rejects.toThrow('offline')
    else await loading
    await opening
    await state.selectThread('')
    expect(row()).toMatchObject({ unread: true, readState: newer })
    expect(gatewayMocks.updateThreadReadState).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
  })

  it('reuses a cached transcript that already contains the unread turn', async () => {
    const { state, changed } = await open([{ ...background, readState: read }])
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...detail, turnIndexByTurnId: { next: 0 },
      messages: [uiMessage({ id: 'reply', role: 'assistant', text: 'Cached reply', turnId: 'next', turnIndex: 0 })] })
    await state.loadMessages(background.id)
    changed(newer)
    gatewayMocks.updateThreadReadState.mockResolvedValueOnce(read)
    await state.selectThread(background.id)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
    expect(state.messages.value.map(message => message.text)).toContain('Cached reply')
    expect(gatewayMocks.updateThreadReadState).toHaveBeenCalledExactlyOnceWith(background.id, 'read', newer.revision)
  })

  it('marks a directly linked chat once after its missing summary arrives without fetching history again', async () => {
    const { state, row } = await open([])
    state.primeSelectedThread(background.id)
    await state.loadMessages(background.id)
    gatewayMocks.getThreadSummary.mockResolvedValueOnce({ ...background, readState: unread })
    gatewayMocks.updateThreadReadState.mockResolvedValueOnce(read)
    await state.ensureThreadSummaryLoaded(background.id)
    expect(gatewayMocks.updateThreadReadState).not.toHaveBeenCalled()
    await state.ensureThreadMessagesLoaded(background.id, { silent: true })
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.updateThreadReadState.mock.calls).toEqual([[background.id, 'read', unread.revision]])
    expect(row().readState).toEqual(read)
  })

  it('shares a pending transcript load with a new selection but not a background request alone', async () => {
    const { state, row } = await open([{ ...background, readState: unread }])
    let finish!: () => void
    gatewayMocks.getThreadDetail.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve(detail) }))
    gatewayMocks.updateThreadReadState.mockResolvedValueOnce(read)
    const loading = state.loadMessages(background.id)
    const opening = state.selectThread(background.id)
    expect(gatewayMocks.updateThreadReadState).not.toHaveBeenCalled()
    finish()
    await Promise.all([loading, opening])
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.updateThreadReadState.mock.calls).toEqual([[background.id, 'read', unread.revision]])
    expect(row().readState).toEqual(read)
  })

  it('refreshes only the conflicted receipt for a fresh explicit action and preserves failures', async () => {
    const { state, row } = await open([{ ...background, readState: unread }])
    gatewayMocks.updateThreadReadState.mockRejectedValueOnce(new Error('Read state conflict')).mockRejectedValueOnce(new Error('Offline'))
    gatewayMocks.getThreadSummary.mockResolvedValueOnce({ ...background, readState: newer })
    await expect(state.setThreadReadState(background.id, 'read', unread.revision)).rejects.toThrow('conflict')
    expect(row()).toMatchObject({ unread: true, readState: newer })
    expect(gatewayMocks.updateThreadReadState).toHaveBeenCalledTimes(1)
    await expect(state.setThreadReadState(background.id, 'read', newer.revision)).rejects.toThrow('Offline')
    expect(row().unread).toBe(true)
    expect(row().readStatePending).toBeFalsy()
    expect(gatewayMocks.getThreadSummary.mock.calls).toEqual([[background.id]])
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
  })

  it('preserves a manual unread mark while selected until a fresh open, including cached transcripts', async () => {
    const { state, row } = await open([{ ...background, readState: read }])
    await state.selectThread(background.id)
    gatewayMocks.updateThreadReadState.mockResolvedValueOnce(unread).mockResolvedValueOnce({ ...read, revision: 'open' })
    await state.setThreadReadState(background.id, 'unread', read.revision)
    await state.reloadThreadMessages(background.id)
    await state.refreshAll()
    expect(row()).toMatchObject({ readState: unread, unread: false })
    await state.selectThread('')
    expect(row().unread).toBe(true)
    await state.selectThread(background.id)
    await state.loadMessages(background.id)
    expect(gatewayMocks.updateThreadReadState.mock.calls).toEqual([
      [background.id, 'unread', read.revision], [background.id, 'read', unread.revision],
    ])
    expect(row().readState?.firstUnread).toBeNull()
  })

  it('only auto-marks a seen main conversation once per revision and never retries an unconfirmed read', async () => {
    const child = { ...thread('child', '/tmp/project'), parentThreadId: selected.id, readState: unread }
    const { state, row } = await open([{ ...background, readState: unread }, child])
    gatewayMocks.updateThreadReadState.mockRejectedValueOnce(new Error('Offline'))
    await state.inspectAgent(child.id)
    await expect(state.setThreadReadState(child.id, 'read', unread.revision)).rejects.toThrow()
    await state.loadMessages(background.id)
    expect(gatewayMocks.updateThreadReadState).not.toHaveBeenCalled()
    await state.selectThread(background.id)
    await state.reloadThreadMessages(background.id)
    await state.selectThread(selected.id)
    expect(row().unread).toBe(true)
    await state.selectThread(background.id)
    expect(gatewayMocks.updateThreadReadState.mock.calls).toEqual([[background.id, 'read', unread.revision]])
    expect(row().readState).toEqual(unread)
  })
})

describe('thread unread state helpers', () => {
  const cutoffIso = '2026-05-01T12:00:00.000Z'

  it('uses the initialization cutoff when a thread has no read state', () => {
    expect(isThreadUnreadByLastRead('2026-05-01T11:59:59.000Z', undefined, cutoffIso)).toBe(false)
    expect(isThreadUnreadByLastRead('2026-05-01T12:00:01.000Z', undefined, cutoffIso)).toBe(true)
  })

  it('uses per-thread read state instead of the global cutoff after a thread is read', () => {
    expect(isThreadUnreadByLastRead(
      '2026-05-01T12:30:00.000Z',
      '2026-05-01T12:45:00.000Z',
      cutoffIso,
    )).toBe(false)
    expect(isThreadUnreadByLastRead(
      '2026-05-01T12:50:00.000Z',
      '2026-05-01T12:45:00.000Z',
      cutoffIso,
    )).toBe(true)
  })
})

describe('runtime worked summaries', () => {
  it('inserts a runtime worked summary inside its own turn when a newer turn is already visible', () => {
    const messages: UiMessage[] = [
      uiMessage({
        id: 'assistant-process',
        role: 'assistant',
        text: 'I will inspect the files.',
        phase: 'commentary',
        turnId: 'turn-1',
        turnIndex: 0,
      }),
      uiMessage({
        id: 'assistant-final',
        role: 'assistant',
        text: 'Done.',
        turnId: 'turn-1',
        turnIndex: 0,
      }),
      uiMessage({
        id: 'user-next',
        role: 'user',
        text: 'next request',
        turnId: 'turn-2',
        turnIndex: 1,
      }),
      uiMessage({
        id: 'assistant-next-live',
        role: 'assistant',
        text: 'Thinking...',
        messageType: 'agentMessage.live',
        turnId: 'turn-2',
        turnIndex: 1,
      }),
    ]

    expect(insertTurnSummaryMessages(messages, [{ turnId: 'turn-1', durationMs: 61_000 }]).map((message) => message.id)).toEqual([
      'assistant-process',
      'turn-summary:turn-1',
      'assistant-final',
      'user-next',
      'assistant-next-live',
    ])
  })

  it('requires an answer and real activity, and removes summaries for cancelled turns', () => {
    const command: UiMessage = {
      id: 'cmd', role: 'system', text: 'ls', turnId: 'turn-1', messageType: 'commandExecution',
      commandExecution: { command: 'ls', cwd: '/tmp', status: 'completed', aggregatedOutput: '', exitCode: 0 },
    }
    const progress = uiMessage({ id: 'progress', role: 'assistant', text: 'Checking.', turnId: 'turn-1', phase: 'commentary' })
    const final = uiMessage({ id: 'final', role: 'assistant', text: 'Done.', turnId: 'turn-1' })
    const summary = { turnId: 'turn-1', durationMs: 1500 }
    expect(insertTurnSummaryMessages([command, progress], [summary])).toEqual([command, progress])
    expect(insertTurnSummaryMessages([final], [summary])).toEqual([final])
    expect(insertTurnSummaryMessages([command, final], [summary]).map((item) => item.id)).toEqual([
      'cmd', 'turn-summary:turn-1', 'final',
    ])
    const withWorked = insertTurnSummaryMessages([command, final], [summary])
    expect(insertTurnSummaryMessages(withWorked, [{ ...summary, cancelled: true }])).toEqual([command, final])
    expect(insertTurnSummaryMessages([command, progress], [{ ...summary, cancelled: true, stopped: true }])).toMatchObject([
      { id: 'cmd' }, { id: 'progress' }, { id: 'turn-summary:turn-1', text: 'You stopped after 2s', messageType: 'worked' },
    ])
  })

  it('anchors runtime work to the answer after the last steer in its own turn', () => {
    const pending = [
      uiMessage({ id: 'progress', role: 'assistant', text: 'Checking.', turnId: 'turn-1', phase: 'commentary' }),
      uiMessage({ id: 'first', role: 'assistant', text: 'First result.', turnId: 'turn-1', phase: 'final_answer' }),
      uiMessage({ id: 'steer', role: 'user', text: 'Check again', turnId: 'turn-1' }),
    ]
    const summary = { turnId: 'turn-1', durationMs: 42_000 }
    expect(insertTurnSummaryMessages(pending, [summary])).toEqual(pending)
    const next = uiMessage({ id: 'next', role: 'assistant', text: 'Next result.', turnId: 'turn-2', phase: 'final_answer' })
    for (const phase of ['final_answer', undefined]) {
      const last = uiMessage({ id: 'last', role: 'assistant', text: 'Checked.', turnId: 'turn-1', phase })
      expect(insertTurnSummaryMessages([...pending, last, next], [summary]).map(message => message.id)).toEqual([
        'progress', 'first', 'steer', 'turn-summary:turn-1', 'last', 'next',
      ])
    }
  })

  it('marks earlier unphased prose as work only before this turn’s answer', () => {
    const note = uiMessage({ id: 'note', role: 'assistant', text: 'Checking.', turnId: 'turn-1' })
    const final = uiMessage({ id: 'answer', role: 'assistant', text: 'Done.', turnId: 'turn-1', phase: 'final_answer' })
    const summary = { turnId: 'turn-1', durationMs: 42_000 }
    expect(insertTurnSummaryMessages([note, final], [summary]).map(message => message.id)).toEqual([
      'note', 'turn-summary:turn-1', 'answer',
    ])
    for (const messages of [[{ ...note, turnId: 'another-turn' }, final], [final, { ...note, phase: 'commentary' }]]) {
      expect(insertTurnSummaryMessages(messages, [summary])).toEqual(messages)
    }
  })

  it('places Worked before explicit final text when later commentary or images are present', () => {
    const progress = uiMessage({ id: 'progress', role: 'assistant', text: 'Checking.', turnId: 'turn-1', phase: 'commentary' })
    const final = uiMessage({ id: 'final', role: 'assistant', text: 'Done.', turnId: 'turn-1', phase: 'final_answer' })
    const image = uiMessage({ id: 'image', role: 'assistant', text: '', turnId: 'turn-1', images: ['/image.png'], messageType: 'imageView', generatedImage: true })
    expect(insertTurnSummaryMessages([progress, final, image], [{ turnId: 'turn-1', durationMs: 1500 }]).map((item) => item.id)).toEqual([
      'progress', 'turn-summary:turn-1', 'final', 'image',
    ])
  })

  it('does not duplicate a worked summary that is already persisted for the same turn', () => {
    const messages: UiMessage[] = [
      uiMessage({
        id: 'turn-summary:turn-1',
        role: 'system',
        text: 'Worked for 1m 1s',
        messageType: 'worked',
        turnId: 'turn-1',
      }),
      uiMessage({
        id: 'assistant-final',
        role: 'assistant',
        text: 'Done.',
        turnId: 'turn-1',
      }),
    ]

    expect(insertTurnSummaryMessages(messages, [{ turnId: 'turn-1', durationMs: 61_000 }])).toBe(messages)
  })
})

describe('collaboration mode selection', () => {
  it('does not carry plan mode from new chats into existing threads', () => {
    installTestWindow({
      'codex-web-local.collaboration-mode.v1': 'plan',
    })

    const state = useDesktopState()

    expect(state.selectedCollaborationMode.value).toBe('default')

    state.setSelectedCollaborationMode('plan')

    expect(state.selectedCollaborationMode.value).toBe('plan')
    expect(window.localStorage.getItem('codex-web-local.collaboration-mode-by-context.v1')).toBe(null)

    state.primeSelectedThread('thread-a')

    expect(state.selectedCollaborationMode.value).toBe('default')

    state.setSelectedCollaborationMode('plan')
    state.primeSelectedThread('thread-b')

    expect(state.selectedCollaborationMode.value).toBe('default')

    state.primeSelectedThread('thread-a')

    expect(state.selectedCollaborationMode.value).toBe('plan')
  })
})

describe('optimistic submitted user messages', () => {
  it('applies per-thread queue snapshots from SSE, including an empty queue', () => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startRealtimeSync()

    const queued = {
      id: 'queued-1',
      text: 'run checks',
      imageUrls: [],
      skills: [],
      fileAttachments: [],
      collaborationMode: 'default' as const,
      modelId: 'gpt-5.4',
    }
    emit('thread/queue/changed', { threadId: 'thread-a', queue: [queued] })
    expect(state.selectedThreadQueuedMessages.value).toEqual([queued])
    expect(gatewayMocks.getThreadQueueState).not.toHaveBeenCalled()

    emit('thread/queue/changed', { threadId: 'thread-b', queue: [queued] })
    expect(state.selectedThreadQueuedMessages.value).toEqual([queued])
    emit('thread/queue/changed', { threadId: 'thread-a', queue: [] })
    expect(state.selectedThreadQueuedMessages.value).toEqual([])
    expect(gatewayMocks.getThreadQueueState).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('keeps an SSE queue snapshot over an in-flight startup queue read', async () => {
    const { emit } = installRealtimeWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread('thread-a', '/tmp/project')] }])
    let resolveQueue!: (value: Record<string, unknown[]>) => void
    gatewayMocks.getThreadQueueState.mockImplementationOnce(() => new Promise((resolve) => {
      resolveQueue = resolve
    }))
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startRealtimeSync()
    const refresh = state.refreshAll({ includeSelectedThreadMessages: false })
    await Promise.resolve()

    const fresh = {
      id: 'fresh', text: 'new', imageUrls: [], skills: [], fileAttachments: [], collaborationMode: 'default' as const,
    }
    emit('thread/queue/changed', { threadId: 'thread-a', queue: [fresh] })
    resolveQueue({
      'thread-a': [{ ...fresh, id: 'stale' }],
      'thread-b': [{ ...fresh, id: 'other' }],
    })
    await refresh
    expect(state.selectedThreadQueuedMessages.value).toEqual([fresh])
    state.stopRealtimeSync()
  })

  it('does not send a failed answer as a new prompt or acknowledge the draft', async () => {
    installTestWindow()
    gatewayMocks.getPendingServerRequests.mockResolvedValueOnce([{
      id: 37, method: 'item/tool/requestUserInput',
      params: { threadId: 'thread-a', turnId: 'turn-1', itemId: 'item-1', questions: [{ id: 'q' }] },
    }])
    let notify!: (event: { method: string; params: object }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => {
      notify = callback
      return vi.fn()
    })
    gatewayMocks.replyToServerRequest.mockRejectedValueOnce(new Error('failed answer'))
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startRealtimeSync()
    notify({ method: 'ready', params: { ok: true, runtimeId: 'initial' } })
    await Promise.resolve()
    await expect(state.sendMessageToThread('thread-a', 'answer')).resolves.toBe(false)
    expect(gatewayMocks.replyToServerRequest).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(state.selectedThreadServerRequests.value).toHaveLength(1)
  })

  it('keeps startup approvals for threads outside the first sidebar page until resolved', async () => {
    const { emit } = installRealtimeWindow()
    const projectName = '/tmp/project'
    setupRefreshMocks([{ projectName, threads: [thread('older', projectName)] }])
    gatewayMocks.getThreadGroupsPage.mockResolvedValueOnce({
      groups: [{ projectName, threads: [thread('recent', projectName)] }], nextCursor: 'older-page',
    })
    gatewayMocks.getPendingServerRequests.mockResolvedValueOnce([{
      id: 37, runtimeId: 'initial', method: 'item/commandExecution/requestApproval',
      params: { threadId: 'older', turnId: 'turn-1', itemId: 'item-1', command: 'ls' },
    }])
    const state = useDesktopState()
    state.startRealtimeSync()
    emit('ready', { ok: true, runtimeId: 'initial' })
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await state.loadMoreThreadHistory()
    state.primeSelectedThread('older')
    expect(state.selectedThread.value?.pendingRequestState).toBe('approval')
    expect(state.selectedThreadServerRequests.value.map((request) => request.id)).toEqual([37])
    emit('server/request/resolved', { requestId: 37 })
    expect(state.selectedThreadServerRequests.value).toEqual([])
    expect(gatewayMocks.getPendingServerRequests).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })

  it('overlays live approval changes onto the first SSE startup snapshot', async () => {
    installTestWindow()
    let resolveSnapshot!: (rows: unknown[]) => void
    gatewayMocks.getPendingServerRequests.mockImplementationOnce(() => new Promise((resolve) => {
      resolveSnapshot = resolve
    }))
    let notify!: (event: { method: string; params: object }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => {
      notify = callback
      return vi.fn()
    })
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startRealtimeSync()
    notify({ method: 'ready', params: { ok: true, runtimeId: 'initial' } })
    notify({
      method: 'server/request',
      params: {
        id: 38,
        method: 'item/tool/requestUserInput',
        params: { threadId: 'thread-a', turnId: 'turn-2', itemId: 'item-2', questions: [] },
      },
    })
    notify({ method: 'server/request/resolved', params: { requestId: 37 } })
    resolveSnapshot([
      {
        id: 37,
        method: 'item/tool/requestUserInput',
        params: { threadId: 'thread-a', turnId: 'turn-1', itemId: 'item-1', questions: [] },
      },
      {
        id: 39,
        method: 'item/tool/requestUserInput',
        params: { threadId: 'thread-a', turnId: 'turn-3', itemId: 'item-3', questions: [] },
      },
    ])
    await Promise.resolve()
    await Promise.resolve()
    expect(state.selectedThreadServerRequests.value.map((request) => request.id).sort()).toEqual([38, 39])
  })

  it('only acknowledges a queued draft after saving it, keeping earlier messages on failure', async () => {
    installTestWindow()
    const active = { ...thread('active', '/tmp/project'), inProgress: true }
    setupRefreshMocks([{ projectName: 'project', threads: [active] }])
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: true, activeTurnId: 'turn', hasMoreOlder: false, turnIndexByTurnId: { turn: 0 },
    })
    const state = useDesktopState()
    state.primeSelectedThread(active.id)
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    const queue = (text: string) => state.sendMessageToThread(active.id, text, [], [], [], { mode: 'queue' })
    await expect(queue('accepted')).resolves.toBe(true)
    gatewayMocks.addQueuedThreadMessage.mockRejectedValueOnce(new Error('queue save failed'))
    await expect(queue('keep in composer')).rejects.toThrow('queue save failed')
    expect(state.selectedThreadQueuedMessages.value.map((message) => message.text)).toEqual(['accepted'])
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
  })

  it('keeps a restoring send bound to the submitted thread after selection changes', async () => {
    installTestWindow()
    let resolveResumeThread: (value: { model: string }) => void = () => {}

    setupRefreshMocks([
      {
        projectName: 'alpha',
        threads: [
          thread('thread-a', '/tmp/alpha'),
          thread('thread-b', '/tmp/alpha'),
        ],
      },
    ])
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.resumeThread.mockImplementation(() => new Promise((resolve) => {
      resolveResumeThread = resolve
    }))
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-a')
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: {},
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })

    const sendPromise = state.sendMessageToSelectedThread('message for thread a')
    await Promise.resolve()

    expect(state.selectedLiveOverlay.value).toMatchObject({
      activityLabel: 'Restoring thread',
    })

    state.primeSelectedThread('thread-b')
    resolveResumeThread({ model: 'gpt-5.4' })
    await sendPromise

    expect(state.selectedThreadId.value).toBe('thread-b')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith(
      'thread-a',
      'message for thread a',
      [],
      'gpt-5.4',
      'medium',
      undefined,
      [],
      'default',
    )
  })

  it('keeps the previous worked summary visible while submitting the next turn', async () => {
    installTestWindow()

    const previousMessages: UiMessage[] = [
      uiMessage({
        id: 'assistant-process',
        role: 'assistant',
        text: 'I will inspect the files.',
        phase: 'commentary',
        turnId: 'turn-1',
        turnIndex: 0,
      }),
      uiMessage({
        id: 'assistant-final',
        role: 'assistant',
        text: 'Done.',
        turnId: 'turn-1',
        turnIndex: 0,
      }),
    ]
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}

    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.4',
      messages: previousMessages,
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-1': 0 },
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: previousMessages,
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-1': 0 },
    })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-2')

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.loadMessages('thread-a')
    state.startRealtimeSync()

    emitNotification({
      method: 'turn/completed',
      params: {
        threadId: 'thread-a',
        turnId: 'turn-1',
        durationMs: 61_000,
      },
      atIso: '2026-06-20T10:00:00.000Z',
    })

    expect(state.messages.value.map((message) => message.id)).toEqual([
      'assistant-process',
      'turn-summary:turn-1',
      'assistant-final',
    ])

    await state.sendMessageToSelectedThread('next request')

    expect(state.messages.value.slice(0, 3).map((message) => message.id)).toEqual([
      'assistant-process',
      'turn-summary:turn-1',
      'assistant-final',
    ])
    expect(state.messages.value[3]).toMatchObject({
      role: 'user',
      text: 'next request',
      messageType: 'userMessage.optimistic',
    })
  })

  it('marks the selected thread in progress even before a thread summary is available', async () => {
    installTestWindow()

    let resolveTurnStart: (turnId: string) => void = () => {}
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockImplementation(() => new Promise<string>((resolve) => {
      resolveTurnStart = resolve
    }))
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [],
      inProgress: true,
      activeTurnId: 'turn-1',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-1': 0 },
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-without-summary')

    const sendPromise = state.sendMessageToSelectedThread('make stop visible')
    await Promise.resolve()

    expect(state.selectedThread.value).toBe(null)
    expect(state.selectedThreadInProgress.value).toBe(true)

    for (let attempt = 0; attempt < 5 && gatewayMocks.startThreadTurn.mock.calls.length === 0; attempt += 1) {
      await Promise.resolve()
    }
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalled()
    resolveTurnStart('turn-1')
    await sendPromise
  })

  it('reconciles a submitted message from duplicate user item events without a detail read', async () => {
    const { emit } = installRealtimeWindow()

    const persistedUserMessage: UiMessage = {
      id: 'real-user-message',
      role: 'user',
      text: 'hello optimistic',
      images: [],
      skills: [{ name: 'demo-skill', path: '/tmp/demo-skill/SKILL.md' }],
      fileAttachments: [{ label: 'note.md', path: '/tmp/note.md' }],
      messageType: 'userMessage',
      turnId: 'turn-1',
      turnIndex: 0,
    }
    let resolveTurnStart: (turnId: string) => void = () => {}
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockImplementation(() => new Promise<string>((resolve) => {
      resolveTurnStart = resolve
    }))
    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    state.startRealtimeSync()

    const sendPromise = state.sendMessageToSelectedThread(
      'hello optimistic',
      [],
      [{ name: 'demo-skill', path: '/tmp/demo-skill/SKILL.md' }],
      'steer',
      [{ label: 'note.md', path: '/tmp/note.md', fsPath: '/tmp/note.md' }],
    )
    await Promise.resolve()

    expect(state.messages.value).toHaveLength(1)
    expect(state.messages.value[0]).toMatchObject({
      role: 'user',
      text: 'hello optimistic',
      skills: [{ name: 'demo-skill', path: '/tmp/demo-skill/SKILL.md' }],
      fileAttachments: [{ label: 'note.md', path: '/tmp/note.md' }],
      messageType: 'userMessage.optimistic',
    })

    for (let attempt = 0; attempt < 5 && gatewayMocks.startThreadTurn.mock.calls.length === 0; attempt += 1) {
      await Promise.resolve()
    }
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalled()
    emit('turn/started', { threadId: 'thread-a', turn: { id: 'turn-1' } })
    const params = {
      threadId: 'thread-a', turnId: 'turn-1',
      item: {
        id: 'real-user-message', type: 'userMessage', content: [
          { type: 'text', text: '# Files mentioned by the user:\n## note.md: /tmp/note.md\n## My request for Codex:\nhello optimistic' },
          { type: 'skill', name: 'demo-skill', path: '/tmp/demo-skill/SKILL.md' },
        ],
      },
    }
    emit('item/started', params)
    expect(state.messages.value).toStrictEqual([persistedUserMessage])
    resolveTurnStart('turn-1')
    await sendPromise
    emit('item/completed', params)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(state.messages.value).toStrictEqual([persistedUserMessage])
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each(['turn-1', 'unrelated-turn'])('reconciles inline images rewritten to local URLs only for the submitted turn (%s)', async (turnId) => {
    installTestWindow()
    const persisted: UiMessage = {
      id: 'pasted-image', role: 'user', text: '', messageType: 'userMessage', turnId,
      images: ['/codex-local-image?path=%2Ftmp%2Fcodes-inline-media%2Finline-image-1.png'],
    }
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-1')
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [persisted], inProgress: true, activeTurnId: 'turn-1', hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-1': 0 },
    })
    const state = useDesktopState()
    state.primeSelectedThread('paste')
    await state.sendMessageToSelectedThread('', ['data:image/png;base64,aGVsbG8='])
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    await state.reloadThreadMessages('paste')
    if (turnId === 'turn-1') expect(state.messages.value).toStrictEqual([persisted])
    else expect(state.messages.value.map((message) => message.messageType)).toEqual(['userMessage', 'userMessage.optimistic'])
  })

  it('does not resend an earlier screenshot when an empty attachment selection is retried', async () => {
    installTestWindow()
    const text = 'Check the attached screenshot'
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [uiMessage({ id: 'old', role: 'user', text: 'old', turnId: 'first', images: ['/codex-local-image?path=%2Ftmp%2Fold.png'] })],
      inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: { first: 0 },
    })
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('second')
    const state = useDesktopState()
    state.primeSelectedThread('with-image')
    await state.reloadThreadMessages('with-image')
    const submit = () => state.sendMessageToThread('with-image', text, [])
    await expect(submit()).rejects.toThrow('offline')
    await expect(submit()).resolves.toBe(true)
    expect(gatewayMocks.startThreadTurn.mock.calls.map(call => call.slice(1, 3))).toEqual([[text, []], [text, []]])
    expect(state.messages.value.at(-1)?.images).toBeUndefined()
  })

  it('removes an optimistic image message when persistence adds image-derived file attachments', async () => {
    installTestWindow()

    const imageUrl = '/codex-local-image?path=%2Ftmp%2Fimage.png'
    const persistedUserMessage: UiMessage = {
      id: 'real-user-image-message',
      role: 'user',
      text: 'look at this image',
      images: [imageUrl],
      fileAttachments: [{ label: 'image.png', path: '/tmp/image.png' }],
      messageType: 'userMessage',
      turnId: 'turn-1',
      turnIndex: 0,
    }
    let resolveTurnStart: (turnId: string) => void = () => {}
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockImplementation(() => new Promise<string>((resolve) => {
      resolveTurnStart = resolve
    }))
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [persistedUserMessage],
      inProgress: true,
      activeTurnId: 'turn-1',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-1': 0 },
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-with-image')

    const sendPromise = state.sendMessageToSelectedThread(
      'look at this image',
      [imageUrl],
    )
    await Promise.resolve()

    expect(state.messages.value).toHaveLength(1)
    expect(state.messages.value[0]).toMatchObject({
      role: 'user',
      text: 'look at this image',
      images: [imageUrl],
      messageType: 'userMessage.optimistic',
    })
    expect(state.messages.value[0]?.fileAttachments).toBeUndefined()

    for (let attempt = 0; attempt < 5 && gatewayMocks.startThreadTurn.mock.calls.length === 0; attempt += 1) {
      await Promise.resolve()
    }
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalled()
    resolveTurnStart('turn-1')
    await sendPromise

    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
    await state.reloadThreadMessages('thread-with-image')
    expect(state.messages.value).toStrictEqual([persistedUserMessage])
  })

  it('keeps a repeated submitted message visible until the matching new persisted message arrives', async () => {
    installTestWindow()
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000)

    const historyUserMessage: UiMessage = {
      id: 'history-user-message',
      role: 'user',
      text: 'repeat me',
      messageType: 'userMessage',
      turnId: 'turn-0',
      turnIndex: 0,
    }
    const persistedRepeatedUserMessage: UiMessage = {
      id: 'real-repeated-user-message',
      role: 'user',
      text: 'repeat me',
      messageType: 'userMessage',
      turnId: 'turn-1',
      turnIndex: 1,
    }
    let resolveTurnStart: (turnId: string) => void = () => {}
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.4',
      messages: [historyUserMessage],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-0': 0 },
    })
    gatewayMocks.startThreadTurn.mockImplementation(() => new Promise<string>((resolve) => {
      resolveTurnStart = resolve
    }))
    gatewayMocks.getThreadDetail
      .mockResolvedValueOnce({
        messages: [historyUserMessage],
        inProgress: false,
        activeTurnId: '',
        hasMoreOlder: false,
        turnIndexByTurnId: { 'turn-0': 0 },
      })
      .mockResolvedValue({
        messages: [historyUserMessage, persistedRepeatedUserMessage],
        inProgress: true,
        activeTurnId: 'turn-1',
        hasMoreOlder: false,
        turnIndexByTurnId: { 'turn-0': 0, 'turn-1': 1 },
      })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.loadMessages('thread-a')

    nowSpy.mockReturnValue(4_000)
    const sendPromise = state.sendMessageToSelectedThread('repeat me')
    await Promise.resolve()

    expect(state.messages.value).toHaveLength(2)
    expect(state.messages.value[0]).toStrictEqual(historyUserMessage)
    expect(state.messages.value[1]).toMatchObject({
      role: 'user',
      text: 'repeat me',
      messageType: 'userMessage.optimistic',
    })

    for (let attempt = 0; attempt < 5 && gatewayMocks.startThreadTurn.mock.calls.length === 0; attempt += 1) {
      await Promise.resolve()
    }
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalled()
    resolveTurnStart('turn-1')
    await sendPromise
    await state.loadMessages('thread-a')
    nowSpy.mockRestore()

    expect(state.messages.value).toStrictEqual([
      historyUserMessage,
      persistedRepeatedUserMessage,
    ])
  })
})

describe('steering across history reads', () => {
  const threadId = 'steered-thread'
  const turnId = 'steered-turn'
  const prompt = uiMessage({ id: 'prompt', role: 'user', text: 'Start', turnId, turnIndex: 0 })
  const steer = uiMessage({ id: 'steer', role: 'user', text: 'Continue', turnId, turnIndex: 0 })
  const running = (messages: UiMessage[]) => ({
    messages, inProgress: true, runtimeStatus: 'working', activeTurnId: turnId, hasMoreOlder: false,
    turnIndexByTurnId: { [turnId]: 0 },
  })

  async function open(messages = [prompt]) {
    const { emit } = installRealtimeWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [{ ...thread(threadId, '/tmp/project'), inProgress: true }] }])
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(running(messages))
    const state = useDesktopState()
    state.startRealtimeSync()
    emit('ready', { runtimeId: 'same' })
    await state.selectThread(threadId)
    const item = (type: string, id: string, fields: Record<string, unknown>) => emit(
      fields.status === 'inProgress' ? 'item/started' : 'item/completed', { threadId, turnId, item: { type, id, ...fields } },
    )
    const command = (id: string, status = 'inProgress') => item('commandExecution', id, { command: 'ls', status })
    const comment = (id: string) => item('agentMessage', id, { text: id, phase: 'commentary' })
    const followUp = () => item('userMessage', steer.id, { content: [{ type: 'text', text: steer.text }] })
    const finish = () => {
      item('agentMessage', 'done', { text: 'Done', phase: 'final_answer' })
      emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed', itemsView: 'notLoaded', items: [] } })
    }
    const ids = () => state.messages.value.map((message) => message.id)
    return { state, emit, command, comment, followUp, finish, ids }
  }

  it.each(['history', 'stream'])('places new activity after a %s steer even when the same turn has an earlier final', async (source) => {
    const first = uiMessage({ id: 'first', role: 'assistant', phase: 'final_answer', text: 'First', turnId, turnIndex: 0 })
    const { state, command, comment, followUp, finish, ids } = await open(source === 'history' ? [prompt, first, steer] : [prompt, first])
    if (source === 'stream') followUp()
    command('after', 'completed')
    comment('later')
    const order = ['prompt', 'first', 'steer', 'after', 'later']
    expect(ids()).toEqual(order)
    finish()
    expect(ids()).toEqual([...order, 'turn-summary:' + turnId, 'done'])
    state.stopRealtimeSync()
  })

  it('keeps a restored command before a persisted steer if only that command disappears from a page', async () => {
    const before: UiMessage = {
      id: 'before', role: 'system', text: 'ls', messageType: 'commandExecution', turnId, turnIndex: 0,
      commandExecution: { command: 'ls', status: 'inProgress', aggregatedOutput: '', cwd: null, exitCode: null },
    }
    const { state, ids, command, comment } = await open([prompt, before, steer])
    comment('note')
    command('before', 'completed')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(running([prompt, steer]))
    await state.reloadThreadMessages(threadId)
    expect(ids()).toEqual(['prompt', 'before', 'steer', 'note'])
    state.stopRealtimeSync()
  })

  it('keeps a steer between tool previews when a reconnect page still lacks its user and commentary items', async () => {
    const { state, emit, command, comment, followUp, ids } = await open()
    command('before')
    comment('note')
    followUp()
    command('after')
    const order = ['prompt', 'before', 'note', 'steer', 'after']
    expect(ids()).toEqual(order)
    const tools = state.messages.value.filter((message) => message.commandExecution)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(running([prompt, ...tools]))
    emit('ready', { runtimeId: 'same' })
    await vi.advanceTimersByTimeAsync(100)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    expect(ids()).toEqual(order)
    state.stopRealtimeSync()
  })

  it('keeps the original prompt first when a steer arrives during the first read and the page has no shared item IDs', async () => {
    const { emit } = installRealtimeWindow()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(running([prompt]))
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    const reading = state.loadMessages(threadId)
    emit('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'note', text: 'Working', phase: 'commentary' } })
    emit('item/completed', { threadId, turnId, item: { type: 'userMessage', id: steer.id, content: [{ type: 'text', text: steer.text }] } })
    emit('item/started', { threadId, turnId, item: { type: 'commandExecution', id: 'after', command: 'ls' } })
    await reading
    expect(state.messages.value.map((message) => message.id)).toEqual(['prompt', 'note', 'steer', 'after'])
    state.stopRealtimeSync()
  })

  it('keeps an unpersisted opening prompt before a tool first seen in the reconnect page', async () => {
    const { state, emit, ids } = await open([])
    emit('item/completed', { threadId, turnId, item: { type: 'userMessage', id: 'prompt', content: [{ type: 'text', text: 'Start' }] } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(running([{
      id: 'tool', role: 'system', text: 'ls', messageType: 'commandExecution', turnId, turnIndex: 0,
      commandExecution: { command: 'ls', status: 'inProgress', aggregatedOutput: '', cwd: null, exitCode: null },
    }]))
    await state.reloadThreadMessages(threadId)
    expect(ids()).toEqual(['prompt', 'tool'])
    state.stopRealtimeSync()
  })

  it('keeps the foreground transcript stable while a background command and reply stream', async () => {
    const { state, command, emit, ids } = await open()
    state.primeSelectedThread('foreground')
    emit('turn/started', { threadId: 'foreground', turn: { id: 'visible' } })
    emit('item/agentMessage/delta', { threadId: 'foreground', turnId: 'visible', itemId: 'note', delta: 'Visible' })
    const visible = state.messages.value
    expect(visible.map(row => row.text)).toEqual(['Visible'])

    command('cmd')
    emit('item/commandExecution/outputDelta', { threadId, turnId, itemId: 'cmd', delta: 'background output' })
    emit('item/agentMessage/delta', { threadId, turnId, itemId: 'reply', delta: 'Reply' })
    emit('item/agentMessage/delta', { threadId, turnId, itemId: 'reply', delta: ' continued' })
    expect(state.messages.value).toBe(visible)

    state.primeSelectedThread(threadId)
    expect(ids()).toEqual(['prompt', 'cmd', 'reply'])
    expect(state.messages.value[1].commandExecution?.aggregatedOutput).toBe('background output')
    expect(state.messages.value[2].text).toBe('Reply continued')
    state.stopRealtimeSync()
    expect(ids()).toEqual([])
  })

  it.each(['cached', 'in flight'])('retains background items when returning to a steered thread with history %s', async (mode) => {
    const { state, command, comment, followUp, finish, ids } = await open()
    followUp()
    await state.selectThread('')
    comment('note')
    command('after')
    command('after', 'completed')
    expect(ids()).toEqual([])
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    let resolveRead: (() => void) | undefined
    if (mode === 'in flight') {
      await vi.advanceTimersByTimeAsync(3000)
      gatewayMocks.getThreadDetail.mockImplementationOnce(() => new Promise((resolve) => {
        resolveRead = () => resolve(running([prompt, steer]))
      }))
    }
    const opening = state.selectThread(threadId)
    finish()
    resolveRead?.()
    await opening
    await vi.advanceTimersByTimeAsync(1000)
    expect(ids()).toEqual(['prompt', 'steer', 'note', 'after', 'turn-summary:' + turnId, 'done'])
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(mode === 'cached' ? 1 : 2)
    state.stopRealtimeSync()
  })

  it('keeps foreground projections stable while a new background turn publishes progress and recovers', async () => {
    const { state, emit } = await open()
    emit('item/started', { threadId, turnId, item: { type: 'reasoning', id: 'foreground-reason' } })
    emit('item/reasoning/summaryTextDelta', { threadId, turnId, itemId: 'foreground-reason', delta: 'Foreground work' })
    const foregroundMessages = state.messages.value
    const foregroundOverlay = state.selectedLiveOverlay.value
    const foregroundIndices = state.selectedTurnIndices.value

    const background = { threadId: 'background-thread', turnId: 'background-turn' }
    emit('turn/started', { ...background, turn: { id: background.turnId, status: 'inProgress' } })
    emit('item/started', { ...background, item: { type: 'reasoning', id: 'background-reason' } })
    emit('item/reasoning/summaryTextDelta', { ...background, itemId: 'background-reason', delta: 'Background checking' })
    emit('item/started', { ...background, item: { type: 'commandExecution', id: 'background-command', command: 'pwd', status: 'inProgress' } })
    emit('item/commandExecution/outputDelta', { ...background, itemId: 'background-command', delta: '/fixture' })
    emit('item/agentMessage/delta', { ...background, itemId: 'background-answer', delta: 'Background reply' })
    emit('error', { ...background, error: { message: 'Reconnecting 1/2' }, willRetry: true })
    emit('item/agentMessage/delta', { ...background, itemId: 'background-answer', delta: ' recovered' })
    emit('turn/completed', { ...background, turn: { id: background.turnId, status: 'completed' } })

    expect(state.messages.value).toBe(foregroundMessages)
    expect(state.selectedLiveOverlay.value).toBe(foregroundOverlay)
    expect(state.selectedTurnIndices.value).toBe(foregroundIndices)
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Foreground work')

    state.stopRealtimeSync()
  })

  it('keeps a background final received between idle and turn completion even when history lags', async () => {
    const { state, emit, ids, comment, finish } = await open()
    await state.selectThread('')
    comment('checking')
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    finish()
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...running([prompt]), inProgress: false, activeTurnId: '', runtimeStatus: 'idle' })
    await state.selectThread(threadId)
    expect(ids()).toEqual(['prompt', 'checking', 'turn-summary:' + turnId, 'done'])
    state.stopRealtimeSync()
  })

  it.each(['early user', 'early start'])('keeps late items before the next turn with an %s', async (timing) => {
    const { state, emit, command, comment, ids } = await open()
    emit('turn/started', { threadId, turn: { id: turnId } })
    comment('note')
    command('before', 'completed')
    const earlyUser = timing === 'early user'
    if (earlyUser) {
      emit('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'done', text: 'Done', phase: 'final_answer' } })
    }
    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    const next = { threadId, turnId: 'next' }
    const start = () => emit('turn/started', { ...next, turn: { id: 'next' } })
    if (!earlyUser) start()
    emit('item/completed', { ...next, item: { type: 'userMessage', id: 'new', content: [{ type: 'text', text: 'Next' }] } })
    emit('item/started', { ...next, item: { type: 'commandExecution', id: 'new-cmd', command: 'ls' } })
    comment('late-note')
    command('late-cmd', 'completed')
    if (earlyUser) start()
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
    expect(ids()).toEqual([
      'prompt', 'note', 'before', 'late-note', 'late-cmd', ...(earlyUser ? ['turn-summary:' + turnId, 'done'] : []), 'new', 'new-cmd',
    ])
    expect(state.selectedLiveOverlay.value?.turnId).toBe('next')
    expect(state.selectedThreadInProgress.value).toBe(true)
    state.stopRealtimeSync()
  })
})

describe('paged thread history', () => {
  const id = 'paged'
  const page = (...indices: number[]) => ({
    messages: indices.map((turnIndex) => uiMessage({
      id: 'item-' + turnIndex, role: 'user', text: 'Prompt ' + turnIndex, turnId: 'turn-' + turnIndex, turnIndex,
    })),
    startTurnIndex: indices[0] ?? 0,
    hasMoreOlder: (indices[0] ?? 0) > 0,
    turnIndexByTurnId: Object.fromEntries(indices.map((index) => ['turn-' + index, index])),
    inProgress: false, runtimeStatus: 'idle', activeTurnId: '',
  })

  beforeEach(() => {
    installTestWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread(id, '/tmp/project')] }])
  })

  it('retains loaded pages and their oldest cursor through a switch, refresh and completion', async () => {
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page(4, 5))
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(2, 3, 4)).mockResolvedValueOnce(page(0, 1))
    await state.loadMessages(id)
    await state.loadOlderMessages()
    expect(gatewayMocks.getOlderThreadMessages).toHaveBeenLastCalledWith(id, 'turn-4')
    state.primeSelectedThread('other')
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page(5, 6), inProgress: true, activeTurnId: 'turn-6', runtimeStatus: 'working' })
    await state.reloadThreadMessages(id)
    expect(state.messages.value.map((message) => message.turnIndex)).toEqual([2, 3, 4, 5, 6])
    expect(state.hasMoreOlderMessages.value).toBe(true)
    await state.loadOlderMessages()
    expect(gatewayMocks.getOlderThreadMessages).toHaveBeenLastCalledWith(id, 'turn-2')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page(5, 6))
    await state.loadMessages(id, { force: true, silent: true })
    expect(state.messages.value.map((message) => message.turnIndex)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(state.hasMoreOlderMessages.value).toBe(false)
    await state.loadOlderMessages()
    expect(gatewayMocks.getOlderThreadMessages).toHaveBeenCalledTimes(2)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page(0))
    await state.loadMessages(id, { force: true, replace: true })
    expect(state.messages.value.map((message) => message.turnIndex)).toEqual([0])
  })

  it('keeps the loaded prefix when SSE reconnects to the same or a restarted server', async () => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValue(page(2, 3))
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(0, 1))
    await state.loadMessages(id)
    await state.loadOlderMessages()
    state.startRealtimeSync()
    emit('ready', { runtimeId: 'first' })
    for (const runtimeId of ['first', 'second']) {
      emit('ready', { runtimeId })
      await vi.advanceTimersByTimeAsync(1000)
      expect(state.messages.value.map((message) => message.turnIndex)).toEqual([0, 1, 2, 3])
      expect(state.hasMoreOlderMessages.value).toBe(false)
    }
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(3)
    expect(gatewayMocks.getOlderThreadMessages).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })

  it('pages from the newly visible boundary after missing more than a page during disconnection', async () => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    state.primeSelectedThread(id)
    const turns = Array.from({ length: 22 }, (_, index) => index)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page(...turns.slice(0, 10))).mockResolvedValueOnce(page(...turns.slice(12)))
    await state.loadMessages(id)
    state.startRealtimeSync()
    emit('ready', { runtimeId: 'same' })
    emit('ready', { runtimeId: 'same' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.getOlderThreadMessages).not.toHaveBeenCalled()
    expect(state.hasMoreOlderMessages.value).toBe(true)
    expect(state.messages.value.map((message) => message.turnIndex)).toEqual(turns.slice(12))
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(...turns.slice(2, 12))).mockResolvedValueOnce(page(0, 1))
    await state.loadOlderMessages()
    await state.loadOlderMessages()
    expect(gatewayMocks.getOlderThreadMessages.mock.calls).toEqual([[id, 'turn-12'], [id, 'turn-2']])
    expect(state.messages.value.map((message) => message.turnIndex)).toEqual(turns)
    expect(state.hasMoreOlderMessages.value).toBe(false)
    state.stopRealtimeSync()
  })

  it('does not restore a removed tail when an earlier page settles after an offline rollback to empty', async () => {
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page(2, 3)).mockResolvedValueOnce(page())
    await state.loadMessages(id)
    let finish!: () => void
    gatewayMocks.getOlderThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(page(0, 1)) }))
    const previous = state.loadOlderMessages()
    await state.reloadThreadMessages(id)
    finish()
    await previous
    expect(state.messages.value).toEqual([])
    expect(state.hasMoreOlderMessages.value).toBe(false)
  })

  it('accepts only the older range when a late page overlaps the current turn', async () => {
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page(2, 3)).mockResolvedValueOnce(page(2))
    await state.loadMessages(id)
    let finish!: () => void
    const stale = page(0, 1, 2, 3)
    stale.messages[2] = { ...stale.messages[2], id: 'removed', text: 'Old answer' }
    gatewayMocks.getOlderThreadMessages.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(stale) }))
    const older = state.loadOlderMessages()
    await state.reloadThreadMessages(id)
    finish()
    await older
    expect(state.messages.value.map((message) => message.id)).toEqual(['item-0', 'item-1', 'item-2'])
    expect(state.hasMoreOlderMessages.value).toBe(false)
  })

  it('removes the tail reverted offline while keeping a contiguous loaded prefix and reusing the cut index', async () => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page(4, 5, 6, 7)).mockResolvedValueOnce(page(3, 4, 5))
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(0, 1, 2, 3))
    await state.loadMessages(id)
    await state.loadOlderMessages()
    state.startRealtimeSync()
    emit('ready', { runtimeId: 'same' })
    emit('turn/started', { threadId: id, turn: { id: 'turn-8' } })
    emit('item/agentMessage/delta', { threadId: id, turnId: 'turn-8', itemId: 'discarded', delta: 'Removed' })
    emit('ready', { runtimeId: 'same' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(state.messages.value.map((message) => message.turnIndex)).toEqual([0, 1, 2, 3, 4, 5])
    expect(state.hasMoreOlderMessages.value).toBe(false)
    emit('turn/started', { threadId: id, turn: { id: 'edited' } })
    emit('item/agentMessage/delta', { threadId: id, turnId: 'edited', itemId: 'reply', delta: 'Edited' })
    expect(state.messages.value.at(-1)).toMatchObject({ turnId: 'edited', turnIndex: 6 })
    state.stopRealtimeSync()
  })

  it.each(['before', 'during', 'in snapshot'])('loads a cold transcript with approval changes when the turn ID arrives %s the read', async (arrival) => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    state.primeSelectedThread(id)
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    if (arrival === 'before') emit('turn/started', { threadId: id, turn: { id: 'turn-5' } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page(4, 5), inProgress: true, activeTurnId: 'turn-5', runtimeStatus: 'working' })
    const read = state.loadMessages(id)
    if (arrival === 'during') emit('turn/started', { threadId: id, turn: { id: 'turn-5' } })
    emit('item/agentMessage/delta', { threadId: id, turnId: 'turn-5', itemId: 'answer', delta: 'Ready' })
    emit('thread/status/changed', { threadId: id, status: { type: 'active', activeFlags: ['waitingOnApproval'] } })
    await read
    expect(state.messages.value.map((message) => message.turnIndex)).toEqual([4, 5, 5])
    expect(state.hasMoreOlderMessages.value).toBe(true)
    expect(state.selectedThread.value?.runtimeStatus).toBe('awaiting-approval')
    expect(state.selectedLiveOverlay.value?.turnId).toBe('turn-5')
    state.stopRealtimeSync()
  })

  it('uses the first loaded turn as cursor when an unloaded page omits the current live turn', async () => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    state.primeSelectedThread(id)
    state.startRealtimeSync()
    emit('turn/started', { threadId: id, turn: { id: 'turn-5' } })
    emit('item/agentMessage/delta', { threadId: id, turnId: 'turn-5', itemId: 'answer', delta: 'Here' })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page(3, 4), runtimeStatus: 'notLoaded' })
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(0, 1, 2))
    await state.loadMessages(id)
    expect(state.hasMoreOlderMessages.value).toBe(true)
    await state.loadOlderMessages()
    expect(gatewayMocks.getOlderThreadMessages).toHaveBeenCalledExactlyOnceWith(id, 'turn-3')
    expect(state.messages.value.map((message) => message.turnIndex)).toEqual([0, 1, 2, 3, 4, 5])
    expect(state.selectedLiveOverlay.value?.turnId).toBe('turn-5')
    state.stopRealtimeSync()
  })

  it('restores the preceding page after reverting the earliest visible turn and reuses the cut index', async () => {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page(12, 13)).mockResolvedValueOnce(page(8, 9))
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(10, 11))
    gatewayMocks.resumeThread.mockResolvedValueOnce({ ...page(), model: 'gpt-5.4', historyExcluded: true })
    gatewayMocks.revertThread.mockResolvedValueOnce(undefined)
    await state.loadMessages(id)
    await state.loadOlderMessages()
    state.startRealtimeSync()
    await expect(state.rollbackSelectedThread('turn-10')).resolves.toBe(true)
    expect(gatewayMocks.revertThread).toHaveBeenCalledWith(id, 'turn-10')
    expect(state.messages.value.map((message) => message.turnIndex)).toEqual([8, 9])
    expect(state.hasMoreOlderMessages.value).toBe(true)
    emit('turn/started', { threadId: id, turn: { id: 'edited' } })
    emit('item/agentMessage/delta', { threadId: id, turnId: 'edited', itemId: 'new-reply', delta: 'Corrected' })
    expect(state.messages.value.at(-1)).toMatchObject({ turnId: 'edited', turnIndex: 10 })
    state.stopRealtimeSync()
  })

  it('retains active metadata and history on an explicit writer retry without turns', async () => {
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...page(10, 11), inProgress: true, runtimeStatus: 'working', activeTurnId: 'turn-11',
      activeTurnReasoningSummary: 'Inspecting the result', activeTurnReasoningEffort: 'persistent',
    })
    await state.loadMessages(id)
    state.lockThreadForActiveWriter(id, new Error('thread paged already has an active writer'))
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    gatewayMocks.resumeThread.mockResolvedValueOnce({ ...page(), model: 'gpt-5.4', historyExcluded: true })
    await state.retrySelectedWriterLock()
    expect(state.selectedThreadWriterLocked.value).toBe(false)
    expect(state.selectedLiveOverlay.value).toMatchObject({ turnId: 'turn-11', activityLabel: 'Inspecting the result' })
    expect(state.selectedPersistentTurnStatus.value).not.toBeNull()
    expect(state.messages.value.map((message) => message.turnIndex)).toEqual([10, 11])
    expect(state.hasMoreOlderMessages.value).toBe(true)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)
  })

  it('forks a loaded older turn without changing selection before navigation commits', async () => {
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page(12, 13)).mockResolvedValueOnce(page(9, 10))
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page(10, 11))
    gatewayMocks.forkThread.mockResolvedValueOnce({ threadId: 'forked', cwd: '/tmp/project', model: 'gpt-5.4', messages: [], historyExcluded: true })
    await state.loadMessages(id)
    await state.loadOlderMessages()
    await expect(state.forkThreadFromTurn(id, 10)).resolves.toBe('forked')
    expect(gatewayMocks.forkThread).toHaveBeenCalledWith(id, { lastTurnId: 'turn-10' })
    expect(state.selectedThreadId.value).toBe(id)
    expect(state.messages.value.map(message => message.turnIndex)).toEqual([10, 11, 12, 13])
    expect(gatewayMocks.getThreadDetail.mock.calls).toEqual([[id]])
    // The route watcher opens the branch only after pushing browser history.
    await state.selectThread('forked')
    expect(gatewayMocks.getThreadDetail.mock.calls).toEqual([[id], ['forked']])
    expect(state.messages.value.map((message) => message.turnIndex)).toEqual([9, 10])
    expect(state.hasMoreOlderMessages.value).toBe(true)
    await state.selectThread(id)
    expect(state.messages.value.map(message => message.turnIndex)).toEqual([10, 11, 12, 13])
  })

  it('forks an earlier response without touching the running turn', async () => {
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page(0, 1), inProgress: true, runtimeStatus: 'working', activeTurnId: 'turn-1' })
    gatewayMocks.forkThread.mockResolvedValueOnce({ threadId: 'forked', cwd: '/tmp/project', model: 'gpt-5.4' })
    await state.loadMessages(id)
    await expect(state.forkThreadFromTurn(id, 1)).resolves.toBe('')
    await expect(state.forkThreadFromTurn(id, 0)).resolves.toBe('forked')
    expect(gatewayMocks.forkThread).toHaveBeenCalledExactlyOnceWith(id, { lastTurnId: 'turn-0' })
    expect(state.selectedLiveOverlay.value?.turnId).toBe('turn-1')
    expect(state.selectedThreadInProgress.value).toBe(true)
  })

  it.each(['response', 'whole'])('keeps a new selection when a delayed %s fork succeeds', async kind => {
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page(0)).mockResolvedValueOnce(page(2))
    await state.loadMessages(id)
    let finish!: () => void
    gatewayMocks.forkThread.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ threadId: 'forked', cwd: '/tmp/project', model: 'gpt-5.4', historyExcluded: true })
    }))
    const fork = kind === 'response' ? state.forkThreadFromTurn(id, 0) : state.forkThreadById(id)
    await state.selectThread('other')
    finish()
    await expect(fork).resolves.toBe('forked')
    expect(state.selectedThreadId.value).toBe('other')
    expect(state.messages.value.map(message => message.turnIndex)).toEqual([2])
    expect(gatewayMocks.getThreadDetail.mock.calls).toEqual([[id], ['other']])
    // A list snapshot can predate the newly created branch.
    expect(state.projectGroups.value.some(group => group.threads.some(thread => thread.id === 'forked'))).toBe(true)
  })
})

describe('history message editing', () => {
  it('sends the edited turn to the original thread after selection changes during restore', async () => {
    installTestWindow()
    const historyMessages: UiMessage[] = [
      uiMessage({
        id: 'history-user-turn',
        role: 'user',
        text: 'old prompt',
        turnId: 'history-turn',
        turnIndex: 0,
      }),
      uiMessage({
        id: 'history-assistant-turn',
        role: 'assistant',
        text: 'old answer',
        turnId: 'history-turn',
        turnIndex: 0,
      }),
    ]
    let resolveInitialResume: (value: {
      model: string
      messages: UiMessage[]
      inProgress: boolean
      activeTurnId: string
      hasMoreOlder: boolean
      turnIndexByTurnId: Record<string, number>
    }) => void = () => {}

    setupRefreshMocks([
      {
        projectName: 'alpha',
        threads: [
          thread('thread-a', '/tmp/alpha'),
          thread('thread-b', '/tmp/alpha'),
        ],
      },
    ])
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadDetail.mockImplementation(async (threadId: string) => ({
      messages: threadId === 'thread-a' ? historyMessages : [],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: threadId === 'thread-a' ? { 'history-turn': 0 } : {},
    }))
    gatewayMocks.resumeThread
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveInitialResume = resolve
      }))
      .mockResolvedValue({
        model: 'gpt-5.4',
        messages: [],
        inProgress: false,
        activeTurnId: '',
        hasMoreOlder: false,
        turnIndexByTurnId: {},
      })
    gatewayMocks.revertThread.mockResolvedValue([])
    gatewayMocks.startThreadTurn.mockResolvedValue('edited-turn')

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })

    const rollbackPromise = state.rollbackSelectedThread('history-turn')
    await Promise.resolve()
    state.primeSelectedThread('thread-b')
    resolveInitialResume({
      model: 'gpt-5.4',
      messages: historyMessages,
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'history-turn': 0 },
    })

    await expect(rollbackPromise).resolves.toBe(true)
    await state.sendMessageToThread(
      'thread-a',
      'edited prompt',
      [],
      [],
      [],
      {
        collaborationMode: 'default',
        reasoningEffort: 'medium',
      },
    )

    expect(state.selectedThreadId.value).toBe('thread-b')
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.resumeThread.mock.invocationCallOrder[0]).toBeLessThan(
      gatewayMocks.revertThread.mock.invocationCallOrder[0],
    )
    expect(gatewayMocks.revertThread.mock.invocationCallOrder[0]).toBeLessThan(
      gatewayMocks.resumeThread.mock.invocationCallOrder[1],
    )
    expect(gatewayMocks.resumeThread.mock.invocationCallOrder[1]).toBeLessThan(
      gatewayMocks.startThreadTurn.mock.invocationCallOrder[0],
    )
    expect(gatewayMocks.startThreadTurn).toHaveBeenLastCalledWith(
      'thread-a',
      'edited prompt',
      [],
      'gpt-5.4',
      'medium',
      undefined,
      [],
      'default',
    )
  })

  it('resumes a previously restored thread again after rollback before sending the edited turn', async () => {
    installTestWindow()
    const historyMessages: UiMessage[] = [
      uiMessage({
        id: 'user-turn-1',
        role: 'user',
        text: 'first prompt',
        turnId: 'turn-1',
        turnIndex: 0,
      }),
      uiMessage({
        id: 'assistant-turn-1',
        role: 'assistant',
        text: 'first answer',
        turnId: 'turn-1',
        turnIndex: 0,
      }),
      uiMessage({
        id: 'user-turn-2',
        role: 'user',
        text: 'old prompt',
        turnId: 'turn-2',
        turnIndex: 1,
      }),
      uiMessage({
        id: 'assistant-turn-2',
        role: 'assistant',
        text: 'old answer',
        turnId: 'turn-2',
        turnIndex: 1,
      }),
    ]
    let emitNotification: (notification: { method: string; params?: unknown; atIso?: string }) => void = () => {}

    setupRefreshMocks([
      {
        projectName: 'alpha',
        threads: [thread('thread-a', '/tmp/alpha')],
      },
    ])
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      emitNotification = callback
      return vi.fn()
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: historyMessages,
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-1': 0, 'turn-2': 1 },
    })
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn
      .mockResolvedValueOnce('turn-3')
      .mockResolvedValueOnce('turn-4')
    gatewayMocks.revertThread.mockResolvedValue(historyMessages.slice(0, 2))

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()

    await state.sendMessageToSelectedThread('warm up restore state')
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)

    emitNotification({
      method: 'turn/completed',
      params: {
        threadId: 'thread-a',
        turnId: 'turn-3',
        turn: { id: 'turn-3', status: 'completed' },
      },
      atIso: '2026-07-07T10:00:00.000Z',
    })

    await expect(state.rollbackSelectedThread('turn-2')).resolves.toBe(true)
    await state.sendMessageToSelectedThread('edited prompt')

    expect(gatewayMocks.revertThread).toHaveBeenCalledWith('thread-a', 'turn-2')
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.startThreadTurn).toHaveBeenLastCalledWith(
      'thread-a',
      'edited prompt',
      [],
      'gpt-5.4',
      'medium',
      undefined,
      [],
      'default',
    )
  })

  it('restores an unresumed latest thread before rollback, then clears stale in-progress state before sending the edited turn', async () => {
    installTestWindow()
    const latestThreadMessages: UiMessage[] = [
      uiMessage({
        id: 'latest-user-turn',
        role: 'user',
        text: 'old latest prompt',
        turnId: 'turn-latest',
        turnIndex: 0,
      }),
      uiMessage({
        id: 'latest-assistant-turn',
        role: 'assistant',
        text: 'old latest answer',
        turnId: 'turn-latest',
        turnIndex: 0,
      }),
    ]

    setupRefreshMocks([
      {
        projectName: 'alpha',
        threads: [thread('thread-latest', '/tmp/alpha')],
      },
    ])
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: latestThreadMessages,
      inProgress: true,
      activeTurnId: 'turn-latest',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-latest': 0 },
    })
    gatewayMocks.revertThread.mockResolvedValue([])
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-edited')

    const state = useDesktopState()
    state.primeSelectedThread('thread-latest')
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })

    expect(state.selectedThreadInProgress.value).toBe(true)

    await expect(state.rollbackSelectedThread('turn-latest')).resolves.toBe(true)

    expect(state.selectedThreadInProgress.value).toBe(false)

    await state.sendMessageToSelectedThread('edited latest prompt')

    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.resumeThread.mock.invocationCallOrder[0]).toBeLessThan(
      gatewayMocks.revertThread.mock.invocationCallOrder[0],
    )
    expect(gatewayMocks.revertThread.mock.invocationCallOrder[0]).toBeLessThan(
      gatewayMocks.resumeThread.mock.invocationCallOrder[1],
    )
    expect(gatewayMocks.startThreadTurn).toHaveBeenLastCalledWith(
      'thread-latest',
      'edited latest prompt',
      [],
      'gpt-5.4',
      'medium',
      undefined,
      [],
      'default',
    )
  })

  it('shows restoring thread activity while rollback restores an unresumed history thread', async () => {
    installTestWindow()
    const historyMessages: UiMessage[] = [
      uiMessage({
        id: 'history-user-turn',
        role: 'user',
        text: 'old prompt',
        turnId: 'history-turn',
        turnIndex: 0,
      }),
      uiMessage({
        id: 'history-assistant-turn',
        role: 'assistant',
        text: 'old answer',
        turnId: 'history-turn',
        turnIndex: 0,
      }),
    ]
    let resolveResumeThread: (value: {
      model: string
      messages: UiMessage[]
      inProgress: boolean
      activeTurnId: string
      hasMoreOlder: boolean
      turnIndexByTurnId: Record<string, number>
    }) => void = () => {}

    setupRefreshMocks([
      {
        projectName: 'alpha',
        threads: [thread('thread-history-wait', '/tmp/alpha')],
      },
    ])
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: historyMessages,
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'history-turn': 0 },
    })
    gatewayMocks.resumeThread.mockImplementation(() => new Promise((resolve) => {
      resolveResumeThread = resolve
    }))
    gatewayMocks.revertThread.mockResolvedValue([])

    const state = useDesktopState()
    state.primeSelectedThread('thread-history-wait')
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })

    const rollbackPromise = state.rollbackSelectedThread('history-turn')
    await Promise.resolve()

    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedLiveOverlay.value).toMatchObject({
      activityLabel: 'Restoring thread',
      errorText: '',
    })

    resolveResumeThread({
      model: 'gpt-5.4',
      messages: historyMessages,
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'history-turn': 0 },
    })
    await expect(rollbackPromise).resolves.toBe(true)

    expect(state.selectedLiveOverlay.value).toBe(null)
  })

  it('restores each selected old thread before rollback when editing multiple history threads in sequence', async () => {
    installTestWindow()
    const firstThreadMessages: UiMessage[] = [
      uiMessage({
        id: 'first-user-turn',
        role: 'user',
        text: 'first old prompt',
        turnId: 'first-turn',
        turnIndex: 0,
      }),
      uiMessage({
        id: 'first-assistant-turn',
        role: 'assistant',
        text: 'first old answer',
        turnId: 'first-turn',
        turnIndex: 0,
      }),
    ]
    const secondThreadMessages: UiMessage[] = [
      uiMessage({
        id: 'second-user-turn-1',
        role: 'user',
        text: 'second first prompt',
        turnId: 'second-turn-1',
        turnIndex: 0,
      }),
      uiMessage({
        id: 'second-assistant-turn-1',
        role: 'assistant',
        text: 'second first answer',
        turnId: 'second-turn-1',
        turnIndex: 0,
      }),
      uiMessage({
        id: 'second-user-turn-2',
        role: 'user',
        text: 'second old prompt',
        turnId: 'second-turn-2',
        turnIndex: 1,
      }),
      uiMessage({
        id: 'second-assistant-turn-2',
        role: 'assistant',
        text: 'second old answer',
        turnId: 'second-turn-2',
        turnIndex: 1,
      }),
    ]

    setupRefreshMocks([
      {
        projectName: 'alpha',
        threads: [
          thread('thread-first-old', '/tmp/alpha'),
          thread('thread-second-old', '/tmp/alpha'),
        ],
      },
    ])
    gatewayMocks.getPendingServerRequests.mockResolvedValue([])
    gatewayMocks.getThreadDetail.mockImplementation(async (threadId: string) => {
      if (threadId === 'thread-second-old') {
        return {
          messages: secondThreadMessages,
          inProgress: false,
          activeTurnId: '',
          hasMoreOlder: false,
          turnIndexByTurnId: { 'second-turn-1': 0, 'second-turn-2': 1 },
        }
      }
      return {
        messages: firstThreadMessages,
        inProgress: false,
        activeTurnId: '',
        hasMoreOlder: false,
        turnIndexByTurnId: { 'first-turn': 0 },
      }
    })
    gatewayMocks.resumeThread.mockImplementation(async (threadId: string) => ({
      model: 'gpt-5.4',
      messages: threadId === 'thread-second-old' ? secondThreadMessages : firstThreadMessages,
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: threadId === 'thread-second-old'
        ? { 'second-turn-1': 0, 'second-turn-2': 1 }
        : { 'first-turn': 0 },
    }))
    gatewayMocks.revertThread.mockImplementation(async (threadId: string) => (
      threadId === 'thread-second-old' ? secondThreadMessages.slice(0, 2) : []
    ))
    gatewayMocks.startThreadTurn.mockImplementation(async (threadId: string) => (
      threadId === 'thread-second-old' ? 'second-edited-turn' : 'first-edited-turn'
    ))

    const state = useDesktopState()
    state.primeSelectedThread('thread-first-old')
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })

    await expect(state.rollbackSelectedThread('first-turn')).resolves.toBe(true)
    await state.sendMessageToSelectedThread('first edited prompt')

    await state.selectThread('thread-second-old')
    await expect(state.rollbackSelectedThread('second-turn-2')).resolves.toBe(true)
    await state.sendMessageToSelectedThread('second edited prompt')

    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(4)
    expect(gatewayMocks.revertThread).toHaveBeenNthCalledWith(2, 'thread-second-old', 'second-turn-2')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.resumeThread.mock.invocationCallOrder[2]).toBeLessThan(
      gatewayMocks.revertThread.mock.invocationCallOrder[1],
    )
    expect(gatewayMocks.revertThread.mock.invocationCallOrder[1]).toBeLessThan(
      gatewayMocks.resumeThread.mock.invocationCallOrder[3],
    )
    expect(gatewayMocks.resumeThread.mock.invocationCallOrder[3]).toBeLessThan(
      gatewayMocks.startThreadTurn.mock.invocationCallOrder[1],
    )
    expect(gatewayMocks.startThreadTurn).toHaveBeenLastCalledWith(
      'thread-second-old',
      'second edited prompt',
      [],
      'gpt-5.4',
      'medium',
      undefined,
      [],
      'default',
    )
  })
})

describe('new thread activity', () => {
  it('shows explicit Codex names over cached titles but keeps a newer rename while the list is stale', async () => {
    const { emit } = installRealtimeWindow()
    const id = 'title-conflict'
    const listed = {
      id, cwd: '/tmp/project', preview: 'Original prompt', path: null, createdAt: 1, updatedAt: 2,
      cliVersion: 'test', source: 'cli' as const, gitInfo: null, modelProvider: 'openai', turns: [],
      name: 'Generated title',
    }
    setupRefreshMocks(normalizeThreadGroupsV2({ data: [listed], nextCursor: null }))
    gatewayMocks.getThreadTitleCache.mockResolvedValueOnce({ titles: { [id]: 'Old cached title' }, order: [id] })
    const state = useDesktopState()
    const refresh = { includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true }
    await state.refreshAll(refresh)
    expect(state.selectedThread.value?.title).toBe('Generated title')
    state.startRealtimeSync()
    emit('thread/name/updated', { threadId: id, threadName: 'New name' })
    await state.refreshAll(refresh)
    expect(state.selectedThread.value?.title).toBe('New name')
    state.stopRealtimeSync()
  })

  it('adopts missed renames on reconnect without losing names received during the list read', async () => {
    const { emit } = installRealtimeWindow()
    const page = (title: string) => ({
      groups: [{ projectName: '/tmp/project', threads: ['missed', 'live', 'duplicate'].map(id => ({
        ...thread(id, '/tmp/project'), title, hasExplicitTitle: true,
      })) }],
      nextCursor: null,
    })
    setupRefreshMocks(page('Original').groups)
    gatewayMocks.getThreadDetail.mockResolvedValue({ messages: [], inProgress: false, activeTurnId: '', turnIndexByTurnId: {} })
    const state = useDesktopState()
    const refresh = { includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true }
    await state.refreshAll(refresh)
    state.startRealtimeSync()
    emit('ready', { runtimeId: 'first' })
    const rename = (threadId: string, threadName: string) => emit('thread/name/updated', { threadId, threadName })
    for (const id of ['missed', 'live', 'duplicate']) rename(id, 'Generated')
    let finish!: (value: ReturnType<typeof page>) => void
    gatewayMocks.getThreadGroupsPage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    emit('ready', { runtimeId: 'first' })
    await vi.advanceTimersByTimeAsync(0)
    rename('live', 'New rename')
    rename('duplicate', 'Generated')
    finish(page('Changed offline'))
    await vi.advanceTimersByTimeAsync(0)
    const rows = state.projectGroups.value.flatMap(group => group.threads)
    expect(Object.fromEntries(rows.map(row => [row.id, row.title]))).toEqual({
      missed: 'Changed offline', live: 'New rename', duplicate: 'Generated',
    })
    state.stopRealtimeSync()
  })

  it('keeps the live title through a stale pre-reconnect read and a nameless page until an older page confirms it', async () => {
    const { emit } = installRealtimeWindow()
    const groups = (title?: string) => [{ projectName: '/tmp/project', threads: [{
      ...thread('older', '/tmp/project'), title: title ?? 'Preview', hasExplicitTitle: Boolean(title),
    }] }]
    setupRefreshMocks(groups())
    gatewayMocks.getThreadGroupsPage.mockResolvedValueOnce({ groups: groups(), nextCursor: 'older' })
    gatewayMocks.getThreadDetail.mockResolvedValue({ messages: [], inProgress: false, activeTurnId: '', turnIndexByTurnId: {} })
    const state = useDesktopState()
    const refresh = { includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true }
    await state.refreshAll(refresh)
    state.startRealtimeSync()
    emit('ready', {})
    emit('thread/name/updated', { threadId: 'older', threadName: 'Generated' })
    let finish!: () => void
    gatewayMocks.getThreadGroupsPage
      .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({ groups: groups('Stale'), nextCursor: 'older' }) }))
      .mockResolvedValueOnce({ groups: groups(), nextCursor: 'older' })
      .mockResolvedValueOnce({ groups: groups('Changed offline'), nextCursor: null })
    const stale = state.refreshAll(refresh)
    await vi.advanceTimersByTimeAsync(0)
    emit('ready', {})
    finish()
    await stale
    await vi.advanceTimersByTimeAsync(0)
    expect(state.selectedThread.value?.title).toBe('Generated')
    expect(state.hasMoreThreadHistory.value).toBe(true)
    await state.loadMoreThreadHistory()
    expect(state.selectedThread.value?.title).toBe('Changed offline')
    state.stopRealtimeSync()
  })

  it('does not request a title for an unaccepted first turn', async () => {
    installTestWindow()
    setupRefreshMocks([])
    gatewayMocks.startThread.mockResolvedValueOnce({ threadId: 'unaccepted', model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('Turn failed'))
    const state = useDesktopState()
    await state.sendMessageToNewThread('Not accepted', '/tmp/app')
    await vi.waitFor(() => expect(state.isSendingMessage.value).toBe(false))
    expect(gatewayMocks.generateThreadTitle).not.toHaveBeenCalled()
  })

  it.each([true, false])('starts a single first turn before activating its goal (goal accepted: %s)', async (accepted) => {
    installTestWindow()
    setupRefreshMocks([])
    const id = 'thread-goal-new'
    const objective = '继续推进开发'
    gatewayMocks.startThread.mockResolvedValueOnce({ threadId: id, model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('first')
    const goal = goalSnapshot(id, objective)
    goalMocks.getThreadGoal.mockResolvedValueOnce(null)
    if (accepted) goalMocks.setThreadGoal.mockResolvedValueOnce(goal)
    else goalMocks.setThreadGoal.mockRejectedValueOnce(new Error('Goal failed'))
    const state = useDesktopState()
    const sent = state.sendMessageToNewThread(objective, '/tmp/app', [], [], [], { goalObjective: objective })
    if (accepted) {
      await expect(sent).resolves.toBe(id)
      expect(state.selectedThreadGoal.value).toEqual(goal)
    } else {
      await expect(sent).rejects.toBeInstanceOf(ThreadGoalSubmissionError)
      await expect(sent).rejects.toMatchObject({ threadId: id, message: 'Goal failed' })
      expect(state.selectedThreadGoal.value).toBeNull()
    }
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.isSendingMessage.value).toBe(false)
    expect(gatewayMocks.generateThreadTitle).toHaveBeenCalledExactlyOnceWith(id, objective, '/tmp/app')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.startThreadTurn.mock.calls[0].slice(0, 2)).toEqual([id, objective])
    expect(gatewayMocks.startThreadTurn.mock.invocationCallOrder[0]).toBeLessThan(goalMocks.setThreadGoal.mock.invocationCallOrder[0])
    expect(goalMocks.setThreadGoal).toHaveBeenCalledExactlyOnceWith(id, { objective, status: 'active', tokenBudget: null })
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.getThreadDetail).not.toHaveBeenCalled()
  })

  it('preserves a goal set elsewhere after the first /goal turn started', async () => {
    installTestWindow()
    setupRefreshMocks([])
    const id = 'goal-set-elsewhere'
    const objective = 'Verify the layout'
    gatewayMocks.startThread.mockResolvedValueOnce({ threadId: id, model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('first')
    const external = { ...goalSnapshot(id, 'External goal'), tokenBudget: 20_000 }
    goalMocks.getThreadGoal.mockResolvedValueOnce(external)
    const state = useDesktopState()
    await expect(state.sendMessageToNewThread(objective, '/tmp/app', [], [], [], { goalObjective: objective }))
      .rejects.toThrow('goal has changed')
    expect(state.selectedThreadGoal.value).toEqual(external)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
    expect(goalMocks.clearThreadGoal).not.toHaveBeenCalled()
  })

  it('keeps the current selection and submitted run config when thread creation finishes later', async () => {
    installTestWindow()
    let resolveStartThread: (value: { threadId: string; model: string }) => void = () => {}

    setupRefreshMocks([])
    gatewayMocks.startThread.mockImplementation(() => new Promise((resolve) => {
      resolveStartThread = resolve
    }))
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-new')

    const state = useDesktopState()
    state.setSelectedReasoningEffort('high')
    state.setSelectedCollaborationMode('plan')

    const sendPromise = state.sendMessageToNewThread(
      'start a background task',
      '/tmp/alpha',
      [],
      [],
      [],
      {
        selectCreatedThread: false,
        reasoningEffort: 'high',
        collaborationMode: 'plan',
      },
    )
    await Promise.resolve()

    state.primeSelectedThread('thread-b')
    state.setSelectedReasoningEffort('low')
    state.setSelectedCollaborationMode('default')
    resolveStartThread({ threadId: 'thread-new', model: 'gpt-5.4' })

    await expect(sendPromise).resolves.toBe('thread-new')

    expect(state.selectedThreadId.value).toBe('thread-b')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith(
      'thread-new',
      'start a background task',
      [],
      'gpt-5.4',
      'high',
      undefined,
      [],
      'plan',
    )
  })

  it('shows starting thread activity while the first new-thread request is creating the thread', async () => {
    installTestWindow()
    let resolveStartThread: (value: { threadId: string; model: string }) => void = () => {}

    setupRefreshMocks([])
    gatewayMocks.startThread.mockImplementation(() => new Promise((resolve) => {
      resolveStartThread = resolve
    }))
    gatewayMocks.startThreadTurn.mockImplementation(() => new Promise(() => {}))

    const state = useDesktopState()

    const sendPromise = state.sendMessageToNewThread('start a new task', '/tmp/alpha')
    await Promise.resolve()

    expect(state.newThreadLiveOverlay.value).toMatchObject({
      activityLabel: 'Starting thread',
      activityDetails: [],
      errorText: '',
    })

    resolveStartThread({ threadId: 'thread-new', model: 'gpt-5.4' })

    await expect(sendPromise).resolves.toBe('thread-new')

    expect(state.newThreadLiveOverlay.value).toBe(null)
    expect(state.selectedLiveOverlay.value).toMatchObject({
      activityLabel: 'Thinking',
      activityDetails: [],
      errorText: '',
    })
  })
})

describe('Codex CLI restart state', () => {
  it('requires inline confirmation before restarting and refreshing app-server backed state', async () => {
    installTestWindow()
    setupRefreshMocks([])

    const state = useDesktopState()

    await state.restartCodexCliFromSettings()

    expect(state.isCodexCliRestartConfirming.value).toBe(true)
    expect(state.codexCliRestartMessage.value).toBe('Click again to restart Codex CLI. Finish all running turns and pending requests first.')
    expect(gatewayMocks.restartCodexCli).not.toHaveBeenCalled()

    await state.restartCodexCliFromSettings()

    expect(gatewayMocks.restartCodexCli).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.getThreadGroupsPage).toHaveBeenCalled()
    expect(gatewayMocks.getCurrentModelConfig).toHaveBeenCalled()
    expect(gatewayMocks.getEffectiveModelCatalog).toHaveBeenCalled()
    expect(gatewayMocks.getAvailableCollaborationModes).toHaveBeenCalled()
    expect(gatewayMocks.getSkillsList).toHaveBeenCalled()
    expect(gatewayMocks.getAccountRateLimits).toHaveBeenCalled()
    expect(state.isCodexCliRestartConfirming.value).toBe(false)
    expect(state.isRestartingCodexCli.value).toBe(false)
    expect(state.codexCliRestartMessage.value).toBe('Codex CLI restarted.')
    expect(state.codexCliRestartError.value).toBe('')
  })

  it('keeps confirmation available and surfaces restart failures', async () => {
    installTestWindow()
    gatewayMocks.restartCodexCli.mockRejectedValue(new Error('restart failed'))

    const state = useDesktopState()

    await state.restartCodexCliFromSettings()
    await state.restartCodexCliFromSettings()

    expect(gatewayMocks.restartCodexCli).toHaveBeenCalledTimes(1)
    expect(state.isCodexCliRestartConfirming.value).toBe(false)
    expect(state.isRestartingCodexCli.value).toBe(false)
    expect(state.codexCliRestartError.value).toBe('restart failed')
    expect(state.codexCliRestartMessage.value).toBe('')
  })

  it('reloads the selected thread messages after clearing restart runtime state', async () => {
    installTestWindow({
      'codex-web-local.selected-thread-id.v1': 'thread-a',
    })
    const groups: UiProjectGroup[] = [
      {
        projectName: 'alpha',
        threads: [thread('thread-a', '/tmp/alpha')],
      },
    ]
    setupRefreshMocks(groups)
    gatewayMocks.resumeThread.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [
        uiMessage({
          id: 'message-a',
          role: 'assistant',
          text: 'loaded',
          turnId: 'turn-1',
        }),
      ],
      inProgress: false,
      activeTurnId: '',
      hasMoreOlder: false,
      turnIndexByTurnId: { 'turn-1': 0 },
    })

    const state = useDesktopState()
    state.primeSelectedThread('thread-a')
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(1)

    await state.restartCodexCliFromSettings()
    await state.restartCodexCliFromSettings()

    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    expect(state.messages.value).toHaveLength(1)
    expect(state.messages.value[0]?.text).toBe('loaded')
  })
})

describe('Codex CLI availability', () => {
  it('surfaces a chat runtime error when the app-server bridge cannot find Codex CLI', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockRejectedValue(new Error('Codex CLI is not available. Install @openai/codex or set CODES_CODEX_COMMAND.'))

    const state = useDesktopState()

    await state.refreshAll({ awaitAncillaryRefreshes: true })

    expect(state.codexCliMissingError.value).toBe('Codex CLI not found. Install @openai/codex or set CODES_CODEX_COMMAND.')
  })

  it('clears a previous Codex CLI missing banner when a later refresh fails for another reason', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage
      .mockRejectedValueOnce(new Error('Codex CLI is not available. Install @openai/codex or set CODES_CODEX_COMMAND.'))
      .mockRejectedValueOnce(new Error('Connection lost'))

    const state = useDesktopState()

    await state.refreshAll({ awaitAncillaryRefreshes: true })
    expect(state.codexCliMissingError.value).toBe('Codex CLI not found. Install @openai/codex or set CODES_CODEX_COMMAND.')

    await state.refreshAll({ awaitAncillaryRefreshes: true })
    expect(state.error.value).toBe('Connection lost')
    expect(state.codexCliMissingError.value).toBe('')
  })
})

describe('model selection', () => {
  async function openRunningThread() {
    const { emit } = installRealtimeWindow()
    const threadId = 'running-model'
    setupRefreshMocks([{ projectName: 'project', threads: [thread(threadId, '/tmp/project')] }])
    gatewayMocks.steerThreadTurn.mockReset().mockResolvedValue('turn-running')
    gatewayMocks.updateThreadRunSettings.mockReset().mockResolvedValue(undefined)
    gatewayMocks.updateTurnRunSettings.mockReset().mockResolvedValue(undefined)
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({ options: [modelOption('gpt-5.4'), modelOption('new-model')] })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      context: { model: 'gpt-5.4', effort: 'medium', cwd: '/tmp/project', parentThreadId: '', agentNickname: '' },
      messages: [], inProgress: true, activeTurnId: 'turn-running', hasMoreOlder: false, turnIndexByTurnId: { 'turn-running': 0 },
    })
    const state = useDesktopState()
    await state.refreshAll({ awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    return { state, threadId, emit }
  }

  async function openQueuedModelConflict() {
    const running = await openRunningThread()
    const { state, threadId } = running
    gatewayMocks.isStepModelSwitchingEnabled.mockResolvedValue(false)
    state.setSelectedModelId('new-model')
    const text = 'Use the queued model'
    await state.sendMessageToSelectedThread(text, [], [], 'queue')
    const id = state.selectedThreadQueuedMessages.value[0]!.id
    await state.steerQueuedMessage(id)
    expect(state.selectedSteerConflict.value).toMatchObject({ threadId, turnId: 'turn-running', queueId: id })
    return { ...running, id, text }
  }

  it.each(['SSE', 'turn mismatch'])('steers into a new Goal turn discovered via %s without reapplying unchanged settings', async source => {
    const { state, threadId, emit } = await openRunningThread()
    emit('thread/goal/updated', { threadId, goal: goalSnapshot(threadId, 'Keep working') })
    if (source === 'SSE') {
      emit('turn/completed', { threadId, turn: { id: 'turn-running', status: 'completed' } })
      emit('turn/started', { threadId, turn: { id: 'goal-next', status: 'inProgress' } })
    } else {
      gatewayMocks.steerThreadTurn.mockRejectedValueOnce(new Error('expected active turn id turn-running but found goal-next'))
    }
    gatewayMocks.steerThreadTurn.mockResolvedValueOnce('goal-next')
    await state.sendMessageToSelectedThread('Check the tests too', [], [], 'queue')
    const id = state.selectedThreadQueuedMessages.value[0]!.id
    await state.steerQueuedMessage(id)
    expect(gatewayMocks.isStepModelSwitchingEnabled).not.toHaveBeenCalled()
    expect(gatewayMocks.updateThreadRunSettings).not.toHaveBeenCalled()
    expect(gatewayMocks.updateTurnRunSettings).not.toHaveBeenCalled()
    expect(gatewayMocks.steerThreadTurn.mock.calls.map(([, turnId]) => turnId)).toEqual(
      source === 'SSE' ? ['goal-next'] : ['turn-running', 'goal-next'],
    )
    expect(gatewayMocks.steerThreadTurn).toHaveBeenLastCalledWith(threadId, 'goal-next',
      expect.objectContaining({ text: 'Check the tests too' }), id)
    expect(state.selectedThreadQueuedMessages.value).toEqual([])
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('updates both future and active turn settings before a steer after switching models', async () => {
    const { state } = await openRunningThread()
    state.setSelectedModelId('new-model')
    await state.sendMessageToThread('running-model', 'Use the new model')
    expect(gatewayMocks.updateTurnRunSettings).toHaveBeenCalledExactlyOnceWith('running-model', 'turn-running', {
      modelId: 'new-model', reasoningEffort: 'medium',
    })
    expect(gatewayMocks.updateThreadRunSettings).toHaveBeenCalledExactlyOnceWith('running-model', {
      modelId: 'new-model', reasoningEffort: 'medium', collaborationMode: 'default',
    })
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.isStepModelSwitchingEnabled.mock.invocationCallOrder[0]).toBeLessThan(gatewayMocks.updateTurnRunSettings.mock.invocationCallOrder[0])
    expect(gatewayMocks.updateTurnRunSettings.mock.invocationCallOrder[0]).toBeLessThan(gatewayMocks.steerThreadTurn.mock.invocationCallOrder[0])
    await state.sendMessageToThread('running-model', 'Use the new model again')
    expect(gatewayMocks.isStepModelSwitchingEnabled).toHaveBeenCalledExactlyOnceWith('running-model')
    expect(gatewayMocks.updateThreadRunSettings).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.updateTurnRunSettings).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(2)
    state.stopRealtimeSync()
  })

  it('removes the optimistic steer and does not steer when active turn settings are unavailable', async () => {
    const { state, threadId } = await openRunningThread()
    gatewayMocks.updateTurnRunSettings.mockRejectedValueOnce(new Error('target unavailable'))
    state.setSelectedModelId('new-model')
    await expect(state.sendMessageToThread(threadId, 'Keep this draft')).rejects.toThrow('target unavailable')
    expect(gatewayMocks.steerThreadTurn).not.toHaveBeenCalled()
    expect(state.messages.value).toEqual([])
    state.stopRealtimeSync()
  })

  it('keeps the draft and offers a choice when the server rejects a change after a positive capability check', async () => {
    const { state, threadId } = await openRunningThread()
    const submissions = createDraftSubmissions()
    const clearDraft = vi.fn()
    state.setSelectedReasoningEffort('high')
    gatewayMocks.updateTurnRunSettings.mockRejectedValueOnce(new Error('turn settings updates require the step_model_switching feature'))
    const send = (useCurrentTurnSettings = false) => submissions.submit(threadId, () => state.sendMessageToThread(
      threadId, 'Keep this draft', [], [], [], { useCurrentTurnSettings },
    ), clearDraft)
    await expect(send()).resolves.toBe(false)
    expect(clearDraft).not.toHaveBeenCalled()
    expect(submissions.isPending(threadId)).toBe(false)
    expect(gatewayMocks.isStepModelSwitchingEnabled).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(gatewayMocks.updateTurnRunSettings).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.steerThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(state.messages.value).toEqual([])
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedSteerConflict.value).toMatchObject({ threadId, turnId: 'turn-running' })
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(state.error.value).toBe('')
    await expect(send(true)).resolves.toBe(true)
    expect(clearDraft).toHaveBeenCalledTimes(1)
    expect(state.selectedSteerConflict.value).toBeNull()
    expect(state.selectedReasoningEffort.value).toBe('high')
    expect(gatewayMocks.updateThreadRunSettings).not.toHaveBeenCalled()
    expect(gatewayMocks.updateTurnRunSettings).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledExactlyOnceWith(threadId, 'turn-running',
      expect.objectContaining({ text: 'Keep this draft' }), undefined)
    state.stopRealtimeSync()
  })

  it('preserves a queued model change when live switching is disabled and requires an explicit current-settings choice', async () => {
    const { state, threadId, id, text } = await openQueuedModelConflict()
    expect(gatewayMocks.isStepModelSwitchingEnabled).toHaveBeenCalledExactlyOnceWith(threadId)
    expect(state.selectedThreadQueuedMessages.value).toMatchObject([{ id, text, modelId: 'new-model' }])
    expect(gatewayMocks.updateTurnRunSettings).not.toHaveBeenCalled()
    expect(gatewayMocks.steerThreadTurn).not.toHaveBeenCalled()
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    await state.steerQueuedMessage(id, true)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledExactlyOnceWith(threadId, 'turn-running', expect.objectContaining({ text }), id)
    expect(gatewayMocks.updateThreadRunSettings).not.toHaveBeenCalled()
    expect(gatewayMocks.updateTurnRunSettings).not.toHaveBeenCalled()
    expect(state.selectedThreadQueuedMessages.value).toEqual([])
    expect(state.selectedSteerConflict.value).toBeNull()
    expect(state.selectedModelId.value).toBe('new-model')
    state.stopRealtimeSync()
  })

  it('keeps a rejected queued switch pending when a Goal continues on the original model', async () => {
    const { state, threadId, emit, id, text } = await openQueuedModelConflict()
    emit('thread/goal/updated', { threadId, goal: goalSnapshot(threadId, 'Keep working') })
    emit('turn/completed', { threadId, turn: { id: 'turn-running', status: 'completed' } })
    emit('turn/started', { threadId, turn: { id: 'goal-next', status: 'inProgress' } })
    expect(state.selectedSteerConflict.value).toBeNull()
    await state.steerQueuedMessage(id)
    expect(gatewayMocks.steerThreadTurn).not.toHaveBeenCalled()
    expect(state.selectedThreadQueuedMessages.value).toMatchObject([{ id, text, modelId: 'new-model' }])
    expect(state.selectedSteerConflict.value).toMatchObject({ turnId: 'goal-next', queueId: id })
    await state.steerQueuedMessage(id, true)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledExactlyOnceWith(threadId, 'goal-next', expect.objectContaining({ text }), id)
    expect(gatewayMocks.updateTurnRunSettings).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('applies a rejected effort change on the next Goal turn when live switching becomes available', async () => {
    const { state, threadId, emit } = await openRunningThread()
    emit('thread/goal/updated', { threadId, goal: goalSnapshot(threadId, 'Keep working') })
    state.setSelectedReasoningEffort('high')
    gatewayMocks.isStepModelSwitchingEnabled.mockResolvedValueOnce(false)
    const send = () => state.sendMessageToThread(threadId, 'Think carefully')
    await expect(send()).resolves.toBe(false)
    state.dismissSteerConflict()
    emit('turn/completed', { threadId, turn: { id: 'turn-running', status: 'completed' } })
    emit('turn/started', { threadId, turn: { id: 'goal-next', status: 'inProgress' } })
    await expect(send()).resolves.toBe(true)
    expect(gatewayMocks.updateTurnRunSettings).toHaveBeenCalledExactlyOnceWith(threadId, 'goal-next', {
      modelId: 'gpt-5.4', reasoningEffort: 'high',
    })
    expect(gatewayMocks.updateTurnRunSettings.mock.invocationCallOrder[0]).toBeLessThan(gatewayMocks.steerThreadTurn.mock.invocationCallOrder[0])
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })

  it('stops requesting a switch after the new turn confirms the queued model', async () => {
    const { state, threadId, emit, id, text } = await openQueuedModelConflict()
    emit('turn/completed', { threadId, turn: { id: 'turn-running', status: 'completed' } })
    emit('turn/started', { threadId, turn: { id: 'next', status: 'inProgress' } })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      context: { model: 'new-model', effort: 'medium', cwd: '/tmp/project', parentThreadId: '', agentNickname: '' },
      messages: [], inProgress: true, activeTurnId: 'next', hasMoreOlder: false, turnIndexByTurnId: { 'turn-running': 0, next: 1 },
    })
    await state.reloadThreadMessages(threadId)
    await state.steerQueuedMessage(id)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledExactlyOnceWith(threadId, 'next', expect.objectContaining({ text }), id)
    expect(gatewayMocks.isStepModelSwitchingEnabled).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.updateThreadRunSettings).not.toHaveBeenCalled()
    expect(gatewayMocks.updateTurnRunSettings).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('retries only the future settings when the running turn already accepted the model switch', async () => {
    const { state, threadId } = await openRunningThread()
    state.setSelectedModelId('new-model')
    gatewayMocks.updateThreadRunSettings.mockRejectedValueOnce(new Error('Settings unavailable'))
    const send = () => state.sendMessageToThread(threadId, 'Keep this draft')
    await expect(send()).rejects.toThrow('Settings unavailable')
    expect(gatewayMocks.steerThreadTurn).not.toHaveBeenCalled()
    await expect(send()).resolves.toBe(true)
    expect(gatewayMocks.isStepModelSwitchingEnabled).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.updateTurnRunSettings).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.updateThreadRunSettings).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })

  it('never retargets a current-settings choice to a different turn or starts one after the original ends', async () => {
    const { state, threadId, emit, id, text } = await openQueuedModelConflict()
    gatewayMocks.steerThreadTurn.mockRejectedValueOnce(new Error('expected active turn id turn-running but found another-turn'))
    await state.steerQueuedMessage(id, true)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledExactlyOnceWith(threadId, 'turn-running', expect.objectContaining({ text }), id)
    expect(state.selectedThreadQueuedMessages.value).toMatchObject([{ id, text }])
    emit('turn/completed', { threadId, turn: { id: 'turn-running', status: 'completed' } })
    expect(state.selectedSteerConflict.value).toBeNull()
    await expect(state.sendMessageToThread(threadId, text, [], [], [], { useCurrentTurnSettings: true })).resolves.toBe(false)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })

  it('retires a queue-specific choice as soon as another client consumes the message', async () => {
    const { state, threadId, emit, id } = await openQueuedModelConflict()
    emit('thread/queue/changed', { threadId, queue: [] })
    expect(state.selectedSteerConflict.value).toBeNull()
    await state.steerQueuedMessage(id, true)
    expect(gatewayMocks.steerThreadTurn).not.toHaveBeenCalled()
    expect(state.messages.value).toEqual([])
    state.stopRealtimeSync()
  })

  it('does not apply a capability check to a different turn that started in the meantime', async () => {
    const { state, threadId, emit } = await openRunningThread()
    state.setSelectedModelId('new-model')
    gatewayMocks.isStepModelSwitchingEnabled.mockImplementationOnce(async () => {
      emit('turn/completed', { threadId, turn: { id: 'turn-running', status: 'completed' } })
      emit('turn/started', { threadId, turn: { id: 'goal-next', status: 'inProgress' } })
      return true
    })
    await expect(state.sendMessageToThread(threadId, 'First turn only')).resolves.toBe(false)
    expect(state.selectedLiveOverlay.value?.turnId).toBe('goal-next')
    expect(state.selectedSteerConflict.value).toBeNull()
    expect(gatewayMocks.updateTurnRunSettings).not.toHaveBeenCalled()
    expect(gatewayMocks.steerThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('uses the thread configuration for the first send, separately from the running turn, catalog and local choices', async () => {
    const { emit } = installRealtimeWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread('old', '/tmp/project')] }])
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [modelOption('gpt-5.4'), modelOption('actual', { supportsFastMode: true })],
      configuredModelIds: ['actual'],
    })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      context: { model: 'actual', effort: 'xhigh' }, speedMode: 'fast',
      messages: [], inProgress: true, activeTurnId: 'turn-1', activeTurnReasoningEffort: 'persistent', turnIndexByTurnId: {},
    })
    gatewayMocks.resumeThread.mockResolvedValueOnce({ model: 'actual', reasoningEffort: 'medium', speedMode: 'fast' })
    gatewayMocks.steerThreadTurn.mockResolvedValueOnce('turn-1')
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('turn-2')
    const state = useDesktopState()
    await state.refreshAll({ awaitAncillaryRefreshes: true })
    expect(state.selectedModelId.value).toBe('actual')
    expect(state.selectedReasoningEffort.value).toBe('xhigh')
    expect(state.selectedSpeedMode.value).toBe('fast')
    expect(state.readServiceTierForThread('old')).toBeUndefined()
    state.startRealtimeSync()
    await state.sendMessageToSelectedThread('first steer')
    expect(gatewayMocks.isStepModelSwitchingEnabled).not.toHaveBeenCalled()
    expect(gatewayMocks.updateThreadRunSettings).not.toHaveBeenCalled()
    expect(gatewayMocks.updateTurnRunSettings).not.toHaveBeenCalled()
    expect(gatewayMocks.steerThreadTurn).toHaveBeenCalledExactlyOnceWith('old', 'turn-1', {
      text: 'first steer', imageUrls: [], skills: [], fileAttachments: [], clientUserMessageId: state.messages.value.at(-1)!.id,
    }, undefined)
    expect(state.selectedPersistentTurnStatus.value).toMatchObject({ isSleeping: false })
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    emit('turn/completed', { threadId: 'old', turn: { id: 'turn-1', status: 'completed' } })
    const sent = state.sendMessageToSelectedThread('continue')
    state.setSelectedReasoningEffort('')
    await sent
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith('old', 'continue', [], 'actual', 'xhigh', undefined, [], 'default')
    expect(state.selectedReasoningEffort.value).toBe('medium')
    state.setSelectedReasoningEffort('low')
    await state.reloadThreadMessages('old')
    expect(state.selectedReasoningEffort.value).toBe('low')
    state.setSelectedReasoningEffort('')
    await state.reloadThreadMessages('old')
    expect(state.selectedReasoningEffort.value).toBe('medium')
    state.stopRealtimeSync()
  })

  it('keeps home and thread speed separate and applies the tier returned when a new thread inherits speed', async () => {
    installTestWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread('old', '/tmp/project')] }])
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({ options: [modelOption('gpt-5.4', { supportsFastMode: true })] })
    gatewayMocks.startThread.mockResolvedValueOnce({ threadId: 'fresh', model: 'gpt-5.4', speedMode: 'standard' })
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('turn-new')
    gatewayMocks.getThreadDetail.mockResolvedValue({ messages: [], inProgress: true, activeTurnId: 'turn-new', turnIndexByTurnId: {} })
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await state.updateSelectedSpeedMode('fast', '__new-thread__')
    expect(state.selectedSpeedMode.value).toBe('standard')
    expect(state.readServiceTierForThread('old')).toBeUndefined()
    expect(state.readServiceTierForThread('__new-thread__')).toBe('fast')
    state.resetNewThreadRunConfig()
    expect(state.readSpeedModeForThread('__new-thread__')).toBe('fast')
    await state.sendMessageToNewThread('new', '/tmp/project', [], [], [], { awaitTurnStart: true })
    expect(state.selectedThreadId.value).toBe('fresh')
    expect(state.selectedSpeedMode.value).toBe('standard')
    expect(state.readServiceTierForThread('fresh')).toBeUndefined()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith('fresh', 'new', [], 'gpt-5.4', 'medium', undefined, [], 'default')
  })

  it.each(['error', 'turn/completed'])('never replays a rejected image request when a later turn reports %s', async (method) => {
    const { emit } = installRealtimeWindow()
    const threadId = 'same-chat'
    const turnId = 'backend-turn'
    const error = { message: 'Model is not supported' }
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('offline')).mockResolvedValue('explicit-retry')
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    await expect(state.sendMessageToThread(threadId, 'photo', ['data:image/png;base64,aGVsbG8='])).rejects.toThrow('offline')
    emit('turn/started', { threadId, turn: { id: turnId } })
    emit(method, method === 'error' ? { threadId, turnId, error } : { threadId, turn: { id: turnId, status: 'failed', error } })
    await vi.advanceTimersByTimeAsync(0)
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    await expect(state.sendMessageToThread(threadId, 'explicit retry', [])).resolves.toBe(true)
    expect(gatewayMocks.startThreadTurn.mock.calls[1]?.slice(0, 3)).toEqual([threadId, 'explicit retry', []])
    state.stopRealtimeSync()
  })

  it.each(['another-turn', 'missing-id', 'missing-receipt'])('does not infer attachment ownership from an error with %s', async (source) => {
    const { emit } = installRealtimeWindow()
    const threadId = 'same-chat'
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockResolvedValue(source === 'missing-receipt' ? '' : 'photo-turn')
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    await state.sendMessageToThread(threadId, 'photo', ['data:image/png;base64,aGVsbG8='])
    if (source === 'another-turn') emit('turn/started', { threadId, turn: { id: source } })
    emit('error', { threadId, turnId: source === 'missing-id' ? undefined : source, error: { message: 'Model is not supported' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })

  it.each(['photo-turn', 'unrelated-turn'])('waits for the start receipt before replaying an early failure for %s', async (turnId) => {
    const { emit } = installRealtimeWindow()
    const threadId = 'same-chat'
    const images = ['data:image/png;base64,aGVsbG8=']
    const error = { message: 'Model is not supported' }
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.revertThread.mockResolvedValue(undefined)
    let earlyReverts = 0
    gatewayMocks.startThreadTurn.mockImplementationOnce(async () => {
      emit('turn/started', { threadId, turn: { id: turnId } })
      emit('error', { threadId, turnId, error })
      emit('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error } })
      earlyReverts = gatewayMocks.revertThread.mock.calls.length
      return 'photo-turn'
    }).mockResolvedValue('fallback-turn')
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    await state.sendMessageToThread(threadId, 'photo', images)
    await vi.advanceTimersByTimeAsync(0)
    expect(earlyReverts).toBe(0)
    if (turnId === 'photo-turn') {
      expect(gatewayMocks.revertThread).toHaveBeenCalledExactlyOnceWith(threadId, turnId)
      expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
      expect(gatewayMocks.startThreadTurn.mock.calls[1]?.slice(0, 4)).toEqual([threadId, 'photo', images, 'gpt-5.4-mini'])
    } else {
      expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
      expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    }
    state.stopRealtimeSync()
  })

  it('keeps a newer text request bound to its own turn when an older image receipt arrives late', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'same-chat'
    const error = { message: 'Model is not supported' }
    let finishStart!: (turnId: string) => void
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.revertThread.mockResolvedValue(undefined)
    gatewayMocks.startThreadTurn.mockImplementationOnce(() => new Promise<string>((resolve) => { finishStart = resolve }))
      .mockResolvedValueOnce('text-turn').mockResolvedValue('fallback-turn')
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    const sendingPhoto = state.sendMessageToThread(threadId, 'photo', ['data:image/png;base64,aGVsbG8='])
    await vi.advanceTimersByTimeAsync(0)
    emit('error', { threadId, turnId: 'photo-turn', error })
    await state.sendMessageToThread(threadId, 'text', [])
    finishStart('photo-turn')
    await sendingPhoto
    expect(state.selectedLiveOverlay.value?.turnId).toBe('text-turn')
    emit('turn/completed', { threadId, turn: { id: 'text-turn', status: 'failed', error } })
    await vi.advanceTimersByTimeAsync(0)
    expect(gatewayMocks.revertThread).toHaveBeenCalledExactlyOnceWith(threadId, 'text-turn')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(3)
    expect(gatewayMocks.startThreadTurn.mock.calls[2]?.slice(0, 4)).toEqual([threadId, 'text', [], 'gpt-5.4-mini'])
    state.stopRealtimeSync()
  })

  it.each([true, false])('retains an image-only attachment through fallback (user item received: %s)', async received => {
    const { emit } = installRealtimeWindow()
    const threadId = 'stored-photo'
    const imageFiles = [{ index: 0, fileId: 'file-one' }]
    const permissionOverrides = { permissions: ':workspace' }
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.revertThread.mockResolvedValue(undefined)
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('orig').mockResolvedValueOnce('fallback').mockResolvedValueOnce('next')
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    const sent = state.sendMessageToThread(threadId, '', [], [], [], { imageFiles, permissionOverrides })
    imageFiles[0].fileId = 'later-edit'
    expect(await sent).toBe(true)
    const images = [{ index: 1, fileId: 'file-one' }]
    expect(state.messages.value).toMatchObject([{ role: 'user', text: '', images }])
    const item = { type: 'userMessage', id: 'photo', content: [{ type: 'text', text: '' }, { type: 'image', fileId: 'file-one' }] }
    if (received) {
      emit('item/completed', { threadId, turnId: 'orig', item })
      expect(state.messages.value).toMatchObject([{ id: 'photo', images }])
    }
    emit('error', { threadId, turnId: 'orig', error: { message: 'Model is not supported' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(gatewayMocks.startThreadTurn.mock.calls.map(call => [call[3], call[8]])).toEqual(
      ['gpt-5.4', 'gpt-5.4-mini'].map(model => [model, { ...permissionOverrides, imageFiles: [{ index: 0, fileId: 'file-one' }] }]),
    )
    expect(state.messages.value).toMatchObject([{ turnId: 'fallback', images }])
    emit('item/completed', { threadId, turnId: 'fallback', item })
    expect(state.messages.value).toMatchObject([{ id: 'photo', turnId: 'fallback', images }])
    emit('turn/completed', { threadId, turn: { id: 'fallback', status: 'completed' } })
    expect(await state.sendMessageToThread(threadId, 'new text')).toBe(true)
    expect(gatewayMocks.startThreadTurn.mock.calls.at(-1)?.[8]?.imageFiles).toBeUndefined()
    state.stopRealtimeSync()
  })

  it('retries only the confirmed image turn once when both failure events arrive', async () => {
    const { emit } = installRealtimeWindow()
    const threadId = 'photo-chat'
    const turnId = 'photo-turn'
    const images = ['data:image/png;base64,aGVsbG8=', '/codex-local-image?path=%2Ffixture%2Fsample.png']
    const error = { message: 'Model is not supported' }
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.revertThread.mockResolvedValue(undefined)
    gatewayMocks.startThreadTurn.mockResolvedValueOnce(turnId).mockResolvedValue('fallback-turn')
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    await state.sendMessageToThread(threadId, 'photos', images)
    emit('error', { threadId, turnId, error })
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error } })
    await vi.advanceTimersByTimeAsync(0)
    expect(gatewayMocks.revertThread).toHaveBeenCalledExactlyOnceWith(threadId, turnId)
    expect(gatewayMocks.startThreadTurn.mock.calls.map(call => call.slice(0, 4))).toEqual([
      [threadId, 'photos', images, 'gpt-5.4'], [threadId, 'photos', images, 'gpt-5.4-mini'],
    ])
    expect(state.selectedLiveOverlay.value?.turnId).toBe('fallback-turn')
    state.stopRealtimeSync()
  })

  it.each(['revert', 'resume'])('abandons the image fallback if a new request starts during %s', async (step) => {
    const { emit } = installRealtimeWindow()
    const threadId = 'same-chat'
    const turnId = 'photo-turn'
    let release!: () => void
    const wait = new Promise<void>((resolve) => { release = resolve })
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4' })
    gatewayMocks.revertThread.mockResolvedValue(undefined)
    gatewayMocks.startThreadTurn.mockResolvedValueOnce(turnId).mockResolvedValue('new-turn')
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    await state.sendMessageToThread(threadId, 'photo', ['data:image/png;base64,aGVsbG8='])
    if (step === 'revert') gatewayMocks.revertThread.mockReturnValueOnce(wait)
    else gatewayMocks.resumeThread.mockReturnValueOnce(wait.then(() => ({
      model: 'gpt-5.4', activeTurnId: '', inProgress: false, messages: [], turnIndexByTurnId: { older: 0 },
    })))
    emit('error', { threadId, turnId, error: { message: 'Model is not supported' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(gatewayMocks.revertThread).toHaveBeenCalledExactlyOnceWith(threadId, turnId)
    await state.sendMessageToThread(threadId, 'new text', [])
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(gatewayMocks.startThreadTurn.mock.calls.map(call => call.slice(1, 3))).toEqual([
      ['photo', ['data:image/png;base64,aGVsbG8=']], ['new text', []],
    ])
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedLiveOverlay.value?.turnId).toBe('new-turn')
    state.stopRealtimeSync()
  })

  it.each([true, false])('keeps speed and permissions on asynchronous retry when fallback supports fast: %s', async (supportsFastMode) => {
    installTestWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread('old', '/tmp/project')] }])
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({ options: [
      modelOption('gpt-5.4', { supportsFastMode: true }), modelOption('gpt-5.4-mini', { supportsFastMode }),
    ] })
    gatewayMocks.getThreadDetail.mockResolvedValue({ messages: [], inProgress: true, activeTurnId: 'turn-1', turnIndexByTurnId: {} })
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'gpt-5.4', speedMode: 'standard' })
    gatewayMocks.revertThread.mockResolvedValue(undefined)
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('turn-1').mockResolvedValueOnce('turn-2')
    let emit: (notification: { method: string; params: unknown }) => void = () => {}
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => {
      emit = callback
      return vi.fn()
    })
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.startRealtimeSync()
    await state.updateSelectedSpeedMode('fast')
    const permissionOverrides = { permissions: ':workspace' }
    await state.sendMessageToThread('old', 'run', [], [], [], { permissionOverrides })
    expect(gatewayMocks.startThreadTurn.mock.calls[0]?.[8]).toEqual({ ...permissionOverrides, serviceTier: 'fast' })
    await state.updateSelectedSpeedMode('standard')
    emit({ method: 'turn/completed', params: {
      threadId: 'old', turn: { id: 'turn-1', status: 'failed', error: { message: 'Model is not supported' } },
    } })
    await vi.waitFor(() => expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2))
    expect(gatewayMocks.startThreadTurn.mock.calls[1]?.[8]).toEqual({ ...permissionOverrides, serviceTier: supportsFastMode ? 'fast' : null })
    expect(state.readServiceTierForThread('old')).toBeNull()
    state.stopRealtimeSync()
  })

  it('retries with a supported fallback effort when a restricted model cannot start', async () => {
    installTestWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread('old', '/tmp/project')] }])
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({ options: [
      modelOption('long', { reasoningEfforts: ['high', 'persistent'], supportsFastMode: true }),
      modelOption('gpt-5.4-mini', { reasoningEfforts: ['low'] }),
    ] })
    gatewayMocks.resumeThread.mockResolvedValueOnce({ model: 'long', reasoningEffort: 'high' })
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('Model is not supported')).mockResolvedValueOnce('fallback-turn')
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.setSelectedModelId('long')
    state.setSelectedReasoningEffort('persistent')
    await state.updateSelectedSpeedMode('fast')
    const permissionOverrides = { permissions: ':workspace' }
    await state.sendMessageToThread('old', 'run', [], [], [], { permissionOverrides })
    expect(gatewayMocks.startThreadTurn.mock.calls[0]?.[8]).toEqual({ ...permissionOverrides, serviceTier: 'fast' })
    expect(gatewayMocks.startThreadTurn).toHaveBeenLastCalledWith('old', 'run', [], 'gpt-5.4-mini', 'low', undefined, [], 'default', {
      ...permissionOverrides, serviceTier: null,
    })
    expect(state.selectedReasoningEffort.value).toBe('low')
    expect(state.selectedPersistentTurnStatus.value).toBeNull()
  })

  it('retains the queued model and effort on a failed steer, even after the user changes settings', async () => {
    installTestWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread('old', '/tmp/project')] }])
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({ options: [
      modelOption('gpt-5.4'), modelOption('long', { reasoningEfforts: ['high', 'persistent'], supportsFastMode: true }),
    ] })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: true, activeTurnId: 'turn-1', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    gatewayMocks.steerThreadTurn.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('turn-1')
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    state.setSelectedModelId('long')
    state.setSelectedReasoningEffort('persistent')
    await state.updateSelectedSpeedMode('standard')
    const permissionOverrides = { permissions: ':workspace' }
    await state.sendMessageToThread('old', 'queued', [], [], [], { mode: 'queue', collaborationMode: 'plan', permissionOverrides })
    expect(gatewayMocks.addQueuedThreadMessage).toHaveBeenCalledWith('old', expect.objectContaining({
      modelId: 'long', reasoningEffort: 'persistent', collaborationMode: 'plan', serviceTier: null, permissionOverrides,
    }), undefined)
    const id = state.selectedThreadQueuedMessages.value[0]!.id
    await state.updateSelectedSpeedMode('fast')
    state.setSelectedModelId('gpt-5.4')
    state.setSelectedReasoningEffort('low')
    await state.steerQueuedMessage(id)
    expect(state.selectedThreadQueuedMessages.value).toHaveLength(1)
    expect(state.selectedThreadQueuedMessages.value[0]).toMatchObject({
      id, modelId: 'long', reasoningEffort: 'persistent', collaborationMode: 'plan', serviceTier: null, permissionOverrides,
    })
    expect(state.messages.value).toEqual([])
    expect(state.selectedThreadInProgress.value).toBe(true)
    await state.steerQueuedMessage(id)
    expect(gatewayMocks.steerThreadTurn).toHaveBeenLastCalledWith('old', 'turn-1', {
      text: 'queued', imageUrls: [], skills: [], fileAttachments: [], clientUserMessageId: state.messages.value.at(-1)!.id,
    }, id)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.addQueuedThreadMessage).toHaveBeenCalledTimes(1)
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    expect(state.selectedThreadQueuedMessages.value).toEqual([])
    expect(state.selectedModelId.value).toBe('gpt-5.4')
    expect(state.selectedReasoningEffort.value).toBe('low')
    expect(state.selectedCollaborationMode.value).toBe('default')
  })

  it('keeps a manual slider setting over catalog refreshes and compatible models, including the home context', async () => {
    installTestWindow()
    setupRefreshMocks([])
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('gpt-5.4'),
        modelOption('long', { source: 'provider', reasoningEfforts: ['medium', 'high', 'persistent'], defaultReasoningEffort: 'high' }),
        modelOption('short', { reasoningEfforts: ['low'], defaultReasoningEffort: 'low' }),
      ],
    })
    const state = useDesktopState()
    const refresh = () => state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    await refresh()
    state.setSelectedModelIdForThread('__new-thread__', 'long')
    expect(state.selectedReasoningEffort.value).toBe('high')
    state.setSelectedReasoningEffort('medium')
    state.setSelectedModelIdForThread('__new-thread__', 'gpt-5.4')
    state.setSelectedModelIdForThread('__new-thread__', 'long')
    expect(state.selectedReasoningEffort.value).toBe('medium')
    state.setSelectedReasoningEffort('persistent')
    await refresh()
    expect(state.selectedReasoningEffort.value).toBe('persistent')
    expect(window.localStorage.getItem('codex-web-local.selected-reasoning-effort-by-context.v1')).toBeNull()

    state.primeSelectedThread('old')
    state.setSelectedReasoningEffort('high')
    state.setSelectedModelIdForThread('__new-thread__', 'short')
    expect(state.readReasoningEffortForThread('__new-thread__')).toBe('low')
    expect(state.selectedReasoningEffort.value).toBe('high')
    state.setSelectedReasoningEffort('medium')
    state.setSelectedModelIdForThread('old', 'long')
    expect(state.selectedReasoningEffort.value).toBe('medium')
    state.resetNewThreadRunConfig()
    expect(state.readModelIdForThread('__new-thread__')).toBe('gpt-5.4')
    expect(state.selectedModelId.value).toBe('long')
  })

  it('captures a submitted model and slider value before resume even if the next turn changes both', async () => {
    installTestWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread('old', '/tmp/project')] }])
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [modelOption('gpt-5.4'), modelOption('long', { reasoningEfforts: ['high', 'persistent'] })],
    })
    let resume: (value: { model: string; reasoningEffort: string }) => void = () => {}
    gatewayMocks.resumeThread.mockImplementationOnce(() => new Promise((resolve) => { resume = resolve }))
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-1')
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: true, activeTurnId: 'turn-1', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.setSelectedModelId('long')
    state.setSelectedReasoningEffort('persistent')
    state.setSelectedCollaborationMode('plan')
    const sent = state.sendMessageToSelectedThread('work')
    await Promise.resolve()
    expect(gatewayMocks.resumeThread).toHaveBeenCalledWith('old')
    state.setSelectedModelId('gpt-5.4')
    state.setSelectedReasoningEffort('low')
    state.setSelectedCollaborationMode('default')
    resume({ model: 'gpt-5.4', reasoningEffort: 'high' })
    await sent
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith('old', 'work', [], 'long', 'persistent', undefined, [], 'plan')
    expect(state.selectedReasoningEffort.value).toBe('low')
    expect(state.selectedModelId.value).toBe('gpt-5.4')
    await state.loadMessages('old', { force: true })
    expect(state.selectedPersistentTurnStatus.value).toMatchObject({ isSleeping: false })
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: true, activeTurnId: 'turn-2', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    await state.loadMessages('old', { force: true })
    expect(state.selectedPersistentTurnStatus.value).toBeNull()
  })

  it('uses the home selection for a new thread when a sidebar thread is selected and start omits its model', async () => {
    installTestWindow()
    setupRefreshMocks([{ projectName: 'project', threads: [thread('old', '/tmp/project')] }])
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [modelOption('gpt-5.4'), modelOption('fixed', { reasoningEfforts: [], defaultReasoningEffort: '' })],
    })
    gatewayMocks.startThread.mockResolvedValue({ threadId: 'fresh', model: '' })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-new')
    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.setSelectedReasoningEffort('high')
    state.setSelectedModelIdForThread('__new-thread__', 'fixed')
    state.setSelectedReasoningEffort('high', '__new-thread__')
    expect(state.readReasoningEffortForThread('__new-thread__')).toBe('')
    await state.sendMessageToNewThread('work', '/tmp/project', [], [], [], { awaitTurnStart: true, selectCreatedThread: false })
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith('fresh', 'work', [], 'fixed', undefined, undefined, [], 'default')
    expect(state.selectedReasoningEffort.value).toBe('high')
  })

  it('uses the catalog top-level default effort for a new thread, not the model default', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'model-a',
      providerId: 'codex',
      reasoningEffort: 'low',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [modelOption('model-a', { reasoningEfforts: ['low', 'max'], defaultReasoningEffort: 'low' })],
      defaultModel: 'model-a',
      defaultReasoningEffort: 'max',
      configuredModelIds: ['model-a'],
      configText: '{\n  "defaultModel": "model-a",\n  "defaultReasoningEffort": "max"\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('model-a')
    expect(state.selectedReasoningEffort.value).toBe('max')
  })

  it('keeps reasoning effort per thread across switching and refresh persistence', async () => {
    installTestWindow()
    setupRefreshMocks([{
      projectName: 'alpha',
      threads: [thread('thread-a', '/tmp/alpha'), thread('thread-b', '/tmp/alpha')],
    }])
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('model-a', { reasoningEfforts: ['low', 'max'], defaultReasoningEffort: 'low' }),
        modelOption('model-b', { reasoningEfforts: ['medium', 'high'], defaultReasoningEffort: 'medium' }),
      ],
      configText: '{\n  "models": [],\n  "order": []\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'model-a',
      providerId: 'codex',
      reasoningEffort: 'low',
      speedMode: 'standard',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.setSelectedModelIdForThread('thread-a', 'model-a')
    state.setSelectedReasoningEffort('max')
    await state.selectThread('thread-b')
    state.setSelectedModelIdForThread('thread-b', 'model-b')
    expect(state.selectedReasoningEffort.value).toBe('medium')
    await state.selectThread('thread-a')
    expect(state.selectedReasoningEffort.value).toBe('max')
    expect(JSON.parse(window.localStorage.getItem('codex-web-local.selected-reasoning-effort-by-context.v1') ?? '{}'))
      .toEqual({ 'thread-a': 'max', 'thread-b': 'medium' })
  })

  it('uses the catalog default model and its configured default reasoning for a new thread', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'big-pickle',
      providerId: 'codex',
      reasoningEffort: 'xhigh',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('big-pickle'),
        modelOption('gpt-5.6-sol', {
          reasoningEfforts: ['xhigh', 'max'],
          defaultReasoningEffort: 'max',
        }),
      ],
      defaultModel: 'gpt-5.6-sol',
      configuredModelIds: ['gpt-5.6-sol'],
      configText: '{\n  "defaultModel": "gpt-5.6-sol"\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('gpt-5.6-sol')
    expect(state.selectedReasoningEffort.value).toBe('max')
  })

  it('uses the catalog default reasoning when a Codex model is overridden by id', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.6-sol',
      providerId: 'codex',
      reasoningEffort: 'xhigh',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('gpt-5.6-sol', {
          source: 'codex',
          reasoningEfforts: ['xhigh', 'max'],
          defaultReasoningEffort: 'max',
        }),
      ],
      configuredModelIds: ['gpt-5.6-sol'],
      configText: '{\n  "models": [{ "id": "gpt-5.6-sol" }]\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('gpt-5.6-sol')
    expect(state.selectedReasoningEffort.value).toBe('max')
  })

  it('keeps the Codex config reasoning for an unconfigured Codex model', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.6-sol',
      providerId: 'codex',
      reasoningEffort: 'xhigh',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('gpt-5.6-sol', {
          source: 'codex',
          reasoningEfforts: ['xhigh', 'max'],
          defaultReasoningEffort: 'max',
        }),
      ],
      configuredModelIds: [],
      configText: '{\n  "models": []\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedReasoningEffort.value).toBe('xhigh')
  })

  it('uses a provider model default reasoning instead of the Codex config value', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'provider-model',
      providerId: 'custom-provider',
      reasoningEffort: 'xhigh',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('provider-model', {
          source: 'provider',
          reasoningEfforts: ['xhigh', 'max'],
          defaultReasoningEffort: 'max',
        }),
      ],
      configuredModelIds: [],
      configText: '{\n  "models": []\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedReasoningEffort.value).toBe('max')
  })

  it('falls back to the Codex default model when the catalog default is unavailable', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'big-pickle',
      providerId: 'codex',
      reasoningEffort: 'high',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [modelOption('big-pickle')],
      defaultModel: 'missing-model',
      configuredModelIds: [],
      configText: '{\n  "defaultModel": "missing-model"\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('big-pickle')
    expect(state.selectedReasoningEffort.value).toBe('high')
  })

  it('falls back to the configured Codex model when the stored model is unavailable', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread__': 'gpt-5.5',
      }),
      'codex-web-local.selected-model-id.v1': 'gpt-5.5',
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'big-pickle',
      providerId: 'codex',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('big-pickle'),
        modelOption('deepseek-v4-flash-free'),
        modelOption('ring-2.6-1t-free'),
      ],
      configText: '{\n  "models": [],\n  "order": []\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(gatewayMocks.getEffectiveModelCatalog).toHaveBeenCalled()
    expect(state.availableModelIds.value).toEqual([
      'big-pickle',
      'deepseek-v4-flash-free',
      'ring-2.6-1t-free',
    ])
    expect(state.selectedModelId.value).toBe('big-pickle')
    expect(state.readModelIdForThread('').trim()).toBe('big-pickle')
    expect(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1')).toBe(null)
    expect(window.localStorage.getItem('codex-web-local.selected-model-id.v1')).toBe(null)
  })

  it('uses the Codex config model instead of a persisted new-thread model', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread__': 'ring-2.6-1t-free',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'big-pickle',
      providerId: 'codex',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('big-pickle'),
        modelOption('deepseek-v4-flash-free'),
        modelOption('ring-2.6-1t-free'),
      ],
      configText: '{\n  "models": [],\n  "order": []\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.availableModelIds.value).toEqual([
      'big-pickle',
      'deepseek-v4-flash-free',
      'ring-2.6-1t-free',
    ])
    expect(state.selectedModelId.value).toBe('big-pickle')
    expect(state.readModelIdForThread('').trim()).toBe('big-pickle')
    expect(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1')).toBe(null)
  })

  it('preserves a hidden selected thread model and blocks sends until a selectable model is chosen', async () => {
    installTestWindow({
      'codex-web-local.selected-thread-id.v1': 'thread-1',
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        'thread-1': 'retired-model',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({
      groups: [
        {
          projectName: 'project',
          threads: [thread('thread-1', '/tmp/project')],
        },
      ],
      nextCursor: null,
    })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'big-pickle',
      providerId: 'codex',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('retired-model', { isHidden: true, isSelectable: false }),
        modelOption('big-pickle'),
      ],
      configText: '{\n  "models": [],\n  "order": []\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedModelId.value).toBe('retired-model')
    expect(state.availableModelIds.value).toEqual(['big-pickle'])
    expect(state.isModelSelectableForThread('thread-1')).toBe(false)
    await expect(state.sendMessageToThread('thread-1', 'keep in composer')).resolves.toBe(false)
    await expect(state.sendMessageToSelectedThread('hello')).resolves.toBeUndefined()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(state.error.value).toBe('Selected model is hidden. Choose an available model before sending.')
  })

  it('preserves an explicitly selected model and reasoning effort when resuming a thread', async () => {
    installTestWindow({
      'codex-web-local.selected-thread-id.v1': 'thread-a',
    })
    setupRefreshMocks([
      {
        projectName: 'alpha',
        threads: [thread('thread-a', '/tmp/alpha')],
      },
    ])
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'model-a',
      providerId: 'codex',
      reasoningEffort: 'low',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('model-a', {
          reasoningEfforts: ['low'],
          defaultReasoningEffort: 'low',
        }),
        modelOption('model-b', {
          reasoningEfforts: ['high'],
          defaultReasoningEffort: 'high',
        }),
      ],
      configText: '{\n  "models": []\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })
    gatewayMocks.resumeThread.mockResolvedValue({ model: 'model-a' })
    gatewayMocks.startThreadTurn.mockResolvedValue('turn-b')

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.setSelectedModelIdForThread('thread-a', 'model-b')

    expect(state.selectedModelId.value).toBe('model-b')
    expect(state.selectedReasoningEffort.value).toBe('high')

    await state.sendMessageToSelectedThread('use model b')

    expect(gatewayMocks.resumeThread).toHaveBeenCalledWith('thread-a')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith(
      'thread-a',
      'use model b',
      [],
      'model-b',
      'high',
      undefined,
      [],
      'default',
    )
    expect(state.selectedModelId.value).toBe('model-b')
    expect(state.selectedReasoningEffort.value).toBe('high')
  })

  it('uses a model default reasoning effort when the current effort is not allowed', async () => {
    installTestWindow({
      'codex-web-local.selected-model-by-context.v1': JSON.stringify({
        '__new-thread__': 'fast-only',
      }),
    })
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'fast-only',
      providerId: 'codex',
      reasoningEffort: 'high',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('fast-only', {
          reasoningEfforts: ['minimal', 'low'],
          defaultReasoningEffort: 'minimal',
        }),
      ],
      configText: '{\n  "models": [],\n  "order": []\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedReasoningEffort.value).toBe('minimal')
  })

  it('keeps ultra when the selected model reports it as supported', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'gpt-5.6',
      providerId: 'codex',
      reasoningEffort: 'ultra',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('gpt-5.6', {
          reasoningEfforts: ['high', 'max', 'ultra'],
          defaultReasoningEffort: 'max',
        }),
      ],
      configText: '{\n  "models": [],\n  "order": []\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })

    expect(state.selectedReasoningEffort.value).toBe('ultra')
    state.setSelectedReasoningEffort('max')
    expect(state.selectedReasoningEffort.value).toBe('max')
  })

  it('refreshes model options when a model catalog change notification arrives', async () => {
    installTestWindow()
    const notificationCallbacks: Array<(notification: { method: string; params: unknown; atIso: string }) => void> = []
    gatewayMocks.subscribeCodexNotifications.mockImplementation((callback) => {
      notificationCallbacks.push(callback)
      return vi.fn()
    })
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'big-pickle',
      providerId: 'codex',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [modelOption('big-pickle')],
      configText: '{\n  "models": [],\n  "order": []\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    expect(state.availableModelIds.value).toEqual(['big-pickle'])

    let refreshed = false
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'ring-2.6-1t-free',
      providerId: 'codex',
      reasoningEffort: 'medium',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockImplementation(async () => {
      refreshed = true
      return {
        options: [modelOption('ring-2.6-1t-free')],
        configText: '{\n  "models": [{ "id": "ring-2.6-1t-free" }],\n  "order": []\n}\n',
        configPath: '/tmp/codes-model-catalog.json',
        configError: '',
      }
    })

    state.startRealtimeSync()
    const emitNotification = notificationCallbacks[0]
    if (!emitNotification) throw new Error('missing notification callback')
    emitNotification({ method: 'codes/modelCatalog/changed', params: {}, atIso: '2026-07-05T00:00:00.000Z' })
    await Promise.resolve()
    await Promise.resolve()

    expect(refreshed).toBe(true)
    expect(state.availableModelIds.value).toEqual(['ring-2.6-1t-free'])
  })

  it('resets new-thread model and reasoning to the Codex config defaults', async () => {
    installTestWindow()
    gatewayMocks.getThreadGroupsPage.mockResolvedValue({ groups: [], nextCursor: null })
    gatewayMocks.getAvailableCollaborationModes.mockResolvedValue([{ value: 'default', label: 'Default' }])
    gatewayMocks.getSkillsList.mockResolvedValue([])
    gatewayMocks.getAccountRateLimits.mockResolvedValue(null)
    gatewayMocks.getCurrentModelConfig.mockResolvedValue({
      model: 'big-pickle',
      providerId: 'codex',
      reasoningEffort: 'low',
      speedMode: 'standard',
    })
    gatewayMocks.getEffectiveModelCatalog.mockResolvedValue({
      options: [
        modelOption('big-pickle', { reasoningEfforts: ['low', 'medium'], defaultReasoningEffort: 'low' }),
        modelOption('ring-2.6-1t-free', { reasoningEfforts: ['high'], defaultReasoningEffort: 'high' }),
      ],
      configText: '{\n  "models": [],\n  "order": []\n}\n',
      configPath: '/tmp/codes-model-catalog.json',
      configError: '',
    })

    const state = useDesktopState()
    await state.refreshAll({ includeSelectedThreadMessages: false, awaitAncillaryRefreshes: true })
    state.setSelectedModelIdForThread('__new-thread__', 'ring-2.6-1t-free')
    state.setSelectedReasoningEffort('high')

    expect(state.readModelIdForThread('__new-thread__')).toBe('ring-2.6-1t-free')

    state.resetNewThreadRunConfig()

    expect(state.readModelIdForThread('__new-thread__')).toBe('big-pickle')
    expect(state.selectedReasoningEffort.value).toBe('low')
    expect(window.localStorage.getItem('codex-web-local.selected-model-by-context.v1')).toBe(null)
  })
})

describe('findAdjacentThreadId', () => {
  it('selects the next thread after the archived thread', () => {
    const threads = [
      thread('first-thread', '/tmp/project'),
      thread('selected-thread', '/tmp/project'),
      thread('next-thread', '/tmp/project'),
    ]

    expect(findAdjacentThreadId(threads, 'selected-thread')).toBe('next-thread')
  })

  it('falls back to the previous thread when the last thread is archived', () => {
    const threads = [
      thread('previous-thread', '/tmp/project'),
      thread('selected-thread', '/tmp/project'),
    ]

    expect(findAdjacentThreadId(threads, 'selected-thread')).toBe('previous-thread')
  })

  it('returns no fallback when there is no adjacent thread', () => {
    expect(findAdjacentThreadId([thread('selected-thread', '/tmp/project')], 'selected-thread')).toBe('')
  })
})

describe('manual continuation after a restart', () => {
  const threadId = 'restart-chat'
  const resumed = {
    model: 'gpt-5.4', reasoningEffort: 'medium', runtimeStatus: 'interrupted', lastInterruptedTurnId: 'lost',
    inProgress: false, activeTurnId: '', messages: [], turnIndexByTurnId: { lost: 0 },
  }
  const interrupted = { ...resumed, interruptedByRestartTurnId: 'lost' }
  const running = { ...resumed, runtimeStatus: 'working', lastInterruptedTurnId: undefined, inProgress: true, activeTurnId: 'new' }

  async function openChat() {
    installTestWindow()
    const state = useDesktopState()
    goalMocks.getThreadGoal.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValue(interrupted)
    gatewayMocks.resumeThread.mockResolvedValue(resumed)
    gatewayMocks.startThreadTurn.mockResolvedValue('new')
    await state.selectThread(threadId)
    await state.continueActiveGoalOnOpen(threadId)
    expect(state.selectedInterruptedTurnId.value).toBe('lost')
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    return state
  }

  it('allows a manual retry of the same turn after resume and a rejected submit, without automatic fallback', async () => {
    const state = await openChat()
    gatewayMocks.resumeThread.mockImplementationOnce(async () => {
      gatewayMocks.getThreadDetail.mockResolvedValue(resumed)
      return resumed
    })
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('model is not supported'))
    await expect(state.continueInterruptedTurn('Continue', { modelId: 'gpt-5.5' })).rejects.toThrow('model is not supported')
    expect(state.selectedInterruptedTurnId.value).toBe('lost')
    await state.reloadThreadMessages(threadId)
    expect(state.selectedInterruptedTurnId.value).toBe('lost')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    gatewayMocks.startThreadTurn.mockImplementationOnce(async () => {
      gatewayMocks.getThreadDetail.mockResolvedValue(running)
      return 'new'
    })
    await expect(state.continueInterruptedTurn('Continue')).resolves.toBe(true)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)
    expect(state.selectedInterruptedTurnId.value).toBe('')
  })

  it.each([true, false])('submits just one message when continuation and a draft race (continue first: %s)', async (first) => {
    const state = await openChat()
    const submit = () => state.sendMessageToThread(threadId, 'Draft')
    const resume = () => state.continueInterruptedTurn('Continue')
    const requests = first ? [resume(), submit(), resume()] : [submit(), resume()]
    expect(await Promise.all(requests)).toEqual(first ? [true, false, false] : [true, false])
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.startThreadTurn.mock.calls[0]?.[1]).toBe(first ? 'Continue' : 'Draft')
    expect(state.selectedInterruptedTurnId.value).toBe('')
  })

  it.each(['switch', 'restart', 'lock', 'goal', 'running', 'new interruption'])('cancels a pending resume on %s', async (event) => {
    const state = await openChat()
    gatewayMocks.resumeThread.mockImplementationOnce(async () => {
      if (event === 'switch') {
        state.primeSelectedThread('other')
        expect(state.isContinuingInterruptedTurn.value).toBe(false)
        state.primeSelectedThread(threadId)
      }
      if (event === 'restart') state.stopRealtimeSync()
      if (event === 'lock') state.lockThreadForActiveWriter(threadId, new Error('thread already has an active writer'))
      if (event === 'goal') goalMocks.getThreadGoal.mockResolvedValueOnce(goalSnapshot(threadId, 'new goal'))
      if (event === 'running') return running
      if (event === 'new interruption') return { ...resumed, lastInterruptedTurnId: 'other' }
      return resumed
    })
    await expect(state.continueInterruptedTurn('Continue')).resolves.toBe(false)
    expect(state.isContinuingInterruptedTurn.value).toBe(false)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(state.messages.value).toEqual([])
  })

  it.each([true, false])('verifies the interrupted turn again after a history-free resume (same turn: %s)', async (same) => {
    const state = await openChat()
    gatewayMocks.getThreadDetail.mockClear()
    gatewayMocks.resumeThread.mockImplementationOnce(async () => {
      if (!same) gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...resumed, lastInterruptedTurnId: 'other' })
      return { ...resumed, historyExcluded: true, runtimeStatus: 'idle', lastInterruptedTurnId: undefined, turnIndexByTurnId: {} }
    })
    await expect(state.continueInterruptedTurn('Continue')).resolves.toBe(same)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(same ? 1 : 0)
  })

  it('never offers to resume an unrelated interruption, even if the old marker is stale', async () => {
    const state = await openChat()
    gatewayMocks.getThreadDetail.mockResolvedValue({ ...interrupted, lastInterruptedTurnId: 'different' })
    await expect(state.continueInterruptedTurn('Continue')).resolves.toBe(false)
    await state.reloadThreadMessages(threadId)
    expect(state.selectedInterruptedTurnId.value).toBe('')
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
  })

  it('waits for evidence of the interrupted turn when a transient read has no history', async () => {
    const state = await openChat()
    const empty = { ...resumed, runtimeStatus: 'idle', lastInterruptedTurnId: undefined, turnIndexByTurnId: {} }
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(empty).mockResolvedValueOnce(empty)
    await state.reloadThreadMessages(threadId)
    expect(state.selectedInterruptedTurnId.value).toBe('lost')
    await expect(state.continueInterruptedTurn('Continue')).resolves.toBe(false)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    await expect(state.continueInterruptedTurn('Continue')).resolves.toBe(true)
  })
})

describe('manual interruption state', () => {
  const threadId = 'manual-stop'
  const turnId = 'manual-turn'
  const running = {
    messages: [uiMessage({ id: 'manual-user', role: 'user', text: 'Do the task', turnId, turnIndex: 0 })],
    inProgress: true,
    activeTurnId: turnId,
    runtimeStatus: 'working',
    hasMoreOlder: false,
    turnIndexByTurnId: { [turnId]: 0 },
  }
  const interrupted = {
    ...running,
    inProgress: false,
    activeTurnId: '',
    runtimeStatus: 'interrupted',
    lastInterruptedTurnId: turnId,
  }

  async function openRunningThread() {
    installTestWindow()
    gatewayMocks.getThreadDetail.mockResolvedValue(running)
    goalMocks.getThreadGoal.mockResolvedValue(null)
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    await state.loadMessages(threadId)
    await state.refreshThreadGoal(threadId)
    return state
  }

  async function manualStopInTab() {
    const { emit } = installRealtimeWindow()
    const tab = new Map<string, string>()
    vi.stubGlobal('window', { ...window, sessionStorage: {
      getItem: (key: string) => tab.get(key) ?? null,
      setItem: (key: string, value: string) => tab.set(key, value),
      removeItem: (key: string) => tab.delete(key),
    } })
    goalMocks.getThreadGoal.mockResolvedValue(null)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(running).mockResolvedValue(interrupted)
    const reload = async () => {
      const state = useDesktopState()
      state.primeSelectedThread(threadId)
      await state.refreshThreadGoal(threadId)
      expect(state.selectedManualInterruptedTurnId.value).toBe('')
      await state.loadMessages(threadId)
      return state
    }
    const state = await reload()
    state.startRealtimeSync()
    const end = () => emit('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted' } })
    return { state, end, emit, reload, tab }
  }

  it.each([true, false])('restores only this tab’s confirmed stop after reload (event first: %s)', async eventFirst => {
    const { state, end, reload, tab } = await manualStopInTab()
    let accept!: () => void
    gatewayMocks.interruptThreadTurn.mockImplementationOnce(() => new Promise<void>(resolve => { accept = resolve }))
    const pending = state.interruptSelectedThreadTurn()
    if (eventFirst) end()
    else { accept(); await pending }
    expect((await reload()).selectedManualInterruptedTurnId.value).toBe('')
    if (eventFirst) accept()
    else end()
    await pending
    state.stopRealtimeSync()
    const reopened = await reload()
    expect(reopened.selectedManualInterruptedTurnId.value).toBe(turnId)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    tab.clear()
    expect((await reload()).selectedManualInterruptedTurnId.value).toBe('')
  })

  it.each(['turn/started', 'thread/reverted', 'thread/deleted', 'writer', 'restart'])('forgets a manual stop after %s', async event => {
    const { state, end, emit, reload } = await manualStopInTab()
    await state.interruptSelectedThreadTurn()
    end()
    expect(state.selectedManualInterruptedTurnId.value).toBe(turnId)
    if (event === 'writer') state.lockThreadForActiveWriter(threadId, new Error('thread already has an active writer'))
    else if (event === 'restart') {
      gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...interrupted, interruptedByRestartTurnId: turnId })
      await state.reloadThreadMessages(threadId)
      expect(state.selectedInterruptedTurnId.value).toBe(turnId)
    } else emit(event, { threadId, turn: { id: 'other', status: 'inProgress' } })
    expect(state.selectedManualInterruptedTurnId.value).toBe('')
    state.stopRealtimeSync()
    expect((await reload()).selectedManualInterruptedTurnId.value).toBe('')
  })

  it.each(['reload', 'click', 'resume'])('never continues over a newer turn at %s', async stage => {
    const { state, end, reload } = await manualStopInTab()
    await state.interruptSelectedThreadTurn()
    end()
    state.stopRealtimeSync()
    const next = { ...interrupted, lastInterruptedTurnId: 'other', turnIndexByTurnId: { [turnId]: 0, other: 1 } }
    if (stage === 'reload') gatewayMocks.getThreadDetail.mockResolvedValueOnce(next)
    const reopened = await reload()
    if (stage !== 'reload') {
      expect(reopened.selectedManualInterruptedTurnId.value).toBe(turnId)
      if (stage === 'resume') {
        gatewayMocks.getThreadDetail.mockResolvedValueOnce(interrupted)
        gatewayMocks.resumeThread.mockResolvedValueOnce({ ...interrupted, historyExcluded: true, model: 'gpt-5.4', reasoningEffort: 'medium' })
      }
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(next)
    }
    await expect(reopened.continueInterruptedTurn('Continue')).resolves.toBe(false)
    expect(reopened.selectedManualInterruptedTurnId.value).toBe('')
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(stage === 'resume' ? 1 : 0)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect((await reload()).selectedManualInterruptedTurnId.value).toBe('')
  })

  it('promotes only the requested interrupted turn after the real interrupt SSE', async () => {
    const state = await openRunningThread()
    let emit!: (method: string, params: object) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => {
      emit = (method, params) => callback({ method, params: { threadId, ...params } })
      return vi.fn()
    })
    state.startRealtimeSync()
    expect(state.selectedManualInterruptedTurnId.value).toBe('')
    await state.interruptSelectedThreadTurn()
    expect(state.selectedManualInterruptedTurnId.value).toBe('')

    emit('turn/completed', { turn: { id: turnId, status: 'interrupted' } })
    await Promise.resolve()
    expect(state.selectedManualInterruptedTurnId.value).toBe(turnId)
    expect(state.selectedInterruptedTurnId.value).toBe('')

    gatewayMocks.getThreadDetail.mockResolvedValue(interrupted)
    gatewayMocks.resumeThread.mockResolvedValue({
      model: 'gpt-5.4', reasoningEffort: 'medium', historyExcluded: true,
      messages: [], inProgress: false, activeTurnId: '', runtimeStatus: 'interrupted',
      hasMoreOlder: false, turnIndexByTurnId: {},
    })
    gatewayMocks.startThreadTurn.mockResolvedValue('continued-turn')
    await expect(state.continueInterruptedTurn('Continue')).resolves.toBe(true)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledWith(threadId, 'Continue', [], undefined, 'medium', undefined, [], 'default')
    expect(state.selectedManualInterruptedTurnId.value).toBe('')
    state.stopRealtimeSync()
  })

  it('waits for interrupt RPC acceptance when interrupted SSE arrives first', async () => {
    const state = await openRunningThread()
    let resolveInterrupt!: () => void
    gatewayMocks.interruptThreadTurn.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveInterrupt = resolve }))
    const interrupt = state.interruptSelectedThreadTurn()
    await Promise.resolve()
    expect(state.selectedManualInterruptedTurnId.value).toBe('')
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => {
      callback({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'interrupted' } } })
      return vi.fn()
    })
    state.startRealtimeSync()
    await Promise.resolve()
    expect(state.selectedManualInterruptedTurnId.value).toBe('')
    resolveInterrupt()
    await interrupt
    expect(state.selectedManualInterruptedTurnId.value).toBe(turnId)
    state.stopRealtimeSync()
  })

  it.each(['idle', 'interrupted'])('keeps a stopped turn when %s and a truncated page beat the interrupt receipt', async first => {
    const state = await openRunningThread()
    const { emit } = installRealtimeWindow()
    state.startRealtimeSync()
    const command = { type: 'commandExecution', id: 'cmd', command: 'ls', status: 'inProgress' }
    emit('item/started', { threadId, turnId, item: command })
    emit('item/commandExecution/outputDelta', { threadId, turnId, itemId: command.id, delta: 'file.ts' })
    emit('item/completed', { threadId, turnId, item: {
      type: 'userMessage', id: 'steer', content: [{ type: 'text', text: 'Check mobile too' }],
    } })
    emit('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'partial', phase: 'commentary', text: '' } })
    emit('item/agentMessage/delta', { threadId, turnId, itemId: 'partial', delta: 'Checking mobile' })
    const transcript = () => state.messages.value.map(message => message.text)
    const expected = ['Do the task', 'ls', 'Check mobile too', 'Checking mobile']
    const stopped = [...expected, 'You stopped']
    expect(transcript()).toEqual(expected)

    let accept!: () => void
    gatewayMocks.interruptThreadTurn.mockImplementationOnce(() => new Promise<void>(resolve => { accept = resolve }))
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [], inProgress: false, activeTurnId: '', runtimeStatus: 'idle', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    const stop = state.interruptSelectedThreadTurn()
    const interrupt = () => emit('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted', items: [] } })
    if (first === 'idle') {
      emit('thread/status/changed', { threadId, status: { type: 'idle' } })
      await vi.advanceTimersByTimeAsync(750)
    } else {
      interrupt()
      await state.reloadThreadMessages(threadId)
    }
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(2)
    expect(transcript()).toEqual(first === 'interrupted' ? stopped : expected)
    expect(state.selectedManualInterruptedTurnId.value).toBe('')
    accept()
    await stop
    if (first === 'idle') interrupt()
    expect(state.selectedManualInterruptedTurnId.value).toBe(turnId)
    expect(transcript()).toEqual(stopped)
    expect(state.messages.value[1].commandExecution).toMatchObject({ status: 'interrupted', aggregatedOutput: 'file.ts' })
    state.stopRealtimeSync()
  })

  it.each(['accepted', 'rejected'])('ignores a late %s interrupt after the queue has started the next turn', async (result) => {
    const state = await openRunningThread()
    const { emit } = installRealtimeWindow()
    let settle!: () => void
    gatewayMocks.interruptThreadTurn.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      settle = () => result === 'accepted' ? resolve() : reject(new Error('obsolete interrupt'))
    }))
    state.startRealtimeSync()
    const interrupt = state.interruptSelectedThreadTurn()
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted' } })
    emit('turn/started', { threadId, turn: { id: 'queued-turn', status: 'inProgress' } })
    expect(state.selectedThreadInProgress.value).toBe(true)
    settle()
    await interrupt
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedManualInterruptedTurnId.value).toBe('')
    expect(state.error.value).toBe('')
    await state.interruptSelectedThreadTurn()
    expect(gatewayMocks.interruptThreadTurn).toHaveBeenLastCalledWith(threadId, 'queued-turn')
    state.stopRealtimeSync()
  })

  it('clears a rejected interrupt and never treats ordinary completion or restart recovery as manual', async () => {
    const state = await openRunningThread()
    gatewayMocks.interruptThreadTurn.mockRejectedValueOnce(new Error('interrupt rejected'))
    await state.interruptSelectedThreadTurn()
    expect(state.selectedManualInterruptedTurnId.value).toBe('')
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => {
      callback({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } })
      return vi.fn()
    })
    state.startRealtimeSync()
    await Promise.resolve()
    expect(state.selectedManualInterruptedTurnId.value).toBe('')
    state.stopRealtimeSync()
  })

  it.each([false, true])('keeps partial assistant text below its steer while an interrupted history page is stale (completion first: %s)', async (completionFirst) => {
    const state = await openRunningThread()
    const { emit } = installRealtimeWindow()
    state.startRealtimeSync()
    const steer = uiMessage({
      id: 'manual-steer',
      role: 'user',
      text: 'Also check the mobile layout.',
      turnId,
      turnIndex: 0,
    })
    emit('item/started', { threadId, turnId, item: { type: 'userMessage', id: steer.id, content: [{ type: 'text', text: steer.text }] } })
    emit('item/completed', { threadId, turnId, item: { type: 'userMessage', id: steer.id, content: [{ type: 'text', text: steer.text }] } })
    emit('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'manual-partial', phase: 'commentary', text: '' } })
    emit('item/agentMessage/delta', { threadId, turnId, itemId: 'manual-partial', phase: 'commentary', delta: 'Checking the mobile layout now.' })
    expect(state.messages.value.map(message => message.text)).toEqual([
      'Do the task', 'Also check the mobile layout.', 'Checking the mobile layout now.',
    ])

    // Codex's interrupted history omits the unfinished assistant item. Model
    // the older page that races with the user's successful stop request.
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...interrupted,
      messages: [running.messages[0]!, steer],
      turnIndexByTurnId: { [turnId]: 0 },
    })
    await state.interruptSelectedThreadTurn()
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.messages.value.map(message => message.text)).toEqual([
      'Do the task', 'Also check the mobile layout.', 'Checking the mobile layout now.',
    ])

    if (completionFirst) emit('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted' } })
    await state.reloadThreadMessages(threadId)
    if (!completionFirst) emit('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted' } })
    expect(state.messages.value.map(message => message.text)).toEqual([
      'Do the task', 'Also check the mobile layout.', 'Checking the mobile layout now.', 'You stopped',
    ])
    expect(state.messages.value.filter(message => message.id === 'manual-partial')).toHaveLength(1)
    expect(state.messages.value[2]).toMatchObject({ messageType: 'agentMessage', phase: 'commentary', turnId })
    state.stopRealtimeSync()
  })

  it.each([false, true])('keeps a newly sent prompt and its partial answer when an old turn page wins the stop race (completion first: %s)', async (completionFirst) => {
    installTestWindow()
    const previousTurnId = 'previous-turn'
    const previousUser = uiMessage({ id: 'previous-user', role: 'user', text: 'Older task', turnId: previousTurnId, turnIndex: 0 })
    const previousAnswer = uiMessage({
      id: 'previous-answer', role: 'assistant', text: 'Older answer', phase: 'final_answer',
      turnId: previousTurnId, turnIndex: 0,
    })
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [previousUser, previousAnswer],
      inProgress: false,
      activeTurnId: '',
      runtimeStatus: 'ready',
      hasMoreOlder: false,
      turnIndexByTurnId: { [previousTurnId]: 0 },
    })
    await state.loadMessages(threadId)
    const { emit } = installRealtimeWindow()
    state.startRealtimeSync()

    emit('turn/started', { threadId, turn: { id: turnId, status: 'inProgress' } })
    const prompt = uiMessage({ id: 'new-user', role: 'user', text: 'Do a new task', turnId, turnIndex: 1 })
    const promptItem = { type: 'userMessage', id: prompt.id, content: [{ type: 'text', text: prompt.text }] }
    emit('item/started', { threadId, turnId, item: promptItem })
    emit('item/completed', { threadId, turnId, item: promptItem })
    emit('item/started', { threadId, turnId, item: { type: 'agentMessage', id: 'new-partial', phase: 'commentary', text: '' } })
    emit('item/agentMessage/delta', { threadId, turnId, itemId: 'new-partial', phase: 'commentary', delta: 'Working on the new task.' })
    expect(state.messages.value.map(message => message.text)).toEqual([
      'Older task', 'Older answer', 'Do a new task', 'Working on the new task.',
    ])

    // The CLI keeps only the prior completed turn in an interrupted-history page.
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      messages: [previousUser, previousAnswer],
      inProgress: false,
      activeTurnId: '',
      runtimeStatus: 'interrupted',
      lastInterruptedTurnId: turnId,
      hasMoreOlder: false,
      turnIndexByTurnId: { [previousTurnId]: 0 },
    })
    await state.interruptSelectedThreadTurn()
    expect(state.selectedThreadInProgress.value).toBe(false)
    if (completionFirst) emit('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted' } })
    await state.reloadThreadMessages(threadId)
    expect(state.messages.value.map(message => message.text)).toEqual([
      'Older task', 'Older answer', 'Do a new task', 'Working on the new task.', ...(completionFirst ? ['You stopped'] : []),
    ])

    if (!completionFirst) emit('turn/completed', { threadId, turn: { id: turnId, status: 'interrupted' } })
    expect(state.messages.value.map(message => message.text)).toEqual([
      'Older task', 'Older answer', 'Do a new task', 'Working on the new task.', 'You stopped',
    ])
    expect(state.messages.value.filter(message => message.id === 'new-user')).toHaveLength(1)
    expect(state.messages.value.filter(message => message.id === 'new-partial')).toHaveLength(1)
    state.stopRealtimeSync()
  })
})

describe('active writer lock', () => {
  const writerError = new Error('RPC thread/resume failed with HTTP 502: thread writer-thread already has an active writer')
  const idle = { messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {}, runtimeStatus: 'idle' }
  const resumedWithoutTurns = { ...idle, model: 'gpt-5.4', reasoningEffort: 'medium', historyExcluded: true }
  const running = { ...idle, inProgress: true, activeTurnId: 'external-turn', runtimeStatus: 'working', activeTurnReasoningSummary: 'Reviewing changes' }

  it('loads a blocked first page on manual writer retry before unlocking', async () => {
    installTestWindow()
    const state = useDesktopState()
    state.primeSelectedThread('writer-thread')
    gatewayMocks.getThreadDetail.mockRejectedValueOnce(writerError)

    await state.loadMessages('writer-thread')

    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(state.error.value).toBe('')
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()

    gatewayMocks.resumeThread.mockResolvedValueOnce(resumedWithoutTurns)
    gatewayMocks.getThreadDetail.mockImplementationOnce(async () => {
      expect(state.selectedWriterLock.value?.retry).toBe('checking')
      return { ...idle, messages: [uiMessage({ id: 'initial', role: 'user', text: 'Retained history' })] }
    })
    await state.retrySelectedWriterLock()
    expect(state.messages.value.map(message => message.text)).toEqual(['Retained history'])
    expect(state.selectedThreadWriterLocked.value).toBe(false)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
  })

  it('keeps a newer writer lock acquired during history recovery and retries the missing page', async () => {
    installTestWindow()
    const state = useDesktopState()
    const id = 'writer-thread'
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockRejectedValueOnce(writerError).mockImplementationOnce(async () => {
      state.lockThreadForActiveWriter(id, new Error('another client already has an active writer'))
      return idle
    }).mockResolvedValueOnce(idle)
    gatewayMocks.resumeThread.mockResolvedValueOnce(resumedWithoutTurns).mockResolvedValueOnce(resumedWithoutTurns)
    await state.loadMessages(id)
    await state.retrySelectedWriterLock()
    expect(state.selectedThreadWriterLockReason.value).toContain('another client')
    await state.retrySelectedWriterLock()
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(3)
    expect(state.selectedThreadWriterLocked.value).toBe(false)
  })

  it('does not lock from an active snapshot without writer conflict evidence', async () => {
    installTestWindow()
    const state = useDesktopState()
    state.primeSelectedThread('writer-thread')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(running)

    await state.loadMessages('writer-thread')

    expect(state.selectedThreadWriterLocked.value).toBe(false)
    expect(state.selectedThreadInProgress.value).toBe(true)
  })

  it('shows a retryable read error in the read-only child inspector without locking the parent composer', async () => {
    installTestWindow()
    const parentId = 'writer-thread'
    const childId = 'subagent-not-listed'
    const state = useDesktopState()
    state.primeSelectedThread(parentId)
    gatewayMocks.getThreadDetail.mockRejectedValueOnce(writerError)

    await state.inspectAgent(childId)

    expect(state.agentTranscript.value).toMatchObject({ id: childId, failed: true, loaded: false, messages: [] })
    expect(state.selectedThreadWriterLocked.value).toBe(false)
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.error.value).toBe('')
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()

    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      model: 'gpt-5.4', reasoningEffort: 'medium', runtimeStatus: 'idle',
      inProgress: false, activeTurnId: '', hasMoreOlder: false,
      turnIndexByTurnId: { childTurn: 0 },
      context: { parentThreadId: parentId, cwd: '/tmp/project', agentNickname: '', model: 'gpt-5.4', effort: 'medium' },
      messages: [uiMessage({ id: 'child-reply', role: 'assistant', text: 'Reply from inspected subagent.', turnId: 'childTurn', turnIndex: 0, phase: 'final_answer' })],
    })
    await state.inspectAgent(childId)

    expect(state.agentTranscript.value).toMatchObject({
      id: childId, parentThreadId: parentId, failed: false, loaded: true,
      messages: [expect.objectContaining({ id: 'child-reply', text: 'Reply from inspected subagent.' })],
    })
    expect(state.selectedThreadWriterLocked.value).toBe(false)
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
  })

  it('locks when an older history page reports an active writer', async () => {
    installTestWindow()
    const state = useDesktopState()
    state.primeSelectedThread('writer-thread')
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({
      ...idle,
      messages: [uiMessage({ id: 'turn-2', role: 'user', text: 'Earlier', turnId: 'turn-2', turnIndex: 2 })],
      startTurnIndex: 2,
      hasMoreOlder: true,
      turnIndexByTurnId: { 'turn-2': 2 },
    })
    await state.loadMessages('writer-thread')
    gatewayMocks.getOlderThreadMessages.mockRejectedValueOnce(writerError)

    await state.loadOlderMessages('writer-thread')

    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(state.error.value).toBe('')
  })

  it('locks a directly linked history thread when its summary read reports an active writer', async () => {
    installTestWindow()
    const state = useDesktopState()
    state.primeSelectedThread('writer-thread')
    gatewayMocks.getThreadSummary.mockRejectedValueOnce(writerError)

    await expect(state.ensureThreadSummaryLoaded('writer-thread')).resolves.toBe(false)

    expect(state.selectedThreadWriterLocked.value).toBe(true)
  })

  it.each(['error', 'turn/completed'])('locks only the affected thread on a realtime %s conflict', async (method) => {
    installTestWindow()
    const state = useDesktopState()
    state.primeSelectedThread('other-thread')
    let notify!: (event: { method: string; params: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => { notify = callback; return vi.fn() })
    state.startRealtimeSync()
    const threadId = 'writer-thread'
    const error = { message: writerError.message }
    const params = method === 'error'
      ? { threadId, turnId: 'conflict', error, willRetry: false }
      : { threadId, turn: { id: 'conflict', status: 'failed', error } }
    notify({ method, params })
    expect(state.selectedThreadWriterLocked.value).toBe(false)
    expect(state.error.value).toBe('')
    state.primeSelectedThread(threadId)
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(state.selectedLiveOverlay.value).toBeNull()
    await expect(state.sendMessageToThread(threadId, 'must not send')).resolves.toBe(false)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it('cancels a pending send if another writer is reported before resume replies', async () => {
    installTestWindow()
    const state = useDesktopState()
    const threadId = 'writer-thread'
    state.primeSelectedThread(threadId)
    let notify!: (event: { method: string; params: unknown }) => void
    gatewayMocks.subscribeCodexNotifications.mockImplementationOnce((callback) => { notify = callback; return vi.fn() })
    state.startRealtimeSync()
    gatewayMocks.resumeThread.mockImplementationOnce(async () => {
      notify({ method: 'error', params: { threadId, error: { message: writerError.message }, willRetry: false } })
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(idle)
      await state.reloadThreadMessages(threadId)
      return { ...idle, model: 'gpt-5.4', reasoningEffort: 'medium' }
    })
    await expect(state.sendMessageToThread(threadId, 'keep as a draft')).rejects.toThrow('active writer')
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedLiveOverlay.value).toBeNull()
    expect(state.messages.value).toEqual([])
    state.stopRealtimeSync()
  })

  it('keeps a conflicting thread read-only through old idle snapshots, then releases after a real running turn finishes', async () => {
    installTestWindow()
    const selected = thread('writer-thread', '/tmp/project')
    setupRefreshMocks([{ projectName: 'project', threads: [selected] }])
    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    gatewayMocks.resumeThread.mockRejectedValueOnce(writerError)
    const state = useDesktopState()
    state.primeSelectedThread(selected.id)
    await state.refreshAll({ includeSelectedThreadMessages: true, awaitAncillaryRefreshes: true })
    await expect(state.sendMessageToSelectedThread('hello')).rejects.toThrow('already has an active writer')
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(state.selectedThreadWriterLockReason.value).toContain('already has an active writer')
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedLiveOverlay.value).toBeNull()
    await state.reloadThreadMessages(selected.id)
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(1)

    gatewayMocks.getThreadDetail.mockResolvedValueOnce(running)
    await state.reloadThreadMessages(selected.id)
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Reviewing changes')
    await state.interruptSelectedThreadTurn()
    await expect(state.sendMessageToThread(selected.id, 'blocked')).resolves.toBe(false)
    await expect(state.updateThreadGoal(selected.id, { status: 'paused' })).rejects.toThrow('active writer')
    await expect(state.clearThreadGoalForThread(selected.id)).resolves.toBe(false)
    await expect(state.respondToPendingServerRequest({ id: 1, result: {} })).resolves.toBe(false)
    await expect(state.rollbackSelectedThread('turn-id')).resolves.toBe(false)
    expect(gatewayMocks.interruptThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
    expect(goalMocks.clearThreadGoal).not.toHaveBeenCalled()
    expect(gatewayMocks.replyToServerRequest).not.toHaveBeenCalled()
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()

    gatewayMocks.getThreadDetail.mockResolvedValue({
      messages: [], inProgress: false, activeTurnId: '', hasMoreOlder: false, turnIndexByTurnId: {},
    })
    await state.reloadThreadMessages(selected.id)
    expect(state.selectedThreadWriterLocked.value).toBe(false)
  })

  it('handles turn/start conflicts per thread, and an explicit retry never sends the rejected text', async () => {
    installTestWindow()
    const state = useDesktopState()
    state.primeSelectedThread('writer-thread')
    const resumed = { ...idle, model: 'gpt-5.4', reasoningEffort: 'medium' }
    gatewayMocks.resumeThread.mockResolvedValueOnce(resumed).mockRejectedValueOnce(writerError).mockResolvedValueOnce(resumed)
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('RPC turn/start failed: thread writer-thread already has an active writer'))
    await expect(state.sendMessageToSelectedThread('keep this text')).rejects.toThrow('active writer')
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(state.messages.value).toEqual([])
    state.primeSelectedThread('other-thread')
    expect(state.selectedThreadWriterLocked.value).toBe(false)
    state.primeSelectedThread('writer-thread')
    await state.retrySelectedWriterLock()
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    await Promise.all([state.retrySelectedWriterLock(), state.retrySelectedWriterLock()])
    expect(state.selectedThreadWriterLocked.value).toBe(false)
    expect(gatewayMocks.resumeThread).toHaveBeenCalledTimes(3)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
  })

  it('does not release a running writer lock on a read already in flight before the conflict', async () => {
    installTestWindow()
    const id = 'writer-thread'
    const state = useDesktopState()
    state.primeSelectedThread(id)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(running)
    await state.reloadThreadMessages(id)
    let resolveRead: ((detail: typeof idle) => void) | undefined
    gatewayMocks.getThreadDetail.mockReturnValueOnce(new Promise((resolve) => { resolveRead = resolve }))
    const stale = state.reloadThreadMessages(id)
    gatewayMocks.steerThreadTurn.mockRejectedValueOnce(writerError)
    await expect(state.sendMessageToSelectedThread('steer')).rejects.toThrow('active writer')
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
    resolveRead?.(idle)
    await stale
    expect(state.selectedThreadWriterLocked.value).toBe(true)
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.selectedLiveOverlay.value?.activityLabel).toBe('Reviewing changes')
  })
})

describe('persisted Goal retry display metadata', () => {
  const threadId = 'goal-display-history'
  const failure = (turnId: string, turnIndex: number, message = 'HTTP 429') => ({
    ...turnErrorMessage({ turnId, message, additionalDetails: 'request id ' + turnId, willRetry: false }), turnIndex,
  })
  const page = (messages: UiMessage[], turnIndexByTurnId: Record<string, number>,
    goalRetryLinks?: Array<{ failedTurnId: string; resumedTurnId: string }>) => ({
    model: 'gpt-5.4', reasoningEffort: 'medium', messages, turnIndexByTurnId, goalRetryLinks,
    runtimeStatus: 'idle', inProgress: false, activeTurnId: '',
    startTurnIndex: Math.min(...Object.values(turnIndexByTurnId)), hasMoreOlder: false,
  })
  const link = (failedTurnId: string, resumedTurnId: string) => ({ failedTurnId, resumedTurnId })

  function open() {
    const { emit } = installRealtimeWindow()
    const storage = new Map<string, string>()
    vi.stubGlobal('window', { ...window, sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) },
      removeItem: (key: string) => { storage.delete(key) },
    } })
    expect(storage.size).toBe(0)
    const state = useDesktopState({ goalAutoRetryEnabled: true, goalAutoRetryMaxAttempts: 2 })
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    const errors = () => state.messages.value.flatMap(row => row.turnError ? [row.turnError] : [])
    return { state, emit, errors, storage }
  }

  function expectNoRetryWork() {
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
  }

  it('hydrates a fresh tab before projecting its first page without resuming a goal or losing public output', async () => {
    const { state, errors, storage } = open()
    const commentary = uiMessage({ id: 'commentary', role: 'assistant', text: 'Inspecting files', phase: 'commentary', turnId: 'a', turnIndex: 1 })
    const command = uiMessage({ id: 'command', role: 'assistant', text: 'bun test', messageType: 'commandExecution', turnId: 'a', turnIndex: 1,
      commandExecution: { command: 'bun test', status: 'completed', aggregatedOutput: 'All tests passed', exitCode: 0 } })
    const answer = uiMessage({ id: 'answer', role: 'assistant', text: 'Recovered answer', phase: 'final_answer', turnId: 'b', turnIndex: 2 })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page([failure('earlier', 0, 'Earlier independent error'),
      commentary, command, failure('a', 1), answer, failure('later', 3, 'Later independent error')],
    { earlier: 0, a: 1, b: 2, later: 3 }, [link('a', 'b')]))
    await state.loadMessages(threadId)
    expect(errors().map(row => row.turnId)).toEqual(['earlier', 'later'])
    expect(errors().every(row => row.previousAttempts === undefined)).toBe(true)
    expect(state.messages.value).toEqual(expect.arrayContaining([commentary, command, answer]))
    expect([...storage.values()].join('')).not.toMatch(/Inspecting|bun test|request id|Recovered/u)
    await vi.advanceTimersByTimeAsync(2000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    expectNoRetryWork()
    state.stopRealtimeSync()
  })

  it('imports links from an older page and keeps an unloaded successor error visible', async () => {
    const { state, errors } = open()
    // b -> c is confirmed metadata, but c has not been loaded. The error in
    // b must remain even after the older a -> b association is hydrated.
    gatewayMocks.getThreadDetail.mockResolvedValueOnce({ ...page([failure('b', 1)], { b: 1 }), hasMoreOlder: true })
    gatewayMocks.getOlderThreadMessages.mockResolvedValueOnce(page([failure('a', 0)], { a: 0 }, [link('b', 'c'), link('a', 'b')]))
    await state.loadMessages(threadId)
    expect(errors().map(row => row.turnId)).toEqual(['b'])
    await state.loadOlderMessages(threadId)
    expect(errors()).toMatchObject([{ turnId: 'b', previousAttempts: ['HTTP 429\nrequest id a'] }])
    expect(gatewayMocks.getOlderThreadMessages).toHaveBeenCalledExactlyOnceWith(threadId, 'b')
    const answer = uiMessage({ id: 'answer', role: 'assistant', text: 'Recovered', phase: 'final_answer', turnId: 'c', turnIndex: 2 })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page([failure('b', 1), answer], { b: 1, c: 2 }))
    await state.reloadThreadMessages(threadId)
    expect(errors()).toEqual([])
    expect(state.messages.value).toContainEqual(answer)
    expectNoRetryWork()
    state.stopRealtimeSync()
  })

  it('applies a compact duplicate SSE link without history RPC or goal scheduling and clears it on account reset', async () => {
    const { state, errors, emit, storage } = open()
    const answer = uiMessage({ id: 'answer', role: 'assistant', text: 'Recovered', phase: 'final_answer', turnId: 'b', turnIndex: 1 })
    const snapshot = page([failure('a', 0), answer], { a: 0, b: 1 })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot)
    await state.loadMessages(threadId)
    expect(errors().map(row => row.turnId)).toEqual(['a'])
    emit('codes/thread/goalRetryLink', { threadId, ...link('a', 'b') })
    expect(errors()).toEqual([])
    const stored = [...storage.values()]
    emit('codes/thread/goalRetryLink', { threadId, ...link('a', 'b') })
    emit('codes/thread/goalRetryLink', { threadId, ...link('b', 'a') })
    emit('codes/thread/goalRetryLink', { threadId, ...link('a', 'unrelated') })
    emit('codes/thread/goalRetryLink', { threadId, failedTurnId: null, resumedTurnId: 'b' })
    expect(errors()).toEqual([])
    expect([...storage.values()]).toEqual(stored)
    await vi.advanceTimersByTimeAsync(2000)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    expect(gatewayMocks.getOlderThreadMessages).not.toHaveBeenCalled()
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    expect(state.selectedThreadInProgress.value).toBe(false)
    expectNoRetryWork()
    state.stopRealtimeSync({ accountChanged: true })
    expect(storage.size).toBe(0)
    const reloaded = useDesktopState()
    reloaded.primeSelectedThread(threadId)
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(snapshot)
    await reloaded.loadMessages(threadId)
    expect(reloaded.messages.value.flatMap(row => row.turnError ? [row.turnError.turnId] : [])).toEqual(['a'])
  })
})

describe('temporary confirmed Goal retry presentation', () => {
  const threadId = 'goal-live-presentation'
  const link = { failedTurnId: 'A', resumedTurnId: 'B' }
  const source = turnErrorMessage({ turnId: 'A', message: 'HTTP 429', additionalDetails: 'source request A', willRetry: false })
  const unrelated = turnErrorMessage({ turnId: 'earlier', message: 'Independent failure', willRetry: false })
  const publicSource = uiMessage({ id: 'source-commentary', role: 'assistant', text: 'A public partial reply', phase: 'commentary', turnId: 'A', turnIndex: 1 })
  const publicRetry = uiMessage({ id: 'retry-commentary', role: 'assistant', text: 'B running commentary', phase: 'commentary', turnId: 'B', turnIndex: 2 })
  const command = uiMessage({ id: 'retry-command', role: 'assistant', text: 'bun test', turnId: 'B', turnIndex: 2, messageType: 'commandExecution',
    commandExecution: { command: 'bun test', status: 'inProgress', aggregatedOutput: 'B tool output' } })
  const page = (extra: Record<string, unknown> = {}) => ({
    model: 'gpt-5.4', reasoningEffort: 'medium', messages: [unrelated, source, publicSource, publicRetry, command],
    runtimeStatus: 'working', inProgress: true, activeTurnId: 'B', hasMoreOlder: false,
    startTurnIndex: 0, turnIndexByTurnId: { earlier: 0, A: 1, B: 2 }, ...extra,
  })
  function open() {
    const { emit } = installRealtimeWindow()
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    const errors = () => state.messages.value.filter(message => message.messageType === 'turnError').map(message => message.turnId)
    return { state, emit, errors }
  }
  function noWork() {
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.resumeThread).not.toHaveBeenCalled()
  }

  it('hydrates an empty observer from its existing latest page without retry work or lost output', async () => {
    const { state, errors } = open()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page({ goalRetryActivity: link }))
    await state.loadMessages(threadId)
    expect(errors()).toEqual(['earlier'])
    expect(state.messages.value).toEqual(expect.arrayContaining([publicSource, publicRetry, command]))
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.getGoalAutoRetryState(threadId).pending).toBe(false)
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    noWork()
    state.stopRealtimeSync()
  })

  it('keeps the verified Goal retry covered through errors replayed by an earlier turn', async () => {
    const { state, emit, errors } = open()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page({ goalRetryActivity: link }))
    await state.loadMessages(threadId)
    expect(errors()).toEqual(['earlier'])
    emit('error', { threadId, turnId: 'earlier', willRetry: true, error: { message: 'Reconnecting 1/5' } })
    expect(errors()).toEqual(['earlier'])
    expect(state.selectedLiveOverlay.value?.errorText).toBe('')
    emit('error', { threadId, turnId: 'earlier', willRetry: false, error: { message: unrelated.text } })
    expect(errors()).toEqual(['earlier'])
    expect(state.selectedThreadInProgress.value).toBe(true)
    expect(state.messages.value).toEqual(expect.arrayContaining([publicSource, publicRetry, command]))
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledOnce()
    noWork()
    state.stopRealtimeSync()
  })

  it('covers only its exact source during B and keeps it covered through final durable takeover', async () => {
    const { state, emit, errors } = open()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page())
    await state.loadMessages(threadId)
    expect(errors()).toEqual(['earlier', 'A'])
    const reads = gatewayMocks.getThreadDetail.mock.calls.length
    emit('codes/thread/goalRetryActivity', { threadId, ...link, active: true })
    expect(errors()).toEqual(['earlier'])
    expect(state.messages.value).toEqual(expect.arrayContaining([publicSource, publicRetry, command]))
    expect(state.getGoalAutoRetryState(threadId).pending).toBe(false)
    emit('turn/completed', { threadId, turn: { id: 'B', status: 'completed' } })
    expect(errors()).toEqual(['earlier'])
    emit('codes/thread/goalRetryLink', { threadId, ...link })
    emit('codes/thread/goalRetryActivity', { threadId, ...link, active: false })
    expect(errors()).toEqual(['earlier'])
    expect(gatewayMocks.getThreadDetail).toHaveBeenCalledTimes(reads)
    noWork()
    state.stopRealtimeSync()
  })

  it.each(['cancel', 'unrelated owner', 'writer lock', 'revert', 'interruption', 'goal change', 'late true'])(
    'restores the source on %s and rejects a stale activity replay', async cause => {
      const { state, emit, errors } = open()
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(page({ goalRetryActivity: link }))
      await state.loadMessages(threadId)
      expect(errors()).toEqual(['earlier'])
      if (cause === 'cancel') state.cancelGoalAutoRetry(threadId)
      if (cause === 'unrelated owner') emit('codes/thread/activity', { threadId, turnId: 'C', status: { type: 'active', activeFlags: [] } })
      if (cause === 'writer lock') state.lockThreadForActiveWriter(threadId, new Error('thread already has an active writer'))
      if (cause === 'revert') emit('thread/reverted', { threadId })
      if (cause === 'interruption') emit('turn/completed', { threadId, turn: { id: 'B', status: 'interrupted' } })
      if (cause === 'goal change') emit('thread/goal/updated', { threadId, goal: { ...goalSnapshot(threadId, 'Different goal'), status: 'paused' } })
      if (cause === 'late true') emit('codes/thread/goalRetryActivity', { threadId, ...link, active: false })
      expect(errors()).toContain('A')
      emit('codes/thread/goalRetryActivity', { threadId, ...link, active: true })
      expect(errors()).toContain('A')
      expect(state.messages.value).toContainEqual(publicSource)
      expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
      state.stopRealtimeSync()
    },
  )

  it('keeps an SSE revocation newer than an already in-flight page', async () => {
    const { state, emit, errors } = open()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page({ goalRetryActivity: link }))
    await state.loadMessages(threadId)
    let finish!: (value: ReturnType<typeof page>) => void
    gatewayMocks.getThreadDetail.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const loading = state.reloadThreadMessages(threadId)
    emit('codes/thread/goalRetryActivity', { threadId, ...link, active: false })
    finish(page({ goalRetryActivity: link }))
    await loading
    expect(errors()).toEqual(['earlier', 'A'])
    noWork()
    state.stopRealtimeSync()
  })

  it('keeps a newer SSE activity when an already in-flight page says null', async () => {
    const { state, emit, errors } = open()
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page())
    await state.loadMessages(threadId)
    let finish!: (value: ReturnType<typeof page>) => void
    gatewayMocks.getThreadDetail.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const loading = state.reloadThreadMessages(threadId)
    emit('codes/thread/goalRetryActivity', { threadId, ...link, active: true })
    finish(page({ goalRetryActivity: null }))
    await loading
    expect(errors()).toEqual(['earlier'])
    noWork()
    state.stopRealtimeSync()
  })

  it('keeps B covered across same-Goal natural completion before the final link', async () => {
    const { state, emit, errors } = open()
    const goal = goalSnapshot(threadId, 'Keep working')
    emit('thread/goal/updated', { threadId, goal })
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page({ goalRetryActivity: link }))
    await state.loadMessages(threadId)
    emit('thread/goal/updated', { threadId, turnId: 'B', goal: { ...goal, status: 'complete' } })
    expect(errors()).toEqual(['earlier'])
    emit('turn/completed', { threadId, turn: { id: 'B', status: 'completed' } })
    expect(errors()).toEqual(['earlier'])
    emit('codes/thread/goalRetryActivity', { threadId, ...link, active: false })
    expect(errors()).toEqual(['earlier', 'A'])
    state.stopRealtimeSync()
  })

  it.each(['user input reply', 'queue SSE acknowledgement', 'native user message', 'manual stop'])(
    'revokes a running cover on %s without losing public work', async action => {
      const { state, emit, errors } = open()
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(page({ goalRetryActivity: link }))
      await state.loadMessages(threadId)
      expect(errors()).toEqual(['earlier'])
      if (action === 'user input reply') {
        emit('server/request', { id: 47, method: 'item/tool/requestUserInput', params: {
          threadId, turnId: 'B', itemId: 'question', questions: [{ id: 'answer' }],
        } })
        await expect(state.sendMessageToThread(threadId, 'User answer')).resolves.toBe(true)
        expect(gatewayMocks.replyToServerRequest).toHaveBeenCalledOnce()
        expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
      } else if (action === 'queue SSE acknowledgement') {
        gatewayMocks.addQueuedThreadMessage.mockImplementationOnce(async (id, message) => {
          emit('thread/queue/changed', { threadId: id, queue: [message] })
          expect(errors()).toEqual(['earlier', 'A'])
          throw new Error('ACK lost after accepted SSE')
        })
        await expect(state.sendMessageToThread(threadId, 'Queued intervention', [], [], [], { mode: 'queue' })).resolves.toBe(true)
      } else if (action === 'native user message') {
        emit('item/completed', { threadId, turnId: 'B', item: { id: 'native-steer', type: 'userMessage', content: [
          { type: 'text', text: 'Native explicit intervention', text_elements: [] },
        ] } })
      } else {
        gatewayMocks.interruptThreadTurn.mockResolvedValueOnce(undefined)
        await state.interruptSelectedThreadTurn()
        expect(gatewayMocks.interruptThreadTurn).toHaveBeenCalledExactlyOnceWith(threadId, 'B')
      }
      expect(errors()).toEqual(['earlier', 'A'])
      emit('codes/thread/goalRetryActivity', { threadId, ...link, active: true })
      expect(errors()).toEqual(['earlier', 'A'])
      expect(state.messages.value).toContainEqual(publicSource)
      expect(state.messages.value).toContainEqual(publicRetry)
      state.stopRealtimeSync()
    },
  )

  it.each(['steer', 'user input reply', 'queue ACK', 'queue SSE before lost ACK'] as const)(
    'keeps the newer B to C cover when the old B %s is accepted late', async action => {
      const { state, emit, errors } = open()
      gatewayMocks.getThreadDetail.mockResolvedValueOnce(page({ goalRetryActivity: link }))
      await state.loadMessages(threadId)
      expect(errors()).toEqual(['earlier'])
      let accept!: () => void
      let queued: Parameters<typeof gatewayMocks.addQueuedThreadMessage>[1] | undefined
      if (action === 'steer') {
        gatewayMocks.steerThreadTurn.mockImplementationOnce(() => new Promise(resolve => { accept = () => resolve('B') }))
      } else if (action === 'user input reply') {
        emit('server/request', { id: 48, method: 'item/tool/requestUserInput', params: {
          threadId, turnId: 'B', itemId: 'old-question', questions: [{ id: 'answer' }],
        } })
        gatewayMocks.replyToServerRequest.mockImplementationOnce(() => new Promise(resolve => { accept = () => resolve(undefined) }))
      } else {
        gatewayMocks.addQueuedThreadMessage.mockImplementationOnce((_threadId, message) => {
          queued = message
          return new Promise((resolve, reject) => {
            accept = action === 'queue ACK' ? () => resolve(undefined) : () => reject(new Error('ACK lost after accepted SSE'))
          })
        })
      }
      const sending = state.sendMessageToThread(threadId, 'Input for B', [], [], [],
        action.startsWith('queue') ? { mode: 'queue' } : {})
      await vi.advanceTimersByTimeAsync(0)
      expect(accept).toEqual(expect.any(Function))
      emit('turn/completed', { threadId, turn: { id: 'B', status: 'failed', error: { message: 'HTTP 429' } } })
      emit('turn/started', { threadId, turn: { id: 'C', status: 'inProgress' } })
      emit('codes/thread/goalRetryActivity', { threadId, failedTurnId: 'B', resumedTurnId: 'C', active: true })
      const failures = errors()
      expect(failures).toEqual(['earlier', 'A'])
      if (action === 'queue SSE before lost ACK') {
        expect(queued).toBeDefined()
        emit('thread/queue/changed', { threadId, queue: [queued] })
        expect(errors()).toEqual(failures)
      }
      accept()
      await expect(sending).resolves.toBe(true)
      expect(errors()).toEqual(failures)
      emit('codes/thread/goalRetryActivity', { threadId, ...link, active: true })
      expect(errors()).toEqual(failures)
      expect(state.selectedThreadInProgress.value).toBe(true)
      expect(state.messages.value).toContainEqual(publicSource)
      expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
      state.stopRealtimeSync()
    },
  )

  it('does not import old page activity after a bridge runtime reset', async () => {
    const { state, emit, errors } = open()
    let finish!: (value: ReturnType<typeof page>) => void
    gatewayMocks.getThreadDetail.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const loading = state.loadMessages(threadId)
    state.stopRealtimeSync()
    finish(page({ goalRetryActivity: link }))
    await loading
    expect(errors()).toEqual([])
    gatewayMocks.getThreadDetail.mockResolvedValueOnce(page())
    await state.loadMessages(threadId)
    expect(errors()).toEqual(['earlier', 'A'])
    noWork()
  })
})

describe('goal automatic retry', () => {
  const idle = {
    model: 'gpt-5.4', reasoningEffort: 'medium', messages: [], runtimeStatus: 'idle', inProgress: false,
    activeTurnId: '', activeTurnReasoningEffort: '', activeTurnStartedAtMs: null, activeTurnReasoningSummary: '',
    hasMoreOlder: false, turnIndexByTurnId: {},
  }

  beforeEach(() => {
    // Keep the SSE fixture authoritative during backoff; there is no saved history in these tests.
    gatewayMocks.getThreadDetail.mockReset().mockRejectedValue(new Error('No saved history'))
  })

  function openGoal(options: Parameters<typeof useDesktopState>[0] = {}) {
    const { emit } = installRealtimeWindow()
    const threadId = 'goal-auto-retry'
    const goal = goalSnapshot(threadId, 'Keep working')
    const state = useDesktopState({ goalAutoRetryEnabled: true, goalAutoRetryMaxAttempts: 2, ...options })
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('thread/goal/updated', { threadId, goal })
    gatewayMocks.resumeThread.mockResolvedValue(idle)
    gatewayMocks.startThreadTurn.mockReset().mockResolvedValueOnce('goal-turn-1')
    return { state, emit, threadId, goal }
  }

  async function startNativeGoal(home = false) {
    const { emit } = installRealtimeWindow()
    const threadId = 'native-goal-retry'
    const goal = goalSnapshot(threadId, 'Keep testing')
    const blocked = { ...goal, status: 'blocked' as const }
    const state = useDesktopState({ goalAutoRetryEnabled: true, goalAutoRetryMaxAttempts: 2 })
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    goalMocks.getThreadGoal.mockReset().mockResolvedValueOnce(null).mockResolvedValue(blocked)
    goalMocks.setThreadGoal.mockReset().mockResolvedValue(goal)
    if (home) {
      setupRefreshMocks([])
      gatewayMocks.startThread.mockResolvedValueOnce({ threadId, model: 'gpt-5.4' })
      gatewayMocks.startThreadTurn.mockReset().mockResolvedValueOnce('initial')
      await state.sendMessageToNewThread(goal.objective, '/tmp/project', [], [], [], { goalObjective: goal.objective })
    } else {
      gatewayMocks.listLoadedThreads.mockResolvedValueOnce([threadId])
      await state.submitGoalCommand(threadId, goal.objective, { expected: null, appendTranscriptItem: true })
    }
    const start = (turnId: string) => {
      emit('thread/goal/updated', { threadId, turnId: null, goal })
      emit('turn/started', { threadId, turn: { id: turnId, status: 'inProgress' } })
    }
    const confirm = (failedTurnId: string, resumedTurnId: string) => {
      emit('codes/thread/goalRetryLink', { threadId, failedTurnId, resumedTurnId })
    }
    const fail = (turnId: string, blockedLast = false) => {
      const error = { message: 'Too many requests', additionalDetails: 'request id ' + turnId,
        codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } } }
      const block = () => emit('thread/goal/updated', { threadId, turnId, goal: blocked })
      if (!blockedLast) block()
      emit('thread/status/changed', { threadId, status: { type: 'systemError' } })
      emit('error', { threadId, turnId, willRetry: false, error })
      emit('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error } })
      if (blockedLast) block()
    }
    start('initial')
    return { state, threadId, goal, blocked, start, fail, confirm, emit }
  }

  it.each([false, true])('resumes a local native Goal once even if blocked arrives last (home: %s)', async home => {
    const { state, threadId, fail, emit, blocked } = await startNativeGoal(home)
    fail('initial', true)
    emit('thread/goal/updated', { threadId, turnId: 'initial', goal: blocked })
    await vi.advanceTimersByTimeAsync(749)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledTimes(2)
    expect(goalMocks.setThreadGoal).toHaveBeenLastCalledWith(threadId, { status: 'active' }, 'automatic')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(home ? 1 : 0)
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each(['cancellation', 'exhaustion'])('keeps a retrying Goal active only in the sidebar across thread switches until %s', async outcome => {
    const { state, threadId, fail, start } = await startNativeGoal()
    state.insertThreadSummaries([thread(threadId, '/tmp/project'), thread('other', '/tmp/project')])
    const row = () => state.sidebarGroups.value.flatMap(group => group.threads).find(entry => entry.id === threadId)
    fail('initial')
    expect(state.selectedThreadInProgress.value).toBe(false)
    expect(state.selectedThread.value?.runtimeStatus).toBe('error')
    expect(row()).toMatchObject({ runtimeStatus: 'working', inProgress: true, unread: false })
    state.primeSelectedThread('other')
    await vi.advanceTimersByTimeAsync(750)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('running')
    expect(row()?.runtimeStatus).toBe('working')
    start('second')
    fail('second')
    expect(row()).toMatchObject({ runtimeStatus: 'working', unread: false })
    if (outcome === 'cancellation') state.cancelGoalAutoRetry(threadId)
    else {
      await vi.advanceTimersByTimeAsync(1500)
      start('third')
      fail('third')
    }
    expect(row()).toMatchObject({ runtimeStatus: 'error', inProgress: false })
    state.stopRealtimeSync()
  })

  it.each(['declined switch', 'steer', 'queue'] as const)('keeps the native Goal retry limit after %s', async action => {
    const { state, threadId, fail, start, emit } = await startNativeGoal()
    fail('initial')
    await vi.advanceTimersByTimeAsync(750)
    start('second')
    const activity = { threadId, failedTurnId: 'initial', resumedTurnId: 'second', active: true }
    const failures = () => state.messages.value.filter(message => message.messageType === 'turnError').map(message => message.turnId)
    emit('codes/thread/goalRetryActivity', activity)
    expect(failures()).not.toContain('initial')
    if (action === 'declined switch') {
      state.setSelectedModelId('new-model')
      gatewayMocks.isStepModelSwitchingEnabled.mockResolvedValueOnce(false)
      await expect(state.sendMessageToThread(threadId, 'Follow up')).resolves.toBe(false)
      expect(state.selectedSteerConflict.value?.turnId).toBe('second')
      state.dismissSteerConflict()
      expect(gatewayMocks.steerThreadTurn).not.toHaveBeenCalled()
      expect(failures()).not.toContain('initial')
    } else {
      await expect(state.sendMessageToThread(threadId, 'Follow up', [], [], [], { mode: action })).resolves.toBe(true)
      expect(failures()).toContain('initial')
      emit('codes/thread/goalRetryActivity', activity)
      expect(failures()).toContain('initial')
    }
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'running', attempt: 1 })
    fail('second')
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'scheduled', attempt: 2 })
    await vi.advanceTimersByTimeAsync(1500)
    start('third')
    emit('codes/thread/goalRetryActivity', { threadId, failedTurnId: 'second', resumedTurnId: 'third', active: true })
    expect(failures()).not.toContain('second')
    if (action !== 'declined switch') expect(failures()).toContain('initial')
    fail('third')
    await vi.advanceTimersByTimeAsync(5000)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledTimes(3)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    state.stopRealtimeSync()
  })

  it('replaces a scheduled Goal retry only when a valid new turn is submitted', async () => {
    const { state, threadId, emit } = openGoal()
    await state.sendMessageToThread(threadId, 'Original')
    emit('turn/completed', { threadId, turn: { id: 'goal-turn-1', status: 'failed', error: { message: 'HTTP 429' } } })
    await expect(state.sendMessageToThread(threadId, '   ')).resolves.toBe(false)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('scheduled')
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('manual')
    await expect(state.sendMessageToThread(threadId, 'New request')).resolves.toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(gatewayMocks.startThreadTurn.mock.calls.map(call => call[1])).toEqual(['Original', 'New request'])
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    state.stopRealtimeSync()
  })

  it('rechecks for a final answer received while verifying the blocked goal', async () => {
    const { state, threadId, fail, blocked, emit } = await startNativeGoal()
    let resolve!: (value: typeof blocked) => void
    goalMocks.getThreadGoal.mockReturnValueOnce(new Promise(done => { resolve = done }))
    fail('initial')
    await vi.advanceTimersByTimeAsync(750)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('running')
    emit('item/completed', { threadId, turnId: 'initial', item: { id: 'late', type: 'agentMessage', phase: 'final_answer', text: 'Done' } })
    resolve(blocked)
    await vi.advanceTimersByTimeAsync(5000)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledOnce()
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    state.stopRealtimeSync()
  })

  it.each(['cancel', 'exhaust', 'recover'])('projects only the latest native Goal failure after %s', async outcome => {
    const { state, threadId, start, fail, confirm, emit } = await startNativeGoal()
    const errors = () => state.messages.value.flatMap(row => row.turnError ? [row.turnError] : [])
    fail('initial')
    await vi.advanceTimersByTimeAsync(750)
    start('second')
    expect(errors()).toMatchObject([{ turnId: 'initial' }])
    fail('second')
    confirm('initial', 'second')
    const retry = state.getGoalAutoRetryState(threadId)
    const diagnostic = (id: string) => 'Too many requests\nHTTP 429\nrequest id ' + id
    expect(retry.failure?.previousAttempts).toEqual([diagnostic('initial')])
    expect(retry.failure?.additionalDetails).toBe('request id second')
    if (outcome === 'cancel') state.cancelGoalAutoRetry(threadId)
    else {
      await vi.advanceTimersByTimeAsync(1500)
      start('third')
      if (outcome === 'exhaust') fail('third')
      else emit('turn/completed', { threadId, turn: { id: 'third', status: 'completed' } })
      confirm('second', 'third')
    }
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    if (outcome === 'recover') expect(errors()).toEqual([])
    else {
      const last = outcome === 'cancel' ? 'second' : 'third'
      expect(errors()).toMatchObject([{ turnId: last }])
      expect(errors()[0].previousAttempts).toEqual(outcome === 'cancel'
        ? [diagnostic('initial')] : [diagnostic('initial'), diagnostic('second')])
      expect(errors()[0].additionalDetails).toBe('request id ' + last)
    }
    state.stopRealtimeSync()
  })

  it('keeps the activation wait separate from confirmed native retry error suppression', async () => {
    const { state, threadId, start, fail, emit, confirm } = await startNativeGoal()
    const errors = () => state.messages.value.flatMap(row => row.turnError ? [row.turnError] : [])
    fail('initial')
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'scheduled', pending: true, failedTurnId: 'initial' })
    expect(errors()).toMatchObject([{ turnId: 'initial' }])

    await vi.advanceTimersByTimeAsync(750)
    // thread/goal/set acknowledged activation, but Codex has not identified
    // the replacement turn yet. ThreadConversation must keep the original
    // terminal diagnostic behind the retry status during this interval.
    expect(goalMocks.setThreadGoal).toHaveBeenCalledTimes(2)
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'running', pending: true, failedTurnId: 'initial' })
    expect(errors()).toMatchObject([{ turnId: 'initial' }])

    start('second')
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'running', pending: false, failedTurnId: 'initial' })
    expect(errors()).toMatchObject([{ turnId: 'initial' }])
    emit('turn/completed', { threadId, turn: { id: 'second', status: 'completed' } })
    expect(errors()).toMatchObject([{ turnId: 'initial' }])
    confirm('initial', 'second')
    expect(errors()).toEqual([])
    state.stopRealtimeSync()
  })

  it.each(['public output', 'Goal completion'])('ends an activation wait on %s without inferring a native retry link', async evidence => {
    const { state, threadId, emit, fail, goal, confirm } = await startNativeGoal()
    const errors = () => state.messages.value.flatMap(row => row.turnError ? [row.turnError] : [])
    fail('initial')
    await vi.advanceTimersByTimeAsync(750)
    expect(state.getGoalAutoRetryState(threadId).pending).toBe(true)

    emit('thread/status/changed', { threadId, status: { type: 'idle' } })
    expect(state.getGoalAutoRetryState(threadId).pending).toBe(true)
    expect(errors()).toMatchObject([{ turnId: 'initial' }])

    if (evidence === 'public output') {
      emit('item/agentMessage/delta', {
        threadId, turnId: 'second', itemId: 'retry-answer', phase: 'final_answer', delta: 'Recovered answer',
      })
    } else {
      emit('thread/goal/updated', { threadId, turnId: 'second', goal: { ...goal, status: 'complete' as const } })
    }
    expect(state.getGoalAutoRetryState(threadId).pending).toBe(false)
    expect(errors()).toMatchObject([{ turnId: 'initial' }])
    emit('turn/completed', { threadId, turn: { id: 'second', status: 'completed', items: [] } })
    expect(errors()).toMatchObject([{ turnId: 'initial' }])
    confirm('initial', 'second')
    expect(errors()).toEqual([])
    state.stopRealtimeSync()
  })

  it('preserves both terminal failures until the bridge confirms a missed-start retry', async () => {
    const { state, threadId, emit, fail, confirm } = await startNativeGoal()
    const errors = () => state.messages.value.flatMap(row => row.turnError ? [row.turnError] : [])
    fail('initial')
    await vi.advanceTimersByTimeAsync(750)
    emit('item/agentMessage/delta', {
      threadId, turnId: 'second', itemId: 'partial-retry-answer', phase: 'commentary', delta: 'Partial reply before failure',
    })
    expect(state.getGoalAutoRetryState(threadId).pending).toBe(false)
    emit('turn/completed', {
      threadId,
      turn: { id: 'second', status: 'failed', items: [], error: { message: 'Terminal provider failure', additionalDetails: 'request id fatal-2' } },
    })
    expect(errors().map(error => error.turnId)).toEqual(['initial', 'second'])
    expect(errors().every(error => error.previousAttempts === undefined)).toBe(true)
    confirm('initial', 'second')
    expect(errors()).toMatchObject([{
      turnId: 'second', message: 'Terminal provider failure',
      previousAttempts: ['Too many requests\nHTTP 429\nrequest id initial'],
    }])
    state.stopRealtimeSync()
  })

  it('shows a fatal error without a turn ID and stops covering the earlier failure', async () => {
    const { state, threadId, emit, fail } = await startNativeGoal()
    fail('initial')
    await vi.advanceTimersByTimeAsync(750)
    expect(state.getGoalAutoRetryState(threadId).pending).toBe(true)
    emit('error', { threadId, willRetry: false, error: { message: 'Unattributed terminal failure' } })
    expect(state.getGoalAutoRetryState(threadId).pending).toBe(false)
    expect(state.selectedLiveOverlay.value?.errorText).toBe('Unattributed terminal failure')
    state.stopRealtimeSync()
  })

  it.each(['start', 'public output', 'Goal completion', 'terminal error'] as const)(
    'preserves an independent failure when the next unconfirmed native event is %s', async evidence => {
      const { state, threadId, start, fail, emit, goal } = await startNativeGoal()
      const tab = new Map<string, string>()
      vi.stubGlobal('window', { ...window, sessionStorage: {
        getItem: (key: string) => tab.get(key) ?? null,
        setItem: (key: string, value: string) => tab.set(key, value),
        removeItem: (key: string) => tab.delete(key),
      } })
      fail('initial')
      await vi.advanceTimersByTimeAsync(750)
      if (evidence === 'start') start('independent')
      else if (evidence === 'public output') emit('item/agentMessage/delta', {
        threadId, turnId: 'independent', itemId: 'independent-answer', phase: 'commentary', delta: 'An unrelated writer is working',
      })
      else if (evidence === 'Goal completion') emit('thread/goal/updated', {
        threadId, turnId: 'independent', goal: { ...goal, status: 'complete' },
      })
      else emit('error', { threadId, turnId: 'independent', willRetry: false, error: { message: 'Unrelated terminal error' } })
      expect(state.messages.value).toContainEqual(expect.objectContaining({ turnError: expect.objectContaining({ turnId: 'initial' }) }))
      expect(tab.has('codes.goal-retry-links.v2')).toBe(false)
      emit('turn/completed', { threadId, turn: { id: 'independent', status: 'completed' } })
      expect(state.messages.value).toContainEqual(expect.objectContaining({ turnError: expect.objectContaining({ turnId: 'initial' }) }))
      await vi.advanceTimersByTimeAsync(2000)
      expect(goalMocks.setThreadGoal).toHaveBeenCalledTimes(2)
      expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
      state.stopRealtimeSync()
    },
  )

  it('restores only confirmed automatic retry links on reload, without resuming the goal', async () => {
    const { state, threadId, start, fail, confirm } = await startNativeGoal()
    const tab = new Map<string, string>()
    vi.stubGlobal('window', { ...window, sessionStorage: {
      getItem: (key: string) => tab.get(key) ?? null,
      setItem: (key: string, value: string) => tab.set(key, value),
      removeItem: (key: string) => tab.delete(key),
    } })
    fail('initial')
    await vi.advanceTimersByTimeAsync(750)
    start('second')
    fail('second')
    confirm('initial', 'second')
    await vi.advanceTimersByTimeAsync(1500)
    start('third')
    fail('third')
    confirm('second', 'third')
    state.stopRealtimeSync()
    expect([...tab.values()].join('')).not.toMatch(/request id|Too many requests|Keep testing/u)

    const turns = ['initial', 'second', 'third', 'unrelated']
    gatewayMocks.getThreadDetail.mockResolvedValue({ ...idle, runtimeStatus: 'error',
      turnIndexByTurnId: Object.fromEntries(turns.map((id, index) => [id, index])),
      messages: turns.map((turnId, turnIndex) => ({ id: 'error:' + turnId, role: 'system', text: '', turnId, turnIndex,
        messageType: 'turnError', turnError: { turnId, message: 'HTTP 429', additionalDetails: 'saved ' + turnId, willRetry: false } })),
    })
    const reload = async () => {
      const reopened = useDesktopState({ goalAutoRetryEnabled: true, goalAutoRetryMaxAttempts: 2 })
      reopened.primeSelectedThread(threadId)
      await reopened.loadMessages(threadId)
      return reopened
    }
    const reopened = await reload()
    const errors = reopened.messages.value.flatMap(row => row.turnError ? [row.turnError] : [])
    expect(errors.map(error => error.turnId)).toEqual(['third', 'unrelated'])
    expect(errors[0].previousAttempts).toEqual(['HTTP 429\nsaved initial', 'HTTP 429\nsaved second'])
    expect(errors[1].previousAttempts).toBeUndefined()
    await vi.advanceTimersByTimeAsync(5000)
    expect(reopened.getGoalAutoRetryState(threadId).status).toBe('idle')
    expect(goalMocks.setThreadGoal).toHaveBeenCalledTimes(3)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    reopened.stopRealtimeSync({ accountChanged: true })
    expect((await reload()).messages.value.filter(row => row.turnError)).toHaveLength(4)
  })

  it('keeps the next native retry if the failed attempt’s acknowledgement arrives late', async () => {
    const { state, threadId, fail, goal, start } = await startNativeGoal()
    let resolve!: (value: typeof goal) => void
    goalMocks.setThreadGoal.mockReturnValueOnce(new Promise(done => { resolve = done }))
    fail('initial')
    await vi.advanceTimersByTimeAsync(750)
    start('second')
    fail('second')
    resolve(goal)
    await vi.advanceTimersByTimeAsync(1499)
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'scheduled', attempt: 2 })
    await vi.advanceTimersByTimeAsync(1)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledTimes(3)
    start('third')
    fail('third')
    await vi.advanceTimersByTimeAsync(5000)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledTimes(3)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    state.stopRealtimeSync()
  })

  it.each([false, true])('counts a 503 on native resume without duplicating an accepted turn (accepted: %s)', async accepted => {
    const { state, threadId, start, fail } = await startNativeGoal()
    goalMocks.setThreadGoal.mockImplementationOnce(async () => {
      if (accepted) start('second')
      throw new Error('HTTP 503')
    })
    fail('initial')
    await vi.advanceTimersByTimeAsync(2250)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledTimes(accepted ? 2 : 3)
    if (!accepted) start('second')
    fail('second')
    await vi.advanceTimersByTimeAsync(5000)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledTimes(3)
    expect(gatewayMocks.startThreadTurn).not.toHaveBeenCalled()
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    expect(state.getGoalAutoRetryState(threadId).attempt).toBe(accepted ? 2 : 0)
    state.stopRealtimeSync()
  })

  it('does not locally restart a native Goal activated only by another client', async () => {
    const { state, emit, threadId, goal } = openGoal()
    await state.sendMessageToThread(threadId, 'Continue')
    const blocked = { ...goal, status: 'blocked' as const }
    emit('thread/goal/updated', { threadId, turnId: 'goal-turn-1', goal: blocked })
    emit('turn/completed', {
      threadId,
      turn: {
        id: 'goal-turn-1', status: 'failed',
        error: {
          message: 'Too many requests',
          codexErrorInfo: { responseTooManyFailedAttempts: { httpStatusCode: 429 } },
        },
      },
    })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledOnce()
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    expect(goalMocks.getThreadGoal).not.toHaveBeenCalled()
    expect(goalMocks.setThreadGoal).not.toHaveBeenCalled()
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    state.stopRealtimeSync()
  })

  it('retries a pre-ID home start failure once and preserves the original Goal prompt', async () => {
    const { emit } = installRealtimeWindow()
    setupRefreshMocks([])
    const threadId = 'new-blocked-goal'
    const goal = goalSnapshot(threadId, 'Audit the tests')
    const state = useDesktopState({ goalAutoRetryEnabled: true, goalAutoRetryMaxAttempts: 2 })
    const onThreadCreated = vi.fn()
    gatewayMocks.startThread.mockResolvedValueOnce({ threadId, model: 'gpt-5.4' })
    gatewayMocks.startThreadTurn.mockReset().mockRejectedValueOnce(new Error('HTTP 429')).mockResolvedValueOnce('start')
    goalMocks.setThreadGoal.mockResolvedValueOnce(goal)
    goalMocks.getThreadGoal.mockResolvedValueOnce(null)
    state.startRealtimeSync()
    const sending = state.sendMessageToNewThread(goal.objective, '/tmp/project', [], [], [], {
      goalObjective: goal.objective, onThreadCreated, selectCreatedThread: false,
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(onThreadCreated).toHaveBeenCalledExactlyOnceWith(threadId)
    await vi.advanceTimersByTimeAsync(750)
    await expect(sending).resolves.toBe(threadId)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledOnce()
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each([
    { label: 'disabled by default', goalAutoRetryEnabled: undefined },
    { label: 'disabled explicitly', goalAutoRetryEnabled: false },
    { label: 'limited to zero', goalAutoRetryEnabled: true, goalAutoRetryMaxAttempts: 0 },
  ])('leaves a failed Goal intact when retries are $label', async ({ label: _, ...options }) => {
    const { state, emit, threadId } = openGoal(options)
    await state.sendMessageToThread(threadId, 'Continue')
    emit('turn/completed', {
      threadId, turn: { id: 'goal-turn-1', status: 'failed', error: { message: 'HTTP 429' } },
    })

    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    state.stopRealtimeSync()
  })

  it('honors an HTTP 429 start status even when the error text contains no retry hint', async () => {
    const { state, threadId } = openGoal()
    gatewayMocks.startThreadTurn.mockReset()
      .mockRejectedValueOnce(Object.assign(new Error('Request rejected'), { status: 429 }))
      .mockResolvedValueOnce('goal-turn-2')
    const sending = state.sendMessageToThread(threadId, 'Continue')
    await vi.advanceTimersByTimeAsync(0)
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'scheduled', attempt: 1 })
    await vi.advanceTimersByTimeAsync(750)
    await expect(sending).resolves.toBe(true)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
    state.stopRealtimeSync()
  })

  it.each(['commentary', 'final_answer'])('respects the first streamed %s delta before item/completed', async phase => {
    const { state, emit, threadId } = openGoal()
    await state.sendMessageToThread(threadId, 'Continue')
    const ids = { threadId, turnId: 'goal-turn-1' }
    emit('item/started', { ...ids, item: { id: 'answer', type: 'agentMessage', phase, text: '' } })
    emit('item/agentMessage/delta', { ...ids, itemId: 'answer', delta: 'Here is ' })
    emit('turn/completed', {
      threadId, turn: { id: ids.turnId, status: 'failed', error: { message: 'HTTP 429' } },
    })

    if (phase === 'commentary') gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-2')
    await vi.advanceTimersByTimeAsync(750)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(phase === 'commentary' ? 2 : 1)
    if (phase === 'final_answer') {
      expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
      expect(state.messages.value).toContainEqual(expect.objectContaining({ id: 'answer', text: 'Here is ' }))
    }
    state.stopRealtimeSync()
  })

  it('waits for Codex to exhaust its own retries, then consumes one attempt for duplicate terminal notifications', async () => {
    const { state, emit, threadId } = openGoal({ goalAutoRetryMaxAttempts: 1 })
    await state.sendMessageToThread(threadId, 'Continue')
    const turnId = 'goal-turn-1'
    const error = { message: 'Request rejected', codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 429 } } }
    emit('error', { threadId, turnId, error, willRetry: true })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    emit('error', { threadId, turnId, error, willRetry: false })
    emit('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error } })
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-2')
    await vi.advanceTimersByTimeAsync(750)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'running', attempt: 1 })
    state.stopRealtimeSync()
  })

  it('replays a recoverable Goal failure after backoff without adding a second optimistic prompt', async () => {
    const { state, emit, threadId } = openGoal()
    await state.sendMessageToThread(threadId, 'Continue')
    emit('turn/completed', { threadId, turn: { id: 'goal-turn-1', status: 'failed', error: { message: 'Capacity reached', codexErrorInfo: 'serverOverloaded' } } })
    await vi.advanceTimersByTimeAsync(220)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)

    gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-2')
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)
    expect(gatewayMocks.startThreadTurn.mock.calls[0]?.[1]).toBe('Continue')
    expect(gatewayMocks.startThreadTurn.mock.calls[1]?.[1]).toBe('Continue')
    state.stopRealtimeSync()
  })

  it('stops retrying once the failed turn has emitted a formal answer', async () => {
    const { state, emit, threadId } = openGoal()
    await state.sendMessageToThread(threadId, 'Continue')
    emit('item/completed', {
      threadId,
      turnId: 'goal-turn-1',
      item: { id: 'formal-answer', type: 'agentMessage', phase: 'final_answer', text: 'The work is complete.' },
    })
    emit('turn/completed', {
      threadId,
      turn: { id: 'goal-turn-1', status: 'failed', error: { message: 'HTTP 503 Service Unavailable', codexErrorInfo: 'internalServerError' } },
    })

    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    expect(state.messages.value).toContainEqual(expect.objectContaining({
      id: 'formal-answer', phase: 'final_answer', text: 'The work is complete.',
    }))
    state.stopRealtimeSync()
  })

  it('accepts a 429 response-stream failure before a formal answer', async () => {
    const { state, emit, threadId } = openGoal()
    await state.sendMessageToThread(threadId, 'Continue')
    emit('turn/completed', {
      threadId,
      turn: {
        id: 'goal-turn-1', status: 'failed',
        error: {
          message: 'Request rejected',
          codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
        },
      },
    })
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'scheduled', attempt: 1 })

    gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-2')
    await vi.advanceTimersByTimeAsync(750)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)
    state.stopRealtimeSync()
  })

  it('does not revive a failed turn when SSE completes it before the start receipt', async () => {
    const { state, emit, threadId } = openGoal()
    gatewayMocks.startThreadTurn.mockReset().mockImplementationOnce(async () => {
      const id = 'goal-turn-1'
      emit('turn/started', { threadId, turn: { id } })
      emit('turn/completed', { threadId, turn: { id, status: 'failed', error: { message: 'HTTP 429' } } })
      return id
    }).mockResolvedValueOnce('goal-turn-2')
    await state.sendMessageToThread(threadId, 'Continue')
    await vi.advanceTimersByTimeAsync(750)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.selectedLiveOverlay.value?.turnId).toBe('goal-turn-2')
    state.stopRealtimeSync()
  })

  it.each(['replaced', 'answered', 'revert rejected'])('does not replay a Goal if %s during backoff', async reason => {
    const { state, emit, threadId, goal } = openGoal()
    const turnId = 'goal-turn-1'
    await state.sendMessageToThread(threadId, 'Continue')
    emit('error', { threadId, turnId, error: { message: 'HTTP 429' }, willRetry: false })
    expect(state.getGoalAutoRetryState(threadId).status).toBe('scheduled')
    if (reason === 'replaced') {
      emit('thread/goal/updated', { threadId, goal: { ...goal, createdAt: goal.createdAt + 1, objective: 'Another goal' } })
    } else if (reason === 'answered') {
      emit('item/completed', { threadId, turnId, item: { id: 'late', type: 'agentMessage', phase: 'final_answer', text: 'Done' } })
    } else {
      gatewayMocks.revertThread.mockRejectedValueOnce(new Error('Invalid request'))
    }
    await vi.advanceTimersByTimeAsync(5_000)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(gatewayMocks.revertThread).toHaveBeenCalledTimes(reason === 'revert rejected' ? 1 : 0)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    expect(state.messages.value).toContainEqual(expect.objectContaining({ role: 'user', text: 'Continue' }))
    if (reason === 'answered') expect(state.messages.value).toContainEqual(expect.objectContaining({ id: 'late', text: 'Done' }))
    state.stopRealtimeSync()
  })

  it.each([1, 2])('shares the new Goal retry limit (%i) across saving its objective', async maxAttempts => {
    const { emit } = installRealtimeWindow()
    setupRefreshMocks([])
    const threadId = 'goal-auto-retry-new-thread'
    const objective = 'Keep working on the new thread'
    gatewayMocks.startThread.mockResolvedValueOnce({ threadId, model: 'gpt-5.4' })
    gatewayMocks.resumeThread.mockResolvedValue(idle)
    gatewayMocks.startThreadTurn.mockReset()
      .mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))
      .mockResolvedValueOnce('goal-turn-2')
    const goal = goalSnapshot(threadId, objective)
    goalMocks.getThreadGoal.mockResolvedValueOnce(null)
    goalMocks.setThreadGoal.mockResolvedValueOnce(goal)
    const state = useDesktopState({ goalAutoRetryEnabled: true, goalAutoRetryMaxAttempts: maxAttempts })
    state.startRealtimeSync()
    const sending = state.sendMessageToNewThread(objective, '/tmp/project', [], [], [], { goalObjective: objective })

    await vi.advanceTimersByTimeAsync(0)
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'scheduled', attempt: 1 })
    await vi.advanceTimersByTimeAsync(750)

    await expect(sending).resolves.toBe(threadId)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(goalMocks.setThreadGoal).toHaveBeenCalledExactlyOnceWith(threadId, {
      objective, status: 'active', tokenBudget: null,
    })
    emit('turn/completed', { threadId, turn: { id: 'goal-turn-2', status: 'failed', error: { message: 'HTTP 429' } } })
    if (maxAttempts === 2) gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-3')
    await vi.advanceTimersByTimeAsync(1499)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1 + maxAttempts)
    state.stopRealtimeSync()
  })

  it('keeps the accepted retry prompt when that turn completes successfully', async () => {
    const { state, emit, threadId } = openGoal()
    await state.sendMessageToThread(threadId, 'Continue')
    emit('turn/completed', {
      threadId,
      turn: { id: 'goal-turn-1', status: 'failed', error: { message: 'HTTP 503 Service Unavailable' } },
    })
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-2')
    await vi.advanceTimersByTimeAsync(750)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)

    emit('turn/completed', { threadId, turn: { id: 'goal-turn-2', status: 'completed' } })
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)
    state.stopRealtimeSync()
  })

  it('uses the configured retry count across repeated failures, including a turn/started that beats the RPC receipt', async () => {
    const { state, emit, threadId } = openGoal({ goalAutoRetryMaxAttempts: 2 })
    await state.sendMessageToThread(threadId, 'Continue')

    emit('turn/completed', {
      threadId,
      turn: {
        id: 'goal-turn-1', status: 'failed',
        error: { message: 'Rate limited', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } } },
      },
    })
    gatewayMocks.startThreadTurn.mockImplementationOnce(async () => {
      emit('turn/started', { threadId, turn: { id: 'goal-turn-2' } })
      return 'goal-turn-2'
    })
    await vi.advanceTimersByTimeAsync(750)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)

    emit('turn/completed', {
      threadId,
      turn: {
        id: 'goal-turn-2', status: 'failed',
        error: { message: 'Upstream unavailable', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } } },
      },
    })
    gatewayMocks.startThreadTurn.mockImplementationOnce(async () => {
      emit('turn/started', { threadId, turn: { id: 'goal-turn-3' } })
      return 'goal-turn-3'
    })
    await vi.advanceTimersByTimeAsync(1500)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(3)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)

    emit('turn/completed', {
      threadId,
      turn: {
        id: 'goal-turn-3', status: 'failed',
        error: { message: 'Still unavailable', codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } } },
      },
    })
    await vi.advanceTimersByTimeAsync(5000)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(3)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    state.stopRealtimeSync()
  })

  it('retries a recoverable start failure before a turn receipt without duplicating the optimistic prompt', async () => {
    const { state, threadId } = openGoal()
    gatewayMocks.startThreadTurn.mockReset()
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))

    const sending = state.sendMessageToThread(threadId, 'Continue')
    await vi.advanceTimersByTimeAsync(0)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'scheduled', attempt: 1 })

    gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-2')
    await vi.advanceTimersByTimeAsync(749)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)
    await expect(sending).resolves.toBe(true)
    state.stopRealtimeSync()
  })

  it('keeps an in-flight retry alive across a thread switch and records its late start receipt', async () => {
    const { state, threadId } = openGoal()
    gatewayMocks.startThreadTurn.mockReset().mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))
    const sending = state.sendMessageToThread(threadId, 'Continue')
    let result: 'pending' | 'resolved' | 'rejected' = 'pending'
    void sending.then(() => { result = 'resolved' }, () => { result = 'rejected' })
    await vi.advanceTimersByTimeAsync(0)

    let resolveReceipt!: (turnId: string) => void
    gatewayMocks.startThreadTurn.mockImplementationOnce(() => new Promise((resolve) => {
      resolveReceipt = resolve
    }))
    await vi.advanceTimersByTimeAsync(750)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    state.primeSelectedThread('another-thread')
    expect(result).toBe('pending')

    resolveReceipt('goal-turn-2')
    await expect(sending).resolves.toBe(true)
    expect(result).toBe('resolved')
    state.primeSelectedThread(threadId)
    expect(state.messages.value.filter((message) => message.role === 'user')).toMatchObject([
      { text: 'Continue', turnId: 'goal-turn-2' },
    ])
    state.stopRealtimeSync()
  })

  it('continues with the remaining retry budget after an in-flight 503 and thread switch', async () => {
    const { state, threadId } = openGoal({ goalAutoRetryMaxAttempts: 2 })
    gatewayMocks.startThreadTurn.mockReset().mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))
    const sending = state.sendMessageToThread(threadId, 'Continue')
    let result: 'pending' | 'resolved' | 'rejected' = 'pending'
    void sending.then(() => { result = 'resolved' }, () => { result = 'rejected' })
    await vi.advanceTimersByTimeAsync(0)

    let rejectReceipt!: (cause: unknown) => void
    gatewayMocks.startThreadTurn.mockImplementationOnce(() => new Promise((_, reject) => {
      rejectReceipt = reject
    }))
    await vi.advanceTimersByTimeAsync(750)
    state.primeSelectedThread('another-thread')
    rejectReceipt(new Error('HTTP 503 Service Unavailable'))
    await vi.advanceTimersByTimeAsync(0)
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'scheduled', attempt: 2 })
    expect(result).toBe('pending')

    gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-3')
    await vi.advanceTimersByTimeAsync(1499)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    await expect(sending).resolves.toBe(true)
    expect(result).toBe('resolved')
    state.primeSelectedThread(threadId)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)
    state.stopRealtimeSync()
  })

  it('settles an in-flight retry from SSE start and completion before the RPC receipt', async () => {
    const { state, emit, threadId } = openGoal()
    gatewayMocks.startThreadTurn.mockReset().mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))
    const sending = state.sendMessageToThread(threadId, 'Continue')
    await vi.advanceTimersByTimeAsync(0)

    let resolveReceipt!: (turnId: string) => void
    gatewayMocks.startThreadTurn.mockImplementationOnce(() => new Promise((resolve) => {
      resolveReceipt = resolve
    }))
    await vi.advanceTimersByTimeAsync(750)
    emit('turn/started', { threadId, turn: { id: 'goal-turn-2' } })
    emit('turn/completed', { threadId, turn: { id: 'goal-turn-2', status: 'completed' } })
    await expect(sending).resolves.toBe(true)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)

    resolveReceipt('goal-turn-2')
    await vi.advanceTimersByTimeAsync(0)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)
    state.stopRealtimeSync()
  })

  it('spends the configured retry budget when every start request fails before returning a turn ID', async () => {
    const { state, threadId } = openGoal({ goalAutoRetryMaxAttempts: 2 })
    gatewayMocks.startThreadTurn.mockReset()
    gatewayMocks.startThreadTurn
      .mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))
      .mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))
      .mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))

    const clearDraft = vi.fn()
    const draftSubmissions = createDraftSubmissions()
    const sending = draftSubmissions.submit(threadId, () => state.sendMessageToThread(threadId, 'Continue'), clearDraft)
    const failedSend = expect(sending).rejects.toThrow('HTTP 503 Service Unavailable')
    await vi.advanceTimersByTimeAsync(0)
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'scheduled', attempt: 1 })
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(750)
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'scheduled', attempt: 2, maxAttempts: 2 })
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(1500)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(3)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    await failedSend
    expect(clearDraft).not.toHaveBeenCalled()
    expect(draftSubmissions.isPending(threadId)).toBe(false)
    state.stopRealtimeSync()
  })

  it('rejects the original send when a retry start becomes nonrecoverable', async () => {
    const { state, threadId } = openGoal({ goalAutoRetryMaxAttempts: 3 })
    gatewayMocks.startThreadTurn.mockReset()
    gatewayMocks.startThreadTurn
      .mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))
      .mockRejectedValueOnce(new Error('Invalid request'))
    const sending = state.sendMessageToThread(threadId, 'Continue')
    const failedSend = expect(sending).rejects.toThrow('Invalid request')
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(750)

    await failedSend
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    state.stopRealtimeSync()
  })

  it('resolves the original send as declined when the Goal is paused during a pre-ID retry wait', async () => {
    const { state, threadId, goal } = openGoal()
    gatewayMocks.startThreadTurn.mockReset()
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))
    const sending = state.sendMessageToThread(threadId, 'Continue')
    await vi.advanceTimersByTimeAsync(0)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('scheduled')

    goalMocks.setThreadGoal.mockResolvedValueOnce({ ...goal, status: 'paused' })
    await state.updateThreadGoal(threadId, { status: 'paused' })
    await expect(sending).resolves.toBe(false)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })

  it.each([true, false])('waits for an in-flight retry receipt when the Goal is paused (accepted: %s)', async (accepted) => {
    const { state, threadId, goal } = openGoal()
    gatewayMocks.startThreadTurn.mockReset().mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))
    const sending = state.sendMessageToThread(threadId, 'Continue')
    const outcome = expect(sending).resolves.toBe(accepted)
    await vi.advanceTimersByTimeAsync(0)

    let resolveReceipt!: (turnId: string) => void
    let rejectReceipt!: (cause: unknown) => void
    gatewayMocks.startThreadTurn.mockImplementationOnce(() => new Promise((resolve, reject) => {
      resolveReceipt = resolve
      rejectReceipt = reject
    }))
    await vi.advanceTimersByTimeAsync(750)
    goalMocks.setThreadGoal.mockResolvedValueOnce({ ...goal, status: 'paused' })
    await state.updateThreadGoal(threadId, { status: 'paused' })
    expect(state.getGoalAutoRetryState(threadId).status).toBe('running')

    if (accepted) resolveReceipt('goal-turn-2')
    else rejectReceipt(new Error('HTTP 503 Service Unavailable'))
    await outcome
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    state.stopRealtimeSync()
  })

  it('clears the optimistic prompt and does not retry a nonrecoverable start failure', async () => {
    const { state, threadId } = openGoal()
    gatewayMocks.startThreadTurn.mockReset()
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('Invalid request'))

    await expect(state.sendMessageToThread(threadId, 'Continue')).rejects.toThrow('Invalid request')
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(0)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })

  it('keeps the optimistic prompt and spends the remaining retry budget after a retry start fails', async () => {
    const { state, emit, threadId } = openGoal()
    await state.sendMessageToThread(threadId, 'Continue')
    emit('turn/completed', { threadId, turn: { id: 'goal-turn-1', status: 'failed', error: { message: 'Capacity reached', codexErrorInfo: 'serverOverloaded' } } })
    gatewayMocks.startThreadTurn.mockRejectedValueOnce(new Error('HTTP 503 Service Unavailable'))

    await vi.advanceTimersByTimeAsync(750)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'scheduled', attempt: 2, maxAttempts: 2 })

    gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-3')
    await vi.advanceTimersByTimeAsync(1499)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(3)
    expect(state.messages.value.filter((message) => message.role === 'user')).toHaveLength(1)
    state.stopRealtimeSync()
  })

  it('honors the retry bound and ignores nonrecoverable or non-Goal failures', async () => {
    const { state, emit, threadId } = openGoal({ goalAutoRetryMaxAttempts: 1 })
    await state.sendMessageToThread(threadId, 'Continue')
    emit('turn/completed', { threadId, turn: { id: 'goal-turn-1', status: 'failed', error: { message: 'Bad request', codexErrorInfo: 'other' } } })
    await vi.advanceTimersByTimeAsync(5000)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)

    const { emit: emitOther } = installRealtimeWindow()
    const noGoal = useDesktopState({ goalAutoRetryEnabled: true, goalAutoRetryMaxAttempts: 2 })
    const otherThread = 'ordinary-chat'
    noGoal.primeSelectedThread(otherThread)
    noGoal.startRealtimeSync()
    gatewayMocks.resumeThread.mockResolvedValue(idle)
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('ordinary-turn')
    await noGoal.sendMessageToThread(otherThread, 'Continue')
    emitOther('turn/completed', { threadId: otherThread, turn: { id: 'ordinary-turn', status: 'failed', error: { message: 'Capacity reached', codexErrorInfo: 'serverOverloaded' } } })
    await vi.advanceTimersByTimeAsync(5000)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    noGoal.stopRealtimeSync()
    state.stopRealtimeSync()
  })

  it('limits retries to the configured number across repeated recoverable failures', async () => {
    const { state, emit, threadId } = openGoal({ goalAutoRetryMaxAttempts: 2 })
    await state.sendMessageToThread(threadId, 'Continue')

    emit('turn/completed', { threadId, turn: { id: 'goal-turn-1', status: 'failed', error: { message: 'HTTP 503 Service Unavailable' } } })
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-2')
    await vi.advanceTimersByTimeAsync(750)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'running', attempt: 1 })

    emit('turn/completed', { threadId, turn: { id: 'goal-turn-2', status: 'failed', error: { message: 'HTTP 503 Service Unavailable' } } })
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-3')
    await vi.advanceTimersByTimeAsync(1500)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(3)
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'running', attempt: 2 })

    emit('turn/completed', { threadId, turn: { id: 'goal-turn-3', status: 'failed', error: { message: 'HTTP 503 Service Unavailable' } } })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(3)
    expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    state.stopRealtimeSync()
  })

  it.each(['unchanged', 'disabled', 'limited to zero'])('rechecks saved preferences during backoff: %s', async change => {
    const { emit } = installRealtimeWindow({
      'codes.goal-auto-retry-enabled': '1',
      'codes.goal-auto-retry-max-attempts': '1',
    })
    const threadId = 'goal-auto-retry-storage'
    const state = useDesktopState()
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('thread/goal/updated', { threadId, goal: goalSnapshot(threadId, 'Keep working') })
    gatewayMocks.resumeThread.mockResolvedValue(idle)
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('storage-turn-1')
    await state.sendMessageToThread(threadId, 'Continue')
    emit('turn/completed', { threadId, turn: { id: 'storage-turn-1', status: 'failed', error: { message: 'Capacity reached', codexErrorInfo: 'serverOverloaded' } } })
    expect(state.getGoalAutoRetryState(threadId)).toMatchObject({ status: 'scheduled', attempt: 1, maxAttempts: 1 })
    if (change === 'disabled') window.localStorage.setItem('codes.goal-auto-retry-enabled', '0')
    else if (change === 'limited to zero') window.localStorage.setItem('codes.goal-auto-retry-max-attempts', '0')
    else gatewayMocks.startThreadTurn.mockResolvedValueOnce('storage-turn-2')
    await vi.advanceTimersByTimeAsync(1000)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(change === 'unchanged' ? 2 : 1)
    if (change !== 'unchanged') {
      expect(gatewayMocks.revertThread).not.toHaveBeenCalled()
      expect(state.getGoalAutoRetryState(threadId).status).toBe('idle')
    }
    state.stopRealtimeSync()
  })

  it('cancels a scheduled retry when the Goal is paused', async () => {
    const { state, emit, threadId, goal } = openGoal()
    await state.sendMessageToThread(threadId, 'Continue')
    emit('turn/completed', { threadId, turn: { id: 'goal-turn-1', status: 'failed', error: { message: 'Capacity reached', codexErrorInfo: 'serverOverloaded' } } })
    goalMocks.setThreadGoal.mockResolvedValueOnce({ ...goal, status: 'paused' })
    await state.updateThreadGoal(threadId, { status: 'paused' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    state.stopRealtimeSync()
  })
})

describe('Goal automatic retry Retry-After delay', () => {
  const idle = {
    model: 'gpt-5.4', reasoningEffort: 'medium', messages: [], runtimeStatus: 'idle', inProgress: false,
    activeTurnId: '', activeTurnReasoningEffort: '', activeTurnStartedAtMs: null, activeTurnReasoningSummary: '',
    hasMoreOlder: false, turnIndexByTurnId: {},
  }

  it.each([
    { name: 'delta seconds', diagnostic: 'Retry-After: 2', expectedDelayMs: 2_000, now: undefined },
    { name: 'longer than one timer', diagnostic: 'Retry-After: 2147485', expectedDelayMs: 2_147_485_000, now: undefined },
    {
      name: 'HTTP date', diagnostic: 'Retry-After: Tue, 29 Dec 2026 12:00:05 GMT',
      expectedDelayMs: 5_000, now: '2026-12-29T12:00:00.000Z',
    },
  ])('waits at least the upstream $name hint', async ({ diagnostic, expectedDelayMs, now }) => {
    const { emit } = installRealtimeWindow()
    if (now) vi.setSystemTime(new Date(now))
    const threadId = 'goal-retry-after'
    const state = useDesktopState({ goalAutoRetryEnabled: true, goalAutoRetryMaxAttempts: 1 })
    state.primeSelectedThread(threadId)
    state.startRealtimeSync()
    emit('thread/goal/updated', { threadId, goal: goalSnapshot(threadId, 'Keep working') })
    gatewayMocks.resumeThread.mockResolvedValue(idle)
    gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-1')
    await state.sendMessageToThread(threadId, 'Continue')
    emit('turn/completed', {
      threadId,
      turn: {
        id: 'goal-turn-1', status: 'failed',
        error: {
          message: 'Selected model is at capacity.',
          codexErrorInfo: 'serverOverloaded',
          additionalDetails: diagnostic,
        },
      },
    })

    gatewayMocks.startThreadTurn.mockResolvedValueOnce('goal-turn-2')
    await vi.advanceTimersByTimeAsync(expectedDelayMs - 1)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(gatewayMocks.startThreadTurn).toHaveBeenCalledTimes(2)
    state.stopRealtimeSync()
  })
})
