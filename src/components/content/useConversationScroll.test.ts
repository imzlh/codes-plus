import { describe, expect, it } from 'vitest'
import { centeredEntryScrollTarget } from './useConversationScroll'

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
