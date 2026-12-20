import {useEffect,useState} from 'react'
import {apiFetch,type ApiError} from './api'
import type {CashbookData,CashbookView} from './ClientCashbook'

export function CashbookExceptions({token,view,onBack}:{token:string;view:CashbookView;onBack:()=>void}) {
  const [refresh,setRefresh]=useState(0)
  const key=JSON.stringify([token,view,refresh])
  const [result,setResult]=useState<{key:string;data:CashbookData|null;error:string}|null>(null)
  const busy=result?.key!==key
  const book=busy?undefined:result?.data?.banks.find(b=>b.bank_id===view.bankId)
  useEffect(()=>{
    let active=true
    const q=new URLSearchParams({bank_id:view.bankId,date_to:view.dateTo})
    if(view.dateFrom)q.set('date_from',view.dateFrom)
    apiFetch<CashbookData>(`/accounts/banking/cashbook?${q}`,{token})
      .then(data=>{if(active)setResult({key,data,error:''})})
      .catch((e:ApiError)=>{if(active)setResult({key,data:null,error:e.status===403?'You do not have access to the complete cashbook for this bank. No partial findings are shown.':e.message||'Could not load cashbook checks'})})
    return()=>{active=false}
  },[token,view.bankId,view.dateFrom,view.dateTo,key])
  return <section className="reportsSection" aria-label="Cashbook integrity checks">
    <h3>{book?`${book.bank_name} — cashbook integrity`:'Cashbook integrity checks'}</h3>
    <p className="muted">Checks for the selected cashbook period ending {new Date(`${view.dateTo}T12:00:00`).toLocaleDateString('en-GB')}. These findings can affect whether its balances are reliable.</p>
    {busy?<p role="status">Loading cashbook checks…</p>:result?.error?<p role="alert" className="error">{result.error}</p>:book?<>
      {book.issues.length?<ul>{book.issues.map(issue=><li key={issue}>{issue}</li>)}</ul>:book.verified?<p>No cashbook integrity issues found.</p>:<p>Cashbook balance is provisional. Verified opening evidence is required.</p>}
      {!!book.issues.length&&<p>Review opening evidence and bank allocations in Reconciliations, or use the matter ledger for authorised posting corrections.</p>}
    </>:<p role="alert">Cashbook checks are unavailable for this bank.</p>}
    <div className="row"><button className="btn" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Refresh cashbook checks</button><button className="btn" onClick={onBack}>Back to cashbook</button></div>
  </section>
}
