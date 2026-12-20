import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { apiFetch } from './api'
import { AccountsBankingPanel } from './AccountsBankingPanel'
vi.mock('./api',()=>({apiFetch:vi.fn(),apiUrl:(p:string)=>p,applyAuthHeaders:vi.fn()}))
afterEach(()=>{cleanup();vi.resetAllMocks()})
it('retains transfer and export tools without a second matching workspace',async()=>{
  vi.mocked(apiFetch).mockImplementation(path=>Promise.resolve(path.includes('/bank-accounts?')?[{id:'a',name:'Bank A'}]:path.endsWith('/xero/settings')?{enabled:false}:[]) as never)
  render(<AccountsBankingPanel token="test" busy={false} active setBusy={vi.fn()} setErr={vi.fn()} />)
  await screen.findByRole('option',{name:'Bank A'})
  expect(screen.getByText('Inter-matter client journal')).toBeVisible();expect(screen.getByText('Xero journal export')).toBeVisible()
  expect(screen.queryByLabelText('Import statement (CSV/OFX)')).toBeNull();expect(screen.queryByText('Statement lines')).toBeNull()
})
it('ignores late export results after switching bank',async()=>{
  const late:((value:unknown)=>void)[]=[]
  vi.mocked(apiFetch).mockImplementation(path=>{
    if(path.includes('/bank-accounts?'))return Promise.resolve([{id:'a',name:'Bank A',is_default:true},{id:'b',name:'Bank B'}]) as never
    if(path.includes('/eom?'))return path.includes('=a')?new Promise(resolve=>late.push(resolve)) as never:Promise.resolve([{id:'b',filename:'Bank B export',period_end_date:'2026-01-31'}]) as never
    return Promise.resolve(path.endsWith('/xero/settings')?{enabled:false}:[]) as never
  })
  render(<AccountsBankingPanel token="test" busy={false} active setBusy={vi.fn()} setErr={vi.fn()} />)
  await waitFor(()=>expect(late.length).toBeGreaterThan(0));fireEvent.change(screen.getByLabelText('Client bank'),{target:{value:'b'}})
  await screen.findByText(/Bank B export/);await act(async()=>late.forEach(resolve=>resolve([{id:'a',filename:'Bank A export'}])))
  expect(screen.queryByText(/Bank A export/)).toBeNull()
})
