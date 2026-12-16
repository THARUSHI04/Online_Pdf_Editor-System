import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib'
import { HttpError } from '../middleware/errorHandler.js'

export function parseHexColor(hex = '#7041d8') {
  const cleaned = String(hex).replace('#', '').trim()
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return rgb(0.44, 0.25, 0.85)
  }
  const r = parseInt(cleaned.substring(0, 2), 16) / 255
  const g = parseInt(cleaned.substring(2, 4), 16) / 255
  const b = parseInt(cleaned.substring(4, 6), 16) / 255
  return rgb(r, g, b)
}

export function parsePageRanges(rangeStr, totalPages) {
  const raw = String(rangeStr || '').trim()
  if (!raw) {
    throw new HttpError(400, 'Please enter a page range (e.g., 1-3, 5).')
  }

  const indices = []
  const parts = raw.split(',').map((p) => p.trim()).filter(Boolean)

  for (const part of parts) {
    if (part.includes('-')) {
      const bounds = part.split('-').map((n) => Number(n.trim()))
      if (
        bounds.length !== 2 ||
        !Number.isInteger(bounds[0]) ||
        !Number.isInteger(bounds[1]) ||
        bounds[0] < 1 ||
        bounds[1] > totalPages ||
        bounds[0] > bounds[1]
      ) {
        throw new HttpError(
          400,
          `Invalid page range "${part}". Pages must be between 1 and ${totalPages}.`
        )
      }
      for (let p = bounds[0]; p <= bounds[1]; p++) {
        indices.push(p - 1)
      }
    } else {
      const pageNum = Number(part)
      if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > totalPages) {
        throw new HttpError(
          400,
          `Invalid page number "${part}". Pages must be between 1 and ${totalPages}.`
        )
      }
      indices.push(pageNum - 1)
    }
  }

  if (indices.length === 0) {
    throw new HttpError(400, 'No valid pages selected.')
  }

  return indices
}

export async function inspectPdf(buffer) {
  const pdf = await PDFDocument.load(buffer)
  const pages = pdf.getPages().map((page, index) => {
    const { width, height } = page.getSize()
    return {
      pageNumber: index + 1,
      width,
      height,
      rotation: page.getRotation().angle,
    }
  })

  return {
    pageCount: pdf.getPageCount(),
    title: pdf.getTitle() || '',
    author: pdf.getAuthor() || '',
    subject: pdf.getSubject() || '',
    pages,
  }
}

export async function mergePdfs(buffers) {
  if (!buffers || buffers.length < 2) {
    throw new HttpError(400, 'Please upload at least two PDF files to merge.')
  }

  const merged = await PDFDocument.create()
  for (const buffer of buffers) {
    const doc = await PDFDocument.load(buffer)
    const copied = await merged.copyPages(doc, doc.getPageIndices())
    for (const page of copied) {
      merged.addPage(page)
    }
  }

  return Buffer.from(await merged.save())
}

export async function splitPdf(buffer, pageRange) {
  const source = await PDFDocument.load(buffer)
  const totalPages = source.getPageCount()
  const indices = parsePageRanges(pageRange, totalPages)

  const output = await PDFDocument.create()
  const copied = await output.copyPages(source, indices)
  for (const page of copied) {
    output.addPage(page)
  }

  return {
    buffer: Buffer.from(await output.save()),
    pageCount: output.getPageCount(),
  }
}

export async function rotatePdf(buffer, angleValue, pageRange = '') {
  const angle = Number(angleValue)
  if (![90, 180, 270].includes(angle)) {
    throw new HttpError(400, 'Rotation angle must be 90, 180, or 270 degrees.')
  }

  const pdf = await PDFDocument.load(buffer)
  const pages = pdf.getPages()
  const indices = pageRange.trim()
    ? parsePageRanges(pageRange, pages.length)
    : pages.map((_, i) => i)

  for (const idx of indices) {
    const current = pages[idx].getRotation().angle
    pages[idx].setRotation(degrees((current + angle) % 360))
  }

  return Buffer.from(await pdf.save())
}

export async function organizePdf(buffer, orderInput) {
  const original = await PDFDocument.load(buffer)
  const pageCount = original.getPageCount()

  const rawList = Array.isArray(orderInput)
    ? orderInput
    : String(orderInput || '')
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)

  const numbers = rawList.map(Number)
  if (
    numbers.length !== pageCount ||
    numbers.some((n) => !Number.isInteger(n) || n < 1 || n > pageCount) ||
    new Set(numbers).size !== pageCount
  ) {
    throw new HttpError(
      400,
      `Enter every page number exactly once, from 1 to ${pageCount}.`
    )
  }

  const output = await PDFDocument.create()
  const copied = await output.copyPages(
    original,
    numbers.map((n) => n - 1)
  )
  for (const page of copied) {
    output.addPage(page)
  }

  return Buffer.from(await output.save())
}

export async function imagesToPdf(files) {
  if (!files || files.length === 0) {
    throw new HttpError(400, 'Please upload at least one JPG or PNG image.')
  }

  const pdf = await PDFDocument.create()
  for (const file of files) {
    const isPng =
      file.mimetype === 'image/png' ||
      file.originalname.toLowerCase().endsWith('.png')
    const image = isPng
      ? await pdf.embedPng(file.buffer)
      : await pdf.embedJpg(file.buffer)

    const page = pdf.addPage([image.width, image.height])
    page.drawImage(image, {
      x: 0,
      y: 0,
      width: image.width,
      height: image.height,
    })
  }

  return Buffer.from(await pdf.save())
}

export async function compressPdf(buffer, options = {}) {
  const originalSizeBytes = buffer.length
  const source = await PDFDocument.load(buffer, { updateMetadata: false })

  if (options.stripMetadata) {
    source.setTitle('')
    source.setAuthor('')
    source.setSubject('')
    source.setKeywords([])
    source.setProducer('')
    source.setCreator('')
  }

  const compressed = Buffer.from(
    await source.save({
      useObjectStreams: true,
      addDefaultPage: false,
      objectsPerTick: 50,
    })
  )

  const compressedSizeBytes = compressed.length
  const savedPercent =
    originalSizeBytes > 0
      ? Math.max(0, Math.round(((originalSizeBytes - compressedSizeBytes) / originalSizeBytes) * 100))
      : 0

  return {
    buffer: compressed,
    originalSizeBytes,
    compressedSizeBytes,
    savedPercent,
  }
}

export async function watermarkPdf(buffer, options = {}) {
  const text = String(options.text || '').trim()
  if (!text) {
    throw new HttpError(400, 'Watermark text is required.')
  }

  const pdf = await PDFDocument.load(buffer)
  const font = await pdf.embedFont(StandardFonts.HelveticaBold)
  const color = parseHexColor(options.color || '#7041d8')
  const opacity = Math.min(1, Math.max(0.05, Number(options.opacity ?? 0.25)))
  const fontSize = Math.min(120, Math.max(10, Number(options.fontSize ?? 40)))
  const rotation = Number(options.rotation ?? 45)

  const pages = pdf.getPages()
  const indices =
    options.pageRange && String(options.pageRange).trim()
      ? parsePageRanges(options.pageRange, pages.length)
      : pages.map((_, i) => i)

  for (const idx of indices) {
    const page = pages[idx]
    const { width, height } = page.getSize()
    const textWidth = font.widthOfTextAtSize(text, fontSize)
    page.drawText(text, {
      x: Math.max(20, (width - textWidth * 0.7) / 2),
      y: height / 2,
      size: fontSize,
      font,
      color,
      opacity,
      rotate: degrees(rotation),
    })
  }

  return Buffer.from(await pdf.save())
}

export async function updatePdfMetadata(buffer, metadata = {}) {
  const pdf = await PDFDocument.load(buffer)
  if (metadata.title !== undefined) pdf.setTitle(String(metadata.title))
  if (metadata.author !== undefined) pdf.setAuthor(String(metadata.author))
  if (metadata.subject !== undefined) pdf.setSubject(String(metadata.subject))
  if (metadata.keywords !== undefined) {
    const list = Array.isArray(metadata.keywords)
      ? metadata.keywords.map(String)
      : String(metadata.keywords)
          .split(',')
          .map((k) => k.trim())
          .filter(Boolean)
    pdf.setKeywords(list)
  }

  return Buffer.from(await pdf.save())
}

export async function editPdf(pdfBuffer, options, imageFile = null) {
  const document = await PDFDocument.load(pdfBuffer)
  const pages = document.getPages()
  const pageNumber = Number(options.pageNumber || 1)
  const pageIndex = pageNumber - 1
  const page = pages[pageIndex]

  if (!page) {
    throw new HttpError(400, `Page ${pageNumber} was not found in this PDF.`)
  }

  const action = String(options.action || '').trim().toLowerCase()
  const { width, height } = page.getSize()
  const color = parseHexColor(options.color)

  if (action === 'text') {
    const text = String(options.text || '').trim()
    if (!text) {
      throw new HttpError(400, 'Please enter some text first.')
    }
    const font = await document.embedFont(StandardFonts.Helvetica)
    const size = Math.max(6, Math.min(96, Number(options.fontSize) || 18))
    const x = options.x !== undefined ? Number(options.x) : 50
    const y = options.y !== undefined ? Number(options.y) : height - 100

    page.drawText(text, { x, y, size, font, color })
  } else if (action === 'highlight') {
    const x = options.x !== undefined ? Number(options.x) : 50
    const y = options.y !== undefined ? Number(options.y) : height - 130
    const rectWidth =
      options.width !== undefined ? Number(options.width) : Math.min(250, width - 100)
    const rectHeight = options.height !== undefined ? Number(options.height) : 28
    const highlightFill = options.color ? parseHexColor(options.color) : rgb(1, 0.9, 0.2)

    page.drawRectangle({
      x,
      y,
      width: rectWidth,
      height: rectHeight,
      color: highlightFill,
      opacity: 0.4,
      borderWidth: 0,
    })
  } else if (action === 'draw') {
    const thickness = Number(options.thickness) || 3
    let parsedPoints = null
    if (options.points) {
      parsedPoints =
        typeof options.points === 'string' ? JSON.parse(options.points) : options.points
    }

    if (Array.isArray(parsedPoints) && parsedPoints.length >= 2) {
      for (let i = 1; i < parsedPoints.length; i++) {
        page.drawLine({
          start: { x: Number(parsedPoints[i - 1].x), y: Number(parsedPoints[i - 1].y) },
          end: { x: Number(parsedPoints[i].x), y: Number(parsedPoints[i].y) },
          thickness,
          color,
        })
      }
    } else {
      const startX = options.startX !== undefined ? Number(options.startX) : 50
      const startY = options.startY !== undefined ? Number(options.startY) : height - 160
      const endX =
        options.endX !== undefined ? Number(options.endX) : Math.min(300, width - 30)
      const endY = options.endY !== undefined ? Number(options.endY) : height - 160

      page.drawLine({
        start: { x: startX, y: startY },
        end: { x: endX, y: endY },
        thickness,
        color,
      })
    }
  } else if (action === 'image') {
    if (!imageFile) {
      throw new HttpError(400, 'Please choose a JPG or PNG image.')
    }
    const isPng =
      imageFile.mimetype === 'image/png' ||
      imageFile.originalname.toLowerCase().endsWith('.png')
    const embedded = isPng
      ? await document.embedPng(imageFile.buffer)
      : await document.embedJpg(imageFile.buffer)

    const targetWidth =
      options.width !== undefined ? Number(options.width) : Math.min(180, embedded.width)
    const scale = targetWidth / embedded.width
    const targetHeight =
      options.height !== undefined ? Number(options.height) : embedded.height * scale
    const x = options.x !== undefined ? Number(options.x) : 50
    const y = options.y !== undefined ? Number(options.y) : Math.max(40, height - targetHeight - 80)

    page.drawImage(embedded, { x, y, width: targetWidth, height: targetHeight })
  } else if (action === 'rotate') {
    const angle = Number(options.rotation || 90)
    const currentRotation = page.getRotation().angle
    page.setRotation(degrees((currentRotation + angle) % 360))
  } else if (action === 'delete') {
    if (pages.length <= 1) {
      throw new HttpError(400, 'A PDF must contain at least one page.')
    }
    document.removePage(pageIndex)
  } else {
    throw new HttpError(
      400,
      "Unsupported editor action. Expected one of: 'text', 'highlight', 'draw', 'image', 'rotate', 'delete'."
    )
  }

  return {
    buffer: Buffer.from(await document.save()),
    pageCount: document.getPageCount(),
  }
}
