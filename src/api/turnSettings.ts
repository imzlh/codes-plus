import type { ExperimentalFeature } from '../../documentation/app-server-schemas/typescript/v2/ExperimentalFeature'
import type { ExperimentalFeatureListResponse } from '../../documentation/app-server-schemas/typescript/v2/ExperimentalFeatureListResponse'
import { CodexApiError, extractErrorMessage } from './codexErrors'
import { rpcCall } from './codexRpcClient'

async function* experimentalFeaturePages(threadId?: string): AsyncGenerator<ExperimentalFeature[]> {
  const method = 'experimentalFeature/list'
  const seenCursors = new Set<string>()
  let cursor: string | null = null
  do {
    const page: ExperimentalFeatureListResponse = await rpcCall(method, {
      // Fit the current feature list in one round trip before steering.
      limit: 300, ...(threadId ? { threadId } : {}), ...(cursor ? { cursor } : {}),
    })
    if (!Array.isArray(page?.data) || page.data.some(feature => !feature?.name || typeof feature.enabled !== 'boolean')
      || (page.nextCursor !== null && (typeof page.nextCursor !== 'string' || !page.nextCursor))) {
      throw new CodexApiError('Invalid experimentalFeature/list response', { code: 'invalid_response', method })
    }
    cursor = page.nextCursor
    if (cursor && seenCursors.has(cursor)) {
      throw new CodexApiError('Codex returned a repeated experimental feature cursor.', { code: 'invalid_response', method })
    }
    if (cursor) seenCursors.add(cursor)
    yield page.data
  } while (cursor)
}

export async function listExperimentalFeatures(): Promise<ExperimentalFeature[]> {
  const features: ExperimentalFeature[] = []
  for await (const page of experimentalFeaturePages()) features.push(...page)
  return features
}

// Project configuration can override the global feature state shown in Settings.
export async function isStepModelSwitchingEnabled(threadId: string): Promise<boolean> {
  if (!threadId.trim()) throw new Error('Checking step model switching requires a threadId')
  for await (const page of experimentalFeaturePages(threadId.trim())) {
    const feature = page.find(entry => entry.name === 'step_model_switching')
    if (feature) return feature.enabled
  }
  return false
}

// The server can still reject an update after a successful capability check.
export function isStepModelSwitchingDisabledError(cause: unknown): boolean {
  if (cause instanceof CodexApiError && cause.method && cause.method !== 'turn/settings/update') return false
  return /\bturn settings updates require the step_model_switching feature\b/iu.test(extractErrorMessage(cause, ''))
}
