export function persistentElapsedMs(startedAtMs: number | null, nowMs: number): number | null {
  if (startedAtMs === null || !Number.isFinite(startedAtMs)) return null
  return Math.max(0, nowMs - startedAtMs)
}

export function persistentRemainingMs(startedAtMs: number | null, durationMs: number | null, nowMs: number): number | null {
  if (startedAtMs === null || durationMs === null || !Number.isFinite(startedAtMs) || !Number.isFinite(durationMs)) return null
  const elapsed = Math.max(0, nowMs - startedAtMs)
  return Math.max(0, Math.ceil((durationMs - elapsed) / 1000) * 1000)
}

export function formatPersistentDuration(milliseconds: number, language = 'en'): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const isChinese = language.toLowerCase().startsWith('zh')
  if (isChinese) {
    if (hours > 0) return `${hours}小时 ${minutes}分钟 ${seconds}秒`
    if (minutes > 0) return `${minutes}分钟 ${seconds}秒`
    return `${seconds}秒`
  }
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}
