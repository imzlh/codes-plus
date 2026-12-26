import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeTurns } from './runtimeTurns'

let codexHome: string

beforeEach(() => {
  codexHome = mkdtempSync(join(tmpdir(), 'codes-runtime-turns-'))
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(codexHome, { recursive: true, force: true })
})

describe('runtime turn tracking', () => {
  it('keeps a completed local turn identifiable across restart and a newer turn', () => {
    const runtime = new RuntimeTurns(codexHome)
    runtime.start('chat', 'previous', 123)
    runtime.finish('chat', 'previous')

    const restarted = new RuntimeTurns(codexHome)
    restarted.start('chat', 'next', 124)
    const probe = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    })
    expect(restarted.isTracked('chat', 'previous')).toBe(true)
    expect(restarted.hasExited('chat', 'previous')).toBe(false)
    expect(probe).not.toHaveBeenCalled()
    expect(restarted.hasExited('chat', 'next')).toBe(true)

    vi.advanceTimersByTime(30_000)
    restarted.finish('chat', 'previous')
    expect(restarted.isTracked('chat', 'previous')).toBe(true)
    vi.advanceTimersByTime(30_000)
    expect(restarted.isTracked('chat', 'previous')).toBe(false)
    expect(restarted.isTracked('chat', 'next')).toBe(true)
  })

  it('still recognizes active records from the previous format and ignores unknown completions', () => {
    writeFileSync(join(codexHome, 'codes-runtime-turns.json'), JSON.stringify([
      { threadId: 'chat', turnId: 'active', pid: 123 },
    ]))
    const runtime = new RuntimeTurns(codexHome)
    const probe = vi.spyOn(process, 'kill').mockReturnValue(true)
    runtime.finish('chat', 'external')
    expect(runtime.isTracked('chat', 'external')).toBe(false)
    expect(runtime.isTracked('chat', 'active')).toBe(true)
    expect(runtime.hasExited('chat', 'active')).toBe(false)
    expect(probe).toHaveBeenCalledWith(123, 0)
  })
})
