import multer from 'multer'
import { logEvent } from '../utils/logger.js'

export class HttpError extends Error {
  constructor(status, message, details = undefined) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.details = details
  }
}

export function notFoundHandler(req, res) {
  res.status(404).json({
    error: `Route ${req.method} ${req.originalUrl} not found.`,
  })
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: 'Uploaded file exceeds the maximum allowed size.',
      })
    }
    return res.status(400).json({ error: err.message })
  }

  if (err instanceof SyntaxError && 'body' in err) {
    return res.status(400).json({ error: 'Invalid JSON request body.' })
  }

  if (err instanceof HttpError) {
    return res.status(err.status).json({
      error: err.message,
      ...(err.details ? { details: err.details } : {}),
    })
  }

  logEvent('error', 'unhandled_error', {
    requestId: req?.id,
    error: err?.message || String(err),
    stack: err?.stack,
  })
  res.status(500).json({ error: 'Internal server error.' })
}
