import { describe, expect, it } from 'vitest'
import { findSlashCommands, isSlashCommandAvailable, normalizeSlashRegistry, removeSlashCommandToken, resolveSlashCommand, slashQuery, slashTokenAtCaret } from './slashCommands'

describe('composer slash commands', () => {
  it('only activates for a single slash token', () => {
    expect(slashQuery('/re')).toBe('re')
    expect(slashQuery('  /plan')).toBe('plan')
    expect(slashQuery('/plan now')).toBeNull()
    expect(slashQuery('hello')).toBeNull()
  })

  it('filters commands by prefix and resolves exact entries', () => {
    expect(findSlashCommands('/co').map((item) => item.id)).toEqual(['compact'])
    expect(resolveSlashCommand('/compact')?.id).toBe('compact')
    expect(resolveSlashCommand('/review')?.id).toBe('review')
    expect(resolveSlashCommand(' /PLAN ')?.id).toBe('plan')
    expect(resolveSlashCommand('/missing')).toBeNull()
  })

  it('keeps copy discoverable after narrowing the prefix or when compact is unavailable', () => {
    for (const query of ['/cop', '/copy', '/cpy']) {
      expect(findSlashCommands(query)[0]?.id).toBe('copy')
    }
    expect(resolveSlashCommand('/copy')?.id).toBe('copy')
    expect(findSlashCommands('/').map(item => item.id)).toContain('copy')
    for (const context of [{ isTurnInProgress: true }, { hasDraft: true }]) {
      expect(findSlashCommands('/co', { hasActiveThread: true, ...context }).map(item => item.id)).toEqual(['copy'])
    }
    expect(findSlashCommands('/co', { hasActiveThread: false })).toEqual([])
  })

  it('offers navigation and desktop utility commands in the composer', () => {
    expect(findSlashCommands('/s').map((item) => item.id)).toEqual(expect.arrayContaining(['settings', 'skills', 'standard', 'sketch', 'status']))
    expect(resolveSlashCommand('/mcp')?.id).toBe('mcp')
    expect(resolveSlashCommand('/automations')?.id).toBe('automations')
    expect(resolveSlashCommand('/new')?.id).toBe('new')
  })

  it('hides and rejects conversation-only commands on the home composer', () => {
    const home = { hasActiveThread: false }
    const thread = { hasActiveThread: true }
    const homeIds = findSlashCommands('/', home).map((item) => item.id)
    for (const id of ['review', 'compact', 'undo', 'redo', 'copy', 'export', 'rename', 'fork', 'archive', 'delete'] as const) {
      const command = resolveSlashCommand('/' + id)!
      expect(homeIds).not.toContain(id)
      expect(isSlashCommandAvailable(command, home)).toBe(false)
      expect(isSlashCommandAvailable(command, thread)).toBe(true)
    }
    expect(findSlashCommands('/re', home).map(item => item.id)).toEqual(['reasoning'])
  })

  it('opens the goal editor on home, idle and running threads and resolves inline objectives', () => {
    for (const context of [{ hasActiveThread: false }, { hasActiveThread: true }, { hasActiveThread: true, isTurnInProgress: true }]) {
      expect(findSlashCommands('/goa', context)[0]?.id).toBe('goal')
      expect(isSlashCommandAvailable(resolveSlashCommand('/goal')!, context)).toBe(true)
    }
    expect(resolveSlashCommand(' /goal  ')?.goalObjective).toBeUndefined()
    expect(resolveSlashCommand('/goal 继续推进开发')).toMatchObject({ id: 'goal', goalObjective: '继续推进开发' })
    expect(resolveSlashCommand('  /GOAL\n　第一步\n  检查 /plan 和 @菜单  ')).toMatchObject({
      id: 'goal', goalObjective: '第一步\n  检查 /plan 和 @菜单',
    })
    expect(resolveSlashCommand('/goal\t新目标')?.goalObjective).toBe('新目标')
  })

  it('leaves paths, conversation text, other commands and goal-like prefixes alone', () => {
    for (const value of ['/goalX test', '/goal.1', '/goal中文', '/goal/task', 'explain /goal test', '/plan text']) {
      expect(resolveSlashCommand(value)).toBeNull()
    }
  })

  it('extracts the inline token at a collapsed caret without treating paths and URLs as commands', () => {
    expect(slashTokenAtCaret('检查 /模型 一下', 6)).toEqual({ token: '/模型', from: 3, to: 6 })
    for (const text of ['/usr/local', 'https://example.com', 'text/plan', 'one / two']) {
      expect(slashTokenAtCaret(text, text.length)).toBeNull()
    }
    expect(slashTokenAtCaret('/plan', 1, 5)).toBeNull()
    expect(slashTokenAtCaret('/plan', 2)).toBeNull()
  })

  it('ranks exact commands before fuzzy local title and alias matches', () => {
    const registry = [{ id: 'reasoning', name: '/reasoning', label: '推理强度', description: '', aliases: ['effort'] }]
    for (const query of ['/强度', '/eff', '/rsn']) {
      expect(findSlashCommands(query, { hasActiveThread: true }, registry)[0].id).toBe('reasoning')
    }
    expect(findSlashCommands('/persist')[0].id).toBe('persistent')
    expect(findSlashCommands('/prompt')[0].id).toBe('prompt')
  })

  it('keeps unavailable model actions and empty-draft actions out of contextual results', () => {
    const context = { hasActiveThread: true, hasDraft: true, hasReasoningChoice: false, supportsFast: false, supportsPersistent: false }
    const ids = findSlashCommands('/', context).map(item => item.id)
    expect(ids).toContain('model')
    expect(ids).toContain('plan')
    for (const id of ['fast', 'standard', 'persistent', 'reasoning', 'archive', 'delete', 'rename']) {
      expect(ids).not.toContain(id)
    }
    expect(isSlashCommandAvailable(resolveSlashCommand('/compact')!, { hasActiveThread: true, isTurnInProgress: true })).toBe(false)
  })

  it('removes only the slash token and preserves the remaining draft', () => {
    expect(removeSlashCommandToken('/prompt')).toBe('')
    expect(removeSlashCommandToken('/prompt keep this')).toBe('keep this')
    expect(removeSlashCommandToken('  /plan  ')).toBe('')
  })

  it('normalizes injected registry commands like the official picker', () => {
    const registry = normalizeSlashRegistry([
      { id: 'custom-z', name: '/zeta', label: '/zeta', description: 'Z', group: 'Tools' },
      { id: 'custom-disabled', name: '/hidden', label: '/hidden', description: 'Hidden', enabled: false },
      { id: 'custom-dollar', name: '/dollar', label: '/dollar', description: 'Dollar', triggers: ['$'] },
    ], [
      { id: 'custom-a', name: '/alpha', label: '/alpha', description: 'A', group: 'Tools', searchAliases: ['a'] },
      { id: 'custom-z', name: '/duplicate', label: '/duplicate', description: 'ignored' },
    ])

    expect(registry.map((command) => command.id)).toEqual(['custom-a', 'custom-z'])
    expect(registry[0]?.searchAliases).toEqual(['a'])
  })

  it('filters injected commands by registry trigger and exact resolution uses that registry', () => {
    const registry = [
      { id: 'custom', name: '/custom', label: '/custom', description: 'Custom', triggers: ['/'] },
      { id: 'dollar', name: '$custom', label: '$custom', description: 'Dollar', triggers: ['$'] },
    ]
    expect(findSlashCommands('/', { hasActiveThread: true }, registry).map((command) => command.id)).toEqual(['custom'])
    expect(resolveSlashCommand('/custom', registry)?.id).toBe('custom')
    expect(resolveSlashCommand('$custom', registry)).toBeNull()
  })
})
