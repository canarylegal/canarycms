import {useEffect,useRef,useState} from 'react'
import {apiFetch} from '../api'
import {formatMoneyPence as money,parsePoundsToPence} from './utils'
import type {MatchingLine,MatchingPosting} from './ReconciliationMatching'

type Props={token:string;line:MatchingLine&{bank_name:string};postings:MatchingPosting[];sourceNames:Map<string,string>;busy:boolean;locked:boolean;onClose:()=>void;onMatch:(pair:string)=>void;onUnmatch:()=>void;onRestore:()=>void;onDuplicate:(original:string,reason:string)=>void}
export function MatchingDialog({token,line,postings,sourceNames,busy,locked,onClose,onMatch,onUnmatch,onRestore,onDuplicate}:Props){
 const dialog=useRef<HTMLDialogElement>(null)
 const [query,setQuery]=useState(''),[direction,setDirection]=useState(line.amount_pence>0?'credit':'debit')
 const [from,setFrom]=useState(line.date),[to,setTo]=useState(line.date),[amount,setAmount]=useState((Math.abs(line.amount_pence)/100).toFixed(2))
 const [choice,setChoice]=useState(line.exact_pair_id||''),[duplicate,setDuplicate]=useState(line.duplicate_originals.length===1?line.duplicate_originals[0].id:''),[reason,setReason]=useState('')
 const [history,setHistory]=useState<{id:string;action:string;created_at:string;changes:{reason?:string}}[]|null>(null),[historyError,setHistoryError]=useState('')
 useEffect(()=>{
  const el=dialog.current,trigger=document.activeElement instanceof HTMLElement?document.activeElement:null
  if(el&&!el.open){if(el.showModal)el.showModal();else el.setAttribute('open','')}
  return()=>{if(el?.open&&el.close)el.close();if(trigger?.isConnected)trigger.focus()}
 },[])
 const filtered=postings.filter(p=>(direction==='all'||(direction==='credit'?p.amount_pence>0:p.amount_pence<0))&&(!from||p.date>=from)&&(!to||p.date<=to)&&(!amount||Math.abs(p.amount_pence)===parsePoundsToPence(amount))&&[p.case_number,p.description,p.reference].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
 const candidate=filtered.find(p=>p.pair_id===choice),canMatch=!busy&&!locked&&!line.matched_pair_id&&!['ignored','duplicate','after_date'].includes(line.status)&&candidate?.amount_pence===line.amount_pence
 function defaults(){setDirection(line.amount_pence>0?'credit':'debit');setFrom(line.date);setTo(line.date);setAmount((Math.abs(line.amount_pence)/100).toFixed(2));setQuery('')}
 return <dialog ref={dialog} className="matchingDialog" aria-label="Match bank transaction" onCancel={e=>{e.preventDefault();if(!busy)onClose()}}>
  <div className="row matchingDialogHeader"><h2>Match bank transaction</h2><button className="btn" disabled={busy} onClick={onClose}>Close match menu</button></div>
  <p><strong>{line.bank_name} · {line.date} · {money(line.amount_pence)}</strong><br/>{line.description}{line.reference&&` · ${line.reference}`}</p>
  {locked&&<p>This bank's reconciliation is approved. Reopen it before changing matches.</p>}
  {line.matched_pair_id&&<section className="threeWayReview"><h3>Current match</h3><p>{line.matched_posting?`${line.matched_posting.case_number} · ${line.matched_posting.description} · ${line.matched_posting.date} · ${money(line.matched_posting.amount_pence)}`:'Matched ledger posting'}</p><button className="btn" disabled={busy||locked} onClick={onUnmatch}>Cancel match</button><small className="matchingDetail">Cancel this link before choosing a different posting. The ledger remains unchanged and the matching change is audited.</small></section>}
  {['ignored','duplicate'].includes(line.status)&&<button className="btn" disabled={busy||locked} onClick={onRestore}>Restore for review</button>}
  {!line.matched_pair_id&&!['ignored','duplicate','after_date'].includes(line.status)&&<>
   {line.exact_pair_id&&<p>An exact match is suggested below. Confirm it or choose another eligible posting.</p>}
   <fieldset className="matchingFilters" disabled={busy}>
    <label>Find ledger posting<input type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Matter, description or reference" /></label>
    <label>Posting direction<select value={direction} onChange={e=>setDirection(e.target.value)}><option value="credit">Credit — receipt</option><option value="debit">Debit — payment</option><option value="all">Credits and debits</option></select></label>
    <label>Posting date from<input type="date" value={from} onChange={e=>setFrom(e.target.value)} /></label>
    <label>Posting date to<input type="date" value={to} onChange={e=>setTo(e.target.value)} /></label>
    <label>Posting amount (£)<input inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value)} /></label>
    <div className="row threeWayActions"><button className="btn" onClick={defaults}>Reset to bank entry</button><button className="btn" onClick={()=>{setDirection('all');setFrom('');setTo('');setAmount('');setQuery('')}}>Show all available postings</button></div>
   </fieldset>
   <p aria-label="Available posting count">{filtered.length} available {filtered.length===1?'posting':'postings'} on this bank.</p>
   <div className="threeWaySchedule matchingCandidates" role="region" aria-label="Available ledger postings" tabIndex={0}><table className="reportsTable"><thead><tr><th>Select</th><th>Date</th><th>Matter</th><th>Description</th><th>Amount</th><th>Matching check</th></tr></thead><tbody>
    {filtered.map(p=><tr key={p.pair_id}><td><input type="radio" name="ledger-match" aria-label={`Select ${p.case_number} · ${p.description} · ${p.date} · ${money(p.amount_pence)}`} checked={choice===p.pair_id} disabled={busy||locked||p.amount_pence!==line.amount_pence} onChange={()=>setChoice(p.pair_id)} /></td><td>{p.date}</td><td><a href={`/case/${p.case_id}`} target="_blank" rel="noopener noreferrer">{p.case_number}</a></td><td>{p.description}<small className="matchingDetail">{p.reference}</small></td><td>{money(p.amount_pence)}</td><td>{p.amount_pence!==line.amount_pence?'Amount or direction differs — correct the ledger before matching':p.date!==line.date?'Different date — review before confirming':p.pair_id===line.exact_pair_id?'Exact suggestion':'Same amount and direction — verify the matter and reference'}</td></tr>)}
    {!filtered.length&&<tr><td colSpan={6}>No postings match these filters. Widen the dates or amend the search to investigate.</td></tr>}
   </tbody></table></div>
   <p>Dates and references can differ after review. Amount, direction and bank must agree. If the posting is wrong, open its matter and use the authorised ledger correction or reversal workflow; matching never changes ledger amounts.</p>
   <div className="row threeWayActions"><button className="btn primary" disabled={!canMatch} onClick={()=>onMatch(choice)}>Confirm selected match</button><button className="btn" disabled={busy||!choice} onClick={()=>setChoice('')}>Clear selection</button></div>
  </>}
  {!!line.duplicate_originals.length&&!line.matched_pair_id&&<details><summary>Review overlapping import</summary><label>Matched original entry<select value={duplicate} onChange={e=>setDuplicate(e.target.value)}><option value="">Choose the original</option>{line.duplicate_originals.map(item=><option key={item.id} value={item.id}>{item.date} · {money(item.amount_pence)} · {sourceNames.get(item.import_id)||'Earlier statement'} · {item.description}</option>)}</select></label><label>Duplicate evidence<textarea value={reason} maxLength={1000} onChange={e=>setReason(e.target.value)} /></label><button className="btn" disabled={busy||locked||!duplicate||!reason.trim()} onClick={()=>onDuplicate(duplicate,reason)}>Confirm duplicate import</button></details>}
  <details onToggle={e=>{if(e.currentTarget.open&&history===null)void apiFetch<NonNullable<typeof history>>(`/accounts/banking/statements/lines/${line.id}/history`,{token}).then(setHistory).catch(e=>setHistoryError(e.message))}}><summary>Audit trail</summary>
   {historyError&&<p role="alert">{historyError}</p>}{history===null&&!historyError?<p>Loading audit trail…</p>:history?.length?<ul>{history.map(event=><li key={event.id}>{new Date(event.created_at).toLocaleString('en-GB')} · {event.action.replace('bank.statement.','').replaceAll('_',' ')}{event.changes?.reason&&` · ${event.changes.reason}`}</li>)}</ul>:<p>No matching changes recorded.</p>}
  </details>
 </dialog>
}
