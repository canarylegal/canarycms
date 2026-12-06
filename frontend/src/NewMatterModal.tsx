import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { apiFetch, type ApiError } from './api'
import {
  CONTACT_PERSON_TITLE_OPTIONS,
  contactFieldsModelToPayload,
  emptyContactFormFields,
  type ContactFormFieldsModel,
  type GlobalContactCreatePayload,
} from './GlobalContactCreateForm'
import { ContactSearchPicker } from './ContactSearchPicker'
import { fetchContactSearch } from './apiSearch'
import { CASE_SOURCE_CUSTOM, resolveCaseSourcePayload, useCaseSources } from './CaseSourceField'
import { PropertyDetailsForm } from './case/PropertyDetailsForm'
import { blankPropertyPayload, buildNewMatterDescription, subTypeHasPropertyMenu } from './case/propertyMatterHelpers'
import { AddSupportField } from './MatterSupport'
import { requestKey } from './requestKey'
import { useDebouncedValue } from './useDebouncedValue'
import type { CaseOut, CasePropertyPayload, ContactOut, MatterHeadTypeOut, UserSummary } from './types'
import './NewMatterModal.css'

type WizardStep = 'details' | 'property' | 'description' | 'contacts' | 'review'
type MatterStatus = 'open' | 'quote'
type PendingClient = { contact_id: string; name: string; email?: string | null; phone?: string | null }
  | { draft_id: string; new_contact: GlobalContactCreatePayload }
type CreationRequest = {
  creation_key: string
  matter_description: string
  status: MatterStatus
  matter_sub_type_id: string
  fee_earner_user_id: string
  support_user_ids: string[]
  portal_enabled: boolean
  source_id?: string
  source_name?: string
  clients: Array<{ contact_id: string } | { new_contact: GlobalContactCreatePayload }>
  property_details: CasePropertyPayload | null
}
type CreationAttempt = {
  request: CreationRequest
  headId: string
  sourceId: string
  customSource: string
  clients: PendingClient[]
}

// Keep only a submitted, unconfirmed request, scoped to this user and browser tab.
// The exact payload must be replayed, even if the modal or page has been reopened.
const memoryAttempts = new Map<string, CreationAttempt>()
const attemptStorageKey = (userId: string) => `canary.matter-creation.${userId}`

function readAttempt(userId: string): CreationAttempt | null {
  if (!userId) return null
  const cached = memoryAttempts.get(userId)
  if (cached) return cached
  try {
    const saved = JSON.parse(sessionStorage.getItem(attemptStorageKey(userId)) ?? 'null') as CreationAttempt | null
    return saved?.request?.creation_key && Array.isArray(saved.clients) ? saved : null
  } catch {
    return null
  }
}

function saveAttempt(userId: string, attempt: CreationAttempt | null) {
  if (!userId) return
  if (attempt) memoryAttempts.set(userId, attempt)
  else memoryAttempts.delete(userId)
  try {
    if (attempt) sessionStorage.setItem(attemptStorageKey(userId), JSON.stringify(attempt))
    else sessionStorage.removeItem(attemptStorageKey(userId))
  } catch {
    // The modal and in-memory attempt still support safe retries.
  }
}

function tidyProperty(property: CasePropertyPayload): CasePropertyPayload | null {
  const uk = Object.fromEntries(Object.entries(property.uk).flatMap(([key, value]) => {
    const trimmed = value?.trim()
    return trimmed ? [[key, trimmed]] : []
  }))
  const freeLines = Array.from({ length: 6 }, (_, index) => property.free_lines[index]?.trim() ?? '')
  const titleNumbers = property.title_numbers.map((value) => value.trim()).filter(Boolean)
  const address = property.is_non_postal ? freeLines.some(Boolean) : Object.keys(uk).length > 0
  if (!address && !titleNumbers.length && !property.tenure && !property.charge_date) return null
  return {
    ...property,
    uk: property.is_non_postal ? {} : uk,
    free_lines: property.is_non_postal ? freeLines : blankPropertyPayload().free_lines,
    title_numbers: titleNumbers,
  }
}

function clientDisplay(client: PendingClient) {
  return 'new_contact' in client ? client.new_contact : client
}

function contactFields(contact: GlobalContactCreatePayload): ContactFormFieldsModel {
  return {
    type: contact.type,
    title: contact.title ?? '',
    firstName: contact.first_name ?? '',
    middleName: contact.middle_name ?? '',
    lastName: contact.last_name ?? '',
    companyName: contact.company_name ?? '',
    tradingName: contact.trading_name ?? '',
    email: contact.email ?? '',
    phone: contact.phone ?? '',
    addressLine1: contact.address_line1 ?? '',
    addressLine2: contact.address_line2 ?? '',
    city: contact.city ?? '',
    county: contact.county ?? '',
    postcode: contact.postcode ?? '',
    country: contact.country ?? '',
  }
}

function emailIssue(error: ApiError): { index: number; message: string } | null {
  const body = error.body as { detail?: Array<{ loc?: unknown[]; msg?: string }> } | undefined
  if (!Array.isArray(body?.detail)) return null
  for (const { loc, msg } of body.detail) {
    if (loc?.[1] === 'clients' && typeof loc[2] === 'number' && loc[3] === 'new_contact' && loc[4] === 'email') {
      return { index: loc[2], message: msg || 'Enter a valid email address.' }
    }
  }
  return null
}

export function NewMatterModal({
  token,
  currentUserId,
  onClose,
  onCreated,
  defaultStatus = 'open',
}: {
  token: string
  currentUserId: string
  onClose: () => void
  onCreated: (created?: CaseOut) => void
  defaultStatus?: MatterStatus
}) {
  const [restored] = useState(() => readAttempt(currentUserId))
  const [attempt, setAttempt] = useState(restored)
  const [step, setStep] = useState<WizardStep>(restored ? 'review' : 'details')
  const [returnToReview, setReturnToReview] = useState(false)
  const [headId, setHeadId] = useState(restored?.headId ?? '')
  const [subId, setSubId] = useState(restored?.request.matter_sub_type_id ?? '')
  const [sourceId, setSourceId] = useState(restored?.sourceId ?? '')
  const [customSource, setCustomSource] = useState(restored?.customSource ?? '')
  const [feeEarner, setFeeEarner] = useState(restored?.request.fee_earner_user_id ?? currentUserId)
  const [status, setStatus] = useState(restored?.request.status ?? defaultStatus)
  const [portal, setPortal] = useState(restored?.request.portal_enabled ?? false)
  const [portalAvailable, setPortalAvailable] = useState(true)
  const [property, setProperty] = useState(restored?.request.property_details ?? blankPropertyPayload())
  const [manualDescription, setManualDescription] = useState<string | null>(restored?.request.matter_description ?? null)
  const [clients, setClients] = useState<PendingClient[]>(restored?.clients ?? [])
  const [contactFormOpen, setContactFormOpen] = useState(false)
  const [contactDraft, setContactDraft] = useState(emptyContactFormFields)
  const [editedContactId, setEditedContactId] = useState<string | null>(null)
  const [contactEmailError, setContactEmailError] = useState<string | null>(null)
  const [contactMatchResult, setContactMatchResult] = useState<{ key: string; rows: ContactOut[] } | null>(null)
  const [users, setUsers] = useState<UserSummary[]>([])
  const [staff, setStaff] = useState<UserSummary[]>([])
  const [supportIds, setSupportIds] = useState<string[]>(restored?.request.support_user_ids ?? [])
  const restoredTeam = useRef(Boolean(restored?.request.support_user_ids))
  const [matterTypes, setMatterTypes] = useState<MatterHeadTypeOut[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submitting = useRef(false)
  const creationKey = useRef(restored?.request.creation_key)
  const scrollBody = useRef<HTMLDivElement>(null)
  const stepHeading = useRef<HTMLHeadingElement>(null)
  const titleId = useId()
  const emailErrorId = useId()
  const contactFormId = useId()
  const sources = useCaseSources(token)

  const head = matterTypes.find((type) => type.id === headId)
  const sub = head?.sub_types.find((type) => type.id === subId)
  const hasProperty = subTypeHasPropertyMenu(sub) || Boolean(attempt?.request.property_details)
  const propertyDetails = hasProperty ? tidyProperty(property) : null
  const prefix = sub?.prefix?.trim() ?? ''
  const suggestion = buildNewMatterDescription(prefix, propertyDetails)
  const description = manualDescription ?? (suggestion === prefix ? '' : suggestion)
  const trimmedDescription = description.trim()
  const descriptionError = !trimmedDescription
    || trimmedDescription.replace(/\s+/g, ' ').toLowerCase() === prefix.replace(/\s+/g, ' ').toLowerCase()
    ? 'Enter a meaningful description, such as the property address or the client’s instruction.'
    : trimmedDescription.length > 300 ? 'Shorten the matter description to 300 characters or fewer.' : null
  const steps: { id: WizardStep; label: string }[] = [
    { id: 'details', label: 'Details' },
    ...(hasProperty ? [{ id: 'property' as const, label: 'Property' }] : []),
    { id: 'description', label: 'Description' },
    { id: 'contacts', label: 'Contacts' },
    { id: 'review', label: 'Review' },
  ]
  const stepIndex = steps.findIndex(({ id }) => id === step)
  const createLabel = status === 'quote' ? 'Create quote' : 'Create matter'
  const portalOn = attempt?.request.portal_enabled ?? (portalAvailable && portal)
  const matchDraft = contactFormOpen && step === 'contacts' ? contactFieldsModelToPayload(contactDraft) : null
  const matchName = matchDraft?.name ?? ''
  const matchEmail = matchDraft?.email ?? ''
  const matchKey = JSON.stringify([matchName, matchEmail, contactDraft.type])
  const debouncedMatch = useDebouncedValue(matchKey, 300)
  const contactMatches = contactMatchResult?.key === matchKey ? contactMatchResult.rows : []

  useEffect(() => {
    const [name, email, type] = JSON.parse(debouncedMatch) as [string, string, ContactOut['type']]
    const queries = [...new Set([name.length >= 3 ? name : '', email.includes('@') ? email : ''].filter(Boolean))]
    if (!queries.length || !token) return
    let active = true
    void Promise.all(queries.map((q) => fetchContactSearch(token, { q, type, limit: 6 }).catch(() => [])))
      .then((results) => {
        if (!active) return
        const normalize = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase()
        const matches = results.flat().filter((row) =>
          (name && normalize(row.name) === normalize(name))
          || (email && row.email && normalize(row.email) === normalize(email)))
        setContactMatchResult({ key: debouncedMatch, rows: [...new Map(matches.map((row) => [row.id, row])).values()] })
      })
    return () => { active = false }
  }, [debouncedMatch, token])

  useEffect(() => {
    let active = true
    void apiFetch<UserSummary[]>('/users', { token }).then((data) => {
      if (!active) return
      const people = data.filter((user) => user.is_active)
      setStaff(people)
      const earners = people.filter((user) => user.can_be_fee_earner !== false)
      setUsers(earners)
      setFeeEarner((previous) => {
        if (restored || earners.some((user) => user.id === previous)) return previous
        return earners.find((user) => user.id === currentUserId)?.id ?? earners[0]?.id ?? ''
      })
    }).catch(() => {})
    void apiFetch<MatterHeadTypeOut[]>('/matter-types', { token }).then((data) => {
      if (active) setMatterTypes(data)
    }).catch(() => {})
    void apiFetch<{ client_portal_enabled?: boolean }>('/firm-capabilities', { token }).then((caps) => {
      if (active) setPortalAvailable(caps.client_portal_enabled !== false)
    }).catch(() => {})
    return () => { active = false }
  }, [token, currentUserId, restored])

  useEffect(() => {
    if (!token) return
    if (!feeEarner) {
      setSupportIds([])
      return
    }
    if (restoredTeam.current) {
      restoredTeam.current = false
      return
    }
    let active = true
    void apiFetch<{ user_ids: string[] }>(`/users/${feeEarner}/team`, { token })
      .then((team) => {
        if (active) setSupportIds(team.user_ids.filter((id) => id !== feeEarner))
      })
      .catch(() => {
        if (active) setSupportIds([])
      })
    return () => { active = false }
  }, [feeEarner, token])

  useEffect(() => {
    if (scrollBody.current) scrollBody.current.scrollTop = 0
    stepHeading.current?.focus({ preventScroll: true })
  }, [step])

  function move(next: WizardStep) {
    setError(null)
    setStep(next)
  }

  function edit(next: WizardStep) {
    setReturnToReview(true)
    move(next)
  }

  function continueFrom(next: WizardStep) {
    move(returnToReview ? 'review' : next)
    setReturnToReview(false)
  }

  function validateDetails() {
    if (!headId) return 'Select a matter type.'
    if (!subId) return 'Select a sub-type.'
    if (!feeEarner) return 'Select a fee earner.'
    if (sourceId === CASE_SOURCE_CUSTOM && !customSource.trim()) return 'Enter a source name or choose No source.'
    return null
  }

  function advance() {
    if (step === 'details') {
      const invalid = validateDetails()
      if (invalid) setError(invalid)
      else continueFrom(hasProperty ? 'property' : 'description')
    } else if (step === 'property') {
      continueFrom('description')
    } else if (step === 'description') {
      if (descriptionError) setError(descriptionError)
      else continueFrom('contacts')
    } else if (step === 'contacts' && clients.length) {
      continueFrom('review')
    }
  }

  function back() {
    if (returnToReview) continueFrom('review')
    else if (stepIndex > 0) move(steps[stepIndex - 1].id)
  }

  function openClientDraft(client?: Extract<PendingClient, { new_contact: GlobalContactCreatePayload }>) {
    setContactDraft(client ? contactFields(client.new_contact) : emptyContactFormFields())
    setEditedContactId(client?.draft_id ?? null)
    setContactEmailError(null)
    setContactFormOpen(true)
  }

  function linkExistingClient(contact: ContactOut, replaceDraft = false) {
    setClients((previous) => {
      const clientsToKeep = replaceDraft && editedContactId
        ? previous.filter((client) => !('draft_id' in client && client.draft_id === editedContactId))
        : previous
      return clientsToKeep.some((client) => 'contact_id' in client && client.contact_id === contact.id)
        ? clientsToKeep
        : [...clientsToKeep, { contact_id: contact.id, name: contact.name, email: contact.email, phone: contact.phone }]
    })
    if (replaceDraft) {
      setContactFormOpen(false)
      setEditedContactId(null)
      setContactDraft(emptyContactFormFields())
      setContactEmailError(null)
    }
    setError(null)
  }

  function addContactDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const payload = contactFieldsModelToPayload(contactDraft)
    if (!payload || !canAddContactDraft) return
    if (payload.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) {
      setContactEmailError('Enter a valid email address, or leave it blank.')
      event.currentTarget.querySelector<HTMLInputElement>('[name="clientEmail"]')?.focus()
      return
    }
    const draft = { draft_id: editedContactId ?? requestKey(), new_contact: payload }
    setClients((previous) => editedContactId
      ? previous.map((client) => 'draft_id' in client && client.draft_id === editedContactId ? draft : client)
      : [...previous, draft])
    setContactFormOpen(false)
    setEditedContactId(null)
    setContactDraft(emptyContactFormFields())
    setError(null)
  }

  async function finish() {
    if (submitting.current) return
    if (!attempt) {
      const invalidDetails = validateDetails()
      if (invalidDetails) { edit('details'); setError(invalidDetails); return }
      if (descriptionError) { edit('description'); setError(descriptionError); return }
      if (!clients.length) { edit('contacts'); setError('Add at least one client.'); return }
    }

    const submission: CreationAttempt = attempt ?? {
      headId,
      sourceId,
      customSource,
      clients,
      request: {
        creation_key: (creationKey.current ??= requestKey()),
        matter_description: trimmedDescription,
        status,
        matter_sub_type_id: subId,
        fee_earner_user_id: feeEarner,
        support_user_ids: supportIds.filter((id) => id !== feeEarner),
        portal_enabled: portalOn,
        ...resolveCaseSourcePayload(sources, sourceId, sourceId === CASE_SOURCE_CUSTOM ? customSource : ''),
        clients: clients.map((client) => 'contact_id' in client
          ? { contact_id: client.contact_id }
          : { new_contact: client.new_contact }),
        property_details: propertyDetails,
      },
    }
    submitting.current = true
    setBusy(true)
    setError(null)
    setAttempt(submission)
    saveAttempt(currentUserId, submission)
    let created: CaseOut
    try {
      created = await apiFetch<CaseOut>('/cases', { token, method: 'POST', json: submission.request })
      if (!created || typeof created.id !== 'string' || !created.id
        || typeof created.case_number !== 'string' || !created.case_number) {
        throw new Error('The server did not return a matter reference.')
      }
    } catch (caught) {
      const failure = caught as ApiError
      const body = failure.body
      if ((failure.status === 400 || failure.status === 422) && body && typeof body === 'object' && 'detail' in body) {
        saveAttempt(currentUserId, null)
        setAttempt(null)
        const invalidEmail = emailIssue(failure)
        const client = invalidEmail && submission.clients[invalidEmail.index]
        if (invalidEmail && client && 'new_contact' in client) {
          edit('contacts')
          openClientDraft(client)
          setContactEmailError(invalidEmail.message)
        } else {
          const detail = body.detail as { code?: string } | undefined
          if (detail?.code === 'matter_client_missing') edit('contacts')
          setError(failure.message || 'Check the matter details and try again.')
        }
      } else {
        setError(`${failure.message || 'Could not confirm creation.'} Retry to recover the same matter without creating a duplicate.`)
      }
      return
    } finally {
      submitting.current = false
      setBusy(false)
    }
    saveAttempt(currentUserId, null)
    setAttempt(null)
    onCreated(created)
  }

  const canAddContactDraft = contactDraft.type === 'person'
    ? Boolean(contactDraft.firstName.trim() || contactDraft.lastName.trim() || contactDraft.middleName.trim())
    : Boolean(contactDraft.tradingName.trim())
  const contactInput = (
    label: string, field: keyof Omit<ContactFormFieldsModel, 'type' | 'email'>, maxLength: number, type = 'text',
  ) => (
    <label key={field} className="field">
      <span>{label}</span>
      <input type={type} maxLength={maxLength} value={contactDraft[field]} onChange={(event) => {
        setContactDraft((previous) => ({ ...previous, [field]: event.target.value }))
      }} />
    </label>
  )
  const reviewEdit = (next: WizardStep, label: string) => !attempt && (
    <button className="btn" type="button" onClick={() => edit(next)} aria-label={`Edit ${label}`}>Edit</button>
  )

  return (
    <div className="modalOverlay" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="modal card modal--scrollBody newMatterModal">
        <div className="paneHead">
          <div>
            <h2 id={titleId}>{status === 'quote' ? 'New quote' : 'New matter'}</h2>
            <div className="muted">Reference is generated automatically.</div>
          </div>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Close</button>
        </div>
        <div ref={scrollBody} className="newMatterBody">
          <nav className="newMatterStepStrip" aria-label="Matter creation steps">
            {steps.map(({ id, label }, index) => (
              <span key={id} aria-current={id === step ? 'step' : undefined}
                className={`newMatterStep${id === step ? ' newMatterStep--current' : index < stepIndex ? ' newMatterStep--done' : ''}`}>
                <span className="newMatterStepNum" aria-hidden>{index + 1}</span>{label}
              </span>
            ))}
          </nav>
          <section className="newMatterStepContent stack">
            <h3 ref={stepHeading} tabIndex={-1}>{steps[stepIndex]?.label ?? 'Property'}</h3>
            {step === 'details' && <>
              <label className="field"><span>Matter type</span>
                <select value={headId} onChange={(event) => {
                  setHeadId(event.target.value)
                  setSubId('')
                  setProperty(blankPropertyPayload())
                  setPortal(false)
                }}>
                  <option value="">Select matter type</option>
                  {matterTypes.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
                </select>
              </label>
              <label className="field"><span>Sub-type</span>
                <select value={subId} disabled={!headId} onChange={(event) => {
                  const id = event.target.value
                  setSubId(id)
                  setProperty(blankPropertyPayload())
                  setPortal(Boolean(head?.sub_types.find((type) => type.id === id)?.portal_enabled_default))
                }}>
                  <option value="">Select sub-type</option>
                  {head?.sub_types.map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
                </select>
              </label>
              <label className="field"><span>Source (optional)</span>
                <select value={sourceId} onChange={(event) => setSourceId(event.target.value)}>
                  <option value="">No source</option>
                  {[...sources].sort((a, b) => a.name.localeCompare(b.name)).map((source) => (
                    <option key={source.id} value={source.id}>{source.name}</option>
                  ))}
                  <option value={CASE_SOURCE_CUSTOM}>Other (type below)…</option>
                </select>
              </label>
              {sourceId === CASE_SOURCE_CUSTOM && <label className="field"><span>Source name</span>
                <input value={customSource} maxLength={200} onChange={(event) => setCustomSource(event.target.value)} />
              </label>}
              <label className="field"><span>Fee earner</span>
                <select value={feeEarner} onChange={(event) => setFeeEarner(event.target.value)}>
                  <option value="">Select fee earner</option>
                  {users.map((user) => <option key={user.id} value={user.id}>{user.display_name} ({user.email})</option>)}
                </select>
              </label>
              <AddSupportField
                staff={staff}
                feeEarnerId={feeEarner}
                selected={supportIds}
                onChange={setSupportIds}
                disabled={busy}
              />
              <fieldset className="newMatterStatus"><legend>Status</legend>
                <label><input type="radio" name="new-matter-status" checked={status === 'open'} onChange={() => setStatus('open')} /> Active</label>
                <label><input type="radio" name="new-matter-status" checked={status === 'quote'} onChange={() => setStatus('quote')} /> Quote</label>
              </fieldset>
              {portalAvailable ? <label className="newMatterPortalChoice">
                <input type="checkbox" checked={portal} onChange={(event) => setPortal(event.target.checked)} />
                <span>Enable portal <span className="muted">Allow client folder sharing and portal notifications for this matter.</span></span>
              </label> : <p className="muted">Client portal is turned off for this firm.</p>}
            </>}
            {step === 'property' && <>
              <p className="muted">Optional. Add any details you have now, or complete them from the matter later.</p>
              <PropertyDetailsForm draft={property} onChange={setProperty} />
            </>}
            {step === 'description' && <label className="field">
              <span>Matter description</span>
              <input value={description} maxLength={300} onChange={(event) => setManualDescription(event.target.value)}
                placeholder={prefix ? `e.g. ${prefix} [address or details]` : 'Enter a short description'} />
            </label>}
            {step === 'contacts' && <>
              <p className="muted">Add at least one client. Search the contact directory first.</p>
              <ContactSearchPicker token={token}
                value={null}
                selectLabel="Link as client"
                onChange={(_id, contact) => { if (contact) linkExistingClient(contact) }}
                filterContact={(contact) => !clients.some((client) => 'contact_id' in client && client.contact_id === contact.id)}
                listMaxHeight={160}
              />
              {clients.length > 0 && <ul className="newMatterClients" aria-label="Clients for this matter">
                {clients.map((client) => {
                  const key = 'contact_id' in client ? client.contact_id : client.draft_id
                  const details = clientDisplay(client)
                  return <li key={key} className="listCard">
                    <div><strong>{details.name}</strong>{'new_contact' in client && <span className="muted"> · New contact</span>}
                      {(details.email || details.phone) && <div className="muted">{details.email || details.phone}</div>}
                    </div>
                    <div className="newMatterInlineActions">
                      {'new_contact' in client && <button className="btn" type="button" aria-label={`Edit ${details.name}`}
                        onClick={() => openClientDraft(client)}>Edit</button>}
                      <button className="btn" type="button" aria-label={`Remove ${details.name}`} onClick={() => {
                        setClients((previous) => previous.filter((item) => item !== client))
                        if (key === editedContactId) {
                          setEditedContactId(null)
                          setContactFormOpen(false)
                        }
                      }}>Remove</button>
                    </div>
                  </li>
                })}
              </ul>}
              <div>
                <button className="btn" type="button" aria-controls={contactFormId} aria-expanded={contactFormOpen}
                  onClick={() => setContactFormOpen((open) => !open)}>
                  {contactFormOpen ? 'Hide new contact form' : editedContactId ? 'Edit new contact draft' : 'Add a new contact'}
                </button>
              </div>
              {contactFormOpen && <form id={contactFormId} className="newMatterContactForm stack" noValidate onSubmit={addContactDraft}>
                <p className="muted">New contacts are saved to the directory and linked only when you create this {status === 'quote' ? 'quote' : 'matter'}.</p>
                <label className="field"><span>Contact type</span><select value={contactDraft.type} onChange={(event) => {
                  setContactDraft((previous) => ({ ...previous, type: event.target.value as ContactFormFieldsModel['type'] }))
                }}><option value="person">Person</option><option value="organisation">Organisation</option></select></label>
                <div className="newMatterFieldGrid">
                  {contactDraft.type === 'person' ? <>
                    {contactInput('First name', 'firstName', 150)}
                    {contactInput('Last name', 'lastName', 150)}
                  </> : <>
                    {contactInput('Trading name', 'tradingName', 300)}
                    {contactInput('Registered company name (optional)', 'companyName', 300)}
                  </>}
                  <div>
                    <label className="field"><span>Email (optional)</span>
                      <input type="email" name="clientEmail" value={contactDraft.email} maxLength={254}
                        aria-invalid={Boolean(contactEmailError)} aria-describedby={contactEmailError ? emailErrorId : undefined}
                        onChange={(event) => {
                          setContactDraft((previous) => ({ ...previous, email: event.target.value }))
                          setContactEmailError(null)
                        }} />
                    </label>
                    {contactEmailError && <p className="newMatterEmailError error" role="alert" id={emailErrorId}>{contactEmailError}</p>}
                  </div>
                  {contactInput('Phone (optional)', 'phone', 50, 'tel')}
                </div>
                {contactMatches.length > 0 && <section aria-label="Possible existing contacts" className="stack">
                  <p className="muted" role="status">Matching contacts found. Use an existing contact if it’s the same person or organisation.</p>
                  <ul className="newMatterClients">
                    {contactMatches.map((contact) => <li key={contact.id} className="listCard">
                      <div><strong>{contact.name}</strong>{(contact.email || contact.phone) && <div className="muted">{contact.email || contact.phone}</div>}</div>
                      <button className="btn" type="button" aria-label={`Use existing contact ${contact.name}`} onClick={() => linkExistingClient(contact, true)}>
                        {clients.some((client) => 'contact_id' in client && client.contact_id === contact.id) ? 'Keep linked contact' : 'Use existing contact'}
                      </button>
                    </li>)}
                  </ul>
                </section>}
                <details>
                  <summary>More contact details (optional)</summary>
                  <div className="newMatterFieldGrid">
                    {contactDraft.type === 'person' && <>
                      <label className="field"><span>Title</span><select value={contactDraft.title} onChange={(event) => {
                        setContactDraft((previous) => ({ ...previous, title: event.target.value }))
                      }}><option value="">None</option>{CONTACT_PERSON_TITLE_OPTIONS.map((title) => <option key={title}>{title}</option>)}</select></label>
                      {contactInput('Middle name', 'middleName', 150)}
                    </>}
                    {contactInput('Address line 1', 'addressLine1', 300)}
                    {contactInput('Address line 2', 'addressLine2', 300)}
                    {contactInput('Town / city', 'city', 200)}
                    {contactInput('County', 'county', 150)}
                    {contactInput('Postcode', 'postcode', 50)}
                    {contactInput('Country', 'country', 100)}
                  </div>
                </details>
                <div className="newMatterInlineActions">
                  <button className="btn" type="button" onClick={() => {
                    setContactFormOpen(false)
                    setEditedContactId(null)
                    setContactDraft(emptyContactFormFields())
                    setContactEmailError(null)
                  }}>Cancel contact</button>
                  <button className="btn primary" type="submit" disabled={!canAddContactDraft}>
                    {editedContactId ? 'Update draft client' : 'Add as client'}
                  </button>
                </div>
              </form>}
            </>}
            {step === 'review' && <>
              <p className="muted">{attempt && !busy
                ? 'Creation has not been confirmed. Retry this saved request to recover its reference.'
                : `Check the details, then create the ${status === 'quote' ? 'quote' : 'matter'}.`}</p>
              <section className="newMatterReviewSection" aria-label="Matter details">
                <div className="newMatterSectionHeading"><h4>Details</h4>{reviewEdit('details', 'details')}</div>
                <dl>
                  <dt>Matter type</dt><dd>{[head?.name, sub?.name].filter(Boolean).join(' · ') || '-'}</dd>
                  <dt>Fee earner</dt><dd>{users.find((user) => user.id === feeEarner)?.display_name ?? '-'}</dd>
                  <dt>Support</dt><dd>{supportIds.filter((id) => id !== feeEarner).map((id) => staff.find((user) => user.id === id)?.display_name).filter(Boolean).join(', ') || 'None'}</dd>
                  <dt>Source</dt><dd>{sourceId === CASE_SOURCE_CUSTOM ? customSource.trim() : sources.find((source) => source.id === sourceId)?.name ?? 'None'}</dd>
                  <dt>Status</dt><dd>{status === 'quote' ? 'Quote' : 'Active'}</dd>
                  <dt>Client portal</dt><dd>{portalOn ? 'On' : 'Off'}</dd>
                </dl>
              </section>
              {hasProperty && <section className="newMatterReviewSection" aria-label="Property">
                <div className="newMatterSectionHeading"><h4>Property</h4>{reviewEdit('property', 'property')}</div>
                {propertyDetails ? <PropertyReview property={propertyDetails} /> : <p className="muted">Not provided</p>}
              </section>}
              <section className="newMatterReviewSection" aria-label="Description">
                <div className="newMatterSectionHeading"><h4>Description</h4>{reviewEdit('description', 'description')}</div>
                <p>{trimmedDescription || 'Not provided'}</p>
              </section>
              <section className="newMatterReviewSection" aria-label="Clients">
                <div className="newMatterSectionHeading"><h4>Clients</h4>{reviewEdit('contacts', 'contacts')}</div>
                <ul>{clients.map((client) => (
                  <li key={'contact_id' in client ? client.contact_id : client.draft_id}>
                    {clientDisplay(client).name}{'new_contact' in client && <span className="muted"> · New directory contact on creation</span>}
                  </li>
                ))}</ul>
              </section>
            </>}
          </section>
        </div>
        <footer className="newMatterFooter">
          {error && <div className="error" role="alert">{error}</div>}
          <div className="newMatterFooterActions">
            {!attempt && <button type="button" className="btn" onClick={step === 'details' && !returnToReview ? onClose : back}>
              {step === 'details' && !returnToReview ? 'Cancel' : 'Back'}
            </button>}
            <div className="newMatterInlineActions">
              {step === 'property' && <button type="button" className="btn" onClick={() => {
                setProperty(blankPropertyPayload())
                continueFrom('description')
              }}>Skip property</button>}
              {step === 'review' ? (
                <button type="button" className="btn primary" disabled={busy} onClick={() => void finish()}>
                  {busy ? 'Creating…' : attempt ? 'Retry creation' : createLabel}
                </button>
              ) : (
                <button type="button" className="btn primary"
                  disabled={step === 'contacts' && (!clients.length || contactFormOpen)}
                  onClick={advance}>{returnToReview ? 'Return to review' : step === 'contacts' ? 'Continue to review' : 'Continue'}</button>
              )}
            </div>
          </div>
        </footer>
      </div>
    </div>
  )
}

function PropertyReview({ property }: { property: CasePropertyPayload }) {
  const address = property.is_non_postal ? property.free_lines.filter(Boolean) : [
    property.uk.line1, property.uk.line2, property.uk.town, property.uk.county, property.uk.postcode, property.uk.country,
  ].filter(Boolean)
  return <dl>
    <dt>{property.is_non_postal ? 'Non-postal address' : 'Address'}</dt>
    <dd>{address.length ? address.map((line, index) => <div key={index}>{line}</div>) : 'Not provided'}</dd>
    <dt>Title numbers</dt><dd>{property.title_numbers.join(', ') || 'Not provided'}</dd>
    <dt>Tenure</dt><dd>{property.tenure ? property.tenure[0].toUpperCase() + property.tenure.slice(1) : 'Not provided'}</dd>
    {property.charge_date && <><dt>Charge date</dt><dd>{property.charge_date}</dd></>}
  </dl>
}
