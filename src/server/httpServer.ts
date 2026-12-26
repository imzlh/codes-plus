import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { existsSync } from 'node:fs'
import express, { type Express } from 'express'
import { createCodexBridgeMiddleware } from './codexAppServerBridge.js'
import { createAuthSession } from './authMiddleware.js'
import { createLocalResourceMiddleware } from './localResourceMiddleware.js'
import { createRpcWebSocket } from './rpcWs.js'
import { createFrontendStaticMiddleware } from './frontendStatic.js'
import { API_PERF_LOGGING_ENABLED, flushApiPerfDiagnostics, logApiPerf } from './apiPerfDiagnostics.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const distDir = join(__dirname, '..', '..', 'dist')
const spaEntryFile = join(distDir, 'index.html')

export type ServerOptions = {
  password?: string
}

export type ServerInstance = {
  app: Express
  rpc: ReturnType<typeof createRpcWebSocket>
  closeEventStreams: () => void
  dispose: () => Promise<void>
}

function renderFrontendMissingHtml(message: string, details?: string[]): string {
  const lines = details && details.length > 0 ? `<pre>${details.join('\n')}</pre>` : ''
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><title>CodeS Plus UI Error</title></head>',
    '<body>',
    `<h1>${message}</h1>`,
    lines,
    '<p>Redirecting to chat in 3 seconds...</p>',
    '<p><a href="/">Back to chat</a></p>',
    '<script>',
    'setTimeout(() => { window.location.assign("/") }, 3000)',
    '</script>',
    '</body>',
    '</html>',
  ].join('')
}

export function createServer(options: ServerOptions = {}): ServerInstance {
  const app = express()
  const bridge = createCodexBridgeMiddleware()
  const authSession = options.password ? createAuthSession(options.password) : null
  const rpc = createRpcWebSocket(bridge.dispatchRpc, authSession?.isRequestAuthorized, {
    enabled: API_PERF_LOGGING_ENABLED,
    log: logApiPerf,
  })

  // 1. Auth middleware (if password is set)
  if (authSession) {
    app.use(authSession.middleware)
  }

  // 2. Bridge middleware for /codex-api/*
  app.use(bridge)

  // 3. Local file/image browsing endpoints shared with the Vite dev server.
  const localResources = createLocalResourceMiddleware({ enabled: API_PERF_LOGGING_ENABLED, log: logApiPerf })
  app.use((req, res, next) => localResources(req, res, next))

  const hasFrontendAssets = existsSync(spaEntryFile)

  // 4. Static files from Vue build
  if (hasFrontendAssets) {
    app.use(createFrontendStaticMiddleware(distDir))
  }

  // 5. SPA fallback
  app.use((_req, res) => {
    if (!hasFrontendAssets) {
      res
        .status(503)
        .type('text/html; charset=utf-8')
        .send(
          renderFrontendMissingHtml('CodeS Plus web UI assets are missing.', [
            `Expected: ${spaEntryFile}`,
            'Run bun install --frozen-lockfile and bun run build:frontend in the project directory, then restart the web server.',
          ]),
        )
      return
    }

    res.setHeader('Cache-Control', 'no-cache')
    res.sendFile(spaEntryFile, (error) => {
      if (!error) return
      if (!res.headersSent) {
        res.status(404).type('text/html; charset=utf-8').send(renderFrontendMissingHtml('Frontend entry file not found.'))
      }
    })
  })

  return {
    app,
    rpc,
    closeEventStreams: () => bridge.closeEventStreams(),
    dispose: async () => {
      void rpc.drain(0)
      localResources.flushTrafficDiagnostics?.()
      localResources.dispose?.()
      bridge.dispose()
      await flushApiPerfDiagnostics()
    },
  }
}
