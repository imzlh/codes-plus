export type ThreadReadingPosition = {
  renderStart: number
  scrollTop: number
  nearBottom?: boolean
  entryKey?: string
  turnKey?: string
  messageKey?: string
  promptKey?: string
  offset?: number
  block?: number
  blockOffset?: number
  outputOffset?: number
  outputScroll?: Map<string, number>
}

// The view can unmount while its thread stays open. Keep only a small set of
// coordinates and IDs, never transcript contents or DOM references.
const positions = new Map<string, ThreadReadingPosition>()
const POSITION_LIMIT = 32

export function readReadingPosition(threadId: string): ThreadReadingPosition | undefined {
  return positions.get(threadId)
}

export function saveReadingPosition(threadId: string, position: ThreadReadingPosition | null): void {
  positions.delete(threadId)
  if (!threadId || !position) return
  positions.set(threadId, position)
  if (positions.size > POSITION_LIMIT) positions.delete(positions.keys().next().value!)
}

const blocks = '.message-text-flow :is(p, li, pre)'
const outputText = '.thread-tool-output-text:not([inert] *)'

function firstVisible(parent: HTMLElement, selector: string, bounds: DOMRect): HTMLElement | undefined {
  for (const row of parent.querySelectorAll<HTMLElement>(selector)) {
    const box = row.getBoundingClientRect()
    if (box.height && box.bottom > bounds.top && box.top < bounds.bottom && !row.closest('[inert]')) return row
  }
}

export function captureReadingPosition(container: HTMLElement, renderStart: number): ThreadReadingPosition {
  const position: ThreadReadingPosition = { renderStart, scrollTop: container.scrollTop }
  const bounds = container.getBoundingClientRect()
  // When a tool joins a group, both its wrapper and its output may remount.
  // Preserve the inner scroll and keep the result being read in the same spot.
  let reading: HTMLElement | undefined
  for (const output of container.querySelectorAll<HTMLElement>(outputText)) {
    const box = output.getBoundingClientRect()
    if (box.top >= bounds.bottom) break
    if (!box.height || box.bottom <= bounds.top) continue
    const key = output.closest<HTMLElement>('[data-transcript-key]')?.dataset.transcriptKey
    if (!key) continue
    if (output.scrollTop) (position.outputScroll ??= new Map()).set(key, output.scrollTop)
    if (!reading || (!reading.scrollTop && output.scrollTop)) {
      reading = output
      position.outputOffset = box.top - bounds.top
    }
  }
  const entry = reading?.closest<HTMLElement>('[data-entry-key]') ?? firstVisible(container, '[data-entry-key]', bounds)
  if (!entry) return position
  const message = reading?.closest<HTMLElement>('[data-transcript-key]') ?? firstVisible(entry, '[data-transcript-key]', bounds)
  position.entryKey = entry.dataset.entryKey
  position.turnKey = entry.dataset.turnKey
  position.messageKey = message?.dataset.transcriptKey
  position.offset = (message ?? entry).getBoundingClientRect().top - bounds.top

  // Each steering prompt starts a new segment within the same turn.
  let prompt: HTMLElement | null = entry
  while (prompt && prompt.dataset.turnKey === position.turnKey) {
    if (prompt.dataset.role === 'user') {
      position.promptKey = prompt.dataset.entryKey
      break
    }
    prompt = prompt.previousElementSibling as HTMLElement | null
  }

  // A long answer may have reflowed (e.g. the sidebar was opened). Prefer
  // the visible paragraph to a raw offset into the entire answer.
  if (message && !reading && position.offset < 0) {
    const items = message.querySelectorAll<HTMLElement>(blocks)
    for (const [index, item] of items.entries()) {
      const box = item.getBoundingClientRect()
      if (box.bottom <= bounds.top || !box.height) continue
      if (box.top < bounds.bottom) {
        position.block = index
        position.blockOffset = box.top - bounds.top
      }
      break
    }
  }
  return position
}

export function restoreReadingPosition(container: HTMLElement, position: ThreadReadingPosition): void {
  const { entryKey, messageKey, promptKey, block, blockOffset, outputOffset } = position
  const entry = (key?: string) => key ? container.querySelector<HTMLElement>(`[data-entry-key="${CSS.escape(key)}"]`) : null
  const message = (key: string) => container.querySelector<HTMLElement>(`[data-transcript-key="${CSS.escape(key)}"]`)
  position.outputScroll?.forEach((top, key) => {
    const output = message(key)?.querySelector<HTMLElement>(outputText)
    if (output && output.scrollTop !== top) output.scrollTop = top
  })
  let row = messageKey ? message(messageKey) : entry(entryKey)
  let offset = position.offset ?? 0
  const item = block === undefined ? undefined : row?.querySelectorAll<HTMLElement>(blocks)[block]
  // A tool can be reparented when a steer joins the same turn. On narrow
  // layouts the wrapper's transcript key may change even though the expanded
  // output pane is still the one the reader was using. Prefer the keyed row,
  // then recover the visible pane by its preserved inner scroll position.
  let output = outputOffset === undefined ? undefined : row?.querySelector<HTMLElement>(outputText)
  if (!output && outputOffset !== undefined) {
    const rememberedScroll = position.outputScroll && [...position.outputScroll.values()]
    const bounds = container.getBoundingClientRect()
    const candidates = [...container.querySelectorAll<HTMLElement>(outputText)]
      .filter(candidate => candidate.getBoundingClientRect().height > 0 && !candidate.closest('[inert]'))
    const visible = candidates.filter(candidate => {
      const box = candidate.getBoundingClientRect()
      return box.bottom > bounds.top && box.top < bounds.bottom
    })
    const byOffset = (rows: HTMLElement[]) => [...rows]
      .sort((first, second) => Math.abs(first.getBoundingClientRect().top - bounds.top - outputOffset)
        - Math.abs(second.getBoundingClientRect().top - bounds.top - outputOffset))[0]
    const matching = (rows: HTMLElement[]) => rememberedScroll?.length
      ? rows.filter(candidate => rememberedScroll.some(top => Math.abs(candidate.scrollTop - top) <= 1))
      : rows
    output = byOffset(matching(visible)) ?? byOffset(matching(candidates))
  }
  if (output && outputOffset !== undefined) {
    row = output
    offset = outputOffset
  } else if (item && blockOffset !== undefined) {
    row = item
    offset = blockOffset
  }
  if (!row || row.closest('[inert]') || row.getBoundingClientRect().height + offset <= 0) {
    // A running step may now be inside a closed group. Don't reopen it or
    // apply its old, potentially very large, offset to a collapsed control.
    row = entry(promptKey) ?? entry(entryKey)
    offset = 0
  }
  if (!row) {
    container.scrollTop = position.scrollTop
    return
  }
  const delta = row.getBoundingClientRect().top - container.getBoundingClientRect().top - offset
  if (Math.abs(delta) >= 0.5) container.scrollTop += delta
}
