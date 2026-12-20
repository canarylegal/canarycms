import {expect,it,vi} from 'vitest'
import {fireEvent,render,screen} from '@testing-library/react'
import {ReconciliationCoverage} from './ReconciliationCoverage'
it('keeps inactive and never-reconciled banks visible and filters their report register',()=>{
 const onBank=vi.fn();render(<ReconciliationCoverage onBank={onBank} value={{as_of:'2026-12-20',can_approve:false,accounts:[{bank_id:'a',bank_name:'Inactive bank',active:false,last_approved:'2026-10-01',last_format:'original',next_due:'2026-11-05',state:'overdue',draft_count:1,latest_draft:'2026-11-30'},{bank_id:'b',bank_name:'New bank',active:true,last_approved:null,last_format:null,next_due:null,state:'never_reconciled',draft_count:0,latest_draft:null}]}} />)
 fireEvent.click(screen.getByText(/Account coverage and due dates/))
 expect(screen.getByText('Overdue')).toBeVisible();expect(screen.getByText('No bank-specific approval')).toBeVisible()
 expect(screen.getByText('Inactive — confirm closure and remaining obligations')).toBeVisible()
 fireEvent.click(screen.getAllByRole('button',{name:'Filter reports'})[0]);expect(onBank).toHaveBeenCalledWith('a')
})
