import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { createApiPerfLogWriter } from './apiPerfDiagnostics'

const tempDirectories: string[] = []

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

async function createHome(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'codes-api-perf-'))
  tempDirectories.push(path)
  return path
}

describe('API performance diagnostic log file', () => {
  it('does not create a file while diagnostics are disabled', async () => {
    const codexHome = await createHome()
    const writer = createApiPerfLogWriter({ enabled: false, codexHome })

    await writer.write('[codex-api-perf] private-payload')
    await writer.flush()

    expect(await readdir(codexHome)).toEqual([])
  })

  it('serializes concurrent appends, enforces mode 0600, and strips line breaks', async () => {
    const codexHome = await createHome()
    const writer = createApiPerfLogWriter({ enabled: true, codexHome })
    const lines = Array.from({ length: 40 }, (_, index) => `line-${String(index).padStart(2, '0')}\nsecond-line`)

    await Promise.all(lines.map((line) => writer.write(line)))
    await writer.flush()

    const path = join(codexHome, 'codes-api-perf.log')
    const output = await readFile(path, 'utf8')
    expect(output.split('\n').filter(Boolean)).toEqual(lines.map((line) => line.replaceAll('\n', ' ')))
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  })

  it('rotates within a bounded current and backup file size', async () => {
    const codexHome = await createHome()
    const writer = createApiPerfLogWriter({ enabled: true, codexHome, maxBytes: 1024, maxLineBytes: 128 })
    for (let index = 0; index < 80; index++) {
      await writer.write(`sample-${index.toString().padStart(3, '0')}-` + 'x'.repeat(100))
    }
    await writer.flush()

    const files = await readdir(codexHome)
    expect(files.sort()).toEqual(['codes-api-perf.log', 'codes-api-perf.log.1'])
    for (const name of files) {
      const path = join(codexHome, name)
      expect((await stat(path)).size).toBeLessThanOrEqual(1024)
      expect((await stat(path)).mode & 0o777).toBe(0o600)
    }
  })

  it('truncates a single diagnostic line to the configured byte cap', async () => {
    const codexHome = await createHome()
    const writer = createApiPerfLogWriter({ enabled: true, codexHome, maxBytes: 1024, maxLineBytes: 128 })
    await writer.write('x'.repeat(1000))
    await writer.flush()

    const output = await readFile(join(codexHome, 'codes-api-perf.log'), 'utf8')
    expect(Buffer.byteLength(output)).toBeLessThanOrEqual(129)
    expect(output.endsWith('\n')).toBe(true)
  })
})
