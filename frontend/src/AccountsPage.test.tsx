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
afterEach(()=>{cleanup();vi.resetAllMocks()})
const me=(ops:boolean,reports:boolean)=>({id:'u1',role:'user',accounts_workspace_access:ops,reports_access:reports,is_active:true} as UserPublic)
function mock(){vi.mocked(apiFetch).mockImplementation(async path=>path==='/reports/fee-earners'?[{id:'u1',display_name:'Cashier'}]:path==='/users/me/ledger-permissions'?{}:path==='/reports/exceptions'?{negative_client_balance:[],client_balance_closed_archived:[]}:path==='/reports/reconciliations/preview-totals'?{ledger_client_total_pence:0,ledger_office_total_pence:0}:{rows:[]})}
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
 const tab=screen.getByRole('tab',{name:'Exceptions'});expect(tab).toHaveClass('adminTab');fireEvent.click(tab);expect(tab).toHaveClass('is-active')
 expect(await screen.findByText('No exceptions requiring attention.')).toBeVisible()
 expect(screen.queryByText(/Negative client balance/)).toBeNull()
 fireEvent.click(screen.getByRole('tab',{name:'Reconciliations'}));expect(screen.getByText('Matching only')).toBeVisible()
 fireEvent.click(screen.getByRole('tab',{name:'Accounting reports'}));expect(screen.queryByText('Financial report workspace')).toBeNull();expect(screen.getByText('exports tools')).toBeVisible()
})
it('supports keyboard navigation and removes the obsolete reconciliation summary',async()=>{
 mock();render(<AccountsPage token="test" me={me(true,true)} onOpenCase={vi.fn()} />)
 fireEvent.keyDown(screen.getByRole('tab',{name:'Work queue'}),{key:'End'})
 expect(screen.getByRole('tab',{name:'Accounting reports'})).toHaveFocus()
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
 fireEvent.click(screen.getByRole('tab',{name:'Office ledger activity'}));await screen.findByText('Office receipt')
 expect(screen.queryByRole('tab',{name:'Ledger activity',exact:true})).toBeNull();expect(screen.queryByLabelText('Ledger account')).toBeNull();expect(screen.queryByText('Client only')).toBeNull()
 expect(screen.getByText('Client to office').closest('tr')).toHaveTextContent('Office credit');expect(screen.getByText('Client to office').closest('tr')).not.toHaveTextContent('Client debit')
 expect(screen.getAllByRole('button',{name:'Ledger',exact:true})).toHaveLength(3)
 fireEvent.change(screen.getByLabelText('Posting status'),{target:{value:'pending'}});expect(screen.queryByText('Office receipt')).toBeNull();expect(screen.getByText('Pending office')).toBeVisible()
 fireEvent.change(screen.getByLabelText('Search office ledger activity'),{target:{value:'nothing'}});expect(screen.getByText('No office ledger activity matches these filters.')).toBeVisible()
})
