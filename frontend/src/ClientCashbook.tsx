import { useEffect, useRef, useState } from 'react'
import { apiFetch, type ApiError } from './api'
import type { FirmBankAccountOut } from './types/bank'
import { csvCell } from './cashbookCsv'
import { accountingToday } from './ledgerDates'
import { formatMoneyPence as money } from './reports/utils'

type Entry = { pair_id:string;case_id:string;case_number:string;client_name:string;description:string;reference:string|null;date:string;amount_pence:number;running_balance_pence:number;matching_status:string;classification:string|null;entered_at:string;approved_at:string|null }
type BankBook = {warning_key?:string|null;warning_dismissed?:boolean;warning_dismissal?:{at:string;by:string;reason:string}|null;bank_id:string;bank_name:string;last4:string|null;is_active:boolean;current_balance_pence:number;current_as_of:string;opening_date:string|null;opening_balance_pence:number;closing_balance_pence:number;receipts_pence:number;payments_pence:number;verified:boolean;issues:string[];last_reconciled_date:string|null;last_statement_balance_pence:number|null;entries:Entry[]}
export type CashbookData = {as_of:string;date_from:string|null;date_to:string;banks:BankBook[]}
const day = (s:string) => new Date(`${s}T12:00:00`).toLocaleDateString('en-GB')
export type CashbookView = {bankId:string;dateFrom:string;dateTo:string;search?:string;direction?:string}
export function ClientCashbook({token,onOpenCase,onReviewIssues,initialView,onViewChange}:{token:string;onOpenCase:(id:string)=>void;onReviewIssues:(view:CashbookView)=>void;initialView?:CashbookView;onViewChange?:(view:CashbookView)=>void}) {
  const [optionsResult,setOptionsResult]=useState<{token:string;rows:FirmBankAccountOut[];error:string}|null>(null)
  const [result,setResult]=useState<{key:string;data:CashbookData|null;error:string}|null>(null)
  const [from,setFrom]=useState(initialView?.dateFrom||''),[to,setTo]=useState(initialView?.dateTo||accountingToday()),[bank,setBank]=useState(initialView?.bankId||''),[search,setSearch]=useState(initialView?.search||''),[direction,setDirection]=useState(initialView?.direction||''),[refresh,setRefresh]=useState(0)
  const [selection,setSelection]=useState<{key:string;id:string}|null>(null)
  const optionsReady=optionsResult?.token===token
  const bankOptions=optionsReady?optionsResult.rows:[]
  const selectedBank=bankOptions.find(b=>b.id===bank)||bankOptions.find(b=>b.is_active&&b.is_default)||bankOptions.find(b=>b.is_active)||bankOptions[0]
  const bankId=selectedBank?.id||''
  useEffect(()=>{if(bankId)onViewChange?.({bankId,dateFrom:from,dateTo:to,search,direction})},[bankId,from,to,search,direction,onViewChange])
  useEffect(()=>{let active=true
    apiFetch<FirmBankAccountOut[]>('/accounts/banking/bank-accounts?kind=client&active_only=false',{token})
      .then(rows=>{if(active)setOptionsResult({token,rows,error:''})})
      .catch(e=>{if(active)setOptionsResult({token,rows:[],error:e.message||'Could not load client banks'})})
    return()=>{active=false}
  },[token,refresh])
  const requestKey=JSON.stringify([token,from,to,refresh,bankId])
  const busy=!optionsReady||Boolean(bankId&&result?.key!==requestKey)
  const data=busy||!bankId?null:result?.data
  const error=optionsReady&&optionsResult.error?optionsResult.error:busy?'':bankId?result?.error:''
  useEffect(()=>{if(!bankId)return;let active=true
    const q=new URLSearchParams({date_to:to,bank_id:bankId});if(from)q.set('date_from',from)
    apiFetch<CashbookData>(`/accounts/banking/cashbook?${q}`,{token})
      .then(data=>{if(active)setResult({key:requestKey,data,error:''})})
      .catch(e=>{if(active)setResult({key:requestKey,data:null,error:(e as ApiError).status===403?'Cashbook access is restricted. Choose an authorised bank or ask an administrator to review access. No partial balances are shown.':e.message||'Could not load cashbook'})})
    return()=>{active=false}
  },[token,from,to,bankId,requestKey])
  const books=data?.banks.filter(b=>b.bank_id===bankId)||[]
  const book=books[0]
  const selectedEntry=selection?.key===requestKey?book?.entries.find(e=>e.pair_id===selection.id):undefined
  const visible=(b:BankBook)=>b.entries.filter(e=>(!direction||(direction==='in'?e.amount_pence>0:e.amount_pence<0))&&[e.case_number,e.client_name,e.description,e.reference].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  function download(){const rows:(string|number)[][]=[['Bank','Transaction date','Matter','Client','Description','Reference','Classification','Receipt (£)','Payment (£)','Bank running balance (£)','Entered','Approved']]
    for(const b of books)for(const e of visible(b))rows.push([b.bank_name,e.date,e.case_number,e.client_name,e.description,e.reference||'',e.classification||'',Math.max(e.amount_pence,0)/100,Math.max(-e.amount_pence,0)/100,e.running_balance_pence/100,e.entered_at,e.approved_at||''])
    const url=URL.createObjectURL(new Blob(['\uFEFF'+rows.map(r=>r.map(csvCell).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=`client-cashbook-${to}.csv`;a.click();URL.revokeObjectURL(url)
  }
  return <section className="clientCashbook" aria-label="Client cashbook">
    <section className="cashbookBank" aria-label={selectedBank?`Cashbook for ${selectedBank.name}`:'Choose a client bank'}>
      <div className="cashbookHeader">
        <label className="cashbookBankPicker">Client bank<select value={bankId} disabled={!bankOptions.length} onChange={e=>setBank(e.target.value)}>
          {!bankOptions.length&&<option value="">{optionsReady?'No client banks available':'Loading client banks…'}</option>}
          {bankOptions.map(b=><option key={b.id} value={b.id}>{b.name}{b.account_number_last4?` · ${b.account_number_last4}`:''}{!b.is_active?' (inactive)':''}</option>)}
        </select></label>
        {book&&<div className="cashbookBalances"><span>Current cashbook balance · {day(book.current_as_of)}</span><strong>{money(book.current_balance_pence)}</strong><small>Recorded balance, not a live bank balance</small></div>}
      </div>
      <div className="cashbookFilters">
        <label>Transactions from<input type="date" value={from} max={to} onChange={e=>setFrom(e.target.value)} /></label>
        <label>Transactions to<input type="date" value={to} max={accountingToday()} onChange={e=>setTo(e.target.value)} /></label>
        <label className="cashbookSearch">Search cashbook<input type="search" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Matter, client, reference or description" /></label>
      </div>
      <div className="cashbookTools">
        <details className="cashbookMoreFilters"><summary>More filters{direction?' · active':''}</summary><div className="cashbookFilters">
          <label>Money direction<select value={direction} onChange={e=>setDirection(e.target.value)}><option value="">Receipts and payments</option><option value="in">Receipts / increases</option><option value="out">Payments / decreases</option></select></label>
        </div></details>
        <div className="cashbookActions"><button className="btn" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Refresh cashbook</button><button className="btn" onClick={()=>{setSearch('');setDirection('');setFrom('');setTo(accountingToday())}}>Clear filters</button><button className="btn" disabled={busy||!book} onClick={download}>Export displayed entries</button></div>
      </div>
      {busy&&<p role="status">Loading cashbook…</p>}{error&&<p role="alert" className="error">{error}</p>}
      {!busy&&!error&&!bankOptions.length&&<p>No client bank accounts configured.</p>}
      {!busy&&!error&&bankId&&!book&&<p role="alert">No cashbook available for this bank. Refresh or choose another bank.</p>}
      {book&&<>
        {(!book.verified||book.issues.length>0)&&!book.warning_dismissed&&<p className="cashbookProvisional" role="note"><strong>Cashbook balance is provisional.</strong>{' '}<button type="button" className="cashbookEntryButton" onClick={()=>onReviewIssues({bankId:book.bank_id,dateFrom:from,dateTo:to})}>Review in Exceptions</button></p>}
        <p className="cashbookEntryCount">{visible(book).length} of {book.entries.length} entries in the selected period.{(search||direction)&&' Balances include entries hidden by these filters.'}</p>
        <div className="threeWaySchedule cashbookSchedule" role="region" aria-label={`${book.bank_name} cashbook entries`} tabIndex={0}><table className="reportsTable"><thead><tr><th>Transaction date</th><th>Matter / client</th><th>Description / reference</th><th>Money in (£)</th><th>Money out (£)</th><th>Running balance</th></tr></thead><tbody>
          <tr className="cashbookBalanceRow"><th scope="row" colSpan={5}>Opening balance for displayed period{data!.date_from&&<small>Before {day(data!.date_from)}</small>}</th><td>{money(book.opening_balance_pence)}</td></tr>
          {visible(book).map(e=><tr key={e.pair_id} data-cashbook-entry="true"><td>{day(e.date)}</td><td>{e.case_number}<small className="matchingDetail">{e.client_name}</small></td><td><button type="button" className="cashbookEntryButton" aria-label={`View transaction: ${e.description}`} onClick={()=>setSelection({key:requestKey,id:e.pair_id})}>{e.description}</button><small className="matchingDetail">{e.reference}</small></td><td>{e.amount_pence>0?money(e.amount_pence):'—'}</td><td>{e.amount_pence<0?money(-e.amount_pence):'—'}</td><td>{money(e.running_balance_pence)}</td></tr>)}
          {!visible(book).length&&<tr><td colSpan={6}>No cashbook entries match these filters.</td></tr>}
          <tr className="cashbookBalanceRow"><th scope="row" colSpan={5}>Closing cashbook balance · {day(data!.date_to)}</th><td>{money(book.closing_balance_pence)}</td></tr>
        </tbody></table></div>
      </>}
    </section>
    {selectedEntry&&book&&<CashbookEntryDialog entry={selectedEntry} bankName={book.bank_name} onClose={()=>setSelection(null)} onOpenCase={onOpenCase} />}
  </section>
}

function CashbookEntryDialog({entry,bankName,onClose,onOpenCase}:{entry:Entry;bankName:string;onClose:()=>void;onOpenCase:(id:string)=>void}) {
  const dialog=useRef<HTMLDialogElement>(null)
  useEffect(()=>{
    const el=dialog.current,trigger=document.activeElement instanceof HTMLElement?document.activeElement:null
    if(el&&!el.open){if(el.showModal)el.showModal();else el.setAttribute('open','')}
    return()=>{if(el?.open&&el.close)el.close();if(trigger?.isConnected)trigger.focus()}
  },[])
  return <dialog ref={dialog} className="matchingDialog cashbookEntryDialog" aria-label="Cashbook transaction details" onCancel={e=>{e.preventDefault();onClose()}}>
    <div className="row matchingDialogHeader"><h2>Transaction details</h2><button className="btn" onClick={onClose}>Close details</button></div>
    <p><strong>{entry.description}</strong></p>
    <dl className="cashbookEntryFacts">
      <dt>Client bank</dt><dd>{bankName}</dd><dt>Transaction date</dt><dd>{day(entry.date)}</dd>
      <dt>Matter / client</dt><dd>{entry.case_number} · {entry.client_name}</dd><dt>Reference</dt><dd>{entry.reference||'Not recorded'}</dd>
      <dt>{entry.amount_pence>0?'Money in':'Money out'}</dt><dd>{money(Math.abs(entry.amount_pence))}</dd><dt>Running balance</dt><dd>{money(entry.running_balance_pence)}</dd>
      <dt>Classification</dt><dd>{entry.classification?.replaceAll('_',' ')||'Not recorded'}</dd>
      <dt>Entered</dt><dd>{new Date(entry.entered_at).toLocaleString('en-GB')}</dd><dt>Approved</dt><dd>{entry.approved_at?new Date(entry.approved_at).toLocaleString('en-GB'):'Legacy time not recorded'}</dd>
    </dl>
    <p className="muted">Open the matter ledger for the full audit history and authorised correction controls.</p>
    <button className="btn" onClick={()=>{onClose();onOpenCase(entry.case_id)}}>Open ledger</button>
  </dialog>
}
