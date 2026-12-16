export function logEvent(level, message, meta = {}) {
  if (process.env.NODE_ENV === 'test' && level === 'info') return

  const payload = {
    timestamp: new Date().toISOString(),
    level,
    message,
    ...meta,
  }

  const line = JSON.stringify(payload)
  if (level === 'error' || level === 'warn') {
    console.error(line)
  } else {
    console.log(line)
  }
}
