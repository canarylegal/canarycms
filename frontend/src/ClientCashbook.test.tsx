import {cleanup,fireEvent,render,screen,within,waitFor} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {ClientCashbook,type CashbookData} from './ClientCashbook'
import {csvCell} from './cashbookCsv'
import {apiFetch} from './api'
vi.mock('./api',()=>({apiFetch:vi.fn()}))
afterEach(()=>{cleanup();vi.resetAllMocks()})
const entry={pair_id:'p1',case_id:'c1',case_number:'10001',client_name:'Test client',description:'Receipt',reference:'ABC',date:'2026-01-31',amount_pence:10000,running_balance_pence:10000,matching_status:'matched',classification:'external',entered_at:'2026-02-01T10:00:00Z',approved_at:'2026-02-01T11:00:00Z'}
const data:CashbookData={as_of:'2026-12-20',date_from:null,date_to:'2026-12-20',banks:[{bank_id:'b1',bank_name:'Client bank',last4:'1234',is_active:true,current_balance_pence:8000,current_as_of:'2026-12-20',opening_date:'2025-12-31',opening_balance_pence:0,closing_balance_pence:8000,receipts_pence:10000,payments_pence:2000,verified:true,issues:[],last_reconciled_date:null,last_statement_balance_pence:null,entries:[entry,{...entry,pair_id:'p2',description:'Payment',amount_pence:-2000,running_balance_pence:8000,matching_status:'unmatched'}]}]}
it('filters entries without changing balances and omits reconciliation controls',async()=>{
 vi.mocked(apiFetch).mockImplementation(async path=>path.includes('/bank-accounts')?data.banks.map(b=>({id:b.bank_id,name:b.bank_name,is_active:b.is_active})):data);const reconcile=vi.fn()
 render(<ClientCashbook token="test" onOpenCase={vi.fn()} onReviewIssues={reconcile} />)
 await screen.findByText('Receipt',{exact:true})
 const bank=screen.getByRole('region',{name:'Cashbook for Client bank'})
 fireEvent.change(screen.getByLabelText('Search cashbook'),{target:{value:'Payment'}})
 expect(within(bank).queryByText('Receipt',{exact:true})).toBeNull();expect(within(bank).getByText('Payment',{exact:true})).toBeVisible()
 expect(within(bank).getByText(/Current cashbook balance/).parentElement).toHaveTextContent('£80.00')
 expect(within(bank).getByText('Payment',{exact:true}).closest('tr')).toHaveTextContent('£80.00')
 expect(screen.queryByText('Reconciliation details',{exact:true})).toBeNull()
 expect(screen.queryByRole('button',{name:'Reconcile this bank'})).toBeNull();expect(screen.queryByLabelText('Matching status')).toBeNull();expect(reconcile).not.toHaveBeenCalled()
})
it('marks incomplete evidence as provisional and keeps bank balances separate',async()=>{
 const other={...data,banks:[...data.banks,{...data.banks[0],bank_id:'b2',bank_name:'Other bank',verified:false,issues:['Missing opening evidence'],current_balance_pence:3000,entries:[]}]}
 vi.mocked(apiFetch).mockImplementation(async path=>path.includes('/bank-accounts')?other.banks.map(b=>({id:b.bank_id,name:b.bank_name,is_active:b.is_active})):other)
 render(<ClientCashbook token="test" onOpenCase={vi.fn()} onReviewIssues={vi.fn()} />)
 await screen.findByText('Receipt',{exact:true})
 expect(screen.queryByText('Missing opening evidence')).toBeNull()
 fireEvent.change(screen.getByLabelText('Client bank'),{target:{value:'b2'}})
 expect(screen.queryByRole('region',{name:'Cashbook for Client bank'})).toBeNull()
 expect(await screen.findByText('Cashbook balance is provisional.')).toBeVisible()
 expect(screen.queryByText('Missing opening evidence')).toBeNull()
 expect(screen.getByRole('region',{name:'Cashbook for Other bank'})).toHaveTextContent('£30.00')
 expect(screen.getByRole('button',{name:'Review in Exceptions'})).toBeVisible()
})
it('neutralises formula-like CSV text while preserving numeric amounts',()=>{expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');expect(csvCell(-10)).toBe('"-10"')})

it('keeps bank selection available after access is refused and never shows a partial balance',async()=>{
 vi.mocked(apiFetch).mockImplementation(async path=>{if(path.includes('/bank-accounts'))return [{id:'restricted',name:'Restricted bank',is_active:true},{id:'b1',name:'Client bank',is_active:true}];if(path.includes('bank_id=b1'))return data;throw Object.assign(new Error('Restricted matter'),{status:403})})
 render(<ClientCashbook token="test" onOpenCase={vi.fn()} onReviewIssues={vi.fn()} />)
 expect(await screen.findByRole('alert')).toHaveTextContent('No partial balances are shown')
 expect(screen.queryByText(/^Current cashbook balance/)).toBeNull()
 fireEvent.change(screen.getByLabelText('Client bank'),{target:{value:'b1'}})
 await screen.findByText('Receipt',{exact:true})
 expect(screen.getByRole('region',{name:'Cashbook for Client bank'})).toHaveTextContent('£80.00')
 expect(vi.mocked(apiFetch).mock.calls.filter(([path])=>path.includes('/cashbook')).every(([path])=>path.includes('bank_id='))).toBe(true)
})

it('defaults to the active default bank and clearing filters retains the selected bank',async()=>{
 const other={...data,banks:[...data.banks,{...data.banks[0],bank_id:'b2',bank_name:'Default bank',entries:[]}]}
 vi.mocked(apiFetch).mockImplementation(async path=>path.includes('/bank-accounts')?[{id:'old',name:'Inactive bank',is_active:false,is_default:true},{id:'b1',name:'Client bank',is_active:true},{id:'b2',name:'Default bank',is_active:true,is_default:true}]:other)
 render(<ClientCashbook token="test" onOpenCase={vi.fn()} onReviewIssues={vi.fn()} />)
 await screen.findByText('No cashbook entries match these filters.')
 expect(screen.getByLabelText('Client bank')).toHaveValue('b2')
 expect(screen.queryByRole('region',{name:'Cashbook for Client bank'})).toBeNull()
 fireEvent.change(screen.getByLabelText('Client bank'),{target:{value:'b1'}});await screen.findByText('Receipt',{exact:true})
 fireEvent.change(screen.getByLabelText('Search cashbook'),{target:{value:'Payment'}})
 fireEvent.click(screen.getByRole('button',{name:'Clear filters'}))
 expect(screen.getByLabelText('Client bank')).toHaveValue('b1');expect(screen.getByText('Receipt',{exact:true})).toBeVisible()
})

it('keeps opening and closing balances visible when filters hide transactions and puts audit details in a dialog',async()=>{
 vi.mocked(apiFetch).mockImplementation(async path=>path.includes('/bank-accounts')?[{id:'b1',name:'Client bank',is_active:true}]:data)
 const open=vi.fn();render(<ClientCashbook token="test" onOpenCase={open} onReviewIssues={vi.fn()} />)
 await screen.findByText('Receipt',{exact:true})
 expect(screen.queryByText('Audit dates')).toBeNull();expect(screen.queryByRole('dialog')).toBeNull()
 fireEvent.click(screen.getByRole('button',{name:'View transaction: Receipt'}))
 const dialog=screen.getByRole('dialog',{name:'Cashbook transaction details'});expect(within(dialog).getByText('Entered')).toBeVisible();expect(within(dialog).getByText('Approved')).toBeVisible();expect(within(dialog).queryByText('Matched',{exact:true})).toBeNull()
 fireEvent.click(within(dialog).getByRole('button',{name:'Open ledger'}));expect(open).toHaveBeenCalledWith('c1');expect(screen.queryByRole('dialog')).toBeNull()
 fireEvent.click(screen.getByText('More filters',{exact:true}));fireEvent.change(screen.getByLabelText('Money direction'),{target:{value:'out'}})
 expect(screen.queryByText('Receipt',{exact:true})).toBeNull();expect(screen.getByText('Payment',{exact:true}).closest('tr')).toHaveTextContent('£80.00')
 fireEvent.change(screen.getByLabelText('Search cashbook'),{target:{value:'nothing'}})
 expect(screen.getByText('Opening balance for displayed period').closest('tr')).toHaveTextContent('£0.00')
 expect(screen.getByText(/Closing cashbook balance/).closest('tr')).toHaveTextContent('£80.00')
})

it('does not display stale balances while switching bank or show zero when bank loading fails',async()=>{
 let resolve!:(value:CashbookData)=>void
 vi.mocked(apiFetch).mockImplementation(async path=>path.includes('/bank-accounts')?[{id:'b1',name:'Client bank',is_active:true},{id:'b2',name:'Other bank',is_active:true}]:path.includes('bank_id=b2')?new Promise<CashbookData>(r=>{resolve=r}):data)
 const {unmount}=render(<ClientCashbook token="test" onOpenCase={vi.fn()} onReviewIssues={vi.fn()} />)
 await screen.findByText('Receipt',{exact:true});fireEvent.change(screen.getByLabelText('Client bank'),{target:{value:'b2'}})
 expect(screen.queryByText(/^Current cashbook balance/)).toBeNull();expect(screen.getByRole('status')).toBeVisible()
 resolve({...data,banks:[{...data.banks[0],bank_id:'b2',bank_name:'Other bank',current_balance_pence:3000,entries:[]}]})
 await waitFor(()=>expect(screen.getByText(/Current cashbook balance/).parentElement).toHaveTextContent('£30.00'))
 unmount();vi.mocked(apiFetch).mockRejectedValue(new Error('Bank list unavailable'))
 render(<ClientCashbook token="test" onOpenCase={vi.fn()} onReviewIssues={vi.fn()} />)
 expect(await screen.findByRole('alert')).toHaveTextContent('Bank list unavailable');expect(screen.queryByText(/^Current cashbook balance/)).toBeNull()
})

it('routes provisional cashbooks to Exceptions with the selected bank and dates',async()=>{
 const incomplete={...data,banks:[{...data.banks[0],verified:false,issues:['Missing opening evidence']}]}
 vi.mocked(apiFetch).mockImplementation(async path=>path.includes('/bank-accounts')?[{id:'b1',name:'Client bank',is_active:true}]:incomplete)
 const review=vi.fn();render(<ClientCashbook token="test" onOpenCase={vi.fn()} onReviewIssues={review} initialView={{bankId:'b1',dateFrom:'2026-01-01',dateTo:'2026-01-31'}} />)
 await screen.findByText('Cashbook balance is provisional.')
 fireEvent.click(screen.getByRole('button',{name:'Review in Exceptions'}))
 expect(review).toHaveBeenCalledWith({bankId:'b1',dateFrom:'2026-01-01',dateTo:'2026-01-31'})
 expect(screen.queryByText('Missing opening evidence')).toBeNull()
})

it('hides a dismissed warning without changing the displayed balance',async()=>{
 const incomplete={...data,banks:[{...data.banks[0],verified:false,issues:['Missing opening evidence'],warning_dismissed:true}]}
 vi.mocked(apiFetch).mockImplementation(async path=>path.includes('/bank-accounts')?[{id:'b1',name:'Client bank',is_active:true}]:incomplete)
 render(<ClientCashbook token="test" onOpenCase={vi.fn()} onReviewIssues={vi.fn()} />)
 await screen.findByText('Receipt',{exact:true})
 expect(screen.queryByText('Cashbook balance is provisional.')).toBeNull()
 expect(screen.getByText(/Current cashbook balance/).parentElement).toHaveTextContent('£80.00')
})

it('restores bank, dates and filters after the cashbook is unmounted',async()=>{
 vi.mocked(apiFetch).mockImplementation(async path=>path.includes('/bank-accounts')?[{id:'b1',name:'Client bank',is_active:true}]:data)
 const changed=vi.fn(),props={token:'test',onOpenCase:vi.fn(),onReviewIssues:vi.fn(),onViewChange:changed}
 const first=render(<ClientCashbook {...props} />);await screen.findByText('Receipt',{exact:true})
 fireEvent.change(screen.getByLabelText('Transactions from'),{target:{value:'2026-01-01'}})
 fireEvent.change(screen.getByLabelText('Search cashbook'),{target:{value:'Payment'}})
 fireEvent.change(screen.getByLabelText('Money direction'),{target:{value:'out'}})
 await waitFor(()=>expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({bankId:'b1',dateFrom:'2026-01-01',search:'Payment',direction:'out'})))
 const saved=changed.mock.lastCall![0];first.unmount();render(<ClientCashbook {...props} initialView={saved} />)
 await screen.findByText('Payment',{exact:true});expect(screen.queryByText('Receipt',{exact:true})).toBeNull()
 expect(screen.getByLabelText('Client bank')).toHaveValue('b1');expect(screen.getByLabelText('Search cashbook')).toHaveValue('Payment');expect(screen.getByLabelText('Transactions from')).toHaveValue('2026-01-01')
})
