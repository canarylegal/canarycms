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
