import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { getUserStorageUsedBytes } from '../db/database.js'
import { HttpError } from '../middleware/errorHandler.js'
import { validateBody } from '../middleware/validate.js'
import { verifyDiskFileMagicBytes } from '../utils/fileSecurity.js'
import { formatFileSize, sanitizeUser } from '../utils/formatters.js'

const updateProfileSchema = z.object({
  name: z.string().trim().min(1, 'Please enter your name and email address.').max(120),
  email: z.string().trim().email('Please enter a valid email address.').toLowerCase(),
  phone: z.string().trim().max(40).optional(),
  bio: z.string().trim().max(500).optional(),
})

const preferencesSchema = z.object({
  emailNotifications: z.boolean().optional(),
  productUpdates: z.boolean().optional(),
})

const passwordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Please complete all password fields.'),
    newPassword: z
      .string()
      .min(8, 'New password must contain at least 8 characters.')
      .max(128),
    confirmPassword: z.string().optional(),
  })
  .refine(
    (data) => data.confirmPassword === undefined || data.newPassword === data.confirmPassword,
    { message: 'New password and confirmation do not match.', path: ['confirmPassword'] }
  )

function removeAvatarFile(avatarsDir, filename) {
  if (!filename) return
  const target = path.join(avatarsDir, filename)
  if (fs.existsSync(target)) {
    fs.unlinkSync(target)
  }
}

export function createProfileRouter(db, config, { authenticate }, { avatarUpload }) {
  const router = express.Router()

  router.use(authenticate)

  router.get('/', (req, res) => {
    const storageUsedBytes = getUserStorageUsedBytes(db, req.user.id)
    res.json({
      user: sanitizeUser(req.user),
      storage: {
        usedBytes: storageUsedBytes,
        used: formatFileSize(storageUsedBytes),
        quotaBytes: req.user.storage_quota_bytes,
        quota: formatFileSize(req.user.storage_quota_bytes),
      },
    })
  })

  router.put('/', validateBody(updateProfileSchema), (req, res, next) => {
    try {
      const { name, email } = req.body
      const phone = req.body.phone ?? req.user.phone ?? ''
      const bio = req.body.bio ?? req.user.bio ?? ''

      if (email !== req.user.email) {
        const conflict = db
          .prepare(`SELECT id FROM users WHERE email = ? AND id != ?`)
          .get(email, req.user.id)
        if (conflict) {
          throw new HttpError(409, 'Email address is already in use.')
        }
      }

      db.prepare(
        `UPDATE users SET name = ?, email = ?, phone = ?, bio = ?, updated_at = ? WHERE id = ?`
      ).run(name, email, phone, bio, Date.now(), req.user.id)

      const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user.id)
      res.json({
        message: 'Your profile information has been saved successfully.',
        user: sanitizeUser(updated),
      })
    } catch (err) {
      next(err)
    }
  })

  router.patch('/preferences', validateBody(preferencesSchema), (req, res, next) => {
    try {
      const emailNotifications =
        req.body.emailNotifications !== undefined
          ? req.body.emailNotifications
            ? 1
            : 0
          : req.user.email_notifications
      const productUpdates =
        req.body.productUpdates !== undefined
          ? req.body.productUpdates
            ? 1
            : 0
          : req.user.product_updates

      db.prepare(
        `UPDATE users SET email_notifications = ?, product_updates = ?, updated_at = ? WHERE id = ?`
      ).run(emailNotifications, productUpdates, Date.now(), req.user.id)

      const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user.id)
      res.json({
        message: 'Preferences updated successfully.',
        user: sanitizeUser(updated),
      })
    } catch (err) {
      next(err)
    }
  })

  router.post('/photo', avatarUpload.single('photo'), (req, res, next) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'Please select an image file.')
      }

      const ext = (req.file.originalname.split('.').pop() || '').toLowerCase()
      const validImage =
        (['png', 'jpg', 'jpeg'].includes(ext) &&
          verifyDiskFileMagicBytes(req.file.path, ext)) ||
        verifyDiskFileMagicBytes(req.file.path, 'png') ||
        verifyDiskFileMagicBytes(req.file.path, 'jpg')

      if (!validImage) {
        fs.unlinkSync(req.file.path)
        throw new HttpError(400, 'Uploaded file is not a valid PNG or JPG image.')
      }

      removeAvatarFile(config.avatarsUploadDir, req.user.photo_path)

      db.prepare(`UPDATE users SET photo_path = ?, updated_at = ? WHERE id = ?`).run(
        req.file.filename,
        Date.now(),
        req.user.id
      )

      const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user.id)
      const user = sanitizeUser(updated)
      res.json({
        message: 'Profile picture updated successfully.',
        photoUrl: user.photoUrl,
        user,
      })
    } catch (err) {
      next(err)
    }
  })

  router.delete('/photo', (req, res, next) => {
    try {
      removeAvatarFile(config.avatarsUploadDir, req.user.photo_path)
      db.prepare(`UPDATE users SET photo_path = '', updated_at = ? WHERE id = ?`).run(
        Date.now(),
        req.user.id
      )
      const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.user.id)
      res.json({
        message: 'Profile picture removed.',
        user: sanitizeUser(updated),
      })
    } catch (err) {
      next(err)
    }
  })

  router.put('/password', validateBody(passwordSchema), (req, res, next) => {
    try {
      const { currentPassword, newPassword } = req.body
      if (!bcrypt.compareSync(currentPassword, req.user.password_hash)) {
        throw new HttpError(401, 'Current password is incorrect.')
      }

      const now = Date.now()
      const passwordHash = bcrypt.hashSync(newPassword, 10)
      db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).run(
        passwordHash,
        now,
        req.user.id
      )

      // Revoke other active sessions after password change
      if (req.sessionJti) {
        db.prepare(
          `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND jti != ? AND revoked_at IS NULL`
        ).run(now, req.user.id, req.sessionJti)
      }

      res.json({ message: 'Password updated successfully.' })
    } catch (err) {
      next(err)
    }
  })

  return router
}
