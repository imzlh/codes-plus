import type { UiToolCallData } from '../types/codex'

const MAX_MCP_PROGRESS_MESSAGES = 40

export function appendMcpToolProgress(data: UiToolCallData, message: string): UiToolCallData {
  const normalized = message.trim()
  if (!normalized) return data
  const previous = data.progress ?? []
  if (previous.at(-1) === normalized) return data
  return {
    ...data,
    progress: [...previous, normalized].slice(-MAX_MCP_PROGRESS_MESSAGES),
  }
}
