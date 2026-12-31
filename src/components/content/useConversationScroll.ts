import { computed, nextTick, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import { captureReadingPosition, readReadingPosition, restoreReadingPosition, saveReadingPosition } from './threadReadingPosition'
import {
  CONVERSATION_HISTORY_LOAD_DELAY_MS,
  shouldRequestEarlierHistory,
  conversationScrollProximity,
} from './conversationScrollIntent'
import type { ConversationEntry } from './threadWorkedGrouping'
import { transcriptItemKey } from '../../utils/turnActivity'

const WINDOW = 50
const PAGE = 30
const AT_BOTTOM = 10

interface ScrollProps {
  activeThreadId: string
  readOnly?: boolean
  writerLocked?: boolean
  isLoading: boolean
  hasMorePersistedAbove?: boolean
  isLoadingPersistedAbove?: boolean
  loadEarlierMessages?: (id: string) => Promise<void>
  turnRunning?: boolean
  liveOverlay: unknown
}

function bottom(list: HTMLElement): number {
  return list.scrollHeight - list.clientHeight
}

/** Return the clamped scroll position that centers a row in the transcript's client area. */
export function centeredEntryScrollTarget(list: HTMLElement, row: HTMLElement): number {
  const listRect = list.getBoundingClientRect()
  const rowRect = row.getBoundingClientRect()
  const viewportCenter = listRect.top + list.clientTop + list.clientHeight / 2
  const rowCenter = rowRect.top + rowRect.height / 2
  const end = Math.max(0, bottom(list))
  return Math.max(0, Math.min(end, list.scrollTop + rowCenter - viewportCenter))
}

// A gesture in a command, tool result or editor belongs to that nested pane
// until the browser can chain it to the transcript.
function consumedByChild(event: Event, list: HTMLElement, delta: number): boolean {
  for (const el of event.composedPath()) {
    if (el === list) break
    if (!(el instanceof HTMLElement)) continue
    const style = getComputedStyle(el)
    if (!/^(auto|scroll|overlay)$/.test(style.overflowY)) continue
    if (style.overscrollBehaviorY !== 'auto' || (delta < 0 ? el.scrollTop > 0 : el.scrollTop < bottom(el) - 1)) return true
  }
  return false
}

export function useConversationScroll(
  props: ScrollProps,
  container: Ref<HTMLElement | null>,
  transcript: Ref<ConversationEntry[]>,
  entryKey: (entry: ConversationEntry) => string,
  preserveFocus: (list: HTMLElement, threadId: string) => void,
) {
  // A locked main thread still belongs to the same reading surface. Only
  // the independent, read-only agent panel needs its own bookmark.
  const viewKey = computed(() => props.activeThreadId
    ? JSON.stringify([!!props.readOnly && !props.writerLocked, props.activeThreadId]) : '')
  const autoFollowOutput = ref(true)
  const nearBottomOutput = ref(true)
  const showJumpToLatestButton = ref(false)
  const isLoadingMore = ref(false)
  const historyFailed = ref(false)
  const renderWindowStart = ref(0)
  const hasMoreAbove = computed(() => renderWindowStart.value > 0 || !!props.hasMorePersistedAbove)
  let lastTop = 0
  let lastGap = 0
  let disclosurePausedFollow = false
  let animation = 0
  let interaction = 0
  let loadRevision = 0
  let topLoadTimer: ReturnType<typeof setTimeout> | undefined
  let layoutAnchorRevision: number | undefined
  let touch: Touch | undefined

  function interrupt(): void {
    interaction++
    if (animation) cancelAnimationFrame(animation)
    animation = 0
    if (topLoadTimer !== undefined) {
      clearTimeout(topLoadTimer)
      topLoadTimer = undefined
    }
  }

  function scheduleLoadMoreAbove(list: HTMLElement): void {
    if (!shouldRequestEarlierHistory(list.scrollTop, hasMoreAbove.value)
      || isLoadingMore.value || props.isLoadingPersistedAbove || topLoadTimer !== undefined) return
    const revision = interaction
    topLoadTimer = setTimeout(() => {
      topLoadTimer = undefined
      if (list !== container.value || revision !== interaction || props.isLoading || !hasMoreAbove.value) return
      void loadMoreAbove()
    }, CONVERSATION_HISTORY_LOAD_DELAY_MS)
  }

  function pauseFollowing(): void {
    interrupt()
    autoFollowOutput.value = false
    nearBottomOutput.value = false
    disclosurePausedFollow = false
  }

  function pauseForDisclosure(): void {
    const wasFollowing = autoFollowOutput.value || disclosurePausedFollow
    pauseFollowing()
    disclosurePausedFollow = wasFollowing
  }

  function recordPosition(list: HTMLElement): void {
    lastTop = list.scrollTop
    lastGap = bottom(list) - lastTop
    nearBottomOutput.value = conversationScrollProximity(lastGap).nearBottom
    showJumpToLatestButton.value = !conversationScrollProximity(lastGap).nearBottom
  }

  function pinToBottom(list: HTMLElement): void {
    const end = bottom(list)
    if (list.scrollTop !== end) list.scrollTop = end
    lastTop = list.scrollTop
    lastGap = 0
    nearBottomOutput.value = true
    showJumpToLatestButton.value = false
  }

  function onConversationScroll(): void {
    const list = container.value
    if (!list || props.isLoading || Math.abs(list.scrollTop - lastTop) < 1) return
    if (layoutAnchorRevision === interaction) {
      // Virtual history revealed above; accept browser anchoring while the
      // intended prompt target is being mounted, unless a user gesture won.
      recordPosition(list)
      return
    }
    // Actual movement is authoritative, including native Tab/focus scrolling,
    // selecting text and dragging an overlay scrollbar. A wheel event over an
    // empty list, on its own, must never stop the next answer following.
    const upward = list.scrollTop < lastTop
    // A shorter output page can reduce the scroll range and clamp a pinned
    // transcript upward before ResizeObserver runs. At the new exact end,
    // that clamp preserves following; an already detached reader stays so.
    const clampedAtEnd = autoFollowOutput.value && upward && bottom(list) < lastTop
      && Math.abs(bottom(list) - list.scrollTop) < 1
    interrupt()
    disclosurePausedFollow = false
    recordPosition(list)
    autoFollowOutput.value = clampedAtEnd || (!upward && conversationScrollProximity(lastGap).pinnedToBottom)
    if (upward && !autoFollowOutput.value) scheduleLoadMoreAbove(list)
  }

  function onGesture(event: Event, delta: number): void {
    const list = container.value
    if (!list || event.defaultPrevented || !delta || consumedByChild(event, list, delta)) return
    // A real away gesture owns the next layout, even before the browser
    // dispatches scroll. Gestures over a short list cannot move a reader
    // away and must not detach the first answer from its initial bottom.
    if (delta < 0 && list.scrollTop > 0 && bottom(list) > 0) pauseFollowing()
    else interrupt()
    if (delta < 0) scheduleLoadMoreAbove(list)
    if (delta > 0) {
      const proximity = conversationScrollProximity(bottom(list) - list.scrollTop)
      nearBottomOutput.value = proximity.nearBottom
      if (proximity.pinnedToBottom) {
        autoFollowOutput.value = true
        disclosurePausedFollow = false
      }
    }
  }

  function onConversationWheel(event: WheelEvent): void {
    if (!event.ctrlKey && !event.shiftKey && Math.abs(event.deltaY) > Math.abs(event.deltaX)) onGesture(event, event.deltaY)
  }

  function onConversationTouchStart(event: TouchEvent): void {
    touch = event.touches.length === 1 ? event.touches[0] : undefined
  }

  function onConversationTouchMove(event: TouchEvent): void {
    if (!touch || event.touches.length !== 1) return
    const point = event.touches[0]
    const dy = touch.clientY - point.clientY
    const dx = touch.clientX - point.clientX
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return
    touch = undefined
    if (Math.abs(dy) > Math.abs(dx)) onGesture(event, dy)
  }

  function onConversationKeydown(event: KeyboardEvent): void {
    const target = event.target
    if (event.key === 'Tab') { interrupt(); return }
    if (event.defaultPrevented || event.repeat || event.altKey || !(target instanceof HTMLElement)
      || target.isContentEditable || target.closest('textarea, input, select')
      || (event.key === ' ' && target.closest('button, summary'))) return
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) onGesture(event, -1)
    else if (['ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) onGesture(event, 1)
  }

  function onConversationPointerDown(event: PointerEvent): void {
    if (event.pointerType !== 'touch') interrupt()
  }

  // Jump requests from other controls, a running turn, or reduced motion
  // are immediate. The virtual window omits rows above, never below us.
  function moveTo(list: HTMLElement, target: number, animate: boolean, follow: boolean): void {
    interrupt()
    const distance = target - list.scrollTop
    const settle = () => {
      animation = 0
      autoFollowOutput.value = follow
      if (follow) pinToBottom(list)
      else {
        list.scrollTop = target
        recordPosition(list)
      }
    }
    if (!animate || Math.abs(distance) <= 24 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      settle()
      return
    }
    const start = performance.now()
    const tick = (now: number) => {
      const remaining = distance * Math.max(0, 1 - (now - start) / 260) ** 3
      if (Math.abs(remaining) <= 24) return settle()
      list.scrollTop = target - remaining
      recordPosition(list)
      animation = requestAnimationFrame(tick)
    }
    animation = requestAnimationFrame(tick)
  }

  function jumpToLatest(event?: MouseEvent): void {
    const list = container.value
    if (!list) return
    moveTo(list, bottom(list), !!event && !props.turnRunning && !props.liveOverlay, true)
  }

  async function jumpToEntry(index: number, instant = false): Promise<void> {
    const list = container.value
    const entry = transcript.value[index]
    if (!list || !entry) return
    pauseFollowing()
    const revision = interaction
    const key = entryKey(entry)
    if (index < renderWindowStart.value) {
      layoutAnchorRevision = revision
      renderWindowStart.value = Math.max(0, index - PAGE)
      instant = true
      await nextTick()
    }
    if (layoutAnchorRevision === revision) layoutAnchorRevision = undefined
    if (list !== container.value || interaction !== revision) return
    const row = list.querySelector<HTMLElement>('[data-entry-key="' + CSS.escape(key) + '"]')
    if (!row) return
    const target = centeredEntryScrollTarget(list, row)
    const distance = target - list.scrollTop
    const end = bottom(list)
    moveTo(list, target, !instant && Math.abs(distance) < list.clientHeight, end - target <= AT_BOTTOM)
  }

  // The sender only runs this callback after a successful local submission.
  // Never move a reader who is well up the page or moved while awaiting RPC.
  function prepareForSubmit(): () => void {
    const list = container.value
    if (!list || autoFollowOutput.value || bottom(list) - list.scrollTop > 300) return () => {}
    const revision = interaction
    const prompts = '[data-entry-key][data-role="user"]'
    const previous = Array.from(list.querySelectorAll(prompts)).at(-1)
    return () => void nextTick(() => {
      if (revision !== interaction || list !== container.value || autoFollowOutput.value) return
      const prompt = Array.from(list.querySelectorAll(prompts)).at(-1)
      if (!prompt || prompt === previous) return
      const delta = prompt.getBoundingClientRect().top - list.getBoundingClientRect().top
      const end = bottom(list)
      const target = Math.min(end, list.scrollTop + Math.max(0, delta))
      moveTo(list, target, false, end - target <= AT_BOTTOM)
    })
  }

  // Capture the visible row immediately before the DOM changes, not when
  // the request starts: the user and the live tail can both move in between.
  function keepReading(list: HTMLElement): void {
    const position = captureReadingPosition(list, renderWindowStart.value)
    const revision = interaction
    layoutAnchorRevision = revision
    void nextTick(() => {
      if (list === container.value && revision === interaction && !autoFollowOutput.value) {
        restoreReadingPosition(list, position)
        recordPosition(list)
      }
      if (layoutAnchorRevision === revision) layoutAnchorRevision = undefined
    })
  }

  function existingEntryChangeCanMoveReadingPosition(
    list: HTMLElement,
    previous: readonly ConversationEntry[],
    next: readonly ConversationEntry[],
  ): boolean {
    const end = Math.min(previous.length, next.length)
    for (let index = renderWindowStart.value; index < end; index++) {
      const entry = previous[index]
      const updated = next[index]
      if (entry === updated) continue
      const structureChanged = entry.id !== updated.id || entry.streaming !== updated.streaming
        || entry.groups.length !== updated.groups.length
      let contentChanged = entry.worked !== updated.worked || entry.stopped !== updated.stopped
      if (!structureChanged && !contentChanged) {
        contentChanged = entry.groups.some((group, groupIndex) => {
          const nextGroup = updated.groups[groupIndex]
          return group.id !== nextGroup.id || group.messages.length !== nextGroup.messages.length
            || group.messages.some((message, messageIndex) => message !== nextGroup.messages[messageIndex])
        })
      }
      if (!structureChanged && !contentChanged) continue
      const row = list.querySelector<HTMLElement>('[data-entry-key="' + CSS.escape(entryKey(entry)) + '"]')
      if (!row) continue
      return row.getBoundingClientRect().top < list.getBoundingClientRect().bottom
    }
    return false
  }

  async function loadMoreAbove(): Promise<void> {
    const list = container.value
    if (!list || !hasMoreAbove.value || isLoadingMore.value || props.isLoadingPersistedAbove) return
    pauseFollowing()
    const revision = ++loadRevision
    isLoadingMore.value = true
    historyFailed.value = false
    try {
      if (renderWindowStart.value > 0) {
        const position = captureReadingPosition(list, renderWindowStart.value)
        const readingRevision = interaction
        layoutAnchorRevision = readingRevision
        renderWindowStart.value = Math.max(0, renderWindowStart.value - PAGE)
        await nextTick()
        if (list === container.value && revision === loadRevision && readingRevision === interaction && !autoFollowOutput.value) {
          restoreReadingPosition(list, position)
          recordPosition(list)
        }
        if (layoutAnchorRevision === readingRevision) layoutAnchorRevision = undefined
      } else {
        await props.loadEarlierMessages?.(props.activeThreadId)
      }
    } catch {
      // The history reader reports the RPC error. Keep this list and offer retry.
      if (revision === loadRevision) historyFailed.value = true
    } finally {
      if (revision === loadRevision) isLoadingMore.value = false
    }
  }

  function remember(key: string): void {
    const list = container.value
    if (!list || !key || !list.clientHeight) return
    const position = autoFollowOutput.value ? null : captureReadingPosition(list, renderWindowStart.value)
    if (position) position.nearBottom = nearBottomOutput.value
    saveReadingPosition(key, position)
  }

  function rememberReadingPosition(): void {
    remember(viewKey.value)
  }

  function openThread(key: string): void {
    interrupt()
    disclosurePausedFollow = false
    touch = undefined
    loadRevision++
    isLoadingMore.value = false
    historyFailed.value = false
    showJumpToLatestButton.value = false
    const saved = readReadingPosition(key)
    autoFollowOutput.value = !saved
    nearBottomOutput.value = saved ? saved.nearBottom === true : true
    const latest = Math.max(0, transcript.value.length - WINDOW)
    renderWindowStart.value = Math.min(saved?.renderStart ?? latest, latest)
    const revision = interaction
    void nextTick(() => {
      const list = container.value
      if (!list || revision !== interaction || props.isLoading) return
      if (saved) {
        restoreReadingPosition(list, saved)
        recordPosition(list)
      } else pinToBottom(list)
    })
  }

  watch([viewKey, () => props.isLoading, transcript], ([key, loading, rows], [previousKey, wasLoading, previous]) => {
    if (key !== previousKey || loading !== wasLoading) {
      if (wasLoading === false && previousKey) remember(previousKey)
      openThread(key)
      return
    }
    if (loading || !previous) return
    const list = container.value
    if (list) preserveFocus(list, props.activeThreadId)
    const latest = Math.max(0, rows.length - WINDOW)
    const previousTail = previous.at(-1)?.groups.at(-1)?.messages.at(-1)
    const nextTail = rows.at(-1)?.groups.at(-1)?.messages.at(-1)
    const tailItemChanged = !!nextTail && (!previousTail || transcriptItemKey(previousTail) !== transcriptItemKey(nextTail))
    // Reparenting focused tools to Worked can transiently shrink the list
    // before the replacement is inserted. Respect pre-existing movement,
    // but don't mistake that in-patch clamp for a user scrolling upward.
    if (list && (tailItemChanged || rows.length !== previous.length || rows.at(-1)?.id !== previous.at(-1)?.id)) {
      onConversationScroll()
      const revision = interaction
      if (autoFollowOutput.value) void nextTick(() => {
        if (list === container.value && revision === interaction && autoFollowOutput.value) pinToBottom(list)
      })
    }
    // New content is not a scroll request. Only an explicit toward-bottom
    // movement, jump or local submit may resume a detached reader.
    if (autoFollowOutput.value) {
      renderWindowStart.value = latest
    } else {
      if (list && existingEntryChangeCanMoveReadingPosition(list, previous, rows)) keepReading(list)
      renderWindowStart.value = Math.min(renderWindowStart.value, latest)
    }
  }, { immediate: true })

  // Observe the rows themselves: late images, disclosure transitions, code
  // highlighting and composer resizing can all move the end without a delta.
  // There is no continuous rAF lock and no full DOM scan on each token.
  watch(container, (list, _, onCleanup) => {
    if (!list || typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return
    const resize = new ResizeObserver(() => {
      if (container.value !== list) return
      // The browser can apply a wheel/selection scroll before it dispatches
      // the scroll event. A concurrent delta must not pull that reader back.
      if (autoFollowOutput.value && list.scrollTop < lastTop - 1 && bottom(list) - list.scrollTop > AT_BOTTOM) {
        onConversationScroll()
        return
      }
      // Closing an expanded result can put us back at the end without any
      // scrollTop change. Don't stay detached with a hidden jump button.
      if (disclosurePausedFollow && lastGap > AT_BOTTOM && bottom(list) - list.scrollTop <= AT_BOTTOM) {
        autoFollowOutput.value = true
        disclosurePausedFollow = false
      }
      if (autoFollowOutput.value) pinToBottom(list)
      else recordPosition(list)
    })
    const observe = (row: Element) => resize.observe(row, { box: 'border-box' })
    observe(list)
    for (const row of list.children) observe(row)
    const changes = new MutationObserver(records => {
      for (const record of records) {
        for (const row of record.removedNodes) if (row instanceof Element) resize.unobserve(row)
        for (const row of record.addedNodes) if (row instanceof Element) observe(row)
      }
    })
    changes.observe(list, { childList: true })
    onCleanup(() => {
      changes.disconnect()
      resize.disconnect()
    })
  }, { flush: 'post' })

  watch(showJumpToLatestButton, visible => {
    const list = container.value
    const focused = document.activeElement
    if (visible || !list || !focused?.matches('.jump-to-latest-button') || focused.parentElement !== list.parentElement) return
    const messages = list.querySelectorAll<HTMLElement>('.message-body[data-role="assistant"]:not([inert] *)')
    const target = messages[messages.length - 1] ?? list
    if (target !== list) target.tabIndex = -1
    target.focus({ preventScroll: true })
  })

  onBeforeUnmount(() => {
    rememberReadingPosition()
    interrupt()
    loadRevision++
    layoutAnchorRevision = undefined
  })

  return {
    viewKey, autoFollowOutput, renderWindowStart, hasMoreAbove, isLoadingMore, historyFailed, loadMoreAbove,
    showJumpToLatestButton, jumpToLatest, jumpToEntry, prepareForSubmit, pauseForDisclosure, rememberReadingPosition,
    onConversationScroll, onConversationWheel, onConversationTouchStart, onConversationTouchMove,
    onConversationPointerDown, onConversationKeydown,
  }
}
