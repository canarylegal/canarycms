import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { apiFetch } from '../api'
import { ReconciliationMatching, type MatchingPlan } from './ReconciliationMatching'
vi.mock('../api',()=>({apiFetch:vi.fn()}))
afterEach(()=>{cleanup();vi.resetAllMocks()})
const posting={pair_id:'pair',case_id:'case',case_number:'910001',date:'2026-12-18',amount_pence:-40300,description:'Purchase completion',reference:'PAY403'}
const line={id:'line',import_id:'statement',version:3,date:'2026-12-18',amount_pence:-40300,description:'Bank payment',reference:'PAY403',status:'exact',exact_pair_id:'pair',matched_pair_id:null,matched_posting:null,reason:'Unique date, amount and direction match on this bank.',candidate_count:1,duplicate_originals:[]}
const plan:MatchingPlan={token:'snapshot',postings:[posting],lines:[line],imports:[{id:'statement',filename:'bank.csv'}],totals:{total:1,matched:0,exact:1,duplicates:0,needs_attention:1}}
const run=async(action:()=>Promise<void>)=>{await action()}
const props={token:'fixture',banks:[{id:'bank',name:'Test bank',locked:false}],date:'2026-12-18',busy:false,run,onChanged:vi.fn(),feedback:null}
it('proposes an exact pair without posting and sends explicit confirmation with the preview token',async()=>{
  let confirmed=false
  vi.mocked(apiFetch).mockImplementation((path,options)=>{
    if(path.endsWith('/confirm-accounts')){expect(options?.json).toEqual({banks:[{bank_id:'bank',as_of:'2026-12-18',all_imports:true,import_ids:[],token:'snapshot',matches:[{line_id:'line',pair_id:'pair',expected_version:3}]}]});confirmed=true;return Promise.resolve({confirmed:1}) as never}
    return Promise.resolve(confirmed?{...plan,lines:[{...line,status:'matched',exact_pair_id:null,matched_pair_id:'pair',matched_posting:posting}],totals:{...plan.totals,matched:1,exact:0,needs_attention:0}}:plan) as never
  })
  render(<ReconciliationMatching {...props} />);await screen.findByText('Suggested match')
  expect(vi.mocked(apiFetch).mock.calls.every(([,opts])=>opts?.method!=='POST')).toBe(true)
  fireEvent.click(screen.getByRole('button',{name:'Confirm all exact matches (1)'}));await screen.findByRole('button',{name:'Matched: Bank payment'})
  expect(screen.getByLabelText('Matching progress')).toHaveTextContent('1 of 1 matched')
  expect(screen.getByRole('button',{name:'All entries matched'})).toBeDisabled()
})
it('filters display rows while exact confirmation and progress retain the complete selection',async()=>{
  const extended={...plan,lines:[line,{...line,id:'other',description:'Different receipt',amount_pence:1000,status:'ambiguous',exact_pair_id:null}],totals:{...plan.totals,total:2,needs_attention:2}}
  vi.mocked(apiFetch).mockResolvedValue(extended as never);render(<ReconciliationMatching {...props} />)
  await screen.findByText('Different receipt');fireEvent.change(screen.getByLabelText('Search transactions'),{target:{value:'910001'}})
  expect(screen.queryByText('Different receipt')).toBeNull();expect(screen.getByLabelText('Filtered transaction count')).toHaveTextContent('Showing 1 of 2')
  fireEvent.change(screen.getByLabelText('Search transactions'),{target:{value:'nothing'}})
  expect(screen.getByLabelText('Filtered transaction count')).toHaveTextContent('Showing 0 of 2')
  expect(screen.getByRole('button',{name:'Confirm all exact matches (1)'})).toBeEnabled()
  expect(screen.getByLabelText('Matching progress')).toHaveTextContent('0 of 2 matched')
})
it('requires a manual choice for ambiguous entries and retains the line version',async()=>{
  const ambiguous={...plan,lines:[{...line,status:'ambiguous',exact_pair_id:null,candidate_count:2}],postings:[posting,{...posting,pair_id:'pair2',case_number:'910002'}],totals:{...plan.totals,exact:0}}
  vi.mocked(apiFetch).mockResolvedValue(ambiguous as never);render(<ReconciliationMatching {...props} />)
  fireEvent.click(await screen.findByRole('button',{name:/^Unmatched:/}))
  expect(screen.getByRole('button',{name:'Confirm selected match'})).toBeDisabled()
  fireEvent.change(screen.getByLabelText('Find ledger posting'),{target:{value:'910002'}})
  fireEvent.click(screen.getByRole('radio',{name:/Select 910002/}))
  fireEvent.click(screen.getByRole('button',{name:'Confirm selected match'}))
  await waitFor(()=>expect(apiFetch).toHaveBeenCalledWith('/accounts/banking/statements/lines/line/match',expect.objectContaining({json:{expected_version:3,ledger_pair_id:'pair2'}})))
})
it('restores ignored entries and keeps approved matching controls read-only',async()=>{
  vi.mocked(apiFetch).mockResolvedValue({...plan,lines:[{...line,status:'ignored',exact_pair_id:null}],totals:{...plan.totals,exact:0}} as never)
  const first=render(<ReconciliationMatching {...props} />);fireEvent.click(await screen.findByRole('button',{name:/^Ignored/}));fireEvent.click(await screen.findByRole('button',{name:'Restore for review'}))
  await waitFor(()=>expect(apiFetch).toHaveBeenCalledWith('/accounts/banking/statements/lines/line/ignore?ignored=false',expect.objectContaining({json:{expected_version:3}})))
  first.unmount();render(<ReconciliationMatching {...props} banks={[{id:'bank',name:'Test bank',locked:true}]} />)
  fireEvent.click(await screen.findByRole('button',{name:/^Ignored/}));expect(await screen.findByRole('button',{name:'Restore for review'})).toBeDisabled()
})
it('renders every entry in one scrolling list, including matches beyond the former page limit',async()=>{
  const many={...plan,lines:Array.from({length:105},(_,i)=>({...line,id:String(i),description:`Entry ${i}`})),totals:{...plan.totals,total:105,exact:105}}
  vi.mocked(apiFetch).mockResolvedValue(many as never);render(<ReconciliationMatching {...props} />)
  await screen.findByText('Entry 104')
  expect(within(screen.getByRole('region',{name:'Statement transaction results'})).getAllByRole('row')).toHaveLength(106)
  expect(screen.queryByRole('button',{name:'Next entries'})).toBeNull()
  expect(screen.queryByRole('button',{name:'Previous entries'})).toBeNull()
  fireEvent.click(screen.getByRole('button',{name:'Suggested match: Entry 104'}))
  expect(screen.getByRole('dialog',{name:'Match bank transaction'})).toHaveTextContent('Entry 104')
  expect(screen.getByRole('button',{name:'Confirm all exact matches (105)'})).toBeEnabled()
})
it('counts confirmed progress without netting money, treating suggestions as unmatched and excluding confirmed duplicates',async()=>{
 const rows=[{...line,id:'matched',status:'matched',exact_pair_id:null,matched_pair_id:'pair'},line,
  {...line,id:'receipt',amount_pence:40300,status:'unmatched',exact_pair_id:null},
  {...line,id:'ignored',amount_pence:100,status:'ignored',exact_pair_id:null},
  {...line,id:'possible',amount_pence:200,status:'possible_duplicate',exact_pair_id:null},
  {...line,id:'duplicate',amount_pence:99900,status:'duplicate',exact_pair_id:null},
  {...line,id:'old',date:'2026-12-17',amount_pence:88800,status:'matched',exact_pair_id:null}]
 vi.mocked(apiFetch).mockResolvedValue({...plan,period_start:'2026-12-18',lines:rows} as never)
 render(<ReconciliationMatching {...props} />)
 const summary=await screen.findByRole('region',{name:'Matching progress'})
 expect(summary).toHaveTextContent('1 of 5 matched');expect(summary).toHaveTextContent('4 unmatched')
 expect(summary).toHaveTextContent('£403.00 matched');expect(summary).toHaveTextContent('£809.00 unmatched')
 expect(summary).toHaveTextContent('1 confirmed duplicates · £999.00 excluded')
 expect(screen.getByRole('progressbar',{name:'Entries matched'})).toHaveAttribute('max','5')
 expect(screen.getByRole('progressbar',{name:'Transaction value matched'})).toHaveAttribute('value','40300')
 expect(screen.getByRole('progressbar',{name:'Transaction value matched'})).toHaveAttribute('max','121200')
 fireEvent.change(screen.getByLabelText('Matching status'),{target:{value:'unmatched'}})
 expect(screen.getByLabelText('Filtered transaction count')).toHaveTextContent('Showing 4 of 6')
 expect(screen.getByRole('button',{name:'Suggested match: Bank payment'})).toBeVisible()
 fireEvent.change(screen.getByLabelText('Matching status'),{target:{value:'matched'}})
 fireEvent.change(screen.getByLabelText('Transactions from'),{target:{value:'2026-12-17'}})
 expect(summary).toHaveTextContent('1 of 5 matched');expect(summary).toHaveTextContent('£809.00 unmatched')
})
it('handles empty and zero-value progress without showing a completed reconciliation',async()=>{
 vi.mocked(apiFetch).mockResolvedValue({...plan,lines:[]} as never)
 const view=render(<ReconciliationMatching {...props} />)
 expect(await screen.findByText('No bank entries to match in this period.')).toBeVisible()
 expect(screen.getByRole('progressbar',{name:'Entries matched'})).toHaveAttribute('value','0')
 view.unmount();vi.mocked(apiFetch).mockResolvedValue({...plan,lines:[{...line,amount_pence:0}]} as never)
 render(<ReconciliationMatching {...props} />)
 expect(await screen.findByRole('region',{name:'Matching progress'})).toHaveTextContent('1 unmatched')
 expect(screen.getByRole('progressbar',{name:'Transaction value matched'})).toHaveAttribute('max','1')
})
it('defaults to period entries, removes file names, and visually distinguishes exact and confirmed matches',async()=>{
 const rows=[{...line,id:'old',date:'2026-12-17',description:'Earlier entry'},{...line,id:'matched',description:'Confirmed receipt',status:'matched',exact_pair_id:null,matched_pair_id:'pair',matched_posting:posting},line,{...line,id:'future',date:'2026-12-19',description:'Future entry',status:'after_date',exact_pair_id:null}]
 vi.mocked(apiFetch).mockResolvedValue({...plan,period_start:'2026-12-18',lines:rows} as never)
 render(<ReconciliationMatching {...props} />);await screen.findByText('Confirmed receipt')
 expect(screen.queryByText('Earlier entry')).toBeNull();expect(screen.queryByText('Future entry')).toBeNull();expect(screen.queryByText('bank.csv')).toBeNull()
 expect(screen.getByText('Suggested match')).toHaveClass('matchingBadge--exact');expect(screen.getByText('Matched',{selector:'button'})).toHaveClass('matchingBadge--matched')
 expect(screen.getByRole('region',{name:'Match statement transactions'}).firstElementChild).toHaveClass('matchingFilters')
 expect(screen.getByLabelText('Filtered transaction count')).toHaveTextContent('Showing 2 of 2')
 fireEvent.click(screen.getByText('More filters',{selector:'summary'}));fireEvent.click(screen.getByRole('button',{name:'Show all dates'}));expect(screen.getByText('Earlier entry')).toBeVisible();expect(screen.getByText('Future entry')).toBeVisible()
})
it('combines banks but keeps same-amount ledger candidates in their own account',async()=>{
 vi.mocked(apiFetch).mockImplementation(path=>Promise.resolve(path.includes('bank_id=other')?{...plan,lines:[{...line,id:'other-line',description:'Other bank entry',exact_pair_id:null,status:'ambiguous'}],postings:[{...posting,pair_id:'other-pair',case_number:'OTHER'}]}:{...plan,lines:[{...line,exact_pair_id:null,status:'ambiguous'}]}) as never)
 render(<ReconciliationMatching {...props} banks={[...props.banks,{id:'other',name:'Other bank',locked:false}]} />)
 await screen.findByText('Other bank entry')
 fireEvent.click(screen.getAllByRole('button',{name:/^Unmatched:/})[0])
 const options=screen.getByRole('region',{name:'Available ledger postings'}).textContent!
 expect(options.includes('OTHER')===options.includes('910001')).toBe(false)
})
it('prefills popup filters, permits another date and prevents an amount mismatch',async()=>{
 vi.mocked(apiFetch).mockResolvedValue({...plan,lines:[{...line,status:'unmatched',exact_pair_id:null}],postings:[{...posting,pair_id:'older',date:'2026-12-17'},{...posting,pair_id:'wrong',amount_pence:-40000}]} as never)
 render(<ReconciliationMatching {...props} />);fireEvent.click(await screen.findByRole('button',{name:'Unmatched: Bank payment'}))
 expect(screen.getByRole('dialog',{name:'Match bank transaction'})).toBeVisible()
 expect(screen.getByLabelText('Posting direction')).toHaveValue('debit');expect(screen.getByLabelText('Posting date from')).toHaveValue('2026-12-18');expect(screen.getByLabelText('Posting amount (£)')).toHaveValue('403.00')
 expect(screen.getByLabelText('Available posting count')).toHaveTextContent('0 available')
 fireEvent.click(screen.getByRole('button',{name:'Show all available postings'}))
 const radios=screen.getAllByRole('radio');expect(radios[0]).toBeEnabled();expect(radios[1]).toBeDisabled()
 fireEvent.click(radios[0]);fireEvent.click(screen.getByRole('button',{name:'Confirm selected match'}))
 await waitFor(()=>expect(apiFetch).toHaveBeenCalledWith('/accounts/banking/statements/lines/line/match',expect.objectContaining({json:{expected_version:3,ledger_pair_id:'older'}})))
})
it('asks before confirming suggestions hidden by display filters and respects cancellation',async()=>{
 vi.mocked(apiFetch).mockResolvedValue(plan as never)
 const confirm=vi.spyOn(window,'confirm').mockReturnValue(false)
 render(<ReconciliationMatching {...props} />);await screen.findByText('Suggested match')
 fireEvent.change(screen.getByLabelText('Search transactions'),{target:{value:'not visible'}})
 fireEvent.click(screen.getByRole('button',{name:'Confirm all exact matches (1)'}))
 expect(confirm).toHaveBeenCalledWith(expect.stringContaining('1 are hidden'))
 expect(vi.mocked(apiFetch).mock.calls.every(([,opts])=>opts?.method!=='POST')).toBe(true)
 confirm.mockRestore()
})
