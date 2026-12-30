import { describe, expect, it } from 'vitest'
import { buildAppContextMenuItems, formatContextQuote } from './appContextMenu'

describe('app context actions', () => {
  const translate = (key: string) => key

  it('keeps conversation actions bound to a current thread', () => {
    const home = buildAppContextMenuItems({ currentThreadId: '', sidebarCollapsed: true, canExport: true, canRename: true }, translate, 'linux')
    expect(home.map(item => item.id)).toEqual(['app-new-chat', 'app-search', 'app-toggle-sidebar', 'app-settings'])
    expect(home.find(item => item.id === 'app-toggle-sidebar')?.label).toBe('Show sidebar')
    const thread = buildAppContextMenuItems({ currentThreadId: 'thread-a', sidebarCollapsed: false, canExport: true, canRename: true }, translate, 'mac')
    expect(thread.slice(0, 4).map(item => item.id)).toEqual(['app-copy-conversation-link', 'app-copy-conversation-markdown', 'app-rename-conversation', 'app-export-conversation'])
    expect(thread.find(item => item.id === 'app-new-chat')?.dividerBefore).toBe(true)
    expect(thread.find(item => item.id === 'app-search')?.shortcut).toBe('⌘ + K')
    expect(thread.find(item => item.id === 'app-search')?.shortcutKeys).toEqual({ key: 'k', meta: true })
    expect(thread.find(item => item.id === 'app-toggle-sidebar')?.label).toBe('Hide sidebar')
  })

  it('omits actions without their current capabilities', () => {
    const items = buildAppContextMenuItems({ currentThreadId: 'thread-a', sidebarCollapsed: false, canExport: false, canRename: false }, translate, 'linux')
    expect(items.some(item => item.id === 'app-rename-conversation' || item.id === 'app-export-conversation')).toBe(false)
    expect(items.every(item => !item.disabled)).toBe(true)
  })

  it('offers actions that apply to the blank sidebar surface', () => {
    const items = buildAppContextMenuItems({ surface: 'sidebar', currentThreadId: '', sidebarCollapsed: false, canExport: false, canRename: false }, translate, 'linux')
    expect(items.map(item => item.id)).toEqual([
      'app-new-chat', 'app-add-project', 'app-search', 'app-toggle-activity-view', 'app-toggle-sidebar', 'app-settings',
    ])
    expect(items.find(item => item.id === 'app-search')?.shortcutKeys).toEqual({ key: 'k', ctrl: true })
  })

  it('gives the Settings dialog useful background actions after global override', () => {
    const items = buildAppContextMenuItems({ surface: 'settings', currentThreadId: '', sidebarCollapsed: false, canExport: false, canRename: false }, translate, 'linux')
    expect(items.map(item => item.id)).toEqual(['app-search-settings', 'app-close-settings'])
  })

})

describe('quoted draft context', () => {
  it('quotes each public line and preserves paragraphs across line endings', () => {
    expect(formatContextQuote('  First line\r\nSecond line\r\n\r\nLast line  ')).toBe('> First line\n> Second line\n>\n> Last line\n\n')
  })

  it('does not append empty quoted content', () => {
    expect(formatContextQuote(' \r\n \t')).toBe('')
  })
})
