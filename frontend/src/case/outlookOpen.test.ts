import { afterEach, expect, it, vi } from 'vitest'
import { apiFetch } from '../api'
import { tryOpenEmlInOutlookWeb } from './caseDocFileOps'
import type { FileSummary } from '../types'
vi.mock('../api',()=>({apiFetch:vi.fn(),apiUrl:(p:string)=>'/api'+p,browserAbsoluteApiUrl:(p:string)=>p}))
const args=()=>({caseId:'case',file:{id:'file'} as FileSummary,token:'token',owaBase:'https://outlook.live.com/mail',userEmail:'staff@another-domain.test',onPopupBlocked:vi.fn()})
function popup(){const w={opener:{},close:vi.fn(),location:{replace:vi.fn()}};vi.spyOn(window,'open').mockReturnValue(w as unknown as Window);return w}
afterEach(()=>{vi.restoreAllMocks();vi.resetAllMocks()})
it('opens synchronously before the lookup resolves, then uses Outlook.com without the unrelated Canary login hint',async()=>{
  const w=popup();let resolve!: (value:unknown)=>void
  vi.mocked(apiFetch).mockImplementation(()=>new Promise(r=>{resolve=r}) as ReturnType<typeof apiFetch>)
  const pending=tryOpenEmlInOutlookWeb(args())
  expect(window.open).toHaveBeenCalledWith('about:blank','_blank',expect.any(String))
  expect(w.location.replace).not.toHaveBeenCalled()
  resolve({owa_read_url:'https://outlook.live.com/mail/0/inbox/id/AQQkDemo'})
  expect(await pending).toBe('opened')
  expect(w.opener).toBeNull()
  expect(w.location.replace).toHaveBeenCalledWith('https://outlook.live.com/mail/0/inbox/id/AQQkDemo')
})
it('closes the temporary window when no original message link exists',async()=>{
  const w=popup();vi.mocked(apiFetch).mockResolvedValue({})
  expect(await tryOpenEmlInOutlookWeb(args())).toBe('no_link')
  expect(w.close).toHaveBeenCalledOnce();expect(w.location.replace).not.toHaveBeenCalled()
})
it('reports blocked popups without fetching or claiming to open Outlook',async()=>{
  vi.spyOn(window,'open').mockReturnValue(null);const options=args()
  expect(await tryOpenEmlInOutlookWeb(options)).toBe('blocked')
  expect(options.onPopupBlocked).toHaveBeenCalledOnce();expect(apiFetch).not.toHaveBeenCalled()
})
it('preserves API permission failures and closes the temporary window',async()=>{
  const w=popup();vi.mocked(apiFetch).mockRejectedValue(new Error('Access denied'))
  await expect(tryOpenEmlInOutlookWeb(args())).rejects.toThrow('Access denied')
  expect(w.close).toHaveBeenCalledOnce()
})
