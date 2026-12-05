import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useEffect } from 'react'
import { PortalQuotePanel, type PortalQuotePanelProps } from './PortalQuotePanel'
import type { PortalQuotePreviewState } from './PortalQuotePdfViewer'
import type { PortalQuoteDeliveryViewOut } from './types/portal'

const preview = vi.hoisted(() => ({
  publish: undefined as ((state: PortalQuotePreviewState) => void) | undefined,
  mounted: vi.fn(),
}))

vi.mock('./PortalQuotePdfViewer', () => ({
  PortalQuotePdfViewer: ({ onPreviewStateChange }: {
    onPreviewStateChange: (state: PortalQuotePreviewState) => void
  }) => {
    useEffect(() => {
      preview.mounted()
      preview.publish = onPreviewStateChange
      return () => { preview.publish = undefined }
    }, [onPreviewStateChange])
    return null
  },
}))

const quote: PortalQuoteDeliveryViewOut = {
  id: 'delivery', file_id: 'file', grant_id: null, case_id: 'case', case_title: 'Garden Street purchase',
  original_filename: 'Garden Street quote.pdf', status: 'pending', can_respond: true,
  decline_reason: null, responded_at: null, portal_pdf_available: true,
}

function renderPanel(overrides?: Partial<PortalQuotePanelProps>) {
  const props: PortalQuotePanelProps = {
    quote,
    portalToken: 'portal-token',
    previewUrl: '/quote/pdf',
    onBack: vi.fn(),
    onDownload: vi.fn().mockResolvedValue(true),
    onRespond: vi.fn(),
    ...overrides,
  }
  return { ...render(<PortalQuotePanel {...props} />), props, user: userEvent.setup() }
}

function publishPreview(error: string | null) {
  act(() => preview.publish?.({ loading: false, error }))
}

beforeEach(() => {
  preview.mounted.mockClear()
})

afterEach(cleanup)

it('waits for review, then requires a deliberate, focused confirmation before accepting once', async () => {
  let resolveResponse!: (result: PortalQuoteDeliveryViewOut) => void
  const onRespond = vi.fn(() => new Promise<PortalQuoteDeliveryViewOut>((resolve) => { resolveResponse = resolve }))
  const { user } = renderPanel({ onRespond })
  expect(screen.getByRole('button', { name: 'Accept quote' })).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Retry preview' })).not.toBeInTheDocument()
  publishPreview(null)
  await user.click(screen.getByRole('button', { name: 'Accept quote' }))
  const confirmation = within(screen.getByRole('region', { name: 'Confirm acceptance' }))
  expect(confirmation.getByRole('heading', { name: 'Confirm acceptance' })).toHaveFocus()
  expect(confirmation.getByText('Garden Street quote.pdf')).toBeInTheDocument()
  expect(confirmation.getByText('Garden Street purchase')).toBeInTheDocument()
  expect(confirmation.getByText(/records your acceptance and tells your firm/)).toBeInTheDocument()
  expect(confirmation.getByRole('button', { name: 'Confirm acceptance' })).toBeDisabled()
  expect(onRespond).not.toHaveBeenCalled()

  await user.click(confirmation.getByRole('button', { name: 'Cancel' }))
  const accept = screen.getByRole('button', { name: 'Accept quote' })
  expect(accept).toHaveFocus()
  await user.click(accept)
  await user.click(screen.getByRole('checkbox', { name: 'I have reviewed this quote.' }))
  const submit = screen.getByRole('button', { name: 'Confirm acceptance' })
  fireEvent.click(submit)
  fireEvent.click(submit)
  expect(submit).toBeDisabled()
  expect(onRespond).toHaveBeenCalledExactlyOnceWith(true, null)
  await act(async () => resolveResponse({ ...quote, status: 'accepted', can_respond: false }))
  expect(screen.getByRole('heading', { name: 'Quote accepted' })).toHaveFocus()
  expect(screen.getByText('Your acceptance has been recorded.')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Accept quote' })).not.toBeInTheDocument()
})

it('offers one retry and one download, and accepts an explicitly reviewed download even if preview fails', async () => {
  const onDownload = vi.fn<PortalQuotePanelProps['onDownload']>()
    .mockRejectedValueOnce(new Error('Download unavailable.'))
    .mockResolvedValueOnce(true)
  const onRespond = vi.fn().mockResolvedValue({ ...quote, status: 'accepted', can_respond: false })
  const { user } = renderPanel({ onDownload, onRespond })
  publishPreview('Could not display the quote preview.')

  await user.click(screen.getByRole('button', { name: 'Retry preview' }))
  expect(preview.mounted).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('heading', { name: 'Review the quote' })).toHaveFocus()
  expect(screen.queryByRole('button', { name: 'Retry preview' })).not.toBeInTheDocument()
  publishPreview('Could not display the quote preview.')

  expect(screen.getAllByRole('button', { name: 'Retry preview' })).toHaveLength(1)
  expect(screen.getAllByRole('button', { name: 'Download quote' })).toHaveLength(1)
  await user.click(screen.getByRole('button', { name: 'Download quote' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Download unavailable.')
  expect(screen.getByRole('button', { name: 'Accept quote' })).toBeDisabled()

  await user.click(screen.getByRole('button', { name: 'Download quote' }))
  expect(screen.getByRole('status')).toHaveTextContent('Download started.')
  await user.click(screen.getByRole('button', { name: 'Accept quote' }))
  const confirm = screen.getByRole('button', { name: 'Confirm acceptance' })
  expect(confirm).toBeDisabled()
  await user.click(screen.getByRole('checkbox', { name: 'I have reviewed the downloaded quote.' }))
  await user.click(confirm)
  expect(onRespond).toHaveBeenCalledExactlyOnceWith(true, null)
})

it('retains the decline reason after failure and clears it only when cancelled or submitted', async () => {
  const onRespond = vi.fn<PortalQuotePanelProps['onRespond']>()
    .mockRejectedValueOnce(new Error('Could not reach the portal.'))
    .mockResolvedValueOnce({ ...quote, status: 'declined', can_respond: false, decline_reason: 'Timing' })
  const { user } = renderPanel({ onRespond, quote: { ...quote, portal_pdf_available: false } })
  const decline = screen.getByRole('button', { name: 'Decline' })
  await user.click(decline)
  const reason = () => screen.getByRole('textbox', { name: 'Reason for declining (optional)' })
  expect(reason()).toHaveFocus()
  await user.type(reason(), 'Cancel this draft')
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.getByRole('button', { name: 'Decline' })).toHaveFocus()
  expect(onRespond).not.toHaveBeenCalled()

  await user.click(screen.getByRole('button', { name: 'Decline' }))
  expect(reason()).toHaveValue('')
  await user.type(reason(), '  Timing  ')
  await user.click(screen.getByRole('button', { name: 'Submit decline' }))
  expect(screen.getByRole('alert')).toHaveTextContent('Could not reach the portal.')
  expect(reason()).toHaveValue('  Timing  ')
  await user.click(screen.getByRole('button', { name: 'Submit decline' }))
  expect(onRespond.mock.calls).toEqual([[false, 'Timing'], [false, 'Timing']])
  expect(screen.getByRole('heading', { name: 'Quote declined' })).toHaveFocus()
  expect(screen.getByText(/Timing/)).toBeInTheDocument()
})

it('allows a downloaded non-PDF quote to be reviewed but does not carry review to a different delivery', async () => {
  const { props, rerender, user } = renderPanel({
    quote: { ...quote, portal_pdf_available: false, original_filename: 'Garden Street quote.docx' },
    sessionBlocked: true,
  })
  expect(preview.mounted).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Download quote' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Decline' })).toBeDisabled()

  rerender(<PortalQuotePanel {...props} sessionBlocked={false} />)
  expect(screen.queryByRole('button', { name: 'Retry preview' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Download quote' }))
  await user.click(screen.getByRole('button', { name: 'Accept quote' }))
  const acknowledgement = screen.getByRole('checkbox', { name: 'I have reviewed the downloaded quote.' })
  await user.click(acknowledgement)

  rerender(<PortalQuotePanel {...props} sessionBlocked={false} quote={{ ...props.quote, id: 'other-quote' }} />)
  expect(acknowledgement).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Accept quote' })).toBeDisabled()
  expect(props.onRespond).not.toHaveBeenCalled()
})

it.each([
  ['accepted', 'Quote accepted'],
  ['declined', 'Quote declined'],
  ['superseded', 'Quote revised'],
  ['pending', 'Quote closed'],
])('shows a clear outcome and no decision controls for a %s quote that cannot be answered', (status, heading) => {
  renderPanel({ quote: { ...quote, status, can_respond: false } })
  expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Download quote' })).toBeEnabled()
  expect(screen.queryByRole('button', { name: 'Accept quote' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Decline' })).not.toBeInTheDocument()
})
