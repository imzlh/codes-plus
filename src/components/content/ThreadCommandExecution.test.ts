import { afterEach, describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { UiMessage } from '../../types/codex'
import ThreadCommandExecution from './ThreadCommandExecution.vue'

async function render(message: UiMessage, live = false): Promise<string> {
  return renderToString(h(ThreadCommandExecution, {
    message,
    threadId: 'thread-1',
    live,
    textAnimationsEnabled: false,
  }))
}

function command(status: NonNullable<UiMessage['commandExecution']>['status'], durationMs: number | null, startedAtMs?: number): UiMessage {
  return {
    id: 'command-1', role: 'system', text: 'bun test', messageType: 'commandExecution',
    commandExecution: { command: 'bun test', cwd: '/app', status, aggregatedOutput: '', exitCode: status === 'failed' ? 1 : 0, durationMs, ...(startedAtMs === undefined ? {} : { startedAtMs }) } as NonNullable<UiMessage['commandExecution']>,
  }
}

describe('ThreadCommandExecution duration', () => {
  afterEach(() => vi.useRealTimers())

  it('shows the completed command duration in the compact summary', async () => {
    const html = await render(command('failed', 62_000))
    expect(html).toContain('Exit 1')
    expect(html).toMatch(/class="command-execution-duration"[^>]*>1m 2s<\/span>/u)
  })

  it('keeps sub-second runs compact instead of rounding them up to one second', async () => {
    const html = await render(command('completed', 250))
    expect(html).toMatch(/class="command-execution-duration"[^>]*>&lt;1s<\/span>/u)
  })

  it('does not show a duration while the command is still running', async () => {
    const html = await render(command('inProgress', 1000), true)
    expect(html).not.toContain('command-execution-duration')
  })

  it('shows elapsed time for a running command from its start timestamp', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-29T00:00:05.250Z'))
    const html = await render(command('inProgress', null, Date.parse('2026-12-29T00:00:02.250Z')), true)
    expect(html).toMatch(/class="command-execution-duration"[^>]*>Running for 3s<\/span>/u)
  })

  it('keeps the completed duration once the command is no longer running', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-29T00:00:05.250Z'))
    const html = await render(command('completed', 2000, Date.parse('2026-12-29T00:00:02.250Z')), true)
    expect(html).toMatch(/class="command-execution-duration"[^>]*>2s<\/span>/u)
    expect(html).not.toContain('Running for')
  })
})
