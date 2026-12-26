import { once } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { request, type IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, brotliDecompressSync, gzipSync, gunzipSync } from 'node:zlib'
import express from 'express'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createFrontendStaticMiddleware } from './frontendStatic'

const root = mkdtempSync(join(tmpdir(), 'codes-static-'))
const jsPath = '/assets/index-a1b2c3d4.js'
const cssPath = '/assets/app-e5f6a7b8.css'
const script = 'export const text = "' + '直播中 '.repeat(400) + '"'
const style = 'body { color: #ddd; }'
const app = express()
const listen = () => app.listen(0, '127.0.0.1')
let server: ReturnType<typeof listen>
let origin: string

beforeAll(async () => {
  mkdirSync(join(root, 'assets'))
  writeFileSync(join(root, 'index.html'), '<main>entry</main>')
  writeFileSync(join(root, jsPath), script)
  writeFileSync(join(root, jsPath + '.gz'), gzipSync(script))
  writeFileSync(join(root, jsPath + '.br'), brotliCompressSync(script))
  writeFileSync(join(root, cssPath), style)
  writeFileSync(join(root, cssPath + '.gz'), gzipSync(style))
  app.use(createFrontendStaticMiddleware(root))
  server = listen()
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('static test server did not bind')
  origin = 'http://127.0.0.1:' + address.port
})

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
  rmSync(root, { recursive: true, force: true })
})

async function get(path: string, encoding: string, etag?: string, method = 'GET') {
  const headers = { 'Accept-Encoding': encoding, ...(etag ? { 'If-None-Match': etag } : {}) }
  const req = request(origin + path, { method, headers, agent: false })
  req.end()
  const [res] = await once(req, 'response') as [IncomingMessage]
  const chunks: Buffer[] = []
  for await (const chunk of res) chunks.push(chunk)
  return { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }
}

describe('Vite asset delivery', () => {
  it('negotiates compression with correct MIME, weights, and private representations', async () => {
    const br = await get(jsPath + '?v=2', 'gzip, deflate, br, zstd')
    expect(br.status).toBe(200)
    expect(br.headers['content-encoding']).toBe('br')
    expect(br.headers['content-type']).toContain('javascript')
    expect(br.headers.vary).toContain('Accept-Encoding')
    expect(brotliDecompressSync(br.body).toString()).toBe(script)
    const gzip = await get(jsPath, 'br;q=0, gzip;q=1, identity;q=0.2')
    expect(gzip.headers['content-encoding']).toBe('gzip')
    expect(gunzipSync(gzip.body).toString()).toBe(script)
    const raw = await get(jsPath, 'br;q=0, gzip;q=0')
    expect(raw.headers['content-encoding']).toBeUndefined()
    expect(raw.headers.vary).toContain('Accept-Encoding')
    expect(raw.body.toString()).toBe(script)
    expect((await get(jsPath, '*;q=0')).status).toBe(406)
    expect((await get(jsPath + '.br', 'br')).status).toBe(404)
  })

  it('uses the next accepted representation if a sidecar is missing', async () => {
    const gzip = await get(cssPath, 'br, gzip')
    expect(gzip.headers['content-encoding']).toBe('gzip')
    expect(gzip.headers['content-type']).toContain('text/css')
    expect(gunzipSync(gzip.body).toString()).toBe(style)
    const identity = await get(cssPath, 'br')
    expect(identity.headers['content-encoding']).toBeUndefined()
    expect(identity.body.toString()).toBe(style)
    expect((await get(cssPath, 'br, identity;q=0')).status).toBe(406)
  })

  it('serves HEAD and conditional GET using the chosen representation', async () => {
    const first = await get(jsPath, 'br')
    const head = await get(jsPath, 'br', undefined, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.body.byteLength).toBe(0)
    expect(head.headers['content-length']).toBe(String(first.body.length))
    expect(head.headers.etag).toBe(first.headers.etag)
    const fresh = await get(jsPath, 'br', first.headers.etag)
    expect(fresh.status).toBe(304)
    expect(fresh.headers.vary).toContain('Accept-Encoding')
    expect(fresh.body.byteLength).toBe(0)
    expect((await get(jsPath, 'gzip', first.headers.etag)).status).toBe(200)
  })

  it('revalidates the entry document but caches versioned assets', async () => {
    const old = await get('/', 'gzip')
    expect(old.headers['cache-control']).toBe('no-cache')
    expect(old.headers['content-type']).toContain('text/html')
    const hashed = await get(cssPath, 'gzip')
    expect(hashed.headers['cache-control']).toBe('public, max-age=31536000, immutable')
    const replacement = '<main>latest entry</main>'
    writeFileSync(join(root, 'index.html'), replacement)
    const latest = await get('/', 'br', old.headers.etag)
    expect(latest.body.toString()).toBe(replacement)
  })
})
