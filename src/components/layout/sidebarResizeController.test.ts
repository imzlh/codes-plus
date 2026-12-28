import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  SIDEBAR_RESIZE_STEP,
  clampSidebarWidth,
  resizeSidebarWidthForKey,
} from './sidebarResizeController'

describe('sidebar resize controller', () => {
  it('moves the sidebar in one keyboard step in either axis direction', () => {
    expect(resizeSidebarWidthForKey(DEFAULT_SIDEBAR_WIDTH, { key: 'ArrowLeft' }))
      .toBe(DEFAULT_SIDEBAR_WIDTH - SIDEBAR_RESIZE_STEP)
    expect(resizeSidebarWidthForKey(DEFAULT_SIDEBAR_WIDTH, { key: 'ArrowUp' }))
      .toBe(DEFAULT_SIDEBAR_WIDTH - SIDEBAR_RESIZE_STEP)
    expect(resizeSidebarWidthForKey(DEFAULT_SIDEBAR_WIDTH, { key: 'ArrowRight' }))
      .toBe(DEFAULT_SIDEBAR_WIDTH + SIDEBAR_RESIZE_STEP)
    expect(resizeSidebarWidthForKey(DEFAULT_SIDEBAR_WIDTH, { key: 'ArrowDown' }))
      .toBe(DEFAULT_SIDEBAR_WIDTH + SIDEBAR_RESIZE_STEP)
  })

  it('keeps keyboard movement inside the sidebar bounds', () => {
    expect(resizeSidebarWidthForKey(MIN_SIDEBAR_WIDTH, { key: 'ArrowLeft' }))
      .toBe(MIN_SIDEBAR_WIDTH)
    expect(resizeSidebarWidthForKey(MAX_SIDEBAR_WIDTH, { key: 'ArrowRight' }))
      .toBe(MAX_SIDEBAR_WIDTH)
  })

  it('maps Home and End to the available width limits', () => {
    expect(resizeSidebarWidthForKey(DEFAULT_SIDEBAR_WIDTH, { key: 'Home' }))
      .toBe(MIN_SIDEBAR_WIDTH)
    expect(resizeSidebarWidthForKey(DEFAULT_SIDEBAR_WIDTH, { key: 'End' }))
      .toBe(MAX_SIDEBAR_WIDTH)
  })

  it('restores the default width with Enter', () => {
    expect(resizeSidebarWidthForKey(MAX_SIDEBAR_WIDTH, { key: 'Enter' }))
      .toBe(DEFAULT_SIDEBAR_WIDTH)
  })

  it('ignores modified shortcuts and unrelated keys', () => {
    expect(resizeSidebarWidthForKey(DEFAULT_SIDEBAR_WIDTH, { key: 'ArrowRight', metaKey: true }))
      .toBeNull()
    expect(resizeSidebarWidthForKey(DEFAULT_SIDEBAR_WIDTH, { key: 'ArrowRight', ctrlKey: true }))
      .toBeNull()
    expect(resizeSidebarWidthForKey(DEFAULT_SIDEBAR_WIDTH, { key: 'Escape' }))
      .toBeNull()
  })

  it('preserves valid values and clamps invalid persisted values', () => {
    expect(clampSidebarWidth(301.6)).toBe(301.6)
    expect(clampSidebarWidth(Number.NaN)).toBe(DEFAULT_SIDEBAR_WIDTH)
    expect(clampSidebarWidth(100)).toBe(MIN_SIDEBAR_WIDTH)
    expect(clampSidebarWidth(1000)).toBe(MAX_SIDEBAR_WIDTH)
  })
})
