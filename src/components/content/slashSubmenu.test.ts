import { describe, expect, it } from 'vitest'
import { removeSlashSubmenuToken, slashPickerKeyAction, slashSubmenuFor, slashSubmenuKeyAction } from './slashSubmenu'

describe('composer slash submenus', () => {
  it('opens model and reasoning pickers beside their slash commands', () => {
    expect(slashSubmenuFor('model')).toEqual({ view: 'models', persistentOnly: false })
    expect(slashSubmenuFor('reasoning')).toEqual({ view: 'reasoning', persistentOnly: false })
    expect(slashSubmenuFor('prompt')).toEqual({ view: 'prompts', persistentOnly: false })
  })

  it('opens Persistent model choices only when a compatible alternate is available', () => {
    expect(slashSubmenuFor('persistent')).toBeNull()
    expect(slashSubmenuFor('persistent', true)).toEqual({ view: 'models', persistentOnly: true })
  })

  it('maps pointer and keyboard activation to the same submenu behavior', () => {
    expect(slashSubmenuKeyAction('ArrowRight', true)).toBe('open')
    expect(slashSubmenuKeyAction('Enter', true)).toBe('open')
    expect(slashSubmenuKeyAction(' ', true)).toBe('open')
    expect(slashSubmenuKeyAction('Enter', false)).toBe('select')
    expect(slashSubmenuKeyAction('Escape', false)).toBe('dismiss')
    expect(slashSubmenuKeyAction('ArrowLeft', false)).toBe('return-to-editor')
    expect(slashSubmenuKeyAction('ArrowRight', false)).toBe('none')
  })

  it('removes only the command token after choosing a submenu item', () => {
    expect(removeSlashSubmenuToken('/model', { token: '/model', from: 0, to: 6 }))
      .toEqual({ text: '', caret: 0, consumed: true })
    expect(removeSlashSubmenuToken('please /model then explain', { token: '/model', from: 7, to: 13 }))
      .toEqual({ text: 'please then explain', caret: 7, consumed: true })
    expect(removeSlashSubmenuToken('please /prompt now', { token: '/prompt', from: 7, to: 14 }, 'try this'))
      .toEqual({ text: 'please try this now', caret: 15, consumed: true })
    expect(removeSlashSubmenuToken('/model now', { token: '/model', from: 0, to: 6 }))
      .toEqual({ text: 'now', caret: 0, consumed: true })
    expect(removeSlashSubmenuToken('\n/model now', { token: '/model', from: 1, to: 7 }))
      .toEqual({ text: '\n now', caret: 1, consumed: true })
    expect(removeSlashSubmenuToken('before /model\n', { token: '/model', from: 7, to: 13 }))
      .toEqual({ text: 'before \n', caret: 7, consumed: true })
    expect(removeSlashSubmenuToken('/reasoning', { token: '/model', from: 0, to: 6 }))
      .toEqual({ text: '/reasoning', caret: 10, consumed: false })
  })

  it('routes child picker keys back to the parent without consuming search arrows', () => {
    expect(slashPickerKeyAction('Escape', true, 'models', true)).toBe('clear-search')
    expect(slashPickerKeyAction('Escape', true, 'models', false)).toBe('return-to-parent')
    expect(slashPickerKeyAction('ArrowLeft', false, 'models', false)).toBe('return-to-parent')
    expect(slashPickerKeyAction('ArrowLeft', false, 'reasoning', false)).toBe('return-to-parent')
    expect(slashPickerKeyAction('ArrowRight', false, 'reasoning', false)).toBe('switch-to-models')
    expect(slashPickerKeyAction('ArrowRight', true, 'reasoning', false)).toBe('none')
    expect(slashPickerKeyAction('ArrowLeft', true, 'models', false)).toBe('none')
  })
})
