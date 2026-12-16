import { createApp } from './app.js'
import { logEvent } from './utils/logger.js'

const app = createApp()
const { port } = app.locals.config

const server = app.listen(port, () => {
  console.log(`DocuFlow backend listening on http://localhost:${port}`)
  logEvent('info', 'server_started', { port, docsUrl: `http://localhost:${port}/api/docs` })
})

function shutdown() {
  clearInterval(app.locals.cleanupInterval)
  server.close(() => {
    try {
      app.locals.db.close()
    } catch {
      // ignore close errors during shutdown
    }
    process.exit(0)
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
