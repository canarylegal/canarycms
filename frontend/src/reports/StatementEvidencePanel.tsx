import { useEffect, useRef, useState } from 'react'
import { apiFetch } from '../api'

export type StatementEvidence = { id: string; filename: string; size_bytes: number; sha256: string; import_id: string | null; line_count: number | null; period_from: string | null; period_to: string | null }
export type StatementImport = {id:string;filename:string;line_count:number;period_from:string|null;period_to:string|null;closing_balance_hint_pence:number|null}
export type StatementAccount = {id:string;name:string;evidence:StatementEvidence[];importIds:string[];locked:boolean}
export type StatementUpload = {id:string;file:File;bankId:string;purpose:'import'|'attach';error?:string}
type Selection = Pick<StatementAccount,'evidence'|'importIds'>

export function StatementEvidencePanel({token,accounts,date,message,setMessage,uploads,setUploads,busy,onChange,run,feedback,matchingOnly=false}: {
  token:string;accounts:StatementAccount[];date:string;uploads:StatementUpload[];setUploads:(items:StatementUpload[]|((items:StatementUpload[])=>StatementUpload[]))=>void
  busy:boolean;matchingOnly?:boolean;feedback:React.ReactNode;message:string;setMessage:(message:string)=>void
  onChange:(bankId:string,update:(current:Selection)=>Selection)=>void
  run:(action:()=>Promise<void>,area?:string)=>Promise<void>
}) {
  const [catalog,setCatalog]=useState<Record<string,{imports:StatementImport[];files:StatementEvidence[]}>>({})
  const [loadError,setLoadError]=useState('')
  const serial=useRef(0),scope=accounts.map(a=>a.id).join(',')
  useEffect(()=>{
    let active=true;setLoadError('')
    void Promise.all(scope.split(',').filter(Boolean).map(async id=>{
      const [imports,files]=await Promise.all([
        apiFetch<StatementImport[]>(`/reports/three-way/statements?bank_id=${id}`,{token}),
        matchingOnly?Promise.resolve([]):apiFetch<StatementEvidence[]>(`/reports/three-way/statement-evidence?bank_id=${id}`,{token}),
      ])
      return [id,{imports,files}] as const
    })).then(rows=>{if(active)setCatalog(Object.fromEntries(rows))}).catch(e=>{if(active)setLoadError(e.message)})
    return()=>{active=false}
  },[scope,token,matchingOnly])
  const availableBanks=accounts.filter(a=>!a.locked)
  function amend(id:string,patch:Partial<StatementUpload>){setUploads(items=>items.map(item=>item.id===id?{...item,...patch,error:undefined}:item))}
  async function uploadAll(){
    let failed=0,completed=0;const warnings:string[]=[]
    for(const job of uploads){
      try{
        const account=availableBanks.find(a=>a.id===job.bankId)
        if(!account)throw new Error('Assign this file to a selected bank account.')
        if(!job.file.size||job.file.size>10*1024*1024)throw new Error('Choose a non-empty file no larger than 10 MB.')
        const body=new FormData();body.append('file',job.file)
        if(matchingOnly){
          body.append('firm_bank_account_id',account.id)
          const result=await apiFetch<{id:string;warnings:string[]}>('/accounts/banking/statements/import',{token,method:'POST',body})
          onChange(account.id,current=>({...current,importIds:[...new Set([...current.importIds,result.id])]}));warnings.push(...result.warnings)
        }else{
          body.append('bank_id',account.id);body.append('reconciliation_date',date);body.append('import_transactions',String(job.purpose==='import'))
          const result=await apiFetch<{evidence:StatementEvidence;warnings:string[]}>('/reports/three-way/statement-evidence',{token,method:'POST',body})
          const file=result.evidence
          onChange(account.id,current=>({evidence:[...current.evidence.filter(f=>f.id!==file.id),file],importIds:file.import_id?[...new Set([...current.importIds,file.import_id])]:current.importIds}))
          setCatalog(current=>({...current,[account.id]:{imports:current[account.id]?.imports||[],files:[file,...(current[account.id]?.files||[]).filter(f=>f.id!==file.id)]}}))
          warnings.push(...result.warnings)
        }
        completed++;setUploads(items=>items.filter(item=>item.id!==job.id))
      }catch(e){failed++;setUploads(items=>items.map(item=>item.id===job.id?{...item,error:(e as Error).message}:item))}
    }
    setMessage(`${completed} ${completed===1?'file':'files'} added. ${[...new Set(warnings)].join(' ')}`)
    if(failed)throw new Error(`${failed} ${failed===1?'file needs':'files need'} attention. Successful uploads are retained; retry only the files still listed.`)
  }
  return <section className="stack threeWayEvidence" aria-label="Statement import and attachments">
    {availableBanks.length>0&&<fieldset disabled={busy||!date} className="stack">
      <label>Statement files<input type="file" multiple accept={matchingOnly?'.csv,.ofx,.qfx':'.csv,.ofx,.qfx,.pdf'} onChange={e=>{
        const files=Array.from(e.target.files||[]);setUploads(items=>[...items,...files.map(file=>({id:`${Date.now()}-${++serial.current}`,file,bankId:availableBanks.length===1?availableBanks[0].id:'',purpose:(!matchingOnly&&file.name.toLowerCase().endsWith('.pdf')?'attach':'import') as 'attach'|'import'}))]);e.target.value='';setMessage('')
      }} /></label>
      <small>Choose one or more files. Assign each to its bank before uploading. CSV, OFX and QFX import transactions; PDFs are evidence only. Maximum 10 MB per file, 20 retained files and 50 MB per bank report.</small>
      {uploads.map(job=><div key={job.id} className="statementUploadRow" aria-label={`Upload ${job.file.name}`}>
        <strong>{job.file.name}</strong>
        <label>Account for {job.file.name}<select value={job.bankId} onChange={e=>amend(job.id,{bankId:e.target.value})}><option value="">Choose a bank account…</option>{availableBanks.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
        {!matchingOnly&&<label>Use for {job.file.name}<select value={job.purpose} onChange={e=>amend(job.id,{purpose:e.target.value as 'import'|'attach'})}><option value="import" disabled={job.file.name.toLowerCase().endsWith('.pdf')}>Import transactions and retain original</option><option value="attach">Attach evidence only</option></select></label>}
        <button className="btn" onClick={()=>setUploads(items=>items.filter(item=>item.id!==job.id))}>Remove {job.file.name}</button>
        {job.error&&<p role="alert" className="error">{job.error}</p>}
      </div>)}
      <button className="btn primary" disabled={!uploads.length||uploads.some(job=>!availableBanks.some(a=>a.id===job.bankId))} onClick={()=>void run(uploadAll,'evidence')}>Upload statements</button>
      <small>Verify the account and GBP currency. Importing proposes matches; confirmation and a verified closing balance are still required.</small>
    </fieldset>}
    {loadError&&<p role="alert" className="error">{loadError}</p>}{message&&<p role="status">{message}</p>}{feedback}
    {accounts.map(account=>{
      const stored=catalog[account.id]||{imports:[],files:[]}
      const files=account.locked?account.evidence:[...account.evidence,...stored.files.filter(f=>!account.evidence.some(s=>s.id===f.id))]
      const standalone=stored.imports.filter(i=>account.importIds.includes(i.id)&&!files.some(f=>f.import_id===i.id&&account.evidence.some(s=>s.id===f.id)))
      return <section key={account.id} className="stack statementAccount" aria-label={`Statements for ${account.name}`}>
        <h3>{account.name}</h3>
        <p>{account.evidence.length||account.importIds.length?'Statement selected':account.locked?'Historical approval — original evidence preserved':'Statement required before continuing'}</p>
        {!account.locked&&<label>Select an imported statement for {account.name}<select value="" disabled={busy} onChange={e=>{
          const id=e.target.value;if(!id)return
          onChange(account.id,current=>({importIds:[...new Set([...current.importIds,id])],evidence:[...current.evidence,...stored.files.filter(f=>f.import_id===id&&!current.evidence.some(s=>s.id===f.id))]}))
        }}><option value="">Choose an earlier import…</option>{stored.imports.filter(i=>!account.importIds.includes(i.id)).map(i=><option key={i.id} value={i.id}>{i.filename} · {i.period_from} to {i.period_to} · {i.line_count} entries</option>)}</select></label>}
        {standalone.map(item=><div key={item.id} className="statementFileRow"><strong>{item.filename}</strong><small>{item.line_count} entries · {item.period_from} to {item.period_to}</small>{!account.locked&&<button className="btn" disabled={busy} onClick={()=>onChange(account.id,current=>({...current,importIds:current.importIds.filter(id=>id!==item.id)}))}>Remove statement selection</button>}</div>)}
        {files.map(file=><label key={file.id} className="statementFileChoice">
          <input type="checkbox" aria-label={file.filename} disabled={busy||account.locked} checked={account.evidence.some(s=>s.id===file.id)} onChange={e=>{
            const checked=e.target.checked
            onChange(account.id,current=>({evidence:checked?[...current.evidence,file]:current.evidence.filter(s=>s.id!==file.id),importIds:file.import_id?(checked?[...new Set([...current.importIds,file.import_id])]:current.importIds.filter(id=>id!==file.import_id)):current.importIds}))
          }} />
          <span><strong>{file.filename}</strong><small className="matchingDetail">{file.import_id?`${file.line_count} entries · ${file.period_from} to ${file.period_to}`:'Evidence only'} · {Math.ceil(file.size_bytes/1024)} KB</small></span>
        </label>)}
      </section>
    })}
    {!matchingOnly&&<small>Selected originals are included in the saved report and its approval archive.</small>}
  </section>
}
