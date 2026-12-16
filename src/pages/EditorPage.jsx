import { useCallback, useEffect, useRef, useState } from 'react'
import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib'
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import {
  Upload,
  Download,
  FileText,
  ZoomIn,
  ZoomOut,
  RotateCw,
  ArrowLeft,
  X,
  Type,
  Highlighter,
  Pencil,
  ImagePlus,
  Trash2,
  Loader2,
  Undo2,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { Link } from 'react-router-dom'

GlobalWorkerOptions.workerSrc = workerUrl

const editorTools = [
  { id: 'text', name: 'Add Text', icon: Type },
  { id: 'highlight', name: 'Highlight', icon: Highlighter },
  { id: 'draw', name: 'Draw', icon: Pencil },
  { id: 'image', name: 'Add Image', icon: ImagePlus },
  { id: 'rotate', name: 'Rotate Page', icon: RotateCw },
  { id: 'delete', name: 'Delete Page', icon: Trash2 },
]

function getColor(hex) {
  const value = hex.replace('#', '')
  const r = parseInt(value.substring(0, 2), 16) / 255
  const g = parseInt(value.substring(2, 4), 16) / 255
  const b = parseInt(value.substring(4, 6), 16) / 255

  return rgb(r, g, b)
}

export default function EditorPage() {
  const [file, setFile] = useState(null)
  const [pdfBytes, setPdfBytes] = useState(null)
  const [history, setHistory] = useState([])
  const [pageCount, setPageCount] = useState(0)
  const [currentPage, setCurrentPage] = useState(1)

  const [loading, setLoading] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [zoom, setZoom] = useState(100)

  const [activeTool, setActiveTool] = useState('text')
  const [textValue, setTextValue] = useState('Your text here')
  const [fontSize, setFontSize] = useState(18)
  const [selectedColor, setSelectedColor] = useState('#7041d8')
  const [strokeWidth, setStrokeWidth] = useState(3)
  const [highlightColor, setHighlightColor] = useState('#ffe633')
  const [imageWidth, setImageWidth] = useState(180)
  const [imageFile, setImageFile] = useState(null)

  const pdfCanvasRef = useRef(null)
  const overlayCanvasRef = useRef(null)
  const viewportRef = useRef(null)
  const pdfDocProxyRef = useRef(null)
  const renderTaskRef = useRef(null)
  const interactionRef = useRef({
    active: false,
    startX: 0,
    startY: 0,
    points: [],
  })

  const clearOverlay = useCallback(() => {
    const overlay = overlayCanvasRef.current
    if (!overlay) return
    const ctx = overlay.getContext('2d')
    ctx.clearRect(0, 0, overlay.width, overlay.height)
  }, [])

  // Load pdfjs document proxy whenever pdfBytes changes
  useEffect(() => {
    let cancelled = false

    async function loadProxy() {
      if (pdfDocProxyRef.current) {
        try {
          await pdfDocProxyRef.current.destroy()
        } catch {
          // ignore destroy errors
        }
        pdfDocProxyRef.current = null
      }

      if (!pdfBytes) return

      try {
        const loadingTask = getDocument({ data: pdfBytes.slice() })
        const proxy = await loadingTask.promise
        if (cancelled) {
          await proxy.destroy()
          return
        }
        pdfDocProxyRef.current = proxy
        setPageCount(proxy.numPages)
      } catch {
        if (!cancelled) {
          setError('Unable to render this PDF preview.')
        }
      }
    }

    loadProxy()

    return () => {
      cancelled = true
    }
  }, [pdfBytes])

  // Render active page onto canvas whenever pdfBytes, currentPage, or zoom changes
  useEffect(() => {
    let cancelled = false

    async function renderCurrentPage() {
      if (!pdfBytes || !pdfCanvasRef.current || !overlayCanvasRef.current) return

      setRendering(true)
      try {
        // Wait briefly for proxy or load directly from a copy if needed
        let proxy = pdfDocProxyRef.current
        if (!proxy) {
          proxy = await getDocument({ data: pdfBytes.slice() }).promise
          if (cancelled) {
            await proxy.destroy()
            return
          }
          pdfDocProxyRef.current = proxy
        }

        const safePage = Math.min(Math.max(1, currentPage), proxy.numPages)
        const page = await proxy.getPage(safePage)
        if (cancelled) return

        const scale = (zoom / 100) * 1.25
        const viewport = page.getViewport({ scale })
        viewportRef.current = viewport

        const dpr = window.devicePixelRatio || 1
        const pdfCanvas = pdfCanvasRef.current
        const overlayCanvas = overlayCanvasRef.current
        if (!pdfCanvas || !overlayCanvas) return

        pdfCanvas.width = Math.floor(viewport.width * dpr)
        pdfCanvas.height = Math.floor(viewport.height * dpr)
        pdfCanvas.style.width = `${viewport.width}px`
        pdfCanvas.style.height = `${viewport.height}px`

        overlayCanvas.width = Math.floor(viewport.width * dpr)
        overlayCanvas.height = Math.floor(viewport.height * dpr)
        overlayCanvas.style.width = `${viewport.width}px`
        overlayCanvas.style.height = `${viewport.height}px`

        const overlayCtx = overlayCanvas.getContext('2d')
        overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
        overlayCtx.clearRect(0, 0, viewport.width, viewport.height)

        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel()
          } catch {
            // ignore cancel error
          }
        }

        const ctx = pdfCanvas.getContext('2d')
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        const renderTask = page.render({
          canvasContext: ctx,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        })
        renderTaskRef.current = renderTask
        await renderTask.promise
      } catch (err) {
        if (!cancelled && err?.name !== 'RenderingCancelledException') {
          setError('Unable to render this PDF page.')
        }
      } finally {
        if (!cancelled) {
          setRendering(false)
        }
      }
    }

    renderCurrentPage()

    return () => {
      cancelled = true
      if (renderTaskRef.current) {
        try {
          renderTaskRef.current.cancel()
        } catch {
          // ignore
        }
      }
    }
  }, [pdfBytes, currentPage, zoom, pageCount])

  async function commitDocument(document, originalFile) {
    const savedBytes = await document.save()
    const newBytes = new Uint8Array(savedBytes)

    if (pdfBytes) {
      setHistory((prev) => [...prev.slice(-24), pdfBytes])
    }

    setPdfBytes(newBytes)
    setPageCount(document.getPageCount())
    setFile(originalFile)
    return newBytes
  }

  async function handleFileUpload(event) {
    const selectedFile = event.target.files?.[0]

    if (!selectedFile) return

    setError('')
    setSuccess('')
    setLoading(true)

    if (
      selectedFile.type !== 'application/pdf' &&
      !selectedFile.name.toLowerCase().endsWith('.pdf')
    ) {
      setError('Please select a valid PDF file.')
      setLoading(false)
      event.target.value = ''
      return
    }

    try {
      const buffer = await selectedFile.arrayBuffer()
      const document = await PDFDocument.load(buffer)
      const newBytes = new Uint8Array(buffer)

      setFile(selectedFile)
      setPdfBytes(newBytes)
      setHistory([])
      setPageCount(document.getPageCount())
      setCurrentPage(1)
      setZoom(100)
      setSuccess('PDF uploaded successfully.')
    } catch {
      setError('Unable to open this PDF. Please try another file.')
    } finally {
      setLoading(false)
      event.target.value = ''
    }
  }

  function removePDF() {
    setFile(null)
    setPdfBytes(null)
    setHistory([])
    setPageCount(0)
    setCurrentPage(1)
    setError('')
    setSuccess('')
    setZoom(100)
    viewportRef.current = null
  }

  function handleUndo() {
    if (history.length === 0 || loading) return
    const previousBytes = history[history.length - 1]
    setHistory((prev) => prev.slice(0, -1))
    setPdfBytes(previousBytes)
    setError('')
    setSuccess('Last edit undone.')
  }

  function downloadPDF() {
    if (!pdfBytes || !file) return

    const blob = new Blob([pdfBytes], { type: 'application/pdf' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `edited-${file.name}`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  function getCanvasCoords(event) {
    const canvas = overlayCanvasRef.current
    const viewport = viewportRef.current
    if (!canvas || !viewport) return null
    const rect = canvas.getBoundingClientRect()
    return {
      x: ((event.clientX - rect.left) / rect.width) * viewport.width,
      y: ((event.clientY - rect.top) / rect.height) * viewport.height,
    }
  }

  async function addTextAtCoords(cssX, cssY) {
    if (!pdfBytes || !file) return
    if (!textValue.trim()) {
      setError('Please enter some text first.')
      return
    }

    setLoading(true)
    setError('')
    setSuccess('')

    try {
      const document = await PDFDocument.load(pdfBytes)
      const page = document.getPages()[currentPage - 1]
      if (!page) throw new Error('Selected page was not found.')

      const font = await document.embedFont(StandardFonts.Helvetica)
      const size = Number(fontSize) || 18
      const viewport = viewportRef.current

      let x = 50
      let y = page.getSize().height - 100

      if (viewport && cssX !== undefined && cssY !== undefined) {
        const [pdfX, pdfY] = viewport.convertToPdfPoint(cssX, cssY)
        x = pdfX
        y = pdfY - size * 0.35
      }

      page.drawText(textValue, {
        x,
        y,
        size,
        font,
        color: getColor(selectedColor),
      })

      await commitDocument(document, file)
      setSuccess('Text added to the selected page.')
    } catch (err) {
      setError(err.message || 'Unable to add text.')
    } finally {
      setLoading(false)
    }
  }

  async function addHighlightRect(x1, y1, x2, y2) {
    if (!pdfBytes || !file) return

    setLoading(true)
    setError('')
    setSuccess('')

    try {
      const document = await PDFDocument.load(pdfBytes)
      const page = document.getPages()[currentPage - 1]
      if (!page) throw new Error('Selected page was not found.')

      const viewport = viewportRef.current
      let rx = 50
      let ry = page.getSize().height - 130
      let rw = Math.min(250, page.getSize().width - 100)
      let rh = 28

      if (viewport && x1 !== undefined) {
        const [px1, py1] = viewport.convertToPdfPoint(x1, y1)
        const [px2, py2] = viewport.convertToPdfPoint(x2, y2)
        rx = Math.min(px1, px2)
        ry = Math.min(py1, py2)
        rw = Math.abs(px2 - px1)
        rh = Math.abs(py2 - py1)
      }

      page.drawRectangle({
        x: rx,
        y: ry,
        width: rw,
        height: rh,
        color: getColor(highlightColor),
        opacity: 0.4,
        borderWidth: 0,
      })

      await commitDocument(document, file)
      setSuccess('Highlight added to the selected page.')
    } catch (err) {
      setError(err.message || 'Unable to add highlight.')
    } finally {
      setLoading(false)
    }
  }

  async function addDrawStroke(points) {
    if (!pdfBytes || !file || !points || points.length < 2) return

    setLoading(true)
    setError('')
    setSuccess('')

    try {
      const document = await PDFDocument.load(pdfBytes)
      const page = document.getPages()[currentPage - 1]
      if (!page) throw new Error('Selected page was not found.')

      const viewport = viewportRef.current
      if (!viewport) throw new Error('Preview is not ready.')

      const color = getColor(selectedColor)
      const thickness = Math.max(1, Number(strokeWidth) || 3)

      for (let i = 1; i < points.length; i++) {
        const [sx, sy] = viewport.convertToPdfPoint(points[i - 1].x, points[i - 1].y)
        const [ex, ey] = viewport.convertToPdfPoint(points[i].x, points[i].y)
        page.drawLine({
          start: { x: sx, y: sy },
          end: { x: ex, y: ey },
          thickness,
          color,
        })
      }

      await commitDocument(document, file)
      setSuccess('Drawing added to the selected page.')
    } catch (err) {
      setError(err.message || 'Unable to save drawing.')
    } finally {
      setLoading(false)
    }
  }

  async function handleAddImage(cssX, cssY) {
    if (!pdfBytes || !file) {
      setError('Please upload a PDF first.')
      return
    }

    if (!imageFile) {
      setError('Please choose a JPG or PNG image.')
      return
    }

    setLoading(true)
    setError('')
    setSuccess('')

    try {
      const document = await PDFDocument.load(pdfBytes)
      const page = document.getPages()[currentPage - 1]

      if (!page) {
        throw new Error('Selected page was not found.')
      }

      const imageBytes = await imageFile.arrayBuffer()
      const imageName = imageFile.name.toLowerCase()

      let image

      if (imageFile.type === 'image/png' || imageName.endsWith('.png')) {
        image = await document.embedPng(imageBytes)
      } else if (
        imageFile.type === 'image/jpeg' ||
        imageFile.type === 'image/jpg' ||
        imageName.endsWith('.jpg') ||
        imageName.endsWith('.jpeg')
      ) {
        image = await document.embedJpg(imageBytes)
      } else {
        throw new Error('Only JPG and PNG images are supported.')
      }

      const { height } = page.getSize()
      const targetWidth = Math.max(40, Math.min(500, Number(imageWidth) || 180))
      const targetHeight = (image.height / image.width) * targetWidth

      let x = 50
      let y = height - targetHeight - 100

      const viewport = viewportRef.current
      if (viewport && cssX !== undefined && cssY !== undefined) {
        const [pdfX, pdfY] = viewport.convertToPdfPoint(cssX, cssY)
        x = pdfX - targetWidth / 2
        y = pdfY - targetHeight / 2
      }

      page.drawImage(image, {
        x,
        y,
        width: targetWidth,
        height: targetHeight,
      })

      await commitDocument(document, file)

      setImageFile(null)
      setSuccess('Image added to the selected page.')
    } catch (err) {
      setError(err.message || 'Unable to add this image.')
    } finally {
      setLoading(false)
    }
  }

  async function runPDFAction(action) {
    if (!pdfBytes || !file) {
      setError('Please upload a PDF first.')
      return
    }

    if (action === 'text') return addTextAtCoords()
    if (action === 'highlight') return addHighlightRect()

    setLoading(true)
    setError('')
    setSuccess('')

    try {
      const document = await PDFDocument.load(pdfBytes)
      const pages = document.getPages()
      const pageIndex = currentPage - 1
      const page = pages[pageIndex]

      if (!page) {
        throw new Error('Selected page was not found.')
      }

      const { width, height } = page.getSize()

      if (action === 'draw') {
        page.drawLine({
          start: { x: 50, y: height - 160 },
          end: { x: Math.min(300, width - 30), y: height - 160 },
          thickness: Number(strokeWidth) || 3,
          color: getColor(selectedColor),
        })

        await commitDocument(document, file)
        setSuccess('Line added to the selected page.')
      } else if (action === 'rotate') {
        const currentRotation = page.getRotation().angle
        page.setRotation(degrees((currentRotation + 90) % 360))
        await commitDocument(document, file)
        setSuccess('Selected page rotated by 90 degrees.')
      } else if (action === 'delete') {
        if (pages.length <= 1) {
          throw new Error('A PDF must contain at least one page.')
        }

        document.removePage(pageIndex)
        const newCount = document.getPageCount()
        setCurrentPage(Math.min(currentPage, newCount))

        await commitDocument(document, file)
        setSuccess('Selected page deleted successfully.')
      }
    } catch (err) {
      setError(err.message || 'Something went wrong while editing the PDF.')
    } finally {
      setLoading(false)
    }
  }

  function handleCanvasPointerDown(event) {
    if (!file || loading || !viewportRef.current) return
    if (activeTool === 'rotate' || activeTool === 'delete') return

    const coords = getCanvasCoords(event)
    if (!coords) return

    if (activeTool === 'text') {
      addTextAtCoords(coords.x, coords.y)
      return
    }

    if (activeTool === 'image') {
      if (!imageFile) {
        setError('Please choose a JPG or PNG image in Tool Settings first.')
        return
      }
      handleAddImage(coords.x, coords.y)
      return
    }

    event.currentTarget.setPointerCapture?.(event.pointerId)
    interactionRef.current = {
      active: true,
      startX: coords.x,
      startY: coords.y,
      points: [coords],
    }
  }

  function handleCanvasPointerMove(event) {
    const state = interactionRef.current
    if (!state.active || !viewportRef.current) return

    const coords = getCanvasCoords(event)
    if (!coords) return

    const overlay = overlayCanvasRef.current
    const ctx = overlay?.getContext('2d')
    if (!overlay || !ctx) return

    const { width, height } = viewportRef.current

    if (activeTool === 'highlight') {
      ctx.clearRect(0, 0, width, height)
      const rx = Math.min(state.startX, coords.x)
      const ry = Math.min(state.startY, coords.y)
      const rw = Math.abs(coords.x - state.startX)
      const rh = Math.abs(coords.y - state.startY)

      ctx.fillStyle = `${highlightColor}66`
      ctx.fillRect(rx, ry, rw, rh)
      ctx.strokeStyle = '#d97706'
      ctx.lineWidth = 1.5
      ctx.setLineDash([4, 3])
      ctx.strokeRect(rx, ry, rw, rh)
      ctx.setLineDash([])
    } else if (activeTool === 'draw') {
      const prev = state.points[state.points.length - 1]
      state.points.push(coords)

      ctx.strokeStyle = selectedColor
      ctx.lineWidth = (Number(strokeWidth) || 3) * (zoom / 100) * 1.25
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      ctx.moveTo(prev.x, prev.y)
      ctx.lineTo(coords.x, coords.y)
      ctx.stroke()
    }
  }

  function handleCanvasPointerUp(event) {
    const state = interactionRef.current
    if (!state.active) return

    const coords = getCanvasCoords(event)
    interactionRef.current = { active: false, startX: 0, startY: 0, points: [] }
    clearOverlay()

    if (!coords) return

    if (activeTool === 'highlight') {
      const rw = Math.abs(coords.x - state.startX)
      const rh = Math.abs(coords.y - state.startY)
      if (rw >= 5 && rh >= 5) {
        addHighlightRect(state.startX, state.startY, coords.x, coords.y)
      }
    } else if (activeTool === 'draw') {
      const points = [...state.points, coords]
      if (points.length >= 2) {
        addDrawStroke(points)
      }
    }
  }

  function getCanvasCursor() {
    if (!file) return 'default'
    if (activeTool === 'text') return 'text'
    if (activeTool === 'highlight' || activeTool === 'draw' || activeTool === 'image') {
      return 'crosshair'
    }
    return 'default'
  }

  function getToolHint() {
    if (activeTool === 'text') return 'Click anywhere on the page to place text'
    if (activeTool === 'highlight') return 'Click and drag across any area to highlight'
    if (activeTool === 'draw') return 'Click and drag directly on the page to draw'
    if (activeTool === 'image') return 'Select an image, then click on the page to place it'
    if (activeTool === 'rotate') return 'Use Tool Settings to rotate the current page'
    if (activeTool === 'delete') return 'Use Tool Settings to delete the current page'
    return ''
  }

  function renderToolPanel() {
    if (!file) {
      return (
        <p className="text-sm text-[#81788e]">
          Upload a PDF to use the editing tools.
        </p>
      )
    }

    if (activeTool === 'text') {
      return (
        <div className="space-y-3">
          <p className="text-xs leading-5 text-[#7041d8]">
            Click anywhere on the PDF page to place your text at that exact spot.
          </p>

          <label className="block text-sm font-medium text-[#51465f]">
            Text to add
          </label>

          <input
            value={textValue}
            onChange={(e) => setTextValue(e.target.value)}
            placeholder="Enter your text"
            className="w-full rounded-lg border border-[#eeeaf4] px-3 py-2 text-sm outline-none focus:border-[#7041d8]"
          />

          <label className="block text-sm font-medium text-[#51465f]">
            Font size
          </label>

          <input
            type="number"
            min="8"
            max="60"
            value={fontSize}
            onChange={(e) => setFontSize(e.target.value)}
            className="w-full rounded-lg border border-[#eeeaf4] px-3 py-2 text-sm"
          />

          <label className="block text-sm font-medium text-[#51465f]">
            Text colour
          </label>

          <input
            type="color"
            value={selectedColor}
            onChange={(e) => setSelectedColor(e.target.value)}
            className="h-10 w-full cursor-pointer rounded-lg border border-[#eeeaf4] p-1"
          />

          <button
            onClick={() => runPDFAction('text')}
            disabled={loading}
            className="w-full rounded-lg bg-[#7041d8] px-4 py-3 text-sm font-semibold text-white hover:bg-[#6032c5] disabled:opacity-50"
          >
            Add at Default Position
          </button>
        </div>
      )
    }

    if (activeTool === 'highlight') {
      return (
        <div className="space-y-3">
          <p className="text-xs leading-5 text-[#7041d8]">
            Drag across the PDF page to highlight any text or area.
          </p>

          <label className="block text-sm font-medium text-[#51465f]">
            Highlight colour
          </label>

          <input
            type="color"
            value={highlightColor}
            onChange={(e) => setHighlightColor(e.target.value)}
            className="h-10 w-full cursor-pointer rounded-lg border border-[#eeeaf4] p-1"
          />

          <button
            onClick={() => runPDFAction('highlight')}
            disabled={loading}
            className="w-full rounded-lg bg-[#7041d8] px-4 py-3 text-sm font-semibold text-white hover:bg-[#6032c5] disabled:opacity-50"
          >
            Quick Highlight
          </button>
        </div>
      )
    }

    if (activeTool === 'draw') {
      return (
        <div className="space-y-3">
          <p className="text-xs leading-5 text-[#7041d8]">
            Click and drag directly on the PDF page to draw freehand.
          </p>

          <label className="block text-sm font-medium text-[#51465f]">
            Stroke colour
          </label>

          <input
            type="color"
            value={selectedColor}
            onChange={(e) => setSelectedColor(e.target.value)}
            className="h-10 w-full cursor-pointer rounded-lg border border-[#eeeaf4] p-1"
          />

          <label className="block text-sm font-medium text-[#51465f]">
            Stroke width ({strokeWidth}px)
          </label>

          <input
            type="range"
            min="1"
            max="12"
            value={strokeWidth}
            onChange={(e) => setStrokeWidth(Number(e.target.value))}
            className="w-full accent-[#7041d8]"
          />

          <button
            onClick={() => runPDFAction('draw')}
            disabled={loading}
            className="w-full rounded-lg bg-[#7041d8] px-4 py-3 text-sm font-semibold text-white hover:bg-[#6032c5] disabled:opacity-50"
          >
            Add Straight Line
          </button>
        </div>
      )
    }

    if (activeTool === 'image') {
      return (
        <div className="space-y-3">
          <p className="text-xs leading-5 text-[#7041d8]">
            Select a JPG or PNG image, then click on the PDF page to place it.
          </p>

          <input
            type="file"
            accept="image/png,image/jpeg"
            onChange={(e) => setImageFile(e.target.files?.[0] || null)}
            className="w-full text-xs text-[#81788e]"
          />

          {imageFile && (
            <p className="break-all text-xs text-[#7041d8]">
              {imageFile.name}
            </p>
          )}

          <label className="block text-sm font-medium text-[#51465f]">
            Image width ({imageWidth}px)
          </label>

          <input
            type="range"
            min="60"
            max="420"
            value={imageWidth}
            onChange={(e) => setImageWidth(Number(e.target.value))}
            className="w-full accent-[#7041d8]"
          />

          <button
            onClick={() => handleAddImage()}
            disabled={loading || !imageFile}
            className="w-full rounded-lg bg-[#7041d8] px-4 py-3 text-sm font-semibold text-white hover:bg-[#6032c5] disabled:opacity-50"
          >
            Place at Default Position
          </button>
        </div>
      )
    }

    if (activeTool === 'rotate') {
      return (
        <div className="space-y-3">
          <p className="text-sm leading-6 text-[#81788e]">
            Rotate the selected page 90 degrees clockwise.
          </p>

          <button
            onClick={() => runPDFAction('rotate')}
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#7041d8] px-4 py-3 text-sm font-semibold text-white hover:bg-[#6032c5] disabled:opacity-50"
          >
            <RotateCw size={17} />
            Rotate 90°
          </button>
        </div>
      )
    }

    if (activeTool === 'delete') {
      return (
        <div className="space-y-3">
          <p className="text-sm leading-6 text-[#81788e]">
            Permanently remove the selected page from this PDF.
          </p>

          <button
            onClick={() => {
              if (window.confirm('Are you sure you want to delete this page?')) {
                runPDFAction('delete')
              }
            }}
            disabled={loading || pageCount <= 1}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-red-500 px-4 py-3 text-sm font-semibold text-white hover:bg-red-600 disabled:opacity-50"
          >
            <Trash2 size={17} />
            Delete Page
          </button>

          {pageCount <= 1 && (
            <p className="text-xs text-red-500">
              A PDF must have at least one page.
            </p>
          )}
        </div>
      )
    }

    return null
  }

  return (
    <div className="min-h-screen bg-[#f6f4fa]">
      <header className="flex h-16 items-center justify-between border-b border-[#eeeaf4] bg-white px-5 md:px-8">
        <div className="flex items-center gap-4">
          <Link
            to="/"
            className="flex items-center gap-2 text-sm font-medium text-[#81788e] hover:text-[#7041d8]"
          >
            <ArrowLeft size={18} />
            Back
          </Link>

          <div className="h-6 w-px bg-[#e9e3f0]" />

          <Link to="/" className="text-xl font-bold text-[#7041d8]">
            DocuFlow
          </Link>
        </div>

        <div className="flex items-center gap-3">
          {(loading || rendering) && (
            <Loader2 size={19} className="animate-spin text-[#7041d8]" />
          )}

          {file && (
            <>
              <button
                onClick={handleUndo}
                disabled={loading || history.length === 0}
                className="flex items-center gap-2 rounded-lg border border-[#eeeaf4] px-3 py-2.5 text-sm font-semibold text-[#51465f] hover:bg-[#f7f4fc] disabled:opacity-40"
                title="Undo last edit"
              >
                <Undo2 size={16} />
                <span className="hidden sm:inline">Undo</span>
              </button>

              <button
                onClick={downloadPDF}
                disabled={loading}
                className="flex items-center gap-2 rounded-lg bg-[#7041d8] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#6032c5] disabled:opacity-50"
              >
                <Download size={17} />
                <span className="hidden sm:inline">Download PDF</span>
              </button>
            </>
          )}
        </div>
      </header>

      <div className="border-b border-[#eeeaf4] bg-white px-5 py-5 md:px-8">
        <h1 className="text-xl font-bold text-[#30253e]">
          PDF Editor
        </h1>
        <p className="mt-1 text-sm text-[#81788e]">
          Upload, edit and download your PDF documents.
        </p>
      </div>

      <main className="mx-auto max-w-[1500px] p-4 md:p-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#eeeaf4] bg-white p-3 shadow-sm">
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#f1ebff] text-[#7041d8]">
              <FileText size={19} />
            </div>

            <div className="min-w-0">
              <p className="max-w-[220px] truncate text-sm font-semibold text-[#30253e]">
                {file ? file.name : 'No document selected'}
              </p>
              <p className="text-xs text-[#9a91a6]">
                {file ? `${pageCount} pages` : 'Upload a PDF to get started'}
              </p>
            </div>
          </div>

          {file && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => setZoom(Math.max(50, zoom - 10))}
                className="rounded-lg border border-[#eeeaf4] p-2 text-[#70677c] hover:bg-[#f7f4fc]"
                title="Zoom out"
              >
                <ZoomOut size={18} />
              </button>

              <span className="min-w-12 text-center text-sm font-medium text-[#51465f]">
                {zoom}%
              </span>

              <button
                onClick={() => setZoom(Math.min(150, zoom + 10))}
                className="rounded-lg border border-[#eeeaf4] p-2 text-[#70677c] hover:bg-[#f7f4fc]"
                title="Zoom in"
              >
                <ZoomIn size={18} />
              </button>

              <button
                onClick={removePDF}
                className="ml-2 rounded-lg border border-[#eeeaf4] p-2 text-red-500 hover:bg-red-50"
                title="Close document"
              >
                <X size={18} />
              </button>
            </div>
          )}
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
            {error}
          </div>
        )}

        {success && (
          <div className="mb-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-700">
            {success}
          </div>
        )}

        <div className="grid min-h-[550px] gap-5 lg:grid-cols-[260px_1fr]">
          <aside className="rounded-xl border border-[#eeeaf4] bg-white p-5 shadow-sm">
            <h2 className="mb-4 text-sm font-bold text-[#30253e]">
              Editor Tools
            </h2>

            <div className="space-y-2">
              {editorTools.map((tool) => {
                const Icon = tool.icon

                return (
                  <button
                    key={tool.id}
                    onClick={() => {
                      setActiveTool(tool.id)
                      setError('')
                      setSuccess('')
                    }}
                    className={`flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-sm font-medium transition ${
                      activeTool === tool.id
                        ? 'border-[#d9c8ff] bg-[#f3edff] text-[#7041d8]'
                        : 'border-[#f0edf5] text-[#70677c] hover:bg-[#faf8ff]'
                    }`}
                  >
                    <Icon size={18} />
                    {tool.name}
                  </button>
                )
              })}
            </div>

            <div className="mt-6 border-t border-[#eeeaf4] pt-5">
              <h3 className="mb-4 text-sm font-bold text-[#30253e]">
                Tool Settings
              </h3>

              {renderToolPanel()}
            </div>

            <div className="mt-6 rounded-xl bg-[#faf8ff] p-4">
              <p className="text-sm font-semibold text-[#7041d8]">
                Document Information
              </p>

              <div className="mt-4 space-y-3 text-xs text-[#81788e]">
                <div className="flex justify-between gap-2">
                  <span>File name</span>
                  <span className="max-w-28 truncate font-medium text-[#51465f]">
                    {file?.name || '-'}
                  </span>
                </div>

                <div className="flex justify-between">
                  <span>Pages</span>
                  <span className="font-medium text-[#51465f]">
                    {pageCount || '-'}
                  </span>
                </div>

                <div className="flex justify-between">
                  <span>Current page</span>
                  <span className="font-medium text-[#51465f]">
                    {file ? currentPage : '-'}
                  </span>
                </div>

                <div className="flex justify-between">
                  <span>File size</span>
                  <span className="font-medium text-[#51465f]">
                    {file ? `${(file.size / 1024).toFixed(1)} KB` : '-'}
                  </span>
                </div>
              </div>
            </div>
          </aside>

          <section className="flex min-h-[550px] flex-col items-center justify-center overflow-hidden rounded-xl border border-[#eeeaf4] bg-[#eae7f0] p-4 shadow-sm">
            {!file ? (
              <div className="w-full max-w-md rounded-2xl border-2 border-dashed border-[#d9c9f4] bg-white p-8 text-center md:p-12">
                <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-2xl bg-[#f1ebff] text-[#7041d8]">
                  <Upload size={30} />
                </div>

                <h2 className="text-xl font-bold text-[#30253e]">
                  Upload your PDF
                </h2>

                <p className="mt-3 text-sm leading-6 text-[#81788e]">
                  Select a PDF document from your device to preview and edit it.
                </p>

                <label className="mt-7 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-[#7041d8] px-6 py-3 font-semibold text-white transition hover:bg-[#6032c5]">
                  <Upload size={18} />
                  Choose PDF File

                  <input
                    type="file"
                    accept="application/pdf,.pdf"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </label>

                {loading && (
                  <p className="mt-4 text-sm text-[#7041d8]">
                    Opening your document...
                  </p>
                )}
              </div>
            ) : (
              <div className="flex w-full flex-col items-center">
                <div className="mb-4 flex w-full flex-wrap items-center justify-between gap-3 rounded-lg bg-white px-4 py-3 text-sm text-[#70677c]">
                  <div>
                    <span className="font-medium text-[#30253e]">PDF Preview</span>
                    <span className="ml-3 text-xs text-[#7041d8]">{getToolHint()}</span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={currentPage <= 1}
                      className="rounded-md border border-[#eeeaf4] p-1 text-[#70677c] hover:bg-[#f7f4fc] disabled:opacity-40"
                      title="Previous page"
                    >
                      <ChevronLeft size={16} />
                    </button>

                    <label htmlFor="pageSelect">Page:</label>

                    <select
                      id="pageSelect"
                      value={currentPage}
                      onChange={(e) => setCurrentPage(Number(e.target.value))}
                      className="rounded-md border border-[#eeeaf4] bg-white px-2 py-1"
                    >
                      {Array.from({ length: pageCount }, (_, index) => (
                        <option key={index + 1} value={index + 1}>
                          {index + 1}
                        </option>
                      ))}
                    </select>

                    <span>of {pageCount}</span>

                    <button
                      onClick={() => setCurrentPage((p) => Math.min(pageCount, p + 1))}
                      disabled={currentPage >= pageCount}
                      className="rounded-md border border-[#eeeaf4] p-1 text-[#70677c] hover:bg-[#f7f4fc] disabled:opacity-40"
                      title="Next page"
                    >
                      <ChevronRight size={16} />
                    </button>
                  </div>
                </div>

                <div className="flex w-full justify-center overflow-auto rounded-lg bg-[#dcd8e5] p-4">
                  <div className="relative inline-block bg-white shadow-lg">
                    <canvas ref={pdfCanvasRef} className="block" />
                    <canvas
                      ref={overlayCanvasRef}
                      onPointerDown={handleCanvasPointerDown}
                      onPointerMove={handleCanvasPointerMove}
                      onPointerUp={handleCanvasPointerUp}
                      onPointerCancel={handleCanvasPointerUp}
                      className="absolute inset-0 touch-none"
                      style={{ cursor: getCanvasCursor() }}
                    />
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>

        <p className="mt-5 text-center text-xs text-[#9a91a6]">
          Click or drag directly on the PDF preview to place text, highlight, draw, or add images.
        </p>
      </main>
    </div>
  )
}
