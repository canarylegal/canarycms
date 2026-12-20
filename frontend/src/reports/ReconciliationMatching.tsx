import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch } from '../api'
import { formatMoneyPence } from './utils'
import {MatchingDialog} from './MatchingDialog'

export type MatchingPosting = {pair_id:string; case_id:string; case_number:string; date:string; amount_pence:number; description:string; reference:string|null}
export type MatchingLine = {id:string; import_id:string; version:number; date:string; amount_pence:number; description:string; reference:string|null; status:string; exact_pair_id:string|null; matched_pair_id:string|null; matched_posting:MatchingPosting|null; reason:string; candidate_count:number; duplicate_originals:{id:string; import_id:string; date:string; amount_pence:number; description:string}[]}
export type MatchingPlan = {period_start?:string|null;period_end?:string;token:string; lines:MatchingLine[]; postings:MatchingPosting[]; totals:{total:number; matched:number; exact:number; duplicates:number; needs_attention:number}; imports:{id:string; filename:string}[]}
const labels:Record<string,string> = {exact:'Suggested match', matched:'Matched', unmatched:'Unmatched', ambiguous:'Unmatched', possible_duplicate:'Possible duplicate', duplicate:'Confirmed duplicate', ignored:'Ignored — needs review', after_date:'After reconciliation date'}
const money = formatMoneyPence

export type MatchingBank={id:string;name:string;locked:boolean}
type AccountLine=MatchingLine&{bank_id:string;bank_name:string;period_start:string|null}
type Loaded={plans:Record<string,MatchingPlan>;lines:AccountLine[];postings:(MatchingPosting&{bank_id:string})[]}
export function ReconciliationMatching({token,banks,date,busy,run,onChanged,feedback}: {
  token:string;banks:MatchingBank[];date:string;busy:boolean
  run:(action:()=>Promise<void>,area?:string)=>Promise<void>;onChanged:(banks:string[])=>void;feedback:React.ReactNode
}) {
  const [plan,setPlan]=useState<Loaded|null>(null)
  const [loading,setLoading]=useState(true),[error,setError]=useState(''),[message,setMessage]=useState('')
  const [query,setQuery]=useState(''),[status,setStatus]=useState('all'),[direction,setDirection]=useState('all'),[bankFilter,setBankFilter]=useState('')
  const [from,setFrom]=useState(''),[to,setTo]=useState(''),[minimum,setMinimum]=useState(''),[maximum,setMaximum]=useState(''),[matter,setMatter]=useState('')
  const [review,setReview]=useState<string|null>(null)
  const request=useRef(0),scope=JSON.stringify(banks)
  const load=useCallback(async()=>{
    const sequence=++request.current;setLoading(true);setError('')
    try{
      const selected:MatchingBank[]=JSON.parse(scope)
      const rows=await Promise.all(selected.map(async bank=>({bank,plan:await apiFetch<MatchingPlan>(`/reports/three-way/matching?${new URLSearchParams({bank_id:bank.id,as_of:date,all_imports:'true'})}`,{token})})))
      const next:Loaded={plans:Object.fromEntries(rows.map(row=>[row.bank.id,row.plan])),lines:rows.flatMap(row=>row.plan.lines.map(line=>({...line,bank_id:row.bank.id,bank_name:row.bank.name,period_start:row.plan.period_start||null}))).sort((a,b)=>a.date.localeCompare(b.date)||a.bank_name.localeCompare(b.bank_name)),postings:rows.flatMap(row=>row.plan.postings.map(p=>({...p,bank_id:row.bank.id})))}
      if(sequence===request.current){setPlan(next);setReview(null)}
      return next
    }catch(e){if(sequence===request.current)setError((e as Error).message);throw e}
    finally{if(sequence===request.current)setLoading(false)}
  },[scope,date,token])
  useEffect(()=>{void load().catch(()=>undefined);return()=>{request.current+=1}},[load])
  const posts=new Map((plan?.postings||[]).map(p=>[p.pair_id,p]))
  const sourceNames=new Map(Object.values(plan?.plans||{}).flatMap(p=>p.imports.map(i=>[i.id,i.filename] as const)))
  const lockedBanks=new Set(banks.filter(b=>b.locked).map(b=>b.id))
  const periodLines=(plan?.lines||[]).filter(line=>(!line.period_start||line.date>=line.period_start)&&line.date<=date)
  const windowLines=(plan?.lines||[]).filter(line=>(!(from||line.period_start)||line.date>=(from||line.period_start!))&&line.date<=(to||date))
  const filtered=windowLines.filter(line=>{
    const associated=line.matched_posting||posts.get(line.exact_pair_id||'')
    const text=[line.description,line.reference,associated?.description,associated?.reference,associated?.case_number].join(' ').toLowerCase()
    const statusMatch=status==='all'||status==='attention'&&!['matched','duplicate'].includes(line.status)||status==='duplicates'&&['duplicate','possible_duplicate'].includes(line.status)||status==='unmatched'&&['exact','unmatched','ambiguous','ignored','after_date','possible_duplicate'].includes(line.status)||status===line.status
    const amount=Math.abs(line.amount_pence)/100
    return (!bankFilter||line.bank_id===bankFilter)&&text.includes(query.toLowerCase().trim())&&statusMatch&&(direction==='all'||(direction==='in'?line.amount_pence>0:line.amount_pence<0))&&(!minimum||amount>=Number(minimum))&&(!maximum||amount<=Number(maximum))&&(!matter||associated?.case_number.toLowerCase().includes(matter.toLowerCase()))
  })
  const exact=windowLines.filter(line=>line.exact_pair_id&&!lockedBanks.has(line.bank_id)),disabled=busy||loading
  async function change(line:AccountLine,action:string,extra:Record<string,unknown>={}){
    try{await apiFetch(`/accounts/banking/statements/lines/${line.id}/${action}`,{token,method:'POST',json:{expected_version:line.version,...extra}});setMessage('Matching updated. Review and save the recalculated reconciliation before approval.')}
    finally{onChanged([line.bank_id]);await load()}
  }
  async function confirm(lines:AccountLine[]){
    if(!plan)return
    const ids=[...new Set(lines.map(line=>line.bank_id))]
    try{
      await apiFetch('/reports/three-way/matching/confirm-accounts',{token,method:'POST',json:{banks:ids.map(id=>({bank_id:id,as_of:date,all_imports:true,import_ids:[],token:plan.plans[id].token,matches:lines.filter(line=>line.bank_id===id).map(line=>({line_id:line.id,pair_id:line.exact_pair_id,expected_version:line.version}))}))}})
      setMessage(`${lines.length} exact ${lines.length===1?'match':'matches'} confirmed. Review and save the recalculated reconciliations.`)
    }finally{onChanged(ids);await load()}
  }
  // Progress covers the full reconciliation period, independent of display filters.
  // Pending suggestions and possible duplicates remain unmatched until confirmed.
  const duplicates=periodLines.filter(line=>line.status==='duplicate')
  const eligible=periodLines.filter(line=>line.status!=='duplicate')
  const matched=eligible.filter(line=>line.status==='matched')
  const unmatched=eligible.filter(line=>line.status!=='matched')
  const gross=(lines:AccountLine[])=>lines.reduce((total,line)=>total+Math.abs(line.amount_pence),0)
  const matchedValue=gross(matched),unmatchedValue=gross(unmatched),totalValue=matchedValue+unmatchedValue
  const selected=plan?.lines.find(line=>line.id===review)
  return <section className="stack reconciliationMatching" aria-label="Match statement transactions">
    <fieldset disabled={busy} className="matchingFilters">
      {banks.length>1&&<label>Transaction bank<select value={bankFilter} onChange={e=>{setBankFilter(e.target.value)}}><option value="">All selected banks</option>{banks.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>}
      <label>Search transactions<input type="search" value={query} placeholder="Description, payment reference or matter reference" onChange={e=>{setQuery(e.target.value)}} /></label>
      <label>Matching status<select value={status} onChange={e=>{setStatus(e.target.value)}}><option value="all">All entries</option><option value="attention">Needs attention</option><option value="exact">Exact matches</option><option value="matched">Matched</option><option value="unmatched">Unmatched</option><option value="duplicates">Possible and confirmed duplicates</option></select></label>
      <label>Money direction<select value={direction} onChange={e=>{setDirection(e.target.value)}}><option value="all">Receipts and payments</option><option value="in">Receipts</option><option value="out">Payments</option></select></label>
      <button className="btn matchingClearFilters" onClick={()=>{setQuery('');setStatus('all');setDirection('all');setBankFilter('');setFrom('');setTo('');setMinimum('');setMaximum('');setMatter('')}}>Clear filters</button>
      <details className="matchingAdvanced"><summary>More filters</summary><div className="matchingFilters">
      <label>Transactions from<input type="date" value={from} onChange={e=>{setFrom(e.target.value)}} /></label>
      <label>Transactions to<input type="date" value={to} onChange={e=>{setTo(e.target.value)}} /></label>
      <label>Minimum amount (£)<input type="number" min="0" step="0.01" value={minimum} onChange={e=>{setMinimum(e.target.value)}} /></label>
      <label>Maximum amount (£)<input type="number" min="0" step="0.01" value={maximum} onChange={e=>{setMaximum(e.target.value)}} /></label>
      <label>Matched or exact matter<input value={matter} onChange={e=>{setMatter(e.target.value)}} /></label>
      {!!plan&&plan.lines.length>periodLines.length&&!from&&!to&&<p>{plan.lines.length-periodLines.length} {plan.lines.length-periodLines.length===1?'entry is':'entries are'} outside the default period. <button className="btn" onClick={()=>{const dates=plan.lines.map(l=>l.date).sort();setFrom(dates[0]);setTo(dates[dates.length-1])}}>Show all dates</button></p>}
      </div></details>
    </fieldset>
    <div className="row threeWayActions"><button className="btn primary matchingConfirmAll" disabled={disabled||!exact.length} onClick={()=>{const hidden=exact.filter(line=>!filtered.some(item=>item.id===line.id)).length;if(hidden&&!window.confirm(`Confirm ${exact.length} exact suggestions across the selected banks? ${hidden} are hidden by your display filters.`))return;void run(()=>confirm(exact),'matching')}}>{exact.length?`Confirm all exact matches (${exact.length})`:eligible.length&&!unmatched.length?'All entries matched':'No exact matches to confirm'}</button><button className="btn" disabled={disabled} onClick={()=>void run(async()=>{await load();onChanged(banks.map(b=>b.id))},'matching')}>Refresh matching</button></div>
    {!loading&&!error&&<section className="matchingProgress" aria-label="Matching progress">
      <div className="matchingProgressHeading"><h3>Matching progress</h3><small>Reconciliation period · all selected banks</small></div>
      <div className="matchingProgressCards">
        <div className="matchingProgressCard">
          <h4>Entries</h4><strong>{matched.length} of {eligible.length} matched</strong>
          <progress aria-label="Entries matched" max={eligible.length||1} value={matched.length} />
          <div className="matchingProgressLegend"><span className="matchingProgressMatched">{matched.length} matched</span><span className="matchingProgressUnmatched">{unmatched.length} unmatched</span></div>
        </div>
        <div className="matchingProgressCard">
          <h4>Transaction value</h4><strong>{money(matchedValue)} matched</strong>
          <progress aria-label="Transaction value matched" max={totalValue||1} value={matchedValue} />
          <div className="matchingProgressLegend"><span className="matchingProgressMatched">{money(matchedValue)} matched</span><span className="matchingProgressUnmatched">{money(unmatchedValue)} unmatched</span></div>
        </div>
      </div>
      <small>Receipts and payments are added as positive amounts. Unconfirmed suggested matches count as unmatched. Display filters do not change these totals.</small>
      {!!duplicates.length&&<small>{duplicates.length} confirmed duplicates · {money(gross(duplicates))} excluded from progress totals.</small>}
      {!eligible.length&&<p>No bank entries to match in this period.</p>}
    </section>}
    <small>Previously confirmed matches are retained when reopening this workflow. Exact suggestions require confirmation. Confirmation includes filtered-out exact matches within the date range, across the selected banks. Filters never change reconciliation balances.</small>

    {loading&&<p role="status">Loading statement transactions…</p>}{error&&<p role="alert" className="error">{error}</p>}{message&&<p role="status">{message}</p>}{feedback}
    <p className="matchingCount" aria-label="Filtered transaction count">Showing {filtered.length} of {windowLines.length} entries</p>
    <div className="threeWaySchedule" role="region" aria-label="Statement transaction results" tabIndex={0}><table className="reportsTable"><thead><tr><th>Date</th><th>Bank</th><th>Bank statement entry</th><th>Amount</th><th>Ledger match</th><th>Status and actions</th></tr></thead><tbody>
      {filtered.map(line=>{const posting=line.matched_posting||posts.get(line.exact_pair_id||'');const rowDisabled=disabled||lockedBanks.has(line.bank_id);return <tr key={line.id} data-match-state={line.status} className={`matchingRow matchingRow--${line.status}`}>
        <td>{line.date}</td><td>{line.bank_name}</td><td>{line.description}<small className="matchingDetail">{line.reference||'No payment reference'}</small></td><td>{money(line.amount_pence)}</td>
        <td>{posting?<><a href={`/case/${posting.case_id}`} target="_blank" rel="noopener noreferrer">{posting.case_number}</a><span className="matchingDetail">{posting.description} · {posting.date}</span><small>{posting.reference}</small></>:line.matched_pair_id?'Matched posting':`${line.candidate_count} eligible amount matches`}</td>
        <td><button className={`btn matchingBadge matchingBadge--${line.status}`} disabled={disabled} onClick={()=>setReview(line.id)} aria-label={`${labels[line.status]}: ${line.description}`}>{labels[line.status]}</button>{line.exact_pair_id&&<small className="matchingDetail">Awaiting confirmation</small>}{rowDisabled&&lockedBanks.has(line.bank_id)&&<small className="matchingDetail">Approved — view only</small>}</td></tr>})}
      {!filtered.length&&!loading&&<tr><td colSpan={6}>{windowLines.length?'No entries match these filters.':'No imported bank entries in this period.'}</td></tr>}
    </tbody></table></div>
    {selected&&<MatchingDialog key={selected.id} token={token} line={selected} postings={(plan?.postings||[]).filter(p=>p.bank_id===selected.bank_id)} sourceNames={sourceNames} busy={disabled} locked={lockedBanks.has(selected.bank_id)} onClose={()=>setReview(null)}
      onMatch={pair=>void run(()=>pair===selected.exact_pair_id?confirm([selected]):change(selected,'match',{ledger_pair_id:pair}),'matching')}
      onUnmatch={()=>void run(()=>change(selected,'unmatch'),'matching')}
      onRestore={()=>void run(()=>change(selected,'ignore?ignored=false'),'matching')}
      onDuplicate={(original,reason)=>void run(()=>change(selected,'duplicate',{original_line_id:original,reason}),'matching')} />}
  </section>
}
