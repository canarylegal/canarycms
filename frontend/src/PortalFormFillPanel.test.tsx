import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PortalFormFillPanel } from './PortalFormFillPanel'
import { triggerBlobDownload } from './case/caseDocFileOps'
import { clearPortalFormDrafts, readPortalFormDraft, writePortalFormDraft } from './portal/formDraftStorage'
import type { PortalFormDetailOut, PortalFormFieldOut } from './types'

vi.mock('./case/caseDocFileOps', () => ({ triggerBlobDownload: vi.fn() }))

const identity = { contactId: 'contact-one', submissionId: 'form-one' }
const attachment = { file_id: 'server-file-id', filename: 'document.pdf' }
const fields: PortalFormFieldOut[] = [
  { field_key: 'name', field_type: 'text', label: 'Your name', required: true, sort_order: 0 },
  { field_key: 'notes', field_type: 'textarea', label: 'Notes', required: false, sort_order: 1 },
  { field_key: 'confirm', field_type: 'checkbox', label: 'Confirm address', required: false, sort_order: 2 },
  { field_key: 'evidence', field_type: 'files', label: 'Evidence', required: false, sort_order: 3 },
]
const detail: PortalFormDetailOut = {
  id: identity.submissionId, contact_id: identity.contactId, contact_name: 'Client',
  case_id: 'matter-one', template_id: 'template-one', template_reference: 'FORM',
  template_name: 'Matter details', snapshot_filename: '', sent_at: '2026-12-01T10:00:00Z',
  status: 'pending', fields, responses: { evidence: [attachment] },
}
const detailRoute = `/portal/forms/${detail.id}`

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function mockPortal(handler: (path: string, init?: RequestInit) => Response | Promise<Response>) {
  const fetch = vi.fn(async (input: string, init?: RequestInit) => handler(
    new URL(input, window.location.origin).pathname.replace(/^\/api/, ''), init,
  ))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

function deferredResponse() {
  let release!: (response: Response) => void
  const pending = new Promise<Response>((resolve) => { release = resolve })
  return { pending, release }
}

function props() {
  return { submissionId: detail.id, portalToken: 'secret-portal-token', onSubmitted: vi.fn(), onBack: vi.fn() }
}

beforeEach(() => {
  window.sessionStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('Same-tab portal form drafts', () => {
  it('restores edited answers only after fresh authorization and gets attachments from the server', async () => {
    mockPortal(() => json(detail))
    const first = render(<PortalFormFillPanel {...props()} />)
    fireEvent.change(await screen.findByLabelText(/^Your name/), { target: { value: 'Avery' } })
    fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'A private draft' } })
    fireEvent.click(screen.getByLabelText('Confirm address'))

    expect(screen.getByText('Draft saved in this tab.')).toBeVisible()
    expect(screen.getByText(/not sent until you select Submit form/)).toBeVisible()
    expect(readPortalFormDraft(identity, fields)).toEqual({ name: 'Avery', notes: 'A private draft', confirm: true })
    expect(Object.values(sessionStorage).join()).not.toMatch(/secret-portal-token|server-file-id|document\.pdf/)
    first.unmount()

    const { pending, release } = deferredResponse()
    const getItem = vi.spyOn(Storage.prototype, 'getItem')
    const fetch = mockPortal(() => pending)
    render(<PortalFormFillPanel {...props()} />)
    expect(screen.getByText('Loading form…')).toBeVisible()
    expect(screen.queryByLabelText(/^Your name/)).not.toBeInTheDocument()
    expect(getItem).not.toHaveBeenCalled()
    const [url, init] = fetch.mock.calls[0]
    expect(url).toContain(detailRoute)
    expect(init?.cache).toBe('no-store')
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer secret-portal-token')

    release(json({ ...detail, responses: { evidence: [{ ...attachment, filename: 'new-document.pdf' }] } }))
    expect(await screen.findByLabelText(/^Your name/)).toHaveValue('Avery')
    expect(screen.getByLabelText('Notes')).toHaveValue('A private draft')
    expect(screen.getByLabelText('Confirm address')).toBeChecked()
    expect(screen.getByText('Draft restored from this tab.')).toBeVisible()
    expect(screen.getByText('new-document.pdf')).toBeVisible()
    expect(screen.queryByText('document.pdf')).not.toBeInTheDocument()
  })

  it('does not read on denial or in preview, and does not restore for another contact or form', async () => {
    writePortalFormDraft(identity, fields, { name: 'Private draft' })
    const getItem = vi.spyOn(Storage.prototype, 'getItem')
    mockPortal(() => json({ detail: 'Form not found' }, 404))
    const denied = render(<PortalFormFillPanel {...props()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Form not found')
    expect(getItem).not.toHaveBeenCalled()
    expect(screen.queryByLabelText(/^Your name/)).not.toBeInTheDocument()
    denied.unmount()

    mockPortal(() => json(detail))
    const preview = render(<PortalFormFillPanel {...props()} previewMode />)
    expect(await screen.findByLabelText(/^Your name/)).toBeDisabled()
    expect(getItem).not.toHaveBeenCalled()
    expect(screen.queryByText('Draft restored from this tab.')).not.toBeInTheDocument()
    preview.unmount()

    mockPortal(() => json({ ...detail, contact_id: 'different-contact' }))
    const otherContact = render(<PortalFormFillPanel {...props()} />)
    expect(await screen.findByLabelText(/^Your name/)).toHaveValue('')
    otherContact.unmount()

    mockPortal(() => json({ ...detail, id: 'different-form' }))
    render(<PortalFormFillPanel {...props()} submissionId="different-form" />)
    expect(await screen.findByLabelText(/^Your name/)).toHaveValue('')
  })

  it('ignores a late authorization after the request session is superseded', async () => {
    writePortalFormDraft(identity, fields, { name: 'Old draft' })
    const getItem = vi.spyOn(Storage.prototype, 'getItem')
    const { pending, release } = deferredResponse()
    mockPortal(() => pending)
    const onDraftChange = vi.fn()
    let current = true
    render(<PortalFormFillPanel {...props()} isSessionCurrent={() => current} onDraftChange={onDraftChange} />)

    current = false
    await act(async () => { release(json(detail)); await pending })
    expect(getItem).not.toHaveBeenCalled()
    expect(onDraftChange).not.toHaveBeenCalled()
    expect(screen.queryByLabelText(/^Your name/)).not.toBeInTheDocument()
  })

  it('reports a storage failure while keeping same-contact reauthentication recovery', async () => {
    mockPortal(() => json(detail))
    const onDraftChange = vi.fn()
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage full', 'QuotaExceededError')
    })
    const first = render(<PortalFormFillPanel {...props()} onDraftChange={onDraftChange} />)
    fireEvent.change(await screen.findByLabelText(/^Your name/), { target: { value: 'Kept in memory' } })
    expect(screen.getByText(/Draft could not be saved in this tab/)).toBeVisible()
    expect(onDraftChange).toHaveBeenLastCalledWith({ ...identity, values: { name: 'Kept in memory' } })
    first.unmount()

    setItem.mockRestore()
    render(<PortalFormFillPanel {...props()} portalToken="refreshed-session" recoveryDraft={onDraftChange.mock.lastCall?.[0]} />)
    expect(await screen.findByLabelText(/^Your name/)).toHaveValue('Kept in memory')
    expect(readPortalFormDraft(identity, fields)).toEqual({ name: 'Kept in memory' })
  })

  it('clears only portal form drafts and excludes injected or obsolete fields', () => {
    writePortalFormDraft(identity, fields, {
      name: 'Valid answer', notes: { token: 'not-an-answer' }, evidence: [attachment], removed: 'Unknown field',
    })
    const anotherForm = { ...identity, submissionId: 'another-form' }
    const anotherContact = { ...identity, contactId: 'contact-two' }
    writePortalFormDraft(anotherForm, fields, { name: 'Other answer' })
    writePortalFormDraft(anotherContact, fields, { name: 'Other client' })
    sessionStorage.setItem('canary_portal_token', 'unrelated-setting')

    clearPortalFormDrafts(identity.contactId)
    expect(readPortalFormDraft(identity, fields)).toEqual({ name: 'Valid answer' })
    expect(readPortalFormDraft(anotherForm, fields)).toEqual({ name: 'Other answer' })
    expect(readPortalFormDraft(anotherContact, fields)).toBeNull()
    clearPortalFormDrafts()
    expect(readPortalFormDraft(identity, fields)).toBeNull()
    expect(readPortalFormDraft(anotherForm, fields)).toBeNull()
    expect(sessionStorage.getItem('canary_portal_token')).toBe('unrelated-setting')
  })
})

describe('Portal form submission and attachments', () => {
  it('marks files as uploaded separately and removes the last file without reviving stale detail', async () => {
    const additional = { file_id: 'second-server-id', filename: 'extra.pdf' }
    let remaining = [attachment, additional]
    mockPortal((path, init) => {
      if (path === detailRoute) return json(detail)
      if (path === `${detailRoute}/upload` && init?.method === 'POST') {
        return json({ ...additional, files: [attachment, additional] })
      }
      if (path === `${detailRoute}/upload` && init?.method === 'DELETE') {
        remaining = remaining.slice(0, -1)
        return json({ files: remaining })
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    const { container } = render(<PortalFormFillPanel {...props()} />)
    expect(await screen.findByText('Files upload separately and will be included when you submit the form.')).toBeVisible()
    const choose = screen.getByRole('button', { name: 'Add file: Evidence' })
    const input = container.querySelector<HTMLInputElement>('input[type=file]')!
    const openPicker = vi.spyOn(input, 'click')
    choose.focus()
    expect(choose).toHaveFocus()
    fireEvent.click(choose)
    expect(openPicker).toHaveBeenCalled()
    fireEvent.change(input, { target: { files: [new File(['test'], 'extra.pdf')] } })

    expect(await screen.findByText('extra.pdf uploaded. The form has not been submitted.')).toBeVisible()
    expect(screen.getByText('extra.pdf')).toBeVisible()
    expect(readPortalFormDraft(identity, fields)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Remove extra.pdf' }))
    await waitFor(() => expect(screen.queryByText('extra.pdf')).not.toBeInTheDocument())
    expect(screen.getByText('document.pdf')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Remove document.pdf' }))
    expect(await screen.findByText('Attachment removed.')).toBeVisible()
    expect(screen.queryByText('document.pdf')).not.toBeInTheDocument()
    expect(screen.queryByText('extra.pdf')).not.toBeInTheDocument()
  })

  it('saves the current answers for the next sign-in and closes without submitting', async () => {
    let stored = detail
    const saved = { ...detail, responses: { name: 'Held for later', evidence: [attachment] } }
    const fetch = mockPortal((path, init) => {
      if (path === `${detailRoute}/draft` && init?.method === 'PUT') {
        expect(JSON.parse(String(init.body))).toEqual({ responses: { name: 'Held for later', confirm: false } })
        stored = saved
        return json(saved)
      }
      if (path === detailRoute) return json(stored)
      return json({ detail: 'Unexpected' }, 500)
    })
    const panelProps = props()
    const first = render(<PortalFormFillPanel {...panelProps} />)
    fireEvent.change(await screen.findByLabelText(/^Your name/), { target: { value: 'Held for later' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save & Close' }))
    await waitFor(() => expect(panelProps.onBack).toHaveBeenCalledExactlyOnceWith(detail.case_id))
    expect(readPortalFormDraft(identity, fields)).toMatchObject({ name: 'Held for later' })
    expect(panelProps.onSubmitted).not.toHaveBeenCalled()
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
    first.unmount()
    window.sessionStorage.clear()

    render(<PortalFormFillPanel {...props()} />)
    expect(await screen.findByLabelText(/^Your name/)).toHaveValue('Held for later')
  })

  it('retains the draft on failure and stays on the server receipt after success', async () => {
    const receipt = {
      ...detail, status: 'completed', snapshot_file_id: 'snapshot-id', snapshot_filename: 'completed-form.docx',
      completed_at: '2026-12-04T10:00:00Z', responses: { name: 'Canonical server answer', evidence: [attachment] },
    }
    const requests: unknown[] = []
    let completed = false
    mockPortal((path, init) => {
      if (path === detailRoute) return json(completed ? receipt : detail)
      if (path === `${detailRoute}/submit`) {
        requests.push(JSON.parse(String(init?.body)))
        if (requests.length === 1) return json({ detail: 'Please retry' }, 503)
        completed = true
        return json(receipt)
      }
      if (path === `${detailRoute}/snapshot`) {
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer secret-portal-token')
        return new Response('Word download', { headers: { 'Content-Disposition': 'attachment; filename="client-form.docx"' } })
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    const panelProps = props()
    const first = render(<PortalFormFillPanel {...panelProps} />)
    fireEvent.change(await screen.findByLabelText(/^Your name/), { target: { value: 'Local answer' } })
    fireEvent.click(screen.getByRole('button', { name: 'Submit form' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Please retry')
    expect(readPortalFormDraft(identity, fields)).toEqual({ name: 'Local answer' })
    expect(panelProps.onSubmitted).not.toHaveBeenCalled()
    expect(screen.queryByRole('heading', { name: 'Form submitted' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Submit form' }))
    const heading = await screen.findByRole('heading', { name: 'Form submitted' })
    // The receipt can render before its focus effect runs. Wait for the
    // accessibility behaviour itself, not just the heading's presence.
    await waitFor(() => expect(heading).toHaveFocus())
    expect(screen.getByLabelText(/^Your name/)).toHaveValue('Canonical server answer')
    expect(screen.getByLabelText(/^Your name/)).toBeDisabled()
    expect(screen.getByText('document.pdf')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Submit form' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Draft saved in this tab/)).not.toBeInTheDocument()
    expect(panelProps.onSubmitted).toHaveBeenCalledOnce()
    expect(panelProps.onBack).not.toHaveBeenCalled()
    expect(readPortalFormDraft(identity, fields)).toBeNull()
    expect(requests[1]).toEqual({ responses: { name: 'Local answer', confirm: false } })
    fireEvent.click(screen.getByRole('button', { name: 'Download completed form (Word)' }))
    await waitFor(() => expect(triggerBlobDownload).toHaveBeenCalledWith(expect.anything(), 'client-form.docx'))
    fireEvent.click(screen.getByRole('button', { name: 'Back to matter' }))
    expect(panelProps.onBack).toHaveBeenCalledExactlyOnceWith(detail.case_id)
    first.unmount()

    writePortalFormDraft(identity, fields, { name: 'Stale after another submission' })
    render(<PortalFormFillPanel {...panelProps} />)
    const restoredHeading = await screen.findByRole('heading', { name: 'Form submitted' })
    await waitFor(() => expect(restoredHeading).toHaveFocus())
    expect(screen.getByLabelText(/^Your name/)).toHaveValue('Canonical server answer')
    expect(readPortalFormDraft(identity, fields)).toBeNull()
  })
})
