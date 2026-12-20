import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { apiFetch } from '../api'
import { ThreeWayReconciliation, type ReportsWorkspace } from './ThreeWayReconciliation'
vi.mock('../api', () => ({apiFetch:vi.fn(),apiUrl:(p:string)=>p,applyAuthHeaders:vi.fn()}))
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.resetAllMocks()})
const existingFile={id:'existing-file',filename:'existing.csv',size_bytes:10,sha256:'hash',import_id:'existing-import',line_count:1,period_from:'2026-01-01',period_to:'2026-01-31'}
const existingImport={id:'existing-import',filename:'existing.csv',line_count:1,period_from:'2026-01-01',period_to:'2026-01-31',closing_balance_hint_pence:null}
const report={statement_evidence:[existingFile],selected_statement_imports:[{id:'existing-import'}],bank:{id:'bank',name:'Test bank'},date:'2026-01-31',statement_reference:'Verified statement',timing:{},
  statement_balance_pence:10000,adjusted_bank_balance_pence:10000,cashbook_balance_pence:10000,client_ledger_total_pence:10000,
  bank_to_cashbook_difference_pence:0,cashbook_to_ledger_difference_pence:0,clients:[],unallocated:[],cashbook:[],outstanding:[],unmatched:[],issues:[] as string[],opening:{date:'2026-01-01',balance_pence:0,reference:'Opening'}}
const row={id:'record',version:0,status:'draft',format:'three_way_v1',date:'2026-01-31',bank_id:'bank',notes:'',report,prepared_by:'Cashier',prepared_at:'2026-01-31'}
const opening={clients:[],unallocated:[],outstanding:[],previous_id:'opening' as string|null,previous:{date:'2026-01-01',reference:'Opening'} as {date:string;reference:string}|null}
const emptyPlan={token:'token',lines:[],postings:[],imports:[],totals:{total:0,matched:0,exact:0,duplicates:0,needs_attention:0}}
function mock(saved=[row], candidates=opening) {
  vi.mocked(apiFetch).mockImplementation(path => Promise.resolve(path.includes('bank-accounts')?[{id:'bank',name:'Test bank'},{id:'other',name:'Other bank'}]
    :path==='/reports/three-way/coverage'?{as_of:'2026-01-31',can_approve:true,accounts:[]}:path==='/reports/three-way/register'?saved.map(r=>({...r,source:'bank',bank_name:r.bank_id==='bank'?'Test bank':'Other bank'}))
    :path.includes('review-context')?{previous:null,carried_timing:{},issues:[]}:path.includes('opening-candidates')?candidates:path.includes('/matching?')?emptyPlan:path.includes('statement-evidence')?[existingFile]:path.includes('/statements?')?[existingImport]:saved.find(r=>path===`/reports/three-way/${r.id}`)) as never)
}
function step(n:number){fireEvent.click(screen.getByRole('button',{name:new RegExp(`^${n}\\. `)}))}
async function chooseStatement(){const select=screen.getByRole('combobox',{name:'Select an imported statement for Test bank'});await waitFor(()=>expect(select.querySelectorAll('option')).toHaveLength(2));fireEvent.change(select,{target:{value:'existing-import'}})}
async function newDraft(ready=true){const button=screen.getByRole('button',{name:'New reconciliation'});await waitFor(()=>expect(button).toBeEnabled());fireEvent.click(button);if(ready)await chooseStatement()}
async function openDraft() {fireEvent.click((await screen.findAllByRole('button',{name:'Continue'}))[0]);await screen.findByRole('button',{name:'3. Review'})}
it('separates opening and closing sections and lists the work required before finalisation',async()=>{
  mock([],{...opening,previous:null,previous_id:null});render(<ThreeWayReconciliation token="fixture" />);await newDraft();step(3)
  const start=screen.getByRole('region',{name:'Opening balances',exact:true})
  const end=screen.getByRole('region',{name:'Closing balances',exact:true})
  await waitFor(()=>expect(start).toHaveTextContent('Opening not verified'))
  expect(within(start).getByLabelText('Verified starting balance date (end of day)')).toBeVisible()
  expect(start.querySelector('details')).toBeNull()
  expect(within(end).getByLabelText('Verified statement closing balance (£)')).toBeVisible()
  expect(screen.queryByLabelText('Reconciliation status')).toBeNull()
  expect(screen.getByLabelText('Reconciliation context')).not.toHaveTextContent('Not calculated')
  step(4)
  expect(screen.getByLabelText('Finalisation checks')).toHaveTextContent('Calculate and save the reconciliation in Review.')
  expect(screen.getByLabelText('Finalisation checks')).toHaveTextContent('Verify the opening balances in Review.')
  expect(screen.getByRole('button',{name:'Finalise reconciliation'})).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:'Resolve in Review'}))
  expect(screen.getByRole('button',{name:'3. Review'})).toHaveAttribute('aria-current','step')
})
it('blocks finalisation while opening evidence has unsaved changes',async()=>{
  mock();render(<ThreeWayReconciliation token="fixture" />);await openDraft()
  fireEvent.click(await screen.findByRole('button',{name:'Correct verified opening'}))
  await waitFor(()=>expect(screen.getByRole('button',{name:'Review opening client schedule'})).toBeEnabled())
  if(screen.queryByRole('button',{name:'Correct verified opening'}))fireEvent.click(screen.getByRole('button',{name:'Correct verified opening'}))
  fireEvent.click(screen.getByRole('button',{name:'Review opening client schedule'}))
  fireEvent.change(await screen.findByLabelText('Opening evidence reference'),{target:{value:'Pending correction'}});step(4)
  expect(screen.getByLabelText('Finalisation checks')).toHaveTextContent('Verify or clear the unsaved opening balance changes')
  expect(screen.getByRole('button',{name:'Finalise reconciliation'})).toBeDisabled()
})
it('retains server-side approval checks and reports a rejection without declaring success',async()=>{
  mock();const original=vi.mocked(apiFetch).getMockImplementation()!
  vi.mocked(apiFetch).mockImplementation((path,opts)=>path.endsWith('/approve')?Promise.reject(new Error('The accounting period is locked')):original(path,opts))
  render(<ThreeWayReconciliation token="fixture" />);await openDraft();step(4)
  expect(await screen.findByRole('heading',{name:'Ready to finalise'})).toBeVisible()
  fireEvent.click(screen.getByRole('button',{name:'Finalise reconciliation'}))
  expect(await screen.findByRole('alert')).toHaveTextContent('The accounting period is locked')
  expect(apiFetch).toHaveBeenCalledWith('/reports/three-way/record/approve',expect.objectContaining({method:'POST',json:{expected_version:0}}))
  expect(screen.queryByText(/Reconciliation finalised/)).toBeNull()
})
it('requires changed figures to be saved before approving a saved draft',async()=>{
  mock();render(<ThreeWayReconciliation token="fixture" />);await openDraft();step(4)
  await waitFor(()=>expect(screen.getByRole('button',{name:'Finalise reconciliation'})).toBeEnabled())
  expect(screen.getByLabelText('Resolved reconciliation checks')).toHaveTextContent('Bank and cashbook balances agree.')
  expect(screen.getByLabelText('Resolved reconciliation checks')).toHaveTextContent('Cashbook and client ledger balances agree.')
  step(3);fireEvent.change(screen.getByLabelText('Verified statement closing balance (£)'),{target:{value:'120'}});step(4)
  expect(screen.getByRole('button',{name:'Finalise reconciliation'})).toBeDisabled()
  expect(screen.getByLabelText('Resolved reconciliation checks')).not.toHaveTextContent('Bank and cashbook balances agree.')
  expect(screen.getByLabelText('Resolved reconciliation checks')).toHaveTextContent('Statements selected for every bank')
  expect(screen.getByText('Save the changed draft in Review before finalising.')).toBeVisible()
})
it('retains the draft and workflow step through navigation during the same login only',async()=>{
  mock();const workspace:ReportsWorkspace={current:{}};const first=render(<ThreeWayReconciliation token="fixture" workspace={workspace} />);await openDraft()
  fireEvent.change(screen.getByLabelText('Verified statement closing balance (£)'),{target:{value:'321'}})
  expect(workspace.current.dirty).toBe(true);first.unmount()
  const second=render(<ThreeWayReconciliation token="fixture" workspace={workspace} />)
  expect(screen.getByRole('region',{name:'Stored reconciliation reports'})).toBeVisible()
  fireEvent.click(screen.getByRole('button',{name:'Continue'}))
  expect(screen.getByRole('button',{name:'3. Review'})).toHaveAttribute('aria-current','step')
  expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('321')
  second.unmount();render(<ThreeWayReconciliation token="new-login" workspace={{current:{}}} />)
  expect(screen.queryByText('Unsaved changes')).toBeNull()
  await newDraft();expect(screen.getByRole('button',{name:'1. Statement'})).toHaveAttribute('aria-current','step')
  expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('')
})
it('allows cancelling a discard on bank change or a new reconciliation',async()=>{
  mock();render(<ThreeWayReconciliation token="fixture" />);await openDraft()
  fireEvent.change(screen.getByLabelText('Verified statement closing balance (£)'),{target:{value:'321'}})
  const confirm=vi.spyOn(window,'confirm').mockReturnValue(false)
  step(1);fireEvent.click(screen.getByRole('checkbox',{name:'Test bank',exact:true}));fireEvent.click(screen.getByRole('button',{name:'Back'}));await newDraft(false)
  expect(confirm).toHaveBeenCalledTimes(2);fireEvent.click(screen.getByRole('button',{name:'Continue'}));expect(screen.getByRole('checkbox',{name:'Test bank',exact:true})).toBeChecked()
})
it('lists all banks and blocks draft approval when discrepancies remain',async()=>{
  mock([{...row,report:{...report,bank_to_cashbook_difference_pence:1000,issues:['Unexplained bank receipt']}},{...row,id:'other',bank_id:'other'}])
  render(<ThreeWayReconciliation token="fixture" />);expect(await screen.findByRole('cell',{name:'Other bank',exact:true})).toBeVisible();await openDraft();step(4)
  expect(screen.getByRole('button',{name:'Finalise reconciliation'})).toBeDisabled()
  expect(screen.getByLabelText('Finalisation checks')).toHaveTextContent('Unexplained bank receipt')
  expect(screen.getByLabelText('Resolved reconciliation checks')).not.toHaveTextContent('Bank and cashbook balances agree.')
  expect(screen.getByLabelText('Resolved reconciliation checks')).toHaveTextContent('Cashbook and client ledger balances agree.')
  expect(screen.queryByRole('button',{name:/Other bank · draft/})).toBeNull()
})
it('focuses opening validation next to the action in Review',async()=>{
  mock();render(<ThreeWayReconciliation token="fixture" />);await newDraft();step(3);await screen.findByText(/Verified opening:/)
  if(screen.queryByRole('button',{name:'Correct verified opening'}))fireEvent.click(screen.getByRole('button',{name:'Correct verified opening'}))
  fireEvent.click(screen.getByRole('button',{name:'Review opening client schedule'}))
  fireEvent.click(await screen.findByRole('button',{name:'Verify opening balances'}));const error=await screen.findByRole('alert')
  expect(error).toHaveTextContent('Enter valid opening balances');await waitFor(()=>expect(error).toHaveFocus())
})
it('prevents opening verification for unallocated balances and links to the matter',async()=>{
  mock([row],{...opening,unallocated:[{case_id:'matter',case_number:'900001',balance_pence:1000}]} as typeof opening)
  render(<ThreeWayReconciliation token="fixture" />);await newDraft();step(3);await screen.findByText(/Verified opening:/)
  if(screen.queryByRole('button',{name:'Correct verified opening'}))fireEvent.click(screen.getByRole('button',{name:'Correct verified opening'}))
  fireEvent.click(screen.getByRole('button',{name:'Review opening client schedule'}))
  expect(await screen.findByRole('button',{name:'Verify opening balances'})).toBeDisabled()
  expect(screen.getByRole('link',{name:/900001/})).toHaveAttribute('href','/case/matter')
})
it('starts today and requires an explicit cutover date only in the Review step',async()=>{
  mock([],{...opening,previous:null,previous_id:null});render(<ThreeWayReconciliation token="fixture" />);await newDraft()
  const d=new Date();expect(screen.getByLabelText('Reconciliation date')).toHaveValue(`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`)
  expect(screen.queryByRole('button',{name:'Review opening client schedule'})).toBeNull();step(3)
  await screen.findByText(/Opening not verified/);expect(screen.getByRole('button',{name:'Review opening client schedule'})).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Verified starting balance date (end of day)'),{target:{value:'2026-01-01'}})
  expect(screen.getByRole('button',{name:'Review opening client schedule'})).toBeEnabled()
})
it('uploading a CSV enables matching and preserves selected evidence when returning',async()=>{
  const item={id:'file',filename:'statement.csv',size_bytes:45,sha256:'hash',import_id:'import',line_count:1,period_from:'2026-01-31',period_to:'2026-01-31'}
  mock();const original=vi.mocked(apiFetch).getMockImplementation()!
  vi.mocked(apiFetch).mockImplementation((path,opts)=>{
    if(path==='/reports/three-way/statement-evidence') {expect((opts?.body as FormData).get('bank_id')).toBe('bank');return Promise.resolve({evidence:item,warnings:[]}) as never}
    return original(path,opts)
  })
  render(<ThreeWayReconciliation token="fixture" />);await newDraft(false);await screen.findByText(/Verified opening:/)
  fireEvent.change(screen.getByLabelText('Statement files'),{target:{files:[new File(['Date,Amount\n2026-01-31,100\n'],'statement.csv',{type:'text/csv'})]}})
  fireEvent.click(screen.getByRole('button',{name:'Upload statements'}))
  await waitFor(()=>expect(screen.getByRole('button',{name:'Continue to matching'})).toBeEnabled());fireEvent.click(screen.getByRole('button',{name:'Continue to matching'}))
  expect(screen.getByRole('button',{name:'2. Match'})).toHaveAttribute('aria-current','step')
  expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('');step(1)
  expect(screen.getByRole('checkbox',{name:'statement.csv'})).toBeChecked()
})
it('attaches PDFs without transactions or automatic balance entry',async()=>{
  mock();const original=vi.mocked(apiFetch).getMockImplementation()!
  vi.mocked(apiFetch).mockImplementation((path,opts)=>path==='/reports/three-way/statement-evidence'?Promise.resolve({evidence:{id:'pdf',filename:'bank.pdf',size_bytes:10,import_id:null},warnings:[]}) as never:original(path,opts))
  render(<ThreeWayReconciliation token="fixture" />);await newDraft(false);await screen.findByText(/Verified opening:/)
  fireEvent.change(screen.getByLabelText('Statement files'),{target:{files:[new File(['%PDF-1.4'],'bank.pdf',{type:'application/pdf'})]}})
  fireEvent.click(screen.getByRole('button',{name:'Upload statements'}));expect(await screen.findByRole('checkbox',{name:'bank.pdf'})).toBeChecked()
  expect(screen.getByRole('button',{name:'1. Statement'})).toHaveAttribute('aria-current','step')
  expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('')
})
it('restores approved attachments and keeps them read-only in the statement step',async()=>{
  const file={id:'approved-file',filename:'approved.pdf',size_bytes:10,sha256:'hash',import_id:null,line_count:null,period_from:null,period_to:null}
  mock([{...row,status:'approved',report:{...report,statement_evidence:[file]}} as typeof row]);render(<ThreeWayReconciliation token="fixture" />)
  fireEvent.click(await screen.findByRole('button',{name:'View report'}));await screen.findByRole('button',{name:'3. Review'});step(1)
  expect(screen.getByRole('checkbox',{name:'approved.pdf'})).toBeChecked();expect(screen.getByRole('checkbox',{name:'approved.pdf'})).toBeDisabled();expect(screen.queryByLabelText('Statement files')).toBeNull()
})
it('keeps accounts-only staff in statement preparation without requesting protected reports',async()=>{
  mock();const original=vi.mocked(apiFetch).getMockImplementation()!
  vi.mocked(apiFetch).mockImplementation((path,opts)=>{
    if(path==='/accounts/banking/statements/import'){
      expect((opts?.body as FormData).get('firm_bank_account_id')).toBe('bank')
      return Promise.resolve({id:'import',warnings:['Verify bank identity']}) as never
    }
    return original(path,opts)
  })
  render(<ThreeWayReconciliation token="fixture" matchingOnly />)
  await waitFor(()=>expect(screen.getByRole('checkbox',{name:'Test bank',exact:true})).toBeChecked())
  expect(screen.queryByRole('button',{name:'3. Review'})).toBeNull()
  expect(screen.queryByRole('button',{name:'4. Finalise'})).toBeNull()
  expect(vi.mocked(apiFetch).mock.calls.some(([path])=>path==='/reports/three-way/register'||path.includes('opening-candidates')||path.includes('statement-evidence'))).toBe(false)
  fireEvent.change(screen.getByLabelText('Statement files'),{target:{files:[new File(['Date,Amount\n2026-12-18,403'], 'bank.csv',{type:'text/csv'})]}})
  fireEvent.click(screen.getByRole('button',{name:'Upload statements',exact:true}))
  await waitFor(()=>expect(screen.getByRole('button',{name:'Continue to matching'})).toBeEnabled());fireEvent.click(screen.getByRole('button',{name:'Continue to matching'}))
  expect(screen.getByRole('button',{name:'2. Match'})).toHaveAttribute('aria-current','step')
  step(1);expect(screen.getByText(/Verify bank identity/)).toBeVisible()
})
it('shows the register first and asks for bank and date only in Statement',async()=>{
 mock();render(<ThreeWayReconciliation token="fixture" />)
 expect(screen.getByRole('region',{name:'Stored reconciliation reports'})).toBeVisible()
 await screen.findByRole('button',{name:'Continue'})
 expect(vi.mocked(apiFetch).mock.calls.some(([path])=>path.includes('opening-candidates')||path.includes('/matching?'))).toBe(false)
 await newDraft();expect(screen.getByRole('checkbox',{name:'Test bank',exact:true})).toBeVisible()
 for(const n of [2,3,4]){step(n);expect(screen.queryByRole('checkbox',{name:'Test bank',exact:true})).toBeNull();expect(screen.queryByLabelText('Reconciliation date')).toBeNull();if(n>=3)expect(screen.getByLabelText('Reconciliation context')).toHaveTextContent('Test bank')}
 fireEvent.click(screen.getByRole('button',{name:'Back'}));expect(screen.getByRole('region',{name:'Stored reconciliation reports'})).toBeVisible()
})
it('requires an assigned statement for every selected bank and keeps their review inputs separate',async()=>{
 mock([]);const original=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation((path,options)=>{
  if(path==='/reports/three-way/statement-evidence'){
   const body=options!.body as FormData;const id=String(body.get('bank_id'));const file=body.get('file') as File
   return Promise.resolve({evidence:{...existingFile,id,filename:file.name,import_id:`import-${id}`},warnings:[]}) as never
  }
  return original(path,options)
 })
 render(<ThreeWayReconciliation token="fixture" />);await newDraft(false)
 fireEvent.click(screen.getByRole('checkbox',{name:'All active client banks'}))
 for(const n of [2,3,4])expect(screen.getByRole('button',{name:new RegExp(`^${n}\\. `)})).toBeDisabled()
 fireEvent.change(screen.getByLabelText('Statement files'),{target:{files:[new File(['a'],'first.csv'),new File(['b'],'second.csv')]}})
 expect(screen.getByRole('button',{name:'Upload statements'})).toBeDisabled()
 fireEvent.change(screen.getByRole('combobox',{name:'Account for first.csv'}),{target:{value:'bank'}})
 expect(screen.getByRole('button',{name:'Upload statements'})).toBeDisabled()
 fireEvent.change(screen.getByRole('combobox',{name:'Account for second.csv'}),{target:{value:'other'}})
 fireEvent.click(screen.getByRole('button',{name:'Upload statements'}))
 await waitFor(()=>expect(screen.getByRole('button',{name:'Continue to matching'})).toBeEnabled())
 expect(screen.getByRole('checkbox',{name:'first.csv'})).toBeChecked();expect(screen.getByRole('checkbox',{name:'second.csv'})).toBeChecked()
 expect(screen.queryByRole('button',{name:/Download.*csv/})).toBeNull()
 step(3);fireEvent.change(screen.getByLabelText('Verified statement closing balance (£)'),{target:{value:'111'}})
 fireEvent.click(screen.getByRole('button',{name:'Other bank · Not saved'}));expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('')
 fireEvent.change(screen.getByLabelText('Verified statement closing balance (£)'),{target:{value:'222'}})
 fireEvent.click(screen.getByRole('button',{name:'Test bank · Not saved'}));expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('111')
 step(1);fireEvent.click(screen.getByRole('checkbox',{name:'second.csv'}));expect(screen.getByRole('button',{name:'2. Match'})).toBeDisabled()
 expect(screen.getByLabelText('Statement requirements')).toHaveTextContent('Other bank')
})
it('loads existing reports for the selected banks and date without overwriting unsaved work',async()=>{
 const d=new Date(),today=`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
 mock([{...row,date:today,report:{...report,date:today}},{...row,id:'approved-other',bank_id:'other',date:today,status:'approved',report:{...report,date:today,bank:{id:'other',name:'Other bank'},statement_balance_pence:20000}}])
 render(<ThreeWayReconciliation token="fixture" />);await newDraft(false)
 await waitFor(()=>expect(screen.getByRole('button',{name:'3. Review'})).toBeEnabled())
 step(3);expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('100.00')
 fireEvent.change(screen.getByLabelText('Verified statement closing balance (£)'),{target:{value:'123'}})
 step(1);fireEvent.click(screen.getByRole('checkbox',{name:'All active client banks'}))
 await waitFor(()=>expect(screen.getByRole('button',{name:'3. Review'})).toBeEnabled())
 step(3);expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('123')
 fireEvent.click(screen.getByRole('button',{name:'Other bank · Approved'}))
 expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('200.00');expect(screen.getByLabelText('Verified statement closing balance (£)')).toBeDisabled()
})

it('selects and clears all historical banks when no active bank exists',async()=>{
 mock([]);const original=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation((path,opts)=>path.includes('bank-accounts')?Promise.resolve([{id:'bank',name:'Test bank',is_active:false},{id:'other',name:'Other bank',is_active:false}]) as never:original(path,opts))
 render(<ThreeWayReconciliation token="fixture" />);await newDraft(false)
 expect(screen.getByText(/No active client banks are configured/)).toBeVisible()
 const all=screen.getByRole('checkbox',{name:'All listed client banks'})
 expect(all).toBePartiallyChecked();fireEvent.click(all)
 await waitFor(()=>expect(all).toBeEnabled());expect(all).toBeChecked()
 expect(screen.getByRole('checkbox',{name:'Other bank (inactive)',exact:true})).toBeChecked()
 fireEvent.click(all);await waitFor(()=>expect(all).toBeEnabled());expect(all).not.toBeChecked()
 expect(screen.getByText('0 of 2 client banks selected.')).toBeVisible()
})
it('shows the previous approval and carries only supplied timing evidence into a new review',async()=>{
 mock([]);const original=vi.mocked(apiFetch).getMockImplementation()!
 const previous={id:'previous',version:2,date:'2026-01-30',status:'approved',reference:'Previous verified statement',statement_balance_pence:5000,cashbook_balance_pence:10000,client_ledger_total_pence:10000,period_movement_pence:1000,roll_forward_difference_pence:0}
 vi.mocked(apiFetch).mockImplementation((path,opts)=>path.includes('review-context')?Promise.resolve({previous,carried_timing:{pair:'Approved deposit awaiting clearance'},issues:[]}) as never:original(path,opts))
 const workspace:ReportsWorkspace={current:{}};render(<ThreeWayReconciliation token="fixture" workspace={workspace} />);await newDraft();step(3)
 expect(await screen.findByRole('region',{name:'Reconciliation continuity'})).toHaveTextContent('Previous verified statement')
 expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('')
 await waitFor(()=>expect((workspace.current.values?.bankWork as Record<string,{timing:Record<string,string>}>).bank.timing.pair).toBe('Approved deposit awaiting clearance'))
})

it('replaces the saved draft row with current unsaved edits and continues without discarding them',async()=>{
 mock();render(<ThreeWayReconciliation token="fixture" />);await openDraft()
 fireEvent.change(screen.getByLabelText('Verified statement closing balance (£)'),{target:{value:'456'}})
 fireEvent.click(screen.getByRole('button',{name:'Back'}))
 expect(screen.queryByRole('button',{name:'Resume current work'})).toBeNull()
 expect(screen.getByLabelText('Stored report count')).toHaveTextContent('1 of 1')
 expect(screen.getByText('Unsaved changes')).toBeVisible()
 const button=screen.getByRole('button',{name:'Continue',exact:true});expect(button).toHaveClass('primary')
 const confirm=vi.spyOn(window,'confirm');fireEvent.click(button)
 expect(confirm).not.toHaveBeenCalled();expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('456')
})
it('lists each current bank draft and retains pending uploads when continuing from a filtered row',async()=>{
 mock([]);render(<ThreeWayReconciliation token="fixture" />);await newDraft(false)
 fireEvent.click(screen.getByRole('checkbox',{name:'All active client banks'}))
 await waitFor(()=>expect(screen.getByRole('button',{name:'Back'})).toBeEnabled())
 fireEvent.change(screen.getByLabelText('Statement files'),{target:{files:[new File(['a'],'pending.csv')]}})
 fireEvent.click(screen.getByRole('button',{name:'Back'}))
 expect(screen.getByLabelText('Stored report count')).toHaveTextContent('2 of 2')
 expect(screen.getAllByText('Not yet saved')).toHaveLength(2)
 fireEvent.change(screen.getByLabelText('Bank or scope'),{target:{value:'other'}})
 fireEvent.change(screen.getByLabelText('Report status'),{target:{value:'draft'}})
 expect(screen.getByLabelText('Stored report count')).toHaveTextContent('1 of 2')
 fireEvent.click(screen.getByRole('button',{name:'Continue',exact:true}))
 expect(screen.getByRole('combobox',{name:'Account for pending.csv'})).toBeVisible()
 expect(screen.getByRole('checkbox',{name:'Test bank',exact:true})).toBeChecked()
 expect(screen.getByRole('checkbox',{name:'Other bank',exact:true})).toBeChecked()
})

it('checks current matching on Finalise even before a draft is calculated, and withdraws completion after unmatching',async()=>{
 mock([]);const original=vi.mocked(apiFetch).getMockImplementation()!;let status='matched'
 vi.mocked(apiFetch).mockImplementation((path,opts)=>path.includes('/matching?')?Promise.resolve({...emptyPlan,lines:[{id:'live',date:'2026-01-01',status}]}) as never:original(path,opts))
 render(<ThreeWayReconciliation token="fixture" />);await newDraft();step(4)
 await waitFor(()=>expect(screen.getByLabelText('Resolved reconciliation checks')).toHaveTextContent('All bank statement entries matched (1).'))
 expect(screen.getByRole('button',{name:'Finalise reconciliation'})).toBeDisabled()
 step(3);status='exact';step(4)
 await waitFor(()=>expect(screen.getByLabelText('Finalisation checks')).toHaveTextContent('1 bank statement entry still needs matching or confirmation'))
 expect(screen.getByLabelText('Resolved reconciliation checks')).not.toHaveTextContent('All bank statement entries matched')
})
it('does not claim completion or permit finalisation if current matching cannot be checked',async()=>{
 mock();const original=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation((path,opts)=>path.includes('/matching?')?Promise.reject(new Error('Connection unavailable')):original(path,opts))
 render(<ThreeWayReconciliation token="fixture" />);await openDraft();step(4)
 await waitFor(()=>expect(screen.getByLabelText('Finalisation checks')).toHaveTextContent('Matching status could not be verified'))
 expect(screen.getByRole('button',{name:'Finalise reconciliation'})).toBeDisabled()
 expect(screen.getByLabelText('Resolved reconciliation checks')).not.toHaveTextContent('All bank statement entries matched')
})
it('shows a verified opening summary until an authorised correction is requested',async()=>{
 mock();render(<ThreeWayReconciliation token="fixture" />);await openDraft()
 const correct=await screen.findByRole('button',{name:'Correct verified opening'})
 expect(screen.queryByLabelText('Verified starting balance date (end of day)')).toBeNull()
 fireEvent.click(correct)
 expect(screen.getByLabelText('Verified starting balance date (end of day)')).toBeVisible()
})
it('blocks finalisation without nomination or a retained statement original',async()=>{
 mock([{...row,report:{...report,statement_evidence:[]}}]);const original=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation((path,options)=>path==='/reports/three-way/coverage'?Promise.resolve({as_of:'2026-01-31',can_approve:false,accounts:[]}) as never:original(path,options))
 render(<ThreeWayReconciliation token="fixture" />);await openDraft();step(4)
 expect(await screen.findByLabelText('Finalisation checks')).toHaveTextContent('nominated reconciliation approver')
 expect(screen.getByLabelText('Finalisation checks')).toHaveTextContent('Retain an original bank statement')
 expect(screen.getByRole('button',{name:'Finalise reconciliation'})).toBeDisabled()
})
it('saves preparation before a closing balance exists and restores it after a fresh mount',async()=>{
 mock([]);const original=vi.mocked(apiFetch).getMockImplementation()!
 let stored:unknown
 vi.mocked(apiFetch).mockImplementation((path,options)=>{
  if(path==='/reports/three-way/preparations'){stored={...row,report:null,preparation:{...(options?.json as Record<string,unknown>),evidence:[existingFile]}};return Promise.resolve(stored) as never}
  if(path==='/reports/three-way/register'&&stored)return Promise.resolve([{...row,source:'bank',bank_name:'Test bank',report:null}]) as never
  if(path==='/reports/three-way/record'&&stored)return Promise.resolve(stored) as never
  return original(path,options)
 })
 const view=render(<ThreeWayReconciliation token="fixture" />);await newDraft()
 fireEvent.click(screen.getByRole('button',{name:'Save progress'}))
 await screen.findByText(/Progress saved for the selected banks/)
 expect(apiFetch).toHaveBeenCalledWith('/reports/three-way/preparations',expect.objectContaining({json:expect.objectContaining({balance:'',statement_import_ids:['existing-import']})}))
 view.unmount();render(<ThreeWayReconciliation token="fixture" />);await openDraft();step(4)
 expect(await screen.findByLabelText('Finalisation checks')).toHaveTextContent('Calculate and save')
 expect(screen.getByRole('button',{name:'Finalise reconciliation'})).toBeDisabled()
})
it('waits for Review context before calculating and exposes a retry after a failed check',async()=>{
 mock();const original=vi.mocked(apiFetch).getMockImplementation()!
 let rejectContext!:(error:Error)=>void
 vi.mocked(apiFetch).mockImplementation((path,options)=>path.includes('review-context')?new Promise((_,reject)=>{rejectContext=reject}) as never:original(path,options))
 render(<ThreeWayReconciliation token="fixture" />);await openDraft()
 await screen.findByText(/Loading previous reconciliation/)
 expect(screen.getByRole('button',{name:'Calculate three-way balances'})).toBeDisabled()
 expect(screen.getByRole('button',{name:'Save three-way draft'})).toBeDisabled()
 expect(screen.getByRole('button',{name:'Save progress'})).toBeDisabled()
 rejectContext(new Error('Temporary interruption'))
 await screen.findByRole('button',{name:'Retry review details'})
 expect(screen.getByRole('button',{name:'Calculate three-way balances'})).toBeDisabled()
 vi.mocked(apiFetch).mockImplementation(original)
 fireEvent.click(screen.getByRole('button',{name:'Retry review details'}))
 await waitFor(()=>expect(screen.getByRole('button',{name:'Calculate three-way balances'})).toBeEnabled())
})
it('blocks a future saved cutoff in Finalise and limits the date picker',async()=>{
 mock([{...row,date:'2026-02-01'}]);render(<ThreeWayReconciliation token="fixture" />);await openDraft();step(4)
 expect(screen.getByLabelText('Finalisation checks')).toHaveTextContent('A future reconciliation date cannot be finalised')
 expect(screen.getByRole('button',{name:'Finalise reconciliation'})).toBeDisabled()
 step(1);expect(screen.getByLabelText('Reconciliation date')).toHaveAttribute('max','2026-01-31')
})
it('shows verified opening amounts without entering correction mode',async()=>{
 mock([row],{...opening,previous:{...opening.previous,statement_balance_pence:50000,cashbook_balance_pence:57000,client_ledger_total_pence:57000,outstanding_receipts_pence:10000,outstanding_payments_pence:3000,adjusted_bank_balance_pence:57000}} as typeof opening)
 render(<ThreeWayReconciliation token="fixture" />);await openDraft()
 const table=await screen.findByRole('table',{name:'Verified opening amounts'})
 expect(within(table).getByRole('row',{name:'Verified opening bank statement balance £500.00'})).toBeVisible()
 expect(within(table).getByRole('row',{name:'Outstanding opening payments £30.00'})).toBeVisible()
 expect(within(table).getByRole('row',{name:'Verified opening client ledger total £570.00'})).toBeVisible()
 expect(screen.queryByLabelText('Opening cashbook balance (£)')).toBeNull()
})
it.each([false,true])('recovers a lost Save progress response by verifying the saved inputs (existing=%s)',async(existing)=>{
 mock(existing?[row]:[]);const original=vi.mocked(apiFetch).getMockImplementation()!
 let stored:Record<string,unknown>|null=null
 vi.mocked(apiFetch).mockImplementation((path,options)=>{
  if(path==='/reports/three-way/preparations'){
   stored={...row,version:existing?1:0,report:null,preparation:{...(options?.json as Record<string,unknown>),evidence:[existingFile]}}
   return Promise.reject(new Error('Connection interrupted'))
  }
  if(stored&&path==='/reports/three-way/register')return Promise.resolve([{...stored,source:'bank'}]) as never
  if(stored&&path==='/reports/three-way/record')return Promise.resolve(stored) as never
  return original(path,options)
 })
 render(<ThreeWayReconciliation token="fixture" />)
 if(existing)await openDraft();else {await newDraft(false);step(1);fireEvent.change(screen.getByLabelText('Reconciliation date'),{target:{value:'2026-01-31'}});await chooseStatement()}
 await waitFor(()=>expect(screen.getByRole('button',{name:'Save progress'})).toBeEnabled())
 fireEvent.click(screen.getByRole('button',{name:'Save progress'}))
 expect(await screen.findByText(/saved draft was retrieved and its version and inputs verified/)).toBeVisible()
 expect(vi.mocked(apiFetch).mock.calls.filter(([path])=>path==='/reports/three-way/preparations')).toHaveLength(1)
 expect(screen.queryByRole('region',{name:'Draft recovery'})).toBeNull()
})
it('retains different local inputs after a stale save and requires confirmation before reloading',async()=>{
 mock();const original=vi.mocked(apiFetch).getMockImplementation()!
 let failed=false
 const newer={...row,version:1,notes:'Other cashier',preparation:{balance:'200',reference:'Other statement',notes:'Other cashier',timing:{},evidence:[existingFile],evidence_ids:['existing-file'],statement_import_ids:['existing-import'],opening:{date:null,cash:'',statement:'',reference:'',reason:'',items:{}}}}
 vi.mocked(apiFetch).mockImplementation((path,options)=>{
  if(path==='/reports/three-way/preparations'){failed=true;return Promise.reject(new Error('Reconciliation changed'))}
  if(failed&&path==='/reports/three-way/record')return Promise.resolve(newer) as never
  return original(path,options)
 })
 render(<ThreeWayReconciliation token="fixture" />);await openDraft()
 fireEvent.change(screen.getByLabelText('Verified statement closing balance (£)'),{target:{value:'123'}})
 await waitFor(()=>expect(screen.getByRole('button',{name:'Save progress'})).toBeEnabled())
 fireEvent.click(screen.getByRole('button',{name:'Save progress'}))
 expect(await screen.findByRole('alert')).toHaveTextContent('Your inputs are retained')
 expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('123')
 const confirm=vi.spyOn(window,'confirm').mockReturnValue(false)
 fireEvent.click(screen.getByRole('button',{name:'Reload saved draft'}));expect(confirm).toHaveBeenCalled()
 expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('123')
 confirm.mockReturnValue(true);fireEvent.click(screen.getByRole('button',{name:'Reload saved draft'}))
 await waitFor(()=>expect(screen.getByLabelText('Verified statement closing balance (£)')).toHaveValue('200'))
 expect(screen.queryByRole('region',{name:'Draft recovery'})).toBeNull()
})
