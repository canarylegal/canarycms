import {useEffect,useState} from 'react'
import {apiFetch} from './api'
import {ReconciliationRegister,type StoredReport} from './reports/ReconciliationRegister'
export function AccountHistory({token}:{token:string}){
 const [rows,setRows]=useState<StoredReport[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(true),[refresh,setRefresh]=useState(0)
 useEffect(()=>{let active=true;setBusy(true);apiFetch<StoredReport[]>('/reports/three-way/register',{token}).then(data=>{if(active){setRows(data);setError('')}}).catch(e=>{if(active)setError(e.message)}).finally(()=>{if(active)setBusy(false)});return()=>{active=false}},[token,refresh])
 async function download(row:StoredReport){setBusy(true);setError('');try{const path=row.source==='bank'?`/reports/three-way/${row.id}/report`:`/reports/reconciliations/${row.id}/report.docx`,blob=await apiFetch<Blob>(path,{token,blob:true}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=`reconciliation-${row.date}.${row.source==='firm'?'docx':row.status==='approved'?'zip':'html'}`;link.click();URL.revokeObjectURL(url)}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 return <><p>Existing records remain available to download. Complete opening setup before continuing drafts or preparing new reconciliations.</p><ReconciliationRegister rows={rows} banks={[]} loading={false} busy={busy} error={error} readOnly onNew={()=>{}} onRefresh={()=>setRefresh(n=>n+1)} onOpen={row=>void download(row)} /></>
}
