import { open, rename, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { ENV_KEYS, readBooleanEnvConfig } from '../config/env.js'

export const API_PERF_LOGGING_ENABLED = readBooleanEnvConfig(ENV_KEYS.apiPerfLogging, false)

const MAX_API_PERF_LOG_BYTES = 1024 * 1024
const MAX_API_PERF_LINE_BYTES = 4096

export type ApiPerfLogWriterOptions = {
  enabled: boolean
  codexHome: string
  maxBytes?: number
  maxLineBytes?: number
}

export type ApiPerfLogWriter = {
  write: (line: string) => Promise<void>
  flush: () => Promise<void>
  close: () => Promise<void>
}

function sanitizeDiagnosticLine(value: string, maxBytes: number): string {
  const normalized = value.replace(/[\u0000-\u001f\u007f]/gu, ' ')
  let result = ''
  let bytes = 0
  for (const character of normalized) {
    const size = Buffer.byteLength(character)
    if (bytes + size > maxBytes) break
    result += character
    bytes += size
  }
  return result
}

async function currentSize(path: string): Promise<number> {
  try {
    return (await stat(path)).size
  } catch {
    return 0
  }
}

export function createApiPerfLogWriter(options: ApiPerfLogWriterOptions): ApiPerfLogWriter {
  const path = join(options.codexHome, 'codes-api-perf.log')
  const backupPath = `${path}.1`
  const maxBytes = Math.max(1024, Math.floor(options.maxBytes ?? MAX_API_PERF_LOG_BYTES))
  const maxLineBytes = Math.max(128, Math.min(maxBytes - 1, Math.floor(options.maxLineBytes ?? MAX_API_PERF_LINE_BYTES)))
  let pending = Promise.resolve()
  let closed = false

  async function append(line: string): Promise<void> {
    if (!options.enabled || closed) return
    const safeLine = sanitizeDiagnosticLine(line, maxLineBytes)
    if (!safeLine) return
    const entry = `${safeLine}\n`
    const entryBytes = Buffer.byteLength(entry)
    if (await currentSize(path) + entryBytes > maxBytes) {
      await rm(backupPath, { force: true }).catch(() => {})
      await rename(path, backupPath).catch(() => {})
    }

    let file
    try {
      file = await open(path, 'a', 0o600)
      await file.chmod(0o600)
      await file.writeFile(entry, 'utf8')
    } finally {
      await file?.close()
    }
  }

  function write(line: string): Promise<void> {
    if (!options.enabled || closed) return Promise.resolve()
    // Serialize appends and rotation without holding up HTTP or WebSocket paths.
    pending = pending.then(() => append(line)).catch(() => {})
    return pending
  }

  async function flush(): Promise<void> {
    await pending
  }

  async function close(): Promise<void> {
    await flush()
    closed = true
  }

  return { write, flush, close }
}

const defaultWriter = createApiPerfLogWriter({
  enabled: API_PERF_LOGGING_ENABLED,
  codexHome: process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'),
})

export function logApiPerf(line: string): Promise<void> {
  const safeLine = sanitizeDiagnosticLine(line, MAX_API_PERF_LINE_BYTES)
  if (API_PERF_LOGGING_ENABLED) console.info(safeLine)
  return defaultWriter.write(safeLine)
}

export function flushApiPerfDiagnostics(): Promise<void> {
  return defaultWriter.flush()
}
