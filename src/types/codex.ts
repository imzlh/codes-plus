import type { ThreadPermissionOverrides } from '../queuedPermissions.js'

export type RpcEnvelope<T> = {
  result: T
}

// Codex app-server 0.144 起将思考强度定义为开放字符串，具体选项由 model/list 返回。
export type ReasoningEffort = string
export type SpeedMode = 'standard' | 'fast'
/** Omission inherits the thread's tier; null explicitly requests standard speed. */
export type ComposerServiceTier = 'fast' | null
export type CollaborationModeKind = 'default' | 'plan'

export type UiModelSource = 'codex' | 'provider' | 'custom'

export type StoredQueuedMessage = {
  id: string
  text: string
  imageUrls: string[]
  skills: Array<{ name: string; path: string }>
  fileAttachments: Array<{ label: string; path: string; fsPath: string }>
  collaborationMode: CollaborationModeKind
  modelId?: string
  reasoningEffort?: ReasoningEffort
  serviceTier?: ComposerServiceTier
  permissionOverrides?: ThreadPermissionOverrides
}

export type UiModelOption = {
  id: string
  label: string
  source: UiModelSource
  isHidden: boolean
  isSelectable: boolean
  supportsFastMode?: boolean
  reasoningEfforts: ReasoningEffort[]
  defaultReasoningEffort: ReasoningEffort
}

export type RpcMethodCatalog = {
  data: string[]
}

export type ThreadListResult = {
  data: ThreadSummary[]
  nextCursor?: string | null
}

export type ThreadSummary = {
  id: string
  preview: string
  title?: string
  name?: string
  cwd: string
  updatedAt: number
  createdAt: number
  source?: unknown
}

export type ThreadReadResult = {
  thread: ThreadDetail
}

export type ThreadDetail = {
  id: string
  cwd: string
  preview: string
  turns: ThreadTurn[]
  updatedAt: number
  createdAt: number
}

export type ThreadTurn = {
  id: string
  status: string
  items: ThreadItem[]
}

export type ThreadItem = {
  id: string
  type: string
  text?: string
  content?: unknown
  summary?: string[]
}

export type UserInput = {
  type: string
  text?: string
  path?: string
  url?: string
}

export type UiThreadRuntimeStatus = 'notLoaded' | 'idle' | 'working' | 'awaiting-approval' | 'awaiting-response' | 'ready' | 'interrupted' | 'error'

export type UiThreadReadState = {
  firstUnread: null | { type: 'threadStart' } | { type: 'turn'; turnId: string }
  revision: string
}

export type UiThread = {
  id: string
  title: string
  /** Codex supplied a name, rather than a preview or other fallback. */
  hasExplicitTitle?: boolean
  projectName: string
  path: string
  cwd: string
  /** Current app-server section assignment, when the server exposes it. */
  sectionId?: string | null
  parentThreadId?: string | null
  hasWorktree: boolean
  createdAtIso: string
  updatedAtIso: string
  recencyAtIso?: string
  preview: string
  unread: boolean
  readState?: UiThreadReadState
  readStatePending?: boolean
  inProgress: boolean
  runtimeStatus?: UiThreadRuntimeStatus
  /** An explicit thread-level systemError, independent of the last turn's outcome. */
  systemError?: boolean
  pendingRequestState?: UiPendingRequestState | null
}

export type UiPendingRequestState = 'approval' | 'response'

export type CommandExecutionData = {
  command: string
  source?: string
  actions?: UiCommandAction[]
  cwd: string | null
  processId?: string | null
  status: 'inProgress' | 'completed' | 'failed' | 'declined' | 'interrupted'
  aggregatedOutput: string
  exitCode: number | null
  durationMs?: number | null
  terminalInteractions?: UiTerminalInteraction[]
}

export type UiCommandAction = {
  type: 'read' | 'listFiles' | 'search' | 'unknown'
  command: string
  name?: string
  path?: string | null
  query?: string | null
}

/** Input sent to an in-progress command through the app-server PTY. */
export type UiTerminalInteraction = {
  processId: string
  stdin: string
}

export type UiSubAgentActivityKind = 'started' | 'interacted' | 'interrupted' | 'completed'

export type UiSubAgentActivity = {
  kind: UiSubAgentActivityKind
  agentThreadId: string
  agentPath: string
  /** Official renderer projection fields from subagent-activity items. */
  displayName?: string | null
  displayStatus?: 'active' | 'updated' | 'interrupted' | 'completed'
  isMessage?: boolean
  model: string | null
  reasoningEffort: string | null
  startedAtMs: number | null
  completedAtMs: number | null
}

/** Per-agent state used by delegation summaries and action details. */
export type UiSubAgentGroupStatus =
  | 'waiting'
  | 'working'
  | 'done'
  | 'failed'
  | 'interrupted'
  | 'updated'
  | 'stopped'
  | 'unavailable'

/** One child agent folded into its parent multi-agent action. */
export type UiSubAgentGroup = {
  threadId: string
  displayName: string
  agentPath: string | null
  status: UiSubAgentGroupStatus
  activityKind?: UiSubAgentActivityKind
  message?: string | null
  model?: string | null
  agentRole?: string | null
}

/** A first class tool invocation rendered in the conversation timeline. */
export type UiToolCallData = {
  kind: 'mcp' | 'collab' | 'webSearch' | 'review' | 'contextCompaction' | 'generic'
  name: string
  status: 'inProgress' | 'completed' | 'failed' | 'interrupted'
  /** Collaboration action or the web action reported by app-server. */
  action?: string
  /** A web item with no action is presented as a search until its actual action arrives. */
  implicitWebAction?: true
  /** The web target came from the display query, not the typed action. */
  implicitWebTarget?: true
  model?: string | null
  senderThreadId?: string | null
  receiverThreadIds?: string[]
  detail?: string
  output?: string
  agentIds?: string[]
  agents?: UiCollabAgentState[]
  subagentGroup?: UiSubAgentGroup[]
  turnSubagentStatuses?: Record<string, UiSubAgentGroupStatus>
  /**
   * All multi-agent actions and lifecycle events projected into this turn's
   * first visible item, including that item. Hidden lifecycle events update
   * the summary but have no separate row inside the disclosure.
   */
  collabEvents?: Array<{ id: string; toolCall: UiToolCallData; hidden?: boolean }>
  /** Search terms, page address and in-page match are distinct web targets. */
  query?: string
  queries?: string[]
  url?: string
  pattern?: string
  progress?: string[]
  subAgentActivity?: UiSubAgentActivity
}

export type UiCollabAgentStatus =
  | 'pendingInit'
  | 'running'
  | 'completed'
  | 'errored'
  | 'shutdown'
  | 'notFound'
  | 'interrupted'
  | 'unknown'

export type UiCollabAgentState = {
  threadId: string
  status: UiCollabAgentStatus
  message: string | null
}

export type UiAutomationPrompt = {
  automationId: string
  instructions: string
}

export type UiFileAttachment = { label: string; path: string }
export type UiFileChangeOperation = 'add' | 'delete' | 'update'
export type UiFileChangeStatus = 'inProgress' | 'completed' | 'failed' | 'declined' | 'interrupted'
export type UiFileChange = {
  path: string
  operation: UiFileChangeOperation
  movedToPath?: string | null
  diff: string
  diffRef?: string
  diffParts?: { diff: string; diffRef?: string }[]
  addedLineCount: number
  removedLineCount: number
}

export type UiReviewTab = 'changes' | 'findings'
export type UiReviewScope = 'workspace' | 'baseBranch'
export type UiReviewWorkspaceView = 'unstaged' | 'staged'
export type UiReviewAction = 'stage' | 'unstage' | 'revert'
export type UiReviewActionLevel = 'all' | 'file' | 'hunk'
export type UiReviewFileOperation = 'add' | 'delete' | 'update' | 'rename'

export type UiReviewLine = {
  key: string
  kind: 'meta' | 'hunk' | 'add' | 'remove' | 'context'
  text: string
  oldLine: number | null
  newLine: number | null
}

export type UiReviewHunk = {
  id: string
  header: string
  patch: string
  addedLineCount: number
  removedLineCount: number
  oldStart: number | null
  oldLineCount: number
  newStart: number | null
  newLineCount: number
  lines: UiReviewLine[]
}

export type UiReviewFile = {
  id: string
  path: string
  absolutePath: string
  previousPath: string | null
  previousAbsolutePath: string | null
  operation: UiReviewFileOperation
  addedLineCount: number
  removedLineCount: number
  diff: string
  hunks: UiReviewHunk[]
}

export type UiReviewSnapshot = {
  cwd: string
  gitRoot: string | null
  isGitRepo: boolean
  scope: UiReviewScope
  workspaceView: UiReviewWorkspaceView
  baseBranch: string | null
  baseBranchOptions: string[]
  headBranch: string | null
  mergeBaseSha: string | null
  generatedAtIso: string
  summary: {
    fileCount: number
    addedLineCount: number
    removedLineCount: number
  }
  files: UiReviewFile[]
}

export type UiReviewFinding = {
  id: string
  title: string
  body: string
  path: string | null
  absolutePath: string | null
  startLine: number | null
  endLine: number | null
  rawText: string
}

export type UiReviewResult = {
  reviewText: string
  summary: string
  findings: UiReviewFinding[]
}

export type UiPlanStepStatus = 'pending' | 'inProgress' | 'completed'
export type UiPlanPresentation = 'inline' | 'dock'

export type UiPlanStep = {
  step: string
  status: UiPlanStepStatus
}

export type UiPlanData = {
  explanation?: string
  steps: UiPlanStep[]
  isStreaming?: boolean
  presentation?: UiPlanPresentation
}

/** Index in the original user content array, including text and skills. */
export type UiImageRef = { index: number; sourceKey?: string; fileId?: string }
export type UiMessageImage = string | UiImageRef

/** Position among the selected images when resending a file-only attachment. */
export type HistoryImageFile = { index: number; fileId: string }

export type UiMessage = {
  id: string
  /** Correlates a userMessage with the local submission without replacing its server item ID. */
  clientId?: string
  role: 'user' | 'assistant' | 'system'
  text: string
  images?: UiMessageImage[]
  /** Generated outputs stay in the answer; inspected images are activity. */
  generatedImage?: boolean
  generatedImageRef?: boolean
  skills?: Array<{ name: string; path: string }>
  fileAttachments?: UiFileAttachment[]
  fileChanges?: UiFileChange[]
  fileChangeStatus?: UiFileChangeStatus
  /** The turn stopped before this item's result arrived; an explicit result takes precedence. */
  interruptedByTurn?: boolean
  messageType?: string
  turnError?: UiTurnError
  /** App-server agent message phase, e.g. commentary or final_answer. */
  phase?: string
  delivery?: 'async'
  /** The app-server omitted a large tool result until the item is opened. */
  outputDeferred?: boolean
  /** Missing means a server/history prefix; only local tail truncation creates a suffix. */
  outputPreviewOrigin?: 'prefix' | 'suffix'
  rawPayload?: string
  isUnhandled?: boolean
  commandExecution?: CommandExecutionData
  toolCall?: UiToolCallData
  sleep?: {
    startedAtMs: number | null
    completedAtMs: number | null
    durationMs: number | null
  }
  automation?: UiAutomationPrompt
  plan?: UiPlanData
  turnId?: string
  turnIndex?: number
  sentAtIso?: string
}

export type UiServerRequest = {
  id: number
  runtimeId?: string
  method: string
  threadId: string
  turnId: string
  itemId: string
  receivedAtIso: string
  params: unknown
}

export type UiServerRequestReply = {
  id: number
  runtimeId?: string
  result?: unknown
  followUpMessageText?: string
  error?: {
    code?: number
    message: string
  }
}

export type UiLiveOverlay = {
  turnId?: string
  activityLabel: string
  activityDetails?: string[]
  activityStartedAtMs?: number | null
  errorText: string
  error?: UiTurnError
}

export type UiTurnError = {
  message: string
  turnId?: string
  itemId?: string
  willRetry: boolean
  codexErrorInfo?: string | Record<string, unknown>
  additionalDetails?: string
  /** Earlier automatic Goal attempts, oldest first. For display only. */
  previousAttempts?: string[]
}

export type UiPersistentTurnStatus = {
  isSleeping: boolean
  startedAtMs: number | null
  durationMs: number | null
}

export type UiCreditsSnapshot = {
  hasCredits: boolean
  unlimited: boolean
  balance: string | null
}

export type UiRateLimitWindow = {
  usedPercent: number
  windowDurationMins: number | null
  windowMinutes: number | null
  resetsAt: number | null
}

export type UiRateLimitSnapshot = {
  limitId: string | null
  limitName: string | null
  primary: UiRateLimitWindow | null
  secondary: UiRateLimitWindow | null
  credits: UiCreditsSnapshot | null
  planType: string | null
}

export type UiTokenUsageBreakdown = {
  totalTokens: number
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  reasoningOutputTokens: number
}

export type UiThreadTokenUsage = {
  total: UiTokenUsageBreakdown
  last: UiTokenUsageBreakdown
  modelContextWindow: number | null
  currentContextTokens: number
  remainingContextTokens: number | null
  remainingContextPercent: number | null
}

export type UiProjectGroup = {
  projectName: string
  threads: UiThread[]
}

export type UiAccountQuotaStatus = 'idle' | 'loading' | 'ready' | 'error'
export type UiAccountUnavailableReason = 'payment_required'

export type UiAccountEntry = {
  accountId: string
  authMode: string | null
  email: string | null
  planType: string | null
  lastRefreshedAtIso: string
  lastActivatedAtIso: string | null
  quotaSnapshot: UiRateLimitSnapshot | null
  quotaUpdatedAtIso: string | null
  quotaStatus: UiAccountQuotaStatus
  quotaError: string | null
  unavailableReason: UiAccountUnavailableReason | null
  isActive: boolean
}

export type ChatMessage = {
  id: string
  role: string
  text: string
  createdAt: string | null
}

export type ChatThread = {
  id: string
  title: string
  projectName: string
  updatedAt: string | null
  messages: ChatMessage[]
}

export type CollaborationModeOption = {
  value: CollaborationModeKind
  label: string
}
