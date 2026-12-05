import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { apiFetch } from './api'
import { NewMatterModal } from './NewMatterModal'

vi.mock('./api', () => ({ apiFetch: vi.fn() }))
const request = vi.mocked(apiFetch)
const created = { id: 'existing-matter', case_number: 'Q000041' }
const actors = ['matter-wizard-tests', 'matter-wizard-retry', 'matter-wizard-email']

beforeEach(() => {
  request.mockImplementation(async (path) => {
    if (path === '/users') return actors.map((id) => ({
      id, display_name: 'Fee Earner', email: 'fee@example.com', is_active: true,
    })) as never
    if (path === '/matter-types') return [{ id: 'conveyancing', name: 'Conveyancing', sub_types: [
      { id: 'purchase', name: 'Purchase', prefix: 'Purchase of', portal_enabled_default: true, menus: [{ id: 'property', name: 'Property' }] },
    ] }] as never
    if (path === '/firm-capabilities') return { client_portal_enabled: true } as never
    if (path === '/case-sources') return [{ id: 'referral', name: 'Referral' }] as never
    if (path.startsWith('/contacts?')) return [{ id: 'contact-1', name: 'Existing Client', type: 'person', email: 'client@example.com' }] as never
    throw new Error(`Unexpected API request: ${path}`)
  })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  sessionStorage.clear()
})

const button = (name: string) => screen.getByRole('button', { name, exact: true })
const click = (name: string) => fireEvent.click(button(name))
const enter = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } })
const posted = () => request.mock.calls.filter(([path, opts]) => path === '/cases' && opts?.method === 'POST')

async function openWizard(user = actors[0]) {
  const onCreated = vi.fn()
  const props = { token: 'test', currentUserId: user, defaultStatus: 'quote' as const, onClose: vi.fn(), onCreated }
  const view = render(<NewMatterModal {...props} />)
  await screen.findByRole('option', { name: 'Conveyancing' })
  enter('Matter type', 'conveyancing')
  enter('Sub-type', 'purchase')
  click('Continue')
  return { view, props, onCreated }
}

async function linkExistingClient() {
  enter('Search global contacts', 'existing')
  fireEvent.click(await screen.findByRole('button', { name: 'Link as client', exact: true }))
}

it('suggests a matching directory contact instead of creating a duplicate', async () => {
  await openWizard()
  click('Skip property')
  enter('Matter description', 'Purchase of a site')
  click('Continue')
  click('Add a new contact')
  enter('First name', 'Existing')
  enter('Last name', 'Client')
  enter('Email (optional)', 'CLIENT@example.com')
  const matches = await screen.findByRole('region', { name: 'Possible existing contacts' })
  fireEvent.click(within(matches).getByRole('button', { name: 'Use existing contact Existing Client' }))
  expect(screen.queryByLabelText('First name')).toBeNull()
  expect(within(screen.getByRole('list', { name: 'Clients for this matter' })).getByText('Existing Client')).toBeTruthy()
  click('Continue to review')
  expect(within(screen.getByRole('region', { name: 'Clients' })).queryByText(/New directory contact/)).toBeNull()
})

function stageNewClient(email: string) {
  click('Add a new contact')
  enter('First name', 'New')
  enter('Last name', 'Client')
  enter('Email (optional)', email)
  click('Add as client')
}

it('skips blank property, refuses a bare prefix, and opens targeted editors from review', async () => {
  await openWizard()
  click('Skip property')
  expect((screen.getByLabelText('Matter description') as HTMLInputElement).value).toBe('')
  enter('Matter description', ' Purchase  of ')
  click('Continue')
  expect(screen.getByRole('alert').textContent).toContain('meaningful description')
  enter('Matter description', 'Purchase of land off West Lane')
  click('Continue')
  expect(screen.queryByLabelText('First name')).toBeNull()
  await linkExistingClient()
  click('Continue to review')
  expect(screen.getByRole('dialog', { name: 'New quote' })).toBeTruthy()
  expect(within(screen.getByRole('region', { name: 'Matter details' })).getByText('On')).toBeTruthy()
  expect(within(screen.getByRole('region', { name: 'Property' })).getByText('Not provided')).toBeTruthy()
  click('Edit details')
  fireEvent.click(screen.getByRole('checkbox', { name: /Enable portal/ }))
  click('Return to review')
  expect(within(screen.getByRole('region', { name: 'Matter details' })).getByText('Off')).toBeTruthy()
  click('Edit property')
  enter('Address line 1', 'West Lane')
  enter('Postcode', 'AB1 2CD')
  click('Return to review')
  const property = within(screen.getByRole('region', { name: 'Property' }))
  expect(property.getByText('West Lane')).toBeTruthy()
  expect(property.getByText('AB1 2CD')).toBeTruthy()
  expect(within(screen.getByRole('region', { name: 'Description' })).getByText('Purchase of land off West Lane')).toBeTruthy()
  expect(button('Create quote')).toBeTruthy()
})

it('stages new contacts, shows email errors inline, and replays exactly one complete request after reopening', async () => {
  const { view, props, onCreated } = await openWizard(actors[1])
  enter('Address line 1', '12 Test Road')
  enter('Charge date', '2026-07-14')
  click('Continue')
  expect((screen.getByLabelText('Matter description') as HTMLInputElement).value).toBe('Purchase of 12 Test Road')
  click('Continue')
  await linkExistingClient()
  stageNewClient('broken-email')
  expect(screen.getByLabelText('Email (optional)').getAttribute('aria-invalid')).toBe('true')
  expect(screen.getByRole('alert').textContent).toContain('valid email address')
  enter('Email (optional)', 'new@example.com')
  click('Add as client')
  expect(request.mock.calls.some(([path]) => path === '/contacts')).toBe(false)
  click('Continue to review')
  expect(within(screen.getByRole('region', { name: 'Clients' })).getByText(/New directory contact on creation/)).toBeTruthy()

  const original = request.getMockImplementation()!
  let submissions = 0
  request.mockImplementation(async (path, opts) => {
    if (path !== '/cases') return original(path, opts)
    if (submissions++ === 0) throw { status: 0, message: 'Lost response.' }
    return created as never
  })
  click('Create quote')
  await screen.findByRole('button', { name: 'Retry creation' })
  const first = posted()[0][1]?.json
  expect(first).toMatchObject({
    creation_key: expect.any(String),
    matter_description: 'Purchase of 12 Test Road',
    status: 'quote',
    portal_enabled: true,
    clients: [{ contact_id: 'contact-1' }, { new_contact: { name: 'New Client', email: 'new@example.com' } }],
    property_details: { uk: { line1: '12 Test Road' }, charge_date: '2026-07-14' },
  })
  expect(sessionStorage.getItem(`canary.matter-creation.${actors[1]}`)).toContain('12 Test Road')
  expect(screen.queryByRole('button', { name: 'Edit property' })).toBeNull()

  view.unmount()
  render(<NewMatterModal {...props} />)
  click('Retry creation')
  await waitFor(() => expect(onCreated).toHaveBeenCalledOnce())
  expect(onCreated).toHaveBeenCalledWith(created)
  expect(posted()[1][1]?.json).toEqual(first)
  expect(request.mock.calls.some(([path]) => path.startsWith('/cases/'))).toBe(false)
  expect(sessionStorage.getItem(`canary.matter-creation.${actors[1]}`)).toBeNull()
})

it('jumps to the affected draft when the server rejects an email, then accepts a corrected request', async () => {
  const { onCreated } = await openWizard(actors[2])
  click('Skip property')
  enter('Matter description', 'Purchase of another site')
  click('Continue')
  stageNewClient('new@example.com')
  click('Continue to review')
  const original = request.getMockImplementation()!
  let submissions = 0
  request.mockImplementation(async (path, opts) => {
    if (path !== '/cases') return original(path, opts)
    if (submissions++ === 0) throw { status: 422, body: { detail: [
      { loc: ['body', 'clients', 0, 'new_contact', 'email'], msg: 'This email is invalid.' },
    ] } }
    return created as never
  })
  click('Create quote')
  expect((await screen.findByRole('alert')).textContent).toBe('This email is invalid.')
  expect(screen.getByLabelText('Email (optional)').getAttribute('aria-invalid')).toBe('true')
  enter('Email (optional)', 'corrected@example.com')
  click('Update draft client')
  click('Return to review')
  click('Create quote')
  await waitFor(() => expect(onCreated).toHaveBeenCalledOnce())
  expect(posted()[1][1]?.json).toMatchObject({
    clients: [{ new_contact: { email: 'corrected@example.com' } }],
    property_details: null,
  })
  expect(posted()[1][1]?.json).not.toEqual(posted()[0][1]?.json)
})
