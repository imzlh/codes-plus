import { describe, expect, it } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import ComposerSlashMenu from './ComposerSlashMenu.vue'

const commands = [
  { id: 'model', name: '/model', label: 'Model', description: '', group: undefined },
  { id: 'reasoning', name: '/reasoning', label: 'Reasoning', description: '', group: undefined },
  { id: 'persistent', name: '/persistent', label: 'Persistent', description: '', group: undefined },
  { id: 'prompt', name: '/prompt', label: 'Prompt', description: '', group: undefined },
  { id: 'goal', name: '/goal', label: 'Goal', description: 'Set a goal', group: undefined },
]

describe('ComposerSlashMenu submenus', () => {
  it('keeps the parent command list mounted while a child picker is open', async () => {
    const html = await renderToString(h(ComposerSlashMenu, {
      anchor: null,
      commands,
      query: '',
      contextUsedPercent: 64,
      showPersistentModels: true,
      highlighted: 0,
      openSubmenuId: 'model',
      submenuId: 'model-picker',
    }))

    expect(html).toContain('role="listbox"')
    expect(html).toContain('data-command="model"')
    expect(html).toContain('data-command="reasoning"')
    expect(html).toContain('data-command="persistent"')
    expect(html).toContain('data-command="goal"')
    expect(html).toMatch(/data-command="model"[^>]*aria-haspopup="dialog"[^>]*aria-expanded="true"[^>]*aria-controls="model-picker"/)
  })

  it('exposes a right-opening submenu only on commands with a secondary choice', async () => {
    const html = await renderToString(h(ComposerSlashMenu, {
      anchor: null,
      commands,
      query: '',
      showPersistentModels: true,
      highlighted: -1,
    }))

    expect(html.match(/aria-haspopup="dialog"/g)).toHaveLength(4)
    expect(html).toContain('class="slash-chevron"')
    expect(html).toContain('data-command="goal"')
  })
})
