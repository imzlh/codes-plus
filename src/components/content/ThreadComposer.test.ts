import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import type { UiThreadTokenUsage } from '../../types/codex'

vi.mock('./ComposerPermissionDropdown.vue', () => ({
  default: { template: '<div data-testid="composer-permissions" />' },
}))

import ThreadComposer from './ThreadComposer.vue'

const usage: UiThreadTokenUsage = {
  total: { totalTokens: 500, inputTokens: 400, cachedInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 0 },
  last: { totalTokens: 500, inputTokens: 400, cachedInputTokens: 0, outputTokens: 100, reasoningOutputTokens: 0 },
  modelContextWindow: 1_000,
  currentContextTokens: 500,
  remainingContextTokens: 500,
  remainingContextPercent: 50,
}

function render(options: Partial<Record<string, unknown>> = {}): Promise<string> {
  return renderToString(h(ThreadComposer, {
    activeThreadId: 'thread-1',
    selectedCollaborationMode: 'default',
    models: [],
    selectedModel: '',
    selectedReasoningEffort: '',
    selectedSpeedMode: 'standard',
    threadTokenUsage: usage,
    showContextWindowUsage: true,
    ...options,
  }))
}

describe('ThreadComposer context status ring', () => {
  it('renders the ring only when the usage feature and data are available', async () => {
    const enabled = await render()
    expect(enabled).toContain('class="thread-composer-context-ring"')
    expect(enabled).toContain('type="button"')
    expect(enabled).toContain('data-tooltip-kind="context"')
    expect(enabled).toContain('aria-label="Context window"')

    const disabled = await render({ showContextWindowUsage: false })
    expect(disabled).not.toContain('thread-composer-context-ring')
    const missingUsage = await render({ threadTokenUsage: null })
    expect(missingUsage).not.toContain('thread-composer-context-ring')
  })

  it('keeps status activation on the non-submitting button for pointer and keyboard input', async () => {
    const html = await render()
    expect(html).toMatch(/thread-composer-context-ring[\s\S]*type="button"/)
    const source = await readFile(fileURLToPath(new URL('./ThreadComposer.vue', import.meta.url)), 'utf8')
    expect(source).toContain('@click="openStatusDialog"')
    expect(source).toContain('@keydown.enter.prevent="openStatusDialog"')
    expect(source).toContain('@keydown.space.prevent="openStatusDialog"')
    expect(source).toMatch(/function openStatusDialog\(\): void \{[\s\S]*props\.showContextWindowUsage !== true[\s\S]*!contextUsageView\.value/)
  })
})
