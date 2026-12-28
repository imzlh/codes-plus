import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeBrowsePath } from '../pathUtils.js'
import { createLocalResourceMiddleware } from './localResourceMiddleware'

let tempDir = ''

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'codex-local-resource-'))
})

afterEach(async () => {
  if (tempDir) {
    await rm(tempDir, { recursive: true, force: true })
    tempDir = ''
  }
})

async function createHarness(options: Parameters<typeof createLocalResourceMiddleware>[0] = {}): Promise<{
  baseUrl: string
  close: () => Promise<void>
  flushTrafficDiagnostics: () => void
}> {
  const middleware = createLocalResourceMiddleware(options)
  const server = createServer((req, res) => {
    middleware(req, res, () => {
      res.statusCode = 204
      res.end()
    })
  })

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })

  const address = server.address() as AddressInfo
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => closeServer(server),
    flushTrafficDiagnostics: () => middleware.flushTrafficDiagnostics?.(),
  }
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

describe('createLocalResourceMiddleware', () => {
  it('passes unmatched requests to the next handler', async () => {
    const { baseUrl, close } = await createHarness()
    try {
      const response = await fetch(`${baseUrl}/not-local-resource`)

      expect(response.status).toBe(204)
    } finally {
      await close()
    }
  })

  it('rejects non-absolute local image paths', async () => {
    const { baseUrl, close } = await createHarness()
    try {
      const response = await fetch(`${baseUrl}/codex-local-image?path=relative.png`)

      expect(response.status).toBe(400)
      await expect(response.json()).resolves.toEqual({ error: 'Expected absolute local file path.' })
    } finally {
      await close()
    }
  })

  it('serves local images with the expected content type and cache header', async () => {
    const imagePath = join(tempDir, 'image.png')
    await writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const { baseUrl, close } = await createHarness()
    try {
      const response = await fetch(`${baseUrl}/codex-local-image?path=${encodeURIComponent(imagePath)}`)

      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('image/png')
      expect(response.headers.get('cache-control')).toBe('private, max-age=300')
      expect(Buffer.from(await response.arrayBuffer())).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    } finally {
      await close()
    }
  })

  it('counts actual local image response body bytes without logging path or payload', async () => {
    const imagePath = join(tempDir, 'private-image.webp')
    const body = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x57, 0x45, 0x42, 0x50, 0x00, 0xff])
    await writeFile(imagePath, body)
    const log = vi.fn()
    const { baseUrl, close, flushTrafficDiagnostics } = await createHarness({ enabled: true, log })
    try {
      const response = await fetch(`${baseUrl}/codex-local-image?path=${encodeURIComponent(imagePath)}`)
      expect(response.status).toBe(200)
      expect(Buffer.from(await response.arrayBuffer())).toEqual(body)
      const head = await fetch(`${baseUrl}/codex-local-image?path=${encodeURIComponent(imagePath)}`, { method: 'HEAD' })
      expect(head.status).toBe(200)
      const unsupported = await fetch(`${baseUrl}/codex-local-image?path=${encodeURIComponent(join(tempDir, 'private.txt'))}`)
      expect(unsupported.status).toBe(415)
      const missing = await fetch(`${baseUrl}/codex-local-image?path=${encodeURIComponent(join(tempDir, 'missing.png'))}`)
      expect(missing.status).toBe(404)
      flushTrafficDiagnostics()

      expect(log).toHaveBeenCalledOnce()
      const summary = String(log.mock.calls[0]?.[0])
      expect(summary).toContain('local-image requests=1 completed=1 aborted=0 applicationBodyBytes=10')
      expect(summary).toContain('image/webp:requests=1')
      expect(summary).toContain('applicationBodyBytes=10')
      expect(summary).not.toContain(imagePath)
      expect(summary).not.toContain(body.toString('base64'))
    } finally {
      await close()
    }
  })

  it('keeps local image traffic diagnostics opt-in', async () => {
    const imagePath = join(tempDir, 'disabled.png')
    await writeFile(imagePath, Buffer.from('png-payload'))
    const log = vi.fn()
    const { baseUrl, close, flushTrafficDiagnostics } = await createHarness({ log })
    try {
      const response = await fetch(`${baseUrl}/codex-local-image?path=${encodeURIComponent(imagePath)}`)
      await response.arrayBuffer()
      flushTrafficDiagnostics()
      expect(log).not.toHaveBeenCalled()
    } finally {
      await close()
    }
  })

  it.each(['文档 #1 "a" (新).pdf', 'test%23.pdf'])('preserves %s and serves PDF metadata on HEAD', async (name) => {
    const path = join(tempDir, name)
    const content = '%PDF-1.7'
    await writeFile(path, content)
    const { baseUrl, close } = await createHarness()
    try {
      const url = `${baseUrl}/codex-local-file?path=${encodeURIComponent(path)}`
      const head = await fetch(url, { method: 'HEAD' })
      expect(head.status).toBe(200)
      expect(head.headers.get('content-type')).toBe('application/pdf')
      expect(head.headers.get('content-length')).toBe(String(content.length))
      expect(head.headers.get('accept-ranges')).toBe('bytes')
      expect(head.body).toBeNull()
      const response = await fetch(url)
      const disposition = response.headers.get('content-disposition') ?? ''
      expect(disposition).toMatch(/^inline; filename="[^"\r\n]+"; filename\*=UTF-8''/u)
      expect(decodeURIComponent(disposition.split("UTF-8''")[1]!)).toBe(name)
      await expect(response.text()).resolves.toBe(content)
    } finally {
      await close()
    }
  })

  it.each([
    ['browse', 'clip.mp4', 'video/mp4', 'bytes=3-5', '345', '3-5'],
    ['file', 'song.mp3', 'audio/mpeg', 'bytes=7-', '789', '7-9'],
    ['browse', 'clip.mp4', 'video/mp4', 'bytes=-2', '89', '8-9'],
    ['browse', 'note.txt', 'text/plain; charset=utf-8', 'bytes=0-65536', '0123456789', '0-9'],
  ])('streams %s %s as %s for %s', async (route, name, type, range, expected, bounds) => {
    const path = join(tempDir, name)
    await writeFile(path, '0123456789')
    const { baseUrl, close } = await createHarness()
    try {
      const url = route === 'browse'
        ? `${baseUrl}/codex-local-browse${encodeBrowsePath(path)}`
        : `${baseUrl}/codex-local-file?path=${encodeURIComponent(path)}`
      const response = await fetch(url, { headers: { Range: range } })
      expect(response.status).toBe(206)
      expect(response.headers.get('content-type')).toBe(type)
      expect(response.headers.get('content-range')).toBe(`bytes ${bounds}/10`)
      expect(response.headers.get('content-length')).toBe(String(expected.length))
      await expect(response.text()).resolves.toBe(expected)
    } finally {
      await close()
    }
  })

  it.each([['', 'bytes=0-65536'], ['0123', 'bytes=4-'], ['0123', 'bytes=-0']])(
    'reports the actual length for unsatisfiable ranges on %j with %s', async (content, range) => {
      const path = join(tempDir, 'notes.txt')
      await writeFile(path, content)
      const { baseUrl, close } = await createHarness()
      try {
        const response = await fetch(`${baseUrl}/codex-local-browse${encodeBrowsePath(path)}`, { headers: { Range: range } })
        expect(response.status).toBe(416)
        expect(response.headers.get('content-range')).toBe(`bytes */${content.length}`)
        await expect(response.text()).resolves.toBe('')
      } finally {
        await close()
      }
    },
  )

  it('returns directory listings and honors hidden directory filtering', async () => {
    await mkdir(join(tempDir, 'visible'))
    await mkdir(join(tempDir, '.hidden'))
    const { baseUrl, close } = await createHarness()
    try {
      const query = `path=${encodeURIComponent(tempDir)}`
      const visibleOnly = await fetch(`${baseUrl}/codex-local-directories?${query}`)
      const withHidden = await fetch(`${baseUrl}/codex-local-directories?${query}&showHidden=true`)

      await expect(visibleOnly.json()).resolves.toMatchObject({
        data: {
          entries: [{ name: 'visible', path: join(tempDir, 'visible') }],
        },
      })
      await expect(withHidden.json()).resolves.toMatchObject({
        data: {
          entries: [
            { name: '.hidden', path: join(tempDir, '.hidden') },
            { name: 'visible', path: join(tempDir, 'visible') },
          ],
        },
      })
    } finally {
      await close()
    }
  })

  it('keeps reserved characters in directory listing links for browsing and editing', async () => {
    const folder = join(tempDir, 'project #1?')
    await mkdir(folder)
    const filePath = join(folder, 'note #2?100%.txt')
    await writeFile(filePath, 'hello from browse', 'utf8')
    const { baseUrl, close } = await createHarness()
    try {
      const listing = await fetch(`${baseUrl}/codex-local-browse${encodeBrowsePath(folder)}?newProjectName=Example`)
      const html = await listing.text()
      const browseHref = html.match(/class="file-link" href="([^"]+)"/u)?.[1]
      const editHref = html.match(/href="([^"]+)" title="Edit"/u)?.[1]
      expect(browseHref).toContain('/project%20%231%3F/note%20%232%3F100%25.txt?newProjectName=Example')
      expect(editHref).toBe(browseHref?.replace('codex-local-browse', 'codex-local-edit'))
      const response = await fetch(`${baseUrl}${browseHref}`)

      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
      await expect(response.text()).resolves.toBe('hello from browse')
    } finally {
      await close()
    }
  })

  it('writes editable local text files', async () => {
    const filePath = join(tempDir, 'editable.md')
    await writeFile(filePath, 'before', 'utf8')
    const { baseUrl, close } = await createHarness()
    try {
      const response = await fetch(`${baseUrl}/codex-local-edit${encodeBrowsePath(filePath)}`, {
        method: 'PUT',
        body: 'after',
      })

      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toEqual({ ok: true })
      await expect(readFile(filePath, 'utf8')).resolves.toBe('after')
    } finally {
      await close()
    }
  })
})
