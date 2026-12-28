export const SIDEBAR_RESIZE_STEP = 16
export const MIN_SIDEBAR_WIDTH = 240
export const MAX_SIDEBAR_WIDTH = 520
export const DEFAULT_SIDEBAR_WIDTH = 266

export interface SidebarResizeBounds {
  min: number
  max: number
  defaultWidth: number
  step?: number
}

export interface SidebarResizeKeyEvent {
  key: string
  altKey?: boolean
  ctrlKey?: boolean
  metaKey?: boolean
}

const DEFAULT_BOUNDS: SidebarResizeBounds = {
  min: MIN_SIDEBAR_WIDTH,
  max: MAX_SIDEBAR_WIDTH,
  defaultWidth: DEFAULT_SIDEBAR_WIDTH,
  step: SIDEBAR_RESIZE_STEP,
}

export function clampSidebarWidth(value: number, bounds: SidebarResizeBounds = DEFAULT_BOUNDS): number {
  if (!Number.isFinite(value)) return bounds.defaultWidth
  return Math.min(bounds.max, Math.max(bounds.min, value))
}

export function resizeSidebarWidthForKey(
  currentWidth: number,
  event: SidebarResizeKeyEvent,
  bounds: SidebarResizeBounds = DEFAULT_BOUNDS,
): number | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null

  const width = clampSidebarWidth(currentWidth, bounds)
  const step = bounds.step ?? SIDEBAR_RESIZE_STEP
  switch (event.key) {
    case 'ArrowLeft':
    case 'ArrowUp':
      return clampSidebarWidth(width - step, bounds)
    case 'ArrowRight':
    case 'ArrowDown':
      return clampSidebarWidth(width + step, bounds)
    case 'Home':
      return bounds.min
    case 'End':
      return bounds.max
    case 'Enter':
      return clampSidebarWidth(bounds.defaultWidth, bounds)
    default:
      return null
  }
}
