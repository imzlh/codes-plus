import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRenderer, defineComponent, h, nextTick, shallowRef } from 'vue'
import { centeredEntryScrollTarget, useConversationScroll } from './useConversationScroll'
import { readReadingPosition, saveReadingPosition } from './threadReadingPosition'

function listElement({
  scrollTop,
  scrollHeight,
  clientHeight = 600,
  clientTop = 2,
  top = 100,
}: {
  scrollTop: number
  scrollHeight: number
  clientHeight?: number
  clientTop?: number
  top?: number
}): HTMLElement {
  return {
    scrollTop,
    scrollHeight,
    clientHeight,
    clientTop,
    getBoundingClientRect: () => ({ top }) as DOMRect,
  } as HTMLElement
}

function rowElement(top: number, height: number): HTMLElement {
  return { getBoundingClientRect: () => ({ top, height }) as DOMRect } as HTMLElement
}

describe('centeredEntryScrollTarget', () => {
  it('centers the row in the scroll container client area, including its border', () => {
    const list = listElement({ scrollTop: 400, scrollHeight: 1600 })
    const row = rowElement(250, 100)

    const target = centeredEntryScrollTarget(list, row)

    expect(target).toBe(298)
    const viewportCenter = 100 + 2 + 600 / 2
    const rowCenterAfterScroll = 250 + 100 / 2 + (400 - target)
    expect(rowCenterAfterScroll).toBe(viewportCenter)
  })

  it('clamps a row above the transcript to the start', () => {
    const list = listElement({ scrollTop: 100, scrollHeight: 1200 })

    expect(centeredEntryScrollTarget(list, rowElement(80, 100))).toBe(0)
  })

  it('clamps a row below the transcript to the end', () => {
    const list = listElement({ scrollTop: 500, scrollHeight: 1200 })

    expect(centeredEntryScrollTarget(list, rowElement(650, 100))).toBe(600)
  })

  it('does not return a negative target when the transcript has no overflow', () => {
    const list = listElement({ scrollTop: 0, scrollHeight: 500 })

    expect(centeredEntryScrollTarget(list, rowElement(300, 100))).toBe(0)
  })
})

type HostNode = { children: HostNode[]; parent: HostNode | null }
const hostNode = (): HostNode => ({ children: [], parent: null })
const renderer = createRenderer<HostNode, HostNode>({
  patchProp() {},
  insert(child, parent) { child.parent = parent; parent.children.push(child) },
  remove(child) {
    const siblings = child.parent?.children
    if (siblings) siblings.splice(siblings.indexOf(child), 1)
  },
  createElement: hostNode,
  createText: hostNode,
  createComment: hostNode,
  setText() {},
  setElementText() {},
  parentNode: node => node.parent,
  nextSibling: () => null,
})

afterEach(() => vi.unstubAllGlobals())

async function mountReadingSurface(id: string, readOnly = true) {
  vi.stubGlobal('document', { activeElement: null })
  const list = Object.assign(listElement({ scrollTop: 0, scrollHeight: 2400 }), { querySelectorAll: () => [] })
  let scroll!: ReturnType<typeof useConversationScroll>
  const app = renderer.createApp(defineComponent({
    setup() {
      scroll = useConversationScroll({ activeThreadId: id, readOnly, isLoading: false, liveOverlay: null },
        shallowRef(list), shallowRef([]), () => '', () => {})
      return () => h('div')
    },
  }))
  app.mount(hostNode())
  await nextTick()
  return { list, scroll, unmount: () => app.unmount() }
}

describe('conversation reading bookmarks during dialog teardown', () => {
  it('keeps following when shorter completed output clamps the transcript to its new end', async () => {
    const { list, scroll, unmount } = await mountReadingSurface('completed-output-clamp')
    expect(scroll.autoFollowOutput.value).toBe(true)
    expect(list.scrollTop).toBe(1800)
    Object.assign(list, { scrollHeight: 2220, scrollTop: 1620 })
    scroll.onConversationScroll()
    expect(scroll.autoFollowOutput.value).toBe(true)
    expect(scroll.showJumpToLatestButton.value).toBe(false)
    unmount()
  })

  it('still detaches upward reading and never resumes it merely because output shrank', async () => {
    const { list, scroll, unmount } = await mountReadingSurface('detached-output-clamp')
    list.scrollTop = 900
    scroll.onConversationScroll()
    expect(scroll.autoFollowOutput.value).toBe(false)
    Object.assign(list, { scrollHeight: 1300, scrollTop: 700 })
    scroll.onConversationScroll()
    expect(scroll.autoFollowOutput.value).toBe(false)
    unmount()
  })

  it('keeps the visible capture when descendant unmount runs after native close hides layout', async () => {
    const id = 'agent-close-bookmark'
    const key = JSON.stringify([true, id])
    saveReadingPosition(key, null)
    const { list, scroll, unmount } = await mountReadingSurface(id)
    list.scrollTop = 900
    scroll.onConversationScroll()
    scroll.rememberReadingPosition()
    expect(readReadingPosition(key)?.scrollTop).toBe(900)

    Object.assign(list, { scrollTop: 0, clientHeight: 0 })
    unmount()
    expect(readReadingPosition(key)?.scrollTop).toBe(900)
    saveReadingPosition(key, null)
  })

  it('clears an older detached bookmark when the visible reader resumes following', async () => {
    const id = 'agent-following-bookmark'
    const key = JSON.stringify([true, id])
    saveReadingPosition(key, null)
    const { list, scroll, unmount } = await mountReadingSurface(id)
    list.scrollTop = 900
    scroll.onConversationScroll()
    scroll.rememberReadingPosition()
    expect(readReadingPosition(key)?.scrollTop).toBe(900)

    list.scrollTop = list.scrollHeight - list.clientHeight
    scroll.onConversationScroll()
    scroll.rememberReadingPosition()
    expect(readReadingPosition(key)).toBeUndefined()
    Object.assign(list, { scrollTop: 0, clientHeight: 0 })
    unmount()
    expect(readReadingPosition(key)).toBeUndefined()
  })
})
