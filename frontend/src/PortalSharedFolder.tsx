import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { DocMimeIcon } from './case/DocCells'
import { decodeFolderPathForDisplay, decodeFolderPathSegment, splitFolderPath } from './case/folderPathCodec'
import type { PortalBrowseOut, PortalFileOut, PortalGrantSummaryOut } from './types'
import { uploadIsUnavailable, uploadScanLabel } from './uploadScanStatus'
import './PortalSharedFolder.css'

type Props = {
  grant: PortalGrantSummaryOut | null
  grantId: string
  subfolder: string
  /** Browse result for the active route; clear it while navigating to another folder. */
  browse: PortalBrowseOut | null
  matterTitle?: string
  busy: boolean
  uploadBusy: boolean
  onBackToFolders: () => void | Promise<void>
  onNavigateToSubfolder: (name: string) => void
  onNavigateBreadcrumb: (index: number) => void
  onOpenFile: (file: PortalFileOut) => void | Promise<void>
  onDownloadFile: (file: PortalFileOut) => void | Promise<void>
  onDownloadAll: () => void | Promise<void>
  onUploadFiles: (
    files: File[],
    onProgress: (completed: number) => void,
  ) => Promise<{ uploaded: number; error?: string } | undefined>
}

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

export function PortalSharedFolder({
  grant, grantId, subfolder, browse, matterTitle, busy, uploadBusy, onBackToFolders,
  onNavigateToSubfolder, onNavigateBreadcrumb, onOpenFile, onDownloadFile, onDownloadAll, onUploadFiles,
}: Props) {
  const heading = useRef<HTMLHeadingElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const uploadInFlight = useRef(false)
  const [uploadStatus, setUploadStatus] = useState('')

  const rootLabel = decodeFolderPathForDisplay(grant?.folder_label?.trim() || '') || 'Documents'
  const breadcrumb = browse?.breadcrumb ?? []
  const routeFolder = splitFolderPath(subfolder.replaceAll('\\', '/')).filter((part) => part !== '.').at(-1)
  const folderName = browse ? breadcrumb.at(-1) : routeFolder
  const title = folderName ? decodeFolderPathSegment(folderName) : rootLabel
  const subfolders = browse?.subfolders ?? []
  const files = browse?.files ?? []
  const hasEntries = subfolders.length > 0 || files.length > 0

  // Only a route change moves focus. Scan polling, uploads, and session refreshes can replace browse data.
  useEffect(() => {
    heading.current?.focus()
  }, [grantId, subfolder])

  async function selectFiles(event: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(event.currentTarget.files ?? [])
    // Let users select the same file again after a failed upload.
    event.currentTarget.value = ''
    if (!selected.length || !grant?.can_upload || uploadBusy || uploadInFlight.current) return

    uploadInFlight.current = true
    const count = selected.length
    const label = count === 1 ? 'file' : 'files'
    let completed = 0
    function showFailure(error: string) {
      setUploadStatus(completed
        ? `Uploaded ${completed} of ${count} ${label} to ${title}. ${error}`
        : `Upload to ${title} failed. ${error}`)
    }

    setUploadStatus(`Uploading ${count} ${label} to ${title}…`)
    try {
      const result = await onUploadFiles(selected, (uploaded) => {
        completed = uploaded
        setUploadStatus(uploaded === count
          ? `Uploaded ${count} ${label} to ${title}. Updating the folder…`
          : `Uploading to ${title}… ${uploaded} of ${count} ${label} uploaded.`)
      })
      if (!result) {
        setUploadStatus('')
      } else {
        completed = result.uploaded
        if (result.error || completed !== count) {
          showFailure(result.error || 'Some files could not be uploaded.')
        } else {
          setUploadStatus(`Uploaded ${count} ${label} to ${title}.`)
        }
      }
    } catch (error) {
      showFailure(error instanceof Error && error.message ? error.message : 'Please try again.')
    } finally {
      uploadInFlight.current = false
    }
  }

  return (
    <div className="portalPage portalSharedFolder">
      <header className="portalPageHeader">
        <div className="portalPageHeaderTop">
          <button type="button" className="btn portalBackBtn" onClick={() => void onBackToFolders()}>
            ← Folders
          </button>
          <div className="portalPageToolbar">
            {grant?.can_download && hasEntries ? (
              <button type="button" className="btn" disabled={busy} onClick={() => void onDownloadAll()}>
                Download all
              </button>
            ) : null}
            {grant?.can_upload ? (
              <>
                <button
                  type="button"
                  className="btn primary portalSharedFolderUpload"
                  aria-disabled={uploadBusy}
                  onClick={() => {
                    if (!uploadBusy && !uploadInFlight.current) picker.current?.click()
                  }}
                >
                  Upload files
                </button>
                <input ref={picker} type="file" multiple hidden disabled={uploadBusy} onChange={(event) => void selectFiles(event)} />
              </>
            ) : null}
          </div>
        </div>
        <h2 className="portalPageTitle" tabIndex={-1} ref={heading}>{title}</h2>
        {matterTitle ? <p className="portalPageContext">{matterTitle}</p> : null}
        <p className="portalSharedFolderUploadStatus" role="status" aria-atomic="true">{uploadStatus}</p>
      </header>

      {breadcrumb.length > 0 ? (
        <nav aria-label="Folder breadcrumb">
          <ol className="portalBreadcrumb muted" role="list">
            <li>
              <button type="button" className="btnLink" onClick={() => onNavigateBreadcrumb(-1)}>{rootLabel}</button>
            </li>
            {breadcrumb.map((part, index) => (
              <li key={`${part}-${index}`} className="portalBreadcrumbPart">
                <span aria-hidden="true">/</span>
                {index === breadcrumb.length - 1 ? (
                  <span aria-current="page">{decodeFolderPathSegment(part)}</span>
                ) : (
                  <button type="button" className="btnLink" onClick={() => onNavigateBreadcrumb(index)}>
                    {decodeFolderPathSegment(part)}
                  </button>
                )}
              </li>
            ))}
          </ol>
        </nav>
      ) : null}

      {busy && !browse ? <div className="muted" role="status">Loading…</div> : null}

      {hasEntries ? (
        <div className="table portalFilesTable">
          <div className="tr th" aria-hidden="true">
            <span className="thCell portalFilesTableIconCol" />
            <span className="thCell">Name</span>
            <span className="thCell portalFilesTableSizeCol">Size</span>
            <span className="thCell portalFilesTableActionsCol">Actions</span>
          </div>
          <ul className="portalSharedFolderEntries" role="list" aria-label="Folders and files">
            {subfolders.map((name) => {
              const label = decodeFolderPathSegment(name)
              return (
                <li key={`dir-${name}`}>
                  <button
                    type="button"
                    className="tr rowbtn portalFilesTableRow portalSharedFolderSubfolder"
                    aria-label={`Open folder ${label}`}
                    onClick={() => onNavigateToSubfolder(name)}
                  >
                    <span className="td portalFilesTableIconCol" aria-hidden="true">
                      <span className="docsTypeIcon">📁</span>
                    </span>
                    <span className="td portalFilesTableName">{label}</span>
                    <span className="td muted portalFilesTableSizeCol" aria-hidden="true">-</span>
                    <span className="td muted portalFilesTableActionsCol" aria-hidden="true">Open</span>
                  </button>
                </li>
              )
            })}
            {files.map((file) => {
              const scanStatus = uploadScanLabel(file)
              return (
                <li key={`file-${file.id}`} className="tr portalFilesTableRow">
                  <span className="td portalFilesTableIconCol" aria-hidden="true">
                    <span className="docsTypeIcon">
                      <DocMimeIcon mime={file.mime_type} filename={file.original_filename} />
                    </span>
                  </span>
                  <span className="td portalFilesTableName">
                    {file.original_filename}
                    {scanStatus ? <span role="status"> - {scanStatus}</span> : null}
                    {file.is_new ? (
                      <span className="portalNewBadge portalNewBadge--inline" title="New since last visit">New</span>
                    ) : null}
                  </span>
                  <span className="td muted portalFilesTableSizeCol">{formatBytes(file.size_bytes)}</span>
                  <span className="td portalFilesTableActions">
                    {grant?.can_download ? (
                      <>
                        <button
                          type="button"
                          className="btn"
                          aria-label={`Open ${file.original_filename}`}
                          disabled={uploadIsUnavailable(file)}
                          onClick={() => void onOpenFile(file)}
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          className="btn"
                          aria-label={`Download ${file.original_filename}`}
                          disabled={uploadIsUnavailable(file)}
                          onClick={() => void onDownloadFile(file)}
                        >
                          Download
                        </button>
                      </>
                    ) : '-'}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : browse && !busy ? (
        <div className="muted portalEmptyState">No files in this folder yet.</div>
      ) : null}
    </div>
  )
}
