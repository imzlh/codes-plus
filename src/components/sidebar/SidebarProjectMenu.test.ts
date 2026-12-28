import { describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'

vi.mock('../common/ContextActionMenu.vue', () => ({
  default: (props: { items: readonly { id: string; label: string }[] }) => h('div', props.items.map(item => h('button', { 'data-action': item.id }, item.label))),
}))

import SidebarProjectMenu from './SidebarProjectMenu.vue'

describe('SidebarProjectMenu', () => {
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
