import type { UiToolCallData } from '../types/codex'
import { webPageLink } from './webPageLink'

type WebAction = 'search' | 'openPage' | 'findInPage' | 'other'
type Translator = (message: string, params?: Record<string, string | number>) => string

// A webSearch item's query may itself be a URL, even for a real search.
export function webAction(action: unknown): WebAction {
  if (action == null || action === 'search') return 'search'
  return action === 'openPage' || action === 'findInPage' ? action : 'other'
}

const labels = {
  search: {
    inProgress: 'Searching the web', completed: 'Searched the web', many: 'Searched the web {count} times',
    failed: 'Web search failed', interrupted: 'Web search interrupted',
  },
  openPage: {
    inProgress: 'Opening page', completed: 'Opened a page', many: 'Opened {count} pages',
    failed: 'Failed to open page', interrupted: 'Page opening interrupted',
  },
  findInPage: {
    inProgress: 'Finding in page', completed: 'Searched within a page', many: 'Searched within pages {count} times',
    failed: 'In-page search failed', interrupted: 'In-page search interrupted',
  },
  other: {
    inProgress: 'Browsing the web', completed: 'Browsed the web', many: 'Browsed the web {count} times',
    failed: 'Web activity failed', interrupted: 'Web activity interrupted',
  },
}

/** Runtime overlays store a translation key, not text in the current language. */
export function webActivityStatus(action: unknown): string {
  return labels[webAction(action)].inProgress
}

export function webActivityLabel(data: UiToolCallData, t: Translator, count = 1, grouped = false): string {
  const action = webAction(data.action)
  const keys = labels[action]
  if (count === 1) return t(keys[data.status])
  if (grouped) {
    if (data.status === 'completed' && action === 'openPage') return t('Opened pages')
    if (data.status === 'completed' && action === 'findInPage') return t('Searched within pages')
    return t(keys[data.status])
  }
  if (data.status === 'completed') return t(keys.many, { count })
  return t(keys[data.status]) + ' × ' + count
}

function compact(value: string): string {
  const firstLine = value.slice(0, 160).split(/[\r\n]/u, 1)[0] ?? ''
  return firstLine.length < value.length ? firstLine.replace(/[\uD800-\uDBFF]$/u, '') + '…' : firstLine
}

function pageHost(data: UiToolCallData): string {
  const link = webPageLink(data)
  return link ? new URL(link).host : ''
}

/** Keep long paths and query strings in the expanded details. */
export function webActivityTarget(data: UiToolCallData): string {
  switch (webAction(data.action)) {
    case 'search': {
      const query = compact(data.query?.trim() || data.queries?.[0]?.trim() || '')
      return query && (data.queries?.length ?? 0) > 1 && !query.endsWith('…') ? query + '…' : query
    }
    case 'openPage': return pageHost(data)
    case 'findInPage': return compact(data.pattern?.trim() || pageHost(data))
    case 'other': return ''
  }
}

export function webActivityHeading(data: UiToolCallData, t: Translator): string {
  const target = webActivityTarget(data)
  if (!target || data.status === 'failed' || data.status === 'interrupted') return webActivityLabel(data, t)
  const running = data.status === 'inProgress'
  switch (webAction(data.action)) {
    case 'search': return t(running ? 'Searching the web for {query}' : 'Searched the web for {query}', { query: target })
    case 'openPage': return t(running ? 'Opening {site}' : 'Opened {site}', { site: target })
    case 'findInPage': {
      if (!data.pattern?.trim()) return t(running ? 'Searching within {site}' : 'Searched within {site}', { site: target })
      const site = pageHost(data)
      return site
        ? t(running ? 'Looking for {pattern} on {site}' : 'Looked for {pattern} on {site}', { pattern: target, site })
        : t(running ? 'Looking for {pattern} in page' : 'Looked for {pattern} in page', { pattern: target })
    }
    case 'other': return webActivityLabel(data, t)
  }
}
