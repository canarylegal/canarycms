import { useEffect, useRef, useState } from 'react'
import { apiUrl, applyAuthHeaders, formatApiErrorDetail } from './api'
import { triggerBlobDownload } from './case/caseDocFileOps'
import {
  CANARY_SIGN_SIGNER_PALETTE,
  CanarySignPdfDocument,
  fieldTypeLabel,
  formatUkDate,
  type CanarySignFormWidget,
  type CanarySignPdfDocumentHandle,
} from './CanarySignPdfDocument'
import { CanarySignDrawingPad, type SignatureStroke } from './CanarySignDrawingPad'
import { CanarySignTypedEditor } from './CanarySignTypedEditor'
import type { SignatureMark, SignatureStyleId } from './canarySignMarks'
import { portalRequestError } from './portal/sessionErrors'
import type { CanarySignAcroFormFieldOut, CanarySignFieldOut, PortalCanarySignOut } from './types'
import './portal-canary-sign.css'

type Props = {
  signing: PortalCanarySignOut
  portalToken: string
  previewMode?: boolean
  isSessionCurrent: () => boolean
  onBack: () => void
  onSigningUpdated: (next: PortalCanarySignOut) => void
}

type FieldDraft = {
  text?: string
  checked?: boolean
  mark?: SignatureMark
}

type SignatureEditorBuffer = {
  text?: string
  style?: SignatureStyleId
  mode?: SignatureMark['mode']
  strokes?: SignatureStroke[]
}

const EMPTY_STROKES: SignatureStroke[] = []
// Keep the wording and version paired with the certificate's consent record.
const SIGNING_CONSENT = {
  version: 'england-wales-v1',
  wording: 'I agree to sign this document electronically. My signature is intended to be my electronic signature under the law of England and Wales.',
}

async function portalFetchJson<T>(
  path: string,
  opts: RequestInit & { portalToken: string; json?: unknown; isCurrent: () => boolean },
): Promise<T> {
  const { portalToken, json, isCurrent, ...rest } = opts
  const headers = new Headers(rest.headers ?? {})
  if (portalToken) applyAuthHeaders(headers, portalToken)
  if (json !== undefined) headers.set('Content-Type', 'application/json')
  const res = await fetch(apiUrl(path), {
    ...rest,
    headers,
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  })
  const body = await res.text()
  if (!isCurrent()) throw new Error('Superseded portal request')
  let parsed: unknown = null
  if (body) {
    try {
      parsed = JSON.parse(body)
    } catch {
      parsed = body
    }
  }
  if (!res.ok) {
    throw portalRequestError(res.status, formatApiErrorDetail(parsed, res.statusText, apiUrl(path)), portalToken)
  }
  return parsed as T
}

async function portalDownloadFile(path: string, portalToken: string, fallbackName: string, isCurrent: () => boolean) {
  const headers = new Headers()
  applyAuthHeaders(headers, portalToken)
  const res = await fetch(apiUrl(path), { headers })
  if (!isCurrent()) return
  if (!res.ok) {
    const body = await res.text()
    if (!isCurrent()) return
    let parsed: unknown = body
    try {
      parsed = JSON.parse(body)
    } catch {
      /* keep text */
    }
    throw portalRequestError(res.status, formatApiErrorDetail(parsed, res.statusText, apiUrl(path)), portalToken)
  }
  const blob = await res.blob()
  if (!isCurrent()) return
  const cd = res.headers.get('Content-Disposition') || ''
  const match = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(cd)
  const name = match ? decodeURIComponent(match[1].replace(/"/g, '')) : fallbackName
  triggerBlobDownload(blob, name || fallbackName)
}

function isLockedField(fieldType: string) {
  return fieldType === 'printed_name' || fieldType === 'date'
}

function isSignatureField(fieldType: string) {
  return fieldType === 'signature' || fieldType === 'initials'
}

function fieldLabel(field: CanarySignFieldOut) {
  return field.label || fieldTypeLabel(field.field_type)
}

function defaultTypedValue(field: CanarySignFieldOut | undefined, name: string) {
  if (field?.field_type !== 'initials') return name
  const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null
  return name.split(/\s+/).filter(Boolean)
    .map((part) => graphemes?.segment(part).containing(0)?.segment ?? Array.from(part.normalize('NFC'))[0])
    .join('').toLocaleUpperCase()
}

function hasPlacement(field: CanarySignFieldOut) {
  return field.page != null && field.x_pct != null && field.y_pct != null && field.w_pct != null && field.h_pct != null
}

function formValues(signing: PortalCanarySignOut) {
  const next: Record<string, string | boolean> = {}
  for (const f of signing.form_fields || []) {
    const existing = signing.form_responses?.[f.name]
    if (f.field_type === 'radio' && f.export_value) {
      if (f.name in next) continue
      const options = (signing.form_fields ?? []).filter((item) => item.name === f.name)
      const selected = existing ?? options.find((item) => item.current_value)?.current_value
      if (selected === true || String(selected).toLowerCase() === 'true') {
        const values = options.flatMap((item) => [...(item.options ?? []), item.export_value ?? ''])
        next[f.name] = values.includes('Included') ? 'Included' : f.export_value
      } else {
        next[f.name] = String(selected ?? '').replace(/^\//, '')
      }
    } else if (f.field_type === 'checkbox') {
      const value = existing ?? f.current_value
      const checked = Boolean(value) && !/^(?:\/?off|false|0)$/i.test(String(value))
      next[f.name] = f.export_value ? (checked ? f.export_value : '') : checked
    } else {
      next[f.name] = existing != null ? String(existing) : f.current_value || ''
    }
  }
  return next
}

function friendlyPortalError(e: unknown, fallback: string): string {
  const raw = ((e as { message?: string }).message || '').trim() || fallback
  if (/onlyoffice|pikepdf|httpx|traceback|ConvertService|RuntimeError|PdfError/i.test(raw)) {
    return 'This PDF could not be prepared for signing. Please contact the sender.'
  }
  return raw
}

function formatSignedWhen(iso: string | null | undefined): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function statusBadge(signing: PortalCanarySignOut): { label: string; className: string } {
  const status = (signing.status || '').toLowerCase()
  const recip = (signing.recipient_status || '').toLowerCase()
  if (status === 'completed' || recip === 'signed') {
    return { label: 'Complete', className: 'portalActionBadge portalActionBadge--complete' }
  }
  if (status === 'declined' || recip === 'declined') {
    return { label: 'Declined', className: 'portalActionBadge portalActionBadge--declined' }
  }
  if (status === 'expired') {
    return { label: 'Expired', className: 'portalActionBadge portalActionBadge--expired' }
  }
  if (status === 'voided') {
    return { label: 'Cancelled', className: 'portalActionBadge portalActionBadge--cancelled' }
  }
  return { label: 'Outstanding', className: 'portalActionBadge portalActionBadge--outstanding' }
}

export function PortalCanarySignPanel({
  signing,
  portalToken,
  previewMode = false,
  isSessionCurrent,
  onBack,
  onSigningUpdated,
}: Props) {
  const pdfRef = useRef<CanarySignPdfDocumentHandle | null>(null)
  const editorRef = useRef<HTMLHeadingElement>(null)
  const formRef = useRef<HTMLElement>(null)
  const finishRef = useRef<HTMLElement>(null)
  const consentRef = useRef<HTMLInputElement>(null)
  const reviewRef = useRef<HTMLInputElement>(null)
  const [err, setErr] = useState<string | null>(null)
  const [checkPrompt, setCheckPrompt] = useState<'review' | 'consent' | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [declineOpen, setDeclineOpen] = useState(false)
  const [declineReason, setDeclineReason] = useState('')
  const declineReasonRef = useRef<HTMLInputElement>(null)
  const [consent, setConsent] = useState(false)
  const myFields = (signing.fields || [])
    .filter((f) => f.recipient_id === signing.recipient_id)
    .sort((a, b) => a.sort_order - b.sort_order)
  const [activeFieldId, setActiveFieldId] = useState<string | null>(
    () => myFields.find((f) => isSignatureField(f.field_type))?.id ??
      myFields.find((f) => !isLockedField(f.field_type))?.id ?? null,
  )
  const [drafts, setDrafts] = useState<Record<string, FieldDraft>>({})
  const [editors, setEditors] = useState<Record<string, SignatureEditorBuffer>>({})
  const [formDrafts, setFormDrafts] = useState(() => formValues(signing))
  const [lockConfirmOpen, setLockConfirmOpen] = useState(false)
  const recipientName = (signing.recipient_name || '').trim()
  const defaultSignatureName = recipientName.replace(/^(mr|mrs|ms|miss|dr|prof)\.?\s+/i, '').trim() || recipientName
  const [reviewedAnswers, setReviewedAnswers] = useState(false)
  const [formEditorOpen, setFormEditorOpen] = useState(true)
  const [pdfPages, setPdfPages] = useState(0)

  const badge = statusBadge(signing)
  const isReceipt =
    !signing.can_sign &&
    ((signing.status || '').toLowerCase() === 'completed' ||
      (signing.recipient_status || '').toLowerCase() === 'signed')
  const formFilledByOther =
    Boolean(signing.has_fillable_form) &&
    Boolean(signing.form_completed || (signing.form_locked && !signing.form_lock_held_by_me))
  const waitingForFormFiller =
    Boolean(signing.has_fillable_form) &&
    !signing.can_sign &&
    (signing.status || '').toLowerCase() === 'pending' &&
    (signing.recipient_status || '').toLowerCase() !== 'signed' &&
    (signing.recipient_status || '').toLowerCase() !== 'declined' &&
    !signing.form_completed &&
    Boolean(signing.form_locked) &&
    !signing.form_lock_held_by_me

  const pdfUrl = `${apiUrl(`/portal/canary-sign/${signing.id}/pdf`)}?v=${signing.status}-${signing.completed_at || ''}`

  function selectField(field: CanarySignFieldOut) {
    if (busy || isLockedField(field.field_type)) return
    if (field.id !== activeFieldId) setActiveFieldId(field.id)
    window.requestAnimationFrame(() => { if (isSessionCurrent()) editorRef.current?.focus() })
  }

  function updateEditor(fieldId: string, change: SignatureEditorBuffer) {
    setEditors((d) => ({ ...d, [fieldId]: { ...d[fieldId], ...change } }))
  }

  function chooseSignatureMark(field: CanarySignFieldOut, mark: SignatureMark) {
    if (busy || !hasPlacement(field) || !isSessionCurrent()) return
    setErr(null)
    setDrafts((d) => ({ ...d, [field.id]: { mark } }))
    window.requestAnimationFrame(() => { if (isSessionCurrent()) pdfRef.current?.scrollToField(field.id) })
  }

  function getDraft(f: CanarySignFieldOut): FieldDraft {
    if (f.field_type === 'date') return { text: formatUkDate() }
    if (f.field_type === 'printed_name') return { text: recipientName }
    if (f.field_type === 'checkbox') return { checked: drafts[f.id]?.checked ?? false }
    return drafts[f.id] || {}
  }

  function fieldReady(f: CanarySignFieldOut): boolean {
    const d = getDraft(f)
    if (!hasPlacement(f)) return false
    if (isSignatureField(f.field_type)) {
      return Boolean(d.mark)
    } else if (f.field_type === 'checkbox') {
      return d.checked === true
    } else if (f.required && !(d.text || '').trim()) {
      return false
    }
    return true
  }

  async function claimFormLock() {
    if (previewMode) {
      setErr('Staff preview cannot lock the form.')
      return
    }
    setBusy(true)
    setErr(null)
    setLockConfirmOpen(false)
    try {
      const next = await portalFetchJson<PortalCanarySignOut>(`/portal/canary-sign/${signing.id}/form/lock`, {
        method: 'POST',
        portalToken,
        isCurrent: isSessionCurrent,
      })
      setFormDrafts(formValues(next))
      setFormEditorOpen(true)
      onSigningUpdated(next)
    } catch (e: unknown) {
      if (isSessionCurrent()) setErr(friendlyPortalError(e, 'Could not lock the form'))
    } finally {
      setBusy(false)
    }
  }

  async function saveFormDrafts() {
    if (previewMode || !signing.form_lock_held_by_me) return
    setBusy(true)
    setErr(null)
    setNotice(null)
    try {
      const next = await portalFetchJson<PortalCanarySignOut>(`/portal/canary-sign/${signing.id}/form/responses`, {
        method: 'PUT',
        portalToken,
        isCurrent: isSessionCurrent,
        json: { responses: formDrafts },
      })
      setFormDrafts(formValues(next))
      onSigningUpdated(next)
      setNotice('Answers saved. They will be handed off when you sign and submit.')
    } catch (e: unknown) {
      if (isSessionCurrent()) setErr(friendlyPortalError(e, 'Could not save form answers'))
    } finally {
      setBusy(false)
    }
  }

  async function submit() {
    if (previewMode || busy || !signing.can_sign || !isSessionCurrent()) return
    if (formFilledByOther && !reviewedAnswers) {
      setCheckPrompt('review')
      reviewRef.current?.focus()
      return
    }
    if (!consent) {
      setCheckPrompt('consent')
      consentRef.current?.focus()
      return
    }
    if (signing.has_fillable_form && !signing.form_completed && !signing.form_lock_held_by_me) {
      setErr('Someone must fill and lock the form before signing can finish.')
      return
    }
    for (const f of myFields) {
      if (f.required && !fieldReady(f)) {
        setErr(`Please complete: ${fieldLabel(f)}`)
        selectField(f)
        return
      }
    }
    setBusy(true)
    setErr(null)
    setCheckPrompt(null)
    setNotice(null)
    try {
      const field_values: Record<string, { mode?: SignatureMark['mode']; text?: string; image_b64?: string; checked?: boolean }> = {}
      for (const f of myFields) {
        if (!fieldReady(f)) continue
        const d = getDraft(f)
        field_values[f.id] = d.mark
          ? { mode: d.mark.mode, text: d.mark.text, image_b64: d.mark.image_b64 }
          : { text: d.text, checked: d.checked }
      }
      const next = await portalFetchJson<PortalCanarySignOut>(`/portal/canary-sign/${signing.id}/sign`, {
        method: 'POST',
        portalToken,
        isCurrent: isSessionCurrent,
        json: {
          field_values,
          consent: true,
          consent_version: SIGNING_CONSENT.version,
          form_responses:
            signing.has_fillable_form && signing.form_lock_held_by_me && !signing.form_completed
              ? formDrafts
              : undefined,
        },
      })
      onSigningUpdated(next)
    } catch (e: unknown) {
      if (isSessionCurrent()) setErr(friendlyPortalError(e, 'Could not submit signature'))
    } finally {
      setBusy(false)
    }
  }

  async function decline() {
    if (previewMode) {
      setErr('Staff preview cannot decline.')
      return
    }
    setBusy(true)
    setErr(null)
    try {
      const next = await portalFetchJson<PortalCanarySignOut>(`/portal/canary-sign/${signing.id}/decline`, {
        method: 'POST',
        portalToken,
        isCurrent: isSessionCurrent,
        json: { reason: declineReason.trim() || null },
      })
      onSigningUpdated(next)
    } catch (e: unknown) {
      if (isSessionCurrent()) setErr(friendlyPortalError(e, 'Could not decline'))
    } finally {
      setBusy(false)
    }
  }

  async function downloadSigned() {
    setBusy(true)
    setErr(null)
    try {
      await portalDownloadFile(
        `/portal/canary-sign/${signing.id}/signed-pdf`,
        portalToken,
        'signed-document.pdf',
        isSessionCurrent,
      )
    } catch (e: unknown) {
      if (isSessionCurrent()) setErr(friendlyPortalError(e, 'Could not download signed document'))
    } finally {
      setBusy(false)
    }
  }

  const canSign = signing.can_sign && !previewMode
  const missingPlacement = myFields.some((f) => f.required && !hasPlacement(f))
  const palette = CANARY_SIGN_SIGNER_PALETTE[0]
  const isDeclined = signing.status === 'declined' || signing.recipient_status === 'declined'
  const receiptHeading = useRef<HTMLHeadingElement>(null)
  const previouslyEditable = useRef(canSign)
  useEffect(() => {
    if (previouslyEditable.current && (isReceipt || isDeclined)) receiptHeading.current?.focus()
    previouslyEditable.current = canSign
  }, [canSign, isDeclined, isReceipt])

  const overlays = isReceipt
    ? []
    : myFields
        .filter((f) => f.page != null && f.x_pct != null && f.y_pct != null)
        .map((f) => {
          const d = getDraft(f)
          return {
            id: f.id,
            page: f.page as number,
            x_pct: f.x_pct as number,
            y_pct: f.y_pct as number,
            w_pct: f.w_pct ?? 25,
            h_pct: f.h_pct ?? 5,
            label: f.label || fieldTypeLabel(f.field_type),
            color: palette.border,
            fill: palette.fill,
            selected: activeFieldId === f.id,
            previewText: d.checked ? '✓' : d.text || null,
            signatureInk: d.mark,
          }
        })

  const formEditable = Boolean(
    !isReceipt &&
      signing.has_fillable_form &&
      signing.form_locked &&
      signing.can_edit_form &&
      signing.form_lock_held_by_me &&
      !signing.form_completed &&
      !previewMode,
  )
  const showFormWidgets = Boolean(!isReceipt && signing.has_fillable_form && signing.form_locked)
  const formWidgets: CanarySignFormWidget[] = showFormWidgets
    ? (signing.form_fields || []).map((f) => ({
        name: f.name,
        label: f.label || f.name,
        field_type: f.field_type,
        page: f.page,
        x_pct: f.x_pct,
        y_pct: f.y_pct,
        w_pct: f.w_pct,
        h_pct: f.h_pct,
        options: f.options || [],
        multiline: Boolean(f.multiline),
        export_value: f.export_value || '',
        value:
          formDrafts[f.name] ??
          (f.field_type === 'checkbox' && !f.export_value ? false : ''),
        editable: formEditable && !busy,
      }))
    : []

  const namedFields = new Map<string, CanarySignAcroFormFieldOut[]>()
  for (const field of signing.form_fields || []) {
    const group = namedFields.get(field.name) || []
    group.push(field)
    namedFields.set(field.name, group)
  }
  const editableFields = myFields.filter((f) => !isLockedField(f.field_type))
  const severalFields = editableFields.length > 1
  const requiredFields = myFields.filter((f) => f.required)
  const nextField = requiredFields.find((f) => !fieldReady(f))
  const doneCount = requiredFields.filter(fieldReady).length
  const needsFormLock = signing.has_fillable_form && !signing.form_completed && !signing.form_locked
  const selectedField = myFields.find((f) => f.id === activeFieldId)
  const updateFormAnswer = (name: string, value: string | boolean) => {
    if (!formEditable || busy) return
    setNotice(null)
    setFormDrafts((d) => ({ ...d, [name]: value }))
  }
  function showForm() {
    if (formEditable) setFormEditorOpen(true)
    formRef.current?.focus()
  }

  function fieldEditor(field: CanarySignFieldOut) {
    if (isLockedField(field.field_type)) return null
    if (isSignatureField(field.field_type)) {
      const editor = editors[field.id]
      const signMode = editor?.mode ?? 'type'
      const initials = field.field_type === 'initials'
      const reusable = fieldReady(field) || !hasPlacement(field) ? [] : myFields.flatMap((source) => {
        const mark = drafts[source.id]?.mark
        return source.id !== field.id && source.field_type === field.field_type && fieldReady(source) && mark
          ? [{ source, mark }] : []
      })
      return (
        <div className="portalSignFieldEditor" key={field.id}>
          <h4 ref={editorRef} tabIndex={-1}>{fieldLabel(field)}</h4>
          <div className="row" style={{ gap: 8, marginBottom: 8 }}>
            <button
              type="button"
              className={`btn${signMode === 'type' ? ' primary' : ''}`}
              aria-pressed={signMode === 'type'}
              disabled={busy}
              onClick={() => { if (signMode !== 'type') updateEditor(field.id, { mode: 'type' }) }}
            >
              Type
            </button>
            <button
              type="button"
              className={`btn${signMode === 'draw' ? ' primary' : ''}`}
              aria-pressed={signMode === 'draw'}
              disabled={busy}
              onClick={() => { if (signMode !== 'draw') updateEditor(field.id, { mode: 'draw' }) }}
            >
              Draw
            </button>
          </div>
          {signMode === 'type' ? (
            <CanarySignTypedEditor
              initials={initials}
              text={editor?.text ?? defaultTypedValue(field, defaultSignatureName)}
              style={editor?.style ?? 'satisfy'}
              busy={busy || !hasPlacement(field)}
              onText={(text) => updateEditor(field.id, { text })}
              onStyle={(style) => updateEditor(field.id, { style })}
              onUse={(mark) => chooseSignatureMark(field, mark)}
            />
          ) : (
            <CanarySignDrawingPad
              initials={initials}
              busy={busy || !hasPlacement(field)}
              strokes={editor?.strokes ?? EMPTY_STROKES}
              onChange={(strokes) => updateEditor(field.id, { strokes })}
              onUse={(mark) => chooseSignatureMark(field, mark)}
              onError={() => setErr('Could not read the drawn mark. Please try again or choose Type.')}
            />
          )}
          {fieldReady(field) ? (
            <div className="portalSignControls portalSignMarkStatus">
              <p className="muted" role="status">
                {fieldLabel(field)} added ({drafts[field.id].mark?.mode === 'draw' ? 'drawn' : 'typed'}).
              </p>
              <button type="button" className="btn" disabled={busy} onClick={() => {
                setDrafts((d) => ({ ...d, [field.id]: {} }))
              }}>Remove applied {initials ? 'initials' : 'signature'}</button>
            </div>
          ) : null}
          {reusable.length ? (
            <div className="portalSignControls portalSignMarkStatus">
              {reusable.map(({ source, mark }) => (
                <button type="button" className="btn" key={source.id} disabled={busy}
                  onClick={() => chooseSignatureMark(field, mark)}>
                  Use {initials ? 'these initials' : 'this signature'} again
                  {reusable.length > 1 ? ` · ${fieldLabel(source)} (page ${source.page})` : ''}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      )
    }
    if (field.field_type === 'checkbox') {
      return (
        <div className="portalSignFieldEditor">
          <h4 ref={editorRef} tabIndex={-1}>{fieldLabel(field)}</h4>
          <label className="portalSignCheck">
            <input
              type="checkbox"
              disabled={busy}
              checked={Boolean(drafts[field.id]?.checked)}
              onChange={(e) =>
                setDrafts((d) => ({ ...d, [field.id]: { ...d[field.id], checked: e.target.checked } }))
              }
            />
            <span>{field.label || 'I agree'}</span>
          </label>
        </div>
      )
    }
    return null
  }

  return (
    <div className="portalCanarySignPanel" aria-busy={busy}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
        <button type="button" className="btn" onClick={onBack} disabled={busy}>
          ← Back
        </button>
        <h2 style={{ margin: 0, flex: 1, fontSize: 18 }}>{signing.subject}</h2>
        <span className={badge.className}>{badge.label}</span>
      </div>
      {signing.matter_label ? <div className="muted" style={{ marginBottom: 8 }}>{signing.matter_label}</div> : null}
      {err ? <div className="error" role="alert">{err}</div> : null}

      {isDeclined && !isReceipt ? (
        <section className="card portalSignCard">
          <h3 ref={receiptHeading} tabIndex={-1}>Signing declined</h3>
          <p>{signing.recipient_status === 'declined'
            ? 'Your decline was recorded. Contact the sender if you need to discuss this request.'
            : 'This request is no longer open for signing. Contact the sender if you need another copy.'}</p>
        </section>
      ) : isReceipt ? (
        <div className="card" style={{ padding: 16, marginBottom: 16 }}>
          <h3 ref={receiptHeading} tabIndex={-1} style={{ marginTop: 0, fontSize: 16 }}>
            {signing.status === 'completed' ? 'Signing complete' : 'Your signature is recorded'}
          </h3>
          <p style={{ marginTop: 0, fontSize: 14 }}>
            Thank you. Your signature has been recorded
            {signing.recipient_signed_at ? ` on ${formatSignedWhen(signing.recipient_signed_at)}` : ''}.
            {signing.has_signed_document
              ? ' The signed document is ready to download.'
              : signing.status === 'completed'
                ? ' The signed document is not available yet. Check back here for your download.'
                : ' Waiting for remaining signers before the final document is issued.'}
          </p>
          {(signing.signers || []).length > 0 ? (
            <div style={{ marginBottom: 12 }}>
              <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
                Signers
              </div>
              <ul className="stack" style={{ listStyle: 'none', padding: 0, margin: 0, gap: 6 }}>
                {(signing.signers || []).map((s, idx) => (
                  <li key={`${s.email || s.name}-${idx}`} style={{ fontSize: 14 }}>
                    <strong>{s.name}</strong>
                    <span className="muted" style={{ marginLeft: 8 }}>
                      {(s.status || '').toLowerCase() === 'signed'
                        ? `Signed ${formatSignedWhen(s.signed_at)}`
                        : (s.status || 'pending').replace(/_/g, ' ')}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {signing.has_signed_document ? (
              <button type="button" className="btn primary" disabled={busy} onClick={() => void downloadSigned()}>
                Download signed document
              </button>
            ) : (
              <div className="muted" style={{ fontSize: 13 }}>
                The signed document will be available to download here when it is ready.
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
          {missingPlacement ? (
            <div className="error" role="alert">
              This signing request is missing field positions. Ask the sender to amend and re-send with fields placed on
              the document.
            </div>
          ) : null}
          {severalFields && !previewMode && (canSign || needsFormLock || waitingForFormFiller) ? (
            <section className="card portalSignCard" aria-labelledby="portal-sign-progress">
              <h3 id="portal-sign-progress">Signing checklist</h3>
              <p aria-live="polite">
                {requiredFields.length > 0
                  ? `${doneCount} of ${requiredFields.length} required signing fields ready`
                  : 'No required signing fields'}
              </p>
              {requiredFields.length > 0 ? (
                <progress aria-label="Required signing fields" value={doneCount} max={requiredFields.length} />
              ) : null}
              {missingPlacement ? <p>Next: ask the sender for a corrected link.</p>
                : needsFormLock ? (
                  <div className="portalSignControls">
                    <span>Next: fill the document before signing.</span>
                    <button className="btn primary" type="button" onClick={showForm}>Go to fillable form</button>
                  </div>
                ) : waitingForFormFiller ? <p>Next: wait for the other recipient to hand off the form.</p>
                : formEditable && namedFields.size > 0 && !formEditorOpen ? (
                  <div className="portalSignControls">
                    <span>Next: fill in your answers, then add your signature.</span>
                    <button className="btn primary" type="button" onClick={showForm}>Go to form answers</button>
                  </div>
                )
                : nextField ? (
                  <div className="portalSignControls">
                    <span>Next: {fieldLabel(nextField)}{nextField.page ? ` (page ${nextField.page})` : ''}.</span>
                    <button className="btn primary" type="button" disabled={busy} onClick={() => selectField(nextField)}>
                      Go to next field
                    </button>
                  </div>
                ) : (
                  <div className="portalSignControls">
                    <span>Next: {formFilledByOther && !reviewedAnswers ? 'review the answers and consent to sign.' : 'review and submit your signature.'}</span>
                    <button className="btn primary" type="button" onClick={() => finishRef.current?.focus()}>
                      Go to review and submit
                    </button>
                  </div>
                )}
            </section>
          ) : null}
        </>
      )}

      {!isReceipt && !isDeclined && signing.has_fillable_form ? (
        <section ref={formRef} tabIndex={-1} className="card portalSignCard" aria-labelledby="portal-sign-form">
          <h3 id="portal-sign-form">Fillable form</h3>
          {!signing.form_locked ? (
            <div>
              <p style={{ marginTop: 0, fontSize: 14, marginBottom: 8 }}>
                One recipient fills in the answers. Starting the form reserves editing for you until you sign and hand it off.
              </p>
              {signing.can_claim_form_lock && !previewMode ? (
                !lockConfirmOpen ? (
                  <button type="button" className="btn primary" disabled={busy} onClick={() => setLockConfirmOpen(true)}>
                    Start filling this form
                  </button>
                ) : (
                  <div className="stack" style={{ gap: 8 }}>
                    <div className="notice">
                      Only you can edit the answers after you start. Other recipients can review your answers after you sign and submit.
                    </div>
                    <div className="row" style={{ gap: 8 }}>
                      <button type="button" className="btn primary" disabled={busy} onClick={() => void claimFormLock()}>
                        Confirm and lock form
                      </button>
                      <button type="button" className="btn" disabled={busy} onClick={() => setLockConfirmOpen(false)}>
                        Cancel
                      </button>
                    </div>
                  </div>
                )
              ) : (
                <div className="muted">Waiting for a recipient to lock and fill the form.</div>
              )}
            </div>
          ) : (
            <>
              <p>
                {signing.form_completed
                  ? `Form completed by ${signing.form_locked_by_name || 'a recipient'} (read-only on the document).`
                  : signing.form_lock_held_by_me
                    ? 'Enter answers here or on the PDF. Save answers to return later. To hand off the form, sign and submit below.'
                    : `Locked by ${signing.form_locked_by_name || 'another recipient'} - answers appear on the document when available.`}
              </p>
              {formEditable ? (
                <>
                  {namedFields.size > 0 ? (
                    <details open={formEditorOpen} onToggle={(e) => setFormEditorOpen(e.currentTarget.open)}>
                      <summary>Edit answers by field name</summary>
                      <div className="portalSignNamedFields">
                        {Array.from(namedFields, ([name, widgets]) => {
                          const f = widgets[0]
                          const label = widgets.length > 1 && f.field_type === 'radio' ? name : f.label || name
                          const value = formDrafts[name]
                          const options = Array.from(new Set(widgets.flatMap((w) =>
                            [...(w.options ?? []), ...(w.export_value ? [w.export_value] : [])])))
                          if (f.field_type === 'checkbox') {
                            return (
                              <label className="portalSignCheck" key={name}>
                                <input type="checkbox" checked={Boolean(value)} disabled={busy}
                                  onChange={(e) => updateFormAnswer(name,
                                    f.export_value ? (e.target.checked ? f.export_value : '') : e.target.checked,
                                  )} />
                                <span>{label}</span>
                              </label>
                            )
                          }
                          return (
                            <label className="field" key={name}>
                              <span>{label}</span>
                              {f.field_type === 'choice' || f.field_type === 'radio' ? (
                                <select value={String(value ?? '')} disabled={busy}
                                  onChange={(e) => updateFormAnswer(name, e.target.value)}>
                                  <option value="">Select…</option>
                                  {options.map((option) => <option key={option}>{option}</option>)}
                                </select>
                              ) : f.multiline ? (
                                <textarea rows={3} value={String(value ?? '')} disabled={busy}
                                  onChange={(e) => updateFormAnswer(name, e.target.value)} />
                              ) : (
                                <input type="text" value={String(value ?? '')} disabled={busy}
                                  onChange={(e) => updateFormAnswer(name, e.target.value)} />
                              )}
                            </label>
                          )
                        })}
                      </div>
                    </details>
                  ) : null}
                  <button type="button" className="btn" disabled={busy} onClick={() => void saveFormDrafts()}>
                    Save answers
                  </button>
                  {notice ? <p role="status">{notice}</p> : null}
                </>
              ) : null}
            </>
          )}
        </section>
      ) : null}

      {severalFields && !isReceipt && !isDeclined && canSign && !missingPlacement ? (
        <section className="card portalSignCard" aria-labelledby="portal-sign-fields">
          <h3 id="portal-sign-fields">Your signing fields</h3>
          <ul className="portalSignFieldList">
            {myFields.map((f) => {
              const ready = fieldReady(f)
              const locked = isLockedField(f.field_type)
              const d = getDraft(f)
              return (
                <li key={f.id} className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <div>
                    <strong>{fieldLabel(f)}</strong>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {locked
                        ? `${d.text || '-'} · automatic`
                        : ready
                          ? 'Ready'
                          : f.required ? 'Required' : 'Optional'}
                      {f.page != null ? ` · page ${f.page}` : ''}
                    </div>
                  </div>
                  <div className="portalSignControls">
                  {!locked ? (
                    <button
                      type="button"
                      className="btn"
                      aria-label={`Edit ${fieldLabel(f)}`}
                      disabled={busy}
                      onClick={() => selectField(f)}
                    >
                      Edit
                    </button>
                  ) : null}
                  {f.page && f.page <= pdfPages ? (
                    <button type="button" className="btn" aria-label={`Show ${fieldLabel(f)} on PDF`}
                      onClick={() => pdfRef.current?.scrollToField(f.id)}>On PDF</button>
                  ) : null}
                  </div>
                </li>
              )
            })}
          </ul>

          {selectedField ? fieldEditor(selectedField) : null}
        </section>
      ) : null}

      {!isDeclined && !isReceipt ? (
        <section className="portalSignDocument" aria-label="Document preview">
          <h3>Document preview</h3>
          <CanarySignPdfDocument
            pdfUrl={pdfUrl}
            authToken={portalToken}
            overlays={overlays}
            formWidgets={formWidgets}
            documentRef={pdfRef}
            portalControls
            isSessionCurrent={isSessionCurrent}
            onVisiblePageChange={(_page, total) => setPdfPages(total)}
            onFormWidgetChange={updateFormAnswer}
            onOverlayClick={(id) => {
              const field = myFields.find((f) => f.id === id)
              if (canSign && !missingPlacement && field) selectField(field)
            }}
          />
        </section>
      ) : null}

      {!severalFields && !isReceipt && !isDeclined && canSign && !missingPlacement && selectedField ? (
        <section className="card portalSignCard" aria-label={fieldLabel(selectedField)}>
          {fieldEditor(selectedField)}
        </section>
      ) : null}

      {isReceipt || isDeclined ? null : canSign && !missingPlacement && !needsFormLock ? (
        <section
          className="card portalSignCard"
          ref={finishRef}
          tabIndex={-1}
          aria-labelledby={severalFields ? 'portal-sign-finish' : undefined}
          aria-label={severalFields ? undefined : 'Submit your signature'}
        >
          {severalFields ? <h3 id="portal-sign-finish">Review and submit</h3> : null}
          {signing.has_fillable_form && formEditable ? (
            <p>Submitting records your signature and hands off your answers. You will no longer be able to edit them.</p>
          ) : null}
          {formFilledByOther ? (
            <label className="portalSignCheck">
              <input
                ref={reviewRef}
                type="checkbox"
                checked={reviewedAnswers}
                disabled={busy}
                aria-invalid={checkPrompt === 'review'}
                aria-describedby={checkPrompt === 'review' ? 'portal-sign-check-prompt' : undefined}
                onChange={(e) => {
                  setReviewedAnswers(e.target.checked)
                  if (e.target.checked) setCheckPrompt((current) => current === 'review' ? null : current)
                }}
              />
              <span style={{ fontSize: 14 }}>
                I have reviewed the answers completed by{' '}
                {signing.form_locked_by_name || 'the other recipient'} and I am content to sign.
              </span>
            </label>
          ) : null}

          <label className="portalSignCheck">
            <input
              ref={consentRef}
              type="checkbox"
              checked={consent}
              disabled={busy}
              aria-invalid={checkPrompt === 'consent'}
              aria-describedby={checkPrompt === 'consent' ? 'portal-sign-check-prompt' : undefined}
              onChange={(e) => {
                setConsent(e.target.checked)
                if (e.target.checked) setCheckPrompt((current) => current === 'consent' ? null : current)
              }}
            />
            <span style={{ fontSize: 14 }}>{SIGNING_CONSENT.wording}</span>
          </label>
          {checkPrompt ? (
            <p id="portal-sign-check-prompt" className="error" role="alert">
              {checkPrompt === 'review'
                ? 'Tick the box to confirm you have reviewed the answers before signing.'
                : 'Tick the box to confirm you agree to sign electronically.'}
            </p>
          ) : null}

          <div className="row" style={{ gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
            <button type="button" className="btn primary" disabled={busy || Boolean(nextField)} onClick={() => void submit()}>
              {busy ? 'Submitting…' : formEditable ? 'Sign and hand off answers' : 'Submit signature'}
            </button>
            {!declineOpen ? (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => {
                  setDeclineOpen(true)
                  window.requestAnimationFrame(() => declineReasonRef.current?.focus())
                }}
              >
                Decline to sign
              </button>
            ) : null}
          </div>
          {declineOpen ? (
            <div className="stack" style={{ gap: 8 }}>
              <label className="field">
                <span>Reason for declining</span>
                <input
                  ref={declineReasonRef}
                  placeholder="Optional"
                  value={declineReason}
                  onChange={(e) => setDeclineReason(e.target.value)}
                />
              </label>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn" disabled={busy} onClick={() => void decline()}>
                  Confirm decline
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => setDeclineOpen(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : null}
        </section>
      ) : (
        <div className="muted">
          {previewMode
            ? 'Staff preview - signing is disabled.'
            : missingPlacement
              ? null
              : waitingForFormFiller
                ? `${signing.form_locked_by_name || 'Another recipient'} is completing the form. You can review and sign once they finish.`
                : signing.status === 'pending'
                  ? 'Waiting for another signer to finish before you can sign.'
                  : `Status: ${signing.status}`}
        </div>
      )}
    </div>
  )
}
