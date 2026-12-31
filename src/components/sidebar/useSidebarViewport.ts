import { onBeforeUnmount, onUpdated, ref } from 'vue'

type MeasureList = (offset: number, viewportHeight: number) => void
export type ObserveThreadList = (list: HTMLElement, update: MeasureList) => () => void

/** All long lists share one scroll container, including the translated project groups. */
export function useSidebarViewport() {
  const tree = ref<HTMLElement | null>(null)
  const lists = new Map<HTMLElement, MeasureList>()
  let viewport: HTMLElement | null = null
  let resize: ResizeObserver | undefined
  let pendingFrame: number | undefined

  function measure(): void {
    if (!viewport || !lists.size) return
    const view = viewport.getBoundingClientRect()
    for (const [list, update] of lists) update(view.top - list.getBoundingClientRect().top, view.height)
  }

  // A reorder or the initial project layout can animate every group at once.
  // Coalesce those events but update direct scrolls before the next paint.
  function afterMovement(event: TransitionEvent): void {
    if (pendingFrame !== undefined || event.propertyName !== 'transform'
      || !(event.target instanceof Element) || !event.target.matches('.project-group')) return
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = undefined
      measure()
    })
  }

  const observeList: ObserveThreadList = (list, update) => {
    lists.set(list, update)
    if (!viewport && tree.value) {
      viewport = tree.value.closest<HTMLElement>('.sidebar-scrollable')
      if (viewport) {
        resize = new ResizeObserver(measure)
        resize.observe(viewport)
        resize.observe(tree.value)
        viewport.addEventListener('scroll', measure, { passive: true })
        tree.value.addEventListener('transitionend', afterMovement)
      }
    }
    resize?.observe(list)
    return () => {
      resize?.unobserve(list)
      lists.delete(list)
    }
  }

  // Swapping Projects and Recents, sorting or moving a project can shift a
  // list without resizing anything. Row-only scrolling does not update the tree.
  onUpdated(measure)
  onBeforeUnmount(() => {
    if (pendingFrame !== undefined) cancelAnimationFrame(pendingFrame)
    resize?.disconnect()
    viewport?.removeEventListener('scroll', measure)
    tree.value?.removeEventListener('transitionend', afterMovement)
  })
  return { tree, observeList }
}
