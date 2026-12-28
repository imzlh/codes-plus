import { autoUpdate, flip, offset, shift, size, useFloating, type Placement } from '@floating-ui/vue'
import type { MaybeRef, Ref } from 'vue'

/** Keep composer menus in the visible viewport, including above a mobile keyboard. */
export function useComposerPopover(
  anchor: Ref<HTMLElement | null>,
  menu: Ref<HTMLElement | null>,
  placement: MaybeRef<Placement> = 'top-start',
  matchAnchorWidth = true,
) {
  const padding = matchAnchorWidth ? { top: 12, bottom: 12, left: 8, right: 8 } : 12
  return useFloating(anchor, menu, {
    placement,
    strategy: 'fixed',
    whileElementsMounted: autoUpdate,
    middleware: [
      // A submenu anchors to a row inset by the parent menu's border and padding.
      offset(({ placement }) => /^(left|right)/.test(placement) ? 11 : 4),
      flip({ padding, crossAxis: false }),
      // If neither side fits, let the child overlap its parent instead of
      // shrinking the controls into the narrow margin beside the composer.
      shift(({ placement }) => ({ padding, crossAxis: /^(left|right)/.test(placement) })),
      size({
        padding,
        apply({ availableHeight, availableWidth, elements, placement, rects }) {
          const style = elements.floating.style
          if (matchAnchorWidth) style.width = /^(left|right)/.test(placement) ? '' : rects.reference.width + 'px'
          style.maxWidth = Math.max(0, availableWidth) + 'px'
          style.maxHeight = 'min(var(--composer-menu-max-height, 320px), ' + Math.max(0, availableHeight) + 'px)'
        },
      }),
    ],
  })
}
