import type { ThreadListResponse as GeneratedThreadListResponse } from '../../documentation/app-server-schemas/typescript/v2/ThreadListResponse'
import type { ThreadReadResponse as GeneratedThreadReadResponse } from '../../documentation/app-server-schemas/typescript/v2/ThreadReadResponse'
import type { ThreadItem as GeneratedThreadItem } from '../../documentation/app-server-schemas/typescript/v2/ThreadItem'
import type { TurnSteerParams as GeneratedTurnSteerParams } from '../../documentation/app-server-schemas/typescript/v2/TurnSteerParams'
import type { ThreadTokenUsage } from '../../documentation/app-server-schemas/typescript/v2/ThreadTokenUsage'
import type { UiThreadReadState } from '../types/codex'
import type { GoalRetryLink } from '../types/goalRetryLinks'

// Runtime fields added by recent app-server versions or recovered by the
// bridge from a TUI-owned rollout. Keep generated schema files untouched.
export type ThreadListResponse = GeneratedThreadListResponse & {
  readStates?: Partial<Record<string, UiThreadReadState>> | null
}
export type ThreadReadResponse = Omit<GeneratedThreadReadResponse, 'thread'> & {
  readState?: UiThreadReadState | null
  thread: GeneratedThreadReadResponse['thread'] & {
    reasoningEffort?: string
    activeTurnReasoningEffort?: string
    activeTurnStartedAtMs?: number | null
  }
}
export type ThreadTurnPageResponse = ThreadReadResponse & {
  threadTurnStartIndex: number
  hasMoreOlder: boolean
  tokenUsage?: ThreadTokenUsage | null
  codesGoalRetryLinks?: GoalRetryLink[]
  codesGoalRetryActivity?: GoalRetryLink | null
}
export type ThreadItem = GeneratedThreadItem & { outputDeferred?: boolean; clientId?: string | null }
export type TurnSteerParams = GeneratedTurnSteerParams & { clientUserMessageId?: string | null }
export type ThreadItemsReadResponse = {
  threadId?: string
  data: Array<{ threadId?: string; turnId: string; item: ThreadItem; outputDeferred?: boolean }>
}
export type ThreadTurnChangesResponse = {
  threadId: string
  turnId: string
  items: ThreadItem[]
  lastItemId: string
}
export type { ThreadLoadedListResponse } from '../../documentation/app-server-schemas/typescript/v2/ThreadLoadedListResponse'
export type { ThreadStartResponse } from '../../documentation/app-server-schemas/typescript/v2/ThreadStartResponse'
export type { ThreadResumeResponse } from '../../documentation/app-server-schemas/typescript/v2/ThreadResumeResponse'
export type { ThreadForkResponse } from '../../documentation/app-server-schemas/typescript/v2/ThreadForkResponse'
export type { Thread } from '../../documentation/app-server-schemas/typescript/v2/Thread'
export type { Turn } from '../../documentation/app-server-schemas/typescript/v2/Turn'
export type { TurnSteerResponse } from '../../documentation/app-server-schemas/typescript/v2/TurnSteerResponse'
export type { UserInput } from '../../documentation/app-server-schemas/typescript/v2/UserInput'
export type { ModelListResponse } from '../../documentation/app-server-schemas/typescript/v2/ModelListResponse'
export type { CollaborationModeListResponse } from '../../documentation/app-server-schemas/typescript/v2/CollaborationModeListResponse'
export type { ConfigReadResponse } from '../../documentation/app-server-schemas/typescript/v2/ConfigReadResponse'
export type { ConfigReadParams } from '../../documentation/app-server-schemas/typescript/v2/ConfigReadParams'
export type { ConfigValueWriteParams } from '../../documentation/app-server-schemas/typescript/v2/ConfigValueWriteParams'
export type { ConfigWriteResponse } from '../../documentation/app-server-schemas/typescript/v2/ConfigWriteResponse'
export type { WebSearchMode } from '../../documentation/app-server-schemas/typescript/WebSearchMode'
export type { GetAccountRateLimitsResponse } from '../../documentation/app-server-schemas/typescript/v2/GetAccountRateLimitsResponse'
export type { RateLimitSnapshot } from '../../documentation/app-server-schemas/typescript/v2/RateLimitSnapshot'
export type { RateLimitWindow } from '../../documentation/app-server-schemas/typescript/v2/RateLimitWindow'
export type { CreditsSnapshot } from '../../documentation/app-server-schemas/typescript/v2/CreditsSnapshot'
