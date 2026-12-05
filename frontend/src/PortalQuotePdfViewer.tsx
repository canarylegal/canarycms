import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { applyAuthHeaders } from './api'
import './portal-quote.css'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker

export type PortalQuotePreviewState = { loading: boolean; error: string | null }

type Props = {
  fetchUrl: string
  portalToken: string
  title?: string
  onPreviewStateChange?: (state: PortalQuotePreviewState) => void
}

type Loaded = { pdf: pdfjsLib.PDFDocumentProxy } | { error: string }
type TextPage = { number: number; text: string }

const LOAD_ERROR = 'Could not load the quote preview.'
const RENDER_ERROR = 'Could not display the quote preview.'
const MIN_ZOOM = 100
const MAX_ZOOM = 200
const ZOOM_STEP = 25
// Bound canvas memory even with unusually large or long quotes. Fit/zoom still
// determines CSS size; the backing resolution can be lower for very large documents.
const PAGE_PIXELS = 4_000_000
const DOCUMENT_PIXELS = 24_000_000

export function PortalQuotePdfViewer(props: Props) {
  return <PdfPreview key={JSON.stringify([props.fetchUrl, props.portalToken])} {...props} />
}

function PdfPreview({ fetchUrl, portalToken, title = 'Quote', onPreviewStateChange }: Props) {
  const viewportRef = useRef<HTMLDivElement>(null)
  const pagesRef = useRef<HTMLDivElement>(null)
  const [loadResult, setLoadResult] = useState<Loaded | null>(null)
  const [firstPaint, setFirstPaint] = useState(false)
  const [renderFailed, setRenderFailed] = useState(false)
  const [width, setWidth] = useState(0)
  const [zoom, setZoom] = useState(MIN_ZOOM)
  const [textOpen, setTextOpen] = useState(false)
  const textId = useId()
  const pdf = loadResult && 'pdf' in loadResult ? loadResult.pdf : null
  const loadError = loadResult && 'error' in loadResult ? loadResult.error : null
  const error = loadError ?? (!firstPaint && renderFailed ? RENDER_ERROR : null)
  const loading = !error && !firstPaint
  const reportState = useEffectEvent((state: PortalQuotePreviewState) => onPreviewStateChange?.(state))

  useEffect(() => {
    reportState({ loading, error })
  }, [loading, error])

  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    function measure() {
      // Allow 8px of breathing room on either side at fit width.
      if (viewport) setWidth(Math.max(0, viewport.clientWidth - 16))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure)
      return () => window.removeEventListener('resize', measure)
    }
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    let task: ReturnType<typeof pdfjsLib.getDocument> | undefined

    void (async () => {
      try {
        const headers = new Headers()
        applyAuthHeaders(headers, portalToken.trim())
        const res = await fetch(fetchUrl, { headers, signal: controller.signal })
        if (cancelled) return
        if (!res.ok) throw new Error(LOAD_ERROR)
        const bytes = await res.arrayBuffer()
        if (cancelled) return
        task = pdfjsLib.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false })
        const loaded = await task.promise
        if (!cancelled) setLoadResult(loaded.numPages > 0 ? { pdf: loaded } : { error: RENDER_ERROR })
      } catch {
        if (!cancelled) setLoadResult({ error: task ? RENDER_ERROR : LOAD_ERROR })
      }
    })()

    return () => {
      cancelled = true
      controller.abort()
      if (task) void task.destroy().catch(() => undefined)
    }
  }, [fetchUrl, portalToken])

  useEffect(() => {
    const pages = pagesRef.current
    if (!pages || !pdf || !width) return
    let cancelled = false
    let renderTask: ReturnType<pdfjsLib.PDFPageProxy['render']> | undefined

    void (async () => {
      const canvases: HTMLCanvasElement[] = []
      try {
        const dpr = Math.min(window.devicePixelRatio || 1, 2)
        const pageBudget = Math.min(PAGE_PIXELS, DOCUMENT_PIXELS / pdf.numPages)
        for (let number = 1; number <= pdf.numPages; number += 1) {
          const page = await pdf.getPage(number)
          if (cancelled) return
          const base = page.getViewport({ scale: 1 })
          const scale = (width * zoom) / (100 * base.width)
          const screen = page.getViewport({ scale })
          const density = Math.min(dpr, Math.sqrt(pageBudget / (screen.width * screen.height)))
          const viewport = page.getViewport({ scale: scale * density })
          const canvas = document.createElement('canvas')
          canvas.className = 'portalQuotePreviewPage'
          canvas.style.width = `${screen.width}px`
          canvas.style.height = `${screen.height}px`
          canvas.width = Math.max(1, Math.floor(viewport.width))
          canvas.height = Math.max(1, Math.floor(viewport.height))
          const context = canvas.getContext('2d')
          if (!context) throw new Error(RENDER_ERROR)

          renderTask = page.render({ canvasContext: context, viewport })
          await renderTask.promise
          renderTask = undefined
          if (cancelled) return
          canvases.push(canvas)
        }
        // Keep the readable preview in place while zoom/resize paints a new one.
        pages.replaceChildren(...canvases)
        setFirstPaint(true)
        setRenderFailed(false)
      } catch {
        if (!cancelled) setRenderFailed(true)
      }
    })()

    return () => {
      cancelled = true
      renderTask?.cancel()
    }
  }, [pdf, width, zoom])

  return (
    <div className="portalQuotePreview" role="group" aria-label={`${title} preview`}>
      {loading ? <p className="portalQuotePreviewMessage" role="status">Loading quote preview…</p> : null}
      {error ? <p className="portalQuotePreviewMessage error" role="alert">{error}</p> : null}
      {!error ? (
        <div className="portalQuotePreviewTools" hidden={!firstPaint}>
          <div className="portalQuoteReviewActions" role="group" aria-label="PDF zoom">
            <button type="button" className="btn" onClick={() => setZoom(MIN_ZOOM)}>Fit width</button>
            <button type="button" className="btn" disabled={zoom === MIN_ZOOM} aria-label="Zoom out"
              onClick={() => setZoom((value) => Math.max(MIN_ZOOM, value - ZOOM_STEP))}>−</button>
            <span aria-live="polite" aria-atomic="true">{zoom}%</span>
            <button type="button" className="btn" disabled={zoom === MAX_ZOOM} aria-label="Zoom in"
              onClick={() => setZoom((value) => Math.min(MAX_ZOOM, value + ZOOM_STEP))}>+</button>
          </div>
          {pdf ? <span className="muted">{pdf.numPages} {pdf.numPages === 1 ? 'page' : 'pages'}</span> : null}
        </div>
      ) : null}
      {firstPaint && renderFailed ? (
        <p className="portalQuotePreviewMessage" role="status">Could not update the preview size. The previous view is still available.</p>
      ) : null}
      <div ref={viewportRef} className="portalQuotePreviewViewport" role={firstPaint ? 'region' : undefined}
        aria-label={firstPaint ? 'PDF pages' : undefined} aria-hidden={!firstPaint} tabIndex={firstPaint ? 0 : undefined}>
        <div ref={pagesRef} className="portalQuotePreviewPages" aria-hidden="true" />
      </div>
      {pdf && (firstPaint || renderFailed) ? (
        <div className="portalQuotePreviewAlternative">
          <button type="button" className="btn" aria-expanded={textOpen} aria-controls={textId}
            onClick={() => setTextOpen((open) => !open)}>
            {textOpen ? 'Hide PDF text' : 'Read PDF text'}
          </button>
          <div id={textId} hidden={!textOpen}>
            {textOpen ? <PdfText pdf={pdf} /> : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function PdfText({ pdf }: { pdf: pdfjsLib.PDFDocumentProxy }) {
  const [pages, setPages] = useState<TextPage[] | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const extracted: TextPage[] = []
      for (let number = 1; number <= pdf.numPages; number += 1) {
        let text = ''
        try {
          const page = await pdf.getPage(number)
          if (cancelled) return
          const content = await page.getTextContent()
          if (cancelled) return
          text = content.items.map((item) => 'str' in item ? `${item.str}${item.hasEOL ? '\n' : ' '}` : '')
            .join('').replace(/ +\n/g, '\n').trim()
        } catch {
          if (cancelled) return
        }
        extracted.push({ number, text })
      }
      if (!cancelled) setPages(extracted)
    })()
    return () => { cancelled = true }
  }, [pdf])

  return (
    <>
      <p>Text extracted from the PDF may omit images or formatting. Download the quote for the original layout.</p>
      {pages ? pages.map(({ number, text }) => (
        <section key={number}>
          <h4>Page {number}</h4>
          {text ? <pre>{text}</pre> : (
            <p>No text could be extracted from this page. Download the quote or ask your firm for an accessible copy.</p>
          )}
        </section>
      )) : <p role="status">Loading PDF text…</p>}
    </>
  )
}
