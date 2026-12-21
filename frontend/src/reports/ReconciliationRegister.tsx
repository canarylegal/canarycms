import {useRef,useState} from 'react'
import {ReconciliationCoverage,type Coverage} from './ReconciliationCoverage'
import {reconciliationReportKind as reportKind} from './utils'
import type {FirmBankAccountOut} from '../types/bank'

export type StoredReport = {id:string;source:'bank'|'firm';bank_id:string|null;bank_name:string;date:string;status:string;format:string;prepared_by:string;prepared_at:string;approved_by:string|null;approved_at:string|null;current?:boolean;unsaved?:'new'|'changes'}
const reportDate=(value:string)=>new Date(`${value}T12:00:00`).toLocaleDateString('en-GB')
export function ReconciliationRegister({rows,banks,loading,busy,error,onNew,onOpen,onRefresh,coverage,readOnly=false}: {
  readOnly?:boolean; coverage?:Coverage|null; rows:StoredReport[];banks:FirmBankAccountOut[];loading:boolean;busy:boolean;error:string
  onNew:()=>void;onOpen:(row:StoredReport)=>void;onRefresh:()=>void
}) {
  const [search,setSearch]=useState(''),[bank,setBank]=useState(''),[status,setStatus]=useState(''),[page,setPage]=useState(0)
  const searchInput=useRef<HTMLInputElement>(null)
  const filtered=rows.filter(row=>(!bank||(bank==='firm'?row.source==='firm':row.bank_id===bank))&&(!status||row.status===status)&&[row.bank_name,row.date,reportDate(row.date),row.prepared_by,row.approved_by,reportKind(row)].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const pages=Math.max(1,Math.ceil(filtered.length/50)),current=Math.min(page,pages-1)
  return <section className="reportsSection stack threeWay reconciliationRegister" aria-label="Stored reconciliation reports">
    <h2>Client account reconciliations</h2>
    <p>{readOnly?'Download stored reconciliation reports.':'View stored reports, continue a draft or start a new reconciliation.'}</p>
    <div className="row threeWayActions">{!readOnly&&<button className="btn primary" disabled={busy||loading} onClick={onNew}>New reconciliation</button>}<button className="btn" disabled={busy||loading} onClick={onRefresh}>Refresh reports</button></div>
    <fieldset className="reconciliationRegisterFilters" disabled={busy}>
      <label>Search reports<input ref={searchInput} type="search" placeholder="Bank, date or staff name" value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}} /></label>
      <label>Bank or scope<select value={bank} onChange={e=>{setBank(e.target.value);setPage(0)}}><option value="">All banks and scopes</option>{banks.map(b=><option value={b.id} key={b.id}>{b.name}{b.is_active===false?' (inactive)':''}</option>)}<option value="firm">All client bank accounts</option></select></label>
      <label>Report status<select value={status} onChange={e=>{setStatus(e.target.value);setPage(0)}}><option value="">All statuses</option><option value="draft">Draft</option><option value="approved">Approved</option></select></label>
    </fieldset>
    {loading&&<p role="status">Loading stored reports…</p>}{error&&<p role="alert" className="error">{error}</p>}
    <p aria-label="Stored report count">{filtered.length} of {rows.length} reports · Page {current+1} of {pages}</p>
    <div className="threeWaySchedule" role="region" aria-label="Reconciliation report list" tabIndex={0}><table className="reportsTable"><thead><tr><th>Reconciliation date</th><th>Bank / scope</th><th>Report</th><th>Status</th><th>Prepared by</th><th>Action</th></tr></thead><tbody>
      {filtered.slice(current*50,(current+1)*50).map(row=><tr key={`${row.source}:${row.id}`}><td>{reportDate(row.date)}</td><td>{row.bank_name}</td><td>{reportKind(row)}{row.unsaved&&<small className="matchingDetail">{row.unsaved==='new'?'Not yet saved':'Unsaved changes'}</small>}</td><td>{row.status==='approved'?'Approved':'Draft'}</td><td>{row.prepared_by}</td><td><button className={`btn reconciliationReportAction ${!readOnly&&row.status==='draft'&&row.format==='three_way_v1'?'primary':''}`} disabled={busy} onClick={()=>onOpen(row)}>{!readOnly&&row.status==='draft'&&row.format==='three_way_v1'?'Continue':readOnly?'Download report':'View report'}</button></td></tr>)}
      {!filtered.length&&!loading&&<tr><td colSpan={6}>{rows.length?'No reports match these filters.':'No stored reconciliation reports yet.'}</td></tr>}
    </tbody></table></div>
    {pages>1&&<div className="row threeWayActions"><button className="btn" disabled={!current||busy} onClick={()=>setPage(current-1)}>Previous reports</button><button className="btn" disabled={current+1>=pages||busy} onClick={()=>setPage(current+1)}>Next reports</button></div>}
    {coverage&&<ReconciliationCoverage value={coverage} onBank={id=>{setBank(id);setPage(0);searchInput.current?.focus();searchInput.current?.scrollIntoView?.({block:'center'})}} />}
  </section>
}
