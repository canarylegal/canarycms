import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { apiFetch } from './api'
import { fetchCaseSearch } from './apiSearch'
import { InvoicePreview } from './InvoicePreview'
import { AccountHistory } from './AccountHistory'
import type { ApiError } from './api'
import { RejectWithCommentModal } from './RejectWithCommentModal'
import { EditPendingLedgerModal } from './EditPendingLedgerModal'
import type {
  CaseOut,
  LedgerPermissionsOut,
  ReconciliationPreviewOut,
  UserPublic,
} from './types'
import {
  canApprovePendingLedgerRow,
  canCancelAnticipatedLedgerRow,
  canEditPendingLedgerRow,
  matchesPendingLedgerFilters,
  type PendingLedgerAccountFilter,
  type PendingLedgerDirectionFilter,
} from './ledgerApproval'
import type { LedgerOut } from './types'
import type { PaymentMethod } from './types/bank'
import { ThreeWayReconciliation, type ReportsWorkspace } from './reports/ThreeWayReconciliation'
import { AccountsBankingPanel } from './AccountsBankingPanel'
import { ClientCashbook, type CashbookView, type CashbookData } from './ClientCashbook'
import { CashbookExceptions } from './CashbookExceptions'
import { ReportsPage } from './ReportsPage'
import { userCanAccessAccountsWorkspace, userCanRunReports } from './types'
import { AccountsSetup, BankOpeningReview, type SetupStatus } from './AccountsSetup'
import { AccountDocuments } from './AccountDocuments'
import { AdminBankAccounts } from './AdminBankAccounts'
import { accountingToday } from './ledgerDates'

type AccountsTab = 'history' | 'setup' | 'documents' | 'banks' | 'queue' | 'exceptions' | 'activity' | 'cashbook' | 'reconcile' | 'banking' | 'reports'

type FeeEarnerPick = { id: string; display_name: string; email: string }

type ExceptionLedgerRow = {
  pair_id: string
  case_id?: string
  case_number: string
  client_name?: string | null
  matter_description: string
  fee_earner_name: string
  posted_at: string
  posted_by_user_id?: string | null
  posted_by_name: string
  description: string
  amount_pence: number
  client_direction?: string | null
  office_direction?: string | null
  is_anticipated?: boolean
  anticipated_for_date?: string | null
  reference?: string | null
}

type ExceptionBalRow = {
  case_id?: string
  case_number: string
  client_name?: string | null
  matter_description: string
  status_label: string
  fee_earner_name: string
  client_balance_pence: number
  office_balance_pence: number
}

type PendingInvoiceRow = {
  invoice_id: string
  case_id: string
  case_number: string
  client_name?: string | null
  matter_description: string
  fee_earner_name: string
  invoice_number: string
  created_at: string
  total_pence: number
}

type ExceptionsPayload = {
  pending_ledger_approvals?: ExceptionLedgerRow[]
  pending_invoices?: PendingInvoiceRow[]
  client_balance_closed_archived?: ExceptionBalRow[]
  negative_client_balance?: ExceptionBalRow[]
}

type LedgerActivityRow = {
  pair_id: string
  case_id: string
  case_number: string
  client_name?: string | null
  matter_description: string
  fee_earner_name: string
  posted_at: string
  posted_by_name: string
  description: string
  reference?: string
  amount_pence: number
  client_direction?: string | null
  office_direction?: string | null
  is_approved: boolean
}

const TAB_OPTIONS: { value: AccountsTab; label: string }[] = [
  { value: 'history', label: 'Existing reconciliation reports' },
  { value: 'queue', label: 'Work queue' },
  { value: 'exceptions', label: 'Exceptions' },
  { value: 'activity', label: 'Office ledger activity' },
  { value: 'cashbook', label: 'Client cashbook' },
  { value: 'reconcile', label: 'Reconciliations' },
  { value: 'banking', label: 'Transfers' },
  { value: 'reports', label: 'Accounting reports' },
  { value: 'documents', label: 'Documents' },
  { value: 'banks', label: 'Bank accounts' },
]

function formatMoneyPence(p: number): string {
  const neg = p < 0
  const a = Math.abs(p)
  const s = (a / 100).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${neg ? '-' : ''}£${s}`
}

function ledgerTotalToneClass(pence: number): string {
  if (pence > 0) return 'accountsLedgerTotal--positive'
  if (pence < 0) return 'accountsLedgerTotal--negative'
  return ''
}

function formatPostedAt(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const date = d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    timeZone: 'Europe/London',
  })
  const time = d.toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Europe/London',
  })
  return `${date} ${time}`
}

function formatExpectedDate(isoDate: string | null | undefined): string {
  if (!isoDate) return '-'
  const [y, m, d] = isoDate.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
}

function ledgerLegSummary(row: Pick<ExceptionLedgerRow, 'client_direction' | 'office_direction'>): string {
  const parts: string[] = []
  if (row.client_direction) parts.push(`Client ${row.client_direction}`)
  if (row.office_direction) parts.push(`Office ${row.office_direction}`)
  return parts.join(' · ') || '-'
}

function openLedgerWindow(caseId: string) {
  const url = `${window.location.origin}${window.location.pathname}?ledger=${encodeURIComponent(caseId)}`
  window.open(url, `canary-ledger-${caseId}`, 'noopener,noreferrer')
}

function defaultActivityFrom(): string {
  const d = new Date()
  d.setDate(d.getDate() - 30)
  return d.toISOString().slice(0, 10)
}

function defaultActivityTo(): string {
  return new Date().toISOString().slice(0, 10)
}

type Props = {
  token: string
  me: UserPublic | null
  onOpenCase: (caseId: string) => void
  reconciliationWorkspace?: ReportsWorkspace
}

export function AccountsPage({ token, me, onOpenCase, reconciliationWorkspace }: Props) {
  const operations = userCanAccessAccountsWorkspace(me)
  const reporting = userCanRunReports(me)
  const [tab, setTab] = useState<AccountsTab>(() => !operations ? 'reports' : (reconciliationWorkspace?.current.values?.accountsTab as AccountsTab) || 'queue')
  const [setup,setSetup] = useState<SetupStatus|null>(null)
  const [setupError,setSetupError] = useState('')
  const initialSetup = useRef(true)
  const entryKey=`canary.accounts.entered.${me?.id||'anonymous'}`
  const [enteredAccounts,setEnteredAccounts]=useState(()=>{try{return localStorage.getItem(entryKey)==='1'}catch{return false}})
  const hasBank=Boolean(setup?.banks.some(b=>b.kind==='client'&&b.active))
  const setupRequired=operations && (!setup || (Boolean(setup.initial_setup_required)&&!(enteredAccounts&&hasBank)))
  const activeTab = !operations ? 'reports' : setupRequired ? 'setup' : tab
  const refreshSetup=useCallback(async()=>{
    if(!operations)return
    try {
      const data=await apiFetch<SetupStatus>('/accounts/setup',{token})
      setSetup(data);setSetupError('')
      if(initialSetup.current){initialSetup.current=false;if(data.initial_setup_required&&!(enteredAccounts&&data.banks.some(b=>b.kind==='client'&&b.active)))setTab('setup');else if(!data.needs_setup)setTab(current=>current==='setup'?'cashbook':current)}
      return data
    } catch(e){setSetupError((e as ApiError).message)}
  },[operations,token,enteredAccounts])
  const finishSetup=async()=>{
    const data=await refreshSetup()
    if(!data)throw Error('Could not confirm the saved bank accounts. Please try again.')
    if(!data.banks.some(b=>b.kind==='client'&&b.active))throw Error('Add a client bank account before continuing.')
    setEnteredAccounts(true)
    try{localStorage.setItem(entryKey,'1')}catch{/* Navigation still works when browser storage is unavailable. */}
    setTab('queue')
  }
  useEffect(()=>{void refreshSetup()},[refreshSetup])
  useEffect(()=>{if(activeTab==='banks')void refreshSetup()},[activeTab,refreshSetup])
  const options = TAB_OPTIONS.filter(o => (operations || (reporting && o.value === 'reports')) && (o.value!=='history'||reporting) && (o.value!=='history'||setupRequired) && (!setupRequired||['setup','documents','banks','history'].includes(o.value)))
  useEffect(()=>{document.getElementById(`accounts-tab-${activeTab}`)?.scrollIntoView?.({block:'nearest',inline:'nearest'})},[activeTab])
  const [reportMode,setReportMode] = useState<'financial'|'exports'>(reporting ? 'financial' : 'exports')
  useEffect(() => { if(reconciliationWorkspace){reconciliationWorkspace.current.values ??= {}; reconciliationWorkspace.current.values.accountsTab=activeTab} },[activeTab,reconciliationWorkspace])
  const [activityFrom,setActivityFrom] = useState(defaultActivityFrom)
  const [activityTo,setActivityTo] = useState(defaultActivityTo)
  const [cashbookReview,setCashbookReview] = useState<CashbookView>()
  const [openingBankId,setOpeningBankId]=useState<string|null>(null)
  const openBankOpening=(id:string)=>{setOpeningBankId(id);setTab('banks')}
  const [exceptionsView,setExceptionsView] = useState<CashbookView>()
  const [cashbookChecksVersion,setCashbookChecksVersion] = useState(0)
  const checksKey=JSON.stringify([token,cashbookChecksVersion,setupRequired,operations,activeTab==='exceptions'])
  const [checksResult,setChecksResult]=useState<{key:string;data:CashbookData|null;error:string}|null>(null)
  useEffect(()=>{
    if(!operations||setupRequired)return
    let current=true
    apiFetch<CashbookData>('/accounts/banking/cashbook',{token})
      .then(data=>{if(current)setChecksResult({key:checksKey,data,error:''})})
      .catch(e=>{if(current)setChecksResult({key:checksKey,data:null,error:e.status===403?'You do not have access to the complete cashbook for these checks. No partial findings are shown.':e.message||'Could not load cashbook checks'})})
    return()=>{current=false}
  },[token,operations,setupRequired,checksKey])
  const cashbookChecks={busy:checksResult?.key!==checksKey,data:checksResult?.key===checksKey?checksResult.data:null,error:checksResult?.key===checksKey?checksResult.error:''}
  const cashbookExceptionCount=cashbookChecks.data?.banks.filter(b=>(!b.verified||b.issues.length>0)&&!b.warning_dismissed).length||0
  const [activityStatus,setActivityStatus] = useState('all')
  const [activitySearch,setActivitySearch] = useState('')
  const [appliedActivity,setAppliedActivity]=useState({status:'all',search:'',from:defaultActivityFrom(),to:defaultActivityTo()})
  const appliedActivityRef=useRef(appliedActivity)
  const [activityBusy,setActivityBusy]=useState(false)
  const [previewInvoice,setPreviewInvoice]=useState<{caseId:string;invoiceId:string}|null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [feeEarnerIds, setFeeEarnerIds] = useState<string[]>([])
  const [ledgerPerm, setLedgerPerm] = useState<LedgerPermissionsOut | null>(null)
  const [exceptions, setExceptions] = useState<ExceptionsPayload | null>(null)
  const [activityRows, setActivityRows] = useState<LedgerActivityRow[]>([])
  const [recPreview, setRecPreview] = useState<ReconciliationPreviewOut | null>(null)
  const [caseSearch, setCaseSearch] = useState('')
  const [caseResults, setCaseResults] = useState<CaseOut[]>([])
  const [caseSearchBusy, setCaseSearchBusy] = useState(false)
  const [actionKey, setActionKey] = useState<string | null>(null)
  const [pendingLedgerAccountFilter, setPendingLedgerAccountFilter] =
    useState<PendingLedgerAccountFilter>('all')
  const [pendingLedgerDirectionFilter, setPendingLedgerDirectionFilter] =
    useState<PendingLedgerDirectionFilter>('all')
  const [editLedger, setEditLedger] = useState<{
    caseId: string
    pairId: string
    amountPence: number
    description: string
    reference: string
    isAnticipated: boolean
    anticipatedForDate: string
    transactionDate?: string
    clientPosting: boolean
    bankId: string
    paymentMethod: PaymentMethod | ''
  } | null>(null)
  const [rejectLedger, setRejectLedger] = useState<{
    caseId: string
    pairId: string
    isAnticipated: boolean
    isOwn: boolean
  } | null>(null)

  const loadFeeEarners = useCallback(async () => {
    const rows = await apiFetch<FeeEarnerPick[]>('/reports/fee-earners', { token })
    setFeeEarnerIds(rows.map((r) => r.id))
    return rows
  }, [token])

  const loadLedgerPermissions = useCallback(async () => {
    const perms = await apiFetch<LedgerPermissionsOut>('/users/me/ledger-permissions', { token })
    setLedgerPerm(perms)
    return perms
  }, [token])

  const refreshAll = useCallback(async () => {
    if (!operations || setupRequired) return
    setCashbookChecksVersion(n=>n+1)
    setBusy(true)
    setErr(null)
    try {
      const rows = await loadFeeEarners()
      const ids = rows.map((r) => r.id)
      await loadLedgerPermissions()
      if (!ids.length) {
        setExceptions(null)
        setActivityRows([])
      } else {
        const payload = { fee_earner_user_ids: ids }
        const [exc, rec] = await Promise.all([
          apiFetch<ExceptionsPayload>('/reports/exceptions', { method: 'POST', token, json: payload }),
          apiFetch<ReconciliationPreviewOut>('/reports/reconciliations/preview-totals', { token }),
        ])
        setExceptions(exc)
        setRecPreview(rec)
      }
    } catch (e) {
      setErr((e as ApiError)?.message ?? 'Could not load accounts data')
    } finally {
      setBusy(false)
    }
  }, [token, loadFeeEarners, loadLedgerPermissions, operations, setupRequired])

  const reloadQueue = useCallback(async () => {
    if (!feeEarnerIds.length) return
    const payload = { fee_earner_user_ids: feeEarnerIds }
    const exc=await apiFetch<ExceptionsPayload>('/reports/exceptions', {method:'POST',token,json:payload})
    setExceptions(exc)
  }, [token, feeEarnerIds])

  const activityRequest=useRef(0)
  const queryActivity=useCallback(async(submitted:typeof appliedActivity)=>{
    if(!feeEarnerIds.length)return
    const request=++activityRequest.current
    setActivityBusy(true);setErr(null)
    try {
      const act=await apiFetch<{rows:LedgerActivityRow[]}>('/reports/ledger-activity',{method:'POST',token,json:{fee_earner_user_ids:feeEarnerIds,date_from:submitted.from||null,date_to:submitted.to||null,approved_only:false}})
      if(request===activityRequest.current){setActivityRows(act.rows??[]);setAppliedActivity(submitted);appliedActivityRef.current=submitted}
    } finally {if(request===activityRequest.current)setActivityBusy(false)}
  },[token,feeEarnerIds])
  const reloadActivity=async()=>{
    if(activityBusy)return
    if(activityFrom&&activityTo&&activityFrom>activityTo){setErr('Activity from must be on or before Activity to');return}
    await queryActivity({from:activityFrom,to:activityTo,status:activityStatus,search:activitySearch})
  }
  useEffect(()=>{
    if(activeTab==='activity'&&!setupRequired)void queryActivity(appliedActivityRef.current).catch(e=>setErr(e.message))
  },[activeTab,setupRequired,queryActivity])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  useEffect(() => {
    const q = caseSearch.trim()
    if (q.length < 2) {
      setCaseResults([])
      return
    }
    const t = window.setTimeout(() => {
      setCaseSearchBusy(true)
      void fetchCaseSearch(token, { q, limit: 12 })
        .then(setCaseResults)
        .catch(() => setCaseResults([]))
        .finally(() => setCaseSearchBusy(false))
    }, 250)
    return () => window.clearTimeout(t)
  }, [caseSearch, token])

  const pendingLedger = exceptions?.pending_ledger_approvals ?? []
  const filteredPendingLedger = useMemo(
    () =>
      pendingLedger.filter((r) =>
        matchesPendingLedgerFilters(r, pendingLedgerAccountFilter, pendingLedgerDirectionFilter),
      ),
    [pendingLedger, pendingLedgerAccountFilter, pendingLedgerDirectionFilter],
  )
  const pendingInvoices = exceptions?.pending_invoices ?? []
  const exceptionCount = useMemo(() => {
    return (
      cashbookExceptionCount +
      (exceptions?.negative_client_balance?.length ?? 0) +
      (exceptions?.client_balance_closed_archived?.length ?? 0)
    )
  }, [exceptions,cashbookExceptionCount])


  const canApproveInvoices = ledgerPerm?.can_approve_invoices ?? false

  function canAmendPendingRow(row: ExceptionLedgerRow): boolean {
    return canEditPendingLedgerRow(row, ledgerPerm, me?.id)
  }

  function canCancelPendingRow(row: ExceptionLedgerRow): boolean {
    if (row.is_anticipated) return canCancelAnticipatedLedgerRow(row, ledgerPerm, me?.id)
    return canEditPendingLedgerRow(row, ledgerPerm, me?.id)
  }

  function canApprovePendingRow(row: ExceptionLedgerRow): boolean {
    return canApprovePendingLedgerRow(row, ledgerPerm)
  }

  async function approveLedgerPosting(caseId: string, pairId: string) {
    const key = `ledger:${caseId}:${pairId}`
    setActionKey(key)
    setErr(null)
    try {
      await apiFetch(`/cases/${caseId}/ledger/approve/${pairId}`, { method: 'POST', token })
      await reloadQueue()
    } catch (e) {
      setErr((e as ApiError)?.message ?? 'Could not approve posting')
    } finally {
      setActionKey(null)
    }
  }

  async function rejectLedgerPosting(caseId: string, pairId: string, comment: string) {
    const key = `ledger:${caseId}:${pairId}`
    setActionKey(key)
    setErr(null)
    try {
      await apiFetch(`/cases/${caseId}/ledger/pairs/${pairId}`, {
        method: 'DELETE',
        token,
        json: { comment: comment || null },
      })
      setRejectLedger(null)
      await reloadQueue()
    } catch (e) {
      setErr((e as ApiError)?.message ?? 'Could not reject posting')
    } finally {
      setActionKey(null)
    }
  }

  async function openEditLedger(row: ExceptionLedgerRow) {
    const caseId = row.case_id ?? ''
    if (!caseId) return
    setActionKey(`edit:${row.pair_id}`)
    setErr(null)
    try {
      const ledger = await apiFetch<LedgerOut>(`/cases/${caseId}/ledger`, { token })
      const clientLeg = ledger.entries.find((entry) => entry.pair_id === row.pair_id && entry.account_type === 'client')
      setEditLedger({
      clientPosting: Boolean(clientLeg),
      bankId: clientLeg?.firm_bank_account_id ?? '',
      paymentMethod: (clientLeg?.payment_method ?? '') as PaymentMethod | '',
      caseId,
      pairId: row.pair_id,
      amountPence: row.amount_pence,
      description: row.description,
      reference: row.reference ?? '',
      isAnticipated: Boolean(row.is_anticipated),
      anticipatedForDate: row.anticipated_for_date ?? '',
      transactionDate: ledger.entries.find(entry=>entry.pair_id===row.pair_id)?.transaction_date ?? '',
      })
    } catch (e) {
      setErr((e as ApiError).message ?? 'Could not load posting bank details')
    } finally {
      setActionKey(null)
    }
  }

  async function approveInvoice(caseId: string, invoiceId: string) {
    const key = `invoice:${caseId}:${invoiceId}`
    setActionKey(key)
    setErr(null)
    try {
      await apiFetch(`/cases/${caseId}/invoices/${invoiceId}/approve`, { method: 'POST', token })
      await reloadQueue()
    } catch (e) {
      setErr((e as ApiError)?.message ?? 'Could not approve invoice')
    } finally {
      setActionKey(null)
    }
  }

  const filteredActivity = activityRows.filter(r=>Boolean(r.office_direction)&&(appliedActivity.status==='all'||(appliedActivity.status==='approved'?r.is_approved:!r.is_approved))&&[r.case_number,r.client_name,r.description,r.reference].join(' ').toLowerCase().includes(appliedActivity.search.trim().toLowerCase()))

  return (
    <div className="mainMenuShell mainMenuShell--mainMenu">
      <div className="card casesTableCard reportsPageShell accountsPageShell">
        {!setupRequired&&activeTab!=='setup'&&<div className="adminTabStrip accountsTopTabs" role="tablist" aria-label="Accounts sections">{options.map(o=><button key={o.value} type="button" role="tab" id={`accounts-tab-${o.value}`} aria-controls="accounts-content" aria-selected={activeTab===o.value} tabIndex={activeTab===o.value?0:-1} className={`adminTab${activeTab===o.value?' is-active':''}`} onClick={()=>{initialSetup.current=false;if(o.value==='exceptions')setExceptionsView(undefined);setTab(o.value)}} onKeyDown={e=>{
              const index=options.findIndex(item=>item.value===activeTab)
              const next=e.key==='ArrowRight'?(index+1)%options.length:e.key==='ArrowLeft'?(index+options.length-1)%options.length:e.key==='Home'?0:e.key==='End'?options.length-1:-1
              if(next>=0){e.preventDefault();initialSetup.current=false;if(options[next].value==='exceptions')setExceptionsView(undefined);setTab(options[next].value);document.getElementById(`accounts-tab-${options[next].value}`)?.focus()}
            }}>{o.label}{o.value==='queue'&&pendingLedger.length+pendingInvoices.length>0?` (${pendingLedger.length+pendingInvoices.length})`:o.value==='exceptions'?(cashbookChecks.busy?' (…)':cashbookChecks.error?' (?)':exceptionCount>0?` (${exceptionCount})`:''):''}</button>)}</div>}
        {previewInvoice&&<InvoicePreview token={token} {...previewInvoice} onClose={()=>setPreviewInvoice(null)} />}
        {err ? <div className="error" role="alert">{err}{err.includes('Opening balances')&&<button className="btn" onClick={()=>setTab('banks')}>Review bank openings</button>}</div> : null}
        <div className="reportsPageBody accountsPageBody" id="accounts-content" role={setupRequired||activeTab==='setup'?'region':'tabpanel'} aria-label={setupRequired||activeTab==='setup'?'Accounts':undefined} aria-labelledby={setupRequired||activeTab==='setup'?undefined:`accounts-tab-${activeTab}`} tabIndex={0}>
          {activeTab === 'queue' && <div>{/* Queue-specific overview and matter lookup. */}
          <div className="accountsSummaryGrid">
            <div className="accountsSummaryCard">
              <div className="accountsSummaryLabel">Pending ledger approvals</div>
              <div className="accountsSummaryValue">{pendingLedger.length}</div>
            </div>
            <div className="accountsSummaryCard">
              <div className="accountsSummaryLabel">Pending invoices</div>
              <div className="accountsSummaryValue">{pendingInvoices.length}</div>
            </div>
            <div className="accountsSummaryCard">
              <div className="accountsSummaryLabel">Other exceptions</div>
              <div className="accountsSummaryValue">{cashbookChecks.busy?'…':cashbookChecks.error?'Unavailable':exceptionCount}</div>
            </div>
            <div className="accountsSummaryCard">
              <div className="accountsSummaryLabel">Client ledger total</div>
              <div
                className={[
                  'accountsSummaryValue',
                  'accountsSummaryValue--money',
                  recPreview ? ledgerTotalToneClass(recPreview.ledger_client_total_pence) : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {recPreview ? formatMoneyPence(recPreview.ledger_client_total_pence) : '-'}
              </div>
            </div>
            <div className="accountsSummaryCard">
              <div className="accountsSummaryLabel">Office ledger total</div>
              <div
                className={[
                  'accountsSummaryValue',
                  'accountsSummaryValue--money',
                  recPreview ? ledgerTotalToneClass(recPreview.ledger_office_total_pence) : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              >
                {recPreview ? formatMoneyPence(recPreview.ledger_office_total_pence) : '-'}
              </div>
            </div>
          </div>

          <div className="accountsMatterLookup">
            <label className="accountsMatterLookupLabel">
              <span className="muted">Find matter</span>
              <input
                type="search"
                value={caseSearch}
                onChange={(e) => setCaseSearch(e.target.value)}
                placeholder="Reference, client, or description…"
                autoComplete="off"
              />
            </label>
            {caseSearchBusy ? <span className="muted accountsMatterLookupHint">Searching…</span> : null}
            {caseResults.length > 0 ? (
              <ul className="accountsMatterResults">
                {caseResults.map((c) => (
                  <li key={c.id}>
                    <button type="button" className="accountsMatterResultBtn" onClick={() => onOpenCase(c.id)}>
                      <strong>{c.case_number}</strong>
                      <span>
                        {[c.client_name, c.matter_description].filter(Boolean).join(' - ')}
                      </span>
                    </button>
                    <button type="button" className="btn btn--small" onClick={() => openLedgerWindow(c.id)}>
                      Open ledger
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

<button className="btn" disabled={busy} onClick={()=>void refreshAll()}>Refresh queue</button></div>}
          {!setupRequired&&activeTab==='setup'&&<button className="btn" onClick={()=>setTab('cashbook')}>Back to Accounts</button>}
          {!setup&&!setupError&&operations&&<p role="status">Checking opening setup…</p>}
          {setupError&&<p role="alert">{setupError} <button className="btn" onClick={()=>void refreshSetup()}>Retry setup check</button></p>}
          {activeTab==='setup'&&setup&&<AccountsSetup token={token} status={setup} onComplete={()=>{void refreshSetup();setCashbookChecksVersion(n=>n+1)}} onFinish={finishSetup} onOpenCase={openLedgerWindow} />}
          {activeTab==='documents'&&setup&&<AccountDocuments token={token} banks={setup.banks} canReport={reporting} onOpenCase={onOpenCase} />}
          {activeTab==='history'&&<AccountHistory token={token} />}
          {activeTab==='banks'&&setup&&<section className="stack" aria-label="Bank accounts management">
            <p>Deactivate accounts you no longer use. Their ledger entries, statements and reconciliations remain available.</p>
            {openingBankId&&setup.banks.find(b=>b.id===openingBankId)?<>
              <button className="btn" onClick={()=>setOpeningBankId(null)}>Back to bank accounts</button>
              <BankOpeningReview key={openingBankId} token={token} status={setup} bank={setup.banks.find(b=>b.id===openingBankId)!} onComplete={()=>{void refreshSetup();setCashbookChecksVersion(n=>n+1)}} onFinish={finishSetup} onOpenCase={openLedgerWindow} />
            </>:<AdminBankAccounts token={token} readOnly={!setup.can_manage} openingBanks={setup.banks} onOpening={setup.can_prepare?openBankOpening:undefined} onChanged={()=>{void refreshSetup();setCashbookChecksVersion(n=>n+1)}} />}
          </section>}
          {activeTab === 'queue' ? (
            <section className="reportsSection">
              <h2 className="accountsSectionTitle">Pending ledger approvals</h2>
              <p className="muted" style={{ marginTop: 0 }}>
                Anticipated payments and other unapproved ledger postings. Draft invoices are listed under Pending
                invoices.
              </p>
              <div className="accountsPendingFilters">
                <label className="accountsPendingFilter">
                  <span className="muted">Account</span>
                  <select
                    value={pendingLedgerAccountFilter}
                    onChange={(e) => setPendingLedgerAccountFilter(e.target.value as PendingLedgerAccountFilter)}
                  >
                    <option value="all">All</option>
                    <option value="client">Client</option>
                    <option value="office">Office</option>
                  </select>
                </label>
                <label className="accountsPendingFilter">
                  <span className="muted">Direction</span>
                  <select
                    value={pendingLedgerDirectionFilter}
                    onChange={(e) =>
                      setPendingLedgerDirectionFilter(e.target.value as PendingLedgerDirectionFilter)
                    }
                  >
                    <option value="all">All</option>
                    <option value="credit">Credits</option>
                    <option value="debit">Debits</option>
                  </select>
                </label>
              </div>
              {filteredPendingLedger.length === 0 ? (
                <p className="muted">No ledger postings awaiting approval for the selected filters.</p>
              ) : (
                <table className="reportsTable">
                  <thead>
                    <tr>
                      <th>Posted</th>
                      <th>Expected</th>
                      <th>Reference</th>
                      <th>Client</th>
                      <th>Matter</th>
                      <th>Description</th>
                      <th>Amount</th>
                      <th>Legs</th>
                      <th>Type</th>
                      <th>Posted by</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPendingLedger.map((r) => {
                      const caseId = r.case_id ?? ''
                      const actionBusy = actionKey === `ledger:${caseId}:${r.pair_id}`
                      return (
                        <tr key={r.pair_id} className={r.is_anticipated ? 'ledgerRow--anticipated' : undefined}>
                          <td>{formatPostedAt(r.posted_at)}</td>
                          <td>{r.is_anticipated ? formatExpectedDate(r.anticipated_for_date) : '-'}</td>
                          <td>{r.case_number}</td>
                          <td>{r.client_name ?? ''}</td>
                          <td>{r.matter_description}</td>
                          <td>{r.description}</td>
                          <td>{formatMoneyPence(r.amount_pence)}</td>
                          <td>{ledgerLegSummary(r)}</td>
                          <td>{r.is_anticipated ? 'Anticipated' : 'Pending'}</td>
                          <td>{r.posted_by_name}</td>
                          <td>
                            <div className="accountsRowActions">
                              {caseId ? (
                                <>
                                  <button type="button" className="btn btn--small" onClick={() => openLedgerWindow(caseId)}>
                                    Ledger
                                  </button>
                                  {canAmendPendingRow(r) || canApprovePendingRow(r) || canCancelPendingRow(r) ? (
                                    <>
                                      {canAmendPendingRow(r) ? (
                                        <button
                                          type="button"
                                          className="btn btn--small"
                                          disabled={actionBusy}
                                          onClick={() => openEditLedger(r)}
                                        >
                                          {r.is_anticipated ? 'Amend' : 'Edit'}
                                        </button>
                                      ) : null}
                                      {canApprovePendingRow(r) ? (
                                        <button
                                          type="button"
                                          className="btn btn--small"
                                          disabled={actionBusy}
                                          onClick={() => void approveLedgerPosting(caseId, r.pair_id)}
                                        >
                                          Approve
                                        </button>
                                      ) : null}
                                      {canCancelPendingRow(r) ? (
                                        <button
                                          type="button"
                                          className="btn btn--small"
                                          disabled={actionBusy}
                                          onClick={() =>
                                            setRejectLedger({
                                              caseId,
                                              pairId: r.pair_id,
                                              isAnticipated: Boolean(r.is_anticipated),
                                              isOwn: Boolean(me?.id && r.posted_by_user_id === me.id),
                                            })
                                          }
                                        >
                                          {r.is_anticipated ? 'Cancel' : 'Reject'}
                                        </button>
                                      ) : null}
                                    </>
                                  ) : null}
                                </>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}

              <h2 className="accountsSectionTitle">Pending invoices</h2>
              {pendingInvoices.length === 0 ? (
                <p className="muted">No invoices awaiting approval.</p>
              ) : (
                <table className="reportsTable">
                  <thead>
                    <tr>
                      <th>Created</th>
                      <th>Reference</th>
                      <th>Client</th>
                      <th>Invoice</th>
                      <th>Total</th>
                      <th>Fee earner</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {pendingInvoices.map((r) => {
                      const actionBusy = actionKey === `invoice:${r.case_id}:${r.invoice_id}`
                      return (
                        <tr key={r.invoice_id}>
                          <td>{formatPostedAt(r.created_at)}</td>
                          <td>{r.case_number}</td>
                          <td>{r.client_name ?? ''}</td>
                          <td>{r.invoice_number}</td>
                          <td>{formatMoneyPence(r.total_pence)}</td>
                          <td>{r.fee_earner_name}</td>
                          <td>
                            <div className="accountsRowActions">
                              <button type="button" className="btn btn--small" onClick={() => openLedgerWindow(r.case_id)}>
                                Ledger
                              </button>
                              <button type="button" className="btn btn--small" onClick={()=>setPreviewInvoice({caseId:r.case_id,invoiceId:r.invoice_id})}>View invoice</button>
                              {canApproveInvoices ? (
                                <button
                                  type="button"
                                  className="btn btn--small"
                                  disabled={actionBusy}
                                  onClick={() => void approveInvoice(r.case_id, r.invoice_id)}
                                >
                                  Approve
                                </button>
                              ) : null}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
              )}

            </section>
          ) : null}

          {activeTab === 'exceptions' ? (
            <section className="reportsSection">
              <button className="btn" disabled={busy||cashbookChecks.busy} onClick={()=>void refreshAll()}>Refresh exceptions</button>
              {!busy&&!cashbookChecks.busy&&!cashbookChecks.error&&!exceptionCount&&<p role="status">No account exceptions requiring attention.</p>}
              <CashbookExceptions token={token} view={exceptionsView} refreshVersion={cashbookChecksVersion} shared={cashbookChecks} onRefresh={()=>void refreshAll()} onOpening={setup?.can_prepare?openBankOpening:undefined} onReconcile={reporting?()=>setTab('reconcile'):undefined} onAll={()=>setExceptionsView(undefined)} onBack={()=>setTab('cashbook')} />
              {!!exceptions?.negative_client_balance?.length&&<ExceptionBlock
                title="Negative client balance — investigate accounting integrity"
                empty={!(exceptions?.negative_client_balance?.length)}
                rows={exceptions?.negative_client_balance ?? []}
                onOpenCase={onOpenCase}
              />}
              {!!exceptions?.client_balance_closed_archived?.length&&<ExceptionBlock
                title="Client balance on closed or archived matters"
                empty={!(exceptions?.client_balance_closed_archived?.length)}
                rows={exceptions?.client_balance_closed_archived ?? []}
                onOpenCase={onOpenCase}
              />}
            </section>
          ) : null}

          {activeTab === 'activity' ? (
            <section className="reportsSection">
              <p className="muted" style={{ marginTop: 0 }}>
                Office postings, including the office side of client-to-office transfers. Open a matter ledger to inspect the full posting.
              </p>
              <form className="cashbookFilters accountsActivityFilters" onSubmit={e=>{e.preventDefault();void reloadActivity().catch(error=>setErr(error.message))}}>
                <label>Activity from<input type="date" value={activityFrom} onChange={e=>setActivityFrom(e.target.value)} /></label>
                <label>Activity to<input type="date" max={accountingToday()} value={activityTo} onChange={e=>setActivityTo(e.target.value)} /></label>
                <label>Posting status<select value={activityStatus} onChange={e=>setActivityStatus(e.target.value)}><option value="all">All statuses</option><option value="approved">Approved</option><option value="pending">Pending</option></select></label>
                <label>Search office ledger activity<input type="search" value={activitySearch} onChange={e=>setActivitySearch(e.target.value)} /></label>
                <button type="submit" className="btn" disabled={busy||activityBusy||!!(activityFrom&&activityTo&&activityFrom>activityTo)}>{activityBusy?'Searching…':'Search'}</button>
              </form>
              <p className="muted" role="status">Results: {appliedActivity.from||'earliest'} to {appliedActivity.to||'latest'} · {appliedActivity.status==='all'?'All statuses':appliedActivity.status}{appliedActivity.search&&` · “${appliedActivity.search}”`}. Change filters and select Search to update.</p>
              {filteredActivity.length === 0 ? (
                <p className="muted">No office ledger activity matches these filters.</p>
              ) : (
                <div className="accountsActivityTable" role="region" aria-label="Office ledger activity entries" tabIndex={0}><table className="reportsTable">
                  <thead>
                    <tr>
                      <th>Transaction date</th>
                      <th>Reference</th>
                      <th>Client</th>
                      <th>Description</th>
                      <th>Account movement</th><th>Amount</th>
                      <th>Status</th>
                      <th>Posted by</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {filteredActivity.map((r) => (
                      <tr key={`${r.pair_id}-${r.posted_at}`}>
                        <td>{new Date(r.posted_at).toLocaleDateString('en-GB',{timeZone:'UTC'})}</td>
                        <td>{r.case_number}</td>
                        <td>{r.client_name ?? ''}</td>
                        <td>{r.description}</td>
                        <td>{r.office_direction==='debit'?'Office debit':'Office credit'}</td><td>{formatMoneyPence(r.amount_pence)}</td>
                        <td>{r.is_approved ? 'Approved' : 'Pending'}</td>
                        <td>{r.posted_by_name}</td>
                        <td>
                          <button type="button" className="btn btn--small" onClick={() => openLedgerWindow(r.case_id)}>
                            Ledger
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table></div>
              )}
            </section>
          ) : null}

          {activeTab === 'cashbook' && <ClientCashbook token={token} onOpenCase={openLedgerWindow} initialView={cashbookReview} onViewChange={setCashbookReview} onReviewIssues={view=>{setExceptionsView(view);setTab('exceptions')}} />}
          {activeTab === 'reconcile' && <div className="accountsReconciliation" role="region" aria-label="Reconciliation content" tabIndex={0}>
            {!reporting&&<p>You can import statements and match transactions. Preparing and viewing formal reconciliations requires report access; approval retains its separate permission.</p>}
            <ThreeWayReconciliation token={token} workspace={reconciliationWorkspace} matchingOnly={!reporting} />
          </div>}
          {activeTab === 'reports' && <section className="accountsReportWorkspace" aria-label="Accounting reports">
            {operations&&reporting&&<div className="row"><button className={`btn ${reportMode==='financial'?'btn--selected':''}`} onClick={()=>setReportMode('financial')}>Financial reports</button><button className={`btn ${reportMode==='exports'?'btn--selected':''}`} onClick={()=>setReportMode('exports')}>Bank exports</button></div>}
            {reporting&&(!operations||reportMode==='financial')&&<ReportsPage token={token} me={me} accounting />}
            {operations&&(!reporting||reportMode==='exports')&&<AccountsBankingPanel token={token} busy={busy} setBusy={setBusy} setErr={setErr} active section="exports" />}
          </section>}

          {activeTab === 'banking' ? (
            <section className="reportsSection">
              <AccountsBankingPanel
                section="transfers"
                token={token}
                busy={busy || actionKey !== null}
                setBusy={setBusy}
                setErr={setErr}
                active={activeTab === 'banking'}
              />
            </section>
          ) : null}
        </div>
      </div>

      <RejectWithCommentModal
        open={rejectLedger !== null}
        title={
          rejectLedger?.isAnticipated
            ? rejectLedger.isOwn
              ? 'Cancel anticipated payment?'
              : 'Reject anticipated payment?'
            : 'Reject posting?'
        }
        message={
          rejectLedger?.isAnticipated
            ? rejectLedger.isOwn
              ? 'Remove this anticipated payment from the ledger? It will not affect account balances.'
              : 'Remove this anticipated payment from the ledger? It will not affect account balances. The person who posted it can be notified by e-mail.'
            : 'Remove this pending posting from the ledger? The person who posted it can be notified by e-mail.'
        }
        confirmLabel={
          rejectLedger?.isAnticipated ? (rejectLedger.isOwn ? 'Cancel payment' : 'Reject') : 'Reject'
        }
        danger
        busy={actionKey !== null}
        onConfirm={(comment) =>
          rejectLedger && void rejectLedgerPosting(rejectLedger.caseId, rejectLedger.pairId, comment)
        }
        onCancel={() => setRejectLedger(null)}
      />

      {editLedger ? (
        <EditPendingLedgerModal
          caseId={editLedger.caseId}
          token={token}
          pairId={editLedger.pairId}
          amountPence={editLedger.amountPence}
          description={editLedger.description}
          reference={editLedger.reference}
          isAnticipated={editLedger.isAnticipated}
          anticipatedForDate={editLedger.anticipatedForDate}
          transactionDate={editLedger.transactionDate}
          clientPosting={editLedger.clientPosting}
          bankId={editLedger.bankId}
          paymentMethod={editLedger.paymentMethod}
          open
          onClose={() => setEditLedger(null)}
          onSaved={() => {
            void reloadQueue()
            void reloadActivity()
          }}
        />
      ) : null}
    </div>
  )
}

function ExceptionBlock({
  title,
  empty,
  rows,
  onOpenCase,
}: {
  title: string
  empty: boolean
  rows: ExceptionBalRow[]
  onOpenCase: (caseId: string) => void
}) {
  return (
    <div className="accountsExceptionBlock">
      <h2 className="accountsSectionTitle">{title}</h2>
      {empty ? (
        <p className="muted">None.</p>
      ) : (
        <table className="reportsTable">
          <thead>
            <tr>
              <th>Reference</th>
              <th>Client</th>
              <th>Status</th>
              <th>Client balance</th>
              <th>Office balance</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${title}-${r.case_number}`}>
                <td>{r.case_number}</td>
                <td>{r.client_name ?? ''}</td>
                <td>{r.status_label}</td>
                <td>{formatMoneyPence(r.client_balance_pence)}</td>
                <td>{formatMoneyPence(r.office_balance_pence)}</td>
                <td>
                  {r.case_id ? (
                    <div className="accountsRowActions">
                      <button type="button" className="btn btn--small" onClick={() => onOpenCase(r.case_id!)}>
                        Matter
                      </button>
                      <button type="button" className="btn btn--small" onClick={() => openLedgerWindow(r.case_id!)}>
                        Ledger
                      </button>
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
