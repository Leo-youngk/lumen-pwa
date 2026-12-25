import { useState } from 'react'
import { consumeCue, pendingCue } from '@/lib/memoryCue'
import { MemoryEditor } from './MemorySettings'

/** Invisible unless the user explicitly enabled suggestions and the model
 * actually grounded one in a sentence they just wrote. No permanent draft. */
export function MemoryCueInvite({messageId}:{messageId:string}) {
  const [open,setOpen]=useState(false)
  const [done,setDone]=useState(false)
  const cue=pendingCue(messageId)
  if (!cue || done) return null
  return <div className="mt-1 text-[13px] text-quiet">
    <button type="button" className="min-h-11 px-1 text-brand-ink" onClick={()=>setOpen(true)}>留下这条线索：{cue.topic}</button>
    <button type="button" className="min-h-11 px-2" aria-label="忽略学习线索" onClick={()=>{consumeCue(messageId);setDone(true)}}>忽略</button>
    {open && <MemoryEditor open seed={cue} onClose={()=>setOpen(false)} onSaved={()=>{consumeCue(messageId);setDone(true)}}/>}
  </div>
}
