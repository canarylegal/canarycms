import {cleanup,render,screen} from '@testing-library/react'
import {afterEach,expect,it,vi} from 'vitest'
import {AccountDocumentPreview} from './AccountDocumentPreview'
import {apiFetch} from './api'
vi.mock('./api',()=>({apiFetch:vi.fn()}))
afterEach(()=>{cleanup();vi.resetAllMocks()})
it('hides the prior document immediately when access changes and the replacement request is refused',async()=>{
 vi.mocked(apiFetch).mockResolvedValueOnce({record:{cashbook_balance_pence:12345}}).mockRejectedValueOnce(new Error('Document access restricted'))
 const props={identity:'record:1',title:'Retained report',onClose:vi.fn()}
 const {rerender}=render(<AccountDocumentPreview {...props} token="first" />)
 expect(await screen.findByText('£123.45')).toBeVisible()
 rerender(<AccountDocumentPreview {...props} token="second" />)
 expect(screen.queryByText('£123.45')).toBeNull()
 expect(await screen.findByRole('alert')).toHaveTextContent('Document access restricted')
 expect(screen.queryByText('£123.45')).toBeNull()
})
