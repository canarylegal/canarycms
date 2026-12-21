import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {AccountDocuments} from './AccountDocuments'
import {apiFetch} from './api'
vi.mock('./api',()=>({apiFetch:vi.fn()}))
afterEach(()=>{cleanup();vi.resetAllMocks()})
it('shows UK calendar dates and sends date filters to the API as ISO',async()=>{
 vi.mocked(apiFetch).mockResolvedValue({items:[{id:'statement:1',kind:'statement',title:'Original statement',bank_name:'Client bank',date:'2026-12-21',status:'Retained',download:true}],total:1})
 render(<AccountDocuments token="test" banks={[]} />)
 expect(await screen.findByText('21/12/2026')).toBeVisible();expect(screen.queryByText('2026-12-21')).toBeNull()
 const from=screen.getByRole('textbox',{name:'Document date from'}),to=screen.getByRole('textbox',{name:'Document date to'})
 expect(from).toHaveAttribute('placeholder','dd/mm/yyyy');expect(to).toHaveAttribute('placeholder','dd/mm/yyyy')
 fireEvent.focus(from);fireEvent.change(from,{target:{value:'01/12/2026'}});fireEvent.blur(from)
 fireEvent.focus(to);fireEvent.change(to,{target:{value:'21/12/2026'}});fireEvent.blur(to)
 expect(from).toHaveValue('01/12/2026');expect(to).toHaveValue('21/12/2026')
 await waitFor(()=>expect(vi.mocked(apiFetch).mock.calls.some(([path])=>path.includes('date_from=2026-12-01')&&path.includes('date_to=2026-12-21'))).toBe(true))
})

it('opens the selected immutable version as readable evidence and keeps older versions accessible',async()=>{
 const old={id:'record:1',kind:'record',title:'Client bank reconciliation',bank_name:'Client bank',date:'2026-12-01',status:'draft',download:true,version:1}
 const latest={...old,id:'record:2',status:'approved',version:2}
 vi.mocked(apiFetch).mockImplementation(async path=>path.endsWith('/preview')?{record:{status:'draft',three_way_json:JSON.stringify({date:'2026-12-01',cashbook_balance_pence:12345,issues:['<script>alert(1)</script>']})}}:{items:[{...latest,version_count:2,versions:[latest,old]}],total:1})
 render(<AccountDocuments token="test" banks={[]} />)
 fireEvent.click(await screen.findByRole('button',{name:'Version history (2)'}))
 expect(screen.getByText('Version 1')).toBeVisible()
 fireEvent.click(screen.getAllByRole('button',{name:'View',exact:true})[1])
 expect(await screen.findByText('£123.45')).toBeVisible();expect(screen.getByText('<script>alert(1)</script>')).toBeInTheDocument()
 expect(apiFetch).toHaveBeenCalledWith('/accounts/documents/record%3A1/preview',{token:'test'})
 expect(screen.getByRole('dialog')).toHaveTextContent('draft')
 fireEvent.click(screen.getByRole('button',{name:'Close preview'}));expect(screen.queryByRole('dialog')).toBeNull()
})
