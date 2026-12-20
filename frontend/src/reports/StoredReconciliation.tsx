import {useEffect,useState} from 'react'
import {apiFetch,apiUrl,applyAuthHeaders} from '../api'
import {formatMoneyPence,reconciliationReportKind as reportKind} from './utils'
import type {StoredReport} from './ReconciliationRegister'

type Original={notes?:string;balances?:{statement_balance_pence:number;ledger_total_pence:number;unpresented_total_pence:number;unmatched_statement_total_pence:number;difference_pence:number};bank_statement_balance_pence?:number;ledger_client_total_pence?:number;ledger_office_total_pence?:number;difference_pence?:number}
export function StoredReconciliation({token,item,onBack}: {token:string;item:StoredReport;onBack:()=>void}) {
  const [data,setData]=useState<Original|null>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  useEffect(()=>{let active=true;void apiFetch<Original>(item.source==='bank'?`/reports/three-way/${item.id}`:`/reports/reconciliations/${item.id}`,{token}).then(r=>{if(active)setData(r)}).catch(e=>{if(active)setError(e.message)});return()=>{active=false}},[item,token])
  async function download(){setBusy(true);setError('');try{
    const headers=new Headers();applyAuthHeaders(headers,token)
    const response=await fetch(apiUrl(item.source==='bank'?`/reports/three-way/${item.id}/report`:`/reports/reconciliations/${item.id}/report.docx`),{headers})
    if(!response.ok)throw new Error((await response.json()).detail||'Download failed')
    const url=URL.createObjectURL(await response.blob()),a=document.createElement('a');a.href=url;a.download=`reconciliation-${item.date}.${item.source==='firm'?'docx':item.status==='approved'?'zip':'html'}`;a.click();URL.revokeObjectURL(url)
  }catch(e){setError((e as Error).message)}finally{setBusy(false)}}
  const values:[string,number][] = data ? data.balances ? [
    ['Bank statement balance',data.balances.statement_balance_pence],['Client ledger total',data.balances.ledger_total_pence],['Unpresented total',data.balances.unpresented_total_pence],['Unmatched statement total',data.balances.unmatched_statement_total_pence],['Difference',data.balances.difference_pence],
  ] : [['Bank statement balance',data.bank_statement_balance_pence!],['Client ledger total',data.ledger_client_total_pence!],['Office ledger total',data.ledger_office_total_pence!],['Difference',data.difference_pence!]] : []
  return <section className="reportsSection stack threeWay" aria-label="Stored reconciliation">
    <button className="btn" onClick={onBack} disabled={busy}>Back to reports</button>
    <h2>{item.bank_name} · {new Date(`${item.date}T12:00:00`).toLocaleDateString('en-GB')}</h2>
    <p>{reportKind(item)} · {item.status==='approved'?'Approved':'Draft'}. Prepared by {item.prepared_by}.{item.approved_by&&` Approved by ${item.approved_by}.`}</p>
    <p>This report retains its original format. It is not an approved three-way reconciliation.</p>
    {item.status==='draft'&&<p>This draft uses the previous reporting format. Start a new reconciliation from the report list to prepare a three-way statement.</p>}
    {error&&<p role="alert" className="error">{error}</p>}
    {!data&&!error&&<p role="status">Loading report…</p>}
    {data&&<><table className="reportsTable threeWayBalances"><tbody>{values.map(([label,value])=><tr key={label}><th>{label}</th><td>{formatMoneyPence(value)}</td></tr>)}</tbody></table>{data.notes&&<p>{data.notes}</p>}<button className="btn primary" disabled={busy} onClick={()=>void download()}>Download original report</button></>}
  </section>
}
