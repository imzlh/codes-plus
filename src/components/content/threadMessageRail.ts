import { activityTurnKey } from '../../utils/turnActivity'
import type { UiMessage } from '../../types/codex'
import type { ConversationEntry } from './threadWorkedGrouping'

export type ThreadMessageRailPrompt = {
  index: number
  position: number
  key: string
  preview: string
  answer: string
}
export type ThreadMessageRailTranslate = (
  message: string,
  params?: Record<string, string | number>,
) => string

function promptMessage(entry: ConversationEntry): UiMessage | undefined {
  return entry.groups.flatMap(group => group.messages).find(message =>
    message.role === 'user' && message.messageType === 'userMessage' && !message.automation && !message.isUnhandled)
}

function cleanPreview(value: string, limit: number): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, limit)
}

/** Build a prompt preview from visible user text and the latest plain final answer in the same turn. */
export function buildThreadMessageRailPrompt(
  entries: readonly ConversationEntry[],
  index: number,
  position: number,
  activeThreadId: string,
  translate: ThreadMessageRailTranslate,
): ThreadMessageRailPrompt | undefined {
  const entry = entries[index]
  const message = entry && promptMessage(entry)
  if (!entry || !message) return
  const first = entry.worked ?? entry.groups[0]?.messages[0]
  const turnKey = first ? activityTurnKey(first) : ''
  const preview = cleanPreview(message.text, 240)
    || (message.images?.length ? translate('Image message') : translate('User message'))
  let answer = ''

  for (const next of entries.slice(index + 1)) {
    if (promptMessage(next)) break
    const nextFirst = next.worked ?? next.groups[0]?.messages[0]
    if ((nextFirst ? activityTurnKey(nextFirst) : '') !== turnKey) break
    for (const candidate of next.groups.flatMap(group => group.messages)) {
      const candidateTurn = activityTurnKey(candidate)
      if (candidateTurn && candidateTurn !== turnKey) break
      if (candidate.role === 'assistant' && candidate.phase === 'final_answer'
        && !candidate.isUnhandled && candidate.text.trim()) {
        answer = cleanPreview(candidate.text, 1200)
      }
    }
  }

  return {
    index,
    position,
    key: JSON.stringify([activeThreadId, turnKey, entry.id]),
    preview,
    answer,
  }
}

/** Prefer an open rail item, then the last jump, then the visible reading point. */
export function findNextThreadMessageRailIndex(
  prompts: readonly Pick<ThreadMessageRailPrompt, 'index'>[],
  activeRailIndex: number,
  lastNavigatedPromptIndex: number,
  visibleFallbackIndex: number,
  direction: -1 | 1,
): number {
  if (!prompts.length) return -1
  let base = prompts.findIndex(item => item.index === activeRailIndex)
  if (base < 0) base = prompts.findIndex(item => item.index === lastNavigatedPromptIndex)
  if (base < 0) base = prompts.findIndex(item => item.index === visibleFallbackIndex)
  if (base < 0) base = direction > 0 ? -1 : prompts.length
  return prompts[Math.max(0, Math.min(prompts.length - 1, base + direction))]?.index ?? -1
}
