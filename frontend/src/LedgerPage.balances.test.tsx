import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiFetch } from './api'
import { LedgerPage } from './LedgerPage'
import type { LedgerOut } from './types'

vi.mock('./api', async (original) => ({
  ...await original<typeof import('./api')>(),
  apiFetch: vi.fn(),
}))

afterEach(() => { cleanup(); vi.resetAllMocks() })

describe('ledger balance signs', () => {
  it.each(['client', 'office'] as const)('preserves signed %s summary and running balances in both table views', async (account) => {
    const entries: LedgerOut['entries'] = [
      { id: 'debit', pair_id: '1', account_type: account, direction: 'debit', amount_pence: 219600,
        description: 'Approved debit', posted_at: '2026-12-14T10:00:00Z', is_approved: true },
      { id: 'pending', pair_id: '2', account_type: account, direction: 'credit', amount_pence: 900000,
        description: 'Unapproved credit', posted_at: '2026-12-14T11:00:00Z', is_approved: false },
      { id: 'anticipated', pair_id: '3', account_type: account, direction: 'credit', amount_pence: 900000,
        description: 'Anticipated credit', posted_at: '2026-12-14T12:00:00Z', is_approved: false, is_anticipated: true },
      { id: 'settled', pair_id: '4', account_type: account, direction: 'credit', amount_pence: 219600,
        description: 'Settling credit', posted_at: '2026-12-14T13:00:00Z', is_approved: true },
      { id: 'surplus', pair_id: '5', account_type: account, direction: 'credit', amount_pence: 5000,
        description: 'Credit balance', posted_at: '2026-12-14T14:00:00Z', is_approved: true },
    ]
    const ledger: LedgerOut = {
      client: { account_type: 'client', balance_pence: account === 'client' ? 5000 : 0 },
      office: { account_type: 'office', balance_pence: account === 'office' ? 5000 : 0 },
      entries,
    }
    vi.mocked(apiFetch).mockImplementation(async (path) => {
      if (path.endsWith('/ledger')) return ledger
      if (path.endsWith('/invoices')) return { case_id: 'case', invoices: [] }
      if (path === '/users/me/ledger-permissions') return {}
      return []
    })
    const { container } = render(<LedgerPage caseId="case" token="test" />)
    await screen.findByText('Approved debit')
    const checkRows = () => {
      for (const description of ['Approved debit', 'Unapproved credit', 'Anticipated credit']) {
        const row = screen.getByText(description).closest('tr')!
        expect(within(row).getByText('-£2,196.00')).toBeInTheDocument()
      }
      expect(screen.getByText('Settling credit').closest('tr')?.lastElementChild).toHaveTextContent('£0.00')
      expect(screen.getByText('Credit balance').closest('tr')).toHaveTextContent('£50.00')
      // Debit/credit amount cells remain unsigned; only balances can be negative.
      expect(within(screen.getByText('Approved debit').closest('tr')!).getByText('£2,196.00')).toBeInTheDocument()
    }
    checkRows()
    fireEvent.click(screen.getByRole('button', { name: account === 'office' ? 'Office' : 'Client', exact: true }))
    checkRows()
    expect(container.querySelector('.ledgerBalanceStrip')).toHaveTextContent('£50.00')

    // Refresh a debit balance as well, to cover the summary independently of rows.
    ledger[account].balance_pence = -219600
    vi.mocked(apiFetch).mockResolvedValueOnce({ ...ledger })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh', exact: true }))
    expect(await within(container.querySelector('.ledgerBalanceStrip') as HTMLElement).findByText('-£2,196.00')).toBeInTheDocument()
  })
})

it('orders late postings by accounting date and exposes unchanged entry and approval times', async () => {
  const entries: LedgerOut['entries'] = [
    { id: 'later', pair_id: '2', account_type: 'client', direction: 'debit', amount_pence: 5000,
      description: 'February payment', posted_at: '2026-02-02T10:00:00Z', recognised_at: '2026-02-02T10:00:00Z', is_approved: true },
    { id: 'late', pair_id: '1', account_type: 'client', direction: 'credit', amount_pence: 10000,
      description: 'Late January receipt', posted_at: '2026-02-05T14:30:00Z', recognised_at: '2026-02-05T15:00:00Z', transaction_date: '2026-01-31', is_approved: true },
  ]
  vi.mocked(apiFetch).mockImplementation(async path => {
    if (path.endsWith('/ledger')) return { entries, client: { account_type: 'client', balance_pence: 5000 }, office: { account_type: 'office', balance_pence: 0 } }
    if (path.endsWith('/invoices')) return { invoices: [] }
    if (path === '/users/me/ledger-permissions') return {}
    return []
  })
  render(<LedgerPage caseId="case" token="test" />)
  await screen.findByText('Late January receipt')
  fireEvent.click(screen.getByRole('button', { name: 'Client', exact: true }))
  const late = screen.getByText('Late January receipt').closest('tr')!
  expect(late).toHaveTextContent('31/01/2026')
  expect(late).toHaveTextContent('Entered: 05/02/2026')
  expect(late).toHaveTextContent('Approved: 05/02/2026')
  expect(late.lastElementChild).toHaveTextContent('£100.00')
  const payment = screen.getByText('February payment').closest('tr')!
  expect(payment.lastElementChild).toHaveTextContent('£50.00')
  expect(late.compareDocumentPosition(payment) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

it('uses entry order within the same accounting day without inventing a midnight payment', async () => {
  const { compareLedgerEntries } = await import('./ledgerDates')
  const receipt = { id: 'receipt', posted_at: '2026-01-31T12:00:00Z' } as LedgerOut['entries'][number]
  const payment = { id: 'payment', posted_at: '2026-02-05T12:00:00Z', transaction_date: '2026-01-31' } as LedgerOut['entries'][number]
  expect([payment, receipt].sort(compareLedgerEntries)).toEqual([receipt, payment])
})
