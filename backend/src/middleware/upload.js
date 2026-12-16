import crypto from 'node:crypto'
import fs from 'node:fs'
import multer from 'multer'
import { HttpError } from './errorHandler.js'

export const ALLOWED_DOC_EXTENSIONS = ['pdf', 'doc', 'docx', 'png', 'jpg', 'jpeg', 'xlsx']

function getExtension(filename = '') {
  const parts = filename.split('.')
  return parts.length > 1 ? parts.pop().toLowerCase() : ''
}

function isPdfFile(file) {
  return (
    file.mimetype === 'application/pdf' ||
    getExtension(file.originalname) === 'pdf'
  )
}

function isSupportedImage(file) {
  const ext = getExtension(file.originalname)
  return (
    ['image/jpeg', 'image/png'].includes(file.mimetype) ||
    ['jpg', 'jpeg', 'png'].includes(ext)
  )
}

export function createUploadMiddleware(config) {
  fs.mkdirSync(config.documentsUploadDir, { recursive: true })
  fs.mkdirSync(config.avatarsUploadDir, { recursive: true })

  const docStorage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, config.documentsUploadDir),
    filename: (_req, file, cb) => {
      const ext = getExtension(file.originalname)
      const suffix = ext ? `.${ext}` : ''
      cb(null, `${Date.now()}-${crypto.randomUUID()}${suffix}`)
    },
  })

  const avatarStorage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, config.avatarsUploadDir),
    filename: (_req, file, cb) => {
      const ext = getExtension(file.originalname) || 'png'
      cb(null, `avatar-${Date.now()}-${crypto.randomUUID()}.${ext}`)
    },
  })

  const documentUpload = multer({
    storage: docStorage,
    limits: { fileSize: config.maxFileSizeBytes },
    fileFilter: (_req, file, cb) => {
      const ext = getExtension(file.originalname)
      if (!ALLOWED_DOC_EXTENSIONS.includes(ext)) {
        return cb(
          new HttpError(
            400,
            'Unsupported file format. Please upload PDF, DOC, DOCX, PNG, JPG or XLSX files.'
          )
        )
      }
      cb(null, true)
    },
  })

  const avatarUpload = multer({
    storage: avatarStorage,
    limits: { fileSize: config.maxAvatarSizeBytes },
    fileFilter: (_req, file, cb) => {
      if (!file.mimetype.startsWith('image/')) {
        return cb(new HttpError(400, 'Please select a valid image file.'))
      }
      cb(null, true)
    },
  })

  const memoryStorage = multer.memoryStorage()

  const pdfMemoryUpload = multer({
    storage: memoryStorage,
    limits: { fileSize: config.maxFileSizeBytes },
    fileFilter: (_req, file, cb) => {
      if (!isPdfFile(file)) {
        return cb(new HttpError(400, 'Please select PDF files only.'))
      }
      cb(null, true)
    },
  })

  const imageMemoryUpload = multer({
    storage: memoryStorage,
    limits: { fileSize: config.maxFileSizeBytes },
    fileFilter: (_req, file, cb) => {
      if (!isSupportedImage(file)) {
        return cb(new HttpError(400, 'Please select JPG or PNG images only.'))
      }
      cb(null, true)
    },
  })

  const editorMemoryUpload = multer({
    storage: memoryStorage,
    limits: { fileSize: config.maxFileSizeBytes },
    fileFilter: (_req, file, cb) => {
      if (file.fieldname === 'pdf' && !isPdfFile(file)) {
        return cb(new HttpError(400, 'Please upload a valid PDF file.'))
      }
      if (file.fieldname === 'image' && !isSupportedImage(file)) {
        return cb(new HttpError(400, 'Please choose a JPG or PNG image.'))
      }
      cb(null, true)
    },
  })

  return {
    documentUpload,
    avatarUpload,
    pdfMemoryUpload,
    imageMemoryUpload,
    editorMemoryUpload,
  }
}
