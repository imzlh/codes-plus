import { describe, expect, it } from 'vitest'
import { hasEnabledContextMenuActions } from './contextActionMenu'

describe('context menu visibility', () => {
  it('hides empty and disabled-only menus', () => {
    expect(hasEnabledContextMenuActions([])).toBe(false)
    expect(hasEnabledContextMenuActions([{ disabled: true }])).toBe(false)
  })

  it('keeps a menu when at least one action can run', () => {
    expect(hasEnabledContextMenuActions([{ disabled: true }, {}, { disabled: false }])).toBe(true)
  })
})
