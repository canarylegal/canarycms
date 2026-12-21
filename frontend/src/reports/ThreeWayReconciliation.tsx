import { useCallback, useEffect, useRef, useState, type ReactNode, type Dispatch, type SetStateAction } from 'react'
import { apiFetch, apiUrl, applyAuthHeaders } from '../api'
import type { FirmBankAccountOut, UnpresentedLedgerLegOut } from '../types/bank'
import type {Coverage} from './ReconciliationCoverage'
import { ReconciliationRegister, type StoredReport } from './ReconciliationRegister'
import { StoredReconciliation } from './StoredReconciliation'
import { ReconciliationMatching, type MatchingPlan } from './ReconciliationMatching'
import { StatementEvidencePanel, type StatementEvidence, type StatementUpload } from './StatementEvidencePanel'
import type { ReportTab } from './types'
import { localToday, formatMoneyPence, parsePoundsToPence } from './utils'

type Client = { case_id: string; case_number: string; client_name?:string; matter_title?:string; balance_pence: number }
type Movement = { running_balance_pence?:number; client_name?:string; matter_title?:string; pair_id: string; date?: string; case_number?: string; description: string; amount_pence: number; reason?: string; confirmed?: boolean; classification?: string; reference?: string }
type Continuity = {id:string;version:number;date:string;status:string;reference:string;statement_balance_pence:number;cashbook_balance_pence:number;client_ledger_total_pence:number;period_movement_pence:number;roll_forward_difference_pence:number}
type ReviewContext = {previous:Continuity|null;carried_timing:Record<string,string>;issues:string[];cashbook_balance_pence:number;client_ledger_total_pence:number}
type Report = {
  presentation?:{version:number;cashbook:Movement[];clients:Client[];debit_clients:Client[];credit_total_pence:number;debit_total_pence:number;opening_balance_pence:number;closing_balance_pence:number}
  continuity?:Continuity|null
  selected_statement_imports?: {id:string}[]
  statement_evidence?: StatementEvidence[]
  bank: { id: string; name: string }; date: string; statement_reference: string; timing: Record<string,string>
  statement_balance_pence: number; adjusted_bank_balance_pence: number; cashbook_balance_pence: number
  client_ledger_total_pence: number; bank_to_cashbook_difference_pence: number; cashbook_to_ledger_difference_pence: number
  clients: Client[]; unallocated: Client[]; cashbook: Movement[]; outstanding: Movement[]
  unmatched: { id: string; date: string; description: string; amount_pence: number; ignored: boolean }[]
  issues: string[]; opening: { date: string; balance_pence: number; reference: string } | null
}
type Preparation = {balance:string;reference:string;notes:string;timing:Record<string,string>;evidence:StatementEvidence[];evidence_ids:string[];statement_import_ids:string[];opening:{date:string|null;cash:string;statement:string;reference:string;reason:string;items:Record<string,string>}}
type Saved = { preparation?:Preparation|null; id: string; version: number; status: string; format: string; date: string; bank_id: string; notes: string; report: Report | null; prepared_by: string; prepared_at: string; approved_by: string | null; approved_at: string | null }
type Opening = { clients: Client[]; unallocated: Client[]; outstanding: UnpresentedLedgerLegOut[]; previous_id: string | null; previous?: {date: string; reference: string;statement_balance_pence?:number;cashbook_balance_pence?:number;client_ledger_total_pence?:number;outstanding_receipts_pence?:number;outstanding_payments_pence?:number;adjusted_bank_balance_pence?:number} | null }
const evidenceSignature = (items: StatementEvidence[]) => JSON.stringify(items.map(item => [item.id, item.sha256, item.import_id, item.line_count, item.period_from, item.period_to]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))))
const money = formatMoneyPence
// Owned by App for this login only. Financial drafts are never written to browser storage.
export type ReportsWorkspace = { current: { tab?: ReportTab; dirty?: boolean; values?: Record<string, unknown> } }
function useRetainedState<T>(workspace: ReportsWorkspace | undefined, key: string, initial: T | (() => T)) {
  const [value, setValue] = useState<T>(() => workspace?.current.values && key in workspace.current.values
    ? workspace.current.values[key] as T : typeof initial === 'function' ? (initial as () => T)() : initial)
  useEffect(() => { if (workspace) { workspace.current.values ??= {}; workspace.current.values[key] = value } }, [workspace, key, value])
  return [value, setValue] as const
}
type BankWork = {
  contextApplied:boolean;carriedTiming:Record<string,string>
  importIds:string[];matchingChanged:boolean;balance:string;reference:string;notes:string;timing:Record<string,string>
  report:Report|null;evidence:StatementEvidence[];selected:Saved|null;reason:string
  openingDate:string;openingCash:string;openingStatement:string;openingRef:string;openingReason:string
  opening:Opening|null;openingItems:Record<string,string>
}
const emptyWork:BankWork={contextApplied:false,carriedTiming:{},importIds:[],matchingChanged:false,balance:'',reference:'',notes:'',timing:{},report:null,evidence:[],selected:null,reason:'',openingDate:'',openingCash:'',openingStatement:'',openingRef:'',openingReason:'',opening:null,openingItems:{}}
function workFrom(row:Saved):BankWork{
 const p=row.preparation
 return {...emptyWork,contextApplied:!p,selected:row,report:p?null:row.report,evidence:p?.evidence||row.report?.statement_evidence||[],importIds:p?.statement_import_ids||row.report?.selected_statement_imports?.map(i=>i.id)||[],notes:p?.notes||row.notes||'',balance:p?p.balance:row.report?(row.report.statement_balance_pence/100).toFixed(2):'',reference:p?.reference||row.report?.statement_reference||'',timing:p?.timing||row.report?.timing||{},openingDate:p?.opening.date||'',openingCash:p?.opening.cash||'',openingStatement:p?.opening.statement||'',openingRef:p?.opening.reference||'',openingReason:p?.opening.reason||'',openingItems:p?.opening.items||{}}
}
function preparationFrom(w:BankWork){return {balance:w.balance,reference:w.reference,notes:w.notes,evidence_ids:w.evidence.map(e=>e.id).sort(),statement_import_ids:[...w.importIds].sort(),timing:Object.fromEntries(Object.entries(w.timing).filter(([,v])=>v.trim()).sort()),opening:{date:openingIsDirty(w)?w.openingDate||null:null,cash:w.openingCash,statement:w.openingStatement,reference:w.openingRef,reason:w.openingReason,items:Object.fromEntries(Object.entries(w.openingItems).filter(([,v])=>v.trim()).sort())}}}

function useBankField<K extends keyof BankWork>(bank:string,accounts:Record<string,BankWork>,setAccounts:Dispatch<SetStateAction<Record<string,BankWork>>>,key:K){
  const setter=useCallback((value:SetStateAction<BankWork[K]>)=>setAccounts(current=>{
    const account=current[bank]||emptyWork
    return {...current,[bank]:{...account,[key]:typeof value==='function'?(value as (previous:BankWork[K])=>BankWork[K])(account[key]):value}}
  }),[bank,setAccounts,key])
  return [(accounts[bank]||emptyWork)[key],setter] as const
}
function workUnsaved(w:BankWork){if(w.selected?.preparation)return w.matchingChanged||JSON.stringify(preparationFrom(w))!==JSON.stringify(preparationFrom(workFrom(w.selected)));return Boolean(w.selected?.report&&(w.matchingChanged||JSON.stringify([...w.importIds].sort())!==JSON.stringify((w.selected.report.selected_statement_imports||[]).map(i=>i.id).sort())||parsePoundsToPence(w.balance)!==w.selected.report.statement_balance_pence||evidenceSignature(w.evidence)!==evidenceSignature(w.selected.report.statement_evidence||[])||w.reference!==w.selected.report.statement_reference||w.notes!==(w.selected.notes||'')||JSON.stringify(Object.entries(w.timing).filter(([,v])=>v.trim()).sort())!==JSON.stringify(Object.entries(w.selected.report.timing).sort())))}
function workDirty(w:BankWork=emptyWork){return w.selected?.status!=='approved'&&(w.selected?workUnsaved(w):Boolean(w.importIds.length||w.evidence.length||w.balance||w.reference||w.notes||Object.values(w.timing).some(Boolean)))}
function openingIsDirty(w:BankWork=emptyWork){return Boolean(w.openingCash||w.openingStatement||w.openingRef||w.openingReason||Object.values(w.openingItems).some(Boolean))}
function readableDate(value: string) {
  const date = new Date(value.length === 10 ? `${value}T12:00:00` : /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`)
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('en-GB', value.length === 10
    ? {day:'numeric', month:'short', year:'numeric'}
    : {day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit', timeZoneName:'short'}).format(date)
}
function Schedule({label, children}: {label: string; children: ReactNode}) {
  return <div className="threeWaySchedule" role="region" aria-label={label} tabIndex={0}>{children}</div>
}
function EmptyRow({columns}: {columns: number}) { return <tr><td colSpan={columns}>None.</td></tr> }

export function ThreeWayReconciliation({ token, workspace, matchingOnly = false, initialBank, onInitialBankConsumed }: { token: string; workspace?: ReportsWorkspace; matchingOnly?: boolean; initialBank?: string; onInitialBankConsumed?: () => void }) {
  const [screen,setScreen] = useState<'register'|'workflow'|'original'>(matchingOnly?'workflow':'register')
  const [original,setOriginal] = useState<StoredReport|null>(null)
  const [loading,setLoading] = useState(true)
  const [step,setStep] = useRetainedState<number>(workspace,'step',1)
  const [banks,setBanks]=useState<FirmBankAccountOut[]>([])
  const [bank,setBank]=useRetainedState(workspace,'bank','')
  const [scope,setScope]=useRetainedState<string[]|null>(workspace,'bankScope',null)
  const [approvedView,setApprovedView]=useRetainedState(workspace,'approvedView',false)
  const bankIds=scope??(bank?[bank]:[])
  const activeBanks=banks.filter(b=>b.is_active!==false)
  const allBanks=activeBanks.length?activeBanks:banks
  const allLabel=activeBanks.length?'All active client banks':'All listed client banks'
  const allSelected=allBanks.length>0&&allBanks.every(b=>bankIds.includes(b.id))
  const someSelected=allBanks.some(b=>bankIds.includes(b.id))
  const allCheckbox=useRef<HTMLInputElement>(null)
  useEffect(()=>{if(allCheckbox.current)allCheckbox.current.indeterminate=someSelected&&!allSelected},[someSelected,allSelected,screen,step])
  const [accounts,setAccounts]=useRetainedState<Record<string,BankWork>>(workspace,'bankWork',{})
  const [uploads,setUploads]=useRetainedState<StatementUpload[]>(workspace,'statementUploads',[])
  const [date,setDate]=useRetainedState(workspace,'date',localToday)
  const [statementMessage,setStatementMessage]=useRetainedState(workspace,'statementMessage','')
  useEffect(() => {
    if (!initialBank) return
    setAccounts(current => current[initialBank]?.selected?.status==='draft' ? current : {...current,[initialBank]:emptyWork})
    setBank(initialBank); setScope([initialBank]); setStep(1); setApprovedView(false); setScreen('workflow')
    onInitialBankConsumed?.()
  }, [initialBank, onInitialBankConsumed, setBank, setScope, setStep, setApprovedView, setAccounts])
  const [coverage,setCoverage]=useState<Coverage|null>(null)
  const canApprove=coverage?.can_approve===true
  const today=coverage?.as_of||localToday()
  const [correctOpening,setCorrectOpening]=useState(false)
  useEffect(()=>setCorrectOpening(false),[bank,screen])
  const [saved, setSaved] = useState<StoredReport[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [importIds]=useBankField(bank,accounts,setAccounts,'importIds')
  const [,setMatchingChanged]=useBankField(bank,accounts,setAccounts,'matchingChanged')
  const [balance,setBalance]=useBankField(bank,accounts,setAccounts,'balance')
  const [reference,setReference]=useBankField(bank,accounts,setAccounts,'reference')
  const [notes,setNotes]=useBankField(bank,accounts,setAccounts,'notes')
  const [timing,setTiming]=useBankField(bank,accounts,setAccounts,'timing')
  const [report,setReport]=useBankField(bank,accounts,setAccounts,'report')
  const [evidence,setEvidence]=useBankField(bank,accounts,setAccounts,'evidence')
  const [selected,setSelected]=useBankField(bank,accounts,setAccounts,'selected')
  const [reason,setReason]=useBankField(bank,accounts,setAccounts,'reason')
  const [openingDate,setOpeningDate]=useBankField(bank,accounts,setAccounts,'openingDate')
  const [openingCash,setOpeningCash]=useBankField(bank,accounts,setAccounts,'openingCash')
  const [openingStatement,setOpeningStatement]=useBankField(bank,accounts,setAccounts,'openingStatement')
  const [openingRef,setOpeningRef]=useBankField(bank,accounts,setAccounts,'openingRef')
  const [openingReason,setOpeningReason]=useBankField(bank,accounts,setAccounts,'openingReason')
  const [opening,setOpening]=useBankField(bank,accounts,setAccounts,'opening')
  const [openingItems,setOpeningItems]=useBankField(bank,accounts,setAccounts,'openingItems')
  const [reviewContext,setReviewContext]=useState<ReviewContext|null>(null)
  const reviewRequest=useRef<Promise<void>>(Promise.resolve())
  const [reviewLoading,setReviewLoading]=useState(false)
  const [reviewFailed,setReviewFailed]=useState(false)
  const [reviewRetry,setReviewRetry]=useState(0)
  const [recovery,setRecovery]=useState<{bank:string;date:string;row:Saved|null}|null>(null)
  useEffect(()=>{
    let active=true;setReviewContext(null);setReviewFailed(false);setReviewLoading(false)
    if(screen==='workflow'&&step===3&&bank&&!matchingOnly&&selected?.status!=='approved'){
      setReviewLoading(true)
      reviewRequest.current=reviewRequest.current.then(async()=>{
      if(!active)return
      const result=await apiFetch<ReviewContext>(`/reports/three-way/review-context?bank_id=${bank}&as_of=${date}`,{token})
      if(!active)return;setReviewContext(result)
      setAccounts(current=>{const w=current[bank]||emptyWork;if(w.contextApplied||w.selected)return current
        const next={...w.timing};for(const [pair,explanation] of Object.entries(w.carriedTiming))if(next[pair]===explanation&&!result.carried_timing?.[pair])delete next[pair]
        return {...current,[bank]:{...w,contextApplied:true,carriedTiming:result.carried_timing||{},timing:{...result.carried_timing,...next}}}
      })
    }).catch(e=>{if(active){setReviewFailed(true);setFeedbackArea('report');setError(e.message||'Could not load previous reconciliation')}}).finally(()=>{if(active)setReviewLoading(false)})
    }
    return()=>{active=false}
  },[screen,step,bank,date,token,matchingOnly,selected?.status,setAccounts,reviewRetry])
  const [completionMatching,setCompletionMatching]=useState<MatchingPlan|null>(null)
  const [completionError,setCompletionError]=useState('')
  useEffect(()=>{
    let active=true;setCompletionMatching(null);setCompletionError('')
    if(screen==='workflow'&&step===4&&bank&&!matchingOnly&&selected?.status!=='approved'){
      void apiFetch<MatchingPlan>(`/reports/three-way/matching?${new URLSearchParams({bank_id:bank,as_of:date,all_imports:'true'})}`,{token})
        .then(value=>{if(active)setCompletionMatching(value)})
        .catch(e=>{if(active)setCompletionError(e.message||'Could not verify matching status')})
    }
    return()=>{active=false}
  },[screen,step,bank,date,token,matchingOnly,selected?.status,selected?.version])
  const completionLines=(completionMatching?.lines||[]).filter(line=>(!completionMatching?.period_start||line.date>=completionMatching.period_start)&&line.date<=date&&line.status!=='duplicate')
  const completionUnmatched=completionLines.filter(line=>line.status!=='matched')
  const [openingStatus, setOpeningStatus] = useState<Opening | null>(null)
  const [feedbackArea, setFeedbackArea] = useState('report')
  const feedbackRef = useRef<HTMLParagraphElement>(null)
  const [printUrl, setPrintUrl] = useState('')
  const printDialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (printUrl) printDialog.current?.showModal() }, [printUrl])
  const printFrame = useRef<HTMLIFrameElement>(null)
  useEffect(() => { if (error) { feedbackRef.current?.focus(); feedbackRef.current?.scrollIntoView?.({block:'center'}) } }, [error])
  useEffect(() => () => { if (printUrl) URL.revokeObjectURL(printUrl) }, [printUrl])
  useEffect(() => {
    let active = true
    setOpeningStatus(null)
    if (screen==='workflow' && bank && !matchingOnly && selected?.status!=='approved') void apiFetch<Opening>(`/reports/three-way/opening-candidates?bank_id=${bank}&as_of=${openingDate || date}`, {token})
      .then(result => { if (active) { setOpeningStatus(result); if (!openingDate && result.previous) setOpeningDate(result.previous.date) } })
      .catch(e => { if (active) { setFeedbackArea('opening'); setError(e.message ?? 'Could not check opening evidence') } })
    return () => { active = false }
  }, [bank, openingDate, date, token, setOpeningDate, matchingOnly, screen, selected?.status])
  const load = useCallback(async () => {
    setLoading(true)
    try {
    const [b, r, c] = await Promise.all([
      apiFetch<FirmBankAccountOut[]>('/accounts/banking/bank-accounts?kind=client&active_only=false', { token }),
      matchingOnly ? Promise.resolve([] as StoredReport[]) : apiFetch<StoredReport[]>('/reports/three-way/register', { token }),
      matchingOnly ? Promise.resolve(null) : apiFetch<Coverage>('/reports/three-way/coverage',{token}),
    ])
    setCoverage(c); setBanks(b); setBank(current => current || b.find(item=>item.is_active!==false)?.id || b[0]?.id || ''); setSaved(r)
    } finally {setLoading(false)}
  }, [token, setBank, matchingOnly])
  useEffect(() => { void load().catch(e => setError(e.message ?? 'Could not load reconciliations')) }, [load])
  async function run(action: () => Promise<void>, area = 'report') {
    setBusy(true); setFeedbackArea(area); setError(''); setMessage('')
    try { await reviewRequest.current; await action() } catch (e) { setError((e as Error).message ?? 'Request failed') } finally { setBusy(false) }
  }
  function payload() {
    const amount = parsePoundsToPence(balance)
    if (!date) throw new Error('Choose a reconciliation date')
    if (!ready) throw new Error('Select a corresponding statement for every bank and finish the pending uploads before continuing.')
    if (amount === null || !reference.trim()) throw new Error('Enter a verified statement closing balance and evidence reference')
    return { firm_bank_account_id: bank, period_end_date: date, statement_balance_pence: amount,
      reference, notes, statement_import_ids:importIds, evidence_ids: evidence.map(item => item.id), timing: Object.fromEntries(Object.entries(timing).filter(([, v]) => v.trim())), expected_version: selected?.version ?? null }
  }
  const preview = () => run(async () => { setReport(await apiFetch<Report>('/reports/three-way/preview', { token, method: 'POST', json: payload() })) })
  const save = () => run(async () => {
    const row = await apiFetch<Saved>('/reports/three-way', { token, method: 'POST', json: payload() })
    setEvidence(row.report?.statement_evidence || [])
    setMatchingChanged(false); setSelected(row); setReport(row.report); setStep(4); setFeedbackArea('approval'); setMessage('Draft saved. Review the saved figures before approval.'); await load()
  })
  async function findSavedDraft(id:string,at:string){
    const register=await apiFetch<StoredReport[]>('/reports/three-way/register',{token})
    const entry=register.find(r=>r.source==='bank'&&r.bank_id===id&&r.date===at&&r.format==='three_way_v1')
    return entry?apiFetch<Saved>(`/reports/three-way/${entry.id}`,{token}):null
  }
  const saveProgress=()=>run(async()=>{
    if(uploads.length)throw new Error('Upload or remove queued files before saving progress; queued files cannot be restored after closing the tab.')
    setRecovery(null);let recovered=false
    for(const id of bankIds){
      const w=accounts[id]||emptyWork;if(w.selected?.status==='approved')continue
      const submitted=preparationFrom(w)
      let row:Saved
      try{
        row=await apiFetch<Saved>('/reports/three-way/preparations',{token,method:'POST',json:{firm_bank_account_id:id,period_end_date:date,expected_version:w.selected?.version??null,...submitted}})
      }catch(e){
        // A response may be lost after commit. Verify the exact version and inputs;
        // never replace different local work with another user's saved draft.
        const latest=await findSavedDraft(id,date).catch(()=>null)
        if(latest?.status==='draft'&&latest.preparation&&latest.bank_id===id&&latest.date===date&&latest.version===(w.selected?w.selected.version+1:0)&&JSON.stringify(preparationFrom(workFrom(latest)))===JSON.stringify(submitted)){
          row=latest;recovered=true
        }else{
          setRecovery({bank:id,date,row:latest})
          throw new Error(`${(e as Error).message}. Your inputs are retained. Check the saved draft before retrying or reloading.`)
        }
      }
      setAccounts(current=>({...current,[id]:workFrom(row)}))
    }
    await load();setMessage(`${recovered?'The connection was interrupted; the saved draft was retrieved and its version and inputs verified. ':''}Progress saved for the selected banks. You can close this tab and Continue from the report list. Review and calculate before finalising.`)
  },'progress')
  const locked = selected?.status === 'approved'
  const unsaved=workUnsaved(accounts[bank]||emptyWork)
  const dirty=bankIds.some(id=>workDirty(accounts[id]))
  const openingDirty=bankIds.some(id=>openingIsDirty(accounts[id]))
  const missing=banks.filter(b=>bankIds.includes(b.id)&&accounts[b.id]?.selected?.status!=='approved'&&!accounts[b.id]?.importIds.length&&!accounts[b.id]?.evidence.length)
  const ready=bankIds.length>0&&missing.length===0&&uploads.length===0
  const statementAccounts=banks.filter(b=>bankIds.includes(b.id)).map(b=>({...b,evidence:accounts[b.id]?.evidence||[],importIds:accounts[b.id]?.importIds||[],locked:accounts[b.id]?.selected?.status==='approved'}))
  useEffect(()=>{if(workspace)workspace.current.dirty=dirty||openingDirty||uploads.length>0},[workspace,dirty,openingDirty,uploads.length])
  function canDiscard(){return !(dirty||openingDirty||uploads.length)||window.confirm('Discard the unsaved reconciliation or opening changes? Cancel to keep working.')}
  async function loadExisting(ids:string[],at:string){
    const candidates=saved.filter(row=>ids.includes(row.bank_id||'')&&row.date===at&&row.format==='three_way_v1')
    const rows=await Promise.all(candidates.map(row=>apiFetch<Saved>(`/reports/three-way/${row.id}`,{token})))
    setAccounts(current=>{const next={...current};for(const row of rows)if(!workDirty(current[row.bank_id])&&!openingIsDirty(current[row.bank_id]))next[row.bank_id]=workFrom(row);return next})
  }
  function chooseBanks(ids:string[]){
    const removed=bankIds.filter(id=>!ids.includes(id))
    if(removed.some(id=>workDirty(accounts[id])||openingIsDirty(accounts[id]))&&!window.confirm('Remove these banks and discard their unsaved reconciliation changes?'))return
    setScope(ids);if(!ids.includes(bank))setBank(ids[0]||'')
    void run(()=>loadExisting(ids,date),'evidence')
    setAccounts(current=>Object.fromEntries(Object.entries(current).filter(([id])=>!removed.includes(id))))
    setUploads(current=>current.map(item=>ids.includes(item.bankId)?item:{...item,bankId:''}))
  }
  const finalisationBlockers:string[]=[]
  if(!locked){
    if(date>today)finalisationBlockers.push('A future reconciliation date cannot be finalised. Choose today or an earlier date in Statement.')
    if(!canApprove)finalisationBlockers.push('A nominated reconciliation approver must finalise this report. Ask an administrator to assign the reconciliation-approval permission to an eligible signatory.')
    if(!evidence.length)finalisationBlockers.push('Retain an original bank statement in Statement; an imported transaction list or typed reference alone is insufficient.')
    if(step===4){
      if(completionError)finalisationBlockers.push(`Matching status could not be verified: ${completionError}. Return to Match and review.`)
      else if(!completionMatching)finalisationBlockers.push('Checking current transaction matches…')
      else if(completionUnmatched.length)finalisationBlockers.push(`${completionUnmatched.length} bank statement ${completionUnmatched.length===1?'entry still needs':'entries still need'} matching or confirmation in Match.`)
    }
    if(!ready)finalisationBlockers.push('Select a statement for every bank and finish pending uploads in Statement.')
    if(selected?.preparation||!selected||!report)finalisationBlockers.push('Calculate and save the reconciliation in Review.')
    else if(unsaved)finalisationBlockers.push('Save the changed draft in Review before finalising.')
    if(openingIsDirty(accounts[bank]))finalisationBlockers.push('Verify or clear the unsaved opening balance changes in Review.')
    if((report&&!report.opening)||(!report&&openingStatus&&!openingStatus.previous_id))finalisationBlockers.push('Verify the opening balances in Review.')
    if(report){
      if(report.bank_to_cashbook_difference_pence)finalisationBlockers.push(`Bank to cashbook difference: ${money(report.bank_to_cashbook_difference_pence)}. Resolve it in Review.`)
      if(report.cashbook_to_ledger_difference_pence)finalisationBlockers.push(`Cashbook to ledger difference: ${money(report.cashbook_to_ledger_difference_pence)}. Resolve it in Review.`)
      finalisationBlockers.push(...report.issues)
    }
  }
  const blockers=[...new Set(finalisationBlockers)]
  const resolved:string[]=[]
  const currentSavedReport=Boolean(!selected?.preparation&&selected?.report&&report&&!unsaved&&!openingIsDirty(accounts[bank]))
  if(completionMatching&&!completionError&&completionLines.length&&!completionUnmatched.length)resolved.push(`All bank statement entries matched (${completionLines.length}).`)
  if(ready)resolved.push('Statements selected for every bank; no uploads pending.')
  if(!openingIsDirty(accounts[bank])&&(report?.opening||openingStatus?.previous_id))resolved.push('Opening balances verified.')
  if(currentSavedReport){
    resolved.push('Latest reconciliation calculations saved.')
    if(report!.bank_to_cashbook_difference_pence===0)resolved.push('Bank and cashbook balances agree.')
    if(report!.cashbook_to_ledger_difference_pence===0)resolved.push('Cashbook and client ledger balances agree.')
    if(!report!.issues.length)resolved.push('No accounting review issues in the saved report.')
  }
  const feedback = (area: string) => feedbackArea === area && <>
    {error && <p ref={feedbackRef} tabIndex={-1} role="alert" className="error">{error}</p>}
    {message && <p role="status">{message}</p>}
  </>
  function reset(){setRecovery(null);setScreen('workflow');setError('');setMessage('');setAccounts({});setUploads([]);setApprovedView(false);setStatementMessage('');setStep(1);setArchives([])}
  function open(row:Saved,standalone=false){
    setRecovery(null)
    const next=workFrom(row)
    setAccounts(current=>({...(!standalone?current:{}),[row.bank_id]:next}))
    if(standalone){setScope([row.bank_id]);setUploads([]);setApprovedView(row.status==='approved')}
    setScreen('workflow');setBank(row.bank_id);setDate(row.date);setArchives([]);setError('');setMessage('')
    setStep(row.status==='approved'||next.evidence.length||next.importIds.length?3:1)
  }
  async function download(row: Saved, snapshotId?: string) {
    const headers = new Headers(); applyAuthHeaders(headers, token)
    const response = await fetch(apiUrl(snapshotId ? `/reports/approved-snapshots/${snapshotId}/download` : `/reports/three-way/${row.id}/report`), { headers })
    if (!response.ok) throw new Error((await response.json()).detail || 'Download failed')
    const url = URL.createObjectURL(await response.blob()); const a = document.createElement('a')
    a.href = url; a.download = `reconciliation-${row.date}${snapshotId || row.status === 'approved' ? '.zip' : '.html'}`; a.click(); URL.revokeObjectURL(url)
  }
  const [archives, setArchives] = useState<{snapshot_id: string; version: number; approved_at: string}[]>([])
  const returnToReports = () => { setScreen('register');setError('');setMessage('');void load().catch(e=>setError(e.message)) }
  const startNew=()=>{if(canDiscard()){reset();const id=banks.find(b=>b.is_active!==false)?.id||banks[0]?.id||'';setBank(id);setScope(id?[id]:[]);setDate(localToday());void run(()=>loadExisting(id?[id]:[],localToday()),'evidence')}}
  const hasCurrentWork=Boolean(dirty||openingDirty||uploads.length||bankIds.some(id=>accounts[id]?.selected?.status==='draft'))
  const currentDrafts:StoredReport[]=hasCurrentWork?bankIds.filter(id=>accounts[id]?.selected?.status!=='approved').map(id=>{
    const work=accounts[id]||emptyWork
    const stored=saved.find(row=>row.source==='bank'&&row.bank_id===id&&row.date===date&&row.format==='three_way_v1'&&row.status==='draft')
    const changed=workDirty(work)||openingIsDirty(work)||uploads.some(file=>file.bankId===id||!file.bankId)
    return {...stored,id:stored?.id||`current:${id}`,source:'bank',bank_id:id,bank_name:banks.find(b=>b.id===id)?.name||'Bank not selected',date,status:'draft',format:'three_way_v1',prepared_by:stored?.prepared_by||'You',prepared_at:stored?.prepared_at||'',approved_by:null,approved_at:null,current:true,unsaved:stored?(changed?'changes':undefined):'new'}
  }):[]
  if(hasCurrentWork&&!currentDrafts.length&&uploads.length)currentDrafts.push({id:'current:unassigned',source:'bank',bank_id:null,bank_name:'Banks not selected',date,status:'draft',format:'three_way_v1',prepared_by:'You',prepared_at:'',approved_by:null,approved_at:null,current:true,unsaved:'new'})
  const registerRows=[...currentDrafts,...saved.filter(row=>!currentDrafts.some(draft=>draft.id===row.id&&draft.source===row.source))]
  if(!matchingOnly&&screen==='register')return <ReconciliationRegister rows={registerRows} banks={banks} coverage={coverage} loading={loading} busy={busy} error={error}
    onNew={startNew} onRefresh={()=>void run(load,'list')}
    onOpen={item=>{if(item.current){if(item.bank_id)setBank(item.bank_id);setScreen('workflow');setError('');setMessage('');return}if(!canDiscard())return;if(item.format==='three_way_v1')void run(async()=>open(await apiFetch<Saved>(`/reports/three-way/${item.id}`,{token}),true),'list');else {reset();setOriginal(item);setScreen('original')}}} />
  if(!matchingOnly&&screen==='original'&&original)return <StoredReconciliation token={token} item={original} onBack={returnToReports} />
  return <section className="reportsSection stack threeWay" aria-label="Three-way reconciliation" style={{ gap: 14 }}>
    {!matchingOnly&&<div className="threeWayBack"><button className="btn" disabled={busy} onClick={returnToReports}>Back</button></div>}
    <div className="threeWayWorkflowHeader"><h2>{matchingOnly?'Client account reconciliation — statement preparation':'Three-way client account reconciliation'}</h2></div>
    <p hidden={step!==1}>{matchingOnly?'Select a statement and confirm its matches. A colleague with Run reports permission can complete Review and Finalise.':'Select banks and statements, confirm transaction matches, then review and finalise each bank’s reconciliation.'}</p>
    {!matchingOnly&&!locked&&<div className="row threeWayActions"><button className="btn" disabled={busy||reviewLoading||loading||!bankIds.length||uploads.length>0} onClick={()=>void saveProgress()}>Save progress</button><small>Save before closing. Upload queued files first; each bank is saved separately.</small></div>}
    <nav aria-label="Reconciliation steps" className="row threeWayActions threeWaySteps">{(matchingOnly?['Statement','Match']:['Statement','Match','Review','Finalise']).map((label,index)=><button key={label} className={`btn ${step===index+1?'primary':''}`} aria-current={step===index+1?'step':undefined} disabled={busy||(index>0&&!ready)} onClick={()=>setStep(index+1)}>{index+1}. {label}</button>)}</nav>
    {feedback('progress')}
    {recovery&&<section className="threeWayReview" aria-label="Draft recovery">
      <p>Your unsaved inputs are still here. Checking the server does not replace them.</p>
      {recovery.row&&<p>Saved draft: {readableDate(recovery.row.date)} · {recovery.row.prepared_by} · version {recovery.row.version}. Notes: {recovery.row.notes||'None'}</p>}
      <div className="row threeWayActions"><button className="btn" disabled={busy} onClick={()=>void run(async()=>{const row=await findSavedDraft(recovery.bank,recovery.date);setRecovery({...recovery,row});setMessage(row?'Saved draft found. Reload only if you want to replace your local inputs.':'No saved draft found. Your local inputs are retained; retry Save progress when the connection is available.')},'progress')}>Check saved draft</button>
      <button className="btn" disabled={busy||!recovery.row} onClick={()=>{if(window.confirm('Replace your local inputs for this bank with the saved draft? Cancel to keep working.'))void run(async()=>{const row=await findSavedDraft(recovery.bank,recovery.date);if(!row)throw new Error('Saved draft no longer exists; local inputs retained');setAccounts(current=>({...current,[row.bank_id]:workFrom(row)}));setRecovery(null);await load();setMessage('Saved draft reloaded. Review its inputs before continuing.')},'progress')}}>Reload saved draft</button></div>
    </section>}
    {step===2&&<>
      <ReconciliationMatching token={token} date={date} banks={statementAccounts.map(a=>({id:a.id,name:a.name,locked:a.locked}))} busy={busy} run={run} feedback={feedback('matching')}
        onChanged={ids=>setAccounts(current=>{const next={...current};for(const id of ids){const value=current[id]||emptyWork;if(value.selected?.status!=='approved')next[id]={...value,report:null,matchingChanged:true,contextApplied:false}}return next})} />
      {!matchingOnly&&<button className="btn primary" disabled={busy||!ready} onClick={()=>setStep(3)}>Review balances and differences</button>}
    </>}
    {step===1&&<>
      <fieldset disabled={busy} className="stack">
        <legend>Reconciliation banks</legend>
        <label className="statementFileChoice"><input ref={allCheckbox} type="checkbox" disabled={!allBanks.length} checked={allSelected} onChange={e=>chooseBanks(e.target.checked?[...new Set([...bankIds,...allBanks.map(b=>b.id)])]:bankIds.filter(id=>!allBanks.some(b=>b.id===id)))} />{allLabel}</label>
        {!activeBanks.length&&banks.length>0&&<p>No active client banks are configured. The listed accounts are inactive and can be selected for historical reconciliation.</p>}
        <small>{bankIds.length} of {banks.length} client banks selected.</small>
        <div className="reconciliationBankChoices">{banks.map(b=><label key={b.id} className="statementFileChoice"><input type="checkbox" value={b.id} checked={bankIds.includes(b.id)} onChange={e=>chooseBanks(e.target.checked?[...bankIds,b.id]:bankIds.filter(id=>id!==b.id))} />{b.name}{b.is_active===false?' (inactive)':''}</label>)}</div>
        <label>Reconciliation date<input type="date" max={today} disabled={approvedView} aria-describedby="reconciliation-date-help" value={date} onChange={e=>{
          if(e.target.value===date||!canDiscard())return;const at=e.target.value;setDate(at);setAccounts({});setStatementMessage('');void run(()=>loadExisting(bankIds,at),'evidence')
        }} /></label>
        <small id="reconciliation-date-help">The closing date shared by the selected banks. Choose today or an earlier date and confirm each bank's closing balance against its own statement.</small>
      </fieldset>
      {date>today&&<p role="alert" className="error">A future reconciliation date cannot be finalised. Choose today or an earlier date.</p>}
      {(!bankIds.length||missing.length>0||uploads.length>0)&&<p className="threeWayReview" aria-label="Statement requirements">{!bankIds.length?'Select at least one bank.':missing.length?`Statement required for: ${missing.map(b=>b.name).join(', ')}.`:'Finish uploading or remove the pending files before continuing.'}</p>}
      <StatementEvidencePanel token={token} accounts={statementAccounts} date={date} message={statementMessage} setMessage={setStatementMessage} uploads={uploads} setUploads={setUploads} busy={busy} matchingOnly={matchingOnly} run={run} feedback={feedback('evidence')}
        onChange={(id,update)=>setAccounts(current=>{const w=current[id]||emptyWork;if(w.selected?.status==='approved')return current;const next=update(w);return {...current,[id]:{...w,...next,report:null,matchingChanged:true,reference:w.reference||(next.evidence.length?`${next.evidence[0].filename} — closing ${date}`:'')}}})} />
      <button className="btn primary" disabled={busy||!ready} onClick={()=>setStep(2)}>Continue to matching</button>
    </>}
    {step>=3&&<>
      {statementAccounts.length>1&&<div className="stack"><p>Review, save and approve each bank separately.</p><nav aria-label="Bank reports" className="row threeWayActions">{statementAccounts.map(a=><button key={a.id} className={`btn ${bank===a.id?'primary':''}`} aria-pressed={bank===a.id} disabled={busy} onClick={()=>{setBank(a.id);setError('');setMessage('');setArchives([])}}>{a.name} · {accounts[a.id]?.selected?.status==='approved'?'Approved':accounts[a.id]?.selected?'Saved draft':'Not saved'}</button>)}</nav></div>}
      <p className="threeWayContext" aria-label="Reconciliation context"><strong>{banks.find(b=>b.id===bank)?.name||'Choose a bank'}</strong> · {readableDate(date)}{locked?' · Approved':''}</p>
    </>}
    <div hidden={matchingOnly||step!==3} className="stack threeWayReviewSections">
    {reviewLoading&&<p role="status">Loading previous reconciliation… Calculate and save will be available when this check finishes.</p>}
    {reviewFailed&&<button className="btn" disabled={busy||reviewLoading} onClick={()=>setReviewRetry(n=>n+1)}>Retry review details</button>}
    <section className="threeWayBalanceSection threeWayOpeningSection" aria-label="Opening balances"><h3>Opening balances</h3>
    <p>The verified starting position for this bank account.</p>
    {(report?.continuity||reviewContext?.previous)&&<section className="threeWayReview" aria-label="Reconciliation continuity">
      <h3>Continuing from the previous reconciliation</h3>
      {(()=>{const previous=(report?.continuity||reviewContext?.previous)!;return <>
        <p>{readableDate(previous.date)} · {previous.status} · {previous.reference}</p>
        <table className="reportsTable threeWayBalances"><tbody><tr><th>Previous statement closing balance</th><td>{money(previous.statement_balance_pence)}</td></tr><tr><th>Previous cashbook closing balance</th><td>{money(previous.cashbook_balance_pence)}</td></tr><tr><th>Previous client ledger total</th><td>{money(previous.client_ledger_total_pence)}</td></tr><tr><th>Subsequent cashbook movements</th><td>{money(previous.period_movement_pence)}</td></tr><tr><th>Continuity difference</th><td>{money(previous.roll_forward_difference_pence)}</td></tr></tbody></table>
        <button className="btn" disabled={busy} onClick={()=>void run(async()=>download(await apiFetch<Saved>(`/reports/three-way/${previous.id}`,{token})))}>Download preceding report</button>
      </>})()}
      {!!reviewContext?.issues.length&&<ul>{reviewContext.issues.map(issue=><li key={issue}>{issue}</li>)}</ul>}
      {!!Object.keys(reviewContext?.carried_timing||{}).length&&<p>Previous explanations have been carried forward for {Object.keys(reviewContext!.carried_timing).length} still-outstanding items. Review them before saving.</p>}
      <p>The verified starting position is retained. Enter the new statement's closing balance below; the previous closing balance is not a substitute for it.</p>
    </section>}
    <div className="threeWayOpening" hidden={locked}>

      <p>{openingStatus ? openingStatus.previous
        ? `Verified opening: ${readableDate(openingStatus.previous.date)} · ${openingStatus.previous.reference}.`
        : 'Opening not verified. Complete this setup before approving your first reconciliation.'
        : 'Checking opening evidence…'}</p>
      {openingStatus?.previous?.cashbook_balance_pence!==undefined&&<table className="reportsTable threeWayBalances" aria-label="Verified opening amounts"><tbody>{([
        ['Verified opening bank statement balance',openingStatus.previous.statement_balance_pence],
        ['Outstanding opening receipts',openingStatus.previous.outstanding_receipts_pence],
        ['Outstanding opening payments',openingStatus.previous.outstanding_payments_pence],
        ['Adjusted opening bank balance',openingStatus.previous.adjusted_bank_balance_pence],
        ['Verified opening cashbook balance',openingStatus.previous.cashbook_balance_pence],
        ['Verified opening client ledger total',openingStatus.previous.client_ledger_total_pence],
      ] as [string,number|undefined][]).map(([label,value])=><tr key={label}><th>{label}</th><td>{value===undefined?'Not recorded':money(value)}</td></tr>)}</tbody></table>}
      {openingStatus?.previous&&!correctOpening&&!openingIsDirty(accounts[bank])&&<button className="btn" disabled={busy||!canApprove} onClick={()=>setCorrectOpening(true)}>Correct verified opening</button>}
      {!canApprove&&<p>Opening verification/correction requires a nominated reconciliation approver.</p>}
      {(!openingStatus?.previous||correctOpening||openingIsDirty(accounts[bank]))&&<>
      <h4>Verify opening balances and migration outstanding items</h4>
      <p>One-time starting position when bringing this account into reconciliation, not a new opening for every report. Enter balances at the end of the opening day; later movements up to and including the reconciliation date are then added. For example, an opening at 17 December covers balances through that day; a reconciliation at 18 December adds the movements on 18 December.</p>
      <p>Verify against the original bank statement and client schedule. Select only genuine outstanding receipts/payments already represented in the client balances; do not post them again. Corrections create a new evidence version and require affected approved periods to be reopened.</p>
      <fieldset disabled={busy} className="stack">
        <label>Verified starting balance date (end of day)<input type="date" aria-describedby="opening-date-help" max={date} value={openingDate} onChange={e => { setOpeningDate(e.target.value); setOpening(null); setOpeningItems({}) }} /></label>
        <small id="opening-date-help">Choose the verified cutover date on or before the reconciliation date. Existing verified dates are shown automatically; a new opening has no assumed date.</small>
        <button className="btn" disabled={!openingDate || openingDate > date} onClick={() => void run(async () => { setOpening(await apiFetch<Opening>(`/reports/three-way/opening-candidates?bank_id=${bank}&as_of=${openingDate}`, {token})); setOpeningItems({}) }, 'opening')}>Review opening client schedule</button>
        {opening && <><ClientTable rows={opening.clients} /><p>Unallocated balances:</p><ClientTable rows={opening.unallocated} />
          <h4>Migration outstanding items</h4>{opening.outstanding.length === 0 && <p>None.</p>}{opening.outstanding.map(item => <label key={item.pair_id}>{item.case_number} · {item.description} · {money(item.amount_pence * (item.direction === 'debit' ? -1 : 1))}<input aria-label={`Opening timing evidence for ${item.description}`} maxLength={1000} placeholder="Explanation includes this item; blank excludes it" value={openingItems[item.pair_id] || ''} onChange={e => setOpeningItems({...openingItems, [item.pair_id]:e.target.value})} /></label>)}
          <label>Opening cashbook balance (£)<input value={openingCash} onChange={e => setOpeningCash(e.target.value)} /></label>
          <label>Opening bank statement balance (£)<input value={openingStatement} onChange={e => setOpeningStatement(e.target.value)} /></label>
          <label>Opening evidence reference<input value={openingRef} onChange={e => setOpeningRef(e.target.value)} maxLength={1000} /></label>
          <label>Opening verification or correction reason<textarea value={openingReason} onChange={e => setOpeningReason(e.target.value)} maxLength={2000} /></label>
          {(opening.unallocated.some(row => row.balance_pence !== 0) || opening.clients.some(row => row.balance_pence < 0)) && <p className="error">Opening blocked: resolve the negative or unallocated client balances listed above. Open a matter to review its ledger.</p>}
          {!evidence.length&&<p>Attach and select the supporting opening statement in Step 1 before verifying.</p>}
          <button className="btn primary" disabled={!evidence.length||!canApprove||opening.unallocated.some(row => row.balance_pence !== 0) || opening.clients.some(row => row.balance_pence < 0)} onClick={() => void run(async () => {
            const cash = parsePoundsToPence(openingCash), statement = parsePoundsToPence(openingStatement)
            if (cash === null || statement === null) throw new Error('Enter valid opening balances')
            await apiFetch('/reports/three-way/openings', {token, method:'POST', json:{firm_bank_account_id:bank, as_of:openingDate, cashbook_balance_pence:cash, statement_balance_pence:statement, reference:openingRef, reason:openingReason, previous_id:opening.previous_id, evidence_ids:evidence.map(item=>item.id), outstanding:Object.fromEntries(Object.entries(openingItems).filter(([,v]) => v.trim()))}})
            setCorrectOpening(false); setOpening(null); setOpeningStatus(await apiFetch<Opening>(`/reports/three-way/opening-candidates?bank_id=${bank}&as_of=${openingDate}`, {token})); setOpeningCash(''); setOpeningStatement(''); setOpeningRef(''); setOpeningReason(''); setOpeningItems({}); setReport(null); setMatchingChanged(true); setMessage('Opening evidence verified. Recalculate the reconciliation.')
          }, 'opening')}>Verify opening balances</button></>}
      </fieldset>
      </>}
    {feedback('opening')}
    </div>
    {locked&&<p>{report?.opening?`${readableDate(report.opening.date)} · ${money(report.opening.balance_pence)} · ${report.opening.reference}`:'No opening evidence recorded.'}</p>}
    </section>
    <section className="threeWayBalanceSection threeWayClosing" aria-label="Closing balances"><h3>Closing balances</h3>
    <p>Verify the statement closing balance at {readableDate(date)}, then calculate and save the reconciliation.</p>
    <fieldset disabled={busy || locked} className="stack" style={{ gap: 8 }}>
      <label>Verified statement closing balance (£)<input aria-describedby="closing-balance-help" value={balance} onChange={e => setBalance(e.target.value)} inputMode="decimal" /></label>
      <small id="closing-balance-help">Confirm the closing balance from the bank statement itself. An import does not verify it or fill it automatically.</small>
      <label>Statement evidence reference<input aria-describedby="statement-reference-help" value={reference} onChange={e => setReference(e.target.value)} maxLength={1000} placeholder="Statement filename, date range and closing page" /></label>
      <small id="statement-reference-help">Identify the statement supporting this balance: filename, statement period and page if applicable. This is a saved description, not a payment reference or an upload. Attach or import the file in the Statement step.</small>
      <label>Discrepancy explanations and preparation notes<textarea value={notes} onChange={e => setNotes(e.target.value)} maxLength={4000} /></label>
      <div className="row threeWayActions"><button className="btn" disabled={reviewLoading||reviewFailed} onClick={() => void preview()}>Calculate three-way balances</button><button className="btn primary" disabled={reviewLoading||reviewFailed} onClick={() => void save()}>Save three-way draft</button></div>
    </fieldset>
    {feedback('report')}
    </section>

    {report && <>
      <h3>{report.bank.name} — {readableDate(report.date)}</h3>
      <table className="reportsTable threeWayBalances"><tbody>{([
        ['Bank statement balance', report.statement_balance_pence], ['Adjusted bank balance', report.adjusted_bank_balance_pence],
        ['Cashbook balance', report.cashbook_balance_pence], ['Client ledger total', report.client_ledger_total_pence],
        ['Bank to cashbook difference', report.bank_to_cashbook_difference_pence], ['Cashbook to ledger difference', report.cashbook_to_ledger_difference_pence],
      ] as [string,number][]).map(([label,value]) => <tr key={label}><th>{label}</th><td>{money(value)}</td></tr>)}</tbody></table>
      <p>Cashbook = verified opening plus recorded bank-side receipts less payments, including book corrections. Internal matter transfers have zero bank movement. Matter allocations are totalled separately. Both records come from the same posting workflow.</p>
      <p>Opening: {report.opening ? `${readableDate(report.opening.date)} · ${money(report.opening.balance_pence)} · ${report.opening.reference}` : 'Not verified'}</p>
      {report.issues.length > 0 && <div className="threeWayReview"><h3>Review required</h3><ul>{report.issues.map(issue => <li key={issue}>{issue}</li>)}</ul></div>}
      <h3>Outstanding receipts and payments</h3>{!locked && <button className="btn" disabled={busy} onClick={() => { setTiming({}); setMessage('Timing selections cleared. Review outstanding items and recalculate before saving.') }}>Clear timing selections for review</button>}
      <Schedule label="Outstanding receipts and payments"><table className="reportsTable"><thead><tr><th>Date</th><th>Description</th><th>Amount</th><th>Timing evidence</th></tr></thead><tbody>{report.outstanding.length === 0 && <EmptyRow columns={4} />}{report.outstanding.map(item => <tr key={item.pair_id}><td>{item.date ? readableDate(item.date) : '—'}</td><td>{item.description}</td><td>{money(item.amount_pence)}</td><td><input aria-label={`Timing evidence for ${item.description}`} disabled={busy || locked} value={timing[item.pair_id] || ''} maxLength={1000} placeholder="Leave blank unless verified as a timing difference" onChange={e => setTiming({...timing, [item.pair_id]:e.target.value})} /></td></tr>)}</tbody></table></Schedule>
      <h3>Unmatched bank transactions</h3><Schedule label="Unmatched bank transactions"><table className="reportsTable"><thead><tr><th>Date</th><th>Description</th><th>Amount</th><th>Status</th></tr></thead><tbody>{report.unmatched.length === 0 && <EmptyRow columns={4} />}{report.unmatched.map(item => <tr key={item.id}><td>{item.date ? readableDate(item.date) : '—'}</td><td>{item.description}</td><td>{money(item.amount_pence)}</td><td>{item.ignored ? 'Ignored; still needs review' : 'Unexplained'}</td></tr>)}</tbody></table></Schedule>
      <h3>Individual client balance schedule</h3><ClientTable rows={report.presentation?.clients||report.clients} />
      {report.presentation&&<><h3>Negative client balances — investigate separately</h3><ClientTable rows={report.presentation.debit_clients} /><p>Credit balances: {money(report.presentation.credit_total_pence)} · Debit balances: {money(report.presentation.debit_total_pence)}. Debit balances are shown separately, not offset against credit balances for review.</p></>}
      <h3>Unallocated client balances (firm-wide)</h3><ClientTable rows={report.unallocated} />
      <h3>Cashbook transaction schedule</h3>
      {report.presentation&&<p>Opening {report.opening?readableDate(report.opening.date):'not verified'}: {money(report.presentation.opening_balance_pence)} · Closing {readableDate(report.date)}: {money(report.presentation.closing_balance_pence)}</p>}
      <Schedule label="Cashbook transaction schedule"><table className="reportsTable"><thead><tr><th>Date</th><th>Matter / client</th><th>Description</th><th>Classification</th><th>Amount</th>{report.presentation&&<th>Running balance</th>}</tr></thead><tbody>{report.cashbook.length===0&&<EmptyRow columns={report.presentation?6:5} />}{(report.presentation?.cashbook||report.cashbook).map(item=><tr key={item.pair_id}><td>{item.date?readableDate(item.date):'—'}</td><td>{item.case_number}<small className="matchingDetail">{item.client_name}</small></td><td>{item.description}</td><td>{item.classification?.replaceAll('_',' ')||'Unclassified'}</td><td>{money(item.amount_pence)}</td>{report.presentation&&<td>{money(item.running_balance_pence||0)}</td>}</tr>)}</tbody></table></Schedule>
    </>}
    </div>
    <div hidden={matchingOnly||step!==4}>
    {!locked&&<section className="threeWayResolved" aria-label="Resolved reconciliation checks">
      <h3>Resolved</h3>
      {resolved.length?<ul>{resolved.map(item=><li key={item}><span aria-hidden="true">✓</span> {item}</li>)}</ul>:<p>No completed checks yet. Work through the steps to resolve the blockers below.</p>}
      {(unsaved||openingIsDirty(accounts[bank]))&&<p>Balance checks will be confirmed again after the changes are saved.</p>}
    </section>}
    {!locked&&<section className={`threeWayFinalisation ${blockers.length?'threeWayFinalisation--blocked':'threeWayFinalisation--ready'}`} aria-label="Finalisation checks">
      <h3>{blockers.length?`${blockers.length} ${blockers.length===1?'blocker':'blockers'} to resolve`:'Ready to finalise'}</h3>
      {blockers.length?<><ul>{blockers.map(item=><li key={item}>{item}</li>)}</ul><div className="row threeWayActions">
        <button className="btn" disabled={busy} onClick={()=>setStep(3)}>Resolve in Review</button>
        {(!!report?.unmatched.length||completionUnmatched.length>0||!!completionError)&&<button className="btn" disabled={busy} onClick={()=>setStep(2)}>Resolve unmatched entries</button>}
      </div></>:<p>No blockers in the saved reconciliation. Finalising approves and archives this bank's report.</p>}
      <button className="btn primary" disabled={busy||loading||blockers.length>0||!selected?.report} onClick={()=>void run(async()=>{
        if(!selected||blockers.length)return
        const row=await apiFetch<Saved>(`/reports/three-way/${selected.id}/approve`,{token,method:'POST',json:{expected_version:selected.version}})
        open(row);setStep(4);await load();setMessage('Three-way reconciliation approved and archived.')
      },'approval')}>Finalise reconciliation</button>
    </section>}
    {feedback('approval')}
    {selected && <div className="stack">
      {locked&&<p className="threeWayFinalisation threeWayFinalisation--ready">Reconciliation finalised. Approved by {selected.approved_by} at {readableDate(selected.approved_at||selected.prepared_at)}.</p>}
      {locked && <>{!canApprove&&<p>Reopening requires a nominated reconciliation approver.</p>}<label>Reopening reason<input value={reason} onChange={e => setReason(e.target.value)} maxLength={1000} /></label><button className="btn" disabled={busy || !canApprove || !reason.trim()} onClick={() => void run(async () => { open(await apiFetch<Saved>(`/reports/three-way/${selected.id}/reopen`, {token, method:'POST', json:{expected_version:selected.version, reason}})); await load() }, 'approval')}>Reopen for correction</button></>}
      <details className="threeWayDocuments" open={locked}><summary>Report documents and approval history</summary>
      <p>Prepared by {selected.prepared_by} at {readableDate(selected.prepared_at)}.</p>
      <div className="stack">
      <button className="btn" disabled={busy || Boolean(unsaved) || Boolean(selected.preparation) || !selected.report} onClick={() => void run(async () => {
        const headers = new Headers(); applyAuthHeaders(headers, token)
        const response = await fetch(apiUrl(`/reports/three-way/${selected.id}/report?printable=true`), {headers})
        if (!response.ok) throw new Error((await response.json()).detail || 'Preview failed')
        setPrintUrl(URL.createObjectURL(await response.blob()))
      }, 'approval')}>Preview printable statement</button>
      <button className="btn" disabled={busy || Boolean(selected.preparation) || !selected.report} onClick={() => void run(() => download(selected), 'approval')}>Download formal reconciliation</button>
      <button className="btn" disabled={busy} onClick={() => void run(async () => { const result = await apiFetch<{items: typeof archives}>(`/reports/approved-snapshots?source_kind=bank&source_id=${selected.id}`, {token}); setArchives(result.items) }, 'approval')}>View approval history</button>
      {archives.map(a => <button className="btn" key={a.snapshot_id} onClick={() => void run(() => download(selected, a.snapshot_id), 'approval')}>Download approval version {a.version} — {readableDate(a.approved_at)}</button>)}
      </div></details>
    </div>}
    </div>
    {matchingOnly&&<button className="btn" disabled={busy} onClick={startNew}>New reconciliation</button>}

    {printUrl && <dialog ref={printDialog} onCancel={() => setPrintUrl('')} className="threeWayPrint" aria-label="Printable reconciliation">
      <div className="row threeWayActions"><button className="btn" onClick={() => printFrame.current?.contentWindow?.print()}>Print statement</button><button className="btn" onClick={() => setPrintUrl('')}>Close preview</button></div>
      <iframe ref={printFrame} title="Formal reconciliation statement" src={printUrl} sandbox="allow-same-origin allow-modals" />
    </dialog>}
  </section>
}
function ClientTable({rows}: {rows: Client[]}) { return <Schedule label="Client balance schedule"><table className="reportsTable"><thead><tr><th>Matter</th><th>Balance</th></tr></thead><tbody>{rows.length === 0 && <EmptyRow columns={2} />}{rows.map(row => <tr key={row.case_id}><td><a href={`/case/${row.case_id}`} target="_blank" rel="noopener noreferrer">{row.case_number}<span className="sr-only"> (opens in new tab)</span></a>{row.client_name&&<small className="matchingDetail">{row.client_name} · {row.matter_title}</small>}</td><td>{money(row.balance_pence)}</td></tr>)}</tbody></table></Schedule> }
