import {requestKey} from './requestKey'
import {useRef,useState} from 'react'
import {apiFetch} from './api'
import {fetchCaseSearch} from './apiSearch'
import type {CaseOut} from './types'

export function OpeningMigrationForm({token,bankId,asOf,onPosted}:{token:string;bankId:string;asOf:string;onPosted:()=>void}){
 const [q,setQ]=useState(''),[cases,setCases]=useState<CaseOut[]>([]),[matter,setMatter]=useState<CaseOut|null>(null),[amount,setAmount]=useState(''),[direction,setDirection]=useState('credit'),[classification,setClassification]=useState('opening'),[date,setDate]=useState(asOf),[description,setDescription]=useState(''),[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('')
 const receipt=useRef<{fingerprint:string;id:string}|null>(null)
 const pence=/^\d+(\.\d{1,2})?$/.test(amount.trim())?Math.round(Number(amount)*100):0
 async function search(){setBusy(true);setError('');try{setCases(await fetchCaseSearch(token,{q:q.trim(),limit:12}))}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 async function post(){setBusy(true);setError('');const data={case_id:matter!.id,as_of:asOf,reason,posting:{description,amount_pence:pence,client_direction:direction,firm_bank_account_id:bankId,payment_method:classification==='opening'?'journal':'other',accounting_classification:classification,transaction_date:date}},fingerprint=JSON.stringify(data);if(receipt.current?.fingerprint!==fingerprint)receipt.current={fingerprint,id:requestKey()};try{await apiFetch('/accounts/setup/postings',{token,method:'POST',json:{...data,idempotency_key:receipt.current.id}});setAmount('');setDescription('');setReason('');receipt.current=null;onPosted()}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 return <details className="threeWayReview"><summary>Record a missing opening or outstanding entry</summary><p>Only use this for an entry missing from the existing client ledger. A nominated reconciliation approver with client-posting permission must authorise it. Dates, overdraft checks, period locks and audit history still apply.</p><fieldset className="stack" disabled={busy}>
 <div className="row wrap"><label>Find migration matter<input value={q} onChange={e=>setQ(e.target.value)} /></label><button type="button" className="btn" disabled={q.trim().length<2} onClick={()=>void search()}>Find matter</button></div>
 {cases.map(c=><button type="button" className="btn" key={c.id} onClick={()=>{setMatter(c);setCases([])}}>{c.case_number} · {c.client_name||c.matter_description}</button>)}
 {matter&&<p>Selected matter: <strong>{matter.case_number}</strong></p>}
 <div className="cashbookFilters"><label>Migration entry type<select value={classification} onChange={e=>setClassification(e.target.value)}><option value="opening">Opening client balance</option><option value="external">Outstanding external receipt or payment</option></select></label><label>Migration direction<select value={direction} onChange={e=>setDirection(e.target.value)}><option value="credit">Credit / receipt</option><option value="debit">Debit / payment</option></select></label><label>Migration amount (£)<input inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)} /></label><label>Migration transaction date<input type="date" max={asOf} value={date} onChange={e=>setDate(e.target.value)} /></label></div>
 <label>Migration description<input maxLength={500} value={description} onChange={e=>setDescription(e.target.value)} /></label><label>Migration authorisation reason<textarea maxLength={2000} value={reason} onChange={e=>setReason(e.target.value)} /></label>
 <p>Recording this entry changes the matter’s client balance. Check the amount, direction and existing entries first. It does not verify the bank opening.</p>
 <button type="button" className="btn" disabled={!matter||!pence||pence>2147483647||!date||date>asOf||!description.trim()||!reason.trim()} onClick={()=>void post()}>Record migration entry</button>
 {error&&<p role="alert">{error}</p>}</fieldset></details>
}
