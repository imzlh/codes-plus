import { autoUpdate, flip, offset, shift, size, useFloating, type Placement } from '@floating-ui/vue'
import type { Ref } from 'vue'

/** Keep composer menus in the visible viewport, including above a mobile keyboard. */
export function useComposerPopover(
  anchor: Ref<HTMLElement | null>,
  menu: Ref<HTMLElement | null>,
  placement: Placement = 'top-start',
  matchAnchorWidth = true,
) {
  const padding = matchAnchorWidth ? { top: 12, bottom: 12, left: 8, right: 8 } : 12
  return useFloating(anchor, menu, {
    placement,
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(4),
      flip({ padding, crossAxis: false }),
      shift({ padding }),
      size({
        padding,
        apply({ availableHeight, availableWidth, elements, rects }) {
          const style = elements.floating.style
          if (matchAnchorWidth) style.width = rects.reference.width + 'px'
          style.maxWidth = Math.max(0, availableWidth) + 'px'
          style.maxHeight = 'min(var(--composer-menu-max-height, 320px), ' + Math.max(0, availableHeight) + 'px)'
        },
      }),
    ],
  })
}
