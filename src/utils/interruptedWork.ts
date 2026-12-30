import type { UiMessage } from '../types/codex'

/** A turn interruption ends its pending operations, without claiming that an
 * edit was applied or that a delegated child session stopped running. The
 * missing item result can still arrive with its definitive status later. */
export function interruptPendingWorkMessage(message: UiMessage): UiMessage {
  const command = message.commandExecution?.status === 'inProgress'
  const edit = message.messageType === 'fileChange' && message.fileChangeStatus === 'inProgress'
  const call = message.toolCall
  const tool = call?.status === 'inProgress' && !call.subAgentActivity
    && message.messageType !== 'imageGeneration' && !message.generatedImage
    && (call.kind === 'mcp' || call.kind === 'generic' || call.kind === 'webSearch')
  if (!command && !edit && !tool) return message
  return {
    ...message,
    interruptedByTurn: true,
    ...(command ? { commandExecution: { ...message.commandExecution!, status: 'interrupted' as const } } : {}),
    ...(edit ? { fileChangeStatus: 'interrupted' as const } : {}),
    ...(tool ? { toolCall: { ...call, status: 'interrupted' as const } } : {}),
  }
}

/** Undo only the provisional projection when an external writer confirms
 * that the same unclosed turn is still active. Explicit item outcomes stay. */
export function resumeUnconfirmedWorkMessage(message: UiMessage): UiMessage {
  if (!message.interruptedByTurn) return message
  const { interruptedByTurn: _, ...rest } = message
  return {
    ...rest,
    ...(message.commandExecution?.status === 'interrupted' ? { commandExecution: { ...message.commandExecution, status: 'inProgress' as const } } : {}),
    ...(message.fileChangeStatus === 'interrupted' ? { fileChangeStatus: 'inProgress' as const } : {}),
    ...(message.toolCall?.status === 'interrupted' ? { toolCall: { ...message.toolCall, status: 'inProgress' as const } } : {}),
  }
}
