/** Wrap a menu index for arrow-key navigation. Empty menus return -1. */
export function wrapMenuIndex(index: number, length: number): number {
  if (!Number.isInteger(length) || length <= 0 || !Number.isFinite(index)) return -1
  return ((Math.trunc(index) % length) + length) % length
}

export function moveMenuIndex(currentIndex: number, delta: -1 | 1, length: number): number {
  if (length <= 0) return -1
  return wrapMenuIndex((currentIndex < 0 ? (delta === 1 ? -1 : 0) : currentIndex) + delta, length)
}
