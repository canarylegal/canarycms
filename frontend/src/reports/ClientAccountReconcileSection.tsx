import { useEffect, useState } from 'react'
import { apiFetch, apiUrl, applyAuthHeaders } from '../api'
import type { ClientAccountReconciliationOut } from '../types'
import { formatMoneyPence } from './utils'

/** Legacy archives remain accessible without presenting them as three-way approvals. */
export function ClientAccountReconcileSection({token, busy, setBusy, setErr, active}: {
  token: string; busy: boolean; setBusy: (v:boolean) => void; setErr: (v:string|null) => void; active:boolean
}) {
  const [rows, setRows] = useState<ClientAccountReconciliationOut[]>([])
  useEffect(() => {
    if (!active) return
    let live = true
    void apiFetch<ClientAccountReconciliationOut[]>('/reports/reconciliations', {token}).then(r => { if(live) setRows(r) }).catch(e => { if(live) setErr(e.message) })
    return () => { live=false }
  }, [token, active, setErr])
  async function download(row: ClientAccountReconciliationOut) {
    setBusy(true);setErr(null)
    try {
      const headers=new Headers();applyAuthHeaders(headers,token)
      const res=await fetch(apiUrl(`/reports/reconciliations/${row.id}/report.docx`),{headers})
      if(!res.ok) throw new Error((await res.json()).detail || 'Download failed')
      const url=URL.createObjectURL(await res.blob());const a=document.createElement('a');a.href=url;a.download=`legacy-reconciliation-${row.period_end_date}.docx`;a.click();URL.revokeObjectURL(url)
    } catch(e) { setErr((e as Error).message) } finally {setBusy(false)}
  }
  return <section className="reportsSection"><p>Original firm-wide records. These are not approved three-way reconciliations. Prepare new statements in the three-way workflow above.</p>
    <table className="reportsTable"><thead><tr><th>Period end</th><th>Client ledger</th><th>Bank balance</th><th>Difference</th><th>Status</th><th>Original report</th></tr></thead><tbody>{rows.map(row=><tr key={row.id}><td>{row.period_end_date}</td><td>{formatMoneyPence(row.ledger_client_total_pence)}</td><td>{formatMoneyPence(row.bank_statement_balance_pence)}</td><td>{formatMoneyPence(row.difference_pence)}</td><td>{row.status}</td><td><button className="btn" disabled={busy} onClick={()=>void download(row)}>Download legacy report</button></td></tr>)}</tbody></table>
  </section>
}
