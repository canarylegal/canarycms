import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { CanarySignPdfDocument, type CanarySignPdfDocumentHandle } from './CanarySignPdfDocument'

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({
    destroy: async () => {},
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
        render: () => ({ promise: Promise.resolve() }),
      }),
    }),
  }),
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('fits and zooms the page without refetching, and focuses the requested field', async () => {
  const fetch = vi.fn(async () => new Response(new Uint8Array([37, 80, 68, 70])))
  vi.stubGlobal('fetch', fetch)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,preview')
  const documentRef = { current: null as CanarySignPdfDocumentHandle | null }
  const onOverlayClick = vi.fn()
  render(<CanarySignPdfDocument
    pdfUrl="/api/portal/canary-sign/request/pdf"
    authToken="session"
    documentRef={documentRef}
    portalControls
    overlays={[{ id: 'my-field', page: 1, x_pct: 10, y_pct: 12, w_pct: 20, h_pct: 8, label: 'Signature field' }]}
    onOverlayClick={onOverlayClick}
  />)
  const image = await screen.findByRole('img', { name: 'Page 1' })
  const page = image.parentElement!
  const pages = page.parentElement!
  expect(pages).toHaveStyle({ width: '100%' })
  expect(screen.getByRole('button', { name: 'Zoom out' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
  expect(pages).toHaveStyle({ width: '125%' })
  fireEvent.click(screen.getByRole('button', { name: 'Fit width' }))
  expect(pages).toHaveStyle({ width: '100%' })
  expect(fetch).toHaveBeenCalledTimes(1)

  const field = screen.getByRole('button', { name: 'Signature field' })
  const scrollIntoView = vi.fn()
  Object.defineProperty(field, 'scrollIntoView', { value: scrollIntoView })
  documentRef.current?.scrollToField('my-field')
  expect(field).toHaveFocus()
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center', inline: 'center' })
  fireEvent.click(field, { detail: 0 })
  expect(onOverlayClick).toHaveBeenCalledWith('my-field')
})

it('draws the selected transparent PNG in the PDF-relative ink box without changing its aspect ratio', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([37, 80, 68, 70]))))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,preview')
  render(<CanarySignPdfDocument
    pdfUrl="/api/portal/canary-sign/request/pdf"
    authToken="session"
    portalControls
    overlays={[{
      id: 'my-field', page: 1, x_pct: 10, y_pct: 12, w_pct: 14, h_pct: 5, label: 'Signature field',
      unappliedPreview: true, signatureInk: { image_b64: 'exact-mark', width: 130, height: 65 },
    }]}
  />)
  const field = await screen.findByRole('button', { name: 'Signature field (unapplied preview)' })
  expect(field).toHaveStyle({ borderWidth: '0px', background: 'transparent' })
  const ink = field.querySelector('img')!
  expect(ink).toHaveAttribute('src', 'data:image/png;base64,exact-mark')
  expect(parseFloat(ink.style.left)).toBeCloseTo(100 / 28)
  expect(parseFloat(ink.style.top)).toBeCloseTo(5)
  expect(parseFloat(ink.style.width)).toBeCloseTo(60 / 84 * 100)
  expect(parseFloat(ink.style.height)).toBeCloseTo(75)
})
