import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { apiFetch } from '../api'
import { documentErrorMessage, documentRequest } from './documentRequests'
import { triggerBlobDownload } from './documentTransferOps'
import { useDialogs } from '../DialogProvider'
import type {
  CanarySignMailOut,
  CanarySignRecipientDeliveryOut,
  CanarySignSigningRequestOut,
} from '../types'

const requestLabels: Record<string, string> = {
  pending: 'Awaiting signatures', completed: 'Completed', declined: 'Declined',
  voided: 'Voided', expired: 'Expired',
}
const signingLabels: Record<string, string> = {
  pending: 'Outstanding', viewed: 'Viewed', signed: 'Signed', declined: 'Declined',
}
const deliveryLabels: Record<CanarySignRecipientDeliveryOut['state'], string> = {
  queued: 'Queued',
  waiting_turn: 'Waiting for earlier signers',
  sending: 'Send in progress',
  provider_accepted: 'Accepted by email provider',
  failed: 'Delivery failed',
  uncertain: 'Delivery uncertain',
  cancelled: 'Delivery cancelled',
  blocked: 'Will not send',
  not_recorded: 'No delivery record',
}
// The matter list and a receipt's request detail can both be open on the same matter.
const signingUpdates = new EventTarget()

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function deliveryHint(delivery: CanarySignRecipientDeliveryOut, requestPending: boolean): string {
  switch (delivery.state) {
    case 'not_recorded':
      return 'Canary has no recorded email outcome for this recipient.'
    case 'provider_accepted':
      return 'Provider acceptance does not confirm inbox delivery.'
    case 'waiting_turn':
      return 'Email is queued until the earlier signers finish.'
    case 'sending':
      return 'Refresh for the result. Do not send another email while this attempt is in progress.'
    case 'queued':
      return 'If it stays queued, ask a Canary administrator to dispatch this delivery.'
    case 'uncertain':
      return delivery.code === 'stale_attempt'
        ? 'The send did not record a result. Ask a Canary administrator to review provider evidence and the stale attempt. Do not resend blindly.'
        : 'The provider may have accepted the email. Ask a Canary administrator to review provider evidence before any retry.'
    case 'failed': {
      const recent = delivery.code === 'transport_disabled_or_unconfigured' || delivery.code === 'transport_unavailable'
        ? 'Email delivery is disabled, unconfigured, or unavailable.'
        : delivery.code === 'provider_rejected'
          ? 'The email provider rejected this attempt.'
          : 'Canary recorded a definite failure.'
      return requestPending
        ? `${recent} Ask a Canary administrator to review this delivery and retry it after fixing the issue.`
        : recent
    }
    case 'cancelled':
      if (!requestPending) return 'This email was not sent by this delivery.'
      if (delivery.latest?.prior_attempt?.state === 'uncertain') {
        return 'An earlier attempt may have reached the provider. Ask a Canary administrator to review before sending again.'
      }
      if (delivery.code === 'recipient_changed') return 'Check the matter contact and prepare a corrected signing request.'
      if (delivery.code === 'document_access_changed' || delivery.code === 'invitation_unverified') {
        return 'Check the recipient’s matter portal access before sending a new reminder.'
      }
      if (delivery.can_remind) return 'You can queue a new reminder if the recipient still needs a link.'
      return 'Review the matter, signing request, and recipient before sending again.'
    case 'blocked':
      return 'The request or recipient is no longer eligible for this queued email.'
  }
}

function mailKind(mail: CanarySignMailOut) {
  return mail.kind === 'invitation' ? 'Invitation' : 'Reminder'
}

function RecipientDelivery({
  delivery, requestPending,
}: {
  delivery?: CanarySignRecipientDeliveryOut | null
  requestPending: boolean
}) {
  if (!delivery) return <div>Email: No delivery information available</div>
  const { latest, previous } = delivery
  return (
    <>
      <div>
        Email: {deliveryLabels[delivery.state]}{latest ? ` · ${mailKind(latest)}` : ''}
      </div>
      <div className="muted">{deliveryHint(delivery, requestPending)}</div>
      {latest && (
        <details>
          <summary>Delivery record{previous ? ' and history' : ''}</summary>
          <div className="muted" style={{ overflowWrap: 'anywhere' }}>
            Latest {mailKind(latest).toLowerCase()} · {formatWhen(latest.updated_at)}
            <br />Delivery ID: {latest.id} · Version {latest.version}
            {latest.prior_attempt && (
              <><br />Earlier attempt on this delivery: {deliveryLabels[latest.prior_attempt.state]}</>
            )}
            {previous && (
              <>
                <br />Previous {mailKind(previous).toLowerCase()}: {deliveryLabels[previous.state]} · {formatWhen(previous.updated_at)}
                <br />This older result does not describe the current invitation link.
              </>
            )}
          </div>
        </details>
      )}
    </>
  )
}

type Props = {
  token: string
  caseId: string
  requestId?: string
  onFilesChanged?: () => void
  onConfirmingVoid?: (open: boolean) => void
}

export function CaseCanarySignRequests({ token, caseId, requestId, onFilesChanged, onConfirmingVoid }: Props) {
  const { askConfirm } = useDialogs()
  const sectionId = useId()
  const [requests, setRequests] = useState<CanarySignSigningRequestOut[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [actionId, setActionId] = useState<string | null>(null)
  const [picker, setPicker] = useState<{ id: string; selected: Set<string> } | null>(null)
  const loadController = useRef<AbortController | null>(null)
  const autoRefreshes = useRef(0)
  const path = `/cases/${encodeURIComponent(caseId)}/canary-sign/requests`

  const load = useCallback(async () => {
    loadController.current?.abort()
    const controller = new AbortController()
    loadController.current = controller
    setLoading(true)
    setLoadError(null)
    try {
      const opts = { token, signal: controller.signal }
      const rows = requestId
        ? [await apiFetch<CanarySignSigningRequestOut>(`${path}/${encodeURIComponent(requestId)}`, opts)]
        : await apiFetch<CanarySignSigningRequestOut[]>(path, opts)
      if (!controller.signal.aborted) setRequests(rows)
    } catch (e: unknown) {
      if (!controller.signal.aborted) {
        setLoadError((e as Error).message || 'Failed to load Canary Sign requests')
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [path, requestId, token])

  useEffect(() => {
    void load()
    const refresh = () => void load()
    signingUpdates.addEventListener(path, refresh)
    return () => {
      signingUpdates.removeEventListener(path, refresh)
      loadController.current?.abort()
    }
  }, [load, path])

  useEffect(() => {
    // The creation response may arrive before its on-demand dispatch finishes.
    // Briefly refresh the receipt detail; this does not dispatch or retry mail.
    if (!requestId || loading || loadError || actionId || autoRefreshes.current >= 4) return
    const inProgress = requests.some((req) => req.recipients?.some(
      (r) => r.delivery?.state === 'queued' || r.delivery?.state === 'sending',
    ))
    if (!inProgress) return
    const timer = window.setTimeout(() => {
      autoRefreshes.current += 1
      void load()
    }, 2500)
    return () => window.clearTimeout(timer)
  }, [actionId, load, loadError, loading, requestId, requests])

  const activePickerRequest = picker ? requests.find((req) => req.id === picker.id) : null
  const pickerRecipientIds = activePickerRequest?.recipients
    ?.filter((r) => r.delivery?.can_remind && picker?.selected.has(r.id))
    .map((r) => r.id) ?? []

  async function downloadFinishedFile(fileId: string, filename: string) {
    setActionId(fileId)
    setActionError(null)
    try {
      const blob = await documentRequest(`/cases/${caseId}/files/${fileId}`, token, (res) => res.blob())
      triggerBlobDownload(blob, filename)
    } catch (e: unknown) {
      setActionError(documentErrorMessage(e, 'Could not download the file'))
    } finally {
      setActionId(null)
    }
  }

  async function remind(request: CanarySignSigningRequestOut) {
    if (!pickerRecipientIds.length) return
    setActionId(request.id)
    setActionError(null)
    setNotice(null)
    try {
      await apiFetch(`${path}/${request.id}/remind`, {
        token, method: 'POST', json: { recipient_ids: pickerRecipientIds },
      })
      setPicker(null)
      setNotice(pickerRecipientIds.length === 1 ? 'Reminder queued.' : `${pickerRecipientIds.length} reminders queued.`)
      autoRefreshes.current = 0
      signingUpdates.dispatchEvent(new Event(path))
    } catch (e: unknown) {
      setActionError((e as Error).message || 'Could not queue reminder')
      await load()
    } finally {
      setActionId(null)
    }
  }

  async function voidRequest(request: CanarySignSigningRequestOut) {
    onConfirmingVoid?.(true)
    const ok = await askConfirm({
      title: 'Void signing request?',
      message: 'Recipients will no longer be able to sign. This does not recall email already sent.',
      danger: true,
      confirmLabel: 'Void request',
    }).finally(() => onConfirmingVoid?.(false))
    if (!ok) return
    setActionId(request.id)
    setActionError(null)
    setNotice(null)
    try {
      const voided = await apiFetch<CanarySignSigningRequestOut>(`${path}/${request.id}/void`, {
        token, method: 'POST', json: { reason: null },
      })
      setRequests((current) => current.map((req) => req.id === request.id ? voided : req))
      setNotice('Signing request voided.')
      signingUpdates.dispatchEvent(new Event(path))
      onFilesChanged?.()
    } catch (e: unknown) {
      setActionError((e as Error).message || 'Could not void signing request')
      await load()
    } finally {
      setActionId(null)
    }
  }

  return (
    <section className="stack" style={{ gap: 8 }} aria-labelledby={sectionId}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <h4 id={sectionId} style={{ margin: 0 }}>{requestId ? 'Signing and email status' : 'Canary Sign'}</h4>
        <button type="button" className="btn" disabled={loading || Boolean(actionId)} onClick={() => void load()}>
          Refresh delivery status
        </button>
      </div>
      {!requestId && (
        <p className="muted" style={{ margin: 0 }}>
          Track signature progress and email delivery separately. Start a request from the matter’s Documents.
        </p>
      )}
      {notice && <div className="notice" role="status">{notice}</div>}
      {loadError && <div className="error" role="alert">Could not refresh signing requests: {loadError}</div>}
      {!picker && actionError && <div className="error" role="alert">{actionError}</div>}
      {loading && !requests.length && <div className="muted" role="status">Loading signing requests…</div>}
      {!loading && !loadError && !requests.length && <div className="muted">No Canary Sign requests on this matter yet.</div>}
      {requests.map((req) => {
        const recipients = req.recipients ?? []
        const remindable = recipients.filter((r) => r.delivery?.can_remind)
        const pending = req.status === 'pending'
        const choosing = picker?.id === req.id
        return (
          <article key={req.id} className="card stack" style={{ gap: 8, padding: '10px 12px' }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'start', gap: 8, flexWrap: 'wrap' }}>
              <div>
                <h5 style={{ margin: 0, fontSize: 'inherit' }}>{req.subject || req.source_filename || 'Document'}</h5>
                <div className="muted">
                  {requestLabels[req.status] ?? req.status}
                  {req.status === 'completed' && req.completed_at ? ` ${formatWhen(req.completed_at)}` : ''}
                  {req.created_at ? ` · Created ${formatWhen(req.created_at)}` : ''}
                </div>
              </div>
              {pending && (
                <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                  {remindable.length > 0 && !choosing && (
                    <button
                      type="button" className="btn" disabled={loading || Boolean(loadError || actionId)}
                      onClick={() => {
                        setActionError(null)
                        setPicker({ id: req.id, selected: new Set(remindable.map((r) => r.id)) })
                      }}
                    >
                      Remind…
                    </button>
                  )}
                  <button
                    type="button" className="btn" disabled={loading || Boolean(loadError || actionId || picker)}
                    onClick={() => void voidRequest(req)}
                  >
                    Void request
                  </button>
                </div>
              )}
            </div>
            {req.status === 'completed' ? (
              <div className="stack" style={{ gap: 8 }}>
                <p style={{ margin: 0 }}>
                  {req.signed_file_id
                    ? `The signed document is ready${req.certificate_file_id ? ', and the completion certificate is kept with this matter' : ''}.`
                    : 'Signing is complete. The signed document is not on this matter yet.'}
                </p>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  {req.signed_file_id ? (
                    <button
                      type="button" className="btn primary" disabled={Boolean(actionId)}
                      onClick={() => void downloadFinishedFile(req.signed_file_id!, `${req.subject || 'Document'} (signed).pdf`)}
                    >
                      Download signed document
                    </button>
                  ) : null}
                  {req.certificate_file_id ? (
                    <button
                      type="button" className="btn" disabled={Boolean(actionId)}
                      onClick={() => void downloadFinishedFile(req.certificate_file_id!, `${req.subject || 'Document'} (Canary Sign certificate).pdf`)}
                    >
                      Download completion certificate
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
            {recipients.length > 0 && (
              <ul className="stack" style={{ margin: 0, paddingInlineStart: 20, gap: 8, fontSize: 13 }}>
                {recipients.map((r) => (
                  <li key={r.id}>
                    <strong>{r.name}</strong> · Signing: {signingLabels[r.status] ?? r.status}
                    <RecipientDelivery delivery={r.delivery} requestPending={pending} />
                  </li>
                ))}
              </ul>
            )}
            {choosing && (
              <form className="stack" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); void remind(req) }}>
                <fieldset className="stack" style={{ gap: 4 }} disabled={Boolean(actionId)}>
                  <legend>Choose recipients to remind</legend>
                  <p className="muted" style={{ margin: 0 }}>A reminder queues a new email and replaces the previous signing link.</p>
                  {remindable.length === 0 && <span>No recipients are currently eligible for a reminder.</span>}
                  {remindable.map((r) => (
                    <label className="row" style={{ gap: 6 }} key={r.id}>
                      <input
                        type="checkbox" checked={picker?.selected.has(r.id) ?? false}
                        onChange={(e) => {
                          const checked = e.currentTarget.checked
                          setPicker((prev) => {
                            if (!prev) return prev
                            const selected = new Set(prev.selected)
                            if (checked) selected.add(r.id)
                            else selected.delete(r.id)
                            return { ...prev, selected }
                          })
                        }}
                      />
                      {r.name}
                    </label>
                  ))}
                </fieldset>
                {actionError && <div className="error" role="alert">{actionError}</div>}
                <div className="row" style={{ gap: 6 }}>
                  <button type="button" className="btn" disabled={Boolean(actionId)} onClick={() => {
                    setPicker(null)
                    setActionError(null)
                  }}>Cancel</button>
                  <button type="submit" className="btn primary" disabled={loading || Boolean(loadError || actionId) || !pickerRecipientIds.length}>
                    {actionId ? 'Queuing…' : 'Queue reminder'}
                  </button>
                </div>
              </form>
            )}
          </article>
        )
      })}
    </section>
  )
}
