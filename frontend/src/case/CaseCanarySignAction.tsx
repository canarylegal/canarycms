import { useId } from 'react'
import type { FileSummary } from '../types'
import './CaseCanarySignAction.css'

export type CanarySignAvailability = 'checking' | 'enabled' | 'disabled' | 'unavailable'
export type CanarySignTarget = { fileId: string; fileName: string; amendFromId?: string | null }

// Match the formats accepted by backend app/canary_sign_pdf.py; office editor support is broader.
const signingOfficeExtensions = /\.(doc|docx|odt|rtf|xls|xlsx|ods|ppt|pptx|odp)$/i

function signingBlocker(file: FileSummary, portalEnabled: boolean, availability: CanarySignAvailability) {
  if (file.category === 'system' || file.mime_type === 'application/x-directory') {
    return 'Choose a matter document. System items and folders cannot be signed.'
  }
  if (!file.original_filename.toLowerCase().endsWith('.pdf') &&
      file.mime_type.trim().toLowerCase() !== 'application/pdf' &&
      !signingOfficeExtensions.test(file.original_filename)) {
    return 'Use a PDF or a supported Word, Excel, PowerPoint, OpenDocument or RTF file.'
  }
  if (!portalEnabled) return 'Enable the client portal for this matter to use Canary Sign.'
  if (availability === 'checking') return 'Checking whether Canary Sign is available…'
  if (availability === 'unavailable') return 'Could not check Canary Sign settings. Reload the matter to try again.'
  if (availability === 'disabled') return 'Canary Sign must be enabled in the firm’s portal settings.'
  return null
}

export function CaseCanarySignAction({
  file, portalEnabled, availability, busy = false, onOpen,
}: {
  file: FileSummary
  portalEnabled: boolean
  availability: CanarySignAvailability
  busy?: boolean
  onOpen: (target: CanarySignTarget) => void
}) {
  const reasonId = useId()
  const reason = signingBlocker(file, portalEnabled, availability)
  const amendFromId = file.canary_signing?.status === 'pending' ? file.canary_signing.id : undefined
  const label = amendFromId ? 'Amend & re-send' : 'Send for signature'
  return (
    <div className="caseCanarySignAction">
      <button
        type="button"
        className="docContextItem caseCanarySignAction__menuItem"
        aria-disabled={Boolean(reason) || busy || undefined}
        aria-describedby={reason ? reasonId : undefined}
        disabled={busy}
        onClick={() => {
          if (!reason) onOpen({ fileId: file.id, fileName: file.original_filename, amendFromId })
        }}
      >
        {label} (Canary Sign)
      </button>
      {reason ? <span id={reasonId} className="muted caseCanarySignAction__reason">{reason}</span> : null}
    </div>
  )
}
