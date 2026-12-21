import {useEffect,useState} from 'react'
import {apiFetch,type ApiError} from './api'
import {accountingToday} from './ledgerDates'
import type {CashbookData,CashbookView} from './ClientCashbook'

type BankBook=CashbookData['banks'][number]
export function CashbookExceptions({token,view,onBack,onAll,refreshVersion=0,shared,onRefresh,onOpening,onReconcile}:{token:string;view?:CashbookView;onBack:()=>void;onAll?:()=>void;refreshVersion?:number;shared?:{busy:boolean;data:CashbookData|null;error:string};onRefresh?:()=>void;onOpening?:(bankId:string)=>void;onReconcile?:()=>void}) {
  const [refresh,setRefresh]=useState(0)
  const dateTo=view?.dateTo||accountingToday()
  const key=JSON.stringify([token,view,refresh,refreshVersion,dateTo])
  const [result,setResult]=useState<{key:string;data:CashbookData|null;error:string}|null>(null)
  const usesShared=!view&&Boolean(shared)
  const current=usesShared&&shared?shared:{busy:result?.key!==key,data:result?.key===key?result.data:null,error:result?.key===key?result.error:''}
  const busy=current.busy
  const banks=busy?[]:current.data?.banks||[]
  const active=banks.filter(b=>(!b.verified||b.issues.length>0)&&!b.warning_dismissed)
  const dismissed=banks.filter(b=>b.warning_dismissed)
  useEffect(()=>{
    if(usesShared)return
    let active=true
    const q=new URLSearchParams()
    if(view?.bankId)q.set('bank_id',view.bankId)
    q.set('date_to',dateTo)
    if(view?.dateFrom)q.set('date_from',view.dateFrom)
    apiFetch<CashbookData>(`/accounts/banking/cashbook?${q}`,{token})
      .then(data=>{if(active)setResult({key,data,error:''})})
      .catch((e:ApiError)=>{if(active)setResult({key,data:null,error:e.status===403?'You do not have access to the complete cashbook for these checks. No partial findings are shown.':e.message||'Could not load cashbook checks'})})
    return()=>{active=false}
  },[token,view,dateTo,key,usesShared])
  return <section className="reportsSection" aria-label="Cashbook integrity checks">
    <h3>Cashbook integrity checks</h3>
    <p className="muted">{view?'Checks for the selected bank and cashbook period':'Checks for all client banks'} ending {new Date(`${dateTo}T12:00:00`).toLocaleDateString('en-GB')}. These findings can affect whether balances are reliable.</p>
    {busy?<p role="status">Loading cashbook checks…</p>:current.error?<p role="alert" className="error">{current.error}</p>:<>
      {!active.length&&<p>{dismissed.length?'No undismissed cashbook warnings. Dismissed findings remain available below.':'No cashbook integrity issues found.'}</p>}
      {active.map(book=><section key={`${book.bank_id}-${book.warning_key}`} className="reportsSection" aria-label={`${book.bank_name} cashbook warning`}>
        <h4>{book.bank_name}</h4><p><strong>Cashbook balance is provisional.</strong></p>
        <Findings book={book} />
        <div className="row">{onOpening&&<button className="btn" onClick={()=>onOpening(book.bank_id)}>Review opening balances</button>}{onReconcile&&<button className="btn" onClick={onReconcile}>Review reconciliation</button>}</div>
        {book.warning_key&&<DismissWarning token={token} book={book} view={view} dateTo={dateTo} onDismissed={()=>{setRefresh(n=>n+1);onRefresh?.()}} />}
      </section>)}
      {!!dismissed.length&&<details><summary>Dismissed cashbook warnings ({dismissed.length})</summary>
        {dismissed.map(book=><section key={book.bank_id} className="reportsSection"><h4>{book.bank_name}</h4>
          <p>Dismissed by {book.warning_dismissal?.by} on {book.warning_dismissal?.at?new Date(book.warning_dismissal.at).toLocaleString('en-GB'):'—'}.</p>
          <p>{book.warning_dismissal?.reason}</p><p>Dismissal does not verify the balance or resolve the underlying findings.</p><Findings book={book} />
        </section>)}
      </details>}
    </>}
    <div className="row">{!onRefresh&&<button className="btn" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Refresh cashbook checks</button>}{view&&onAll&&<button className="btn" onClick={onAll}>All client banks</button>}<button className="btn" onClick={onBack}>Back to cashbook</button></div>
  </section>
}
function Findings({book}:{book:BankBook}){
  return <><ul>{book.issues.map(issue=><li key={issue}>{issue}</li>)}</ul><p>Review opening evidence in Bank accounts, matching in Reconciliations, or use the matter ledger for authorised posting corrections.</p></>
}
function DismissWarning({token,book,view,dateTo,onDismissed}:{token:string;book:BankBook;view?:CashbookView;dateTo:string;onDismissed:()=>void}){
  const [open,setOpen]=useState(false),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('')
  return open?<form className="stack" style={{maxWidth:640,gap:12}} onSubmit={async e=>{
    e.preventDefault();setBusy(true);setError('')
    try{await apiFetch('/accounts/banking/cashbook/dismiss-warning',{token,method:'POST',json:{bank_id:book.bank_id,warning_key:book.warning_key,date_from:view?.dateFrom||null,date_to:dateTo,reason:reason.trim()}});onDismissed()}
    catch(e){setError((e as ApiError).message||'Could not dismiss warning')}
    finally{setBusy(false)}
  }}>
    <p>This dismisses the current warning for the firm and records your reason in the administrator’s audit log. It does not verify balances or change accounting controls. Changed findings will be shown again.</p>
    <label>Reason for dismissal<textarea value={reason} maxLength={1000} required disabled={busy} onChange={e=>setReason(e.target.value)} autoFocus /></label>
    {error&&<p role="alert" className="error">{error}</p>}
    <div className="row"><button type="button" className="btn" disabled={busy} onClick={()=>setOpen(false)}>Cancel</button><button className="btn primary" disabled={busy||!reason.trim()}>{busy?'Dismissing…':'Confirm dismissal'}</button></div>
  </form>:<button className="btn" onClick={()=>setOpen(true)}>Dismiss warning</button>
}
