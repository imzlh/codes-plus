import type { UiMessage } from '../../types/codex'
import { activityTurnKey, transcriptItemKey } from '../../utils/turnActivity'
import { buildPlanCopyText, isPlanMessage } from './threadPlanUtils'

export type CopyableAssistantMessagePredicate = (message: UiMessage) => boolean

function responseGroupKey(message: UiMessage): string {
  return activityTurnKey(message) || `message:${transcriptItemKey(message)}`
}

export function buildCopyableMessageContent(message: UiMessage): string {
  const sections: string[] = []
  const rawTextContent = message.text.trim() || buildPlanCopyText(message)
  const textContent = isPlanMessage(message) && rawTextContent
    ? `Plan\n${rawTextContent}`
    : rawTextContent
  if (textContent) {
    sections.push(textContent)
  }

  const attachmentLines = (message.fileAttachments ?? [])
    .map((attachment) => attachment.path.trim())
    .filter((pathValue) => pathValue.length > 0)
  if (attachmentLines.length > 0) {
    sections.push(`Files:\n${attachmentLines.join('\n')}`)
  }

  const imageLines = (message.images ?? [])
    .filter((image) => typeof image === 'string')
    .map((imageUrl) => imageUrl.trim())
    .filter((imageUrl) => imageUrl.length > 0)
  if (imageLines.length > 0) {
    sections.push(`Images:\n${imageLines.join('\n')}`)
  }

  return sections.join('\n\n').trim()
}

export function buildCopyableResponseContentByAnchorId(
  messages: UiMessage[],
  isCopyableAssistantMessage: CopyableAssistantMessagePredicate,
  fileChangeCopyByAnchorId: Record<string, string> = {},
): Record<string, string> {
  const groupedResponses = new Map<string, { anchorMessageKey: string; parts: string[] }>()

  for (const message of messages) {
    if (!isCopyableAssistantMessage(message)) continue

    const content = buildCopyableMessageContent(message)
    if (!content) continue

    const responseKey = responseGroupKey(message)
    const existing = groupedResponses.get(responseKey)
    if (existing) {
      existing.anchorMessageKey = transcriptItemKey(message)
      existing.parts.push(content)
      continue
    }

    groupedResponses.set(responseKey, {
      anchorMessageKey: transcriptItemKey(message),
      parts: [content],
    })
  }

  const next: Record<string, string> = {}
  for (const response of groupedResponses.values()) {
    const content = response.parts.join('\n\n').trim()
    if (!content) continue
    next[response.anchorMessageKey] = content
  }

  for (const [anchorMessageKey, fileChangeCopyRaw] of Object.entries(fileChangeCopyByAnchorId)) {
    const fileChangeCopy = fileChangeCopyRaw.trim()
    if (!fileChangeCopy) continue
    const existing = next[anchorMessageKey]?.trim()
    next[anchorMessageKey] = existing ? `${existing}\n\n${fileChangeCopy}` : fileChangeCopy
  }

  return next
}

// 用户发送气泡仅复制纯文本，不包含附件、图片等额外内容
export function buildCopyableUserMessageText(message: UiMessage): string {
  return message.text.trim()
}

/** Toolbars need the last nonempty response in each turn, not the combined
 * clipboard text. Keep the full formatter as the fallback for a textless
 * assistant message that can still contain a plan, file or image. */
export function copyableMessageKeys(
  messages: readonly UiMessage[],
  isCopyableAssistantMessage: CopyableAssistantMessagePredicate,
): Set<string> {
  const keys = new Set<string>()
  const responses = new Set<string>()
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role === 'user') {
      if (buildCopyableUserMessageText(message)) keys.add(transcriptItemKey(message))
    } else if (isCopyableAssistantMessage(message)) {
      const group = responseGroupKey(message)
      if (responses.has(group) || (!message.text.trim() && !buildCopyableMessageContent(message))) continue
      responses.add(group)
      keys.add(transcriptItemKey(message))
    }
  }
  return keys
}

export function buildCopyableMessageContentByAnchorId(
  messages: UiMessage[],
  responseContentByAnchorId: Record<string, string>,
): Record<string, string> {
  const next: Record<string, string> = { ...responseContentByAnchorId }
  for (const message of messages) {
    if (message.role !== 'user') continue
    const content = buildCopyableUserMessageText(message)
    if (content) next[transcriptItemKey(message)] = content
  }
  return next
}

export function buildForkableTurnIndexByAnchorId(
  messages: UiMessage[],
  isCopyableAssistantMessage: CopyableAssistantMessagePredicate,
): Record<string, number> {
  const groupedTurns = new Map<string, { anchorMessageKey: string; turnIndex: number }>()

  for (const message of messages) {
    if (!isCopyableAssistantMessage(message) || typeof message.turnIndex !== 'number') continue

    const responseKey = activityTurnKey(message) || `index:${message.turnIndex}`
    const existing = groupedTurns.get(responseKey)
    if (existing) {
      existing.anchorMessageKey = transcriptItemKey(message)
      existing.turnIndex = message.turnIndex
      continue
    }

    groupedTurns.set(responseKey, {
      anchorMessageKey: transcriptItemKey(message),
      turnIndex: message.turnIndex,
    })
  }

  const next: Record<string, number> = {}
  for (const groupedTurn of groupedTurns.values()) {
    next[groupedTurn.anchorMessageKey] = groupedTurn.turnIndex
  }
  return next
}
