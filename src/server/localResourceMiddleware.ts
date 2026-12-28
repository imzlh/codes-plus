import type { IncomingMessage, ServerResponse } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute } from 'node:path'
import {
  createDirectoryListingHtml,
  createTextEditorHtml,
  decodeBrowsePath,
  getLocalDirectoryListing,
  isTextEditableFile,
  normalizeLocalPath,
} from './localBrowseUi.js'

export type LocalResourceNext = (error?: unknown) => void

export type LocalResourceMiddleware = ((
  req: IncomingMessage,
  res: ServerResponse,
  next: LocalResourceNext,
) => void) & {
  flushTrafficDiagnostics?: () => void
  dispose?: () => void
}

export type LocalResourceTrafficOptions = {
  enabled?: boolean
  intervalMs?: number
  log?: (line: string) => void
}

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
}

const LOCAL_FILE_CONTENT_TYPES: Record<string, string> = {
  ...IMAGE_CONTENT_TYPES,
  '.aac': 'audio/aac',
  '.css': 'text/css; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.flac': 'audio/flac',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.m4a': 'audio/mp4',
  '.m4v': 'video/mp4',
  '.md': 'text/markdown; charset=utf-8',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.ogv': 'video/ogg',
  '.opus': 'audio/ogg',
  '.pdf': 'application/pdf',
  '.text': 'text/plain; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.xml': 'application/xml; charset=utf-8',
}

const MAX_LOCAL_IMAGE_TRAFFIC_BUCKETS = 8

function getResponseChunkByteLength(chunk: unknown, encoding?: BufferEncoding): number {
  if (typeof chunk === 'string') return Buffer.byteLength(chunk, encoding)
  if (chunk instanceof Uint8Array) return chunk.byteLength
  if (ArrayBuffer.isView(chunk)) return chunk.byteLength
  if (chunk instanceof ArrayBuffer) return chunk.byteLength
  return 0
}

function createLocalImageTrafficCollector(options: LocalResourceTrafficOptions) {
  const log = options.log ?? console.info
  const buckets = new Map<string, { requests: number; completed: number; aborted: number; applicationBodyBytes: number }>()
  let requests = 0
  let completed = 0
  let aborted = 0
  let applicationBodyBytes = 0

  function record(bucketName: string, bytes: number, wasCompleted: boolean): void {
    requests++
    applicationBodyBytes += bytes
    if (wasCompleted) completed++
    else aborted++
    let key = bucketName
    if (key !== 'other' && !buckets.has(key) && buckets.size >= MAX_LOCAL_IMAGE_TRAFFIC_BUCKETS - 1) key = 'other'
    const bucket = buckets.get(key) ?? { requests: 0, completed: 0, aborted: 0, applicationBodyBytes: 0 }
    bucket.requests++
    bucket.applicationBodyBytes += bytes
    if (wasCompleted) bucket.completed++
    else bucket.aborted++
    buckets.set(key, bucket)
  }

  function flush(): void {
    if (!requests) return
    const details = [...buckets.entries()]
      .map(([contentType, stats]) => `${contentType}:requests=${stats.requests},completed=${stats.completed},aborted=${stats.aborted},applicationBodyBytes=${stats.applicationBodyBytes}`)
      .join(';')
    log(`[codex-api-perf] local-image requests=${requests} completed=${completed} aborted=${aborted} applicationBodyBytes=${applicationBodyBytes} buckets=${details || 'other'}`)
    requests = 0
    completed = 0
    aborted = 0
    applicationBodyBytes = 0
    buckets.clear()
  }

  const timer = setInterval(flush, Math.max(1_000, options.intervalMs ?? 60_000))
  timer.unref()
  return { record, flush, dispose: () => clearInterval(timer) }
}

function trackLocalImageResponse(res: ServerResponse, bucket: string, record: (bucket: string, bytes: number, completed: boolean) => void): void {
  let applicationBodyBytes = 0
  let recorded = false
  const originalWrite = res.write.bind(res)
  const originalEnd = res.end.bind(res)
  res.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
    const resolvedEncoding = typeof encoding === 'string' ? encoding as BufferEncoding : undefined
    applicationBodyBytes += getResponseChunkByteLength(chunk, resolvedEncoding)
    return originalWrite(chunk as never, encoding as never, callback as never)
  }) as typeof res.write
  res.end = ((chunk?: unknown, encoding?: unknown, callback?: unknown) => {
    const resolvedEncoding = typeof encoding === 'string' ? encoding as BufferEncoding : undefined
    applicationBodyBytes += getResponseChunkByteLength(chunk, resolvedEncoding)
    return originalEnd(chunk as never, encoding as never, callback as never)
  }) as typeof res.end

  const finish = (completed: boolean) => {
    if (recorded) return
    recorded = true
    if (res.statusCode !== 200) return
    record(bucket, applicationBodyBytes, completed)
  }
  res.once('finish', () => finish(true))
  res.once('close', () => finish(false))
}

function getLocalFileContentType(localPath: string): string | undefined {
  return LOCAL_FILE_CONTENT_TYPES[extname(localPath).toLowerCase()]
}

function setJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(payload))
}

function setHtml(res: ServerResponse, statusCode: number, html: string): void {
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end(html)
}

function normalizeLocalImagePath(rawPath: string): string {
  return normalizeLocalPath(rawPath)
}

function isTruthyQueryFlag(value: string | null): boolean {
  return ['1', 'true', 'yes', 'on'].includes((value ?? '').toLowerCase())
}

function inlineFilename(localPath: string): string {
  const name = basename(localPath)
  const fallback = name.replace(/[^ -~]|["%\\]/gu, '_')
  const disposition = `inline; filename="${fallback}"`
  if (fallback === name) return disposition
  const encoded = encodeURIComponent(name).replace(/['()*]/gu, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())
  return `${disposition}; filename*=UTF-8''${encoded}`
}

type ByteRange = { start: number; end: number }

function parseByteRange(header: string, size: number): ByteRange | null {
  const match = /^bytes=(\d*)-(\d*)$/iu.exec(header.trim())
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1
  return start <= end ? { start, end } : null
}

function streamLocalFile(
  res: ServerResponse,
  localPath: string,
  notFoundMessage: string,
  range?: ByteRange,
): void {
  const stream = createReadStream(localPath, range)
  res.once('close', () => stream.destroy())
  stream.on('error', (error) => {
    if (res.headersSent) {
      res.destroy(error)
      return
    }
    res.removeHeader('Content-Length')
    res.removeHeader('Content-Range')
    setJson(res, 404, { error: notFoundMessage })
  })
  stream.pipe(res)
}

async function handleLocalImage(
  url: URL,
  res: ServerResponse,
  trackResponse?: (res: ServerResponse, bucket: string) => void,
): Promise<void> {
  const localPath = normalizeLocalImagePath(url.searchParams.get('path') ?? '')
  if (!localPath || !isAbsolute(localPath)) {
    setJson(res, 400, { error: 'Expected absolute local file path.' })
    return
  }

  const contentType = IMAGE_CONTENT_TYPES[extname(localPath).toLowerCase()]
  if (!contentType) {
    setJson(res, 415, { error: 'Unsupported image type.' })
    return
  }

  trackResponse?.(res, contentType)
  res.setHeader('Content-Type', contentType)
  res.setHeader('Cache-Control', 'private, max-age=300')
  streamLocalFile(res, localPath, 'Image file not found.')
}

async function handleLocalDirectories(url: URL, res: ServerResponse): Promise<void> {
  const localPath = normalizeLocalPath(url.searchParams.get('path') ?? '')
  if (!localPath || !isAbsolute(localPath)) {
    setJson(res, 400, { error: 'Expected absolute local directory path.' })
    return
  }

  try {
    const fileStat = await stat(localPath)
    if (!fileStat.isDirectory()) {
      setJson(res, 400, { error: 'Expected directory path.' })
      return
    }

    const data = await getLocalDirectoryListing(localPath, {
      showHidden: isTruthyQueryFlag(url.searchParams.get('showHidden')),
    })
    setJson(res, 200, { data })
  } catch {
    setJson(res, 404, { error: 'Directory not found.' })
  }
}

async function handleLocalFile(req: IncomingMessage, url: URL, res: ServerResponse): Promise<void> {
  const browse = url.pathname.startsWith('/codex-local-browse/')
  const localPath = browse
    ? decodeBrowsePath(url.pathname.slice('/codex-local-browse'.length))
    : normalizeLocalPath(url.searchParams.get('path') ?? '')
  if (!localPath || !isAbsolute(localPath)) {
    setJson(res, 400, { error: 'Expected absolute local file path.' })
    return
  }

  try {
    const fileStat = await stat(localPath)
    res.setHeader('Cache-Control', 'private, no-store')
    if (browse && fileStat.isDirectory()) {
      const newProjectName = url.searchParams.get('newProjectName') ?? ''
      setHtml(res, 200, await createDirectoryListingHtml(localPath, { newProjectName }))
      return
    }
    if (!fileStat.isFile()) {
      setJson(res, 404, { error: 'File not found.' })
      return
    }
    const { size } = fileStat
    const header = req.method === 'GET' && !req.headers['if-range'] ? req.headers.range : undefined
    const range = header ? parseByteRange(header, size) : undefined
    res.setHeader('Accept-Ranges', 'bytes')
    if (range === null) {
      res.statusCode = 416
      res.setHeader('Content-Range', `bytes */${size}`)
      res.end()
      return
    }

    res.setHeader('Content-Type', getLocalFileContentType(localPath) ?? 'application/octet-stream')
    res.setHeader('Content-Disposition', inlineFilename(localPath))
    res.setHeader('Content-Length', range ? range.end - range.start + 1 : size)
    if (range) {
      res.statusCode = 206
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`)
    }
    if (req.method === 'HEAD' || size === 0) {
      res.end()
      return
    }
    streamLocalFile(res, localPath, 'File not found.', range)
  } catch {
    setJson(res, 404, { error: 'File not found.' })
  }
}

async function handleLocalEditGet(url: URL, res: ServerResponse): Promise<void> {
  const localPath = decodeBrowsePath(url.pathname.slice('/codex-local-edit'.length))
  if (!localPath || !isAbsolute(localPath)) {
    setJson(res, 400, { error: 'Expected absolute local file path.' })
    return
  }

  try {
    const fileStat = await stat(localPath)
    if (!fileStat.isFile()) {
      setJson(res, 400, { error: 'Expected file path.' })
      return
    }

    setHtml(res, 200, await createTextEditorHtml(localPath))
  } catch {
    setJson(res, 404, { error: 'File not found.' })
  }
}

function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function handleLocalEditPut(req: IncomingMessage, url: URL, res: ServerResponse): Promise<void> {
  const localPath = decodeBrowsePath(url.pathname.slice('/codex-local-edit'.length))
  if (!localPath || !isAbsolute(localPath)) {
    setJson(res, 400, { error: 'Expected absolute local file path.' })
    return
  }
  if (!(await isTextEditableFile(localPath))) {
    setJson(res, 415, { error: 'Only text-like files are editable.' })
    return
  }

  try {
    const body = await readRequestBody(req)
    await writeFile(localPath, body.toString('utf8'), 'utf8')
    setJson(res, 200, { ok: true })
  } catch {
    setJson(res, 404, { error: 'File not found.' })
  }
}

export function createLocalResourceMiddleware(options: LocalResourceTrafficOptions = {}): LocalResourceMiddleware {
  const traffic = options.enabled ? createLocalImageTrafficCollector(options) : null
  const middleware = ((req, res, next) => {
    if (!req.url) {
      next()
      return
    }

    const method = req.method ?? 'GET'
    const url = new URL(req.url, 'http://localhost')

    const run = async (): Promise<boolean> => {
      if ((method === 'GET' || method === 'HEAD') && url.pathname === '/codex-local-image') {
        await handleLocalImage(url, res, traffic && method === 'GET'
          ? (response, bucket) => trackLocalImageResponse(response, bucket, traffic.record)
          : undefined)
        return true
      }
      if ((method === 'GET' || method === 'HEAD') && (url.pathname === '/codex-local-file' || url.pathname.startsWith('/codex-local-browse/'))) {
        await handleLocalFile(req, url, res)
        return true
      }
      if ((method === 'GET' || method === 'HEAD') && url.pathname === '/codex-local-directories') {
        await handleLocalDirectories(url, res)
        return true
      }
      if ((method === 'GET' || method === 'HEAD') && url.pathname.startsWith('/codex-local-edit/')) {
        await handleLocalEditGet(url, res)
        return true
      }
      if (method === 'PUT' && url.pathname.startsWith('/codex-local-edit/')) {
        await handleLocalEditPut(req, url, res)
        return true
      }
      return false
    }

    run()
      .then((handled) => {
        if (!handled) next()
      })
      .catch((error: unknown) => {
        next(error)
      })
  }) as LocalResourceMiddleware

  if (traffic) {
    middleware.flushTrafficDiagnostics = traffic.flush
    middleware.dispose = traffic.dispose
  }
  return middleware
}
