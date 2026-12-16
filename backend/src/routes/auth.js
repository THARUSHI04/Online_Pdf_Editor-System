import crypto from 'node:crypto'
import express from 'express'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import { getPlatformSettings } from '../db/database.js'
import { HttpError } from '../middleware/errorHandler.js'
import { validateBody } from '../middleware/validate.js'
import { sanitizeUser } from '../utils/formatters.js'

const registerSchema = z
  .object({
    name: z.string().trim().min(1, 'Please complete all required fields.').max(120),
    email: z.string().trim().email('Please enter a valid email address.').toLowerCase(),
    password: z.string().min(6, 'Password must contain at least 6 characters.').max(128),
    confirmPassword: z.string().optional(),
  })
  .refine(
    (data) => data.confirmPassword === undefined || data.password === data.confirmPassword,
    { message: 'Passwords do not match.', path: ['confirmPassword'] }
  )

const loginSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').toLowerCase(),
  password: z.string().min(1, 'Please enter your email and password.'),
})

const forgotPasswordSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address.').toLowerCase(),
})

const resetPasswordSchema = z.object({
  token: z.string().trim().min(1, 'Reset token and new password are required.'),
  newPassword: z.string().min(6, 'Password must contain at least 6 characters.').max(128),
})

function issueSessionToken(db, user, config) {
  const jti = crypto.randomUUID()
  const token = jwt.sign(
    { sub: String(user.id), email: user.email, role: user.role, jti },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  )
  const decoded = jwt.decode(token)
  const expiresAt = decoded?.exp ? decoded.exp * 1000 : Date.now() + 7 * 86400000

  db.prepare(
    `INSERT INTO sessions (user_id, jti, expires_at, created_at) VALUES (?, ?, ?, ?)`
  ).run(user.id, jti, expiresAt, Date.now())

  return token
}

export function createAuthRouter(
  db,
  config,
  { authenticate },
  { emailService, authRateLimiter }
) {
  const router = express.Router()
  const limitAuth = authRateLimiter || ((_req, _res, next) => next())

  router.post('/register', limitAuth, validateBody(registerSchema), (req, res, next) => {
    try {
      const settings = getPlatformSettings(db)
      if (!settings.publicRegistration) {
        throw new HttpError(403, 'Public registration is currently disabled.')
      }

      const { name, email, password } = req.body
      const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(email)
      if (existing) {
        throw new HttpError(409, 'An account with this email already exists.')
      }

      const now = Date.now()
      const passwordHash = bcrypt.hashSync(password, 10)
      const result = db
        .prepare(
          `INSERT INTO users (name, email, password_hash, role, status, storage_quota_bytes, created_at, updated_at)
           VALUES (?, ?, ?, 'User', 'Active', ?, ?, ?)`
        )
        .run(name, email, passwordHash, config.defaultStorageQuotaBytes, now, now)

      const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(result.lastInsertRowid)
      const token = issueSessionToken(db, user, config)

      res.status(201).json({
        token,
        user: sanitizeUser(user),
      })
    } catch (err) {
      next(err)
    }
  })

  router.post('/login', limitAuth, validateBody(loginSchema), (req, res, next) => {
    try {
      const { email, password } = req.body

      const user = db.prepare(`SELECT * FROM users WHERE email = ?`).get(email)
      if (!user || !bcrypt.compareSync(password, user.password_hash)) {
        throw new HttpError(401, 'Invalid email or password.')
      }

      if (user.status !== 'Active') {
        throw new HttpError(403, 'Your account is currently inactive.')
      }

      const settings = getPlatformSettings(db)
      if (settings.maintenanceMode && user.role !== 'Admin') {
        throw new HttpError(503, 'Platform is currently in maintenance mode.')
      }

      const token = issueSessionToken(db, user, config)
      res.json({
        token,
        user: sanitizeUser(user),
      })
    } catch (err) {
      next(err)
    }
  })

  router.post('/logout', authenticate, (req, res) => {
    if (req.sessionJti) {
      db.prepare(`UPDATE sessions SET revoked_at = ? WHERE jti = ?`).run(
        Date.now(),
        req.sessionJti
      )
    }
    res.json({ message: 'Logged out successfully.' })
  })

  router.post('/logout-all', authenticate, (req, res) => {
    db.prepare(
      `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`
    ).run(Date.now(), req.user.id)
    res.json({ message: 'All active sessions have been revoked.' })
  })

  router.post(
    '/forgot-password',
    limitAuth,
    validateBody(forgotPasswordSchema),
    async (req, res, next) => {
      try {
        const { email } = req.body
        const user = db.prepare(`SELECT id, name, email FROM users WHERE email = ?`).get(email)
        let resetToken

        if (user) {
          resetToken = crypto.randomBytes(32).toString('hex')
          const tokenHash = crypto.createHash('sha256').update(resetToken).digest('hex')
          const now = Date.now()
          db.prepare(
            `INSERT INTO password_resets (user_id, token_hash, expires_at, created_at)
             VALUES (?, ?, ?, ?)`
          ).run(user.id, tokenHash, now + 3600000, now)

          if (emailService) {
            await emailService.sendPasswordResetEmail({
              to: user.email,
              name: user.name,
              resetToken,
            })
          }
        }

        res.json({
          message:
            'If an account with that email exists, password reset instructions have been sent.',
          ...(config.nodeEnv !== 'production' && resetToken ? { resetToken } : {}),
        })
      } catch (err) {
        next(err)
      }
    }
  )

  router.post('/reset-password', validateBody(resetPasswordSchema), (req, res, next) => {
    try {
      const { token, newPassword } = req.body
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
      const now = Date.now()
      const record = db
        .prepare(
          `SELECT * FROM password_resets
           WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`
        )
        .get(tokenHash, now)

      if (!record) {
        throw new HttpError(400, 'Reset token is invalid or has expired.')
      }

      const passwordHash = bcrypt.hashSync(newPassword, 10)
      db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(
        passwordHash,
        now,
        record.user_id
      )
      db.prepare(`UPDATE password_resets SET used_at = ? WHERE id = ?`).run(now, record.id)
      db.prepare(
        `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`
      ).run(now, record.user_id)

      res.json({ message: 'Password has been reset successfully.' })
    } catch (err) {
      next(err)
    }
  })

  router.get('/me', authenticate, (req, res) => {
    res.json({ user: sanitizeUser(req.user) })
  })

  return router
}
