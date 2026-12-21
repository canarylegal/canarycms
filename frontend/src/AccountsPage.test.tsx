import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {AccountsPage} from './AccountsPage'
import {apiFetch} from './api'
import type {UserPublic} from './types'
vi.mock('./api',async original=>({...await original<typeof import('./api')>(),apiFetch:vi.fn()}))
vi.mock('./ReportsPage',()=>({ReportsPage:()=> <div>Financial report workspace</div>}))
vi.mock('./AccountsBankingPanel',()=>({AccountsBankingPanel:({section}:{section:string})=><div>{section} tools</div>}))
vi.mock('./reports/ThreeWayReconciliation',()=>({ThreeWayReconciliation:({matchingOnly}:{matchingOnly:boolean})=><div>{matchingOnly?'Matching only':'Reconciliation register'}</div>}))
vi.mock('./ClientCashbook',()=>({ClientCashbook:()=> <div>Live cashbook</div>}))
afterEach(()=>{cleanup();vi.resetAllMocks();localStorage.clear()})
const me=(ops:boolean,reports:boolean)=>({id:'u1',role:'user',accounts_workspace_access:ops,reports_access:reports,is_active:true} as UserPublic)
function mock(){vi.mocked(apiFetch).mockImplementation(async path=>path==='/accounts/setup'?{banks:[],needs_setup:false,initial_setup_required:false,can_manage:false,can_prepare:true,can_verify:false}:path.startsWith('/accounts/banking/cashbook')?{banks:[]}:path.startsWith('/accounts/banking/bank-accounts')?[]:path==='/reports/fee-earners'?[{id:'u1',display_name:'Cashier'}]:path==='/users/me/ledger-permissions'?{}:path==='/reports/exceptions'?{negative_client_balance:[],client_balance_closed_archived:[]}:path==='/reports/reconciliations/preview-totals'?{ledger_client_total_pence:0,ledger_office_total_pence:0}:{rows:[]})}
it('gives report-only staff their financial reports without requesting operational feeds',async()=>{
 mock();render(<AccountsPage token="test" me={me(false,true)} onOpenCase={vi.fn()} />)
 expect(screen.getAllByRole('tab')).toHaveLength(1)
 expect(screen.getByRole('tab',{name:'Accounting reports'})).toHaveAttribute('aria-selected','true')
 expect(screen.getByText('Financial report workspace')).toBeVisible()
 expect(apiFetch).not.toHaveBeenCalled()
})
it('puts consistent tabs first, retains cashier-only matching, and hides empty exception panels',async()=>{
 mock();render(<AccountsPage token="test" me={me(true,false)} onOpenCase={vi.fn()} />)
 await waitFor(()=>expect(apiFetch).toHaveBeenCalledWith('/reports/exceptions',expect.anything()))
 const tab=await screen.findByRole('tab',{name:'Exceptions'});expect(tab).toHaveClass('adminTab');fireEvent.click(tab);expect(tab).toHaveClass('is-active')
 expect(await screen.findByText('No account exceptions requiring attention.')).toBeVisible()
 expect(screen.queryByText(/Negative client balance/)).toBeNull()
 fireEvent.click(screen.getByRole('tab',{name:'Reconciliations'}));expect(screen.getByText('Matching only')).toBeVisible()
 fireEvent.click(screen.getByRole('tab',{name:'Accounting reports'}));expect(screen.queryByText('Financial report workspace')).toBeNull();expect(screen.getByText('exports tools')).toBeVisible()
})
it('supports keyboard navigation and removes the obsolete reconciliation summary',async()=>{
 mock();render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 fireEvent.keyDown(await screen.findByRole('tab',{name:'Work queue'}),{key:'End'})
 expect(screen.getByRole('tab',{name:'Bank accounts'})).toHaveFocus()
 fireEvent.click(screen.getByRole('tab',{name:'Reconciliations'}));expect(screen.getByText('Reconciliation register')).toBeVisible()
 expect(screen.queryByText(/Legacy firm-wide/)).toBeNull()
})

it('shows only office postings while preserving transfer and matter-ledger access',async()=>{
 mock();const base=vi.mocked(apiFetch).getMockImplementation()!
 const row={case_id:'case1',case_number:'10001',client_name:'Client',posted_at:'2026-12-20T12:00:00Z',amount_pence:1000,is_approved:true,posted_by_name:'Cashier'}
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path==='/reports/ledger-activity'?{rows:[
  {...row,pair_id:'client',description:'Client only',client_direction:'credit',office_direction:null},
  {...row,pair_id:'office',description:'Office receipt',client_direction:null,office_direction:'credit'},
  {...row,pair_id:'transfer',description:'Client to office',client_direction:'debit',office_direction:'credit'},
  {...row,pair_id:'pending',description:'Pending office',client_direction:null,office_direction:'debit',is_approved:false},
 ]}:base(path,...args))
 render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 fireEvent.click(await screen.findByRole('tab',{name:'Office ledger activity'}));await screen.findByText('Office receipt')
 expect(screen.queryByRole('tab',{name:'Ledger activity',exact:true})).toBeNull();expect(screen.queryByLabelText('Ledger account')).toBeNull();expect(screen.queryByText('Client only')).toBeNull()
 expect(screen.getByText('Client to office').closest('tr')).toHaveTextContent('Office credit');expect(screen.getByText('Client to office').closest('tr')).not.toHaveTextContent('Client debit')
 expect(screen.getAllByRole('button',{name:'Ledger',exact:true})).toHaveLength(3)
 fireEvent.change(screen.getByLabelText('Posting status'),{target:{value:'pending'}});expect(screen.getByText('Office receipt')).toBeVisible();fireEvent.click(screen.getByRole('button',{name:'Search',exact:true}));await waitFor(()=>expect(screen.queryByText('Office receipt')).toBeNull());expect(screen.getByText('Pending office')).toBeVisible()
 fireEvent.change(screen.getByLabelText('Search office ledger activity'),{target:{value:'nothing'}});expect(screen.getByText('Pending office')).toBeVisible();fireEvent.click(screen.getByRole('button',{name:'Search',exact:true}));expect(await screen.findByText('No office ledger activity matches these filters.')).toBeVisible()
})

it('blocks accounting and removes setup navigation shortcuts until verification',async()=>{
 mock();const base=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path==='/accounts/setup'?{banks:[],needs_setup:true,initial_setup_required:true,can_manage:false,can_prepare:true,can_verify:false}:base(path,...args))
 render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 await screen.findByRole('heading',{name:'Get started'})
 expect(screen.queryByRole('tab',{name:'Opening setup'})).toBeNull()
 expect(screen.queryByRole('tab',{name:'Office ledger activity'})).toBeNull()
 expect(apiFetch).not.toHaveBeenCalledWith('/reports/exceptions',expect.anything())
 for(const name of ['Documents','Existing reconciliation reports','Manage existing bank accounts'])expect(screen.queryByRole('button',{name,exact:true})).toBeNull()
 expect(screen.queryByRole('button',{name:'Add bank account'})).toBeNull()
})

it('shows Get started only after readiness resolves, without exposing accounting tabs',async()=>{
 mock();const base=vi.mocked(apiFetch).getMockImplementation()!
 let finish!:(value:unknown)=>void
 const pending=new Promise(resolve=>{finish=resolve})
 vi.mocked(apiFetch).mockImplementation((path,...args)=>path==='/accounts/setup'?pending:base(path,...args))
 render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 expect(screen.queryByRole('tab')).toBeNull()
 expect(screen.queryByRole('heading',{name:'Get started'})).toBeNull()
 finish({banks:[],needs_setup:true,initial_setup_required:true,can_manage:false,can_prepare:true,can_verify:false})
 await screen.findByRole('heading',{name:'Get started'})
 expect(screen.queryByRole('tab')).toBeNull()
 expect(screen.queryByRole('button',{name:'Manage existing bank accounts'})).toBeNull()
 expect(screen.getByRole('heading',{name:'Get started'})).toBeVisible()
})

it('fails closed when readiness cannot be checked',async()=>{
 mock();const base=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation((path,...args)=>path==='/accounts/setup'?Promise.reject(new Error('Readiness unavailable')):base(path,...args))
 render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 await screen.findByRole('button',{name:'Retry setup check'})
 expect(screen.queryByRole('tab',{name:'Work queue'})).toBeNull()
 expect(screen.queryByRole('tab',{name:'Client cashbook'})).toBeNull()
 expect(apiFetch).not.toHaveBeenCalledWith('/reports/exceptions',expect.anything())
})

it('moves approved invoices out of the queue and lets the cashier inspect a pending invoice',async()=>{
 HTMLDialogElement.prototype.showModal=vi.fn(function(this:HTMLDialogElement){this.setAttribute('open','')})
 HTMLDialogElement.prototype.close=vi.fn(function(this:HTMLDialogElement){this.removeAttribute('open')})
 mock();const base=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path==='/reports/exceptions'?{pending_invoices:[{invoice_id:'i1',case_id:'c1',case_number:'10001',invoice_number:'INV-1',total_pence:12000,created_at:'2026-12-20T12:00:00Z'}]}:path==='/cases/c1/invoices'?{invoices:[{id:'i1',invoice_number:'INV-1',status:'pending',total_pence:12000,lines:[{id:'line1',line_type:'fee',description:'Professional work',amount_pence:10000,tax_pence:2000}]}]}:base(path,...args))
 render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 fireEvent.click(await screen.findByRole('button',{name:'View invoice'}))
 expect(await screen.findByText('Professional work')).toBeVisible()
 expect(screen.getByRole('dialog')).toHaveTextContent('£120.00')
 expect(screen.queryByText('Recent approved invoices')).toBeNull()
 expect(apiFetch).not.toHaveBeenCalledWith('/reports/recent-approved-invoices',expect.anything())
 fireEvent.click(screen.getByRole('button',{name:'Close',exact:true}))
 expect(screen.queryByRole('dialog')).toBeNull()
})

it('keeps normal accounting available when another bank still needs an opening',async()=>{
 mock();const base=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path==='/accounts/setup'?{banks:[],needs_setup:true,initial_setup_required:false,can_manage:false,can_prepare:false,can_verify:false}:base(path,...args))
 render(<AccountsPage token="test" me={me(true,false)} onOpenCase={vi.fn()} />)
 fireEvent.click(await screen.findByRole('tab',{name:'Reconciliations'}))
 expect(screen.getByText('Matching only')).toBeVisible()
 expect(screen.queryByRole('button',{name:'Complete bank opening'})).toBeNull()
 expect(screen.queryByRole('button',{name:'Get started',exact:true})).toBeNull()
 expect(screen.queryByRole('heading',{name:'Get started'})).toBeNull()
})

it.each(['documents','banks','history'])('keeps a persisted %s selection behind initial setup',async tab=>{
 mock();const base=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path==='/accounts/setup'?{banks:[],needs_setup:true,initial_setup_required:true,can_manage:false,can_prepare:true,can_verify:false}:base(path,...args))
 render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} reconciliationWorkspace={{current:{values:{accountsTab:tab}}}} />)
 await screen.findByRole('heading',{name:'Get started'})
 expect(screen.queryByRole('tab')).toBeNull()
 expect(screen.queryByRole('region',{name:'Bank accounts management'})).toBeNull()
 expect(screen.queryByRole('region',{name:'Accounting documents'})).toBeNull()
 expect(screen.queryByRole('region',{name:'Stored reconciliation reports'})).toBeNull()
 expect(vi.mocked(apiFetch).mock.calls.some(([path])=>path.startsWith('/accounts/documents')||path.startsWith('/admin/bank-accounts'))).toBe(false)
})

it('Continue opens the full Accounts workspace for an unverified bank and remembers the UI choice',async()=>{
 mock();const base=vi.mocked(apiFetch).getMockImplementation()!
 const bank={id:'b1',name:'Unverified bank',kind:'client',active:true,default:false,last4:null,sort_code:null,state:'needs_opening',opening_date:null,last_approved:null}
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path==='/accounts/setup'?{banks:[bank],needs_setup:true,initial_setup_required:true,can_manage:false,can_prepare:true,can_verify:false}:base(path,...args))
 const view=render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 fireEvent.click(await screen.findByRole('button',{name:'Continue',exact:true}))
 await screen.findByRole('tab',{name:'Work queue'})
 expect(screen.getByRole('tab',{name:'Documents'})).toBeVisible()
 expect(screen.getByRole('tab',{name:'Bank accounts'})).toBeVisible()
 expect(localStorage.getItem('canary.accounts.entered.u1')).toBe('1')
 expect(screen.queryByText(/Verify a starting balance before posting/)).toBeNull()
 view.unmount();render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 await screen.findByRole('tab',{name:'Work queue'})
 expect(screen.queryByRole('heading',{name:'Get started'})).toBeNull()
})
it('a saved navigation preference does not open Accounts when no active bank exists',async()=>{
 mock();localStorage.setItem('canary.accounts.entered.u1','1');const base=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path==='/accounts/setup'?{banks:[],needs_setup:true,initial_setup_required:true,can_manage:false,can_prepare:true,can_verify:false}:base(path,...args))
 render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 await screen.findByRole('heading',{name:'Get started'})
 expect(screen.getByRole('button',{name:'Continue',exact:true})).toBeDisabled()
 expect(screen.queryByRole('tab')).toBeNull()
})

it.each(['Work queue','Exceptions','Office ledger activity','Client cashbook','Reconciliations','Accounting reports','Documents','Bank accounts'])('does not nag about opening verification in %s',async tab=>{
 mock();localStorage.setItem('canary.accounts.entered.u1','1');const base=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path==='/accounts/setup'?{banks:[{id:'b1',name:'Unverified bank',kind:'client',active:true,state:'needs_opening'}],needs_setup:true,initial_setup_required:true,can_manage:false,can_prepare:true,can_verify:false}:path.startsWith('/accounts/documents')?{items:[],total:0}:base(path,...args))
 render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 fireEvent.click(await screen.findByRole('tab',{name:tab,exact:true}))
 expect(screen.queryByRole('button',{name:'Complete bank opening'})).toBeNull()
 expect(screen.queryByRole('button',{name:'Get started',exact:true})).toBeNull()
 expect(screen.queryByText(/Verify a starting balance before posting/)).toBeNull()
 expect(screen.queryByText(/Some client banks still need/)).toBeNull()
})

it('loads provisional cashbook findings when Exceptions is opened directly',async()=>{
 mock();const base=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path.startsWith('/accounts/banking/cashbook')?{banks:[{bank_id:'b1',bank_name:'Client bank',verified:false,issues:['Opening not verified'],warning_key:'key'}]}:base(path,...args))
 render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 fireEvent.click(await screen.findByRole('tab',{name:/^Exceptions(?: \(\d+\))?$/}))
 expect(await screen.findByText('Opening not verified')).toBeVisible()
 expect(screen.getByRole('button',{name:'Dismiss warning'})).toBeVisible()
})

it('offers bank-specific verification after Continue without restoring Get started',async()=>{
 mock();localStorage.setItem('canary.accounts.entered.u1','1');const base=vi.mocked(apiFetch).getMockImplementation()!
 const bank={id:'b1',name:'Awaiting bank',kind:'client',active:true,state:'needs_opening'}
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path==='/accounts/setup'?{banks:[bank],initial_setup_required:true,needs_setup:true,can_manage:false,can_prepare:true,can_verify:true,can_migrate:true}:path.startsWith('/accounts/banking/bank-accounts')?[{id:'b1',name:bank.name,account_kind:'client',is_active:true}]:base(path,...args))
 render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 fireEvent.click(await screen.findByRole('tab',{name:'Bank accounts'}))
 expect(await screen.findByText('Awaiting verification')).toBeVisible()
 fireEvent.click(screen.getByRole('button',{name:'Opening balances'}))
 expect(screen.getByRole('region',{name:'Bank opening balances'})).toBeVisible()
 expect(screen.getByText(/including office postings and invoice approval/)).toBeVisible()
 expect(screen.queryByRole('heading',{name:'Get started'})).toBeNull()
 expect(screen.queryByRole('button',{name:'Add account',exact:true})).toBeNull()
 fireEvent.click(screen.getByRole('button',{name:'Back to bank accounts'}))
 expect(await screen.findByRole('button',{name:'Opening balances'})).toBeVisible()
})
it('counts active cashbook warnings before opening Exceptions and uses one refresh',async()=>{
 mock();const base=vi.mocked(apiFetch).getMockImplementation()!
 let dismissed=false
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path==='/accounts/banking/cashbook'?{banks:[{bank_id:'b1',bank_name:'Bank',verified:false,issues:['Needs evidence'],warning_dismissed:dismissed},{bank_id:'b2',verified:false,issues:['Dismissed'],warning_dismissed:true}]}:base(path,...args))
 render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 fireEvent.click(await screen.findByRole('tab',{name:'Exceptions (1)',exact:true}))
 expect(await screen.findByText('Needs evidence')).toBeVisible()
 expect(screen.queryByRole('button',{name:'Refresh cashbook checks'})).toBeNull()
 dismissed=true;fireEvent.click(screen.getByRole('button',{name:'Refresh exceptions'}))
 await screen.findByRole('tab',{name:'Exceptions',exact:true})
 expect(await screen.findByText('Dismissed cashbook warnings (2)')).toBeVisible()
})


it('refreshes readiness when returning to Bank accounts after verification elsewhere',async()=>{
 mock();const base=vi.mocked(apiFetch).getMockImplementation()!;let ready=false
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path==='/accounts/setup'?{banks:[{id:'b1',name:'Client bank',kind:'client',active:true,state:ready?'ready':'needs_opening'}],needs_setup:!ready,initial_setup_required:false,can_manage:false,can_prepare:true,can_verify:true}:path.startsWith('/accounts/banking/bank-accounts')?[{id:'b1',name:'Client bank',account_kind:'client',is_active:true}]:base(path,...args))
 render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 fireEvent.click(await screen.findByRole('tab',{name:'Bank accounts'}));await screen.findByText('Awaiting verification')
 fireEvent.click(screen.getByRole('tab',{name:'Reconciliations'}));ready=true
 fireEvent.click(screen.getByRole('tab',{name:'Bank accounts'}));expect(await screen.findByText('Verified',{exact:true})).toBeVisible()
 expect(screen.queryByText('Awaiting verification',{exact:true})).toBeNull()
})
