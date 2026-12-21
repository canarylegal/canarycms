import {requestKey} from './requestKey'
import {ConfirmModal} from './ConfirmModal'
import {SortCodeInput} from './SortCodeInput'
import {OpeningMigrationForm} from './OpeningMigrationForm'
import {useState} from 'react'
import {apiFetch} from './api'
import {accountingToday} from './ledgerDates'
import {formatMoneyPence as money,parsePoundsToPence} from './reports/utils'

export type SetupBank={id:string;name:string;kind:'client'|'office';active:boolean;default:boolean;last4:string|null;sort_code:string|null;state:'ready'|'needs_opening'|'existing_history'|'not_required';opening_date:string|null;last_approved:string|null}
export type SetupStatus={banks:SetupBank[];needs_setup:boolean;initial_setup_required?:boolean;can_manage:boolean;can_prepare:boolean;can_verify:boolean;can_migrate?:boolean}
type Client={case_id:string;case_number:string;client_name?:string;balance_pence:number}
type Candidates={clients:Client[];unallocated:Client[];outstanding:{pair_id:string;case_number:string;description:string;amount_pence:number;direction:string}[];previous_id:string|null}
type Evidence={id:string;filename:string}
type Props={token:string;status:SetupStatus;onComplete:()=>void;onFinish:()=>void|Promise<void>;onOpenCase:(id:string)=>void}
export function AccountsSetup(props:Props){
 const {status}=props
 const [accounts,setAccounts]=useState<{key:string;bank?:SetupBank}[]>(()=>{
  const pending=status.banks.filter(b=>b.kind==='client'&&b.active&&b.state!=='ready')
  return pending.length?pending.map(bank=>({key:bank.id,bank})):status.can_manage?[{key:requestKey()}]:[]
 })
 const [created,setCreated]=useState<string[]>(status.banks.filter(b=>b.kind==='client'&&b.active).map(b=>b.id))
 const [finishing,setFinishing]=useState(false),[finishError,setFinishError]=useState('')
 const continueToAccounts=async()=>{setFinishing(true);setFinishError('');try{await props.onFinish()}catch(e){setFinishError((e as Error).message)}finally{setFinishing(false)}}
 return <section className="stack accountsSetup" aria-label="Opening reconciliation setup">
  <div className="accountsStartIntro"><h2>Get started</h2><p>Add your client bank accounts and record the balance as at the end of your last reconciled period.</p><p>Check the opening balance, or add the account now and complete verification later. Once an account has been added, continue to Accounts.</p></div>
  {!status.can_manage&&<p>An administrator must add any new bank accounts. You can prepare existing accounts below if you have report access.</p>}
  {accounts.map((account,index)=><div key={account.key} className="accountsStartCard">
   <h3>Client bank account {index+1}</h3>
   <OpeningBankSetup {...props} initialBank={account.bank} onCreated={id=>setCreated(old=>Array.from(new Set([...old,id])))} onVerified={props.onComplete} onRemove={()=>setAccounts(old=>old.filter(a=>a.key!==account.key))} />
  </div>)}
  <div className="row">
   {status.can_manage&&<button className="btn" onClick={()=>setAccounts(old=>[...old,{key:requestKey()}])}>Add another bank account</button>}
   <button className="btn primary" disabled={!created.length||finishing} onClick={()=>void continueToAccounts()}>Continue</button>
  </div>
  {finishError&&<p role="alert">{finishError}</p>}
 </section>
}
export function BankOpeningReview(props:Props&{bank:SetupBank}){
 return <section className="stack accountsStartCard" aria-label="Bank opening balances">
  <h2>Opening balances · {props.bank.name}</h2>
  <p>{props.bank.state==='ready'?'Review or correct the verified opening. Existing versions are retained and period locks still apply.':'This account can be viewed, but client transactions require a verified opening. Record any missing migration entries below before verification.'}</p>
  <OpeningBankSetup {...props} initialBank={props.bank} existingOnly onCreated={()=>{}} onVerified={props.onComplete} onRemove={()=>{}} />
 </section>
}
function OpeningBankSetup({token,status,initialBank,onCreated,onVerified,onRemove,onOpenCase,existingOnly=false}:Props&{initialBank?:SetupBank;onCreated:(id:string)=>void;onVerified:()=>void;onRemove:()=>void;existingOnly?:boolean}){
 const [bank,setBank]=useState<SetupBank|undefined>(initialBank)
 const hasVerifiedOpening=(status.banks.find(b=>b.id===bank?.id)||bank)?.state==='ready'
 const [added,setAdded]=useState(Boolean(initialBank))
 const [confirmAdd,setConfirmAdd]=useState(false)
 const [name,setName]=useState(''),[sortCode,setSortCode]=useState(''),[number,setNumber]=useState(''),[verified,setVerified]=useState(false)

 const [date,setDate]=useState(''),[statement,setStatement]=useState(''),[cash,setCash]=useState(''),[reference,setReference]=useState(''),[reason,setReason]=useState('')
 const [items,setItems]=useState<Record<string,string>>({}),[candidates,setCandidates]=useState<Candidates|null>(null),[evidence,setEvidence]=useState<Evidence[]>([]),[selected,setSelected]=useState<string[]>([]),[file,setFile]=useState<File|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[step,setStep]=useState(1)
 const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError('');try{await fn()}catch(e){setError((e as Error).message)}finally{setBusy(false)}}
 const total=candidates?.clients.reduce((n,c)=>n+c.balance_pence,0)||0
 const outstanding=candidates?.outstanding.reduce((n,e)=>n+(items[e.pair_id]?.trim()?(e.direction==='debit'?-e.amount_pence:e.amount_pence):0),0)||0
 const statementPence=parsePoundsToPence(statement),cashPence=parsePoundsToPence(cash)
 const blocked=!candidates||candidates.clients.some(c=>c.balance_pence<0)||candidates.unallocated.some(c=>c.balance_pence!==0)||statementPence===null||cashPence===null||cashPence!==total||statementPence+outstanding!==cashPence||!selected.length||!reference.trim()||!reason.trim()||!status.can_verify
 const loadCandidates=async(target:SetupBank)=>{
  const c=await apiFetch<Candidates>(`/reports/three-way/opening-candidates?bank_id=${target.id}&as_of=${date}`,{token});setCandidates(c)
  setItems(old=>Object.fromEntries(c.outstanding.filter(item=>old[item.pair_id]).map(item=>[item.pair_id,old[item.pair_id]])))
  setEvidence(await apiFetch<Evidence[]>(`/reports/three-way/statement-evidence?bank_id=${target.id}`,{token}))
 }
 const retain=async(target:SetupBank)=>{
  if(!file)return
  const form=new FormData();form.append('bank_id',target.id);form.append('reconciliation_date',date);form.append('file',file)
  const r=await apiFetch<{evidence:Evidence}>('/reports/three-way/statement-evidence',{token,method:'POST',body:form})
  setEvidence(old=>[...old.filter(e=>e.id!==r.evidence.id),r.evidence]);setSelected(old=>Array.from(new Set([...old,r.evidence.id])));setReference(v=>v||r.evidence.filename);setFile(null)
 }
 const review=()=>run(async()=>{if(!bank)return;await loadCandidates(bank);setStep(2)})
 const saveBank=async()=>{
  if(bank)return bank
  if(!status.can_manage)throw Error('An administrator must add the bank account')
  if(!name.trim())throw Error('Enter an account name')
  const saved=await apiFetch<{id:string;name:string;account_number_last4:string|null;sort_code:string|null}>('/admin/bank-accounts',{token,method:'POST',json:{name:name.trim(),account_kind:'client',sort_code:sortCode.trim()||null,account_number:number.trim()||null,is_default:false,is_active:true}})
  const target:SetupBank={id:saved.id,name:saved.name,last4:saved.account_number_last4,sort_code:saved.sort_code,kind:'client',active:true,default:false,state:'needs_opening',opening_date:null,last_approved:null}
  setBank(target);setNumber('');onCreated(target.id);return target
 }
 const begin=()=>run(async()=>{
  if(!date||date>accountingToday())throw Error('Choose a balance date no later than today')
  if(statementPence===null||(!file&&!selected.length))throw Error('Enter the bank balance and select a statement')
  const target=await saveBank()
  await loadCandidates(target);await retain(target);setStep(2)
 })
 const saveAccount=()=>{setConfirmAdd(false);void run(async()=>{await saveBank();setAdded(true)})}
 const addAccount=()=>{if(!verified){setConfirmAdd(true);return}saveAccount()}
 if(verified)return <div className="stack"><p role="status">✓ {bank?.name} — opening verified. Your statement and opening record are retained in Documents.</p>{!existingOnly&&<button className="btn" disabled={busy||added} onClick={addAccount}>{added?'Account added':'Add account'}</button>}</div>
 return <div className="stack">
  <ConfirmModal open={confirmAdd} title="Add account without verification?" message="Opening balance has not been verified, continue?" confirmLabel="Add account" cancelLabel="Cancel" onConfirm={saveAccount} onCancel={()=>setConfirmAdd(false)} />
  {!bank&&<button type="button" className="btn accountsStartRemove" aria-label="Remove this account" title="Remove this account" disabled={busy} onClick={onRemove}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6" /></svg></button>}
  {error&&<p role="alert" className="error">{error}</p>}
  {!status.can_prepare&&<p>A user with report access must prepare the balance verification. A nominated reconciliation approver must verify it.</p>}
  <>
   {step>1&&bank&&<div className="row"><strong>{step===2?'Check client balances':'Verify opening'}</strong><button className="btn" disabled={busy} onClick={()=>setStep(step-1)}>Back</button></div>}
   {step===1&&<fieldset disabled={busy} className="stack accountsStartFields">
    <legend>Bank details and starting balance</legend>
    {bank?<p><strong>{bank.name}</strong>{bank.sort_code?` · ${bank.sort_code}`:''}{bank.last4?` · Account ending ${bank.last4}`:''}</p>:<>
     {status.can_manage?<div className="accountsStartGrid"><label>Account name<input value={name} maxLength={200} onChange={e=>setName(e.target.value)} /></label><label>Sort code<SortCodeInput value={sortCode} onChange={setSortCode} /></label><label>Account number<input value={number} onChange={e=>setNumber(e.target.value)} inputMode="numeric" autoComplete="off" /></label></div>:<p>An administrator must add this bank account.</p>}
    </>}
    {bank&&!hasVerifiedOpening&&<p role="status">Awaiting verification. Continue opens Accounts for review; it does not verify this balance. New accounting activity, including office postings and invoice approval, requires at least one verified client opening. Client transactions also require verification for their selected bank.</p>}
    {status.can_prepare&&<>
    <div className="accountsStartGrid">
     <label>Balance as at<input aria-label="Balance as at" type="date" max={accountingToday()} value={date} onChange={e=>{setDate(e.target.value);setCandidates(null)}} /><small>Use the date of your last completed reconciliation. The balance is measured at the end of that day.</small></label>
     <label>Bank balance (£)<input aria-label="Bank balance (£)" inputMode="decimal" value={statement} onChange={e=>setStatement(e.target.value)} /><small>Enter the bank balance at the end of that date.</small></label>
    </div>
    <label>Supporting bank statement<input aria-label="Supporting bank statement" type="file" accept=".pdf,.csv,.ofx,.qfx" onChange={e=>setFile(e.target.files?.[0]||null)} /><small>PDF, CSV, OFX or QFX. The original is retained permanently when you continue; transactions are not imported here.</small></label>
    {selected.length>0&&<p>Retained statement: {evidence.filter(e=>selected.includes(e.id)).map(e=>e.filename).join(', ')}</p>}
    {Boolean(bank?.last_approved)&&<p>Existing approved reports are preserved. Any opening correction remains subject to period locks.</p>}
    </>}
    <div className="row accountsStartActions">
     {status.can_prepare&&<button className="btn primary" disabled={!date||statementPence===null||(!file&&!selected.length)||(!bank&&!name.trim())} onClick={()=>void begin()}>Check opening balances</button>}
     {!existingOnly&&(status.can_manage||bank)&&<button className="btn" disabled={added||(!bank&&!name.trim())} onClick={addAccount}>{added?'Account added':'Add account'}</button>}
    </div>
   </fieldset>}
   {step>1&&bank&&<p><strong>{bank.name}</strong> · Balance as at {new Date(`${date}T12:00:00`).toLocaleDateString('en-GB')} · Bank balance {money(statementPence||0)}</p>}
   {step===2&&bank&&<>
    <fieldset disabled={busy} className="stack"><label>Supporting bank statement<input aria-label="Supporting bank statement" type="file" accept=".pdf,.csv,.ofx,.qfx" onChange={e=>setFile(e.target.files?.[0]||null)} /></label><small>Retained permanently. Uploading here keeps the original only; import transactions in Reconciliations if needed.</small><button className="btn" disabled={!file} onClick={()=>void run(()=>retain(bank))}>Retain statement</button>
    {evidence.map(e=><label key={e.id} className="row"><input type="checkbox" checked={selected.includes(e.id)} onChange={event=>setSelected(old=>event.target.checked?[...old,e.id]:old.filter(id=>id!==e.id))} />{e.filename}</label>)}
    <label>Statement evidence reference<input value={reference} maxLength={1000} onChange={e=>setReference(e.target.value)} /></label>
    <h3>Individual client balances at this date</h3>{hasVerifiedOpening?<p>This bank already has a verified opening. Inspect the matter ledgers and use their authorised correction controls; new migration entries are not available after verification.</p>:<p>Use the controlled migration form below for missing opening balances and outstanding items. Inspect existing matter ledgers before adding anything. Opening entries must be explicitly classified; outstanding receipts/payments must already exist and must not be posted twice.</p>}
    <div className="threeWaySchedule"><table className="reportsTable"><thead><tr><th>Matter</th><th>Client balance</th><th /></tr></thead><tbody>{[...(candidates?.clients||[]),...(candidates?.unallocated||[])].map((c,i)=><tr key={`${c.case_id}-${i}`}><td>{c.case_number}{i>=(candidates?.clients.length||0)?' · Unallocated':''}</td><td>{money(c.balance_pence)}</td><td><button className="btn" onClick={()=>onOpenCase(c.case_id)}>Open ledger</button></td></tr>)}</tbody></table></div><p>Client ledger total: <strong>{money(total)}</strong></p>
    <button className="btn" onClick={()=>void review()}>Refresh client balances</button>
    {status.can_migrate&&!hasVerifiedOpening&&<OpeningMigrationForm token={token} bankId={bank.id} asOf={date} onPosted={()=>void review()} />}
    <h3>Outstanding receipts and payments</h3>{!candidates?.outstanding.length&&<p>No eligible outstanding postings.</p>}{candidates?.outstanding.map(e=><label key={e.pair_id}>{e.case_number} · {e.description} · {money(e.direction==='debit'?-e.amount_pence:e.amount_pence)}<input value={items[e.pair_id]||''} maxLength={1000} placeholder="Explain to include; leave blank to exclude" onChange={event=>setItems({...items,[e.pair_id]:event.target.value})} /></label>)}
    <label>Opening cashbook balance (£)<input inputMode="decimal" value={cash} onChange={e=>setCash(e.target.value)} /></label>
    <label>Verification reason<textarea value={reason} maxLength={2000} onChange={e=>setReason(e.target.value)} /></label>
    <button className="btn primary" disabled={!selected.length||!candidates} onClick={()=>setStep(3)}>Review opening reconciliation</button>
    </fieldset>
   </>}
   {step===3&&bank&&<><table className="reportsTable"><tbody>{[['Statement closing balance',statementPence||0],['Outstanding receipts less payments',outstanding],['Adjusted bank balance',(statementPence||0)+outstanding],['Opening cashbook balance',cashPence||0],['Client ledger total',total]].map(([label,value])=><tr key={label}><th>{label}</th><td>{money(Number(value))}</td></tr>)}</tbody></table>
    {blocked&&<p role="alert">Verification requires retained statement evidence, matching adjusted bank/cashbook/client balances, no negative or unallocated client balances, a reference and reason, and a nominated approver.</p>}
    <p>Statement evidence: {evidence.filter(item=>selected.includes(item.id)).map(item=>item.filename).join(', ')} · {reference}</p><p>Verification reason: {reason}</p>
    <p>Verification records an immutable opening. Later corrections retain the original version and must respect period locks.</p>
    <button className="btn primary" disabled={busy||blocked} onClick={()=>void run(async()=>{await apiFetch('/reports/three-way/openings',{token,method:'POST',json:{firm_bank_account_id:bank.id,as_of:date,statement_balance_pence:statementPence,cashbook_balance_pence:cashPence,reference,reason,previous_id:candidates?.previous_id,evidence_ids:selected,outstanding:Object.fromEntries(Object.entries(items).filter(([,v])=>v.trim()))}});setVerified(true);onVerified()})}>Verify opening reconciliation</button>
   </>}
  </>
 </div>
}
