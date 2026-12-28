import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

describe('ComposerPermissionDropdown accessibility contract', () => {
  it('announces the selected permission and keeps policy-disabled choices inspectable', async () => {
    const source = await readFile(fileURLToPath(new URL('./ComposerPermissionDropdown.vue', import.meta.url)), 'utf8')

    expect(source).toContain(':aria-label="triggerLabel"')
    expect(source).not.toContain(':aria-label="triggerTitle"')
    expect(source).toContain(':aria-disabled="!option.allowed ? \'true\' : undefined"')
    expect(source).toContain(':data-tooltip="option.disabledReason ? t(option.disabledReason) : undefined"')
    expect(source).toContain(':disabled="isSaving || (!option.allowed && !option.disabledReason)"')
  })
})
