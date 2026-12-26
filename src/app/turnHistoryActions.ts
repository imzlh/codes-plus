import type { HistoryImageFile, UiImageRef, UiMessage } from '../types/codex'
import { isAbsoluteLikePath, normalizePathForUi } from '../pathUtils.js'

export type TurnDraftFile = { label: string; path: string; fsPath: string }

export type TurnDraft = {
  text: string
  imageUrls: string[]
  imageFiles?: HistoryImageFile[]
  fileAttachments: TurnDraftFile[]
  skills: Array<{ name: string; path: string }>
}

/**
 * History messages only retain the display path for an attachment. Resolve a
 * relative path against the thread cwd before replaying it so redo sends the
 * same file from the same project.
 */
export function resolveTurnDraftPath(path: string, cwd = ''): string {
  const normalizedPath = normalizePathForUi(path).trim()
  if (!normalizedPath || isAbsoluteLikePath(normalizedPath)) return normalizedPath

  const normalizedCwd = normalizePathForUi(cwd).trim().replace(/[\\/]+$/u, '')
  if (!normalizedCwd) return normalizedPath

  const separator = normalizedCwd.includes('\\') && !normalizedCwd.includes('/') ? '\\' : '/'
  return `${normalizedCwd}${separator}${normalizedPath.replace(/^[/\\]+/u, '')}`
}

export function cloneTurnDraft(draft: TurnDraft): TurnDraft {
  return {
    text: draft.text,
    imageUrls: [...draft.imageUrls],
    ...(draft.imageFiles?.length ? { imageFiles: draft.imageFiles.map(file => ({ ...file })) } : {}),
    fileAttachments: draft.fileAttachments.map((file) => ({ ...file })),
    skills: draft.skills.map((skill) => ({ ...skill })),
  }
}

/** A deferred image becomes unreadable after thread/revert. Resolve every
 * such slot before allowing a history mutation; durable file IDs can be reused. */
export async function draftFromUserMessage(
  message: UiMessage,
  cwd: string,
  readImage: (ref: UiImageRef) => Promise<string>,
): Promise<TurnDraft> {
  const imageFiles: HistoryImageFile[] = []
  const imageUrls: Array<string | Promise<string>> = []
  for (const [index, image] of (message.images ?? []).entries()) {
    if (typeof image === 'string') imageUrls.push(image)
    else if (image.fileId) imageFiles.push({ index, fileId: image.fileId })
    else imageUrls.push(readImage(image))
  }
  const resolvedUrls = await Promise.all(imageUrls)
  // A remote URL can be shown in a browser but turn/start rejects it. Never
  // discard a turn for a draft that cannot be replayed by this app-server.
  if (resolvedUrls.some(url => !url.trim() || /^https?:/iu.test(url.trimStart()))) {
    throw new Error('Image failed to load')
  }
  return {
    text: message.text,
    imageUrls: resolvedUrls,
    ...(imageFiles.length ? { imageFiles } : {}),
    fileAttachments: (message.fileAttachments ?? []).map((file) => ({
      label: file.label,
      path: file.path,
      fsPath: resolveTurnDraftPath(file.path, cwd),
    })),
    skills: [...(message.skills ?? [])].map((skill) => ({ ...skill })),
  }
}

export function isFinalAssistantResponse(message: UiMessage): boolean {
  if (message.role !== 'assistant' || message.text.trim().length === 0) return false
  const type = message.messageType ?? ''
  return type === '' || type === 'agentMessage'
}

export function findFinalAssistantResponse(messages: UiMessage[]): UiMessage | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (isFinalAssistantResponse(message)) return message
  }
  return null
}

export function findLatestUserTurn(messages: UiMessage[]): UiMessage | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.role !== 'user' || !message.turnId?.trim()) continue
    if (message.isUnhandled || message.messageType?.startsWith('userContent.')) continue
    if (
      message.text.trim().length === 0
      && (message.images?.length ?? 0) === 0
      && (message.fileAttachments?.length ?? 0) === 0
      && (message.skills?.length ?? 0) === 0
    ) continue
    return message
  }
  return null
}

/** Keep the loaded history prefix before the turn excluded by thread/revert. */
export function historyBeforeTurn(messages: UiMessage[], beforeTurnId: string): UiMessage[] {
  const index = messages.findIndex((message) => message.turnId === beforeTurnId)
  return index >= 0 ? messages.slice(0, index) : messages
}
