import { rpcCall } from './codexRpcClient'

/** Current app-server v2 shape from Codex 0.179.0. Kept local until generated docs are refreshed. */
export type ThreadSectionAppearance = {
  icon: string | null
  color: string | null
}

export type ThreadSection = {
  id: string
  name: string
  appearance: ThreadSectionAppearance | null
}

export type ThreadSectionListParams = {
  cursor?: string | null
  limit?: number | null
}

export type ThreadSectionListResponse = {
  data: ThreadSection[]
  nextCursor: string | null
}

export type ThreadSectionCreateParams = {
  name: string
  appearance?: ThreadSectionAppearance | null
}

export type ThreadSectionCreateResponse = { section: ThreadSection }

export type ThreadSectionUpdateParams = {
  sectionId: string
  name: string
  appearance?: ThreadSectionAppearance | null
}

export type ThreadSectionUpdateResponse = { section: ThreadSection }
export type ThreadSectionDeleteParams = { sectionId: string }
export type ThreadSectionDeleteResponse = Record<string, never>

export type ThreadSectionMoveParams = {
  threadId: string
  sectionId: string | null
  beforeThreadId?: string | null
}

export type ThreadSectionMoveResponse = Record<string, never>

export type ThreadSectionChangedNotification = {
  threadId: string
  sectionId: string | null
}

const SECTION_PAGE_SIZE = 100

function requiredId(value: string, label: string): string {
  const normalized = value.trim()
  if (!normalized) throw new Error(`${label} is required`)
  return normalized
}

function requiredName(value: string): string {
  const normalized = value.trim()
  if (!normalized) throw new Error('Thread section name is required')
  return normalized
}

/** Read all server-owned sections without leaking pagination to callers. */
export async function listThreadSections(): Promise<ThreadSection[]> {
  const sections: ThreadSection[] = []
  const seenIds = new Set<string>()
  const seenCursors = new Set<string>()
  let cursor: string | null = null

  for (;;) {
    const params: ThreadSectionListParams = { limit: SECTION_PAGE_SIZE, ...(cursor ? { cursor } : {}) }
    const page = await rpcCall<ThreadSectionListResponse>('threadSection/list', params)
    if (!Array.isArray(page.data) || !(page.nextCursor === null || typeof page.nextCursor === 'string')) {
      throw new Error('Invalid threadSection/list response')
    }
    for (const section of page.data) {
      if (!section || typeof section.id !== 'string' || !section.id.trim()
        || typeof section.name !== 'string' || !section.name.trim()) {
        throw new Error('Invalid thread section in threadSection/list response')
      }
      if (!seenIds.has(section.id)) {
        seenIds.add(section.id)
        sections.push(section)
      }
    }
    if (page.nextCursor === null) return sections
    const next = page.nextCursor.trim()
    if (!next || seenCursors.has(next)) throw new Error('Invalid or repeated threadSection/list cursor')
    seenCursors.add(next)
    cursor = next
  }
}

export async function createThreadSection(
  name: string,
  appearance?: ThreadSectionAppearance | null,
): Promise<ThreadSection> {
  const params: ThreadSectionCreateParams = { name: requiredName(name) }
  if (appearance !== undefined) params.appearance = appearance
  const result = await rpcCall<ThreadSectionCreateResponse>('threadSection/create', params)
  return result.section
}

export async function updateThreadSection(
  sectionId: string,
  name: string,
  appearance?: ThreadSectionAppearance | null,
): Promise<ThreadSection> {
  const params: ThreadSectionUpdateParams = {
    sectionId: requiredId(sectionId, 'Thread section ID'),
    name: requiredName(name),
  }
  if (appearance !== undefined) params.appearance = appearance
  const result = await rpcCall<ThreadSectionUpdateResponse>('threadSection/update', params)
  return result.section
}

export async function deleteThreadSection(sectionId: string): Promise<void> {
  await rpcCall<ThreadSectionDeleteResponse>('threadSection/delete', {
    sectionId: requiredId(sectionId, 'Thread section ID'),
  } satisfies ThreadSectionDeleteParams)
}

export async function moveThreadToSection(
  threadId: string,
  sectionId: string | null,
  beforeThreadId?: string | null,
): Promise<void> {
  const params: ThreadSectionMoveParams = {
    threadId: requiredId(threadId, 'Thread ID'),
    sectionId: sectionId === null ? null : requiredId(sectionId, 'Thread section ID'),
    ...(beforeThreadId === undefined ? {} : {
      beforeThreadId: beforeThreadId === null ? null : requiredId(beforeThreadId, 'Target thread ID'),
    }),
  }
  await rpcCall<ThreadSectionMoveResponse>('thread/section/move', params)
}
