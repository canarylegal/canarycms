import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {AccountsSetup,BankOpeningReview,type SetupStatus} from './AccountsSetup'
import {apiFetch} from './api'
vi.mock('./api',()=>({apiFetch:vi.fn()}))
afterEach(()=>{cleanup();vi.restoreAllMocks()})
const status:SetupStatus={banks:[],needs_setup:true,initial_setup_required:true,can_manage:true,can_prepare:true,can_verify:true}
const callbacks={onComplete:vi.fn(),onFinish:vi.fn(),onOpenCase:vi.fn()}
beforeEach(()=>{vi.clearAllMocks();vi.spyOn(window,'confirm').mockReturnValue(true);vi.mocked(apiFetch).mockImplementation(async(path)=>path==='/admin/bank-accounts'?{id:'bank1',name:'First bank',sort_code:'12-34-56',account_number_last4:'5678'}:path.includes('opening-candidates')?{clients:[],unallocated:[],outstanding:[],previous_id:null}:[])})
function confirmAccount(){const dialog=screen.getByRole('dialog',{name:'Add account without verification?'});expect(dialog).toHaveTextContent('Opening balance has not been verified, continue?');fireEvent.click(within(dialog).getByRole('button',{name:'Add account',exact:true}))}
function fill(){fireEvent.change(screen.getByLabelText('Account name'),{target:{value:'First bank'}});fireEvent.change(screen.getByLabelText('Balance as at'),{target:{value:'2026-01-01'}});fireEvent.change(screen.getByLabelText('Bank balance (£)'),{target:{value:'0'}})}
function upload(){fireEvent.change(screen.getByLabelText('Supporting bank statement'),{target:{files:[new File(['statement'],'opening.pdf',{type:'application/pdf'})]}})}
it('keeps each additional bank form separate and requires statement evidence before checking balances',()=>{
 render(<AccountsSetup token="test" status={status} {...callbacks} />);fill()
 expect(screen.getByRole('button',{name:'Check opening balances'})).toBeDisabled();upload()
 expect(screen.getByRole('button',{name:'Check opening balances'})).toBeEnabled()
 fireEvent.click(screen.getByRole('button',{name:'Add another bank account'}))
 const first=within(screen.getByRole('heading',{name:'Client bank account 1'}).parentElement!),second=within(screen.getByRole('heading',{name:'Client bank account 2'}).parentElement!)
 expect(first.getByLabelText('Account name')).toHaveValue('First bank');expect(second.getByLabelText('Account name')).toHaveValue('')
 expect(second.getByRole('button',{name:'Check opening balances'})).toBeDisabled()
 fireEvent.click(second.getByRole('button',{name:'Remove this account'}));expect(screen.getAllByLabelText('Account name')).toHaveLength(1)
 expect(apiFetch).not.toHaveBeenCalled()
})
it('retries a failed statement upload against the saved bank and preserves verification checks',async()=>{
 let uploads=0;const base=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>{if(path==='/reports/three-way/statement-evidence'&&args[0]?.method==='POST'){if(++uploads===1)throw Error('Upload interrupted');return {evidence:{id:'ev1',filename:'opening.pdf'}}}return base(path,...args)})
 render(<AccountsSetup token="test" status={status} {...callbacks} />);fill();upload()
 fireEvent.click(screen.getByRole('button',{name:'Check opening balances'}));await screen.findByText('Upload interrupted')
 fireEvent.click(screen.getByRole('button',{name:'Check opening balances'}));await screen.findByText('Individual client balances at this date')
 expect(vi.mocked(apiFetch).mock.calls.filter(([path,options])=>path==='/admin/bank-accounts'&&options?.method==='POST')).toHaveLength(1)
 expect(screen.getByRole('checkbox',{name:'opening.pdf'})).toBeChecked()
 fireEvent.change(screen.getByLabelText('Opening cashbook balance (£)'),{target:{value:'1'}})
 fireEvent.change(screen.getByLabelText('Verification reason'),{target:{value:'Verified schedule'}})
 fireEvent.click(screen.getByRole('button',{name:'Review opening reconciliation'}));expect(screen.getByRole('button',{name:'Verify opening reconciliation'})).toBeDisabled()
 fireEvent.click(screen.getByRole('button',{name:'Back',exact:true}));fireEvent.change(screen.getByLabelText('Opening cashbook balance (£)'),{target:{value:'0'}})
 fireEvent.click(screen.getByRole('button',{name:'Review opening reconciliation'}));fireEvent.click(screen.getByRole('button',{name:'Verify opening reconciliation'}))
 await waitFor(()=>expect(callbacks.onComplete).toHaveBeenCalledOnce());expect(screen.getByRole('status')).toHaveTextContent('opening verified')
 expect(apiFetch).toHaveBeenCalledWith('/reports/three-way/openings',expect.objectContaining({json:expect.objectContaining({firm_bank_account_id:'bank1',evidence_ids:['ev1'],cashbook_balance_pence:0,statement_balance_pence:0})}))
 fireEvent.click(screen.getByRole('button',{name:'Add account',exact:true}));await screen.findByRole('button',{name:'Account added'})
 expect(window.confirm).not.toHaveBeenCalled()
})
it('shows an existing active bank directly without offering it for creation again',()=>{
 const bank={id:'old',name:'Existing client bank',kind:'client' as const,active:true,default:false,last4:'1234',sort_code:null,state:'needs_opening' as const,opening_date:null,last_approved:null}
 render(<AccountsSetup token="test" status={{...status,banks:[bank]}} {...callbacks} />)
 expect(screen.getByText('Existing client bank')).toBeVisible()
 expect(screen.queryByRole('combobox')).toBeNull();expect(screen.queryByLabelText('Account name')).toBeNull()
 expect(screen.queryByRole('button',{name:'Add account'})).toBeNull()
 expect(screen.getByRole('status')).toHaveTextContent('Awaiting verification')
 expect(apiFetch).not.toHaveBeenCalled()
})
it('confirms adding an unverified account and enables Continue only after saving',async()=>{
 render(<AccountsSetup token="test" status={status} {...callbacks} />)
 fireEvent.change(screen.getByLabelText('Account name'),{target:{value:'First bank'}})
 fireEvent.click(screen.getByRole('button',{name:'Add account'}))
 confirmAccount()
 await screen.findByText(/Awaiting verification/)
 expect(window.confirm).not.toHaveBeenCalled()
 expect(apiFetch).toHaveBeenCalledTimes(1)
 expect(apiFetch).toHaveBeenCalledWith('/admin/bank-accounts',expect.objectContaining({method:'POST',json:expect.objectContaining({name:'First bank',account_kind:'client'})}))
 expect(callbacks.onComplete).not.toHaveBeenCalled();expect(callbacks.onFinish).not.toHaveBeenCalled()
 expect(screen.getByRole('button',{name:'Check opening balances'})).toBeDisabled()
 expect(screen.getByRole('button',{name:'Continue',exact:true})).toBeEnabled()
 fireEvent.click(screen.getByRole('button',{name:'Continue',exact:true}));await waitFor(()=>expect(callbacks.onFinish).toHaveBeenCalledOnce())
})
it('allows an administrator without reports to save details but not prepare balances',async()=>{
 render(<AccountsSetup token="test" status={{...status,can_prepare:false,can_verify:false}} {...callbacks} />)
 fireEvent.change(screen.getByLabelText('Account name'),{target:{value:'First bank'}})
 fireEvent.click(screen.getByRole('button',{name:'Add account'}))
 confirmAccount()
 await screen.findByText(/Awaiting verification/)
 expect(screen.queryByLabelText('Balance as at')).toBeNull()
 expect(screen.queryByRole('button',{name:'Check opening balances'})).toBeNull()
 expect(callbacks.onComplete).not.toHaveBeenCalled()
})
it('does not offer bank creation without bank-management permission',()=>{
 render(<AccountsSetup token="test" status={{...status,can_manage:false}} {...callbacks} />)
 expect(screen.queryByRole('button',{name:'Add another bank account'})).toBeNull();expect(screen.queryByLabelText('Account name')).toBeNull()
 expect(screen.getByText(/An administrator must add/)).toBeVisible()
})

it('cancelling the unverified confirmation creates nothing and leaves Continue disabled',()=>{
 vi.mocked(window.confirm).mockReturnValue(false)
 render(<AccountsSetup token="test" status={status} {...callbacks} />)
 fireEvent.change(screen.getByLabelText('Account name'),{target:{value:'First bank'}})
 fireEvent.click(screen.getByRole('button',{name:'Add account',exact:true}))
 fireEvent.click(screen.getByRole('button',{name:'Cancel',exact:true}))
 expect(screen.queryByRole('dialog')).toBeNull()
 expect(window.confirm).not.toHaveBeenCalled()
 expect(apiFetch).not.toHaveBeenCalled()
 expect(screen.getByRole('button',{name:'Continue',exact:true})).toBeDisabled()
 const remove=screen.getByRole('button',{name:'Remove this account'})
 expect(remove).toHaveTextContent('');expect(remove.querySelector('svg')).not.toBeNull()
})
it('a failed creation leaves Continue disabled and permits retry',async()=>{
 vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Could not save account'))
 render(<AccountsSetup token="test" status={status} {...callbacks} />)
 fireEvent.change(screen.getByLabelText('Account name'),{target:{value:'First bank'}})
 fireEvent.click(screen.getByRole('button',{name:'Add account',exact:true}))
 confirmAccount()
 await screen.findByText('Could not save account')
 expect(screen.getByRole('button',{name:'Continue',exact:true})).toBeDisabled()
 fireEvent.click(screen.getByRole('button',{name:'Add account',exact:true}))
 confirmAccount()
 await screen.findByText(/Awaiting verification/)
 expect(screen.getByRole('button',{name:'Continue',exact:true})).toBeEnabled()
})

it('formats sort-code digits before saving and Escape cancels the styled dialog',async()=>{
 render(<AccountsSetup token="test" status={status} {...callbacks} />)
 fireEvent.change(screen.getByLabelText('Account name'),{target:{value:'First bank'}})
 fireEvent.change(screen.getByLabelText('Sort code'),{target:{value:'012345'}})
 expect(screen.getByLabelText('Sort code')).toHaveValue('01-23-45')
 fireEvent.click(screen.getByRole('button',{name:'Add account',exact:true}))
 expect(screen.getByRole('dialog')).toHaveTextContent('Opening balance has not been verified, continue?')
 fireEvent.keyDown(window,{key:'Escape'})
 expect(screen.queryByRole('dialog')).toBeNull();expect(apiFetch).not.toHaveBeenCalled()
 fireEvent.click(screen.getByRole('button',{name:'Add account',exact:true}));confirmAccount()
 await screen.findByText(/Awaiting verification/)
 expect(apiFetch).toHaveBeenCalledWith('/admin/bank-accounts',expect.objectContaining({json:expect.objectContaining({sort_code:'01-23-45'})}))
})


it('returns verified banks to correction review without offering prohibited migration entries',async()=>{
 const bank={id:'old',name:'Verified client bank',kind:'client' as const,active:true,default:false,last4:null,sort_code:null,state:'ready' as const,opening_date:'2026-01-01',last_approved:null}
 const base=vi.mocked(apiFetch).getMockImplementation()!
 vi.mocked(apiFetch).mockImplementation(async(path,...args)=>path==='/reports/three-way/statement-evidence'&&args[0]?.method==='POST'?{evidence:{id:'ev1',filename:'opening.pdf'}}:base(path,...args))
 render(<BankOpeningReview token="test" bank={bank} status={{...status,banks:[bank],can_migrate:true}} {...callbacks} />)
 fireEvent.change(screen.getByLabelText('Balance as at'),{target:{value:'2026-01-01'}});fireEvent.change(screen.getByLabelText('Bank balance (£)'),{target:{value:'0'}});upload()
 fireEvent.click(screen.getByRole('button',{name:'Check opening balances'}));await screen.findByText('Individual client balances at this date')
 expect(screen.getByText(/new migration entries are not available after verification/)).toBeVisible()
 expect(screen.queryByText('Record a missing opening or outstanding entry')).toBeNull()
 expect(screen.getByRole('button',{name:'Review opening reconciliation'})).toBeVisible()
})


it('opens first-use setup on internal HTTP origins without randomUUID support',()=>{
 vi.spyOn(crypto,'randomUUID').mockImplementation(()=>{throw Error('Unavailable on HTTP origin')})
 render(<AccountsSetup token="test" status={status} {...callbacks} />)
 expect(screen.getByRole('heading',{name:'Get started'})).toBeVisible()
 fireEvent.click(screen.getByRole('button',{name:'Add another bank account'}))
 expect(screen.getAllByLabelText('Account name')).toHaveLength(2)
})
