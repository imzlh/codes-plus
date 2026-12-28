import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope } from 'vue'
import { useGoalAutoRetryPreferences } from '../composables/usePreferences'
import type { UiAccountEntry, UiMessage } from '../types/codex'
import {
  formatAccountMeta,
  formatAccountQuota,
  isAccountUnavailable,
  shortAccountId,
} from './accountDisplay'
import {
  CHAT_WIDTH_KEY,
  CODE_BLOCK_SCROLLBARS_ENABLED_KEY,
  DARK_MODE_KEY,
  DICTATION_ENABLED_KEY,
  DICTATION_LANGUAGE_KEY,
  GOAL_AUTO_RETRY_ENABLED_KEY,
  GOAL_AUTO_RETRY_MAX_ATTEMPTS_KEY,
  IN_PROGRESS_SEND_MODE_KEY,
  SEND_WITH_ENTER_KEY,
} from './appConfig'
import { buildDirectoryTryPrompt, getDirectoryTryItemKey } from './directoryTry'
import {
  loadChatWidthPref,
  loadCodeBlockScrollbarsPref,
  loadDarkModePref,
  loadDictationEnabledPref,
  loadDictationLanguagePref,
  loadGoalAutoRetryEnabledPref,
  loadGoalAutoRetryMaxAttemptsPref,
  loadInProgressSendModePref,
  loadSendWithEnterPref,
  normalizeGoalAutoRetryMaxAttempts,
  normalizeToWhisperLanguage,
  saveDictationEnabledPref,
  saveCodeBlockScrollbarsPref,
  saveGoalAutoRetryEnabledPref,
  saveGoalAutoRetryMaxAttemptsPref,
  saveSendWithEnterPref,
} from './preferences'
import { buildExportFileName, buildThreadMarkdown } from './threadExport'

function t(message: string): string {
  return message
}

function createAccount(overrides: Partial<UiAccountEntry> = {}): UiAccountEntry {
  return {
    accountId: 'workspace-1234567890',
    authMode: null,
    email: 'user@example.com',
    planType: 'Pro',
    lastRefreshedAtIso: '',
    lastActivatedAtIso: null,
    quotaSnapshot: null,
    quotaUpdatedAtIso: null,
    quotaStatus: 'idle',
    quotaError: null,
    unavailableReason: null,
    isActive: false,
    ...overrides,
  }
}

function createLocalStorage(seed: Record<string, string> = {}): Storage {
  const store = new Map(Object.entries(seed))
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.get(key) ?? null
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, value)
    },
  }
}

function stubWindow(seed: Record<string, string> = {}): Storage {
  const localStorage = createLocalStorage(seed)
  vi.stubGlobal('window', { localStorage })
  return localStorage
}

describe('preferences', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses stable defaults when window is unavailable', () => {
    expect(loadSendWithEnterPref()).toBe(true)
    expect(loadDarkModePref()).toBe('system')
    expect(loadInProgressSendModePref()).toBe('steer')
    expect(loadChatWidthPref()).toBe('standard')
    expect(loadCodeBlockScrollbarsPref()).toBe(true)
    expect(loadDictationEnabledPref()).toBe(false)
    expect(loadDictationLanguagePref()).toBe('auto')
    expect(loadGoalAutoRetryEnabledPref()).toBe(false)
    expect(loadGoalAutoRetryMaxAttemptsPref()).toBe(3)
  })

  it('normalizes stored preference values', () => {
    stubWindow({
      [SEND_WITH_ENTER_KEY]: '0',
      [DARK_MODE_KEY]: 'dark',
      [IN_PROGRESS_SEND_MODE_KEY]: 'invalid',
      [CHAT_WIDTH_KEY]: 'extra-wide',
      [CODE_BLOCK_SCROLLBARS_ENABLED_KEY]: '0',
      [DICTATION_ENABLED_KEY]: '1',
      [DICTATION_LANGUAGE_KEY]: 'zh-CN',
      [GOAL_AUTO_RETRY_ENABLED_KEY]: '1',
      [GOAL_AUTO_RETRY_MAX_ATTEMPTS_KEY]: '7',
    })

    expect(loadSendWithEnterPref()).toBe(false)
    expect(loadDarkModePref()).toBe('dark')
    expect(loadInProgressSendModePref()).toBe('queue')
    expect(loadChatWidthPref()).toBe('extra-wide')
    expect(loadCodeBlockScrollbarsPref()).toBe(false)
    expect(loadDictationEnabledPref()).toBe(true)
    expect(loadDictationLanguagePref()).toBe('zh')
    expect(loadGoalAutoRetryEnabledPref()).toBe(true)
    expect(loadGoalAutoRetryMaxAttemptsPref()).toBe(7)
  })

  it('persists booleans as compact string flags', () => {
    const localStorage = stubWindow()

    saveSendWithEnterPref(false)
    saveDictationEnabledPref(false)
    saveCodeBlockScrollbarsPref(false)

    expect(localStorage.getItem(SEND_WITH_ENTER_KEY)).toBe('0')
    expect(localStorage.getItem(DICTATION_ENABLED_KEY)).toBe('0')
    expect(localStorage.getItem(CODE_BLOCK_SCROLLBARS_ENABLED_KEY)).toBe('0')
  })

  it('persists and clamps Goal auto retry settings', () => {
    const localStorage = stubWindow()

    saveGoalAutoRetryEnabledPref(true)
    saveGoalAutoRetryMaxAttemptsPref(99)

    expect(localStorage.getItem(GOAL_AUTO_RETRY_ENABLED_KEY)).toBe('1')
    expect(localStorage.getItem(GOAL_AUTO_RETRY_MAX_ATTEMPTS_KEY)).toBe('10')
    expect(normalizeGoalAutoRetryMaxAttempts(-4)).toBe(0)
    expect(normalizeGoalAutoRetryMaxAttempts(Number.NaN)).toBe(3)
  })

  it('keeps a positive Goal retry limit across toggles and treats zero as off even after reloading', () => {
    const localStorage = createLocalStorage()
    vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage }))
    const scope = effectScope()
    const settings = scope.run(useGoalAutoRetryPreferences)!
    settings.toggleGoalAutoRetry()
    settings.setGoalAutoRetryMaxAttempts(7)
    settings.toggleGoalAutoRetry()
    expect(loadGoalAutoRetryEnabledPref()).toBe(false)
    settings.toggleGoalAutoRetry()
    expect(loadGoalAutoRetryMaxAttemptsPref()).toBe(7)
    settings.setGoalAutoRetryMaxAttempts(0)
    expect(settings.goalAutoRetryEnabled.value).toBe(false)
    expect(loadGoalAutoRetryEnabledPref()).toBe(false)
    const reloaded = scope.run(useGoalAutoRetryPreferences)!
    expect(reloaded.goalAutoRetryMaxAttempts.value).toBe(0)
    reloaded.toggleGoalAutoRetry()
    expect(loadGoalAutoRetryEnabledPref()).toBe(true)
    expect(loadGoalAutoRetryMaxAttemptsPref()).toBe(3)
    scope.stop()
  })

  it('reflects changes from other tabs without writing them back or keeping stale listeners', () => {
    const localStorage = createLocalStorage({ [GOAL_AUTO_RETRY_ENABLED_KEY]: '1', [GOAL_AUTO_RETRY_MAX_ATTEMPTS_KEY]: '0' })
    vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage }))
    const scope = effectScope()
    const settings = scope.run(useGoalAutoRetryPreferences)!
    expect(settings.goalAutoRetryEnabled.value).toBe(false)
    localStorage.setItem(GOAL_AUTO_RETRY_MAX_ATTEMPTS_KEY, '10')
    const save = vi.spyOn(localStorage, 'setItem')
    const notify = (key: string | null) => window.dispatchEvent(Object.assign(new Event('storage'), { key, storageArea: localStorage }))
    notify(GOAL_AUTO_RETRY_MAX_ATTEMPTS_KEY)
    expect(settings.goalAutoRetryEnabled.value).toBe(true)
    expect(settings.goalAutoRetryMaxAttempts.value).toBe(10)
    localStorage.clear()
    notify(null)
    expect(settings.goalAutoRetryEnabled.value).toBe(false)
    expect(settings.goalAutoRetryMaxAttempts.value).toBe(3)
    expect(save).not.toHaveBeenCalled()
    scope.stop()
    localStorage.setItem(GOAL_AUTO_RETRY_ENABLED_KEY, '1')
    notify(GOAL_AUTO_RETRY_ENABLED_KEY)
    expect(settings.goalAutoRetryEnabled.value).toBe(false)
  })

  it('normalizes Whisper language tags', () => {
    expect(normalizeToWhisperLanguage('EN-US')).toBe('en')
    expect(normalizeToWhisperLanguage('auto')).toBe('')
    expect(normalizeToWhisperLanguage('unknown')).toBe('')
  })
})

describe('threadExport', () => {
  it('builds markdown with thread metadata and rich message sections', () => {
    const exportedAt = new Date('2026-06-11T01:02:03.000Z')
    const messages: UiMessage[] = [
      {
        id: 'm1',
        role: 'user',
        text: 'Run tests',
        fileAttachments: [{ label: 'package', path: 'package.json' }],
      },
      {
        id: 'm2',
        role: 'assistant',
        text: '',
        commandExecution: {
          command: 'pnpm test',
          cwd: '/repo',
          status: 'completed',
          aggregatedOutput: 'ok',
          exitCode: 0,
        },
      },
    ]

    expect(buildThreadMarkdown({ id: 'thread-1', title: 'Build & Test' }, messages, exportedAt)).toBe(
      [
        '# Build & Test',
        '',
        '- Exported: 2026-06-11T01:02:03.000Z',
        '- Thread ID: thread-1',
        '',
        '---',
        '',
        '## USER',
        '',
        'Run tests',
        '',
        'Attachments:',
        '- package.json',
        '',
        '## ASSISTANT',
        '',
        '```text',
        'command: pnpm test',
        'status: completed',
        'cwd: /repo',
        'exitCode: 0',
        'ok',
        '```',
        '',
      ].join('\n'),
    )
  })

  it('includes unhandled item payloads in markdown exports', () => {
    const rawPayload = JSON.stringify({ type: 'futureTool', id: 'tool-1', result: { value: 'retained' } }, null, 2)
    const markdown = buildThreadMarkdown({ id: 'thread-1', title: 'Unknown item' }, [{
      id: 'tool-1',
      role: 'system',
      text: '',
      messageType: 'futureTool',
      rawPayload,
      isUnhandled: true,
    }])

    expect(markdown).toContain('## SYSTEM\n\n```json\n' + rawPayload + '\n```\n')
  })

  it('includes collaboration tool details and agent status in markdown exports', () => {
    const markdown = buildThreadMarkdown({ id: 'thread-1', title: 'Agents' }, [{
      id: 'agent-activity',
      role: 'system',
      text: 'Sub-agent completed',
      toolCall: {
        kind: 'collab',
        name: 'Sub-agent completed',
        status: 'completed',
        detail: 'Activity: completed\nPath: /root/reviewer',
        agents: [{ threadId: 'agent-thread', status: 'completed', message: '/root/reviewer' }],
      },
    }])

    expect(markdown).toContain('Tool call:\n- Name: Sub-agent completed\n- Status: completed')
    expect(markdown).toContain('- agent-thread: completed (/root/reviewer)')
  })

  it('builds stable markdown export file names', () => {
    const exportedAt = new Date('2026-06-11T01:02:03.004Z')

    expect(buildExportFileName('Build & Test!', exportedAt)).toBe('build-test-2026-06-11T01-02-03-004Z.md')
  })
})

describe('accountDisplay', () => {
  it('formats account identity and weekly quota', () => {
    const account = createAccount({
      accountId: 'workspace-abcdef123456',
      authMode: 'chatgpt',
      quotaSnapshot: {
        limitId: null,
        limitName: null,
        planType: 'Pro',
        credits: null,
        primary: {
          usedPercent: 25,
          windowDurationMins: 10_080,
          windowMinutes: 10_080,
          resetsAt: Date.UTC(2026, 5, 12) / 1000,
        },
        secondary: null,
      },
      quotaStatus: 'ready',
    })

    expect(shortAccountId(account.accountId)).toBe('ef123456')
    expect(formatAccountMeta(account, t)).toBe('chatgpt · Pro')
    expect(formatAccountQuota(account, t)).toBe('75% weekly remaining · 6月12日')
  })

  it('detects unavailable accounts from payment errors', () => {
    const account = createAccount({ quotaError: '402 payment required' })

    expect(isAccountUnavailable(account)).toBe(true)
    expect(formatAccountQuota(account, t)).toBe('402 payment required')
  })
})

describe('directoryTry', () => {
  it('prefers explicit prompts and creates stable in-flight keys', () => {
    const payload = {
      kind: 'skill' as const,
      name: 'reviewer',
      displayName: 'Reviewer',
      skillPath: '/skills/reviewer/SKILL.md',
      prompt: 'Run a focused review',
    }

    expect(buildDirectoryTryPrompt(payload)).toBe('Run a focused review')
    expect(getDirectoryTryItemKey(payload)).toBe('skill:reviewer:/skills/reviewer/SKILL.md')
  })

  it('builds fallback prompts from item metadata', () => {
    expect(buildDirectoryTryPrompt({
      kind: 'skill',
      name: 'reviewer',
      displayName: 'Reviewer',
    })).toBe('Test Reviewer skill. Give me a list of what it can do and one useful example.')
  })
})
