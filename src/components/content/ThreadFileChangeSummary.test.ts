import { describe, expect, it } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import ThreadFileChangeSummary from './ThreadFileChangeSummary.vue'

const summary = {
  changes: [{
    path: 'src/App.vue',
    operation: 'update' as const,
    movedToPath: null,
    diff: '-old\n+new',
    addedLineCount: 1,
    removedLineCount: 1,
  }],
  sourceMessageIds: ['diff'],
  source: 'metadata' as const,
  turnId: 'turn-1',
}

describe('ThreadFileChangeSummary undo/reapply action', () => {
  it('offers Reapply after the turn has been undone', async () => {
    const html = await renderToString(h(ThreadFileChangeSummary, {
      summary,
      undone: true,
    }))

    expect(html).toContain('>Reapply<')
    expect(html).not.toContain('>Undo<')
  })

  it('disables the action while undo or reapply is pending', async () => {
    const html = await renderToString(h(ThreadFileChangeSummary, {
      summary,
      undone: true,
      reapplyPending: true,
    }))

    expect(html).toMatch(/class="file-change-undo"[^>]*disabled/)
    expect(html).toContain('>Reapplying…<')
  })
})
