import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import bcrypt from 'bcryptjs'

const MIGRATIONS = [
  {
    version: 1,
    name: 'initial_schema',
    sql: `
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'User' CHECK (role IN ('User', 'Admin')),
        status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
        phone TEXT NOT NULL DEFAULT '',
        bio TEXT NOT NULL DEFAULT 'I use DocuFlow to manage and organize my documents.',
        photo_path TEXT NOT NULL DEFAULT '',
        email_notifications INTEGER NOT NULL DEFAULT 1,
        product_updates INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
        size_bytes INTEGER NOT NULL DEFAULT 0,
        storage_path TEXT NOT NULL DEFAULT '',
        folder TEXT NOT NULL DEFAULT 'My Uploads',
        favourite INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
        document_id INTEGER REFERENCES documents(id) ON DELETE SET NULL,
        document_name TEXT NOT NULL,
        user_name TEXT NOT NULL,
        action TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS platform_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS password_resets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_documents_user_id ON documents(user_id);
      CREATE INDEX IF NOT EXISTS idx_documents_folder ON documents(folder);
      CREATE INDEX IF NOT EXISTS idx_activity_created_at ON activity_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_password_resets_token ON password_resets(token_hash);
    `,
  },
  {
    version: 2,
    name: 'sessions_versions_and_quotas',
    sql: `
      ALTER TABLE users ADD COLUMN storage_quota_bytes INTEGER NOT NULL DEFAULT 104857600;

      CREATE TABLE IF NOT EXISTS sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        jti TEXT NOT NULL UNIQUE,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS document_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        version_number INTEGER NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        storage_path TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_jti ON sessions(jti);
      CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_document_versions_doc_id ON document_versions(document_id);
    `,
  },
]

const DEFAULT_SETTINGS = {
  notificationsEnabled: 'true',
  maintenanceMode: 'false',
  publicRegistration: 'true',
}

function runMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `)

  const applied = new Set(
    db.prepare(`SELECT version FROM schema_migrations`).all().map((row) => row.version)
  )

  const insertMigration = db.prepare(
    `INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`
  )

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue
    db.exec('BEGIN')
    try {
      db.exec(migration.sql)
      insertMigration.run(migration.version, migration.name, Date.now())
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
}

export function initDatabase({
  dbPath,
  documentsUploadDir,
  avatarsUploadDir,
  defaultStorageQuotaBytes = 100 * 1024 * 1024,
  seed = true,
}) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }
  if (documentsUploadDir) {
    fs.mkdirSync(documentsUploadDir, { recursive: true })
  }
  if (avatarsUploadDir) {
    fs.mkdirSync(avatarsUploadDir, { recursive: true })
  }

  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON;')
  runMigrations(db)

  ensureDefaultSettings(db)
  if (seed) {
    seedInitialData(db, defaultStorageQuotaBytes)
  }

  return db
}

function ensureDefaultSettings(db) {
  const now = Date.now()
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?)`
  )
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    stmt.run(key, value, now)
  }
}

export function getPlatformSettings(db) {
  const rows = db.prepare(`SELECT key, value FROM platform_settings`).all()
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]))
  return {
    notificationsEnabled: map.notificationsEnabled !== 'false',
    maintenanceMode: map.maintenanceMode === 'true',
    publicRegistration: map.publicRegistration !== 'false',
  }
}

export function getUserStorageUsedBytes(db, userId) {
  return db
    .prepare(`SELECT COALESCE(SUM(size_bytes), 0) AS used FROM documents WHERE user_id = ?`)
    .get(userId).used
}

export function purgeExpiredRecords(db) {
  const now = Date.now()
  const cutoff = now - 24 * 3600 * 1000
  const resets = db
    .prepare(`DELETE FROM password_resets WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?)`)
    .run(now, cutoff)
  const sessions = db
    .prepare(`DELETE FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)`)
    .run(now, cutoff)

  return {
    purgedPasswordResets: resets.changes,
    purgedSessions: sessions.changes,
  }
}

function seedInitialData(db, defaultStorageQuotaBytes) {
  const existingCount = db.prepare(`SELECT COUNT(*) AS count FROM users`).get().count
  if (existingCount > 0) return

  const now = Date.now()
  const userHash = bcrypt.hashSync('password123', 10)
  const adminHash = bcrypt.hashSync('admin123', 10)

  const insertUser = db.prepare(
    `INSERT INTO users (name, email, password_hash, role, status, phone, bio, storage_quota_bytes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )

  const alexId = insertUser.run(
    'Alex Johnson',
    'alex@example.com',
    userHash,
    'User',
    'Active',
    '',
    'I use DocuFlow to manage and organize my documents.',
    defaultStorageQuotaBytes,
    now - 7 * 86400000,
    now - 7 * 86400000
  ).lastInsertRowid

  const danielId = insertUser.run(
    'Daniel Wilson',
    'daniel@example.com',
    adminHash,
    'Admin',
    'Active',
    '',
    'Platform administrator for DocuFlow.',
    defaultStorageQuotaBytes,
    now - 10 * 86400000,
    now - 10 * 86400000
  ).lastInsertRowid

  const sarahId = insertUser.run(
    'Sarah Williams',
    'sarah@example.com',
    userHash,
    'User',
    'Active',
    '',
    'Researcher and PDF editor user.',
    defaultStorageQuotaBytes,
    now - 5 * 86400000,
    now - 5 * 86400000
  ).lastInsertRowid

  insertUser.run(
    'Emma Davis',
    'emma@example.com',
    userHash,
    'User',
    'Inactive',
    '',
    'Inactive demo account.',
    defaultStorageQuotaBytes,
    now - 4 * 86400000,
    now - 4 * 86400000
  )

  const insertDoc = db.prepare(
    `INSERT INTO documents (user_id, name, type, mime_type, size_bytes, storage_path, folder, favourite, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )

  const doc1 = insertDoc.run(
    alexId,
    'Project Proposal.pdf',
    'PDF',
    'application/pdf',
    2516582,
    '',
    'Projects',
    1,
    now - 2 * 86400000,
    now - 2 * 86400000
  ).lastInsertRowid

  const doc2 = insertDoc.run(
    alexId,
    'Research Document.pdf',
    'PDF',
    'application/pdf',
    1887436,
    '',
    'University',
    0,
    now - 3 * 86400000,
    now - 3 * 86400000
  ).lastInsertRowid

  insertDoc.run(
    alexId,
    'Monthly Report.pdf',
    'PDF',
    'application/pdf',
    3355443,
    '',
    'Work',
    1,
    now - 4 * 86400000,
    now - 4 * 86400000
  )

  insertDoc.run(
    sarahId,
    'Research Paper.pdf',
    'PDF',
    'application/pdf',
    1887436,
    '',
    'University',
    0,
    now - 86400000,
    now - 86400000
  )

  const insertActivity = db.prepare(
    `INSERT INTO activity_logs (user_id, document_id, document_name, user_name, action, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )

  insertActivity.run(alexId, doc1, 'Project Proposal.pdf', 'Alex Johnson', 'Uploaded', now - 5 * 60000)
  insertActivity.run(sarahId, doc2, 'Research Paper.pdf', 'Sarah Williams', 'Converted', now - 20 * 60000)
  insertActivity.run(danielId, null, 'Business Plan.pdf', 'Daniel Wilson', 'Downloaded', now - 3600000)
}
