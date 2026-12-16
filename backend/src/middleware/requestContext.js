import crypto from 'node:crypto'
import { logEvent } from '../utils/logger.js'

export function requestContextMiddleware(req, res, next) {
  const requestId = req.headers['x-request-id'] || crypto.randomUUID()
  req.id = String(requestId)
  res.setHeader('X-Request-Id', req.id)

  const startedAt = Date.now()
  res.on('finish', () => {
    logEvent('info', 'http_request', {
      requestId: req.id,
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      durationMs: Date.now() - startedAt,
    })
  })

  next()
}
