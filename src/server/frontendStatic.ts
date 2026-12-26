import express, { type RequestHandler } from 'express'

const hashedAsset = /^\/assets\/[\w.-]+-[\w-]{8}\.(js|css)(?:\.(br|gz))?$/u

/** Static files only. Leave HTML, public files, and all API routes out of compression. */
export function createFrontendStaticMiddleware(directory: string): RequestHandler {
  const serveStatic = express.static(directory, {
    setHeaders(res, file) {
      if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache')
    },
  })
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next()
    const path = req.path
    const match = hashedAsset.exec(path)
    if (!match) return serveStatic(req, res, next)
    if (match[2]) return res.status(404).end()
    const contentType = match[1] === 'css' ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8'

    res.vary('Accept-Encoding')
    const choices = ['br', 'gzip', 'identity']
    function sendVariant(): void {
      // Browser defaults list gzip before br with no weights. Prefer the smaller
      // Brotli representation in that case; honor explicit q values via Express.
      const preferBrotli = choices.includes('br') && !req.headers['accept-encoding']?.includes(';')
      const encoding = (preferBrotli && req.acceptsEncodings('br')) || req.acceptsEncodings(choices)
      if (!encoding) {
        res.status(406).end()
        return
      }
      const suffix = encoding === 'br' ? '.br' : encoding === 'gzip' ? '.gz' : ''
      res.sendFile(path + suffix, {
        root: directory, maxAge: '1y', immutable: true,
        headers: suffix ? {
          'Content-Encoding': encoding,
          'Content-Type': contentType,
        } : {},
      }, (error) => {
        if (!error || res.headersSent) return
        if (!('code' in error) || error.code !== 'ENOENT') return next(error)
        choices.splice(choices.indexOf(encoding), 1)
        if (suffix && choices.length) sendVariant()
        else next()
      })
    }
    sendVariant()
  }
}
