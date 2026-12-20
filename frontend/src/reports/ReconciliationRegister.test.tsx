import {afterEach,expect,it,vi} from 'vitest'
import {cleanup,fireEvent,render,screen} from '@testing-library/react'
import {ReconciliationRegister,type StoredReport} from './ReconciliationRegister'
afterEach(cleanup)
const draft:StoredReport={id:'draft',source:'bank',bank_id:'one',bank_name:'First bank',date:'2026-12-18',status:'draft',format:'three_way_v1',prepared_by:'Cashier',prepared_at:'2026-12-18',approved_by:null,approved_at:null}
const approved={...draft,id:'approved',bank_id:'two',bank_name:'Second bank',status:'approved'}
const original={...draft,id:'old',source:'firm' as const,bank_id:null,bank_name:'All client bank accounts',format:'legacy_firm_reconciliation',date:'2025-01-31',status:'approved'}
const props={rows:[draft,approved,original],banks:[{id:'one',name:'First bank'},{id:'two',name:'Second bank'}] as never,loading:false,busy:false,error:'',onNew:vi.fn(),onOpen:vi.fn(),onRefresh:vi.fn()}
it('opens with stored drafts and approvals across banks and original formats',()=>{
 render(<ReconciliationRegister {...props} />)
 expect(screen.getByLabelText('Stored report count')).toHaveTextContent('3 of 3')
 expect(screen.getByRole('button',{name:'Continue'})).toHaveClass('primary');expect(screen.getAllByRole('button',{name:'View report'})).toHaveLength(2)
 fireEvent.click(screen.getByRole('button',{name:'Continue'}));expect(props.onOpen).toHaveBeenCalledWith(draft)
 expect(screen.queryByText('Saved reconciliations for this bank')).toBeNull()
})
it('filters the report list without concealing other stored records permanently',()=>{
 render(<ReconciliationRegister {...props} />)
 fireEvent.change(screen.getByLabelText('Report status'),{target:{value:'draft'}})
 expect(screen.getByLabelText('Stored report count')).toHaveTextContent('1 of 3')
 fireEvent.change(screen.getByLabelText('Report status'),{target:{value:''}})
 fireEvent.change(screen.getByLabelText('Bank or scope'),{target:{value:'firm'}})
 expect(screen.getByLabelText('Stored report count')).toHaveTextContent('1 of 3');expect(screen.getByText('Original firm-wide report')).toBeVisible()
 fireEvent.change(screen.getByLabelText('Bank or scope'),{target:{value:''}})
 fireEvent.change(screen.getByLabelText('Search reports'),{target:{value:'Second'}})
 expect(screen.getByLabelText('Stored report count')).toHaveTextContent('1 of 3')
 fireEvent.change(screen.getByLabelText('Search reports'),{target:{value:'31/01/2025'}})
 expect(screen.getByLabelText('Stored report count')).toHaveTextContent('1 of 3')
 expect(screen.getByText('Original firm-wide report')).toBeVisible()
})
it('makes older records beyond the first fifty reachable',()=>{
 const rows=Array.from({length:51},(_,i)=>({...draft,id:String(i),bank_name:`Bank ${i}`}))
 render(<ReconciliationRegister {...props} rows={rows} />)
 expect(screen.getAllByRole('button',{name:'Continue'})).toHaveLength(50)
 fireEvent.click(screen.getByRole('button',{name:'Next reports'}))
 expect(screen.getByText('Bank 50')).toBeVisible()
})
