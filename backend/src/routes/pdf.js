import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import { getUserStorageUsedBytes } from '../db/database.js'
import { HttpError } from '../middleware/errorHandler.js'
import {
  compressPdf,
  editPdf,
  imagesToPdf,
  inspectPdf,
  mergePdfs,
  organizePdf,
  rotatePdf,
  splitPdf,
  updatePdfMetadata,
  watermarkPdf,
} from '../services/pdfService.js'
import { buildContentDisposition, hasValidMagicBytes } from '../utils/fileSecurity.js'
import { formatFileSize, recordActivity, sanitizeDocument } from '../utils/formatters.js'

function assertPdfMagicBytes(file) {
  if (!hasValidMagicBytes(file.buffer, 'pdf')) {
    throw new HttpError(400, `File "${file.originalname}" is not a valid PDF document.`)
  }
}

function assertImageMagicBytes(file) {
  const isPng = hasValidMagicBytes(file.buffer, 'png')
  const isJpg = hasValidMagicBytes(file.buffer, 'jpg')
  if (!isPng && !isJpg) {
    throw new HttpError(400, `File "${file.originalname}" is not a valid PNG or JPG image.`)
  }
}

function saveOutputDocumentIfRequested(db, config, req, buffer, filename) {
  const shouldSave =
    req.query.save === 'true' || req.body?.save === 'true' || req.body?.save === true
  if (!shouldSave || !req.user) return null

  const used = getUserStorageUsedBytes(db, req.user.id)
  if (used + buffer.length > req.user.storage_quota_bytes) {
    throw new HttpError(
      413,
      `Storage quota exceeded. Available: ${formatFileSize(
        Math.max(0, req.user.storage_quota_bytes - used)
      )}.`
    )
  }

  fs.mkdirSync(config.documentsUploadDir, { recursive: true })
  const storageName = `${Date.now()}-${crypto.randomUUID()}.pdf`
  fs.writeFileSync(path.join(config.documentsUploadDir, storageName), buffer)

  const now = Date.now()
  const folder = String(req.body?.folder || 'My Uploads').trim() || 'My Uploads'
  const info = db
    .prepare(
      `INSERT INTO documents (user_id, name, type, mime_type, size_bytes, storage_path, folder, favourite, created_at, updated_at)
       VALUES (?, ?, 'PDF', 'application/pdf', ?, ?, ?, 0, ?, ?)`
    )
    .run(req.user.id, filename, buffer.length, storageName, folder, now, now)

  const docId = info.lastInsertRowid
  db.prepare(
    `INSERT INTO document_versions (document_id, version_number, size_bytes, storage_path, note, created_at)
     VALUES (?, 1, ?, ?, 'Generated via PDF tool', ?)`
  ).run(docId, buffer.length, storageName, now)

  const row = db.prepare(`SELECT * FROM documents WHERE id = ?`).get(docId)
  return sanitizeDocument(row)
}

function saveNewDocumentVersion(db, config, doc, buffer, note) {
  fs.mkdirSync(config.documentsUploadDir, { recursive: true })
  const storageName = `${Date.now()}-${crypto.randomUUID()}.pdf`
  fs.writeFileSync(path.join(config.documentsUploadDir, storageName), buffer)

  const now = Date.now()
  const latestVersion = db
    .prepare(
      `SELECT COALESCE(MAX(version_number), 0) AS maxVer FROM document_versions WHERE document_id = ?`
    )
    .get(doc.id).maxVer

  const nextVersion = latestVersion + 1
  db.prepare(
    `INSERT INTO document_versions (document_id, version_number, size_bytes, storage_path, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(doc.id, nextVersion, buffer.length, storageName, note, now)

  db.prepare(
    `UPDATE documents SET size_bytes = ?, storage_path = ?, updated_at = ? WHERE id = ?`
  ).run(buffer.length, storageName, now, doc.id)

  return {
    versionNumber: nextVersion,
    document: sanitizeDocument(db.prepare(`SELECT * FROM documents WHERE id = ?`).get(doc.id)),
  }
}

function sendPdfResult(db, config, req, res, { buffer, filename, action, pageCount, extraHeaders = {}, extraJson = {}, savedOverride = null }) {
  const savedDoc = savedOverride ?? saveOutputDocumentIfRequested(db, config, req, buffer, filename)

  recordActivity(db, {
    userId: req.user?.id || null,
    documentId: savedDoc?.id || null,
    documentName: filename,
    userName: req.user?.name || 'Guest',
    action,
  })

  if (req.query.response === 'json') {
    return res.status(savedDoc ? 201 : 200).json({
      filename,
      sizeBytes: buffer.length,
      ...(pageCount !== undefined ? { pageCount } : {}),
      ...(savedDoc ? { document: savedDoc } : {}),
      ...extraJson,
      dataBase64: buffer.toString('base64'),
    })
  }

  if (savedDoc) {
    res.setHeader('X-Document-Id', String(savedDoc.id))
  }
  if (pageCount !== undefined) {
    res.setHeader('X-Page-Count', String(pageCount))
  }
  for (const [header, value] of Object.entries(extraHeaders)) {
    res.setHeader(header, String(value))
  }
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', buildContentDisposition(filename))
  return res.send(buffer)
}

export function createPdfRouter(
  db,
  config,
  { optionalAuth },
  { pdfMemoryUpload, imageMemoryUpload, editorMemoryUpload }
) {
  const router = express.Router()

  router.use(optionalAuth)

  router.post('/inspect', pdfMemoryUpload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'Please upload a PDF file.')
      }
      assertPdfMagicBytes(req.file)
      const info = await inspectPdf(req.file.buffer)
      res.json(info)
    } catch (err) {
      next(err)
    }
  })

  router.post('/merge', pdfMemoryUpload.array('files', 20), async (req, res, next) => {
    try {
      const files = req.files || []
      files.forEach(assertPdfMagicBytes)
      const buffer = await mergePdfs(files.map((f) => f.buffer))
      sendPdfResult(db, config, req, res, {
        buffer,
        filename: 'docuflow-merged.pdf',
        action: 'Converted',
      })
    } catch (err) {
      next(err)
    }
  })

  router.post('/split', pdfMemoryUpload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'Please upload a PDF file.')
      }
      assertPdfMagicBytes(req.file)
      const { buffer, pageCount } = await splitPdf(req.file.buffer, req.body?.pageRange)
      sendPdfResult(db, config, req, res, {
        buffer,
        filename: `split-${req.file.originalname}`,
        action: 'Converted',
        pageCount,
      })
    } catch (err) {
      next(err)
    }
  })

  router.post('/rotate', pdfMemoryUpload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'Please upload a PDF file.')
      }
      assertPdfMagicBytes(req.file)
      const buffer = await rotatePdf(
        req.file.buffer,
        req.body?.rotation ?? req.body?.angle ?? 90,
        req.body?.pageRange || ''
      )
      sendPdfResult(db, config, req, res, {
        buffer,
        filename: `rotated-${req.file.originalname}`,
        action: 'Converted',
      })
    } catch (err) {
      next(err)
    }
  })

  router.post('/organize', pdfMemoryUpload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'Please upload a PDF file.')
      }
      assertPdfMagicBytes(req.file)
      const buffer = await organizePdf(req.file.buffer, req.body?.order)
      sendPdfResult(db, config, req, res, {
        buffer,
        filename: `organized-${req.file.originalname}`,
        action: 'Converted',
      })
    } catch (err) {
      next(err)
    }
  })

  router.post('/compress', pdfMemoryUpload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'Please upload a PDF file.')
      }
      assertPdfMagicBytes(req.file)
      const stripMetadata =
        req.body?.stripMetadata === true || req.body?.stripMetadata === 'true'
      const result = await compressPdf(req.file.buffer, { stripMetadata })
      sendPdfResult(db, config, req, res, {
        buffer: result.buffer,
        filename: `compressed-${req.file.originalname}`,
        action: 'Processed',
        extraHeaders: {
          'X-Original-Size': result.originalSizeBytes,
          'X-Compressed-Size': result.compressedSizeBytes,
          'X-Saved-Percent': result.savedPercent,
        },
        extraJson: {
          originalSizeBytes: result.originalSizeBytes,
          compressedSizeBytes: result.compressedSizeBytes,
          savedPercent: result.savedPercent,
        },
      })
    } catch (err) {
      next(err)
    }
  })

  router.post('/watermark', pdfMemoryUpload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'Please upload a PDF file.')
      }
      assertPdfMagicBytes(req.file)
      const buffer = await watermarkPdf(req.file.buffer, req.body || {})
      sendPdfResult(db, config, req, res, {
        buffer,
        filename: `watermarked-${req.file.originalname}`,
        action: 'Processed',
      })
    } catch (err) {
      next(err)
    }
  })

  router.post('/metadata', pdfMemoryUpload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) {
        throw new HttpError(400, 'Please upload a PDF file.')
      }
      assertPdfMagicBytes(req.file)
      const buffer = await updatePdfMetadata(req.file.buffer, req.body || {})
      sendPdfResult(db, config, req, res, {
        buffer,
        filename: `updated-${req.file.originalname}`,
        action: 'Edited',
      })
    } catch (err) {
      next(err)
    }
  })

  router.post('/image-to-pdf', imageMemoryUpload.array('files', 30), async (req, res, next) => {
    try {
      const files = req.files || []
      files.forEach(assertImageMagicBytes)
      const buffer = await imagesToPdf(files)
      sendPdfResult(db, config, req, res, {
        buffer,
        filename: 'docuflow-images.pdf',
        action: 'Converted',
      })
    } catch (err) {
      next(err)
    }
  })

  router.post(
    '/edit',
    editorMemoryUpload.fields([
      { name: 'pdf', maxCount: 1 },
      { name: 'image', maxCount: 1 },
    ]),
    async (req, res, next) => {
      try {
        const pdfFile = req.files?.pdf?.[0]
        const imageFile = req.files?.image?.[0] || null
        if (imageFile) {
          assertImageMagicBytes(imageFile)
        }

        const documentId = req.body?.documentId ? Number(req.body.documentId) : null
        let sourceBuffer
        let outputName
        let savedDocRecord = null

        if (documentId) {
          if (!req.user) {
            throw new HttpError(401, 'Authentication is required to edit a saved document.')
          }
          savedDocRecord = db.prepare(`SELECT * FROM documents WHERE id = ?`).get(documentId)
          if (!savedDocRecord) {
            throw new HttpError(404, 'Document not found.')
          }
          if (savedDocRecord.user_id !== req.user.id && req.user.role !== 'Admin') {
            throw new HttpError(403, 'You do not have access to this document.')
          }
          if (!savedDocRecord.storage_path) {
            throw new HttpError(400, 'This seeded document has no binary file stored yet.')
          }
          const diskPath = path.join(config.documentsUploadDir, savedDocRecord.storage_path)
          if (!fs.existsSync(diskPath)) {
            throw new HttpError(404, 'Document file not found on disk.')
          }
          sourceBuffer = fs.readFileSync(diskPath)
          outputName = savedDocRecord.name
        } else if (pdfFile) {
          assertPdfMagicBytes(pdfFile)
          sourceBuffer = pdfFile.buffer
          outputName = `edited-${pdfFile.originalname}`
        } else {
          throw new HttpError(400, 'Please upload a PDF file or provide a documentId.')
        }

        const { buffer, pageCount } = await editPdf(sourceBuffer, req.body || {}, imageFile)

        let versioned = null
        if (savedDocRecord && req.body?.save !== 'false') {
          const actionLabel = String(req.body?.action || 'edit')
          versioned = saveNewDocumentVersion(
            db,
            config,
            savedDocRecord,
            buffer,
            `Editor action: ${actionLabel}`
          )
        }

        sendPdfResult(db, config, req, res, {
          buffer,
          filename: outputName,
          action: 'Edited',
          pageCount,
          extraHeaders: versioned ? { 'X-Document-Version': versioned.versionNumber } : {},
          extraJson: versioned ? { versionNumber: versioned.versionNumber } : {},
          savedOverride: versioned ? versioned.document : null,
        })
      } catch (err) {
        next(err)
      }
    }
  )

  return router
}
