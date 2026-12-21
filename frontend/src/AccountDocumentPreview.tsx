import {useEffect,useRef,useState} from 'react'
import {apiFetch} from './api'
import {isoToUkDate} from './UkDateInput'
import {formatMoneyPence} from './reports/utils'

const names:Record<string,string>={as_of:'Balance as at',three_way_json:'Three-way reconciliation',evidence_json:'Supporting evidence',preparation_json:'Draft preparation',verified_at:'Verified on',approved_at:'Approved on',period_end_date:'Reconciliation date'}
const label=(key:string)=>names[key]||key.replace(/_json$/,'').replace(/_pence$/,' (£)').replace(/_/g,' ').replace(/^./,s=>s.toUpperCase())
function scalar(key:string,value:unknown){
 if(value===null||value===undefined||value==='')return '—'
 if(typeof value==='number'&&key.endsWith('_pence'))return formatMoneyPence(value)
 if(typeof value==='boolean')return value?'Yes':'No'
 if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value))return isoToUkDate(value)
 if(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}[T ]\d\d:/.test(value))return new Date(value).toLocaleString('en-GB')
 return String(value)
}
function decoded(key:string,value:unknown){if(key.endsWith('_json')&&typeof value==='string'){try{return JSON.parse(value)}catch{/* Show malformed legacy text verbatim, never as markup. */}}return value}
function EvidenceValue({value,name='',depth=0}:{value:unknown;name?:string;depth?:number}){
 const [limit,setLimit]=useState(50)
 const data=decoded(name,value)
 if(depth>12)return <p>Further nested evidence is available in the retained download.</p>
 if(Array.isArray(data))return <>{!data.length?<p>None recorded</p>:data.slice(0,limit).map((item,i)=><section className="documentEvidenceItem" key={i}><EvidenceValue value={item} depth={depth+1} /></section>)}{data.length>limit&&<button className="btn" onClick={()=>setLimit(n=>n+50)}>Show more entries ({data.length-limit} remaining)</button>}</>
 if(data&&typeof data==='object'){
  const entries=Object.entries(data),reference=([key]:[string,unknown])=>/^(id|previous_id|source_id|source_kind|format|schema_version|renderer_version)$|_id$|_ids$|sha256$/.test(key)
  const references=entries.filter(reference),fields=entries.filter(entry=>!reference(entry))
  const nested=([key,value]:[string,unknown])=>{const item=decoded(key,value);return Number(Boolean(item&&typeof item==='object'))}
  fields.sort((a,b)=>nested(a)-nested(b))
  return <div className="documentEvidenceFields">{fields.map(([key,raw])=>{
   const item=decoded(key,raw)
   return item&&typeof item==='object'?<details key={key} open={['three_way_json','reconciliation','evidence_json'].includes(key)}><summary>{label(key)}{Array.isArray(item)?` (${item.length})`:''}</summary><EvidenceValue value={item} name={key} depth={depth+1} /></details>:<div className="documentEvidenceFact" key={key}><strong>{label(key)}</strong><span>{scalar(key,item)}</span></div>
 })}{references.length>0&&<details><summary>Record references</summary>{references.map(([key,item])=><div className="documentEvidenceFact" key={key}><strong>{label(key)}</strong><span>{Array.isArray(item)?item.map(String).join(', ')||'None':scalar(key,item)}</span></div>)}</details>}</div>
 }
 return <p>{scalar(name,data)}</p>
}
export function AccountDocumentPreview({token,identity,title,onClose}:{token:string;identity:string;title:string;onClose:()=>void}){
 const dialog=useRef<HTMLDialogElement>(null)
 const key=JSON.stringify([token,identity])
 const [result,setResult]=useState<{key:string;record?:unknown;error?:string}|null>(null)
 useEffect(()=>{let active=true;apiFetch<{record:unknown}>(`/accounts/documents/${encodeURIComponent(identity)}/preview`,{token}).then(r=>{if(active)setResult({key,...r})}).catch(e=>{if(active)setResult({key,error:e.message})});return()=>{active=false}},[token,identity,key])
 useEffect(()=>{const element=dialog.current,trigger=document.activeElement as HTMLElement|null;if(element&&!element.open){if(element.showModal)element.showModal();else element.setAttribute('open','')}return()=>{if(element?.open)element.close?.();if(trigger?.isConnected)trigger.focus()}},[])
 return <dialog ref={dialog} className="matchingDialog documentPreview" aria-label="Retained reconciliation preview" onCancel={e=>{e.preventDefault();onClose()}}><div className="matchingDialogHeader row"><h2>{title}</h2><button className="btn" onClick={onClose}>Close preview</button></div><p>Read-only retained evidence. This displays the saved version, including its original status; it does not recalculate balances or approve a historical record.</p>{result?.key!==key?<p role="status">Loading retained version…</p>:result.error?<p role="alert">{result.error}</p>:<EvidenceValue value={result.record} />}</dialog>
}
