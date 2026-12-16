import {useLayoutEffect} from 'react'
import {act, cleanup, renderHook} from '@testing-library/react'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'
import {apiFetch} from '../api'
import {useDocumentPages, type DocumentPage, type DocumentRow} from './useDocumentPages'
vi.mock('../api',()=>({apiFetch:vi.fn()}))
const fetch=vi.mocked(apiFetch)
const pages=vi.fn()
const page=(ids:string[],cursor:string|null=null):DocumentPage=>({items:ids.map(id=>({id,group_pinned:false} as DocumentRow)),next_cursor:cursor})
const tick=async()=>{await act(async()=>{await vi.advanceTimersByTimeAsync(250)})}
beforeEach(()=>{
 vi.useFakeTimers();fetch.mockReset();pages.mockReset()
 fetch.mockImplementation((path)=>path.includes('folder-metadata')?Promise.resolve({paths:['Empty'],summaries:{Empty:'0 items, 0 subfolders'}}):pages(path))
})
afterEach(()=>{cleanup();vi.useRealTimers()})
it('loads folder metadata independently of a bounded document page',async()=>{
 pages.mockResolvedValue(page(['a'],'next'))
 const {result}=renderHook(()=>useDocumentPages('token','case','folder=',0))
 await tick()
 expect(result.current.folders.paths).toEqual(['Empty'])
 expect(result.current.rows.map(row=>row.id)).toEqual(['a'])
 expect(pages).toHaveBeenCalledTimes(1)
})
it('ignores obsolete folder searches and appends each continuation once',async()=>{
 let late!:(value:DocumentPage)=>void
 pages.mockImplementationOnce(()=>new Promise(resolve=>{late=resolve}))
 const {result,rerender}=renderHook(({q})=>useDocumentPages('token','case',q,0),{initialProps:{q:'folder=old'}})
 await tick()
 pages.mockResolvedValueOnce(page(['b'],'next')).mockResolvedValueOnce(page(['b','c']))
 rerender({q:'folder=new'});await tick()
 await act(async()=>late(page(['obsolete'])))
 await act(async()=>{result.current.loadMore();result.current.loadMore()})
 expect(result.current.rows.map(row=>row.id)).toEqual(['b','c'])
 expect(pages).toHaveBeenCalledTimes(3)
})
it('retains loaded documents after page failure and does not loop retries',async()=>{
 pages.mockResolvedValueOnce(page(['parent'],'next')).mockRejectedValueOnce({message:'Unavailable'})
 const {result,rerender}=renderHook(({revision})=>useDocumentPages('token','case','',revision),{initialProps:{revision:0}})
 await tick();await act(async()=>result.current.loadMore())
 expect(result.current.rows[0].id).toBe('parent')
 expect(result.current.error).toBe('Unavailable')
 await act(async()=>result.current.loadMore());expect(pages).toHaveBeenCalledTimes(2)
 pages.mockResolvedValueOnce(page(['parent','child']))
 rerender({revision:1});await tick()
 expect(result.current.error).toBeNull();expect(result.current.rows).toHaveLength(2)
})
it('clears previous matter metadata immediately when changing matter scope',async()=>{
 pages.mockResolvedValue(page(['a']))
 const {result,rerender}=renderHook(({id})=>useDocumentPages('token',id,'',0),{initialProps:{id:'one'}})
 await tick()
 fetch.mockImplementation(()=>new Promise(()=>{}))
 rerender({id:'two'})
 expect(result.current.folders.paths).toEqual([])
 expect(result.current.rows).toEqual([])
})
it('waits for a search change and refreshes a new revision immediately',async()=>{
 pages.mockResolvedValue(page(['a']))
 const {rerender}=renderHook(({q,revision})=>useDocumentPages('token','case',q,revision),{initialProps:{q:'folder=',revision:0}})
 await act(async()=>{await vi.advanceTimersByTimeAsync(0)})
 expect(pages).toHaveBeenCalledTimes(1)
 pages.mockClear()
 rerender({q:'folder=contracts',revision:0})
 await act(async()=>{await vi.advanceTimersByTimeAsync(0)})
 expect(pages).not.toHaveBeenCalled()
 await act(async()=>{await vi.advanceTimersByTimeAsync(200)})
 expect(pages).toHaveBeenCalledTimes(1)
 pages.mockResolvedValue(page(['b']))
 rerender({q:'folder=contracts',revision:1})
 await act(async()=>{await vi.advanceTimersByTimeAsync(0)})
 expect(pages).toHaveBeenCalledTimes(2)
})
it('session expiry stops requests until explicit refresh after sign-in',async()=>{
 pages.mockRejectedValueOnce({status:401,message:'Sign in required'}).mockResolvedValueOnce(page(['a']))
 const {result,rerender}=renderHook(({revision})=>useDocumentPages('token','case','',revision),{initialProps:{revision:0}})
 await tick();expect(result.current.error).toBe('Sign in required')
 await act(async()=>result.current.loadMore());expect(pages).toHaveBeenCalledTimes(1)
 rerender({revision:1});await tick();expect(result.current.rows[0].id).toBe('a')
})

it('does not reuse a previous query cursor before reset effects run',async()=>{
 pages.mockResolvedValueOnce(page(['old'],'old-cursor')).mockResolvedValue(page(['match']))
 const {result,rerender}=renderHook(({q,load})=>{
   const documents=useDocumentPages('token','case',q,0)
   useLayoutEffect(()=>{if(load)documents.loadMore()},[load,documents.loadMore])
   return documents
 },{initialProps:{q:'q=old',load:false}})
 await tick()
 rerender({q:'q=new',load:true})
 await tick()
 expect(pages.mock.calls.map(([path])=>path)).toEqual([
   '/cases/case/files/browse?q=old',
   '/cases/case/files/browse?q=new',
 ])
 expect(result.current.rows.map(row=>row.id)).toEqual(['match'])
 expect(result.current.error).toBeNull()
})

it('ignores an obsolete load-more callback after a query reset',async()=>{
 pages.mockResolvedValueOnce(page(['old'],'old-cursor')).mockResolvedValue(page(['match']))
 const {result,rerender}=renderHook(({q})=>useDocumentPages('token','case',q,0),{initialProps:{q:'q=old'}})
 await tick()
 const staleLoadMore=result.current.loadMore
 rerender({q:'q=new'})
 await act(async()=>staleLoadMore())
 await tick()
 expect(pages.mock.calls.map(([path])=>path)).toEqual([
   '/cases/case/files/browse?q=old',
   '/cases/case/files/browse?q=new',
 ])
 expect(result.current.rows.map(row=>row.id)).toEqual(['match'])
})
