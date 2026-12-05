import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { PortalSharedFolder } from './PortalSharedFolder'
import type { PortalBrowseOut, PortalFileOut, PortalGrantSummaryOut } from './types'

const grant: PortalGrantSummaryOut = {
  id: 'grant-1', case_id: 'matter-1', case_title: 'Property purchase', folder_path: 'Shared%20documents',
  folder_label: 'Shared%20documents', label: '', can_download: true, can_upload: true,
}
const report: PortalFileOut = {
  id: 'file-1', original_filename: 'Survey report.pdf', mime_type: 'application/pdf', size_bytes: 4096,
  folder_path: '', created_at: '', updated_at: '', is_new: true,
}
const pending: PortalFileOut = { ...report, id: 'file-2', original_filename: 'New upload.pdf', scan_state: 'pending', is_new: false }
const root: PortalBrowseOut = { subfolder: '', breadcrumb: [], subfolders: ['Contracts%20%2F%20leases'], files: [] }

function folderProps(overrides: Partial<ComponentProps<typeof PortalSharedFolder>> = {}) {
  return {
    grant, grantId: grant.id, subfolder: '', browse: root, matterTitle: grant.case_title,
    busy: false, uploadBusy: false, onBackToFolders: vi.fn(), onNavigateToSubfolder: vi.fn(),
    onNavigateBreadcrumb: vi.fn(), onOpenFile: vi.fn(), onDownloadFile: vi.fn(), onDownloadAll: vi.fn(),
    onUploadFiles: vi.fn(async (files: File[]) => ({ uploaded: files.length })),
    ...overrides,
  }
}

afterEach(cleanup)

it('opens an encoded subfolder by keyboard and only focuses the heading on a route change', async () => {
  const user = userEvent.setup()
  const props = folderProps()
  const { rerender } = render(<PortalSharedFolder {...props} />)

  expect(screen.getByRole('heading', { name: 'Shared documents' })).toHaveFocus()
  const subfolderButton = screen.getByRole('button', { name: 'Open folder Contracts / leases' })
  await user.tab()
  expect(subfolderButton).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(props.onNavigateToSubfolder).toHaveBeenCalledWith('Contracts%20%2F%20leases')

  const nested = {
    subfolder: 'Contracts%20%2F%20leases/./Drafts/',
    browse: {
      subfolder: 'Contracts%20%2F%20leases/Drafts',
      breadcrumb: ['Contracts%20%2F%20leases', 'Drafts'],
      subfolders: [],
      files: [report],
    },
  }
  rerender(<PortalSharedFolder {...props} {...nested} browse={null} busy />)
  expect(screen.getByRole('heading', { name: 'Drafts' })).toHaveFocus()
  expect(screen.queryByRole('button', { name: 'Open folder Contracts / leases' })).not.toBeInTheDocument()
  expect(screen.getByText('Loading…')).toHaveAttribute('role', 'status')

  const upload = screen.getByRole('button', { name: 'Upload files' })
  upload.focus()
  rerender(<PortalSharedFolder {...props} {...nested} />)
  expect(upload).toHaveFocus()

  const breadcrumb = screen.getByRole('navigation', { name: 'Folder breadcrumb' })
  expect(within(breadcrumb).getByText('Drafts')).toHaveAttribute('aria-current', 'page')
  const ancestor = within(breadcrumb).getByRole('button', { name: 'Contracts / leases' })
  ancestor.focus()
  await user.keyboard('[Space]')
  expect(props.onNavigateBreadcrumb).toHaveBeenCalledWith(0)
  await user.click(within(breadcrumb).getByRole('button', { name: 'Shared documents' }))
  expect(props.onNavigateBreadcrumb).toHaveBeenCalledWith(-1)

  const fileButton = screen.getByRole('button', { name: 'Download Survey report.pdf' })
  fileButton.focus()
  rerender(<PortalSharedFolder {...props} {...nested} browse={{ ...nested.browse, files: [{ ...report, is_new: false }] }} />)
  expect(fileButton).toHaveFocus()

  rerender(<PortalSharedFolder {...props} />)
  expect(screen.getByRole('heading', { name: 'Shared documents' })).toHaveFocus()
})

it('labels and dispatches file and ZIP actions while preserving scan and grant restrictions', async () => {
  const user = userEvent.setup()
  const props = folderProps({ browse: { ...root, files: [report, pending] } })
  const { rerender } = render(<PortalSharedFolder {...props} />)

  await user.click(screen.getByRole('button', { name: 'Open Survey report.pdf' }))
  await user.click(screen.getByRole('button', { name: 'Download Survey report.pdf' }))
  await user.click(screen.getByRole('button', { name: 'Download all' }))
  await user.click(screen.getByRole('button', { name: /Folders/ }))
  expect(props.onOpenFile).toHaveBeenCalledWith(report)
  expect(props.onDownloadFile).toHaveBeenCalledWith(report)
  expect(props.onDownloadAll).toHaveBeenCalledOnce()
  expect(props.onBackToFolders).toHaveBeenCalledOnce()
  expect(screen.getByText('New')).toBeInTheDocument()
  expect(screen.getByText(/Security check pending/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Open New upload.pdf' })).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Download New upload.pdf' })).toBeDisabled()

  rerender(<PortalSharedFolder {...props} grant={{ ...grant, can_download: false, can_upload: false }} />)
  expect(screen.queryByRole('button', { name: 'Open Survey report.pdf' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Download|Upload files/ })).not.toBeInTheDocument()
})

it('opens the native picker by keyboard and announces progress and results in a persistent live region', async () => {
  const user = userEvent.setup()
  let reportProgress!: (completed: number) => void
  let finishUpload!: (result: { uploaded: number; error: string }) => void
  const onUploadFiles = vi.fn<ComponentProps<typeof PortalSharedFolder>['onUploadFiles']>()
    .mockImplementationOnce((_files, onProgress) => {
      reportProgress = onProgress
      return new Promise((resolve) => { finishUpload = resolve })
    })
    .mockResolvedValueOnce({ uploaded: 1 })
  const props = folderProps({ onUploadFiles })
  const { container, rerender } = render(<PortalSharedFolder {...props} />)
  const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!
  const upload = screen.getByRole('button', { name: 'Upload files' })
  const status = screen.getByRole('status')
  expect(status).toBeEmptyDOMElement()
  const pick = vi.spyOn(picker, 'click')
  upload.focus()
  await user.keyboard('[Space]')
  expect(pick).toHaveBeenCalledOnce()
  pick.mockRestore()

  const first = new File(['first'], 'first.pdf', { type: 'application/pdf' })
  const second = new File(['second'], 'second.pdf', { type: 'application/pdf' })
  await user.upload(picker, [first, second])
  expect(onUploadFiles).toHaveBeenCalledWith([first, second], expect.any(Function))
  expect(status).toHaveTextContent('Uploading 2 files to Shared documents…')
  expect(picker.value).toBe('')

  upload.focus()
  rerender(<PortalSharedFolder {...props} uploadBusy />)
  expect(upload).toHaveAttribute('aria-disabled', 'true')
  expect(upload).toHaveFocus()
  const disabledPick = vi.spyOn(picker, 'click')
  await user.keyboard('{Enter}')
  expect(disabledPick).not.toHaveBeenCalled()
  disabledPick.mockRestore()
  act(() => reportProgress(1))
  expect(status).toHaveTextContent('1 of 2 files uploaded.')
  await act(async () => finishUpload({ uploaded: 1, error: 'Second file exceeds the limit.' }))
  expect(status).toHaveTextContent('Uploaded 1 of 2 files to Shared documents. Second file exceeds the limit.')

  rerender(<PortalSharedFolder {...props} />)
  await user.upload(picker, second)
  expect(onUploadFiles).toHaveBeenLastCalledWith([second], expect.any(Function))
  expect(screen.getByRole('status')).toBe(status)
  expect(status).toHaveTextContent('Uploaded 1 file to Shared documents.')
})
