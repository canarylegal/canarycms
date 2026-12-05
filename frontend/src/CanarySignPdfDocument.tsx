import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ChangeEvent,
  type MouseEvent,
  type MutableRefObject,
} from 'react'
import * as pdfjsLib from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { applyAuthHeaders } from './api'
import { layoutSignatureInk, type SignatureRaster } from './canarySignMarks'

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker

export type CanarySignOverlayField = {
  id: string
  page: number
  x_pct: number
  y_pct: number
  w_pct: number
  h_pct: number
  label: string
  color?: string
  fill?: string
  selected?: boolean
  previewText?: string | null
  signatureInk?: SignatureRaster
  unappliedPreview?: boolean
}

/** Interactive AcroForm widgets positioned on the PDF (portal fill-in-place). */
export type CanarySignFormWidget = {
  name: string
  label: string
  field_type: 'text' | 'checkbox' | 'choice' | 'radio' | string
  page: number
  x_pct: number
  y_pct: number
  w_pct: number
  h_pct: number
  options?: string[]
  multiline?: boolean
  value: string | boolean
  editable: boolean
  /** On-state for one widget in a multi-option button group (Included / Excluded / None). */
  export_value?: string
}

/** DocuSign-like distinct signer colours (border + translucent fill). */
export const CANARY_SIGN_SIGNER_PALETTE = [
  { border: '#2563eb', fill: 'rgba(37, 99, 235, 0.22)' },
  { border: '#ea580c', fill: 'rgba(234, 88, 12, 0.22)' },
  { border: '#7c3aed', fill: 'rgba(124, 58, 237, 0.22)' },
  { border: '#059669', fill: 'rgba(5, 150, 105, 0.22)' },
  { border: '#db2777', fill: 'rgba(219, 39, 119, 0.22)' },
  { border: '#0891b2', fill: 'rgba(8, 145, 178, 0.22)' },
]

export const CANARY_SIGN_SIGNER_COLORS = CANARY_SIGN_SIGNER_PALETTE.map((p) => p.border)

type PageView = {
  page: number
  width: number
  height: number
  widthPt: number
  heightPt: number
  dataUrl: string
  fitWidth: number
}

export type CanarySignPdfDocumentHandle = {
  scrollToPage: (page: number) => void
  scrollToField: (id: string) => void
  pageCount: number
  visiblePage: number
}

type Props = {
  pdfUrl: string
  authToken: string
  overlays?: CanarySignOverlayField[]
  /** AcroForm fields drawn on the page (keeps the PDF layout; no separate HTML form list). */
  formWidgets?: CanarySignFormWidget[]
  onFormWidgetChange?: (name: string, value: string | boolean) => void
  placing?: boolean
  resizable?: boolean
  onPageClick?: (info: { page: number; x_pct: number; y_pct: number }) => void
  onOverlayClick?: (id: string) => void
  onOverlayMove?: (id: string, info: { page: number; x_pct: number; y_pct: number }) => void
  onOverlayResize?: (
    id: string,
    info: { page: number; x_pct: number; y_pct: number; w_pct: number; h_pct: number },
  ) => void
  /** Fired when the document fails to load or render (friendly message). */
  onError?: (message: string) => void
  onVisiblePageChange?: (page: number, pageCount: number) => void
  className?: string
  portalControls?: boolean
  isSessionCurrent?: () => boolean
  documentRef?: MutableRefObject<CanarySignPdfDocumentHandle | null>
}

type DragState = {
  mode: 'move' | 'resize'
  id: string
  page: number
  grabOffsetXPct: number
  grabOffsetYPct: number
  startX: number
  startY: number
  startW: number
  startH: number
  moved: boolean
}

const MIN_W = 6
const MIN_H = 3

function pctFromEvent(el: HTMLElement, clientX: number, clientY: number) {
  const rect = el.getBoundingClientRect()
  const x_pct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100))
  const y_pct = Math.max(0, Math.min(100, ((clientY - rect.top) / rect.height) * 100))
  return { x_pct, y_pct }
}

function hexToFill(color: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(color.trim())
  if (!m) return 'rgba(8, 145, 178, 0.22)'
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  return `rgba(${r}, ${g}, ${b}, 0.22)`
}

export function CanarySignPdfDocument({
  pdfUrl,
  authToken,
  overlays = [],
  formWidgets = [],
  onFormWidgetChange,
  placing = false,
  resizable = false,
  onPageClick,
  onOverlayClick,
  onOverlayMove,
  onOverlayResize,
  onError,
  onVisiblePageChange,
  className,
  portalControls = false,
  isSessionCurrent,
  documentRef,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState | null>(null)
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError
  const onVisiblePageChangeRef = useRef(onVisiblePageChange)
  onVisiblePageChangeRef.current = onVisiblePageChange
  const isSessionCurrentRef = useRef(isSessionCurrent)
  isSessionCurrentRef.current = isSessionCurrent
  const [pages, setPages] = useState<PageView[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)
  const [visiblePage, setVisiblePage] = useState(1)
  const [zoom, setZoom] = useState(100)

  useEffect(() => {
    if (!documentRef) return
    documentRef.current = {
      scrollToPage: (page: number) => {
        const el = hostRef.current?.querySelector(`.canarySignPdfPage[data-page="${page}"]`) as HTMLElement | null
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      },
      scrollToField: (id: string) => {
        const el = Array.from(hostRef.current?.querySelectorAll<HTMLButtonElement>('[data-sign-field]') ?? [])
          .find((field) => field.dataset.signField === id)
        el?.focus({ preventScroll: true })
        el?.scrollIntoView({ block: 'center', inline: 'center' })
      },
      pageCount: pages.length,
      visiblePage,
    }
    return () => {
      documentRef.current = null
    }
  }, [documentRef, pages.length, visiblePage])

  useEffect(() => {
    onVisiblePageChangeRef.current?.(visiblePage, pages.length)
  }, [visiblePage, pages.length])

  function reportError(message: string) {
    setErr(message)
    onErrorRef.current?.(message)
  }

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    let task: ReturnType<typeof pdfjsLib.getDocument> | undefined
    setPages([])
    setErr(null)
    setLoading(true)
    setVisiblePage(1)

    void (async () => {
      try {
        const headers = new Headers()
        applyAuthHeaders(headers, authToken)
        const res = await fetch(pdfUrl, { headers, signal: controller.signal })
        if (cancelled || isSessionCurrentRef.current?.() === false) return
        if (!res.ok) {
          if (!cancelled) {
            reportError(
              !portalControls && res.status === 503
                ? 'Could not convert this document for signing. Try a PDF, or check ONLYOFFICE is available.'
                : portalControls
                  ? 'Could not load the document preview. Try again or contact the sender.'
                  : 'Could not load the document for preview. Check the file and try again.',
            )
          }
          return
        }
        const buf = await res.arrayBuffer()
        if (cancelled) return
        task = pdfjsLib.getDocument({ data: new Uint8Array(buf) })
        const pdf = await task.promise
        if (cancelled) return

        const hostWidth = hostRef.current?.clientWidth || 720
        const dpr = Math.min((window.devicePixelRatio || 1) * (portalControls ? 1.5 : 1), 2)
        const next: PageView[] = []
        for (let p = 1; p <= pdf.numPages; p += 1) {
          const page = await pdf.getPage(p)
          const base = page.getViewport({ scale: 1 })
          const screenScale = Math.min(1.15, (hostWidth - 8) / base.width)
          const cssScale = Math.max(portalControls ? 0.75 : 0.5, screenScale)
          const viewport = page.getViewport({ scale: cssScale * dpr })
          const canvas = document.createElement('canvas')
          canvas.width = viewport.width
          canvas.height = viewport.height
          const ctx = canvas.getContext('2d')
          if (!ctx) {
            if (!cancelled) reportError('This browser cannot display the PDF preview.')
            return
          }
          await page.render({ canvasContext: ctx, viewport }).promise
          if (cancelled) return
          next.push({
            page: p,
            width: viewport.width / dpr,
            height: viewport.height / dpr,
            widthPt: base.width,
            heightPt: base.height,
            dataUrl: canvas.toDataURL('image/png'),
            fitWidth: base.width * 1.15,
          })
        }
        if (!cancelled) {
          if (!next.length) {
            reportError('This document has no pages to display.')
          } else {
            setPages(next)
          }
        }
      } catch {
        if (!cancelled) reportError(portalControls
          ? 'Could not display the document preview. Try again or contact the sender.'
          : 'Could not display this document. Try again, or use a PDF.')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => {
      cancelled = true
      controller.abort()
      void task?.destroy().catch(() => {})
    }
  }, [pdfUrl, authToken, retryKey, portalControls])

  useEffect(() => {
    if (pages.length <= 1) return
    const root = hostRef.current
    if (!root) return
    if (typeof IntersectionObserver === 'undefined') return
    const ratios = new Map<number, number>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const page = Number((entry.target as HTMLElement).dataset.page || 0)
          if (!page) continue
          ratios.set(page, entry.isIntersecting ? entry.intersectionRatio : 0)
        }
        let best = 1
        let bestRatio = -1
        for (const [page, ratio] of ratios) {
          if (ratio > bestRatio) {
            bestRatio = ratio
            best = page
          }
        }
        if (bestRatio >= 0) setVisiblePage(best)
      },
      { root: null, threshold: [0.15, 0.35, 0.55, 0.75] },
    )
    for (const el of root.querySelectorAll('.canarySignPdfPage')) {
      observer.observe(el)
    }
    return () => observer.disconnect()
  }, [pages])

  useEffect(() => {
    if (!onOverlayMove && !onOverlayResize) return

    function onPointerMove(e: PointerEvent) {
      const drag = dragRef.current
      if (!drag) return
      const pageEl = hostRef.current?.querySelector(`.canarySignPdfPage[data-page="${drag.page}"]`) as HTMLElement | null
      if (!pageEl) return
      const { x_pct, y_pct } = pctFromEvent(pageEl, e.clientX, e.clientY)
      drag.moved = true

      if (drag.mode === 'resize' && onOverlayResize) {
        const w = Math.max(MIN_W, Math.min(100 - drag.startX, x_pct - drag.startX))
        const h = Math.max(MIN_H, Math.min(100 - drag.startY, y_pct - drag.startY))
        onOverlayResize(drag.id, {
          page: drag.page,
          x_pct: drag.startX,
          y_pct: drag.startY,
          w_pct: w,
          h_pct: h,
        })
        return
      }

      if (drag.mode === 'move' && onOverlayMove) {
        const nextX = Math.max(0, Math.min(100 - drag.startW, x_pct - drag.grabOffsetXPct))
        const nextY = Math.max(0, Math.min(100 - drag.startH, y_pct - drag.grabOffsetYPct))
        onOverlayMove(drag.id, { page: drag.page, x_pct: nextX, y_pct: nextY })
      }
    }

    function onPointerUp() {
      const drag = dragRef.current
      dragRef.current = null
      setDraggingId(null)
      if (drag && !drag.moved) onOverlayClick?.(drag.id)
    }

    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
    }
  }, [onOverlayMove, onOverlayResize, onOverlayClick])

  function handlePageClick(e: React.MouseEvent<HTMLDivElement>, page: number) {
    if (!onPageClick) return
    if (dragRef.current?.moved) return
    if ((e.target as HTMLElement).closest('.canarySignFieldOverlay')) return
    const { x_pct, y_pct } = pctFromEvent(e.currentTarget, e.clientX, e.clientY)
    onPageClick({ page, x_pct, y_pct })
  }

  function startMove(e: React.PointerEvent<HTMLButtonElement>, o: CanarySignOverlayField) {
    if (!onOverlayMove) {
      e.stopPropagation()
      return
    }
    e.preventDefault()
    e.stopPropagation()
    const pageEl = e.currentTarget.closest('.canarySignPdfPage') as HTMLElement | null
    if (!pageEl) return
    const { x_pct, y_pct } = pctFromEvent(pageEl, e.clientX, e.clientY)
    dragRef.current = {
      mode: 'move',
      id: o.id,
      page: o.page,
      grabOffsetXPct: x_pct - o.x_pct,
      grabOffsetYPct: y_pct - o.y_pct,
      startX: o.x_pct,
      startY: o.y_pct,
      startW: o.w_pct,
      startH: o.h_pct,
      moved: false,
    }
    setDraggingId(o.id)
    onOverlayClick?.(o.id)
  }

  function startResize(e: React.PointerEvent<HTMLSpanElement>, o: CanarySignOverlayField) {
    if (!onOverlayResize) return
    e.preventDefault()
    e.stopPropagation()
    dragRef.current = {
      mode: 'resize',
      id: o.id,
      page: o.page,
      grabOffsetXPct: 0,
      grabOffsetYPct: 0,
      startX: o.x_pct,
      startY: o.y_pct,
      startW: o.w_pct,
      startH: o.h_pct,
      moved: false,
    }
    setDraggingId(o.id)
    onOverlayClick?.(o.id)
  }

  const numPages = pages.length

  return (
    <div
      ref={hostRef}
      className={[className, portalControls && 'portalSignPdf'].filter(Boolean).join(' ')}
      style={{ cursor: placing ? 'crosshair' : undefined, minHeight: 120, position: 'relative' }}
    >
      {portalControls && numPages > 0 ? (
        <div className="portalSignPdfToolbar" aria-label="Document view controls">
          <span className="muted" aria-live="polite">Page {visiblePage} of {numPages}</span>
          <div className="portalSignControls">
            <button type="button" className="btn" aria-label="Zoom out" disabled={zoom === 100}
              onClick={() => setZoom((value) => Math.max(100, value - 25))}>−</button>
            <button type="button" className="btn" aria-pressed={zoom === 100} onClick={() => setZoom(100)}>
              Fit width
            </button>
            <button type="button" className="btn" aria-label="Zoom in" disabled={zoom === 200}
              onClick={() => setZoom((value) => Math.min(200, value + 25))}>+</button>
            {zoom !== 100 ? <span className="muted" role="status">{zoom}%</span> : null}
          </div>
        </div>
      ) : numPages > 1 ? (
        <div
          className="muted"
          style={{
            position: 'sticky',
            top: 0,
            zIndex: 2,
            alignSelf: 'flex-start',
            display: 'inline-block',
            marginBottom: 8,
            padding: '4px 10px',
            fontSize: 12,
            background: 'rgba(255, 255, 255, 0.92)',
            border: '1px solid #e2e8f0',
            borderRadius: 6,
            boxShadow: '0 1px 2px rgba(15, 23, 42, 0.06)',
          }}
          aria-live="polite"
        >
          Page {visiblePage} of {numPages}
        </div>
      ) : null}
      {loading ? <div className="muted">Loading document preview…</div> : null}
      {err ? (
        <div className="stack" style={{ gap: 8 }}>
          <div className="error">{err}</div>
          <div>
            <button type="button" className="btn" onClick={() => setRetryKey((k) => k + 1)}>
              Retry
            </button>
          </div>
        </div>
      ) : null}
      {!loading && !err && numPages === 0 ? (
        <div className="muted">No pages to show for this document.</div>
      ) : null}
      <div
        className={portalControls ? 'portalSignPdfViewport' : undefined}
        tabIndex={portalControls && zoom > 100 ? 0 : undefined}
        aria-label={portalControls ? 'PDF pages' : undefined}
        role={portalControls ? 'region' : undefined}
      >
      <div style={portalControls ? { width: `${zoom}%` } : undefined}>
      {pages.map((p) => (
        <div
          key={p.page}
          className="canarySignPdfPage"
          data-page={String(p.page)}
          onClick={(e) => handlePageClick(e, p.page)}
          style={{
            position: 'relative',
            margin: '0 auto 12px',
            width: portalControls ? `min(100%, ${(p.fitWidth * zoom) / 100}px)` : p.width,
            height: portalControls ? undefined : p.height,
            aspectRatio: portalControls ? p.width / p.height : undefined,
          }}
        >
          <img
            src={p.dataUrl}
            alt={`Page ${p.page}`}
            draggable={false}
            style={{
              display: 'block',
              width: portalControls ? '100%' : p.width,
              height: portalControls ? '100%' : p.height,
              boxShadow: '0 1px 4px rgba(15, 23, 42, 0.12)',
              borderRadius: 4,
              pointerEvents: 'none',
              userSelect: 'none',
            }}
          />
          {formWidgets
            .filter((w) => w.page === p.page)
            .map((w) => {
              const commonStyle: CSSProperties = {
                position: 'absolute',
                left: `${w.x_pct}%`,
                top: `${w.y_pct}%`,
                width: `${w.w_pct}%`,
                height: `${w.h_pct}%`,
                zIndex: 3,
                boxSizing: 'border-box',
                margin: 0,
                font: 'inherit',
                fontSize: 'clamp(9px, 1.6vw, 12px)',
                lineHeight: 1.2,
              }
              if (w.field_type === 'checkbox' || (w.field_type === 'radio' && w.export_value)) {
                const exportValue = (w.export_value || '').trim()
                const radio = w.field_type === 'radio'
                const checked = exportValue
                  ? String(w.value ?? '') === exportValue ||
                    (w.value === true && exportValue.toLowerCase() === 'included')
                  : Boolean(w.value)
                const widgetKey = exportValue ? `${w.name}::${exportValue}` : w.name
                return (
                  <label
                    key={widgetKey}
                    className="canarySignFormWidget canarySignFormWidget--checkbox"
                    title={w.label || exportValue || w.name}
                    style={{
                      ...commonStyle,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: w.editable ? 'rgba(255,255,255,0.55)' : 'transparent',
                      border: w.editable ? '1px solid rgba(37, 99, 235, 0.45)' : '1px solid transparent',
                      borderRadius: 2,
                      cursor: w.editable ? 'pointer' : 'default',
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type={radio ? 'radio' : 'checkbox'}
                      name={radio ? `acro:${w.name}` : undefined}
                      checked={checked}
                      disabled={!w.editable}
                      aria-label={w.label || exportValue || w.name}
                      onChange={(e) => {
                        if (!onFormWidgetChange) return
                        if (exportValue) {
                          onFormWidgetChange(w.name, e.target.checked ? exportValue : '')
                        } else {
                          onFormWidgetChange(w.name, e.target.checked)
                        }
                      }}
                      style={{ width: '70%', height: '70%', margin: 0, cursor: w.editable ? 'pointer' : 'default' }}
                    />
                  </label>
                )
              }
              if (w.field_type === 'choice' || w.field_type === 'radio') {
                return (
                  <select
                    key={w.name}
                    className="canarySignFormWidget"
                    title={w.label || w.name}
                    aria-label={w.label || w.name}
                    value={String(w.value ?? '')}
                    disabled={!w.editable}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) => onFormWidgetChange?.(w.name, e.target.value)}
                    style={{
                      ...commonStyle,
                      background: w.editable ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.72)',
                      border: '1px solid rgba(37, 99, 235, 0.45)',
                      borderRadius: 2,
                      padding: '0 2px',
                    }}
                  >
                    <option value="">Select…</option>
                    {(w.options || []).map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                )
              }
              const textStyle: CSSProperties = {
                ...commonStyle,
                background: w.editable ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.72)',
                border: '1px solid rgba(37, 99, 235, 0.45)',
                borderRadius: 2,
                padding: '1px 3px',
                resize: 'none',
                overflow: 'auto',
                color: '#0f172a',
              }
              const onTextClick = (e: MouseEvent) => e.stopPropagation()
              const onTextChange = (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
                onFormWidgetChange?.(w.name, e.target.value)
              if (w.multiline || w.h_pct >= 4.5) {
                return (
                  <textarea
                    key={w.name}
                    className="canarySignFormWidget"
                    title={w.label || w.name}
                    aria-label={w.label || w.name}
                    value={String(w.value ?? '')}
                    disabled={!w.editable}
                    rows={2}
                    onClick={onTextClick}
                    onChange={onTextChange}
                    style={textStyle}
                  />
                )
              }
              return (
                <input
                  key={w.name}
                  type="text"
                  className="canarySignFormWidget"
                  title={w.label || w.name}
                  aria-label={w.label || w.name}
                  value={String(w.value ?? '')}
                  disabled={!w.editable}
                  onClick={onTextClick}
                  onChange={onTextChange}
                  style={textStyle}
                />
              )
            })}
          {overlays
            .filter((o) => o.page === p.page)
            .map((o) => {
              const border = o.color || '#2563eb'
              const fill = o.fill || hexToFill(border)
              const ink = o.signatureInk && layoutSignatureInk(
                p.widthPt * o.w_pct / 100, p.heightPt * o.h_pct / 100, o.signatureInk,
              )
              const signature = o.signatureInk && ink
              return (
                <button
                  key={o.id}
                  type="button"
                  aria-label={o.unappliedPreview ? `${o.label} (unapplied preview)` : o.label}
                  data-sign-field={o.id}
                  className={`canarySignFieldOverlay${o.selected ? ' canarySignFieldOverlay--selected' : ''}${
                    draggingId === o.id ? ' canarySignFieldOverlay--dragging' : ''
                  }`}
                  style={{
                    left: `${o.x_pct}%`,
                    top: `${o.y_pct}%`,
                    width: `${o.w_pct}%`,
                    height: `${o.h_pct}%`,
                    zIndex: 4,
                    borderColor: border,
                    borderWidth: signature ? 0 : undefined,
                    outline: signature ? `${o.selected ? 2 : 1}px ${o.unappliedPreview ? 'dashed' : 'solid'} ${border}` : undefined,
                    background: signature ? 'transparent' : o.previewText ? 'rgba(255,255,255,0.96)' : fill,
                    boxShadow: !signature && o.selected ? `0 0 0 2px ${border}` : undefined,
                    cursor: onOverlayMove ? 'grab' : 'pointer',
                  }}
                  title={onOverlayMove ? `${o.label} - drag to move${resizable ? ', corner to resize' : ''}` : o.label}
                  onPointerDown={(e) => startMove(e, o)}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (!onOverlayMove || e.detail === 0) onOverlayClick?.(o.id)
                  }}
                >
                  {o.signatureInk && ink ? (
                    <img
                      src={`data:image/png;base64,${o.signatureInk.image_b64}`}
                      alt=""
                      draggable={false}
                      style={{
                        position: 'absolute',
                        left: `${ink.left * 100}%`,
                        top: `${ink.top * 100}%`,
                        width: `${ink.width * 100}%`,
                        height: `${ink.height * 100}%`,
                        pointerEvents: 'none',
                      }}
                    />
                  ) : o.previewText ? (
                    <span className="canarySignFieldOverlay__value canarySignFieldOverlay__value--plain">
                      {o.previewText}
                    </span>
                  ) : (
                    <span className="canarySignFieldOverlay__label">{o.label}</span>
                  )}
                  {resizable && o.selected && onOverlayResize ? (
                    <span
                      className="canarySignFieldOverlay__resize"
                      onPointerDown={(e) => startResize(e, o)}
                      title="Resize"
                    />
                  ) : null}
                </button>
              )
            })}
        </div>
      ))}
      </div>
      </div>
    </div>
  )
}

export function defaultFieldSize(fieldType: string): { w_pct: number; h_pct: number } {
  switch (fieldType) {
    case 'signature':
      // Wider than tall - matches typical signature lines and avoids stamp stretch.
      return { w_pct: 28, h_pct: 4.5 }
    case 'initials':
      return { w_pct: 10, h_pct: 4 }
    case 'printed_name':
      return { w_pct: 28, h_pct: 4 }
    case 'date':
      return { w_pct: 18, h_pct: 4 }
    case 'checkbox':
      return { w_pct: 4, h_pct: 3.5 }
    default:
      return { w_pct: 22, h_pct: 4 }
  }
}

export function fieldTypeLabel(fieldType: string): string {
  switch (fieldType) {
    case 'signature':
      return 'Signature'
    case 'initials':
      return 'Initials'
    case 'printed_name':
      return 'Printed name'
    case 'date':
      return 'Date'
    case 'checkbox':
      return 'Checkbox'
    default:
      return fieldType
  }
}

export function formatUkDate(d = new Date()): string {
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`
}
