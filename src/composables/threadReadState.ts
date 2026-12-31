import { getThreadSummary, updateThreadReadState } from '../api/codexGateway'
import type { UiThread, UiThreadReadState } from '../types/codex'

type Receipt = {
  state: UiThreadReadState | undefined
  generation: number
  previous?: string
  autoRead?: boolean
  pending?: boolean
}

export function createThreadReadState(onChange: (threadId: string) => void) {
  const receipts = new Map<string, Receipt>()
  let generation = 0

  function replace(id: string, state: UiThreadReadState | undefined) {
    const receipt = receipts.get(id)
    if (receipt?.state?.revision === state?.revision) return
    if (receipt) {
      // A temporarily unavailable receipt can return with the very same revision.
      receipt.previous = state ? receipt.state?.revision : undefined
      receipt.state = state
      receipt.generation = ++generation
      receipt.autoRead = false
    } else {
      receipts.set(id, { state, generation: ++generation })
    }
  }

  function adopt(threads: UiThread[], requestedAt = 0) {
    for (const { id, readState } of threads) {
      const receipt = receipts.get(id)
      if (receipt && (receipt.generation > requestedAt || readState && readState.revision === receipt.previous)) continue
      replace(id, readState)
    }
  }

  async function update(id: string, operation: 'read' | 'unread', expectedRevision: string) {
    const receipt = receipts.get(id)
    if (!receipt?.state || receipt.pending || receipt.state.revision !== expectedRevision
      || (operation === 'read') !== Boolean(receipt.state.firstUnread)) throw new Error('Read state changed')
    receipt.pending = true
    onChange(id)
    const current = () => receipts.get(id) === receipt && receipt.state?.revision === expectedRevision
    try {
      const result = await updateThreadReadState(id, operation, expectedRevision)
      if (current()) replace(id, result)
      else if (receipts.get(id) !== receipt || receipt.state?.revision !== result.revision) {
        throw new Error('Read state changed')
      }
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error('Could not update read state')
      if (current() && (('status' in error && error.status === 409) || /conflict|revision|stale/i.test(error.message))) {
        const summary = await getThreadSummary(id).catch(() => undefined)
        if (summary?.id === id && current()) replace(id, summary.readState)
      }
      throw error
    } finally {
      if (receipts.get(id) === receipt) {
        receipt.pending = false
        onChange(id)
      }
    }
  }

  function markSeen(id: string, revision: string | undefined) {
    const receipt = receipts.get(id)
    if (!receipt?.state?.firstUnread || receipt.state.revision !== revision || receipt.autoRead || receipt.pending) return
    receipt.autoRead = true
    void update(id, 'read', revision).catch(() => {})
  }

  return {
    get: (id: string) => receipts.get(id),
    snapshot: () => generation,
    forget: (id: string) => receipts.delete(id),
    clear: () => receipts.clear(),
    adopt,
    replace,
    update,
    markSeen,
  }
}
