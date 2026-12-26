import { describe, expect, it } from 'vitest'
import {
  CODEX_SHORTCUTS,
  detectShortcutPlatform,
  formatCodexShortcut,
  matchesCodexShortcut,
} from './shortcuts'

function keyEvent(overrides: Partial<KeyboardEvent>): Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'> {
  return {
    key: 'b',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  }
}

describe('detectShortcutPlatform', () => {
  it('recognizes macOS user agents', () => {
    expect(detectShortcutPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('mac')
  })

  it('recognizes Windows user agents and defaults to Linux', () => {
    expect(detectShortcutPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows')
    expect(detectShortcutPlatform('Mozilla/5.0 (X11; Linux x86_64)')).toBe('linux')
  })
})

describe('matchesCodexShortcut', () => {
  it('uses Meta as the primary modifier on macOS', () => {
    expect(matchesCodexShortcut(keyEvent({ key: 'b', metaKey: true }), 'toggleSidebar', 'mac')).toBe(true)
    expect(matchesCodexShortcut(keyEvent({ key: 'b', ctrlKey: true }), 'toggleSidebar', 'mac')).toBe(false)
  })

  it('uses Ctrl as the primary modifier elsewhere', () => {
    expect(matchesCodexShortcut(keyEvent({ key: 'b', ctrlKey: true }), 'toggleSidebar', 'linux')).toBe(true)
    expect(matchesCodexShortcut(keyEvent({ key: 'b', metaKey: true }), 'toggleSidebar', 'windows')).toBe(false)
  })

  it('rejects shifted or alternate combinations', () => {
    expect(matchesCodexShortcut(keyEvent({ key: ',', metaKey: true, shiftKey: true }), CODEX_SHORTCUTS.openSettings, 'mac')).toBe(false)
    expect(matchesCodexShortcut(keyEvent({ key: 'k', metaKey: true, altKey: true }), 'focusSearch', 'mac')).toBe(false)
  })

  it('requires the primary modifier and Alt together for the activity view', () => {
    const chord = keyEvent({ key: 'U', ctrlKey: true, altKey: true })
    expect(matchesCodexShortcut(chord, 'toggleActivityView', 'windows')).toBe(true)
    expect(matchesCodexShortcut({ ...chord, altKey: false }, 'toggleActivityView', 'linux')).toBe(false)
    expect(matchesCodexShortcut({ ...chord, shiftKey: true }, 'toggleActivityView', 'linux')).toBe(false)
    expect(matchesCodexShortcut(chord, 'toggleActivityView', 'mac')).toBe(false)
    expect(matchesCodexShortcut(keyEvent({ key: 'u', metaKey: true, altKey: true }), 'toggleActivityView', 'mac')).toBe(true)
    expect(formatCodexShortcut('toggleActivityView', 'linux')).toBe('Ctrl + Alt + U')
    expect(formatCodexShortcut('toggleActivityView', 'mac')).toBe('⌘ + ⌥ + U')
  })
})

describe('formatCodexShortcut', () => {
  it('formats the primary modifier for each platform', () => {
    expect(formatCodexShortcut('focusSearch', 'mac')).toBe('⌘ + K')
    expect(formatCodexShortcut('focusSearch', 'windows')).toBe('Ctrl + K')
    expect(formatCodexShortcut('openSettings', 'linux')).toBe('Ctrl + ,')
  })
})
