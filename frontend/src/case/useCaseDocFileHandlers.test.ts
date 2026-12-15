import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { apiFetch } from '../api'
import { openOnlyOfficeCaseEditor } from '../onlyofficeEditorWindow'
import { useCaseDocFileHandlers, type UseCaseDocFileHandlersArgs } from './useCaseDocFileHandlers'

vi.mock('../api', () => ({ apiFetch: vi.fn() }))
vi.mock('../onlyofficeEditorWindow', () => ({ openOnlyOfficeCaseEditor: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

function setup() {
  const args: UseCaseDocFileHandlersArgs = {
    caseId: 'matter', caseDetail: null, token: 'token', docFolder: '', files: [],
    portalEnabled: false, portalFolderGrants: [], currentUser: null,
    askConfirm: vi.fn(), pushNotification: vi.fn(), onRefresh: vi.fn(),
    setBusy: vi.fn(), setActionErr: vi.fn(), setTextPrompt: vi.fn(), setDocMenu: vi.fn(),
    setCommentVersion: vi.fn(), setCommentText: vi.fn(), setCommentEditFileId: vi.fn(),
    setCommentErr: vi.fn(), setCommentOpen: vi.fn(), setEmlPreviewOpen: vi.fn(),
    setEmlPreviewFile: vi.fn(), setEmlPreviewData: vi.fn(), setEmlPreviewErr: vi.fn(),
    setEmlPreviewBusy: vi.fn(),
  }
  const { result } = renderHook(() => useCaseDocFileHandlers(args))
  return { args, compose: result.current.composeOfficeFile }
}

it.each(['letter', 'document'] as const)('opens a new %s without a creation notification', async role => {
  vi.mocked(apiFetch).mockResolvedValueOnce({ id: 'new-file' })
  const { args, compose } = setup()

  await act(() => compose('Example.docx', null, null, null, false, role))

  expect(openOnlyOfficeCaseEditor).toHaveBeenCalledWith('matter', 'new-file')
  expect(args.onRefresh).toHaveBeenCalledOnce()
  expect(args.pushNotification).not.toHaveBeenCalled()
})

it('still shows the error when document creation fails', async () => {
  vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Creation failed'))
  const { args, compose } = setup()

  await act(() => compose('Example.docx', null))

  expect(args.setActionErr).toHaveBeenLastCalledWith('Creation failed')
  expect(openOnlyOfficeCaseEditor).not.toHaveBeenCalled()
  expect(args.onRefresh).not.toHaveBeenCalled()
})
