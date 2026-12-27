export function consumeReplyReplay(text: string, offset: number, delta: string): { offset: number | null; delta: string } {
  const remaining = text.length - offset
  if (delta.length < remaining && text.startsWith(delta, offset)) {
    return { offset: offset + delta.length, delta: '' }
  }
  const fresh = delta.startsWith(text.slice(offset)) ? delta.slice(remaining) : text.slice(0, offset) + delta
  return { offset: null, delta: fresh }
}
