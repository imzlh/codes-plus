import { getCurrentUiLanguage, t } from '../../composables/useUiLanguage'
import type { UiModelOption } from '../../types/codex'

export type ModelMenuOption = { value: string; label: string }

const effortLabels = new Map([
  ['none', 'None'], ['minimal', 'Minimal'], ['low', 'Light'], ['medium', 'Medium'],
  ['high', 'High'], ['xhigh', 'Extra High'],
])

export function reasoningEffortLabel(effort: string): string {
  const label = effortLabels.get(effort)
  // The desktop calls this level “Light”; use a context-specific Chinese
  // label so it cannot collide with the appearance setting of the same name.
  if (effort === 'low') return getCurrentUiLanguage() === 'zh-CN' ? t('Low') : 'Light'
  if (label) return t(label)
  // Max, Ultra and Persistent are product names, including in the Chinese UI.
  return effort.replace(/[-_]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
}

export function modelSupportsFastMode(option: UiModelOption | undefined): boolean {
  return Boolean(option?.isSelectable && option.supportsFastMode)
}

/** Keep provider order while allowing an ID or display-name search. */
export function filterModelMenuOptions<T extends ModelMenuOption>(options: readonly T[], query: string): readonly T[] {
  const terms = query.normalize('NFKC').trim().toLowerCase().split(/\s+/u).filter(Boolean)
  if (terms.length === 0) return options
  return options.filter((option) => {
    const text = `${option.value} ${option.label}`.normalize('NFKC').toLowerCase()
    return terms.every((term) => text.includes(term))
  })
}
