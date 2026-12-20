import { useCallback, useEffect, useRef, useState } from 'react'
import { requestKey } from './requestKey'
import { apiFetch, apiUrl, applyAuthHeaders, type ApiError } from './api'
import type {
  ClientAccountEomOut,
  FirmBankAccountOut,
  InterMatterJournalOut,
  XeroExportOut,
  XeroSettingsOut,
} from './types/bank'
import { defaultPeriodEndDate, formatMoneyPence, parsePoundsToPence } from './reports/utils'

function pence(p: number) {
  return formatMoneyPence(p)
}

export function AccountsBankingPanel({
  section = 'all',
  token,
  busy,
  setBusy,
  setErr,
  active,
}: {
  section?: 'all' | 'transfers' | 'exports'
  token: string
  busy: boolean
  setBusy: (v: boolean) => void
  setErr: (v: string | null) => void
  active: boolean
}) {
  const loadSequence = useRef(0)
  const [banks, setBanks] = useState<FirmBankAccountOut[]>([])
  const [bankId, setBankId] = useState('')
  const bankIdRef = useRef(bankId)
  bankIdRef.current = bankId
  const [eoms, setEoms] = useState<ClientAccountEomOut[]>([])
  const [journals, setJournals] = useState<InterMatterJournalOut[]>([])
  const [periodEnd, setPeriodEnd] = useState(defaultPeriodEndDate)
  const [xero, setXero] = useState<XeroSettingsOut | null>(null)
  const [exports, setExports] = useState<XeroExportOut[]>([])
  const [xeroFrom, setXeroFrom] = useState('')
  const [xeroTo, setXeroTo] = useState('')
  const journalRequest = useRef<{ payload: string; key: string } | null>(null)
  const [journalFrom, setJournalFrom] = useState('')
  const [journalTo, setJournalTo] = useState('')
  const [journalAmt, setJournalAmt] = useState('')
  const [journalDesc, setJournalDesc] = useState('')
  const [msg, setMsg] = useState<string | null>(null)

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current
    setErr(null)
    try {
      const b = await apiFetch<FirmBankAccountOut[]>('/accounts/banking/bank-accounts?kind=client', { token })
      if (sequence !== loadSequence.current) return
      setBanks(b)
      const selectedId = bankIdRef.current
      const id = selectedId && b.some((x) => x.id === selectedId) ? selectedId : b.find((x) => x.is_default)?.id || b[0]?.id || ''
      if (id !== selectedId) {
        bankIdRef.current = id
        setBankId(id)
      }
      if (!id) {
        setEoms([])
        return
      }
      const [e, j, xs, xe] = await Promise.all([
        apiFetch<ClientAccountEomOut[]>(`/accounts/banking/eom?firm_bank_account_id=${id}`, { token }),
        apiFetch<InterMatterJournalOut[]>('/accounts/banking/journals', { token }),
        apiFetch<XeroSettingsOut>('/accounts/banking/xero/settings', { token }),
        apiFetch<XeroExportOut[]>('/accounts/banking/xero/exports', { token }),
      ])
      if (sequence !== loadSequence.current) return
      setEoms(e)
      setJournals(j)
      setXero(xs)
      setExports(xe)
    } catch (e) {
      if (sequence === loadSequence.current) setErr((e as ApiError).message ?? 'Could not load transfers and exports')
    }
  }, [token, setErr])

  useEffect(() => {
    if (!active) return
    void load()
    return () => { loadSequence.current += 1 }
  }, [active, load])

  async function runEom() {
    if (!bankId) return
    setBusy(true)
    setErr(null)
    try {
      await apiFetch('/accounts/banking/eom', {
        token,
        method: 'POST',
        json: { firm_bank_account_id: bankId, period_end_date: periodEnd },
      })
      await load()
    } catch (e) {
      setErr((e as ApiError).message ?? 'EOM failed')
    } finally {
      setBusy(false)
    }
  }

  async function createJournal() {
    const amt = parsePoundsToPence(journalAmt)
    if (!journalFrom || !journalTo || amt === null || !journalDesc.trim()) {
      setErr('Journal needs from/to matter ids, amount, and description')
      return
    }
    const payload = {
      from_case_id: journalFrom.trim(),
      to_case_id: journalTo.trim(),
      amount_pence: amt,
      description: journalDesc.trim(),
      firm_bank_account_id: bankId || null,
    }
    const requestPayload = JSON.stringify(payload)
    if (journalRequest.current?.payload !== requestPayload) {
      journalRequest.current = { payload: requestPayload, key: requestKey() }
    }
    setBusy(true)
    setErr(null)
    try {
      await apiFetch('/accounts/banking/journals', {
        token,
        method: 'POST',
        json: { ...payload, idempotency_key: journalRequest.current.key },
      })
      journalRequest.current = null
      setJournalDesc('')
      setJournalAmt('')
      await load()
    } catch (e) {
      setErr((e as ApiError).message ?? 'Journal failed')
    } finally {
      setBusy(false)
    }
  }

  async function saveXero() {
    if (!xero) return
    setBusy(true)
    try {
      const s = await apiFetch<XeroSettingsOut>('/accounts/banking/xero/settings', {
        token,
        method: 'PUT',
        json: xero,
      })
      setXero(s)
      setMsg('Xero settings saved')
    } catch (e) {
      setErr((e as ApiError).message ?? 'Save failed')
    } finally {
      setBusy(false)
    }
  }

  async function runXeroExport() {
    if (!xeroFrom || !xeroTo) {
      setErr('Set Xero export period')
      return
    }
    setBusy(true)
    try {
      const row = await apiFetch<XeroExportOut>('/accounts/banking/xero/exports', {
        token,
        method: 'POST',
        json: { period_from: xeroFrom, period_to: xeroTo },
      })
      setMsg(`Xero CSV ready (${row.row_count} rows)`)
      await load()
    } catch (e) {
      setErr((e as ApiError).message ?? 'Export failed')
    } finally {
      setBusy(false)
    }
  }

  async function downloadXero(id: string, filename: string) {
    const headers = new Headers()
    applyAuthHeaders(headers, token)
    const res = await fetch(apiUrl(`/accounts/banking/xero/exports/${id}/download`), { headers })
    if (!res.ok) return
    const blob = await res.blob()
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = filename
    a.click()
    URL.revokeObjectURL(a.href)
  }

  async function downloadEom(id: string, filename: string) {
    const headers = new Headers()
    applyAuthHeaders(headers, token)
    const res = await fetch(apiUrl(`/accounts/banking/eom/${id}/download`), { headers })
    if (!res.ok) {
      setErr('Download failed')
      return
    }
    const blob = await res.blob()
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = filename
    a.click()
    URL.revokeObjectURL(a.href)
  }

  if (!active) return null

  return (
    <div className="stack accountsBankingPanel" style={{ gap: 24 }}>
      {msg ? <div className="ok">{msg}</div> : null}

      <div className="accountsBankingFields">
        <label className="stack" style={{ gap: 4 }}>
          <span>Client bank</span>
          <select className="input" value={bankId} onChange={(e) => {
            loadSequence.current += 1
            bankIdRef.current = e.target.value
            setBankId(e.target.value)
            setEoms([])
            setMsg(null)
            void load()
          }} disabled={busy}>
            {banks.length === 0 ? <option value="">No banks configured</option> : null}
            {banks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}{b.is_active === false ? ' (inactive)' : ''}
              </option>
            ))}
          </select>
        </label>
      </div>

      {section !== 'transfers' && <section className="stack" style={{ gap: 12 }}>
        <h3 style={{ margin: 0 }}>End-of-month exports</h3>
        <div className="accountsBankingFields">
          <label className="stack" style={{ gap: 4 }}>
            <span>Period end</span>
            <input type="date" className="input" value={periodEnd} onChange={(e) => setPeriodEnd(e.target.value)} />
          </label>
          <button type="button" className="btn" disabled={busy || !bankId} onClick={() => void runEom()}>
            Generate EOM pack
          </button>
        </div>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {eoms.map((e) => (
            <li key={e.id}>
              {e.period_end_date} - {e.filename}{' '}
              <button type="button" className="btn" onClick={() => void downloadEom(e.id, e.filename)}>
                Download
              </button>
            </li>
          ))}
        </ul>
      </section>}

      {section !== 'exports' && <section className="stack" style={{ gap: 12 }}>
        <h3 style={{ margin: 0 }}>Inter-matter client journal</h3>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input
            className="input"
            placeholder="From case id"
            value={journalFrom}
            onChange={(e) => setJournalFrom(e.target.value)}
          />
          <input
            className="input"
            placeholder="To case id"
            value={journalTo}
            onChange={(e) => setJournalTo(e.target.value)}
          />
          <input
            className="input"
            placeholder="Amount £"
            value={journalAmt}
            onChange={(e) => setJournalAmt(e.target.value)}
          />
          <input
            className="input"
            placeholder="Description"
            value={journalDesc}
            onChange={(e) => setJournalDesc(e.target.value)}
          />
          <button type="button" className="btn primary" disabled={busy} onClick={() => void createJournal()}>
            Post journal
          </button>
        </div>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {journals.slice(0, 20).map((j) => (
            <li key={j.id}>
              {pence(j.amount_pence)} - {j.description} ({j.from_case_id.slice(0, 8)} → {j.to_case_id.slice(0, 8)})
            </li>
          ))}
        </ul>
      </section>}

      {section !== 'transfers' && <section className="stack" style={{ gap: 12 }}>
        <h3 style={{ margin: 0 }}>Xero journal export</h3>
        <p className="muted" style={{ margin: 0 }}>
          Exports office ledger activity as a CSV for manual import into Xero (nominal codes below).
        </p>
        {xero ? (
          <div className="accountsBankingFields">
            <label className="stack"><span>Income code</span><input
              className="input"
              value={xero.office_income_code || ''}
              onChange={(e) => setXero({ ...xero, office_income_code: e.target.value })}
            /></label>
            <label className="stack"><span>Bank code</span><input
              className="input"
              value={xero.office_bank_code || ''}
              onChange={(e) => setXero({ ...xero, office_bank_code: e.target.value })}
            /></label>
            <label className="stack"><span>VAT code</span><input
              className="input"
              value={xero.vat_code || ''}
              onChange={(e) => setXero({ ...xero, vat_code: e.target.value })}
            /></label>
            <button type="button" className="btn" disabled={busy} onClick={() => void saveXero()}>
              Save codes
            </button>
          </div>
        ) : null}
        <div className="accountsBankingFields">
          <label className="stack"><span>Transactions from</span><input type="date" className="input" value={xeroFrom} onChange={(e) => setXeroFrom(e.target.value)} /></label>
          <label className="stack"><span>Transactions to</span><input type="date" className="input" value={xeroTo} onChange={(e) => setXeroTo(e.target.value)} /></label>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void runXeroExport()}>
            Generate CSV
          </button>
        </div>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {exports.map((x) => (
            <li key={x.id}>
              {x.period_from} → {x.period_to} ({x.row_count} rows){' '}
              <button type="button" className="btn" onClick={() => void downloadXero(x.id, x.filename)}>
                Download
              </button>
            </li>
          ))}
        </ul>
      </section>}
    </div>
  )
}
