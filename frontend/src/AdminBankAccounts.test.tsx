import {cleanup,render,screen} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {AdminBankAccounts} from './AdminBankAccounts'
import {apiFetch} from './api'
vi.mock('./api',()=>({apiFetch:vi.fn()}))
afterEach(()=>{cleanup();vi.resetAllMocks()})
it('shows full account details without exposing management controls to read-only staff',async()=>{
 vi.mocked(apiFetch).mockResolvedValue([{id:'bank1',name:'Test bank',account_kind:'client',sort_code:'12-34-56',account_number:'00123456',account_number_last4:'3456',is_active:false,is_default:false}])
 render(<AdminBankAccounts token="test" readOnly />)
 expect(await screen.findByRole('cell',{name:'00123456'})).toBeVisible()
 expect(screen.getByRole('cell',{name:'Test bank - inactive'})).toBeVisible()
 expect(apiFetch).toHaveBeenCalledWith('/accounts/banking/bank-accounts?kind=&active_only=false',{token:'test'})
 expect(apiFetch).not.toHaveBeenCalledWith('/admin/bank-accounts',expect.anything())
 expect(screen.queryByRole('button')).toBeNull()
 expect(screen.queryByRole('textbox')).toBeNull()
})
