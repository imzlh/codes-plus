import { getThreadItem } from '../../api/codexGateway'
import type { UiMessage } from '../../types/codex'

// Opening a tool and copying its output use the same bounded cache and read.
// An item can move between transcript groups while either action is pending.
const outputCache = new Map<string, string>()
const pendingLoads = new Map<string, Promise<string>>()
const MAX_CACHED_CHARS = 8 * 1024 * 1024
let cachedChars = 0

export function threadToolOutputKey(threadId?: string, message?: UiMessage): string {
  return JSON.stringify([threadId, message?.turnId, message?.id, message?.messageType])
}

export function cachedThreadToolOutput(key: string): string | undefined {
  return outputCache.get(key)
}

export function inlineThreadToolOutput(message: UiMessage): string {
  return message.commandExecution?.aggregatedOutput ?? message.toolCall?.output ?? ''
}

export function readThreadToolOutput(threadId: string, message: UiMessage): Promise<string> {
  const running = message.commandExecution?.status === 'inProgress' || message.toolCall?.status === 'inProgress'
  if (!message.outputDeferred || running) return Promise.resolve(inlineThreadToolOutput(message))
  const { turnId, id: itemId, messageType } = message
  if (!threadId || !turnId || !itemId) return Promise.reject(new Error('Missing thread item identity'))
  const key = threadToolOutputKey(threadId, message)
  const cached = outputCache.get(key)
  if (cached !== undefined) return Promise.resolve(cached)
  const pending = pendingLoads.get(key)
  if (pending) return pending
  const request = getThreadItem(threadId, turnId, itemId).then(result => {
    const output = result.commandExecution?.aggregatedOutput ?? result.toolCall?.output
    if (result.messageType !== messageType || result.outputDeferred || typeof output !== 'string') {
      throw new Error('Unexpected thread item type')
    }
    if (output.length > MAX_CACHED_CHARS) return output
    outputCache.set(key, output)
    cachedChars += output.length
    while (outputCache.size > 64 || cachedChars > MAX_CACHED_CHARS) {
      const oldest = outputCache.keys().next().value!
      cachedChars -= outputCache.get(oldest)!.length
      outputCache.delete(oldest)
    }
    return output
  }).finally(() => pendingLoads.delete(key))
  pendingLoads.set(key, request)
  return request
}
