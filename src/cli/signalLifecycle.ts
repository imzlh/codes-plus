import { createServer, type RequestListener } from 'node:http'
import type { ServerInstance } from '../server/httpServer.js'

export function createDrainingHttpServer(listener: RequestListener, options: {
  rpc?: ServerInstance['rpc']
  closeEventStreams: () => void
  dispose: () => void | Promise<void>
  drainMs?: number
}) {
  let accepting = true
  let inFlight = 0
  let onDrained: (() => void) | undefined
  let shutdownPromise: Promise<void> | undefined

  const server = createServer((req, res) => {
    // Closing the listener alone does not block requests on existing sockets.
    if (!accepting) {
      res.writeHead(503, { Connection: 'close', 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'CodeS is shutting down. Reconnect and try again.' }))
      return
    }

    inFlight += 1
    const done = () => {
      res.off('finish', done)
      res.off('close', done)
      inFlight -= 1
      if (inFlight === 0) onDrained?.()
    }
    res.once('finish', done)
    res.once('close', done)
    listener(req, res)
  })
  if (options.rpc) server.on('upgrade', (request, socket, head) => {
    if (!options.rpc?.upgrade(request, socket, head)) socket.destroy()
  })

  function waitForRequests(): Promise<void> {
    if (inFlight === 0) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        onDrained = undefined
        resolve()
      }
      const timer = setTimeout(finish, options.drainMs ?? 5_000)
      onDrained = finish
    })
  }

  function shutdown(): Promise<void> {
    if (shutdownPromise) return shutdownPromise
    accepting = false
    const rpcDrained = options.rpc?.drain(options.drainMs)
    shutdownPromise = Promise.resolve().then(async () => {
      try {
        server.close()
        options.closeEventStreams()
        // Bun's close callback can also wait for idle keep-alive sockets.
        await Promise.all([waitForRequests(), rpcDrained])
      } finally {
        await options.dispose()
      }
    })
    return shutdownPromise
  }

  return { server, shutdown }
}
