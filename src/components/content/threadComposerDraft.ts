import { reactive } from 'vue'
import type { ComposerImageDraft } from './useComposerImages'

export type ComposerDraftSnapshot = ComposerImageDraft & {
  text: string
  goalMode?: boolean
  fileAttachments: Array<{ label: string; path: string; fsPath: string }>
  skills: Array<{ name: string; path: string }>
}

export function hasComposerDraftContent(draft: ComposerDraftSnapshot): boolean {
  return draft.text.trim().length > 0
    || draft.imageUrls.length > 0
    || Boolean(draft.imageFiles?.length)
    || Boolean(draft.incompleteImages?.length)
    || draft.fileAttachments.length > 0
    || draft.skills.length > 0
    || draft.goalMode === true
}

/** New chats share model/permission state but never a project's draft. */
export function newThreadDraftId(cwd: string): string {
  const project = cwd.trim()
  return project ? '__new-thread__:' + project : '__new-thread__'
}

export function getDraftStorageKey(threadId: string): string {
  return 'codex-web-local.thread-draft.v1.' + threadId
}

/** The composer folder picker can assign a fresh, unbound draft to an empty project. */
export function assignProjectlessDraft(cwd: string, draft: ComposerDraftSnapshot): boolean {
  if (typeof window === 'undefined' || !cwd.trim() || draft.imageFiles?.length || !hasComposerDraftContent(draft)) return false
  const source = getDraftStorageKey(newThreadDraftId(''))
  const destination = getDraftStorageKey(newThreadDraftId(cwd))
  try {
    const raw = JSON.stringify(draft)
    if (window.localStorage.getItem(source) !== raw || window.localStorage.getItem(destination) !== null) return false
    window.localStorage.setItem(destination, raw)
    window.localStorage.removeItem(source)
    return true
  } catch {
    return false
  }
}

export function persistDraftForThread(threadId: string, payload: ComposerDraftSnapshot): void {
  // File IDs belong to an in-memory history edit, never the bottom composer.
  if (typeof window === 'undefined' || !threadId.trim() || payload.imageFiles?.length) return
  try {
    const key = getDraftStorageKey(threadId.trim())
    if (hasComposerDraftContent(payload)) window.localStorage.setItem(key, JSON.stringify(payload))
    else window.localStorage.removeItem(key)
  } catch {
    return
  }
}

/** A successful send can outlive the composer (e.g. navigation or an approval). */
export function discardStoredDraft(threadId: string, submitted: ComposerDraftSnapshot, textOnly = false): void {
  if (typeof window === 'undefined' || submitted.imageFiles?.length) return
  try {
    const key = getDraftStorageKey(threadId)
    if (window.localStorage.getItem(key) === JSON.stringify(submitted)) {
      if (textOnly) window.localStorage.setItem(key, JSON.stringify({ ...submitted, text: '', goalMode: false }))
      else window.localStorage.removeItem(key)
    }
  } catch {
    // Storage is optional in private browsing.
  }
}

/** Keep editing enabled while each conversation waits for its own send receipt. */
export function createDraftSubmissions() {
  const pending = reactive(new Map<string, boolean>())
  return {
    isPending: (threadId: string) => pending.has(threadId),
    noteEdit(threadId: string) {
      if (pending.has(threadId)) pending.set(threadId, true)
    },
    async submit(threadId: string, send: () => Promise<boolean>, clear: () => void): Promise<boolean> {
      if (!threadId || pending.has(threadId)) return false
      pending.set(threadId, false)
      try {
        const accepted = await send()
        if (accepted && !pending.get(threadId)) clear()
        return accepted
      } finally {
        pending.delete(threadId)
      }
    },
  }
}
