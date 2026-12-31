import { describe, expect, it, vi } from 'vitest'
import { normalizeThreadItemV2 } from '../api/normalizers/v2'
import { turnErrorAttemptMessage, turnErrorMessage } from '../api/threadErrors'
import type { UiMessage } from '../types/codex'
import { buildThreadMarkdown, resolveExportMessages } from './threadExport'

it('omits recovered retry diagnostics without losing public output or independent terminal errors', () => {
  const retry = turnErrorAttemptMessage({ turnId: 'one', message: 'HTTP 429', willRetry: true }, '2026-12-30T12:00:00Z')
  const terminal = turnErrorMessage({ turnId: 'two', message: 'HTTP 429', willRetry: false })
  const markdown = buildThreadMarkdown({ id: 'thread', title: 'Export' }, [
    { id: 'prompt', turnId: 'one', role: 'user', text: 'HTTP 429' },
    { id: 'progress', turnId: 'one', role: 'assistant', text: 'Checking' },
    retry,
    { id: 'tool', turnId: 'one', role: 'system', text: 'Search',
      toolCall: { name: 'Search', kind: 'generic', status: 'completed', output: 'HTTP 429' } },
    { id: 'reply', turnId: 'one', role: 'assistant', text: 'Resolved' },
    terminal,
  ])
  expect(markdown.match(/^## .+$/gm)).toEqual(['## USER', '## ASSISTANT', '## SYSTEM', '## ASSISTANT', '## SYSTEM'])
  expect(markdown).toMatch(/HTTP 429[\s\S]*Checking[\s\S]*Search[\s\S]*HTTP 429[\s\S]*Resolved[\s\S]*HTTP 429/)
})

describe('exported tool results', () => {
  const thread = { id: 'thread', title: 'Export' }
  const command: UiMessage = {
    id: 'item', turnId: 'one', messageType: 'commandExecution', role: 'system', text: 'bun test', outputDeferred: true,
    commandExecution: { command: 'bun test', cwd: '/repo', status: 'completed', exitCode: 0, aggregatedOutput: '',
      terminalInteractions: [{ processId: '1', stdin: 'yes' }] },
  }
  const tool: UiMessage = {
    id: 'item', turnId: 'two', messageType: 'functionCallOutput', role: 'system', text: 'Search', outputDeferred: true,
    toolCall: { name: 'Search', kind: 'generic', status: 'completed', output: 'preview' },
  }

  it('exports web targets once per action and preserves separate commentary', () => {
    const url = 'https://example.org/docs'
    const [search] = normalizeThreadItemV2({ type: 'webSearch', id: 's', query: url,
      action: { type: 'search', query: url, queries: [url, 'protocol'] } })
    const [open] = normalizeThreadItemV2({ type: 'webSearch', id: 'o', query: url, action: { type: 'openPage', url } })
    const [find] = normalizeThreadItemV2({ type: 'webSearch', id: 'f', query: 'thread/read',
      action: { type: 'findInPage', url, pattern: 'thread/read' } })
    const [other] = normalizeThreadItemV2({ type: 'webSearch', id: 'x', query: '', action: { type: 'other' } })

    const markdown = buildThreadMarkdown(thread, [search, open, find, other])
    expect(markdown.match(/^- Name: .+$/gm)).toEqual(['- Name: Web search', '- Name: Open page', '- Name: Find in page', '- Name: Web activity'])
    expect(markdown.split('\n').filter(line => line === url)).toHaveLength(3)
    expect(markdown.match(/protocol|thread\/read|Web activity/g)).toEqual(['protocol', 'thread/read', 'Web activity'])
    const annotated = buildThreadMarkdown(thread, [{ ...open, text: 'Consulting the API reference' }])
    expect(annotated).toContain('Consulting the API reference')
    expect(annotated).toContain(url)
  })

  it('hydrates deferred outputs in transcript order without replacing metadata or changing live messages', async () => {
    const item = vi.fn(async (turnId: string) => {
      if (turnId === 'two') return { ...tool, outputDeferred: false, toolCall: { ...tool.toolCall!, output: '  indented result' } }
      await Promise.resolve()
      return { ...command, outputDeferred: false, commandExecution: {
        ...command.commandExecution!, aggregatedOutput: 'all tests passed', terminalInteractions: [],
      } }
    })
    const existing = { ...tool, turnId: 'three', outputDeferred: false }
    const output = await resolveExportMessages([command, tool, existing], { user: vi.fn(), generated: vi.fn(), item }, new AbortController().signal)
    expect(item.mock.calls).toEqual([['one', 'item'], ['two', 'item']])
    const markdown = buildThreadMarkdown(thread, output!)
    expect(markdown).toMatch(/stdin: yes\nall tests passed[\s\S]*\n  indented result[\s\S]*\npreview/)
    expect(markdown).not.toMatch(/unavailable|no output/)
    expect(command.commandExecution?.aggregatedOutput).toBe('')
    expect(tool.toolCall?.output).toBe('preview')
  })

  it('distinguishes unavailable output from an empty result, and keeps previews on read failures', async () => {
    const item = vi.fn().mockRejectedValueOnce(new Error('private-error'))
      .mockResolvedValueOnce({ ...command, outputDeferred: false })
    const running = { ...command, id: 'live', commandExecution: { ...command.commandExecution!, status: 'inProgress' as const } }
    const output = await resolveExportMessages([command, tool, running], { user: vi.fn(), generated: vi.fn(), item }, new AbortController().signal)
    const markdown = buildThreadMarkdown(thread, output!)
    expect(item).toHaveBeenCalledTimes(2)
    expect(markdown).toContain('[Full output unavailable]')
    expect(markdown).toContain('[Full output unavailable; preview only]\npreview')
    expect(markdown).not.toMatch(/no output|private-error/)
  })

  it('cancels a large export without scheduling more reads or producing a partial download', async () => {
    const messages = Array.from({ length: 300 }, (_, i) => ({ ...tool, id: String(i) }))
    const controller = new AbortController()
    const item = vi.fn(async () => {
      await Promise.resolve()
      controller.abort()
      throw controller.signal.reason
    })
    const pending = resolveExportMessages(messages, { user: vi.fn(), generated: vi.fn(), item }, controller.signal)
    await expect(pending).resolves.toBeNull()
    expect(item.mock.calls.length).toBeGreaterThan(0)
    expect(item.mock.calls.length).toBeLessThanOrEqual(4)
  })
})

describe('exported user attachments', () => {
  const thread = { id: 'thread', title: 'Export' }
  const messages: UiMessage[] = [
    { id: 'user', turnId: 'first', role: 'user', text: 'Hello', images: [
      '/image.png', { index: 3, sourceKey: 'private-key' }, { index: 5, fileId: 'private-file' },
    ] },
    { id: 'user', turnId: 'second', role: 'user', text: '', images: [{ index: 3 }, { index: 4 }] },
  ]

  it('reads only deferred images and keeps readable placeholders without serializing private metadata', async () => {
    const readImage = vi.fn().mockResolvedValueOnce('/first')
      .mockRejectedValueOnce(new Error('unavailable: private-key')).mockResolvedValueOnce('/last')
    const output = await resolveExportMessages(messages, { user: readImage, generated: vi.fn(), item: vi.fn() }, new AbortController().signal)
    expect(readImage.mock.calls).toEqual([
      ['first', 'user', { index: 3, sourceKey: 'private-key' }],
      ['second', 'user', { index: 3 }], ['second', 'user', { index: 4 }],
    ])
    const markdown = buildThreadMarkdown(thread, output!)
    expect(markdown).toContain('Images:\n- /image.png\n- /first\n- [Image unavailable]')
    expect(markdown).toContain('Images:\n- [Image unavailable]\n- /last')
    expect(markdown).not.toMatch(/private-|object Object|fileId|sourceKey/)
    expect(messages[0].images?.[1]).toEqual({ index: 3, sourceKey: 'private-key' })
  })

  it('retains native generated images on demand and marks an inaccessible result', async () => {
    const native: UiMessage = { id: 'result', role: 'system', turnId: 'turn', text: 'Image generation', generatedImageRef: true }
    const generated = vi.fn().mockResolvedValueOnce('/generated.png').mockRejectedValueOnce(new Error('private-error'))
    const output = await resolveExportMessages([native, { ...native, id: 'missing' }], { user: vi.fn(), generated, item: vi.fn() }, new AbortController().signal)
    expect(generated.mock.calls).toEqual([['turn', 'result'], ['turn', 'missing']])
    const markdown = buildThreadMarkdown(thread, output!)
    expect(markdown).toContain('Images:\n- /generated.png')
    expect(markdown).toContain('Images:\n- [Image unavailable]')
    expect(markdown).not.toContain('private-error')
  })

  it('stops reading the previous conversation after cancellation', async () => {
    const controller = new AbortController()
    const readImage = vi.fn(async () => {
      controller.abort()
      throw controller.signal.reason
    })
    await expect(resolveExportMessages(messages, { user: readImage, generated: vi.fn(), item: vi.fn() }, controller.signal)).resolves.toBeNull()
    expect(readImage).toHaveBeenCalledOnce()
  })
})
