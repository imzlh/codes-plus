import type { UiImageRef, UiMessage, UiThread } from '../types/codex'

type ExportImageReaders = {
  user: (turnId: string, itemId: string, image: UiImageRef) => Promise<string>
  generated: (turnId: string, itemId: string) => Promise<string>
}

/** Resolve deferred images only for an explicit export. Avoid starting reads for
 * every image in a long conversation at once, and never mutate the transcript. */
export async function resolveExportImages(
  messages: UiMessage[],
  read: ExportImageReaders,
  signal: AbortSignal,
): Promise<UiMessage[] | null> {
  const result: UiMessage[] = []
  for (const message of messages) {
    if (signal.aborted) return null
    const { images, turnId, id } = message
    if (turnId && message.generatedImageRef && !images?.length) {
      const url = await read.generated(turnId, id).catch(() => null)
      result.push(url ? { ...message, images: [url] } : message)
    } else if (turnId && message.role === 'user' && images?.length) {
      const resolved = [...images]
      for (const [index, image] of images.entries()) {
        if (typeof image === 'string' || image.fileId) continue
        if (signal.aborted) return null
        // Leave unreadable slots as references for the formatter's placeholder.
        resolved[index] = await read.user(turnId, id, image).catch(() => image)
      }
      result.push({ ...message, images: resolved })
    } else {
      result.push(message)
    }
  }
  return signal.aborted ? null : result
}

export function buildThreadMarkdown(thread: Pick<UiThread, 'id' | 'title'>, messages: UiMessage[], exportedAt = new Date()): string {
  const lines: string[] = []
  const threadTitle = thread.title.trim() || 'Untitled thread'
  lines.push(`# ${escapeMarkdownText(threadTitle)}`)
  lines.push('')
  lines.push(`- Exported: ${exportedAt.toISOString()}`)
  lines.push(`- Thread ID: ${thread.id}`)
  lines.push('')
  lines.push('---')
  lines.push('')

  for (const message of messages) {
    const roleLabel = message.role ? message.role.toUpperCase() : 'MESSAGE'
    lines.push(`## ${roleLabel}`)
    lines.push('')

    const normalizedText = message.text.trim()
    if (normalizedText) {
      lines.push(normalizedText)
      lines.push('')
    }

    if (message.isUnhandled && message.rawPayload) {
      lines.push('```json')
      lines.push(message.rawPayload)
      lines.push('```')
      lines.push('')
    }

    if (message.commandExecution) {
      lines.push('```text')
      lines.push(`command: ${message.commandExecution.command}`)
      lines.push(`status: ${message.commandExecution.status}`)
      if (message.commandExecution.processId) {
        lines.push(`processId: ${message.commandExecution.processId}`)
      }
      if (message.commandExecution.cwd) {
        lines.push(`cwd: ${message.commandExecution.cwd}`)
      }
      if (message.commandExecution.exitCode !== null) {
        lines.push(`exitCode: ${message.commandExecution.exitCode}`)
      }
      for (const interaction of message.commandExecution.terminalInteractions ?? []) {
        lines.push(`stdin: ${interaction.stdin}`)
      }
      lines.push(message.commandExecution.aggregatedOutput || '(no output)')
      lines.push('```')
      lines.push('')
    }

    if (message.toolCall) {
      lines.push('Tool call:')
      lines.push(`- Name: ${message.toolCall.name}`)
      lines.push(`- Status: ${message.toolCall.status}`)
      if (message.toolCall.detail?.trim()) {
        lines.push('')
        lines.push(message.toolCall.detail.trim())
      }
      if (message.toolCall.agents && message.toolCall.agents.length > 0) {
        lines.push('')
        lines.push('Agents:')
        for (const agent of message.toolCall.agents) {
          lines.push(`- ${agent.threadId}: ${agent.status}${agent.message ? ` (${agent.message})` : ''}`)
        }
      }
      if (message.toolCall.output?.trim()) {
        lines.push('')
        lines.push('```text')
        lines.push(message.toolCall.output.trim())
        lines.push('```')
      }
      lines.push('')
    }

    if (message.fileAttachments && message.fileAttachments.length > 0) {
      lines.push('Attachments:')
      for (const attachment of message.fileAttachments) {
        lines.push(`- ${attachment.path}`)
      }
      lines.push('')
    }

    if (message.images && message.images.length > 0) {
      lines.push('Images:')
      for (const image of message.images) {
        lines.push(typeof image === 'string' ? `- ${image}` : '- [Image unavailable]')
      }
      lines.push('')
    } else if (message.generatedImageRef) {
      lines.push('Images:', '- [Image unavailable]', '')
    }
  }

  return `${lines.join('\n').trimEnd()}\n`
}

export function buildExportFileName(threadTitle: string, exportedAt = new Date()): string {
  const sanitized = (threadTitle.trim() || 'chat')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const base = sanitized || 'chat'
  const stamp = exportedAt.toISOString().replace(/[:.]/g, '-')
  return `${base}-${stamp}.md`
}

function escapeMarkdownText(value: string): string {
  return value.replace(/([\\`*_{}\[\]()#+\-.!])/g, '\\$1')
}
