import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import PortalPage from './PortalPage'
import { portalViewUrl, readPortalView } from './portal/portalView'

vi.mock('./PortalCanarySignPanel', () => ({ PortalCanarySignPanel: () => null }))
vi.mock('./PortalQuotePdfViewer', () => ({ PortalQuotePdfViewer: () => null }))
vi.mock('./PortalFormFillPanel', () => ({
  PortalFormFillPanel: ({ submissionId, onBack, onSubmitted }: { submissionId: string; onBack: () => void; onSubmitted: () => void }) =>
    <section><h2>Form {submissionId}</h2><button onClick={onBack}>Return to matter</button><button onClick={onSubmitted}>Submit test form</button></section>,
  clearPortalFormDrafts: vi.fn(),
}))

const grant = {
  id: 'grant-1', case_id: 'matter-1', case_title: 'Orchard Lane', folder_path: 'Papers',
  folder_label: 'Papers', can_download: true, can_upload: true,
}
const item = {
  id: 'form-1', case_id: 'matter-1', matter_label: 'Orchard Lane', kind: 'form', status: 'pending',
  title: 'Onboarding', occurred_at: '2026-12-04T12:00:00Z',
}
const quote = { id: 'quote-1', case_id: 'matter-1', original_filename: 'Fee quote.pdf', status: 'accepted', can_respond: false }
const session = { contact_id: 'contact-1', contact_name: 'Sample Client', grants: [grant] }
const key = 'canary_portal_token'
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

function mockPortal(handler?: (url: URL, init?: RequestInit) => Response | undefined) {
  const mocked = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, location.origin)
    const path = url.pathname.replace(/^\/api/, '')
    return handler?.(url, init) ?? (
      path === '/portal/config' ? json({}) :
      path === '/portal/session' ? json(session) :
      path === '/portal/client-actions' ? json({ outstanding: [item], complete: [], inactive: [] }) :
      path === '/portal/forms' || path === '/portal/quote-deliveries' ? json([]) :
      path === `/portal/quote-deliveries/${quote.id}` ? json(quote) :
      path.endsWith('/browse') ? json({ subfolder: url.searchParams.get('subfolder') ?? '', breadcrumb: ['Nested'], files: [], subfolders: [] }) :
      path.endsWith('/viewed') ? json(null) :
      json({ detail: `Unexpected request ${path}` }, 500)
    )
  })
  vi.stubGlobal('fetch', mocked)
  return mocked
}

beforeEach(() => {
  sessionStorage.clear()
  history.replaceState(null, '', '/portal')
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('round trips nested folder paths and does not treat legacy invitation arguments as task IDs', () => {
  const nested = { kind: 'folder' as const, caseId: 'matter-1', grantId: 'grant-1', subfolder: 'Test%2Fname/R&D + invoices' }
  expect(readPortalView(new URL(portalViewUrl(nested), location.origin).search)).toEqual(nested)
  expect(readPortalView('?form=invitation&quote=invitation&sign=other')).toEqual({ kind: 'home' })
  expect(readPortalView(new URL(portalViewUrl({ kind: 'settings' }), location.origin).search)).toEqual({ kind: 'settings' })
})

it.each(['form', 'quote'] as const)('restores an exchanged %s using the session rather than the invitation credential', async (kind) => {
  history.replaceState(null, '', `/portal/${kind === 'form' ? 'f' : 'q'}/sample-credential`)
  const mock = mockPortal((url, opts) => {
    if (url.pathname.endsWith(`/${kind}-exchange`)) {
      expect(new Headers(opts?.headers).get('authorization')).toBeNull()
      return json({ ...session, session_token: 'document-session', ...(kind === 'form' ? { form: item } : { quote }) })
    }
    if (url.pathname.endsWith(`/quote-deliveries/${quote.id}`)) {
      expect(new Headers(opts?.headers).get('authorization')).toBe('Bearer document-session')
      return json(quote)
    }
  })
  const findDocument = () => kind === 'form'
    ? screen.findByRole('heading', { name: `Form ${item.id}` })
    : screen.findByText(quote.original_filename)
  const initial = render(<PortalPage />)
  expect(await findDocument()).toBeVisible()
  expect(location.pathname).toBe('/portal')
  expect(location.search).toContain(`${kind}_request=`)
  expect(location.href).not.toContain('sample-credential')
  initial.unmount()
  render(<PortalPage />)
  expect(await findDocument()).toBeVisible()
  expect(mock.mock.calls.filter(([url]) => url.endsWith(`/${kind}-exchange`))).toHaveLength(1)
})

it.each(['form', 'quote'] as const)('keeps an existing session when a %s invitation is unavailable', async (kind) => {
  sessionStorage.setItem(key, 'existing-session')
  history.replaceState(null, '', `/portal/${kind === 'form' ? 'f' : 'q'}/old-link`)
  mockPortal(url => url.pathname.endsWith(`/${kind}-exchange`) ? json({ detail: 'Unavailable' }, 401) : undefined)
  render(<PortalPage />)
  expect(await screen.findByRole('heading', { name: `This ${kind} link is no longer available` })).toBeVisible()
  expect(sessionStorage.getItem(key)).toBe('existing-session')
  expect(location.href).not.toContain('old-link')
  expect(screen.queryByLabelText('Access code')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Back to portal' }))
  expect(await screen.findByRole('button', { name: /Orchard Lane/ })).toBeVisible()
})

it('keeps a submitted form open, and browser Back returns from a form to its matter', async () => {
  sessionStorage.setItem(key, 'client-session')
  mockPortal()
  render(<PortalPage />)
  const matter = await screen.findByRole('button', { name: /Orchard Lane/ })
  expect(matter).toBeVisible()
  expect(screen.queryByRole('button', { name: /Onboarding/ })).not.toBeInTheDocument()
  fireEvent.click(matter)
  await screen.findByRole('heading', { name: 'Orchard Lane' })
  expect(await screen.findByRole('button', { name: /Onboarding/ })).toBeVisible()
  expect(location.search).toBe('?matter=matter-1')
  fireEvent.click(await screen.findByRole('button', { name: /Onboarding/ }))
  expect(await screen.findByRole('heading', { name: 'Form form-1' })).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Submit test form' }))
  expect(screen.getByRole('heading', { name: 'Form form-1' })).toBeVisible()
  act(() => history.back())
  expect(await screen.findByRole('heading', { name: 'Orchard Lane' })).toBeVisible()
  expect(location.search).toBe('?matter=matter-1')
})

it('opens a matter before its tasks', async () => {
  sessionStorage.setItem(key, 'client-session')
  mockPortal(url => url.pathname.endsWith('/portal/session') ? json({ ...session, grants: [] }) : undefined)
  render(<PortalPage />)
  fireEvent.click(await screen.findByRole('button', { name: /Orchard Lane/ }))
  const task = await screen.findByRole('button', { name: /Onboarding/ })
  expect(task).toHaveTextContent('Click here to complete')
  expect(task).not.toHaveTextContent(/Completed|2026/)
  fireEvent.click(task)
  expect(await screen.findByRole('heading', { name: 'Form form-1' })).toBeVisible()
  act(() => history.back())
  expect(await screen.findByRole('heading', { name: 'Orchard Lane' })).toBeVisible()
  expect(location.search).toBe('?matter=matter-1')
})

it('keeps completed tasks inside the selected matter', async () => {
  sessionStorage.setItem(key, 'client-session')
  mockPortal(url => url.pathname.endsWith('/portal/session') ? json({ ...session, grants: [] })
    : url.pathname.endsWith('/portal/client-actions')
      ? json({ outstanding: [], complete: [{ ...item, status: 'completed' }], inactive: [] })
      : undefined)
  render(<PortalPage />)
  fireEvent.click(await screen.findByRole('button', { name: /Orchard Lane/ }))
  fireEvent.click(await screen.findByRole('button', { name: /Complete/ }))
  expect(screen.getByRole('button', { name: /Onboarding/ })).toHaveTextContent(/Completed /)
})

it('saves a contact email preference immediately and leaves task emails unchanged', async () => {
  sessionStorage.setItem(key, 'client-session')
  const mock = mockPortal(url => url.pathname.endsWith('/portal/notification-settings')
    ? json({ notify_files_added: true, notify_folder_shared: false }) : undefined)
  render(<PortalPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Notification settings' }))
  const files = await screen.findByRole('checkbox', { name: 'Email me when files are added to a shared folder' })
  expect(files).toBeChecked()
  expect(screen.getByRole('checkbox', { name: 'Email me when a folder is shared with me' })).not.toBeChecked()
  expect(screen.getByText(/always sent/)).toBeVisible()
  mock.mockImplementation(async (input: string, init?: RequestInit) => {
    const path = new URL(input, location.origin).pathname.replace(/^\/api/, '')
    if (path === '/portal/notification-settings' && init?.method === 'PATCH') {
      expect(JSON.parse(String(init.body))).toEqual({ notify_files_added: false })
      return json({ notify_files_added: false, notify_folder_shared: false })
    }
    return json({ detail: `Unexpected request ${path}` }, 500)
  })
  fireEvent.click(files)
  // The existing checkbox is present while PATCH is pending; wait for saved state.
  await waitFor(() => {
    const saved = screen.getByRole('checkbox', { name: 'Email me when files are added to a shared folder' })
    expect(saved).not.toBeChecked()
    expect(saved).toBeEnabled()
  })
  expect(location.search).toBe('?settings=1')
})

it('restores the nested folder only after checking the stored session', async () => {
  history.replaceState(null, '', '/portal?matter=matter-1&folder=grant-1&subfolder=Nested')
  const mock = mockPortal()
  const initial = render(<PortalPage />)
  expect(screen.getByLabelText('Access code')).toBeVisible()
  expect(mock.mock.calls.some(([url]) => url.includes('/browse'))).toBe(false)
  initial.unmount()
  sessionStorage.setItem(key, 'client-session')
  render(<PortalPage />)
  await waitFor(() => expect(mock.mock.calls.some(([url, opts]) =>
    url.includes('/grant-1/browse?subfolder=Nested') && new Headers(opts?.headers).get('authorization') === 'Bearer client-session',
  )).toBe(true))
  expect(await screen.findByRole('heading', { name: 'Nested' })).toBeVisible()
})
