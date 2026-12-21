import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {CashbookExceptions} from './CashbookExceptions'
import {apiFetch} from './api'
vi.mock('./api',()=>({apiFetch:vi.fn()}))
afterEach(()=>{cleanup();vi.resetAllMocks()})
const view={bankId:'b1',dateFrom:'2026-01-01',dateTo:'2026-01-31'}
it('loads the selected bank and period, refreshes resolved findings and returns to cashbook',async()=>{
 vi.mocked(apiFetch).mockResolvedValueOnce({banks:[{bank_id:'b1',bank_name:'Client bank',verified:false,issues:['Missing opening evidence']}]}).mockResolvedValue({banks:[{bank_id:'b1',bank_name:'Client bank',verified:true,issues:[]}]})
 const back=vi.fn();render(<CashbookExceptions token="test" view={view} onBack={back} />)
 expect(await screen.findByText('Missing opening evidence')).toBeVisible()
 expect(apiFetch).toHaveBeenCalledWith('/accounts/banking/cashbook?bank_id=b1&date_to=2026-01-31&date_from=2026-01-01',{token:'test'})
 fireEvent.click(screen.getByRole('button',{name:'Refresh cashbook checks'}));expect(await screen.findByText('No cashbook integrity issues found.')).toBeVisible()
 expect(screen.queryByText('Missing opening evidence')).toBeNull();fireEvent.click(screen.getByRole('button',{name:'Back to cashbook'}));expect(back).toHaveBeenCalledOnce()
})
it('fails closed if permission is removed while findings are refreshed',async()=>{
 vi.mocked(apiFetch).mockResolvedValueOnce({banks:[{bank_id:'b1',bank_name:'Client bank',verified:false,issues:['Sensitive finding']}]}).mockRejectedValue(Object.assign(new Error('Restricted'),{status:403}))
 render(<CashbookExceptions token="test" view={view} onBack={vi.fn()} />)
 await screen.findByText('Sensitive finding');fireEvent.click(screen.getByRole('button',{name:'Refresh cashbook checks'}))
 expect(await screen.findByRole('alert')).toHaveTextContent('No partial findings are shown');expect(screen.queryByText('Sensitive finding')).toBeNull()
})
it('hides findings when the requested bank changes',async()=>{
 vi.mocked(apiFetch).mockResolvedValueOnce({banks:[{bank_id:'b1',bank_name:'Client bank',verified:false,issues:['First bank finding']}]}).mockResolvedValue({banks:[{bank_id:'b2',bank_name:'Other bank',verified:true,issues:[]}]})
 const {rerender}=render(<CashbookExceptions token="test" view={view} onBack={vi.fn()} />)
 await screen.findByText('First bank finding');rerender(<CashbookExceptions token="test" view={{...view,bankId:'b2'}} onBack={vi.fn()} />)
 expect(screen.queryByText('First bank finding')).toBeNull();await waitFor(()=>expect(screen.getByText('No cashbook integrity issues found.')).toBeVisible())
})

it('loads every client bank on direct access and dismisses only after a reason and successful save',async()=>{
 const bank={bank_id:'b1',bank_name:'Client bank',verified:false,issues:['Missing opening evidence'],warning_key:'key',warning_dismissed:false}
 vi.mocked(apiFetch).mockResolvedValueOnce({banks:[bank]})
 const {rerender}=render(<CashbookExceptions token="test" onBack={vi.fn()} />)
 await screen.findByText('Missing opening evidence')
 expect(vi.mocked(apiFetch).mock.calls[0][0]).not.toContain('bank_id=')
 fireEvent.click(screen.getByRole('button',{name:'Dismiss warning'}))
 expect(screen.getByRole('button',{name:'Confirm dismissal'})).toBeDisabled()
 fireEvent.change(screen.getByLabelText('Reason for dismissal'),{target:{value:'Reviewed for migration'}})
 vi.mocked(apiFetch).mockRejectedValueOnce(new Error('Audit write failed'))
 fireEvent.click(screen.getByRole('button',{name:'Confirm dismissal'}))
 expect(await screen.findByRole('alert')).toHaveTextContent('Audit write failed')
 expect(screen.getByText('Missing opening evidence')).toBeVisible()
 vi.mocked(apiFetch).mockResolvedValueOnce({dismissed:true}).mockResolvedValue({banks:[{...bank,warning_dismissed:true,warning_dismissal:{by:'Cashier',at:'2026-12-21T12:00:00Z',reason:'Reviewed for migration'}}]})
 fireEvent.click(screen.getByRole('button',{name:'Confirm dismissal'}))
 expect(await screen.findByText('Dismissed cashbook warnings (1)')).toBeVisible()
 expect(screen.queryByRole('button',{name:'Dismiss warning'})).toBeNull()
 expect(apiFetch).toHaveBeenCalledWith('/accounts/banking/cashbook/dismiss-warning',expect.objectContaining({method:'POST',json:expect.objectContaining({bank_id:'b1',warning_key:'key',reason:'Reviewed for migration'})}))
 rerender(<CashbookExceptions token="test" onBack={vi.fn()} refreshVersion={1} />)
 expect(await screen.findByText('Dismissed cashbook warnings (1)')).toBeVisible()
})
