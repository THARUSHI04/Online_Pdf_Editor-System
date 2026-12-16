export function buildOpenApiSpec(port = 5000) {
  return {
    openapi: '3.0.3',
    info: {
      title: 'DocuFlow Backend API',
      version: '1.1.0',
      description:
        'Backend API for the DocuFlow Online PDF Editor System (auth, profile, document storage & versioning, PDF tools, and admin management).',
    },
    servers: [{ url: `http://localhost:${port}` }],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
    },
    paths: {
      '/api/health': {
        get: { summary: 'Health check', responses: { 200: { description: 'OK' } } },
      },
      '/api/auth/register': {
        post: { summary: 'Register a new user', responses: { 201: { description: 'Created' } } },
      },
      '/api/auth/login': {
        post: { summary: 'Log in and obtain session JWT', responses: { 200: { description: 'OK' } } },
      },
      '/api/auth/logout': {
        post: {
          summary: 'Revoke current session JWT',
          security: [{ bearerAuth: [] }],
          responses: { 200: { description: 'Logged out' } },
        },
      },
      '/api/auth/logout-all': {
        post: {
          summary: 'Revoke all active sessions for current user',
          security: [{ bearerAuth: [] }],
          responses: { 200: { description: 'All sessions revoked' } },
        },
      },
      '/api/auth/forgot-password': {
        post: { summary: 'Request password reset email/token', responses: { 200: { description: 'OK' } } },
      },
      '/api/auth/reset-password': {
        post: { summary: 'Reset password using token', responses: { 200: { description: 'OK' } } },
      },
      '/api/auth/me': {
        get: {
          summary: 'Get authenticated user',
          security: [{ bearerAuth: [] }],
          responses: { 200: { description: 'OK' } },
        },
      },
      '/api/profile': {
        get: { summary: 'Get profile & storage usage', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' } } },
        put: { summary: 'Update profile details', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Updated' } } },
      },
      '/api/profile/preferences': {
        patch: { summary: 'Update notification preferences', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Updated' } } },
      },
      '/api/profile/photo': {
        post: { summary: 'Upload avatar image', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Uploaded' } } },
        delete: { summary: 'Remove avatar image', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Removed' } } },
      },
      '/api/profile/password': {
        put: { summary: 'Change password', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Updated' } } },
      },
      '/api/documents': {
        get: { summary: 'List user documents with filters & pagination', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' } } },
        post: { summary: 'Upload document(s)', security: [{ bearerAuth: [] }], responses: { 201: { description: 'Uploaded' } } },
      },
      '/api/documents/{id}': {
        get: { summary: 'Get document metadata', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' } } },
        patch: { summary: 'Rename, move folder, or toggle favourite', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Updated' } } },
        delete: { summary: 'Delete document and all versions', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Deleted' } } },
      },
      '/api/documents/{id}/download': {
        get: { summary: 'Download document binary', security: [{ bearerAuth: [] }], responses: { 200: { description: 'File stream' } } },
      },
      '/api/documents/{id}/versions': {
        get: { summary: 'List document version history', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' } } },
      },
      '/api/pdf/inspect': { post: { summary: 'Inspect PDF pages & metadata', responses: { 200: { description: 'OK' } } } },
      '/api/pdf/merge': { post: { summary: 'Merge multiple PDFs', responses: { 200: { description: 'Merged PDF' } } } },
      '/api/pdf/split': { post: { summary: 'Extract selected page ranges', responses: { 200: { description: 'Split PDF' } } } },
      '/api/pdf/rotate': { post: { summary: 'Rotate PDF pages', responses: { 200: { description: 'Rotated PDF' } } } },
      '/api/pdf/organize': { post: { summary: 'Reorder PDF pages', responses: { 200: { description: 'Organized PDF' } } } },
      '/api/pdf/compress': { post: { summary: 'Compress PDF with object streams', responses: { 200: { description: 'Compressed PDF' } } } },
      '/api/pdf/watermark': { post: { summary: 'Stamp text watermark on PDF pages', responses: { 200: { description: 'Watermarked PDF' } } } },
      '/api/pdf/metadata': { post: { summary: 'Update PDF title/author/subject/keywords', responses: { 200: { description: 'Updated PDF' } } } },
      '/api/pdf/image-to-pdf': { post: { summary: 'Convert JPG/PNG images to PDF', responses: { 200: { description: 'Generated PDF' } } } },
      '/api/pdf/edit': { post: { summary: 'Edit uploaded PDF or saved documentId (text, highlight, draw, image, rotate, delete)', responses: { 200: { description: 'Edited PDF' } } } },
      '/api/admin/overview': { get: { summary: 'Admin KPI overview & weekly chart', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' } } } },
      '/api/admin/users': { get: { summary: 'List users (paginated)', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' } } } },
      '/api/admin/users/{id}/status': { patch: { summary: 'Activate or deactivate user', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Updated' } } } },
      '/api/admin/users/{id}/role': { patch: { summary: 'Update user role', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Updated' } } } },
      '/api/admin/users/{id}/quota': { patch: { summary: 'Update user storage quota (MB)', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Updated' } } } },
      '/api/admin/documents': { get: { summary: 'List all documents (paginated)', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' } } } },
      '/api/admin/documents/{id}': { delete: { summary: 'Admin delete document', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Deleted' } } } },
      '/api/admin/activity': { get: { summary: 'List activity logs (paginated)', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' } } } },
      '/api/admin/settings': {
        get: { summary: 'Get platform settings', security: [{ bearerAuth: [] }], responses: { 200: { description: 'OK' } } },
        put: { summary: 'Update platform settings', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Updated' } } },
      },
      '/api/admin/maintenance/purge': { post: { summary: 'Purge expired sessions and reset tokens', security: [{ bearerAuth: [] }], responses: { 200: { description: 'Purged' } } } },
    },
  }
}
