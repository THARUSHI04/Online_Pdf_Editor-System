# DocuFlow Backend API

Standalone Node.js + Express + SQLite (`node:sqlite`) + `pdf-lib` backend for the DocuFlow Online PDF Editor System.

## Setup & Run

```bash
cd backend
npm install
npm run dev
```

- **Server URL:** `http://localhost:5000` (configurable via `.env`, see `.env.example`)
- **Interactive API Docs (Swagger UI):** `http://localhost:5000/api/docs`
- **OpenAPI JSON:** `http://localhost:5000/api/docs.json`

## Key Capabilities

- **Security & Hardening:** `helmet` security headers, `express-rate-limit` on `/api` & `/api/auth`, Zod request validation, magic-byte file content verification, safe RFC 5987 `Content-Disposition` headers, and strict `JWT_SECRET` enforcement in production.
- **Session Revocation & Email:** Tracked JWT sessions (`sessions` table) supporting `POST /api/auth/logout`, `POST /api/auth/logout-all`, automatic revocation on password change/reset or user deactivation, and `nodemailer` password-reset email delivery.
- **Documents, Versioning & Quotas:** Versioned SQLite migrations (`schema_migrations`), per-user storage quotas, paginated listings, and document revision history (`document_versions`).
- **Server-Side PDF Suite:** Inspect, merge, split, rotate, organize, compress, watermark, update metadata, image-to-PDF, and full PDF editor actions (including editing saved documents by `documentId`).

## Seeded Demo Accounts

| Role  | Email               | Password      | Status   |
| ----- | ------------------- | ------------- | -------- |
| User  | `alex@example.com`  | `password123` | Active   |
| Admin | `daniel@example.com`| `admin123`    | Active   |
| User  | `sarah@example.com` | `password123` | Active   |
| User  | `emma@example.com`  | `password123` | Inactive |

## Tests

```bash
npm test
```
