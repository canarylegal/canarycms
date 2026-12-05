import { useLayoutEffect, useRef, type PointerEvent } from 'react'
import { captureSignatureInk, SIGNATURE_INK, type SignatureMark } from './canarySignMarks'

type Point = { x: number; y: number }
export type SignatureStroke = Point[]

type Props = {
  initials: boolean
  busy: boolean
  strokes: SignatureStroke[]
  onChange: (strokes: SignatureStroke[]) => void
  onUse: (mark: SignatureMark) => void
  onError: () => void
}

function paint(canvas: HTMLCanvasElement, strokes: SignatureStroke[]) {
  const { width, height } = canvas.getBoundingClientRect()
  if (!width || !height) return
  const ratio = Math.min(window.devicePixelRatio || 1, 4)
  const pixelsWide = Math.max(1, Math.round(width * ratio))
  const pixelsHigh = Math.max(1, Math.round(height * ratio))
  if (canvas.width !== pixelsWide) canvas.width = pixelsWide
  if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.setTransform(pixelsWide / width, 0, 0, pixelsHigh / height, 0, 0)
  ctx.clearRect(0, 0, width, height)
  ctx.strokeStyle = SIGNATURE_INK
  ctx.lineWidth = 2.4
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const stroke of strokes) {
    if (stroke.length < 2) continue
    const first = stroke[0]
    ctx.beginPath()
    ctx.moveTo(first.x * width, first.y * height)
    for (let i = 1; i < stroke.length - 1; i++) {
      const current = stroke[i]
      const next = stroke[i + 1]
      ctx.quadraticCurveTo(current.x * width, current.y * height,
        ((current.x + next.x) / 2) * width, ((current.y + next.y) / 2) * height)
    }
    const last = stroke[stroke.length - 1]
    ctx.lineTo(last.x * width, last.y * height)
    ctx.stroke()
  }
}

export function CanarySignDrawingPad({
  initials, busy, strokes, onChange, onUse, onError,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const active = useRef<{ id: number; points: SignatureStroke } | null>(null)

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const redraw = () => paint(canvas, active.current ? [...strokes, active.current.points] : strokes)
    redraw()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(redraw)
    observer?.observe(canvas)
    window.addEventListener('resize', redraw)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', redraw)
    }
  }, [strokes])

  function pointer(e: PointerEvent<HTMLCanvasElement>, phase: 'down' | 'move' | 'up' | 'cancel') {
    const canvas = e.currentTarget
    const { left, top, width, height } = canvas.getBoundingClientRect()
    if (phase === 'cancel') {
      if (active.current?.id !== e.pointerId) return
      active.current = null
      paint(canvas, strokes)
      return
    }
    if (busy || !width || !height) return
    const point = (event: { clientX: number; clientY: number }): Point => ({
      x: Math.max(0, Math.min(1, (event.clientX - left) / width)),
      y: Math.max(0, Math.min(1, (event.clientY - top) / height)),
    })
    if (phase === 'down') {
      if (active.current || e.button !== 0) return
      active.current = { id: e.pointerId, points: [point(e)] }
      canvas.setPointerCapture?.(e.pointerId)
      return
    }
    const current = active.current
    if (!current || current.id !== e.pointerId) return
    const coalesced = e.nativeEvent.getCoalescedEvents?.()
    for (const event of coalesced?.length ? coalesced : [e]) {
      const next = point(event)
      const last = current.points[current.points.length - 1]
      if (Math.hypot((next.x - last.x) * width, (next.y - last.y) * height) >= 1.5) {
        current.points.push(next)
      }
    }
    if (phase === 'up') {
      active.current = null
      if (current.points.length > 1) onChange([...strokes, current.points])
      else paint(canvas, strokes)
    } else {
      paint(canvas, [...strokes, current.points])
    }
  }

  function chooseDrawing() {
    const canvas = canvasRef.current
    if (busy || active.current || !canvas || !strokes.length) return
    try {
      paint(canvas, strokes)
      onUse({ ...captureSignatureInk(canvas), mode: 'draw' })
    } catch {
      onError()
    }
  }

  return (
    <>
      <div className="portalSignPadFrame">
        <canvas
          ref={canvasRef}
          className="portalSignPad"
          role="img"
          aria-label={initials ? 'Initials drawing area' : 'Signature drawing area'}
          onPointerDown={(e) => pointer(e, 'down')}
          onPointerMove={(e) => pointer(e, 'move')}
          onPointerUp={(e) => pointer(e, 'up')}
          onPointerCancel={(e) => pointer(e, 'cancel')}
          onLostPointerCapture={(e) => pointer(e, 'cancel')}
        />
      </div>
      <div className="portalSignControls portalSignMarkActions">
        <button type="button" className="btn" disabled={busy || !strokes.length}
          onClick={() => onChange(strokes.slice(0, -1))}>Undo last stroke</button>
        <button type="button" className="btn" disabled={busy || !strokes.length}
          onClick={() => onChange([])}>Clear pad</button>
        <button type="button" className="btn primary" disabled={busy || !strokes.length}
          onClick={() => chooseDrawing()}>{initials ? 'Use drawn initials' : 'Use drawn signature'}</button>
      </div>
    </>
  )
}
