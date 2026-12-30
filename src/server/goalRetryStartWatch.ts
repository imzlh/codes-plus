import { watch, type FSWatcher } from 'node:fs'
import { lstat, type FileHandle } from 'node:fs/promises'
import {
  createNativeGoalRetryStartParser, openNativeGoalRetryStartCheckpoint, type NativeGoalRetryCheckpoint,
} from './goalRetryTurnAttribution.js'

const maximumPrefixBytes = 1024 * 1024
const readChunkBytes = 16 * 1024
const startupTimeoutMs = 30_000

/** Observe only the pre-activation file append until its strict Goal source is
 * available. No polling or raw-event subscription, and no reads after proof.
 * The completed verifier remains responsible for durable recovery links. */
export function watchNativeGoalRetryStart(
  checkpoint: NativeGoalRetryCheckpoint | undefined,
  onStarted: (turnId: string) => void,
  options: { timeoutMs?: number } = {},
): () => void {
  let stopped = false
  let watcher: FSWatcher | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let handle: FileHandle | undefined
  let reading = false
  let dirty = false
  let position = checkpoint?.offset ?? 0
  let readTotal = 0
  let trailing = Buffer.alloc(0)
  const parser = createNativeGoalRetryStartParser(checkpoint?.threadId ?? '')

  function stop(): void {
    if (stopped) return
    stopped = true
    watcher?.close()
    watcher = undefined
    clearTimeout(timer)
    timer = undefined
    trailing = Buffer.alloc(0)
    const opened = handle
    handle = undefined
    void opened?.close().catch(() => {})
  }

  async function readAppend(): Promise<void> {
    if (stopped || !checkpoint || !handle) return
    if (reading) { dirty = true; return }
    reading = true
    dirty = false
    const file = handle
    try {
      const currentPath = await lstat(checkpoint.path)
      const before = await file.stat()
      if (stopped) return
      if (!currentPath.isFile() || currentPath.isSymbolicLink() || currentPath.dev !== checkpoint.device
        || currentPath.ino !== checkpoint.inode || !before.isFile() || before.dev !== checkpoint.device
        || before.ino !== checkpoint.inode || before.size < position) { stop(); return }
      let status: 'pending' | 'proven' | 'invalid' = 'pending'
      while (!stopped && status !== 'proven' && position < before.size && readTotal < maximumPrefixBytes) {
        const bytes = Buffer.allocUnsafe(Math.min(readChunkBytes, before.size - position, maximumPrefixBytes - readTotal))
        const { bytesRead } = await file.read(bytes, 0, bytes.length, position)
        if (stopped) return
        if (!bytesRead) { stop(); return }
        position += bytesRead
        readTotal += bytesRead
        const buffer = trailing.length ? Buffer.concat([trailing, bytes.subarray(0, bytesRead)]) : bytes.subarray(0, bytesRead)
        const newline = buffer.lastIndexOf(10)
        if (newline >= 0) {
          status = parser.append(buffer.toString('utf8', 0, newline).split('\n'))
          if (status === 'invalid') { stop(); return }
          trailing = Buffer.from(buffer.subarray(newline + 1))
        } else trailing = buffer
      }
      if (stopped) return
      const after = await file.stat()
      const afterPath = await lstat(checkpoint.path)
      if (stopped) return
      if (after.size < before.size || after.dev !== checkpoint.device || after.ino !== checkpoint.inode
        || !afterPath.isFile() || afterPath.isSymbolicLink() || afterPath.dev !== checkpoint.device
        || afterPath.ino !== checkpoint.inode) { stop(); return }
      if (status === 'proven') {
        const turnId = parser.turnId()
        stop()
        if (turnId) onStarted(turnId)
      } else if (readTotal >= maximumPrefixBytes) stop()
      else if (after.size > position) dirty = true
    } catch { stop() } finally {
      reading = false
      if (dirty && !stopped) void readAppend()
    }
  }

  if (!checkpoint) { stop(); return stop }
  try {
    // Install before any await: append between setup and the initial read is
    // handled by that read, and a later append requests just its new bytes.
    watcher = watch(checkpoint.path, { persistent: false }, event => {
      if (event === 'rename') { stop(); return }
      if (handle) void readAppend()
      else dirty = true
    })
    watcher.on('error', stop)
    const timeout = options.timeoutMs
    timer = setTimeout(stop, typeof timeout === 'number' && Number.isFinite(timeout)
      ? Math.min(startupTimeoutMs, Math.max(1, timeout)) : startupTimeoutMs)
    timer.unref?.()
    void openNativeGoalRetryStartCheckpoint(checkpoint).then(opened => {
      if (stopped) { void opened?.close().catch(() => {}); return }
      if (!opened) { stop(); return }
      handle = opened
      void readAppend()
    }).catch(stop)
  } catch { stop() }
  return stop
}
