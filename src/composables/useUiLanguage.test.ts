import { afterEach, describe, expect, it } from 'vitest'
import { setUiLanguage, t } from './useUiLanguage'

const goalRetryHelp = 'Maximum automatic retries for the same Goal request before the AI final answer. Set to 0 to disable retries.'
const sidebarResizeHelp = 'Use arrow keys to resize the sidebar. Home and End set the limits; Enter resets the width.'

describe('Goal auto retry settings copy', () => {
  afterEach(() => setUiLanguage('auto'))

  it('explains that retries share one Goal request budget and zero disables them', () => {
    expect(t(goalRetryHelp)).toBe(goalRetryHelp)

    setUiLanguage('zh-CN')
    expect(t(goalRetryHelp)).toBe('同一 Goal 请求在 AI 正式回复前允许的最大自动重试次数；设为 0 即禁用重试。')
  })

  it('localizes the keyboard-only sidebar resize instructions', () => {
    expect(t('Resize sidebar')).toBe('Resize sidebar')
    expect(t(sidebarResizeHelp)).toBe(sidebarResizeHelp)

    setUiLanguage('zh-CN')
    expect(t('Resize sidebar')).toBe('调整侧栏宽度')
    expect(t(sidebarResizeHelp)).toBe('使用方向键调整侧栏宽度；Home 和 End 移至最小或最大宽度，Enter 恢复默认宽度。')
  })
})
