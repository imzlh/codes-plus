export type SlashSubmenuRequest = {
  view: 'models' | 'reasoning' | 'prompts'
  persistentOnly: boolean
}

/** Commands that expose a real secondary picker when opened from the slash list. */
export function slashSubmenuFor(
  commandId: string,
  canChoosePersistentModel = false,
): SlashSubmenuRequest | null {
  if (commandId === 'model') return { view: 'models', persistentOnly: false }
  if (commandId === 'reasoning') return { view: 'reasoning', persistentOnly: false }
  if (commandId === 'prompt') return { view: 'prompts', persistentOnly: false }
  if (commandId === 'persistent' && canChoosePersistentModel) {
    return { view: 'models', persistentOnly: true }
  }
  return null
}

export type SlashSubmenuKeyAction = 'open' | 'select' | 'dismiss' | 'return-to-editor' | 'none'
export type SlashPickerKeyAction = 'clear-search' | 'return-to-parent' | 'switch-to-models' | 'none'

export function slashPickerKeyAction(
  key: string,
  editingSearch: boolean,
  view: 'models' | 'reasoning',
  hasQuery: boolean,
): SlashPickerKeyAction {
  if (key === 'Escape') return hasQuery ? 'clear-search' : 'return-to-parent'
  if (editingSearch) return 'none'
  if (key === 'ArrowLeft') return 'return-to-parent'
  if (key === 'ArrowRight' && view === 'reasoning') return 'switch-to-models'
  return 'none'
}

export type SlashCommandRange = { token: string; from: number; to: number }

/** Consume only the active slash token; any text around it remains editable. */
export function removeSlashSubmenuToken(
  text: string,
  range: SlashCommandRange | null,
  insert = '',
): { text: string; caret: number; consumed: boolean } {
  if (!range || text.slice(range.from, range.to) !== range.token) {
    return { text, caret: text.length, consumed: false }
  }
  const prefix = text.slice(0, range.from)
  const suffix = text.slice(range.to)
  if (insert) return { text: prefix + insert + suffix, caret: prefix.length + insert.length, consumed: true }
  if (/^[\t ]*$/u.test(prefix)) {
    const next = suffix.replace(/^[\t ]+/u, '')
    return { text: next, caret: 0, consumed: true }
  }
  if (/^[\t ]*$/u.test(suffix)) {
    const next = prefix.replace(/[\t ]+$/u, '')
    return { text: next, caret: next.length, consumed: true }
  }
  // Preserve line breaks, but coalesce the horizontal whitespace on either
  // side of the removed command to one ordinary word separator.
  if (/[\t ]$/u.test(prefix) && /^[\t ]/u.test(suffix)) {
    const left = prefix.replace(/[\t ]+$/u, '')
    const right = suffix.replace(/^[\t ]+/u, '')
    return { text: left + ' ' + right, caret: left.length + 1, consumed: true }
  }
  return {
    text: prefix + suffix,
    caret: prefix.length,
    consumed: true,
  }
}

export function slashSubmenuKeyAction(
  key: string,
  hasSubmenu: boolean,
): SlashSubmenuKeyAction {
  if (key === 'ArrowRight' && hasSubmenu) return 'open'
  if ((key === 'Enter' || key === ' ') && hasSubmenu) return 'open'
  if (key === 'Enter' || key === ' ') return 'select'
  if (key === 'Escape') return 'dismiss'
  if (key === 'ArrowLeft') return 'return-to-editor'
  return 'none'
}
