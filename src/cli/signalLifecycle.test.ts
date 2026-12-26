import { once } from 'node:events'
import type { ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { createDrainingHttpServer } from './signalLifecycle'

type Runtime = ReturnType<typeof createDrainingHttpServer>

async function listen({ server }: Runtime): Promise<string> {
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('test server did not bind')
  return `http://127.0.0.1:${address.port}`
}

describe('CodeS signal lifecycle', () => {
  it('ends SSE immediately and drains an admitted submission before disposing', async () => {
    let stream: ServerResponse | undefined
    let finishSubmission: (res: ServerResponse) => void = () => {}
    const submission = new Promise<ServerResponse>((resolve) => { finishSubmission = resolve })
    const closeEventStreams = vi.fn(() => stream?.end())
    const dispose = vi.fn()
    const runtime = createDrainingHttpServer((req, res) => {
      if (req.url === '/events') {
        stream = res
        res.setHeader('Content-Type', 'text/event-stream')
        res.write('data: ready\n\n')
      } else {
        finishSubmission(res)
      }
    }, { closeEventStreams, dispose })

    const base = await listen(runtime)
    try {
      const events = await fetch(`${base}/events`)
      const pending = fetch(`${base}/rpc`, { method: 'POST', body: '{}' })
      const response = await submission
      const shutdown = runtime.shutdown()
      expect(runtime.shutdown()).toBe(shutdown)
      await expect(events.text()).resolves.toBe('data: ready\n\n')
      expect(dispose).not.toHaveBeenCalled()

      response.end('accepted')
      await expect((await pending).text()).resolves.toBe('accepted')
      await shutdown
      expect(closeEventStreams).toHaveBeenCalledOnce()
      expect(dispose).toHaveBeenCalledOnce()
    } finally {
      await runtime.shutdown()
      runtime.server.closeAllConnections()
    }
  })

  it('finishes shutdown at the drain deadline even if a response is stuck', async () => {
    let admit: (res: ServerResponse) => void = () => {}
    const admitted = new Promise<ServerResponse>((resolve) => { admit = resolve })
    const dispose = vi.fn()
    const runtime = createDrainingHttpServer((_req, res) => admit(res), {
      closeEventStreams: () => {},
      dispose,
      drainMs: 25,
    })
    const base = await listen(runtime)
    const abort = new AbortController()
    const pending = fetch(`${base}/rpc`, { signal: abort.signal }).catch(() => null)
    try {
      const response = await admitted
      const shutdown = runtime.shutdown()
      await Promise.resolve()
      expect(dispose).not.toHaveBeenCalled()
      await shutdown
      expect(response.writableEnded).toBe(false)
      expect(dispose).toHaveBeenCalledOnce()
    } finally {
      abort.abort()
      await runtime.shutdown()
      runtime.server.closeAllConnections()
      await pending
    }
  })
})
