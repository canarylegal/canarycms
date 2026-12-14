import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FileSummary, UserPublic } from '../types'
import { openSavedEmailInClassicOutlook } from '../classicOutlook'
vi.mock('../classicOutlook', () => ({ openSavedEmailInClassicOutlook: vi.fn() }))
import { EmlPreviewModal } from './emlPreview'
import { useCaseDocFileHandlers, type UseCaseDocFileHandlersArgs } from './useCaseDocFileHandlers'
import { downloadEmlViaToken, openEmlViaDesktopToken, tryOpenEmlInOutlookWeb } from './caseDocFileOps'
vi.mock('./caseDocFileOps', async (original) => ({
  ...await original<typeof import('./caseDocFileOps')>(),
  downloadEmlViaToken: vi.fn(), openEmlViaDesktopToken: vi.fn(), tryOpenEmlInOutlookWeb: vi.fn(),
}))
const file = { id: 'file', original_filename: 'message.eml' } as FileSummary
const data = {subject:'Test mail',from:'sender@example.com',to:'client@example.com',cc:'',date:'',bodyText:'Saved message body'}
function user(pref: 'outlook_web' | 'desktop', desktop: 'outlook' | 'other' = 'outlook') {
  return {email_launch_preference:pref,email_desktop_client:desktop,email:'staff@example.com',email_outlook_web_url:'https://outlook.live.com/mail'} as UserPublic
}
function args(currentUser: UserPublic): UseCaseDocFileHandlersArgs {
  return {caseId:'matter',caseDetail:null,token:'token',docFolder:'',files:[],portalEnabled:false,portalFolderGrants:[],currentUser,
    askConfirm:vi.fn(),pushNotification:vi.fn(),onRefresh:vi.fn(),setBusy:vi.fn(),setActionErr:vi.fn(),setTextPrompt:vi.fn(),
    setCommentVersion:vi.fn(),setCommentText:vi.fn(),setCommentEditFileId:vi.fn(),setCommentErr:vi.fn(),setCommentOpen:vi.fn(),
    setEmlPreviewOpen:vi.fn(),setEmlPreviewFile:vi.fn(),setEmlPreviewData:vi.fn(),setEmlPreviewErr:vi.fn(),setEmlPreviewBusy:vi.fn(),setDocMenu:vi.fn()}
}
beforeEach(()=>vi.clearAllMocks())
afterEach(cleanup)
it.each([
  ['outlook_web','outlook','Open in Outlook'],
  ['desktop','outlook','Open in Outlook'],
  ['desktop','other','Open in Thunderbird'],
] as const)('uses the configured %s/%s action in the preview', (pref,desktop,label)=>{
  render(<EmlPreviewModal file={file} data={data} loading={false} error={null} currentUser={user(pref,desktop)} onOpenExternal={vi.fn()} onClose={vi.fn()}/>)
  expect(screen.getByRole('button',{name:label})).toBeEnabled()
  if(desktop==='outlook') expect(screen.queryByRole('button',{name:'Open in Thunderbird'})).toBeNull()
})
it('routes an Outlook-web preview click through Outlook and keeps missing-link feedback beside the saved message',async()=>{
  vi.mocked(tryOpenEmlInOutlookWeb).mockResolvedValue('no_link')
  const currentUser=user('outlook_web')
  const {result}=renderHook(()=>useCaseDocFileHandlers(args(currentUser)))
  render(<EmlPreviewModal file={file} data={data} loading={false} error={null} currentUser={currentUser} onOpenExternal={()=>result.current.openEmlWithMailApp(file)} onClose={vi.fn()}/>)
  fireEvent.click(screen.getByRole('button',{name:'Open in Outlook'}))
  expect(await screen.findByRole('status')).toHaveTextContent('no link to the original Outlook message')
  expect(screen.getByText('Saved message body')).toBeVisible()
  expect(tryOpenEmlInOutlookWeb).toHaveBeenCalledWith(expect.objectContaining({caseId:'matter',file,owaBase:'https://outlook.live.com/mail'}))
  expect(openEmlViaDesktopToken).not.toHaveBeenCalled()
  expect(downloadEmlViaToken).not.toHaveBeenCalled()
})
it('hands the saved copy to classic Outlook without downloading or using Thunderbird',async()=>{
  const {result}=renderHook(()=>useCaseDocFileHandlers(args(user('desktop'))))
  await act(async()=>{expect(await result.current.openEmlWithMailApp(file)).toContain('Opening request sent')})
  expect(openSavedEmailInClassicOutlook).toHaveBeenCalledWith('matter','file','token')
  expect(downloadEmlViaToken).not.toHaveBeenCalled()
  expect(openEmlViaDesktopToken).not.toHaveBeenCalled()
  expect(tryOpenEmlInOutlookWeb).not.toHaveBeenCalled()
})
it('keeps the Thunderbird handoff for the selected other desktop client',async()=>{
  vi.mocked(openEmlViaDesktopToken).mockResolvedValue('thunderbird')
  const {result}=renderHook(()=>useCaseDocFileHandlers(args(user('desktop','other'))))
  await act(async()=>{await result.current.openEmlWithMailApp(file)})
  expect(openEmlViaDesktopToken).toHaveBeenCalledOnce()
  expect(tryOpenEmlInOutlookWeb).not.toHaveBeenCalled()
})
it('shows popup-blocked feedback inside the preview',async()=>{
  vi.mocked(tryOpenEmlInOutlookWeb).mockImplementation(async options=>{options.onPopupBlocked();return 'blocked'})
  const currentUser=user('outlook_web')
  const {result}=renderHook(()=>useCaseDocFileHandlers(args(currentUser)))
  render(<EmlPreviewModal file={file} data={data} loading={false} error={null} currentUser={currentUser} onOpenExternal={()=>result.current.openEmlWithMailApp(file)} onClose={vi.fn()}/>)
  fireEvent.click(screen.getByRole('button',{name:'Open in Outlook'}))
  expect(await screen.findByRole('status')).toHaveTextContent('browser blocked the Outlook window')
})
it('disables the action while opening, then restores it with visible error feedback',async()=>{
  let fail!: (error:Error)=>void
  const open=vi.fn(()=>new Promise<void>((_resolve,reject)=>{fail=reject}))
  render(<EmlPreviewModal file={file} data={data} loading={false} error={null} currentUser={user('outlook_web')} onOpenExternal={open} onClose={vi.fn()}/>)
  fireEvent.click(screen.getByRole('button',{name:'Open in Outlook'}))
  expect(screen.getByRole('button',{name:'Opening…'})).toBeDisabled()
  await act(async()=>fail(new Error('Unavailable')))
  expect(screen.getByRole('status')).toHaveTextContent('Could not open the saved e-mail')
  expect(screen.getByRole('button',{name:'Open in Outlook'})).toBeEnabled()
})
