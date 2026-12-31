import type { UiMessage, UiMessageImage, UiThread } from '../types/codex'
import { readPlanMarkdown } from '../components/content/threadPlanUtils'
import { readThreadHistory, type ThreadHistoryOptions } from './threadHistoryReader'

export type { ThreadHistorySnapshot as ThreadClipboardSnapshot } from './threadHistoryReader'
export type ThreadClipboardOptions = ThreadHistoryOptions

/** Explicit clipboard copy is separate from detailed export: load the missing
 * conversation pages, but never select/resume a thread or hydrate binary/tool
 * results. Gateway page readers validate the requested thread owner. */
export async function readThreadClipboardMarkdown(
  thread: Pick<UiThread, 'id' | 'title'>,
  options: ThreadClipboardOptions = {},
): Promise<string> {
  const { messages } = await readThreadHistory(thread.id, options)
  return buildThreadClipboardMarkdown(thread, messages)
}

function isPublicConversationMessage(message: UiMessage): boolean {
  if (message.isUnhandled || message.phase === 'analysis' || message.phase === 'reasoning') return false
  const type = message.messageType ?? ''
  if (message.role === 'system') return type === 'imageGeneration' && message.generatedImageRef === true
  if (message.role === 'user') return !type || /^userMessage(?:\.|$)/u.test(type)
  if (message.role !== 'assistant') return false
  if (message.generatedImage || message.generatedImageRef) return true
  if (message.commandExecution || message.toolCall) return false
  if (type === 'plan' || type === 'plan.live') return message.plan?.presentation !== 'dock'
  return !type || type === 'agentMessage' || type === 'agentMessage.live'
}

function markdownText(value: string): string {
  return value.replace(/([\\`*_{}\[\]()#+\-.!])/gu, '\\$1')
}

function inlineCode(value: string): string {
  const text = value.replace(/[\r\n]/gu, ' ')
  const ticks = '`'.repeat(Math.max(0, ...Array.from(text.matchAll(/`+/gu), match => match[0].length)) + 1)
  const padding = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ')) ? ' ' : ''
  return ticks + padding + text + padding + ticks
}

function imageReference(image: UiMessageImage, generated: boolean): string {
  if (typeof image !== 'string') return generated ? '[Generated image]' : '[Image attachment]'
  const source = image.trim()
  // Data URLs can contain megabytes of pixels. Blob URLs are only meaningful
  // in their originating page; neither belongs on the text clipboard.
  if (!source || source.length > 2048 || /^(?:data|blob):/iu.test(source)) {
    return generated ? '[Generated image]' : '[Image attachment]'
  }
  return inlineCode(source)
}

/** Public conversation Markdown, with no raw records, hidden reasoning, tool
 * arguments/output, image bytes, or attachment hydration. */
export function buildThreadClipboardMarkdown(
  thread: Pick<UiThread, 'id' | 'title'>,
  messages: readonly UiMessage[],
): string {
  const lines = ['# ' + markdownText(thread.title.trim() || 'Untitled conversation'), '']
  for (const message of messages) {
    if (!isPublicConversationMessage(message)) continue
    const text = message.role === 'system' ? '' : (message.messageType === 'plan' || message.messageType === 'plan.live')
      ? readPlanMarkdown(message) : message.text.trim()
    const files = message.role === 'system' ? [] : message.fileAttachments ?? []
    const skills = message.role === 'system' ? [] : message.skills ?? []
    const images = message.images ?? []
    if (!text && !files.length && !skills.length && !images.length && !message.generatedImageRef) continue
    lines.push(message.role === 'user' ? '## User' : '## Assistant', '')
    if (text) lines.push(text, '')
    if (files.length) {
      lines.push('Files:')
      for (const file of files) {
        const name = file.label.trim()
        lines.push('- ' + (name ? markdownText(name) + ': ' : '') + inlineCode(file.path))
      }
      lines.push('')
    }
    if (skills.length) {
      lines.push('Skills:')
      for (const skill of skills) lines.push('- ' + markdownText(skill.name) + ': ' + inlineCode(skill.path))
      lines.push('')
    }
    if (images.length || message.generatedImageRef) {
      lines.push('Images:')
      for (const image of images) lines.push('- ' + imageReference(image, Boolean(message.generatedImage || message.generatedImageRef)))
      if (!images.length) lines.push('- [Generated image]')
      lines.push('')
    }
  }
  return lines.join('\n').trimEnd() + '\n'
}
