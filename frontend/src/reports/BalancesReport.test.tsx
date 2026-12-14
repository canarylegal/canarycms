import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BalancesReportBody } from './BalancesReport'

afterEach(cleanup)

it('describes the inclusive accounting scope and preserves signed report rows and totals', () => {
  render(<BalancesReportBody
    shared={{ token: 'test', busy: false, setBusy: vi.fn(), setErr: vi.fn(),
      setOpenFilterId: vi.fn(), requireFeeEarners: () => true,
      feeEarnerPayload: { fee_earner_user_ids: ['fee-earner'] } }}
    preview={{ rows: [{ case_id: 'closed', case_number: '000028', client_name: 'Example Client',
      matter_description: 'Closed matter with an outstanding balance', fee_earner_name: 'Example Solicitor',
      client_balance_pence: 5000, office_balance_pence: -219600 }],
      totals: { client_balance_pence: 5000, office_balance_pence: -219600 } }}
    setPreview={vi.fn()}
  />)
  expect(screen.getByText(/Includes matters with status Closed or Archived/)).toHaveTextContent('anticipated entries are excluded')
  const row = screen.getByText('000028').closest('tr')!
  expect(within(row).getByText('-£2,196.00')).toBeInTheDocument()
  expect(within(screen.getByLabelText('Report totals')).getByText('-£2,196.00')).toBeInTheDocument()
})
