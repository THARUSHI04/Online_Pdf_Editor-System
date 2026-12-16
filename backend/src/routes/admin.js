import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import { z } from 'zod'
import { getPlatformSettings, purgeExpiredRecords } from '../db/database.js'
import { HttpError } from '../middleware/errorHandler.js'
import { validateBody } from '../middleware/validate.js'
import {
  formatFileSize,
  formatRelativeTime,
  paginateArray,
  recordActivity,
  sanitizeDocument,
  sanitizeUser,
} from '../utils/formatters.js'

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

const settingsSchema = z.object({
  notificationsEnabled: z.boolean().optional(),
  maintenanceMode: z.boolean().optional(),
  publicRegistration: z.boolean().optional(),
})

const quotaSchema = z.object({
  storageQuotaMb: z.number().min(1).max(102400),
})

export function createAdminRouter(db, config, { authenticate, requireAdmin }) {
  const router = express.Router()

  router.use(authenticate, requireAdmin)

  router.get('/overview', (_req, res) => {
    const userCounts = db
      .prepare(
        `SELECT
           COUNT(*) AS totalUsers,
           SUM(CASE WHEN status = 'Active' THEN 1 ELSE 0 END) AS activeUsers,
           SUM(CASE WHEN status = 'Inactive' THEN 1 ELSE 0 END) AS inactiveUsers
         FROM users`
      )
      .get()

    const docStats = db
      .prepare(
        `SELECT
           COUNT(*) AS totalDocuments,
           COALESCE(SUM(size_bytes), 0) AS storageUsedBytes
         FROM documents`
      )
      .get()

    const processedCount = db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM activity_logs
         WHERE action IN ('Converted', 'Edited', 'Processed')`
      )
      .get().count

    const weekAgo = Date.now() - 7 * 86400000
    const recentLogs = db
      .prepare(`SELECT created_at FROM activity_logs WHERE created_at >= ?`)
      .all(weekAgo)

    const countsByDay = Object.fromEntries(DAY_LABELS.map((day) => [day, 0]))
    for (const row of recentLogs) {
      const label = DAY_LABELS[new Date(row.created_at).getDay()]
      countsByDay[label] += 1
    }

    const orderedDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
    const weeklyActivity = orderedDays.map((day) => ({
      day,
      value: countsByDay[day],
    }))

    res.json({
      stats: {
        totalUsers: userCounts.totalUsers || 0,
        activeUsers: userCounts.activeUsers || 0,
        inactiveUsers: userCounts.inactiveUsers || 0,
        totalDocuments: docStats.totalDocuments || 0,
        pdfProcessed: processedCount || 0,
        storageUsedBytes: docStats.storageUsedBytes || 0,
        storageUsed: formatFileSize(docStats.storageUsedBytes || 0),
      },
      weeklyActivity,
    })
  })

  router.get('/users', (req, res) => {
    const search = String(req.query.search || '').trim().toLowerCase()
    const statusFilter = String(req.query.status || 'All')

    const rows = db
      .prepare(
        `SELECT u.*, COUNT(d.id) AS document_count
         FROM users u
         LEFT JOIN documents d ON d.user_id = u.id
         GROUP BY u.id
         ORDER BY u.created_at DESC`
      )
      .all()

    const filtered = rows
      .filter((u) => {
        const matchesSearch =
          !search ||
          u.name.toLowerCase().includes(search) ||
          u.email.toLowerCase().includes(search)
        const matchesStatus = statusFilter === 'All' || u.status === statusFilter
        return matchesSearch && matchesStatus
      })
      .map((u) => ({
        ...sanitizeUser(u),
        documents: u.document_count,
      }))

    const { items: users, pagination } = paginateArray(filtered, req.query)
    res.json({ users, pagination })
  })

  router.patch('/users/:id/status', (req, res, next) => {
    try {
      const targetId = Number(req.params.id)
      const target = db.prepare(`SELECT * FROM users WHERE id = ?`).get(targetId)
      if (!target) {
        throw new HttpError(404, 'User not found.')
      }
      if (target.id === req.user.id) {
        throw new HttpError(400, 'You cannot change your own active status.')
      }

      const nextStatus =
        req.body?.status === 'Active' || req.body?.status === 'Inactive'
          ? req.body.status
          : target.status === 'Active'
            ? 'Inactive'
            : 'Active'

      const now = Date.now()
      db.prepare(`UPDATE users SET status = ?, updated_at = ? WHERE id = ?`).run(
        nextStatus,
        now,
        targetId
      )

      if (nextStatus === 'Inactive') {
        db.prepare(
          `UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL`
        ).run(now, targetId)
      }

      const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(targetId)
      res.json({
        message: `User status updated to ${nextStatus}.`,
        user: sanitizeUser(updated),
      })
    } catch (err) {
      next(err)
    }
  })

  router.patch('/users/:id/role', (req, res, next) => {
    try {
      const targetId = Number(req.params.id)
      const role = req.body?.role
      if (role !== 'User' && role !== 'Admin') {
        throw new HttpError(400, "Role must be 'User' or 'Admin'.")
      }

      const target = db.prepare(`SELECT * FROM users WHERE id = ?`).get(targetId)
      if (!target) {
        throw new HttpError(404, 'User not found.')
      }
      if (target.id === req.user.id) {
        throw new HttpError(400, 'You cannot change your own role.')
      }

      db.prepare(`UPDATE users SET role = ?, updated_at = ? WHERE id = ?`).run(
        role,
        Date.now(),
        targetId
      )

      const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(targetId)
      res.json({
        message: `User role updated to ${role}.`,
        user: sanitizeUser(updated),
      })
    } catch (err) {
      next(err)
    }
  })

  router.patch('/users/:id/quota', validateBody(quotaSchema), (req, res, next) => {
    try {
      const targetId = Number(req.params.id)
      const target = db.prepare(`SELECT * FROM users WHERE id = ?`).get(targetId)
      if (!target) {
        throw new HttpError(404, 'User not found.')
      }

      const quotaBytes = Math.round(req.body.storageQuotaMb * 1024 * 1024)
      db.prepare(`UPDATE users SET storage_quota_bytes = ?, updated_at = ? WHERE id = ?`).run(
        quotaBytes,
        Date.now(),
        targetId
      )

      const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(targetId)
      res.json({
        message: 'User storage quota updated.',
        user: sanitizeUser(updated),
      })
    } catch (err) {
      next(err)
    }
  })

  router.get('/documents', (req, res) => {
    const search = String(req.query.search || '').trim().toLowerCase()

    const rows = db
      .prepare(
        `SELECT d.*, u.name AS owner_name
         FROM documents d
         JOIN users u ON u.id = d.user_id
         ORDER BY d.created_at DESC`
      )
      .all()

    const filtered = rows
      .filter(
        (row) =>
          !search ||
          row.name.toLowerCase().includes(search) ||
          row.owner_name.toLowerCase().includes(search)
      )
      .map((row) => sanitizeDocument(row, row.owner_name))

    const { items: documents, pagination } = paginateArray(filtered, req.query)
    res.json({ documents, pagination })
  })

  router.delete('/documents/:id', (req, res, next) => {
    try {
      const docId = Number(req.params.id)
      const doc = db.prepare(`SELECT * FROM documents WHERE id = ?`).get(docId)
      if (!doc) {
        throw new HttpError(404, 'Document not found.')
      }

      const versions = db
        .prepare(`SELECT storage_path FROM document_versions WHERE document_id = ?`)
        .all(docId)
      for (const v of versions) {
        if (v.storage_path) {
          const vp = path.join(config.documentsUploadDir, v.storage_path)
          if (fs.existsSync(vp)) fs.unlinkSync(vp)
        }
      }

      if (doc.storage_path) {
        const filePath = path.join(config.documentsUploadDir, doc.storage_path)
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath)
        }
      }

      db.prepare(`DELETE FROM documents WHERE id = ?`).run(docId)
      recordActivity(db, {
        userId: req.user.id,
        documentId: null,
        documentName: doc.name,
        userName: req.user.name,
        action: 'Deleted',
      })

      res.json({ message: 'Document deleted successfully.' })
    } catch (err) {
      next(err)
    }
  })

  router.get('/activity', (req, res) => {
    const rows = db.prepare(`SELECT * FROM activity_logs ORDER BY created_at DESC`).all()

    const mapped = rows.map((row) => ({
      id: row.id,
      name: row.document_name,
      user: row.user_name,
      action: row.action,
      time: formatRelativeTime(row.created_at),
      createdAt: row.created_at,
    }))

    const { items: activity, pagination } = paginateArray(mapped, req.query)
    res.json({ activity, pagination })
  })

  router.get('/settings', (_req, res) => {
    res.json({ settings: getPlatformSettings(db) })
  })

  router.put('/settings', validateBody(settingsSchema), (req, res, next) => {
    try {
      const current = getPlatformSettings(db)
      const nextSettings = {
        notificationsEnabled:
          req.body.notificationsEnabled ?? current.notificationsEnabled,
        maintenanceMode: req.body.maintenanceMode ?? current.maintenanceMode,
        publicRegistration: req.body.publicRegistration ?? current.publicRegistration,
      }

      const now = Date.now()
      const stmt = db.prepare(
        `INSERT INTO platform_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )

      for (const [key, val] of Object.entries(nextSettings)) {
        stmt.run(key, String(val), now)
      }

      res.json({
        message: 'Platform settings saved successfully.',
        settings: nextSettings,
      })
    } catch (err) {
      next(err)
    }
  })

  router.post('/maintenance/purge', (_req, res) => {
    const result = purgeExpiredRecords(db)
    res.json({
      message: 'Expired sessions and reset tokens purged.',
      ...result,
    })
  })

  return router
}
