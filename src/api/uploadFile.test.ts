import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { uploadFile } from './codexGateway'

function mockUpload() {
  const request = {
    upload: {
      onprogress: vi.fn<(event: Pick<ProgressEvent, 'loaded' | 'total' | 'lengthComputable'>) => void>(),
      onload: vi.fn(),
    },
    open: vi.fn(),
    timeout: 0,
    send: vi.fn((_form: FormData) => {
      // XHR's native timeout covers the entire request, even if bytes are still moving.
      if (request.timeout > 0) setTimeout(() => request.ontimeout(), request.timeout)
    }),
    abort: vi.fn(() => request.onabort()),
    onload: vi.fn(),
    onerror: vi.fn(),
    ontimeout: vi.fn(),
    onabort: vi.fn(),
    status: 200,
    response: { path: '/tmp/photo.png' } as unknown,
  }
  vi.stubGlobal('XMLHttpRequest', vi.fn(function () { return request }))
  return request
}

const file = new File(['image'], 'photo.png', { type: 'image/png' })

describe('file uploads', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it.each([true, false])('allows 8 MiB at 1 Mbps with progress callbacks: %s', async (withCallbacks) => {
    const request = mockUpload()
    const total = 8 * 1024 * 1024
    const largeFile = new File([new Uint8Array(total)], 'sample.bin')
    request.response = { path: '/fixture/sample.bin' }
    const pending = uploadFile(largeFile, withCallbacks ? { onProgress: vi.fn(), onUploaded: vi.fn() } : undefined)
    for (let seconds = 1; seconds <= 68; seconds++) {
      vi.advanceTimersByTime(1000)
      request.upload.onprogress({ loaded: Math.min(total, seconds * 125_000), total, lengthComputable: true })
    }
    request.upload.onload()
    request.onload()
    await expect(pending).resolves.toBe('/fixture/sample.bin')
    expect(request.abort).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('aborts a connection that never sends a byte', async () => {
    const request = mockUpload()
    const pending = uploadFile(file)
    vi.advanceTimersByTime(60_000)
    expect(request.abort).toHaveBeenCalledTimes(1)
    await expect(pending).resolves.toBeNull()
  })

  it('times out from the last byte sent, ignoring repeated byte counts with no known total', async () => {
    const request = mockUpload()
    const pending = uploadFile(file)
    vi.advanceTimersByTime(30_000)
    const progress = { loaded: 1, total: 0, lengthComputable: false }
    request.upload.onprogress(progress)
    vi.advanceTimersByTime(59_999)
    request.upload.onprogress(progress)
    expect(request.abort).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(request.abort).toHaveBeenCalledTimes(1)
    await expect(pending).resolves.toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives the server a fresh, bounded response window after the upload completes', async () => {
    const request = mockUpload()
    const pending = uploadFile(file)
    vi.advanceTimersByTime(59_000)
    request.upload.onload()
    vi.advanceTimersByTime(59_999)
    expect(request.abort).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(request.abort).toHaveBeenCalledTimes(1)
    await expect(pending).resolves.toBeNull()
  })

  it('reports actual byte counts and waits for the server after sending the last byte', async () => {
    const request = mockUpload()
    const onProgress = vi.fn()
    const onUploaded = vi.fn()
    const completed = vi.fn()
    const pending = uploadFile(file, { onProgress, onUploaded }).then(completed)
    expect(request.open).toHaveBeenCalledWith('POST', '/codex-api/upload-file')
    expect(request.send.mock.calls[0][0].get('file')).toBe(file)
    request.upload.onprogress({ loaded: 13, total: 0, lengthComputable: false })
    request.upload.onprogress({ loaded: 47, total: 100, lengthComputable: true })
    expect(onProgress.mock.calls).toEqual([[13, null], [47, 100]])
    expect(onUploaded).not.toHaveBeenCalled()
    request.upload.onprogress({ loaded: 100, total: 100, lengthComputable: true })
    request.upload.onload()
    expect(onUploaded).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    expect(completed).not.toHaveBeenCalled()
    request.onload()
    await pending
    expect(completed).toHaveBeenCalledWith('/tmp/photo.png')
  })

  it('can cancel while waiting for a response even without computable progress', async () => {
    const request = mockUpload()
    const controller = new AbortController()
    const onUploaded = vi.fn()
    const pending = uploadFile(file, { signal: controller.signal, onUploaded })
    request.upload.onload()
    expect(onUploaded).toHaveBeenCalledTimes(1)
    controller.abort()
    expect(request.abort).toHaveBeenCalledTimes(1)
    await expect(pending).resolves.toBeNull()
    await expect(uploadFile(file, { signal: controller.signal })).resolves.toBeNull()
    expect(request.send).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cleans up on a synchronous send failure', async () => {
    const request = mockUpload()
    const controller = new AbortController()
    request.send.mockImplementationOnce(() => { throw new Error('Failed to send') })
    await expect(uploadFile(file, { signal: controller.signal })).resolves.toBeNull()
    controller.abort()
    expect(request.abort).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['onerror', 'ontimeout'] as const)('returns null on %s and releases the abort listener', async (event) => {
    const request = mockUpload()
    const controller = new AbortController()
    const pending = uploadFile(file, { signal: controller.signal })
    request[event]()
    await expect(pending).resolves.toBeNull()
    controller.abort()
    expect(request.abort).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([
    [413, { error: 'Payload too large' }, null],
    [500, { path: '/tmp/photo.png' }, null],
    [200, null, null],
    [200, { path: 42 }, null],
    [200, { path: ' ' }, null],
    [201, { path: '/tmp/photo.png' }, '/tmp/photo.png'],
  ] as const)('checks status %i and payload %j without callbacks', async (status, response, expected) => {
    const request = mockUpload()
    const pending = uploadFile(file)
    request.status = status
    request.response = response
    request.onload()
    await expect(pending).resolves.toBe(expected)
  })
})
