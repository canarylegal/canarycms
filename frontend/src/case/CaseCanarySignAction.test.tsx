import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { FileSummary } from '../types'
import { CaseCanarySignAction, type CanarySignAvailability } from './CaseCanarySignAction'
import { CaseDetailDocuments, type CaseDetailDocumentsProps } from './CaseDetailDocuments'

vi.mock('./CaseDocsBrowser', () => ({ CaseDocsList: () => null, CaseDocsToolbar: () => null }))

const file: FileSummary = {
  id: 'agreement', original_filename: 'Agreement.pdf', mime_type: 'application/pdf', size_bytes: 420, created_at: '',
}
afterEach(cleanup)

it('does not render a selection ribbon for one or more documents', () => {
  const props = {
    files: [file], selectedDocSet: new Set([file.id]), busy: false, portalEnabled: true,
  } as CaseDetailDocumentsProps
  const view = render(<CaseDetailDocuments {...props} />)
  expect(screen.queryByRole('group', { name: 'Selected document actions' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Send for signature/ })).not.toBeInTheDocument()
  view.rerender(<CaseDetailDocuments {...props} selectedDocSet={new Set([file.id, 'folder:contracts'])} />)
  expect(screen.queryByRole('group', { name: 'Selected document actions' })).toBeNull()
})

it.each([
  [false, 'enabled', file, /Enable the client portal/],
  [true, 'disabled', file, /enabled in the firm’s portal settings/],
  [true, 'checking', file, /Checking whether/],
  [true, 'unavailable', file, /Reload the matter/],
  [true, 'enabled', { ...file, mime_type: 'image/png', original_filename: 'Agreement.png' }, /Use a PDF or a supported/],
  [true, 'enabled', { ...file, category: 'system' }, /System items and folders cannot be signed/],
] satisfies [boolean, CanarySignAvailability, FileSummary, RegExp][])(
  'explains why signing is unavailable in the document menu',
  (portalEnabled, availability, target, reason) => {
    const onOpen = vi.fn()
    render(<CaseCanarySignAction portalEnabled={portalEnabled} availability={availability} file={target} onOpen={onOpen} />)
    const action = screen.getByRole('button', { name: /Send for signature/ })
    expect(action).toHaveAttribute('aria-disabled', 'true')
    expect(action).toHaveAccessibleDescription(reason)
    fireEvent.click(action)
    expect(onOpen).not.toHaveBeenCalled()
  },
)

it('routes an active signing request to amend from the document menu', () => {
  const onOpen = vi.fn()
  const pending = { ...file, canary_signing: { id: 'pending', status: 'pending' } as NonNullable<FileSummary['canary_signing']> }
  render(<CaseCanarySignAction portalEnabled availability="enabled" file={pending} onOpen={onOpen} />)
  fireEvent.click(screen.getByRole('button', { name: /Amend & re-send/ }))
  expect(onOpen).toHaveBeenCalledTimes(1)
  expect(onOpen).toHaveBeenCalledWith({ fileId: file.id, fileName: file.original_filename, amendFromId: 'pending' })
})
