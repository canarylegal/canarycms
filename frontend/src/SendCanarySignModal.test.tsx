import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { apiFetch } from './api'
import { SendCanarySignModal, type SendCanarySignModalProps } from './SendCanarySignModal'
import type { CanarySignAcroFormFieldOut, CanarySignSigningRequestOut, CaseContactOut } from './types'

const pdf = vi.hoisted(() => ({ mode: 'ready' }))
vi.mock('./api', () => ({ apiFetch: vi.fn(), apiUrl: (path: string) => path }))
vi.mock('./CanarySignPdfDocument', async () => {
  const { useEffect, useRef } = await import('react')
  return {
    CANARY_SIGN_SIGNER_PALETTE: [{ border: 'blue', fill: 'lightblue' }],
    defaultFieldSize: () => ({ w_pct: 28, h_pct: 5 }),
    fieldTypeLabel: (type: string) => type,
    CanarySignPdfDocument: (props: {
      onVisiblePageChange: (page: number, count: number) => void
      onError: (message: string) => void
    }) => {
      const current = useRef(props)
      current.current = props
      useEffect(() => {
        if (pdf.mode === 'ready') current.current.onVisiblePageChange(1, 2)
        if (pdf.mode === 'error') current.current.onError('Could not convert this document for signing.')
      }, [])
      return <button type="button" onClick={() => props.onVisiblePageChange(1, 2)}>Finish PDF preview</button>
    },
  }
})

const contacts = [
  { id: 'alice-row', contact_id: 'alice', name: 'Alice', email: 'alice@example.test' },
  { id: 'bob-row', contact_id: 'bob', name: 'Bob', email: 'bob@example.test' },
  { id: 'cara-row', contact_id: 'cara', name: 'Cara', email: 'cara@example.test' },
] as CaseContactOut[]
const queued = { id: 'new-request' }
const checkbox = { name: 'agree', field_type: 'checkbox', page: 1, x_pct: 10, y_pct: 10 } as CanarySignAcroFormFieldOut
const postCalls = () => vi.mocked(apiFetch).mock.calls.filter(([, options]) => options?.method === 'POST')
const sendButton = () => screen.getByRole('button', { name: 'Send for signature' })

function openEditor(props?: Partial<SendCanarySignModalProps>) {
  const onSent = vi.fn()
  render(<SendCanarySignModal token="cookie" caseId="case" fileId="file" fileName="Agreement.pdf" caseContacts={contacts}
    open onClose={vi.fn()} onSent={onSent} {...props} />)
  return onSent
}

function pickContact(index: number, value: string) {
  fireEvent.change(screen.getAllByRole('combobox', { name: /Matter contact/ })[index], { target: { value } })
}

function keyboardPlace(page = 2) {
  const details = screen.getByText('Position a field with the keyboard').closest('details')!
  details.open = true
  fireEvent.change(screen.getByLabelText('Page', { exact: true }), { target: { value: String(page) } })
  fireEvent.change(screen.getByLabelText('Left (%)'), { target: { value: '95' } })
  fireEvent.click(screen.getByRole('button', { name: 'Place field at position' }))
}

beforeEach(() => {
  pdf.mode = 'ready'
  vi.mocked(apiFetch).mockImplementation(async (path) => path.endsWith('/form-fields') ? [] as never : queued as never)
})
afterEach(() => { cleanup(); vi.resetAllMocks() })

it('waits for the preview and both form checks, then sends keyboard-placed coordinates', async () => {
  pdf.mode = 'manual'
  let firstCheck!: (rows: unknown[]) => void
  let secondCheck!: (rows: unknown[]) => void
  vi.mocked(apiFetch)
    .mockImplementationOnce(() => new Promise((resolve) => { firstCheck = resolve }))
    .mockImplementationOnce(() => new Promise((resolve) => { secondCheck = resolve }))
  const onSent = openEditor()
  pickContact(0, 'alice-row')
  expect(sendButton()).toBeDisabled()
  expect(screen.queryByRole('combobox', { name: 'Signing order' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Finish PDF preview' }))
  keyboardPlace()
  expect(screen.getByText('Alice: signature or initials placed')).toBeTruthy()
  expect(sendButton()).toBeDisabled()
  await act(async () => firstCheck([]))
  expect(sendButton()).toBeEnabled()
  fireEvent.change(screen.getByLabelText('Top (%)'), { target: { value: '35' } })
  fireEvent.click(screen.getByRole('button', { name: 'Apply field position' }))
  fireEvent.click(sendButton())
  expect(screen.getByRole('button', { name: 'Checking PDF…' })).toBeDisabled()
  expect(postCalls()).toHaveLength(0)
  await act(async () => secondCheck([]))
  await waitFor(() => expect(onSent).toHaveBeenCalledWith(queued))
  expect(postCalls()[0]).toEqual(['/cases/case/canary-sign/send', expect.objectContaining({
    json: expect.objectContaining({
      order_mode: 'parallel',
      recipients: [expect.objectContaining({ contact_id: 'alice', routing_order: 1 })],
      fields: [expect.objectContaining({ page: 2, x_pct: 72, y_pct: 35, routing_order: 1 })],
    }),
  })])
})

it('shows one PDF error and retries both checks without losing the draft', async () => {
  pdf.mode = 'error'
  vi.mocked(apiFetch).mockRejectedValueOnce({ status: 503, message: 'ONLYOFFICE not available' })
  openEditor()
  pickContact(0, 'alice-row')
  expect(await screen.findAllByRole('alert')).toHaveLength(1)
  expect(screen.getByRole('alert')).toHaveTextContent('Could not prepare this document')
  expect(sendButton()).toBeDisabled()
  pdf.mode = 'ready'
  fireEvent.click(screen.getByRole('button', { name: 'Retry preview and form check' }))
  await screen.findByText('Place a signature or initials field for each signer.')
  keyboardPlace()
  vi.mocked(apiFetch).mockRejectedValueOnce({ status: 503, message: 'ONLYOFFICE not available' })
  fireEvent.click(sendButton())
  await screen.findByRole('alert')
  expect(postCalls()).toHaveLength(0)
  expect(sendButton()).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Retry preview and form check' }))
  await waitFor(() => expect(sendButton()).toBeEnabled())
  expect(screen.getByRole('textbox', { name: 'E-mail' })).toHaveValue('alice@example.test')
  expect(screen.getByText('Alice: signature or initials placed')).toBeTruthy()
})

it('requires a new fillable-form choice when the form changes during the asynchronous recheck', async () => {
  openEditor()
  pickContact(0, 'alice-row')
  keyboardPlace()
  await waitFor(() => expect(sendButton()).toBeEnabled())
  vi.mocked(apiFetch).mockImplementation(async (path) => path.endsWith('/form-fields') ? [checkbox] as never : queued as never)
  fireEvent.click(sendButton())
  expect(await screen.findByRole('radio', { name: /Keep fillable fields/ })).toBeTruthy()
  expect(postCalls()).toHaveLength(0)
  expect(sendButton()).toBeDisabled()
  fireEvent.click(screen.getByRole('radio', { name: /Remove fillable fields/ }))
  fireEvent.click(sendButton())
  await waitFor(() => expect(postCalls()[0]?.[1]?.json).toMatchObject({ retain_fillable_form: false }))
})

it('explains who fills the shared form for single, parallel, and sequential signing', async () => {
  vi.mocked(apiFetch).mockResolvedValue([checkbox] as never)
  openEditor()
  pickContact(0, 'alice-row')
  expect(await screen.findByText(/Alice fills in the form before signing/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Add signer' }))
  pickContact(1, 'bob-row')
  expect(screen.getByText(/Any signer can start filling in the form/)).toBeTruthy()
  fireEvent.change(screen.getByRole('combobox', { name: 'Signing order' }), { target: { value: 'sequential' } })
  expect(screen.getByText(/Alice fills in the form and hands off/)).toBeTruthy()
  fireEvent.change(screen.getAllByRole('combobox', { name: 'Order' })[1], { target: { value: '0' } })
  expect(screen.getByText(/Bob fills in the form and hands off/)).toBeTruthy()
})

it('amends the active request and maps old fields to unique recipients after reordering or removal', async () => {
  const original = {
    id: 'old', source_file_id: 'file', status: 'pending', order_mode: 'sequential', subject: 'Original subject',
    recipients: [
      { id: 'signer-c', routing_order: 9, case_contact_id: 'cara-row' },
      { id: 'signer-a', routing_order: 3, case_contact_id: 'alice-row' },
      { id: 'signer-b', routing_order: 3, case_contact_id: 'bob-row' },
    ],
    fields: ['a', 'b', 'c'].map((key, index) => ({
      id: `field-${key}`, recipient_id: `signer-${key}`, field_type: 'initials', label: `Field ${key}`,
      required: true, sort_order: index, page: 1, x_pct: 10, y_pct: 25, w_pct: 10, h_pct: 4,
    })),
  } as CanarySignSigningRequestOut
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path.endsWith('/requests')) return [original] as never
    return path.endsWith('/form-fields') ? [] as never : queued as never
  })
  openEditor({ amendFromId: 'old' })
  await screen.findByDisplayValue('Original subject')
  const orders = screen.getAllByRole('combobox', { name: 'Order' })
  expect(orders.map((order) => (order as HTMLSelectElement).value)).toEqual(['0', '1', '2'])
  fireEvent.change(orders[2], { target: { value: '0' } })
  fireEvent.click(screen.getByRole('button', { name: 'Remove Alice' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'Signing order' }), { target: { value: 'parallel' } })
  expect(screen.queryByRole('combobox', { name: 'Order' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Amend & send' }))
  await waitFor(() => expect(postCalls()[0]?.[0]).toBe('/cases/case/canary-sign/requests/old/amend'))
  expect(postCalls()[0]?.[1]?.json).toMatchObject({
    order_mode: 'parallel',
    recipients: [{ contact_id: 'cara', routing_order: 1 }, { contact_id: 'bob', routing_order: 2 }],
    fields: [{ label: 'Field b', routing_order: 2 }, { label: 'Field c', routing_order: 1 }],
  })
})

it('does not rehydrate a historical request when composing a new send', async () => {
  openEditor({ existing: { id: 'old', subject: 'Do not reuse', recipients: [{ id: 'old-signer' }] } as CanarySignSigningRequestOut })
  await screen.findByText('Select a matter contact with a name and email for every signer.')
  expect(screen.getByLabelText('Subject')).toHaveValue('Agreement.pdf')
  expect(vi.mocked(apiFetch).mock.calls.some(([path]) => path.endsWith('/requests'))).toBe(false)
})

it('blocks an incomplete amendment and retries loading the original request', async () => {
  const original = {
    id: 'original', source_file_id: 'file', status: 'pending', subject: 'Original request',
    order_mode: 'parallel', recipients: [{ id: 'signer-a', case_contact_id: 'alice-row', routing_order: 1 }],
    fields: [{ id: 'f', recipient_id: 'signer-a', field_type: 'signature', page: 1 }],
  } as CanarySignSigningRequestOut
  let requestReads = 0
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path.endsWith('/requests')) {
      if (++requestReads === 1) throw new Error('Temporary error')
      return [original] as never
    }
    return [] as never
  })
  openEditor({ amendFromId: original.id, existing: { ...original, fields: undefined } })
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the active signing request')
  expect(screen.getByRole('button', { name: 'Amend & send' })).toBeDisabled()
  fireEvent.click(screen.getByRole('button', { name: 'Retry loading request' }))
  expect(await screen.findByDisplayValue('Original request')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Amend & send' })).toBeEnabled()
})
