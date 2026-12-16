import fs from 'node:fs'

function startsWithBytes(buffer, bytes) {
  if (!buffer || buffer.length < bytes.length) return false
  for (let i = 0; i < bytes.length; i++) {
    if (buffer[i] !== bytes[i]) return false
  }
  return true
}

/**
 * Inspect magic bytes of a file buffer to verify it matches the declared extension.
 */
export function hasValidMagicBytes(buffer, ext) {
  const normalized = String(ext || '').toLowerCase()
  if (!buffer || buffer.length === 0) return false

  if (normalized === 'pdf') {
    // Allow optional UTF-8 BOM or leading whitespace before %PDF-
    const head = buffer.subarray(0, 64).toString('latin1')
    return head.includes('%PDF-')
  }

  if (normalized === 'png') {
    return startsWithBytes(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  }

  if (normalized === 'jpg' || normalized === 'jpeg') {
    return startsWithBytes(buffer, [0xff, 0xd8, 0xff])
  }

  if (normalized === 'docx' || normalized === 'xlsx') {
    return (
      startsWithBytes(buffer, [0x50, 0x4b, 0x03, 0x04]) ||
      startsWithBytes(buffer, [0x50, 0x4b, 0x05, 0x06]) ||
      startsWithBytes(buffer, [0x50, 0x4b, 0x07, 0x08])
    )
  }

  if (normalized === 'doc') {
    return startsWithBytes(buffer, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  }

  return false
}

export function verifyDiskFileMagicBytes(filePath, ext) {
  const fd = fs.openSync(filePath, 'r')
  try {
    const header = Buffer.alloc(64)
    const bytesRead = fs.readSync(fd, header, 0, 64, 0)
    return hasValidMagicBytes(header.subarray(0, bytesRead), ext)
  } finally {
    fs.closeSync(fd)
  }
}

export function sanitizeDownloadFilename(filename = 'download') {
  const cleaned = String(filename)
    .replace(/[\r\n"]/g, '_')
    .replace(/[\\/:*?<>|]/g, '_')
    .trim()
  return cleaned || 'download'
}

export function buildContentDisposition(filename) {
  const safe = sanitizeDownloadFilename(filename)
  const encoded = encodeURIComponent(safe)
  return `attachment; filename="${safe}"; filename*=UTF-8''${encoded}`
}
