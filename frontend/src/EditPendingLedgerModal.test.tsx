import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { apiFetch } from './api'
import { EditPendingLedgerModal } from './EditPendingLedgerModal'

vi.mock('./api', () => ({ apiFetch: vi.fn() }))
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('lets staff supply missing bank details on an existing anticipated posting', async () => {
  vi.mocked(apiFetch).mockImplementation((path) => Promise.resolve(path.includes('/bank-accounts')
    ? [{ id: 'bank-a', name: 'Client bank', is_active: true }] : undefined) as never)
  const saved = vi.fn()
  render(<EditPendingLedgerModal caseId="case" token="test" pairId="pair" amountPence={1000}
    description="Expected receipt" reference="REF" isAnticipated anticipatedForDate="2026-12-20"
    clientPosting open onClose={vi.fn()} onSaved={saved} />)
  await screen.findByRole('option', { name: 'Client bank' })
  fireEvent.change(screen.getByLabelText('Client bank account'), { target: { value: 'bank-a' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }))
  await screen.findByText('Select both a client bank account and payment method.')
  expect(saved).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Payment method'), { target: { value: 'bacs' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }))
  await waitFor(() => expect(saved).toHaveBeenCalledOnce())
  expect(apiFetch).toHaveBeenCalledWith('/cases/case/ledger/pairs/pair', expect.objectContaining({
    method: 'PATCH', json: expect.objectContaining({ firm_bank_account_id: 'bank-a', payment_method: 'bacs' }),
  }))
})

it('does not request or submit bank details for an office-only posting', async () => {
  vi.mocked(apiFetch).mockResolvedValue(undefined)
  render(<EditPendingLedgerModal caseId="case" token="test" pairId="pair" amountPence={1000}
    description="Office entry" reference="" isAnticipated={false} anticipatedForDate=""
    open onClose={vi.fn()} onSaved={vi.fn()} />)
  expect(screen.queryByLabelText('Client bank account')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }))
  await waitFor(() => expect(apiFetch).toHaveBeenCalledOnce())
  expect(vi.mocked(apiFetch).mock.calls[0][1]?.json).not.toHaveProperty('firm_bank_account_id')
})

it('amends an actual transaction date independently from the anticipated due date', async () => {
  vi.mocked(apiFetch).mockResolvedValue(undefined)
  render(<EditPendingLedgerModal caseId="case" token="test" pairId="pair" amountPence={1000}
    description="Received late" reference="" isAnticipated anticipatedForDate="2026-02-10"
    open onClose={vi.fn()} onSaved={vi.fn()} />)
  fireEvent.change(screen.getByLabelText(/^Transaction date/), { target: { value: '2026-01-31' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }))
  await waitFor(() => expect(apiFetch).toHaveBeenCalledOnce())
  expect(vi.mocked(apiFetch).mock.calls[0][1]?.json).toMatchObject({ transaction_date: '2026-01-31', anticipated_for_date: '2026-02-10' })
})

it('can clear a pending transaction date to use the approval date', async () => {
  vi.mocked(apiFetch).mockResolvedValue(undefined)
  render(<EditPendingLedgerModal caseId="case" token="test" pairId="pair" amountPence={1000}
    description="Received late" reference="" isAnticipated={false} anticipatedForDate="" transactionDate="2026-01-31"
    open onClose={vi.fn()} onSaved={vi.fn()} />)
  fireEvent.change(screen.getByLabelText(/^Transaction date/), { target: { value: '' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save', exact: true }))
  await waitFor(() => expect(apiFetch).toHaveBeenCalledOnce())
  expect(vi.mocked(apiFetch).mock.calls[0][1]?.json).toHaveProperty('transaction_date', null)
})
