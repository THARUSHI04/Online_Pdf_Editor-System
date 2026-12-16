export function formatFileSize(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) {
    return `${(value / 1024).toFixed(0)} KB`
  }
  if (value < 1024 * 1024 * 1024) {
    return `${(value / (1024 * 1024)).toFixed(2)} MB`
  }
  return `${(value / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function formatDisplayDate(timestampMs) {
  return new Date(timestampMs).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

export function formatRelativeTime(timestampMs) {
  const diffMs = Math.max(0, Date.now() - timestampMs)
  const minutes = Math.floor(diffMs / 60000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.floor(hours / 24)
  if (days === 1) return 'Yesterday'
  return `${days} days ago`
}

export function sanitizeUser(row) {
  if (!row) return null
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    status: row.status,
    phone: row.phone || '',
    bio: row.bio || '',
    photoUrl: row.photo_path ? `/uploads/avatars/${row.photo_path}` : '',
    emailNotifications: Boolean(row.email_notifications),
    productUpdates: Boolean(row.product_updates),
    storageQuotaBytes: row.storage_quota_bytes ?? 104857600,
    storageQuota: formatFileSize(row.storage_quota_bytes ?? 104857600),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function sanitizeDocument(row, ownerName = undefined) {
  if (!row) return null
  const result = {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    type: row.type,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    size: formatFileSize(row.size_bytes),
    date: formatDisplayDate(row.created_at),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    folder: row.folder,
    favourite: Boolean(row.favourite),
    downloadUrl: `/api/documents/${row.id}/download`,
  }

  if (ownerName !== undefined) {
    result.owner = ownerName
  }

  return result
}

export function recordActivity(db, { userId = null, documentId = null, documentName, userName, action }) {
  db.prepare(
    `INSERT INTO activity_logs (user_id, document_id, document_name, user_name, action, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(userId, documentId, documentName, userName, action, Date.now())
}

export function paginateArray(items, query = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1)
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 20))
  const total = items.length
  const totalPages = Math.max(1, Math.ceil(total / limit))
  const start = (page - 1) * limit
  return {
    items: items.slice(start, start + limit),
    pagination: {
      page,
      limit,
      total,
      totalPages,
    },
  }
}
