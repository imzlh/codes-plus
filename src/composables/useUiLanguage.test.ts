import { afterEach, describe, expect, it } from 'vitest'
import { setUiLanguage, t } from './useUiLanguage'

const goalRetryHelp = 'Only for Goal requests submitted in the conversation. Retry temporary send or turn errors before a final answer. Resume a native Goal manually if Codex marks it blocked.'
const goalRetryLimit = 'Retries are counted per Goal request. The first attempt does not count. Choose 0 to turn off retries.'
const sidebarResizeHelp = 'Use arrow keys to resize the sidebar. Home and End set the limits; Enter resets the width.'

describe('Goal auto retry settings copy', () => {
  afterEach(() => setUiLanguage('auto'))

  it('explains the Goal-only retry scope, limits and zero option in both languages', () => {
    expect(t(goalRetryHelp)).toBe(goalRetryHelp)
    expect(t('{count} retries', { count: 3 })).toBe('3 retries')

    setUiLanguage('zh-CN')
    expect(t(goalRetryHelp)).toContain('正式答复前')
    expect(t(goalRetryHelp)).toContain('需手动恢复')
    expect(t(goalRetryLimit)).toContain('首次尝试不计入')
    expect(t('0 (off)')).toBe('0 次（关闭）')
    expect(t('1 retry')).toBe('1 次')
    expect(t('{count} retries', { count: 10 })).toBe('10 次')
  })

  it('localizes the keyboard-only sidebar resize instructions', () => {
    expect(t('Resize sidebar')).toBe('Resize sidebar')
    expect(t(sidebarResizeHelp)).toBe(sidebarResizeHelp)

    setUiLanguage('zh-CN')
    expect(t('Resize sidebar')).toBe('调整侧栏宽度')
    expect(t(sidebarResizeHelp)).toBe('使用方向键调整侧栏宽度；Home 和 End 移至最小或最大宽度，Enter 恢复默认宽度。')
  })

  it('localizes the active account status used in the account list', () => {
    setUiLanguage('zh-CN')
    expect(t('Current account')).toBe('当前账户')
  })

  it('localizes the official stopped-turn status and elapsed duration', () => {
    setUiLanguage('zh-CN')
    expect(t('You stopped')).toBe('你已停止')
    expect(t('You stopped after {time}', { time: '12s' })).toBe('你已停止，耗时 12s')
  })
})
