import type { CommandExecutionData, UiCommandAction, UiMessage, UiToolCallData } from '../../types/codex'
import { webAction, webActivityHeading, webActivityLabel } from '../../utils/webActivity'
import { resolveRelativePath } from './threadFileLinks'

export type ActivitySummaryIcon = 'read' | 'list' | 'command' | 'tool' | 'search' | 'edit' | 'image' | 'globe'
export type ActivitySummary = { label: string; icon: ActivitySummaryIcon }
type Translator = (message: string, params?: Record<string, string | number>) => string
type Operation = Pick<UiCommandAction, 'type' | 'name' | 'path' | 'query'>

const englishList = new Intl.ListFormat('en', { type: 'unit' })
const shellWrapper = /^(?:(?:\/usr\/bin\/)?env\s+)?(?:(?:\/[^/\s]+)+\/)?(?:bash|dash|zsh|sh|fish)\s+(-[a-zA-Z]+(?:\s+-[a-zA-Z]+)*)\s+(.+)$/su

/** Drop a shell's -c wrapper for display only. Never evaluate or expand the command. */
export function displayCommand(value: string): string {
  let command = value.trim()
  for (let depth = 0; depth < 2; depth += 1) {
    const match = shellWrapper.exec(command)
    if (!match || !match[1].includes('c')) break
    const body = match[2].trim()
    if (body.startsWith("$'") && body.endsWith("'")) {
      command = body.slice(2, -1).replace(/\\([\\'])/gu, '$1')
    } else if (body.startsWith("'") && body.endsWith("'")) {
      command = body.slice(1, -1).replaceAll("'\\''", "'").replaceAll("'\"'\"'", "'")
    } else if (body.startsWith('"') && body.endsWith('"')) {
      command = body.slice(1, -1).replace(/\\([\\"$])/gu, '$1')
    } else {
      command = body
    }
  }
  return command.trim() || value.trim()
}

/** Older snapshots lack commandActions. Only infer simple commands, not scripts. */
function inferOperations(value: string): Operation[] {
  const command = displayCommand(value)
  const unknown: Operation[] = [{ type: 'unknown' }]
  if (command.length > 2048 || /[\r\n]/u.test(command)) return unknown
  const words: string[] = command.match(/'[^']*'|"(?:\\.|[^"\\])*"|(?:\\.|[^\s'"\\|;&<>])+|[|;&<>]/gu) ?? []
  if (words.some((word) => [';', '&', '>', '<'].includes(word)) || command.includes('||')) return unknown
  // A pipe into head/sed/etc. filters stdout; its arguments aren't files read from disk.
  const pipe = words.indexOf('|')
  const [program, ...args] = words.slice(0, pipe === -1 ? undefined : pipe)
    .map((word) => word.replace(/^(['"])(.*)\1$/u, '$2').replace(/\\ /gu, ' '))
  const name = program?.split('/').at(-1)
  if (!name) return unknown
  if (['ls', 'tree', 'eza', 'exa', 'fd', 'find'].includes(name)
    || (name === 'rg' && args.includes('--files'))
    || (name === 'git' && args[0] === 'ls-files')) return [{ type: 'listFiles' }]
  if (['rg', 'grep', 'egrep', 'fgrep'].includes(name) || (name === 'git' && args[0] === 'grep')) {
    return [{ type: 'search' }]
  }
  if (!['cat', 'head', 'tail', 'nl', 'sed', 'awk', 'less', 'more'].includes(name)) return unknown
  if (name === 'sed' && args.some((arg) => /^(-[A-Za-z]*i|--in-place)/u.test(arg))) return unknown
  const paths: string[] = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if ((name === 'head' || name === 'tail') && ['-c', '-n', '--bytes', '--lines'].includes(arg)) {
      i += 1
    } else if (arg && !arg.startsWith('-')) {
      paths.push(arg)
    }
  }
  if (name === 'sed' || name === 'awk') paths.shift() // script, not a filename
  return paths.length ? paths.map((path) => ({ type: 'read', path })) : unknown
}

function operations(command: CommandExecutionData): Operation[] {
  if (!command.actions?.length) return inferOperations(command.command)
  return command.actions.flatMap((action) => action.type === 'unknown'
    ? inferOperations(action.command || command.command)
    : [action])
}

function webIcon(data: UiToolCallData): ActivitySummaryIcon {
  const action = webAction(data.action)
  return action === 'openPage' || action === 'other' ? 'globe' : 'search'
}

// Keep first-seen action order without counting an interrupted open as a page read.
type WebCounts = Map<string, { data: UiToolCallData; count: number }>

function countWeb(counts: WebCounts, data: UiToolCallData): void {
  const key = webAction(data.action) + ':' + data.status
  const entry = counts.get(key)
  if (entry) entry.count += 1
  else counts.set(key, { data, count: 1 })
}

function appendWeb(parts: ActivitySummary[], counts: WebCounts | undefined, t: Translator, grouped: boolean): void {
  if (!counts) return
  for (const { data, count } of counts.values()) {
    parts.push({ icon: webIcon(data), label: webActivityLabel(data, t, count, grouped) })
  }
}

function activeHeading(messages: readonly UiMessage[], t: Translator): ActivitySummary | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const { commandExecution, fileChangeStatus, fileChanges, messageType, toolCall } = messages[i]
    if (commandExecution?.status === 'inProgress') {
      const actions = operations(commandExecution)
      const action = actions.at(-1)
      const single = actions.length === 1
      switch (action?.type) {
        case 'read': {
          const name = single && (action.name?.trim() || action.path?.split('/').at(-1))
          return { label: name ? t('Reading {name}', { name }) : t('Reading files'), icon: 'read' }
        }
        case 'search': {
          const query = single && action.query?.trim()
          return { label: query ? t('Searching for {query}', { query }) : t('Searching files'), icon: 'search' }
        }
        case 'listFiles': {
          const path = single && action.path?.trim()
          return { label: path ? t('Listing {path}', { path }) : t('Listing files'), icon: 'list' }
        }
        default: {
          const command = displayCommand(commandExecution.command)
          const concise = command && command.length <= 160 && !/[\r\n]/u.test(command)
          return { label: concise ? t('Running {command}', { command }) : t('Running command'), icon: 'command' }
        }
      }
    }
    if (fileChangeStatus === 'inProgress') {
      const name = fileChanges?.length === 1 && fileChanges[0].path.split('/').at(-1)
      return { label: name ? t('Editing {name}', { name }) : t('Editing files'), icon: 'edit' }
    }
    if (toolCall?.status === 'inProgress') {
      if (messageType === 'sleep') return { label: t('Sleeping'), icon: 'tool' }
      if (toolCall.kind === 'webSearch') {
        return { label: webActivityHeading(toolCall, t), icon: webIcon(toolCall) }
      }
      const progress = toolCall.progress?.at(-1)?.trim()
      const name = toolCall.name.trim()
      return { label: progress || (name ? t('Calling {name}', { name }) : t('Calling tool')), icon: 'tool' }
    }
  }
}

export function activitySummary(
  messages: readonly UiMessage[],
  live: boolean,
  locale: 'en' | 'zh-CN',
  t: Translator,
  grouped = false,
): ActivitySummary {
  const active = live && activeHeading(messages, t)
  if (active) return active
  if (live) return { label: t('Working'), icon: 'tool' }
  let web: WebCounts | undefined

  // Keep the old detailed summary for a single row. Only a folded run uses
  // Codex's short, category-level summary.
  if (!grouped) {
    const reads = new Set<string>()
    const edits = new Set<string>()
    let failedEdits = 0
    let declinedEdits = 0
    let interruptedEdits = 0
    let editing = false
    let unknownReadCount = false
    let searches = 0
    let listings = 0
    let commands = 0
    let tools = 0
    let images = 0
    for (const message of messages) {
      const { commandExecution, toolCall } = message
      if (commandExecution) {
        let ordinaryCommand = false
        for (const op of operations(commandExecution)) {
          if (op.type === 'read') {
            const path = op.path?.trim() || op.name?.trim()
            if (!path || path === '-' || /[*?\[$]/u.test(path)) unknownReadCount = true
            else reads.add(resolveRelativePath(path, commandExecution.cwd ?? ''))
          } else if (op.type === 'search') searches += 1
          else if (op.type === 'listFiles') listings += 1
          else ordinaryCommand = true
        }
        if (ordinaryCommand) commands += 1
      } else if (message.messageType === 'fileChange') {
        if (message.fileChangeStatus === 'completed') {
          for (const change of message.fileChanges ?? []) edits.add(resolveRelativePath(change.path, ''))
        } else if (message.fileChangeStatus === 'failed') failedEdits += 1
        else if (message.fileChangeStatus === 'declined') declinedEdits += 1
        else if (message.fileChangeStatus === 'interrupted') interruptedEdits += 1
        else if (message.fileChangeStatus === 'inProgress') editing = true
      } else if (message.messageType === 'imageView' && !message.generatedImage) {
        images += message.images?.length ?? 0
      } else if (toolCall?.kind === 'webSearch') countWeb(web ??= new Map(), toolCall)
      else if (toolCall?.kind === 'mcp' || toolCall?.kind === 'generic') tools += 1
    }
    const parts: ActivitySummary[] = []
    function add(icon: ActivitySummaryIcon, count: number, one: string, many: string): void {
      if (count > 0) parts.push({ icon, label: t(count === 1 ? one : many, { count }) })
    }
    add('tool', tools, 'Called a tool', 'Called {count} tools')
    add('edit', edits.size, 'Edited a file', 'Edited {count} files')
    add('edit', failedEdits, 'File edit failed', '{count} file edits failed')
    add('edit', declinedEdits, 'File edit declined', '{count} file edits declined')
    add('edit', interruptedEdits, 'File edit interrupted', '{count} file edits interrupted')
    if (editing) parts.push({ icon: 'edit', label: t('Editing files') })
    if (unknownReadCount) parts.push({ icon: 'read', label: t('Read files') })
    else add('read', reads.size, 'Read a file', 'Read {count} files')
    add('search', searches, 'Searched files once', 'Searched files {count} times')
    add('list', listings, 'Listed files once', 'Listed files {count} times')
    add('command', commands, 'Ran a command', 'Ran {count} commands')
    appendWeb(parts, web, t, grouped)
    add('image', images, 'Viewed an image', 'Viewed {count} images')
    if (!parts.length) return { label: t('Worked'), icon: 'tool' }
    const labels = parts.map(({ label }, index) => index && locale === 'en'
      ? label.charAt(0).toLowerCase() + label.slice(1)
      : label)
    return { label: locale === 'en' ? englishList.format(labels) : labels.join('，'), icon: parts[0]!.icon }
  }

  let exploration: 'read' | 'list' | 'search' | undefined
  const edits = new Set<string>()
  let failedEdits = 0
  let declinedEdits = 0
  let interruptedEdits = 0
  let editing = false
  let commands = 0
  let tools = 0
  let images = 0
  for (const message of messages) {
    const { commandExecution, toolCall } = message
    if (commandExecution) {
      let ordinaryCommand = false
      for (const op of operations(commandExecution)) {
        // A group has one exploration segment. Its first operation owns the icon.
        if (op.type === 'unknown') ordinaryCommand = true
        else exploration ??= op.type === 'listFiles' ? 'list' : op.type
      }
      if (ordinaryCommand) commands += 1
    } else if (message.messageType === 'fileChange') {
      if (message.fileChangeStatus === 'completed') {
        for (const change of message.fileChanges ?? []) edits.add(resolveRelativePath(change.path, ''))
      } else if (message.fileChangeStatus === 'failed') failedEdits += 1
      else if (message.fileChangeStatus === 'declined') declinedEdits += 1
      else if (message.fileChangeStatus === 'interrupted') interruptedEdits += 1
      else if (message.fileChangeStatus === 'inProgress') editing = true
    } else if (message.messageType === 'imageView' && !message.generatedImage) {
      images += message.images?.length ?? 0
    } else if (toolCall?.kind === 'webSearch') countWeb(web ??= new Map(), toolCall)
    else if (toolCall?.kind === 'mcp' || toolCall?.kind === 'generic') tools += 1
  }

  const parts: ActivitySummary[] = []
  function add(icon: ActivitySummaryIcon, count: number, one: string, many: string): void {
    if (count <= 0) return
    const leading = parts.length === 0
    const key = count === 1 ? one : many
    parts.push({ icon, label: t(leading ? key : key[0]!.toLowerCase() + key.slice(1), { count }) })
  }
  add('tool', tools, 'Called a tool', 'Called tools')
  add('edit', edits.size, 'Edited a file', 'Edited files')
  add('edit', failedEdits, 'File edit failed', '{count} file edits failed')
  add('edit', declinedEdits, 'File edit declined', '{count} file edits declined')
  add('edit', interruptedEdits, 'File edit interrupted', '{count} file edits interrupted')
  if (editing) parts.push({ icon: 'edit', label: t('Editing files') })
  if (exploration) {
    const leading = parts.length === 0
    parts.push({ icon: exploration === 'list' ? 'list' : exploration, label: t(leading ? 'Read files' : 'read files') })
  }
  add('image', images, 'Viewed an image', 'Viewed images')
  add('command', commands, 'Ran a command', 'Ran commands')
  appendWeb(parts, web, t, grouped)
  if (!parts.length) return { label: t('Worked'), icon: 'tool' }
  const labels = parts.map(({ label }, index) => index && locale === 'en'
    ? label.charAt(0).toLowerCase() + label.slice(1)
    : label)
  // Intl's Chinese unit style concatenates words without punctuation.
  return { label: locale === 'en' ? englishList.format(labels) : labels.join('，'), icon: parts[0].icon }
}
