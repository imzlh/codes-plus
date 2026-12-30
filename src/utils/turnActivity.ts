import type { UiCommandAction, UiMessage } from '../types/codex'

export function normalizeCommandActions(value: unknown): UiCommandAction[] | undefined {
  if (!Array.isArray(value)) return undefined
  const actions: UiCommandAction[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Record<string, unknown>
    if (!['read', 'listFiles', 'search', 'unknown'].includes(String(raw.type))) continue
    actions.push({
      type: raw.type as UiCommandAction['type'],
      command: typeof raw.command === 'string' ? raw.command : '',
      ...(typeof raw.name === 'string' ? { name: raw.name } : {}),
      ...(typeof raw.path === 'string' || raw.path === null ? { path: raw.path } : {}),
      ...(typeof raw.query === 'string' || raw.query === null ? { query: raw.query } : {}),
    })
  }
  return actions.length ? actions : undefined
}

export function activityTurnKey(message: Pick<UiMessage, 'turnId' | 'turnIndex'>): string {
  const id = message.turnId?.trim()
  if (id) return 'id:' + id
  return typeof message.turnIndex === 'number' ? 'index:' + message.turnIndex : ''
}

/** An item ID is scoped to a turn; the same tool ID can recur later in a thread. */
export function transcriptItemKey(message: Pick<UiMessage, 'id' | 'turnId' | 'turnIndex'>): string {
  return activityTurnKey(message) + '\u0000' + message.id
}

export function isFileChangeActivity(message: UiMessage): boolean {
  return message.messageType === 'fileChange' && (Boolean(message.fileChanges?.length)
    || message.fileChangeStatus === 'inProgress' || message.fileChangeStatus === 'failed' || message.fileChangeStatus === 'declined'
    || message.fileChangeStatus === 'interrupted')
}

/** The server can replace a generation item with its saved image on completion. */
export function isImageGeneration(message: UiMessage): boolean {
  return message.messageType === 'imageGeneration' || message.generatedImage === true
}

/** Only adjacent tool operations can share the same inner disclosure. */
export function isGroupableActivity(message: UiMessage): boolean {
  if (message.role !== 'system' || isImageGeneration(message)) return false
  if (message.messageType === 'commandExecution') return Boolean(message.commandExecution)
  if (message.messageType === 'fileChange') return isFileChangeActivity(message)
  const tool = message.toolCall
  return !!tool && !tool.subAgentActivity && (tool.kind === 'mcp' || tool.kind === 'generic' || tool.kind === 'webSearch')
}

/** Standalone work breaks a tool run but still belongs to this turn's history. */
export function isTurnActivity(message: UiMessage): boolean {
  return isGroupableActivity(message) || message.toolCall?.kind === 'collab'
    || isViewedImage(message)
    || (message.role === 'assistant' && (message.phase === 'commentary' || message.phase === 'partial_answer') && !!message.text.trim())
}

export function isViewedImage(message: UiMessage): boolean {
  return message.messageType === 'imageView' && !message.generatedImage && !!message.images?.length
}

/** Older completed turns omit phase; only use their last textual answer as a fallback. */
export function isFinalAnswer(message: UiMessage): boolean {
  return message.role === 'assistant'
    && (!message.messageType || message.messageType === 'agentMessage' || message.messageType === 'agentMessage.live')
    && (!message.phase || message.phase === 'final_answer')
    && !!message.text.trim()
}

export function findFinalAnswerIndex(messages: readonly UiMessage[], turnId?: string): number {
  let fallback: number | undefined
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (turnId && message.turnId?.trim() !== turnId) continue
    if (message.role === 'user') break
    if (isFinalAnswer(message)) {
      if (message.phase === 'final_answer') return index
      fallback ??= index
    } else if (isTurnActivity(message)) {
      fallback ??= -1
    }
  }
  return fallback ?? -1
}

/** Check only rows before a confirmed answer. An unphased row may itself
 * be that answer, so it cannot unconditionally count as activity. */
export function isProcessTranscript(message: UiMessage): boolean {
  if (message.messageType === 'sleep' || message.toolCall?.subAgentActivity || isImageGeneration(message)) return false
  if (message.messageType === 'turnError') return false
  return isTurnActivity(message) || (!message.phase && isFinalAnswer(message))
}

/** The marker belongs to the complete turn. A steer separates disclosures
 * but does not invalidate work that occurred before the new prompt. */
export function findWorkedAnswerIndex(messages: readonly UiMessage[], turnId?: string): number {
  const answer = findFinalAnswerIndex(messages, turnId)
  for (let index = answer - 1; index >= 0; index--) {
    const message = messages[index]
    if (turnId && message.turnId?.trim() !== turnId) continue
    if (isProcessTranscript(message)) return answer
  }
  return -1
}

/** Extract a short public reasoning summary for the live status line. The
 * app-server's summary channel is user-facing; the full reasoning channel is
 * deliberately excluded. */
export function publicReasoningSummary(value: string): string {
  const line = value
    .replace(/```[\s\S]*?```/gu, ' ')
    .split(/\r?\n/u)
    .map((part) => part
      .replace(/^\s*(?:[-*+] |\d+[.)] )/u, '')
      .replace(/^\s{0,3}#{1,6}\s*/u, '')
      .replace(/[*_`~]/gu, '')
      .trim())
    .find((part) => part.length > 0) ?? ''
  return line.length > 180 ? line.slice(0, 177).trimEnd() + '…' : line
}
