export type ComposerSlashCommandId =
  | 'plan'
  | 'default'
  | 'review'
  | 'compact'
  | 'fast'
  | 'standard'
  | 'new'
  | 'settings'
  | 'skills'
  | 'mcp'
  | 'automations'
  | 'undo'
  | 'redo'
  | 'copy'
  | 'export'
  | 'prompt'
  | 'goal'
  | 'persistent'
  | 'model'
  | 'reasoning'
  | 'status'
  | 'sketch'
  | 'rename'
  | 'archive'
  | 'delete'
  | 'fork'
  | (string & {})

export type ComposerSlashCommand = {
  id: string
  name: string
  label: string
  description: string
  /** Registry metadata used by the official Codex slash command picker. */
  title?: string
  group?: string
  triggers?: string[]
  searchAliases?: string[]
  fallbackFor?: ComposerSlashCommandId
  enabled?: boolean
  requiresEmptyComposer?: boolean
  aliases?: string[]
  requiresThread?: boolean
  /** Explicit model selection when Persistent isn't available on the current model. */
  modelId?: string
  promptPath?: string
  goalObjective?: string
}

export type ComposerSlashContext = {
  hasActiveThread: boolean
  hasDraft?: boolean
  hasModels?: boolean
  hasReasoningChoice?: boolean
  supportsPersistent?: boolean
  supportsFast?: boolean
  isTurnInProgress?: boolean
}

export const COMPOSER_SLASH_COMMANDS: ComposerSlashCommand[] = [
  { id: 'archive', name: '/archive', label: 'Archive', description: 'Archive the current chat', requiresThread: true, requiresEmptyComposer: true },
  { id: 'fork', name: '/fork', label: 'Branch chat', description: 'Branch this chat in the current workspace', requiresThread: true, requiresEmptyComposer: true, aliases: ['branch'] },
  { id: 'compact', name: '/compact', label: 'Compact', description: "Compact this chat's context", requiresThread: true, requiresEmptyComposer: true },
  { id: 'fast', name: '/fast', label: 'Fast mode', description: 'Turn fast mode on', aliases: ['speed'] },
  { id: 'goal', name: '/goal', label: 'Goal', description: 'Set a goal to keep pursuing.', triggers: ['/', '@'] },
  { id: 'mcp', name: '/mcp', label: 'MCP', description: 'Show MCP server status' },
  { id: 'model', name: '/model', label: 'Model', description: '' },
  { id: 'new', name: '/new', label: 'New chat', description: 'Start a blank chat in the same workspace', requiresEmptyComposer: true },
  { id: 'persistent', name: '/persistent', label: 'Persistent', description: 'Keep working on long-running tasks', aliases: ['persist'] },
  { id: 'delete', name: '/delete', label: 'Permanently delete chat', description: 'Confirm deletion of this chat', requiresThread: true, requiresEmptyComposer: true },
  { id: 'plan', name: '/plan', label: 'Plan mode', description: 'Turn plan mode on', triggers: ['/', '@'], aliases: ['plan-mode'] },
  { id: 'reasoning', name: '/reasoning', label: 'Reasoning', description: '', aliases: ['effort'] },
  { id: 'rename', name: '/rename', label: 'Rename', description: 'Rename the current chat', requiresThread: true, requiresEmptyComposer: true },
  { id: 'review', name: '/review', label: 'Review', description: 'Review uncommitted changes', requiresThread: true },
  { id: 'sketch', name: '/sketch', label: 'Sketch', description: 'Draw a sketch', triggers: ['/', '@'] },
  { id: 'status', name: '/status', label: 'Status', description: 'Show chat ID, context usage, and rate limits' },
  { id: 'default', name: '/default', label: 'Default mode', description: 'Turn plan mode off', group: 'More' },
  { id: 'standard', name: '/standard', label: 'Standard', description: 'Return to standard speed', group: 'More' },
  { id: 'settings', name: '/settings', label: 'Settings', description: 'Open settings', group: 'More' },
  { id: 'skills', name: '/skills', label: 'Skills', description: 'Browse installed skills', group: 'More' },
  { id: 'automations', name: '/automations', label: 'Automations', description: 'Manage automations', group: 'More' },
  { id: 'undo', name: '/undo', label: 'Undo', description: 'Undo the previous turn', requiresThread: true, requiresEmptyComposer: true, group: 'More' },
  { id: 'redo', name: '/redo', label: 'Redo', description: 'Redo the last undone turn', requiresThread: true, requiresEmptyComposer: true, group: 'More' },
  { id: 'copy', name: '/copy', label: 'Copy response', description: 'Copy the latest assistant response', requiresThread: true, group: 'More', fallbackFor: 'compact' },
  { id: 'export', name: '/export', label: 'Export chat', description: 'Export this chat as Markdown', requiresThread: true, group: 'More' },
  { id: 'prompt', name: '/prompt', label: 'Prompt', description: 'Browse reusable prompts and skills', group: 'More' },
]

/** Build the normalized registry shape used by Codex's slash picker. */
export function normalizeSlashRegistry(...registries: Array<ReadonlyArray<ComposerSlashCommand>>): ComposerSlashCommand[] {
  const seen = new Set<string>()
  const commands: ComposerSlashCommand[] = []
  for (const registry of registries) {
    for (const command of registry) {
      const id = command.id.trim()
      if (!id || seen.has(id) || command.enabled === false) continue
      const triggers = command.triggers ?? ['/']
      if (!triggers.includes('/')) continue
      seen.add(id)
      const rawName = command.name.trim()
      const name = rawName.startsWith('/') ? rawName : '/' + rawName
      const label = command.label.trim() || name
      commands.push({
        ...command,
        id,
        name,
        label,
        title: command.title?.trim() || label.replace(/^\//u, ''),
        triggers: [...triggers],
        searchAliases: [...new Set([...(command.searchAliases ?? []), ...(command.aliases ?? [])])],
      })
    }
  }
  return commands.sort((left, right) => compare(left.group ?? '', right.group ?? '')
    || compare(left.title ?? left.label, right.title ?? right.label))
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

/** Only the token at the caret is a command. Code, URLs and paths remain ordinary text. */
export function slashTokenAtCaret(value: string, start: number, end: number = start) {
  if (start !== end || start < 1 || start > value.length || (start < value.length && !/\s/u.test(value[start]))) return null
  const token = value.slice(0, start).match(/(?:^|\s)(\/[\p{L}\p{N}\p{M}.:_-]*)$/u)?.[1]
  return token ? { token, from: start - token.length, to: start } : null
}

export function slashQuery(value: string): string | null {
  const trimmed = value.trimStart()
  if (!trimmed.startsWith('/')) return null
  if (/\s/u.test(trimmed)) return null
  return trimmed.slice(1).toLowerCase()
}

export function isSlashCommandAvailable(command: ComposerSlashCommand, context: ComposerSlashContext): boolean {
  if (command.enabled === false) return false
  if (!(command.triggers ?? ['/']).includes('/')) return false
  if (command.requiresThread === true && !context.hasActiveThread) return false
  if (command.requiresEmptyComposer === true && context.hasDraft === true) return false
  if (command.id === 'model' && context.hasModels === false) return false
  if (command.id === 'reasoning' && context.hasReasoningChoice === false) return false
  if (command.id === 'persistent' && context.supportsPersistent === false) return false
  if ((command.id === 'fast' || command.id === 'standard') && context.supportsFast === false) return false
  if (context.isTurnInProgress && ['compact', 'review', 'undo', 'redo', 'delete', 'archive'].includes(command.id)) return false
  return true
}

function scoreSlashMatch(raw: string, query: string): number {
  const text = raw.toLowerCase().replace(/^\//u, '')
  if (text === query) return 4
  if (text.startsWith(query)) return 3
  if (query.length < 2) return 0
  if (text.includes(query)) return 2
  if (query.length < 3) return 0
  let offset = 0
  for (const char of query) {
    const index = text.indexOf(char, offset)
    if (index < 0) return 0
    offset = index + 1
  }
  return 1
}

export function findSlashCommands(
  value: string,
  context: ComposerSlashContext = { hasActiveThread: true },
  registry: ReadonlyArray<ComposerSlashCommand> = COMPOSER_SLASH_COMMANDS,
): ComposerSlashCommand[] {
  const query = slashQuery(value)
  if (query === null) return []
  const available = normalizeSlashRegistry(registry).filter((command) => isSlashCommandAvailable(command, context))
  if (!query) return available
  const matches = available.map(command => ({
    command,
    score: Math.max(...[command.name, command.title ?? command.label, ...command.searchAliases ?? []]
      .map(value => scoreSlashMatch(value, query))),
  })).filter(result => result.score > 0)
  return matches
    .filter(({ command, score }) => !command.fallbackFor || !matches.some(match =>
      match.command.id === command.fallbackFor && match.score >= score))
    .sort((a, b) => b.score - a.score || compare(a.command.group ?? '', b.command.group ?? ''))
    .map(result => result.command)
}

export function resolveSlashCommand(
  value: string,
  registry: ReadonlyArray<ComposerSlashCommand> = COMPOSER_SLASH_COMMANDS,
): ComposerSlashCommand | null {
  const goal = parseGoalCommand(value)
  const normalized = goal ? '/goal' : value.trim().toLowerCase()
  const command = normalizeSlashRegistry(registry).find((command) =>
    command.name.toLowerCase() === normalized
      || command.searchAliases?.some((alias) => '/' + alias.replace(/^\//u, '').toLowerCase() === normalized),
  ) ?? null
  return goal?.objective && command?.id === 'goal' ? { ...command, goalObjective: goal.objective } : command
}

export function parseGoalCommand(value: string): { objective: string } | null {
  const text = value.trimStart()
  if (!/^\/goal(?:\s|$)/iu.test(text)) return null
  return { objective: text.slice('/goal'.length).trim() }
}

export function removeSlashCommandToken(value: string): string {
  const trimmed = value.trimStart()
  const tokenEnd = trimmed.indexOf(' ')
  if (tokenEnd < 0) return ''
  return trimmed.slice(tokenEnd).trim()
}
