import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { apiFetch, apiUrl } from './api'
import {
  CANARY_SIGN_SIGNER_PALETTE,
  CanarySignPdfDocument,
  defaultFieldSize,
  fieldTypeLabel,
  type CanarySignPdfDocumentHandle,
} from './CanarySignPdfDocument'
import { KeyboardFieldPosition } from './CanarySignStaffPlacement'
import { clampFieldPosition, STAFF_FIELD_TYPES, type FieldPosition, type StaffFieldType, type StaffPlacedField } from './canarySignStaffFields'
import { parsePortalEmailConflict, portalEmailConflictStaffMessage } from './portalEmailConflict'
import type { CanarySignAcroFormFieldOut, CanarySignSigningRequestOut, CaseContactOut } from './types'
import './SendCanarySignModal.css'

export type SendCanarySignModalProps = {
  token: string
  caseId: string
  fileId: string
  fileName: string
  caseContacts: CaseContactOut[]
  existing?: CanarySignSigningRequestOut | null
  amendFromId?: string | null
  open: boolean
  onClose: () => void
  onSent?: (request: CanarySignSigningRequestOut) => void
}

type Signer = { key: string; caseContactId: string | null; previousContactId?: string | null }
type CheckState = 'loading' | 'ready' | 'failed'
const newSigner = (): Signer => ({ key: crypto.randomUUID(), caseContactId: null })
const isSigningField = (field: StaffPlacedField) =>
  field.field_type === 'signature' || field.field_type === 'initials'
const conversionMessage = 'Could not prepare this document for signing. Retry the preview, or use a PDF copy. For an Office document, check that ONLYOFFICE is available.'
const formCheckMessage = 'Could not check the PDF for fillable form fields. Retry the preview and form check.'
const isSnapshotFailure = (message: string) =>
  /could not convert this document|this PDF could not be prepared|onlyoffice|pikepdf|httpx|traceback|ConvertService|\.ashx|PdfError|FileNotFoundError/i.test(message)
const messageFrom = (error: unknown) =>
  typeof error === 'object' && error && 'message' in error && typeof error.message === 'string' ? error.message.trim() : ''
const formFingerprint = (rows: CanarySignAcroFormFieldOut[]) =>
  JSON.stringify(rows.map((field) => JSON.stringify([
    field.name, field.label, field.field_type, field.required, field.page,
    field.x_pct, field.y_pct, field.w_pct, field.h_pct, field.options, field.export_value, field.current_value, field.multiline,
  ])).sort())

export function SendCanarySignModal(props: SendCanarySignModalProps) {
  if (!props.open) return null
  return <CanarySignStaffEditor key={JSON.stringify([props.caseId, props.fileId, props.amendFromId, props.token])} {...props} />
}

function CanarySignStaffEditor({
  token, caseId, fileId, fileName, caseContacts, existing, amendFromId, onClose, onSent,
}: SendCanarySignModalProps) {
  const [subject, setSubject] = useState(fileName)
  const [orderMode, setOrderMode] = useState<'parallel' | 'sequential'>('parallel')
  const [expiresInDays, setExpiresInDays] = useState(14)
  const [signers, setSigners] = useState(() => [newSigner()])
  const [fields, setFields] = useState<StaffPlacedField[]>([])
  const [activeKey, setActiveKey] = useState('')
  const [placeType, setPlaceType] = useState<StaffFieldType>('signature')
  const [selectedFieldKey, setSelectedFieldKey] = useState('')
  const [sendPhase, setSendPhase] = useState<'checking' | 'sending' | null>(null)
  const [sendError, setSendError] = useState('')
  const [sent, setSent] = useState(false)
  const [draftState, setDraftState] = useState<CheckState>(amendFromId ? 'loading' : 'ready')
  const [amendAttempt, setAmendAttempt] = useState(0)
  const [initialRequest] = useState(existing)

  const [previewAttempt, setPreviewAttempt] = useState(0)
  const [previewError, setPreviewError] = useState('')
  const [formState, setFormState] = useState<CheckState>('loading')
  const [formError, setFormError] = useState('')
  const [fillableFields, setFillableFields] = useState<CanarySignAcroFormFieldOut[]>([])
  const [retainFillableForm, setRetainFillableForm] = useState<boolean | null>(null)
  const lastFormFingerprint = useRef<string | null>(null)
  const [pdfPage, setPdfPage] = useState({ visible: 1, count: 0 })
  const pdfDocRef = useRef<CanarySignPdfDocumentHandle | null>(null)
  const sendController = useRef<AbortController | null>(null)
  const dialogTitle = useRef<HTMLHeadingElement | null>(null)
  const pdfHeading = useRef<HTMLHeadingElement | null>(null)
  const pdfErrorHeading = useRef<HTMLDivElement | null>(null)
  const focusPreviewError = useRef(false)
  const titleId = useId()
  const validationId = useId()
  const documentStatusId = useId()
  const path = `/cases/${caseId}/canary-sign`
  const formFieldsPath = `${path}/files/${fileId}/form-fields`
  const previewPdfUrl = apiUrl(`${path}/files/${fileId}/preview-pdf`)

  const eligibleContacts = useMemo(() => caseContacts.flatMap((contact) => {
    const email = contact.email?.trim()
    return contact.contact_id && email ? [{ id: contact.id, name: contact.name, email, contactId: contact.contact_id }] : []
  }), [caseContacts])

  useEffect(() => {
    const trigger = document.activeElement
    dialogTitle.current?.focus()
    return () => {
      sendController.current?.abort()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
    }
  }, [])

  useEffect(() => {
    if (!amendFromId) return
    const controller = new AbortController()
    const completeDraft = (request: CanarySignSigningRequestOut | null | undefined) =>
      request?.id === amendFromId && request.source_file_id === fileId && request.status === 'pending' &&
      !!request.recipients?.length && Array.isArray(request.fields) ? request : null
    void (async () => {
      let request: CanarySignSigningRequestOut | null
      try {
        const rows = await apiFetch<CanarySignSigningRequestOut[]>(`${path}/requests`, { token, signal: controller.signal })
        request = completeDraft(rows.find((row) => row.id === amendFromId))
      } catch {
        request = completeDraft(initialRequest)
      }
      if (controller.signal.aborted) return
      if (!request) {
        setDraftState('failed')
        return
      }
      const previousSigners = [...(request.recipients ?? [])]
      if (request.order_mode === 'sequential') previousSigners.sort((a, b) => a.routing_order - b.routing_order)
      const nextSigners = previousSigners.map((signer) => ({
        key: signer.id, caseContactId: signer.case_contact_id ?? null, previousContactId: signer.contact_id,
      }))
      const signerKeys = new Set(nextSigners.map((signer) => signer.key))
      if (request.subject) setSubject(request.subject)
      setOrderMode(request.order_mode === 'sequential' ? 'sequential' : 'parallel')
      setSigners(nextSigners)
      setActiveKey(nextSigners[0].key)
      setFields([...(request.fields ?? [])].sort((a, b) => a.sort_order - b.sort_order).flatMap((field) => {
        const type = STAFF_FIELD_TYPES.find(([value]) => value === field.field_type)?.[0]
        if (!type || !signerKeys.has(field.recipient_id) || field.page == null) return []
        const size = defaultFieldSize(type)
        return [{
          key: field.id, field_type: type, recipientKey: field.recipient_id,
          label: field.label || fieldTypeLabel(type), required: field.required !== false,
          ...clampFieldPosition({
            page: field.page, x_pct: field.x_pct ?? 10, y_pct: field.y_pct ?? 80,
            w_pct: field.w_pct && field.w_pct <= 100 ? field.w_pct : size.w_pct,
            h_pct: field.h_pct && field.h_pct <= 100 ? field.h_pct : size.h_pct,
          }),
        }]
      }))
      if (request.has_fillable_form) setRetainFillableForm(true)
      setDraftState('ready')
    })()
    return () => controller.abort()
  }, [amendFromId, fileId, initialRequest, path, token, amendAttempt])

  useEffect(() => {
    const controller = new AbortController()
    void apiFetch<CanarySignAcroFormFieldOut[]>(formFieldsPath, { token, signal: controller.signal })
      .then((rows) => {
        if (controller.signal.aborted) return
        if (!Array.isArray(rows)) throw new Error(formCheckMessage)
        recordForms(rows)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setFormState('failed')
        setFormError(isSnapshotFailure(messageFrom(error)) ? conversionMessage : formCheckMessage)
      })
    return () => controller.abort()
  }, [formFieldsPath, token, previewAttempt])

  function recordForms(rows: CanarySignAcroFormFieldOut[]) {
    const fingerprint = formFingerprint(rows)
    if (lastFormFingerprint.current !== null && lastFormFingerprint.current !== fingerprint) {
      setRetainFillableForm(null)
      setSendError('The PDF’s fillable fields changed. Review the document and its form options before sending again.')
    }
    lastFormFingerprint.current = fingerprint
    setFillableFields(rows)
    setFormState('ready')
  }

  const documentError = previewError || formError
  useEffect(() => {
    if (documentError && focusPreviewError.current) {
      focusPreviewError.current = false
      pdfErrorHeading.current?.focus()
    }
  }, [documentError])

  const busy = sendPhase !== null
  const editorDisabled = busy || sent || draftState !== 'ready'
  const previewReady = !previewError && pdfPage.count > 0
  const documentReady = previewReady && formState === 'ready'
  const positioningDisabled = editorDisabled || !previewReady
  const activeSigner = signers.find((signer) => signer.key === activeKey) ?? signers[0]
  const selectedField = fields.find((field) => field.key === selectedFieldKey)
  const signerInfo = signers.map((signer, index) => {
    const contact = eligibleContacts.find((entry) => signer.caseContactId
      ? entry.id === signer.caseContactId
      : entry.contactId === signer.previousContactId)
    return {
      ...signer, contact, name: contact?.name.trim() || `Signer ${index + 1}`,
      palette: CANARY_SIGN_SIGNER_PALETTE[index % CANARY_SIGN_SIGNER_PALETTE.length],
      hasRequiredField: fields.some((field) => field.recipientKey === signer.key && isSigningField(field) &&
        (!previewReady || field.page <= pdfPage.count)),
    }
  })
  const bySignerKey = new Map(signerInfo.map((signer, index) => [signer.key, { ...signer, routingOrder: index + 1 }]))
  const recipientSpecs = signerInfo.flatMap(({ contact }, index) => contact?.name.trim() ? [{
    name: contact.name.trim(), email: contact.email, contact_id: contact.contactId,
    case_contact_id: contact.id, routing_order: index + 1,
  }] : [])
  const distinctContacts = new Set(recipientSpecs.map((contact) => contact.contact_id))
  const showOrder = signers.length > 1
  const sequential = showOrder && orderMode === 'sequential'
  const validation = eligibleContacts.length === 0
    ? 'Add an email to a linked matter contact before sending.'
    : recipientSpecs.length !== signerInfo.length
      ? 'Select a matter contact with a name and email for every signer.'
      : recipientSpecs.length !== distinctContacts.size
        ? 'Select a different matter contact for each signer.'
        : fields.some((field) => field.page < 1 || field.page > pdfPage.count)
          ? 'Move or remove fields that are outside the current PDF pages.'
          : signerInfo.some((signer) => !signer.hasRequiredField)
            ? 'Place a signature or initials field for each signer.'
            : fillableFields.length > 0 && retainFillableForm === null
              ? 'Choose whether to keep or remove the PDF’s fillable fields.'
              : ''

  function retryDocument() {
    pdfHeading.current?.focus()
    setPreviewError('')
    setFormError('')
    setFormState('loading')
    setPdfPage({ visible: 1, count: 0 })
    setPreviewAttempt((attempt) => attempt + 1)
  }

  function selectSigner(key: string) {
    setActiveKey(key)
    setSelectedFieldKey('')
  }

  function selectField(key: string) {
    const field = fields.find((entry) => entry.key === key)
    if (field) setActiveKey(field.recipientKey)
    setSelectedFieldKey(key)
  }

  function updateField(key: string, position: FieldPosition) {
    setFields((rows) => rows.map((field) => field.key === key ? { ...field, ...clampFieldPosition(position) } : field))
  }

  function addField(position: FieldPosition) {
    if (positioningDisabled || !activeSigner || fields.length >= 200) return
    const key = crypto.randomUUID()
    setFields((rows) => [...rows, {
      key, recipientKey: activeSigner.key, field_type: placeType, label: fieldTypeLabel(placeType),
      required: true, ...clampFieldPosition(position),
    }])
    setSelectedFieldKey(key)
  }

  async function send() {
    if (editorDisabled || !documentReady || validation || sendController.current) return
    const controller = new AbortController()
    sendController.current = controller
    setSendError('')
    setSendPhase('checking')
    let rows: CanarySignAcroFormFieldOut[]
    try {
      rows = await apiFetch<CanarySignAcroFormFieldOut[]>(formFieldsPath, { token, signal: controller.signal })
      if (!Array.isArray(rows)) throw new Error(formCheckMessage)
    } catch (error) {
      if (!controller.signal.aborted) {
        focusPreviewError.current = true
        setFormError(isSnapshotFailure(messageFrom(error)) ? conversionMessage : formCheckMessage)
        setFormState('failed')
        setSendPhase(null)
      }
      sendController.current = null
      return
    }
    if (controller.signal.aborted) return
    if (formFingerprint(rows) !== lastFormFingerprint.current) {
      recordForms(rows)
      setSendPhase(null)
      sendController.current = null
      retryDocument()
      return
    }

    setSendPhase('sending')
    const payload = {
      source_file_id: fileId,
      subject: subject.trim() || fileName,
      order_mode: sequential ? 'sequential' : 'parallel',
      expires_in_days: expiresInDays,
      recipients: recipientSpecs,
      retain_fillable_form: rows.length ? retainFillableForm : null,
      fields: fields.map(({ key: _key, recipientKey, ...field }, index) => ({
        ...field, routing_order: bySignerKey.get(recipientKey)!.routingOrder,
        sort_order: index, placement_mode: 'fixed' as const,
      })),
    }
    let request: CanarySignSigningRequestOut
    try {
      request = await apiFetch<CanarySignSigningRequestOut>(amendFromId ? `${path}/requests/${amendFromId}/amend` : `${path}/send`, {
        token, method: 'POST', json: payload, signal: controller.signal,
      })
    } catch (error) {
      if (controller.signal.aborted) return
      const conflict = parsePortalEmailConflict(error)
      const message = messageFrom(error)
      if (!conflict && isSnapshotFailure(message)) {
        focusPreviewError.current = true
        setPreviewError(conversionMessage)
      } else if (!conflict && /this PDF has fillable form fields/i.test(message)) {
        setRetainFillableForm(null)
        setSendError('This PDF now has fillable fields. Review the refreshed preview and choose how to handle them.')
        retryDocument()
      } else {
        setSendError(conflict ? portalEmailConflictStaffMessage(conflict, 'delivery') : message || 'Could not send for signature. Try again.')
      }
      return
    } finally {
      sendController.current = null
      if (!controller.signal.aborted) setSendPhase(null)
    }
    if (!controller.signal.aborted) {
      setSent(true)
      onSent?.(request)
    }
  }

  const title = `${amendFromId ? 'Amend & re-send' : 'Send for signature'} - ${fileName}`
  const overlays = fields.map((field) => {
    const signer = bySignerKey.get(field.recipientKey)
    return {
      id: field.key, page: field.page, x_pct: field.x_pct, y_pct: field.y_pct,
      w_pct: field.w_pct, h_pct: field.h_pct,
      label: `${signer?.name} · ${field.label}`, color: signer?.palette.border, fill: signer?.palette.fill,
      selected: selectedField?.key === field.key, textStyle: 'plain' as const,
    }
  })

  return createPortal(
    <div
      className="modalOverlay emlPreviewOverlay"
      role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy}
      onClick={busy ? undefined : onClose}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) {
          event.stopPropagation()
          onClose()
        }
        if (event.key === 'Tab') {
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), select:not(:disabled), summary',
          )).filter((control) => control.getClientRects().length > 0)
          const first = controls[0]
          const last = controls[controls.length - 1]
          if (event.shiftKey ? event.target === first || event.target === dialogTitle.current : event.target === last) {
            event.preventDefault()
            const destination = event.shiftKey ? last : first
            destination?.focus()
          }
        }
      }}
    >
      <div className="modal card modal--scrollBody canarySignStaff" onClick={(event) => event.stopPropagation()}>
        <div className="paneHead canarySignStaff__head">
          <div>
            <h2 id={titleId} ref={dialogTitle} tabIndex={-1}>{title}</h2>
            <div className="muted">Canary Sign</div>
          </div>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Close</button>
        </div>
        <div className="stack modalBodyScroll canarySignStaff__body">
          <p className="muted">Invitations open only this signing request. No portal login is created or enabled.</p>
          <div className="canarySignStaff__settings">
            <label className="field canarySignStaff__subject">
              <span>Subject</span>
              <input value={subject} maxLength={500} onChange={(event) => setSubject(event.target.value)} disabled={editorDisabled} />
            </label>
            {showOrder ? (
              <label className="field">
                <span>Signing order</span>
                <select value={orderMode} onChange={(event) => setOrderMode(event.target.value === 'sequential' ? 'sequential' : 'parallel')} disabled={editorDisabled}>
                  <option value="parallel">Any order</option>
                  <option value="sequential">One signer at a time</option>
                </select>
              </label>
            ) : null}
            <label className="field">
              <span>Expires (days)</span>
              <input type="number" min={1} max={365} value={expiresInDays} disabled={editorDisabled}
                onChange={(event) => setExpiresInDays(Math.max(1, Math.min(365, Math.floor(Number(event.target.value)) || 14)))} />
            </label>
          </div>

          <section aria-label="Signers" className="stack canarySignStaff__signers">
            <div className="canarySignStaff__sectionHead">
              <strong>Signers</strong>
              <button type="button" className="btn" disabled={editorDisabled || signers.length >= 20} onClick={() => {
                const signer = newSigner()
                setSigners((rows) => [...rows, signer])
                selectSigner(signer.key)
              }}>Add signer</button>
            </div>
            <p className="muted">Only linked matter contacts with an email can sign. If a contact is missing or their email is wrong, update them in Matter Contacts, then reopen this editor.</p>
            {!eligibleContacts.length ? <p className="notice">No linked matter contacts have an email address.</p> : null}
            {signerInfo.map((signer, index) => (
              <div key={signer.key} className="canarySignStaff__signer" style={{ borderInlineStartColor: signer.palette.border }}>
                <label className="field canarySignStaff__contact">
                  <span>Matter contact <span className="muted">(signer {index + 1})</span></span>
                  <select
                    value={signer.contact?.id ?? ''} disabled={editorDisabled || eligibleContacts.length === 0}
                    onChange={(event) => setSigners((rows) => rows.map((row) =>
                      row.key === signer.key ? { ...row, caseContactId: event.target.value, previousContactId: null } : row))}
                  >
                    <option value="" disabled>Select a matter contact</option>
                    {eligibleContacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.name} ({contact.email})</option>)}
                  </select>
                </label>
                {signer.contact ? (
                  <label className="field canarySignStaff__email">
                    <span>E-mail</span>
                    <input type="email" value={signer.contact.email} readOnly />
                  </label>
                ) : null}
                {sequential ? (
                  <label className="field">
                    <span>Order</span>
                    <select
                      value={index} disabled={editorDisabled}
                      onChange={(event) => {
                        const nextIndex = Number(event.target.value)
                        setSigners((rows) => {
                          const current = rows.find((row) => row.key === signer.key)
                          if (!current) return rows
                          const ordered = rows.filter((row) => row.key !== signer.key)
                          ordered.splice(nextIndex, 0, current)
                          return ordered
                        })
                      }}
                    >
                      {signers.map((row, i) => <option key={row.key} value={i}>{i + 1}</option>)}
                    </select>
                  </label>
                ) : null}
                {showOrder ? (
                  <button type="button" className="btn" aria-label={`Remove ${signer.name}`} disabled={editorDisabled}
                    onClick={() => {
                      const remaining = signers.filter((row) => row.key !== signer.key)
                      setSigners(remaining)
                      setFields((rows) => rows.filter((field) => field.recipientKey !== signer.key))
                      if (activeSigner.key === signer.key) selectSigner(remaining[0].key)
                      if (remaining.length === 1) setOrderMode('parallel')
                    }}>Remove</button>
                ) : null}
              </div>
            ))}
          </section>

          {documentReady && fillableFields.length > 0 ? (
            <fieldset className="canarySignStaff__fillable">
              <legend>PDF fillable fields ({fillableFields.length})</legend>
              <label>
                <input type="radio" name={`${titleId}-fillable`} checked={retainFillableForm === true} disabled={editorDisabled}
                  onChange={() => { setRetainFillableForm(true); setSendError('') }} />
                <span><strong>Keep fillable fields</strong><br />
                  {signerInfo.length === 1
                    ? `${signerInfo[0].contact?.name || 'The signer'} fills in the form before signing.`
                    : sequential
                      ? `${signerInfo[0].contact?.name || 'The first signer'} fills in the form and hands off the answers when signing. The remaining signers review the answers before signing.`
                      : 'Any signer can start filling in the form. Once they start, only they can edit it. The others review the answers after handoff.'}
                </span>
              </label>
              <label>
                <input type="radio" name={`${titleId}-fillable`} checked={retainFillableForm === false} disabled={editorDisabled}
                  onChange={() => { setRetainFillableForm(false); setSendError('') }} />
                <span><strong>Remove fillable fields</strong><br />Recipients complete only the Canary Sign fields placed on the document.</span>
              </label>
            </fieldset>
          ) : null}

          <section aria-label="PDF field placement">
            <h3 ref={pdfHeading} tabIndex={-1}>Place fields on the document</h3>
            <p className="muted">Choose a signer and field type, then click the PDF to place it. Drag a field to move it or use its corner to resize it.</p>
            <div className="canarySignStaff__layout">
              <aside className="canarySignStaff__tools" aria-label="Signing field tools">
                <label className="field">
                  <span>Place fields for</span>
                  <select value={activeSigner.key} disabled={editorDisabled} onChange={(event) => selectSigner(event.target.value)}>
                    {signerInfo.map((signer, index) => <option value={signer.key} key={signer.key}>Signer {index + 1}{signer.contact ? ` - ${signer.name}` : ''}</option>)}
                  </select>
                </label>
                <div>
                  <strong>Required before sending</strong>
                  <ul className="canarySignStaff__checklist">
                    {signerInfo.map((signer) => (
                      <li key={signer.key}>
                        <span className="canarySignStaff__swatch" style={{ backgroundColor: signer.palette.border }} aria-hidden="true" />
                        <span>{signer.name}: {signer.hasRequiredField ? 'signature or initials placed' : 'needs a signature or initials field'}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <label className="field">
                  <span>Field type</span>
                  <select value={placeType} disabled={editorDisabled} onChange={(event) => {
                    setPlaceType(event.target.value as StaffFieldType)
                    setSelectedFieldKey('')
                  }}>
                    {STAFF_FIELD_TYPES.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
                  </select>
                </label>
                {fields.length > 0 ? (
                  <div className="stack">
                    <label className="field">
                      <span>Placed field</span>
                      <select value={selectedFieldKey} disabled={editorDisabled} onChange={(event) => {
                        selectField(event.target.value)
                        const field = fields.find((entry) => entry.key === event.target.value)
                        if (field) pdfDocRef.current?.scrollToPage(field.page)
                      }}>
                        <option value="">None selected</option>
                        {overlays.map((field, index) => <option key={field.id} value={field.id}>{index + 1}. {field.label} (page {field.page})</option>)}
                      </select>
                    </label>
                    {selectedField ? (
                      <button type="button" className="btn" disabled={editorDisabled} onClick={() => {
                        setFields((rows) => rows.filter((field) => field.key !== selectedField.key))
                        setSelectedFieldKey('')
                      }}>Remove field</button>
                    ) : null}
                  </div>
                ) : null}
                {fields.length >= 200 && !selectedField ? <p className="muted">Remove a field before adding another (maximum 200).</p> : null}
                {pdfPage.count > 1 ? (
                  <div className="canarySignStaff__pages">
                    <button type="button" className="btn btn--small" aria-label="Previous PDF page"
                      disabled={positioningDisabled || pdfPage.visible <= 1} onClick={() => pdfDocRef.current?.scrollToPage(pdfPage.visible - 1)}>←</button>
                    <span>Page {pdfPage.visible} of {pdfPage.count}</span>
                    <button type="button" className="btn btn--small" aria-label="Next PDF page"
                      disabled={positioningDisabled || pdfPage.visible >= pdfPage.count} onClick={() => pdfDocRef.current?.scrollToPage(pdfPage.visible + 1)}>→</button>
                  </div>
                ) : null}
                <details>
                  <summary>Position a field with the keyboard</summary>
                  <KeyboardFieldPosition
                    field={selectedField} fieldType={placeType} visiblePage={pdfPage.visible} pageCount={pdfPage.count}
                    disabled={positioningDisabled || (!selectedField && fields.length >= 200)}
                    onPosition={(position) => {
                      if (selectedField) updateField(selectedField.key, position)
                      else addField(position)
                      if (position.page !== pdfPage.visible) pdfDocRef.current?.scrollToPage(position.page)
                    }}
                  />
                </details>
              </aside>
              <div className="canarySignStaff__pdf">
                {documentError ? (
                  <div className="error canarySignStaff__pdfError" ref={pdfErrorHeading} tabIndex={-1} role="alert" id={documentStatusId}>
                    <p>{documentError}</p>
                    <button type="button" className="btn" disabled={busy} onClick={retryDocument}>Retry preview and form check</button>
                  </div>
                ) : (
                  <p className="muted" role="status" id={documentStatusId} hidden={documentReady}>
                    {previewReady ? 'Checking for fillable form fields…' : 'The document preview must be ready before sending.'}
                  </p>
                )}
                {!previewError ? (
                  <CanarySignPdfDocument
                    key={previewAttempt} pdfUrl={previewPdfUrl} authToken={token} documentRef={pdfDocRef}
                    onVisiblePageChange={(visible, count) => setPdfPage({ visible, count })}
                    onError={(message) => setPreviewError(isSnapshotFailure(message) ? conversionMessage : message || conversionMessage)}
                    overlays={overlays}
                    placing={!positioningDisabled && !selectedField && fields.length < 200}
                    resizable={!positioningDisabled}
                    onPageClick={positioningDisabled ? undefined : (position) => {
                      if (selectedField) setSelectedFieldKey('')
                      else addField({ ...position, ...defaultFieldSize(placeType) })
                    }}
                    onOverlayClick={positioningDisabled ? undefined : selectField}
                    onOverlayMove={positioningDisabled ? undefined : (key, position) => {
                      const field = fields.find((entry) => entry.key === key)
                      if (field) updateField(key, { ...field, ...position })
                    }}
                    onOverlayResize={positioningDisabled ? undefined : updateField}
                  />
                ) : null}
              </div>
            </div>
          </section>
        </div>
        <footer className="canarySignStaff__footer">
          <div className="canarySignStaff__validation" id={validationId}>
            {sent ? <p role="status">{amendFromId ? 'Amended signing request queued.' : 'Signing invitations queued.'}</p> : null}
            {draftState === 'loading' ? <p role="status">Loading the original signing request…</p> : null}
            {draftState === 'failed' ? (
              <>
                <p role="alert">Could not load the active signing request. Retry, or close and refresh the matter.</p>
                <button type="button" className="btn btn--small" onClick={() => {
                  setDraftState('loading')
                  setAmendAttempt((attempt) => attempt + 1)
                }}>Retry loading request</button>
              </>
            ) : null}
            {sendError && !documentError ? <p className="error" role="alert">{sendError}</p> : null}
            {!sent && !busy && draftState === 'ready' && documentReady && validation && !sendError ? <p className="muted">{validation}</p> : null}
          </div>
          <div className="canarySignStaff__footerActions">
            <button type="button" className="btn" disabled={busy} onClick={onClose}>{sent ? 'Done' : 'Cancel'}</button>
            <button type="button" className="btn primary" disabled={editorDisabled || !documentReady || !!validation}
              aria-describedby={documentReady ? validationId : documentStatusId} onClick={() => void send()}>
              {sendPhase === 'checking' ? 'Checking PDF…' : sendPhase === 'sending' ? 'Sending…' : amendFromId ? 'Amend & send' : 'Send for signature'}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
