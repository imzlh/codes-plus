import type { UiToolCallData } from '../types/codex'

/** Only a page action has a destination. A search term can itself look like a URL. */
export function webPageLink(data: UiToolCallData): string {
  if (data.kind !== 'webSearch' || (data.action !== 'openPage' && data.action !== 'findInPage')) return ''
  const raw = data.url?.trim()
  if (!raw || !/^https?:\/\/[^/\s]/iu.test(raw) || /[\r\n\t\\]/u.test(raw)) return ''
  try {
    const address = new URL(raw)
    if (!address.hostname || address.username || address.password) return ''
    return address.href
  } catch {
    // Preserve malformed addresses as plain text in tool details.
    return ''
  }
}
