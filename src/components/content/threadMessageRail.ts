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
type RailAnchor = Pick<ThreadMessageRailPrompt, 'index' | 'position' | 'key'>
export type ThreadMessageRailTranslate = (
  message: string,
  params?: Record<string, string | number>,
) => string

function promptMessage(entry: ConversationEntry): UiMessage | undefined {
  // User prompts are standalone entries, never children of Worked.
  const message = entry.groups[0]?.messages[0]
  return message?.role === 'user' && message.messageType === 'userMessage' && !message.automation && !message.isUnhandled
    ? message : undefined
}

/** A long reply or tool row can fill the viewport without its prompt being mounted. */
export function buildThreadMessageRailIndex(entries: readonly ConversationEntry[], activeThreadId: string) {
  const prompts: RailAnchor[] = []
  const ownerByKey = new Map<string, number>()
  let owner = -1
  let turn = ''
  entries.forEach((entry, index) => {
    const first = entry.worked ?? entry.groups[0]?.messages[0]
    const turnKey = first ? activityTurnKey(first) : ''
    if (turn !== turnKey || first?.role === 'user') owner = -1
    turn = turnKey
    const key = JSON.stringify([activeThreadId, turnKey, entry.id])
    if (promptMessage(entry)) {
      prompts.push({ index, position: prompts.length + 1, key })
      owner = index
    }
    if (owner >= 0) ownerByKey.set(key, owner)
  })
  return { prompts, ownerByKey }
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

  for (let i = index + 1; i < entries.length; i++) {
    const next = entries[i]
    if (next.groups[0]?.messages[0]?.role === 'user') break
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
