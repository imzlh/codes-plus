import { describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'

vi.mock('../common/ContextActionMenu.vue', () => ({
  default: (props: { items: readonly { id: string; label: string; disabled?: boolean }[] }) => h('div', props.items.map(item => h('button', { 'data-action': item.id, disabled: item.disabled }, item.label))),
}))

import SidebarProjectMenu from './SidebarProjectMenu.vue'

describe('SidebarProjectMenu', () => {
  it('offers project-specific creation and directory actions with accurate file browser wording', async () => {
    const html = await renderToString(h(SidebarProjectMenu, {
      anchor: { x: 0, y: 0, target: { closest: () => null } as unknown as HTMLElement },
      pinned: false,
      archiveDisabled: false,
      pathAvailable: true,
    }))

    expect(html).toContain('data-action="new-thread">New thread')
    expect(html).toContain('data-action="open">Browse files')
    expect(html).toContain('data-action="copy-path">Copy project path')
    expect(html).not.toContain('Open in file manager')
  })

  it('disables directory-dependent operations when the project directory is unavailable', async () => {
    const html = await renderToString(h(SidebarProjectMenu, {
      anchor: { x: 0, y: 0, target: { closest: () => null } as unknown as HTMLElement },
      pinned: false,
      archiveDisabled: true,
      pathAvailable: false,
    }))

    expect(html).toContain('data-action="open" disabled')
    expect(html).toContain('data-action="copy-path" disabled')
    expect(html).toContain('data-action="archive" disabled')
    expect(html).toContain('data-action="new-thread">')
  })

  it('exposes the desktop collapse-all-projects action', async () => {
    const html = await renderToString(h(SidebarProjectMenu, {
      anchor: { x: 0, y: 0, target: { closest: () => null } as unknown as HTMLElement },
      pinned: false,
      archiveDisabled: false,
    }))

    expect(html).toContain('data-action="collapse-all-projects"')
    expect(html).toContain('Collapse all projects')
  })
})
