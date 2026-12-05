import type { PortalFormFieldOut } from '../types'
import type { PortalDraft } from './sessionErrors'

type DraftIdentity = Pick<PortalDraft, 'contactId' | 'submissionId'>
type DraftAnswers = Record<string, string | boolean>
const prefix = 'canary.portal.form-draft.v1:'

function contactPrefix(contactId: string) {
  return `${prefix}${encodeURIComponent(contactId)}:`
}

function draftKey({ contactId, submissionId }: DraftIdentity) {
  return `${contactPrefix(contactId)}${encodeURIComponent(submissionId)}`
}

/** Only answer controls from the live schema can contribute to a local draft. */
export function portalFormDraftAnswers(fields: PortalFormFieldOut[], values: unknown): DraftAnswers {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return {}
  const entries: [string, string | boolean][] = []
  for (const { field_key: key, field_type: type, select_options: options } of fields) {
    if (!Object.prototype.hasOwnProperty.call(values, key)) continue
    const value = (values as Record<string, unknown>)[key]
    if (type === 'text' || type === 'textarea' || type === 'date') {
      if (typeof value === 'string') entries.push([key, value])
    } else if (type === 'checkbox') {
      if (typeof value === 'boolean') entries.push([key, value])
    } else if (type === 'select') {
      if (typeof value === 'string' && (value === '' || options?.includes(value))) entries.push([key, value])
    } else if ((type as string) === 'yes_no') {
      if (typeof value === 'boolean' || value === 'Yes' || value === 'No' || value === '') entries.push([key, value])
    }
  }
  return Object.fromEntries(entries)
}

/** Read only after authorizing this exact identity and submission with a live detail request. */
export function readPortalFormDraft(identity: DraftIdentity, fields: PortalFormFieldOut[]): DraftAnswers | null | undefined {
  let raw: string | null
  try {
    raw = window.sessionStorage.getItem(draftKey(identity))
  } catch {
    return undefined
  }
  if (raw === null) return null
  try {
    const answers = portalFormDraftAnswers(fields, JSON.parse(raw))
    return Object.keys(answers).length ? answers : null
  } catch {
    return null
  }
}

export function writePortalFormDraft(identity: DraftIdentity, fields: PortalFormFieldOut[], values: unknown): boolean {
  try {
    window.sessionStorage.setItem(draftKey(identity), JSON.stringify(portalFormDraftAnswers(fields, values)))
    return true
  } catch {
    return false
  }
}

export function clearPortalFormDraft(identity: DraftIdentity): void {
  try {
    window.sessionStorage.removeItem(draftKey(identity))
  } catch {
    /* Storage may be disabled; the live form is still authoritative. */
  }
}

/** Discard all drafts on sign-out, or keep only the verified contact's drafts after sign-in. */
export function clearPortalFormDrafts(keepContactId?: string): void {
  try {
    const storage = window.sessionStorage
    const keep = keepContactId ? contactPrefix(keepContactId) : null
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i)
      if (key?.startsWith(prefix) && !(keep && key.startsWith(keep))) storage.removeItem(key)
    }
  } catch {
    /* Storage may be disabled. */
  }
}
