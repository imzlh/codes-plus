import type { UiImageRef, UiMessage, UiThread } from '../types/codex'

type ExportReaders = {
  user: (turnId: string, itemId: string, image: UiImageRef) => Promise<string>
  generated: (turnId: string, itemId: string) => Promise<string>
  item: (turnId: string, itemId: string) => Promise<UiMessage>
}

const MAX_EXPORT_READS = 4

async function resolveExportOutput(message: UiMessage, read: ExportReaders): Promise<UiMessage> {
  const { turnId, id, commandExecution, toolCall } = message
  if (!turnId || !id || (!commandExecution && !toolCall)
    || commandExecution?.status === 'inProgress' || toolCall?.status === 'inProgress') return message
  const full = await read.item(turnId, id).catch(() => null)
  if (!full || full.messageType !== message.messageType || full.outputDeferred) return message
  // The live transcript owns metadata such as terminal interactions and images.
  // Only replace the preview, keeping the export snapshot and its order intact.
  if (commandExecution && full.commandExecution) {
    return { ...message, outputDeferred: false, commandExecution: {
      ...commandExecution, aggregatedOutput: full.commandExecution.aggregatedOutput,
    } }
  }
  if (toolCall && typeof full.toolCall?.output === 'string') {
    return { ...message, outputDeferred: false, toolCall: { ...toolCall, output: full.toolCall.output } }
  }
  return message
}

/** Read deferred content only for an explicit export. A single turn may have
 * hundreds of tool results; bound concurrent reads and retain transcript order. */
export async function resolveExportMessages(
  messages: UiMessage[],
  read: ExportReaders,
  signal: AbortSignal,
): Promise<UiMessage[] | null> {
  const result = [...messages]
  const pending = result.entries()
  async function worker(): Promise<void> {
    for (const [index, message] of pending) {
      if (signal.aborted) return
      const { images, turnId, id } = message
      if (!turnId) continue
      if (message.outputDeferred) {
        result[index] = await resolveExportOutput(message, read)
        if (signal.aborted) return
      }
      if (message.generatedImageRef && !images?.length) {
        const url = await read.generated(turnId, id).catch(() => null)
        if (url) result[index] = { ...result[index], images: [url] }
      } else if (message.role === 'user' && images?.length) {
        const resolved = [...images]
        for (const [slot, image] of images.entries()) {
          if (typeof image === 'string' || image.fileId) continue
          if (signal.aborted) return
          // Leave unreadable slots as references for the formatter's placeholder.
          resolved[slot] = await read.user(turnId, id, image).catch(() => image)
        }
        result[index] = { ...result[index], images: resolved }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(MAX_EXPORT_READS, messages.length) }, worker))
  return signal.aborted ? null : result
}

function exportOutput(value: string | undefined, deferred?: boolean): string {
  if (!deferred) return value ?? ''
  return value ? '[Full output unavailable; preview only]\n' + value : '[Full output unavailable]'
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
    // Temporary diagnostics belong to the live retry indicator, not the transcript.
    if (message.messageType === 'turnError' && message.turnError?.willRetry === true) continue
    const roleLabel = message.role ? message.role.toUpperCase() : 'MESSAGE'
    lines.push(`## ${roleLabel}`)
    lines.push('')

    const normalizedText = message.text.trim()
    const toolDetail = message.toolCall?.detail?.trim()
    const repeatsWebAction = message.toolCall?.kind === 'webSearch'
      && (normalizedText === toolDetail || normalizedText === message.toolCall.name)
    if (normalizedText && !repeatsWebAction) {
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
      lines.push(exportOutput(message.commandExecution.aggregatedOutput, message.outputDeferred) || '(no output)')
      lines.push('```')
      lines.push('')
    }

    if (message.toolCall) {
      lines.push('Tool call:')
      lines.push(`- Name: ${message.toolCall.name}`)
      lines.push(`- Status: ${message.toolCall.status}`)
      if (toolDetail) {
        lines.push('')
        lines.push(toolDetail)
      }
      if (message.toolCall.agents && message.toolCall.agents.length > 0) {
        lines.push('')
        lines.push('Agents:')
        for (const agent of message.toolCall.agents) {
          lines.push(`- ${agent.threadId}: ${agent.status}${agent.message ? ` (${agent.message})` : ''}`)
        }
      }
      const output = exportOutput(message.toolCall.output, message.outputDeferred)
      if (output) {
        lines.push('')
        lines.push('```text')
        lines.push(output)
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
