import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PortalQuotePdfViewer } from './PortalQuotePdfViewer'

const getDocument = vi.hoisted(() => vi.fn())
vi.mock('pdfjs-dist', () => ({ GlobalWorkerOptions: {}, getDocument }))

function makePage(items: { str: string; hasEOL: boolean }[] = []) {
  return {
    getViewport: ({ scale }: { scale: number }) => ({ width: 600 * scale, height: 800 * scale }),
    render: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
    getTextContent: vi.fn(async () => ({ items })),
  }
}

function loadPages(...pages: ReturnType<typeof makePage>[]) {
  const destroy = vi.fn(async () => {})
  const getPage = vi.fn(async (number: number) => pages[number - 1])
  getDocument.mockReturnValue({ destroy, promise: Promise.resolve({ numPages: pages.length, getPage }) })
  return { destroy, getPage }
}

let width: number
let onResize: () => void
let disconnect: ReturnType<typeof vi.fn>
const successfulFetch = () => Promise.resolve(new Response(new Uint8Array([37, 80, 68, 70])))

beforeEach(() => {
  getDocument.mockReset()
  width = 376
  disconnect = vi.fn()
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
  vi.stubGlobal('devicePixelRatio', 2)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { onResize = callback }
    observe() {}
    disconnect() { disconnect() }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('fits, zooms and redraws with high DPI without refetching or restarting for a new callback', async () => {
  const fetch = vi.fn(successfulFetch)
  vi.stubGlobal('fetch', fetch)
  const page = makePage()
  let finishFirstRender!: () => void
  page.render.mockReturnValueOnce({
    cancel: vi.fn(),
    promise: new Promise<void>((resolve) => { finishFirstRender = resolve }),
  })
  const { destroy } = loadPages(page)
  const firstCallback = vi.fn()
  const nextCallback = vi.fn()
  const props = { fetchUrl: '/quote/pdf', portalToken: 'portal-token', title: 'The quote.pdf' }
  const { container, rerender, unmount } = render(<PortalQuotePdfViewer {...props} onPreviewStateChange={firstCallback} />)
  const user = userEvent.setup()
  const canvas = () => container.querySelector('canvas')

  expect(screen.getByRole('status')).toHaveTextContent('Loading quote preview…')
  // Change props while the fetch/render is still in flight, as a parent rerender would.
  rerender(<PortalQuotePdfViewer {...props} onPreviewStateChange={nextCallback} />)
  await waitFor(() => expect(page.render).toHaveBeenCalledOnce())
  expect(firstCallback).toHaveBeenCalledExactlyOnceWith({ loading: true, error: null })
  expect(nextCallback).not.toHaveBeenCalled()
  await act(async () => finishFirstRender())
  // Visible controls do not guarantee that the completion effect has run yet.
  await waitFor(() => expect(nextCallback).toHaveBeenCalledExactlyOnceWith({ loading: false, error: null }))
  const zoomIn = screen.getByRole('button', { name: 'Zoom in' })
  expect(canvas()).toHaveStyle({ width: '360px' })
  expect(canvas()?.width).toBe(720)
  const zoomOut = screen.getByRole('button', { name: 'Zoom out' })
  expect(zoomOut).toBeDisabled()
  await user.click(zoomIn)
  await waitFor(() => expect(canvas()).toHaveStyle({ width: '450px' }))
  expect(canvas()?.width).toBe(900)
  expect(zoomOut).toBeEnabled()
  await user.click(screen.getByRole('button', { name: 'Fit width' }))
  await waitFor(() => expect(canvas()).toHaveStyle({ width: '360px' }))
  act(() => { width = 256; onResize() })
  await waitFor(() => expect(canvas()).toHaveStyle({ width: '240px' }))
  expect(canvas()?.width).toBe(480)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(getDocument).toHaveBeenCalledTimes(1)
  expect(nextCallback).toHaveBeenCalledTimes(1)
  unmount()
  expect(destroy).toHaveBeenCalledOnce()
  expect(disconnect).toHaveBeenCalledOnce()
})

it('offers a readable per-page alternative and reports pages without extractable text', async () => {
  vi.stubGlobal('fetch', vi.fn(successfulFetch))
  const page = makePage([{ str: 'Scope and fees', hasEOL: true }, { str: 'Estimated total: $250', hasEOL: true }])
  const scanned = makePage()
  loadPages(page, scanned)
  const user = userEvent.setup()
  render(<PortalQuotePdfViewer fetchUrl="/quote/pdf" portalToken="portal-token" />)

  const scrollArea = await screen.findByRole('region', { name: 'PDF pages' })
  expect(scrollArea).toHaveAttribute('tabindex', '0')
  expect(page.getTextContent).not.toHaveBeenCalled()
  expect(screen.getByText('2 pages')).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Read PDF text' }))
  expect(await screen.findByRole('heading', { name: 'Page 1' })).toBeVisible()
  expect(screen.getByText(/Estimated total: \$250/)).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Page 2' })).toBeVisible()
  expect(screen.getByText(/No text could be extracted/)).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Hide PDF text' }))
  expect(screen.queryByRole('heading', { name: 'Page 1' })).not.toBeInTheDocument()
})

it('reports a fetch failure as an error rather than as an unfinished preview', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 503 })))
  const report = vi.fn()
  render(<PortalQuotePdfViewer fetchUrl="/quote/pdf" portalToken="portal-token" onPreviewStateChange={report} />)
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the quote preview.')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  // The alert renders before the effect reports the error to its parent.
  await waitFor(() => expect(report.mock.calls).toEqual([
    [{ loading: true, error: null }],
    [{ loading: false, error: 'Could not load the quote preview.' }],
  ]))
})

it('aborts stale fetches and cancels in-progress rendering when a quote changes', async () => {
  let resolveFirstFetch!: (response: Response) => void
  let finishRender!: () => void
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockImplementationOnce(() => new Promise((resolve) => { resolveFirstFetch = resolve }))
    .mockImplementationOnce(successfulFetch)
  vi.stubGlobal('fetch', fetch)
  const page = makePage()
  const cancel = vi.fn()
  page.render.mockReturnValue({ cancel, promise: new Promise((resolve) => { finishRender = resolve }) })
  const { destroy } = loadPages(page)
  const report = vi.fn()
  const { rerender, unmount } = render(
    <PortalQuotePdfViewer fetchUrl="/quote/old" portalToken="portal-token" onPreviewStateChange={report} />,
  )

  rerender(<PortalQuotePdfViewer fetchUrl="/quote/new" portalToken="portal-token" onPreviewStateChange={report} />)
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true)
  await waitFor(() => expect(page.render).toHaveBeenCalledOnce())
  await act(async () => resolveFirstFetch(await successfulFetch()))
  expect(getDocument).toHaveBeenCalledOnce()
  unmount()
  expect(cancel).toHaveBeenCalledOnce()
  expect(destroy).toHaveBeenCalledOnce()
  await act(async () => finishRender())
  expect(report.mock.calls).toEqual([[{ loading: true, error: null }], [{ loading: true, error: null }]])
})
