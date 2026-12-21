import {useEffect,useRef,type ChangeEvent} from 'react'

const formatSortCode=(value:string)=>value.replace(/\D/g,'').slice(0,6).match(/.{1,2}/g)?.join('-')||''

/** Keep the six bank-routing digits intact while adding their display separators. */
export function SortCodeInput({value,onChange,className}:{value:string;onChange:(value:string)=>void;className?:string}){
 const caretFrame=useRef<number|null>(null)
 useEffect(()=>()=>{if(caretFrame.current!==null)cancelAnimationFrame(caretFrame.current)},[])
 const change=(event:ChangeEvent<HTMLInputElement>)=>{
  const input=event.currentTarget,raw=input.value,digitsBefore=raw.slice(0,input.selectionStart??raw.length).replace(/\D/g,'').length
  const formatted=formatSortCode(raw)
  onChange(formatted)
  const caret=Math.min(formatted.length,digitsBefore+Math.max(0,Math.ceil(digitsBefore/2)-1))
  if(caretFrame.current!==null)cancelAnimationFrame(caretFrame.current)
  caretFrame.current=requestAnimationFrame(()=>{if(document.activeElement===input)input.setSelectionRange(caret,caret)})
 }
 return <input className={className} value={value} onChange={change} inputMode="numeric" autoComplete="off" placeholder="12-34-56" />
}
