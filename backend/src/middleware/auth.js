import jwt from 'jsonwebtoken'
import { getPlatformSettings } from '../db/database.js'
import { HttpError } from './errorHandler.js'

function extractBearerToken(req) {
  const header = req.headers.authorization || ''
  if (!header.startsWith('Bearer ')) return null
  return header.slice(7).trim() || null
}

export function createAuthMiddleware(db, config) {
  function resolveSessionFromToken(token) {
    const payload = jwt.verify(token, config.jwtSecret)

    if (payload.jti) {
      const session = db
        .prepare(`SELECT * FROM sessions WHERE jti = ? AND revoked_at IS NULL AND expires_at > ?`)
        .get(payload.jti, Date.now())
      if (!session) {
        throw new HttpError(401, 'Session has been revoked or expired. Please log in again.')
      }
    }

    const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(Number(payload.sub))
    if (!user) {
      throw new HttpError(401, 'Authentication required. User account not found.')
    }
    if (user.status !== 'Active') {
      throw new HttpError(403, 'Your account is currently inactive. Please contact an administrator.')
    }
    return { user, jti: payload.jti || null }
  }

  function authenticate(req, _res, next) {
    try {
      const token = extractBearerToken(req)
      if (!token) {
        throw new HttpError(401, 'Authentication token is required.')
      }

      const { user, jti } = resolveSessionFromToken(token)
      const settings = getPlatformSettings(db)
      if (settings.maintenanceMode && user.role !== 'Admin') {
        throw new HttpError(503, 'Platform is currently in maintenance mode.')
      }

      req.user = user
      req.sessionJti = jti
      next()
    } catch (err) {
      if (err instanceof HttpError) return next(err)
      if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
        return next(new HttpError(401, 'Invalid or expired authentication token.'))
      }
      next(err)
    }
  }

  function optionalAuth(req, _res, next) {
    const token = extractBearerToken(req)
    if (!token) {
      req.user = null
      req.sessionJti = null
      return next()
    }

    try {
      const { user, jti } = resolveSessionFromToken(token)
      req.user = user
      req.sessionJti = jti
      next()
    } catch {
      req.user = null
      req.sessionJti = null
      next()
    }
  }

  function requireAdmin(req, _res, next) {
    if (!req.user || req.user.role !== 'Admin') {
      return next(new HttpError(403, 'Administrator access is required.'))
    }
    next()
  }

  return { authenticate, optionalAuth, requireAdmin }
}
