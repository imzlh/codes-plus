import { describe, expect, it } from 'vitest'
import { moveMenuIndex, wrapMenuIndex } from './modelMenuKeyboard'

describe('model menu keyboard navigation', () => {
  it('wraps indexes in either direction', () => {
    expect(wrapMenuIndex(0, 3)).toBe(0)
    expect(wrapMenuIndex(3, 3)).toBe(0)
    expect(wrapMenuIndex(-1, 3)).toBe(2)
  })

  it('starts at the first or last item when focus is outside the menu', () => {
    expect(moveMenuIndex(-1, 1, 4)).toBe(0)
    expect(moveMenuIndex(-1, -1, 4)).toBe(3)
  })

  it('handles empty menus safely', () => {
    expect(moveMenuIndex(0, 1, 0)).toBe(-1)
    expect(wrapMenuIndex(0, -1)).toBe(-1)
  })
})
