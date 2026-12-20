import { useEffect, useState } from 'react'
import { accountingToday } from './ledgerDates'
import { apiFetch } from './api'
import type { ApiError } from './api'
import type { FirmBankAccountOut, PaymentMethod } from './types/bank'
import { PAYMENT_METHOD_LABELS } from './types/bank'

export type EditPendingLedgerModalProps = {
  caseId: string
  token: string
  pairId: string
  amountPence: number
  description: string
  reference: string
  isAnticipated: boolean
  anticipatedForDate: string
  transactionDate?: string
  accountingClassification?: string | null
  clientPosting?: boolean
  bankId?: string
  paymentMethod?: PaymentMethod | ''
  open: boolean
  onClose: () => void
  onSaved: () => void
}

export function EditPendingLedgerModal({
  caseId,
  token,
  pairId,
  amountPence,
  description,
  reference,
  isAnticipated,
  anticipatedForDate,
  transactionDate = '',
  accountingClassification = null,
  clientPosting = false,
  bankId = '',
  paymentMethod = '',
  open,
  onClose,
  onSaved,
}: EditPendingLedgerModalProps) {
  const [amountStr, setAmountStr] = useState('')
  const [desc, setDesc] = useState('')
  const [ref, setRef] = useState('')
  const [expectedDate, setExpectedDate] = useState('')
  const [accountingDate, setAccountingDate] = useState('')
  const [banks, setBanks] = useState<FirmBankAccountOut[]>([])
  const [selectedBank, setSelectedBank] = useState('')
  const [classification, setClassification] = useState('')
  const [method, setMethod] = useState<PaymentMethod | ''>('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setAmountStr((amountPence / 100).toFixed(2))
    setDesc(description)
    setRef(reference)
    setExpectedDate(anticipatedForDate)
    setAccountingDate(transactionDate)
    setSelectedBank(bankId)
    setMethod(paymentMethod)
    setClassification(accountingClassification || '')
    setErr(null)
  }, [open, amountPence, description, reference, anticipatedForDate, transactionDate, bankId, paymentMethod, accountingClassification])

  useEffect(() => {
    if (!open || !clientPosting) return
    let cancelled = false
    void apiFetch<FirmBankAccountOut[]>('/accounts/banking/bank-accounts?kind=client', { token })
      .then((rows) => { if (!cancelled) setBanks(rows) })
      .catch((e: ApiError) => { if (!cancelled) setErr(e.message ?? 'Could not load bank accounts') })
    return () => { cancelled = true }
  }, [open, clientPosting, token])

  if (!open) return null

  async function save() {
    setBusy(true)
    setErr(null)
    const penceVal = Math.round(parseFloat(amountStr) * 100)
    if (!amountStr || Number.isNaN(penceVal) || penceVal <= 0) {
      setErr('Enter a valid amount greater than zero.')
      setBusy(false)
      return
    }
    if (!desc.trim()) {
      setErr('Description is required.')
      setBusy(false)
      return
    }
    if (accountingDate > accountingToday()) {
      setErr('Transaction date cannot be in the future.')
      setBusy(false)
      return
    }
    if (isAnticipated && !expectedDate) {
      setErr('Select the anticipated payment date.')
      setBusy(false)
      return
    }
    if (clientPosting && (selectedBank || method) && (!selectedBank || !method)) {
      setErr('Select both a client bank account and payment method.')
      setBusy(false)
      return
    }
    try {
      await apiFetch(`/cases/${caseId}/ledger/pairs/${pairId}`, {
        token,
        method: 'PATCH',
        json: {
          amount_pence: penceVal,
          ...(accountingDate !== transactionDate ? { transaction_date: accountingDate || null } : {}),
          description: desc.trim(),
          reference: ref.trim() || null,
          ...(clientPosting && classification ? { accounting_classification: classification } : {}),
          ...(clientPosting && selectedBank && method ? { firm_bank_account_id: selectedBank, payment_method: method } : {}),
          ...(isAnticipated ? { anticipated_for_date: expectedDate } : {}),
        },
      })
      onSaved()
      onClose()
    } catch (e) {
      setErr((e as ApiError).message ?? 'Could not save changes')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modalOverlay" role="dialog" aria-modal="true" onClick={() => !busy && onClose()}>
      <div className="modal card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 440 }}>
        <div className="paneHead">
          <h2 style={{ margin: 0, fontSize: 18 }}>
            {isAnticipated ? 'Amend anticipated payment' : 'Edit pending posting'}
          </h2>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            Close
          </button>
        </div>
        <div className="stack" style={{ marginTop: 12, gap: 12 }}>
          {clientPosting && <label className="field"><span>Accounting classification</span><select disabled={busy} value={classification} onChange={e => setClassification(e.target.value)}><option value="">Unclassified — requires review</option><option value="external">External receipt or payment</option><option value="opening">Migrated opening client balance</option></select></label>}
          {err ? <div className="error">{err}</div> : null}
          <label className="field">
            <span>Amount (£)</span>
            <input className="input" value={amountStr} onChange={(e) => setAmountStr(e.target.value)} disabled={busy} />
          </label>
          <label className="field">
            <span>Description</span>
            <input className="input" value={desc} onChange={(e) => setDesc(e.target.value)} disabled={busy} />
          </label>
          <label className="field">
            <span>Reference</span>
            <input className="input" value={ref} onChange={(e) => setRef(e.target.value)} disabled={busy} />
          </label>
          <label className="field">
            <span>Transaction date (optional)</span>
            <input className="input" type="date" value={accountingDate} max={accountingToday()} disabled={busy} onChange={e => setAccountingDate(e.target.value)} />
            <span className="muted">Set only when the money was actually received or paid. Leave blank to use the approval date. The anticipated date is not an accounting date.</span>
          </label>
          {isAnticipated ? (
            <label className="field">
              <span>Anticipated date</span>
              <input
                className="input"
                type="date"
                value={expectedDate}
                onChange={(e) => setExpectedDate(e.target.value)}
                disabled={busy}
              />
            </label>
          ) : null}
          {clientPosting ? (
            <>
              <label className="field">
                <span>Client bank account</span>
                <select value={selectedBank} onChange={(e) => setSelectedBank(e.target.value)} disabled={busy}>
                  <option value="">Select before approval…</option>
                  {selectedBank && !banks.some((b) => b.id === selectedBank) ? <option value={selectedBank}>Unavailable bank — select an active account</option> : null}
                  {banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </label>
              <label className="field">
                <span>Payment method</span>
                <select value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod | '')} disabled={busy}>
                  <option value="">Select before approval…</option>
                  {(Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[]).map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
                </select>
              </label>
            </>
          ) : null}
          <div className="row" style={{ justifyContent: 'flex-end', gap: 8 }}>
            <button type="button" className="btn" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
              {busy ? 'Saving…' : 'Save'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
