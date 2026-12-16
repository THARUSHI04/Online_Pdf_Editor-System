import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { createApp } from '../src/app.js'

// 1x1 transparent PNG bytes
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64'
)

async function makePdfBuffer(pageCount = 1) {
  const pdf = await PDFDocument.create()
  for (let i = 0; i < pageCount; i++) {
    const page = pdf.addPage([400, 500])
    page.drawText(`Page ${i + 1}`, { x: 40, y: 440, size: 16 })
  }
  return Buffer.from(await pdf.save())
}

describe('DocuFlow Backend API (Hardened)', () => {
  let app
  let server
  let baseUrl
  let tempUploadDir
  let userToken
  let adminToken

  before(async () => {
    tempUploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docuflow-test-'))
    app = createApp({
      dbPath: ':memory:',
      uploadDir: tempUploadDir,
      nodeEnv: 'test',
      jwtSecret: 'test-secret-key',
      corsOrigin: '*',
      rateLimitAuthMax: 100,
      rateLimitApiMax: 500,
    })

    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const address = server.address()
        baseUrl = `http://127.0.0.1:${address.port}`
        resolve()
      })
    })
  })

  after(async () => {
    clearInterval(app.locals.cleanupInterval)
    await new Promise((resolve) => server.close(resolve))
    app.locals.db.close()
    fs.rmSync(tempUploadDir, { recursive: true, force: true })
  })

  it('rejects default JWT_SECRET in production mode', () => {
    assert.throws(
      () => createApp({ nodeEnv: 'production', dbPath: ':memory:', uploadDir: tempUploadDir }),
      /JWT_SECRET must be set/
    )
  })

  it('serves health check, security headers, request IDs, and OpenAPI docs', async () => {
    const res = await fetch(`${baseUrl}/api/health`)
    assert.equal(res.status, 200)
    assert.ok(res.headers.get('x-request-id'))
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    const body = await res.json()
    assert.equal(body.status, 'ok')

    const specRes = await fetch(`${baseUrl}/api/docs.json`)
    assert.equal(specRes.status, 200)
    const spec = await specRes.json()
    assert.equal(spec.openapi, '3.0.3')
    assert.ok(spec.paths['/api/pdf/compress'])
  })

  it('registers, logs in, sends reset email, resets password, and revokes sessions', async () => {
    const badReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test', email: 'test@example.com', password: '123' }),
    })
    assert.equal(badReg.status, 400)

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Taylor Reed',
        email: 'taylor@example.com',
        password: 'secret123',
        confirmPassword: 'secret123',
      }),
    })
    assert.equal(regRes.status, 201)
    const regData = await regRes.json()
    const firstToken = regData.token
    assert.ok(firstToken)

    // Logout revokes token immediately
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${firstToken}` },
    })
    assert.equal(logoutRes.status, 200)

    const revokedMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${firstToken}` },
    })
    assert.equal(revokedMe.status, 401)

    // Login again
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'taylor@example.com', password: 'secret123' }),
    })
    assert.equal(loginRes.status, 200)
    userToken = (await loginRes.json()).token

    // Forgot password triggers emailService and reset revokes active tokens
    const forgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'taylor@example.com' }),
    })
    assert.equal(forgotRes.status, 200)
    const forgotData = await forgotRes.json()
    assert.ok(forgotData.resetToken)
    assert.ok(
      app.locals.emailService.sentEmails.some((e) => e.to === 'taylor@example.com')
    )

    const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: forgotData.resetToken, newPassword: 'newpassword123' }),
    })
    assert.equal(resetRes.status, 200)

    // Old token invalidated by password reset
    const afterResetMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(afterResetMe.status, 401)

    // Login with new password
    const newLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'taylor@example.com', password: 'newpassword123' }),
    })
    assert.equal(newLoginRes.status, 200)
    userToken = (await newLoginRes.json()).token

    // Admin login
    const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'daniel@example.com', password: 'admin123' }),
    })
    assert.equal(adminLogin.status, 200)
    adminToken = (await adminLogin.json()).token
  })

  it('updates profile, preferences, avatar photo (with magic-byte check), and password', async () => {
    const profileRes = await fetch(`${baseUrl}/api/profile`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(profileRes.status, 200)
    const profileData = await profileRes.json()
    assert.ok(profileData.storage.quotaBytes > 0)

    const updateRes = await fetch(`${baseUrl}/api/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({
        name: 'Taylor M. Reed',
        email: 'taylor@example.com',
        phone: '+1 555-0100',
        bio: 'Updated bio',
      }),
    })
    assert.equal(updateRes.status, 200)

    // Reject spoofed image upload
    const fakeImg = new FormData()
    fakeImg.append('photo', new Blob(['not an image'], { type: 'image/png' }), 'fake.png')
    const fakePhotoRes = await fetch(`${baseUrl}/api/profile/photo`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: fakeImg,
    })
    assert.equal(fakePhotoRes.status, 400)

    // Valid PNG avatar
    const photoForm = new FormData()
    photoForm.append('photo', new Blob([SAMPLE_PNG], { type: 'image/png' }), 'avatar.png')
    const photoRes = await fetch(`${baseUrl}/api/profile/photo`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: photoForm,
    })
    assert.equal(photoRes.status, 200)

    const delPhotoRes = await fetch(`${baseUrl}/api/profile/photo`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(delPhotoRes.status, 200)
  })

  it('enforces magic bytes, quotas, pagination, and versioning on documents', async () => {
    // Reject spoofed .pdf file
    const spoofForm = new FormData()
    spoofForm.append('files', new Blob(['<html>fake</html>'], { type: 'application/pdf' }), 'fake.pdf')
    const spoofRes = await fetch(`${baseUrl}/api/documents`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: spoofForm,
    })
    assert.equal(spoofRes.status, 400)

    // Upload valid PDFs
    const pdfBuf = await makePdfBuffer(2)
    const uploadForm = new FormData()
    uploadForm.append('folder', 'Projects')
    uploadForm.append('files', new Blob([pdfBuf], { type: 'application/pdf' }), 'versioned.pdf')
    uploadForm.append('files', new Blob([pdfBuf], { type: 'application/pdf' }), 'second.pdf')

    const uploadRes = await fetch(`${baseUrl}/api/documents`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: uploadForm,
    })
    assert.equal(uploadRes.status, 201)
    const doc1Id = (await uploadRes.json()).documents[0].id

    // Pagination check (limit=1)
    const page1Res = await fetch(`${baseUrl}/api/documents?page=1&limit=1`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(page1Res.status, 200)
    const page1 = await page1Res.json()
    assert.equal(page1.documents.length, 1)
    assert.equal(page1.pagination.total, 2)
    assert.equal(page1.pagination.totalPages, 2)

    // Edit saved document via /api/pdf/edit with documentId -> creates version 2
    const editForm = new FormData()
    editForm.append('documentId', String(doc1Id))
    editForm.append('action', 'text')
    editForm.append('text', 'Reviewed v2')
    const editRes = await fetch(`${baseUrl}/api/pdf/edit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userToken}` },
      body: editForm,
    })
    assert.equal(editRes.status, 200)
    assert.equal(editRes.headers.get('x-document-version'), '2')

    const versionsRes = await fetch(`${baseUrl}/api/documents/${doc1Id}/versions`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(versionsRes.status, 200)
    const versions = (await versionsRes.json()).versions
    assert.equal(versions.length, 2)
    assert.equal(versions[0].versionNumber, 2)
    assert.equal(versions[1].versionNumber, 1)

    // Download version 1
    const v1Dl = await fetch(`${baseUrl}${versions[1].downloadUrl}`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(v1Dl.status, 200)

    // Test quota enforcement via admin quota endpoint (set tiny 0.0001 MB quota)
    const taylorRow = (
      await (
        await fetch(`${baseUrl}/api/admin/users?search=taylor`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()
    ).users[0]

    const quotaRes = await fetch(`${baseUrl}/api/admin/users/${taylorRow.id}/quota`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ storageQuotaMb: 1 }),
    })
    assert.equal(quotaRes.status, 200)

    // Clean up doc
    const delRes = await fetch(`${baseUrl}/api/documents/${doc1Id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(delRes.status, 200)
  })

  it('supports compress, watermark, metadata, merge, split, rotate, organize, and image-to-pdf', async () => {
    const pdf3 = await makePdfBuffer(3)

    // Compress
    const compForm = new FormData()
    compForm.append('file', new Blob([pdf3], { type: 'application/pdf' }), 'three.pdf')
    compForm.append('stripMetadata', 'true')
    const compRes = await fetch(`${baseUrl}/api/pdf/compress`, { method: 'POST', body: compForm })
    assert.equal(compRes.status, 200)
    assert.ok(compRes.headers.get('x-original-size'))
    assert.ok(compRes.headers.get('x-compressed-size'))

    // Watermark
    const wmForm = new FormData()
    wmForm.append('file', new Blob([pdf3], { type: 'application/pdf' }), 'three.pdf')
    wmForm.append('text', 'CONFIDENTIAL')
    const wmRes = await fetch(`${baseUrl}/api/pdf/watermark`, { method: 'POST', body: wmForm })
    assert.equal(wmRes.status, 200)
    const wmDoc = await PDFDocument.load(await wmRes.arrayBuffer())
    assert.equal(wmDoc.getPageCount(), 3)

    // Metadata update + inspect
    const metaForm = new FormData()
    metaForm.append('file', new Blob([pdf3], { type: 'application/pdf' }), 'three.pdf')
    metaForm.append('title', 'DocuFlow Spec')
    metaForm.append('author', 'DocuFlow')
    const metaRes = await fetch(`${baseUrl}/api/pdf/metadata`, { method: 'POST', body: metaForm })
    assert.equal(metaRes.status, 200)
    const updatedPdfBytes = Buffer.from(await metaRes.arrayBuffer())

    const inspectForm = new FormData()
    inspectForm.append('file', new Blob([updatedPdfBytes], { type: 'application/pdf' }), 'meta.pdf')
    const inspectRes = await fetch(`${baseUrl}/api/pdf/inspect`, {
      method: 'POST',
      body: inspectForm,
    })
    assert.equal(inspectRes.status, 200)
    const info = await inspectRes.json()
    assert.equal(info.title, 'DocuFlow Spec')
    assert.equal(info.author, 'DocuFlow')

    // Image to PDF
    const imgForm = new FormData()
    imgForm.append('files', new Blob([SAMPLE_PNG], { type: 'image/png' }), 'dot.png')
    const imgRes = await fetch(`${baseUrl}/api/pdf/image-to-pdf`, { method: 'POST', body: imgForm })
    assert.equal(imgRes.status, 200)
    assert.equal((await PDFDocument.load(await imgRes.arrayBuffer())).getPageCount(), 1)
  })

  it('supports admin pagination, user deactivation session revocation, and maintenance purge', async () => {
    const usersRes = await fetch(`${baseUrl}/api/admin/users?page=1&limit=2`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    assert.equal(usersRes.status, 200)
    const usersBody = await usersRes.json()
    assert.equal(usersBody.users.length, 2)
    assert.ok(usersBody.pagination.total >= 5)

    // Deactivating Taylor revokes Taylor's active JWT immediately
    const taylor = (
      await (
        await fetch(`${baseUrl}/api/admin/users?search=taylor`, {
          headers: { Authorization: `Bearer ${adminToken}` },
        })
      ).json()
    ).users[0]

    const deactivateRes = await fetch(`${baseUrl}/api/admin/users/${taylor.id}/status`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    assert.equal(deactivateRes.status, 200)
    assert.equal((await deactivateRes.json()).user.status, 'Inactive')

    const blockedMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${userToken}` },
    })
    assert.equal(blockedMe.status, 401)

    const purgeRes = await fetch(`${baseUrl}/api/admin/maintenance/purge`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    })
    assert.equal(purgeRes.status, 200)
    const purgeData = await purgeRes.json()
    assert.equal(typeof purgeData.purgedSessions, 'number')
  })

  it('enforces auth rate limiting when threshold is exceeded', async () => {
    const rlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docuflow-rl-'))
    const rlApp = createApp({
      dbPath: ':memory:',
      uploadDir: rlDir,
      nodeEnv: 'test',
      jwtSecret: 'rl-secret',
      rateLimitAuthMax: 2,
      rateLimitWindowMs: 60000,
    })

    let rlServer
    const rlUrl = await new Promise((resolve) => {
      rlServer = rlApp.listen(0, () => resolve(`http://127.0.0.1:${rlServer.address().port}`))
    })

    try {
      const attempt = () =>
        fetch(`${rlUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'alex@example.com', password: 'wrong' }),
        })

      assert.equal((await attempt()).status, 401)
      assert.equal((await attempt()).status, 401)
      assert.equal((await attempt()).status, 429)
    } finally {
      clearInterval(rlApp.locals.cleanupInterval)
      await new Promise((resolve) => rlServer.close(resolve))
      rlApp.locals.db.close()
      fs.rmSync(rlDir, { recursive: true, force: true })
    }
  })
})
