/** The + trigger starts at an empty range. Only a typed @ is part of the document. */
export type ComposerMention = {
  trigger: '+' | '@'
  from: number
  to: number
  query: string
}

export function readComposerMention(
  text: string,
  caret: number,
  current: ComposerMention | null,
): ComposerMention | null {
  const before = text.slice(0, caret)
  const typed = before.match(/(?:^|\s)@([^\s@]*)$/u)
  if (typed) {
    const query = typed[1]
    const from = caret - query.length - 1
    if (current?.trigger !== '+' || from >= current.from) return { trigger: '@', from, to: caret, query }
  }

  if (current?.trigger !== '+' || caret < current.from) return null
  const query = text.slice(current.from, caret)
  if (query.includes('\n') || (current.from === 0 && query.startsWith('/'))) return null
  return { trigger: '+', from: current.from, to: caret, query }
}

export function clearComposerMention(text: string, mention: ComposerMention): string {
  const expected = (mention.trigger === '@' ? '@' : '') + mention.query
  if (text.slice(mention.from, mention.to) !== expected) return text
  return text.slice(0, mention.from) + text.slice(mention.to)
}
