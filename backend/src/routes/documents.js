import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { getUserStorageUsedBytes } from '../db/database.js'
import { HttpError } from '../middleware/errorHandler.js'
import {
  buildContentDisposition,
  verifyDiskFileMagicBytes,
} from '../utils/fileSecurity.js'
import {
  formatFileSize,
  paginateArray,
  recordActivity,
  sanitizeDocument,
} from '../utils/formatters.js'

const DEFAULT_FOLDERS = ['Projects', 'University', 'Work', 'My Uploads']

function resolveAuthorizedDocument(db, docId, user) {
  const doc = db.prepare(`SELECT * FROM documents WHERE id = ?`).get(Number(docId))
  if (!doc) {
    throw new HttpError(404, 'Document not found.')
  }
  if (doc.user_id !== user.id && user.role !== 'Admin') {
    throw new HttpError(403, 'You do not have access to this document.')
  }
  return doc
}

function cleanupUploadedFiles(files) {
  for (const file of files) {
    if (file?.path && fs.existsSync(file.path)) {
      fs.unlinkSync(file.path)
    }
  }
}

async function generatePlaceholderPdf(doc) {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([595, 842])
  const font = await pdf.embedFont(StandardFonts.HelveticaBold)
  const regular = await pdf.embedFont(StandardFonts.Helvetica)

  page.drawText('DocuFlow Document', {
    x: 50,
    y: 770,
    size: 22,
    font,
    color: rgb(0.44, 0.25, 0.85),
  })
  page.drawText(`Title: ${doc.name}`, { x: 50, y: 730, size: 13, font: regular })
  page.drawText(`Folder: ${doc.folder}`, { x: 50, y: 705, size: 12, font: regular })
  return Buffer.from(await pdf.save())
}

export function createDocumentsRouter(db, config, { authenticate }, { documentUpload }) {
  const router = express.Router()

  router.use(authenticate)

  router.get('/', (req, res) => {
    const filter = String(req.query.filter || 'all').toLowerCase()
    const folder = String(req.query.folder || 'All')
    const search = String(req.query.search || '').trim().toLowerCase()

    const allDocs = db
      .prepare(`SELECT * FROM documents WHERE user_id = ? ORDER BY created_at DESC`)
      .all(req.user.id)

    const folderNames = [...DEFAULT_FOLDERS]
    for (const doc of allDocs) {
      if (doc.folder && !folderNames.includes(doc.folder)) {
        folderNames.push(doc.folder)
      }
    }

    const folders = folderNames.map((name) => ({
      name,
      count: allDocs.filter((d) => d.folder === name).length,
    }))

    let result = allDocs
    if (filter === 'favourites' || filter === 'favorites') {
      result = result.filter((d) => Boolean(d.favourite))
    }
    if (folder !== 'All') {
      result = result.filter((d) => d.folder === folder)
    }
    if (search) {
      result = result.filter(
        (d) =>
          d.name.toLowerCase().includes(search) ||
          d.type.toLowerCase().includes(search) ||
          d.folder.toLowerCase().includes(search)
      )
    }
    if (filter === 'recent') {
      result = result.slice(0, 5)
    }

    const recentActivityCount = db
      .prepare(`SELECT COUNT(*) AS count FROM activity_logs WHERE user_id = ?`)
      .get(req.user.id).count

    const storageUsedBytes = allDocs.reduce((acc, doc) => acc + (doc.size_bytes || 0), 0)
    const { items: pagedDocs, pagination } = paginateArray(result, req.query)

    res.json({
      documents: pagedDocs.map((d) => sanitizeDocument(d)),
      folders,
      pagination,
      stats: {
        totalDocuments: allDocs.length,
        favouritesCount: allDocs.filter((d) => Boolean(d.favourite)).length,
        recentActivityCount,
        storageUsedBytes,
        storageUsed: formatFileSize(storageUsedBytes),
        storageQuotaBytes: req.user.storage_quota_bytes,
        storageQuota: formatFileSize(req.user.storage_quota_bytes),
      },
    })
  })

  router.post(
    '/',
    documentUpload.fields([
      { name: 'files', maxCount: 10 },
      { name: 'file', maxCount: 1 },
    ]),
    (req, res, next) => {
      const uploadedFiles = [
        ...(req.files?.files || []),
        ...(req.files?.file || []),
      ]

      try {
        if (uploadedFiles.length === 0) {
          throw new HttpError(400, 'Please upload at least one supported file.')
        }

        // Magic-byte verification for every uploaded file
        for (const file of uploadedFiles) {
          const ext = (file.originalname.split('.').pop() || '').toLowerCase()
          if (!verifyDiskFileMagicBytes(file.path, ext)) {
            cleanupUploadedFiles(uploadedFiles)
            throw new HttpError(
              400,
              `File "${file.originalname}" contents do not match its .${ext.toUpperCase()} extension.`
            )
          }
        }

        // Per-user storage quota enforcement
        const incomingBytes = uploadedFiles.reduce((sum, f) => sum + f.size, 0)
        const currentUsed = getUserStorageUsedBytes(db, req.user.id)
        if (currentUsed + incomingBytes > req.user.storage_quota_bytes) {
          cleanupUploadedFiles(uploadedFiles)
          throw new HttpError(
            413,
            `Storage quota exceeded. Available: ${formatFileSize(
              Math.max(0, req.user.storage_quota_bytes - currentUsed)
            )}.`
          )
        }

        const folder = String(req.body?.folder || 'My Uploads').trim() || 'My Uploads'
        const now = Date.now()
        const insertStmt = db.prepare(
          `INSERT INTO documents (user_id, name, type, mime_type, size_bytes, storage_path, folder, favourite, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        )
        const insertVersionStmt = db.prepare(
          `INSERT INTO document_versions (document_id, version_number, size_bytes, storage_path, note, created_at)
           VALUES (?, 1, ?, ?, 'Initial upload', ?)`
        )

        const created = uploadedFiles.map((file, idx) => {
          const ext = (file.originalname.split('.').pop() || 'FILE').toUpperCase()
          const timestamp = now + idx
          const info = insertStmt.run(
            req.user.id,
            file.originalname,
            ext,
            file.mimetype || 'application/octet-stream',
            file.size,
            file.filename,
            folder,
            timestamp,
            timestamp
          )
          const docId = info.lastInsertRowid
          insertVersionStmt.run(docId, file.size, file.filename, timestamp)

          const row = db.prepare(`SELECT * FROM documents WHERE id = ?`).get(docId)

          recordActivity(db, {
            userId: req.user.id,
            documentId: row.id,
            documentName: row.name,
            userName: req.user.name,
            action: 'Uploaded',
          })

          return sanitizeDocument(row)
        })

        const message =
          created.length === 1
            ? 'Document uploaded successfully!'
            : `${created.length} documents uploaded successfully!`

        res.status(201).json({
          message,
          documents: created,
        })
      } catch (err) {
        cleanupUploadedFiles(uploadedFiles)
        next(err)
      }
    }
  )

  router.get('/:id', (req, res, next) => {
    try {
      const doc = resolveAuthorizedDocument(db, req.params.id, req.user)
      res.json({ document: sanitizeDocument(doc) })
    } catch (err) {
      next(err)
    }
  })

  router.get('/:id/versions', (req, res, next) => {
    try {
      const doc = resolveAuthorizedDocument(db, req.params.id, req.user)
      const versions = db
        .prepare(
          `SELECT * FROM document_versions WHERE document_id = ? ORDER BY version_number DESC`
        )
        .all(doc.id)
        .map((v) => ({
          id: v.id,
          documentId: v.document_id,
          versionNumber: v.version_number,
          sizeBytes: v.size_bytes,
          size: formatFileSize(v.size_bytes),
          note: v.note,
          createdAt: v.created_at,
          downloadUrl: `/api/documents/${doc.id}/versions/${v.id}/download`,
        }))

      res.json({ versions })
    } catch (err) {
      next(err)
    }
  })

  router.get('/:id/versions/:versionId/download', (req, res, next) => {
    try {
      const doc = resolveAuthorizedDocument(db, req.params.id, req.user)
      const version = db
        .prepare(`SELECT * FROM document_versions WHERE id = ? AND document_id = ?`)
        .get(Number(req.params.versionId), doc.id)

      if (!version) {
        throw new HttpError(404, 'Document version not found.')
      }

      const diskPath = path.join(config.documentsUploadDir, version.storage_path)
      if (!fs.existsSync(diskPath)) {
        throw new HttpError(404, 'Version file no longer exists on disk.')
      }

      res.setHeader('Content-Disposition', buildContentDisposition(`v${version.version_number}-${doc.name}`))
      res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream')
      res.sendFile(diskPath)
    } catch (err) {
      next(err)
    }
  })

  router.get('/:id/download', async (req, res, next) => {
    try {
      const doc = resolveAuthorizedDocument(db, req.params.id, req.user)

      recordActivity(db, {
        userId: req.user.id,
        documentId: doc.id,
        documentName: doc.name,
        userName: req.user.name,
        action: 'Downloaded',
      })

      if (doc.storage_path) {
        const diskPath = path.join(config.documentsUploadDir, doc.storage_path)
        if (fs.existsSync(diskPath)) {
          res.setHeader('Content-Disposition', buildContentDisposition(doc.name))
          res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream')
          return res.sendFile(diskPath)
        }
      }

      const fallbackPdf = await generatePlaceholderPdf(doc)
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', buildContentDisposition(doc.name))
      res.send(fallbackPdf)
    } catch (err) {
      next(err)
    }
  })

  router.patch('/:id', (req, res, next) => {
    try {
      const doc = resolveAuthorizedDocument(db, req.params.id, req.user)

      const nextName =
        req.body?.name !== undefined ? String(req.body.name).trim() : doc.name
      if (!nextName) {
        throw new HttpError(400, 'Document name cannot be empty.')
      }

      const nextFolder =
        req.body?.folder !== undefined
          ? String(req.body.folder).trim() || 'My Uploads'
          : doc.folder

      let nextFavourite = doc.favourite
      if (req.body?.favourite !== undefined) {
        nextFavourite = req.body.favourite ? 1 : 0
      } else if (req.body?.toggleFavourite) {
        nextFavourite = doc.favourite ? 0 : 1
      }

      db.prepare(
        `UPDATE documents SET name = ?, folder = ?, favourite = ?, updated_at = ? WHERE id = ?`
      ).run(nextName, nextFolder, nextFavourite, Date.now(), doc.id)

      const updated = db.prepare(`SELECT * FROM documents WHERE id = ?`).get(doc.id)
      res.json({
        message: 'Document updated successfully.',
        document: sanitizeDocument(updated),
      })
    } catch (err) {
      next(err)
    }
  })

  router.delete('/:id', (req, res, next) => {
    try {
      const doc = resolveAuthorizedDocument(db, req.params.id, req.user)

      const versions = db
        .prepare(`SELECT storage_path FROM document_versions WHERE document_id = ?`)
        .all(doc.id)
      for (const v of versions) {
        if (v.storage_path) {
          const vp = path.join(config.documentsUploadDir, v.storage_path)
          if (fs.existsSync(vp)) fs.unlinkSync(vp)
        }
      }

      if (doc.storage_path) {
        const diskPath = path.join(config.documentsUploadDir, doc.storage_path)
        if (fs.existsSync(diskPath)) {
          fs.unlinkSync(diskPath)
        }
      }

      db.prepare(`DELETE FROM documents WHERE id = ?`).run(doc.id)
      recordActivity(db, {
        userId: req.user.id,
        documentId: null,
        documentName: doc.name,
        userName: req.user.name,
        action: 'Deleted',
      })

      res.json({ message: 'Document deleted successfully!' })
    } catch (err) {
      next(err)
    }
  })

  return router
}
