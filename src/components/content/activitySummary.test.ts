import { describe, expect, it, onTestFinished } from 'vitest'
import { useUiLanguage } from '../../composables/useUiLanguage'
import type { CommandExecutionData, UiCommandAction, UiMessage, UiToolCallData } from '../../types/codex'
import { webActivityHeading } from '../../utils/webActivity'
import { activitySummary, displayCommand } from './activitySummary'

const t = (text: string, values?: Record<string, string | number>) => text.replace(/\{(\w+)\}/gu, (_, key) => String(values?.[key]))

function command(command: string, options: Partial<CommandExecutionData> = {}): UiMessage {
  return {
    id: command,
    role: 'system',
    text: command,
    messageType: 'commandExecution',
    commandExecution: { command, cwd: '/app', status: 'completed', aggregatedOutput: '', exitCode: 0, ...options },
  }
}

function web(action: string | undefined, options: Partial<UiToolCallData> = {}): UiMessage {
  return {
    id: action ?? 'web', role: 'system', text: '', messageType: 'webSearch',
    toolCall: { kind: 'webSearch', action, name: 'Web activity', status: 'completed', ...options },
  }
}

describe('activitySummary', () => {
  it('keeps actual web searches, page opens and in-page searches distinct in detailed and folded runs', () => {
    const messages = [web('openPage'), web('search'), web('findInPage'), web('openPage'), web('findInPage'), web('search')]
    expect(activitySummary(messages, false, 'en', t)).toEqual({
      icon: 'globe', label: 'Opened 2 pages, searched the web 2 times, searched within pages 2 times',
    })
    expect(activitySummary(messages, false, 'en', t, true)).toEqual({
      icon: 'globe', label: 'Opened pages, searched the web, searched within pages',
    })
    const { setUiLanguage, uiLanguagePreference, t: translate } = useUiLanguage()
    const previous = uiLanguagePreference.value
    onTestFinished(() => setUiLanguage(previous))
    setUiLanguage('zh-CN')
    expect(activitySummary([command('cat README'), ...messages], false, 'zh-CN', translate, true).label)
      .toBe('已读取文件，已打开网页，已搜索网页，已在网页中查找')
    expect(activitySummary([web('findInPage', { status: 'inProgress', url: 'https://docs.example/a', pattern: '授权' })], true, 'zh-CN', translate).label)
      .toBe('正在 docs.example 中查找“授权”')
  })

  it('uses the action to describe the latest live web step even if the query looks like a URL', () => {
    const url = 'https://docs.example/help?q=123#usage'
    const query = web('search', { status: 'inProgress', query: url, queries: [url, 'follow-up'] })
    const page = web('openPage', { status: 'inProgress', url })
    const find = web('findInPage', { status: 'inProgress', url, pattern: 'API' })
    expect(activitySummary([query], true, 'en', t)).toEqual({ icon: 'search', label: 'Searching the web for ' + url + '…' })
    expect(activitySummary([query, page], true, 'en', t)).toEqual({ icon: 'globe', label: 'Opening docs.example' })
    expect(activitySummary([page, find], true, 'en', t)).toEqual({ icon: 'search', label: 'Looking for API on docs.example' })
    expect(webActivityHeading({ ...find.toolCall!, status: 'completed' }, t)).toBe('Looked for API on docs.example')
  })

  it('does not report an interrupted or failed page action as a successful search', () => {
    const messages = [web('openPage', { status: 'failed' }), web('findInPage', { status: 'interrupted' }), web('other')]
    expect(activitySummary(messages, false, 'en', t, true).label)
      .toBe('Failed to open page, in-page search interrupted, browsed the web')
    expect(activitySummary([web(undefined)], false, 'en', t).label).toBe('Searched the web')
    expect(activitySummary([web('openPage', { status: 'inProgress' })], true, 'en', t).label).toBe('Opening page')
    expect(activitySummary([web('findInPage', { status: 'inProgress' })], true, 'en', t).label).toBe('Finding in page')
  })

  it('counts unique paths and repeated operations, even when the server batches actions into a call', () => {
    const reads = Array.from({ length: 10 }, (_, i): UiCommandAction => ({
      type: 'read', command: 'cat', name: 'index.ts', path: 'src/' + i + '/index.ts',
    }))
    const messages = [
      command('git status', { actions: [
        { type: 'listFiles', command: 'ls' },
        ...reads,
        { type: 'read', command: 'cat', path: '/app/src/./2/index.ts' },
        { type: 'search', command: 'rg foo', query: 'foo' },
        { type: 'listFiles', command: 'ls' },
      ] }),
      command('rg foo'),
      command('grep foo src'),
    ]
    expect(activitySummary(messages, false, 'en', t)).toEqual({
      label: 'Read 10 files, searched files 3 times, listed files 2 times', icon: 'read',
    })
  })

  it('infers common operations in older snapshots without losing unrelated commands', () => {
    const messages = [
      command("/bin/zsh -lc 'cat README.md'"),
      command('head -n 30 ./README.md'),
      command('sed -n "5,10p;20p" "src/long name.ts" | head -2'),
      command('rg -n "alpha|beta" src'),
      command('rg --files src | head -5', { actions: [{ type: 'unknown', command: 'rg --files src' }] }),
      command('git status --short'),
      command('pnpm run build'),
    ]
    expect(activitySummary(messages, false, 'en', t).label).toBe(
      'Read 2 files, searched files once, listed files once, ran 2 commands',
    )
  })

  it('does not invent file counts for unresolved patterns or treat in-place changes as reads', () => {
    const messages = [command('cat src/*.ts'), command("sed -i 's/debug/info/g' src/log.ts")]
    expect(activitySummary(messages, false, 'en', t).label).toBe('Read files, ran a command')
  })

  it('uses the newest running operation only for the active group', () => {
    const messages = [
      command('pnpm run build', { status: 'inProgress' }),
      command('rg TODO', { status: 'inProgress' }),
      command('cat README.md'),
    ]
    expect(activitySummary(messages, true, 'en', t)).toEqual({ label: 'Searching files', icon: 'search' })
    expect(activitySummary(messages, false, 'en', t).label).toBe('Read a file, searched files once, ran a command')
  })

  it('shows the active action, not the raw shell wrapper, output or MCP arguments', () => {
    const read = command('cat src/app.ts', {
      status: 'inProgress',
      actions: [{ type: 'read', name: 'app.ts', command: 'cat src/app.ts' }],
    })
    const shell = command("/bin/zsh -lc 'pnpm build'", { status: 'inProgress' })
    const mcp: UiMessage = {
      id: 'mcp', role: 'system', text: '', messageType: 'mcpToolCall',
      toolCall: { kind: 'mcp', name: 'docs · find', status: 'inProgress', detail: 'Input: {}', output: 'log' },
    }
    expect(activitySummary([read], true, 'en', t).label).toBe('Reading app.ts')
    expect(activitySummary([shell], true, 'en', t).label).toBe('Running pnpm build')
    expect(activitySummary([mcp], true, 'en', t).label).toBe('Calling docs · find')
    mcp.toolCall!.progress = ['Loading documents', 'Checking page 2']
    expect(activitySummary([mcp], true, 'en', t).label).toBe('Checking page 2')
  })

  it('counts files changed per distinct path and views per image', () => {
    const file: UiMessage = {
      id: 'edit', role: 'system', text: '', messageType: 'fileChange', fileChangeStatus: 'completed',
      fileChanges: ['src/App.vue', 'src/index.ts', './src/App.vue'].map((path) => ({
        path, operation: 'update', diff: '', addedLineCount: 1, removedLineCount: 0,
      })),
    }
    const image: UiMessage = { id: 'image', role: 'assistant', text: '', messageType: 'imageView', images: ['/image.png'] }
    expect(activitySummary([image], false, 'en', t)).toEqual({ label: 'Viewed an image', icon: 'image' })
    expect(activitySummary([command('cat index.ts'), file], false, 'en', t)).toEqual({
      label: 'Edited 2 files, read a file', icon: 'edit',
    })
  })

  it('counts only applied paths and reports each unsuccessful patch once', () => {
    const file: UiMessage = {
      id: 'edit', role: 'system', text: '', messageType: 'fileChange', fileChangeStatus: 'completed',
      fileChanges: [{ path: 'one.ts', operation: 'add', diff: 'one', addedLineCount: 1, removedLineCount: 0 }],
    }
    const failed: UiMessage = {
      ...file, id: 'failed', fileChangeStatus: 'failed',
      fileChanges: ['two.ts', 'three.ts'].map(path => ({ ...file.fileChanges![0], path })),
    }
    const declined: UiMessage = { ...file, id: 'declined', fileChangeStatus: 'declined', fileChanges: [] }
    const running: UiMessage = { ...file, id: 'pending', fileChangeStatus: 'inProgress' }
    expect(activitySummary([file, failed, declined], false, 'en', t).label).toBe('Edited a file, file edit failed, file edit declined')
    expect(activitySummary([declined, running], false, 'en', t).label).toBe('File edit declined, editing files')
    expect(activitySummary([failed, running], true, 'en', t).label).toBe('Editing one.ts')
    const interrupted: UiMessage = { ...file, id: 'interrupted', fileChangeStatus: 'interrupted' }
    expect(activitySummary([interrupted], false, 'en', t).label).toBe('File edit interrupted')
    expect(activitySummary([file, interrupted], false, 'en', t, true).label).toBe('Edited a file, file edit interrupted')
  })

  it('keeps a separate turn-diff snapshot out of the work summary while counting explicit patch items', () => {
    const turnDiff: UiMessage = {
      id: 'turn-diff', role: 'system', text: '', messageType: 'turnDiff',
      fileChanges: ['README.md', 'docs/tests/threads-git.md'].map(path => ({
        path, operation: 'update', diff: '', addedLineCount: 1, removedLineCount: 1,
      })),
    }
    const messages = [
      ...Array.from({ length: 7 }, (_, i) => command('cat /app/read-' + i + '.ts')),
      ...Array.from({ length: 15 }, (_, i) => command('rg term-' + i)),
      ...Array.from({ length: 3 }, (_, i) => command('ls /app/dir-' + i)),
      ...Array.from({ length: 4 }, (_, i) => command('bun run test:' + i)),
      turnDiff,
    ]
    const translations: Record<string, string> = {
      'Read files': '已读取文件',
      'read files': '读取文件',
      'Ran commands': '运行了命令',
      'ran commands': '运行了命令',
      'Edited files': '编辑了文件',
      'edited files': '编辑了文件',
      'Edited {count} files': '已编辑 {count} 个文件',
    }
    const translate = (text: string, values?: Record<string, string | number>) =>
      (translations[text] ?? text).replace(/\{(\w+)\}/gu, (_, key: string) => String(values?.[key]))

    expect(activitySummary(messages, false, 'zh-CN', translate, true).label)
      .toBe('已读取文件，运行了命令')
    expect(activitySummary([{
      id: 'patch', role: 'system', text: '', messageType: 'fileChange', fileChangeStatus: 'completed',
      fileChanges: turnDiff.fileChanges,
    }], false, 'zh-CN', translate, true).label).toBe('编辑了文件')
  })

  it('condenses exploration actions only when the full activity run is folded', () => {
    const messages = [
      command('ls /app/src', { actions: [{ type: 'listFiles', command: 'ls /app/src', path: '/app/src' }] }),
      command('rg TODO', { actions: [{ type: 'search', command: 'rg TODO' }] }),
      command('cat README.md', { actions: [{ type: 'read', command: 'cat README.md', path: 'README.md' }] }),
      command('bun test'),
    ]
    expect(activitySummary(messages, false, 'en', t, true)).toEqual({
      label: 'Read files, ran a command', icon: 'list',
    })
    // Standalone output summaries keep the old precise operation counts.
    expect(activitySummary(messages, false, 'en', t)).toEqual({
      label: 'Read a file, searched files once, listed files once, ran a command', icon: 'read',
    })
  })

  it('separates Chinese units and keeps a leading search capitalized in English', () => {
    const messages = [command('rg foo'), command('ls')]
    const translations: Record<string, string> = {
      'Searched files once': '搜索了 1 次文件',
      'Listed files once': '列出了 1 次文件',
    }
    expect(activitySummary(messages, false, 'zh-CN', (s) => translations[s]).label).toBe('搜索了 1 次文件，列出了 1 次文件')
    expect(activitySummary(messages, false, 'en', t)).toEqual({
      label: 'Searched files once, listed files once', icon: 'search',
    })
  })
})

describe('displayCommand', () => {
  it('removes -c shell wrappers, preserving inner quotes, patterns, and non-shell invocations', () => {
    expect(displayCommand("/bin/zsh -lc 'sed -n \"1,20p\" src/App.vue'")).toBe('sed -n "1,20p" src/App.vue')
    expect(displayCommand('/bin/bash -c "ls -la"')).toBe('ls -la')
    expect(displayCommand("sh -c 'rg \\x61'")).toBe('rg \\x61')
    expect(displayCommand('/usr/bin/env /usr/bin/bash -lc "git status --short"')).toBe('git status --short')
    expect(displayCommand('sh -x build.sh')).toBe('sh -x build.sh')
  })
})
