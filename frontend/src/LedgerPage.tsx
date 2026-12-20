import { useEffect, useMemo, useRef, useState } from 'react'
import { requestKey } from './requestKey'
import { accountingToday, ledgerAccountingDate, compareLedgerEntries } from './ledgerDates'
import { apiFetch, apiUrl, applyAuthHeaders } from './api'
import { downloadInvoiceDocument, invoiceDownloadFilename } from './invoiceDownload'
import { ContactSearchPicker } from './ContactSearchPicker'
import { canaryDocumentTitle } from './tabTitle'
import { SingleSelectDropdown } from './SingleSelectDropdown'
import type { ApiError } from './api'
import { ConfirmModal } from './ConfirmModal'
import { RejectWithCommentModal } from './RejectWithCommentModal'
import { EditPendingLedgerModal } from './EditPendingLedgerModal'
import { useModalDrag } from './useModalDrag'
import type {
  CaseContactOut,
  CaseInvoiceCreate,
  CaseInvoicesOut,
  CaseOut,
  CaseTimeEntryOut,
  ContactOut,
  InvoiceBillingDefaultsOut,
  LedgerEntryOut,
  LedgerPermissionsOut,
  LedgerOut,
  LedgerPostCreate,
  UserPublic,
} from './types'
import type { FirmBankAccountOut, PaymentMethod } from './types/bank'
import { PAYMENT_METHOD_LABELS } from './types/bank'
import { UkDateInput } from './UkDateInput'
import {
  canAmendLedgerPair,
  canApproveLedgerPair,
  canCancelLedgerPair,
  canPostActualLedger,
  canPostAnticipatedLedger,
  hasLedgerPostPrivilege,
  hasPostAnticipatedPrivilege,
  isLedgerEntryAnticipated,
  isLedgerEntryPending,
  pendingLedgerRowFromPair,
} from './ledgerApproval'

interface Props {
  caseId: string
  token: string
  currentUserId?: string | null
  /** Called after a posting that may change matter status (e.g. quote → active). */
  onCaseChanged?: () => void
}

function pence(p: number): string {
  const abs = Math.abs(p)
  return `${p < 0 ? '-' : ''}£${(abs / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function balanceLabel(p: number): string {
  if (p === 0) return '£0.00'
  return pence(p)
}

function formatIsoDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
}

function formatLedgerEntryDate(e: LedgerEntryOut): string {
  if (e.is_anticipated && e.anticipated_for_date) return formatIsoDate(e.anticipated_for_date)
  return formatIsoDate(ledgerAccountingDate(e))
}

type AccountFilter = 'all' | 'client' | 'office'
type PostKind = 'actual' | 'anticipated'

/** After approval, strip draft suffix for display if the server still returned an older description once. */
function invoiceStatusLabel(status: string): string {
  if (status === 'pending_approval') return 'Pending approval'
  if (status === 'approved') return 'Approved'
  if (status === 'voided') return 'Voided'
  return status.replaceAll('_', ' ')
}

function notifyCaseLedgerChanged(caseId: string, onCaseChanged?: () => void) {
  onCaseChanged?.()
  window.dispatchEvent(new CustomEvent('canary-ledger-changed', { detail: { caseId } }))
}

function ledgerDescriptionDisplay(e: LedgerEntryOut): string {
  let d = e.description ?? ''
  if (!isLedgerEntryPending(e)) {
    d = d.replace(/\s*\(pending approval\)\s*/i, '').trim()
  }
  return d
}

// Contact picker mode
type ContactMode = '' | 'na' | 'matter' | 'global' | 'other'

type InvLineDraft = {
  id: string
  line_type: 'fee' | 'disbursement' | 'vat'
  /** Selected admin preset id, or '' for custom */
  presetId: string
  description: string
  amountStr: string
  /** VAT percentage (fee / disbursement only) */
  vatPctStr: string
}

function newInvLineId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

function defaultInvLines(vatPct: string): InvLineDraft[] {
  return [
    {
      id: newInvLineId(),
      line_type: 'fee',
      presetId: '',
      description: '',
      amountStr: '',
      vatPctStr: vatPct,
    },
  ]
}

const EMPTY_POST: LedgerPostCreate = {
  description: '',
  reference: '',
  contact_label: null,
  amount_pence: 0,
  client_direction: null,
  office_direction: null,
}

export function LedgerPage({ caseId, token, currentUserId, onCaseChanged }: Props) {
  const [ledger, setLedger] = useState<LedgerOut | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<AccountFilter>('all')
  const [postOpen, setPostOpen] = useState(false)
  const [form, setForm] = useState<LedgerPostCreate>(EMPTY_POST)
  const [amountStr, setAmountStr] = useState('')
  const [postError, setPostError] = useState<string | null>(null)
  const [postBusy, setPostBusy] = useState(false)
  const [transactionDate, setTransactionDate] = useState(accountingToday)
  const [postKind, setPostKind] = useState<PostKind>('anticipated')
  const [anticipatedForDate, setAnticipatedForDate] = useState('')
  const [bankAccounts, setBankAccounts] = useState<FirmBankAccountOut[]>([])
  const [bankAccountId, setBankAccountId] = useState('')
  const [accountingClassification, setAccountingClassification] = useState<'external' | 'opening'>('external')
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod | ''>('')
  const [ledgerPerm, setLedgerPerm] = useState<LedgerPermissionsOut | null>(null)
  const [invoicesData, setInvoicesData] = useState<CaseInvoicesOut | null>(null)
  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false)
  const [invCreditUserId, setInvCreditUserId] = useState('')
  const [invBillingDefaults, setInvBillingDefaults] = useState<InvoiceBillingDefaultsOut | null>(null)
  const [invLines, setInvLines] = useState<InvLineDraft[]>(() => defaultInvLines('20'))
  const [invErr, setInvErr] = useState<string | null>(null)
  const [invBusy, setInvBusy] = useState(false)
  const [exportBusy, setExportBusy] = useState(false)
  const [wipEntries, setWipEntries] = useState<CaseTimeEntryOut[]>([])
  const [selectedWipIds, setSelectedWipIds] = useState<Set<string>>(new Set())
  const [voidInvoiceTarget, setVoidInvoiceTarget] = useState<{ id: string; pending: boolean } | null>(null)
  const [allocateTarget, setAllocateTarget] = useState<{
    id: string
    invoiceNumber: string
    remainingPence: number
  } | null>(null)
  const postingRequest = useRef<{ payload: string; key: string } | null>(null)
  const allocationRequest = useRef<{ payload: string; key: string } | null>(null)
  const [allocatePairId, setAllocatePairId] = useState('')
  const [allocateAmountStr, setAllocateAmountStr] = useState('')
  const [allocateErr, setAllocateErr] = useState<string | null>(null)
  const [allocateBusy, setAllocateBusy] = useState(false)
  const [editPair, setEditPair] = useState<{
    pairId: string
    amountPence: number
    description: string
    reference: string
    isAnticipated: boolean
    anticipatedForDate: string
    transactionDate: string
    accountingClassification: string | null
    clientPosting: boolean
    bankId: string
    paymentMethod: PaymentMethod | ''
  } | null>(null)
  const [rejectTarget, setRejectTarget] = useState<{
    pairId: string
    isAnticipated: boolean
    isOwn: boolean
  } | null>(null)
  const postModalDrag = useModalDrag(postOpen)
  const invoiceModalDrag = useModalDrag(invoiceModalOpen)

  // Contact picker state
  const [caseContacts, setCaseContacts] = useState<CaseContactOut[]>([])
  const [contactMode, setContactMode] = useState<ContactMode>('')
  const [contactPickId, setContactPickId] = useState<string>('') // id within chosen group
  const [contactOther, setContactOther] = useState('')
  const [globalPickerOpen, setGlobalPickerOpen] = useState(false)
  const [selectedGlobalContact, setSelectedGlobalContact] = useState<ContactOut | null>(null)

  const descRef = useRef<HTMLInputElement>(null)

  async function load() {
    setBusy(true)
    setError(null)
    try {
      const data = await apiFetch<LedgerOut>(`/cases/${caseId}/ledger`, { token })
      setLedger(data)
    } catch (e) {
      setError((e as ApiError).message ?? 'Failed to load ledger')
    } finally {
      setBusy(false)
    }
  }

  async function loadInvoices() {
    try {
      const d = await apiFetch<CaseInvoicesOut>(`/cases/${caseId}/invoices`, { token })
      setInvoicesData(d)
    } catch {
      setInvoicesData({ case_id: caseId, invoices: [] })
    }
  }

  async function refreshAll() {
    await load()
    await loadInvoices()
  }

  async function exportLedger() {
    setExportBusy(true)
    setError(null)
    try {
      const headers = new Headers()
      applyAuthHeaders(headers, token.trim())
      const res = await fetch(apiUrl(`/cases/${caseId}/ledger/export`), { method: 'GET', headers })
      if (!res.ok) {
        const raw = await res.json().catch(() => ({}))
        const msg =
          typeof (raw as { detail?: unknown }).detail === 'string'
            ? (raw as { detail: string }).detail
            : `Export failed (${res.status})`
        throw new Error(msg)
      }
      const blob = await res.blob()
      const cd = res.headers.get('Content-Disposition') ?? ''
      const match = /filename="([^"]+)"/.exec(cd)
      const filename = match?.[1] ?? `canary-ledger-${caseId.slice(0, 8)}.xlsx`
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = filename
      a.click()
      URL.revokeObjectURL(a.href)
    } catch (e) {
      setError((e as Error).message ?? 'Could not export ledger')
    } finally {
      setExportBusy(false)
    }
  }

  useEffect(() => {
    void load()
    void loadInvoices()
    apiFetch<LedgerPermissionsOut>('/users/me/ledger-permissions', { token })
      .then(setLedgerPerm)
      .catch(() => setLedgerPerm(null))
    // Fetch contacts for the posting modal
    apiFetch<CaseContactOut[]>(`/cases/${caseId}/contacts`, { token })
      .then(setCaseContacts)
      .catch(() => {})
  }, [caseId, token])

  const hasPostPrivilege = useMemo(() => hasLedgerPostPrivilege(ledgerPerm), [ledgerPerm])
  const hasAnticipatedPrivilege = useMemo(() => hasPostAnticipatedPrivilege(ledgerPerm), [ledgerPerm])
  const canCreatePosting = hasPostPrivilege || hasAnticipatedPrivilege

  const canPostActual = useMemo(
    () => canPostActualLedger(form, ledgerPerm),
    [form.client_direction, form.office_direction, ledgerPerm],
  )

  const postingAnticipated = !hasPostPrivilege || postKind === 'anticipated'

  useEffect(() => {
    if (!postOpen) return
    setPostKind(hasPostPrivilege ? 'actual' : 'anticipated')
    setAnticipatedForDate('')
    setTimeout(() => descRef.current?.focus(), 50)
  }, [postOpen, hasPostPrivilege])

  useEffect(() => {
    if (!invoiceModalOpen) return
    let cancelled = false
    setSelectedWipIds(new Set())
    apiFetch<CaseTimeEntryOut[]>(`/cases/${caseId}/time`, { token })
      .then((rows) => {
        if (!cancelled) setWipEntries(rows.filter((e) => e.status === 'unbilled' && !e.non_billable))
      })
      .catch(() => {
        if (!cancelled) setWipEntries([])
      })
    apiFetch<InvoiceBillingDefaultsOut>(`/cases/${caseId}/invoice-billing-defaults`, { token })
      .then((d) => {
        if (cancelled) return
        setInvBillingDefaults(d)
        const pick =
          d.fee_earner_user_id && d.users.some((u) => u.id === d.fee_earner_user_id)
            ? d.fee_earner_user_id
            : d.users[0]?.id ?? ''
        setInvCreditUserId(pick)
        setInvLines((prev) =>
          prev.map((ln) => ({ ...ln, vatPctStr: String(d.default_vat_percent) })),
        )
      })
      .catch(() => {
        if (!cancelled) setInvBillingDefaults(null)
      })
    return () => {
      cancelled = true
    }
  }, [invoiceModalOpen, caseId, token])

  function openPost() {
    postingRequest.current = null
    setForm(EMPTY_POST)
    setTransactionDate(accountingToday())
    setAmountStr('')
    setPostError(null)
    setPostKind('anticipated')
    setAnticipatedForDate('')
    setPaymentMethod('')
    setContactMode('')
    setContactPickId('')
    setContactOther('')
    setGlobalPickerOpen(false)
    setSelectedGlobalContact(null)
    void apiFetch<FirmBankAccountOut[]>('/accounts/banking/bank-accounts?kind=client', { token })
      .then((rows) => {
        setBankAccounts(rows)
        const d = rows.find((r) => r.is_default) ?? rows[0]
        setBankAccountId(d?.id ?? '')
      })
      .catch(() => {
        setBankAccounts([])
        setBankAccountId('')
      })
    setPostOpen(true)
  }

  function clearGlobalContact() {
    if (contactMode === 'global') {
      setContactMode('')
      setContactPickId('')
    }
    setSelectedGlobalContact(null)
  }

  function openGlobalContactPicker() {
    setGlobalPickerOpen(true)
    setContactMode('')
    setContactPickId('')
    setContactOther('')
  }

  function selectGlobalContact(contact: ContactOut) {
    setContactMode('global')
    setContactPickId(contact.id)
    setSelectedGlobalContact(contact)
    setGlobalPickerOpen(false)
  }

  function resolveContactLabel(): string | null {
    if (contactMode === 'na') return null
    if (contactMode === 'matter') {
      const c = caseContacts.find((x) => x.id === contactPickId)
      return c?.name ?? null
    }
    if (contactMode === 'global') {
      return selectedGlobalContact?.name ?? null
    }
    if (contactMode === 'other') return contactOther.trim() || null
    return undefined as never
  }

  async function submitPost() {
    setPostError(null)

    // Validate contact field
    if (!contactMode) {
      setPostError('Party is required - select a contact, "Other", or "N/A".')
      return
    }
    if (contactMode === 'matter' && !contactPickId) {
      setPostError('Select a matter contact or choose a different option.')
      return
    }
    if (contactMode === 'global' && !contactPickId) {
      setPostError('Search for a contact, or choose a different party.')
      return
    }
    if (contactMode === 'other' && !contactOther.trim()) {
      setPostError('Enter the party name.')
      return
    }

    const penceVal = Math.round(parseFloat(amountStr) * 100)
    if (!amountStr || isNaN(penceVal) || penceVal <= 0) {
      setPostError('Enter a valid amount greater than zero.')
      return
    }
    if (!form.client_direction && !form.office_direction) {
      setPostError('Select at least one account and direction.')
      return
    }
    if (!form.description.trim()) {
      setPostError('Description is required.')
      return
    }
    if (!postingAnticipated && (!transactionDate || transactionDate > accountingToday())) {
      setPostError('Select the transaction date, no later than today.')
      return
    }
    if (postingAnticipated && !anticipatedForDate) {
      setPostError('Select the anticipated payment date.')
      return
    }
    if (postingAnticipated && !canPostAnticipatedLedger(ledgerPerm)) {
      setPostError('You do not have permission to post anticipated payments.')
      return
    }
    if (!postingAnticipated && !canPostActual) {
      setPostError('You cannot post actual payments for the selected account directions.')
      return
    }
    const needsBank = Boolean(form.client_direction) && bankAccounts.length > 0
    if (needsBank && !bankAccountId) {
      setPostError('Select the client bank account.')
      return
    }
    if (needsBank && !paymentMethod) {
      setPostError('Select a payment method.')
      return
    }

    const payload: LedgerPostCreate = {
      ...form,
      amount_pence: penceVal,
      reference: form.reference?.trim() || null,
      description: form.description.trim(),
      contact_label: resolveContactLabel(),
      case_contact_id: contactMode === 'matter' ? contactPickId : null,
      contact_id: contactMode === 'global' ? contactPickId : null,
      anticipated: postingAnticipated,
      transaction_date: postingAnticipated ? null : transactionDate,
      anticipated_for_date: postingAnticipated ? anticipatedForDate : null,
      firm_bank_account_id: needsBank ? bankAccountId : null,
      payment_method: needsBank ? (paymentMethod as PaymentMethod) : null,
      accounting_classification: form.client_direction ? accountingClassification : null,
    }
    const requestPayload = JSON.stringify({ caseId, ...payload })
    if (postingRequest.current?.payload !== requestPayload) {
      postingRequest.current = { payload: requestPayload, key: requestKey() }
    }
    setPostBusy(true)
    try {
      await apiFetch(`/cases/${caseId}/ledger/post`, {
        method: 'POST',
        token,
        json: { ...payload, idempotency_key: postingRequest.current.key },
      })
      postingRequest.current = null
      setPostOpen(false)
      await load()
      if (!postingAnticipated) notifyCaseLedgerChanged(caseId, onCaseChanged)
    } catch (e) {
      setPostError((e as ApiError).message ?? 'Failed to post transaction')
    } finally {
      setPostBusy(false)
    }
  }

  const entries: LedgerEntryOut[] = ledger?.entries ?? []

  const runningById = useMemo(() => {
    const sorted = [...entries].sort(
      compareLedgerEntries,
    )
    let o = 0
    let c = 0
    const m = new Map<string, { o: number; c: number }>()
    for (const e of sorted) {
      if (isLedgerEntryPending(e)) {
        m.set(e.id, { o, c })
        continue
      }
      // Match backend _balance: net = sum(credits) - sum(debits)
      const delta = e.direction === 'credit' ? e.amount_pence : -e.amount_pence
      if (e.account_type === 'office') o += delta
      else c += delta
      m.set(e.id, { o, c })
    }
    return m
  }, [entries])

  const visible = (filter === 'all' ? [...entries] : entries.filter((e) => e.account_type === filter)).sort(compareLedgerEntries)

  const approveRep = new Map<string, string>()
  for (const e of visible) {
    if (isLedgerEntryPending(e) && !approveRep.has(e.pair_id)) {
      approveRep.set(e.pair_id, e.id)
    }
  }

  const canApprove = ledgerPerm != null
  const canApproveInvoices = ledgerPerm?.can_approve_invoices ?? false
  const canCreateInvoice = Boolean(ledgerPerm?.can_post_office || canApproveInvoices)

  async function approvePair(pairId: string) {
    setBusy(true)
    setError(null)
    try {
      await apiFetch(`/cases/${caseId}/ledger/approve/${pairId}`, { method: 'POST', token })
      await load()
      notifyCaseLedgerChanged(caseId, onCaseChanged)
    } catch (e) {
      setError((e as ApiError).message ?? 'Could not approve')
    } finally {
      setBusy(false)
    }
  }

  async function rejectPair(pairId: string, comment: string) {
    setBusy(true)
    setError(null)
    try {
      await apiFetch(`/cases/${caseId}/ledger/pairs/${pairId}`, {
        method: 'DELETE',
        token,
        json: { comment: comment || null },
      })
      setRejectTarget(null)
      await load()
      notifyCaseLedgerChanged(caseId, onCaseChanged)
    } catch (e) {
      setError((e as ApiError).message ?? 'Could not reject posting')
    } finally {
      setBusy(false)
    }
  }

  function openEditPair(pairId: string) {
    const legs = entries.filter((e) => e.pair_id === pairId)
    const leg = legs[0]
    if (!leg) return
    setEditPair({
      pairId,
      amountPence: leg.amount_pence,
      description: ledgerDescriptionDisplay(leg),
      reference: leg.reference ?? '',
      isAnticipated: legs.some((e) => e.is_anticipated),
      anticipatedForDate: leg.anticipated_for_date ?? '',
      transactionDate: leg.transaction_date ?? '',
      accountingClassification: legs.find((e) => e.account_type === 'client')?.accounting_classification ?? null,
      clientPosting: legs.some((e) => e.account_type === 'client'),
      bankId: legs.find((e) => e.account_type === 'client')?.firm_bank_account_id ?? '',
      paymentMethod: (legs.find((e) => e.account_type === 'client')?.payment_method ?? '') as PaymentMethod | '',
    })
  }

  const selectedWipEntries = useMemo(
    () => wipEntries.filter((e) => selectedWipIds.has(e.id)),
    [wipEntries, selectedWipIds],
  )

  const invoicePreviewTotals = useMemo(() => {
    let fees = 0
    let disb = 0
    let tax = 0
    let vatOnly = 0
    const vatPctDefault = invBillingDefaults?.default_vat_percent ?? 20
    for (const ln of invLines) {
      const amt = Math.round(parseFloat(ln.amountStr) * 100)
      if (!ln.amountStr.trim() || Number.isNaN(amt) || amt <= 0) continue
      if (ln.line_type === 'vat') {
        vatOnly += amt
        tax += amt
        continue
      }
      const pct = parseFloat(ln.vatPctStr) || 0
      const tp = Math.round((amt * pct) / 100)
      tax += tp
      const gross = amt + tp
      if (ln.line_type === 'fee') fees += gross
      else disb += gross
    }
    for (const e of selectedWipEntries) {
      const amt = e.value_pence ?? 0
      if (amt <= 0) continue
      const tp = Math.round((amt * vatPctDefault) / 100)
      tax += tp
      fees += amt + tp
    }
    return { fees, disb, tax, total: fees + disb + vatOnly }
  }, [invLines, selectedWipEntries, invBillingDefaults])

  async function submitInvoice() {
    if (!canCreateInvoice) {
      setInvErr('Creating invoices requires office-posting or invoice-approval permission.')
      return
    }
    setInvErr(null)
    if (!invCreditUserId) {
      setInvErr('Select credit (user).')
      return
    }
    const timeEntryIds = Array.from(selectedWipIds)
    const outLines: CaseInvoiceCreate['lines'] = []
    for (const ln of invLines) {
      const amt = Math.round(parseFloat(ln.amountStr) * 100)
      if (!ln.description.trim() && !ln.amountStr.trim()) continue
      if (!ln.description.trim()) {
        if (timeEntryIds.length > 0) continue
        setInvErr('Each line needs a description.')
        return
      }
      if (!ln.amountStr.trim() || Number.isNaN(amt) || amt <= 0) {
        if (timeEntryIds.length > 0) continue
        setInvErr('Each line needs a valid amount greater than zero.')
        return
      }
      let tax = 0
      if (ln.line_type === 'fee' || ln.line_type === 'disbursement') {
        const pct = parseFloat(ln.vatPctStr) || 0
        if (Number.isNaN(pct) || pct < 0 || pct > 100) {
          setInvErr('VAT % must be between 0 and 100.')
          return
        }
        tax = Math.round((amt * pct) / 100)
      }
      outLines.push({
        line_type: ln.line_type,
        description: ln.description.trim(),
        amount_pence: amt,
        tax_pence: tax,
      })
    }
    if (outLines.length === 0 && timeEntryIds.length === 0) {
      setInvErr('Add at least one invoice line or select unbilled time.')
      return
    }
    for (const e of selectedWipEntries) {
      if (e.value_pence == null || e.value_pence <= 0) {
        setInvErr(`Cannot bill time for ${e.user_display_name}: charge rate is not set.`)
        return
      }
    }
    const payload: CaseInvoiceCreate = {
      credit_user_id: invCreditUserId,
      lines: outLines,
      ...(timeEntryIds.length ? { time_entry_ids: timeEntryIds } : {}),
    }
    setInvBusy(true)
    try {
      await apiFetch(`/cases/${caseId}/invoices`, { method: 'POST', token, json: payload })
      setInvoiceModalOpen(false)
      setInvCreditUserId('')
      setInvBillingDefaults(null)
      setInvLines(defaultInvLines('20'))
      setSelectedWipIds(new Set())
      setWipEntries([])
      await load()
      await loadInvoices()
    } catch (e) {
      setInvErr((e as ApiError).message ?? 'Could not create invoice')
    } finally {
      setInvBusy(false)
    }
  }

  async function approveInvoice(id: string) {
    setBusy(true)
    setError(null)
    try {
      await apiFetch(`/cases/${caseId}/invoices/${id}/approve`, { method: 'POST', token })
      await load()
      await loadInvoices()
      notifyCaseLedgerChanged(caseId, onCaseChanged)
    } catch (e) {
      setError((e as ApiError).message ?? 'Could not approve invoice')
    } finally {
      setBusy(false)
    }
  }

  async function performVoidInvoice(comment: string) {
    if (!voidInvoiceTarget) return
    const { id, pending } = voidInvoiceTarget
    setVoidInvoiceTarget(null)
    setBusy(true)
    setError(null)
    try {
      await apiFetch(`/cases/${caseId}/invoices/${id}`, {
        method: 'DELETE',
        token,
        json: pending ? { comment: comment || null } : {},
      })
      await load()
      await loadInvoices()
      notifyCaseLedgerChanged(caseId, onCaseChanged)
    } catch (e) {
      setError((e as ApiError).message ?? 'Could not void invoice')
    } finally {
      setBusy(false)
    }
  }

  // Exclude matter contacts already linked when picking from global list
  const matterContactIds = useMemo(
    () => new Set(caseContacts.map((c) => c.contact_id).filter(Boolean)),
    [caseContacts],
  )
  const excludeMatterContact = useMemo(
    () => (c: ContactOut) => !matterContactIds.has(c.id),
    [matterContactIds],
  )

  const partySelectValue = useMemo(() => {
    if (contactMode === 'matter') return `matter:${contactPickId}`
    if (contactMode === 'global') return ''
    return contactMode
  }, [contactMode, contactPickId])

  const partySelectOptions = useMemo(
    () => [
      { value: '', label: '- select party -' },
      { value: 'na', label: 'N/A' },
      ...caseContacts.map((c) => ({
        value: `matter:${c.id}`,
        label: `${c.name}${c.matter_contact_type ? ` (${c.matter_contact_type})` : ''}`,
      })),
      { value: 'other', label: 'Other (enter below)' },
    ],
    [caseContacts],
  )

  const invCreditUserOptions = useMemo(
    () =>
      (invBillingDefaults?.users ?? []).map((u) => ({
        value: u.id,
        label: u.display_name || u.email,
      })),
    [invBillingDefaults],
  )

  const invLineTypeOptions = useMemo(
    () => [
      { value: 'fee', label: 'Fee' },
      { value: 'disbursement', label: 'Disbursement' },
      { value: 'vat', label: 'VAT' },
    ],
    [],
  )

  function onPartySelectChange(val: string) {
    setContactPickId('')
    setContactOther('')
    setGlobalPickerOpen(false)
    if (val === 'na') {
      setContactMode('na')
    } else if (val === 'other') {
      setContactMode('other')
      clearGlobalContact()
    } else if (val.startsWith('matter:')) {
      setContactMode('matter')
      setContactPickId(val.slice(7))
      clearGlobalContact()
    } else {
      setContactMode('')
      clearGlobalContact()
    }
  }

  return (
    <div className="ledgerShell">
      <div className="ledgerHeader ledgerHeader--ledger">
        <div className="ledgerFilterGroup" role="group" aria-label="Filter by account">
          {(['all', 'client', 'office'] as AccountFilter[]).map((f) => (
            <button
              key={f}
              type="button"
              className={`btn${filter === f ? ' ledgerFilterActive' : ''}`}
              onClick={() => setFilter(f)}
            >
              {f === 'all' ? 'All' : f.charAt(0).toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>
        <div className="ledgerActions">
          <button type="button" className="btn" onClick={() => void refreshAll()} disabled={busy || exportBusy}>
            Refresh
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy || exportBusy || !ledger}
            onClick={() => void exportLedger()}
          >
            {exportBusy ? 'Exporting…' : 'Export Excel'}
          </button>
          <button type="button" className="btn ledgerPostBtn" onClick={openPost} disabled={busy || !canCreatePosting}>
            New posting
          </button>
          <button
            type="button"
            className="btn ledgerPostBtn"
            onClick={() => {
              setInvErr(null)
              setInvLines(defaultInvLines('20'))
              setSelectedWipIds(new Set())
              setInvoiceModalOpen(true)
            }}
            disabled={busy || !canCreateInvoice}
            title={canCreateInvoice ? undefined : 'Office-posting or invoice-approval permission required'}
          >
            New invoice
          </button>
        </div>
      </div>

      {error && <div className="error">{error}</div>}

      {ledger ? (
        <div className="ledgerBalanceStrip">
          <span>
            Client balance{' '}
            <strong className={ledger.client.balance_pence < 0 ? 'ledgerBalNeg' : undefined}>
              {pence(ledger.client.balance_pence)}
            </strong>
          </span>
          <span>
            Office balance{' '}
            <strong className={ledger.office.balance_pence < 0 ? 'ledgerBalNeg' : undefined}>
              {pence(ledger.office.balance_pence)}
            </strong>
          </span>
        </div>
      ) : null}

      {/* Entries table */}
      <div className="ledgerTableWrap">
        {busy && !ledger ? (
          <div className="empty">Loading…</div>
        ) : visible.length === 0 ? (
          <div className="empty">No entries yet.</div>
        ) : (
          <table
            className={`ledgerTable ledgerTable--fixed${filter === 'all' ? ' ledgerTable--fourAmt' : ''}`}
            style={{ tableLayout: 'fixed', width: '100%' }}
          >
            {filter === 'all' ? (
              <colgroup>
                <col className="ledgerColW8" />
                <col className="ledgerColW9" />
                <col className="ledgerColW22" />
                <col className="ledgerColW7" />
                <col className="ledgerColW8" />
                <col className="ledgerColW8" />
                <col className="ledgerColW11" />
                <col className="ledgerColW8" />
                <col className="ledgerColW8" />
                <col className="ledgerColW11" />
              </colgroup>
            ) : filter === 'client' ? (
              <colgroup>
                <col className="ledgerColW9" />
                <col className="ledgerColW10" />
                <col className="ledgerColW36" />
                <col className="ledgerColW9" />
                <col className="ledgerColW12" />
                <col className="ledgerColW12" />
                <col className="ledgerColW12" />
              </colgroup>
            ) : (
              <colgroup>
                <col className="ledgerColW9" />
                <col className="ledgerColW10" />
                <col className="ledgerColW36" />
                <col className="ledgerColW9" />
                <col className="ledgerColW12" />
                <col className="ledgerColW12" />
                <col className="ledgerColW12" />
              </colgroup>
            )}
            <thead>
              <tr>
                <th className="ledgerThCell ledgerColDate">
                  <span>Date</span>
                </th>
                <th className="ledgerThCell ledgerColParty">
                  <span>Party</span>
                </th>
                <th className="ledgerThCell ledgerColDesc">
                  <span>Description</span>
                </th>
                <th className="ledgerThCell ledgerColRef">
                  <span>Ref</span>
                </th>
                {filter === 'all' ? (
                  <>
                    <th className="ledgerThCell ledgerAmtCol ledgerColClientDr">
                      <span>Client debits</span>
                    </th>
                    <th className="ledgerThCell ledgerAmtCol ledgerColClientCr">
                      <span>Client credits</span>
                    </th>
                    <th className="ledgerThCell ledgerAmtCol ledgerColClientBal">
                      <span>Client balance</span>
                    </th>
                    <th className="ledgerThCell ledgerAmtCol ledgerColOfficeDr">
                      <span>Office debits</span>
                    </th>
                    <th className="ledgerThCell ledgerAmtCol ledgerColOfficeCr">
                      <span>Office credits</span>
                    </th>
                    <th className="ledgerThCell ledgerAmtCol ledgerColOfficeBal">
                      <span>Office balance</span>
                    </th>
                  </>
                ) : filter === 'client' ? (
                  <>
                    <th className="ledgerThCell ledgerAmtCol ledgerColClientDr">
                      <span>Client debits</span>
                    </th>
                    <th className="ledgerThCell ledgerAmtCol ledgerColClientCr">
                      <span>Client credits</span>
                    </th>
                    <th className="ledgerThCell ledgerAmtCol ledgerColClientBal">
                      <span>Client balance</span>
                    </th>
                  </>
                ) : (
                  <>
                    <th className="ledgerThCell ledgerAmtCol ledgerColOfficeDr">
                      <span>Office debits</span>
                    </th>
                    <th className="ledgerThCell ledgerAmtCol ledgerColOfficeCr">
                      <span>Office credits</span>
                    </th>
                    <th className="ledgerThCell ledgerAmtCol ledgerColOfficeBal">
                      <span>Office balance</span>
                    </th>
                  </>
                )}
              </tr>
            </thead>
            <tbody>
              {visible.map((e) => {
                const od =
                  e.account_type === 'office' && e.direction === 'debit' ? pence(e.amount_pence) : ''
                const oc =
                  e.account_type === 'office' && e.direction === 'credit' ? pence(e.amount_pence) : ''
                const cd =
                  e.account_type === 'client' && e.direction === 'debit' ? pence(e.amount_pence) : ''
                const cc =
                  e.account_type === 'client' && e.direction === 'credit' ? pence(e.amount_pence) : ''
                const pending = isLedgerEntryPending(e)
                const anticipated = isLedgerEntryAnticipated(e)
                const rowClass = anticipated
                  ? 'ledgerRow--anticipated'
                  : pending
                    ? 'ledgerRow--pending'
                    : undefined
                const showApprove =
                  canApprove &&
                  pending &&
                  approveRep.get(e.pair_id) === e.id &&
                  canApproveLedgerPair(e.pair_id, entries, ledgerPerm)
                const showAmend =
                  pending &&
                  approveRep.get(e.pair_id) === e.id &&
                  canAmendLedgerPair(e.pair_id, entries, ledgerPerm, currentUserId)
                const showCancel =
                  pending &&
                  approveRep.get(e.pair_id) === e.id &&
                  canCancelLedgerPair(e.pair_id, entries, ledgerPerm, currentUserId)
                const amendLabel = anticipated ? 'Amend' : 'Edit'
                const cancelLabel = anticipated ? 'Cancel' : 'Reject'
                const rc = runningById.get(e.id)
                return (
                  <tr key={e.id} className={rowClass}>
                    <td className="ledgerDateCell ledgerColDate">{formatLedgerEntryDate(e)}
                      <details className="muted" style={{ fontSize: '0.8em' }}><summary>Audit dates</summary>
                        <div>Entered: {new Date(e.posted_at).toLocaleString('en-GB')}</div>
                        <div>Approved: {e.recognised_at ? new Date(e.recognised_at).toLocaleString('en-GB') : e.is_approved ? 'Legacy time not recorded' : 'Pending'}</div>
                      </details>
                    </td>
                    <td className="ledgerPartyCell ledgerColParty">{e.contact_label ?? <span className="muted">N/A</span>}</td>
                    <td className="ledgerColDesc">
                      <div className="ledgerDescStack">
                      <span className={pending ? 'ledgerPendingDesc' : undefined}>
                        {ledgerDescriptionDisplay(e)}
                        {anticipated ? <span className="muted"> (anticipated)</span> : null}
                        {pending && !anticipated ? <span className="muted"> (pending)</span> : null}
                      </span>
                      {showAmend || showApprove || showCancel ? (
                        <span className="ledgerRowActions">
                          {showAmend ? (
                            <button
                              type="button"
                              className="btn ledgerApproveBtn"
                              disabled={busy}
                              onClick={() => openEditPair(e.pair_id)}
                            >
                              {amendLabel}
                            </button>
                          ) : null}
                          {showApprove ? (
                            <button
                              type="button"
                              className="btn ledgerApproveBtn"
                              disabled={busy}
                              onClick={() => void approvePair(e.pair_id)}
                            >
                              Approve
                            </button>
                          ) : null}
                          {showCancel ? (
                            <button
                              type="button"
                              className="btn ledgerApproveBtn"
                              disabled={busy}
                              onClick={() => {
                                const row = pendingLedgerRowFromPair(e.pair_id, entries)
                                setRejectTarget({
                                  pairId: e.pair_id,
                                  isAnticipated: Boolean(row.is_anticipated),
                                  isOwn: Boolean(
                                    currentUserId && row.posted_by_user_id === currentUserId,
                                  ),
                                })
                              }}
                            >
                              {cancelLabel}
                            </button>
                          ) : null}
                        </span>
                      ) : null}
                      </div>
                    </td>
                    <td className="ledgerRefCell ledgerColRef">{e.reference ?? ''}</td>
                    {filter === 'all' ? (
                      <>
                        <td className="ledgerAmtCol ledgerColClientDr ledgerDebitCell">{cd}</td>
                        <td className="ledgerAmtCol ledgerColClientCr ledgerCreditCell">{cc}</td>
                        <td className={`ledgerAmtCol ledgerColClientBal${rc && rc.c < 0 ? ' ledgerBalNeg' : ''}`}>
                          {rc ? balanceLabel(rc.c) : ''}
                        </td>
                        <td className="ledgerAmtCol ledgerColOfficeDr ledgerDebitCell">{od}</td>
                        <td className="ledgerAmtCol ledgerColOfficeCr ledgerCreditCell">{oc}</td>
                        <td className={`ledgerAmtCol ledgerColOfficeBal${rc && rc.o < 0 ? ' ledgerBalNeg' : ''}`}>
                          {rc ? balanceLabel(rc.o) : ''}
                        </td>
                      </>
                    ) : filter === 'client' ? (
                      <>
                        <td className="ledgerAmtCol ledgerColClientDr ledgerDebitCell">{cd}</td>
                        <td className="ledgerAmtCol ledgerColClientCr ledgerCreditCell">{cc}</td>
                        <td className={`ledgerAmtCol ledgerColClientBal${rc && rc.c < 0 ? ' ledgerBalNeg' : ''}`}>
                          {rc ? balanceLabel(rc.c) : ''}
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="ledgerAmtCol ledgerColOfficeDr ledgerDebitCell">{od}</td>
                        <td className="ledgerAmtCol ledgerColOfficeCr ledgerCreditCell">{oc}</td>
                        <td className={`ledgerAmtCol ledgerColOfficeBal${rc && rc.o < 0 ? ' ledgerBalNeg' : ''}`}>
                          {rc ? balanceLabel(rc.o) : ''}
                        </td>
                      </>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      {invoicesData ? (
        <div className="card" style={{ marginTop: 12, padding: 12 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <strong>Invoices</strong>
          </div>
          {invoicesData.invoices.length === 0 ? (
            <div className="muted" style={{ fontSize: 14 }}>
              No invoices yet. Use “New invoice” to add one.
            </div>
          ) : (
          <table className="ledgerTable" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>Number</th>
                <th>Status</th>
                <th>Total</th>
                <th style={{ width: 200 }} />
              </tr>
            </thead>
            <tbody>
              {invoicesData.invoices.map((inv) => {
                const pending = inv.status === 'pending_approval'
                const approved = inv.status === 'approved'
                return (
                  <tr key={inv.id} className={pending ? 'ledgerInvoiceRow--pending' : undefined}>
                    <td>{inv.invoice_number}</td>
                    <td>{invoiceStatusLabel(inv.status)}</td>
                    <td>{pence(inv.total_pence)}</td>
                    <td className="ledgerInvoiceActionsCell">
                      <div className="ledgerInvoiceActions">
                        {approved ? (
                          <button
                            type="button"
                            className="btn ledgerInvoiceActionBtn"
                            disabled={busy}
                            onClick={() =>
                              void downloadInvoiceDocument(
                                caseId,
                                inv.id,
                                token,
                                invoiceDownloadFilename(inv.invoice_number),
                              ).catch((e) => setError((e as Error).message ?? 'Could not download invoice'))
                            }
                          >
                            Download
                          </button>
                        ) : null}
                        {approved && !inv.paid_at && canApprove ? (
                          <button
                            type="button"
                            className="btn ledgerInvoiceActionBtn"
                            disabled={busy}
                            title={
                              inv.amount_allocated_pence
                                ? `Allocated ${pence(inv.amount_allocated_pence)} of ${pence(inv.total_pence)}`
                                : 'Allocate a ledger receipt against this invoice'
                            }
                            onClick={() => {
                              const remaining = inv.total_pence - (inv.amount_allocated_pence || 0)
                              setAllocatePairId('')
                              setAllocateAmountStr((remaining / 100).toFixed(2))
                              setAllocateErr(null)
                              allocationRequest.current = null
                              setAllocateTarget({
                                id: inv.id,
                                invoiceNumber: inv.invoice_number,
                                remainingPence: remaining,
                              })
                            }}
                          >
                            Allocate
                          </button>
                        ) : null}
                        {inv.paid_at ? <span className="muted">Paid</span> : null}
                        {canApproveInvoices && pending ? (
                          <button
                            type="button"
                            className="btn ledgerInvoiceActionBtn"
                            disabled={busy}
                            onClick={() => void approveInvoice(inv.id)}
                          >
                            Approve invoice
                          </button>
                        ) : null}
                        {canApproveInvoices && inv.status !== 'voided' ? (
                          <button
                            type="button"
                            className="btn danger ledgerInvoiceActionBtn ledgerInvoiceActionBtnDanger"
                            disabled={busy}
                            onClick={() =>
                              setVoidInvoiceTarget({ id: inv.id, pending })
                            }
                          >
                            Void
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          )}
        </div>
      ) : null}

      {allocateTarget ? (
        <div
          className="modalOverlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="allocateInvoiceTitle"
          onClick={(e) => {
            if (e.target === e.currentTarget && !allocateBusy) setAllocateTarget(null)
          }}
        >
          <div className="card ledgerPostModal">
            <h3 id="allocateInvoiceTitle" className="ledgerPostTitle">
              Allocate - {allocateTarget.invoiceNumber}
            </h3>
            <p className="muted" style={{ marginTop: 0 }}>
              Remaining {pence(allocateTarget.remainingPence)}. Enter the ledger pair id for the
              receipt/payment and the amount to allocate.
            </p>
            <label className="ledgerPostLabel">
              <span>
                Ledger pair id <span aria-hidden>*</span>
              </span>
              <input
                value={allocatePairId}
                onChange={(e) => setAllocatePairId(e.target.value)}
                autoFocus
                disabled={allocateBusy}
                placeholder="UUID of receipt/payment pair"
              />
            </label>
            <label className="ledgerPostLabel">
              <span>
                Amount (£) <span aria-hidden>*</span>
              </span>
              <input
                value={allocateAmountStr}
                onChange={(e) => setAllocateAmountStr(e.target.value)}
                disabled={allocateBusy}
                inputMode="decimal"
              />
            </label>
            {allocateErr ? <div className="error">{allocateErr}</div> : null}
            <div className="ledgerPostActions">
              <button
                type="button"
                className="btn"
                disabled={allocateBusy}
                onClick={() => setAllocateTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn ledgerPostBtn"
                disabled={allocateBusy}
                onClick={() =>
                  void (async () => {
                    const pair = allocatePairId.trim()
                    if (!pair) {
                      setAllocateErr('Enter the ledger pair id.')
                      return
                    }
                    const amt = Math.round(parseFloat(allocateAmountStr) * 100)
                    if (!Number.isFinite(amt) || amt <= 0) {
                      setAllocateErr('Enter a positive amount.')
                      return
                    }
                    if (amt > allocateTarget.remainingPence) {
                      setAllocateErr(
                        `Amount cannot exceed remaining ${pence(allocateTarget.remainingPence)}.`,
                      )
                      return
                    }
                    const payload = JSON.stringify([allocateTarget.id, pair, amt])
                    if (allocationRequest.current?.payload !== payload) {
                      allocationRequest.current = { payload, key: requestKey() }
                    }
                    setAllocateBusy(true)
                    setAllocateErr(null)
                    try {
                      await apiFetch(`/cases/${caseId}/invoices/${allocateTarget.id}/allocations`, {
                        token,
                        method: 'POST',
                        json: { ledger_pair_id: pair, amount_pence: amt, idempotency_key: allocationRequest.current.key },
                      })
                      setAllocateTarget(null)
                      await refreshAll()
                    } catch (e) {
                      setAllocateErr((e as ApiError).message ?? 'Allocation failed')
                    } finally {
                      setAllocateBusy(false)
                    }
                  })()
                }
              >
                {allocateBusy ? 'Allocating…' : 'Allocate'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Post modal */}
      {postOpen && (
        <div
          className="modalOverlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ledgerPostTitle"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPostOpen(false)
          }}
        >
          <div className="card ledgerPostModal modalSurfaceDraggable" style={postModalDrag.surfaceStyle}>
            <h3 id="ledgerPostTitle" className="ledgerPostTitle modalDragHandle" {...postModalDrag.handleProps}>
              New posting
            </h3>

            {/* ── Party / Contact ── */}
            <div className="ledgerPostLabel">
              <span>
                Party <span aria-hidden>*</span>
              </span>
              <SingleSelectDropdown
                hideLabel
                label="Party"
                options={partySelectOptions}
                value={partySelectValue}
                onChange={onPartySelectChange}
              />
            </div>

            {caseContacts.length === 0 ? (
              <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.92em' }}>
                No matter contacts on this file yet - add contacts on the matter, or search contacts.
              </p>
            ) : null}

            {selectedGlobalContact ? (
              <div className="ledgerGlobalContactPick row" style={{ justifyContent: 'space-between', gap: 8 }}>
                <span>
                  Global contact: <strong>{selectedGlobalContact.name}</strong>
                </span>
                <button type="button" className="btn" onClick={clearGlobalContact}>
                  Clear
                </button>
              </div>
            ) : (
              <div className="ledgerGlobalContactPick">
                <button type="button" className="btn" onClick={openGlobalContactPicker}>
                  Search contacts…
                </button>
              </div>
            )}

            {globalPickerOpen ? (
              <div className="ledgerGlobalContactPanel stack">
                <ContactSearchPicker
                  token={token}
                  value={null}
                  onChange={(_id, contact) => {
                    if (contact) selectGlobalContact(contact)
                  }}
                  filterContact={excludeMatterContact}
                  listMaxHeight={180}
                />
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button type="button" className="btn" onClick={() => setGlobalPickerOpen(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : null}

            {contactMode === 'other' && (
              <label className="ledgerPostLabel">
                Party name <span aria-hidden>*</span>
                <input
                  className="input"
                  value={contactOther}
                  maxLength={300}
                  placeholder="Enter party name"
                  autoFocus
                  onChange={(e) => setContactOther(e.target.value)}
                />
              </label>
            )}

            {!postingAnticipated && <label className="ledgerPostLabel">
              Transaction date
              <input className="input" type="date" required max={accountingToday()} value={transactionDate} onChange={e => setTransactionDate(e.target.value)} />
              <span className="muted">Date the money was received or paid. Entry and approval times are recorded separately. Approved periods cannot be backdated.</span>
            </label>}

            {/* ── Description ── */}
            <label className="ledgerPostLabel">
              Description <span aria-hidden>*</span>
              <input
                ref={descRef}
                className="input"
                value={form.description}
                maxLength={500}
                onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              />
            </label>

            <label className="ledgerPostLabel">
              Reference
              <input
                className="input"
                value={form.reference ?? ''}
                maxLength={200}
                placeholder="Optional (e.g. cheque no.)"
                onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))}
              />
            </label>

            <label className="ledgerPostLabel">
              Amount (£) <span aria-hidden>*</span>
              <input
                className="input"
                type="number"
                min="0.01"
                step="0.01"
                value={amountStr}
                placeholder="0.00"
                onChange={(e) => setAmountStr(e.target.value)}
              />
            </label>

            <fieldset className="ledgerPostFieldset">
              <legend>Client account</legend>
              <label className="ledgerRadioLabel">
                <input
                  type="radio"
                  name="clientDir"
                  value="debit"
                  checked={form.client_direction === 'debit'}
                  onChange={() => setForm((f) => ({ ...f, client_direction: 'debit' }))}
                />
                Debit
              </label>
              <label className="ledgerRadioLabel">
                <input
                  type="radio"
                  name="clientDir"
                  value="credit"
                  checked={form.client_direction === 'credit'}
                  onChange={() => setForm((f) => ({ ...f, client_direction: 'credit' }))}
                />
                Credit
              </label>
              <label className="ledgerRadioLabel">
                <input
                  type="radio"
                  name="clientDir"
                  value=""
                  checked={!form.client_direction}
                  onChange={() => setForm((f) => ({ ...f, client_direction: null }))}
                />
                Not affected
              </label>
            </fieldset>

            <fieldset className="ledgerPostFieldset">
              <legend>Office account</legend>
              <label className="ledgerRadioLabel">
                <input
                  type="radio"
                  name="officeDir"
                  value="debit"
                  checked={form.office_direction === 'debit'}
                  onChange={() => setForm((f) => ({ ...f, office_direction: 'debit' }))}
                />
                Debit
              </label>
              <label className="ledgerRadioLabel">
                <input
                  type="radio"
                  name="officeDir"
                  value="credit"
                  checked={form.office_direction === 'credit'}
                  onChange={() => setForm((f) => ({ ...f, office_direction: 'credit' }))}
                />
                Credit
              </label>
              <label className="ledgerRadioLabel">
                <input
                  type="radio"
                  name="officeDir"
                  value=""
                  checked={!form.office_direction}
                  onChange={() => setForm((f) => ({ ...f, office_direction: null }))}
                />
                Not affected
              </label>
            </fieldset>

            {hasPostPrivilege ? (
              <fieldset className="ledgerPostFieldset">
                <legend>Posting type</legend>
                <label className="ledgerRadioLabel">
                  <input
                    type="radio"
                    name="postKind"
                    value="actual"
                    checked={postKind === 'actual'}
                    disabled={!canPostActual}
                    onChange={() => setPostKind('actual')}
                  />
                  Actual payment
                </label>
                <label className="ledgerRadioLabel">
                  <input
                    type="radio"
                    name="postKind"
                    value="anticipated"
                    checked={postKind === 'anticipated'}
                    onChange={() => setPostKind('anticipated')}
                  />
                  Anticipated payment
                </label>
                <p className="muted" style={{ margin: '6px 0 0', fontSize: '0.92em' }}>
                  Anticipated items stay off balances until someone with client/office post rights approves them.
                </p>
              </fieldset>
            ) : hasAnticipatedPrivilege ? (
              <p className="muted" style={{ margin: '0 0 8px', fontSize: '0.92em' }}>
                This will be recorded as an anticipated payment pending approval.
              </p>
            ) : null}

            {postingAnticipated ? (
              <label className="ledgerPostLabel">
                <span>
                  Anticipated payment date <span aria-hidden>*</span>
                </span>
                <UkDateInput
                  value={anticipatedForDate}
                  onChange={setAnticipatedForDate}
                  required
                />
              </label>
            ) : null}

            {form.client_direction && <label className="field"><span>Accounting classification</span><select value={accountingClassification} onChange={e => setAccountingClassification(e.target.value as 'external' | 'opening')}><option value="external">External receipt or payment (including client-to-office)</option><option value="opening">Migrated opening client balance</option></select><small>Use Banking's inter-matter journal for internal allocations. Opening balances require separate verification in Reports.</small></label>}
            {form.client_direction && bankAccounts.length > 0 ? (
              <>
                <label className="ledgerPostLabel">
                  <span>
                    Client bank account <span aria-hidden>*</span>
                  </span>
                  <select value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)}>
                    {bankAccounts.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                        {b.account_number_last4 ? ` (•••• ${b.account_number_last4})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="ledgerPostLabel">
                  <span>
                    Payment method <span aria-hidden>*</span>
                  </span>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod | '')}
                  >
                    <option value="">Select…</option>
                    {(Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[])
                      .filter((m) => m !== 'journal')
                      .map((m) => (
                        <option key={m} value={m}>
                          {PAYMENT_METHOD_LABELS[m]}
                        </option>
                      ))}
                  </select>
                </label>
              </>
            ) : null}

            {postError && <div className="error">{postError}</div>}

            <div className="ledgerPostActions">
              <button type="button" className="btn" onClick={() => setPostOpen(false)} disabled={postBusy}>
                Cancel
              </button>
              <button type="button" className="btn ledgerPostBtn" onClick={submitPost} disabled={postBusy}>
                {postBusy ? 'Posting…' : 'Post'}
              </button>
            </div>
          </div>
        </div>
      )}

      {invoiceModalOpen ? (
        <div
          className="modalOverlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ledgerInvTitle"
          onClick={(e) => {
            if (e.target === e.currentTarget && !invBusy) setInvoiceModalOpen(false)
          }}
        >
          <div className="card ledgerPostModal modalSurfaceDraggable" style={invoiceModalDrag.surfaceStyle}>
            <h3 id="ledgerInvTitle" className="ledgerPostTitle modalDragHandle" {...invoiceModalDrag.handleProps}>
              New invoice
            </h3>
            <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
              Creates a pending office posting for the total. An authorised user can approve or void it.
            </p>
            <div className="ledgerPostLabel">
              <span>
                Fee earner credited <span aria-hidden>*</span>
              </span>
              <SingleSelectDropdown
                hideLabel
                label="Fee earner credited"
                options={invCreditUserOptions}
                value={invCreditUserId}
                disabled={invBusy || !(invBillingDefaults?.users.length)}
                onChange={setInvCreditUserId}
              />
            </div>
            {wipEntries.length > 0 ? (
              <div className="card" style={{ padding: 10, background: 'var(--surface-2, rgba(0,0,0,0.04))' }}>
                <div className="muted" style={{ fontSize: 13, marginBottom: 8 }}>
                  Unbilled time (add to invoice)
                </div>
                {wipEntries.every((e) => e.value_pence == null || e.value_pence <= 0) ? (
                  <div className="error" style={{ fontSize: 13, marginBottom: 8 }}>
                    No charge rate is set for these fee earners. Set £/hour under Admin → Users, then reopen this
                    dialog.
                  </div>
                ) : null}
                <div className="stack" style={{ gap: 6, maxHeight: 180, overflow: 'auto' }}>
                  {wipEntries.map((e) => {
                    const billable = e.value_pence != null && e.value_pence > 0
                    const checked = selectedWipIds.has(e.id)
                    return (
                      <label
                        key={e.id}
                        className="row"
                        style={{ gap: 8, alignItems: 'flex-start', fontSize: 13, cursor: billable ? 'pointer' : 'not-allowed' }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={invBusy || !billable}
                          onChange={(ev) => {
                            setSelectedWipIds((prev) => {
                              const next = new Set(prev)
                              if (ev.target.checked) next.add(e.id)
                              else next.delete(e.id)
                              return next
                            })
                          }}
                        />
                        <span style={{ flex: 1 }}>
                          <strong>{e.work_date}</strong> · {e.user_display_name} · {e.duration_tenths / 10} hr -{' '}
                          {e.description}
                          {!billable ? (
                            <span className="muted"> (no charge rate)</span>
                          ) : (
                            <span className="muted"> ({pence(e.value_pence!)})</span>
                          )}
                        </span>
                      </label>
                    )
                  })}
                </div>
              </div>
            ) : null}
            <div className="stack" style={{ gap: 10 }}>
              <div className="muted" style={{ fontSize: 13 }}>
                Lines <span aria-hidden>*</span>
              </div>
              {invLines.map((ln) => {
                const feePres = invBillingDefaults?.fee_templates ?? []
                const disPres = invBillingDefaults?.disbursement_templates ?? []
                const presets = ln.line_type === 'fee' ? feePres : ln.line_type === 'disbursement' ? disPres : []
                return (
                  <div
                    key={ln.id}
                    className="card"
                    style={{ padding: 10, background: 'var(--surface-2, rgba(0,0,0,0.04))' }}
                  >
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 8 }}>
                      <div className="field" style={{ marginBottom: 0, minWidth: 120 }}>
                        <SingleSelectDropdown
                          label="Type"
                          options={invLineTypeOptions}
                          value={ln.line_type}
                          disabled={invBusy}
                          onChange={(v) =>
                            setInvLines((prev) =>
                              prev.map((x) =>
                                x.id === ln.id
                                  ? { ...x, line_type: v as InvLineDraft['line_type'], presetId: '' }
                                  : x,
                              ),
                            )
                          }
                        />
                      </div>
                      {ln.line_type !== 'vat' ? (
                        <div className="field" style={{ marginBottom: 0, minWidth: 160 }}>
                          <SingleSelectDropdown
                            label="Preset"
                            options={[
                              { value: '', label: '- Custom -' },
                              ...presets.map((t) => ({ value: t.id, label: t.label })),
                            ]}
                            value={ln.presetId}
                            disabled={invBusy}
                            onChange={(v) => {
                              if (!v) {
                                setInvLines((prev) =>
                                  prev.map((x) => (x.id === ln.id ? { ...x, presetId: '' } : x)),
                                )
                                return
                              }
                              const t = presets.find((p) => p.id === v)
                              if (!t) return
                              setInvLines((prev) =>
                                prev.map((x) =>
                                  x.id === ln.id
                                    ? {
                                        ...x,
                                        presetId: v,
                                        description: t.label,
                                        amountStr: (t.default_amount_pence / 100).toFixed(2),
                                      }
                                    : x,
                                ),
                              )
                            }}
                          />
                        </div>
                      ) : null}
                      {invLines.length > 1 ? (
                        <button
                          type="button"
                          className="btn"
                          style={{ marginLeft: 'auto' }}
                          disabled={invBusy}
                          onClick={() => setInvLines((prev) => prev.filter((x) => x.id !== ln.id))}
                        >
                          Remove line
                        </button>
                      ) : null}
                    </div>
                    <label className="ledgerPostLabel">
                      Description <span aria-hidden>*</span>
                      <input
                        className="input"
                        value={ln.description}
                        maxLength={500}
                        disabled={invBusy}
                        onChange={(e) =>
                          setInvLines((prev) =>
                            prev.map((x) => (x.id === ln.id ? { ...x, description: e.target.value } : x)),
                          )
                        }
                      />
                    </label>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <label className="field" style={{ flex: '1 1 120px', marginBottom: 0 }}>
                        <span>Amount (£) <span aria-hidden>*</span></span>
                        <input
                          className="input inputNoSpinner"
                          inputMode="decimal"
                          autoComplete="off"
                          value={ln.amountStr}
                          disabled={invBusy}
                          onChange={(e) =>
                            setInvLines((prev) =>
                              prev.map((x) => (x.id === ln.id ? { ...x, amountStr: e.target.value } : x)),
                            )
                          }
                        />
                      </label>
                      {ln.line_type === 'fee' || ln.line_type === 'disbursement' ? (
                        <label className="field" style={{ flex: '1 1 100px', marginBottom: 0 }}>
                          <span>VAT (%)</span>
                          <input
                            className="input inputNoSpinner"
                            inputMode="decimal"
                            autoComplete="off"
                            placeholder={invBillingDefaults ? String(invBillingDefaults.default_vat_percent) : '20'}
                            value={ln.vatPctStr}
                            disabled={invBusy}
                            onChange={(e) =>
                              setInvLines((prev) =>
                                prev.map((x) =>
                                  x.id === ln.id ? { ...x, vatPctStr: e.target.value.replace(/[^\d.]/g, '') } : x,
                                ),
                              )
                            }
                          />
                        </label>
                      ) : (
                        <span className="muted" style={{ fontSize: 12, alignSelf: 'flex-end', paddingBottom: 4 }}>
                          VAT-only line - amount is the VAT charge (£).
                        </span>
                      )}
                    </div>
                  </div>
                )
              })}
              <button
                type="button"
                className="btn"
                disabled={invBusy}
                onClick={() =>
                  setInvLines((prev) => [
                    ...prev,
                    {
                      id: newInvLineId(),
                      line_type: 'fee',
                      presetId: '',
                      description: '',
                      amountStr: '',
                      vatPctStr: invBillingDefaults
                        ? String(invBillingDefaults.default_vat_percent)
                        : '20',
                    },
                  ])
                }
              >
                + Add line
              </button>
            </div>
            <div
              className="card"
              style={{
                marginTop: 8,
                padding: 10,
                fontSize: 14,
                background: 'var(--surface-2, rgba(0,0,0,0.04))',
              }}
            >
              <div className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
                <span>Total fees (incl. VAT)</span>
                <strong>{pence(invoicePreviewTotals.fees)}</strong>
              </div>
              <div className="row" style={{ justifyContent: 'space-between', gap: 8, marginTop: 4 }}>
                <span>Total disbursements (incl. VAT)</span>
                <strong>{pence(invoicePreviewTotals.disb)}</strong>
              </div>
              <div className="row" style={{ justifyContent: 'space-between', gap: 8, marginTop: 4 }}>
                <span>Total tax / VAT</span>
                <strong>{pence(invoicePreviewTotals.tax)}</strong>
              </div>
              <div
                className="row"
                style={{
                  justifyContent: 'space-between',
                  gap: 8,
                  marginTop: 8,
                  paddingTop: 8,
                  borderTop: '1px solid var(--border, rgba(0,0,0,0.12))',
                }}
              >
                <span>Invoice total</span>
                <strong>{pence(invoicePreviewTotals.total)}</strong>
              </div>
            </div>
            {invErr ? <div className="error">{invErr}</div> : null}
            <div className="ledgerPostActions">
              <button type="button" className="btn" onClick={() => setInvoiceModalOpen(false)} disabled={invBusy}>
                Cancel
              </button>
              <button type="button" className="btn ledgerPostBtn" onClick={() => void submitInvoice()} disabled={invBusy}>
                {invBusy ? 'Saving…' : 'Create invoice'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <ConfirmModal
        open={voidInvoiceTarget !== null && !voidInvoiceTarget.pending}
        title="Void invoice?"
        message="This will post a reversal on the ledger. Continue?"
        confirmLabel="Void"
        cancelLabel="Cancel"
        danger
        busy={busy}
        onConfirm={() => void performVoidInvoice('')}
        onCancel={() => setVoidInvoiceTarget(null)}
      />

      <RejectWithCommentModal
        open={voidInvoiceTarget !== null && voidInvoiceTarget.pending}
        title="Reject invoice?"
        message="Remove this pending invoice and its draft ledger posting? The person who created it can be notified by e-mail."
        confirmLabel="Reject invoice"
        danger
        busy={busy}
        onConfirm={(comment) => void performVoidInvoice(comment)}
        onCancel={() => setVoidInvoiceTarget(null)}
      />

      <RejectWithCommentModal
        open={rejectTarget !== null}
        title={
          rejectTarget?.isAnticipated
            ? rejectTarget.isOwn
              ? 'Cancel anticipated payment?'
              : 'Reject anticipated payment?'
            : 'Reject posting?'
        }
        message={
          rejectTarget?.isAnticipated
            ? rejectTarget.isOwn
              ? 'Remove this anticipated payment from the ledger? It will not affect account balances.'
              : 'Remove this anticipated payment from the ledger? It will not affect account balances. The person who posted it can be notified by e-mail.'
            : 'Remove this pending posting from the ledger? The person who posted it can be notified by e-mail.'
        }
        confirmLabel={
          rejectTarget?.isAnticipated ? (rejectTarget.isOwn ? 'Cancel payment' : 'Reject') : 'Reject'
        }
        danger
        busy={busy}
        onConfirm={(comment) => rejectTarget && void rejectPair(rejectTarget.pairId, comment)}
        onCancel={() => setRejectTarget(null)}
      />

      {editPair ? (
        <EditPendingLedgerModal
          caseId={caseId}
          token={token}
          pairId={editPair.pairId}
          amountPence={editPair.amountPence}
          description={editPair.description}
          reference={editPair.reference}
          isAnticipated={editPair.isAnticipated}
          anticipatedForDate={editPair.anticipatedForDate}
          transactionDate={editPair.transactionDate}
          accountingClassification={editPair.accountingClassification}
          clientPosting={editPair.clientPosting}
          bankId={editPair.bankId}
          paymentMethod={editPair.paymentMethod}
          open
          onClose={() => setEditPair(null)}
          onSaved={() => void load()}
        />
      ) : null}
    </div>
  )
}

/**
 * Standalone wrapper rendered when the app is opened with ?ledger=<caseId>.
 * Fetches minimal case info for the title bar, then renders LedgerPage.
 */
export function LedgerStandalone({ caseId, token }: { caseId: string; token: string }) {
  const [caseRef, setCaseRef] = useState<string | null>(null)
  const [currentUserId, setCurrentUserId] = useState<string | null>(null)

  const reloadCaseRef = () => {
    void apiFetch<CaseOut>(`/cases/${caseId}`, { token })
      .then((c) => {
        const label = [c.case_number, c.client_name, c.matter_description].filter(Boolean).join(' - ')
        setCaseRef(label || caseId)
        document.title = canaryDocumentTitle(`Accounts - ${label || caseId}`)
      })
      .catch(() => {
        document.title = canaryDocumentTitle('Accounts')
      })
  }

  useEffect(() => {
    reloadCaseRef()
    apiFetch<UserPublic>('/auth/me', { token })
      .then((me) => setCurrentUserId(me.id))
      .catch(() => setCurrentUserId(null))
  }, [caseId, token])

  return (
    <div className="ledgerStandaloneShell">
      <div className="ledgerStandaloneBar">
        <span className="ledgerStandaloneLogo">Canary</span>
        {caseRef && <span className="ledgerStandaloneCase">{caseRef}</span>}
        <span className="ledgerStandaloneTitle">Accounts</span>
      </div>
      <div className="ledgerStandaloneBody">
        <LedgerPage caseId={caseId} token={token} currentUserId={currentUserId} onCaseChanged={reloadCaseRef} />
      </div>
    </div>
  )
}
