import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FirmSupportMenu, type SupportConfig } from './FirmSupportMenu'
import { DialogProvider } from './DialogProvider'
import { apiFetch } from './api'

vi.mock('./api', () => ({ apiFetch: vi.fn() }))
const fetch = vi.mocked(apiFetch)
const config: SupportConfig = {
  state: 'available', provider: 'Example Partner', revision: 'a'.repeat(64),
  contact: { email: 'help@example.com' },
  actions: [{ id: 'bug', label: 'Report a bug', type: 'email', category: 'bug', recipient: 'bugs@example.com' },
    { id: 'helpdesk', label: 'Open helpdesk', type: 'link', category: 'support', url: 'https://help.example.com' }],
}
const mount = () => render(<DialogProvider><FirmSupportMenu token="synthetic" expanded /></DialogProvider>)
beforeEach(() => { fetch.mockReset(); fetch.mockResolvedValue(config) })
afterEach(cleanup)

it('hides Support when no firm Support is configured', async () => {
  fetch.mockResolvedValue({ state: 'unconfigured', actions: [] })
  mount()
  await waitFor(() => expect(fetch).toHaveBeenCalled())
  expect(screen.queryByRole('button', { name: 'Support' })).toBeNull()
})

it('uses firm labels, exposes external links and binds the form to its exact action', async () => {
  mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Support' }))
  expect(await screen.findByRole('link', { name: 'Open helpdesk ↗' })).toHaveAttribute('href', 'https://help.example.com')
  fireEvent.click(await screen.findByRole('button', { name: 'Report a bug' }))
  expect(screen.getByText(/Your message will be emailed/)).toHaveTextContent('Example Partner (bugs@example.com)')
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Synthetic issue' } })
  fireEvent.change(screen.getByLabelText('Details'), { target: { value: 'Test details' } })
  fetch.mockResolvedValue({ ok: true })
  fireEvent.click(screen.getByRole('button', { name: 'Send bug report' }))
  await waitFor(() => expect(fetch).toHaveBeenLastCalledWith('/support/ticket', expect.objectContaining({
    token: 'synthetic', json: { action_id: 'bug', revision: config.revision, subject: 'Synthetic issue', message: 'Test details', urgency: 3, phone: null },
  })))
  expect(await screen.findByText('Your message has been sent to Example Partner.')).toBeVisible()
})

it('shows contact-only fallback when rechecking the package fails', async () => {
  mount()
  const button = await screen.findByRole('button', { name: 'Support' })
  fetch.mockRejectedValue(new Error('Unavailable'))
  fireEvent.click(button)
  expect(await screen.findByText(/Support options could not be checked/)).toBeVisible()
  expect(screen.getByRole('link', { name: 'help@example.com' })).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Report a bug' })).toBeNull()
  expect(screen.queryByRole('link', { name: 'Open helpdesk ↗' })).toBeNull()
})

it('retains draft text on a stale-version rejection without claiming success', async () => {
  mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Support' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Report a bug' }))
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Keep this draft' } })
  fireEvent.change(screen.getByLabelText('Details'), { target: { value: 'Details' } })
  fetch.mockRejectedValue(new Error('Support options changed. Close and reopen Support before sending.'))
  fireEvent.click(screen.getByRole('button', { name: 'Send bug report' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Support options changed')
  expect(screen.getByLabelText('Subject')).toHaveValue('Keep this draft')
  expect(screen.queryByText(/Your message has been sent/)).toBeNull()
})
