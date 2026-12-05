import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { apiFetch } from '../api'
import { DialogProvider } from '../DialogProvider'
import type { CanarySignMailOut, CanarySignRecipientDeliveryOut, CanarySignSigningRequestOut } from '../types'
import { CaseCanarySignRequests } from './CaseCanarySignRequests'

vi.mock('../api', async (importOriginal) => ({
  ...await importOriginal<typeof import('../api')>(),
  apiFetch: vi.fn(),
}))
afterEach(() => { cleanup(); vi.resetAllMocks() })

const matterPath = '/cases/matter/canary-sign/requests'
const requestPath = `${matterPath}/new-request`

function mail(state: CanarySignMailOut['state'], kind: CanarySignMailOut['kind'] = 'invitation'): CanarySignMailOut {
  return {
    id: `${kind}-id`, version: 3, state, kind,
    created_at: '2026-10-25T10:00:00Z', updated_at: '2026-10-25T10:01:00Z',
  }
}

function requestWith(deliveries: CanarySignRecipientDeliveryOut[]): CanarySignSigningRequestOut {
  return {
    id: 'new-request', case_id: 'matter', source_file_id: 'file', subject: 'Client agreement',
    status: 'pending', order_mode: 'parallel',
    recipients: deliveries.map((delivery, index) => ({
      id: `signer-${index}`, name: `Signer ${index + 1}`, email: 'private@example.test',
      routing_order: index + 1, status: 'pending', delivery,
    })),
  }
}

it('shows queued delivery in the request and refreshes to provider acceptance', async () => {
  const fetch = vi.mocked(apiFetch)
  fetch.mockResolvedValueOnce(requestWith([{ state: 'queued', can_remind: false, latest: mail('queued') }]))
    .mockResolvedValueOnce(requestWith([{ state: 'provider_accepted', can_remind: true, latest: mail('provider_accepted') }]))
  const user = userEvent.setup()
  render(<DialogProvider><CaseCanarySignRequests caseId="matter" token="token" requestId="new-request" /></DialogProvider>)
  expect(await screen.findByText('Email: Queued · Invitation')).toBeInTheDocument()
  expect(fetch).toHaveBeenLastCalledWith(requestPath, expect.objectContaining({ token: 'token' }))
  expect(screen.queryByRole('button', { name: 'Remind…' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Refresh delivery status' }))
  expect(await screen.findByText('Email: Accepted by email provider · Invitation')).toBeInTheDocument()
  expect(screen.getByText('Provider acceptance does not confirm inbox delivery.')).toBeInTheDocument()
})

it('separates signing, latest email outcomes, waiting order and legacy history', async () => {
  vi.mocked(apiFetch).mockResolvedValue([
    requestWith([
      { state: 'failed', can_remind: false, code: 'transport_disabled_or_unconfigured', latest: mail('failed', 'reminder'), previous: mail('provider_accepted') },
      { state: 'waiting_turn', can_remind: false, latest: mail('queued') },
      { state: 'uncertain', can_remind: false, latest: mail('uncertain') },
      { state: 'not_recorded', can_remind: false },
    ]),
  ])
  const user = userEvent.setup()
  render(<DialogProvider><CaseCanarySignRequests caseId="matter" token="token" /></DialogProvider>)
  expect(await screen.findByText('Awaiting signatures')).toBeInTheDocument()
  const [failed, waiting, uncertain, legacy] = screen.getAllByRole('listitem')
  expect(within(failed).getByText(/Signing: Outstanding/)).toBeInTheDocument()
  expect(within(failed).getByText('Email: Delivery failed · Reminder')).toBeInTheDocument()
  expect(within(failed).getByText(/email delivery is disabled, unconfigured, or unavailable/i)).toBeInTheDocument()
  await user.click(within(failed).getByText('Delivery record and history'))
  expect(within(failed).getByText(/Previous invitation: Accepted by email provider/)).toBeVisible()
  expect(within(waiting).getByText('Email: Waiting for earlier signers · Invitation')).toBeInTheDocument()
  expect(within(uncertain).getByText(/review provider evidence before any retry/)).toBeInTheDocument()
  expect(within(legacy).getByText('Email: No delivery record')).toBeInTheDocument()
  expect(screen.queryByText('private@example.test')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Remind…' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Void request' })).toBeEnabled()
})

it('queues reminders only for eligible selected recipients and does not report delivery', async () => {
  const fetch = vi.mocked(apiFetch)
  const request = requestWith([
    { state: 'uncertain', can_remind: false, latest: mail('uncertain') },
    { state: 'provider_accepted', can_remind: true, latest: mail('provider_accepted') },
  ])
  fetch.mockResolvedValueOnce([request]).mockResolvedValueOnce(undefined).mockResolvedValueOnce([request])
  const user = userEvent.setup()
  render(<DialogProvider><CaseCanarySignRequests caseId="matter" token="token" /></DialogProvider>)
  await user.click(await screen.findByRole('button', { name: 'Remind…' }))
  expect(screen.queryByRole('checkbox', { name: 'Signer 1' })).not.toBeInTheDocument()
  expect(screen.getByRole('checkbox', { name: 'Signer 2' })).toBeChecked()
  await user.click(screen.getByRole('button', { name: 'Queue reminder' }))
  expect(await screen.findByText('Reminder queued.')).toBeInTheDocument()
  expect(fetch).toHaveBeenCalledWith(`${requestPath}/remind`, {
    token: 'token', method: 'POST', json: { recipient_ids: ['signer-1'] },
  })
})

it('offers the signed document and completion certificate when signing is finished', async () => {
  const request = {
    ...requestWith([{ state: 'provider_accepted', can_remind: false, latest: mail('provider_accepted') }]),
    status: 'completed', completed_at: '2026-12-04T15:00:00Z',
    signed_file_id: 'signed-file', certificate_file_id: 'certificate-file',
  }
  vi.mocked(apiFetch).mockResolvedValue([request])
  const fetchSpy = vi.spyOn(window, 'fetch').mockResolvedValue(new Response(new Blob(['pdf']), { status: 200 }))
  const user = userEvent.setup()
  render(<DialogProvider><CaseCanarySignRequests caseId="matter" token="token" /></DialogProvider>)
  expect(await screen.findByText(/The signed document is ready/)).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Download signed document' }))
  await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('/cases/matter/files/signed-file'), expect.anything()))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Download completion certificate' })).toBeEnabled())
  await user.click(screen.getByRole('button', { name: 'Download completion certificate' }))
  await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('/cases/matter/files/certificate-file'), expect.anything()))
  expect(screen.queryByRole('button', { name: 'Void request' })).not.toBeInTheDocument()
})

it('voids through the request action without changing recorded provider acceptance', async () => {
  const fetch = vi.mocked(apiFetch)
  const request = requestWith([
    { state: 'provider_accepted', can_remind: true, latest: mail('provider_accepted') },
  ])
  const voided = { ...request, status: 'voided' }
  fetch.mockResolvedValueOnce(request).mockResolvedValueOnce(voided).mockResolvedValueOnce(voided)
  const onFilesChanged = vi.fn()
  const user = userEvent.setup()
  render(
    <DialogProvider>
      <CaseCanarySignRequests caseId="matter" token="token" requestId="new-request" onFilesChanged={onFilesChanged} />
    </DialogProvider>,
  )
  await user.click(await screen.findByRole('button', { name: 'Void request' }))
  const confirm = screen.getByRole('dialog')
  expect(within(confirm).getByText(/does not recall email already sent/i)).toBeInTheDocument()
  await user.click(within(confirm).getByRole('button', { name: 'Void request' }))
  expect(await screen.findByText('Voided')).toBeInTheDocument()
  expect(screen.getByText('Email: Accepted by email provider · Invitation')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Remind…' })).not.toBeInTheDocument()
  expect(onFilesChanged).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledWith(`${requestPath}/void`, {
    token: 'token', method: 'POST', json: { reason: null },
  })
})
