import { useEffect, useId, useRef, useState } from 'react'
import { PortalQuotePdfViewer, type PortalQuotePreviewState } from './PortalQuotePdfViewer'
import type { PortalQuoteDeliveryViewOut } from './types/portal'
import './portal-quote.css'

export type PortalQuotePanelProps = {
  quote: PortalQuoteDeliveryViewOut
  portalToken: string
  previewUrl?: string | null
  sessionBlocked?: boolean
  previewMode?: boolean
  onBack: () => void
  /** Resolve true once the browser download has started; false for a superseded request. */
  onDownload: () => Promise<boolean>
  /** Resolve with the server's updated quote, or null for a superseded request. */
  onRespond: (accepted: boolean, declineReason: string | null) => Promise<PortalQuoteDeliveryViewOut | null>
}

type Step = 'review' | 'accept' | 'decline'
type FocusTarget = 'review' | 'accept' | 'decline' | 'acceptButton' | 'declineButton' | 'outcome'

const loadingPreview: PortalQuotePreviewState = { loading: true, error: null }

function messageFrom(error: unknown, fallback: string) {
  return error instanceof Error && error.message.trim() ? error.message : fallback
}

export function PortalQuotePanel(props: PortalQuotePanelProps) {
  // Neither acknowledgement nor an in-flight response belongs to a different quote or login.
  return <QuoteReview key={JSON.stringify([props.quote.id, props.portalToken])} {...props} />
}

function QuoteReview({
  quote,
  portalToken,
  previewUrl,
  sessionBlocked = false,
  previewMode = false,
  onBack,
  onDownload,
  onRespond,
}: PortalQuotePanelProps) {
  const [step, setStep] = useState<Step>('review')
  const [declineReason, setDeclineReason] = useState('')
  const [reviewed, setReviewed] = useState(false)
  const [reviewSource, setReviewSource] = useState<'preview' | 'download'>('preview')
  const [previewState, setPreviewState] = useState(loadingPreview)
  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [downloading, setDownloading] = useState(false)
  const [downloadStarted, setDownloadStarted] = useState(false)
  const [downloadError, setDownloadError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [responseError, setResponseError] = useState('')
  const [response, setResponse] = useState<PortalQuoteDeliveryViewOut | null>(null)
  const downloadLock = useRef(false)
  const responseLock = useRef(false)
  const focusNext = useRef<FocusTarget | null>(null)
  const reviewHeading = useRef<HTMLHeadingElement>(null)
  const acceptHeading = useRef<HTMLHeadingElement>(null)
  const declineField = useRef<HTMLTextAreaElement>(null)
  const acceptButton = useRef<HTMLButtonElement>(null)
  const declineButton = useRef<HTMLButtonElement>(null)
  const outcomeHeading = useRef<HTMLHeadingElement>(null)
  const id = useId()

  const current = quote.can_respond && quote.status === 'pending' ? response ?? quote : quote
  const pending = current.can_respond && current.status === 'pending'
  const blocked = sessionBlocked || !portalToken.trim()
  const responseBlocked = blocked || previewMode
  const canPreview = Boolean(quote.portal_pdf_available && previewUrl && !blocked)
  const previewReady = canPreview && !previewState.loading && !previewState.error
  const previewFailed = canPreview && Boolean(previewState.error)
  const canReview = previewReady || downloadStarted
  const matter = quote.case_title?.trim() || 'Your matter'

  useEffect(() => {
    const target = focusNext.current
    if (!target) return
    focusNext.current = null
    const nodes = {
      review: reviewHeading.current,
      accept: acceptHeading.current,
      decline: declineField.current,
      acceptButton: acceptButton.current,
      declineButton: declineButton.current,
      outcome: outcomeHeading.current,
    }
    nodes[target]?.focus()
  }, [step, pending, previewAttempt])

  async function download() {
    if (blocked || downloadLock.current) return
    downloadLock.current = true
    setDownloading(true)
    setDownloadError('')
    try {
      if (await onDownload()) setDownloadStarted(true)
    } catch (error) {
      setDownloadError(messageFrom(error, 'Could not download the quote. Please try again.'))
    } finally {
      downloadLock.current = false
      setDownloading(false)
    }
  }

  function openDecision(next: 'accept' | 'decline') {
    if (responseBlocked || !pending || responseLock.current || (next === 'accept' && !canReview)) return
    setResponseError('')
    if (next === 'accept') {
      setReviewed(false)
      setReviewSource(previewReady ? 'preview' : 'download')
    }
    focusNext.current = next
    setStep(next)
  }

  function cancelDecision() {
    if (responseLock.current) return
    focusNext.current = step === 'accept' ? 'acceptButton' : 'declineButton'
    setReviewed(false)
    setDeclineReason('')
    setResponseError('')
    setStep('review')
  }

  async function submit(accepted: boolean) {
    if (responseLock.current || responseBlocked || !pending || (accepted && !reviewed)) return
    responseLock.current = true
    setSubmitting(true)
    setResponseError('')
    let completed = false
    try {
      const updated = await onRespond(accepted, accepted ? null : declineReason.trim() || null)
      if (!updated) return
      completed = updated.status !== 'pending' || !updated.can_respond
      focusNext.current = 'outcome'
      setResponse(updated)
      setStep('review')
    } catch (error) {
      setResponseError(messageFrom(error, 'Could not submit your response. Please try again.'))
    } finally {
      if (!completed) responseLock.current = false
      setSubmitting(false)
    }
  }

  let outcomeHeadingText = ''
  let outcomeDescription = ''
  if (current.status === 'accepted') {
    outcomeHeadingText = 'Quote accepted'
    outcomeDescription = 'Your acceptance has been recorded.'
  } else if (current.status === 'declined') {
    outcomeHeadingText = 'Quote declined'
    outcomeDescription = 'Your response has been recorded.'
  } else if (current.status === 'superseded') {
    outcomeHeadingText = 'Quote revised'
    outcomeDescription = 'This quote is no longer current. Contact your firm for an updated copy.'
  } else if (!pending) {
    outcomeHeadingText = 'Quote closed'
    outcomeDescription = 'This quote is no longer awaiting a response.'
  }

  return (
    <section className="portalQuotePanel portalQuoteReview card" aria-labelledby={`${id}-title`}>
      <header className="portalQuoteReviewHeader">
        <button type="button" className="btn" onClick={onBack} disabled={submitting}>← Back</button>
        <h2 id={`${id}-title`}>Quote</h2>
      </header>
      <dl className="portalQuoteReviewDetails">
        <div><dt>Matter</dt><dd>{matter}</dd></div>
        <div><dt>File</dt><dd>{quote.original_filename}</dd></div>
      </dl>

      <div className="portalQuoteReviewDocument">
        <h3 ref={reviewHeading} tabIndex={-1}>Review the quote</h3>
        {canPreview && previewUrl ? (
          <PortalQuotePdfViewer
            key={previewAttempt}
            fetchUrl={previewUrl}
            portalToken={portalToken}
            title={quote.original_filename}
            onPreviewStateChange={setPreviewState}
          />
        ) : null}
        {blocked ? (
          <p>Quote actions are unavailable in this portal session.</p>
        ) : previewFailed ? (
          <p>Try the preview again or review a downloaded copy.</p>
        ) : !canPreview ? (
          <p>Download the quote and open it on your device to review it.</p>
        ) : null}
        <div className="portalQuoteReviewActions">
          {previewFailed ? (
            <button type="button" className="btn" disabled={submitting} onClick={() => {
              focusNext.current = 'review'
              setPreviewState(loadingPreview)
              setPreviewAttempt((attempt) => attempt + 1)
            }}>
              Retry preview
            </button>
          ) : null}
          <button type="button" className={previewFailed || !canPreview ? 'btn primary' : 'btn'}
            onClick={() => void download()} disabled={blocked || downloading || submitting}>
            {downloading ? 'Starting download…' : 'Download quote'}
          </button>
        </div>
        {downloadStarted && !downloadError ? <p role="status">Download started. Open the file on your device to review it.</p> : null}
        {downloadError ? <p className="error" role="alert">{downloadError}</p> : null}
      </div>

      {!pending ? (
        <div className="portalQuoteReviewDecision">
          <h3 ref={outcomeHeading} tabIndex={-1}>{outcomeHeadingText}</h3>
          <p>{outcomeDescription}</p>
          {current.status === 'declined' && current.decline_reason ? (
            <p><strong>Reason for declining:</strong> {current.decline_reason}</p>
          ) : null}
        </div>
      ) : previewMode ? (
        <p>Accepting or declining a quote is disabled in staff preview.</p>
      ) : step === 'accept' ? (
        <section className="portalQuoteReviewDecision" aria-labelledby={`${id}-accept`}>
          <h3 id={`${id}-accept`} ref={acceptHeading} tabIndex={-1}>Confirm acceptance</h3>
          <p>You are accepting <strong>{quote.original_filename}</strong> for <strong>{matter}</strong>.</p>
          <p>Confirming records your acceptance and tells your firm you are happy to proceed on the terms set out in the quote.</p>
          <label className="portalQuoteReviewCheck">
            <input type="checkbox" checked={reviewed} disabled={submitting || blocked}
              onChange={(event) => setReviewed(event.target.checked)} />
            <span>{reviewSource === 'download' ? 'I have reviewed the downloaded quote.' : 'I have reviewed this quote.'}</span>
          </label>
          {responseError ? <p className="error" role="alert">{responseError}</p> : null}
          <div className="portalQuoteReviewActions">
            <button type="button" className="btn" disabled={submitting} onClick={cancelDecision}>Cancel</button>
            <button type="button" className="btn primary" disabled={!reviewed || submitting || blocked}
              onClick={() => void submit(true)}>
              {submitting ? 'Submitting…' : 'Confirm acceptance'}
            </button>
          </div>
        </section>
      ) : step === 'decline' ? (
        <section className="portalQuoteReviewDecision" aria-labelledby={`${id}-decline`}>
          <h3 id={`${id}-decline`}>Decline quote</h3>
          <label className="field">
            <span>Reason for declining (optional)</span>
            <textarea className="input" rows={3} ref={declineField} value={declineReason}
              disabled={submitting || blocked}
              onChange={(event) => setDeclineReason(event.target.value)} />
          </label>
          <p>If you give a reason, it will be shared with your firm.</p>
          {responseError ? <p className="error" role="alert">{responseError}</p> : null}
          <div className="portalQuoteReviewActions">
            <button type="button" className="btn" disabled={submitting} onClick={cancelDecision}>Cancel</button>
            <button type="button" className="btn primary" disabled={submitting || blocked}
              onClick={() => void submit(false)}>
              {submitting ? 'Submitting…' : 'Submit decline'}
            </button>
          </div>
        </section>
      ) : (
        <div className="portalQuoteReviewDecision">
          {!canReview && canPreview && !previewFailed ? (
            <p id={`${id}-review-first`}>Review the quote in the preview or download it before accepting.</p>
          ) : null}
          <div className="portalQuoteReviewActions">
            <button type="button" className={canReview ? 'btn primary' : 'btn'} ref={acceptButton}
              aria-describedby={!canReview && canPreview && !previewFailed ? `${id}-review-first` : undefined}
              disabled={blocked || !canReview} onClick={() => openDecision('accept')}>
              Accept quote
            </button>
            <button type="button" className="btn" ref={declineButton}
              disabled={blocked} onClick={() => openDecision('decline')}>
              Decline
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
