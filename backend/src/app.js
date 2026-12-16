import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import swaggerUi from 'swagger-ui-express'
import { config as defaultConfig, loadConfig } from './config/env.js'
import { initDatabase, purgeExpiredRecords } from './db/database.js'
import { buildOpenApiSpec } from './docs/openapi.js'
import { createAuthMiddleware } from './middleware/auth.js'
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js'
import { requestContextMiddleware } from './middleware/requestContext.js'
import { createUploadMiddleware } from './middleware/upload.js'
import { createAdminRouter } from './routes/admin.js'
import { createAuthRouter } from './routes/auth.js'
import { createDocumentsRouter } from './routes/documents.js'
import { createPdfRouter } from './routes/pdf.js'
import { createProfileRouter } from './routes/profile.js'
import { createEmailService } from './services/emailService.js'

export function createApp(overrides = {}) {
  const appConfig = Object.keys(overrides).length > 0 ? loadConfig(overrides) : defaultConfig
  const db = initDatabase({
    dbPath: appConfig.dbPath,
    documentsUploadDir: appConfig.documentsUploadDir,
    avatarsUploadDir: appConfig.avatarsUploadDir,
    defaultStorageQuotaBytes: appConfig.defaultStorageQuotaBytes,
    seed: overrides.seed ?? true,
  })

  const authMiddleware = createAuthMiddleware(db, appConfig)
  const uploadMiddleware = createUploadMiddleware(appConfig)
  const emailService = createEmailService(appConfig)
  const openApiSpec = buildOpenApiSpec(appConfig.port)

  const authRateLimiter = rateLimit({
    windowMs: appConfig.rateLimitWindowMs,
    max: appConfig.rateLimitAuthMax,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many authentication attempts. Please try again later.' },
  })

  const apiRateLimiter = rateLimit({
    windowMs: appConfig.rateLimitWindowMs,
    max: appConfig.rateLimitApiMax,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please slow down.' },
  })

  const app = express()

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  )
  app.use(
    cors({
      origin:
        appConfig.corsOrigin === '*'
          ? true
          : appConfig.corsOrigin.split(',').map((s) => s.trim()),
      credentials: true,
      exposedHeaders: [
        'X-Request-Id',
        'X-Document-Id',
        'X-Document-Version',
        'X-Page-Count',
        'X-Original-Size',
        'X-Compressed-Size',
        'X-Saved-Percent',
      ],
    })
  )
  app.use(requestContextMiddleware)
  app.use(express.json({ limit: '5mb' }))
  app.use(express.urlencoded({ extended: true }))

  app.use('/uploads/avatars', express.static(appConfig.avatarsUploadDir))

  app.get('/api/docs.json', (_req, res) => res.json(openApiSpec))
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec))

  app.use('/api', apiRateLimiter)

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'docuflow-backend',
      timestamp: new Date().toISOString(),
    })
  })

  app.use(
    '/api/auth',
    createAuthRouter(db, appConfig, authMiddleware, { emailService, authRateLimiter })
  )
  app.use('/api/profile', createProfileRouter(db, appConfig, authMiddleware, uploadMiddleware))
  app.use('/api/documents', createDocumentsRouter(db, appConfig, authMiddleware, uploadMiddleware))
  app.use('/api/pdf', createPdfRouter(db, appConfig, authMiddleware, uploadMiddleware))
  app.use('/api/admin', createAdminRouter(db, appConfig, authMiddleware))

  app.use(notFoundHandler)
  app.use(errorHandler)

  const cleanupInterval = setInterval(() => {
    try {
      purgeExpiredRecords(db)
    } catch {
      // ignore background cleanup errors
    }
  }, 60 * 60 * 1000)
  cleanupInterval.unref()

  app.locals.db = db
  app.locals.config = appConfig
  app.locals.emailService = emailService
  app.locals.cleanupInterval = cleanupInterval

  return app
}
