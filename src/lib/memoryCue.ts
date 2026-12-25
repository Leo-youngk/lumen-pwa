import type { MemoryKind, Source } from './personalMemory'

export interface Cue { text: string; topic: string; kind: MemoryKind; source: Source }
const pending = new Map<string,Cue>()
export function pendingCue(id:string) { return pending.get(id) }
export function publishCue(id:string,cue:Cue) {
  while (pending.size >= 8) pending.delete(pending.keys().next().value!)
  pending.set(id,cue)
}
export function consumeCue(id:string) { pending.delete(id) }
/** A fresh per-turn marker prevents ordinary code examples or previous replies
 * being treated as metadata. Only quote a contiguous piece of the user's
 * current message; never accept a model-authored claim as evidence. */
export function parseMemoryCue(text:string, nonce:string|undefined, userText:string) {
  if (!nonce) return { text }
  const marker='\n```lumen-note\n'
  const start=text.lastIndexOf(marker)
  if (start<0 || !text.trimEnd().endsWith('\n```') || text.length-start>1800) return { text }
  try {
    const data=JSON.parse(text.slice(start+marker.length,text.trimEnd().length-4))
    if (!data || data.turn!==nonce) return {text}
    const clean=text.slice(0,start).trimEnd()
    const valid=typeof data.topic==='string' && data.topic.trim().length>0 && data.topic.length<=48
      && typeof data.quote==='string' && data.quote.trim().length>=3 && data.quote.length<=360 && userText.includes(data.quote)
      && ['question','evidence','preference','goal'].includes(data.kind)
    return valid ? {text:clean, seed:{ text:data.quote as string, topic:data.topic.trim() as string, kind:data.kind as MemoryKind }} : {text:clean}
  } catch { return {text} }
}
