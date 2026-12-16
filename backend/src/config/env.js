import 'dotenv/config'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const backendRoot = path.resolve(__dirname, '../..')
const DEV_FALLBACK_SECRET = 'docuflow-dev-secret-change-in-production'

export function loadConfig(overrides = {}) {
  const nodeEnv = overrides.nodeEnv ?? process.env.NODE_ENV ?? 'development'
  const jwtSecret = overrides.jwtSecret ?? process.env.JWT_SECRET ?? DEV_FALLBACK_SECRET

  if (nodeEnv === 'production' && (!jwtSecret || jwtSecret === DEV_FALLBACK_SECRET)) {
    throw new Error('JWT_SECRET must be set to a strong secret when NODE_ENV=production.')
  }

  const uploadDir = path.resolve(
    backendRoot,
    overrides.uploadDir || process.env.UPLOAD_DIR || './uploads'
  )

  const dbPathRaw = overrides.dbPath ?? process.env.DB_PATH ?? './data/docuflow.db'
  const dbPath =
    dbPathRaw === ':memory:' ? ':memory:' : path.resolve(backendRoot, dbPathRaw)

  const maxFileSizeMb = Number(overrides.maxFileSizeMb ?? process.env.MAX_FILE_SIZE_MB) || 25
  const defaultQuotaMb =
    Number(overrides.defaultStorageQuotaMb ?? process.env.DEFAULT_STORAGE_QUOTA_MB) || 100

  return {
    backendRoot,
    port: Number(overrides.port ?? process.env.PORT ?? 5000),
    nodeEnv,
    jwtSecret,
    jwtExpiresIn: overrides.jwtExpiresIn ?? process.env.JWT_EXPIRES_IN ?? '7d',
    corsOrigin: overrides.corsOrigin ?? process.env.CORS_ORIGIN ?? 'http://localhost:5173',
    dbPath,
    uploadDir,
    documentsUploadDir: path.join(uploadDir, 'documents'),
    avatarsUploadDir: path.join(uploadDir, 'avatars'),
    maxFileSizeBytes: maxFileSizeMb * 1024 * 1024,
    maxAvatarSizeBytes: 2 * 1024 * 1024,
    defaultStorageQuotaBytes:
      overrides.defaultStorageQuotaBytes ?? defaultQuotaMb * 1024 * 1024,
    rateLimitWindowMs:
      Number(overrides.rateLimitWindowMs ?? process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
    rateLimitAuthMax:
      Number(overrides.rateLimitAuthMax ?? process.env.RATE_LIMIT_AUTH_MAX) || 30,
    rateLimitApiMax:
      Number(overrides.rateLimitApiMax ?? process.env.RATE_LIMIT_API_MAX) || 300,
    smtp: {
      host: overrides.smtpHost ?? process.env.SMTP_HOST ?? '',
      port: Number(overrides.smtpPort ?? process.env.SMTP_PORT ?? 587),
      user: overrides.smtpUser ?? process.env.SMTP_USER ?? '',
      pass: overrides.smtpPass ?? process.env.SMTP_PASS ?? '',
      from: overrides.smtpFrom ?? process.env.SMTP_FROM ?? 'no-reply@docuflow.local',
    },
  }
}

export const config = loadConfig()
